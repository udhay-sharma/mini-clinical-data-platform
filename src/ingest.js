import fs from 'node:fs';
import path from 'node:path';

// Keep only columns needed by the platform.
// Drop PII columns (names, SSN, address, geo, etc.) as well as ENCOUNTER and PAYER at ingest.
const TABLE_SPECS = [
  {
    table: 'patients',
    filename: 'patients.csv',
    keepCols: ['Id', 'BIRTHDATE', 'DEATHDATE', 'RACE', 'ETHNICITY', 'GENDER'],
  },
  {
    table: 'conditions',
    filename: 'conditions.csv',
    keepCols: ['START', 'STOP', 'PATIENT', 'CODE', 'DESCRIPTION'],
  },
  {
    table: 'medications',
    filename: 'medications.csv',
    keepCols: ['START', 'STOP', 'PATIENT', 'CODE', 'DESCRIPTION', 'REASONCODE', 'REASONDESCRIPTION'],
  },
  {
    table: 'observations',
    filename: 'observations.csv',
    keepCols: ['DATE', 'PATIENT', 'CODE', 'DESCRIPTION', 'VALUE', 'UNITS', 'TYPE'],
  },
];

// Escape single quotes for DuckDB SQL string literals.
export function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

// Quote DuckDB identifiers safely so mixed-case CSV headers remain exact.
export function sqlIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

// Validate that all 4 required CSV files exist in the given data directory.
export function validateDataDir(dataDir) {
  for (const spec of TABLE_SPECS) {
    const filePath = path.join(dataDir, spec.filename);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing required file: ${spec.filename} in ${dataDir}`);
    }
  }
}

// Load each CSV with all columns forced to VARCHAR so nothing is silently coerced or dropped.
// Exact duplicates are detected across ALL original CSV columns BEFORE dropping any column,
// so dropping ENCOUNTER/PAYER never creates artificial duplicates.
// Preserves the 1-indexed CSV line number (header = line 1, first data row = line 2) as row_num.
// Drops PII, ENCOUNTER, and PAYER before materializing raw_<table>.
export async function ingestAll(connection, dataDir) {
  validateDataDir(dataDir);
  const loadedCounts = {};

  for (const spec of TABLE_SPECS) {
    const filePath = path.join(dataDir, spec.filename);
    const rawTable = `raw_${spec.table}`;
    const fullTemp = `tmp_full_${spec.table}`;

    // Stage all CSV columns transiently in a temp table to compute full-row exact duplicates.
    await connection.run(`
      CREATE OR REPLACE TEMP TABLE ${sqlIdent(fullTemp)} AS
      SELECT
        (row_number() OVER () + 1)::BIGINT AS row_num,
        *
      FROM read_csv(${sqlLiteral(filePath)}, all_varchar=true, header=true, auto_detect=true);
    `);

    const colReader = await connection.runAndReadAll(`DESCRIBE ${sqlIdent(fullTemp)};`);
    const allCsvCols = colReader
      .getRowObjects()
      .map((r) => r.column_name)
      .filter((c) => c !== 'row_num');
    const allColsSql = allCsvCols.map(sqlIdent).join(', ');
    const selectKeepCols = spec.keepCols.map((c) => `trim(${sqlIdent(c)}) AS ${sqlIdent(c)}`).join(', ');

    await connection.run(`
      CREATE OR REPLACE TABLE ${sqlIdent(rawTable)} AS
      SELECT
        row_num,
        (row_number() OVER (PARTITION BY ${allColsSql} ORDER BY row_num) > 1) AS is_raw_dup,
        ${selectKeepCols}
      FROM ${sqlIdent(fullTemp)};
    `);

    await connection.run(`DROP TABLE ${sqlIdent(fullTemp)};`);

    const reader = await connection.runAndReadAll(`SELECT COUNT(*) AS cnt FROM ${sqlIdent(rawTable)};`);
    loadedCounts[spec.table] = Number(reader.getRowObjects()[0].cnt);
  }

  return loadedCounts;
}
