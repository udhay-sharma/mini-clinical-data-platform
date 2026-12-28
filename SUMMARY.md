# Summary

Node.js (ES modules) + DuckDB + Express backend with a React (Vite, Tailwind, shadcn/ui) frontend in `/client`. `npm start -- --data <folder>` runs `ingest.js` → `clean.js` → `privacy.js`, then starts `server.js` serving `/api/*` and `client/dist`. Every CSV column loads as text; PII, `ENCOUNTER`, `PAYER`, `RACE`, `ETHNICITY`, `REASONCODE`, and `REASONDESCRIPTION` are dropped. Research result verified by independent raw-CSV check: **`66`** patients (`382` diabetic, `215` metformin, `215` adult, `66` HbA1c `> 5.7%` later).

## Cleaning Rules (Real Dataset)

| Case | Rule | Why | Rows affected |
| --- | --- | --- | --- |
| Dates and timestamps | Keep the date as written, no timezone shift | The task compares calendar dates | All; 0 unparseable |
| Repeats | Match all original columns | Rows differing in any column may be separate events | 1,249 observations removed |
| Blanks | Keep optional blanks; reject blank required fields; clear "null" unit | A blank STOP can mean ongoing | 1,539 units cleared |
| Unknown or conflicting IDs | Reject | Can't tell which patient is meant | 0 |
| Impossible dates | Reject stop before start, future, or before birth | They can't have happened | 70 medications (0 metformin) |
| After death | Reject, except death certificates; flag late STOP | Certificates are written after death | 141 + 579 removed; 1,502 kept; 73 flagged |
| Units | Relabel or convert known cases; only HbA1c strictly rejected | One unit per test without changing values wrongly. 33914-3 is an assumption | 30, 12,772, 14,639; 0 converted |
| Drug names | Reduce to ingredient names | So one drug matches across strengths | 370,999 processed |

Balances: `patients` `3,539=3,539+0`; `conditions` `35,874=35,874+0`; `medications` `371,210=370,999+211`; `observations` `1,480,409=1,478,581+1,828`.

## Privacy & Differencing Guard (Own Feature)

`PATIENT_ID` uses HMAC-SHA256 from gitignored `secret.key`. Each patient's dates shift by one HMAC offset (`-180` to `+180`, never `0`). The research answer is 66 both before and after shifting. `ADULT_AT_FIRST_METFORMIN` is saved before shifting (`true=215`). Transformed tables write to a fresh `.duckdb` file; raw DB scan finds `0` IDs, SSNs, or full names.

Asking two queries that differ by 1–9 people lets an attacker subtract counts to infer individuals. **Own feature:** `src/guard.js` (inspired by the task's multiple-query question; Claude suggested building it) keeps one shared history (`guard_history.json`, reset on dataset fingerprint change): refuses counts `< 10`, complement `1`–`9`, repeated keys whose set changed, and any query within symmetric difference `1`–`9` of an earlier `/api/count`, `/api/research`, or `/api/funnel` set.

`bad_inputs/` tests conflicting IDs, unknown patient, `STOP < START`, exact duplicate, `mmol/mol` conversion, invalid `g/dL` unit, non-numeric `pending`, post-death date, and a single-patient query (`403`).

## Limits and what was left out
- Pairwise checks do not stop attacks combining 3 or more queries.
- No differential privacy or per-user query budget: too much to build and test well in 24 hours.
- No logins: this is a local prototype, not a hospital system.
- No full RxNorm mapping: the task provides only four files, so drug names use text rules.

## AI Log

- **Planning (Claude):** suggested Python first → switched to JavaScript.
- **Cleaning rules (Antigravity):** proposed rejecting all post-death rows and blind unit merges → kept death certificates; checked value ranges first.
- **Cleaning code (Antigravity):** false duplicates (93 med, 16 obs) → matched raw rows before dropping columns.
- **Privacy test (Antigravity):** first raw DB scan was too slow → replaced with faster scan.
- **Code review (Claude):** `bad_inputs` CSVs were gitignored and only metformin normalized → fixed both.
