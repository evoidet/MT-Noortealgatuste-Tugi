# Kuluaruanne 2.0

Branch `feature/kuluaruanne-2.0`, 01.12.2026. **Not deployed.** Audit and owner
decisions: [KULUARUANNE-2.0-AUDIT.md](KULUARUANNE-2.0-AUDIT.md).

## Process

```text
Draft (project, rows, documents per row)
  → final checks (server, Estonian field messages)
  → PDF (main document) + DOCX
  → optional: DigiDoc4 container (.asice) download → sign → upload → structural check
  → Submit (finance e-mail + Drive archive, unchanged delivery safeguards)
  → Finance: approve / return with comment / reject
  → Finance records the payout (date, amount, LHV reference)   [migration 016]
  → Accounting entry: manual, outside this application
```

Approval and payment are separate records. Nothing in this application starts
a payment, posts to accounting or changes the central accounting workbook.

## Implemented

| Area | What | Code |
|---|---|---|
| Checks | IBAN mod-97 (final only, old drafts stay editable); future dates (Europe/Tallinn); duplicate receipt in one report; receipt already claimed by another non-draft, non-rejected report unless the row declares an earlier partial reimbursement; non-EUR rows need the original amount; totals in whole cents | `src/validation.js`, `src/app.js` (`assertExpenseDocumentsNotClaimed`), `src/database.js` (`listClaimedExpenseItems`) |
| Project | Chosen from a list (`projectCode`, e.g. G01); stored label `G01 – …`; old free text shown but must be replaced | `src/expense-policy.js`, `public/app.js` |
| Rows and documents | Each row links receipt and payment-proof attachments; one proof may serve several rows; checked per row at submission. Reports without row links keep the old single primary-document rule | `src/expense-policy.js`, `public/app.js` |
| Settings | `financial_settings.config.expense` = `{ projects, approver, rules }`; invoice settings saves keep it. Defaults: project list from accounting codes, approver blank, receipt + payment proof required, signed container optional | `src/expense-policy.js`, `src/financial-settings.js`, `src/financial-routes.js` |
| PDF | Main document (pdfkit, Arve fonts/logo, verified organisation data): A organisation, B report, C applicant, D cost table with repeated headers and total, E attachment list, F approval (never claims a signature). Long text flows across pages. Bytes are deterministic per report content | `src/expense-document.js`, preview: `scripts/preview-expense-pdf.mjs` |
| Names | `kuluaruanne_<report-id>_<lastname>_<firstname>.pdf/.docx/.asice`; attachments `<report-id>_r<rows>_<kuludokument|maksekinnitus|lisa>_<original>.<ext>`, ASCII, unique per report; contents unchanged | `src/expense-document.js` |
| DigiDoc4 | `GET /api/staff/submissions/:id/signing-container` (unsigned ASiC-E with PDF + documents); signed `.asice` upload; `GET …/signing-status`; submission refuses a container whose PDF/files differ, that has no signature or whose signature does not reference every file. **Signature validity is not verified** (`signatureValidity: "not_verified"`) | `src/asice.js`, `src/storage.js`, `src/app.js` |
| Finance | Review list filter "Väljamaksmiseks" (`stage=payment`), search, reject button, payment form (finance only, no self-payment, idempotent, different amount needs an explanation) | `src/app.js`, `public/app.js`, `migrations/016_expense_payments.sql` |
| DOCX | Approver from settings, blank = "Määratakse finantsreglemendiga"; same base file name | `public/document-values.js`, `src/documents.js` |

## Deployment (requires separate authorization)

1. Back up the production database.
2. `npm run db:migrate` then `npm run db:check` (applies `016_expense_payments.sql`; additive, no data changes).
3. Deploy the branch. Before migration 016 everything works except recording payments
   (`EXPENSE_PAYMENTS_NOT_ENABLED`).
4. An admin reviews `expense` settings via `PUT /api/staff/financial/settings`
   (project list, approver, rules). There is no settings screen for these yet.
5. Synthetic end-to-end check: draft → rows with documents → PDF → container → submit → approve → payment.

## Verification

- `npm test` (Node 22): 393/393 pass; `npm run typecheck`: 0 errors.
- Browser (Playwright, synthetic data): `test/expense-rows.browser.mjs` (1440 px and 390 px,
  no horizontal scroll), `test/expense-finance.browser.mjs`.
- PDF visual review: 2-row report (2 pages) and 50-row / 4 000-character report (10 pages);
  no clipped text, headers repeated, totals correct.

## Not done / open

- Cryptographic signature validation (RIA SiVa or DigiDoc library): separate task.
- Settings screen for expense projects/approver/rules (API only).
- Project list is a seed copy of the accounting workbook list; no automatic sync with Sheets.
- Drive archive stays in per-person folders (owner decision); project folders `05_KULUHUVITISED` later.
- Ledger link (`ledger_reference`, per-row `allocations`) is stored but not filled by any UI;
  no LHV import/accounting integration (production posting remains disabled).
- The DOCX template's static "Dokument esitatakse" row still names a specific officer; unchanged
  because the template text was verified against the official source.
- Rules awaiting the financial regulation: approver(s) and limits, whether signing before
  submission is mandatory, payment-proof requirement, deadlines/minimum amounts (none applied).
