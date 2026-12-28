import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { DuckDBInstance } from '@duckdb/node-api';
import { runClean } from './clean.js';
import { runPrivacy } from './privacy.js';
import { createGuard } from './guard.js';

const DEFAULT_DB_PATH = path.resolve('clinical.duckdb');
const DEFAULT_KEY_PATH = path.resolve('secret.key');
const DEFAULT_HISTORY_PATH = path.resolve('guard_history.json');
const DEFAULT_PORT = Number(process.env.PORT || 3001);

const ALLOWED_OPS = new Map([
  ['>', '>'],
  ['>=', '>='],
  ['<', '<'],
  ['<=', '<='],
  ['=', '='],
]);
const CODE_PATTERN = /^[A-Za-z0-9.-]{1,32}$/;
const DRUG_PATTERN = /^[A-Za-z0-9 ._-]{1,64}$/;

function parseArgs(argv) {
  const dataIdx = argv.indexOf('--data');
  const dbIdx = argv.indexOf('--db');
  const keyIdx = argv.indexOf('--key');
  const histIdx = argv.indexOf('--history');
  const portIdx = argv.indexOf('--port');
  const skipPipeline = argv.includes('--skip-pipeline');

  const dataDir = dataIdx !== -1 && argv[dataIdx + 1] ? path.resolve(argv[dataIdx + 1]) : null;
  const dbPath = dbIdx !== -1 && argv[dbIdx + 1] ? path.resolve(argv[dbIdx + 1]) : DEFAULT_DB_PATH;
  const keyPath = keyIdx !== -1 && argv[keyIdx + 1] ? path.resolve(argv[keyIdx + 1]) : DEFAULT_KEY_PATH;
  const historyPath = histIdx !== -1 && argv[histIdx + 1] ? path.resolve(argv[histIdx + 1]) : DEFAULT_HISTORY_PATH;
  const port = portIdx !== -1 && argv[portIdx + 1] ? Number(argv[portIdx + 1]) : DEFAULT_PORT;

  return { dataDir, dbPath, keyPath, historyPath, port, skipPipeline };
}

function toNum(v) {
  return typeof v === 'bigint' ? Number(v) : Number(v ?? 0);
}

// Validate fixed count filter payload strictly so no arbitrary SQL or columns can enter queries.
function validateCountBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object.' };
  }

  const allowedKeys = new Set(['diagnosisCode', 'drugName', 'lab']);
  for (const k of Object.keys(body)) {
    if (!allowedKeys.has(k)) {
      return { error: `Unknown filter field: ${k}` };
    }
  }

  const filters = {};

  if (body.diagnosisCode !== undefined && body.diagnosisCode !== null && body.diagnosisCode !== '') {
    if (typeof body.diagnosisCode !== 'string' || !CODE_PATTERN.test(body.diagnosisCode.trim())) {
      return { error: 'Invalid diagnosisCode.' };
    }
    filters.diagnosisCode = body.diagnosisCode.trim();
  }

  if (body.drugName !== undefined && body.drugName !== null && body.drugName !== '') {
    if (typeof body.drugName !== 'string' || !DRUG_PATTERN.test(body.drugName.trim())) {
      return { error: 'Invalid drugName.' };
    }
    filters.drugName = body.drugName.trim().toLowerCase();
  }

  if (body.lab !== undefined && body.lab !== null) {
    if (typeof body.lab !== 'object' || Array.isArray(body.lab)) {
      return { error: 'lab must be an object with code, op, and value.' };
    }
    const { code, op, value } = body.lab;
    if (typeof code !== 'string' || !CODE_PATTERN.test(code.trim())) {
      return { error: 'Invalid lab.code.' };
    }
    if (typeof op !== 'string' || !ALLOWED_OPS.has(op.trim())) {
      return { error: 'Invalid lab.op. Allowed: >, >=, <, <=, =.' };
    }
    const numVal = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numVal)) {
      return { error: 'Invalid lab.value; must be a finite number.' };
    }
    filters.lab = { code: code.trim(), op: ALLOWED_OPS.get(op.trim()), value: numVal };
  }

  if (!filters.diagnosisCode && !filters.drugName && !filters.lab) {
    return { error: 'Provide at least one filter: diagnosisCode, drugName, or lab.' };
  }

  return { filters };
}

function canonicalFilterKey(filters) {
  return JSON.stringify({
    diagnosisCode: filters.diagnosisCode ?? null,
    drugName: filters.drugName ?? null,
    lab: filters.lab ?? null,
  });
}

// Fetch the matching pseudonymized patient set for POST /api/count using parameterised SQL.
async function queryFilteredPatients(connection, filters) {
  const ctes = [];
  const joins = [];
  const params = [];

  if (filters.diagnosisCode) {
    ctes.push(
      `dx AS (SELECT DISTINCT "PATIENT_ID" FROM conditions WHERE "CODE" = ?::VARCHAR)`
    );
    params.push(filters.diagnosisCode);
    joins.push(`JOIN dx ON p."PATIENT_ID" = dx."PATIENT_ID"`);
  }

  if (filters.drugName) {
    ctes.push(
      `rx AS (SELECT DISTINCT "PATIENT_ID" FROM medications WHERE lower("DRUG_GENERIC") = ?::VARCHAR)`
    );
    params.push(filters.drugName);
    joins.push(`JOIN rx ON p."PATIENT_ID" = rx."PATIENT_ID"`);
  }

  if (filters.lab) {
    ctes.push(
      `lab AS (SELECT DISTINCT "PATIENT_ID" FROM observations WHERE "CODE" = ?::VARCHAR AND "VALUE_NUM" ${filters.lab.op} ?::DOUBLE)`
    );
    params.push(filters.lab.code, filters.lab.value);
    joins.push(`JOIN lab ON p."PATIENT_ID" = lab."PATIENT_ID"`);
  }

  const sql = `
    WITH ${ctes.join(',\n    ')}
    SELECT DISTINCT p."PATIENT_ID" AS pid
    FROM patients p
    ${joins.join('\n    ')};
  `;

  const reader = await connection.runAndReadAll(sql, params);
  return new Set(reader.getRowObjects().map((r) => r.pid));
}

async function queryFunnelSets(connection) {
  const dx = await connection.runAndReadAll(
    `SELECT DISTINCT "PATIENT_ID" AS pid FROM conditions WHERE "CODE" = '44054006';`
  );
  const rx = await connection.runAndReadAll(
    `WITH diabetic AS (
       SELECT DISTINCT "PATIENT_ID" FROM conditions WHERE "CODE" = '44054006'
     )
     SELECT DISTINCT m."PATIENT_ID" AS pid
     FROM medications m
     JOIN diabetic d ON m."PATIENT_ID" = d."PATIENT_ID"
     WHERE m."DRUG_GENERIC" = 'metformin' AND m."START" IS NOT NULL;`
  );
  const adult = await connection.runAndReadAll(
    `WITH diabetic AS (
       SELECT DISTINCT "PATIENT_ID" FROM conditions WHERE "CODE" = '44054006'
     ),
     first_met AS (
       SELECT "PATIENT_ID", MIN("START") AS first_start
       FROM medications
       WHERE "DRUG_GENERIC" = 'metformin' AND "START" IS NOT NULL
       GROUP BY "PATIENT_ID"
     )
     SELECT f."PATIENT_ID" AS pid
     FROM first_met f
     JOIN diabetic d ON f."PATIENT_ID" = d."PATIENT_ID"
     JOIN patients p ON f."PATIENT_ID" = p."PATIENT_ID"
     WHERE p."ADULT_AT_FIRST_METFORMIN" = true;`
  );
  const hba1c = await connection.runAndReadAll(
    `WITH diabetic AS (
       SELECT DISTINCT "PATIENT_ID" FROM conditions WHERE "CODE" = '44054006'
     ),
     first_met AS (
       SELECT "PATIENT_ID", MIN("START") AS first_start
       FROM medications
       WHERE "DRUG_GENERIC" = 'metformin' AND "START" IS NOT NULL
       GROUP BY "PATIENT_ID"
     ),
     eligible AS (
       SELECT f."PATIENT_ID", f.first_start
       FROM first_met f
       JOIN diabetic d ON f."PATIENT_ID" = d."PATIENT_ID"
       JOIN patients p ON f."PATIENT_ID" = p."PATIENT_ID"
       WHERE p."ADULT_AT_FIRST_METFORMIN" = true
     )
     SELECT DISTINCT e."PATIENT_ID" AS pid
     FROM eligible e
     JOIN observations o ON e."PATIENT_ID" = o."PATIENT_ID"
     WHERE o."CODE" = '4548-4'
       AND o."UNITS" = '%'
       AND o."VALUE_NUM" > 5.7
       AND o."DATE" > e.first_start;`
  );

  return [
    { step: 'diabetes', label: 'Diabetes (SNOMED 44054006)', set: new Set(dx.getRowObjects().map((r) => r.pid)) },
    { step: 'metformin', label: 'Took metformin', set: new Set(rx.getRowObjects().map((r) => r.pid)) },
    {
      step: 'adult_at_first_metformin',
      label: 'Adult (18+) at first metformin',
      set: new Set(adult.getRowObjects().map((r) => r.pid)),
    },
    {
      step: 'hba1c_above_5_7_later',
      label: 'HbA1c (4548-4, %) > 5.7 on later day',
      set: new Set(hba1c.getRowObjects().map((r) => r.pid)),
    },
  ];
}

// Compute a stable SHA-256 fingerprint of the current dataset (no raw PII).
// Used to reset guard history automatically when the data folder changes.
async function computeDatasetFingerprint(connection) {
  const counts = [];
  for (const t of ['patients', 'conditions', 'medications', 'observations', 'rejects']) {
    const r = await connection.runAndReadAll(`SELECT COUNT(*) AS cnt FROM "${t}";`);
    counts.push(`${t}:${toNum(r.getRowObjects()[0].cnt)}`);
  }
  const pidRows = (
    await connection.runAndReadAll(`SELECT "PATIENT_ID" AS pid FROM patients ORDER BY "PATIENT_ID" ASC;`)
  ).getRowObjects();
  const hash = crypto.createHash('sha256');
  hash.update(counts.join('|'));
  for (const r of pidRows) {
    hash.update('|');
    hash.update(r.pid);
  }
  return { totalPatients: pidRows.length, fingerprint: hash.digest('hex') };
}

export async function createApp({ dbPath, historyPath = DEFAULT_HISTORY_PATH }) {
  const instance = await DuckDBInstance.create(dbPath, { access_mode: 'READ_ONLY' });
  const connection = await instance.connect();
  const { totalPatients, fingerprint } = await computeDatasetFingerprint(connection);
  const guard = createGuard({
    minCellSize: 10,
    totalPatients,
    historyPath,
    datasetFingerprint: fingerprint,
  });
  const app = express();

  app.use(express.json({ limit: '16kb' }));

  app.post('/api/count', async (req, res) => {
    try {
      const { filters, error } = validateCountBody(req.body);
      if (error) {
        return res.status(400).json({ error });
      }
      const patientSet = await queryFilteredPatients(connection, filters);
      const verdict = guard.checkAndRecord(`count:${canonicalFilterKey(filters)}`, patientSet);
      if (!verdict.allowed) {
        return res.status(verdict.status).json({ error: verdict.error });
      }
      return res.json({ count: verdict.count });
    } catch (err) {
      console.error('Error in /api/count:', err.message);
      return res.status(500).json({ error: 'Internal server error.' });
    }
  });

  app.get('/api/research', async (_req, res) => {
    try {
      const stages = await queryFunnelSets(connection);
      const finalSet = stages[stages.length - 1].set;
      const verdict = guard.checkAndRecord('research:default', finalSet);
      if (!verdict.allowed) {
        return res.status(verdict.status).json({ error: verdict.error });
      }
      return res.json({
        count: verdict.count,
        description:
          'Patients with diabetes (SNOMED 44054006), age 18+ at first metformin START date, with HbA1c (4548-4, %) > 5.7 on a later calendar day.',
      });
    } catch (err) {
      console.error('Error in /api/research:', err.message);
      return res.status(500).json({ error: 'Internal server error.' });
    }
  });

  app.get('/api/funnel', async (_req, res) => {
    try {
      const stages = await queryFunnelSets(connection);
      const steps = guard.applyFunnelSuppression(stages);
      return res.json({ steps });
    } catch (err) {
      console.error('Error in /api/funnel:', err.message);
      return res.status(500).json({ error: 'Internal server error.' });
    }
  });

  app.get('/api/quality', async (_req, res) => {
    try {
      const tables = (await connection.runAndReadAll(`SHOW TABLES;`)).getRowObjects().map((r) => r.name);

      let files = [];
      if (tables.includes('quality_summary')) {
        const sumRows = (
          await connection.runAndReadAll(
            `SELECT file, loaded, kept, rejected FROM quality_summary ORDER BY file ASC;`
          )
        ).getRowObjects();
        files = sumRows.map((r) => ({
          file: r.file,
          loaded: toNum(r.loaded),
          kept: toNum(r.kept),
          rejected: toNum(r.rejected),
        }));
      }

      const reasonRows = (
        await connection.runAndReadAll(
          `SELECT file, reason, COUNT(*) AS cnt FROM rejects GROUP BY file, reason ORDER BY file ASC, cnt DESC, reason ASC;`
        )
      ).getRowObjects();
      const reasons = reasonRows.map((r) => ({
        file: r.file,
        reason: r.reason,
        count: toNum(r.cnt),
      }));

      let notes = [];
      if (tables.includes('quality_notes')) {
        const noteRows = (
          await connection.runAndReadAll(
            `SELECT kind, file, rule, count FROM quality_notes ORDER BY kind ASC, file ASC, rule ASC;`
          )
        ).getRowObjects();
        notes = noteRows.map((r) => ({
          kind: r.kind,
          file: r.file,
          rule: r.rule,
          count: toNum(r.count),
        }));
      }

      return res.json({ files, reasons, notes });
    } catch (err) {
      console.error('Error in /api/quality:', err.message);
      return res.status(500).json({ error: 'Internal server error.' });
    }
  });

  // Serve built React app if present.
  const clientDist = path.resolve('client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return { app, guard, close: () => { connection.closeSync(); instance.closeSync(); } };
}

// Ensure the React client is installed and built when client/dist is missing.
function ensureClientBuilt() {
  const clientDir = path.resolve('client');
  const clientDist = path.join(clientDir, 'dist', 'index.html');
  if (!fs.existsSync(clientDir) || fs.existsSync(clientDist)) return;

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  if (!fs.existsSync(path.join(clientDir, 'node_modules'))) {
    console.log('Installing client dependencies...');
    execSync(`${npmCmd} --prefix client install`, { stdio: 'inherit' });
  }
  console.log('Building client...');
  execSync(`${npmCmd} --prefix client run build`, { stdio: 'inherit' });
}

async function main() {
  const { dataDir, dbPath, keyPath, historyPath, port, skipPipeline } = parseArgs(process.argv.slice(2));

  ensureClientBuilt();

  if (!skipPipeline && dataDir) {
    console.log(`Running full pipeline from ${dataDir}...`);
    await runClean({ dataDir, dbPath, quiet: false });
    await runPrivacy({ dbPath, outPath: dbPath, keyPath });
  } else if (!fs.existsSync(dbPath)) {
    console.error('Usage: npm start -- --data <folder>');
    process.exit(1);
  }

  const { app } = await createApp({ dbPath, historyPath });
  app.listen(port, () => {
    console.log(`Clinical Data Platform API listening on http://localhost:${port}`);
  });
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
