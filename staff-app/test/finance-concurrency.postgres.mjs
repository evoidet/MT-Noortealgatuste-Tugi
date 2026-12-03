// Real-PostgreSQL checks for financial numbering, concurrency and migrations.
//
// PGlite (used by the unit suite) has one connection, so it cannot reproduce
// parallel transactions. This file needs a disposable PostgreSQL database:
//
//   TEST_POSTGRES_URL=postgresql://user:pass@localhost:5432/empty_db \
//     node --test staff-app/test/finance-concurrency.postgres.mjs
//
// The database must be EMPTY and must never be a production database: the
// test creates the schema from the migrations and inserts synthetic rows.
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { openDatabase } from "../src/database.js";
import { loadMigrations } from "../scripts/db-migrate.mjs";

const url = process.env.TEST_POSTGRES_URL;
if (!url) {
  console.log("TEST_POSTGRES_URL is not set; skipping real-PostgreSQL checks.");
  process.exit(0);
}

const admin = new pg.Pool({ connectionString: url, max: 2 });
const migrations = await loadMigrations();

async function applyMigrations(filter) {
  await admin.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL)`);
  const warnings = [];
  for (const migration of migrations.filter(filter)) {
    const client = await admin.connect();
    const onNotice = (notice) => warnings.push(`${migration.version}: ${notice.message}`);
    client.on("notice", onNotice);
    try {
      await client.query("BEGIN");
      await client.query(migration.sql);
      await client.query("INSERT INTO schema_migrations VALUES ($1,$2,$3) ON CONFLICT (version) DO NOTHING",
        [migration.version, migration.name, migration.checksum]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.off("notice", onNotice);
      client.release();
    }
  }
  return warnings;
}

const { rows: [{ count: existingTables }] } = await admin.query(
  "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public'");
if (existingTables !== 0) {
  console.error("TEST_POSTGRES_URL must point to an EMPTY disposable database. Refusing to continue.");
  process.exit(1);
}

// Historical data first: migrations up to 017, then two legacy expense reports
// whose ids share the 8-character KA prefix (a duplicate official number).
const before018 = await applyMigrations((m) => m.version < "018");
const legacyIds = ["abcd1234-0000-4000-8000-000000000001", "ABCD1234-0000-4000-8000-000000000002"];
const database = openDatabase(url, { maxConnections: 12 });
const actor = await database.upsertUser({ googleSubject: "pg-finance", email: "finance-test@example.test",
  name: "Synthetic Finance", role: "finance" });
for (const id of legacyIds) {
  await admin.query(`INSERT INTO submissions (id, type, creator_id, status, data_json, created_at, updated_at, submitted_at)
    VALUES ($1, 'expense', $2, 'SUBMITTED', $3, NOW(), NOW(), NOW())`, [id, actor.id, JSON.stringify({ project: "Legacy" })]);
}
const legacySnapshot = (await admin.query("SELECT id, data_json, status FROM submissions ORDER BY id")).rows;
const migrationWarnings = await applyMigrations((m) => m.version >= "018");

test.after(async () => {
  await database.close();
  await admin.end();
});

test("all migrations apply on real PostgreSQL; 018 keeps historical duplicate KA numbers untouched", async () => {
  assert.deepEqual(before018.filter((w) => !/already exists|does not exist, skipping/.test(w)), []);
  assert.ok(migrationWarnings.some((w) => /Duplicate KA report numbers exist/.test(w)), "migration 018 warns");
  const index = await admin.query("SELECT 1 FROM pg_indexes WHERE indexname = 'submissions_expense_report_number_key'");
  assert.equal(index.rows.length, 0, "the unique index is skipped instead of failing the deployment");
  assert.deepEqual((await admin.query("SELECT id, data_json, status FROM submissions ORDER BY id")).rows, legacySnapshot,
    "historical reports are not renumbered or changed");
  const applied = (await admin.query("SELECT version FROM schema_migrations ORDER BY version")).rows.map((r) => r.version);
  assert.deepEqual(applied, migrations.map((m) => m.version));
});

test("new KA numbers stay unique under 40 parallel creations even without the index", async () => {
  const created = await Promise.all(Array.from({ length: 40 }, () =>
    database.createSubmission({ type: "expense", creatorId: actor.id, data: { project: "Parallel" } })));
  const prefixes = created.map((s) => s.id.slice(0, 8).toLowerCase());
  assert.equal(new Set(prefixes).size, 40);
  assert.ok(!prefixes.includes("abcd1234"), "no new report reuses a historical number");
});

function financialData(index) {
  return { date: "2026-12-04", customer: `Synthetic customer ${index}`, items: [],
    totals: { subtotal: "1.00", vat: "0.00", total: "1.00" } };
}

test("parallel invoice and quotation issuing yields unique, gap-free numbers per sequence", async () => {
  const drafts = [];
  for (let index = 0; index < 15; index += 1) {
    for (const kind of ["invoice", "quotation"]) {
      drafts.push(await database.createFinancialDocument({ id: crypto.randomUUID(), kind, data: financialData(index),
        issuer: {}, actor: actor.id }));
    }
  }
  const issued = await Promise.all(drafts.map((draft) => database.finalizeFinancialDocument({
    id: draft.id, version: draft.version, pdf: Buffer.from("%PDF-synthetic"), docx: Buffer.from("PK-synthetic"),
    actor: actor.id })));
  for (const kind of ["invoice", "quotation"]) {
    const prefix = kind === "invoice" ? "NT-AR-2026-" : "NT-HP-2026-";
    const numbers = issued.filter((doc) => doc.kind === kind).map((doc) => doc.number);
    assert.equal(numbers.length, 15);
    assert.ok(numbers.every((number) => number.startsWith(prefix)), kind);
    const sequence = numbers.map((number) => Number(number.slice(prefix.length))).sort((a, b) => a - b);
    assert.equal(new Set(sequence).size, 15, `${kind} numbers are unique`);
    assert.equal(sequence.at(-1) - sequence[0], 14, `${kind} numbers are contiguous`);
  }
});

test("issuing the same draft five times in parallel allocates exactly one number", async () => {
  const draft = await database.createFinancialDocument({ id: crypto.randomUUID(), kind: "invoice",
    data: financialData("same"), issuer: {}, actor: actor.id });
  const before = (await admin.query("SELECT last_value FROM financial_invoice_number")).rows[0].last_value;
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => database.finalizeFinancialDocument({
    id: draft.id, version: draft.version, pdf: Buffer.from("%PDF-x"), docx: Buffer.from("PK-x"), actor: actor.id })));
  const numbers = new Set(results.filter((r) => r.status === "fulfilled").map((r) => r.value.number));
  assert.equal(numbers.size, 1);
  const after = (await admin.query("SELECT last_value FROM financial_invoice_number")).rows[0].last_value;
  assert.equal(Number(after) - Number(before), 1, "the sequence advanced once");
  const stored = (await admin.query("SELECT number, status FROM financial_documents WHERE id = $1", [draft.id])).rows[0];
  assert.equal(stored.status, "READY");
  assert.ok(numbers.has(stored.number));
});

test("the database itself rejects a duplicate official financial number", async () => {
  const existing = (await admin.query("SELECT number FROM financial_documents WHERE number IS NOT NULL LIMIT 1")).rows[0].number;
  const draft = await database.createFinancialDocument({ id: crypto.randomUUID(), kind: "invoice",
    data: financialData("dup"), issuer: {}, actor: actor.id });
  await assert.rejects(admin.query("UPDATE financial_documents SET number = $1 WHERE id = $2", [existing, draft.id]),
    (error) => error.code === "23505");
});

test("a second parallel submit of the same report is refused while the first holds the lock", async () => {
  const report = await database.createSubmission({ type: "expense", creatorId: actor.id, data: { project: "Lock" } });
  let release;
  const holding = new Promise((resolve) => { release = resolve; });
  let entered;
  const entering = new Promise((resolve) => { entered = resolve; });
  const first = database.withSubmissionLock(report.id, async () => { entered(); await holding; return "first"; });
  await entering;
  await assert.rejects(database.withSubmissionLock(report.id, async () => "second"),
    (error) => error.code === "SUBMISSION_IN_PROGRESS");
  release();
  assert.equal(await first, "first");
  assert.equal(await database.withSubmissionLock(report.id, async () => "after"), "after", "lock is released");
});
