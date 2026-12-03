# Noortetugi website — Functional Update 1.1

Date: 2026-12-03 · Branch: `integration/functional-update-1.1` (worktree `~/noortetugi-integration`)
Status: **integrated and tested locally; not pushed, not deployed.** Nothing was merged into `main`.

Labels used in this report:

- **[TESTED]**: covered by automated tests or browser checks that were run for this report.
- **[REVIEWED]**: checked by reading the code and configuration; no automated test.
- **[EXTERNAL]**: needs verification in an external system (Vercel, GitHub, Neon, Google, SMTP), which was not used.

---

## 1. Summary of changes

| Area | Change | Status |
|---|---|---|
| Finance security | CC vulnerability fixed. The four recipient concepts are now separate, enforced on the server, and covered by security tests. | [TESTED] |
| Finance email | One central recipient policy (`finance@noortetugi.ee` mailbox plus configurable copies). Customer email goes out separately, with the internal copies in BCC. | [TESTED] |
| KA numbering | The server always generates the number; client overrides are ignored. Uniqueness is guaranteed by migration 018 plus a retry on collision. | [TESTED] |
| Kuluaruanne | Reviewed uncommitted work incorporated (ZIP package, AI extraction, manual template); the 3 failing tests repaired. | [TESTED] |
| Branch integration | Kuluaruanne 2.0, then the WIP, then the integration branch, then the Functional Update 1.0 merge. Conflicts resolved. | [TESTED] |
| Site content admin | New screen "Sündmused ja projektid" (migration 019). Manages event status, album link, project status and years, and article cover, gallery, date and publication, published to the website. | [TESTED] |
| Gala article | Stays a **draft**. The owner can add the cover, gallery, album link and partners, and give final approval, all in the admin panel. | [TESTED] |
| Project archive | Status and years on the home page project cards, with status and year filters. | [TESTED] |
| Mobile admin | "Rohkem" (More) menu in the bottom navigation. News, Partners, Media, Events/Projects, Finance and Audit are all reachable on phone and tablet. | [TESTED] |
| Browser tests | Two optional public-site browser tests no longer matched intended FU 1.0 behaviour; they were updated. New browser tests added. | [TESTED] |

Commits on top of `feature/kuluaruanne-2.0` (all local):

```
c923c34 Kuluaruanne: incorporate reviewed uncommitted work (ZIP package, AI expense extraction, manual template)
8b0301c Finance security: central recipient policy, server-generated KA numbers
8539937 Restore original line endings in staff-app/src/app.js (content unchanged)
2676131 Merge feature/functional-update-1.0 into the integration branch
db6b361 KA numbers: unique-prefix guarantee (migration 018) with collision retry
d35dd86 Site content admin, project archive and mobile "More" menu
(+ final commit: tests, migration-safety fix, this report)
```

## 2. Branch integration status

| Branch | Commit | Role |
|---|---|---|
| `origin/main` | fcc0315 | Production. **Unchanged**; nothing was pushed. |
| `main` (local) | f5e79b6 | Contains one **unpushed** local WIP commit ("financial document settings"). It is an ancestor of every branch below, so it is part of this integration. Please review it before pushing. |
| `feature/kuluaruanne-2.0` | 2b6a115 | Original Kuluaruanne 2.0 branch. Untouched. |
| `feature/kuluaruanne-2.1` | 8539937 | 2.0 plus the reviewed uncommitted work, plus the finance security fixes. |
| `feature/functional-update-1.0` | dee5161 | FU 1.0. Untouched. |
| **`integration/functional-update-1.1`** | this branch | 2.1 merged with FU 1.0, plus 1.1 work. **Candidate for the Vercel preview.** |

Recovery points, created before any change:

- `recovery/main-2026-12-03`
- `recovery/kuluaruanne-2.0-2026-12-03`
- `recovery/functional-update-1.0-2026-12-03`
- `recovery/kuluaruanne-wip-2026-12-03`: a snapshot commit of the uncommitted working-tree changes, excluding `output/` and `tmp/`.

**The original working tree `~/MT-Noortealgatuste-Tugi` was not modified.** Its uncommitted changes are still in place (19 status entries).

What went into the integration from the uncommitted work [REVIEWED]:

- **Included:** expense ZIP package with instructions; unsigned ASiC-E when there is no signed container; AI expense extraction; mail changes; UI and translations; tests; the manual template `kuluaruanne-kasitsi-taitmise-naidis.docx`.
- **Not included** (they stay only in the original tree and the recovery snapshot): contract tooling `tools/*.py` and a duplicate `.zip`. They are unrelated to the website.

Merge conflicts were resolved in:

- `staff-app/package.json`: union of both check lists.
- `staff-app/src/app.js`: content routes and financial routes both kept.
- `staff-app/src/financial-routes.js`: the new acceptance rules plus FU 1.0's logging of uncertain email outcomes.

A line-ending normalisation (CRLF to LF) in `app.js` was reverted separately in 8539937, so the merge diff only contains real changes.

## 3. Finance security fixes [TESTED]

**Problem.** The expense notification put the applicant-entered form email (`data.email`) into CC, and also used it as reply-to. Anyone who filled in the form could therefore have a finance email, with bank details and receipts attached, sent to any address.

**Fix.** The four concepts are now separate (`staff-app/src/finance-recipients.js`):

| Concept | Source | Used for |
|---|---|---|
| Applicant contact information | Form data | Shown **inside** the document only. It is never a recipient. |
| Internal finance notification recipients | `FINANCE_NOTIFICATION_EMAIL` (mailbox), `FINANCE_*_COPY_EMAILS` | To and CC of internal emails. |
| Authorised document recipients | The same policy: only addresses in the Workspace domain | `assertAuthorised()` runs before every internal send. |
| Submission confirmation recipients | The signed-in creator's Workspace account (`creatorEmail`) | Optional text-only confirmation (`EXPENSE_SUBMITTER_CONFIRMATION=true`). No attachments, no bank data. |

Enforcement and tests:

- Server-side: copy lists accept only addresses in the configured Workspace domain. Configuration with any other domain is rejected at startup.
- Reply-to is the creator's Workspace address, never form data.
- The security tests in `test/mail.test.js` cover:
  - a form address never becomes To, CC or BCC;
  - the policy rejects outside addresses;
  - configuration rejects foreign domains;
  - the confirmation goes to the creator only.
- `test/app.test.js` covers the end-to-end expense flow: CC excludes the applicant address.

## 4. Finance email configuration [TESTED]

- **Primary mailbox:** `finance@noortetugi.ee` (`FINANCE_NOTIFICATION_EMAIL`). This was already the approved production value in `DEPLOYMENT.md`. The non-production default changed from a personal address to `finance@`.
- **Internal copies.** These come from central config with documented defaults, not hardcoded in the mail code:

  | Document | Env var | Default copies |
  |---|---|---|
  | Expense reports (Kuluaruanne) | `FINANCE_EXPENSE_COPY_EMAILS` | egor.stepanov@, mihhail.komarov@ (the owner's own WIP choice) |
  | Invoices | `FINANCE_INVOICE_COPY_EMAILS` | egor.stepanov@ (from `INVOICE-EMAIL-AUDIT.md`) |
  | Quotations | `FINANCE_QUOTATION_COPY_EMAILS` | none |

- **Documented behaviour change:** invoice and quotation archive copies now go to the **finance mailbox plus** the configured copies. Before, they went to Egor only. The 1.1 spec requires internal copies to reach the finance mailbox.
- **Customer delivery is separate:**
  - To: the customer, validated.
  - BCC: the internal list, invisible to the customer.
  - Reply-to: the finance mailbox.

  The invoice creator (`INVOICE_CREATOR_EMAIL`) is decoupled from the mailbox.
- **Error handling and duplicates:**
  - A send is only "accepted" when every expected address was accepted.
  - Partial or uncertain results are logged (`financial_email_uncertain`) and not marked as sent.
  - Re-sending an already confirmed internal copy returns 409.
  - Expense notifications keep their delivery status, so a retry does not send twice.
- **No real emails were sent.** All tests use synthetic mail transports.

## 5. KA numbering decisions [TESTED]

- **Format unchanged:** `KA-<first 8 characters of the record id>`, the approved convention in `KULUARUANNE-2.0-AUDIT.md`. No record was renumbered.
- **The server generates the number.** `documentNumber` and `number` sent by the client are removed on create and on edit (`protectOfficialNumber`). The stored value is kept. The client override had existed since the initial commit but was never a deliberate workflow.
- **Uniqueness:** migration `018_expense_report_number_unique.sql` adds a partial unique index on `lower(left(id,8))` for expense rows. `createSubmission` checks for a prefix collision first and retries with a new id (up to 5 attempts).
  - Concurrency is covered by the index.
  - Duplicate submission: re-submitting or retrying the same report keeps its stored number, because identical retries are recognised. Each new report gets a new number. Expense creation has no idempotency key; that exists only for news and resignations.
- **Historical numbers.** No mechanism was added to set arbitrary numbers through the API, deliberately: that was the vulnerability. Historical reports keep their stored numbers. If a historical number ever has to be recorded, a database administrator does it with an audited SQL update (documented here as the restricted mechanism).
- **Historical compatibility.** If duplicate prefixes already exist in production, migration 018 does **not** fail the deployment: it skips the index and raises a warning (tested). The application check still prevents new duplicates.

## 6. Kuluaruanne workflow verification

| Item | Result |
|---|---|
| Template, PDF main document, attachments | [TESTED] |
| ASiC-E: an uploaded signed container is sent **byte-identical**; no unsigned container is added next to it | [TESTED] (repaired test) |
| ZIP package contents and `JUHEND.txt` instructions (configured addresses, no hardcoded ones) | [TESTED] |
| File naming, "Kuluaruanne" spelling (FU 1.0 fix), Drive folders by ID | [TESTED] unit / [EXTERNAL] real Drive |
| Notifications (finance@ plus copies; applicant never a recipient) | [TESTED] |
| Private files never in the public media library | [TESTED]: the media route serves only `media_assets` rows |
| Signature **validity** | **Not validated.** Only a structural tamper check is done. A real signature check needs DigiDoc4 or the SiVa service. |
| AI receipt extraction | Sends receipt images to OpenAI (`store: false`) only when the user explicitly presses the button. [REVIEWED] Owner decision: acceptable for private receipts? |

The 3 failing tests were repaired. They expected separate attachments, but the code now sends one ZIP. The tests now open the ZIP and check its contents, the byte-identical signed container, and that no extra container is added.

## 7. Site content administration (gala, events, projects) [TESTED]

New admin screen **Sisuhaldus → Sündmused ja projektid** (role `content:manage`). On phone and tablet it is under **Rohkem**.

| What | Fields |
|---|---|
| Events (`site-content.js`) | Status override, or "as in code"; official **photo album link** (https only) |
| Projects | Status (active/completed); years |
| Repository articles (`news-data.js`) | **Publication** (as in code / publish / hide), date, **cover photo** and **gallery** chosen from the media library |

How it works:

1. Settings are saved in `site_content_settings` (migration 019) with optimistic versioning and an audit log (`SITE_CONTENT_UPDATED`).
2. **Avalda veebilehel** writes `published-site-content.json` to the repository (the same GitHub mechanism as partners) and logs `SITE_CONTENT_PUBLISHED`.
3. The next build applies the settings:
   - draft text removal and draft photo exclusion;
   - article pages and the sitemap;
   - Open Graph image;
   - the deployed `site-content.js` and `news-data.js`, which receive the settings.
4. Validation:
   - unknown events, projects or articles are refused;
   - only existing media-library images are allowed;
   - `http:` and `javascript:` links are refused;
   - invalid values in the file are ignored by the browser and the defaults stay.
5. Publishing an article needs two explicit confirmations: on save, and on publish.
6. Media used by an article cannot be deleted.

Partners and logos for the gala are managed in the existing **Partnerid** screen (FU 1.0): link a partner to event `tunnustusgala-2026`, project `G01` or the summary article.

## 8. News features verification

| Feature | Exists? | Status |
|---|---|---|
| `/uudised/<slug>` article pages, direct access and refresh | Yes (FU 1.0) | [TESTED] in the browser with the `vercel.json` rewrite; drafts and unknown slugs return 404 |
| Open Graph / canonical per article | Yes | [TESTED] |
| News year archive filter | Yes (FU 1.0, shown when articles span several years) | [TESTED] (existing tests) |
| Category filter, search, "load more" | Yes | [TESTED] (public browser test) |
| Event status (upcoming … completed) | Yes (FU 1.0) | [TESTED] |
| **Project archive with status and year filters** | **Was missing; added (lightweight)** | [TESTED] at 390, 820 and 1440 px, et and en |

The project archive reuses the existing `site-content.js` project registry and the existing home page cards. No second project system was created. The cards remain normal links if JavaScript is unavailable.

## 9. Mobile admin verification [TESTED]

- **Bottom navigation:** Avaleht · Kuluaruanne* · Uudised · Kontroll* · **Rohkem**. Items marked * appear only for users with that permission. That is at most 5 buttons, with no horizontal scrolling.
- **"Rohkem" (More)** opens a sheet that lists exactly the visible sidebar items:
  - Content: News, Partners, Media library, Events and projects;
  - Finance: Documents, Invoices, Quotations, for finance access only;
  - Administration: Review, Audit, Resignation.
- Permissions are the same as on desktop, and the server still checks every request.
- The sheet closes with Escape, ✕, a backdrop tap or after navigation. `aria-expanded` is kept in sync.
- On tablet the sheet is laid out in columns. On desktop (≥ 901 px) it never appears.
- Browser test `staff-app/test/content-admin.browser.mjs` checks phone (390 px), tablet (820 px) and desktop (1440 px), for an editor and for a finance user. Screenshots are saved in `staff-app/private/generated/content-admin-review/` (local, not committed).

## 10. Migration status

| Migration | Content | Type | Status |
|---|---|---|---|
| 016 | Expense payments (Kuluaruanne 2.0) | additive | [TESTED] on PGlite |
| 017 | Media library, partners, publications (FU 1.0) | additive | [TESTED] |
| 018 | Unique KA number index; skipped with a warning if historical duplicates exist | additive | [TESTED] |
| 019 | `site_content_settings`; publication log accepts `site-content` (CHECK constraint replaced) | additive | [TESTED] |

- Order: 016 → 017 → 018 → 019. Production Vercel builds run `db-migrate` and `db-check` before building.
- **None of these migrations was run against a real database.** [EXTERNAL]
- None of them deletes or rewrites data.
- If the code runs before 019 is applied (for example a preview on an unmigrated database), the media usage check tolerates the missing table. The Events/Projects screen shows an error until 019 is applied.

## 11. Test results

| Check | Result |
|---|---|
| `npm test` (staff app, unit and integration on PGlite) | **419 / 419 pass** |
| `npm run typecheck` | pass |
| `npm run lint` / `npm run check` (root and staff app) | pass |
| `npm run build` (production build, `VERCEL_ENV` not production, so no DB actions) | pass: 6 public articles, gala summary excluded as a draft |
| `public.browser.mjs`: 8 pages × 4 widths × et/ru/en, articles, search, lightbox, API errors | pass (after the FU 1.0 test updates below) |
| `project-archive.browser.mjs` (new): archive filters at 390/820/1440, `/uudised/<slug>` direct access, refresh and 404 | pass |
| `content-admin.browser.mjs` (extended): partners, media, events/projects, More menu on phone/tablet/desktop, finance user | pass |
| Other browser suites | **Pass:** ai, expense-finance, expense-rows, financial, news-images, news-local-image, news-submit-failure, news-url-validation, resignation. **Fail (already failing before 1.1, see below):** news-submit-matrix, news-workflow, news, team-gallery |

Tests added or changed in 1.1:

- finance recipient security;
- confirmation emails;
- customer BCC;
- configuration;
- KA numbering and migration 018 (2 tests);
- the repaired ZIP and ASiC-E tests;
- the site-content API (permissions, validation, versioning, publish, media protection);
- site settings at build time and in the browser (including script-injection and unsafe-link cases);
- the build end to end with and without settings;
- the navigation test.

**Browser suites that were already failing.** Four optional browser suites fail in exactly the same way on the untouched `feature/kuluaruanne-2.0` (2b6a115), on `feature/functional-update-1.0` (dee5161) and on the integration before the 1.1 admin work (db6b361). They were checked in temporary worktrees, since removed. These failures were not caused by 1.1 and were not fixed here; they were out of scope:

- `news-submit-matrix`: success view not shown (timeout);
- `news-workflow`: one assertion `1 !== 0`;
- `news`: the "expense saved" step, after all 12 news passes;
- `team-gallery`: a bug in the test server itself (`ERR_HTTP_HEADERS_SENT`).

They most likely date from the Kuluaruanne 2.0 changes to the expense form and to the synthetic test servers. They should be repaired in a follow-up.

`public.browser.mjs` needed three updates for intended FU 1.0 changes that the optional test had not followed:

- the project is shown in the "related" block;
- long lists use "load more";
- no article is pinned as featured.

## 12. Remaining limitations

- Real email, Drive, GitHub publishing, Blob storage and Google sign-in were **not** exercised. [EXTERNAL]
- Digital signature validity is not checked; this is a structural check only.
- Settings published from the admin reach the website only after the resulting deployment of `main` (a few minutes).
- Settings published from the admin are **public** once deployed. Do not use them for embargoed content.
- Media photos on article pages are served by the staff API (`/api/staff/public/media/<id>`, responsive `?w=` variants), not by the static CDN.
- The Events and Projects screen manages the events and projects that already exist in `site-content.js`. Adding a completely new event or project still needs a code change, by design: the registry and pages are code.
- Local `main` contains an unpushed WIP commit (f5e79b6) that is part of this integration.

## 13. Required owner actions

1. **Review and approve pushing** `integration/functional-update-1.1` (and the branches it contains) to GitHub for a Vercel preview.
2. **Decide the preview environment:**
   - The preview must **not** use the production database, or migrations 018 and 019 must first be applied there deliberately.
   - The preview must **not** have a `GITHUB_TOKEN` that can write to `main`: every admin "publish" commits to `main` and triggers a **production** deployment.
3. **Confirm the finance recipients:**
   - `FINANCE_NOTIFICATION_EMAIL=finance@noortetugi.ee`;
   - the copy lists (section 4);
   - whether invoice and quotation copies should now also reach finance@ (the new behaviour);
   - whether `EXPENSE_SUBMITTER_CONFIRMATION` should be enabled.
4. Decide whether AI receipt extraction may send private receipts to OpenAI.
5. For the gala, in the admin panel (section 14):
   - upload the cover and gallery photos;
   - add the album link;
   - add and link the confirmed partners and logos;
   - review the et/en/ru text;
   - give final approval.
6. After the production deployment, check the production logs for a migration 018 warning about historical duplicate KA numbers.

## 14. Gala article: instructions for the owner (admin panel only)

The article "Ida-Virumaa Noorte Tunnustusgala 2026 toimus edukalt" is still a **draft**. Nothing is published automatically.

1. **Photos.** Go to **Meediakogu**:
   - choose the folder "Tunnustusgala 2026";
   - fill in the alt text and the photographer credit;
   - upload the cover photo (landscape, at least 1600 px wide) and the gallery photos. Large photos are reduced automatically.
2. **Partners and logos.** Go to **Partnerid**:
   - add each **confirmed** partner and upload the logo;
   - under "Kus partnerit kuvatakse", link the partner to `Sündmus: tunnustusgala-2026` and/or the summary article;
   - press **Avalda veebilehel**.
3. **Album, cover, gallery.** Go to **Sündmused ja projektid**:
   - Event `tunnustusgala-2026`: paste the official album link (`https://…`).
   - Article `ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt`: choose the cover; open "Galerii" and tick the photos; set the publication date.
   - Leave "Avaldamine" as is until the final approval.
   - Press **Salvesta**.
4. **Text review.** The text (et/en/ru) is in `translations.js` (`news.items.ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt`) and changes need a developer. It uses only confirmed facts; check names, categories and dates.
5. **Final approval.** In **Sündmused ja projektid**, set "Avaldamine" to **Avalda (lõplik kinnitus)**, press **Salvesta**, confirm, then press **Avalda veebilehel** and confirm. The website updates after the deployment.
6. Preview the JSON with **Eelvaade (JSON)** before publishing. To withdraw the article, choose **Peida (mustand)** and publish again.

## 15. Vercel preview instructions (owner approval required)

Nothing below has been done.

1. Owner approval to push. Then:

   ```sh
   git push origin integration/functional-update-1.1
   ```

   Vercel builds a preview automatically. `VERCEL_ENV=preview`: no migrations, no reconciliation.
2. Preview environment variables: a separate or branch database (or none, for a public-site-only check). No production-writing `GITHUB_TOKEN`. SMTP pointed at a test inbox, or no SMTP.
3. Check on the preview URL:
   - `/`: project filters;
   - `/uudised` and `/uudised/<slug>`: direct access and refresh;
   - `/tunnustusgala.html`;
   - Open Graph tags, for example with a social debugger on the preview URL;
   - `/admin` on a phone: the Rohkem menu.
4. Mark the result in this report's checklist.

## 16. Production checklist

- [ ] Owner approved the integration and pushed.
- [ ] Preview verified (section 15).
- [ ] Finance recipient variables set or confirmed in Vercel Production (section 4); `INVOICE_CREATOR_EMAIL` if it differs from the default.
- [ ] Database backup or point-in-time restore point confirmed in Neon.
- [ ] Merge via a pull request into `main`. The production build applies migrations 016–019 and runs `db-check`.
- [ ] Build log: no migration 018 duplicate warning (or, if there is one, record it and decide what to do).
- [ ] Smoke test:
  - a real expense report to finance@ (internal only);
  - an invoice to an internal test address;
  - the admin More menu;
  - partners and site-content publishing (look at the resulting commit).
- [ ] Gala: owner adds the materials and gives approval (section 14).

## 17. Rollback

- **Code:** redeploy the previous production deployment in Vercel ("Promote" or "Instant Rollback"), or revert the merge commit on `main`.
- **Branches:** the recovery branches in section 2 hold the exact state before 1.1. `recovery/kuluaruanne-wip-2026-12-03` holds the uncommitted work.
- **Database:** all migrations are additive, so the old code keeps working with them in place. To remove them (optional):
  - 019: `DROP TABLE site_content_settings;`, delete the `site-content` row from `content_publications`, then restore its CHECK to `('partners')`.
  - 018: `DROP INDEX IF EXISTS submissions_expense_report_number_key;`
  - 017 and 016: see the FU 1.0 and Kuluaruanne 2.0 documents.
- **Site settings:** delete or revert `published-site-content.json` in the repository. Without it the build uses the values in the code.
