import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { loadConfig } from "../src/config.js";
import {
  deploymentEnvironment,
  deploymentSafetySummary,
  githubPublishingAllowed,
  previewBlockers,
  previewMailTransport
} from "../src/deployment-safety.js";
import { createGitHubFilePublisher, createGitHubNewsPublisher } from "../src/github-news.js";
import { createMailService } from "../src/mail.js";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(appRoot, "..");

function productionOverrides(overrides = {}) {
  return {
    environment: "production",
    appUrl: "https://preview.example.test",
    googleCallbackUrl: "https://preview.example.test/api/staff/auth/google/callback",
    storageDatabaseUrl: "postgresql://example.invalid/noortetugi",
    googleClientId: "test-client-id",
    googleClientSecret: "test-client-secret",
    sessionSecret: "test-session-secret-with-sufficient-entropy",
    blobReadWriteToken: "test-blob-token",
    githubToken: "test-github-token",
    githubRepository: "example/site",
    githubBranch: "main",
    openAiApiKey: "",
    financeNotificationEmail: "finance@noortetugi.ee",
    smtpHost: "smtp.example.test",
    smtpUser: "staff@noortetugi.ee",
    smtpPassword: "test-password",
    mailFrom: "Noorte Tugi <staff@noortetugi.ee>",
    ...overrides
  };
}

test("deployment environment follows VERCEL_ENV, not NODE_ENV", () => {
  assert.equal(deploymentEnvironment("preview", true), "preview");
  assert.equal(deploymentEnvironment("production", true), "production");
  assert.equal(deploymentEnvironment(" Preview ", true), "preview");
  assert.equal(deploymentEnvironment(undefined, true), "production");
  assert.equal(deploymentEnvironment("", false), "development");
  assert.equal(loadConfig(productionOverrides({ deploymentEnvironment: "preview" })).deploymentEnvironment, "preview");
  assert.equal(loadConfig(productionOverrides()).deploymentEnvironment, "production");
});

test("Preview can never publish to main; Production must publish to main", () => {
  const previewMain = loadConfig(productionOverrides({ deploymentEnvironment: "preview" }));
  assert.equal(githubPublishingAllowed(previewMain), false);
  const previewBranch = loadConfig(productionOverrides({ deploymentEnvironment: "preview", githubBranch: "preview-content" }));
  assert.equal(githubPublishingAllowed(previewBranch), true);
  for (const branch of ["main", "MAIN", "master", "production"]) {
    assert.equal(githubPublishingAllowed({ deploymentEnvironment: "preview", githubBranch: branch }), false, branch);
  }
  assert.throws(() => loadConfig(productionOverrides({ githubBranch: "preview-content" })), /GITHUB_BRANCH must be main/);
  assert.throws(() => loadConfig(productionOverrides({ deploymentEnvironment: "preview", githubBranch: "bad branch" })),
    /valid branch name/);
  assert.equal(githubPublishingAllowed(loadConfig(productionOverrides())), true);
});

test("Preview publishers refuse main before any GitHub request", async () => {
  const config = loadConfig(productionOverrides({ deploymentEnvironment: "preview" }));
  let requests = 0;
  const fetchImpl = async () => { requests += 1; throw new Error("must not be called"); };
  const news = createGitHubNewsPublisher(config, { fetchImpl });
  const file = createGitHubFilePublisher(config, "published-site-content.json", { fetchImpl });
  for (const action of [() => news.publish({ id: "x" }), () => news.remove("x"), () => file.write("{}", "test")]) {
    await assert.rejects(action, (error) => error.code === "GITHUB_PUBLISHING_DISABLED" && error.status === 503);
  }
  assert.equal(requests, 0);
});

test("Preview mail is redirected to one internal address and never reaches the original recipients", async () => {
  const sent = [];
  const transport = { async sendMail(message) { sent.push(message); return { accepted: [message.to], messageId: "m" }; } };
  const guarded = previewMailTransport(transport, { redirect: "Preview.Test@noortetugi.ee", logger: { info() {} } });
  const result = await guarded.sendMail({
    to: "customer@example.com", cc: ["egor.stepanov@noortetugi.ee"], bcc: ["finance@noortetugi.ee"],
    subject: "Arve 1", text: "Sisu", attachments: [{ filename: "a.pdf" }]
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "preview.test@noortetugi.ee");
  assert.equal(sent[0].cc, undefined);
  assert.equal(sent[0].bcc, undefined);
  assert.equal(sent[0].subject, "[PREVIEW] Arve 1");
  assert.match(sent[0].text, /NOT sent to the original recipients/);
  assert.match(sent[0].text, /Algne To: customer@example\.com/);
  assert.match(sent[0].text, /Sisu$/);
  assert.deepEqual(result.accepted, ["customer@example.com", "egor.stepanov@noortetugi.ee", "finance@noortetugi.ee"]);
  assert.equal(result.previewRedirectedTo, "preview.test@noortetugi.ee");

  const refused = previewMailTransport({ async sendMail() { return { accepted: [] }; } }, { redirect: "preview.test@noortetugi.ee" });
  const failed = await refused.sendMail({ to: "a@noortetugi.ee" });
  assert.deepEqual(failed.accepted, []);
  assert.deepEqual(failed.rejected, ["a@noortetugi.ee"]);
});

test("Preview mail without a redirect address is suppressed entirely", async () => {
  let calls = 0;
  const guarded = previewMailTransport({ async sendMail() { calls += 1; } }, { logger: { info() {} } });
  const result = await guarded.sendMail({ to: "customer@example.com", bcc: ["finance@noortetugi.ee"] });
  assert.equal(calls, 0);
  assert.equal(result.previewSuppressed, true);
});

test("mail service in Preview: customer invoice delivery and expense notification go only to the redirect", async () => {
  const sent = [];
  const config = loadConfig(productionOverrides({ deploymentEnvironment: "preview", previewMailRedirect: "preview.test@noortetugi.ee" }));
  const service = createMailService(config, {
    createTransport: () => ({ async sendMail(message) { sent.push(message); return { accepted: [message.to] }; } })
  });
  await service.sendFinancialDocument({ recipient: "client@example.com", subject: "Hinnapakkumine", message: "x",
    number: "HP-1", pdf: Buffer.from("%PDF-1.7"), docx: Buffer.from("PK"), filename: "hp.docx",
    invoice: false, kind: "quotation", deliveryId: "d1" });
  await service.sendExpenseSubmitted({ submission: { id: "s1", creatorEmail: "member@noortetugi.ee", data: {} },
    reviewUrl: "https://preview.example.test/admin",
    attachments: [{ filename: "komplekt.zip", content: Buffer.from("PK-test"), contentType: "application/zip" }] });
  await service.sendExpenseConfirmation({ submission: { id: "s1", creatorEmail: "member@noortetugi.ee", data: {} },
    reportNumber: "KA-1", reviewUrl: "https://preview.example.test/admin" });
  assert.equal(sent.length, 3);
  for (const message of sent) {
    assert.equal(message.to, "preview.test@noortetugi.ee");
    assert.equal(message.cc, undefined);
    assert.equal(message.bcc, undefined);
    assert.match(message.subject, /^\[PREVIEW\] /);
  }
  assert.match(sent[0].text, /Algne To: client@example\.com/);
  assert.match(sent[0].text, /Algne Bcc: .*finance@noortetugi\.ee/);
});

test("Production mail is not redirected", async () => {
  const sent = [];
  const config = loadConfig(productionOverrides({ previewMailRedirect: "preview.test@noortetugi.ee" }));
  const service = createMailService(config, {
    createTransport: () => ({ async sendMail(message) { sent.push(message); return { accepted: [message.to] }; } })
  });
  await service.sendExpenseConfirmation({ submission: { id: "s1", creatorEmail: "member@noortetugi.ee", data: {} },
    reportNumber: "KA-1", reviewUrl: "https://preview.example.test/admin" });
  assert.equal(sent[0].to, "member@noortetugi.ee");
});

test("PREVIEW_MAIL_REDIRECT must be a Workspace address", () => {
  assert.throws(() => loadConfig(productionOverrides({ deploymentEnvironment: "preview", previewMailRedirect: "me@gmail.com" })),
    /PREVIEW_MAIL_REDIRECT/);
});

test("Preview disables Drive archival unless the owner allows test folders", () => {
  const drive = {
    googleDriveArchiveEnabled: "true",
    googleDriveRootFolderId: "root-folder-123456",
    googleDriveInvoiceFolderId: "invoice-folder-123456",
    googleDriveServiceAccountEmail: "archive@project.iam.gserviceaccount.com",
    googleDriveServiceAccountPrivateKey: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
    googleDriveUserFolderMap: { "member@noortetugi.ee": "member-folder-123456" }
  };
  assert.equal(loadConfig(productionOverrides(drive)).googleDriveArchiveEnabled, true);
  assert.equal(loadConfig(productionOverrides({ ...drive, deploymentEnvironment: "preview" })).googleDriveArchiveEnabled, false);
  assert.equal(loadConfig(productionOverrides({ ...drive, deploymentEnvironment: "preview", previewDriveArchiveAllowed: "true" }))
    .googleDriveArchiveEnabled, true);
});

test("Preview blockers and summary name settings, never values", () => {
  const blocked = loadConfig(productionOverrides({ deploymentEnvironment: "preview" }));
  assert.deepEqual(previewBlockers(blocked), ["PREVIEW_DATABASE_ISOLATED", "PREVIEW_BLOB_ISOLATED"]);
  assert.deepEqual(previewBlockers(loadConfig(productionOverrides({ deploymentEnvironment: "preview", previewDatabaseIsolated: "true" }))),
    ["PREVIEW_BLOB_ISOLATED"], "a separate database alone is not enough while files could reach the production store");
  assert.deepEqual(previewBlockers(loadConfig(productionOverrides({ deploymentEnvironment: "preview",
    previewDatabaseIsolated: "true", previewBlobIsolated: "true" }))), []);
  assert.deepEqual(previewBlockers(loadConfig(productionOverrides())), []);
  const summary = deploymentSafetySummary(blocked);
  assert.deepEqual(summary, { environment: "preview", databaseIsolated: false, blobIsolated: false, mail: "suppressed",
    githubPublishing: "disabled", driveArchive: "disabled", aiReceiptExtraction: "disabled" });
  assert.doesNotMatch(JSON.stringify(summary), /test-|postgresql|password/);
});

async function invokeVercelEntry(env) {
  const script = `
    const mod = await import(${JSON.stringify(pathToFileURL(resolve(appRoot, "src/vercel.js")).href)});
    const response = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; },
      end(body) { console.log(JSON.stringify({ status: this.statusCode, body: JSON.parse(body) })); } };
    mod.default({ method: "GET", url: "/api/staff/session", headers: {} }, response);
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {
    cwd: appRoot,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", ...env }
  });
  return JSON.parse(stdout.trim().split("\n").at(-1));
}

const fullEnvironment = {
  APP_URL: "https://preview.example.test",
  GOOGLE_CALLBACK_URL: "https://preview.example.test/api/staff/auth/google/callback",
  STORAGE_DATABASE_URL: "postgresql://example.invalid/noortetugi",
  GOOGLE_CLIENT_ID: "id",
  GOOGLE_CLIENT_SECRET: "secret",
  SESSION_SECRET: "x".repeat(48),
  BLOB_READ_WRITE_TOKEN: "blob",
  GITHUB_TOKEN: "token",
  GITHUB_REPOSITORY: "example/site",
  FINANCE_NOTIFICATION_EMAIL: "finance@noortetugi.ee",
  STAFF_SMTP_HOST: "smtp.example.test",
  STAFF_SMTP_USER: "staff@noortetugi.ee",
  STAFF_SMTP_PASSWORD: "password",
  STAFF_MAIL_FROM: "staff@noortetugi.ee"
};

test("Vercel entry: a Preview without an isolated database answers 503 and never opens the database", async () => {
  const result = await invokeVercelEntry({ ...fullEnvironment, VERCEL_ENV: "preview" });
  assert.equal(result.status, 503);
  assert.deepEqual(result.body, { error: "PREVIEW_NOT_ISOLATED", reason: "isolation",
    missing: ["PREVIEW_DATABASE_ISOLATED", "PREVIEW_BLOB_ISOLATED"] });
  const databaseOnly = await invokeVercelEntry({ ...fullEnvironment, VERCEL_ENV: "preview", PREVIEW_DATABASE_ISOLATED: "true" });
  assert.equal(databaseOnly.status, 503, "a separate database alone does not open the Preview");
  assert.deepEqual(databaseOnly.body.missing, ["PREVIEW_BLOB_ISOLATED"]);
});

test("Vercel entry: a Preview with incomplete variables stays inert; Production still fails loudly", async () => {
  const result = await invokeVercelEntry({ VERCEL_ENV: "preview" });
  assert.equal(result.status, 503);
  assert.equal(result.body.reason, "configuration");
  await assert.rejects(invokeVercelEntry({ VERCEL_ENV: "production" }));
});

test("Preview build migrates only an owner-confirmed isolated database on explicit request", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "noortetugi-preview-migrate-"));
  try {
    await mkdir(resolve(root, "tools"));
    await mkdir(resolve(root, "assets"));
    await mkdir(resolve(root, "staff-app/public"), { recursive: true });
    await mkdir(resolve(root, "staff-app/scripts"), { recursive: true });
    await writeFile(resolve(root, "tools/build-vercel.mjs"), await readFile(resolve(repositoryRoot, "tools/build-vercel.mjs")));
    await writeFile(resolve(root, "tools/optimize-images.mjs"), "export async function optimizeImages() {}");
    await writeFile(resolve(root, "index.html"), "<h1>Public</h1>");
    await writeFile(resolve(root, "staff-app/scripts/db-migrate.mjs"),
      'import { writeFileSync } from "node:fs"; writeFileSync("migrated.marker", "yes");');
    await writeFile(resolve(root, "staff-app/scripts/db-check.mjs"), "");
    const build = (env) => promisify(execFile)(process.execPath, [resolve(root, "tools/build-vercel.mjs")],
      { cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
    const migrated = () => access(resolve(root, "migrated.marker")).then(() => true, () => false);

    await build({ VERCEL_ENV: "preview" });
    assert.equal(await migrated(), false);
    await build({ VERCEL_ENV: "preview", PREVIEW_RUN_MIGRATIONS: "true" });
    assert.equal(await migrated(), false, "not without the isolation confirmation");
    await build({ VERCEL_ENV: "preview", PREVIEW_DATABASE_ISOLATED: "true" });
    assert.equal(await migrated(), false, "not without an explicit request");
    await build({ VERCEL_ENV: "preview", PREVIEW_DATABASE_ISOLATED: "true", PREVIEW_RUN_MIGRATIONS: "true" });
    assert.equal(await migrated(), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
