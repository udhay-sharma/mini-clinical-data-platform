import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { DuckDBInstance } from '@duckdb/node-api';

function parseArgs(argv) {
  const dataIdx = argv.indexOf('--data');
  const dbIdx = argv.indexOf('--db');
  const expIdx = argv.indexOf('--expected');
  if (dataIdx === -1 || !argv[dataIdx + 1]) {
    console.error('Usage: node tests/test_privacy.js --data <folder> [--db <file.duckdb>] [--expected <count>]');
    process.exit(1);
  }
  const dbPath = dbIdx !== -1 && argv[dbIdx + 1] ? path.resolve(argv[dbIdx + 1]) : path.resolve('clinical.duckdb');
  const expected = expIdx !== -1 && argv[expIdx + 1] !== undefined ? Number(argv[expIdx + 1]) : null;
  return { dataDir: path.resolve(argv[dataIdx + 1]), dbPath, expected };
}

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

// Collect raw patient IDs, SSNs, and names strictly in memory to verify they never leak.
async function loadSensitiveTokens(dataDir) {
  const rl = readline.createInterface({
    input: fs.createReadStream(path.join(dataDir, 'patients.csv'), { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  const ids = new Set();
  const ssns = new Set();
  const fullNames = new Set();
  let index = null;

  for await (const line of rl) {
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (!index) {
      index = Object.fromEntries(cols.map((n, i) => [n.trim(), i]));
      continue;
    }
    const id = (cols[index.Id] ?? '').trim();
    const ssn = (cols[index.SSN] ?? '').trim();
    const first = (cols[index.FIRST] ?? '').trim();
    const last = (cols[index.LAST] ?? '').trim();
    if (id) ids.add(id);
    if (ssn) ssns.add(ssn);
    if (first && last) fullNames.add(`${first} ${last}`);
    if (first && first.length >= 4) fullNames.add(first);
    if (last && last.length >= 4) fullNames.add(last);
  }

  return { ids, ssns, fullNames };
}

async function queryRows(connection, sql) {
  const reader = await connection.runAndReadAll(sql);
  return reader.getRowObjects();
}

async function main() {
  const { dataDir, dbPath, expected } = parseArgs(process.argv.slice(2));
  const { ids, ssns, fullNames } = await loadSensitiveTokens(dataDir);

  const instance = await DuckDBInstance.create(dbPath, { access_mode: 'READ_ONLY' });
  const conn = await instance.connect();

  // 1. Confirm no raw or pre-privacy tables exist.
  const tables = (await queryRows(conn, `SHOW TABLES;`)).map((r) => r.name);
  const forbiddenTables = tables.filter((t) => t.startsWith('raw_') || t.startsWith('clean_') || t.includes('map'));
  if (forbiddenTables.length > 0) {
    throw new Error(`FAIL: pre-privacy tables remain in DB: ${forbiddenTables.join(', ')}`);
  }
  console.log(`PASS: only final tables exist (${tables.join(', ')}).`);

  // 2. Confirm cohort count using pseudonymized/shifted tables + ADULT_AT_FIRST_METFORMIN flag.
  const [cohortRow] = await queryRows(
    conn,
    `WITH diabetic AS (
       SELECT DISTINCT "PATIENT_ID" FROM conditions WHERE "CODE" = '44054006'
     ),
     first_metformin AS (
       SELECT "PATIENT_ID", MIN("START") AS first_start
       FROM medications
       WHERE "DRUG_GENERIC" = 'metformin' AND "START" IS NOT NULL
       GROUP BY "PATIENT_ID"
     ),
     eligible AS (
       SELECT f."PATIENT_ID", f.first_start
       FROM first_metformin f
       JOIN diabetic d ON f."PATIENT_ID" = d."PATIENT_ID"
       JOIN patients p ON f."PATIENT_ID" = p."PATIENT_ID"
       WHERE p."ADULT_AT_FIRST_METFORMIN" = true
     )
     SELECT COUNT(DISTINCT e."PATIENT_ID") AS cnt
     FROM eligible e
     JOIN observations o ON e."PATIENT_ID" = o."PATIENT_ID"
     WHERE o."CODE" = '4548-4'
       AND o."UNITS" = '%'
       AND o."VALUE_NUM" > 5.7
       AND o."DATE" > e.first_start;`
  );
  const cohortCount = Number(cohortRow.cnt);
  if (expected !== null && cohortCount !== expected) {
    throw new Error(`FAIL: post-privacy cohort count (${cohortCount}) != expected (${expected}).`);
  }
  console.log(`PASS: post-privacy cohort count = ${cohortCount}.`);

  // 3. Confirm no original ID appears in any table's PATIENT_ID column.
  let tableIdLeaks = 0;
  for (const t of ['patients', 'conditions', 'medications', 'observations']) {
    const pidRows = await queryRows(conn, `SELECT DISTINCT "PATIENT_ID" FROM "${t}";`);
    for (const r of pidRows) {
      if (ids.has(r.PATIENT_ID)) tableIdLeaks++;
    }
  }
  if (tableIdLeaks > 0) {
    throw new Error(`FAIL: found ${tableIdLeaks} original patient ID leaks in output tables.`);
  }
  console.log(`PASS: 0 original patient IDs in any output table.`);

  // 4. Confirm no SSN or original ID appears in rejects table.
  const rejectRows = await queryRows(conn, `SELECT file, reason FROM rejects;`);
  for (const r of rejectRows) {
    const combined = `${r.file} ${r.reason}`;
    for (const id of ids) {
      if (combined.includes(id)) throw new Error('FAIL: original patient ID leaked in rejects table.');
    }
    for (const ssn of ssns) {
      if (combined.includes(ssn)) throw new Error('FAIL: SSN leaked in rejects table.');
    }
  }
  console.log(`PASS: 0 original IDs or SSNs in rejects table.`);

  conn.closeSync();
  instance.closeSync();

  // 5. Scan raw binary bytes of the final DuckDB file in fast single-pass regex/pattern checks.
  // Checking UUID/SSN shaped patterns first avoids O(N * file_size) substring scans on large DBs.
  const dbBytes = fs.readFileSync(dbPath).toString('latin1');
  let rawIdHits = 0;
  const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  for (const m of dbBytes.matchAll(uuidRegex)) {
    if (ids.has(m[0]) || ids.has(m[0].toLowerCase())) rawIdHits++;
  }
  let rawSsnHits = 0;
  const ssnRegex = /\b\d{3}-\d{2}-\d{4}\b/g;
  for (const m of dbBytes.matchAll(ssnRegex)) {
    if (ssns.has(m[0])) rawSsnHits++;
  }
  let rawFullNameHits = 0;
  const namePairRegex = /\b([A-Z][a-z]+\d* [A-Z][a-z]+\d*)\b/g;
  const fullOnly = new Set([...fullNames].filter((n) => n.includes(' ')));
  for (const m of dbBytes.matchAll(namePairRegex)) {
    if (fullOnly.has(m[1])) rawFullNameHits++;
  }

  if (rawIdHits > 0 || rawSsnHits > 0 || rawFullNameHits > 0) {
    throw new Error(
      `FAIL: raw DB file contains sensitive data (ids=${rawIdHits}, ssns=${rawSsnHits}, fullNames=${rawFullNameHits}).`
    );
  }
  console.log(
    `PASS: raw DB file scan clean (checked ${ids.size} IDs, ${ssns.size} SSNs, ${fullOnly.size} full names: 0 hits).`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
