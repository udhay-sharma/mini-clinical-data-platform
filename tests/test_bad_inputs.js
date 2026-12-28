import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { runClean } from '../src/clean.js';
import { runPrivacy } from '../src/privacy.js';

const dataDir = path.resolve('bad_inputs');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinical-bad-inputs-'));
const tmpDb = path.join(tmpDir, 'bad_test.duckdb');
const tmpKey = path.join(tmpDir, 'bad_test.key');

try {
  // Run full clean + privacy pipeline strictly against temp DB and temp key.
  await runClean({ dataDir, dbPath: tmpDb, quiet: true });
  await runPrivacy({ dbPath: tmpDb, outPath: tmpDb, keyPath: tmpKey });

  const instance = await DuckDBInstance.create(tmpDb, { access_mode: 'READ_ONLY' });
  const conn = await instance.connect();

  const rejectRows = (
    await conn.runAndReadAll(`SELECT file, row_num, reason FROM rejects ORDER BY file, row_num;`)
  ).getRowObjects();

  console.log('=== Rejected rows from bad_inputs/ ===');
  for (const r of rejectRows) {
    console.log(`  - ${r.file} | line ${Number(r.row_num)} | ${r.reason}`);
  }

  const reasonSet = new Set(rejectRows.map((r) => `${r.file}:${r.reason}`));

  // Assert all required bad-input cases are rejected with the expected reason.
  assert.ok(reasonSet.has('patients.csv:conflicting_patient_id'), 'Expected conflicting_patient_id rejection');
  const conflictCount = rejectRows.filter(
    (r) => r.file === 'patients.csv' && r.reason === 'conflicting_patient_id'
  ).length;
  assert.equal(conflictCount, 2, 'Expected BOTH conflicting patient rows to be rejected');
  assert.ok(reasonSet.has('conditions.csv:unknown_patient'), 'Expected unknown_patient rejection');
  assert.ok(reasonSet.has('medications.csv:stop_before_start'), 'Expected stop_before_start rejection');
  assert.ok(reasonSet.has('observations.csv:exact_duplicate'), 'Expected exact_duplicate rejection');
  assert.ok(reasonSet.has('observations.csv:unexpected_hba1c_unit'), 'Expected unexpected_hba1c_unit rejection');
  assert.ok(reasonSet.has('observations.csv:non_numeric_hba1c'), 'Expected non_numeric_hba1c rejection');
  assert.ok(reasonSet.has('observations.csv:date_after_deathdate'), 'Expected date_after_deathdate rejection');

  // Verify no patient IDs or names leaked into rejects.
  for (const r of rejectRows) {
    assert.ok(!r.reason.includes('p-good-1') && !r.reason.includes('unknown-999') && !r.reason.includes('TestOne'));
  }

  // Verify valid rows + converted mmol/mol HbA1c row were kept (2 rows total).
  const obsRows = (
    await conn.runAndReadAll(`SELECT "VALUE_NUM", "UNITS" FROM observations ORDER BY "DATE";`)
  ).getRowObjects();
  assert.equal(obsRows.length, 2, 'Expected 2 valid observation rows (original % + converted mmol/mol)');
  assert.equal(obsRows[1].UNITS, '%', 'Expected mmol/mol HbA1c to be normalized to %');
  assert.ok(Math.abs(obsRows[1].VALUE_NUM - (48 * 0.09148 + 2.152)) < 0.001, 'Expected accurate mmol/mol conversion');

  // Verify a single-patient query against this temp DB is blocked by the guard (< 10).
  const { createGuard } = await import('../src/guard.js');
  const guard = createGuard({ minCellSize: 10, totalPatients: 2 });
  const singleRes = guard.checkAndRecord('bad:single_patient', new Set(['only-one-patient']));
  assert.equal(singleRes.allowed, false);
  assert.equal(singleRes.status, 403);
  assert.ok(!/\b1\b/.test(singleRes.error));
  console.log('  - guard check | single-patient query blocked (HTTP 403)');

  conn.closeSync();
  instance.closeSync();
  console.log('PASS: all bad-input cases rejected, conflicting patient rows rejected, mmol/mol converted, single-patient query blocked.');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
