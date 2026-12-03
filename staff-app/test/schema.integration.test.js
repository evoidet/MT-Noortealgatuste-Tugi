import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
import request from "supertest";
import { createStaffApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/database.js";
import { generateSubmissionDocument } from "../src/documents.js";
import { expenseReportNumber } from "../src/expense-document.js";
import { loadMigrations } from "../scripts/db-migrate.mjs";
import { renderSubmissionPreview } from "../public/previews.js";
import PizZipPackage from "pizzip";

// The finance notification carries one ZIP package; return its files.
function mailedFiles(message) {
  assert.equal(message.attachments.length, 1, "one ZIP package per notification");
  assert.equal(message.attachments[0].contentType, "application/zip");
  const zip = new PizZipPackage(message.attachments[0].content);
  return Object.values(zip.files).filter((entry) => !entry.dir).map((entry) => ({
    filename: entry.name.split("/").at(-1), folder: entry.name.split("/")[0], content: entry.asNodeBuffer()
  }));
}

test("data repair is ordered between immutable migrations 002 and 003", async () => {
  const migrations = await loadMigrations();
  assert.deepEqual(migrations.map((migration) => migration.version),
    ["001", "002", "002a", "003", "004", "005", "006", "007", "008", "009", "010", "011", "012", "013", "014", "015", "016", "017", "018", "019"]);
});

async function fixture(t, versions = ["001", "002", "002a", "003", "004", "005", "006", "007", "008", "009", "010", "011"]) {
  const engine = new PGlite();
  t.after(() => engine.close());
  const migrations = await loadMigrations();
  await engine.exec(`CREATE TABLE schema_migrations (
    version TEXT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL)`);
  async function migrate(version) {
    const migration = migrations.find((entry) => entry.version === version);
    await engine.exec("BEGIN");
    try {
      await engine.exec(migration.sql);
      await engine.query(`INSERT INTO schema_migrations VALUES ($1,$2,$3)
        ON CONFLICT (version) DO NOTHING`, [migration.version, migration.name, migration.checksum]);
      await engine.exec("COMMIT");
    } catch (error) {
      await engine.exec("ROLLBACK");
      throw error;
    }
  }
  for (const version of versions) await migrate(version);
  const client = { query: (sql, params) => engine.query(sql, params), release() {} };
  const database = openDatabase(null, { pool: {
    query: client.query, async connect() { return client; }, async end() {}
  } });
  const user = await database.upsertUser({ googleSubject: "synthetic-subject",
    email: "fixture@example.test", name: "Synthetic Staff", role: "member" });
  return { engine, database, user, migrate };
}

test("news create retries recover one persisted article without resetting data, images or publication", async (t) => {
  const { engine, database, user } = await fixture(t);
  const idempotencyKey = "a41b5a09-31a2-4ee4-95a5-18fa2f9c4c2d";
  const draft = await database.createSubmission({ type: "news", creatorId: user.id,
    idempotencyKey, data: { title: "Original news", content: ["Original article"] } });
  const saved = await database.updateSubmission({ id: draft.id, userId: user.id,
    data: { title: "Edited news", content: ["Saved article"], slug: "retry-safe-news" } });
  const image = await database.createPendingAttachment({ submissionId: draft.id, uploaderId: user.id,
    kind: "primary", originalName: "image.png", mimeType: "image/png", size: 10,
    blobPathname: `staff-attachments/${"b".repeat(64)}.png` });
  const retry = await database.createSubmission({ type: "news", creatorId: user.id,
    idempotencyKey: idempotencyKey.toUpperCase(), data: { title: "Stale request" } });
  assert.deepEqual(retry, { ...saved, replayed: true });
  assert.equal((await database.listAttachments(draft.id, { includePending: true }))[0].id, image.id);
  await database.setSubmissionStatus({ id: draft.id, userId: user.id, status: "PUBLISHED", event: "PUBLISHED" });
  const final = await database.getSubmission(draft.id);
  assert.deepEqual(await database.createSubmission({ type: "news", creatorId: user.id,
    idempotencyKey, data: {} }), { ...final, replayed: true });
  assert.equal((await engine.query("SELECT count(*)::int AS count FROM submissions")).rows[0].count, 1);
  assert.equal((await engine.query("SELECT count(*)::int AS count FROM revisions")).rows[0].count, 3);
  const other = await database.upsertUser({ googleSubject: "other-news-writer",
    email: "other-writer@example.test", name: "Other Writer" });
  await assert.rejects(database.createSubmission({ type: "news", creatorId: other.id,
    idempotencyKey, data: {} }), { code: "IDEMPOTENCY_KEY_CONFLICT", status: 409 });
  await assert.rejects(database.createSubmission({ type: "news", creatorId: user.id,
    idempotencyKey: "invalid", data: {} }), { code: "INVALID_IDEMPOTENCY_KEY", status: 400 });
  assert.deepEqual(await database.getSubmission(draft.id), final);
});

test("news saves and publishes on the news schema without finance recipient columns", async (t) => {
  const { database, user } = await fixture(t, ["001", "002", "002a", "003", "004", "005"]);
  await database.assertSubmissionSchema("news");
  await database.assertNewsPublicationSchema();
  const draft = await database.createSubmission({ type: "news", creatorId: user.id,
    data: { title: "Title only at creation" } });
  const saved = await database.updateSubmission({ id: draft.id, userId: user.id,
    data: { title: "Minimum article", content: ["Complete news text"] } });
  assert.equal(saved.revision, 2);
  const final = await database.setSubmissionStatus({ id: draft.id, userId: user.id,
    status: "PUBLISHED", event: "PUBLISHED" });
  assert.equal(final.status, "PUBLISHED");
  assert.ok(final.publishedAt);
  assert.equal(final.reimbursementRecipientEmail, null);
  assert.equal((await database.getSubmission(draft.id)).status, "PUBLISHED");
});

test("an upload-intent retry keeps one pending or ready attachment and rejects another payload", async (t) => {
  const { engine, database, user } = await fixture(t);
  const draft = await database.createSubmission({ type: "news", creatorId: user.id, data: {} });
  const input = { idempotencyKey: "b42c5a09-31a2-4ee4-95a5-18fa2f9c4c2e",
    submissionId: draft.id, uploaderId: user.id, kind: "primary", originalName: "photo.png",
    mimeType: "image/png", size: 10, blobPathname: `staff-attachments/${"a".repeat(64)}.png` };
  const pending = await database.createPendingAttachment(input);
  assert.deepEqual(await database.createPendingAttachment({ ...input,
    blobPathname: `staff-attachments/${"b".repeat(64)}.png` }), pending);
  const ready = await database.markAttachmentReady(pending.id, {
    blobPathname: pending.blobPathname, blobUrl: `https://test.private.blob.vercel-storage.com/${pending.blobPathname}`,
    mimeType: "image/png", size: 10, sha256: "c".repeat(64)
  });
  assert.deepEqual(await database.createPendingAttachment(input), ready);
  await assert.rejects(database.createPendingAttachment({ ...input, originalName: "different.png" }),
    { code: "IDEMPOTENCY_KEY_CONFLICT", status: 409 });
  assert.equal((await engine.query("SELECT count(*)::int AS count FROM attachments")).rows[0].count, 1);
});

test("archive migration preserves legacy rows and is repeat-safe", async (t) => {
  const { engine, database, user, migrate } = await fixture(t,
    ["001", "002", "002a", "003", "004", "005", "006", "007", "008", "009"]);
  for (const [type, table] of [["expense", "submission_drive_archives"], ["invoice", "invoice_drive_archives"]]) {
    const item = await database.createSubmission({ type, creatorId: user.id, data: {} });
    await engine.query(`INSERT INTO ${table} (submission_id, status) VALUES ($1, 'failed')`, [item.id]);
  }
  await migrate("010");
  await migrate("010");
  await database.assertDriveArchiveSchema();
  await database.assertInvoiceDriveArchiveSchema();
  for (const table of ["submission_drive_archives", "invoice_drive_archives"]) {
    const { rows } = await engine.query(`SELECT status, source_fingerprint FROM ${table}`);
    assert.deepEqual(rows, [{ status: "failed", source_fingerprint: null }]);
  }
});

test("fresh and drifted databases converge on the complete submissions column contract", async (t) => {
  const versionsBeforeRepair = ["001", "002", "002a", "003", "004", "005", "006", "007", "008"];
  const { engine, database, user, migrate } = await fixture(t, versionsBeforeRepair);
  const existing = await database.createSubmission({
    type: "expense",
    creatorId: user.id,
    data: { project: "Preserve this existing submission" },
    reimbursementRecipientEmail: "fixture@example.test",
    reimbursementRecipientName: "Synthetic Staff"
  });

  await engine.exec(`
    DROP INDEX submissions_published_news_idx;
    ALTER TABLE submissions
      DROP COLUMN published_at,
      DROP COLUMN reimbursement_recipient_email,
      DROP COLUMN reimbursement_recipient_name;
  `);
  await assert.rejects(database.createSubmission({
    type: "expense", creatorId: user.id, data: {}
  }), { code: "42703" });

  await migrate("009");
  await migrate("009");
  await database.assertSubmissionSchema();
  await database.assertNewsPublicationSchema();
  await database.assertReimbursementRecipientSchema();

  const expectedColumns = [
    "created_at", "creator_id", "data_json", "id", "published_at",
    "reimbursement_recipient_email", "reimbursement_recipient_name",
    "revision_no", "status", "submitted_at", "type", "updated_at"
  ];
  const columns = (await engine.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'submissions'
    ORDER BY column_name
  `)).rows.map((row) => row.column_name);
  assert.deepEqual(columns, expectedColumns);
  assert.equal((await engine.query(`
    SELECT count(*)::int AS count FROM pg_indexes
    WHERE indexname = 'submissions_published_news_idx'
  `)).rows[0].count, 1);

  const preserved = await database.getSubmission(existing.id);
  assert.equal(preserved.data.project, "Preserve this existing submission");
  assert.equal(preserved.reimbursementRecipientEmail, null);
  assert.equal(preserved.reimbursementRecipientName, null);
  const created = await database.createSubmission({
    type: "expense",
    creatorId: user.id,
    data: { project: "Created after repair" },
    reimbursementRecipientEmail: "fixture@example.test",
    reimbursementRecipientName: "Synthetic Staff"
  });
  assert.equal(created.reimbursementRecipientEmail, "fixture@example.test");
});

test("old drafts save and finalize without the unrelated news column; migrations preserve data", async (t) => {
  const { engine, database, user, migrate } = await fixture(t, ["001", "002", "007"]);
  const draft = await database.createSubmission({ type: "expense", creatorId: user.id,
    data: { project: "Preserve this synthetic draft" } });
  await assert.rejects(engine.query("UPDATE submissions SET published_at = CASE WHEN status = 'PUBLISHED' THEN NOW() ELSE published_at END WHERE id = $1", [draft.id]), (error) => {
    assert.equal(error.code, "42703");
    assert.match(error.message, /published_at/);
    return true;
  });
  assert.equal((await database.getSubmission(draft.id)).status, "DRAFT");
  assert.equal((await engine.query("SELECT count(*)::int AS count FROM revisions")).rows[0].count, 1);
  await database.assertSubmissionSchema();
  const finalized = await database.setSubmissionStatus({ id: draft.id, status: "SUBMITTED",
    userId: user.id, event: "SUBMITTED" });
  assert.equal(finalized.status, "SUBMITTED");
  assert.ok(finalized.submittedAt);
  assert.equal(finalized.publishedAt, null);
  assert.deepEqual(finalized.data, draft.data);
  assert.equal(finalized.revision, 2);
  await assert.rejects(database.updateSubmission({ id: draft.id, userId: user.id, data: {} }),
    { code: "INVALID_WORKFLOW_STATE" });
  for (const version of ["002a", "003", "004", "005", "005"]) await migrate(version);
  assert.deepEqual(await database.getSubmission(draft.id), finalized);
});

test("primary-attachment repair preserves rows and deterministically keeps the effective primary", async (t) => {
  const { engine, database, user, migrate } = await fixture(t, ["001", "002", "007"]);
  const draft = await database.createSubmission({ type: "news", creatorId: user.id, data: {} });
  const rows = [
    ["pending-oldest", "pending", "2026-01-01T00:00:00.000Z"],
    ["ready-first", "ready", "2026-01-02T00:00:00.000Z"],
    ["ready-second", "ready", "2026-01-03T00:00:00.000Z"]
  ];
  for (const [id, storageStatus, createdAt] of rows) {
    await engine.query(`INSERT INTO attachments (
      id, submission_id, uploader_id, storage_name, storage_status,
      blob_pathname, blob_url, original_name, mime_type, kind, size_bytes,
      sha256, created_at, storage_updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'image/png', 'primary', 10,
      $9, $10, $10)`, [id, draft.id, user.id,
      storageStatus === "ready" ? `storage-${id}` : null,
      storageStatus, `staff/${draft.id}/${id}.png`,
      storageStatus === "ready" ? `https://synthetic.invalid/${id}.png` : null,
      `${id}.png`, id.padEnd(64, "0"), createdAt]);
  }
  assert.equal((await engine.query("SELECT count(*)::int AS count FROM attachments")).rows[0].count, 3);
  await assert.rejects(migrate("003"), {
    code: "23505", constraint: "attachments_one_primary_per_submission"
  });
  assert.equal((await engine.query(`SELECT count(*)::int AS count
    FROM information_schema.columns WHERE table_name = 'submissions'
      AND column_name = 'published_at'`)).rows[0].count, 0);
  assert.equal((await engine.query(`SELECT count(*)::int AS count FROM schema_migrations
    WHERE version = '003'`)).rows[0].count, 0);
  assert.equal((await engine.query("SELECT count(*)::int AS count FROM attachments")).rows[0].count, 3);
  await migrate("002a");
  await migrate("002a");
  await migrate("003");
  const repaired = (await engine.query(`SELECT id, kind, storage_status FROM attachments
    ORDER BY created_at, id`)).rows;
  assert.deepEqual(repaired.map((row) => [row.id, row.kind]), [
    ["pending-oldest", "additional"],
    ["ready-first", "primary"],
    ["ready-second", "additional"]
  ]);
  assert.equal(repaired.length, 3);
  assert.equal((await database.listAttachments(draft.id))[0].id, "ready-first");
  await assert.rejects(database.createPendingAttachment({ submissionId: draft.id, uploaderId: user.id,
    kind: "primary", originalName: "blocked.png", mimeType: "image/png", size: 10 }),
    { code: "23505", constraint: "attachments_one_primary_per_submission" });
});

test("repair migration restores schema drift and all final states preserve timestamps", async (t) => {
  const { engine, database, user, migrate } = await fixture(t);
  // Simulate a drifted installation that claims 003 but lacks its column/index.
  await engine.exec("DROP INDEX submissions_published_news_idx; ALTER TABLE submissions DROP COLUMN published_at");
  await database.assertSubmissionSchema();
  await assert.rejects(database.assertNewsPublicationSchema(), {
    code: "42703", table: "submissions", operation: "news_publish"
  });
  await migrate("005");
  await migrate("005");
  await database.assertNewsPublicationSchema();
  await database.assertSubmissionSchema();
  for (const [type, status] of [["invoice", "APPROVED"], ["news", "PUBLISHED"]]) {
    const draft = await database.createSubmission({ type, creatorId: user.id, data: { slug: "fixture-news" } });
    const updated = await database.updateSubmission({ id: draft.id, userId: user.id, data: { slug: "fixture-news", title: "Saved draft" } });
    assert.equal(updated.data.title, "Saved draft");
    assert.equal((await database.getSubmission(draft.id)).revision, 2);
    const final = await database.setSubmissionStatus({ id: draft.id, status, userId: user.id, event: status });
    assert.ok(final.submittedAt);
    assert.equal(Boolean(final.publishedAt), type === "news");
  }
  const reviewable = await database.createSubmission({ type: "news", creatorId: user.id,
    data: { slug: "reviewable-news" } });
  await database.setSubmissionStatus({ id: reviewable.id, status: "SUBMITTED", userId: user.id, event: "SUBMITTED" });
  const reviewed = await database.addReview({ submissionId: reviewable.id, reviewerId: user.id,
    decision: "approve", comment: "Synthetic review", nextStatus: "PUBLISHED" });
  assert.ok(reviewed.publishedAt);
});

test("attachment constraints, delivery markers and review cycles remain consistent", async (t) => {
  const { engine, database, user } = await fixture(t);
  const draft = await database.createSubmission({ type: "expense", creatorId: user.id, data: {} });
  const attachment = await database.createPendingAttachment({ submissionId: draft.id, uploaderId: user.id,
    kind: "primary", originalName: "synthetic.pdf", mimeType: "application/pdf", size: 10,
    blobPathname: `staff/${draft.id}/synthetic.pdf` });
  assert.equal((await database.listAttachments(draft.id)).length, 0);
  await assert.rejects(database.createPendingAttachment({ submissionId: draft.id, uploaderId: user.id,
    kind: "primary", originalName: "second.pdf", mimeType: "application/pdf", size: 10 }),
    { code: "23505", constraint: "attachments_one_primary_per_submission" });
  await database.markAttachmentReady(attachment.id, { blobPathname: attachment.blobPathname,
    blobUrl: "https://synthetic.private.blob.vercel-storage.com/synthetic.pdf",
    mimeType: "application/pdf", size: 10, sha256: "a".repeat(64) });
  assert.equal((await database.listAttachments(draft.id))[0].storageStatus, "ready");
  assert.equal(await database.getExpenseDeliveryState(draft.id), "ready");
  const entry = { user, targetType: "expense", targetId: draft.id, metadata: { deliveryKey: "1:fixture" } };
  await database.audit({ ...entry, action: "EXPENSE_NOTIFICATION_STARTED" });
  assert.equal(await database.getExpenseDeliveryState(draft.id), "uncertain");
  await database.audit({ ...entry, action: "EXPENSE_NOTIFICATION_SENT" });
  assert.equal(await database.getExpenseDeliveryState(draft.id, "1:fixture"), "sent");
  await database.setSubmissionStatus({ id: draft.id, status: "SUBMITTED", userId: user.id, event: "SUBMITTED" });
  await database.addReview({ submissionId: draft.id, reviewerId: user.id,
    decision: "needs_changes", comment: "Synthetic review", nextStatus: "NEEDS_CHANGES" });
  assert.equal(await database.getExpenseDeliveryState(draft.id), "ready");
  assert.equal((await engine.query("SELECT count(*)::int AS count FROM attachments")).rows[0].count, 1);
});

test("HTTP expense flow prepares real DOCX, sends once and finalizes without published_at", async (t) => {
  const { engine, database, user } = await fixture(t);
  await engine.exec("DROP INDEX submissions_published_news_idx; ALTER TABLE submissions DROP COLUMN published_at");
  // PGlite is single-connection. Cross-connection lock contention is covered in
  // database.test.js; use a sequential lock adapter for this SQL/HTTP workflow.
  database.withSubmissionLock = async (_id, work) => work();
  const config = loadConfig({ environment: "test", appUrl: "http://localhost:3100",
    googleCallbackUrl: "http://localhost:3100/api/staff/auth/google/callback",
    allowedGoogleDomain: "example.test", allowedStaffEmails: [], adminEmails: [],
    reimbursementRecipients: [
      { email: "fixture@example.test", name: "Synthetic Staff" },
      { email: "other@example.test", name: "Other Recipient" }
    ],
    financeNotificationEmail: "finance@example.test", storageDatabaseUrl: "postgresql://unused.invalid/test",
    sessionSecret: "synthetic-session-secret-for-test-only-1234567890", blobReadWriteToken: "",
    googleClientId: "", googleClientSecret: "", openAiApiKey: "",
    smtpHost: "", smtpUser: "", smtpPassword: "", mailFrom: "", enableDevAuth: false });
  async function sessionCookie(forUser, token) {
    await database.createSession({ tokenHash: createHash("sha256").update(token).digest("base64url"),
      userId: forUser.id, expiresAt: new Date(Date.now() + 3600000).toISOString(), userAgentHash: null, ipHash: null });
    return `${config.cookieName}=${token}`;
  }
  const cookie = await sessionCookie(user, "synthetic-owner-session");
  const other = await database.upsertUser({ googleSubject: "synthetic-other", email: "other@example.test", name: "Other" });
  const otherCookie = await sessionCookie(other, "synthetic-other-session");
  const sent = [];
  const { app } = createStaffApp({ config, database,
    privateAttachmentReader: async () => ({ buffer: Buffer.from("synthetic private PDF") }),
    mailService: { async sendExpenseSubmitted(message) { sent.push(message); } }
  });
  const session = await request(app).get("/api/staff/session").set("Cookie", cookie);
  assert.equal(session.body.authenticated, true);
  const write = (method, path, data) => request(app)[method](path).set("Cookie", cookie)
    .set("X-CSRF-Token", session.body.csrfToken).send(data);
  assert.equal((await request(app).post("/api/staff/submissions").set("Cookie", cookie)
    .send({ type: "expense" })).status, 403);
  const created = await write("post", "/api/staff/submissions", { type: "expense", data: {} });
  assert.equal(created.status, 201);
  assert.equal(created.body.item.creatorEmail, "fixture@example.test");
  assert.equal(created.body.item.reimbursementRecipientEmail, "fixture@example.test");
  const id = created.body.item.id;
  assert.match(id, /^[0-9a-f-]{36}$/);
  const data = { project: "Synthetic workshop", person: "client text is not trusted",
    reimbursementRecipientEmail: "other@example.test", email: "other@example.test",
    accountHolder: "Other Recipient", iban: "EE371010101010101010",
    expenseCategory: "Materials", date: "2026-09-01",
    location: "Tallinn", activity: "Hosted a workshop.", purpose: "Materials for the workshop.",
    result: "Ten participants completed the activity.", items: [{ date: "2026-09-01",
      documentNumber: "SYN-001", vendor: "Synthetic supplier", description: "Materials", amount: 12.35 }] };
  assert.equal((await write("patch", `/api/staff/submissions/${id}`, { data })).status, 200);
  const reopened = await request(app).get(`/api/staff/submissions/${id}`).set("Cookie", cookie);
  assert.equal(reopened.body.item.data.project, data.project);
  assert.equal(reopened.body.item.creatorEmail, "fixture@example.test");
  assert.equal(reopened.body.item.reimbursementRecipientEmail, "other@example.test");
  assert.equal(reopened.body.item.reimbursementRecipientName, "Other Recipient");
  assert.equal(reopened.body.item.data.person, "Other Recipient");
  assert.equal((await request(app).get(`/api/staff/submissions/${id}`).set("Cookie", otherCookie)).status, 404);
  assert.equal((await write("post", "/api/staff/submissions", { type: "expense",
    data: { reimbursementRecipientEmail: "outsider@example.test" } })).status, 422);
  await database.createAttachment({ submissionId: id, uploaderId: user.id, originalName: "synthetic.pdf",
    mimeType: "application/pdf", kind: "primary", size: 21, storageName: "synthetic-local",
    sha256: "a".repeat(64) });
  // A free-text project from an older draft must be replaced by a listed one.
  const unlisted = await write("post", `/api/staff/submissions/${id}/submit`, {});
  assert.equal(unlisted.status, 422);
  assert.deepEqual(unlisted.body.fields, [{ field: "project", message: "Palun vali projekt loetelust." }]);
  assert.equal(sent.length, 0);
  assert.equal((await write("patch", `/api/staff/submissions/${id}`,
    { data: { ...data, projectCode: "o01" } })).status, 200);
  const submitted = await write("post", `/api/staff/submissions/${id}/submit`, {});
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.item.data.projectCode, "O01");
  assert.equal(submitted.body.item.data.project, "O01 – Organisatsiooni üldtegevus ja areng");
  assert.equal(submitted.body.item.status, "SUBMITTED");
  assert.ok(submitted.body.item.submittedAt);
  assert.equal(sent.length, 1);
  assert.match(sent[0].attachments[0].filename, /^kuluaruanne_ka-[0-9a-f]{8}_recipient_other\.zip$/);
  const packaged = mailedFiles(sent[0]);
  const pdf = packaged.find((file) => /^kuluaruanne_ka-[0-9a-f]{8}_recipient_other\.pdf$/.test(file.filename)); // <lastname>_<firstname>
  assert.equal(pdf.content.subarray(0, 5).toString(), "%PDF-");
  assert.equal(packaged.find((file) => file.filename.endsWith(".docx")).content.subarray(0, 2).toString(), "PK");
  // Report PDF + DOCX + the uploaded document + an unsigned signing container + instructions.
  assert.equal(packaged.length, 5);
  assert.ok(packaged.some((file) => file.filename.endsWith(".asice")));
  const guide = packaged.find((file) => file.filename === "JUHEND.txt").content.toString();
  assert.match(guide, /finance@example\.test/);
  assert.doesNotMatch(guide, /noortetugi\.ee/, "no hardcoded addresses in the package");
  assert.equal((await write("post", `/api/staff/submissions/${id}/submit`, {})).status, 200);
  assert.equal(sent.length, 1);
  assert.equal((await write("patch", `/api/staff/submissions/${id}`, { data })).status, 403);
  assert.equal((await request(app).get(`/api/staff/submissions/${id}`).set("Cookie", cookie)).body.item.status, "SUBMITTED");
});

test("the official KA number is generated by the server; clients cannot set or replace it", async (t) => {
  const { engine, database, user } = await fixture(t);
  database.withSubmissionLock = async (_id, work) => work();
  const config = loadConfig({ environment: "test", appUrl: "http://localhost:3100",
    googleCallbackUrl: "http://localhost:3100/api/staff/auth/google/callback",
    allowedGoogleDomain: "example.test", allowedStaffEmails: [], adminEmails: [],
    reimbursementRecipients: [{ email: "fixture@example.test", name: "Synthetic Staff" }],
    financeNotificationEmail: "finance@example.test", storageDatabaseUrl: "postgresql://unused.invalid/test",
    sessionSecret: "synthetic-session-secret-for-test-only-1234567890", blobReadWriteToken: "",
    googleClientId: "", googleClientSecret: "", openAiApiKey: "",
    smtpHost: "", smtpUser: "", smtpPassword: "", mailFrom: "", enableDevAuth: false });
  await database.createSession({ tokenHash: createHash("sha256").update("numbering").digest("base64url"),
    userId: user.id, expiresAt: new Date(Date.now() + 3600000).toISOString(), userAgentHash: null, ipHash: null });
  const cookie = `${config.cookieName}=numbering`;
  const { app } = createStaffApp({ config, database, mailService: { async sendExpenseSubmitted() {} } });
  const session = await request(app).get("/api/staff/session").set("Cookie", cookie);
  const write = (method, path, body) => request(app)[method](path).set("Cookie", cookie)
    .set("X-CSRF-Token", session.body.csrfToken).send(body);

  const created = await write("post", "/api/staff/submissions", { type: "expense", data: { documentNumber: "KA-FORGED" } });
  assert.equal(created.status, 201);
  const id = created.body.item.id;
  assert.equal(created.body.item.data.documentNumber, "", "client number is discarded on create");
  const patched = await write("patch", `/api/staff/submissions/${id}`, { data: { documentNumber: "KA-00000001", activity: "Synthetic" } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.item.data.documentNumber, "", "client number is discarded on update");
  const stored = (await database.getSubmission(id)).data;
  assert.equal(expenseReportNumber(stored, { id }), `KA-${id.slice(0, 8).toUpperCase()}`);

  // A historical/imported report keeps its stored number; clients cannot change or remove it.
  await engine.query("UPDATE submissions SET data_json = jsonb_set(data_json, '{documentNumber}', '\"KA-2026-0003\"') WHERE id = $1", [id]);
  assert.equal((await database.getSubmission(id)).data.documentNumber, "KA-2026-0003");
  const changed = await write("patch", `/api/staff/submissions/${id}`, { data: { documentNumber: "KA-OTHER", activity: "Edited" } });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.item.data.documentNumber, "KA-2026-0003");
  const removed = await write("patch", `/api/staff/submissions/${id}`, { data: { activity: "Edited again" } });
  assert.equal(removed.body.item.data.documentNumber, "KA-2026-0003");
});

test("row-linked expense reports require a receipt and a payment proof per row; one proof may serve several rows", async (t) => {
  const { engine, database, user } = await fixture(t, ["001", "002", "002a", "003", "004", "005", "006",
    "007", "008", "009", "010", "011", "012", "013", "014", "015"]);
  await engine.exec("DROP INDEX submissions_published_news_idx; ALTER TABLE submissions DROP COLUMN published_at");
  database.withSubmissionLock = async (_id, work) => work();
  const config = loadConfig({ environment: "test", appUrl: "http://localhost:3100",
    googleCallbackUrl: "http://localhost:3100/api/staff/auth/google/callback",
    allowedGoogleDomain: "example.test", allowedStaffEmails: [], adminEmails: [],
    reimbursementRecipients: [{ email: "fixture@example.test", name: "Synthetic Staff" }],
    financeNotificationEmail: "finance@example.test", storageDatabaseUrl: "postgresql://unused.invalid/test",
    sessionSecret: "synthetic-session-secret-for-test-only-1234567890", blobReadWriteToken: "",
    googleClientId: "", googleClientSecret: "", openAiApiKey: "",
    smtpHost: "", smtpUser: "", smtpPassword: "", mailFrom: "", enableDevAuth: false });
  await database.createSession({ tokenHash: createHash("sha256").update("row-links").digest("base64url"),
    userId: user.id, expiresAt: new Date(Date.now() + 3600000).toISOString(), userAgentHash: null, ipHash: null });
  const cookie = `${config.cookieName}=row-links`;
  const sent = [];
  const { app } = createStaffApp({ config, database,
    privateAttachmentReader: async () => ({ buffer: Buffer.from("synthetic private PDF") }),
    mailService: { async sendExpenseSubmitted(message) { sent.push(message); } }
  });
  const session = await request(app).get("/api/staff/session").set("Cookie", cookie);
  assert.deepEqual(session.body.expensePolicy.rules,
    { requireReceiptPerRow: true, requirePaymentProof: true, requireSignedContainer: false });
  assert.ok(session.body.expensePolicy.projects.some((project) => project.code === "G01"));
  assert.equal(session.body.expensePolicy.projects.some((project) => project.code === "E01"), false);
  const write = (method, path, body) => request(app)[method](path).set("Cookie", cookie)
    .set("X-CSRF-Token", session.body.csrfToken).send(body);
  const id = (await write("post", "/api/staff/submissions", { type: "expense", data: {} })).body.item.id;
  const attach = async (name) => (await database.createAttachment({ submissionId: id, uploaderId: user.id,
    originalName: name, mimeType: "application/pdf", kind: "additional", size: 21,
    storageName: `synthetic-${name}`, sha256: createHash("sha256").update(name).digest("hex") })).id;
  const receiptA = await attach("tsekk-a.pdf");
  const receiptB = await attach("tsekk-b.pdf");
  const bank = await attach("pangavaljavote.pdf");
  const row = (documentNumber, amount, receipts, payments) => ({ key: documentNumber, date: "2026-11-14",
    documentNumber, vendor: "Takso", description: "Transport", amount,
    receiptAttachmentIds: receipts, paymentAttachmentIds: payments });
  const data = (items) => ({ project: "", projectCode: "G01", email: "fixture@example.test",
    accountHolder: "Synthetic Staff", iban: "EE371010101010101010", expenseCategory: "Transport",
    date: "2026-11-15", location: "Narva", activity: "Galal osalemine.", purpose: "Transport üritusele.",
    result: "Osalesin.", items });

  await write("patch", `/api/staff/submissions/${id}`, { data: data([
    row("EE1326-1434735", 9.05, [receiptA], [bank]),
    row("EE1326-1442291", 11.96, [], []),
  ]) });
  const incomplete = await write("post", `/api/staff/submissions/${id}/submit`, {});
  assert.equal(incomplete.status, 422);
  assert.deepEqual(incomplete.body.fields.map((issue) => issue.field), ["items.1.receipt", "items.1.payment"]);
  assert.equal(sent.length, 0);

  await write("patch", `/api/staff/submissions/${id}`, { data: data([
    row("EE1326-1434735", 9.05, [receiptA], [bank]),
    row("EE1326-1442291", 11.96, [receiptB], [bank]),
  ]) });
  const submitted = await write("post", `/api/staff/submissions/${id}/submit`, {});
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal(submitted.body.item.data.amount, 21.01);
  assert.equal(sent.length, 1);
  // PDF + DOCX + three distinct files (the shared proof once) + unsigned container + instructions.
  const packaged = mailedFiles(sent[0]);
  assert.equal(packaged.length, 7);
  assert.deepEqual(packaged.filter((file) => file.filename.startsWith("ka-")).map((file) => file.filename).sort(), [
    `ka-${id.slice(0, 8)}_r01-02_maksekinnitus_pangavaljavote.pdf`,
    `ka-${id.slice(0, 8)}_r01_kuludokument_tsekk-a.pdf`,
    `ka-${id.slice(0, 8)}_r02_kuludokument_tsekk-b.pdf`,
  ].sort());
});

test("Workspace member news draft, preview, submit and admin publication use the public news model", async (t) => {
  const { engine, database } = await fixture(t);
  database.withSubmissionLock = async (_id, work) => work();
  const owner = await database.upsertUser({ googleSubject: "news-owner", email: "writer@noortetugi.ee", name: "Writer" });
  const admin = await database.upsertUser({ googleSubject: "news-admin", email: "reviewer@noortetugi.ee", name: "Reviewer", role: "admin" });
  const outsider = await database.upsertUser({ googleSubject: "news-other", email: "other@noortetugi.ee", name: "Other" });
  const config = loadConfig({ environment: "test", appUrl: "http://localhost:3100",
    googleCallbackUrl: "http://localhost:3100/api/staff/auth/google/callback",
    allowedGoogleDomain: "noortetugi.ee", allowedStaffEmails: [], adminEmails: ["reviewer@noortetugi.ee"],
    storageDatabaseUrl: "postgresql://unused.invalid/test", sessionSecret: "synthetic-session-secret-for-test-only-1234567890",
    blobReadWriteToken: "", googleClientId: "", googleClientSecret: "", openAiApiKey: "",
    smtpHost: "", smtpUser: "", smtpPassword: "", mailFrom: "", enableDevAuth: false });
  const publishedNews = [];
  const { app } = createStaffApp({
    config,
    database,
    aiAssistant: { available: true, async improve({ text }) { return text; }, async prepareNews(data) {
      const version = { title: data.title, summary: data.summary || "", content: data.content,
        imageAlt: data.imageAlt || "" };
      return { sourceLanguage: "et", et: version, ru: version, en: version };
    } },
    driveArchiveService: {
      enabled: true,
      async archiveExpense() { assert.fail("News must not use the expense Drive archive"); }
    },
    mailService: {
      async sendExpenseSubmitted() { assert.fail("News must not send finance mail"); }
    },
    newsPublisher: { async publish(article) {
      const index = publishedNews.findIndex((item) => item.submissionId === article.submissionId);
      if (index === -1) publishedNews.push(article); else publishedNews[index] = article;
      return { published: true, operation: index === -1 ? "add" : "update", path: "published-news.json" };
    } }
  });
  async function client(user) {
    const token = `synthetic-${user.id}`;
    await database.createSession({ tokenHash: createHash("sha256").update(token).digest("base64url"),
      userId: user.id, expiresAt: new Date(Date.now() + 3600000).toISOString(), userAgentHash: null, ipHash: null });
    const cookie = `${config.cookieName}=${token}`;
    const session = await request(app).get("/api/staff/session").set("Cookie", cookie);
    return { session: session.body, get: (path) => request(app).get(path).set("Cookie", cookie),
      write: (method, path, data) => request(app)[method](path).set("Cookie", cookie)
        .set("X-CSRF-Token", session.body.csrfToken).send(data) };
  }
  const writer = await client(owner);
  const reviewer = await client(admin);
  const other = await client(outsider);
  assert.ok(writer.session.permissions.includes("news:create"));
  assert.ok(!writer.session.permissions.includes("news:review"));
  assert.equal((await request(app).post("/api/staff/submissions").send({ type: "news" })).status, 401);
  const created = await writer.write("post", "/api/staff/submissions", { type: "news", data: {} });
  assert.equal(created.status, 201);
  const id = created.body.item.id;
  const path = `/api/staff/submissions/${id}`;
  const data = { slug: "synthetic-news", date: "2026-09-05", title: "Noorte uudis",
    summary: "Ühine töötuba", content: ["Pikk uudise tekst."], author: "Writer",
    category: "initiatives", project: "Õ ä ö ü š ž", authorRole: "Korraldaja",
    imageAlt: "Töötoa foto", imageFit: "contain", imagePosition: "top center", featured: true,
    registrationUrl: "https://example.org/register",
    translations: { en: { title: "Youth news", excerpt: "A workshop", content: ["Workshop story."] } } };
  assert.equal((await writer.write("patch", path, { data })).status, 200);
  const reopened = await writer.get(path);
  for (const [key, value] of Object.entries(data)) {
    if (key !== "translations") assert.deepEqual(reopened.body.item.data[key], value);
  }
  for (const [key, value] of Object.entries(data.translations.en)) {
    assert.deepEqual(reopened.body.item.data.translations.en[key], value);
  }
  assert.equal((await other.get(path)).status, 404);
  assert.equal((await other.write("patch", path, { data })).status, 403);
  assert.equal((await writer.write("post", "/api/staff/submissions", { type: "invoice" })).status, 403);
  assert.equal((await writer.get("/api/staff/audit")).status, 403);
  assert.equal((await writer.get("/api/staff/export/news")).status, 403);
  const expense = await database.createSubmission({ type: "expense", creatorId: outsider.id, data: {} });
  await database.setSubmissionStatus({ id: expense.id, status: "SUBMITTED", userId: outsider.id, event: "SUBMITTED" });
  assert.equal((await writer.write("post", `/api/staff/submissions/${expense.id}/review`, { decision: "approve" })).status, 403);
  const image = await database.createAttachment({ submissionId: id, uploaderId: owner.id, originalName: "synthetic.png",
    mimeType: "image/png", kind: "primary", size: 10, storageName: "synthetic-image", sha256: "a".repeat(64) });
  const publicImagePath = `/api/staff/public/news/${id}/attachments/${image.id}`;
  assert.equal((await request(app).get(publicImagePath)).status, 404);
  assert.equal((await request(app).get("/api/staff/public/news")).status, 401);
  // The same escaped renderer is used by the browser preview.
  globalThis.window = { I18N: { t: (key) => key, locale: () => "et-EE" } };
  try {
    const html = renderSubmissionPreview("news", reopened.body.item.data);
    assert.match(html, /Noorte uudis/);
    assert.match(html, /Pikk uudise tekst/);
    assert.match(html, /https:\/\/example\.org\/register/);
  } finally { delete globalThis.window; }
  const submitted = await writer.write("post", `${path}/submit`, {});
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.item.status, "PUBLISHED");
  assert.ok(submitted.body.item.publishedAt);
  assert.equal(publishedNews.length, 1);
  assert.equal((await writer.write("post", `${path}/review`, { decision: "approve" })).status, 403);
  const publishedEdit = await writer.write("patch", path, { data: { ...data,
    links: [{ label: "Rohkem infot", url: "https://example.org/more" }] } });
  assert.equal(publishedEdit.status, 200);
  assert.equal(publishedEdit.body.item.id, id);
  assert.equal(publishedEdit.body.item.status, "PUBLISHED");
  assert.equal(publishedEdit.body.item.data.publicationPending, true);
  const feedItem = publishedNews[0];
  assert.equal(feedItem.id, data.slug);
  assert.equal(feedItem.title, data.title);
  assert.equal(new URL(feedItem.image).pathname, publicImagePath);
  assert.equal(feedItem.registrationUrl, data.registrationUrl);
  for (const key of ["category", "project", "author", "authorRole", "imageAlt", "imageFit", "imagePosition", "featured"]) {
    assert.deepEqual(feedItem[key], data[key]);
  }
  assert.equal(feedItem.translations.en.title, data.title);

  // Real PostgreSQL-compatible transactions and HTTP handlers, without AI/mail.
  // Read through a second repository instance to rule out in-memory persistence.
  const reader = openDatabase(null, { pool: {
    query: (sql, params) => engine.query(sql, params), async end() {}
  } });
  for (const summary of [undefined, "", null]) {
    const body = ["õ ä ö ü š ž: \"Tsitaat\" ja O'Connor.\nTeine rida.", "Pikem tekst. ".repeat(400).trim()];
    const createdMinimal = await writer.write("post", "/api/staff/submissions", {
      type: "news", data: { title: "Valikuline kokkuvõte", content: body, summary,
        author: null, date: null, slug: null, image: null, project: null }
    });
    assert.equal(createdMinimal.status, 201);
    const minimalId = createdMinimal.body.item.id;
    const minimalPath = `/api/staff/submissions/${minimalId}`;
    assert.deepEqual((await reader.getSubmission(minimalId)).data.content, body);
    const submittedMinimal = await writer.write("post", `${minimalPath}/submit`, {});
    assert.equal(submittedMinimal.status, 200);
    assert.equal(submittedMinimal.body.item.status, "PUBLISHED");
    assert.equal(submittedMinimal.body.item.data.slug, `news-${minimalId}`);
    assert.match(submittedMinimal.body.item.data.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal((await reader.getSubmission(minimalId)).status, "PUBLISHED");
    const publicItem = publishedNews.find((item) => item.id === `news-${minimalId}`);
    assert.equal(publicItem.excerpt, "");
    assert.equal(publicItem.image, "");
    assert.deepEqual(publicItem.content, body);
  }
  const incomplete = await writer.write("post", "/api/staff/submissions", { type: "news", data: { title: "Retained draft" } });
  const incompleteId = incomplete.body.item.id;
  assert.equal((await writer.write("post", `/api/staff/submissions/${incompleteId}/submit`, {})).status, 422);
  assert.equal((await reader.getSubmission(incompleteId)).status, "DRAFT");

  const originalCreate = database.createSubmission;
  database.createSubmission = async () => { throw new Error("Synthetic database failure"); };
  const failed = await writer.write("post", "/api/staff/submissions", { type: "news", data: { title: "Must fail" } });
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error, "NEWS_CREATE_FAILED");
  assert.equal(failed.body.stage, "database");
  database.createSubmission = originalCreate;
});

test("only the configured finance account can issue an invoice and re-issue is idempotent", async (t) => {
  const { database } = await fixture(t, (await loadMigrations()).map(m => m.version));
  const notifications = [];
  const sent = [];
  database.withSubmissionLock = async (_id, work) => work();
  const finance = await database.upsertUser({ googleSubject: "invoice-finance",
    email: "finance@noortetugi.ee", name: "Finance" });
  const outsider = await database.upsertUser({ googleSubject: "invoice-other",
    email: "other@noortetugi.ee", name: "Other" });
  const admin = await database.upsertUser({ googleSubject: "invoice-admin",
    email: "admin@noortetugi.ee", name: "Admin", role: "admin" });
  const config = loadConfig({ environment: "test", appUrl: "http://localhost:3100",
    googleCallbackUrl: "http://localhost:3100/api/staff/auth/google/callback",
    allowedGoogleDomain: "noortetugi.ee", allowedStaffEmails: [], adminEmails: ["admin@noortetugi.ee"],
    // The invoice creator is configured separately from the shared finance mailbox.
    financeNotificationEmail: finance.email, invoiceCreatorEmail: finance.email, storageDatabaseUrl: "postgresql://unused.invalid/test",
    sessionSecret: "synthetic-session-secret-for-test-only-1234567890", blobReadWriteToken: "",
    googleClientId: "", googleClientSecret: "", openAiApiKey: "",
    smtpHost: "", smtpUser: "", smtpPassword: "", mailFrom: "", enableDevAuth: false });
  let invoiceDocumentGenerations = 0;
  let invoiceDriveArchives = 0;
  let failInvoiceArchiveOnce = true;
  let failInvoiceFinalStateOnce = true;
  const setSubmissionStatus = database.setSubmissionStatus.bind(database);
  database.setSubmissionStatus = async (input) => {
    if (input.status === "APPROVED" && failInvoiceFinalStateOnce) {
      failInvoiceFinalStateOnce = false;
      throw Object.assign(new Error("synthetic final-state failure"), { code: "TEST_DATABASE_ERROR" });
    }
    return setSubmissionStatus(input);
  };
  const { app } = createStaffApp({
    config,
    database,
    background: promise => notifications.push(promise),
    documentGenerator: async (...args) => {
      if (args[0] === "invoice") invoiceDocumentGenerations += 1;
      return generateSubmissionDocument(...args);
    },
    driveArchiveService: {
      enabled: true,
      async archiveExpense() { assert.fail("Invoice must not use the expense Drive archive"); },
      async archiveInvoice({ submission, file }) {
        invoiceDriveArchives += 1;
        assert.equal(submission.type, "invoice");
        assert.equal(file.itemKey, "issued-invoice");
        assert.ok(Buffer.isBuffer(file.content));
        if (failInvoiceArchiveOnce) {
          failInvoiceArchiveOnce = false;
          throw Object.assign(new Error("provider details must stay private"), {
            code: "DRIVE_INVOICE_UPLOAD_FAILED"
          });
        }
        return {
          fileId: "invoice-file-12345",
          fileUrl: "https://drive.google.com/file/d/invoice-file-12345/view",
          archivedAt: new Date().toISOString()
        };
      }
    },
    mailService: {
      async sendFinancialDocument(message) { sent.push(message); return { accepted: [message.recipient] }; },
      async sendExpenseSubmitted() { assert.fail("Invoice must not send expense finance mail"); }
    }
  });
  async function client(user) {
    const token = `synthetic-${user.id}`;
    await database.createSession({ tokenHash: createHash("sha256").update(token).digest("base64url"),
      userId: user.id, expiresAt: new Date(Date.now() + 3600000).toISOString(), userAgentHash: null, ipHash: null });
    const cookie = `${config.cookieName}=${token}`;
    const session = await request(app).get("/api/staff/session").set("Cookie", cookie);
    return { session: session.body, get: (path) => request(app).get(path).set("Cookie", cookie),
      write: (method, path, data) => request(app)[method](path).set("Cookie", cookie)
        .set("X-CSRF-Token", session.body.csrfToken).send(data) };
  }
  const issuer = await client(finance);
  const other = await client(outsider);
  const administrator = await client(admin);
  assert.ok(issuer.session.permissions.includes("invoice:create"));
  assert.ok(!other.session.permissions.includes("invoice:create"));
  assert.ok(!administrator.session.permissions.includes("invoice:create"));
  assert.equal((await other.write("post", "/api/staff/submissions", { type: "invoice", data: {} })).status, 403);
  assert.equal((await administrator.write("post", "/api/staff/submissions", { type: "invoice", data: {} })).status, 403);

  const created = await issuer.write("post", "/api/staff/submissions", { type: "invoice", data: {} });
  assert.equal(created.status, 201);
  const id = created.body.item.id;
  const path = `/api/staff/submissions/${id}`;
  const data = { invoiceNumber: "2026-TEST-001", invoiceDate: "2026-09-05", dueDate: "2026-09-19",
    currency: "EUR", project: "Synthetic project", referenceNumber: "202600001",
    client: "Synthetic Client OÜ", registrationCode: "12345678", address: "Tallinn",
    additionalInfo: "Synthetic integration invoice", items: [
      { description: "Service", quantity: 2, unit: "tk", unitPrice: 12.35 }
    ] };
  assert.equal((await issuer.write("patch", path, { data })).status, 200);
  assert.equal((await other.get(path)).status, 404);
  assert.equal((await other.write("patch", path, { data })).status, 403);
  assert.equal((await other.write("post", `${path}/submit`, {})).status, 403);

  const preview = await issuer.get(`${path}/document`).buffer(true).parse((response, done) => {
    const chunks = [];
    response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    response.on("end", () => done(null, Buffer.concat(chunks)));
    response.on("error", done);
  });
  assert.equal(preview.status, 200);
  assert.match(preview.headers["content-type"], /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/);
  assert.equal(preview.body.subarray(0, 2).toString(), "PK");
  await Promise.all(notifications.splice(0));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].recipient, "finance@noortetugi.ee"); // internal copy: finance mailbox (+ configured copies)
  assert.equal(sent[0].pdf.subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual(sent[0].docx, preview.body);
  const failedIssue = await issuer.write("post", `${path}/submit`, {});
  assert.equal(failedIssue.status, 503);
  assert.equal(failedIssue.body.error, "INVOICE_ARCHIVE_FAILED");
  assert.equal((await database.getSubmission(id)).status, "DRAFT");
  assert.equal((await database.getInvoiceDriveArchive(id)).status, "failed");
  const issued = await issuer.write("post", `${path}/submit`, {});
  assert.equal(issued.status, 500);
  assert.equal((await database.getSubmission(id)).status, "DRAFT");
  assert.equal((await database.getInvoiceDriveArchive(id)).status, "complete");
  const previousFingerprint = (await database.getInvoiceDriveArchive(id)).sourceFingerprint;
  assert.ok(previousFingerprint);
  // A draft can still be corrected after Drive succeeded but finalization
  // failed. The next attempt must archive the corrected source, not reuse it.
  const correctedData = { ...data, client: "Corrected Client OÜ" };
  assert.equal((await issuer.write("patch", path, { data: correctedData })).status, 200);
  const recoveredIssue = await issuer.write("post", `${path}/submit`, {});
  assert.equal(recoveredIssue.status, 200);
  assert.equal(recoveredIssue.body.item.status, "APPROVED");
  await Promise.all(notifications.splice(0));
  assert.equal(sent.length, 2);
  assert.match(sent[1].message, /Corrected Client/);
  assert.ok(recoveredIssue.body.item.submittedAt);
  assert.equal(recoveredIssue.body.item.publishedAt, null);
  assert.equal(invoiceDocumentGenerations, 4);
  assert.equal(invoiceDriveArchives, 3);
  assert.notEqual((await database.getInvoiceDriveArchive(id)).sourceFingerprint, previousFingerprint);
  assert.equal((await issuer.write("post", `${path}/submit`, {})).status, 200);
  assert.equal(invoiceDocumentGenerations, 4);
  assert.equal(invoiceDriveArchives, 3);
  assert.equal((await issuer.write("patch", path, { data })).status, 403);
  await administrator.get(`${path}/document`).expect(200);
  const pdf = await issuer.get(`${path}/document?format=pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  await Promise.all(notifications.splice(0));
  assert.equal(sent.length, 2);
  await Promise.all(notifications.splice(0));
  assert.equal(sent.length, 2);
});

test("Drive archive migration stores retry state without changing submissions or attachments", async (t) => {
  const { engine, database } = await fixture(t);
  const user = await database.upsertUser({ googleSubject: "drive-schema-user",
    email: "archive@noortetugi.ee", name: "Archive User", role: "member" });
  const submission = await database.createSubmission({ type: "expense", creatorId: user.id, data: {} });
  const before = await database.getSubmission(submission.id);
  assert.equal(before.reimbursementRecipientEmail, null);
  assert.equal(before.reimbursementRecipientName, null);

  await database.assertDriveArchiveSchema();
  await database.assertReimbursementRecipientSchema();
  await database.assertInvoiceDriveArchiveSchema();
  const failed = await database.recordDriveArchive({
    submissionId: submission.id,
    status: "failed",
    errorCode: "DRIVE_TEMPORARY_FAILURE"
  });
  assert.equal(failed.status, "failed");
  const complete = await database.recordDriveArchive({
    submissionId: submission.id,
    parentFolderId: "personal-folder-12345",
    folderId: "archive-folder-123456",
    folderUrl: "https://drive.google.com/drive/folders/archive-folder-123456",
    status: "complete",
    archivedAt: "2026-09-05T12:00:00.000Z"
  });
  assert.equal(complete.status, "complete");
  assert.equal((await database.getDriveArchive(submission.id)).folderId, "archive-folder-123456");
  assert.deepEqual(await database.getSubmission(submission.id), before);
  const indexes = await engine.query(`SELECT indexname FROM pg_indexes
    WHERE indexname IN ('submission_drive_archives_status_idx', 'invoice_drive_archives_status_idx')`);
  assert.equal(indexes.rows.length, 2);
});

test("claimed expense items exclude drafts, rejected reports and the report itself", async (t) => {
  const { database, user } = await fixture(t);
  const item = (documentNumber) => ({ date: "2026-11-14", documentNumber, vendor: "Takso",
    description: "Transport", amount: 9.05, requestedEUR: 9.05, totalEUR: 9.05 });
  const create = async (documentNumber, status) => {
    const submission = await database.createSubmission({ type: "expense", creatorId: user.id,
      data: { project: "G01", items: [item(documentNumber)] },
      reimbursementRecipientEmail: user.email, reimbursementRecipientName: user.name });
    if (status !== "DRAFT") {
      await database.setSubmissionStatus({ id: submission.id, status, userId: user.id, event: status });
    }
    return submission;
  };
  const own = await create("OWN-1", "SUBMITTED");
  await create("DRAFT-1", "DRAFT");
  await create("REJECTED-1", "REJECTED");
  await create("RETURNED-1", "NEEDS_CHANGES");
  await create("APPROVED-1", "APPROVED");
  // A legacy row without an items array must not break the query.
  const legacy = await database.createSubmission({ type: "expense", creatorId: user.id,
    data: { project: "O01" }, reimbursementRecipientEmail: user.email, reimbursementRecipientName: user.name });
  await database.setSubmissionStatus({ id: legacy.id, status: "SUBMITTED", userId: user.id, event: "SUBMITTED" });

  const claimed = await database.listClaimedExpenseItems(own.id);
  assert.deepEqual(claimed.map(({ item }) => item.documentNumber).sort(), ["APPROVED-1", "RETURNED-1"]);
});

test("signing container: download, structural check of the signed upload, tamper detection and submission", async (t) => {
  const PizZip = (await import("pizzip")).default;
  const { engine, database, user } = await fixture(t, ["001", "002", "002a", "003", "004", "005", "006",
    "007", "008", "009", "010", "011", "012", "013", "014", "015"]);
  await engine.exec("DROP INDEX submissions_published_news_idx; ALTER TABLE submissions DROP COLUMN published_at");
  database.withSubmissionLock = async (_id, work) => work();
  const config = loadConfig({ environment: "test", appUrl: "http://localhost:3100",
    googleCallbackUrl: "http://localhost:3100/api/staff/auth/google/callback",
    allowedGoogleDomain: "example.test", allowedStaffEmails: [], adminEmails: [],
    reimbursementRecipients: [{ email: "fixture@example.test", name: "Synthetic Staff" }],
    financeNotificationEmail: "finance@example.test", storageDatabaseUrl: "postgresql://unused.invalid/test",
    sessionSecret: "synthetic-session-secret-for-test-only-1234567890", blobReadWriteToken: "",
    googleClientId: "", googleClientSecret: "", openAiApiKey: "",
    smtpHost: "", smtpUser: "", smtpPassword: "", mailFrom: "", enableDevAuth: false });
  await database.createSession({ tokenHash: createHash("sha256").update("signing").digest("base64url"),
    userId: user.id, expiresAt: new Date(Date.now() + 3600000).toISOString(), userAgentHash: null, ipHash: null });
  const cookie = `${config.cookieName}=signing`;
  const blobs = new Map();
  const sent = [];
  const { app } = createStaffApp({ config, database,
    privateAttachmentReader: async ({ attachment }) => ({ buffer: blobs.get(attachment.storageName) }),
    mailService: { async sendExpenseSubmitted(message) { sent.push(message); } }
  });
  const session = await request(app).get("/api/staff/session").set("Cookie", cookie);
  const write = (method, path, body) => request(app)[method](path).set("Cookie", cookie)
    .set("X-CSRF-Token", session.body.csrfToken).send(body);
  const id = (await write("post", "/api/staff/submissions", { type: "expense", data: {} })).body.item.id;
  const attach = async (name, content, mimeType = "application/pdf") => {
    const storageName = `synthetic-${name}-${blobs.size}`;
    blobs.set(storageName, content);
    return (await database.createAttachment({ submissionId: id, uploaderId: user.id, originalName: name,
      mimeType, kind: "additional", size: content.length, storageName,
      sha256: createHash("sha256").update(content).digest("hex") })).id;
  };
  const receipt = await attach("tsekk.pdf", Buffer.from("%PDF-1.3 synthetic receipt"));
  const bank = await attach("pank.pdf", Buffer.from("%PDF-1.3 synthetic bank statement"));
  await write("patch", `/api/staff/submissions/${id}`, { data: {
    project: "G01 – Noorte Tunnustusgala", projectCode: "G01", email: "fixture@example.test",
    accountHolder: "Synthetic Staff", iban: "EE371010101010101010", expenseCategory: "Transport",
    date: "2026-11-15", location: "Narva", activity: "Galal osalemine.", purpose: "Transport.", result: "Osalesin.",
    items: [{ key: "r1", date: "2026-11-14", documentNumber: "T-1", vendor: "Takso", description: "Transport",
      amount: 9.05, receiptAttachmentIds: [receipt], paymentAttachmentIds: [bank] }] } });

  const download = await request(app).get(`/api/staff/submissions/${id}/signing-container`).set("Cookie", cookie)
    .buffer(true).parse((res, done) => { const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => done(null, Buffer.concat(chunks))); });
  assert.equal(download.status, 200);
  assert.equal(download.headers["content-type"], "application/vnd.etsi.asic-e+zip");
  assert.match(download.headers["content-disposition"], /kuluaruanne_ka-[0-9a-f]{8}_staff_synthetic\.asice/);
  const unsigned = new PizZip(download.body);
  const dataFiles = Object.keys(unsigned.files).filter((name) => name !== "mimetype" && !name.startsWith("META-INF/"));
  assert.equal(dataFiles.length, 3);

  const sign = (container, replace = {}) => {
    const source = new PizZip(container);
    const out = new PizZip();
    out.file("mimetype", "application/vnd.etsi.asic-e+zip", { compression: "STORE" });
    for (const entry of Object.values(source.files)) {
      if (entry.name !== "mimetype" && !entry.dir) out.file(entry.name, replace[entry.name] ?? entry.asNodeBuffer());
    }
    out.file("META-INF/signatures0.xml", `<x:Sig xmlns:ds="d">${dataFiles.map((name) => `<ds:Reference URI="${name}"/>`).join("")}</x:Sig>`);
    return out.generate({ type: "nodebuffer", compression: "DEFLATE" });
  };
  const status = async () => (await request(app).get(`/api/staff/submissions/${id}/signing-status`).set("Cookie", cookie)).body;
  assert.equal((await status()).status, "missing");

  // A container whose report PDF was replaced is rejected at submission.
  const pdfName = dataFiles.find((name) => name.startsWith("kuluaruanne_"));
  await attach("allkirjastatud.asice", sign(download.body, { [pdfName]: Buffer.from("%PDF-1.3 forged") }), "application/vnd.etsi.asic-e+zip");
  const forged = await status();
  assert.equal(forged.status, "issues");
  assert.equal(forged.signatureValidity, "not_verified");
  assert.deepEqual(forged.issues.map((issue) => issue.code), ["REPORT_CHANGED"]);
  const rejected = await write("post", `/api/staff/submissions/${id}/submit`, {});
  assert.equal(rejected.status, 422);
  assert.match(rejected.body.fields[0].message, /ei vasta praegusele aruandele/);
  assert.equal(sent.length, 0);

  // The newest upload is the faithfully signed container.
  // Sign once: the helper re-zips with the current time (2-second ZIP
  // resolution), so a second call could differ in its timestamp bytes.
  const signedContainer = sign(download.body);
  await attach("allkirjastatud-2.asice", signedContainer, "application/vnd.etsi.asic-e+zip");
  const good = await status();
  assert.deepEqual({ status: good.status, signatureCount: good.signatureCount, signatureValidity: good.signatureValidity },
    { status: "structure_ok", signatureCount: 1, signatureValidity: "not_verified" });
  const submitted = await write("post", `/api/staff/submissions/${id}/submit`, {});
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal(sent.length, 1);
  const packaged = mailedFiles(sent[0]);
  // The signed container travels unchanged (byte-identical) and no unsigned one is added.
  const containers = packaged.filter((file) => file.filename.endsWith(".asice"));
  assert.equal(containers.length, 1);
  assert.match(containers[0].filename, /^kuluaruanne_ka-[0-9a-f]{8}_staff_synthetic\.asice$/);
  assert.deepEqual(containers[0].content, signedContainer);
  // The PDF mailed after submission is byte-identical to the signed one.
  const mailedPdf = packaged.find((file) => file.filename === pdfName);
  assert.deepEqual(mailedPdf.content, unsigned.file(pdfName).asNodeBuffer());
});

test("payment is recorded once by finance for an approved report, never by its author", async (t) => {
  const all = ["001", "002", "002a", "003", "004", "005", "006", "007", "008", "009", "010", "011", "012", "013", "014", "015"];
  for (const withPayments of [false, true]) {
    const { engine, database, user } = await fixture(t, withPayments ? [...all, "016"] : all);
    await engine.exec("DROP INDEX submissions_published_news_idx; ALTER TABLE submissions DROP COLUMN published_at");
    database.withSubmissionLock = async (_id, work) => work();
    const config = loadConfig({ environment: "test", appUrl: "http://localhost:3100",
      googleCallbackUrl: "http://localhost:3100/api/staff/auth/google/callback",
      allowedGoogleDomain: "example.test", allowedStaffEmails: [], adminEmails: [],
      reimbursementRecipients: [{ email: "fixture@example.test", name: "Synthetic Staff" }],
      financeNotificationEmail: "finance@example.test", storageDatabaseUrl: "postgresql://unused.invalid/test",
      sessionSecret: "synthetic-session-secret-for-test-only-1234567890", blobReadWriteToken: "",
      googleClientId: "", googleClientSecret: "", openAiApiKey: "",
      smtpHost: "", smtpUser: "", smtpPassword: "", mailFrom: "", enableDevAuth: false });
    const finance = await database.upsertUser({ googleSubject: "synthetic-finance", email: "finance@example.test", name: "Finance" });
    await database.setUserRole(finance.id, "finance");
    const login = async (who, token) => {
      await database.createSession({ tokenHash: createHash("sha256").update(token).digest("base64url"),
        userId: who.id, expiresAt: new Date(Date.now() + 3600000).toISOString(), userAgentHash: null, ipHash: null });
      return `${config.cookieName}=${token}`;
    };
    const { app } = createStaffApp({ config, database,
      privateAttachmentReader: async () => ({ buffer: Buffer.from("%PDF-1.3 synthetic") }),
      mailService: { async sendExpenseSubmitted() {} } });
    const as = async (cookie) => {
      const csrf = (await request(app).get("/api/staff/session").set("Cookie", cookie)).body.csrfToken;
      return (method, path, body) => request(app)[method](path).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(body);
    };
    const owner = await as(await login(user, `owner-${withPayments}`));
    const financeCookie = await login(finance, `finance-${withPayments}`);
    const reviewer = await as(financeCookie);
    const id = (await owner("post", "/api/staff/submissions", { type: "expense", data: {
      project: "G01 – Noorte Tunnustusgala", projectCode: "G01", email: "fixture@example.test", accountHolder: "Synthetic Staff",
      iban: "EE371010101010101010", expenseCategory: "Transport", date: "2026-11-15", location: "Narva",
      activity: "Osalesin.", purpose: "Transport.", result: "Tehtud.",
      items: [{ date: "2026-11-14", documentNumber: `PAY-${withPayments}`, vendor: "Takso", description: "Sõit", amount: 21.01 }] } })).body.item.id;
    await database.createAttachment({ submissionId: id, uploaderId: user.id, originalName: "tsekk.pdf",
      mimeType: "application/pdf", kind: "primary", size: 18, storageName: `s-${withPayments}`, sha256: "b".repeat(64) });
    const payment = { paidOn: "2026-11-20", amountEUR: 21.01, bankReference: "LHV-SYNTH-001" };
    assert.equal((await owner("post", `/api/staff/submissions/${id}/submit`, {})).status, 200);
    assert.equal((await reviewer("post", `/api/staff/submissions/${id}/payment`, payment)).status, 409, "not yet approved");
    assert.equal((await reviewer("post", `/api/staff/submissions/${id}/review`, { decision: "approve" })).status, 200);
    assert.equal((await owner("post", `/api/staff/submissions/${id}/payment`, payment)).status, 403);

    const first = await reviewer("post", `/api/staff/submissions/${id}/payment`, payment);
    if (!withPayments) {
      assert.equal(first.status, 503);
      assert.equal(first.body.error, "EXPENSE_PAYMENTS_NOT_ENABLED");
      continue;
    }
    assert.equal(first.status, 201);
    assert.deepEqual({ paidOn: first.body.payment.paidOn, amountCents: first.body.payment.amountCents },
      { paidOn: "2026-11-20", amountCents: 2101 });
    const retry = await reviewer("post", `/api/staff/submissions/${id}/payment`, payment);
    assert.deepEqual([retry.status, retry.body.replayed], [200, true]);
    const other = await reviewer("post", `/api/staff/submissions/${id}/payment`, { ...payment, bankReference: "LHV-OTHER" });
    assert.equal(other.status, 409);
    const partial = await reviewer("post", `/api/staff/submissions/${id}/payment`, { ...payment, amountEUR: 20 });
    assert.equal(partial.status, 422, "a different amount needs an explanation");

    const ownerView = (await request(app).get(`/api/staff/submissions/${id}`).set("Cookie", `${config.cookieName}=owner-${withPayments}`)).body.item;
    assert.deepEqual(ownerView.payment, { paidOn: "2026-11-20", amountCents: 2101 });
    const financeView = (await request(app).get(`/api/staff/submissions/${id}`).set("Cookie", financeCookie)).body.item;
    assert.equal(financeView.payment.bankReference, "LHV-SYNTH-001");
    assert.equal(financeView.status, "APPROVED", "payment does not rewrite the approval status");
  }
});

test("migration 018 guarantees unique KA report numbers and leaves existing records unchanged", async (t) => {
  const { engine, database, user } = await fixture(t, (await loadMigrations()).map((migration) => migration.version));
  const first = await database.createSubmission({ type: "expense", creatorId: user.id, data: {} });
  const second = await database.createSubmission({ type: "expense", creatorId: user.id, data: {} });
  assert.notEqual(first.id.slice(0, 8), second.id.slice(0, 8));
  // A different id with the same first 8 characters would produce the same KA number.
  const clash = `${first.id.slice(0, 8)}-0000-4000-8000-000000000000`;
  const insert = (id, type) => engine.query(`INSERT INTO submissions (id, type, creator_id, status, data_json, revision_no,
    created_at, updated_at) VALUES ($1, $2, $3, 'DRAFT', '{}'::jsonb, 1, NOW(), NOW())`, [id, type, user.id]);
  await assert.rejects(insert(clash, "expense"), /submissions_expense_report_number_key/);
  // Other submission types are not affected by the expense number index.
  await insert(clash, "news");
  assert.equal((await database.getSubmission(first.id)).id, first.id);
});

test("migration 018 tolerates historical duplicate KA numbers without changing them", async (t) => {
  const all = (await loadMigrations()).map((migration) => migration.version);
  const { engine, user } = await fixture(t, all.filter((version) => version !== "018"));
  for (const id of ["abcdef12-0000-4000-8000-000000000001", "abcdef12-0000-4000-8000-000000000002"]) {
    await engine.query(`INSERT INTO submissions (id, type, creator_id, status, data_json, revision_no,
      created_at, updated_at) VALUES ($1, 'expense', $2, 'SUBMITTED', '{}'::jsonb, 1, NOW(), NOW())`, [id, user.id]);
  }
  const migration = (await loadMigrations()).find((entry) => entry.version === "018");
  await engine.exec(migration.sql);
  const index = await engine.query("SELECT 1 FROM pg_indexes WHERE indexname = 'submissions_expense_report_number_key'");
  assert.equal(index.rows.length, 0, "index is skipped instead of failing the deployment");
  assert.equal((await engine.query("SELECT count(*)::int AS n FROM submissions WHERE id LIKE 'abcdef12%'")).rows[0].n, 2);
});
