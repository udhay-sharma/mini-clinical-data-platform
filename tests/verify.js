import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

function parseArgs(argv) {
  const dataIdx = argv.indexOf('--data');
  if (dataIdx === -1 || !argv[dataIdx + 1]) {
    console.error('Usage: node tests/verify.js --data <folder> [--expected <count>]');
    process.exit(1);
  }
  const expIdx = argv.indexOf('--expected');
  const expected = expIdx !== -1 && argv[expIdx + 1] !== undefined ? Number(argv[expIdx + 1]) : null;
  return { dataDir: path.resolve(argv[dataIdx + 1]), expected };
}

// Minimal RFC-4180 CSV line parser so verify.js does not depend on DuckDB or pipeline code.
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

// Extract YYYY-MM-DD calendar date directly as written (no timezone conversion).
function toCalDate(raw) {
  if (!raw) return null;
  const s = raw.trim();
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (iso) return iso[1];
  const slash = /^(\d{4})\/(\d{2})\/(\d{2})/.exec(s);
  if (slash) return `${slash[1]}-${slash[2]}-${slash[3]}`;
  return null;
}

// True when eventDate (YYYY-MM-DD) is on or after the 18th birthday (exact calendar date).
function isAgeAtLeast18(birthDate, eventDate) {
  if (!birthDate || !eventDate) return false;
  const by = Number(birthDate.slice(0, 4)) + 18;
  const eighteenth = `${String(by).padStart(4, '0')}${birthDate.slice(4)}`;
  return eventDate >= eighteenth;
}

// Stream a CSV file row-by-row, calling onRow(getCol) with zero pipeline dependencies.
async function streamCsv(filePath, onRow) {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let index = null;
  for await (const line of rl) {
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (!index) {
      index = Object.fromEntries(cols.map((name, i) => [name.trim(), i]));
      continue;
    }
    onRow((name) => {
      const i = index[name];
      return i === undefined ? '' : (cols[i] ?? '').trim();
    });
  }
}

async function computeIndependentAnswer(dataDir) {
  const birthByPatient = new Map();
  await streamCsv(path.join(dataDir, 'patients.csv'), (get) => {
    const id = get('Id');
    const birth = toCalDate(get('BIRTHDATE'));
    if (id && birth) birthByPatient.set(id, birth);
  });

  const diabeticPatients = new Set();
  await streamCsv(path.join(dataDir, 'conditions.csv'), (get) => {
    if (get('CODE') === '44054006') {
      const pid = get('PATIENT');
      if (birthByPatient.has(pid)) diabeticPatients.add(pid);
    }
  });

  const firstMetformin = new Map();
  await streamCsv(path.join(dataDir, 'medications.csv'), (get) => {
    const desc = get('DESCRIPTION').toLowerCase();
    if (!desc.includes('metformin')) return;
    const pid = get('PATIENT');
    const start = toCalDate(get('START'));
    if (!start || !birthByPatient.has(pid)) return;
    const prev = firstMetformin.get(pid);
    if (!prev || start < prev) firstMetformin.set(pid, start);
  });

  const eligible = new Map();
  for (const [pid, firstStart] of firstMetformin.entries()) {
    if (!diabeticPatients.has(pid)) continue;
    if (isAgeAtLeast18(birthByPatient.get(pid), firstStart)) {
      eligible.set(pid, firstStart);
    }
  }

  const matched = new Set();
  await streamCsv(path.join(dataDir, 'observations.csv'), (get) => {
    if (get('CODE') !== '4548-4') return;
    const unit = get('UNITS').toLowerCase();
    if (unit !== '%' && unit !== 'mmol/mol') return;
    const pid = get('PATIENT');
    const firstStart = eligible.get(pid);
    if (!firstStart) return;
    const obsDate = toCalDate(get('DATE'));
    const rawVal = Number(get('VALUE'));
    if (!obsDate || !Number.isFinite(rawVal)) return;
    const val = unit === 'mmol/mol' ? rawVal * 0.09148 + 2.152 : rawVal;
    if (obsDate > firstStart && val > 5.7) matched.add(pid);
  });

  return {
    diabeticPatients: diabeticPatients.size,
    metforminPatients: firstMetformin.size,
    adultDiabeticMetformin: eligible.size,
    cohortCount: matched.size,
  };
}

async function main() {
  const { dataDir, expected } = parseArgs(process.argv.slice(2));
  const result = await computeIndependentAnswer(dataDir);

  console.log('Independent raw CSV verification (no DuckDB, no pipeline code):');
  console.log(`  diabetic (44054006):            ${result.diabeticPatients}`);
  console.log(`  metformin (any date):           ${result.metforminPatients}`);
  console.log(`  adult diabetic + metformin:     ${result.adultDiabeticMetformin}`);
  console.log(`  HbA1c (4548-4, %) > 5.7 later:  ${result.cohortCount}`);

  if (expected !== null) {
    if (result.cohortCount === expected) {
      console.log(`PASS: independent count (${result.cohortCount}) matches pipeline (${expected}).`);
    } else {
      console.error(`FAIL: independent count (${result.cohortCount}) != pipeline (${expected}).`);
      process.exit(1);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
