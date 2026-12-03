# Noortetugi website — Functional Update 1.0: development report

Branch: `feature/functional-update-1.0` (local only — not pushed, not deployed).
Base: `feature/kuluaruanne-2.0` @ `2b6a115`. Worktree used: `~/noortetugi-functional-update`.
The main working tree (`~/MT-Noortealgatuste-Tugi`) and its uncommitted Kuluaruanne work were not touched.

Legend used throughout:

- **[TESTED]** implemented and covered by automated tests (and/or the browser smoke test);
- **[REVIEWED]** reviewed by reading code/configuration only; not changed or not testable locally;
- **[OWNER]** needs owner-provided information, a decision, or production verification.

---

## 1. Initial audit findings

- Public site: static HTML + vanilla JS, translations in `translations.js` (`"key": [et, en, ru]`), news from two
  sources — hand-authored `news-data.js` + `translations.js`, and staff-published `published-news.json`
  (committed by the staff app through the GitHub Contents API, which triggers a Vercel rebuild).
- Staff app (`staff-app/`, served at `/admin`): Express + PostgreSQL, private Vercel Blob storage, Zod strict
  validation, role/permission model (`src/permissions.js`), CSRF, rate limiting and an audit log. Tests run on PGlite.
- News workflow existed (draft → submitted → review → published) but had no unpublish or delete, no pinning,
  scheduling, relations, CTA or SEO fields, and no year archive or pagination on the public list.
- Tunnustusgala 2026 (17 Oct 2026) still showed the nomination button, countdown and registration calls to action.
- No partner or media management existed; partner logos were not managed anywhere.
- No event lifecycle: registration buttons depended on hand-edited HTML.
- The main working tree contains **uncommitted** Kuluaruanne work (see section 9); it breaks 3 tests there.
- The partner screenshot referenced in the brief **was not attached**, so no partners were seeded.

## 2. Existing functionality that was reused

- Staff authentication, sessions, CSRF, rate limiter, permission model and `database.audit` (all content actions
  are audited: `PARTNER_*`, `MEDIA_*`, `PARTNERS_PUBLISHED`, `NEWS_UNPUBLISHED`, `NEWS_DELETED`).
- The GitHub Contents API publisher (extended with `remove()` and a generic file publisher).
- Upload validation and private Blob storage (`persistUploadedFile`, `deleteStoredFile`) — the media library
  accepts images only (JPEG/PNG/WebP) through the existing news image policy.
- The public image route machinery (`?w=` / format variants) for media library images.
- Existing news form helpers, list/detail views, toast and error handling in the admin UI.
- The existing build (`tools/build-vercel.mjs`), site checker and image optimiser.
- All existing colours, typography, logo, navigation and components (no redesign).

## 3. New functionality implemented

- **Event lifecycle** `site-content.js` **[TESTED]** — statuses `upcoming`, `registration_open`,
  `registration_closed`, `in_progress`, `completed`, `cancelled` (explicit or automatic from dates). The status
  controls nomination/registration buttons, countdowns, status labels, album links and summary links via
  `data-event-*` attributes. Tunnustusgala 2026 is set to `completed`.
- **Tunnustusgala 2026 update** **[TESTED]** — the original announcement stays in the archive, is no longer the
  featured article, links to the event and shows a "this event has taken place" notice; its registration link and
  URL-only registration paragraphs are hidden. The gala page shows a completed notice; nomination button,
  countdown and nomination section are hidden.
- **Draft article** "Ida-Virumaa Noorte Tunnustusgala 2026 toimus edukalt" **[TESTED]** — et/en/ru text using only
  verified facts (date, venue, purpose, 12 categories); no statistics, winners, sponsors or finances. It is
  `published: false`: the build strips its text and draft-only images from the deployment and gives it no page or
  sitemap entry. Local preview only: `http://localhost:…/uudised.html?id=ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt&preview=1`.
- **Folder galleries** **[TESTED]** — a `galleryFolder` on an article becomes a gallery (`news-galleries.json`
  generated at build time); an empty folder shows nothing (no empty gallery).
- **Partners management** (admin + public) **[TESTED]** — create once, link to any number of news/events/projects,
  remove a link without deleting the partner, archive, delete only when unlinked, preview JSON, explicit
  "Publish to website" step with a pending-changes indicator. Public component "Partnerid ja toetajad":
  responsive grid, featured logos, no distortion (`object-fit: contain`), name fallback when a logo fails,
  acknowledgement text (e.g. EU funding line), hidden when empty; archived partners never render.
- **Media library** **[TESTED]** — upload (multi-file, client-side downscaling of large photos), folders, alt
  text, credit, usage rights, project/event tags, search/filter, copy link, replace (same URL), delete refused
  while referenced by a partner or news item (usage list shown).
- **Article pages** **[TESTED]** — `/uudised/<slug>` pages generated at build time with article-specific title,
  description, canonical and Open Graph tags; sitemap lists article URLs.

## 4. Existing functionality improved

- News list **[TESTED]**: pinned first, then by date; first featured article is the highlight card; year archive
  filter; "load more" pagination (9 per page); pinned badge.
- News article **[TESTED]**: optional primary CTA, album link, explicit related articles first, related
  project/event boxes, partners section, SEO fields used in metadata, scheduled publishing (`publishAt`).
  All optional sections are hidden when empty.
- News admin: new "Avaldamine ja seosed" form section (pinned, scheduled time, event, project, related articles,
  CTA label/URL/type, SEO title/description, social image) **[TESTED: validation + publishing; UI by syntax check]**;
  Unpublish (published → draft, removed from the website) and Delete draft buttons **[TESTED: API]**.
- Countdown script skips completed events **[TESTED via event status]**.
- Project archive (lightweight): projects have year/status in `site-content.js` and are selectable everywhere
  (news, partners, media) **[TESTED]**. A visual archive page was not added (future work).

## 5. Confirmed bugs and fixes

| Issue | Fix | Status |
|---|---|---|
| Completed gala still offered nomination/registration and countdown | Event lifecycle + page wiring | [TESTED] |
| No way to withdraw a published article | `POST /submissions/:id/unpublish` (GitHub removal first, then status DRAFT, audited) | [TESTED] |
| Drafts could not be deleted | `DELETE /submissions/:id` for DRAFT/NEEDS_CHANGES news; Blob files removed; audited | [TESTED] |
| Drive expense folders named "Kuulaaruanne" (typo) | Renamed to "Kuluaruanne" for new folders; existing folders are found by `appProperties`, so nothing breaks | [TESTED] |
| Uncertain SMTP outcome in financial document sending was swallowed silently (`financial-routes.js`) | Now logged (`financial_email_uncertain`, no message content); still never retried automatically | [TESTED: suite] |

## 6. Database and architecture changes

- Migration `017_content_management.sql` (additive only): `media_assets`, `partners` (case-insensitive unique
  name, logo FK `ON DELETE RESTRICT`, optimistic `version`), `partner_links` (cascade on partner delete),
  `content_publications` (publish history). `db-check` asserts the new schema.
- New repository `src/content-repository.js`; routes `src/content-routes.js` under `/api/staff/content`
  (all require `content:manage`; writes require CSRF and are rate-limited).
- New permission `content:manage` (editor, admin) and `news:unpublish:all` (admin).
- Public, cacheable media route `GET /api/staff/public/media/:id` (images only; the media library never stores
  finance files — those stay in submission attachments behind authorisation).
- Partners are published as `published-partners.json` through the GitHub Contents API (same mechanism as news).
- News schema gains optional `pinned`, `publishAt`, `eventId`, `projectCode`, `relatedIds`, `cta`, `seoTitle`,
  `seoDescription`, `ogImage` (emitted to the public JSON only when set).
- Build: `tools/build-content.mjs` (draft stripping, gallery manifest, article pages, sitemap).

## 7. Files and modules modified

Public site — new: `site-content.js`, `partners.js`, `content-components.css`, `published-partners.json`,
`tools/build-content.mjs`, `assets/news/tunnustusgala-2026-kokkuvote/galerii/.gitkeep`.
Modified: `news-data.js`, `news.js`, `news-home.js`, `script.js`, `tunnustusgala.html`, `uudised.html`,
`translations.js`, `vercel.json`, `tools/build-vercel.mjs`, `tools/check-site.mjs`,
`scripts/lib/news-catalog.mjs`, `package.json`.

Staff app — new: `migrations/017_content_management.sql`, `src/content-repository.js`, `src/content-routes.js`,
`src/site-content-catalog.js`, `public/content.js`, tests `test/content-management.test.js`,
`test/public-content.test.js`, `test/content-admin.browser.mjs`.
Modified: `src/app.js`, `src/database.js`, `src/github-news.js`, `src/news-publishing.js`,
`src/news-reconciliation.js`, `src/permissions.js`, `src/validation.js`, `src/drive-archive.js`,
`src/financial-routes.js`, `scripts/db-check.mjs`, `public/app.js`, `public/api.js`, `public/index.html`,
`public/staff-translations.js`, `public/styles.css`, `package.json`, existing tests (fixture, schema list,
drive-archive name).

## 8. Administrative panel changes

- Sidebar grouped into **Sisuhaldus** (Uudised, Partnerid, Meediakogu), **Finants** (Kuluaruanne, Dokumendid,
  Arved, Hinnapakkumised) and **Haldus** (Kontrollimine, Audit, Lahkumisavaldus). Groups hide themselves when
  the user can open none of their items. Server-side authorisation is unchanged and authoritative.
- New Partners and Media screens (lazy-loaded `public/content.js`), styled with the existing admin tokens.
- News form section 05 and the Unpublish / Delete draft buttons on the news detail view.
- Not changed: the mobile bottom navigation (still Home / News / Review / Audit); Partners and Media are reached
  from the sidebar on tablet/desktop.

## 9. Financial system verification results  **[REVIEWED unless stated]**

Verified OK (code reading + existing tests):

- Signature validity is never claimed (`signatureValidity: "not_verified"`); the original signed container is
  stored unchanged and SHA-256 recorded.
- Duplicate submission/notification prevention (idempotency and delivery records) works; financial emails are
  never retried automatically.
- Permissions for financial documents are role-restricted; existing financial documents remain accessible to
  authorised users (full test suite passes, no financial data or migrations were modified).

Problems found — **reported, not changed**:

1. **Security (uncommitted work in the main tree):** `data.email` is added to CC, so the full expense package
   (including IBANs) could be sent to an arbitrary external address; `mail.test.js` no longer guards this.
   Recommendation: CC only the authenticated claimant's own address or the configured finance mailbox.
2. Uncommitted work hardcodes `finance@noortetugi.ee` in the email body and `JUHEND.txt` (`mail.js`,
   `expense-package.js`) instead of using the configured value.
3. Uncommitted work breaks 3 `schema.integration` tests (ZIP packaging) in the main tree.
4. Invoice copies go only to the invoice creator mailbox; `finance@` does not receive them, and
   `invoiceCreatorEmail` is tied to the finance mailbox setting (`config.js`). Owner decision needed on intended
   recipients — recipients were **not** changed.
5. `documentNumber` on an expense report can override the generated KA number through the API. It is an explicit
   schema field, so it may be intentional; confirm.
6. No in-app path to upload a signed container after submission.
7. The new manual DOCX template is not referenced by any code.

Cannot verify locally **[OWNER]**: production environment values, SMTP delivery, Drive folder permissions,
migration state in production, DigiDoc4 signing on real documents. No real emails were sent and no real
financial records were read or modified.

## 10. Test results

- Staff app: **406 / 406 tests pass** (`npm test`, PGlite, synthetic data only); `npm run typecheck` clean;
  `npm run check` passes.
- Root: `npm run check` passes (8 HTML pages, 24 CSS/JS files); `npm run build` succeeds —
  "6 public articles, 0 galleries, drafts excluded: ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt".
- Browser smoke test `staff-app/test/content-admin.browser.mjs` (Playwright, synthetic API) passes: grouped
  navigation and permission hiding, create partner with logo and project link, pending publication banner,
  media usage view with delete disabled while in use, mobile layout; no page errors. Screenshots are written to
  `staff-app/private/generated/content-admin-review/`.
- Not run: a live end-to-end test against real Postgres/Blob/GitHub (requires production-like credentials).

## 11. Remaining limitations

- `publishAt` hides an already-deployed article on the client; the text is in the deployment, so it must not be
  used for embargoed or confidential content. Scheduled staff articles appear after the next deploy past that time.
- The Vercel rewrite `/uudised/:slug` → `/uudised/:slug.html` is unverified on a preview deployment.
- Publishing partners needs the GitHub token to be allowed to write `published-partners.json` (same repository and
  branch as `published-news.json`; expected to work, unverified).
- Media library files are publicly reachable by their (unguessable) URL by design — upload only public images.
- Event and project definitions are edited in `site-content.js` (code), not in the admin panel.
- Mobile bottom navigation does not include Partners/Media.
- The gala summary article lives in `news-data.js` (legacy source), so it is edited in the repository, not in
  the admin panel.

## 12. Required actions from the owner

1. Review the gala summary text (et/en/ru) in `translations.js` → `news.items.ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt`.
2. Provide the cover photo, gallery photos and the official photo album link (section 13).
3. Confirm partners and supply logos. Candidates from the project notes, **not yet confirmed and not added**:
   Kohtla-Järve LV, KÜSK, Jõhvi VV, Euroopa Komisjon, VKG, IVOL, Ideepuhur, Swedbank (prize).
4. Decide on the finance items in section 9 (CC behaviour in the uncommitted work, invoice recipients,
   `documentNumber` override).
5. Run migration 017 on production during deployment and check the production environment (section 14).

## 13. Instructions: gala photographs, album link and partner logos

**Cover photo** — save as `assets/news/tunnustusgala-2026-kokkuvote/kaanepilt.jpg`, landscape 3:2–8:5,
at least 1200 × 750 px.

**Gallery** — put photos (JPG/PNG/WebP) in `assets/news/tunnustusgala-2026-kokkuvote/galerii/`. The build
creates the gallery automatically in file-name order; use names like `01-....jpg`. Only publish photos you
have the right to use. Add alt text later through translations if needed.

**Album link** — in `site-content.js`, event `tunnustusgala-2026`, set `albumUrl: "https://…"`. The link
appears on the gala page, on the summary article and on the original announcement. Empty = no link.

**Publishing the summary** — in `news-data.js`, on the article
`ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt`, set `date` to the publication date and
`published: true`. Run `npm run build` locally to check; it should report 7 public articles. The gala page
then also shows the "Read the summary" link.

**Partner logos** — in `/admin` → Partnerid → "Lisa partner": enter confirmed data, choose or upload the logo
(PNG/WebP with transparency, at least 600 px wide; use "dark background" for light logos), add where the
partner is shown (e.g. Sündmus `tunnustusgala-2026`, Projekt `G01`, the summary article), save, then press
**"Avalda veebilehel"**. The website updates after the automatic redeploy.

## 14. Deployment readiness

Ready for owner review; **not deployed**. Before merging:

1. Merge order: this branch is based on `feature/kuluaruanne-2.0` (migration 016). Merge that branch first, or
   merge both together; migration 017 assumes 016 exists.
2. Deploy to a Vercel **preview** first; check `/uudised/<slug>` pages, the gala page, the news list and `/admin`.
3. Run `npm run db:migrate --workspace noortetugi-staff-app` against the target database, then `db:check`.
4. Confirm the GitHub token can write `published-partners.json`; do a first "Avalda veebilehel" with no partners
   or one confirmed partner.
5. Confirm production finance environment values and SMTP (section 9) independently of this release.

## 15. Rollback instructions

- Code: redeploy the previous production deployment in Vercel (instant), or revert the merge commit.
  Commits on this branch: `64ff612`, `3c9d0c5`, `a608571`, `6f764fe`, `8997476` + this report.
- Content: `published-partners.json` can be reverted with a normal git revert; unpublished news can be
  republished from the admin panel.
- Database: migration 017 is additive and unused by older code, so it can stay in place. To remove it fully:
  first list `SELECT blob_pathname FROM media_assets;` and delete those Blob files (they share the private
  attachment prefix, so delete only the listed paths), export any partner data you want to keep, then run
  `DROP TABLE partner_links, partners, content_publications, media_assets;` and
  `DELETE FROM schema_migrations WHERE version = '017';`.
