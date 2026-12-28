import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuard } from '../src/guard.js';
import { createApp } from '../src/server.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinical-guard-test-'));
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

  // Small cell suppressed without revealing count
  const small = guard.checkAndRecord('q:small', setOf(7));
  assert.equal(small.allowed, false);
  assert.equal(small.status, 403);
  assert.ok(!small.error.includes('7'), 'Must not reveal suppressed count');

  // Complement suppression: totalPatients (100) - count (95) = 5 (in 1..9)
  const comp = guard.checkAndRecord('q:comp', setOf(95));
  assert.equal(comp.allowed, false);
  assert.equal(comp.status, 403);
  assert.equal(comp.reason, 'complement_below_threshold');
  assert.ok(!comp.error.includes('95') && !comp.error.includes('5'), 'Must not reveal complement count');

  // Query with >= 10 and complement >= 10 allowed
  const q1 = guard.checkAndRecord('q:1', setOf(20, 1));
  assert.deepEqual(q1, { allowed: true, count: 20 });

  // Exact same query repeated with identical patient set is allowed
  const q1Repeat = guard.checkAndRecord('q:1', setOf(20, 1));
  assert.deepEqual(q1Repeat, { allowed: true, count: 20 });

  // Same query key repeated with a DIFFERENT patient set (symDiff=2) must be re-checked and refused
  const q1Changed = guard.checkAndRecord('q:1', setOf(22, 1));
  assert.equal(q1Changed.allowed, false);
  assert.equal(q1Changed.status, 403);
  assert.equal(q1Changed.reason, 'differencing_risk');

  // Differencing attack: symmetric difference = 2 (in 1..9) must be refused
  const qDiff = guard.checkAndRecord('q:diff', setOf(22, 1));
  assert.equal(qDiff.allowed, false);
  assert.equal(qDiff.status, 403);

  // Different query with symmetric difference >= 10 allowed
  const qFar = guard.checkAndRecord('q:far', setOf(35, 1));
  assert.deepEqual(qFar, { allowed: true, count: 35 });

  // Shared history check across funnel sets: step with symDiff 3 from q1 (20) must be suppressed
  const funnelOut = guard.applyFunnelSuppression([
    { step: 's1', label: 'S1', set: setOf(60, 1) },
    { step: 's2', label: 'S2', set: setOf(55, 1) }, // small drop (5)
    { step: 's3', label: 'S3', set: setOf(23, 1) }, // symDiff 3 from q1 (20)
    { step: 's4', label: 'S4', set: setOf(8, 1) }, // small count (8)
  ]);
  assert.equal(funnelOut[0].suppressed, false);
  assert.equal(funnelOut[1].suppressed, true);
  assert.equal(funnelOut[1].reason, 'drop_below_threshold');
  assert.equal(funnelOut[2].suppressed, true);
  assert.equal(funnelOut[2].reason, 'differencing_risk');
  assert.equal(funnelOut[3].suppressed, true);
  assert.equal(funnelOut[3].reason, 'count_below_threshold');

  // Fingerprint change resets history automatically
  const guardNewData = createGuard({
    minCellSize: 10,
    totalPatients: 100,
    historyPath: tmpHistory,
    datasetFingerprint: 'fp-dataset-2',
  });
  assert.deepEqual(guardNewData.getHistoryKeys(), [], 'History must reset when dataset fingerprint changes');
  // Previously blocked set (22) is now allowed on the new dataset
  const qOnNew = guardNewData.checkAndRecord('q:diff', setOf(22, 1));
  assert.equal(qOnNew.allowed, true);
  console.log('PASS: guard unit tests (small cell, complement, differencing, funnel shared history, fingerprint reset)');

  // --- 2. HTTP endpoint integration tests (temporary history file) ---
  const apiHistory = path.join(tmpDir, 'api_history.json');
  const { app, guard: appGuard, close } = await createApp({ dbPath: 'clinical.duckdb', historyPath: apiHistory });
  const server = app.listen(0);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // GET /api/research records its patient set in the shared history
    let res = await fetch(`${base}/api/research`);
    assert.equal(res.status, 200);
    let body = await res.json();
    assert.equal(body.count, 66);
    assert.ok(appGuard.getHistoryKeys().includes('research:default'));
    console.log('PASS: GET /api/research ->', body.count, '(recorded in shared history)');

    // GET /api/funnel records its step sets in the same shared history
    res = await fetch(`${base}/api/funnel`);
    assert.equal(res.status, 200);
    body = await res.json();
    assert.deepEqual(
      body.steps.map((s) => s.count),
      [382, 215, 215, 66]
    );
    assert.ok(appGuard.getHistoryKeys().includes('funnel:diabetes'));
    assert.ok(appGuard.getHistoryKeys().includes('funnel:metformin'));
    console.log('PASS: GET /api/funnel ->', body.steps.map((s) => s.count), '(recorded in shared history)');

    // GET /api/quality shows all 4 files
    res = await fetch(`${base}/api/quality`);
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.files.length, 4);
    assert.deepEqual(
      body.files.map((f) => f.file).sort(),
      ['conditions.csv', 'medications.csv', 'observations.csv', 'patients.csv']
    );
    console.log('PASS: GET /api/quality ->', body.files.length, 'files,', body.reasons.length, 'reject reasons');

    // POST /api/count (diabetes + metformin) matches funnel:metformin exactly (215), allowed
    res = await fetch(`${base}/api/count`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diagnosisCode: '44054006', drugName: 'metformin' }),
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.count, 215);
    console.log('PASS: POST /api/count (diabetes + metformin) ->', body.count);

    // POST /api/count (valid lab filter)
    res = await fetch(`${base}/api/count`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lab: { code: '4548-4', op: '>', value: 5.7 } }),
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.ok(body.count >= 66);
    console.log('PASS: POST /api/count (HbA1c > 5.7) ->', body.count);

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
      body: JSON.stringify({ lab: { code: '4548-4', op: '>', value: 999 } }),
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
