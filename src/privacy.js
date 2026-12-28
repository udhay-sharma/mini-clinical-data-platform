import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { sqlIdent, sqlLiteral } from './ingest.js';

const DEFAULT_KEY_PATH = path.resolve('secret.key');
const DEFAULT_DB_PATH = path.resolve('clinical.duckdb');

function parseArgs(argv) {
  const dbIdx = argv.indexOf('--db');
  const outIdx = argv.indexOf('--out');
  const keyIdx = argv.indexOf('--key');
  const dbPath = dbIdx !== -1 && argv[dbIdx + 1] ? path.resolve(argv[dbIdx + 1]) : DEFAULT_DB_PATH;
  const outPath = outIdx !== -1 && argv[outIdx + 1] ? path.resolve(argv[outIdx + 1]) : dbPath;
  const keyPath = keyIdx !== -1 && argv[keyIdx + 1] ? path.resolve(argv[keyIdx + 1]) : DEFAULT_KEY_PATH;
  return { dbPath, outPath, keyPath };
}

// Create the HMAC secret once and store it in a gitignored local .key file; reuse on later runs.
export function loadOrCreateSecretKey(keyPath = DEFAULT_KEY_PATH) {
  if (fs.existsSync(keyPath)) {
    const existing = fs.readFileSync(keyPath, 'utf8').trim();
    if (existing.length < 32) {
      throw new Error(`Secret key file ${keyPath} is too short; expected hex key.`);
    }
    return Buffer.from(existing, 'hex');
  }
  const secret = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, `${secret.toString('hex')}\n`, { encoding: 'utf8', mode: 0o600 });
  return secret;
}

// Deterministic HMAC-SHA256 pseudonym for a patient ID.
export function pseudonymizeId(secret, rawId) {
  return crypto.createHmac('sha256', secret).update(String(rawId)).digest('hex');
}

// Deterministic per-patient date offset in [-180, -1] U [1, 180] (never 0) derived from HMAC.
export function dateOffsetDays(secret, rawId) {
  const digest = crypto.createHmac('sha256', secret).update(`date_shift:${rawId}`).digest();
  const bucket = digest.readUInt32BE(0) % 360;
  return bucket < 180 ? bucket - 180 : bucket - 179;
}

async function queryRows(connection, sql) {
  const reader = await connection.runAndReadAll(sql);
  return reader.getRowObjects();
}

function toNum(v) {
  return typeof v === 'bigint' ? Number(v) : Number(v ?? 0);
}

// Compute the research answer on a given schema prefix ('clean_' or '') using calendar dates.
async function computeCohortCount(connection, tablePrefix, { useAdultFlag }) {
  const pTable = `${tablePrefix}patients`;
  const cTable = `${tablePrefix}conditions`;
  const mTable = `${tablePrefix}medications`;
  const oTable = `${tablePrefix}observations`;
  const idCol = tablePrefix === 'clean_' ? '"Id"' : '"PATIENT_ID"';

  const adultCheck = useAdultFlag
    ? `JOIN ${pTable} p ON f."PATIENT" = p.${idCol} WHERE p."ADULT_AT_FIRST_METFORMIN" = true`
    : `JOIN ${pTable} p ON f."PATIENT" = p.${idCol} WHERE f.first_start >= (p."BIRTHDATE" + INTERVAL 18 YEAR)::DATE`;

  const [row] = await queryRows(
    connection,
    `WITH diabetic AS (
       SELECT DISTINCT ${tablePrefix === 'clean_' ? '"PATIENT"' : '"PATIENT_ID" AS "PATIENT"'}
       FROM ${cTable}
       WHERE "CODE" = '44054006'
     ),
     first_metformin AS (
       SELECT ${tablePrefix === 'clean_' ? '"PATIENT"' : '"PATIENT_ID" AS "PATIENT"'}, MIN("START") AS first_start
       FROM ${mTable}
       WHERE "DRUG_GENERIC" = 'metformin' AND "START" IS NOT NULL
       GROUP BY 1
     ),
     adults_on_metformin AS (
       SELECT f."PATIENT", f.first_start
       FROM first_metformin f
       JOIN diabetic d ON f."PATIENT" = d."PATIENT"
       ${adultCheck}
     ),
     qualifying_hba1c AS (
       SELECT DISTINCT a."PATIENT"
       FROM adults_on_metformin a
       JOIN ${oTable} o ON a."PATIENT" = o.${tablePrefix === 'clean_' ? '"PATIENT"' : '"PATIENT_ID"'}
       WHERE o."CODE" = '4548-4'
         AND o."UNITS" = '%'
         AND o."VALUE_NUM" > 5.7
         AND o."DATE" > a.first_start
     )
     SELECT COUNT(*) AS cohort_count FROM qualifying_hba1c;`
  );

  return toNum(row.cohort_count);
}

// Build a transient mapping table inside the source connection (raw_id -> pseudonym, offset_days).
// This table is NEVER written into the fresh output database.
async function buildPatientMap(connection, secret) {
  const rows = await queryRows(connection, `SELECT "Id" FROM clean_patients ORDER BY "Id";`);

  await connection.run(`
    CREATE OR REPLACE TEMP TABLE tmp_patient_map (
      raw_id VARCHAR,
      pseudo_id VARCHAR,
      offset_days INTEGER
    );
  `);

  const batchSize = 500;
  for (let i = 0; i < rows.length; i += batchSize) {
    const slice = rows.slice(i, i + batchSize);
    const values = slice
      .map((r) => {
        const rawId = r.Id;
        const pseudo = pseudonymizeId(secret, rawId);
        const offset = dateOffsetDays(secret, rawId);
        return `(${sqlLiteral(rawId)}, ${sqlLiteral(pseudo)}, ${offset})`;
      })
      .join(', ');
    await connection.run(`INSERT INTO tmp_patient_map VALUES ${values};`);
  }

  return rows.length;
}

// Write only pseudonymized, date-shifted tables and the ID-free rejects table into a fresh DB file.
// Using a brand-new database file guarantees no freed pages from raw/clean tables linger on disk.
async function writeFreshPrivacyDb(srcConnection, freshDbPath) {
  if (fs.existsSync(freshDbPath)) {
    fs.unlinkSync(freshDbPath);
  }

  // Attach fresh DB so DuckDB copies transformed rows directly without staging raw IDs on disk.
  await srcConnection.run(`ATTACH ${sqlLiteral(freshDbPath)} AS out_db;`);

  // Compute adult_at_first_metformin BEFORE shifting dates.
  await srcConnection.run(`
    CREATE TABLE out_db.patients AS
    WITH first_met AS (
      SELECT "PATIENT", MIN("START") AS first_start
      FROM clean_medications
      WHERE "DRUG_GENERIC" = 'metformin' AND "START" IS NOT NULL
      GROUP BY "PATIENT"
    )
    SELECT
      mp.pseudo_id AS "PATIENT_ID",
      (p."BIRTHDATE" + mp.offset_days)::DATE AS "BIRTHDATE",
      CASE WHEN p."DEATHDATE" IS NULL THEN NULL ELSE (p."DEATHDATE" + mp.offset_days)::DATE END AS "DEATHDATE",
      p."RACE",
      p."ETHNICITY",
      p."GENDER",
      CASE
        WHEN fm.first_start IS NULL THEN NULL
        ELSE (fm.first_start >= (p."BIRTHDATE" + INTERVAL 18 YEAR)::DATE)
      END AS "ADULT_AT_FIRST_METFORMIN"
    FROM clean_patients p
    JOIN tmp_patient_map mp ON p."Id" = mp.raw_id
    LEFT JOIN first_met fm ON p."Id" = fm."PATIENT";
  `);

  await srcConnection.run(`
    CREATE TABLE out_db.conditions AS
    SELECT
      mp.pseudo_id AS "PATIENT_ID",
      (c."START" + mp.offset_days)::DATE AS "START",
      CASE WHEN c."STOP" IS NULL THEN NULL ELSE (c."STOP" + mp.offset_days)::DATE END AS "STOP",
      c."CODE",
      c."DESCRIPTION",
      c.warn_stop_after_death
    FROM clean_conditions c
    JOIN tmp_patient_map mp ON c."PATIENT" = mp.raw_id;
  `);

  await srcConnection.run(`
    CREATE TABLE out_db.medications AS
    SELECT
      mp.pseudo_id AS "PATIENT_ID",
      (m."START" + mp.offset_days)::DATE AS "START",
      CASE WHEN m."STOP" IS NULL THEN NULL ELSE (m."STOP" + mp.offset_days)::DATE END AS "STOP",
      m."CODE",
      m."DESCRIPTION",
      m."DRUG_GENERIC",
      m."REASONCODE",
      m."REASONDESCRIPTION",
      m.warn_stop_after_death
    FROM clean_medications m
    JOIN tmp_patient_map mp ON m."PATIENT" = mp.raw_id;
  `);

  await srcConnection.run(`
    CREATE TABLE out_db.observations AS
    SELECT
      mp.pseudo_id AS "PATIENT_ID",
      (o."DATE" + mp.offset_days)::DATE AS "DATE",
      o."CODE",
      o."DESCRIPTION",
      o."VALUE",
      o."VALUE_NUM",
      o."UNITS",
      o."TYPE",
      o.kept_death_cert
    FROM clean_observations o
    JOIN tmp_patient_map mp ON o."PATIENT" = mp.raw_id;
  `);

  await srcConnection.run(`
    CREATE TABLE out_db.rejects AS
    SELECT file, row_num, reason
    FROM rejects;
  `);

  const hasQuality = (await queryRows(srcConnection, `SHOW TABLES;`)).some((r) => r.name === 'quality_summary');
  if (hasQuality) {
    await srcConnection.run(`
      CREATE TABLE out_db.quality_summary AS
      SELECT file, loaded, kept, rejected FROM quality_summary;
    `);
  }
  const hasNotes = (await queryRows(srcConnection, `SHOW TABLES;`)).some((r) => r.name === 'quality_notes');
  if (hasNotes) {
    await srcConnection.run(`
      CREATE TABLE out_db.quality_notes AS
      SELECT kind, file, rule, count FROM quality_notes;
    `);
  }

  await srcConnection.run(`CHECKPOINT out_db;`);
  await srcConnection.run(`DETACH out_db;`);
}

// Drop raw and pre-privacy tables from the source connection and checkpoint before closing.
async function dropPrePrivacyTables(srcConnection) {
  const dropTables = [
    'raw_patients',
    'raw_conditions',
    'raw_medications',
    'raw_observations',
    'clean_patients',
    'clean_conditions',
    'clean_medications',
    'clean_observations',
    'rejects',
    'quality_summary',
    'quality_notes',
  ];
  for (const t of dropTables) {
    await srcConnection.run(`DROP TABLE IF EXISTS ${sqlIdent(t)};`);
  }
  await srcConnection.run(`CHECKPOINT;`);
}

export async function runPrivacy({ dbPath, outPath, keyPath }) {
  const secret = loadOrCreateSecretKey(keyPath);
  const tmpFreshPath = `${outPath}.privacy_tmp.duckdb`;
  if (fs.existsSync(tmpFreshPath)) {
    fs.unlinkSync(tmpFreshPath);
  }

  const srcInstance = await DuckDBInstance.create(dbPath);
  const srcConn = await srcInstance.connect();

  const beforeCount = await computeCohortCount(srcConn, 'clean_', { useAdultFlag: false });
  const patientCount = await buildPatientMap(srcConn, secret);

  const [offsetStats] = await queryRows(
    srcConn,
    `SELECT
       MIN(offset_days) AS min_off,
       MAX(offset_days) AS max_off,
       COUNT(*) FILTER (WHERE offset_days = 0) AS zero_off
     FROM tmp_patient_map;`
  );

  await writeFreshPrivacyDb(srcConn, tmpFreshPath);
  await dropPrePrivacyTables(srcConn);
  srcConn.closeSync();
  srcInstance.closeSync();

  // Replace destination DB with the brand-new file so no deleted raw pages remain on disk.
  if (path.resolve(outPath) === path.resolve(dbPath) && fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath);
  }
  fs.renameSync(tmpFreshPath, outPath);

  // Verify the fresh output DB directly and compute post-privacy cohort count.
  const outInstance = await DuckDBInstance.create(outPath);
  const outConn = await outInstance.connect();
  const afterCount = await computeCohortCount(outConn, '', { useAdultFlag: true });
  const tableRows = await queryRows(outConn, `SHOW TABLES;`);
  const tableNames = tableRows.map((r) => r.name);

  const [adultFlagStats] = await queryRows(
    outConn,
    `SELECT
       COUNT(*) FILTER (WHERE "ADULT_AT_FIRST_METFORMIN" = true) AS adult_true,
       COUNT(*) FILTER (WHERE "ADULT_AT_FIRST_METFORMIN" = false) AS adult_false,
       COUNT(*) FILTER (WHERE "ADULT_AT_FIRST_METFORMIN" IS NULL) AS adult_null
     FROM patients;`
  );

  await outConn.run(`CHECKPOINT;`);
  outConn.closeSync();
  outInstance.closeSync();

  console.log('=== Phase 3 Privacy Pipeline ===');
  console.log(`Key file: ${keyPath} (gitignored)`);
  console.log(`Output DB: ${outPath}`);
  console.log(`Patients pseudonymized: ${patientCount}`);
  console.log(
    `Date shift range: ${toNum(offsetStats.min_off)} to ${toNum(offsetStats.max_off)} days (zero offsets: ${toNum(offsetStats.zero_off)})`
  );
  console.log(
    `ADULT_AT_FIRST_METFORMIN flag: true=${toNum(adultFlagStats.adult_true)}, false=${toNum(adultFlagStats.adult_false)}, null=${toNum(adultFlagStats.adult_null)}`
  );
  console.log(`Tables in final DB: ${tableNames.join(', ')}`);
  console.log(`Research answer before shifting: ${beforeCount}`);
  console.log(`Research answer after shifting:  ${afterCount}`);

  if (beforeCount !== afterCount) {
    throw new Error(`Research answer mismatch after privacy transform: ${beforeCount} != ${afterCount}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  runPrivacy(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
