import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuard } from '../src/guard.js';
import { runClean } from '../src/clean.js';
import { runPrivacy } from '../src/privacy.js';
import { createApp } from '../src/server.js';

// Build a synthetic 4-CSV dataset in a temp directory so test_api.js never needs clinical.duckdb.
function writeSyntheticFixture(dir) {
  const patients = [
    'Id,BIRTHDATE,DEATHDATE,SSN,DRIVERS,PASSPORT,PREFIX,FIRST,LAST,SUFFIX,MAIDEN,MARITAL,RACE,ETHNICITY,GENDER,BIRTHPLACE,ADDRESS,CITY,STATE,COUNTY,ZIP,LAT,LON,HEALTHCARE_EXPENSES,HEALTHCARE_COVERAGE',
  ];
  const conditions = ['START,STOP,PATIENT,ENCOUNTER,CODE,DESCRIPTION'];
  const medications = [
    'START,STOP,PATIENT,PAYER,ENCOUNTER,CODE,DESCRIPTION,BASE_COST,PAYER_COVERAGE,DISPENSES,TOTALCOST,REASONCODE,REASONDESCRIPTION',
  ];
  const observations = ['DATE,PATIENT,ENCOUNTER,CODE,DESCRIPTION,VALUE,UNITS,TYPE'];

  // 60 synthetic adults (spaced so every funnel step & drop is >= 12):
  // - 48 with diabetes (44054006)
  // - 30 of those on metformin
  // - 14 of those with HbA1c > 5.7 on a later calendar day
  // - 2 with a rare high HbA1c (> 12.0) for small-cell testing
  for (let i = 1; i <= 60; i++) {
    const id = `syn-p-${i}`;
    patients.push(
      `${id},1980-01-01,,000-00-${String(i).padStart(4, '0')},,,,,Syn${i},,,M,white,nonhispanic,F,City,1 St,City,ST,Cty,00001,0,0,100,50`
    );
    if (i <= 48) {
      conditions.push(`2019-01-01,,${id},e-${i},44054006,Diabetes`);
    }
    if (i <= 30) {
      medications.push(
        `2020-01-10T00:00:00Z,,${id},pay-1,e-${i},860975,24 HR Metformin hydrochloride 500 MG Extended Release Oral Tablet,10,5,1,10,44054006,Diabetes`
      );
    }
    if (i <= 14) {
      const val = i <= 2 ? '13.5' : '6.8';
      observations.push(
        `2020-02-01T00:00:00Z,${id},e-${i},4548-4,Hemoglobin A1c,${val},%,numeric`
      );
    }
  }

  fs.writeFileSync(path.join(dir, 'patients.csv'), patients.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'conditions.csv'), conditions.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'medications.csv'), medications.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'observations.csv'), observations.join('\n') + '\n');
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinical-api-test-'));
const fixtureDir = path.join(tmpDir, 'fixture');
fs.mkdirSync(fixtureDir);
const tmpDb = path.join(tmpDir, 'test.duckdb');
const tmpKey = path.join(tmpDir, 'test.key');
const tmpHistory = path.join(tmpDir, 'history.json');
const setOf = (n, start = 1) => new Set(Array.from({ length: n }, (_, i) => `p${start + i}`));

try {
  // --- 1. Guard unit tests (temporary history file) ---
  const guard = createGuard({
    minCellSize: 10,
    totalPatients: 100,
    historyPath: tmpHistory,
    datasetFingerprint: 'fp-dataset-1',
  });

  const small = guard.checkAndRecord('q:small', setOf(7));
  assert.equal(small.allowed, false);
  assert.equal(small.status, 403);
  assert.ok(!small.error.includes('7'), 'Must not reveal suppressed count');

  const comp = guard.checkAndRecord('q:comp', setOf(95));
  assert.equal(comp.allowed, false);
  assert.equal(comp.status, 403);
  assert.equal(comp.reason, 'complement_below_threshold');
  assert.ok(!comp.error.includes('95') && !comp.error.includes('5'), 'Must not reveal complement count');

  const q1 = guard.checkAndRecord('q:1', setOf(20, 1));
  assert.deepEqual(q1, { allowed: true, count: 20 });

  // Exact same key repeated with identical patient set is allowed
  const q1Repeat = guard.checkAndRecord('q:1', setOf(20, 1));
  assert.deepEqual(q1Repeat, { allowed: true, count: 20 });

  // Same key repeated with a DIFFERENT patient set (symDiff=2) must be re-checked and refused
  const q1Changed = guard.checkAndRecord('q:1', setOf(22, 1));
  assert.equal(q1Changed.allowed, false);
  assert.equal(q1Changed.status, 403);
  assert.equal(q1Changed.reason, 'differencing_risk');

  const qDiff = guard.checkAndRecord('q:diff', setOf(22, 1));
  assert.equal(qDiff.allowed, false);
  assert.equal(qDiff.status, 403);

  const qFar = guard.checkAndRecord('q:far', setOf(35, 1));
  assert.deepEqual(qFar, { allowed: true, count: 35 });

  const funnelOut = guard.applyFunnelSuppression([
    { step: 's1', label: 'S1', set: setOf(60, 1) },
    { step: 's2', label: 'S2', set: setOf(55, 1) }, // drop 5
    { step: 's3', label: 'S3', set: setOf(23, 1) }, // symDiff 3 from q1 (20)
    { step: 's4', label: 'S4', set: setOf(8, 1) }, // count 8
  ]);
  assert.equal(funnelOut[0].suppressed, false);
  assert.equal(funnelOut[1].suppressed, true);
  assert.equal(funnelOut[1].reason, 'drop_below_threshold');
  assert.equal(funnelOut[2].suppressed, true);
  assert.equal(funnelOut[2].reason, 'differencing_risk');
  assert.equal(funnelOut[3].suppressed, true);
  assert.equal(funnelOut[3].reason, 'count_below_threshold');

  const guardNewData = createGuard({
    minCellSize: 10,
    totalPatients: 100,
    historyPath: tmpHistory,
    datasetFingerprint: 'fp-dataset-2',
  });
  assert.deepEqual(guardNewData.getHistoryKeys(), [], 'History must reset when dataset fingerprint changes');
  assert.equal(guardNewData.checkAndRecord('q:diff', setOf(22, 1)).allowed, true);
  console.log('PASS: guard unit tests (small cell, complement, repeat key, differencing, funnel, fingerprint reset)');

  // --- 2. HTTP endpoint integration tests against temp synthetic DB ---
  writeSyntheticFixture(fixtureDir);
  await runClean({ dataDir: fixtureDir, dbPath: tmpDb, quiet: true });
  await runPrivacy({ dbPath: tmpDb, outPath: tmpDb, keyPath: tmpKey });

  const apiHistory = path.join(tmpDir, 'api_history.json');
  const { app, guard: appGuard, close } = await createApp({ dbPath: tmpDb, historyPath: apiHistory });
  const server = app.listen(0);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    let res = await fetch(`${base}/api/research`);
    assert.equal(res.status, 200);
    let body = await res.json();
    assert.equal(body.count, 14);
    assert.ok(appGuard.getHistoryKeys().includes('research:default'));
    console.log('PASS: GET /api/research ->', body.count, '(synthetic fixture, recorded in shared history)');

    res = await fetch(`${base}/api/funnel`);
    assert.equal(res.status, 200);
    body = await res.json();
    assert.deepEqual(
      body.steps.map((s) => s.count),
      [48, 30, 30, 14]
    );
    assert.ok(appGuard.getHistoryKeys().includes('funnel:diabetes'));
    console.log('PASS: GET /api/funnel ->', body.steps.map((s) => s.count), '(recorded in shared history)');

    res = await fetch(`${base}/api/quality`);
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.files.length, 4);
    assert.deepEqual(
      body.files.map((f) => f.file).sort(),
      ['conditions.csv', 'medications.csv', 'observations.csv', 'patients.csv']
    );
    console.log('PASS: GET /api/quality ->', body.files.length, 'files');

    res = await fetch(`${base}/api/count`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diagnosisCode: '44054006', drugName: 'metformin' }),
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.count, 30);
    console.log('PASS: POST /api/count (diabetes + metformin) ->', body.count);

    // Invalid inputs -> 400
    res = await fetch(`${base}/api/count`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diagnosisCode: "44054006' OR '1'='1" }),
    });
    assert.equal(res.status, 400);
    res = await fetch(`${base}/api/count`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: 'SELECT * FROM patients' }),
    });
    assert.equal(res.status, 400);
    console.log('PASS: invalid filter inputs rejected with 400');

    // Small cell -> 403
    res = await fetch(`${base}/api/count`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lab: { code: '4548-4', op: '>', value: 12 } }),
    });
    assert.equal(res.status, 403);
    console.log('PASS: small cell count rejected with 403');
  } finally {
    server.close();
    close();
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
