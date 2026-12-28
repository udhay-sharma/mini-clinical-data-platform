import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { ingestAll, sqlLiteral } from './ingest.js';

// Death certificate code preserved even when its calendar date is after DEATHDATE.
const DEATH_CERT_CODES = new Set(['69453-9']);

// Equivalent UCUM unit alias (1:1 identical scale, no numeric conversion).
const UNIT_ALIASES = {
  '[iU]/L': 'U/L',
};

// Code-specific unit relabelings (NO numeric conversion):
// - 10834-0 (Globulin): raw values labeled g/L are 2.0-3.5, matching g/dL scale.
// - 33914-3 (eGFR): ASSUMPTION — LOINC defines 33914-3 per 1.73 m2, so mL/min is
//   relabeled to mL/min/{1.73_m2} without changing values.
const CODE_UNIT_RELABELS = [
  { code: '10834-0', from: 'g/L', to: 'g/dL', assumption: false },
  { code: '33914-3', from: 'mL/min', to: 'mL/min/{1.73_m2}', assumption: true },
];

function parseArgs(argv) {
  const dataIdx = argv.indexOf('--data');
  if (dataIdx === -1 || !argv[dataIdx + 1]) {
    console.error('Usage: node src/clean.js --data <folder> [--db <file.duckdb>]');
    process.exit(1);
  }
  const dbIdx = argv.indexOf('--db');
  const dbPath = dbIdx !== -1 && argv[dbIdx + 1] ? path.resolve(argv[dbIdx + 1]) : path.resolve('clinical.duckdb');
  return { dataDir: path.resolve(argv[dataIdx + 1]), dbPath };
}

function localTodayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function queryRows(connection, sql) {
  const reader = await connection.runAndReadAll(sql);
  return reader.getRowObjects();
}

function toNum(v) {
  return typeof v === 'bigint' ? Number(v) : Number(v ?? 0);
}

// Register calendar-date parser (no timezone conversion) and drug name normalizer.
async function registerCleanHelpers(connection) {
  await connection.run(`
    CREATE OR REPLACE MACRO parse_cal_date(s) AS (
      CASE
        WHEN s IS NULL OR trim(s) = '' THEN NULL
        WHEN regexp_matches(trim(s), '^[0-9]{4}-[0-9]{2}-[0-9]{2}') THEN try_cast(substr(trim(s), 1, 10) AS DATE)
        WHEN regexp_matches(trim(s), '^[0-9]{4}/[0-9]{2}/[0-9]{2}') THEN try_cast(replace(substr(trim(s), 1, 10), '/', '-') AS DATE)
        WHEN regexp_matches(trim(s), '^[0-9]{2}/[0-9]{2}/[0-9]{4}$') THEN try_strptime(trim(s), '%m/%d/%Y')::DATE
        WHEN regexp_matches(trim(s), '^[0-9]{2}-[0-9]{2}-[0-9]{4}$') THEN try_strptime(trim(s), '%m-%d-%Y')::DATE
        ELSE NULL
      END
    );
  `);

  // Normalize drug descriptions to generic ingredient names.
  // Anything containing metformin stays exactly 'metformin'.
  // For all other medications: lowercase, strip [brand], split combinations on '/',
  // drop leading duration/volume, cut each part before its strength, strip dose-form words, rejoin.
  await connection.run(`
    CREATE OR REPLACE MACRO _clean_drug_part(p) AS (
      trim(regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(
                trim(p),
                '^[0-9]+(\\.[0-9]+)?\\s*(hr|hours?|ml|l|mg|mcg|g|unit|units|iu|actuat|%)\\s+',
                '',
                'i'
              ),
              '\\s+[0-9]+(\\.[0-9]+)?\\s*(mg|mcg|ug|g|kg|ml|l|unit|units|iu|meq|%|unt|hr|actuat)(/[a-z0-9]+)?.*$',
              '',
              'i'
            ),
            '\\b(oral|tablet|tablets|capsule|capsules|solution|suspension|injection|injectable|extended|release|delayed|chewable|cream|ointment|gel|patch|spray|inhaler|inhalation|syrup|powder|drop|drops|topical|intravenous|subcutaneous|intramuscular|nasal|ophthalmic|otic|rectal|vaginal|transdermal|film|coated|disintegrating|prefilled|syringe|cartridge|pen|vial|auto-injector|metered|dose|system|kit|pack|liquid|elixir|lotion|foam|suppository|lozenge|im|iv|sc|er|xr|xl|sr|dr|ir|cr|hcl|hydrochloride|sodium|potassium|calcium|magnesium|zinc|acetate|besylate|bromide|citrate|fumarate|hbr|maleate|mesylate|monohydrate|dihydrate|anhydrous|phosphate|propionate|succinate|sulfate|tartrate|tromethamine|dipropionate|valerate|furoate|liposomal|pegylated|human|recombinant)\\b',
            '',
            'gi'
          ),
          '[,();:]+',
          ' ',
          'g'
        ),
        '\\s+',
        ' ',
        'g'
      ))
    );

    CREATE OR REPLACE MACRO generic_drug_name(drug_desc) AS (
      CASE
        WHEN drug_desc IS NULL OR trim(drug_desc) = '' THEN NULL
        WHEN lower(drug_desc) LIKE '%metformin%' THEN 'metformin'
        ELSE NULLIF(
          array_to_string(
            list_filter(
              list_transform(
                string_split(
                  regexp_replace(lower(drug_desc), '\\s*\\[[^\\]]*\\]', '', 'g'),
                  ' / '
                ),
                lambda part: _clean_drug_part(part)
              ),
              lambda x: x <> ''
            ),
            ' / '
          ),
          ''
        )
      END
    );
  `);
}

// Build reject log table storing only file, row_num, and reason (never PII or IDs).
async function initAuditTables(connection) {
  await connection.run(`
    CREATE OR REPLACE TABLE rejects (
      file VARCHAR,
      row_num BIGINT,
      reason VARCHAR
    );
  `);
}

async function cleanPatients(connection, todayIso) {
  // Classify each patient row once so every rejection gets a single deterministic primary reason.
  // Non-identical rows sharing the same Id are ALL rejected as conflicting_patient_id.
  await connection.run(`
    CREATE OR REPLACE TEMP TABLE patients_flagged AS
    WITH parsed AS (
      SELECT
        row_num,
        is_raw_dup,
        NULLIF("Id", '') AS "Id",
        "BIRTHDATE" AS birth_raw,
        "DEATHDATE" AS death_raw,
        parse_cal_date("BIRTHDATE") AS birth_date,
        parse_cal_date("DEATHDATE") AS death_date,
        NULLIF("RACE", '') AS "RACE",
        NULLIF("ETHNICITY", '') AS "ETHNICITY",
        NULLIF("GENDER", '') AS "GENDER",
        CASE
          WHEN is_raw_dup OR NULLIF("Id", '') IS NULL THEN 0
          ELSE COUNT(*) FILTER (WHERE NOT is_raw_dup) OVER (PARTITION BY NULLIF("Id", ''))
        END AS id_non_dup_count
      FROM raw_patients
    )
    SELECT
      *,
      CASE
        WHEN is_raw_dup THEN 'exact_duplicate'
        WHEN "Id" IS NULL THEN 'blank_patient_id'
        WHEN id_non_dup_count > 1 THEN 'conflicting_patient_id'
        WHEN birth_raw IS NULL OR birth_raw = '' THEN 'blank_birthdate'
        WHEN birth_date IS NULL THEN 'unparseable_birthdate'
        WHEN death_raw IS NOT NULL AND death_raw <> '' AND death_date IS NULL THEN 'unparseable_deathdate'
        WHEN birth_date > DATE ${sqlLiteral(todayIso)} THEN 'birthdate_in_future'
        WHEN death_date IS NOT NULL AND death_date > DATE ${sqlLiteral(todayIso)} THEN 'deathdate_in_future'
        WHEN death_date IS NOT NULL AND death_date < birth_date THEN 'deathdate_before_birthdate'
        ELSE NULL
      END AS reject_reason
    FROM parsed;
  `);

  await connection.run(`
    INSERT INTO rejects (file, row_num, reason)
    SELECT 'patients.csv', row_num, reject_reason
    FROM patients_flagged
    WHERE reject_reason IS NOT NULL;
  `);

  await connection.run(`
    CREATE OR REPLACE TABLE clean_patients AS
    SELECT
      "Id",
      birth_date AS "BIRTHDATE",
      death_date AS "DEATHDATE",
      "RACE",
      "ETHNICITY",
      "GENDER"
    FROM patients_flagged
    WHERE reject_reason IS NULL;
  `);
}

async function cleanConditions(connection, todayIso) {
  await connection.run(`
    CREATE OR REPLACE TEMP TABLE conditions_flagged AS
    WITH parsed AS (
      SELECT
        c.row_num,
        c.is_raw_dup,
        NULLIF(c."PATIENT", '') AS "PATIENT",
        c."START" AS start_raw,
        c."STOP" AS stop_raw,
        parse_cal_date(c."START") AS start_date,
        parse_cal_date(c."STOP") AS stop_date,
        NULLIF(c."CODE", '') AS "CODE",
        NULLIF(c."DESCRIPTION", '') AS "DESCRIPTION",
        p."Id" IS NOT NULL AS patient_exists,
        p."BIRTHDATE" AS birth_date,
        p."DEATHDATE" AS death_date
      FROM raw_conditions c
      LEFT JOIN clean_patients p ON NULLIF(c."PATIENT", '') = p."Id"
    )
    SELECT
      *,
      CASE
        WHEN is_raw_dup THEN 'exact_duplicate'
        WHEN "PATIENT" IS NULL THEN 'blank_patient_id'
        WHEN NOT patient_exists THEN 'unknown_patient'
        WHEN "CODE" IS NULL THEN 'blank_code'
        WHEN start_raw IS NULL OR start_raw = '' THEN 'blank_start_date'
        WHEN start_date IS NULL THEN 'unparseable_start_date'
        WHEN stop_raw IS NOT NULL AND stop_raw <> '' AND stop_date IS NULL THEN 'unparseable_stop_date'
        WHEN start_date > DATE ${sqlLiteral(todayIso)} THEN 'start_in_future'
        WHEN stop_date IS NOT NULL AND stop_date > DATE ${sqlLiteral(todayIso)} THEN 'stop_in_future'
        WHEN stop_date IS NOT NULL AND stop_date < start_date THEN 'stop_before_start'
        WHEN start_date < birth_date THEN 'start_before_birthdate'
        WHEN death_date IS NOT NULL AND start_date > death_date THEN 'start_after_deathdate'
        ELSE NULL
      END AS reject_reason,
      (death_date IS NOT NULL AND stop_date IS NOT NULL AND stop_date > death_date) AS warn_stop_after_death
    FROM parsed;
  `);

  await connection.run(`
    INSERT INTO rejects (file, row_num, reason)
    SELECT 'conditions.csv', row_num, reject_reason
    FROM conditions_flagged
    WHERE reject_reason IS NOT NULL;
  `);

  await connection.run(`
    CREATE OR REPLACE TABLE clean_conditions AS
    SELECT
      "PATIENT",
      start_date AS "START",
      stop_date AS "STOP",
      "CODE",
      "DESCRIPTION",
      warn_stop_after_death
    FROM conditions_flagged
    WHERE reject_reason IS NULL;
  `);
}

async function cleanMedications(connection, todayIso) {
  await connection.run(`
    CREATE OR REPLACE TEMP TABLE medications_flagged AS
    WITH parsed AS (
      SELECT
        m.row_num,
        m.is_raw_dup,
        NULLIF(m."PATIENT", '') AS "PATIENT",
        m."START" AS start_raw,
        m."STOP" AS stop_raw,
        parse_cal_date(m."START") AS start_date,
        parse_cal_date(m."STOP") AS stop_date,
        NULLIF(m."CODE", '') AS "CODE",
        NULLIF(m."DESCRIPTION", '') AS "DESCRIPTION",
        generic_drug_name(m."DESCRIPTION") AS "DRUG_GENERIC",
        NULLIF(m."REASONCODE", '') AS "REASONCODE",
        NULLIF(m."REASONDESCRIPTION", '') AS "REASONDESCRIPTION",
        p."Id" IS NOT NULL AS patient_exists,
        p."BIRTHDATE" AS birth_date,
        p."DEATHDATE" AS death_date
      FROM raw_medications m
      LEFT JOIN clean_patients p ON NULLIF(m."PATIENT", '') = p."Id"
    )
    SELECT
      *,
      CASE
        WHEN is_raw_dup THEN 'exact_duplicate'
        WHEN "PATIENT" IS NULL THEN 'blank_patient_id'
        WHEN NOT patient_exists THEN 'unknown_patient'
        WHEN "CODE" IS NULL THEN 'blank_code'
        WHEN start_raw IS NULL OR start_raw = '' THEN 'blank_start_date'
        WHEN start_date IS NULL THEN 'unparseable_start_date'
        WHEN stop_raw IS NOT NULL AND stop_raw <> '' AND stop_date IS NULL THEN 'unparseable_stop_date'
        WHEN start_date > DATE ${sqlLiteral(todayIso)} THEN 'start_in_future'
        WHEN stop_date IS NOT NULL AND stop_date > DATE ${sqlLiteral(todayIso)} THEN 'stop_in_future'
        WHEN stop_date IS NOT NULL AND stop_date < start_date THEN 'stop_before_start'
        WHEN start_date < birth_date THEN 'start_before_birthdate'
        WHEN death_date IS NOT NULL AND start_date > death_date THEN 'start_after_deathdate'
        ELSE NULL
      END AS reject_reason,
      (death_date IS NOT NULL AND stop_date IS NOT NULL AND stop_date > death_date) AS warn_stop_after_death
    FROM parsed;
  `);

  await connection.run(`
    INSERT INTO rejects (file, row_num, reason)
    SELECT 'medications.csv', row_num, reject_reason
    FROM medications_flagged
    WHERE reject_reason IS NOT NULL;
  `);

  await connection.run(`
    CREATE OR REPLACE TABLE clean_medications AS
    SELECT
      "PATIENT",
      start_date AS "START",
      stop_date AS "STOP",
      "CODE",
      "DESCRIPTION",
      "DRUG_GENERIC",
      "REASONCODE",
      "REASONDESCRIPTION",
      warn_stop_after_death
    FROM medications_flagged
    WHERE reject_reason IS NULL;
  `);
}

async function cleanObservations(connection, todayIso) {
  const deathCertSqlList = [...DEATH_CERT_CODES].map(sqlLiteral).join(', ');
  const codeRelabelCases = CODE_UNIT_RELABELS.map(
    (r) =>
      `WHEN trim(o."CODE") = ${sqlLiteral(r.code)} AND trim(o."UNITS") = ${sqlLiteral(r.from)} THEN ${sqlLiteral(r.to)}`
  ).join('\n          ');
  const aliasCases = Object.entries(UNIT_ALIASES)
    .map(([from, to]) => `WHEN trim(o."UNITS") = ${sqlLiteral(from)} THEN ${sqlLiteral(to)}`)
    .join('\n          ');

  await connection.run(`
    CREATE OR REPLACE TEMP TABLE observations_flagged AS
    WITH parsed AS (
      SELECT
        o.row_num,
        o.is_raw_dup,
        NULLIF(o."PATIENT", '') AS "PATIENT",
        o."DATE" AS date_raw,
        parse_cal_date(o."DATE") AS obs_date,
        NULLIF(o."CODE", '') AS "CODE",
        NULLIF(o."DESCRIPTION", '') AS "DESCRIPTION",
        NULLIF(o."VALUE", '') AS "VALUE",
        try_cast(NULLIF(o."VALUE", '') AS DOUBLE) AS raw_value_num,
        (trim(o."CODE") = '4548-4' AND lower(trim(o."UNITS")) = 'mmol/mol' AND try_cast(NULLIF(o."VALUE", '') AS DOUBLE) IS NOT NULL) AS hba1c_converted_from_mmol_mol,
        CASE
          WHEN trim(o."CODE") = '4548-4' AND lower(trim(o."UNITS")) = 'mmol/mol' AND try_cast(NULLIF(o."VALUE", '') AS DOUBLE) IS NOT NULL
            THEN round(try_cast(NULLIF(o."VALUE", '') AS DOUBLE) * 0.09148 + 2.152, 4)
          ELSE try_cast(NULLIF(o."VALUE", '') AS DOUBLE)
        END AS value_num,
        CASE
          WHEN o."UNITS" IS NULL OR trim(o."UNITS") = '' OR lower(trim(o."UNITS")) = 'null' THEN NULL
          WHEN trim(o."CODE") = '4548-4' AND lower(trim(o."UNITS")) = 'mmol/mol' THEN '%'
          ${codeRelabelCases}
          ${aliasCases}
          ELSE trim(o."UNITS")
        END AS units_norm,
        (o."UNITS" IS NOT NULL AND trim(o."UNITS") IN (${Object.keys(UNIT_ALIASES).map(sqlLiteral).join(', ')})) AS unit_alias_applied,
        (trim(o."CODE") = '10834-0' AND trim(o."UNITS") = 'g/L') AS relabeled_10834_0,
        (trim(o."CODE") = '33914-3' AND trim(o."UNITS") = 'mL/min') AS relabeled_33914_3,
        (o."UNITS" IS NOT NULL AND lower(trim(o."UNITS")) = 'null') AS null_string_unit_cleared,
        NULLIF(o."TYPE", '') AS "TYPE",
        p."Id" IS NOT NULL AS patient_exists,
        p."BIRTHDATE" AS birth_date,
        p."DEATHDATE" AS death_date
      FROM raw_observations o
      LEFT JOIN clean_patients p ON NULLIF(o."PATIENT", '') = p."Id"
    )
    SELECT
      *,
      (death_date IS NOT NULL AND obs_date IS NOT NULL AND obs_date > death_date AND "CODE" IN (${deathCertSqlList})) AS kept_death_cert,
      CASE
        WHEN is_raw_dup THEN 'exact_duplicate'
        WHEN "PATIENT" IS NULL THEN 'blank_patient_id'
        WHEN NOT patient_exists THEN 'unknown_patient'
        WHEN "CODE" IS NULL THEN 'blank_code'
        WHEN date_raw IS NULL OR date_raw = '' THEN 'blank_date'
        WHEN obs_date IS NULL THEN 'unparseable_date'
        WHEN obs_date > DATE ${sqlLiteral(todayIso)} THEN 'date_in_future'
        WHEN obs_date < birth_date THEN 'date_before_birthdate'
        WHEN "CODE" = '4548-4' AND value_num IS NULL THEN 'non_numeric_hba1c'
        WHEN "CODE" = '4548-4' AND (units_norm IS NULL OR units_norm <> '%') THEN 'unexpected_hba1c_unit'
        WHEN death_date IS NOT NULL AND obs_date > death_date AND "CODE" NOT IN (${deathCertSqlList}) THEN 'date_after_deathdate'
        ELSE NULL
      END AS reject_reason
    FROM parsed;
  `);

  await connection.run(`
    INSERT INTO rejects (file, row_num, reason)
    SELECT 'observations.csv', row_num, reject_reason
    FROM observations_flagged
    WHERE reject_reason IS NOT NULL;
  `);

  await connection.run(`
    CREATE OR REPLACE TABLE clean_observations AS
    SELECT
      "PATIENT",
      obs_date AS "DATE",
      "CODE",
      "DESCRIPTION",
      "VALUE",
      value_num AS "VALUE_NUM",
      units_norm AS "UNITS",
      "TYPE",
      kept_death_cert
    FROM observations_flagged
    WHERE reject_reason IS NULL;
  `);
}

// Compute the research cohort count from SPEC.md:
// diabetes (SNOMED 44054006, any date), age >= 18 on first metformin START date,
// at least one HbA1c (LOINC 4548-4, %) > 5.7 on a LATER calendar day.
async function computeResearchAnswer(connection, { includeDateRejections }) {
  const condTable = includeDateRejections ? 'clean_conditions' : 'raw_conditions_no_date_reject';
  const medTable = includeDateRejections ? 'clean_medications' : 'raw_medications_no_date_reject';
  const obsTable = includeDateRejections ? 'clean_observations' : 'raw_observations_no_date_reject';

  const [row] = await queryRows(
    connection,
    `WITH diabetic AS (
       SELECT DISTINCT "PATIENT"
       FROM ${condTable}
       WHERE "CODE" = '44054006'
     ),
     first_metformin AS (
       SELECT "PATIENT", MIN("START") AS first_start
       FROM ${medTable}
       WHERE "DRUG_GENERIC" = 'metformin' AND "START" IS NOT NULL
       GROUP BY "PATIENT"
     ),
     adults_on_metformin AS (
       SELECT f."PATIENT", f.first_start
       FROM first_metformin f
       JOIN diabetic d ON f."PATIENT" = d."PATIENT"
       JOIN clean_patients p ON f."PATIENT" = p."Id"
       WHERE f.first_start >= (p."BIRTHDATE" + INTERVAL 18 YEAR)::DATE
     ),
     qualifying_hba1c AS (
       SELECT DISTINCT a."PATIENT"
       FROM adults_on_metformin a
       JOIN ${obsTable} o ON a."PATIENT" = o."PATIENT"
       WHERE o."CODE" = '4548-4'
         AND o."UNITS" = '%'
         AND o."VALUE_NUM" > 5.7
         AND o."DATE" > a.first_start
     )
     SELECT
       (SELECT COUNT(*) FROM diabetic) AS diabetic_patients,
       (SELECT COUNT(*) FROM first_metformin) AS metformin_patients,
       (SELECT COUNT(*) FROM adults_on_metformin) AS diabetic_adult_metformin,
       (SELECT COUNT(*) FROM qualifying_hba1c) AS cohort_count;`
  );

  return {
    diabeticPatients: toNum(row.diabetic_patients),
    metforminPatients: toNum(row.metformin_patients),
    diabeticAdultMetformin: toNum(row.diabetic_adult_metformin),
    cohortCount: toNum(row.cohort_count),
  };
}

// Create temp views that keep structural cleaning (dedup, valid patient/date/unit/numeric)
// but undo the date-based rejections so we can compare the research answer.
async function createNoDateRejectViews(connection) {
  await connection.run(`
    CREATE OR REPLACE TEMP VIEW raw_conditions_no_date_reject AS
    SELECT "PATIENT", start_date AS "START", "CODE"
    FROM conditions_flagged
    WHERE reject_reason IS NULL
       OR reject_reason IN ('start_in_future', 'stop_in_future', 'stop_before_start', 'start_before_birthdate', 'start_after_deathdate');

    CREATE OR REPLACE TEMP VIEW raw_medications_no_date_reject AS
    SELECT "PATIENT", start_date AS "START", "DRUG_GENERIC"
    FROM medications_flagged
    WHERE reject_reason IS NULL
       OR reject_reason IN ('start_in_future', 'stop_in_future', 'stop_before_start', 'start_before_birthdate', 'start_after_deathdate');

    CREATE OR REPLACE TEMP VIEW raw_observations_no_date_reject AS
    SELECT "PATIENT", obs_date AS "DATE", "CODE", units_norm AS "UNITS", value_num AS "VALUE_NUM"
    FROM observations_flagged
    WHERE reject_reason IS NULL
       OR reject_reason IN ('date_in_future', 'date_before_birthdate', 'date_after_deathdate');
  `);
}

async function printReport(connection, loadedCounts) {
  const files = [
    { name: 'patients.csv', key: 'patients', cleanTable: 'clean_patients' },
    { name: 'conditions.csv', key: 'conditions', cleanTable: 'clean_conditions' },
    { name: 'medications.csv', key: 'medications', cleanTable: 'clean_medications' },
    { name: 'observations.csv', key: 'observations', cleanTable: 'clean_observations' },
  ];

  console.log('\n=== Post-death observation rows in raw data (by code) ===');
  const postDeathCodes = await queryRows(
    connection,
    `SELECT o."CODE" AS code, o."DESCRIPTION" AS descr, COUNT(*) AS cnt
     FROM raw_observations o
     JOIN clean_patients p ON NULLIF(o."PATIENT", '') = p."Id"
     WHERE p."DEATHDATE" IS NOT NULL
       AND parse_cal_date(o."DATE") > p."DEATHDATE"
     GROUP BY code, descr
     ORDER BY cnt DESC, code ASC;`
  );
  for (const r of postDeathCodes) {
    const tag = DEATH_CERT_CODES.has(r.code) ? ' [KEPT: death certificate]' : ' [REJECTED]';
    console.log(`  - ${r.code} | ${r.descr}: ${toNum(r.cnt)}${tag}`);
  }

  console.log('\n=== Unit relabelings applied (NO numeric conversion) ===');
  console.log('  - 10834-0: g/L -> g/dL (values 2.0-3.5 match g/dL scale)');
  console.log('  - 33914-3: mL/min -> mL/min/{1.73_m2} (ASSUMPTION: LOINC defines 33914-3 per 1.73 m2)');

  console.log('\n=== Loaded = Kept + Rejected per file ===');
  for (const f of files) {
    const loaded = loadedCounts[f.key];
    const kept = toNum((await queryRows(connection, `SELECT COUNT(*) AS cnt FROM ${f.cleanTable};`))[0].cnt);
    const rejected = toNum(
      (await queryRows(connection, `SELECT COUNT(*) AS cnt FROM rejects WHERE file = ${sqlLiteral(f.name)};`))[0].cnt
    );
    const ok = loaded === kept + rejected ? 'OK' : 'MISMATCH';
    console.log(`  - ${f.name}: loaded ${loaded} = kept ${kept} + rejected ${rejected} [${ok}]`);
  }

  console.log('\n=== Rows affected by each rule ===');
  const rejectReasons = await queryRows(
    connection,
    `SELECT file, reason, COUNT(*) AS cnt
     FROM rejects
     GROUP BY file, reason
     ORDER BY file ASC, cnt DESC, reason ASC;`
  );
  for (const r of rejectReasons) {
    console.log(`  - [REJECT] ${r.file} | ${r.reason}: ${toNum(r.cnt)}`);
  }

  const [metStopBeforeStart] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt
     FROM medications_flagged
     WHERE reject_reason = 'stop_before_start' AND "DRUG_GENERIC" = 'metformin';`
  );
  console.log(`  - [DETAIL] medications.csv | stop_before_start (metformin only): ${toNum(metStopBeforeStart.cnt)}`);

  const [condWarn] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM clean_conditions WHERE warn_stop_after_death;`
  );
  const [medWarn] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM clean_medications WHERE warn_stop_after_death;`
  );
  const [keptDeathCert] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM clean_observations WHERE kept_death_cert;`
  );
  const [unitAliased] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND unit_alias_applied;`
  );
  const [nullUnitCleared] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND null_string_unit_cleared;`
  );

  const [relabeled10834] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND relabeled_10834_0;`
  );
  const [relabeled33914] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND relabeled_33914_3;`
  );

  console.log(`  - [WARNING/KEPT] conditions.csv | stop_after_deathdate: ${toNum(condWarn.cnt)}`);
  console.log(`  - [WARNING/KEPT] medications.csv | stop_after_deathdate: ${toNum(medWarn.cnt)}`);
  console.log(`  - [KEPT] observations.csv | death_certificate_after_deathdate (69453-9): ${toNum(keptDeathCert.cnt)}`);
  console.log(`  - [NORMALIZE] observations.csv | unit_alias_[iU]/L_to_U/L: ${toNum(unitAliased.cnt)}`);
  console.log(`  - [NORMALIZE] observations.csv | relabel_10834-0_g/L_to_g/dL (no value change): ${toNum(relabeled10834.cnt)}`);
  console.log(
    `  - [NORMALIZE/ASSUMPTION] observations.csv | relabel_33914-3_mL/min_to_mL/min/{1.73_m2} (no value change; LOINC defines 33914-3 per 1.73 m2): ${toNum(relabeled33914.cnt)}`
  );
  console.log(`  - [NORMALIZE] observations.csv | literal_null_unit_cleared: ${toNum(nullUnitCleared.cnt)}`);

  await createNoDateRejectViews(connection);
  const withDateRejects = await computeResearchAnswer(connection, { includeDateRejections: true });
  const withoutDateRejects = await computeResearchAnswer(connection, { includeDateRejections: false });

  console.log('\n=== Research Question Comparison ===');
  console.log(
    `  WITH date-based rejections:    diabetic=${withDateRejects.diabeticPatients}, metformin=${withDateRejects.metforminPatients}, adult_diabetic_metformin=${withDateRejects.diabeticAdultMetformin}, HbA1c>5.7_later_day=${withDateRejects.cohortCount}`
  );
  console.log(
    `  WITHOUT date-based rejections: diabetic=${withoutDateRejects.diabeticPatients}, metformin=${withoutDateRejects.metforminPatients}, adult_diabetic_metformin=${withoutDateRejects.diabeticAdultMetformin}, HbA1c>5.7_later_day=${withoutDateRejects.cohortCount}`
  );
}

async function saveQualityTables(connection, loadedCounts) {
  await connection.run(`
    CREATE OR REPLACE TABLE quality_summary (
      file VARCHAR,
      loaded BIGINT,
      kept BIGINT,
      rejected BIGINT
    );
  `);
  const files = [
    { name: 'patients.csv', key: 'patients', cleanTable: 'clean_patients' },
    { name: 'conditions.csv', key: 'conditions', cleanTable: 'clean_conditions' },
    { name: 'medications.csv', key: 'medications', cleanTable: 'clean_medications' },
    { name: 'observations.csv', key: 'observations', cleanTable: 'clean_observations' },
  ];
  for (const f of files) {
    const loaded = loadedCounts[f.key];
    const kept = toNum((await queryRows(connection, `SELECT COUNT(*) AS cnt FROM ${f.cleanTable};`))[0].cnt);
    const rejected = toNum(
      (await queryRows(connection, `SELECT COUNT(*) AS cnt FROM rejects WHERE file = ${sqlLiteral(f.name)};`))[0].cnt
    );
    await connection.run(
      `INSERT INTO quality_summary VALUES (${sqlLiteral(f.name)}, ${loaded}, ${kept}, ${rejected});`
    );
  }

  const [condWarn] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM clean_conditions WHERE warn_stop_after_death;`
  );
  const [medWarn] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM clean_medications WHERE warn_stop_after_death;`
  );
  const [keptDeathCert] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM clean_observations WHERE kept_death_cert;`
  );
  const [unitAliased] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND unit_alias_applied;`
  );
  const [relabeled10834] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND relabeled_10834_0;`
  );
  const [relabeled33914] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND relabeled_33914_3;`
  );
  const [nullUnitCleared] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND null_string_unit_cleared;`
  );
  const [hba1cConverted] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM observations_flagged WHERE reject_reason IS NULL AND hba1c_converted_from_mmol_mol;`
  );
  const [metStopBeforeStart] = await queryRows(
    connection,
    `SELECT COUNT(*) AS cnt FROM medications_flagged WHERE reject_reason = 'stop_before_start' AND "DRUG_GENERIC" = 'metformin';`
  );

  await connection.run(`
    CREATE OR REPLACE TABLE quality_notes (
      kind VARCHAR,
      file VARCHAR,
      rule VARCHAR,
      count BIGINT
    );
  `);
  const notes = [
    ['detail', 'medications.csv', 'stop_before_start_metformin_only', toNum(metStopBeforeStart.cnt)],
    ['warning', 'conditions.csv', 'stop_after_deathdate', toNum(condWarn.cnt)],
    ['warning', 'medications.csv', 'stop_after_deathdate', toNum(medWarn.cnt)],
    ['kept', 'observations.csv', 'death_certificate_after_deathdate_69453-9', toNum(keptDeathCert.cnt)],
    ['normalize', 'observations.csv', 'unit_alias_[iU]/L_to_U/L', toNum(unitAliased.cnt)],
    ['normalize', 'observations.csv', 'relabel_10834-0_g/L_to_g/dL', toNum(relabeled10834.cnt)],
    ['assumption', 'observations.csv', 'relabel_33914-3_mL/min_to_mL/min/{1.73_m2}', toNum(relabeled33914.cnt)],
    ['normalize', 'observations.csv', 'literal_null_unit_cleared', toNum(nullUnitCleared.cnt)],
    ['normalize', 'observations.csv', 'convert_hba1c_mmol_mol_to_pct', toNum(hba1cConverted.cnt)],
  ];
  for (const [kind, file, rule, cnt] of notes) {
    await connection.run(
      `INSERT INTO quality_notes VALUES (${sqlLiteral(kind)}, ${sqlLiteral(file)}, ${sqlLiteral(rule)}, ${cnt});`
    );
  }
}

export async function runClean({ dataDir, dbPath, quiet = false }) {
  const todayIso = localTodayIso();

  const instance = await DuckDBInstance.create(dbPath);
  const connection = await instance.connect();
  await registerCleanHelpers(connection);
  await initAuditTables(connection);

  if (!quiet) {
    console.log(`Running Phase 2 ingest + clean (today = ${todayIso})`);
    console.log(`Database: ${dbPath}`);
  }

  const loadedCounts = await ingestAll(connection, dataDir);
  await cleanPatients(connection, todayIso);
  await cleanConditions(connection, todayIso);
  await cleanMedications(connection, todayIso);
  await cleanObservations(connection, todayIso);
  await saveQualityTables(connection, loadedCounts);
  if (!quiet) {
    await printReport(connection, loadedCounts);
  }
  connection.closeSync();
  instance.closeSync();
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  runClean(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
