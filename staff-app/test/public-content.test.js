// Functional update 1.0: public event lifecycle, draft handling, build steps
// and the partners component. Pure functions and vm sandboxes only.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  articlePageHtml,
  buildContent,
  draftAssetPaths,
  publicArticles,
  sitemapWithArticles,
  stripNewsEntries
} from "../../tools/build-content.mjs";
import { loadTranslationCatalog, loadNewsItems } from "../../scripts/lib/news-catalog.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file) => readFile(resolve(root, file), "utf8");
const SUMMARY_ID = "ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt";
const ANNOUNCEMENT_ID = "ida-virumaa-noorte-tunnustusgala-toimub-taas";

async function siteContent() {
  const window = {};
  vm.runInNewContext(await read("site-content.js"), { window, Date, URL, Promise });
  return window.SiteContent;
}

async function browserNews({ search = "", hostname = "www.noortetugi.ee", pathname = "/uudised.html" } = {}) {
  const window = {
    location: { search, hostname, pathname },
    I18N: { localizeNewsItems: (items) => items, t: () => "", getLanguage: () => "et" }
  };
  vm.runInNewContext(await read("news-data.js"), { window, URLSearchParams, Date });
  return window;
}

test("event status: explicit override wins; auto status follows the dates", async () => {
  const content = await siteContent();
  assert.equal(content.resolveStatus(content.findEvent("tunnustusgala-2026")), "completed");
  assert.equal(content.isRegistrationOpen("tunnustusgala-2026"), false);
  assert.equal(content.isCountdownActive("tunnustusgala-2026"), false);

  const event = {
    status: "auto", registrationUrl: "https://example.org/form",
    registrationOpens: "2027-01-01T00:00:00Z", registrationCloses: "2027-02-01T00:00:00Z",
    start: "2027-03-01T10:00:00Z", end: "2027-03-01T20:00:00Z"
  };
  const at = (iso) => content.resolveStatus(event, Date.parse(iso));
  assert.equal(at("2026-12-01T00:00:00Z"), "upcoming");
  assert.equal(at("2027-01-15T00:00:00Z"), "registration_open");
  assert.equal(at("2027-02-15T00:00:00Z"), "registration_closed");
  assert.equal(at("2027-03-01T12:00:00Z"), "in_progress");
  assert.equal(at("2027-03-02T00:00:00Z"), "completed");
  assert.equal(content.resolveStatus({ ...event, status: "cancelled" }, Date.parse("2027-01-15T00:00:00Z")), "cancelled");
  assert.equal(content.eventLink(content.findEvent("tunnustusgala-2026"), "registration"), "",
    "a completed event never exposes its registration link");
  assert.equal(content.eventLink(content.findEvent("tunnustusgala-2026"), "album"), "",
    "an empty album URL produces no link");
});

test("draft articles are hidden publicly and previewable only on localhost", async () => {
  const production = await browserNews({ search: `?id=${SUMMARY_ID}` });
  assert.ok(!production.NEWS_ITEMS.some((item) => item.id === SUMMARY_ID));
  assert.ok(production.NEWS_ITEMS.some((item) => item.id === ANNOUNCEMENT_ID), "original announcement is kept");
  assert.ok(production.NEWS_CATALOGUE.some((item) => item.id === SUMMARY_ID), "tools still see the draft");

  const productionPreview = await browserNews({ search: `?id=${SUMMARY_ID}&preview=1` });
  assert.ok(!productionPreview.NEWS_ITEMS.some((item) => item.id === SUMMARY_ID), "no preview in production");

  const local = await browserNews({ search: `?id=${SUMMARY_ID}&preview=1`, hostname: "localhost" });
  assert.ok(local.NEWS_ITEMS.some((item) => item.id === SUMMARY_ID));
  assert.equal(local.NEWS_PREVIEW, true);

  const pretty = await browserNews({ pathname: `/uudised/${ANNOUNCEMENT_ID}` });
  assert.equal(pretty.NEWS_ARTICLE_ID, ANNOUNCEMENT_ID);
});

test("gala announcement is no longer featured and points to the event lifecycle", async () => {
  const items = loadNewsItems(await read("news-data.js"));
  const announcement = items.find((item) => item.id === ANNOUNCEMENT_ID);
  const summary = items.find((item) => item.id === SUMMARY_ID);
  assert.equal(announcement.published, true);
  assert.equal(announcement.featured, false);
  assert.equal(announcement.eventId, "tunnustusgala-2026");
  assert.equal(summary.published, false, "the summary stays a draft until reviewed");
  assert.equal(summary.galleryFolder, "/assets/news/tunnustusgala-2026-kokkuvote/galerii");
});

test("build removes draft article text and draft-only photos from the deployment", async () => {
  const source = await read("translations.js");
  const items = loadNewsItems(await read("news-data.js"));
  const stripped = stripNewsEntries(source, [SUMMARY_ID]);
  const catalogue = loadTranslationCatalog(stripped);
  assert.equal(catalogue.et[`news.items.${SUMMARY_ID}`], undefined);
  assert.ok(catalogue.et[`news.items.${ANNOUNCEMENT_ID}`].title, "published articles keep their text");
  assert.ok(catalogue.et["partners.title"], "other keys are untouched");
  assert.deepEqual(draftAssetPaths(items).sort(), [
    "/news/tunnustusgala-2026-kokkuvote/galerii",
    "/news/tunnustusgala-2026-kokkuvote/kaanepilt.jpg"
  ]);
});

test("article pages carry article metadata and the sitemap lists public articles", async () => {
  const template = await read("uudised.html");
  const html = articlePageHtml(template, {
    id: "naide", title: "Näide <pealkiri>", excerpt: "Lühikirjeldus", image: "/assets/news/naide.jpg"
  });
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.noortetugi\.ee\/uudised\/naide">/);
  assert.match(html, /<meta property="og:title" content="Näide &lt;pealkiri&gt;">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/www\.noortetugi\.ee\/assets\/news\/naide\.jpg">/);
  assert.match(html, /<meta property="og:type" content="article">/);

  const items = loadNewsItems(await read("news-data.js"));
  const catalogue = loadTranslationCatalog(await read("translations.js"));
  const future = { submissionId: "00000000-0000-4000-8000-000000000001", id: "tulevik", published: true,
    title: "Tulevik", publishAt: "2999-01-01T00:00:00Z", sourceLanguage: "et" };
  const articles = publicArticles(items, catalogue, [future], Date.parse("2026-12-03T00:00:00Z"));
  assert.ok(!articles.some((article) => article.id === SUMMARY_ID), "drafts get no page");
  assert.ok(!articles.some((article) => article.id === "tulevik"), "scheduled articles wait for their time");
  const sitemap = sitemapWithArticles(await read("sitemap.xml"), articles);
  assert.match(sitemap, new RegExp(`/uudised/${ANNOUNCEMENT_ID}</loc>`));
  assert.doesNotMatch(sitemap, /uudised\.html\?id=/);
});

test("partners component hides empty sections and never renders inactive partners", async () => {
  const window = { I18N: { t: (key) => key } };
  vm.runInNewContext(await read("partners.js"), { window, URL, Promise });
  const catalogue = {
    partners: {
      a: { name: "Rahastaja", status: "active", category: "funder", size: "featured", priority: 0, url: "https://a.example/",
        logo: { src: "/api/staff/public/media/x", width: 400, height: 100, background: "light" } },
      b: { name: "Arhiveeritud", status: "archived", category: "sponsor" }
    },
    targets: { "event:tunnustusgala-2026": [{ partnerId: "b", order: 1 }, { partnerId: "a", order: 2 }] }
  };
  // Arrays created inside the vm realm are copied before strict comparison.
  assert.deepEqual([...window.SitePartners.partnersFor(catalogue, "news:muu")], []);
  const partners = window.SitePartners.partnersFor(catalogue, "event:tunnustusgala-2026");
  assert.deepEqual([...partners.map((partner) => partner.name)], ["Rahastaja"]);
  const html = window.SitePartners.sectionHtml(partners);
  assert.match(html, /partners-grid--featured/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /Arhiveeritud/);
});

test("admin navigation groups content, finance and administration; content screens need content:manage", async () => {
  const html = await read("staff-app/public/index.html");
  for (const group of ["Content", "Finance", "Administration"]) {
    assert.ok(html.includes(`data-i18n="staff.navigation.group${group}"`), group);
  }
  for (const view of ["partners", "media", "site-content"]) {
    assert.ok(html.includes(`data-view="${view}" data-requires="content" hidden`), view);
  }
  const app = await read("staff-app/public/app.js");
  assert.match(app, /hasAnyPermission\("content:manage"\)/);
  assert.match(app, /import\("\.\/content\.js"\)/);
  const module = await read("staff-app/public/content.js");
  assert.match(module, /export async function mountContent/);
});

test("admin site settings publish the gala summary with media-library photos, at build and in the browser", async () => {
  const cover = { src: "/api/staff/public/media/11111111-1111-4111-8111-111111111111", width: 1600, height: 1000, alt: "Gala" };
  const photo = { src: "/api/staff/public/media/22222222-2222-4222-8222-222222222222", width: 1200, height: 800, alt: "" };
  const overrides = {
    events: { "tunnustusgala-2026": { albumUrl: "https://photos.example.org/gala" } },
    projects: { "projektikirjutamise-laager": { status: "active", years: [2026, 2027] } },
    articles: { [SUMMARY_ID]: { published: true, date: "2026-12-10", cover, gallery: [photo, { src: "https://evil.example/x.jpg" }] } }
  };

  const items = loadNewsItems(await read("news-data.js"), { overrides });
  const summary = items.find((item) => item.id === SUMMARY_ID);
  assert.equal(summary.published, true);
  assert.equal(summary.date, "2026-12-10");
  assert.equal(summary.image, cover.src);
  assert.deepEqual(JSON.parse(JSON.stringify(summary.gallery)), [photo], "only media-library photos are accepted");
  assert.ok(!draftAssetPaths(items).some((path) => path.startsWith("/news/tunnustusgala-2026-kokkuvote/galerii")),
    "the folder gallery ships once the article is published");

  const window = {
    SITE_CONTENT_OVERRIDES: overrides,
    location: { search: "", hostname: "www.noortetugi.ee", pathname: "/uudised.html" },
    I18N: { localizeNewsItems: (list) => list, t: () => "", getLanguage: () => "et" }
  };
  vm.runInNewContext(await read("news-data.js"), { window, URLSearchParams, Date });
  assert.ok(window.NEWS_ITEMS.some((item) => item.id === SUMMARY_ID), "published by the admin setting");

  const siteWindow = { SITE_CONTENT_OVERRIDES: overrides };
  vm.runInNewContext(await read("site-content.js"), { window: siteWindow, Date, URL, Promise });
  assert.equal(siteWindow.SiteContent.eventLink(siteWindow.SiteContent.findEvent("tunnustusgala-2026"), "album"),
    "https://photos.example.org/gala");
  const camp = siteWindow.SITE_CONTENT.projects.find((project) => project.slug === "projektikirjutamise-laager");
  assert.equal(camp.status, "active");
  assert.deepEqual(camp.years, [2026, 2027]);

  const unsafe = { SITE_CONTENT_OVERRIDES: { events: { "tunnustusgala-2026": { status: "nonsense", albumUrl: "javascript:alert(1)" } } } };
  vm.runInNewContext(await read("site-content.js"), { window: unsafe, Date, URL, Promise });
  assert.equal(unsafe.SiteContent.resolveStatus(unsafe.SiteContent.findEvent("tunnustusgala-2026")), "completed",
    "invalid values keep the default");
  assert.equal(unsafe.SiteContent.eventLink(unsafe.SiteContent.findEvent("tunnustusgala-2026"), "album"), "");
});

test("build applies published-site-content.json to pages, translations and the deployed scripts", async (t) => {
  const { mkdtemp, mkdir, writeFile, rm, copyFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const project = await mkdtemp(resolve(tmpdir(), "site-content-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const output = resolve(project, "dist");
  await mkdir(output);
  for (const file of ["news-data.js", "translations.js", "published-news.json", "uudised.html", "sitemap.xml", "site-content.js"]) {
    await copyFile(resolve(root, file), resolve(project, file));
  }
  for (const file of ["site-content.js", "news-data.js"]) await copyFile(resolve(root, file), resolve(output, file));
  const cover = { src: "/api/staff/public/media/11111111-1111-4111-8111-111111111111", width: 1600, height: 1000, alt: "Gala" };
  await writeFile(resolve(project, "published-site-content.json"), JSON.stringify({
    version: 1, events: { "tunnustusgala-2026": { albumUrl: "https://photos.example.org/</script>" } }, projects: {},
    articles: { [SUMMARY_ID]: { published: true, date: "2026-12-10", cover } }
  }));

  const result = await buildContent(project, output, { now: Date.parse("2026-12-11T00:00:00Z") });
  assert.deepEqual(Array.from(result.draftIds), [], "the admin setting published the gala summary");
  const page = await readFile(resolve(output, "uudised", `${SUMMARY_ID}.html`), "utf8");
  assert.match(page, new RegExp(`og:image" content="https://www\\.noortetugi\\.ee${cover.src}"`));
  assert.match(await readFile(resolve(output, "sitemap.xml"), "utf8"), new RegExp(`/uudised/${SUMMARY_ID}</loc>`));
  const translations = loadTranslationCatalog(await readFile(resolve(output, "translations.js"), "utf8"));
  assert.ok(translations.et[`news.items.${SUMMARY_ID}`].title, "published text is deployed");
  const deployedSite = await readFile(resolve(output, "site-content.js"), "utf8");
  assert.match(deployedSite, /^window\.SITE_CONTENT_OVERRIDES = /);
  assert.doesNotMatch(deployedSite.split("\n")[0], /<\/script>/, "settings cannot close a script element");
  assert.match(await readFile(resolve(output, "news-data.js"), "utf8"), /^window\.SITE_CONTENT_OVERRIDES = /);

  // Without the file nothing changes: the gala summary stays a draft.
  await rm(resolve(project, "published-site-content.json"));
  for (const file of ["site-content.js", "news-data.js"]) await copyFile(resolve(root, file), resolve(output, file));
  assert.deepEqual(Array.from((await buildContent(project, output)).draftIds), [SUMMARY_ID]);
});

test("admin article text: normalised on save, applied per language with Estonian fallback, never shipped for drafts", async (t) => {
  const { normaliseSiteContent, buildSiteContentFile } = await import("../src/site-content-settings.js");
  const { withoutDraftText } = await import("../../tools/build-content.mjs");
  const catalogue = { eventIds: new Set(), projectSlugs: new Set(), articleIds: new Set([SUMMARY_ID]) };
  const entry = (text) => ({ publication: "", date: "", coverMediaId: "", galleryMediaIds: [], text });

  // Paragraphs: blank lines split, single line breaks join, empty languages are dropped.
  const saved = normaliseSiteContent({ events: {}, projects: {}, articles: { [SUMMARY_ID]: entry({
    et: { title: "Uus pealkiri", excerpt: "Kokkuvõte", content: "Esimene\r\nrida\n\n\n  Teine lõik  \n" },
    en: { title: "", excerpt: "", content: "" },
    ru: { title: "Новый заголовок", excerpt: "", content: "Абзац" }
  }) } }, catalogue);
  assert.deepEqual(saved.issues, []);
  assert.deepEqual(saved.value.articles[SUMMARY_ID].text, {
    et: { title: "Uus pealkiri", excerpt: "Kokkuvõte", content: "Esimene rida\n\nTeine lõik" },
    ru: { title: "Новый заголовок", content: "Абзац" }
  });
  const file = JSON.parse(buildSiteContentFile(saved.value, new Map()));
  assert.deepEqual(file.articles[SUMMARY_ID].text.et.content, ["Esimene rida", "Teine lõik"]);

  // A changed text needs the Estonian title; clearing every field restores the code text.
  const noTitle = normaliseSiteContent({ events: {}, projects: {}, articles: { [SUMMARY_ID]: entry({ en: { title: "Only English", excerpt: "", content: "" } }) } }, catalogue);
  assert.equal(noTitle.issues[0].field, `articles.${SUMMARY_ID}.text.et.title`);
  const cleared = normaliseSiteContent({ events: {}, projects: {}, articles: { [SUMMARY_ID]: entry({ et: { title: "", excerpt: "", content: "" } }) } }, catalogue);
  assert.deepEqual(cleared.value.articles, {});

  // Site: Russian uses its own fields and the Estonian override for the rest; English falls back to Estonian.
  const overrides = { articles: { [SUMMARY_ID]: { published: true, ...file.articles[SUMMARY_ID] } } };
  for (const [language, title, excerpt] of [["ru", "Новый заголовок", "Kokkuvõte"], ["en", "Uus pealkiri", "Kokkuvõte"]]) {
    const window = {
      SITE_CONTENT_OVERRIDES: overrides,
      location: { search: "", hostname: "www.noortetugi.ee", pathname: "/uudised.html" },
      I18N: { localizeNewsItems: (list) => list.map((item) => ({ ...item, title: "Vana", excerpt: "Vana", content: ["Vana"] })), t: () => "", getLanguage: () => language }
    };
    vm.runInNewContext(await read("news-data.js"), { window, URLSearchParams, Date });
    const item = window.NEWS_ITEMS.find((news) => news.id === SUMMARY_ID);
    assert.equal(item.title, title);
    assert.equal(item.excerpt, excerpt);
    assert.ok(!JSON.stringify(item.content).includes("Vana"), "old text is never mixed in");
  }

  // Build: published text reaches the article page; draft text never reaches the deployed scripts.
  const { mkdtemp, mkdir, writeFile, rm, copyFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const project = await mkdtemp(resolve(tmpdir(), "article-text-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const output = resolve(project, "dist");
  await mkdir(output);
  for (const name of ["news-data.js", "translations.js", "published-news.json", "uudised.html", "sitemap.xml", "site-content.js"]) {
    await copyFile(resolve(root, name), resolve(project, name));
  }
  const secret = "SALAJANE-MUSTAND-TEKST";
  const draftText = { et: { title: secret, content: [secret] } };
  for (const published of [true, false]) {
    for (const name of ["site-content.js", "news-data.js"]) await copyFile(resolve(root, name), resolve(output, name));
    await writeFile(resolve(project, "published-site-content.json"), JSON.stringify({
      version: 1, events: {}, projects: {}, articles: { [SUMMARY_ID]: { ...(published ? { published: true } : {}), text: draftText } }
    }));
    await buildContent(project, output, { now: Date.parse("2026-12-11T00:00:00Z") });
    const deployed = await readFile(resolve(output, "news-data.js"), "utf8");
    if (published) {
      assert.match(deployed.split("\n")[0], new RegExp(secret));
      assert.match(await readFile(resolve(output, "uudised", `${SUMMARY_ID}.html`), "utf8"), new RegExp(`<title>${secret}`));
    } else {
      assert.doesNotMatch(deployed, new RegExp(secret), "draft text is not deployed");
      assert.doesNotMatch(await readFile(resolve(output, "site-content.js"), "utf8"), new RegExp(secret));
    }
  }
  assert.deepEqual(withoutDraftText({ articles: { a: { text: {}, date: "2026-01-01" }, b: { text: { et: {} } } } }, ["a"]),
    { articles: { a: { date: "2026-01-01" }, b: { text: { et: {} } } } });
});
