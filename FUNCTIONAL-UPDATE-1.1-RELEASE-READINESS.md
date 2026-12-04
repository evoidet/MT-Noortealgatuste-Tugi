# Functional Update 1.1 — Release readiness

Date: 2026-12-04 · Release: **Functional Update 1.1** (proposed tag `fu-1.1.0` at merge) ·
Release branch: `integration/functional-update-1.1` · Dependency fixes: `security/dependency-updates` ·
Production: `main` = `fcc0315` (unchanged)

Status tags: **[verified-real]** checked against the real service · **[verified-local]** real code against a local
engine (embedded PostgreSQL 17.12, Chromium, real PDF/DOCX generation) with test doubles for external services ·
**[mock]** test double only · **[blocked]** needs an owner action or approval first.

## 0. Verdict

**NOT READY FOR PRODUCTION** (final verdict of 2026-12-04, second round — log in section 14)

Code, tests, dependencies, CI, GitHub protection and Vercel clean-up are done and green (latest `967e1f6`).
What remains is **only owner actions** (section 10): blockers 2–4 below and the Hobby plan decision (2.6).
The Preview checklist (4.4) could therefore not be run yet; it is not claimed. Status of the blockers:

1. ~~A second Vercel project can migrate the production database.~~ **Resolved:** both redundant projects were
   disconnected and then **deleted**; their public copies return 404 (1.3).
2. **A `.env` file is in the public Git history** (added 2026-06-16, removed the next day). Contents not read.
   Rotation needs your Google account and, for the live SMTP password, a production redeploy — exact plan in 7.3.
   **Open — owner action.**
3. **Isolated Preview:** database **done and verified on Neon** (migrations 001→019 applied to the new empty
   Preview database [verified-real]); Preview variables set. Still missing: the Preview Google OAuth client and a
   read-only GitHub token (owner, 2.4). **Open — owner action.**
4. **Preview still has the production Blob token.** Needs a two-click dashboard change (2.4, no public API). A new
   code guard (`PREVIEW_BLOB_ISOLATED`) keeps the Preview staff API closed until this is done [verified-real: the
   Preview answers 503]. **Open — owner action.**

When 2–4 are done, the Preview checklist (4.4) passes and the Hobby question (2.6) is decided, the verdict becomes
**READY WITH CONDITIONS** (conditions: activate Rule B after the release; first real email only after your approval).

Nothing was merged into `main`, deployed to Production, or migrated on the production database; no production
data, production variable value or repository visibility was changed; no email was sent; no paid service was
activated. Every change is listed in sections 11 and 14.

## 1. Infrastructure audit [verified-real, read-only Vercel and GitHub APIs]

### 1.1 Account and plan

| Item | Finding |
|---|---|
| Vercel team | `noortetugi`, **Hobby** plan (free), active, 1 member: `evoidet` (Owner) |
| Projects | `noortetugi`, `mt-noortealgatuste-tugi`, `noortetugi-site` (this repository) and `vooglin` (vooglin.ee, unrelated, not examined further). **Since 2026-12-04 only `noortetugi` and `vooglin`** (the two redundant projects were deleted, 1.3) |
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

**Done (owner-approved, 2026-12-04):** dependency check first, then Git disconnected from both projects.

| Check | mt-noortealgatuste-tugi | noortetugi-site |
|---|---|---|
| Custom domains | none (only `*.vercel.app`) | none |
| Cron jobs, deploy hooks, team webhooks, analytics | none | none |
| Integrations / storage connected | none | none (one manual DB variable) |
| Referenced by code or config | no | no |
| Staff API on its old deployment | 500 (no configuration) | 500 |
| Old public copy | `mt-noortealgatuste-tugi.vercel.app` serves the site as of 2026-09-08 (200, indexable) | `noortetugi-site.vercel.app` serves the site as of 2026-09-20 (200, indexable) |

Result: `link: none` on both; `noortetugi` still linked to `main`.

**Deleted (owner-approved, 2026-12-04, second round):**
- Re-checked immediately before deletion: no Git link, no custom domain, no env variables except
  `noortetugi-site`'s copy of the production database URL (production keeps its own), no storage or
  integrations, no data. The deployments dated 2026-12-04 15:08 on both projects were **Preview** builds of our
  pushed branches (made before the disconnect at 18:55); production-only variables are not available to Preview
  builds and their logs show no migration step — the production database was not touched [verified-real].
- Backups (configuration only, no secret values): project settings, env variable names/targets and the list of the
  last 20 deployments of each project, saved in WSL under `~/vercel-audit/backups/`. The code they served is in Git.
- Deleted `mt-noortealgatuste-tugi` (`prj_wb4rUITSHRS3yMiaSWntzsxh0VNs`) and `noortetugi-site`
  (`prj_sQIvT5tAqtHzpyAfTeRU9UNokSLJ`). Team projects now: `noortetugi`, `vooglin`.
- Verified: `mt-noortealgatuste-tugi.vercel.app`, `noortetugi-site.vercel.app` and their deployment URLs now return
  **404 `DEPLOYMENT_NOT_FOUND`**; www.noortetugi.ee 200 and staff health ok [verified-real].

### 1.4 Preview environment of `noortetugi` today (names only, values not read)

| Variable | Targets | Assessment |
|---|---|---|
| `BLOB_READ_WRITE_TOKEN`, `BLOB_STORE_ID`, `BLOB_WEBHOOK_PUBLIC_KEY` | Production **+ Preview** | Production store shared with Preview — must be separated (blocker 4) |
| `STORAGE_DATABASE_URL` | Preview (own entry) | Unknown target, set manually. **Deleted 2026-12-04**; replaced by the Neon Preview store's variables (2.2) |
| `FINANCE_NOTIFICATION_EMAIL` | Preview (own entry) | Covered by the Preview mail redirect/suppression |
| `GOOGLE_DRIVE_INVOICE_FOLDER_ID` | all | Inert: Drive archiving is off on Preview |
| `PUBLIC_SITE_ORIGIN`, `REIMBURSEMENT_RECIPIENTS` | all | `REIMBURSEMENT_RECIPIENTS` names real staff; on Preview mail never reaches them (redirect/suppress) |
| Everything else (OAuth, session, SMTP, GitHub, OpenAI, Drive credentials, production database) | Production only | Correctly separated |

The live Preview (`noortetugi-7klifsbyz-noortetugi.vercel.app`, commit `af0c69b`) was probed with the CLI's
authenticated request [verified-real]: `/api/staff/health` and `/api/staff/session` → **503
`PREVIEW_NOT_ISOLATED`**; `/` → 200. Without Vercel login every path redirects to Vercel SSO.

## 2. Isolated Preview environment [approved 2026-12-04; database done, OAuth/token/Blob pending owner]

### 2.1 Costs (checked before creating anything)

| Resource | Plan / limit | Expected cost |
|---|---|---|
| New Neon project `noortetugi-preview` via Vercel → Storage | Neon **Free**: up to 100 projects, 0.5 GB and 100 CU-hours **per project** | **€0**; own quota, does not use production's |
| Blob for Preview: reuse the empty private store `noortetugi-staff-files` | Hobby included Blob quota (current total use 7.1 MB) | **€0**, no new resource |
| Separate Google OAuth client for Preview (same Google Cloud project) | free | €0 |
| GitHub Actions CI | free for public repositories | €0 |
| OpenAI for Preview | optional, pay-per-use | cents; only if you enable it |

**Plan note:** see the Hobby compliance review in 2.6 (to be decided before the Production deployment).

### 2.2 Exact setup (project `noortetugi`, **Preview scope only**; nothing in Production changes)

1. **Database:** Vercel → Storage → Create → Neon (Free) → `noortetugi-preview`, an EU region (e.g. Frankfurt),
   connect to project `noortetugi` with **only Preview** ticked, prefix `STORAGE`. First delete the existing
   Preview-only `STORAGE_DATABASE_URL` entry so they do not collide.
2. **Blob:** Storage → `noortetugi-blob` → Projects → `noortetugi` → untick **Preview** (Production stays).
   Storage → `noortetugi-staff-files` → Connect → `noortetugi`, **Preview only**.
3. **Preview-only variables:** `SESSION_SECRET` (new random value); `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` of a
   new OAuth client "noortetugi-preview" with redirect URI
   `https://noortetugi-git-integration-functional-update-11-noortetugi.vercel.app/api/staff/auth/google/callback`;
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

**Correction:** the branch alias is `noortetugi-git-integration-functional-update-11-noortetugi.vercel.app`
(Vercel drops the dot in "1.1"; an earlier version of this report spelled it "-1-1", now corrected). The variables below use the correct alias.

#### 2.2a Status of the setup (2026-12-04)

| Step | Status |
|---|---|
| 1. Database | **Done.** Old Preview `STORAGE_DATABASE_URL` (id `vTG6cc0fpngcDQoN`) deleted. Neon **Free** store `noortetugi-preview` (`store_aGNQM69kzmeTbOMf`, Frankfurt `fra1`, Neon Auth off) created and connected to `noortetugi` for **Preview only**, prefix `STORAGE`. Production stays on `noortetugi-staff-db` (Production only). Isolation proven: the Preview build applied migrations **001→019** to it, which is only possible on an empty database (production is at 014) [verified-real] |
| 2. Blob | **Owner action** — Vercel has no public API to change a Blob store's project connections (2.4 C). Until then the new guard `PREVIEW_BLOB_ISOLATED` (unset) keeps the Preview staff API closed |
| 3. Variables | **Done except the two secrets you create** (OAuth client, GitHub token: 2.4 A, B). See table below |
| 4. Isolation flag | **Done:** `PREVIEW_DATABASE_ISOLATED=true`, `PREVIEW_RUN_MIGRATIONS=true` |
| 5. Health check | Current Preview (`dpl_jtsh9i4LdUS8gxzH9Nw11PHBHS3X`, commit `ca0ef08`): **503 `PREVIEW_NOT_ISOLATED`** because the OAuth client, token and Blob flag are still missing — expected and safe [verified-real]. Without Vercel login: 302 to Vercel SSO |

Variables added — **Preview, only for branch `integration/functional-update-1.1`, all stored as Sensitive**
(other Preview branches don't get them, so they stay closed):

| Variable | Value | Why |
|---|---|---|
| `PREVIEW_DATABASE_ISOLATED`, `PREVIEW_RUN_MIGRATIONS` | `true` | after the database isolation was verified |
| `APP_URL` | branch alias | |
| `GOOGLE_CALLBACK_URL` | alias + `/api/staff/auth/google/callback` | |
| `ALLOWED_GOOGLE_DOMAIN` | `noortetugi.ee` | |
| `ALLOWED_STAFF_EMAILS`, `ADMIN_EMAILS` | the owner's address only | restricts Preview access to you |
| `STAFF_MAIL_FROM`, `STAFF_SMTP_USER` | the owner's address | required by the app's startup validation |
| `STAFF_SMTP_HOST` | `smtp.invalid` | reserved non-existent domain: nothing can be delivered |
| `STAFF_SMTP_PASSWORD` | a placeholder, not a real password | required by validation; useless for sending |
| `GITHUB_REPOSITORY` | `evoidet/MT-Noortealgatuste-Tugi` | |
| `SESSION_SECRET` | new random value, generated and piped straight into Vercel, never displayed | |

Not set (deliberately): `GITHUB_BRANCH` (publishing disabled), `PREVIEW_MAIL_REDIRECT` (all mail suppressed),
`GOOGLE_DRIVE_ARCHIVE_ENABLED`, `AI_RECEIPT_EXTRACTION_ENABLED`, `OPENAI_API_KEY`, `PREVIEW_BLOB_ISOLATED` (until
the Blob swap is verified). The Neon integration also added its standard `STORAGE_*` connection variables (Preview
only). **Decision (2026-12-04):** keep the owner address for allow-list, admin and sender. It is a mailbox
of the association's Google Workspace domain (`noortetugi.ee`, mail handled by Google); your control of it is
proven the moment you sign in to the Preview with it, because only that Google account can pass the allow-list.

### 2.4 Owner actions for the Preview — exact steps

**A. Preview Google OAuth client** (free)
1. Open https://console.cloud.google.com/apis/credentials and select the **same Google Cloud project** that holds
   the production login client (so the OAuth consent screen is shared; the user type "Internal" keeps it to
   noortetugi.ee accounts).
2. **+ Create credentials → OAuth client ID** → Application type **Web application**, name `noortetugi-preview`.
3. Authorised JavaScript origins: `https://noortetugi-git-integration-functional-update-11-noortetugi.vercel.app`
4. Authorised redirect URIs:
   `https://noortetugi-git-integration-functional-update-11-noortetugi.vercel.app/api/staff/auth/google/callback`
5. **Create**; keep the dialog open. Do **not** touch the production client.
6. Open https://vercel.com/noortetugi/noortetugi/settings/environment-variables → **Add**:
   `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; Environment: **Preview** only, then **Select a custom Preview
   branch** → `integration/functional-update-1.1`; tick **Sensitive**; Save.
   Delete the client later with one click when the release is done.

**B. Read-only GitHub token** (free)
1. Open https://github.com/settings/personal-access-tokens/new (fine-grained token).
2. Name `noortetugi-preview-readonly`; Expiration **30 days**; Resource owner `evoidet`.
3. Repository access: **Only select repositories** → `MT-Noortealgatuste-Tugi`.
4. Permissions → Repository permissions: **Contents: Read-only** (Metadata: Read-only is added automatically).
   Nothing else.
5. Generate; add it in Vercel as `GITHUB_TOKEN` exactly as in A.6 (Preview, branch-scoped, Sensitive).
   With this token and no `GITHUB_BRANCH`, the Preview can read news content but cannot publish anything.

**C. Blob separation** (free; no API exists for this, so it is a dashboard step)
1. Open https://vercel.com/noortetugi/~/stores → `noortetugi-blob` → **Projects** → on `noortetugi` choose
   edit/… and keep **only Production** ticked (untick Preview; also Development if ticked). Production is unchanged.
2. Back in Stores → `noortetugi-staff-files` (empty, private) → **Connect Project** → `noortetugi`, environments
   **Preview only**, keep the default prefix (`BLOB`).
3. Tell me; I will verify through the API that Preview now points only at `noortetugi-staff-files` and Production
   only at `noortetugi-blob`, then set `PREVIEW_BLOB_ISOLATED=true` (branch-scoped) and redeploy the Preview.
   *Note:* the region of `noortetugi-staff-files` is Stockholm (arn1), production Blob is in the US (iad1); see 13.

When A–C are done I redeploy the Preview, confirm `/api/staff/health` reports isolated database, isolated Blob,
mail suppressed and publishing disabled, and run checklist 4.4 with synthetic data.

### 2.5 Email testing configuration

External delivery stays **disabled** (your instruction, 2026-12-04): without `PREVIEW_MAIL_REDIRECT` the Preview
suppresses every message and records it as `previewSuppressed` [verified-local, 13 tests]; in addition the
Preview SMTP host is `smtp.invalid` with a placeholder password, so delivery is impossible even if suppression failed.
After you confirm one test mailbox: `PREVIEW_MAIL_REDIRECT=<that address>` plus SMTP user/password for Preview;
every message then goes only to that mailbox, subject prefixed `[PREVIEW]`, original recipients listed in a header.

### 2.6 Vercel Hobby plan compliance review (requested before the Production approval)

Sources read on 2026-12-04: Vercel Terms of Service (last updated 2026-10-19), Acceptable Use Policy (2026-04-21),
Fair Use Guidelines (2026-11-12), Hobby plan documentation (2026-11-12), pricing page. This is a reading of the
terms, not legal advice.

| Question | Finding |
|---|---|
| What Hobby allows | Terms §4: *"You shall only use the Services under a Hobby plan for your personal or non-commercial use."* |
| Is "commercial" defined? | **No** — not in the Terms, AUP, Fair Use Guidelines or plan pages |
| Non-profits mentioned? | **No** — no rule, exception or non-profit programme |
| Other relevant terms | §2: licence is "for your internal business or personal purposes"; §12 forbids reselling the service to third parties; §4: Vercel may disable Hobby deployments "with or without notice at our sole discretion" |
| Usage vs. Hobby limits | 1 M function invocations, 4 h active CPU per month; Blob 1 GB storage, 10 GB transfer (we use 7.1 MB); 1 developer seat (we have 1). Current use is far below the limits |
| Cheapest compliant alternative | **Pro: USD 20 per month** for one developer seat (includes USD 20 usage credit); viewer seats free |

**Assessment:**
- The public website of a registered non-profit association, with no advertising or sales, plausibly fits
  "non-commercial".
- The staff tool (expense reports, invoices and quotes for the association's own operations) is internal
  administration, not a commercial service to third parties. However, it does issue invoices, and Vercel can
  interpret "commercial" at its discretion.
- **Risk:** low likelihood but high impact. Vercel can pause or disable Hobby deployments without notice, which
  would take down the website and the finance tool at once.

**Options (your decision; nothing changed):**
- (a) Stay on Hobby and ask Vercel support in writing whether a registered non-profit's site plus internal
  admin tool qualifies. €0. Do this before the Production deployment, if you want certainty.
- (b) Move the team to Pro before the release. About USD 20 per month, recurring. This removes the question and
  adds support.
- (c) Stay on Hobby without asking. €0, but the risk above remains.

**Recommendation:** (a). Vercel's written answer then decides between staying on Hobby and moving to (b).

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
| `main` protection | **Prepared, disabled**: ruleset A "main: no force-push or deletion" (no bypass); ruleset B "main: pull request and CI" (required checks `checks` and `postgres`, merge commits only, 0 approvals because you are the only maintainer, bypass: repository admin) | A: **ACTIVE since 2026-12-04** (owner-approved; 7.1a). B: disabled until after the release. Activate B once CI is green on `main`. B's admin bypass keeps admin-panel publishing to `main` working **only if** the publishing token belongs to the admin account. |
| Dependabot PRs | #1–#8 opened against `main`, almost all caused by the stale `staff-app/package-lock.json` (last changed 2026-09-09; not used by the build, Vercel or CI, which use the root lock) | **Done 2026-12-04 (owner-approved):** verified that npm (workspace mode), Vercel (`npm run build`, default install) and CI (`npm ci` at the root) never read it; a clean install from the root lock does not recreate it. Removed in `967e1f6`; full regression + CI run 47412703581 green. Each PR's target version verified as already present (equal or newer) in the release lock, then #1–#8 closed with an explanatory comment. The 51 open alerts belong to `main` (39 on the deleted lock, 12 on the old root lock) and close when the release is merged |
| CI | Added `.github/workflows/ci.yml`: lint, typecheck, unit tests, build; PostgreSQL 17 job with both database tests; separate `audit` job. No secrets, read-only token | — |
| Auto-merge | Disabled | Keep |
| Tokens | Admin publishing uses `GITHUB_TOKEN` (Production) | Fine-grained token, this repository only, Contents read/write, ≤ 1 year; separate read-only token for Preview |
| Vercel GitHub App | Not visible to my token | GitHub → Settings → Applications → Vercel → "Only select repositories" |

### 7.1a Rule A — exact configuration, purpose, consequences (**activated 2026-12-04**, owner-approved)

Verified after activation [verified-real]: enforcement `active`, bypass actors 0, rules `deletion`,
`non_fast_forward`; Rule B (`28757175`) still `disabled`.

**Configuration** (ruleset id `28757174`, https://github.com/evoidet/MT-Noortealgatuste-Tugi/settings/rules/28757174):

| Setting | Value |
|---|---|
| Name | `main: no force-push or deletion` |
| Target | the default branch (`main`) only; other branches are unaffected |
| Rules | **Restrict deletions** (`deletion`) and **Block force pushes** (`non_fast_forward`) — nothing else |
| Bypass list | empty (applies to everyone, including you as admin) |
| Enforcement | **Active** (was disabled until 2026-12-04) |

**Purpose:** `main` is what Vercel deploys to www.noortetugi.ee. The rule makes it impossible — by mistake, a
compromised token or a misbehaving tool — to delete `main` or rewrite its history (force-push), which would
otherwise silently change or remove the production code and the published content history.

**What keeps working unchanged:** normal pushes and merges into `main`; pull requests; Dependabot; the Vercel
integration; **admin-panel news/content publishing** (verified in code: `staff-app/src/github-news.js` writes through
the GitHub Contents API with ordinary `PUT` commits — never a force update or ref rewrite); reverting commits.

**What it prevents (potential consequences):**
- No `git push --force` and no `git reset` + push on `main`. Undoing a release must be done with a **revert
  commit** or Vercel **Instant Rollback** (both already the plan in section 12).
- Deleting `main` is impossible (as intended).
- Purging the old `.env` from history (optional, 7.3) needs a force-push: you would temporarily disable the rule
  for that one operation and re-enable it.
- Because the bypass list is empty, even you cannot override it without first switching enforcement off (one click
  in the link above; fully reversible). It costs €0 and works on the Free plan only while the repository is public
  (7.2).

To switch it off temporarily: open the link above → Enforcement status → Disabled → Save.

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

**Rotation without breaking services (owner steps; I must not read the file, so I cannot do or check this):**

What I could verify without reading values: the current Production `STAFF_SMTP_PASSWORD` in Vercel was created
2026-08-31 and last changed 2026-09-04 — **after** the `.env` was committed. So the live SMTP password was most
likely already replaced, and the old one may simply still be valid at Google.

1. See what the file contained: open https://github.com/evoidet/MT-Noortealgatuste-Tugi/blob/00cb785/.env yourself
   (it is 105 bytes — probably an SMTP user + app password). Do not paste it anywhere.
2. If it is a Google **app password**: sign in as the account it belongs to →
   https://myaccount.google.com/apppasswords. Revoking an app password affects only clients using *that* password.
   - Any app password created on or before 2026-06-17 that is **not** the one in Vercel today → **revoke it**.
     Production is unaffected (it uses the newer one).
   - If you are not sure which one Production uses, do the safe swap instead: create a new app password →
     update the Production variable `STAFF_SMTP_PASSWORD` in
     https://vercel.com/noortetugi/noortetugi/settings/environment-variables (Production, Sensitive) → it takes effect
     with the **next Production deployment** (best: together with this release, which needs your approval anyway)
     → after that deployment send one real Kuluaruanne/Arve test → then revoke the old app passwords.
3. **Do not change the Google account password** as the "rotation": that revokes *all* app passwords at once
   and would stop production email until the variable is updated and redeployed.
4. If the file held anything else (e.g. an API key), rotate it at its provider the same way: new key → update the
   Production variable → next deployment → revoke the old key.
5. Tell me "rotated" (no values); I mark blocker 2 resolved. Optional afterwards: purge the file from history
   (needs a temporary force-push, see 7.1a) — this does not undo the exposure, so it is cosmetic.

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
lint, build — all pass. **Merged into the release branch on 2026-12-04 (your approval)**; full re-run after the
merge in section 8.

### 7.5 Data protection notes

- The production Blob store `noortetugi-blob` (staff uploads, finance attachments) is in region **iad1 (US)**; the
  spare store `noortetugi-staff-files` is in **arn1 (Stockholm)**. Consider moving production files to an EU store
  in a later, separate change (needs a data migration; not part of this release).
- The Preview will hold synthetic data only; delete its database after testing.

## 8. Regression results

| Check | Release branch before merge | Dependency branch | **Release branch, latest (`967e1f6`: merge + stale lock removed, clean install)** |
|---|---|---|---|
| Unit tests | 434 / 434 | 434 / 434 | **434 / 434** (incl. new Blob-guard cases) |
| Browser suites | 16 / 16 | 16 / 16 | **16 / 16** |
| PostgreSQL 17.12: upgrade / concurrency | 5 / 5, 6 / 6 | 5 / 5, 6 / 6 | **5 / 5, 6 / 6** |
| Typecheck, lint, production build | pass | pass | **pass**; no secrets in `dist` |
| Security tests (permissions, Preview guards, forged numbers, private files, draft text) | pass | pass | **pass** |
| `npm audit` | 15 (pre-existing) | **0** | **0** (incl. dev) |
| GitHub Actions CI | [verified-real] run 47359855689: `checks` ✓, `postgres` ✓, `audit` ✗ (pre-existing) | [verified-real] run 47359860012: all ✓ | **[verified-real] run 47405707519 (`ca0ef08`) and run 47412703581 (`967e1f6`): `checks` ✓, `postgres` ✓, `audit` ✓** |
| Migrations on real Neon | — | — | **[verified-real] 001→019 applied on the new empty Preview database; `db-check` ok** |
| Live Preview fail-closed | [verified-real] 503 | — | **[verified-real] 503 `PREVIEW_NOT_ISOLATED` (missing OAuth/token/Blob) on `dpl_B5kjPmmypLJcKmbMUhLsTkrZX5Kg` (`967e1f6`), 302 to SSO without login** |
| Preview checklist 4.4 | [blocked] | [blocked] | **not run — blocked: owner actions 2.4 A–C not yet done** (no OAuth client/token variables present; Blob connections unchanged — checked 2026-12-04) |

Real services verified in this phase: Vercel API (read-only), Vercel Preview behaviour, GitHub API, GitHub Actions
CI (both test databases on a real PostgreSQL 17 service) and the GitHub settings listed in section 11, public DNS/HTTPS. Everything else is local.

## 9. Production release checklist (only after explicit approval)

1. **Preconditions:** blockers 2–4 resolved (1 done); Preview checklist 4.4 passed; dependency branch merged
   (done); CI green (green on `967e1f6`); Hobby plan decision taken (2.6).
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
11. **Afterwards:** activate ruleset B (A is active since 2026-12-04).
12. **Preview clean-up:** delete the `noortetugi-preview` Neon store, the Preview OAuth client and the read-only
    token; remove the branch-scoped Preview variables.

## 10. Manual actions required from you (as of 2026-12-04, second round)

Blocking (I cannot do these — they need your Google or GitHub login, or there is no API):
1. **Preview Google OAuth client** — 2.4 A (Google Cloud Console + Vercel env, branch-scoped, Sensitive).
2. **Read-only GitHub token** — 2.4 B.
3. **Blob connections** — 2.4 C. Then tell me; I verify, set `PREVIEW_BLOB_ISOLATED`, redeploy and run checklist 4.4.
4. **Rotate the `.env` credentials** — 7.3. Then tell me "rotated" (no values).
5. **Hobby plan decision** — 2.6 (recommended: ask Vercel support; or move to Pro). Needed before the Production
   approval, as you asked.

Not blocking:
6. Test mailbox: only when you want email testing; outgoing email stays disabled until you explicitly approve it.
7. Gala materials and publication via the admin panel (section 6).
8. Deferred by you: repository visibility (7.2), EU region for production Blob (7.5).
9. **Separate explicit approval** before merging into `main`, deploying to Production and running production
   migrations.

Decisions taken on 2026-12-04 (done, see section 14): Rule A active (B after release); stale lock removed and
Dependabot PRs closed; redundant projects deleted; your address kept for Preview sign-in/admin.

## 11. Changes made in this phase

| Change | Where | Reversible |
|---|---|---|
| Dependabot alerts + security updates enabled | GitHub settings (authorised) | yes |
| Rulesets A and B created disabled; **A activated 2026-12-04** | GitHub settings (owner-approved) | yes (disable/delete) |
| CI workflow | release branch | yes |
| Admin-editable article text; upgrade migration test | release branch | yes |
| Dependency fixes | branch `security/dependency-updates`, **merged into the release branch 2026-12-04** | yes (revert merge) |
| Further changes on 2026-12-04 | see section 14 | |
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

1. No real integration verified end-to-end on Preview (blocked on section 2.4).
2. Migrations verified on PostgreSQL 17 and on an empty Neon database (001→019); the 014→019 upgrade path is
   verified only with synthetic data; production data not inspected.
3. News publishing requires OpenAI; the "AI not configured" toast is misleading (UX decision pending).
4. Digital signatures are checked structurally only.
5. The manual-fill Kuluaruanne template contains the alias `egor@noortetugi.ee` (owner-provided, unchanged).
6. Production Blob files are stored in the US region (7.5).
7. Vercel Hobby terms do not define "non-commercial"; plan decision pending (2.6).

## 14. Action log — 2026-12-04 (owner approvals of the same day)

| # | Action | Approval | Result / verification |
|---|---|---|---|
| 1 | Deleted Preview-only `STORAGE_DATABASE_URL` (unknown target) | zero-cost Preview setup (item 1) | Production variables untouched |
| 2 | Created Neon **Free** store `noortetugi-preview` (fra1), connected to `noortetugi` **Preview only**, prefix `STORAGE` | item 1 (€0, no paid service) | Preview build applied migrations 001→019 = empty, separate database [verified-real] |
| 3 | Added 13 Preview variables scoped to branch `integration/functional-update-1.1`, all Sensitive (2.2a) | item 1 | Session secret generated and piped, never displayed |
| 4 | Code: new fail-closed guard `PREVIEW_BLOB_ISOLATED` (commit `4934667`) + tests | item 1 (strict isolation) | Preview staff API stays 503 until Blob is separated [verified-real] |
| 5 | Verified `mt-noortealgatuste-tugi` and `noortetugi-site` have no production dependencies, then disconnected Git from both | item 3 | `link: none`; `noortetugi` still linked to `main`; www unaffected |
| 6 | Merged `security/dependency-updates` (`1117e00`) into the release branch | item 4 | Full re-run: unit 434/434, browser 16/16, PostgreSQL 5/5 + 6/6, typecheck, lint, build, audit 0, CI run 47405707519 all green |
| 7 | Pushed the release branch (Preview deployment `dpl_jtsh9i4LdUS8gxzH9Nw11PHBHS3X`) | item 4 | Preview only |
| 8 | Rule A: explained (7.1a), **not activated** | item 5 | Still disabled |
| 9 | Email: nothing enabled; Preview SMTP host `smtp.invalid` | item 6 | No message can leave the Preview |

Checks after all actions [verified-real]: `main` = `fcc0315` (unchanged); latest Production deployment still
`dpl_25Tmk2FRraraB9BSFkREMbBYaAdv` (2026-11-15); `https://www.noortetugi.ee/api/staff/health` →
`{"ok":true,"database":"ok"}`; all 51 Production variable entries unchanged (key/target/updated-time snapshot
compared before and after; no values read). No merge into `main`, no Production deployment, no production
migration, no repository visibility change, no paid service, no email.

Not done (needs you): OAuth client, read-only token, Blob move (2.4); `.env` rotation (7.3); test mailbox; the
decisions in section 10.

## 15. Action log — 2026-12-04, second round (owner decisions 1–6 of the same day)

| # | Action | Result / verification |
|---|---|---|
| 1 | **Rule A activated** (`28757174`) | enforcement `active`, no bypass, rules `deletion` + `non_fast_forward`; Rule B still disabled until after the release [verified-real] |
| 2 | Verified nothing uses `staff-app/package-lock.json` (npm workspace; Vercel and CI install at the root; no `.npmrc`; clean `npm ci` does not recreate it), then **removed it** (`967e1f6`) | full regression green (below) |
| 3 | Verified each Dependabot PR #1–#8 is already fixed in the release lock (undici 6.29.2, multer 2.5.0, body-parser 2.4.0, nodemailer 10.6.3, cross-spawn 7.1.2, qs 6.17.1, ip-address 10.7.7, zod 4.6.7), then **closed all eight** with an explanatory comment | 0 open PRs |
| 4 | Re-verified the two redundant projects, **saved configuration backups** (no secret values), **deleted both** | old URLs 404 `DEPLOYMENT_NOT_FOUND`; www 200, health ok [verified-real] |
| 5 | Kept your address for Preview sign-in/admin; outgoing email left disabled | unchanged |
| 6 | **Vercel Hobby compliance review** | section 2.6; your decision needed before Production approval |
| 7 | Repository visibility and EU Blob migration | deferred, as you decided |

**Regression after all changes (`967e1f6`, clean install from the root lock):** unit tests 434/434, browser
suites 16/16, PostgreSQL 17 upgrade 5/5 and concurrency 6/6, typecheck pass, lint pass, production build pass,
`npm audit` 0 (production and dev), no secrets in `dist`, CI run 47412703581 (`checks`, `postgres`, `audit`) green.
Preview `dpl_B5kjPmmypLJcKmbMUhLsTkrZX5Kg` correctly refuses the staff API (503 `PREVIEW_NOT_ISOLATED`) and requires
Vercel login (302) [verified-real].

**Preview test results:** checklist 4.4 **not run** — owner actions 2.4 A–C are not done yet (checked: no
`GOOGLE_CLIENT_ID` / `GITHUB_TOKEN` Preview variables; `noortetugi-blob` still connected to Production + Preview;
`noortetugi-staff-files` unconnected). No result is claimed.

**Production untouched** [verified-real]: `main` = `fcc0315`; www 200 and `/api/staff/health` ok; no Production
deployment, migration or variable change; no paid service; no email.

### 15.1 Security findings — summary

| Finding | Severity | Status |
|---|---|---|
| `.env` (105 bytes) in public history since 2026-06-16 | High until rotated | **Open — owner rotation (7.3)** |
| Preview had access to production Blob | High (isolation) | Mitigated by fail-closed guard; **open — owner Blob move (2.4 C)** |
| Second/third Vercel project could migrate production DB; outdated public copies incl. `/admin` | Medium | **Resolved** — projects deleted |
| 15 npm advisories (1 critical, Windows-only) | Medium/low in practice | **Resolved** — 0 advisories on the release branch |
| 51 Dependabot alerts on `main` | — | Superseded by the release branch; close when it is merged |
| `main` could be force-pushed or deleted | Medium | **Resolved** — Rule A active |
| No required CI on `main` | Low | Rule B prepared; activate after the release |
| Production Blob in US region | Data-protection consideration | Deferred by you (7.5) |
| Hobby "non-commercial" ambiguity: Vercel may disable deployments | Availability risk | Decision pending (2.6) |
| Secrets in tracked files / build output / GitHub secret scanning | — | None found (7.3); `dist` clean; 0 secret-scanning alerts |
