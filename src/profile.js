import path from 'node:path';
import fs from 'node:fs';
import { DuckDBInstance } from '@duckdb/node-api';

const FILES = [
  { table: 'patients', filename: 'patients.csv', dateCols: ['BIRTHDATE', 'DEATHDATE'] },
  { table: 'conditions', filename: 'conditions.csv', dateCols: ['START', 'STOP'] },
  { table: 'medications', filename: 'medications.csv', dateCols: ['START', 'STOP'] },
  { table: 'observations', filename: 'observations.csv', dateCols: ['DATE'] },
];

function parseArgs(argv) {
  const idx = argv.indexOf('--data');
  if (idx === -1 || !argv[idx + 1]) {
    console.error('Usage: node src/profile.js --data <folder>');
    process.exit(1);
  }
  return path.resolve(argv[idx + 1]);
}

// Escape single quotes for DuckDB SQL string literals.
function sqlLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

// Quote DuckDB identifiers safely so odd CSV headers do not break queries.
function sqlIdent(name) {
  return `"${name.replaceAll('"', '""')}"`;
}

// Format today's local calendar date (YYYY-MM-DD) without timezone conversion.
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

function toNum(val) {
  return typeof val === 'bigint' ? Number(val) : Number(val ?? 0);
}

// Register a SQL macro that parses calendar dates as written (no timezone shifts).
async function registerHelpers(connection) {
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

  // Map raw date strings to safe format labels so raw values are never printed.
  await connection.run(`
    CREATE OR REPLACE MACRO date_format_label(s) AS (
      CASE
        WHEN s IS NULL OR trim(s) = '' THEN '<blank>'
        WHEN regexp_matches(trim(s), '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') THEN 'YYYY-MM-DD'
        WHEN regexp_matches(trim(s), '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$') THEN 'YYYY-MM-DDTHH:MM:SSZ'
        WHEN regexp_matches(trim(s), '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]+Z$') THEN 'YYYY-MM-DDTHH:MM:SS.sssZ'
        WHEN regexp_matches(trim(s), '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$') THEN 'YYYY-MM-DD HH:MM:SS'
        WHEN regexp_matches(trim(s), '^[0-9]{4}/[0-9]{2}/[0-9]{2}$') THEN 'YYYY/MM/DD'
        WHEN regexp_matches(trim(s), '^[0-9]{2}/[0-9]{2}/[0-9]{4}$') THEN 'DD/MM/YYYY or MM/DD/YYYY'
        WHEN regexp_matches(trim(s), '^[0-9]{2}-[0-9]{2}-[0-9]{4}$') THEN 'DD-MM-YYYY or MM-DD-YYYY'
        ELSE 'other:' || regexp_replace(regexp_replace(trim(s), '[0-9]', 'd', 'g'), '[A-Za-z]', 'a', 'g')
      END
    );
  `);
}

// Load every column as VARCHAR so malformed values never get silently coerced or dropped.
async function loadCsvAsText(connection, table, filePath) {
  await connection.run(`
    CREATE OR REPLACE TABLE ${sqlIdent(table)} AS
    SELECT * FROM read_csv(${sqlLiteral(filePath)}, all_varchar=true, header=true, auto_detect=true);
  `);
}

async function getColumns(connection, table) {
  const rows = await queryRows(connection, `DESCRIBE ${sqlIdent(table)};`);
  return rows.map((r) => r.column_name);
}

async function getRowCounts(connection, table, columns) {
  const colList = columns.map(sqlIdent).join(', ');
  const [row] = await queryRows(
    connection,
    `SELECT COUNT(*) AS total, COUNT(*) - COUNT(DISTINCT (${colList})) AS duplicates FROM ${sqlIdent(table)};`
  );
  // DuckDB's COUNT(DISTINCT (col1, col2, ...)) ignores rows that are all NULL,
  // so use a subquery GROUP BY when measuring exact duplicate rows.
  const [dupRow] = await queryRows(
    connection,
    `SELECT COALESCE(SUM(c - 1), 0) AS exact_dups
     FROM (SELECT COUNT(*) AS c FROM ${sqlIdent(table)} GROUP BY ${colList});`
  );
  return { total: toNum(row.total), exactDuplicates: toNum(dupRow.exact_dups) };
}

async function getBlankCounts(connection, table, columns) {
  const exprs = columns.map(
    (c) => `COUNT(*) FILTER (WHERE ${sqlIdent(c)} IS NULL OR trim(${sqlIdent(c)}) = '') AS ${sqlIdent(c)}`
  );
  const [row] = await queryRows(connection, `SELECT ${exprs.join(', ')} FROM ${sqlIdent(table)};`);
  const result = {};
  for (const c of columns) {
    result[c] = toNum(row[c]);
  }
  return result;
}

async function getDateFormats(connection, table, dateCols) {
  const formats = {};
  for (const col of dateCols) {
    const rows = await queryRows(
      connection,
      `SELECT date_format_label(${sqlIdent(col)}) AS fmt, COUNT(*) AS cnt
       FROM ${sqlIdent(table)}
       WHERE ${sqlIdent(col)} IS NOT NULL AND trim(${sqlIdent(col)}) <> ''
       GROUP BY fmt
       ORDER BY cnt DESC, fmt ASC;`
    );
    formats[col] = rows.map((r) => ({ format: r.fmt, count: toNum(r.cnt) }));
  }
  return formats;
}

async function getMissingPatients(connection, table) {
  const [row] = await queryRows(
    connection,
    `SELECT
       COUNT(*) AS missing_rows,
       COUNT(DISTINCT trim(t."PATIENT")) AS missing_distinct_patients
     FROM ${sqlIdent(table)} t
     LEFT JOIN patients p ON trim(t."PATIENT") = trim(p."Id")
     WHERE t."PATIENT" IS NOT NULL AND trim(t."PATIENT") <> '' AND p."Id" IS NULL;`
  );
  return {
    missingRows: toNum(row.missing_rows),
    missingDistinctPatients: toNum(row.missing_distinct_patients),
  };
}

async function getImpossibleDates(connection, table, dateCols, todayIso) {
  const checks = [];

  for (const col of dateCols) {
    const [row] = await queryRows(
      connection,
      `SELECT
         COUNT(*) FILTER (WHERE trim(${sqlIdent(col)}) <> '' AND parse_cal_date(${sqlIdent(col)}) IS NULL) AS unparseable,
         COUNT(*) FILTER (WHERE parse_cal_date(${sqlIdent(col)}) > DATE ${sqlLiteral(todayIso)}) AS in_future
       FROM ${sqlIdent(table)};`
    );
    checks.push({
      check: `${col} unparseable (non-blank)`,
      count: toNum(row.unparseable),
    });
    checks.push({
      check: `${col} in future (after ${todayIso})`,
      count: toNum(row.in_future),
    });
  }

  if (table === 'patients') {
    const [row] = await queryRows(
      connection,
      `SELECT COUNT(*) AS cnt
       FROM patients
       WHERE parse_cal_date("BIRTHDATE") IS NOT NULL
         AND parse_cal_date("DEATHDATE") IS NOT NULL
         AND parse_cal_date("DEATHDATE") < parse_cal_date("BIRTHDATE");`
    );
    checks.push({ check: 'DEATHDATE before BIRTHDATE', count: toNum(row.cnt) });
    return checks;
  }

  if (dateCols.includes('START') && dateCols.includes('STOP')) {
    const [row] = await queryRows(
      connection,
      `SELECT COUNT(*) AS cnt
       FROM ${sqlIdent(table)}
       WHERE parse_cal_date("START") IS NOT NULL
         AND parse_cal_date("STOP") IS NOT NULL
         AND parse_cal_date("STOP") < parse_cal_date("START");`
    );
    checks.push({ check: 'STOP before START', count: toNum(row.cnt) });
  }

  for (const col of dateCols) {
    const [row] = await queryRows(
      connection,
      `SELECT
         COUNT(*) FILTER (
           WHERE parse_cal_date(t.${sqlIdent(col)}) IS NOT NULL
             AND parse_cal_date(p."BIRTHDATE") IS NOT NULL
             AND parse_cal_date(t.${sqlIdent(col)}) < parse_cal_date(p."BIRTHDATE")
         ) AS before_birth,
         COUNT(*) FILTER (
           WHERE parse_cal_date(t.${sqlIdent(col)}) IS NOT NULL
             AND parse_cal_date(p."DEATHDATE") IS NOT NULL
             AND parse_cal_date(t.${sqlIdent(col)}) > parse_cal_date(p."DEATHDATE")
         ) AS after_death
       FROM ${sqlIdent(table)} t
       JOIN patients p ON trim(t."PATIENT") = trim(p."Id");`
    );
    checks.push({ check: `${col} before BIRTHDATE`, count: toNum(row.before_birth) });
    checks.push({ check: `${col} after DEATHDATE`, count: toNum(row.after_death) });
  }

  return checks;
}

async function getObservationUnits(connection) {
  const rows = await queryRows(
    connection,
    `SELECT
       COALESCE(NULLIF(trim("CODE"), ''), '<blank>') AS code,
       COALESCE(NULLIF(trim("UNITS"), ''), '<blank>') AS units,
       COUNT(*) AS cnt
     FROM observations
     GROUP BY code, units
     ORDER BY code ASC, cnt DESC, units ASC;`
  );
  return rows.map((r) => ({ code: r.code, units: r.units, count: toNum(r.cnt) }));
}

async function getNonNumericHba1c(connection) {
  const rows = await queryRows(
    connection,
    `SELECT
       trim("VALUE") AS val,
       COUNT(*) AS cnt
     FROM observations
     WHERE trim("CODE") = '4548-4'
       AND "VALUE" IS NOT NULL
       AND trim("VALUE") <> ''
       AND try_cast(trim("VALUE") AS DOUBLE) IS NULL
     GROUP BY val
     ORDER BY cnt DESC, val ASC;`
  );
  return rows.map((r) => ({ value: r.val, count: toNum(r.cnt) }));
}

async function main() {
  const dataDir = parseArgs(process.argv.slice(2));
  const todayIso = localTodayIso();

  for (const file of FILES) {
    const fullPath = path.join(dataDir, file.filename);
    if (!fs.existsSync(fullPath)) {
      console.error(`Missing file: ${file.filename} in ${dataDir}`);
      process.exit(1);
    }
  }

  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  await registerHelpers(connection);

  console.log(`Data profile (today = ${todayIso})`);
  console.log('='.repeat(60));

  for (const file of FILES) {
    const fullPath = path.join(dataDir, file.filename);
    await loadCsvAsText(connection, file.table, fullPath);
  }

  for (const file of FILES) {
    const columns = await getColumns(connection, file.table);
    const { total, exactDuplicates } = await getRowCounts(connection, file.table, columns);
    const blanks = await getBlankCounts(connection, file.table, columns);
    const presentDateCols = file.dateCols.filter((c) => columns.includes(c));
    const dateFormats = await getDateFormats(connection, file.table, presentDateCols);
    const impossibleDates = await getImpossibleDates(connection, file.table, presentDateCols, todayIso);

    console.log(`\n## ${file.filename}`);
    console.log(`Rows: ${total}`);
    console.log(`Columns (${columns.length}): ${columns.join(', ')}`);
    console.log(`Exact duplicate rows: ${exactDuplicates}`);

    console.log('Blank counts per column:');
    for (const c of columns) {
      console.log(`  - ${c}: ${blanks[c]}`);
    }

    console.log('Date formats found:');
    for (const col of presentDateCols) {
      const list = dateFormats[col];
      if (list.length === 0) {
        console.log(`  - ${col}: (none)`);
      } else {
        for (const item of list) {
          console.log(`  - ${col}: ${item.format} (${item.count})`);
        }
      }
    }

    if (file.table !== 'patients' && columns.includes('PATIENT')) {
      const missing = await getMissingPatients(connection, file.table);
      console.log(
        `Missing patient references: ${missing.missingRows} rows (${missing.missingDistinctPatients} distinct missing IDs)`
      );
    }

    console.log('Impossible dates:');
    for (const item of impossibleDates) {
      console.log(`  - ${item.check}: ${item.count}`);
    }

    if (file.table === 'observations') {
      const units = await getObservationUnits(connection);
      console.log(`\nUnits per LOINC code (${units.length} code/unit pairs):`);
      for (const u of units) {
        console.log(`  - ${u.code} | ${u.units}: ${u.count}`);
      }

      const nonNumeric = await getNonNumericHba1c(connection);
      const totalNonNumeric = nonNumeric.reduce((acc, r) => acc + r.count, 0);
      console.log(`\nNon-numeric values for LOINC 4548-4: ${totalNonNumeric} rows`);
      for (const item of nonNumeric) {
        console.log(`  - "${item.value}": ${item.count}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
