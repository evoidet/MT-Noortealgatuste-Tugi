// Content management API (functional update 1.0): partners and sponsors,
// their associations with news/events/projects, the media library and the
// publication of /published-partners.json.
//
// Authorisation is enforced server-side on every route (content:manage).
// The media library only accepts JPEG/PNG/WebP images; finance attachments
// live in a different table and are never reachable through these routes.
import { Router } from "express";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { hasPermission } from "./permissions.js";
import multer from "multer";
import {
  VERCEL_SAFE_SERVER_UPLOAD_BYTES,
  persistUploadedFile,
  deleteStoredFile,
  StorageError
} from "./storage.js";
import { safeOperationalError } from "./safe-errors.js";
import { siteEvents, siteProjects } from "./site-content-catalog.js";
import { DEFAULT_EXPENSE_PROJECTS } from "./expense-policy.js";
import { legacyNewsSlugs, legacyNewsItems, legacyNewsText } from "./news-reconciliation.js";
import {
  SITE_CONTENT_FILE, EVENT_STATUS_VALUES, siteContentPayload, normaliseSiteContent, referencedMediaIds, buildSiteContentFile
} from "./site-content-settings.js";

export { SITE_CONTENT_FILE };

export const PARTNERS_FILE = "published-partners.json";
export const MEDIA_FOLDERS = Object.freeze([
  "news", "events", "projects", "tunnustusgala-2025", "tunnustusgala-2026",
  "partner-logos", "team", "brand-assets"
]);

const httpsUrl = z.string().trim().max(2048).refine((value) => {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Kasutage https:// algusega aadressi.");
const slug = z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(180);
const projectCode = z.string().trim().toUpperCase().regex(/^[A-Z]\d{2}$/);
const text = (max) => z.string().trim().max(max);

const partnerInput = z.object({
  name: text(200).min(1, "Sisestage organisatsiooni nimi."),
  websiteUrl: httpsUrl.default(""),
  category: z.enum(["funder", "sponsor", "cooperation", "supporter"]),
  description: text(1000).default(""),
  priority: z.coerce.number().int().min(0).max(10000).default(100),
  logoSize: z.enum(["standard", "featured"]).default("standard"),
  logoBackground: z.enum(["light", "dark"]).default("light"),
  logoMediaId: z.union([z.string().uuid(), z.literal("")]).default(""),
  acknowledgement: text(300).default(""),
  logoRequirements: text(1000).default(""),
  status: z.enum(["active", "archived"]).default("active")
}).strict();

const partnerPatch = partnerInput.partial().extend({ version: z.number().int().positive() }).strict();

const linkInput = z.object({
  targetType: z.enum(["news", "event", "project"]),
  targetId: z.string().trim().min(1).max(180),
  displayOrder: z.coerce.number().int().min(0).max(10000).default(100),
  logoSize: z.union([z.enum(["standard", "featured"]), z.literal(""), z.null()]).default(null)
// Unknown keys (e.g. partnerId echoed back from GET) are dropped, not stored.
}).strip().superRefine((link, context) => {
  const valid = link.targetType === "project"
    ? projectCode.safeParse(link.targetId).success
    : slug.safeParse(link.targetId).success;
  if (!valid) context.addIssue({ code: "custom", path: ["targetId"], message: "Vigane seose sihtmärk." });
}).transform((link) => ({
  ...link,
  targetId: link.targetType === "project" ? link.targetId.toUpperCase() : link.targetId,
  logoSize: link.logoSize || null
}));

const linksPayload = z.object({
  version: z.number().int().positive(),
  links: z.array(linkInput).max(200)
}).strict();

const mediaFields = z.object({
  folder: z.enum(MEDIA_FOLDERS).optional(),
  altText: text(300).optional(),
  credit: text(200).optional(),
  usageNotes: text(1000).optional(),
  projectCode: z.union([projectCode, z.literal("")]).optional(),
  eventId: z.union([slug, z.literal("")]).optional()
}).strict();

const versionOnly = z.object({ version: z.number().int().positive() }).strict();

function uploadError(response, error) {
  return error?.code === "LIMIT_FILE_SIZE"
    ? response.status(413).json({ error: "FILE_TOO_LARGE", message: "Fail on liiga suur." })
    : response.status(400).json({ error: "UPLOAD_INVALID", message: "Faili üleslaadimine ebaõnnestus." });
}

export function publicMediaUrl(id) {
  return `/api/staff/public/media/${id}`;
}

/** Deterministic public partner catalogue (active partners and their links only). */
export function buildPartnerCatalogue(partners, mediaById) {
  const catalogue = { version: 1, partners: {}, targets: {} };
  const active = partners
    .filter((partner) => partner.status === "active")
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const partner of active) {
    const media = partner.logoMediaId ? mediaById.get(partner.logoMediaId) : null;
    catalogue.partners[partner.id] = {
      name: partner.name,
      url: partner.websiteUrl || "",
      category: partner.category,
      description: partner.description || "",
      priority: partner.priority,
      size: partner.logoSize,
      acknowledgement: partner.acknowledgement || "",
      status: "active",
      logo: media ? {
        src: publicMediaUrl(media.id),
        width: media.width || 0,
        height: media.height || 0,
        background: partner.logoBackground,
        alt: media.altText || ""
      } : null
    };
    for (const link of partner.links || []) {
      const key = `${link.targetType}:${link.targetId}`;
      (catalogue.targets[key] ||= []).push({
        partnerId: partner.id,
        order: link.displayOrder,
        ...(link.logoSize ? { size: link.logoSize } : {})
      });
    }
  }
  const sortedTargets = {};
  for (const key of Object.keys(catalogue.targets).sort()) {
    sortedTargets[key] = catalogue.targets[key].sort((a, b) => (a.order - b.order) || a.partnerId.localeCompare(b.partnerId));
  }
  catalogue.targets = sortedTargets;
  return `${JSON.stringify(catalogue, null, 2)}\n`;
}

/** Same size limits as attachment uploads, with room for the metadata fields. */
function mediaUploadMiddleware(config) {
  const configured = Number(config?.serverUploadMaxBytes);
  const serverLimit = Number.isSafeInteger(configured) && configured > 0
    ? configured
    : config?.production ? VERCEL_SAFE_SERVER_UPLOAD_BYTES : Number(config?.maxUploadBytes);
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: Math.min(Number(config?.maxUploadBytes), serverLimit), files: 1, fields: 10, fieldSize: 4096 }
  }).single("file");
}

export function contentRoutes({
  config, database, auth, limiter, filePublisher, siteContentPublisher = undefined, blobClient = undefined, logger = console
}) {
  const router = Router();
  const upload = mediaUploadMiddleware(config);

  router.use((request, response, next) => {
    if (!hasPermission(request.user, "content:manage")) return response.status(403).json({ error: "FORBIDDEN" });
    response.set("Cache-Control", "private, no-store");
    if (!["GET", "HEAD"].includes(request.method)) return limiter(request, response, () => auth.verifyCsrf(request, response, next));
    next();
  });

  const route = (handler) => async (request, response, next) => {
    try {
      await handler(request, response);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return response.status(422).json({
          error: "VALIDATION_FAILED",
          message: "Kontrollige sisestatud andmeid.",
          issues: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message }))
        });
      }
      if (error instanceof StorageError) {
        return response.status(error.status || 400).json({ error: error.code, message: error.message });
      }
      if (error?.code === "23505") {
        return response.status(409).json({ error: "PARTNER_NAME_EXISTS", message: "Sellise nimega partner on juba olemas." });
      }
      if (error?.code === "23503") {
        return response.status(409).json({ error: "MEDIA_IN_USE", message: "Faili kasutatakse veel." });
      }
      if (error?.status && error.status < 500) {
        return response.status(error.status).json({ error: error.code || "REQUEST_FAILED", message: error.message });
      }
      next(error);
    }
  };

  const audit = async (request, action, targetType, targetId, metadata = {}) => {
    try {
      await database.audit({ user: request.user, action, targetType, targetId, metadata, ipHash: auth.clientIpHash(request) });
    } catch (error) {
      logger.error("content_audit_failed", safeOperationalError(error, "AUDIT_FAILED"));
    }
  };

  async function partnerCatalogue() {
    const partners = await database.listPartners({ includeArchived: true });
    const mediaIds = [...new Set(partners.map((partner) => partner.logoMediaId).filter(Boolean))];
    const media = await Promise.all(mediaIds.map((id) => database.getMedia(id)));
    return buildPartnerCatalogue(partners, new Map(media.filter(Boolean).map((item) => [item.id, item])));
  }

  async function publicationState() {
    const content = await partnerCatalogue();
    const sha256 = createHash("sha256").update(content).digest("hex");
    const publication = await database.getContentPublication("partners");
    return { content, sha256, publication, pendingChanges: publication?.contentSha256 !== sha256 };
  }

  // ---------- Selection data for the admin forms ----------

  router.get("/targets", route(async (_request, response) => {
    const published = await database.listNewsForReconciliation();
    const dbNews = published.map((submission) => ({
      id: String(submission.data?.slug || ""),
      title: String(submission.data?.title || ""),
      source: "staff"
    })).filter((item) => item.id);
    const legacy = [...legacyNewsSlugs].map((id) => ({ id, title: "", titleKey: `news.items.${id}`, source: "legacy" }));
    const projectMap = new Map();
    for (const project of DEFAULT_EXPENSE_PROJECTS) projectMap.set(project.code, { code: project.code, title: project.name });
    for (const project of siteProjects) {
      if (project.code) projectMap.set(project.code, { ...(projectMap.get(project.code) || {}), code: project.code, titleKey: project.titleKey });
    }
    response.json({
      news: [...legacy, ...dbNews],
      events: siteEvents.map((event) => ({ id: event.id, titleKey: event.titleKey, status: event.status })),
      projects: [...projectMap.values()].sort((a, b) => a.code.localeCompare(b.code)),
      mediaFolders: MEDIA_FOLDERS
    });
  }));

  // ---------- Partners ----------

  router.get("/partners", route(async (_request, response) => {
    const [partners, state] = await Promise.all([database.listPartners({ includeArchived: true }), publicationState()]);
    response.json({
      items: partners,
      publication: {
        pendingChanges: state.pendingChanges,
        lastPublishedAt: state.publication?.publishedAt || null,
        commitSha: state.publication?.commitSha || null
      }
    });
  }));

  router.get("/partners/preview", route(async (_request, response) => {
    response.type("application/json").send((await publicationState()).content);
  }));

  router.get("/partners/:id", route(async (request, response) => {
    const partner = await database.getPartner(request.params.id);
    if (!partner) return response.status(404).json({ error: "NOT_FOUND" });
    response.json({ item: partner });
  }));

  const assertLogo = async (mediaId) => {
    if (!mediaId) return;
    if (!(await database.getMedia(mediaId))) {
      throw Object.assign(new Error("Valitud logo ei ole meediakogus."), { status: 422, code: "LOGO_NOT_FOUND" });
    }
  };

  router.post("/partners", route(async (request, response) => {
    const input = partnerInput.parse(request.body || {});
    await assertLogo(input.logoMediaId);
    const partner = await database.createPartner(input, request.user.id);
    await audit(request, "PARTNER_CREATED", "partner", partner.id, { name: partner.name, category: partner.category });
    response.status(201).json({ item: partner });
  }));

  router.patch("/partners/:id", route(async (request, response) => {
    const { version, ...fields } = partnerPatch.parse(request.body || {});
    if (fields.logoMediaId) await assertLogo(fields.logoMediaId);
    const partner = await database.updatePartner(request.params.id, version, fields, request.user.id);
    if (!partner) return response.status(404).json({ error: "NOT_FOUND" });
    await audit(request, fields.status === "archived" ? "PARTNER_ARCHIVED" : "PARTNER_UPDATED", "partner", partner.id,
      { fields: Object.keys(fields) });
    response.json({ item: partner });
  }));

  router.put("/partners/:id/links", route(async (request, response) => {
    const { version, links } = linksPayload.parse(request.body || {});
    const unique = new Map(links.map((link) => [`${link.targetType}:${link.targetId}`, link]));
    const partner = await database.replacePartnerLinks(request.params.id, version, [...unique.values()], request.user.id);
    if (!partner) return response.status(404).json({ error: "NOT_FOUND" });
    await audit(request, "PARTNER_LINKS_UPDATED", "partner", partner.id, {
      links: partner.links.map((link) => `${link.targetType}:${link.targetId}`)
    });
    response.json({ item: partner });
  }));

  router.delete("/partners/:id", route(async (request, response) => {
    const { version } = versionOnly.parse(request.body || {});
    const deleted = await database.deletePartner(request.params.id, version);
    if (!deleted) return response.status(404).json({ error: "NOT_FOUND" });
    await audit(request, "PARTNER_DELETED", "partner", request.params.id);
    response.status(204).end();
  }));

  router.post("/partners/publish", route(async (request, response) => {
    const state = await publicationState();
    let result;
    try {
      result = await filePublisher.write(state.content, "Update partners and sponsors");
    } catch (error) {
      logger.error("partners_publish_failed", safeOperationalError(error, "PARTNERS_PUBLISH_FAILED"));
      return response.status(error.status || 502).json({
        error: error.code || "PARTNERS_PUBLISH_FAILED",
        message: "Partnerite avaldamine ebaõnnestus. Proovige uuesti."
      });
    }
    await database.recordContentPublication({
      name: "partners", contentSha256: state.sha256, commitSha: result.commitSha || null, userId: request.user.id
    });
    await audit(request, "PARTNERS_PUBLISHED", "content", "partners", { commitSha: result.commitSha || null, unchanged: Boolean(result.unchanged) });
    response.json({ published: true, unchanged: Boolean(result.unchanged), commitSha: result.commitSha || null });
  }));

  // ---------- Site content: events, projects, article photos and publication ----------

  const siteCatalogue = {
    eventIds: new Set(siteEvents.map((event) => event.id)),
    projectSlugs: new Set(siteProjects.map((project) => project.slug).filter(Boolean)),
    articleIds: new Set(legacyNewsItems.map((item) => item.id))
  };

  async function siteContentFile(value) {
    const media = await Promise.all(referencedMediaIds(value).map((id) => database.getMedia(id)));
    return buildSiteContentFile(value, new Map(media.filter(Boolean).map((item) => [item.id, item])));
  }

  async function siteContentState() {
    const settings = await database.getSiteContentSettings();
    const content = await siteContentFile(settings.value);
    const sha256 = createHash("sha256").update(content).digest("hex");
    const publication = await database.getContentPublication("site-content");
    // Nothing saved and nothing published yet: there is nothing to publish.
    const pendingChanges = publication ? publication.contentSha256 !== sha256 : settings.version > 0;
    return { settings, content, sha256, publication, pendingChanges };
  }

  router.get("/site-content", route(async (_request, response) => {
    const state = await siteContentState();
    response.json({
      settings: { value: state.settings.value, version: state.settings.version, updatedAt: state.settings.updatedAt },
      defaults: {
        events: siteEvents.map((event) => ({ id: event.id, titleKey: event.titleKey, status: event.status, albumUrl: event.albumUrl })),
        projects: siteProjects.filter((project) => project.slug)
          .map((project) => ({ slug: project.slug, code: project.code, titleKey: project.titleKey, status: project.status, years: project.years })),
        articles: legacyNewsItems.map((item) => ({ ...item, titleKey: `news.items.${item.id}`, codeText: legacyNewsText[item.id] || {} }))
      },
      eventStatuses: EVENT_STATUS_VALUES,
      publication: {
        pendingChanges: state.pendingChanges,
        lastPublishedAt: state.publication?.publishedAt || null,
        commitSha: state.publication?.commitSha || null
      }
    });
  }));

  router.get("/site-content/preview", route(async (_request, response) => {
    response.type("application/json").send((await siteContentState()).content);
  }));

  router.put("/site-content", route(async (request, response) => {
    const { version, value } = siteContentPayload.parse(request.body || {});
    const { value: normalised, issues } = normaliseSiteContent(value, siteCatalogue);
    if (issues.length) {
      return response.status(422).json({ error: "VALIDATION_FAILED", message: "Kontrollige sisestatud andmeid.", issues });
    }
    for (const id of referencedMediaIds(normalised)) {
      if (!(await database.getMedia(id))) {
        return response.status(422).json({ error: "MEDIA_NOT_FOUND", message: "Valitud pilti ei ole meediakogus." });
      }
    }
    const saved = await database.saveSiteContentSettings(normalised, version, request.user.id);
    if (!saved) {
      return response.status(409).json({ error: "VERSION_CONFLICT", message: "Seadeid muudeti vahepeal. Laadige leht uuesti." });
    }
    const published = Object.entries(normalised.articles)
      .filter(([, article]) => article.publication).map(([id, article]) => `${id}:${article.publication}`);
    await audit(request, "SITE_CONTENT_UPDATED", "content", "site-content", { version: saved.version, articlePublication: published });
    response.json({ settings: saved });
  }));

  router.post("/site-content/publish", route(async (request, response) => {
    if (!siteContentPublisher) {
      return response.status(503).json({ error: "PUBLISHER_UNAVAILABLE", message: "Avaldamine ei ole seadistatud." });
    }
    const state = await siteContentState();
    let result;
    try {
      result = await siteContentPublisher.write(state.content, "Update site content settings");
    } catch (error) {
      logger.error("site_content_publish_failed", safeOperationalError(error, "SITE_CONTENT_PUBLISH_FAILED"));
      return response.status(error.status || 502).json({
        error: error.code || "SITE_CONTENT_PUBLISH_FAILED",
        message: "Avaldamine ebaõnnestus. Proovige uuesti."
      });
    }
    await database.recordContentPublication({
      name: "site-content", contentSha256: state.sha256, commitSha: result.commitSha || null, userId: request.user.id
    });
    await audit(request, "SITE_CONTENT_PUBLISHED", "content", "site-content",
      { commitSha: result.commitSha || null, unchanged: Boolean(result.unchanged) });
    response.json({ published: true, unchanged: Boolean(result.unchanged), commitSha: result.commitSha || null });
  }));

  // ---------- Media library ----------

  router.get("/media", route(async (request, response) => {
    const folder = MEDIA_FOLDERS.includes(String(request.query.folder)) ? String(request.query.folder) : "";
    const query = String(request.query.q || "").slice(0, 120);
    const projectFilter = projectCode.safeParse(String(request.query.project || ""));
    const eventFilter = slug.safeParse(String(request.query.event || ""));
    const [items, folders] = await Promise.all([
      database.listMedia({
        folder,
        query,
        projectCode: projectFilter.success ? projectFilter.data : "",
        eventId: eventFilter.success ? eventFilter.data : ""
      }),
      database.mediaFolders()
    ]);
    response.json({
      items: items.map((item) => ({ ...item, blobPathname: undefined, blobUrl: undefined, url: publicMediaUrl(item.id) })),
      folders
    });
  }));

  const imageDimensions = async (buffer) => {
    try {
      const metadata = await sharp(buffer, { limitInputPixels: 80_000_000 }).metadata();
      return { width: metadata.width || null, height: metadata.height || null };
    } catch {
      return { width: null, height: null };
    }
  };

  // Images only: the pseudo-submission "news" limits uploads to JPEG/PNG/WebP.
  const IMAGE_POLICY = Object.freeze({ type: "news" });

  router.post("/media", (request, response, next) => upload(request, response, (error) => {
    if (error) return uploadError(response, error);
    next();
  }), route(async (request, response) => {
    const fields = mediaFields.parse({
      folder: request.body?.folder || "news",
      altText: request.body?.altText || "",
      credit: request.body?.credit || "",
      usageNotes: request.body?.usageNotes || "",
      projectCode: request.body?.projectCode || "",
      eventId: request.body?.eventId || ""
    });
    const stored = await persistUploadedFile({ config, submission: IMAGE_POLICY, file: request.file, ...(blobClient ? { blobClient } : {}) });
    const { width, height } = await imageDimensions(request.file.buffer);
    let media;
    try {
      media = await database.createMedia({ stored, ...fields, folder: fields.folder || "news", width, height, userId: request.user.id });
    } catch (error) {
      await deleteStoredFile({ config, attachment: stored, ...(blobClient ? { blobClient } : {}) }).catch(() => {});
      throw error;
    }
    await audit(request, "MEDIA_UPLOADED", "media", media.id, { folder: media.folder, size: media.size });
    response.status(201).json({ item: { ...media, blobPathname: undefined, blobUrl: undefined, url: publicMediaUrl(media.id) } });
  }));

  router.patch("/media/:id", route(async (request, response) => {
    const fields = mediaFields.parse(request.body || {});
    const media = await database.updateMedia(request.params.id, fields);
    if (!media) return response.status(404).json({ error: "NOT_FOUND" });
    await audit(request, "MEDIA_UPDATED", "media", media.id, { fields: Object.keys(fields) });
    response.json({ item: { ...media, blobPathname: undefined, blobUrl: undefined, url: publicMediaUrl(media.id) } });
  }));

  router.get("/media/:id/usage", route(async (request, response) => {
    if (!(await database.getMedia(request.params.id))) return response.status(404).json({ error: "NOT_FOUND" });
    response.json(await database.mediaReferences(request.params.id));
  }));

  // Replacement keeps the asset ID, so every page using it shows the new file.
  router.post("/media/:id/replace", (request, response, next) => upload(request, response, (error) => {
    if (error) return uploadError(response, error);
    next();
  }), route(async (request, response) => {
    if (!(await database.getMedia(request.params.id))) return response.status(404).json({ error: "NOT_FOUND" });
    const stored = await persistUploadedFile({ config, submission: IMAGE_POLICY, file: request.file, ...(blobClient ? { blobClient } : {}) });
    const { width, height } = await imageDimensions(request.file.buffer);
    const result = await database.replaceMediaFile(request.params.id, { stored, width, height });
    if (!result) {
      await deleteStoredFile({ config, attachment: stored, ...(blobClient ? { blobClient } : {}) }).catch(() => {});
      return response.status(404).json({ error: "NOT_FOUND" });
    }
    try {
      await deleteStoredFile({ config, attachment: result.previous, ...(blobClient ? { blobClient } : {}) });
    } catch (error) {
      logger.error("media_replace_cleanup_failed", { mediaId: result.current.id, ...safeOperationalError(error, "BLOB_DELETE_FAILED") });
    }
    await audit(request, "MEDIA_REPLACED", "media", result.current.id, { previousSha256: result.previous.sha256 });
    response.json({ item: { ...result.current, blobPathname: undefined, blobUrl: undefined, url: publicMediaUrl(result.current.id) } });
  }));

  router.delete("/media/:id", route(async (request, response) => {
    const media = await database.getMedia(request.params.id);
    if (!media) return response.status(404).json({ error: "NOT_FOUND" });
    const references = await database.mediaReferences(media.id);
    if (references.partners.length || references.news.length || references.siteContent) {
      return response.status(409).json({
        error: "MEDIA_IN_USE",
        message: "Faili kasutatakse veel ja seda ei saa kustutada.",
        references
      });
    }
    const deleted = await database.deleteMediaRecord(media.id);
    if (deleted) {
      try {
        await deleteStoredFile({ config, attachment: deleted, ...(blobClient ? { blobClient } : {}) });
      } catch (error) {
        logger.error("media_delete_cleanup_failed", { mediaId: media.id, ...safeOperationalError(error, "BLOB_DELETE_FAILED") });
      }
    }
    await audit(request, "MEDIA_DELETED", "media", media.id, { originalName: media.originalName });
    response.status(204).end();
  }));

  return router;
}
