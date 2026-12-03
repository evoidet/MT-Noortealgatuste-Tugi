// Site content settings (functional update 1.1).
//
// The admin panel can override a small, fixed set of public-site values
// without code changes:
//   - events:   status and official photo album link (site-content.js);
//   - projects: status (active/completed) and years (site-content.js);
//   - articles: cover photo, gallery photos, date and publication of the
//               repository articles defined in news-data.js.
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
  galleryMediaIds: z.array(mediaId).max(80).default([])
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
    if (article.publication || article.date || article.coverMediaId || gallery.length) {
      out.articles[id] = { publication: article.publication, date: article.date, coverMediaId: article.coverMediaId, galleryMediaIds: gallery };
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
      ...(gallery.length ? { gallery: gallery.map(mediaEntry) } : {})
    };
  }
  return `${JSON.stringify(file, null, 2)}\n`;
}
