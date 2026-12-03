// Database access for the content management module (functional update 1.0):
// media library, partners/sponsors, their associations and publication state.
import { randomUUID } from "node:crypto";

const conflict = () => Object.assign(
  new Error("Andmed on vahepeal muutunud. Laadige leht uuesti."),
  { status: 409, code: "CONTENT_CONFLICT" }
);

function mapMedia(row) {
  if (!row) return null;
  return {
    id: row.id,
    folder: row.folder,
    originalName: row.original_name,
    mimeType: row.mime_type,
    size: Number(row.size_bytes),
    sha256: row.sha256,
    width: row.width,
    height: row.height,
    blobPathname: row.blob_pathname,
    blobUrl: row.blob_url,
    altText: row.alt_text,
    credit: row.credit,
    usageNotes: row.usage_notes,
    projectCode: row.project_code,
    eventId: row.event_id,
    uploadedBy: row.uploaded_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  };
}

function mapPartner(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    websiteUrl: row.website_url,
    category: row.category,
    description: row.description,
    priority: row.priority,
    logoSize: row.logo_size,
    logoBackground: row.logo_background,
    logoMediaId: row.logo_media_id,
    acknowledgement: row.acknowledgement,
    logoRequirements: row.logo_requirements,
    status: row.status,
    version: row.version,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  };
}

function mapLink(row) {
  return {
    partnerId: row.partner_id,
    targetType: row.target_type,
    targetId: row.target_id,
    displayOrder: row.display_order,
    logoSize: row.logo_size
  };
}

const partnerColumns = {
  name: "name",
  websiteUrl: "website_url",
  category: "category",
  description: "description",
  priority: "priority",
  logoSize: "logo_size",
  logoBackground: "logo_background",
  logoMediaId: "logo_media_id",
  acknowledgement: "acknowledgement",
  logoRequirements: "logo_requirements",
  status: "status"
};

const mediaColumns = {
  folder: "folder",
  altText: "alt_text",
  credit: "credit",
  usageNotes: "usage_notes",
  projectCode: "project_code",
  eventId: "event_id"
};

export function contentRepository(pool, transaction) {
  return {
    async assertContentSchema() {
      await pool.query("SELECT id, folder, blob_pathname FROM media_assets LIMIT 0");
      await pool.query("SELECT id, name, logo_media_id, version FROM partners LIMIT 0");
      await pool.query("SELECT partner_id, target_type, target_id FROM partner_links LIMIT 0");
      await pool.query("SELECT name, content_sha256 FROM content_publications LIMIT 0");
    },

    // ---------- Media library ----------

    async listMedia({ folder = "", query = "", projectCode = "", eventId = "", limit = 200 } = {}) {
      const values = [];
      const where = [];
      if (folder) { values.push(folder); where.push(`folder = $${values.length}`); }
      if (projectCode) { values.push(projectCode); where.push(`project_code = $${values.length}`); }
      if (eventId) { values.push(eventId); where.push(`event_id = $${values.length}`); }
      if (query) {
        values.push(`%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`);
        where.push(`(original_name ILIKE $${values.length} OR alt_text ILIKE $${values.length} OR credit ILIKE $${values.length})`);
      }
      values.push(Math.min(Math.max(Number(limit) || 200, 1), 500));
      const result = await pool.query(`SELECT * FROM media_assets
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY created_at DESC, id LIMIT $${values.length}`, values);
      return result.rows.map(mapMedia);
    },

    async mediaFolders() {
      const result = await pool.query("SELECT folder, COUNT(*)::int AS count FROM media_assets GROUP BY folder ORDER BY folder");
      return result.rows.map((row) => ({ folder: row.folder, count: row.count }));
    },

    async getMedia(id) {
      const result = await pool.query("SELECT * FROM media_assets WHERE id = $1", [id]);
      return mapMedia(result.rows[0]);
    },

    async createMedia({ stored, folder, altText, credit, usageNotes, projectCode, eventId, width, height, userId }) {
      const id = randomUUID();
      const result = await pool.query(`INSERT INTO media_assets (
          id, folder, original_name, mime_type, size_bytes, sha256, width, height,
          blob_pathname, blob_url, alt_text, credit, usage_notes, project_code, event_id, uploaded_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`, [
        id, folder, stored.originalName, stored.mimeType, stored.size, stored.sha256, width || null, height || null,
        stored.blobPathname, stored.blobUrl, altText, credit, usageNotes, projectCode, eventId, userId
      ]);
      return mapMedia(result.rows[0]);
    },

    async updateMedia(id, fields) {
      const assignments = [];
      const values = [id];
      for (const [key, column] of Object.entries(mediaColumns)) {
        if (fields[key] === undefined) continue;
        values.push(fields[key]);
        assignments.push(`${column} = $${values.length}`);
      }
      if (!assignments.length) return this.getMedia(id);
      const result = await pool.query(`UPDATE media_assets SET ${assignments.join(", ")}, updated_at = NOW()
        WHERE id = $1 RETURNING *`, values);
      return mapMedia(result.rows[0]);
    },

    /** Swaps the stored file of an asset; returns { previous, current }. */
    async replaceMediaFile(id, { stored, width, height }) {
      return transaction(async (client) => {
        const previous = mapMedia((await client.query("SELECT * FROM media_assets WHERE id = $1 FOR UPDATE", [id])).rows[0]);
        if (!previous) return null;
        const result = await client.query(`UPDATE media_assets SET original_name = $2, mime_type = $3,
            size_bytes = $4, sha256 = $5, width = $6, height = $7, blob_pathname = $8, blob_url = $9,
            updated_at = NOW() WHERE id = $1 RETURNING *`, [
          id, stored.originalName, stored.mimeType, stored.size, stored.sha256, width || null, height || null,
          stored.blobPathname, stored.blobUrl
        ]);
        return { previous, current: mapMedia(result.rows[0]) };
      });
    },

    /** Where an asset is used. Deletion is refused while any reference exists. */
    async mediaReferences(id) {
      const partners = await pool.query("SELECT id, name FROM partners WHERE logo_media_id = $1 ORDER BY name", [id]);
      const pattern = `%/api/staff/public/media/${id}%`;
      const submissions = await pool.query(`SELECT id, status, data_json->>'title' AS title FROM submissions
        WHERE type = 'news' AND data_json::text LIKE $1 ORDER BY updated_at DESC LIMIT 20`, [pattern]);
      // Before migration 019 there are no site settings that could use the asset.
      const settings = await pool.query(`SELECT 1 FROM site_content_settings
        WHERE key = 'overrides' AND value::text LIKE $1`, [`%"${id}"%`])
        .catch((error) => { if (error?.code === "42P01") return { rows: [] }; throw error; });
      return {
        partners: partners.rows.map((row) => ({ id: row.id, name: row.name })),
        news: submissions.rows.map((row) => ({ id: row.id, status: row.status, title: row.title || "" })),
        siteContent: settings.rows.length > 0
      };
    },

    // ---------- Site content settings (events, projects, article media) ----------

    async getSiteContentSettings() {
      const result = await pool.query("SELECT value, version, updated_at FROM site_content_settings WHERE key = 'overrides'");
      const row = result.rows[0];
      return row
        ? { value: row.value || {}, version: row.version, updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at }
        : { value: {}, version: 0, updatedAt: null };
    },

    /** Optimistic save: version 0 creates the row; a stale version returns null. */
    async saveSiteContentSettings(value, version, userId) {
      const serialized = JSON.stringify(value);
      const result = version === 0
        ? await pool.query(`INSERT INTO site_content_settings (key, value, version, updated_by, updated_at)
            VALUES ('overrides', $1::jsonb, 1, $2, NOW()) ON CONFLICT (key) DO NOTHING RETURNING value, version, updated_at`,
          [serialized, userId])
        : await pool.query(`UPDATE site_content_settings SET value = $1::jsonb, version = version + 1,
            updated_by = $3, updated_at = NOW() WHERE key = 'overrides' AND version = $2
            RETURNING value, version, updated_at`, [serialized, version, userId]);
      const row = result.rows[0];
      return row
        ? { value: row.value, version: row.version, updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at }
        : null;
    },

    async deleteMediaRecord(id) {
      const result = await pool.query("DELETE FROM media_assets WHERE id = $1 RETURNING *", [id]);
      return mapMedia(result.rows[0]);
    },

    // ---------- Partners ----------

    async listPartners({ includeArchived = true } = {}) {
      const result = await pool.query(`SELECT p.*, COALESCE(l.links, '[]'::json) AS links
        FROM partners AS p
        LEFT JOIN LATERAL (
          SELECT json_agg(json_build_object('partner_id', partner_id, 'target_type', target_type,
            'target_id', target_id, 'display_order', display_order, 'logo_size', logo_size)
            ORDER BY target_type, target_id) AS links
          FROM partner_links WHERE partner_id = p.id
        ) AS l ON TRUE
        ${includeArchived ? "" : "WHERE p.status = 'active'"}
        ORDER BY p.status, p.priority, lower(p.name)`);
      return result.rows.map((row) => ({ ...mapPartner(row), links: (row.links || []).map(mapLink) }));
    },

    async getPartner(id) {
      const result = await pool.query("SELECT * FROM partners WHERE id = $1", [id]);
      const partner = mapPartner(result.rows[0]);
      if (!partner) return null;
      const links = await pool.query(`SELECT * FROM partner_links WHERE partner_id = $1
        ORDER BY target_type, target_id`, [id]);
      return { ...partner, links: links.rows.map(mapLink) };
    },

    async createPartner(fields, userId) {
      const id = randomUUID();
      const result = await pool.query(`INSERT INTO partners (
          id, name, website_url, category, description, priority, logo_size, logo_background,
          logo_media_id, acknowledgement, logo_requirements, status, created_by, updated_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13) RETURNING *`, [
        id, fields.name, fields.websiteUrl, fields.category, fields.description, fields.priority,
        fields.logoSize, fields.logoBackground, fields.logoMediaId || null, fields.acknowledgement,
        fields.logoRequirements, fields.status, userId
      ]);
      return { ...mapPartner(result.rows[0]), links: [] };
    },

    async updatePartner(id, version, fields, userId) {
      const assignments = [];
      const values = [id, version, userId];
      for (const [key, column] of Object.entries(partnerColumns)) {
        if (fields[key] === undefined) continue;
        values.push(key === "logoMediaId" ? (fields[key] || null) : fields[key]);
        assignments.push(`${column} = $${values.length}`);
      }
      const result = await pool.query(`UPDATE partners SET ${[...assignments, "version = version + 1",
        "updated_by = $3", "updated_at = NOW()"].join(", ")}
        WHERE id = $1 AND version = $2 RETURNING *`, values);
      if (!result.rows.length) {
        const exists = await pool.query("SELECT 1 FROM partners WHERE id = $1", [id]);
        if (!exists.rows.length) return null;
        throw conflict();
      }
      return this.getPartner(id);
    },

    /** Replaces all associations of one partner. The partner itself is kept. */
    async replacePartnerLinks(id, version, links, userId) {
      return transaction(async (client) => {
        const current = await client.query("SELECT version FROM partners WHERE id = $1 FOR UPDATE", [id]);
        if (!current.rows.length) return null;
        if (current.rows[0].version !== version) throw conflict();
        await client.query("DELETE FROM partner_links WHERE partner_id = $1", [id]);
        for (const link of links) {
          await client.query(`INSERT INTO partner_links (partner_id, target_type, target_id, display_order, logo_size, created_by)
            VALUES ($1,$2,$3,$4,$5,$6)`, [id, link.targetType, link.targetId, link.displayOrder, link.logoSize || null, userId]);
        }
        await client.query(`UPDATE partners SET version = version + 1, updated_by = $2, updated_at = NOW()
          WHERE id = $1`, [id, userId]);
        return true;
      }).then((ok) => (ok ? this.getPartner(id) : null));
    },

    /** Deletes a partner only when it has no associations left. */
    async deletePartner(id, version) {
      return transaction(async (client) => {
        const current = await client.query("SELECT version FROM partners WHERE id = $1 FOR UPDATE", [id]);
        if (!current.rows.length) return null;
        if (current.rows[0].version !== version) throw conflict();
        const links = await client.query("SELECT COUNT(*)::int AS count FROM partner_links WHERE partner_id = $1", [id]);
        if (links.rows[0].count > 0) {
          throw Object.assign(new Error("Eemaldage enne kustutamist partneri seosed või arhiveerige partner."),
            { status: 409, code: "PARTNER_IN_USE" });
        }
        await client.query("DELETE FROM partners WHERE id = $1", [id]);
        return true;
      });
    },

    async getContentPublication(name) {
      const result = await pool.query("SELECT * FROM content_publications WHERE name = $1", [name]);
      const row = result.rows[0];
      return row ? {
        name: row.name,
        contentSha256: row.content_sha256,
        commitSha: row.commit_sha,
        publishedAt: row.published_at instanceof Date ? row.published_at.toISOString() : row.published_at
      } : null;
    },

    async recordContentPublication({ name, contentSha256, commitSha, userId }) {
      await pool.query(`INSERT INTO content_publications (name, content_sha256, commit_sha, published_by, published_at)
        VALUES ($1,$2,$3,$4,NOW())
        ON CONFLICT (name) DO UPDATE SET content_sha256 = EXCLUDED.content_sha256,
          commit_sha = EXCLUDED.commit_sha, published_by = EXCLUDED.published_by, published_at = NOW()`,
      [name, contentSha256, commitSha || null, userId]);
    },

    // ---------- News lifecycle helpers ----------

    /** Removes an unpublished news draft; attachments rows cascade. */
    async deleteNewsDraft(id) {
      const result = await pool.query(`DELETE FROM submissions
        WHERE id = $1 AND type = 'news' AND status IN ('DRAFT', 'NEEDS_CHANGES') RETURNING id`, [id]);
      return result.rows.length > 0;
    }
  };
}
