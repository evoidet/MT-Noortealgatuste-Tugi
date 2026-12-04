# Functional Update 1.1 — Release readiness

Date: 2026-12-04 · Release: **Functional Update 1.1** (proposed tag `fu-1.1.0` at merge) ·
Release branch: `integration/functional-update-1.1` · Dependency fixes: `security/dependency-updates` ·
Production: `main` = `fcc0315` (unchanged)

Status tags: **[verified-real]** checked against the real service · **[verified-local]** real code against a local
engine (embedded PostgreSQL 17.12, Chromium, real PDF/DOCX generation) with test doubles for external services ·
**[mock]** test double only · **[blocked]** needs an owner action or approval first.

## 0. Verdict

**NOT READY FOR PRODUCTION**

The code, the tests and the dependency fixes are ready. Four blockers remain, all outside the code:

1. **A second Vercel project can migrate the production database.** `noortetugi-site` has a production
   `STORAGE_DATABASE_URL_UNPOOLED`; its last build got as far as "migration checksums are current" before failing
   on an unrelated step. A merge to `main` would make it apply migrations 015–019 to that database outside the
   controlled release (section 1.3).
2. **A `.env` file is in the public Git history** (added 2026-06-16, removed the next day). Its contents were not
   read; it must be treated as exposed and its credentials rotated (section 7.3).
3. **The isolated Preview does not exist yet.** It needs resources and Preview-only settings that require your
   approval (section 2). Until then no real integration can be tested, and none is claimed (section 4).
4. **Preview currently shares the production Blob store token** (`BLOB_READ_WRITE_TOKEN` targets Production and
   Preview). It is inert today only because the code refuses to start the staff API on a non-isolated Preview
   [verified-real], but it has to be separated before Preview testing.

When 1–4 are done and the Preview checklist (section 4.4) passes, the verdict becomes **READY WITH CONDITIONS**
(conditions: dependency branch merged, CI required on `main`).

Nothing was merged, deployed to Production, or migrated on the production database; no production data,
production variable or repository visibility was changed; no email was sent; no resource was created; no cost was
incurred. Changes made with your authorisation are listed in section 11.

## 1. Infrastructure audit [verified-real, read-only Vercel and GitHub APIs]

### 1.1 Account and plan

| Item | Finding |
|---|---|
| Vercel team | `noortetugi`, **Hobby** plan (free), active, 1 member: `evoidet` (Owner) |
| Projects | `noortetugi`, `mt-noortealgatuste-tugi`, `noortetugi-site` (this repository) and `vooglin` (vooglin.ee, unrelated, not examined further) |
| Domains | `noortetugi.ee`, `vooglin.ee` (third-party registrar/DNS) |
| Neon | Vercel Marketplace integration, store `noortetugi-staff-db`, plan **Free** (0.5 GB storage and 100 CU-hours per project, up to 100 projects), connected to `noortetugi` **Production only** |
| Blob | `noortetugi-blob`: private, region `iad1` (US East), 21 files / 7.1 MB, connected to `noortetugi` **Production and Preview**. `noortetugi-staff-files`: private, region `arn1` (Stockholm), empty, not connected to anything |
| Deployment protection | All three projects: Vercel Authentication on every deployment except custom domains |

### 1.2 Project responsibilities

| Project | Domains | Git | Environment variables | Role |
|---|---|---|---|---|
| **noortetugi** | `noortetugi.ee` → 308 to `www.noortetugi.ee`, `www.noortetugi.ee`, `noortetugi.vercel.app` | `evoidet/MT-Noortealgatuste-Tugi`, production branch `main` | the full production set (database, SMTP, Google OAuth, Drive, Blob, GitHub, OpenAI) | **Live**: public site **and** staff app (`/admin`, `/api/staff`) from one codebase |
| **mt-noortealgatuste-tugi** | `*.vercel.app` only | same repository, `main` | none | Redundant. Production builds fail since 2026-09-08 ("STORAGE_DATABASE_URL_UNPOOLED is required") |
| **noortetugi-site** | `*.vercel.app` only | same repository, `main` | `STORAGE_DATABASE_URL_UNPOOLED` (Production) | Redundant. Production builds fail since 2026-09-20 at the news-reconciliation step (missing site origin), **after** connecting to a database and passing the migration check |

Only `noortetugi` needs the new functionality. Only it should get a Preview configuration.

### 1.3 Blocker: the redundant projects

All three build every push; on a merge to `main` all three run a Production build, and the build applies
pending migrations. `noortetugi-site` evidently reaches a database whose migrations are current, i.e. very
likely the production database. The migration runner takes an advisory lock and the migrations are idempotent,
so the risk is not corruption but **an uncontrolled second writer applying the schema change apart from the real
release**, plus a confusing failed deployment. Nothing was changed.

**Owner action (before the merge):** `noortetugi-site` → Settings → Git → Disconnect (and optionally delete its
`STORAGE_DATABASE_URL_UNPOOLED`); `mt-noortealgatuste-tugi` → Settings → Git → Disconnect. Both only serve
`*.vercel.app` addresses, so the public site is not affected. Disconnecting also cuts build usage by two thirds.

### 1.4 Preview environment of `noortetugi` today (names only, values not read)

| Variable | Targets | Assessment |
|---|---|---|
| `BLOB_READ_WRITE_TOKEN`, `BLOB_STORE_ID`, `BLOB_WEBHOOK_PUBLIC_KEY` | Production **+ Preview** | Production store shared with Preview — must be separated (blocker 4) |
| `STORAGE_DATABASE_URL` | Preview (own entry) | Unknown target, set manually. Replace with the new Preview database |
| `FINANCE_NOTIFICATION_EMAIL` | Preview (own entry) | Covered by the Preview mail redirect/suppression |
| `GOOGLE_DRIVE_INVOICE_FOLDER_ID` | all | Inert: Drive archiving is off on Preview |
| `PUBLIC_SITE_ORIGIN`, `REIMBURSEMENT_RECIPIENTS` | all | `REIMBURSEMENT_RECIPIENTS` names real staff; on Preview mail never reaches them (redirect/suppress) |
| Everything else (OAuth, session, SMTP, GitHub, OpenAI, Drive credentials, production database) | Production only | Correctly separated |

The live Preview (`noortetugi-7klifsbyz-noortetugi.vercel.app`, commit `af0c69b`) was probed with the CLI's
authenticated request [verified-real]: `/api/staff/health` and `/api/staff/session` → **503
`PREVIEW_NOT_ISOLATED`**; `/` → 200. Without Vercel login every path redirects to Vercel SSO.

## 2. Isolated Preview environment [blocked: needs approval]

### 2.1 Costs (checked before creating anything)

| Resource | Plan / limit | Expected cost |
|---|---|---|
| New Neon project `noortetugi-preview` via Vercel → Storage | Neon **Free**: up to 100 projects, 0.5 GB and 100 CU-hours **per project** | **€0**; own quota, does not use production's |
| Blob for Preview: reuse the empty private store `noortetugi-staff-files` | Hobby included Blob quota (current total use 7.1 MB) | **€0**, no new resource |
| Separate Google OAuth client for Preview (same Google Cloud project) | free | €0 |
| GitHub Actions CI | free for public repositories | €0 |
| OpenAI for Preview | optional, pay-per-use | cents; only if you enable it |

**Plan note:** Vercel's Hobby plan is intended for personal, non-commercial use. Please check whether an
association's website fits Vercel's current Hobby terms; if not, Pro is a recurring per-member monthly cost.
This is not a technical blocker for this release.

### 2.2 Exact setup (project `noortetugi`, **Preview scope only**; nothing in Production changes)

1. **Database:** Vercel → Storage → Create → Neon (Free) → `noortetugi-preview`, an EU region (e.g. Frankfurt),
   connect to project `noortetugi` with **only Preview** ticked, prefix `STORAGE`. First delete the existing
   Preview-only `STORAGE_DATABASE_URL` entry so they do not collide.
2. **Blob:** Storage → `noortetugi-blob` → Projects → `noortetugi` → untick **Preview** (Production stays).
   Storage → `noortetugi-staff-files` → Connect → `noortetugi`, **Preview only**.
3. **Preview-only variables:** `SESSION_SECRET` (new random value); `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` of a
   new OAuth client "noortetugi-preview" with redirect URI
   `https://noortetugi-git-integration-functional-update-1-1-noortetugi.vercel.app/api/staff/auth/google/callback`;
   `APP_URL`/`GOOGLE_CALLBACK_URL` = that alias; `ALLOWED_GOOGLE_DOMAIN=noortetugi.ee`;
   `ALLOWED_STAFF_EMAILS` and `ADMIN_EMAILS` = **only the owner** (restricts the Preview admin);
   `STAFF_SMTP_HOST` = the SMTP host name only (no user/password, so nothing can be sent);
   `GITHUB_REPOSITORY=evoidet/MT-Noortealgatuste-Tugi`; `GITHUB_TOKEN` = a fine-grained token for this repository
   only, *Contents: read-only* (publication fails safely) or read/write to test publishing to a branch
   `preview-content` (`GITHUB_BRANCH=preview-content`; `main` is refused by code).
   Leave unset: `PREVIEW_MAIL_REDIRECT`, `GOOGLE_DRIVE_ARCHIVE_ENABLED`, `AI_RECEIPT_EXTRACTION_ENABLED`, `OPENAI_API_KEY`.
4. **Isolation check, then enable:** confirm the new database is empty
   (`SELECT count(*) FROM information_schema.tables WHERE table_schema='public'` → 0) and that its host differs from
   production (Neon console); then `PREVIEW_DATABASE_ISOLATED=true`, `PREVIEW_RUN_MIGRATIONS=true`; redeploy.
5. `/api/staff/health` must report `environment: preview`, `databaseIsolated: true`, `mail: suppressed`,
   `githubPublishing: disabled` (or `preview-branch`), `driveArchive: disabled`, `aiReceiptExtraction: disabled`.

With your approval I can do steps 1, 2, 4, 5 and the non-secret parts of 3 through the Vercel CLI/API; the OAuth
client (Google Cloud) and the GitHub token are yours to create.

### 2.3 Email testing configuration

External delivery stays **disabled**: without `PREVIEW_MAIL_REDIRECT` the Preview suppresses every message and
records it as `previewSuppressed`; without SMTP credentials it could not send anyway [verified-local, 13 tests].
After you confirm one test mailbox: `PREVIEW_MAIL_REDIRECT=<that address>` plus SMTP user/password for Preview;
every message then goes only to that mailbox, subject prefixed `[PREVIEW]`, original recipients listed in a header.

## 3. Database migrations

### 3.1 Review of 015–019

| # | Change | Data impact |
|---|---|---|
| 015 | Drafts reserve no number (`number` nullable + CHECK "issued ⇒ number"); finance settings; reference indexes | No row or sequence changed; legacy drafts keep their reserved number |
| 016 | `expense_payments` | New table |
| 017 | Media library, partners, content publications | New tables |
| 018 | Unique KA number index | Index only; skipped with a warning if historical duplicates exist; never renumbers |
| 019 | `site_content_settings`; widens a CHECK | New table |

### 3.2 Results [verified-local: embedded PostgreSQL 17.12; also wired into CI on PostgreSQL 17]

- `migration-upgrade.postgres.mjs` (5/5): production schema (001–014) + synthetic users, expense reports, legacy
  invoice, news, attachment, review, SENT invoice `NT-AR-2026-000005`, SENT quotation `NT-HP-2026-000002`, legacy
  draft holding `NT-AR-2026-000006`, delivery → the **real** `db-migrate.mjs` applies exactly 015–019; a second run
  is "already up to date" → identifiers, numbers, statuses, timestamps, JSON and PDF checksums byte-identical →
  constraints refuse a missing number (23514), duplicate financial number (23505), duplicate KA number (23505) →
  legacy draft issued as `…000006`, next invoice `…000007`, next quotation `NT-HP-2026-000003`, new drafts
  reserve nothing → the application reads the upgraded data.
- `finance-concurrency.postgres.mjs` (6/6): empty-database migration; 018 with historical duplicates only warns;
  40 parallel KA unique; 30 parallel invoice/quotation issues unique and gap-free; one draft issued 5× in parallel
  gets one number; duplicate-submit lock.
- Staff app ↔ public site: the public site reads repository files only, never the database.
- **Not verified:** on Neon itself, and against the real production data.

### 3.3 Production migration procedure

Migrations run inside the Production build of `noortetugi` (`db-migrate` → `db-check` → news reconciliation)
before the deployment is promoted; a failure leaves the current Production live. Before the merge (read-only):
1. `SELECT version FROM schema_migrations ORDER BY version;` ends at `014`.
2. `SELECT lower(left(id,8)), count(*) FROM submissions WHERE type='expense' GROUP BY 1 HAVING count(*)>1;`
   — rows mean 018 skips its index and warns (by design, nothing renumbered).
3. Neon backup branch (section 9).

Rollback: keep the schema (additive, the old code runs on it). Drop new tables only after exporting their data; do
not restore 015's `NOT NULL` once number-less drafts exist.

## 4. Financial workflow verification

### 4.1 Verified locally [verified-local; SMTP, Drive and Blob are test doubles]

| Check | Kuluaruanne | Arve | Hinnapakkumine |
|---|---|---|---|
| Creation, validation | ✓ | ✓ | ✓ |
| Official number; client cannot forge it | ✓ KA-xxxxxxxx | ✓ NT-AR-YYYY-nnnnnn | ✓ NT-HP-YYYY-nnnnnn |
| PDF generation | ✓ | ✓ PDF + DOCX | ✓ PDF + DOCX |
| Attachments | ✓ | ✓ | ✓ |
| Signed ASiC-E: original kept byte-for-byte, structure checked | ✓ | — | — |
| Naming and archiving | ✓ Drive folder per staff member, stable collision names [mock] | ✓ blind internal archive copy [mock]; legacy invoice submissions to Drive [mock] | ✓ blind internal archive copy [mock] |
| Permissions; private files never in the public media library | ✓ | ✓ | ✓ |
| Routing: finance@ + copies to Egor Stepanov and Mihhail Komarov | ✓ [mock] | ✓ [mock] | ✓ [mock] |
| Customer delivery with internal copies in BCC | — | ✓ [mock] | ✓ [mock] |
| Applicant confirmation ("received, not approved or paid") | ✓ [mock] | n/a | n/a |
| Duplicate submission / issue prevention | ✓ + real PostgreSQL | ✓ + real PostgreSQL | ✓ + real PostgreSQL |

The production recipient configuration was not changed.

### 4.2 Preview email restriction

Redirect/suppress logic [verified-local]; the live Preview refuses to start the staff API at all [verified-real].

### 4.3 Real end-to-end [blocked]

Not performed; needs section 2. Not claimed.

### 4.4 Preview checklist (synthetic data only, after section 2)

1. Sign in on the branch alias as the owner; any other staff account must be refused (allow-list).
2. Kuluaruanne: synthetic receipt → number → PDF → upload a synthetic signed `.asice` → submit → audit shows the
   message suppressed (or, after the mailbox is confirmed, one package + one confirmation arrive there only);
   second submit refused; original container downloads unchanged.
3. Arve and Hinnapakkumine: create → issue → numbers → PDF/DOCX download → "send" (suppressed or redirected;
   header lists customer + BCC) → archive copy recorded.
4. Uploads/downloads land in `noortetugi-staff-files`, never in `noortetugi-blob` (Vercel Storage browser).
5. Admin: media, partners/logos, gallery, site settings, news draft; publication to `preview-content` only if a
   write token was given — verify on GitHub that `main` did not move.
6. Public: `/`, `/uudised`, `/uudised/<slug>` load + refresh, et/en/ru, phone/tablet/desktop.
7. Afterwards: delete the synthetic data or the whole Preview database.

## 5. Public website and administration [verified-local]

16 browser suites (real Chromium, real front-end, mocked API): news management, article create/edit, publishing
workflow, featured news, archive, `/uudised/<slug>` direct load, partners and logos, media uploads, galleries,
project archive, event statuses, admin navigation incl. "Rohkem", permissions, et/ru/en, 390/820/1440 px. Draft
preview (localhost only) and scheduled publishing (`publishAt`) are covered by unit tests. On the deployed
Preview: public pages load [verified-real]; the rest [blocked].

## 6. Tunnustusgala 2026

The summary article stays a **draft**. Gap fixed in this phase: its final text (et/en/ru) is now editable in the
admin panel (prefilled, plain text, Estonian fallback, draft text not shipped by the build).

Owner steps (admin panel only):
1. **Meediakogu** → folder "Tunnustusgala 2026" → upload cover and gallery photos with alt text and author.
2. **Partnerid** → add partner, upload logo ("Partnerite logod"), link it under "Kus partnerit kuvatakse" to
   "Sündmus: tunnustusgala-2026" and/or the summary article.
3. **Rohkem → Sündmused ja projektid**: event → "Ametliku fotoalbumi link"; article → Kaanepilt, Galerii,
   Tekst (et/en/ru) → "Salvesta".
4. When final: Avaldamine → "Avalda (lõplik kinnitus)", date → "Salvesta" → "Avalda veebilehel".

## 7. Security

### 7.1 GitHub repository

| Item | State now | Recommendation |
|---|---|---|
| Visibility | Public, user-owned, 0 forks | Unchanged (see 7.2) |
| Dependabot alerts | **Enabled** in this phase | — |
| Dependabot security updates | **Enabled** in this phase | Opens PRs against `main`; never auto-merged (auto-merge is off) |
| Secret scanning + push protection | Enabled; 0 open alerts | Keep |
| `main` protection | **Prepared, disabled**: ruleset A "main: no force-push or deletion" (no bypass); ruleset B "main: pull request and CI" (required checks `checks` and `postgres`, merge commits only, 0 approvals because you are the only maintainer, bypass: repository admin) | Activate A now (no side effects). Activate B once CI is green on `main`. B's admin bypass keeps admin-panel publishing to `main` working **only if** the publishing token belongs to the admin account. |
| CI | Added `.github/workflows/ci.yml`: lint, typecheck, unit tests, build; PostgreSQL 17 job with both database tests; separate `audit` job. No secrets, read-only token | — |
| Auto-merge | Disabled | Keep |
| Tokens | Admin publishing uses `GITHUB_TOKEN` (Production) | Fine-grained token, this repository only, Contents read/write, ≤ 1 year; separate read-only token for Preview |
| Vercel GitHub App | Not visible to my token | GitHub → Settings → Applications → Vercel → "Only select repositories" |

### 7.2 Making the repository private

- Vercel keeps deploying; no integration change needed.
- On GitHub **Free**, private user repositories lose **rulesets/branch protection** and **secret scanning/push
  protection** (these need GitHub Pro or Team). Actions minutes become limited (2,000/month on Free; this CI uses a
  few minutes per push).
- Draft article text, site settings, templates and the history (including the `.env` commit) would no longer be
  publicly readable — but anything already public must still be treated as disclosed.
- Recommendation: stay public with rulesets + Dependabot + CI (€0), or go private **with** a paid GitHub plan so
  the protections stay. Not changed.

### 7.3 Secrets and confidential documents in the history

Full scan of all 183 commits on all branches (pattern types and paths only; no values displayed or read):
- **`.env` committed in `00cb785` (2026-06-16, "gmail adding"), 105 bytes, deleted in `1c2044e` the next day; it is
  in the public history of `main`.** Contents deliberately not read. **Action:** treat every credential it may have
  held as exposed — rotate the Gmail/SMTP app password and any other secret that existed on 2026-06-16 (a
  production variable change: yours to do). Rewriting history needs a force-push to `main` and does not undo the
  exposure; it is no substitute for rotation.
- The same commit added 668 `node_modules` files (removed later; history bloat only).
- No private keys, API tokens, Blob tokens or database URLs with passwords in any tracked file (hits were
  documentation in `node_modules/dotenv` and dummy test keys).
- No Estonian personal ID codes. Estonian IBANs: the association's own account (`organization.js`, public on
  invoices) and synthetic test fixtures.
- Documents: the association's statute (public) and templates under `staff-app/private/templates` (organisation
  details only). No signed containers, receipts or personal documents.
- GitHub secret scanning: 0 open alerts.

### 7.4 npm advisories (15 → 0, branch `security/dependency-updates`)

| Package | Advisory | Production impact here |
|---|---|---|
| cross-spawn 7.0.6 (**critical** + 1 high) | Command/argument injection **on Windows** with batch files | None: production runs on Linux; reached only via `@vercel/oidc`'s CLI helper, never with user input |
| nodemailer 10.1.1 (3 moderate) | Address-parser tricks add or redirect recipients | Low: every recipient passes Zod's strict `email()` first, which rejects quotes, comments and angle brackets |
| body-parser 2.3.0 (high) | DoS via trailing bytes after a compressed body | Real but limited: JSON bodies are parsed before authentication; Vercel isolates per request |
| multer 2.4.0 (high) | DoS via pending async file filter | Low: uploads require a signed-in staff session |
| zod 4.1.11 / 4.5.4 (high) | Memory exhaustion on oversized constrained collections | Low: our arrays have `.max()`, bodies are size-limited |
| qs 6.16.0 (moderate) | `stringify` DoS with `arrayFormat: comma` | None: only server-built query strings |
| glob, minimatch, rimraf, gaxios, googleapis-common (moderate) | ReDoS / traversal in glob matching | None: only an unused cleanup path inside the Google HTTP client |
| @vercel/oidc, @vercel/cli-config, @vercel/blob, @vercel/functions (high) | Carriers of the zod/cross-spawn issues | As above |

Fix: same-major updates of the direct dependencies (nodemailer 10.6.3, multer 2.5.0, express 5.3.0 → body-parser
2.4.0 / qs 6.17.1, zod 4.6.7, @vercel/blob 2.9.0, @vercel/functions 3.12.1 → cross-spawn 7.1.2) and two scoped
overrides for exact pins inside dependencies (`@vercel/cli-config` → zod ^4.6.7, `googleapis-common` → gaxios
^7.3.1, which drops rimraf/glob/minimatch). No `npm audit fix --force`. Result: `npm audit` **0 vulnerabilities**
(including dev). Full regression on that branch: unit 434/434, browser 16/16, PostgreSQL 5/5 + 6/6, typecheck,
lint, build — all pass. Proposal: merge it into the release branch before release (awaiting your OK).

### 7.5 Data protection notes

- The production Blob store `noortetugi-blob` (staff uploads, finance attachments) is in region **iad1 (US)**; the
  spare store `noortetugi-staff-files` is in **arn1 (Stockholm)**. Consider moving production files to an EU store
  in a later, separate change (needs a data migration; not part of this release).
- The Preview will hold synthetic data only; delete its database after testing.

## 8. Regression results

| Check | Release branch | Dependency branch |
|---|---|---|
| Unit tests | 434 / 434 | 434 / 434 |
| Browser suites | 16 / 16 | 16 / 16 |
| PostgreSQL 17.12: upgrade / concurrency | 5 / 5, 6 / 6 | 5 / 5, 6 / 6 |
| Typecheck, lint, production build | pass | pass |
| Security tests (unit suite: permissions, Preview guards, forged numbers, private files, draft text) | pass | pass |
| `npm audit --omit=dev` | 15 (pre-existing) | **0** |
| GitHub Actions CI | [verified-real] run 47359855689 (`6391c2e`): `checks` ✓, `postgres` ✓ (PostgreSQL 17), `audit` ✗ (the 15 pre-existing advisories — expected until the dependency branch is merged) | [verified-real] run 47359860012 (`1117e00`): `checks` ✓, `postgres` ✓, `audit` ✓ |
| Live Preview fail-closed | [verified-real] 503 `PREVIEW_NOT_ISOLATED`, SSO-protected | — |
| Preview integration tests | [blocked] | [blocked] |

Real services verified in this phase: Vercel API (read-only), Vercel Preview behaviour, GitHub API, GitHub Actions
CI (both test databases on a real PostgreSQL 17 service) and the GitHub settings listed in section 11, public DNS/HTTPS. Everything else is local.

## 9. Production release checklist (only after explicit approval)

1. **Preconditions:** blockers 1–4 resolved; Preview checklist 4.4 passed; dependency branch merged into the
   release branch; CI green.
2. **Database backup:** Neon → branch `pre-fu-1.1-YYYYMMDD-HHMM` from production; note the time.
3. **Code recovery point:** note the current Production deployment of `noortetugi` (aliased to www) for Instant
   Rollback; `main` = `fcc0315`.
4. **Variables (Production, `noortetugi`):** unchanged, plus confirm `FINANCE_NOTIFICATION_EMAIL` is finance@,
   no `FINANCE_COPY_EMAILS` unless intended, `AI_RECEIPT_EXTRACTION_ENABLED` unset, `GITHUB_BRANCH` = `main`, no
   `PREVIEW_*` variable in Production; SMTP password already rotated (7.3).
5. **Migrations:** automatic in the build, 015 → 019, after the read-only checks in 3.3.
6. **Merge:** PR `integration/functional-update-1.1 → main`, merge commit, by you or with your explicit approval;
   tag `fu-1.1.0`.
7. **Deployment:** watch the `noortetugi` Production build: 5 × "Applied database migration", `db-check` ok.
8. **Smoke tests:** `/`, `/uudised`, one `/uudised/<slug>` (load + refresh), et/en/ru; `/api/staff/health` ok; sign
   in to `/admin`; "Rohkem" on a phone; open a Kuluaruanne draft without submitting; create a finance draft
   (no number reserved).
9. **Financial verification:** the first real Kuluaruanne/Arve after release reaches finance@, Egor, Mihhail and
   the applicant confirmation; numbers continue the existing sequences.
10. **Monitoring (48 h):** Vercel logs of `api/index.js`, `/api/staff/health`, admin audit log `*_FAILED` events.
11. **Afterwards:** activate ruleset B (ruleset A can be activated right away).

## 10. Owner actions required

1. **Approve** (or do yourself) the zero-cost Preview setup in 2.2 — I will then run the Vercel parts.
2. Create the Preview Google OAuth client and a Preview GitHub token.
3. Confirm the Preview test mailbox when you want email delivery tested (until then email stays disabled).
4. Disconnect Git from `noortetugi-site` and `mt-noortealgatuste-tugi` (1.3).
5. Rotate the credentials possibly contained in the 2026-06-16 `.env` (7.3).
6. Approve merging `security/dependency-updates` into the release branch.
7. Activate ruleset A now and ruleset B after the release (7.1); decide on repository visibility/plan (7.2) and the
   Vercel plan (2.1 note).
8. Gala: final materials and publication through the admin panel when ready (section 6).
9. Explicit approval before merge, Production deployment and production migrations.

## 11. Changes made in this phase

| Change | Where | Reversible |
|---|---|---|
| Dependabot alerts + security updates enabled | GitHub settings (authorised) | yes |
| Rulesets A and B created **disabled** | GitHub settings (prepared as requested) | yes (delete) |
| CI workflow | release branch | yes |
| Admin-editable article text; upgrade migration test | release branch | yes |
| Dependency fixes | branch `security/dependency-updates` (not merged) | yes |
| Readiness report renamed 1.2 → **1.1** | release branch | — |
| Vercel CLI device login (owner-approved); read-only API calls | WSL | `vercel logout` |

**Version numbering resolved:** this release is **Functional Update 1.1**. The branch, the migrations and all
previous reports use 1.1; the earlier "1.2" file name labelled this readiness phase, not a different release. The
report is now `FUNCTIONAL-UPDATE-1.1-RELEASE-READINESS.md`; the next functional release will be 1.2.

## 12. Rollback

- **Code:** Vercel → `noortetugi` → Deployments → previous Production → Instant Rollback; in Git, revert the merge
  commit via PR (no force-push).
- **Database:** keep the additive schema; restore from the Neon backup branch only if data was damaged (export
  later writes first).
- **Content:** `published-*.json` changes are ordinary commits, revertible one by one.
- **Dependencies:** revert the dependency merge commit.
- **Preview / GitHub settings:** delete the Preview database and store connection; disable or delete the rulesets.

## 13. Remaining limitations

1. No real integration verified end-to-end on Preview (blocked on section 10).
2. Migrations verified on PostgreSQL 17, not on Neon; production data not inspected.
3. News publishing requires OpenAI; the "AI not configured" toast is misleading (UX decision pending).
4. Digital signatures are checked structurally only.
5. The manual-fill Kuluaruanne template contains the alias `egor@noortetugi.ee` (owner-provided, unchanged).
6. Production Blob files are stored in the US region (7.5).
