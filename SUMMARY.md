# Summary

## Design

Node.js (ES modules) + DuckDB (`@duckdb/node-api`) + Express backend, with a React (Vite, JavaScript, Tailwind, shadcn/ui) frontend in `/client`. One command (`npm start -- --data <folder>`) runs `ingest.js` → `clean.js` → `privacy.js`, then starts `server.js` serving `/api/*` and `client/dist`. Every CSV column is loaded as text (`all_varchar=true`). Exact duplicates are flagged across all original columns *before* dropping PII, `ENCOUNTER`, and `PAYER`. Output tables and `rejects` contain no names, SSNs, addresses, or original IDs.

**Research question result (verified against independent raw-CSV check):** `66` patients (diabetic `382`, metformin `215`, adult at first metformin `215`, HbA1c `> 5.7%` on a later calendar day `66`).

## Cleaning Rules (Real Dataset Counts)

| Case | Rule | Why | Rows affected |
| --- | --- | --- | --- |
| Dates vs timestamps | Parse `YYYY-MM-DD` prefix directly to `DATE`; no timezone conversion | Calendar-date comparisons as written | All date columns normalized (`0` unparseable) |
| Repeats (raw rows) | Match across all original CSV columns before dropping any column | Avoid false duplicates from dropped `ENCOUNTER`/`PAYER` | `observations.csv`: `1,249` rejected; other 3 files: `0` |
| Blanks | Optional blanks (`DEATHDATE`, `STOP`, `REASONCODE`, `ENCOUNTER`, `UNITS`) stay nullable; required blanks rejected; literal `"null"` unit cleared | Avoid dropping valid ongoing/qualitative rows | `literal_null_unit_cleared`: `1,539` normalized; blank required keys: `0` rejected |
| Unknown / conflicting patients | Reject events with `PATIENT` missing from `patients.csv`; reject all non-identical patient rows sharing an `Id` | Keep referential integrity without guessing | `unknown_patient`: `0`; `conflicting_patient_id`: `0` |
| Impossible dates | Reject `STOP < START`, `DEATHDATE < BIRTHDATE`, future dates, and dates before `BIRTHDATE` | Chronologically invalid records | `medications.csv` `stop_before_start`: `70` rejected (`0` metformin) |
| Records after death | Reject medication `START` and observation `DATE` after `DEATHDATE`, except death certificate (`69453-9`); keep `STOP > DEATHDATE` as warning | Death certificates are legitimately recorded post-death | `medications.csv` `start_after_deathdate`: `141` rejected; `observations.csv` `date_after_deathdate`: `579` rejected; `69453-9` kept: `1,502`; `medications.csv` `stop_after_deathdate` warning: `73` |
| Units | `[iU]/L` → `U/L`; `10834-0` `g/L` → `g/dL` (values 2.0–3.5 fit `g/dL`); `33914-3` `mL/min` → `mL/min/{1.73_m2}` (**assumption**: LOINC defines per 1.73 m²); `4548-4` `mmol/mol` → `%` (`v*0.09148+2.152`); other `4548-4` units rejected | One unit per lab test without corrupting values | `[iU]/L`: `30`; `10834-0`: `12,772`; `33914-3`: `14,639`; `mmol/mol`: `0` (on real dataset) |
| Drug names | `generic_drug_name`: lowercase, strip `[brand]`, split combinations on `' / '`, strip leading duration/volume/actuation, cut before strength, remove form/salt words; anything with `metformin` → `'metformin'` | Consistent generic matching across medications | Applied to all kept `medications.csv` rows (`370,999`; exact count changed not tracked separately) |

Balances: `patients.csv` `3,539 = 3,539 + 0`; `conditions.csv` `35,874 = 35,874 + 0`; `medications.csv` `371,210 = 370,999 + 211`; `observations.csv` `1,480,409 = 1,478,581 + 1,828`.

## Privacy and Date Shifting

- `PATIENT_ID` is replaced identically across all 4 tables with HMAC-SHA256 using a secret created once in gitignored `secret.key` (`0600`).
- Each patient gets a deterministic HMAC-derived date offset in `[-180, -1] ∪ [1, 180]` days (never `0`), applied to `BIRTHDATE`, `DEATHDATE`, and all event dates. Offsets are not stored in the final DB.
- `ADULT_AT_FIRST_METFORMIN` is computed and stored *before* shifting (`true=215`, `false=0`, `null=3,324`).
- Transformed tables are written to a **fresh `.duckdb` file**, source pre-privacy tables are dropped and checkpointed, and `test_privacy.js` scans tables and raw DB binary bytes (`3,539` IDs, `3,532` SSNs, `3,547` full names: `0` hits).

## Multiple-Query Disclosure & Guard (Own Feature)

Asking two broad queries that differ by 1–9 people lets an attacker subtract counts to infer traits of those individuals. **Own feature:** the differencing guard in `src/guard.js` (the idea came from the task's multiple-query question and Claude suggested building it). It tracks the pseudonymized patient set of every answered query in one shared history (`guard_history.json`, reset automatically when the dataset fingerprint changes):

1. Refuse counts `< 10` without revealing the number (`403`).
2. Refuse counts where `totalPatients - count` is `1`–`9` (complement disclosure).
3. Allow a repeated key only if its patient set is identical (`symDiff === 0`); otherwise re-run all checks.
4. Refuse any new query across `/api/count`, `/api/research`, or `/api/funnel` whose symmetric difference from any earlier answered set is `1`–`9`.
5. In `/api/funnel`, hide any step with count `< 10`, drop `1`–`9`, or guard refusal.

## `bad_inputs/` Verification (`tests/test_bad_inputs.js`)

Runs on a temp DB and temp key (does not touch `clinical.duckdb` or `secret.key`): rejects `conflicting_patient_id` (both lines 4–5), `unknown_patient` (line 3), `stop_before_start` (line 3), `exact_duplicate` (line 3), `unexpected_hba1c_unit` (`g/dL`, line 5), `non_numeric_hba1c` (`pending`, line 6), and `date_after_deathdate` (line 7). Converts `mmol/mol` (`48` → `6.543%`) and keeps the 2 valid observation rows.

## Limits & What Was Left Out

- **3+ query / reconstruction attacks:** pairwise symmetric-difference checks do not block all attacks that combine 3 or more queries (e.g., splitting a difference across intermediate overlapping sets or resetting history externally). Differential privacy noise, query budgets, and user authentication were left out to keep this a focused local prototype.
- **Data assumptions:** `33914-3` relabeling assumes LOINC's `1.73 m²` definition; `generic_drug_name` uses regex rules rather than a full RxNorm dictionary.
- **No raw SQL or live multi-user state:** fixed filters only, in-process/single-file history, synthetic data only.

## AI Log (from `AI_LOG.md`)

- **Choosing the problem and planning (Claude):** suggested Python first, though JavaScript is my main language → switched to JavaScript.
- **Cleaning rules (Antigravity):** proposed rejecting all rows after death and merging units without checking values → kept certificate rows; checked values first.
- **Cleaning code (Antigravity):** removed 93 medication and 16 observation rows as false duplicates → match duplicates on raw rows before dropping columns.
- **Privacy test (Antigravity):** first database scan was too slow and had to be stopped → used a faster scan. *(Repeated row in `AI_LOG.md`, merged there with API implementation.)*
- **API implementation (Antigravity):** proposed using raw SQL queries → added safety checks and count limits.
- **Code review (Claude):** earlier code ignored the bad input CSVs in git and normalised only metformin's name → fixed both.
