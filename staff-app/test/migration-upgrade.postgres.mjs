// Real-PostgreSQL upgrade check: the production schema (migrations up to 014)
// with representative SYNTHETIC data, upgraded by the real migration script
// (scripts/db-migrate.mjs, the production procedure) to the current schema.
//
//   TEST_UPGRADE_POSTGRES_URL=postgresql://user:pass@localhost:5432/empty_db \
//     node --test staff-app/test/migration-upgrade.postgres.mjs
//
// The database must be EMPTY and must never be a production database.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { openDatabase } from "../src/database.js";
import { loadMigrations } from "../scripts/db-migrate.mjs";

const url = process.env.TEST_UPGRADE_POSTGRES_URL;
if (!url) {
  console.log("TEST_UPGRADE_POSTGRES_URL is not set; skipping the upgrade check.");
  process.exit(0);
}

const admin = new pg.Pool({ connectionString: url, max: 2 });
const { rows: [{ count: existingTables }] } = await admin.query(
  "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public'");
if (existingTables !== 0) {
  console.error("TEST_UPGRADE_POSTGRES_URL must point to an EMPTY disposable database. Refusing to continue.");
  process.exit(1);
}

const migrations = await loadMigrations();
const PRODUCTION_LEVEL = "015"; // origin/main ships migrations up to 014.
assert.ok(migrations.some((m) => m.version === "014"), "migration 014 exists");

// 1. Schema as in production, with the migrator's own bookkeeping table.
await admin.query(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
for (const migration of migrations.filter((m) => m.version < PRODUCTION_LEVEL)) {
  await admin.query("BEGIN");
  await admin.query(migration.sql);
  await admin.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1,$2,$3)",
    [migration.version, migration.name, migration.checksum]);
  await admin.query("COMMIT");
}

// 2. Representative synthetic data (no real people, documents or amounts).
const users = [["u-finance", "finance.synthetic@example.test", "finance"], ["u-member", "member.synthetic@example.test", "member"],
  ["u-admin", "admin.synthetic@example.test", "admin"]];
for (const [id, email, role] of users) {
  await admin.query("INSERT INTO users (id, email, name, role, created_at, updated_at) VALUES ($1,$2,$3,$4,NOW(),NOW())",
    [id, email, `Synthetic ${role}`, role]);
}
const submission = (id, type, status, data, creator = "u-member") => admin.query(
  `INSERT INTO submissions (id, type, creator_id, status, data_json, created_at, updated_at, submitted_at)
   VALUES ($1,$2,$3,$4,$5,NOW() - interval '30 days',NOW() - interval '29 days',
     CASE WHEN $4 = 'DRAFT' THEN NULL ELSE NOW() - interval '29 days' END)`,
  [id, type, creator, status, JSON.stringify(data)]);
const expenseIds = ["1a2b3c4d-1111-4111-8111-000000000001", "5e6f7a8b-2222-4222-8222-000000000002",
  "9c0d1e2f-3333-4333-8333-000000000003"];
await submission(expenseIds[0], "expense", "SUBMITTED", { project: "Synthetic A", rows: [{ amount: "12.50" }] });
await submission(expenseIds[1], "expense", "APPROVED", { project: "Synthetic B", rows: [{ amount: "40.00" }] });
await submission(expenseIds[2], "expense", "DRAFT", { project: "Synthetic C", rows: [] });
await submission("legacy-invoice-0001", "invoice", "SUBMITTED", { referenceNumber: "2026 001", customer: "Synthetic OÜ" }, "u-finance");
await submission("legacy-news-0001", "news", "PUBLISHED", { title: "Synthetic news" }, "u-admin");
await admin.query(`INSERT INTO attachments (id, submission_id, uploader_id, storage_name, original_name, mime_type, kind,
  size_bytes, sha256, created_at) VALUES ('att-1', $1, 'u-member', 'synthetic.pdf', 'tsekk.pdf', 'application/pdf', 'primary',
  10, 'abc', NOW())`, [expenseIds[0]]);
await admin.query(`INSERT INTO reviews (id, submission_id, reviewer_id, decision, comment, created_at)
  VALUES ('rev-1', $1, 'u-finance', 'approve', 'Synthetic', NOW())`, [expenseIds[1]]);
const doc = (id, kind, number, status, pdf) => admin.query(
  `INSERT INTO financial_documents (id, kind, number, status, data, issuer, creator_id, pdf)
   VALUES ($1,$2,$3,$4,$5,'{}','u-finance',$6)`,
  [id, kind, number, status, JSON.stringify({ date: "2026-11-20", customer: "Synthetic OÜ", items: [],
    totals: { subtotal: "1.00", vat: "0.00", total: "1.00" } }), pdf]);
const sentInvoice = "aaaaaaaa-0000-4000-8000-000000000001";
const sentQuotation = "bbbbbbbb-0000-4000-8000-000000000001";
const legacyDraft = "cccccccc-0000-4000-8000-000000000001";
await doc(sentInvoice, "invoice", "NT-AR-2026-000005", "SENT", Buffer.from("%PDF-sent-invoice"));
await doc(sentQuotation, "quotation", "NT-HP-2026-000002", "SENT", Buffer.from("%PDF-sent-quotation"));
// Before 015 a draft reserved its number when it was created.
await doc(legacyDraft, "invoice", "NT-AR-2026-000006", "DRAFT", null);
await admin.query("SELECT setval('financial_invoice_number', 6), setval('financial_quotation_number', 2)");
await admin.query(`INSERT INTO financial_deliveries (id, document_id, actor_id, recipient, subject, message, status)
  VALUES ('dddddddd-0000-4000-8000-000000000001', $1, 'u-finance', 'customer@example.test', 'Arve', 'Synthetic', 'SENT')`, [sentInvoice]);

const snapshot = async () => ({
  users: (await admin.query("SELECT id, email, role FROM users ORDER BY id")).rows,
  submissions: (await admin.query("SELECT id, type, status, data_json, created_at, submitted_at FROM submissions ORDER BY id")).rows,
  attachments: (await admin.query("SELECT id, submission_id, original_name, sha256 FROM attachments ORDER BY id")).rows,
  reviews: (await admin.query("SELECT id, decision FROM reviews ORDER BY id")).rows,
  documents: (await admin.query("SELECT id, kind, number, status, data, md5(pdf) AS pdf FROM financial_documents ORDER BY id")).rows,
  deliveries: (await admin.query("SELECT id, document_id, status FROM financial_deliveries ORDER BY id")).rows
});
const before = await snapshot();

// 3. The production procedure: the real migration script, twice.
const migrate = () => spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/db-migrate.mjs", import.meta.url))], {
  env: { PATH: process.env.PATH, STORAGE_DATABASE_URL_UNPOOLED: url }, encoding: "utf8"
});
const first = migrate();
const second = migrate();
const database = openDatabase(url, { maxConnections: 6 });

test.after(async () => {
  await database.close();
  await admin.end();
});

test("the real migration script upgrades the production schema (014) to the current one, and is idempotent", async () => {
  assert.equal(first.status, 0, first.stderr);
  const appliedNow = first.stdout.match(/Applied database migration [^\s]+/g) || [];
  assert.deepEqual(appliedNow.map((line) => line.split(" ").pop().replace(/\.sql\.$/, ".sql")),
    migrations.filter((m) => m.version >= PRODUCTION_LEVEL).map((m) => m.name));
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /already up to date/);
  const applied = (await admin.query("SELECT version FROM schema_migrations ORDER BY version")).rows.map((r) => r.version);
  assert.deepEqual(applied, migrations.map((m) => m.version));
});

test("every existing identifier, number, status, PDF and row survives the upgrade unchanged", async () => {
  assert.deepEqual(await snapshot(), before);
  const index = await admin.query("SELECT 1 FROM pg_indexes WHERE indexname = 'submissions_expense_report_number_key'");
  assert.equal(index.rows.length, 1, "no duplicate KA numbers, so 018 creates the unique index");
});

test("constraints after the upgrade: issued documents need a number, numbers stay unique", async () => {
  await assert.rejects(admin.query("UPDATE financial_documents SET number = NULL WHERE id = $1", [sentInvoice]),
    (error) => error.code === "23514");
  await assert.rejects(admin.query("UPDATE financial_documents SET number = 'NT-AR-2026-000005' WHERE id = $1", [legacyDraft]),
    (error) => error.code === "23505");
  await assert.rejects(admin.query(`INSERT INTO submissions (id, type, creator_id, status, data_json, created_at, updated_at)
    VALUES ('1A2B3C4D-9999-4999-8999-000000000009', 'expense', 'u-member', 'DRAFT', '{}', NOW(), NOW())`),
  (error) => error.code === "23505", "a second report with an existing KA number is refused by the database");
});

test("numbering continues after the upgrade: a legacy draft keeps its reserved number, new ones continue the sequence", async () => {
  const legacy = await database.getFinancialDocument(legacyDraft);
  const issuedLegacy = await database.finalizeFinancialDocument({ id: legacyDraft, version: legacy.version,
    pdf: Buffer.from("%PDF-legacy"), docx: Buffer.from("PK-legacy"), actor: "u-finance" });
  assert.equal(issuedLegacy.number, "NT-AR-2026-000006");
  const fresh = await database.createFinancialDocument({ id: crypto.randomUUID(), kind: "invoice",
    data: { date: "2026-12-04", customer: "Synthetic", items: [], totals: { subtotal: "1.00", vat: "0.00", total: "1.00" } },
    issuer: {}, actor: "u-finance" });
  assert.equal(fresh.number ?? null, null, "a new draft reserves no number");
  const issued = await database.finalizeFinancialDocument({ id: fresh.id, version: fresh.version,
    pdf: Buffer.from("%PDF-new"), docx: Buffer.from("PK-new"), actor: "u-finance" });
  assert.equal(issued.number, "NT-AR-2026-000007");
  const quotation = await database.createFinancialDocument({ id: crypto.randomUUID(), kind: "quotation",
    data: { date: "2026-12-04", customer: "Synthetic", items: [], totals: { subtotal: "1.00", vat: "0.00", total: "1.00" } },
    issuer: {}, actor: "u-finance" });
  const issuedQuotation = await database.finalizeFinancialDocument({ id: quotation.id, version: quotation.version,
    pdf: Buffer.from("%PDF-q"), docx: Buffer.from("PK-q"), actor: "u-finance" });
  assert.equal(issuedQuotation.number, "NT-HP-2026-000003");
});

test("the application reads the upgraded data: legacy expense reports, settings defaults and site content", async () => {
  const report = await database.getSubmission(expenseIds[1]);
  assert.equal(report.status, "APPROVED");
  const created = await database.createSubmission({ type: "expense", creatorId: "u-member", data: { project: "After upgrade" } });
  assert.ok(!expenseIds.some((id) => id.slice(0, 8).toLowerCase() === created.id.slice(0, 8).toLowerCase()));
  const site = await database.getSiteContentSettings();
  assert.equal(site.version, 0, "no site settings until the owner saves them");
});
