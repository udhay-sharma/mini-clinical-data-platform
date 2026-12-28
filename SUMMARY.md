# Summary

Node.js (ES modules) + DuckDB + Express backend with a React (Vite, Tailwind, shadcn/ui) frontend in `/client`. `npm start -- --data <folder>` runs `ingest.js` → `clean.js` → `privacy.js`, then starts `server.js` serving `/api/*` and `client/dist`. Every CSV column loads as text; PII, `ENCOUNTER`, `PAYER`, `RACE`, `ETHNICITY`, `REASONCODE`, and `REASONDESCRIPTION` are dropped. Research result verified by independent raw-CSV check: **`66`** patients (`382` diabetic, `215` metformin, `215` adult, `66` HbA1c `> 5.7%` later).

## Cleaning Rules (Real Dataset)

| Case | Rule | Rows affected |
| --- | --- | --- |
| Dates | `YYYY-MM-DD` calendar date prefix, no timezone shift | All dates (`0` unparseable) |
| Repeats | Exact match on all original columns before dropping any | `observations`: `1,249` rejected |
| Blanks | Optional blanks kept nullable; literal `"null"` unit cleared | `1,539` normalized |
| Unknown / conflicting IDs | Reject missing `PATIENT`; reject all non-identical rows sharing an `Id` | `0` on real data |
| Impossible dates | Reject `STOP < START`, future, or before `BIRTHDATE` | `medications`: `70` rejected (`0` metformin) |
| After death | Reject `START`/`DATE > DEATHDATE` except `69453-9`; keep `STOP > DEATHDATE` warning | `141` med + `579` obs rejected; `1,502` `69453-9` kept; `73` warnings |
| Units | `[iU]/L`→`U/L`; `10834-0` `g/L`→`g/dL`; `33914-3` `mL/min`→`mL/min/{1.73_m2}` (assumption); `4548-4` `mmol/mol`→`%` (`v*0.09148+2.152`); **only HbA1c (`4548-4`) units are strictly rejected** | `30`, `12,772`, `14,639`, `0` (`mmol/mol`) |
| Drug names | `generic_drug_name`: strip `[brand]`, split on `' / '`, drop prefix/strength/form words; metformin stays `'metformin'` | All `370,999` kept meds (exact count changed not tracked) |

Balances: `patients` `3,539=3,539+0`; `conditions` `35,874=35,874+0`; `medications` `371,210=370,999+211`; `observations` `1,480,409=1,478,581+1,828`.

## Privacy & Differencing Guard (Own Feature)

`PATIENT_ID` uses HMAC-SHA256 from gitignored `secret.key`. Each patient's dates shift by one HMAC offset (`-180` to `+180`, never `0`). `ADULT_AT_FIRST_METFORMIN` is saved before shifting (`true=215`). Transformed tables write to a fresh `.duckdb` file; raw DB scan finds `0` IDs, SSNs, or full names.

Asking two queries that differ by 1–9 people lets an attacker subtract counts to infer individuals. **Own feature:** `src/guard.js` (inspired by the task's multiple-query question; Claude suggested building it) keeps one shared history (`guard_history.json`, reset on dataset fingerprint change): refuses counts `< 10`, complement `1`–`9`, repeated keys whose set changed, and any query within symmetric difference `1`–`9` of an earlier `/api/count`, `/api/research`, or `/api/funnel` set.

`bad_inputs/` tests conflicting IDs, unknown patient, `STOP < START`, exact duplicate, `mmol/mol` conversion, invalid `g/dL` unit, non-numeric `pending`, post-death date, and a single-patient query (`403`).

## Limits

Pairwise checks do not block all attacks combining **3 or more queries** (or external history resets). No differential-privacy noise, user auth, or full RxNorm dictionary. Synthetic data only.

## AI Log

- **Planning (Claude):** suggested Python first → switched to JavaScript.
- **Cleaning rules (Antigravity):** proposed rejecting all post-death rows and blind unit merges → kept death certificates; checked value ranges first.
- **Cleaning code (Antigravity):** false duplicates (93 med, 16 obs) → matched raw rows before dropping columns.
- **Privacy test (Antigravity):** first raw DB scan was too slow → replaced with faster scan.
- **Code review (Claude):** `bad_inputs` CSVs were gitignored and only metformin normalized → fixed both.
