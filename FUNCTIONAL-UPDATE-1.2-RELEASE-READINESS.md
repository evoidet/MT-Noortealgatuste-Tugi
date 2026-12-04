# Functional Update 1.2 — Release readiness

Date: 2026-12-04 · Branch: `integration/functional-update-1.1` · Base: `origin/main` = `fcc0315` (unchanged)

Status tags: **[verified-real]** checked against the real service · **[verified-local]** real code against a real
local engine (embedded PostgreSQL, Chromium, real PDF/DOCX generation) · **[mock]** only a test double ·
**[not verified]** not checked · **[blocked]** needs an owner action first.

## 0. Verdict

**NOT READY FOR PRODUCTION**

The code is complete and every automated check passes (section 8). The release is blocked by infrastructure, not code:

1. Vercel access is not available to me (`vercel whoami` → logged out). I could not inspect environment variables,
   domains, or create the isolated Preview database/Blob store. Sections 1–2 are therefore based on GitHub and DNS
   evidence and are **not** confirmed in the Vercel dashboard.
2. No real integration has been exercised on the Preview: Neon, SMTP, Google Drive, Vercel Blob, GitHub publishing
   to a test branch, and Google sign-in are all **[blocked]**. The specification forbids declaring them verified
   from mocks, and I have not.
3. Two of the three Vercel projects connected to this repository would also run a Production build on merge.
   Until it is confirmed what database those projects point to, merging to `main` is a risk (section 1.3).

It becomes **READY WITH CONDITIONS** once the owner actions in section 10 (items 1–5) are done and the Preview
checklist in section 4.4 passes; I can do the checking part as soon as `vercel login` is available.

Nothing was merged, deployed to Production, or migrated on the production database. No Vercel, GitHub or
organisation setting was changed. No email was sent.

## 1. Infrastructure audit

### 1.1 Evidence (read-only)

| Source | Finding |
|---|---|
| GitHub deployments API | All three Vercel projects (`noortetugi`, `mt-noortealgatuste-tugi`, `noortetugi-site`) are connected to `evoidet/MT-Noortealgatuste-Tugi` and build **every push**, Production from `main`, Preview from other branches. 140 production deployments each since 2026-06-03. |
| Production builds of `main` (`fcc0315`) | `noortetugi`: **success**. `mt-noortealgatuste-tugi`: **failure**. `noortetugi-site`: **failure**. |
| Last successful production build | `mt-noortealgatuste-tugi`: 2026-09-08 (`a81b638`). `noortetugi-site`: 2026-09-20 (`09a1b4f`). Both have failed on every production build since. |
| DNS / HTTP | `noortetugi.ee` → 76.76.21.21 (Vercel), 308 → `https://www.noortetugi.ee/`. `www.noortetugi.ee` → `cname.vercel-dns-0.com`, 200, `server: Vercel`. `https://www.noortetugi.ee/api/staff/health` → `{"ok":true,"database":"ok"}`. `admin.`/`staff.` subdomains do not resolve. |
| Repository layout | One codebase serves both the public site (static `dist/`) and the staff application (`api/index.js` serverless function, `/admin`, `/api/staff/*`, see `vercel.json`). There is no separate staff-app deployment target. |
| Branches on GitHub | `main`, `integration/functional-update-1.1`, `codex/performance-financial-documents`. |

### 1.2 Project responsibilities (inferred, needs dashboard confirmation)

| Project | Role | Confidence |
|---|---|---|
| **noortetugi** | Serves `www.noortetugi.ee` and `noortetugi.ee`: public site **and** staff app (`/admin`, `/api/staff`). Holds the production integrations (database, SMTP, Drive, Blob, GitHub publishing token). | High: the only project whose production build of the current `main` succeeded, and production answers with a healthy database. |
| **mt-noortealgatuste-tugi** | No current role. Probably the original project created when the repository was imported. | Medium |
| **noortetugi-site** | No current role. Probably an earlier attempt at a static-only site. | Medium |

The two extra projects do not have different responsibilities; the same repository and build produce the same
site. They look redundant. **Nothing was deleted, disconnected, renamed or disabled.**

### 1.3 Risk from the redundant projects

On merge to `main`, all three run a Production build. `tools/build-vercel.mjs` runs database migrations during a
production build (`VERCEL_ENV=production`). If either extra project has `STORAGE_DATABASE_URL_UNPOOLED` pointing at
the production database, its build could apply migrations 015–019 too (harmless in itself — the runner takes an
advisory lock and the migrations are idempotent — but it is an uncontrolled second writer). Their builds currently
fail, but I cannot see at which step. **Owner action:** check both projects' Settings → Environment Variables and
their last build log, then disconnect Git on both (Settings → Git → Disconnect) before the release.

### 1.4 What I need from Vercel to finish the audit

`vercel login` (interactive) in this session. With it I would run read-only commands only:
`vercel project ls`, `vercel domains ls`, `vercel env ls <production|preview>` (names and targets, never values),
`vercel inspect` on the latest deployments.

## 2. Isolated Preview environment

Only one project needs the new functionality: **noortetugi**. Do not configure Preview variables on the other two.

### 2.1 Fail-closed guards already in the code [verified-local]

Until the owner configures isolation, a Preview deployment:
- answers every staff API call with 503 `PREVIEW_NOT_ISOLATED` and never opens the database;
- never runs migrations (needs `PREVIEW_DATABASE_ISOLATED=true` **and** `PREVIEW_RUN_MIGRATIONS=true`);
- redirects every email to `PREVIEW_MAIL_REDIRECT` with a `[PREVIEW]` subject, or suppresses it if unset;
- refuses GitHub publishing to `main`/`master`/`production` (`GITHUB_PUBLISHING_DISABLED`);
- keeps Google Drive archiving off unless `PREVIEW_DRIVE_ARCHIVE_ALLOWED=true`;
- keeps AI receipt reading off (`AI_RECEIPT_EXTRACTION_ENABLED` unset).

The current Preview builds (commit `fcb7d5d`) succeeded in all three projects and sit behind Vercel Authentication.

### 2.2 Configuration to create (Preview scope of project `noortetugi` only) [blocked]

| Variable / resource | Value | Notes |
|---|---|---|
| New Neon database | e.g. database `noortetugi_preview` in the existing Neon project, created **empty** (`CREATE DATABASE`), *not* a branch of production | A Neon branch copies real personal and financial data. |
| `STORAGE_DATABASE_URL`, `STORAGE_DATABASE_URL_UNPOOLED` | the new database's connection strings | Preview scope only. |
| `PREVIEW_DATABASE_ISOLATED` | `true` — **only after** the check in 2.3 | |
| `PREVIEW_RUN_MIGRATIONS` | `true` | Applies 001–019 to the empty database. |
| `PREVIEW_MAIL_REDIRECT` | one owner-chosen @noortetugi.ee test mailbox | I do not choose or invent this address. |
| New Vercel Blob store | e.g. `noortetugi-preview` → its `BLOB_READ_WRITE_TOKEN` in Preview scope | |
| `GITHUB_BRANCH` | empty (publishing off) or a test branch such as `preview-content` | `main` is refused by code regardless. Prefer a separate fine-grained token limited to this repository. |
| `APP_URL`, `GOOGLE_CALLBACK_URL` | the branch alias, e.g. `https://noortetugi-git-integration-functional-update-1-1-noortetugi.vercel.app` | Add `<APP_URL>/api/staff/auth/google/callback` to the OAuth client's redirect URIs. |
| `GOOGLE_DRIVE_ARCHIVE_ENABLED` | unset | Or a dedicated test folder + restricted service account + `PREVIEW_DRIVE_ARCHIVE_ALLOWED=true`. |
| `AI_RECEIPT_EXTRACTION_ENABLED` | unset | Off unless the owner authorises it. |
| `OPENAI_API_KEY` | optional | Without it, news publication cannot be tested (it requires AI translation). |

Production variables must stay as they are. Production variables must not have the Preview target ticked,
especially `STORAGE_DATABASE_URL*`, `BLOB_READ_WRITE_TOKEN`, `GITHUB_TOKEN`, `STAFF_SMTP_*`, Drive credentials.

### 2.3 Isolation check before setting `PREVIEW_DATABASE_ISOLATED=true`

1. Connect to the new database and confirm it is empty:
   `SELECT count(*) FROM information_schema.tables WHERE table_schema='public';` → `0`.
2. Confirm its host/database name differs from the Production variable (compare names in the Vercel UI, not values in chat).
3. Then set `PREVIEW_DATABASE_ISOLATED=true`, `PREVIEW_RUN_MIGRATIONS=true`, redeploy the Preview.
4. `<preview>/api/staff/health` must show `environment: preview`, `databaseIsolated: true`, `mail: redirected`,
   `githubPublishing: disabled` or `preview-branch`.

### 2.4 Estimated additional costs

I could not see the Vercel or Neon plans, so these are expectations to confirm in the dashboards **before** creating
anything:
- **Neon:** an extra empty database inside the existing project normally uses the same compute and adds only a
  few MB of storage — expected €0 within the current plan's limits.
- **Vercel Blob:** a second store for a few test images/PDFs — expected €0 within the included quota.
- **Vercel Preview deployments:** already being built (three per push). Disconnecting the two redundant projects
  *reduces* build usage.
- **OpenAI:** only if a key is enabled for Preview; a handful of test translations costs cents.
No paid resource was created.

## 3. Database migrations

### 3.1 Review of 015–019

| # | Change | Data impact |
|---|---|---|
| 015 | Drafts no longer reserve a number (`number` nullable + CHECK "issued ⇒ number"); finance settings table; reference-number indexes | No row or sequence changed. Legacy drafts keep the number they reserved. |
| 016 | `expense_payments` (payout record) | New table only |
| 017 | Media library, partners, content publications | New tables only |
| 018 | Unique KA number index | Index only; skipped with a warning if historical duplicates exist; never renumbers |
| 019 | `site_content_settings`; widens `content_publications.name` CHECK | New table; CHECK widened |

### 3.2 Results [verified-local, PostgreSQL 17.12 embedded; not Neon]

New test `staff-app/test/migration-upgrade.postgres.mjs` (5/5):
- builds the **production schema (001–014)** with the migrator's own bookkeeping, fills it with synthetic users,
  expense reports (submitted/approved/draft), a legacy invoice, a published news submission, an attachment, a
  review, a SENT invoice `NT-AR-2026-000005`, a SENT quotation `NT-HP-2026-000002`, a legacy **draft** that had
  reserved `NT-AR-2026-000006`, and a delivery;
- runs the **real** `scripts/db-migrate.mjs` (the production procedure): exactly 015–019 are applied; a second run
  reports "already up to date";
- every identifier, number, status, timestamp, JSON payload and PDF checksum is byte-identical after the upgrade;
- constraints: an issued document cannot lose its number (23514); duplicate financial numbers (23505) and
  duplicate KA numbers (23505, 018 index) are refused by the database;
- numbering: the legacy draft is issued with its reserved `…000006`; the next new invoice gets `…000007`,
  the next quotation `NT-HP-2026-000003`; a new draft reserves no number.

Existing `finance-concurrency.postgres.mjs` (6/6): empty-database migration; 018 with historical duplicates
leaves them untouched and only warns; 40 parallel KA creations unique; 30 parallel invoice/quotation issues unique
and gap-free; issuing one draft 5× in parallel allocates one number; duplicate-submit lock.

Staff app ↔ public site compatibility: the public site reads only repository files (`published-*.json`), never
the database, so the schema change cannot break it [verified-local: build + public browser suite].

**Not verified:** the migrations on Neon itself, and the real production data (which may contain historical
duplicate KA numbers — then 018 skips the index and warns, by design).

### 3.3 Production migration procedure

Migrations run automatically inside the Production build of project `noortetugi` (`npm run build` →
`db-migrate` → `db-check`), before the new deployment is promoted. If they fail, the build fails and the current
Production stays live. Before the merge:
1. `SELECT version FROM schema_migrations ORDER BY version;` on production must end at `014`.
2. Duplicate KA check (read-only): `SELECT lower(left(id,8)), count(*) FROM submissions WHERE type='expense' GROUP BY 1 HAVING count(*)>1;`
   — any rows mean 018 will skip its index (expected, logged).
3. Neon backup branch / snapshot with a timestamp (section 9).

Migration rollback: 015–019 are additive and compatible with the old code, so the old deployment runs on the new
schema; the schema does not need to be rolled back. Dropping 016/017/019 tables is possible only after exporting
their data; do not restore 015's `NOT NULL` once drafts without numbers exist.

## 4. Financial workflow verification

### 4.1 What is verified locally [verified-local]

Real code paths with real PDF/DOCX generation, a test database (PGlite / embedded PostgreSQL), mocked SMTP, mocked
Drive and mocked Blob:

| Check | Kuluaruanne | Arve | Hinnapakkumine |
|---|---|---|---|
| Creation, validation | ✓ | ✓ | ✓ |
| Official number (KA-xxxxxxxx / NT-AR-YYYY-nnnnnn / NT-HP-YYYY-nnnnnn), client cannot forge it | ✓ | ✓ | ✓ |
| PDF generation | ✓ | ✓ (PDF+DOCX) | ✓ (PDF+DOCX) |
| Attachments / supporting documents | ✓ | ✓ | ✓ |
| Signed ASiC-E: original container kept byte-for-byte, structure checked | ✓ | — | — |
| File naming and archiving | ✓ Drive folder per staff member, stable collision names (mock Drive) | ✓ blind internal archive copy by email (mock SMTP); legacy invoice submissions to Drive (mock) | ✓ blind internal archive copy by email (mock SMTP) |
| Permissions (member/finance/admin; private files never in the public media library) | ✓ | ✓ | ✓ |
| Finance routing: to finance@, copies to Egor Stepanov and Mihhail Komarov | ✓ (mock SMTP) | ✓ | ✓ |
| Customer delivery with internal copies in **BCC** | — | ✓ (mock SMTP) | ✓ (mock SMTP) |
| Applicant confirmation ("received, not approved or paid") | ✓ (mock SMTP) | n/a (finance staff create them) | n/a |
| Duplicate submission / duplicate issue prevention | ✓ (+ real PostgreSQL) | ✓ (+ real PostgreSQL) | ✓ (+ real PostgreSQL) |

The production recipient configuration was not changed in this phase.

### 4.2 Preview emails

Every Preview email is redirected to `PREVIEW_MAIL_REDIRECT` or suppressed [verified-local, 13 unit tests]. No
email was sent in this phase.

### 4.3 Real end-to-end [blocked]

Not performed: needs the isolated Preview (section 2). Not claimed as verified.

### 4.4 Preview checklist (to run once section 2 is done; synthetic data only)

1. Sign in with Google on the Preview alias.
2. Kuluaruanne: create with a synthetic receipt image → number KA-… → PDF → sign a synthetic container (or upload a
   test `.asice`) → submit → confirm in the test mailbox: one finance package (original recipients listed in the
   header) + one applicant confirmation; second submit refused; Drive only if a test folder is configured.
3. Arve: create → issue → number NT-AR-… → PDF/DOCX → send to the test mailbox as "customer" → the redirected
   message lists finance@ and the internal copies as BCC in its header; the internal archive copy is recorded.
4. Hinnapakkumine: the same, NT-HP-….
5. Media upload (Blob test store), partner logo, gallery photo.
6. News: draft → preview → publish to the test branch (needs `GITHUB_BRANCH=preview-content`) → verify the commit
   landed on the test branch and **not** on `main`.
7. Site settings: gala album link, article text/cover/gallery → "Avalda veebilehel" to the test branch.
8. `/uudised/<slug>` direct load and refresh; et/en/ru; phone, tablet, desktop.

## 5. Public website and administration [verified-local]

16 browser suites drive real Chromium against the real front-end with a mocked API: news management, article
create/edit, publishing workflow, featured news, archive, `/uudised/<slug>` direct load (a refresh is the same static
request), partners and logos, media uploads, galleries, project archive, event statuses, admin navigation incl. the
"Rohkem" menu, permissions, et/ru/en, 390 px / 820 px / 1440 px. Draft preview (localhost only) and scheduled
publishing (`publishAt`) are covered by unit tests, not by a browser suite.
Publication from a Preview to `main` is refused by code [verified-local]. On the deployed Preview: [blocked].

## 6. Tunnustusgala 2026

The summary article `ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt` stays a **draft**.

**Gap found and fixed:** the final article text could only be changed in `translations.js` (a developer task).
Admin → "Sündmused ja projektid" → article now has a "Tekst (eesti, inglise, vene keeles)" section, prefilled with
the current text. Plain text only (escaped when rendered); paragraphs separated by a blank line; a language left
empty falls back to Estonian so old and new wording never mix. Draft text is not shipped by the build (it is,
like `translations.js`, stored in the public repository once "Avalda veebilehel" is used). Tests: unit (save
normalisation, per-language fallback, draft text excluded from the build, article page metadata) and the mobile
admin browser suite.

### Owner instructions (admin panel only, no code changes)

1. **Photos:** Admin → Meediakogu → folder "Tunnustusgala 2026" → upload cover and gallery photos; set alt text
   and author.
2. **Partners and sponsor logos:** Admin → Partnerid → add the partner, upload the logo (folder "Partnerite logod"),
   under "Kus partnerit kuvatakse" link it to "Sündmus: tunnustusgala-2026" and/or the summary article.
3. **Album link, cover, gallery, text:** Admin → Rohkem → Sündmused ja projektid:
   - event `tunnustusgala-2026` → "Ametliku fotoalbumi link" (https://…);
   - article → Kaanepilt, Galerii (tick photos), Tekst (et/en/ru);
   - "Salvesta".
4. **Publish when ready:** Avaldamine → "Avalda (lõplik kinnitus)", set the date, "Salvesta", then
   "Avalda veebilehel". The site updates in a few minutes.

## 7. Repository security

| Item | Current state | Recommendation |
|---|---|---|
| Visibility | **Public** (user-owned, 0 forks) | See 7.1. |
| `main` protection | None; no rulesets | Now: ruleset on `main` blocking force-push and deletion (does not affect admin publishing). Later: require PR + status check, with the publishing identity as bypass actor. |
| Required status checks | None; no GitHub Actions workflows | Add a CI workflow (unit + typecheck + lint + build) and require it on PRs. |
| Secret scanning | Enabled, push protection enabled, 0 open alerts | Keep. Optionally enable validity checks. |
| Dependency security | Dependabot alerts **disabled**, security updates disabled | Enable Dependabot alerts (no code impact). `npm audit --omit=dev`: 15 pre-existing advisories (section 8) — schedule a dependency update. |
| Actions permissions | All actions allowed; default token read-only; cannot approve PRs | Fine now; restrict to verified actions when CI is added. |
| GitHub token used by the admin panel | Not visible to me | Fine-grained PAT, this repository only, `Contents: read/write`, expiry ≤ 1 year; a separate revocable token for Preview. |
| Vercel GitHub App | Not visible with my token | GitHub → Settings → Applications → Vercel → "Only select repositories"; remove access from projects you disconnect. |
| Tracked files | Document templates in `staff-app/private/templates` are in the public repo | Contain organisation details only (no secrets found in the 2026-12-04 scan); private visibility would hide them. |

### 7.1 Consequences of making the repository private

- Vercel keeps deploying (the Vercel GitHub App works with private repositories on all plans).
- On **GitHub Free**, branch protection and rulesets are **not available for private user repositories**; secret
  scanning and push protection also need GitHub Advanced Security for private repositories. Going private on the
  free plan therefore *removes* the protections recommended above. GitHub Pro (user) or a Team organisation keeps them.
- Draft article text and site settings would no longer be publicly readable in the repository.
- Existing clones are unaffected; there are no forks.
Recommendation: decide together with the plan. If staying on Free, stay public with the ruleset + Dependabot +
CI; if the content of drafts/templates should be private, move to private on a plan that keeps branch protection.
No setting was changed.

## 8. Regression results (local, WSL, Node 22, after the changes of this phase)

| Check | Result |
|---|---|
| Unit tests (`npm test`) | **434 / 434** pass (433 before + 1 new article-text test) |
| Browser suites (Chromium, mocked API) | **16 / 16** pass: ai, content-admin, expense-finance, expense-rows, financial, news, news-images, news-local-image, news-submit-failure, news-submit-matrix, news-url-validation, news-workflow, project-archive, public, resignation, team-gallery |
| PostgreSQL 17.12 (embedded) | upgrade 014→019: **5 / 5**; concurrency/numbering: **6 / 6** |
| Typecheck (`tsc`) | pass |
| Lint / syntax checks (`npm run check`, staff-app `lint`) | pass |
| Production build (`npm run build`, no `VERCEL_ENV`, so no DB actions) | pass: 6 public articles, gala summary excluded as a draft |
| Security tests | Included in the unit suite: permissions, Preview guards (13), forged financial numbers, private files not public, draft text not shipped. |
| `npm audit --omit=dev` | **15 advisories (1 critical, 7 high, 7 moderate), all pre-existing**: `package-lock.json` is identical to `main`. Relevant at runtime: `nodemailer` 10.1.1 (address-parser recipient injection), `multer` 2.4.0 and `body-parser` 2.3.0 (DoS), `zod` (memory exhaustion on oversized input), `@vercel/oidc` via `@vercel/blob`/`@vercel/functions`. `cross-spawn` (critical) is Windows-only, build-time. Not changed in this phase (unrelated to FU 1.1); recommended as a separate, tested dependency update before or right after the release. |
| Preview integration tests | **[blocked]**, see sections 2 and 4.4 |

Mocked vs real: everything above is local. Real services verified in this phase: GitHub (read-only API),
public DNS/HTTPS of production (read-only), Vercel Preview build status (via GitHub). Nothing else.

## 9. Production release checklist (only after explicit owner approval)

1. **Preconditions:** section 4.4 passed on the Preview; redundant Vercel projects disconnected (1.3).
2. **Database backup:** Neon → create branch `pre-fu-1.1-YYYYMMDD-HHMM` from production (point-in-time restore point); note its timestamp.
3. **Recovery point for code:** note the current Production deployment of `noortetugi` (Vercel → Deployments → the one aliased to www.noortetugi.ee) for Instant Rollback; `main` = `fcc0315`.
4. **Environment variables (Production scope, `noortetugi`):** unchanged, plus confirm: `FINANCE_NOTIFICATION_EMAIL=finance@noortetugi.ee`; no `FINANCE_COPY_EMAILS` (defaults to Egor Stepanov + Mihhail Komarov) unless intentionally set; `AI_RECEIPT_EXTRACTION_ENABLED` unset; `GITHUB_BRANCH` unset or `main`; no `PREVIEW_*` variable in Production.
5. **Migration order:** automatic in the build: 015 → 016 → 017 → 018 → 019, after the read-only checks in 3.3.
6. **Merge:** PR `integration/functional-update-1.1 → main`, review the diff, merge commit (no squash, no force-push). Merge only by the owner or with explicit approval.
7. **Deployment:** the Production build of `noortetugi` runs; watch its log for "Applied database migration …" ×5 and `db-check` success.
8. **Smoke tests:** home, `/uudised`, one `/uudised/<slug>` (load + refresh), et/en/ru; `/api/staff/health` = ok; sign in to `/admin`; "Rohkem" on a phone; open a Kuluaruanne draft without submitting; create a finance draft (no number reserved) and delete/leave it.
9. **Financial verification:** the first real Kuluaruanne / Arve after release — confirm delivery in finance@, Egor's and Mihhail's mailboxes and the applicant confirmation; confirm the number continues the existing sequence.
10. **Monitoring (first 48 h):** Vercel → Logs for `api/index.js` errors; `/api/staff/health`; admin audit log for `*_FAILED` events.

## 10. Owner actions required

1. Run `! wsl -d Ubuntu -- vercel login` in this session (or confirm the project roles in section 1.2 yourself).
2. Check the two redundant projects' environment variables/build logs, then disconnect their Git integration.
3. Create the empty Preview database and Blob store (after confirming cost, 2.4); choose the `PREVIEW_MAIL_REDIRECT` mailbox.
4. Set the Preview variables of `noortetugi` (2.2), run the isolation check (2.3), redeploy the Preview.
5. Add the Preview OAuth redirect URI in Google Cloud.
6. Decide: repository visibility/plan, `main` ruleset, Dependabot alerts (section 7).
7. Gala: upload final materials and publish through the admin panel when ready (section 6).
8. Explicit approval before merge, production deployment and production migrations.

## 11. Rollback

- **Code:** Vercel → `noortetugi` → Deployments → previous Production deployment → Instant Rollback (seconds). In Git: revert the merge commit through a PR; no force-push.
- **Database:** keep the new schema (additive, compatible with the old code). Restore from the Neon backup branch only if data was damaged; that discards writes made after the backup, so export them first.
- **Content:** `published-*.json` changes are ordinary commits on `main` and can be reverted individually.
- **Preview:** delete the Preview database/Blob store and the branch; Production is not affected.

## 12. Remaining limitations

1. Vercel configuration, domains and env separation not inspected (no access).
2. No real integration verified on Preview (blocked on section 10).
3. Migrations verified on embedded PostgreSQL 17.12, not on Neon; production data not inspected.
4. News publishing requires OpenAI; the "AI not configured" toast is misleading (unchanged; UX decision for the owner).
5. Digital signatures are checked structurally only; signature validity is not verified.
6. The manual-fill Kuluaruanne template still contains `egor@noortetugi.ee` (an alias; owner-provided, unchanged).
7. Public repository with unprotected `main` (section 7).
8. 15 pre-existing `npm audit` advisories in production dependencies (section 8).
