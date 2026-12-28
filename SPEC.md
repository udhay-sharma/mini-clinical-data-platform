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
