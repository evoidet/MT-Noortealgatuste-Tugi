-- Functional update 1.0: reusable media library, partners and sponsors.
-- Additive only: no existing table or row is modified. Rollback: see
-- FUNCTIONAL-UPDATE-1.0.md ("Rollback"), which drops only these tables.

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  folder TEXT NOT NULL DEFAULT 'news' CHECK (folder ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  original_name TEXT NOT NULL CHECK (length(original_name) BETWEEN 1 AND 255),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  blob_pathname TEXT NOT NULL UNIQUE,
  blob_url TEXT NOT NULL UNIQUE,
  alt_text TEXT NOT NULL DEFAULT '' CHECK (length(alt_text) <= 300),
  credit TEXT NOT NULL DEFAULT '' CHECK (length(credit) <= 200),
  usage_notes TEXT NOT NULL DEFAULT '' CHECK (length(usage_notes) <= 1000),
  project_code TEXT NOT NULL DEFAULT '' CHECK (project_code = '' OR project_code ~ '^[A-Z][0-9]{2}$'),
  event_id TEXT NOT NULL DEFAULT '' CHECK (event_id = '' OR event_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS media_assets_folder_idx ON media_assets(folder, created_at DESC);

CREATE TABLE IF NOT EXISTS partners (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  website_url TEXT NOT NULL DEFAULT '' CHECK (website_url = '' OR website_url ~ '^https://'),
  category TEXT NOT NULL CHECK (category IN ('funder', 'sponsor', 'cooperation', 'supporter')),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  priority INTEGER NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 10000),
  logo_size TEXT NOT NULL DEFAULT 'standard' CHECK (logo_size IN ('standard', 'featured')),
  logo_background TEXT NOT NULL DEFAULT 'light' CHECK (logo_background IN ('light', 'dark')),
  logo_media_id TEXT REFERENCES media_assets(id) ON DELETE RESTRICT,
  acknowledgement TEXT NOT NULL DEFAULT '' CHECK (length(acknowledgement) <= 300),
  logo_requirements TEXT NOT NULL DEFAULT '' CHECK (length(logo_requirements) <= 1000),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS partners_name_unique ON partners (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS partner_links (
  partner_id TEXT NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('news', 'event', 'project')),
  target_id TEXT NOT NULL CHECK (target_id ~ '^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$' AND length(target_id) <= 180),
  display_order INTEGER NOT NULL DEFAULT 100 CHECK (display_order BETWEEN 0 AND 10000),
  logo_size TEXT CHECK (logo_size IS NULL OR logo_size IN ('standard', 'featured')),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (partner_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS partner_links_target_idx ON partner_links(target_type, target_id);

-- Last successful publication of a generated public file (e.g. partners).
CREATE TABLE IF NOT EXISTS content_publications (
  name TEXT PRIMARY KEY CHECK (name IN ('partners')),
  content_sha256 TEXT NOT NULL,
  commit_sha TEXT,
  published_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
