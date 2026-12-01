# Invoice and quotation generation

## Creating documents

Start from **Arved** or **Hinnapakkumised** in the staff portal. **Lihtne** is the initial organization default for both document types. **Põhjalik** keeps the complete financial document on page one and lets you add optional sections. Add detail through **Lisa täiendav info** for invoices or **Lisa tegevusplaan ja täiendav info** for quotations. Select **Paiguta täiendav info eraldi lehele** to put populated sections on page two. Without that selection, details must fit on page one. The editor retains detailed text when changing formats, and empty sections are omitted from exports.

**Eelvaade** shows the generated PDF and its page count before issuing. The generator checks A4 page size and allows one page for the base document plus one page for a populated, explicitly selected appendix. If a page exceeds the limit, shorten its contents, move optional detail to an appendix, or split a large set of services into separate documents. Both PDF and editable Word exports use the same data and layout. Issued artifacts are saved for subsequent downloads and delivery.

## Document settings

Financial users with the administrator role can open **Dokumentide seaded** from either document list. Set the organization defaults for each document type, then use **Lisa kategooria** to add a category and optionally customize its invoice or quotation defaults. Each profile controls the initial format, service description, visible optional fields, applicable detail sections and default conditions. The editor supports per-document overrides. Category settings populate new documents and can be changed without a release. Save changes with **Salvesta seaded**. If another administrator saves first, reload the settings before making further changes.

The deployment continues to configure the VAT status through `FINANCE_VAT_REGISTERED` and, for registered issuers, `FINANCE_VAT_NUMBER` and `FINANCE_VAT_RATE`. The optional `FINANCE_ISSUER_DETAILS` setting is a JSON object with fields drawn from `name`, `registrationCode`, `address`, `email`, `phone`, `mobile`, `website`, `bank`, `iban` and `bic`. Supply only the fields that should override the repository defaults. Issued documents retain their issuer snapshots. The repository uses the fuller address `Ida-Viru maakond, Kohtla-Järve linn, Ahtme linnaosa, Maleva tn 35-32, 31025`. The Word reference gives `Maleva tn 35-32, 31025 Kohtla-Järve, Eesti`.

## Numbering and payment references

New drafts get their existing-style `NT-AR-YYYY-000001` or `NT-HP-YYYY-000001` number only when issued. Each document type continues to use its original PostgreSQL sequence. Existing numbered drafts retain the number already reserved for them. The issuance transaction locks the draft and stores its number, final data, both artifacts and the confirmation-email claim together. Retrying the same draft version returns the issued document. Only the original claim can trigger confirmation email.

For invoices, enter the two-digit project number in **Projekti number viitenumbri jaoks (2 numbrit)** when a numbered project applies. The generator combines the issue year, project number, invoice sequence and Estonian 7-3-1 check digit. Project `04`, year `2026` and invoice sequence `006` produce `2026040068`. [Eesti Pangaliit reference-number standard](https://pangaliit.ee/arveldused/viitenumber)

The settings under **Projektita arve viitenumber** control what happens when the project number is empty. The default combines the issue year and invoice sequence. An administrator can instead omit the reference or explicitly configure a two-digit code for projectless invoices. Project sequences use a minimum of three digits and projectless sequences a minimum of six. As sequences grow, the generator pads project sequences to odd widths and projectless sequences to even widths so their reference ranges stay distinct within the bank's length limit.

An existing numbered draft with a manual reference retains that value. Issued documents keep their stored references and artifacts. Before issuance, the generator checks new automatic references against existing values in both invoice stores. If a new draft encounters a conflict, issuing it again uses the next sequence number. If an existing numbered draft encounters a conflict, check its project number or the setting for projectless invoices. The legacy dataset could not be audited in this workspace, so pre-existing collisions and checksum compatibility remain unverified.

## Storage and delivery

Apply `015_financial_document_settings.sql` through the existing migration workflow before deploying the updated generator. It makes the draft number nullable, tracks the version used for issuance, stores the link to any download reused for confirmation and creates the settings table. It leaves prior migrations and records intact. `npm run db:check` checks the migrated schema.

The financial editor continues to store documents and history in PostgreSQL and use the existing SMTP delivery workflow. The older submissions-based invoice workflow continues to use its existing dedicated Google Drive archive. The financial editor has no spreadsheet writer or project-folder integration. Its project and contract references stay with the document snapshot. Confirmation sends a document copy through the existing finance channel. It records SMTP acceptance independently of the financial document status. A `SENDING` or `UNCERTAIN` delivery needs administrative review before any resend.

The existing Word templates remain available for compatible historical downloads. Old stored PDFs and DOCX files are served from storage when available. The newer documents use a shared layout based on the three supplied Word references and carry their green palette, tables and official logo into both formats.
