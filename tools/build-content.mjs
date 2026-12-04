// Build-time content steps for the public site (functional update 1.0):
// 1. remove draft legacy articles' text from dist/translations.js;
// 2. list folder galleries in dist/news-galleries.json;
// 3. generate dist/uudised/<id>.html pages with article-specific social metadata;
// 4. add published article URLs to dist/sitemap.xml;
// 5. (1.1) apply the admin settings in published-site-content.json: they are
//    added to dist/site-content.js and dist/news-data.js, and every step above
//    uses the article publication, dates and photos they set.
import sharp from "sharp";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, extname, sep } from "node:path";
import { loadNewsItems, loadTranslationCatalog, findMatchingArrayEnd } from "../scripts/lib/news-catalog.mjs";

export const SITE_ORIGIN = "https://www.noortetugi.ee";
const ARTICLE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GALLERY_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

const escapeHtml = (value = "") => String(value)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#039;");

const isVisible = (item, now) => {
  if (!item?.publishAt) return true;
  const at = Date.parse(item.publishAt);
  return !Number.isFinite(at) || at <= now;
};

/** Removes the `"news.items.<id>": [...]` entries of the given articles. */
export function stripNewsEntries(source, ids) {
  let output = source;
  for (const id of ids) {
    const token = JSON.stringify(`news.items.${id}`);
    const keyIndex = output.indexOf(token);
    if (keyIndex < 0) continue;
    const valueStart = output.indexOf("[", output.indexOf(":", keyIndex + token.length));
    let end = findMatchingArrayEnd(output, valueStart) + 1;
    while (/\s/.test(output[end] || "")) end += 1;
    if (output[end] === ",") end += 1;
    let start = keyIndex;
    while (start > 0 && /[ \t]/.test(output[start - 1])) start -= 1;
    output = output.slice(0, start) + output.slice(end).replace(/^\r?\n/, "");
  }
  return output;
}

/**
 * Asset paths (relative to assets/, e.g. "/news/x/galerii") that belong only
 * to draft articles. A path also used by a published article is kept.
 */
export function draftAssetPaths(items) {
  const toRelative = (value) => {
    const text = String(value || "");
    return text.startsWith("/assets/news/") && !text.includes("..") ? text.slice("/assets".length) : "";
  };
  const published = new Set(items.filter((item) => item.published === true)
    .flatMap((item) => [toRelative(item.image), toRelative(item.originalImage), toRelative(item.galleryFolder)])
    .filter(Boolean));
  return [...new Set(items.filter((item) => item.published !== true)
    .flatMap((item) => [toRelative(item.image), toRelative(item.originalImage), toRelative(item.galleryFolder)])
    .filter((path) => path && !published.has(path)))];
}

/** Folder galleries: "/assets/news/x/galerii" -> [{src, width, height}]. */
export async function buildGalleryManifest(projectRoot, items) {
  const assetsRoot = resolve(projectRoot, "assets", "news");
  const manifest = {};
  for (const item of items) {
    const folder = String(item.galleryFolder || "");
    if (!folder || item.published !== true) continue;
    if (!/^\/assets\/news\/[a-z0-9][a-z0-9/_-]*$/i.test(folder) || folder.includes("..")) {
      throw new Error(`news item "${item.id}" has an invalid galleryFolder "${folder}".`);
    }
    const directory = resolve(projectRoot, folder.slice(1));
    if (!directory.startsWith(assetsRoot + sep)) {
      throw new Error(`news item "${item.id}" galleryFolder must stay inside assets/news.`);
    }
    if (!existsSync(directory)) continue;
    const names = (await readdir(directory))
      .filter((name) => GALLERY_EXTENSIONS.has(extname(name).toLowerCase()) && !name.includes("Zone.Identifier"))
      .sort((a, b) => a.localeCompare(b, "et", { numeric: true }));
    const photos = [];
    for (const name of names) {
      const metadata = await sharp(resolve(directory, name), { limitInputPixels: 80_000_000 }).metadata();
      photos.push({ src: `${folder}/${name}`, width: metadata.width || 0, height: metadata.height || 0 });
    }
    if (photos.length) manifest[folder] = photos;
  }
  return manifest;
}

function localizedRepositoryArticle(article) {
  const source = article?.translations?.[article.sourceLanguage] || article;
  return { ...article, ...source, translations: undefined };
}

/** Published articles (legacy + staff) in Estonian, for pages and the sitemap. */
export function publicArticles(legacyItems, catalogue, repositoryItems, now = Date.now()) {
  const byId = new Map();
  for (const item of legacyItems) {
    if (item.published !== true || !isVisible(item, now) || !ARTICLE_ID.test(item.id)) continue;
    // Admin-panel text (news-data.js textOverride) replaces translations.js.
    const text = { ...(catalogue.et[`news.items.${item.id}`] || {}), ...(item.textOverride?.et || {}) };
    if (!text.title) continue;
    byId.set(item.id, { ...item, ...text });
  }
  for (const raw of Array.isArray(repositoryItems) ? repositoryItems : []) {
    const item = localizedRepositoryArticle(raw);
    if (item.published !== true || !isVisible(item, now) || !ARTICLE_ID.test(String(item.id || ""))) continue;
    if (byId.has(item.id) || !item.title) continue;
    byId.set(item.id, item);
  }
  return [...byId.values()];
}

const absoluteUrl = (value) => {
  try {
    return new URL(value || "/assets/logo-header.png", SITE_ORIGIN).href;
  } catch {
    return `${SITE_ORIGIN}/assets/logo-header.png`;
  }
};

/** uudised.html with the metadata of one article. */
export function articlePageHtml(template, article) {
  const title = `${article.seoTitle || article.title} | MTÜ Noortealgatuste Tugi`;
  const description = String(article.seoDescription || article.excerpt || article.title).slice(0, 300);
  const url = `${SITE_ORIGIN}/uudised/${article.id}`;
  const image = absoluteUrl(article.ogImage || article.image);
  const replacements = [
    [/<title([^>]*)>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`],
    [/<meta\s+name="description"[^>]*>/, `<meta name="description" content="${escapeHtml(description)}">`],
    [/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${escapeHtml(url)}">`],
    [/<meta property="og:type" content="[^"]*">/, `<meta property="og:type" content="article">`],
    [/<meta\s+property="og:title"[^>]*>/, `<meta property="og:title" content="${escapeHtml(article.seoTitle || article.title)}">`],
    [/<meta\s+property="og:description"[^>]*>/, `<meta property="og:description" content="${escapeHtml(description)}">`],
    [/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${escapeHtml(url)}">`],
    [/<meta\s+property="og:image"[^>]*>/, `<meta property="og:image" content="${escapeHtml(image)}">`]
  ];
  let html = template;
  for (const [pattern, replacement] of replacements) {
    if (!pattern.test(html)) throw new Error(`uudised.html is missing metadata matching ${pattern}.`);
    html = html.replace(pattern, replacement);
  }
  return html;
}

export function sitemapWithArticles(sitemap, articles) {
  const withoutLegacyArticleUrls = sitemap.replace(
    /\s*<url>\s*<loc>https:\/\/www\.noortetugi\.ee\/uudised\.html\?id=[^<]*<\/loc>\s*<\/url>/g,
    ""
  );
  const entries = articles.map((article) => (
    `  <url>\n    <loc>${SITE_ORIGIN}/uudised/${article.id}</loc>\n` +
    (/^\d{4}-\d{2}-\d{2}$/.test(String(article.date || "")) ? `    <lastmod>${article.date}</lastmod>\n` : "") +
    "  </url>"
  )).join("\n");
  return withoutLegacyArticleUrls.replace("</urlset>", `${entries}\n</urlset>`);
}

export const SITE_CONTENT_FILE = "published-site-content.json";

/** Admin settings published to the repository; an absent file means none. */
export async function loadSiteContentOverrides(projectRoot) {
  const path = resolve(projectRoot, SITE_CONTENT_FILE);
  if (!existsSync(path)) return {};
  const parsed = JSON.parse(await readFile(path, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${SITE_CONTENT_FILE} must contain a JSON object.`);
  }
  const section = (name) => (parsed[name] && typeof parsed[name] === "object" && !Array.isArray(parsed[name]) ? parsed[name] : {});
  return { events: section("events"), projects: section("projects"), articles: section("articles") };
}

/** The settings without the admin-panel text of unpublished articles. */
export function withoutDraftText(overrides, draftIds) {
  const drafts = new Set(draftIds);
  const articles = {};
  for (const [id, article] of Object.entries(overrides?.articles || {})) {
    if (drafts.has(id) && article && typeof article === "object") {
      const { text: _draftText, ...rest } = article;
      articles[id] = rest;
    } else {
      articles[id] = article;
    }
  }
  return { ...(overrides || {}), articles };
}

/** Prepends the settings to a deployed script that applies them. */
export function withSiteContentOverrides(source, overrides) {
  const json = JSON.stringify(overrides || {}).replace(/</g, "\\u003c");
  return `window.SITE_CONTENT_OVERRIDES = ${json};\n${source}`;
}

export async function buildContent(projectRoot, outputDirectory, { now = Date.now() } = {}) {
  const overrides = await loadSiteContentOverrides(projectRoot);
  const items = loadNewsItems(await readFile(resolve(projectRoot, "news-data.js"), "utf8"), { overrides });
  const draftIds = items.filter((item) => item.published !== true).map((item) => item.id);
  // Draft text from the admin panel is not shipped, like draft text in translations.js.
  const publicOverrides = withoutDraftText(overrides, draftIds);
  for (const name of ["site-content.js", "news-data.js"]) {
    const target = resolve(outputDirectory, name);
    if (existsSync(target)) await writeFile(target, withSiteContentOverrides(await readFile(target, "utf8"), publicOverrides));
  }
  const translationsSource = await readFile(resolve(projectRoot, "translations.js"), "utf8");

  const publicTranslations = stripNewsEntries(translationsSource, draftIds);
  const catalogue = loadTranslationCatalog(publicTranslations);
  for (const id of draftIds) {
    if (catalogue.et[`news.items.${id}`]) throw new Error(`Draft article "${id}" was not removed from translations.js.`);
  }
  await writeFile(resolve(outputDirectory, "translations.js"), publicTranslations);

  const manifest = await buildGalleryManifest(projectRoot, items);
  await writeFile(resolve(outputDirectory, "news-galleries.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const repositoryItems = JSON.parse(await readFile(resolve(projectRoot, "published-news.json"), "utf8"));
  const articles = publicArticles(items, catalogue, repositoryItems, now);
  // Scheduled articles also get a page now: a scheduled time passing does not
  // trigger a new deployment, and the page itself hides the article until then.
  const pageArticles = publicArticles(items, catalogue, repositoryItems, Number.POSITIVE_INFINITY);
  const template = await readFile(resolve(projectRoot, "uudised.html"), "utf8");
  await mkdir(resolve(outputDirectory, "uudised"), { recursive: true });
  for (const article of pageArticles) {
    await writeFile(resolve(outputDirectory, "uudised", `${article.id}.html`), articlePageHtml(template, article));
  }

  const sitemap = await readFile(resolve(projectRoot, "sitemap.xml"), "utf8");
  await writeFile(resolve(outputDirectory, "sitemap.xml"), sitemapWithArticles(sitemap, articles));

  return { draftIds, galleries: Object.keys(manifest).length, articles: articles.length };
}
