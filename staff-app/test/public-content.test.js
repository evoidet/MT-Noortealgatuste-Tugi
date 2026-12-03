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
  for (const view of ["partners", "media"]) {
    assert.ok(html.includes(`data-view="${view}" data-requires="content" hidden`), view);
  }
  const app = await read("staff-app/public/app.js");
  assert.match(app, /hasAnyPermission\("content:manage"\)/);
  assert.match(app, /import\("\.\/content\.js"\)/);
  const module = await read("staff-app/public/content.js");
  assert.match(module, /export async function mountContent/);
});
