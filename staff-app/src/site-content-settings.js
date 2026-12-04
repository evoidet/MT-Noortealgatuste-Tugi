// Site content settings (functional update 1.1).
//
// The admin panel can override a small, fixed set of public-site values
// without code changes:
//   - events:   status and official photo album link (site-content.js);
//   - projects: status (active/completed) and years (site-content.js);
//   - articles: cover photo, gallery photos, date, publication and text
//               (title, summary, paragraphs in et/en/ru) of the repository
//               articles defined in news-data.js.
// Text entered here is committed to the public repository like the text in
// translations.js; the build only ships it to visitors once the article is
// published.
// The settings are stored in site_content_settings (migration 019) and
// published to /published-site-content.json, which the build applies to the
// static site. Only media-library images (public assets) can be referenced.
import { z } from "zod";

export const SITE_CONTENT_FILE = "published-site-content.json";
export const EVENT_STATUS_VALUES = Object.freeze([
  "auto", "upcoming", "registration_open", "registration_closed", "in_progress", "completed", "cancelled"
]);

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(180);
const httpsUrl = z.string().trim().max(2048).refine((value) => {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Kasutage https:// algusega aadressi.");
const mediaId = z.string().uuid();
export const ARTICLE_TEXT_LANGUAGES = Object.freeze(["et", "en", "ru"]);

// Plain text only: the site escapes it. Paragraphs are separated by an empty
// line; a line with only an https:// link becomes a link button.
const articleText = z.object({
  title: z.string().trim().max(200).default(""),
  excerpt: z.string().trim().max(600).default(""),
  content: z.string().max(20000).default("")
}).strict();

const eventOverride = z.object({
  status: z.union([z.enum(EVENT_STATUS_VALUES), z.literal("")]).default(""),
  albumUrl: httpsUrl.default("")
}).strict();

const projectOverride = z.object({
  status: z.enum(["", "active", "completed"]).default(""),
  years: z.array(z.coerce.number().int().min(2000).max(2100)).max(30).default([])
}).strict();

const articleOverride = z.object({
  // "" keeps the value in news-data.js; "published"/"draft" overrides it.
  publication: z.enum(["", "published", "draft"]).default(""),
  date: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Kuupäev peab olema kujul AAAA-KK-PP.")]).default(""),
  coverMediaId: z.union([z.literal(""), mediaId]).default(""),
  galleryMediaIds: z.array(mediaId).max(80).default([]),
  text: z.object({ et: articleText.optional(), en: articleText.optional(), ru: articleText.optional() }).strict().default({})
}).strict();

export const siteContentPayload = z.object({
  version: z.number().int().min(0),
  value: z.object({
    events: z.record(slug, eventOverride).default({}),
    projects: z.record(slug, projectOverride).default({}),
    articles: z.record(slug, articleOverride).default({})
  }).strict()
}).strict();

const sortedEntries = (record) => Object.entries(record || {}).sort(([a], [b]) => a.localeCompare(b));

/** "a\n\nb" -> ["a", "b"]; single line breaks inside a paragraph become spaces. */
export function articleParagraphs(content) {
  return String(content || "").replace(/\r\n?/g, "\n").split(/\n\s*\n/)
    .map((paragraph) => paragraph.split("\n").map((line) => line.trim()).filter(Boolean).join(" "))
    .filter(Boolean);
}

/** Only the languages and fields that have text; content as normalised text. */
function normaliseArticleText(text) {
  const out = {};
  for (const language of ARTICLE_TEXT_LANGUAGES) {
    const entry = text?.[language];
    if (!entry) continue;
    const paragraphs = articleParagraphs(entry.content);
    const value = {
      ...(entry.title ? { title: entry.title } : {}),
      ...(entry.excerpt ? { excerpt: entry.excerpt } : {}),
      ...(paragraphs.length ? { content: paragraphs.join("\n\n") } : {})
    };
    if (Object.keys(value).length) out[language] = value;
  }
  return out;
}

/**
 * Validated settings without empty overrides. Unknown events, projects and
 * articles are rejected so a typo cannot silently do nothing.
 */
export function normaliseSiteContent(value, { eventIds, projectSlugs, articleIds }) {
  const issues = [];
  const out = { events: {}, projects: {}, articles: {} };
  for (const [id, event] of sortedEntries(value.events)) {
    if (!eventIds.has(id)) { issues.push({ field: `events.${id}`, message: "Tundmatu sündmus." }); continue; }
    if (event.status || event.albumUrl) out.events[id] = { status: event.status, albumUrl: event.albumUrl };
  }
  for (const [id, project] of sortedEntries(value.projects)) {
    if (!projectSlugs.has(id)) { issues.push({ field: `projects.${id}`, message: "Tundmatu projekt." }); continue; }
    const years = [...new Set(project.years)].sort((a, b) => a - b);
    if (project.status || years.length) out.projects[id] = { status: project.status, years };
  }
  for (const [id, article] of sortedEntries(value.articles)) {
    if (!articleIds.has(id)) { issues.push({ field: `articles.${id}`, message: "Tundmatu artikkel." }); continue; }
    const gallery = [...new Set(article.galleryMediaIds)];
    const text = normaliseArticleText(article.text);
    const hasText = Object.keys(text).length > 0;
    if (hasText && !text.et?.title) {
      // A changed text needs its Estonian title: the site falls back to the
      // Estonian text for languages without their own.
      issues.push({ field: `articles.${id}.text.et.title`, message: "Lisage eestikeelne pealkiri." });
      continue;
    }
    if (article.publication || article.date || article.coverMediaId || gallery.length || hasText) {
      out.articles[id] = {
        publication: article.publication, date: article.date, coverMediaId: article.coverMediaId, galleryMediaIds: gallery,
        ...(hasText ? { text } : {})
      };
    }
  }
  return { value: out, issues };
}

export function referencedMediaIds(value) {
  return [...new Set(Object.values(value?.articles || {})
    .flatMap((article) => [article.coverMediaId, ...(article.galleryMediaIds || [])])
    .filter(Boolean))];
}

const mediaEntry = (media) => ({
  src: `/api/staff/public/media/${media.id}`,
  width: media.width || 0,
  height: media.height || 0,
  alt: media.altText || "",
  ...(media.credit ? { credit: media.credit } : {})
});

function publicArticleText(text) {
  const out = {};
  for (const language of ARTICLE_TEXT_LANGUAGES) {
    const entry = text[language];
    if (!entry) continue;
    out[language] = {
      ...(entry.title ? { title: entry.title } : {}),
      ...(entry.excerpt ? { excerpt: entry.excerpt } : {}),
      ...(entry.content ? { content: articleParagraphs(entry.content) } : {})
    };
  }
  return out;
}

/** Deterministic public file. Media that no longer exists is left out. */
export function buildSiteContentFile(value, mediaById) {
  const file = { version: 1, events: {}, projects: {}, articles: {} };
  for (const [id, event] of sortedEntries(value?.events)) {
    file.events[id] = {
      ...(event.status ? { status: event.status } : {}),
      ...(event.albumUrl ? { albumUrl: event.albumUrl } : {})
    };
  }
  for (const [id, project] of sortedEntries(value?.projects)) {
    file.projects[id] = {
      ...(project.status ? { status: project.status } : {}),
      ...(project.years?.length ? { years: project.years } : {})
    };
  }
  for (const [id, article] of sortedEntries(value?.articles)) {
    const cover = article.coverMediaId ? mediaById.get(article.coverMediaId) : null;
    const gallery = (article.galleryMediaIds || []).map((mediaIdValue) => mediaById.get(mediaIdValue)).filter(Boolean);
    file.articles[id] = {
      ...(article.publication ? { published: article.publication === "published" } : {}),
      ...(article.date ? { date: article.date } : {}),
      ...(cover ? { cover: mediaEntry(cover) } : {}),
      ...(gallery.length ? { gallery: gallery.map(mediaEntry) } : {}),
      ...(article.text && Object.keys(article.text).length ? { text: publicArticleText(article.text) } : {})
    };
  }
  return `${JSON.stringify(file, null, 2)}\n`;
}
