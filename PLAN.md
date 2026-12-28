# Mini Clinical Data Platform: Build Plan

**Submit by 6:15 PM IST. Hard deadline: 7:00 PM, 28 Dec 2026.**

Each phase has **You do**, a **Prompt** to paste into Antigravity, and **Move on when**.

## Timeline
| Phase | Time | Result |
|---|---|---|
| 1. Setup and inspect | 1:10-1:30 | Know the data's problems |
| 2. Load and clean | 1:30-2:40 | Clean database and reject log |
| 3. Privacy | 2:40-3:20 | No identities, shifted dates |
| 4. API and guard | 3:20-4:20 | Research question answered |
| 5. UI | 4:20-5:10 | Three tabs |
| 6. Test and submit | 5:10-6:15 | Submitted |

## Before you start
**You do:**
1. In PowerShell:
```
mkdir clinical; cd clinical
git init
mkdir src, tests, bad_inputs
```
2. Put the unzipped data folder **outside** `clinical`.
3. Create `SPEC.md` with the text below.
4. Create `AI_LOG.md` with three columns: Used AI for | What it got wrong | What I changed.

### SPEC.md
```
Build a mini clinical data platform.
Stack: Node.js (ES modules), DuckDB (@duckdb/node-api), Express, React (Vite) in /client with Tailwind and shadcn/ui, JavaScript only. Express serves the built app.
Code: small files, small functions, comments explaining "why".
Run with one command: npm start -- --data <folder>
Input: patients.csv, conditions.csv, medications.csv, observations.csv. PATIENT in the last three matches patients.Id.
The data folder may be swapped for one with different patients. No hardcoded IDs, counts or answers. Never commit data or secrets.

Research question: patients with diabetes (SNOMED code 44054006, any date), aged 18 or over on their first metformin START date (earliest of any metformin row), with at least one HbA1c (LOINC 4548-4, %) value above 5.7 on a LATER calendar day. Use calendar dates as written; no timezone conversion.

Rules:
- Load every column as text. Record every rejected or removed row with file, row number and reason.
- One date format, generic drug names, one unit per lab test.
- Handle repeated rows, blanks, unknown patients and impossible dates.
- Replace patient and other IDs with HMAC pseudonyms that stay the same between runs. The secret key is created once, stored in a gitignored local file.
- Keep only the columns needed. No names, addresses or ID numbers in any output, log or reject report.
- Shift all of a patient's dates, including birth and death, by one offset.
- API returns counts only: fixed filters, no raw SQL, no rows. Refuse counts under 10.
```

## Phase 1: Setup and inspect (1:10-1:30)
**You do:** paste the prompt, run the script, read the report, and write down HbA1c units, date formats and duplicate counts.

**Prompt:**
```
Read SPEC.md. Set up package.json, .gitignore (node_modules, *.csv, *.duckdb, *.key, .env) and install @duckdb/node-api and express.
Write src/profile.js that takes --data <folder> and reports for each of the 4 CSVs: column names, row count, blank count per column, date formats found, exact duplicate rows, patient references missing from patients.csv, and dates that are impossible (stop before start, before birth, in the future, after death).
For observations also list the units per LOINC code and any non-numeric values for 4548-4.
Print totals only, never patient details. Do not change the data. Then tell me what you found and suggest a rule for each problem, without coding it yet.
```
**Move on when:** you have a rule for each problem. Unsure about one? Send Claude just those lines.

## Phase 2: Load and clean (1:30-2:40)
**You do:** run it, check the totals balance for all 4 files, read 5 reject reasons, and commit.

**Prompt:**
```
Read SPEC.md. Using the profile results, write src/ingest.js (load CSVs into DuckDB as text) and src/clean.js.
Rules:
1. Dates: take the calendar date as written (first 10 characters), after validating it.
2. Remove only exact duplicate rows; keep one copy. Repeated readings with different values stay.
3. Reject rows with unknown patients, unreadable dates, stop before start, start before birth, or future dates. Report records dated after death, but do not reject them without asking me.
4. A blank STOP means ongoing and is valid. Blank required fields are rejected.
5. Units: keep one unit per lab code. Convert only with a known formula (HbA1c mmol/mol to % = value * 0.09148 + 2.152); otherwise reject.
6. Add a generic drug name column; any description containing "metformin" is metformin, including combinations.
Store removed rows in a rejects table with file, row number and reason, without identifying values.
Print per file: loaded = kept + rejected, and the number of rows each rule affected. Fail loudly if totals do not match.
```
**Move on when:** every file balances.

## Phase 3: Privacy (2:40-3:20)
**You do:** run the test, then open the output tables and search for a real name and an original ID. Neither should appear.

**Prompt:**
```
Read SPEC.md. Write src/privacy.js.
1. Replace each patient ID with an HMAC-SHA256 pseudonym, the same across all 4 files.
2. Keep only: patient pseudonym, birth date, death date, gender, and the clinical codes, names, dates, values and units needed for queries. Drop everything else, including free text and other IDs.
3. Derive one offset per patient from the HMAC (-180 to +180 days, not 0) and shift all their dates.
4. Before shifting, store an "adult at first metformin" flag, because shifting can change calendar age at a birthday edge.
5. Delete the raw tables so the final database holds only clean, private data.
Add tests: the research answer is identical before and after shifting; no original ID or name appears in any output table.
```
**Move on when:** both tests pass.

## Phase 4: Query API and guard (3:20-4:20)
**You do:** run the research question and write the number down. Then try to query a very small group and confirm it is refused.

**Prompt:**
```
Read SPEC.md. Write src/guard.js and src/server.js.
Endpoints:
- POST /api/count with fixed filters: diagnosis code, drug name, lab code with operator and value. Count distinct patients.
- GET /api/research: the research question.
- GET /api/funnel: diabetes -> took metformin -> adult at first metformin -> HbA1c above 5.7 later.
- GET /api/quality: rows loaded, kept, rejected, and reasons.
Guard:
1. Refuse counts under 10, without revealing the number.
2. Keep the patient set of every answered query. Refuse a new one if it differs from an earlier set by 1 to 9 patients (symmetric difference). The same query again is allowed.
3. In the funnel, hide any step whose count, or drop from the previous step, is 1 to 9.
Validate all inputs and use parameterised SQL.
npm start -- --data <folder> must run the whole pipeline, then start the server.
```
**Move on when:** you get the research count and a refusal.

## Phase 5: UI (4:20-5:10)
**You do:** open the app, click through all three tabs, and take screenshots.

**Prompt:**
```
Read SPEC.md. In /client, set up React (Vite, JavaScript) with Tailwind and shadcn/ui, following the current official docs. Add jsconfig.json and the @ alias; set "tsx": false in components.json.
Use only these components: tabs, table, select, input, button, alert, badge.
Tabs:
1. Query: filter form, result, research question button, funnel as a table.
2. Data quality: loaded, kept, rejected per file, and reasons.
3. Attack tests: buttons that run a tiny-group query and a differencing attack and show the refusal.
Neutral theme, one accent colour, left-aligned, plain labels. No gradients, emojis, card grids or hero section.
Express serves the built app, and npm start builds it if needed.
```
**Move on when:** everything works from one command. If it is 5:10 and the UI is broken, show a command-line demo instead.

## Phase 6: Test, document, submit (5:10-6:15)
**You do:** run the tests, run on a fresh clone, record the demo, check the files, submit.

**Prompt:**
```
Read SPEC.md and AI_LOG.md.
1. Create a tiny made-up dataset in bad_inputs/ with the same 4-file layout containing: an HbA1c in a wrong unit, an impossible date, a record for an unknown patient. Add tests showing how each is handled, plus tests for a single-patient query and a differencing attack.
2. Write README.md: setup, one run command, tests.
3. Write SUMMARY.md, one page: design, cleaning rules with row counts, privacy, how multiple queries could reveal one person and how the guard handles it, limits, what was left out and why, where the guard idea came from, and the AI log using only entries from AI_LOG.md. Do not invent anything.
```
**Demo (keep it short):** run command → row totals → research answer → funnel → each bad input → refusal.

## Limits to mention
- The guard only knows queries it has recorded.
- Rare combinations can still identify people after names are removed.
- Date shifting keeps the gaps between events.
- Refusals themselves can hint that a group is small.

## After every phase
1. Run it, then `git add .` and `git commit -m "phase N"`
2. Ask: `Explain this code simply and list what could be wrong.`
3. Add one real entry to AI_LOG.md

## Submission checklist
- [ ] One command works on a fresh clone
- [ ] Setup instructions
- [ ] Short demo with research answer and bad input tests
- [ ] One-page summary with AI log
- [ ] No data, key file or secrets in the repo
