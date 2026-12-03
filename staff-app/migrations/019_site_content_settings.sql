-- 019: site content settings managed in the admin panel (functional update 1.1).
-- Event status and photo album links, project status and years, and the
-- cover photo, gallery, date and publication of repository articles. The
-- admin publishes them to /published-site-content.json; the build applies them.
-- Additive only: one new table, and the publication log accepts one more name.
-- Rollback: DROP TABLE site_content_settings; the old CHECK may be restored
-- after deleting the 'site-content' row from content_publications.

CREATE TABLE IF NOT EXISTS site_content_settings (
  key TEXT PRIMARY KEY CHECK (key = 'overrides'),
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE content_publications DROP CONSTRAINT IF EXISTS content_publications_name_check;
ALTER TABLE content_publications ADD CONSTRAINT content_publications_name_check
  CHECK (name IN ('partners', 'site-content'));
