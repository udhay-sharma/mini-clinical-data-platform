import fs from 'node:fs';

// Disclosure control guard:
// 1. Suppress counts under 10 without revealing the number.
// 2. Suppress counts when (totalPatients - count) is 1 to 9 (complement disclosure).
// 3. Track the patient set of every answered query in one shared history across
//    /api/count, /api/research, and /api/funnel. Block any new query whose
//    symmetric difference from an earlier answered set is 1 to 9 patients.
//    Repeating the exact same canonical query is allowed.
// 4. Reset history automatically when the dataset fingerprint changes.
// 5. In the funnel, hide any step whose count is under 10, whose drop from the
//    previous step is 1 to 9, or that fails checks 1-3.

const DEFAULT_MIN_CELL_SIZE = 10;

// Compute |A △ B| = |A \ B| + |B \ A|.
export function symmetricDifferenceSize(setA, setB) {
  let diff = 0;
  for (const item of setA) {
    if (!setB.has(item)) diff++;
  }
  for (const item of setB) {
    if (!setA.has(item)) diff++;
  }
  return diff;
}

export function createGuard(options = {}) {
  const opts = typeof options === 'number' ? { minCellSize: options } : options;
  const minCellSize = opts.minCellSize ?? DEFAULT_MIN_CELL_SIZE;
  const totalPatients = opts.totalPatients ?? null;
  const historyPath = opts.historyPath ?? null;
  const datasetFingerprint = opts.datasetFingerprint ?? null;

  // History of answered queries: [{ key: string, patientSet: Set<string> }]
  let history = [];

  function loadHistory() {
    if (!historyPath || !fs.existsSync(historyPath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
      // Reset when the dataset fingerprint differs from the persisted history.
      if (datasetFingerprint && parsed.datasetFingerprint !== datasetFingerprint) {
        history = [];
        saveHistory();
        return;
      }
      if (Array.isArray(parsed.entries)) {
        history = parsed.entries.map((e) => ({
          key: e.key,
          patientSet: new Set(Array.isArray(e.patients) ? e.patients : []),
        }));
      }
    } catch {
      history = [];
    }
  }

  function saveHistory() {
    if (!historyPath) return;
    const payload = {
      datasetFingerprint,
      entries: history.map((e) => ({
        key: e.key,
        patients: [...e.patientSet],
      })),
    };
    fs.writeFileSync(historyPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
  }

  loadHistory();

  function checkAndRecord(queryKey, patientSet) {
    const count = patientSet.size;

    // Rule 1: Small cell suppression (never reveal the number).
    if (count < minCellSize) {
      return {
        allowed: false,
        status: 403,
        reason: 'count_below_threshold',
        error: `Query suppressed: result count is below minimum threshold (${minCellSize}).`,
      };
    }

    // Rule 2: Complement suppression (totalPatients - count in 1..9).
    if (totalPatients !== null) {
      const complement = totalPatients - count;
      if (complement >= 1 && complement < minCellSize) {
        return {
          allowed: false,
          status: 403,
          reason: 'complement_below_threshold',
          error: 'Query suppressed: complement count is below minimum threshold.',
        };
      }
    }

    // Rule 3: Allow repeating the exact same canonical query ONLY if its patient set is identical.
    // If the underlying set changed under the same key, run all checks again.
    const existing = history.find((entry) => entry.key === queryKey);
    if (existing && symmetricDifferenceSize(patientSet, existing.patientSet) === 0) {
      return { allowed: true, count };
    }

    // Block differencing attacks where symmetric difference is 1 to (minCellSize - 1).
    for (const entry of history) {
      const diff = symmetricDifferenceSize(patientSet, entry.patientSet);
      if (diff >= 1 && diff < minCellSize) {
        return {
          allowed: false,
          status: 403,
          reason: 'differencing_risk',
          error: 'Query suppressed to prevent patient differencing.',
        };
      }
    }

    history.push({ key: queryKey, patientSet });
    saveHistory();
    return { allowed: true, count };
  }

  // Rule 5: Hide any funnel step whose count is under 10, whose drop from the
  // previous step is 1 to 9, OR that fails the shared guard history check.
  function applyFunnelSuppression(steps) {
    const out = [];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const count = step.set ? step.set.size : step.count;
      const prev = i > 0 ? steps[i - 1] : null;
      const prevCount = prev ? (prev.set ? prev.set.size : prev.count) : null;
      const drop = prevCount !== null ? prevCount - count : null;

      const smallCount = count < minCellSize;
      const smallDrop = drop !== null && drop >= 1 && drop < minCellSize;

      if (smallCount) {
        out.push({ step: step.step, label: step.label, count: null, suppressed: true, reason: 'count_below_threshold' });
        continue;
      }
      if (smallDrop) {
        out.push({ step: step.step, label: step.label, count: null, suppressed: true, reason: 'drop_below_threshold' });
        continue;
      }

      if (step.set) {
        const verdict = checkAndRecord(`funnel:${step.step}`, step.set);
        if (!verdict.allowed) {
          out.push({ step: step.step, label: step.label, count: null, suppressed: true, reason: verdict.reason });
          continue;
        }
      }

      out.push({ step: step.step, label: step.label, count, suppressed: false, reason: null });
    }
    return out;
  }

  function reset() {
    history = [];
    saveHistory();
  }

  function getHistoryKeys() {
    return history.map((e) => e.key);
  }

  return { checkAndRecord, applyFunnelSuppression, reset, getHistoryKeys, minCellSize };
}
