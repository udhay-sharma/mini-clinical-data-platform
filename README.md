# Mini Clinical Data Platform

A local prototype for answering aggregate patient-count questions from clinical CSV files without exposing patient records. Built with Node.js (ES modules), DuckDB (`@duckdb/node-api`), Express, and React (Vite, Tailwind CSS, shadcn/ui, JavaScript).

## Requirements

- Node.js (ES modules support)
- npm
- A folder containing four CSV files: `patients.csv`, `conditions.csv`, `medications.csv`, `observations.csv`

## Setup

Install backend dependencies (the React client in `/client` is installed and built automatically if `client/dist` is missing when starting the server, or you can build it manually):

```bash
npm install
npm --prefix client install
npm --prefix client run build
```

## Run

Run the full pipeline (ingest, clean, pseudonymize, date-shift) and start the Express server:

```bash
npm start -- --data <folder>
```

Example:

```bash
npm start -- --data "C:\path\to\coherent-clinical-data-csv"
```

Open `http://localhost:3001`.

### Optional flags

- `--db <file.duckdb>`: path for the DuckDB output file (default: `clinical.duckdb`)
- `--key <file.key>`: path for the HMAC secret key file (default: `secret.key`, created once and reused)
- `--history <file.json>`: path for the guard query-history file (default: `guard_history.json`)
- `--port <number>`: server port (default: `3001`)
- `--skip-pipeline`: skip ingest/clean/privacy and serve an existing `clinical.duckdb`

To profile a data folder without modifying data:

```bash
node src/profile.js --data <folder>
```

## Tests

Run the built-in test suite (`tests/test_bad_inputs.js` and `tests/test_api.js`):

```bash
npm test
```

Run the standalone verification scripts against a real data folder:

```bash
node tests/verify.js --data <folder> --expected 66
node tests/test_privacy.js --data <folder> --db clinical.duckdb --expected 66
```

- `tests/test_bad_inputs.js` runs the pipeline on `bad_inputs/` using a temporary database and key in the OS temp folder (never touching `clinical.duckdb` or `secret.key`).
- `tests/test_api.js` tests the disclosure-control guard and HTTP endpoints using a temporary history file.
- `tests/verify.js` independently parses the raw CSVs (no DuckDB, no pipeline imports) and checks the cohort count.
- `tests/test_privacy.js` checks that no pre-privacy tables remain, no original IDs/SSNs appear in tables or `rejects`, and scans the raw `.duckdb` binary bytes.

## Architecture

`npm start -- --data <folder>` runs the full pipeline into a fresh, pseudonymized DuckDB file before starting the Express server and serving the built React UI:

```mermaid
flowchart LR
  CSVs["4 Raw CSVs (all text)"] --> Ingest["src/ingest.js (raw-row dedup + drop PII/IDs)"]
  Ingest --> Clean["src/clean.js (dates, units, drugs, rejects)"]
  Clean --> Privacy["src/privacy.js (HMAC IDs + date shift)"]
  Key["secret.key (gitignored)"] --> Privacy
  Privacy --> DB["clinical.duckdb (fresh DB file)"]
  DB --> API["src/server.js (Express API + static client)"]
  Guard["src/guard.js (min cell 10, complement, differencing)"] <--> API
  History["guard_history.json (fingerprinted)"] <--> Guard
  API --> UI["client/dist (React + Vite + Tailwind + shadcn/ui)"]
```

- **Pipeline:** `ingest.js` reads every column as text and flags exact duplicates on all original columns before dropping PII, `ENCOUNTER`, and `PAYER`. `clean.js` normalizes calendar dates, units, and generic drug names while logging every removed row (`file`, `row_num`, `reason`) into `rejects`. `privacy.js` writes HMAC-SHA256 pseudonyms and shifted dates into a brand-new `.duckdb` file, computes `ADULT_AT_FIRST_METFORMIN` before shifting, and drops pre-privacy tables.
- **Serving & guard:** `server.js` exposes fixed-filter, parameterized endpoints (`/api/count`, `/api/research`, `/api/funnel`, `/api/quality`) with no raw SQL or row output. `guard.js` enforces minimum cell size (`10`), complement suppression, funnel step suppression, and pairwise symmetric-difference tracking across all three count endpoints.

## Project Layout

```text
bad_inputs/              Made-up 4-CSV test dataset with intentional bad rows
client/                  React (Vite, JavaScript) + Tailwind + shadcn/ui app
  src/components/        HomeScreen, QueryScreen, QualityScreen, AttackScreen, DnaHelix
  src/components/ui/     shadcn/ui components
src/
  profile.js             Read-only CSV profiler (totals only)
  ingest.js              All-text CSV load, raw-row duplicate detection, column pruning
  clean.js               Date/unit/drug normalization, row rejections, quality tables
  privacy.js             HMAC-SHA256 pseudonyms, per-patient date shift, fresh DB write
  guard.js               Small-cell, complement, funnel, and differencing guard
  server.js              Pipeline runner, Express API, static serving of client/dist
tests/
  verify.js              Independent raw-CSV answer check
  test_privacy.js        Post-privacy table & raw DB byte leak check
  test_api.js            Guard unit tests + HTTP endpoint checks
  test_bad_inputs.js     Pipeline rejection test against bad_inputs/
```

## Note on `bad_inputs/`

The CSV files inside `bad_inputs/` are **made-up synthetic test data** created to exercise rejection and normalization rules (conflicting patient ID, unknown patient, `STOP` before `START`, exact duplicate, HbA1c in `mmol/mol`, invalid HbA1c unit, non-numeric HbA1c, and date after death). Real data files, `*.duckdb`, `*.key`, `.env`, and `guard_history.json` are gitignored.
