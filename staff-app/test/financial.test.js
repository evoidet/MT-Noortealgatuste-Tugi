import PizZip from "pizzip";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import request from "supertest";
import express from "express";
import { loadMigrations } from "../scripts/db-migrate.mjs";
import { openDatabase } from "../src/database.js";
import { financialRoutes } from "../src/financial-routes.js";
import { organization, financialIssuer } from "../src/organization.js";
import { money, totals } from "../public/financial-values.js";
import { validateFinancialData } from "../src/financial-validation.js";
import { invoicePaymentReference } from "../src/financial-numbering.js";
import { createMailService } from "../src/mail.js";
import { policyHasEmail, currentEmail } from "../src/staff-identities.js";
const issuer = {
  ...organization,
  vatRegistered: false,
  vatRate: 0,
  vatNumber: "",
};
const data = {
  date: "2026-10-16",
  dueDate: "2026-10-30",
  customer: "Testklient ÕÄÖÜ",
  address: "Testi 1, Tallinn",
  reference: "Leping 2026-10",
  referenceNumber: "1234561",
  items: [
    {
      description: "Sünteetiline testteenus",
      quantity: "2",
      unit: "tund",
      unitPrice: "123,45",
    },
  ],
  terms: { payment: "14 päeva" },
};

test("decimal money rounds per line, validates dates, rejects unsafe values and recomputes supplied totals", () => {
  assert.match(money(150000), /^1\s500,00\s€$/u);
  assert.deepEqual(
    totals(
      [
        { quantity: "0.5", unitPrice: "0.01" },
        { quantity: "3", unitPrice: "0.10" },
      ],
      24,
    ),
    { lines: [1, 30], subtotal: 31, vat: 7, total: 38 },
  );
  for (const invalid of [-1, NaN, true, {}, "1e3", "0.001"])
    assert.throws(() => totals([{ quantity: 1, unitPrice: invalid }]));
  assert.throws(() =>
    validateFinancialData({ ...data, date: "2026-02-30" }, issuer, true),
  );
  assert.throws(() =>
    validateFinancialData({ ...data, customer: "" }, issuer, true),
  );
  assert.equal(
    validateFinancialData({ ...data, totals: { total: 1 } }, issuer, true)
      .totals.total,
    24690,
  );
  assert.equal(
    currentEmail("EgorStepanov@noortetugi.ee"),
    "egorstepanov@noortetugi.ee",
  );
  assert.equal(
    policyHasEmail(
      new Set(["egor@noortetugi.ee"]),
      "egor.stepanov@noortetugi.ee",
    ),
    true,
  );
  assert.equal(
    policyHasEmail(
      new Set(["mihhail@noortetugi.ee"]),
      "mihhail.komarov@noortetugi.ee",
    ),
    false,
  );
});

test("unfinished draft prices remain blank and cannot be finalized", () => {
  const incomplete = { ...data, items: [{ description: "", quantity: "1", unit: "teenus", unitPrice: "" }] };
  const draft = validateFinancialData(incomplete, issuer);
  assert.equal(draft.items[0].unitPrice, "");
  assert.deepEqual(draft.totals.lines, [null]);
  assert.throws(() => validateFinancialData(draft, issuer, true));
  assert.throws(() => validateFinancialData({ ...incomplete, items: [{ ...incomplete.items[0], quantity: "-2" }] }, issuer));
  assert.throws(() => validateFinancialData({ ...incomplete, items: [{ ...incomplete.items[0], quantity: "", unitPrice: "bad" }] }, issuer));
});

test("blank optional service dates save without copying the invoice issue date", () => {
  const draft = validateFinancialData({ ...data, supplyDate: "" }, issuer);
  assert.equal(draft.supplyDate, undefined);
  assert.equal(draft.date, data.date);
  assert.equal(validateFinancialData({ ...data, supplyDate: "2026-10-15" }, issuer).supplyDate, "2026-10-15");
  assert.throws(() => validateFinancialData({ ...data, supplyDate: "2026-02-30" }, issuer));
});

test("issuer overrides are optional, validated, and leave undisclosed defaults in place", () => {
  const env = { FINANCE_VAT_REGISTERED: "false" };
  assert.deepEqual(financialIssuer(env), issuer);
  const details = { address: "Testi 1, Tallinn", phone: "" };
  assert.deepEqual(financialIssuer({ ...env, FINANCE_ISSUER_DETAILS: JSON.stringify(details) }), { ...issuer, ...details });
  assert.equal(financialIssuer({ ...env, FINANCE_ISSUER_DETAILS: '{"iban":"invalid"}' }), null);
});

test("financial lifecycle is private, numbered, durable, immutable and sends only through a mocked SMTP transport", async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const migrations = await loadMigrations();
  for (const m of migrations) await engine.exec(m.sql);
  let tail = Promise.resolve();
  const pool = {
    query: (s, p) => engine.query(s, p),
    end: async () => {},
    async connect() {
      const before = tail;
      let unlock;
      tail = new Promise((r) => (unlock = r));
      await before;
      return { query: pool.query, release: () => unlock() };
    },
  };
  const db = openDatabase(null, { pool });
  const egor = await db.upsertUser({
    googleSubject: "egor-subject",
    email: "egor.stepanov@noortetugi.ee",
    name: "Egor",
    role: "member",
  });
  const mihhail = await db.upsertUser({
    googleSubject: "komarov-subject",
    email: "mihhail.komarov@noortetugi.ee",
    name: "Mihhail",
    role: "member",
  });
  const other = await db.upsertUser({
    googleSubject: "other-subject",
    email: "mihhail.semiyanov@noortetugi.ee",
    name: "Other Mihhail",
    role: "admin",
  });
  await db.grantVerifiedFinancialAccess(egor);
  await db.grantVerifiedFinancialAccess(mihhail);
  await db.grantVerifiedFinancialAccess(other);
  assert.equal(await db.hasFinancialAccess(other.id), false);
  const changed = await db.upsertUser({
    googleSubject: "egor-subject",
    email: "future.egor@noortetugi.ee",
    name: "Egor",
    role: "member",
  });
  assert.equal(changed.id, egor.id);
  assert.equal(await db.hasFinancialAccess(changed.id), true);
  let sent = [];
  let smtpFailure = false;
  let smtpGate = null;
  let smtpReject = false;
  const mail = createMailService(
    {
      smtpHost: "smtp.invalid",
      mailFrom: "test@example.test",
      financeNotificationEmail: egor.email,
    },
    {
      transport: {
        async sendMail(message) {
          sent.push(message);
          if (smtpGate) await smtpGate;
          if (smtpFailure) throw new Error("test");
          if (smtpReject) return { accepted: [] };
          return { accepted: [message.to, "egor.stepanov@noortetugi.ee"] };
        },
      },
    },
  );
  const app = express();
  const pendingNotifications = [];
  let configuredIssuer = issuer;
  app.use(express.json());
  const auth = {
    requireSession(req, res, next) {
      req.user = [egor, mihhail, other].find(
        (u) => u.id === req.get("x-test-user"),
      );
      if (!req.user) return res.sendStatus(401);
      next();
    },
    verifyCsrf(req, res, next) {
      if (req.get("x-test-csrf") !== "yes") return res.sendStatus(403);
      next();
    },
  };
  app.use(
    "/financial",
    financialRoutes({
      database: db,
      auth,
      mailService: mail,
      issuer: () => configuredIssuer,
      limiter: (_r, _s, n) => n(),
      background: promise => pendingNotifications.push(promise),
      logger: { error() {} },
    }),
  );
  const authorized = (method, path, user = egor) =>
    request(app)
      [method]("/financial" + path)
      .set("x-test-user", user.id)
      .set("x-test-csrf", "yes");
  await request(app).get("/financial").expect(401);
  await authorized("get", "", other).expect(403);
  await request(app)
    .post("/financial")
    .set("x-test-user", egor.id)
    .send({})
    .expect(403);
  const preview = await authorized("post", "/preview").send({ kind: "invoice", data }).expect(200);
  assert.equal(preview.body.pageCount, 1);
  assert.equal(Buffer.from(preview.body.pdfBase64, "base64").subarray(0, 5).toString(), "%PDF-");
  assert.equal((await pool.query("SELECT is_called FROM financial_invoice_number")).rows[0].is_called, false);
  assert.equal((await authorized("get", "").expect(200)).body.documents.length, 0);
  assert.equal(sent.length, 0);

  const longData = { ...data, items: Array.from({ length: 40 }, () => ({
    ...data.items[0], description: "Pikk teenuse kirjeldus ".repeat(25),
  })) };
  const longPreview = await authorized("post", "/preview").send({ kind: "quotation", data: longData }).expect(200);
  assert.ok(longPreview.body.warning);
  assert.equal(longPreview.body.expectedPages, 1);
  const longDraft = (await authorized("post", "").send({ id: randomUUID(), kind: "quotation", data: longData }).expect(201)).body.document;
  await authorized("post", `/${longDraft.id}/finalize`).send({ version: longDraft.version }).expect(422);
  assert.equal((await db.getFinancialDocument(longDraft.id)).number, null);
  assert.equal((await pool.query("SELECT is_called FROM financial_quotation_number")).rows[0].is_called, false);

  const defaults = (await authorized("get", "/settings").expect(200)).body;
  assert.equal(defaults.defaults.quotation.format, "simple");
  assert.equal(defaults.settingsVersion, 0);
  assert.equal(defaults.canManageSettings, false);
  await authorized("put", "/settings").send({}).expect(403);
  const incompleteId = randomUUID();
  const incomplete = await authorized("post", "", mihhail).send({
    id: incompleteId, kind: "quotation",
    data: { ...data, items: [{ description: "", quantity: "1", unit: "teenus", unitPrice: "" }] }
  }).expect(201);
  assert.equal((await authorized("get", "?kind=quotation", mihhail)).body.documents.length, 2);
  assert.equal((await authorized("get", "?kind=invoice", mihhail)).body.documents.length, 0);
  await authorized("get", "?kind=unknown").expect(422);
  await authorized("get", "?kind=invoice", other).expect(403);
  await authorized("post", `/${incompleteId}/finalize`, mihhail).send({ version: incomplete.body.document.version }).expect(422);
  assert.equal((await db.getFinancialDocument(incompleteId)).data.items[0].unitPrice, "");
  const ids = [randomUUID(), randomUUID()];
  const docs = await Promise.all(
    ids.map((id) =>
      authorized("post", "").send({ id, kind: "invoice", data }).expect(201),
    ),
  );
  assert.ok(docs.every(response => response.body.document.number === null));
  // SECURITY: the official number is allocated only by the server; a client
  // cannot set it on create or update (top level or inside data).
  const forgedId = randomUUID();
  const forged = await authorized("post", "").send({ id: forgedId, kind: "invoice", number: "NT-AR-2026-999999",
    data: { ...data, number: "NT-AR-2026-999999" } }).expect(201);
  assert.equal(forged.body.document.number, null);
  assert.equal(forged.body.document.data.number, undefined);
  const forgedPatch = await authorized("patch", `/${forgedId}`).send({ version: forged.body.document.version,
    number: "NT-AR-2026-999998", data: { ...data, number: "NT-AR-2026-999998" } }).expect(200);
  assert.equal(forgedPatch.body.document.number, null);
  assert.equal((await db.getFinancialDocument(forgedId)).number, null);
  const id = ids[0];
  let doc = docs[0].body.document;
  await authorized("post", "").send({ id, kind: "quotation", data }).expect(409);
  await authorized("post", "").send({ id, kind: "invoice", data: { ...data, customer: "Different" } }).expect(409);
  assert.equal(
    (
      await authorized("post", "")
        .send({ id, kind: "invoice", data })
        .expect(201)
    ).body.document.number,
    doc.number,
  );
  await authorized("post", "", mihhail)
    .send({ id, kind: "invoice", data })
    .expect(409);
  await authorized("get", `/${id}`, other).expect(403);
  await authorized("get", `/${id}/pdf`, other).expect(403);
  await authorized("patch", `/${id}`, mihhail)
    .send({ version: doc.version, data: { ...data, project: "Muudetud", projectNumber: "04" } })
    .expect(200);
  await authorized("patch", `/${id}`)
    .send({ version: doc.version, data })
    .expect(409);
  doc = (await authorized("get", `/${id}`)).body.document;
  configuredIssuer = { ...issuer, address: 'Uus müüja aadress', vatRegistered: true, vatRate: 24, vatNumber: "EE123456789" };
  const issued = await authorized("post", `/${id}/finalize`)
    .send({ version: doc.version })
    .expect(200);
  assert.deepEqual(issued.body.document.issuer, issuer);
  assert.deepEqual(issued.body.document.data.totals, doc.data.totals);
  const finalNumber = issued.body.document.number;
  assert.equal(finalNumber, "NT-AR-2026-000001");
  const finalReference = invoicePaymentReference({ number: finalNumber, date: data.date, projectNumber: "04" });
  assert.equal(issued.body.document.data.referenceNumber, finalReference);
  configuredIssuer = issuer;
  const download = await authorized("get", `/${id}/docx`).buffer(true).parse((res, cb) => {
    const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
  }).expect(200);
  const docx = download.body;
  assert.equal(docx.subarray(0, 2).toString(), "PK");
  assert.match(download.headers['content-disposition'], /Arve_.*\.docx/);
  const xml = new PizZip(docx).file('word/document.xml').asText();
  assert.match(xml, /Testklient \u00d5\u00c4\u00d6\u00dc/);
  assert.match(xml, /Leping 2026-10/);
  assert.match(xml, new RegExp(finalReference));
  const pdfDownload = await authorized("get", `/${id}/pdf?download=1`).expect(200);
  await Promise.all(pendingNotifications.splice(0));
  assert.equal(pdfDownload.body.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdfDownload.body.toString('latin1'), /%%EOF/);
  await authorized("patch", `/${id}`)
    .send({ version: doc.version + 1, data })
    .expect(409);
  const message = {
    recipient: "egor.stepanov@noortetugi.ee",
    subject: "Test",
    message: "Sünteetiline test",
    confirmed: true,
  };
  await authorized("post", `/${id}/send`)
    .send({ ...message, confirmed: false })
    .expect(422);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "egor.stepanov@noortetugi.ee");
  assert.equal(sent[0].cc, undefined);
  assert.deepEqual(sent[0].attachments[0].content, pdfDownload.body);
  assert.equal(sent[0].attachments[0].contentType, 'application/pdf');
  assert.deepEqual(sent[0].attachments.map(file => file.filename), [`${finalNumber}.pdf`, `${finalNumber}.docx`]);
  assert.deepEqual(sent[0].attachments[1].content, docx);
  assert.match(sent[0].subject, /Kinnitatud arve/);
  assert.match(sent[0].text, /Kinnitaja: Egor/);
  await authorized("post", `/${id}/send`, mihhail).send(message).expect(409);
  const replay = await authorized("post", `/${id}/finalize`).send({version: doc.version}).expect(200);
  assert.equal(replay.body.document.number, finalNumber);
  assert.equal(replay.body.document.data.referenceNumber, finalReference);
  assert.equal(sent.length, 1);
  const stored = (await authorized("get", `/${id}`)).body;
  assert.equal(stored.document.status, "READY");
  assert.equal(stored.document.confirmation_delivery_status, "SENT");
  assert.ok(stored.history.some(h => h.action === "CONFIRMATION_SENT"));
  assert.ok(Buffer.from((await db.getFinancialDocument(id,true)).docx).equals(docx));
  const correction = await authorized("post", "")
    .send({ id: randomUUID(), kind: "invoice", data, correctionOf: id })
    .expect(201);
  assert.equal(correction.body.document.correction_of, id);
  await authorized("post", "").send({ id: randomUUID(), kind: "quotation", data, correctionOf: id }).expect(409);
  assert.equal(
    (await authorized("get", "?status=READY&search=Testklient")).body.documents
      .length,
    1,
  );
  const second = docs[1].body.document;
  smtpFailure = true;
  const failed = await authorized("post", `/${second.id}/finalize`, mihhail)
    .send({ version: second.version }).expect(200);
  assert.match(failed.body.warning, /kinnitatud/);
  assert.notEqual(failed.body.document.number, finalNumber);
  assert.equal((await db.getFinancialDocument(second.id)).status, "READY");
  assert.equal((await db.getFinancialDocument(second.id)).confirmation_delivery_status, "UNCERTAIN");
  await authorized("get", `/${second.id}/docx`).expect(200);
  await Promise.all(pendingNotifications.splice(0));
  await authorized("post", `/${second.id}/send`).send(message).expect(409);
  assert.equal(sent.length, 2);
  smtpFailure = false;
  for (const user of [egor, mihhail]) {
    const quote = (await authorized("post", "", user).send({id: randomUUID(), kind: "quotation", data}).expect(201)).body.document;
    const before = sent.length;
    const results = await Promise.all([1,2].map(() => authorized("post", `/${quote.id}/finalize`, user).send({version: quote.version})));
    assert.deepEqual(results.map(r => r.status).sort(), [200,200]);
    assert.equal(results[0].body.document.number, results[1].body.document.number);
    assert.match(results[0].body.document.number, /^NT-HP-2026-\d{6}$/);
    assert.equal(sent.length, before + 1);
    assert.match(sent.at(-1).attachments[0].filename, /^Hinnapakkumine_/);
    assert.equal(sent.at(-1).attachments[1].contentType, "application/pdf");
    assert.equal(results[0].body.document.has_pdf, true);
    const quotePdf = await authorized("get", `/${quote.id}/pdf?download=1`, user).expect(200);
    assert.deepEqual(quotePdf.body, sent.at(-1).attachments[1].content);
    assert.match(sent.at(-1).subject, /Kinnitatud hinnapakkumine/);
    assert.match(sent.at(-1).text, new RegExp(`Kinnitaja: ${user.name}`));
    await authorized("post", `/${quote.id}/finalize`, other).send({version: 1}).expect(403);
    await authorized("get", `/${quote.id}/docx`, other).expect(403);
  }
  // Legacy bytes are preserved and still downloadable; Word export is additive.
  const legacy = await db.createFinancialDocument({id: randomUUID(), kind:'invoice',data:validateFinancialData(data,issuer,true),issuer,actor:egor.id});
  const legacyPdf = Buffer.from('%PDF-legacy-fixture\n%%EOF\n');
  await db.finalizeFinancialDocument({id:legacy.id,version:legacy.version,pdf:legacyPdf,actor:egor.id});
  assert.deepEqual((await authorized('get', `/${legacy.id}/pdf`)).body,legacyPdf);
  await authorized('get', `/${legacy.id}/docx`).expect(200);
  await Promise.all(pendingNotifications.splice(0));
  assert.ok(Buffer.from((await db.getFinancialDocument(legacy.id,true)).pdf).equals(legacyPdf));

  // Customer delivery uses the two stored files in a single message.
  const beforeCustomerSend = sent.length;
  await authorized('post', `/${id}/send`).send({ ...message, recipient: 'customer@example.test' }).expect(200);
  assert.equal(sent.length, beforeCustomerSend + 1);
  assert.deepEqual(sent.at(-1).attachments.map(file => file.content), [pdfDownload.body, docx]);
  await authorized('post', `/${id}/send`).send({ ...message, recipient: 'customer@example.test' }).expect(409);
  assert.equal(sent.length, beforeCustomerSend + 1);

  // SMTP acceptance followed by a database failure must not undo confirmation or permit resend.
  const pending = (await authorized('post', '').send({id:randomUUID(),kind:'invoice',data}).expect(201)).body.document;
  const originalFinish = db.finishFinancialConfirmation;
  db.finishFinancialConfirmation = async () => { throw new Error('simulated status write failure'); };
  const beforePending = sent.length;
  const pendingResult = await authorized('post', `/${pending.id}/finalize`).send({version:pending.version}).expect(200);
  db.finishFinancialConfirmation = originalFinish;
  assert.match(pendingResult.body.warning, /staatuse salvestamine/);
  assert.equal((await db.getFinancialDocument(pending.id)).status, 'READY');
  assert.equal((await db.getFinancialDocument(pending.id)).confirmation_delivery_status, 'SENDING');
  await authorized('post', `/${pending.id}/finalize`).send({version:pending.version}).expect(200);
  assert.equal(sent.length, beforePending + 1);

  // Explicit authorization, rather than identity, controls automatic copies.
  await pool.query('INSERT INTO financial_access(user_id) VALUES($1)', [other.id]);
  const settingsInput = {
    version: 0,
    defaults: { invoice: { terms: { payment: "14 päeva" } }, quotation: {} },
    referencePolicy: { projectless: "configured-project", projectCode: "08" },
    categories: [{ id: "veeb", name: "Veebiteenus", quotation: { format: "detailed", sections: ["timeline"], description: "Veebilehe loomine" } }],
  };
  const savedSettings = (await authorized("put", "/settings", other).send(settingsInput).expect(200)).body;
  assert.equal(savedSettings.settingsVersion, 1);
  assert.equal(savedSettings.defaults.invoice.terms.payment, "14 päeva");
  assert.equal(savedSettings.categories[0].invoice, undefined);
  assert.equal((await authorized("get", "/settings").expect(200)).body.categories[0].quotation.format, "detailed");
  assert.equal((await authorized("get", "/settings", other).expect(200)).body.canManageSettings, true);
  await authorized("put", "/settings", other).send(settingsInput).expect(409);
  await authorized("put", "/settings", other).send({ ...settingsInput, version: 1, referencePolicy: { projectless: "configured-project" } }).expect(422);
  for (const user of [egor, mihhail, other]) {
    let invoice = (await authorized('post', '', user).send({ id: randomUUID(), kind: 'invoice', data }).expect(201)).body.document;
    let before = sent.length;
    invoice = (await authorized('post', `/${invoice.id}/finalize`, user).send({ version: invoice.version }).expect(200)).body.document;
    assert.ok(invoice.data.referenceNumber.startsWith("202608"));
    assert.equal(sent.length, before + 1);
    assert.equal(sent.at(-1).to, 'egor.stepanov@noortetugi.ee');
    const attachment = Buffer.from(sent.at(-1).attachments[0].content);
    assert.equal(attachment.subarray(0, 5).toString(), '%PDF-');
    assert.match(sent.at(-1).subject, new RegExp(invoice.number));
    const immediate = await authorized('get', `/${invoice.id}/pdf?download=1`, user).expect(200);
    await Promise.all(pendingNotifications.splice(0));
    assert.deepEqual(immediate.body, attachment);
    assert.equal(sent.length, before + 1);

    // A later deliberate download sends once; concurrent clicks and other users share its claim.
    await pool.query("UPDATE financial_deliveries SET created_at=NOW()-INTERVAL '2 minutes' WHERE document_id=$1", [invoice.id]);
    before = sent.length;
    const downloads = await Promise.all([user, mihhail, other].map(actor => authorized('get', `/${invoice.id}/pdf?download=1`, actor).expect(200)));
    await Promise.all(pendingNotifications.splice(0));
    assert.equal(sent.length, before + 1);
    for (const result of downloads) assert.deepEqual(result.body, sent.at(-1).attachments[0].content);
    assert.equal(sent.at(-1).attachments[1].filename, `${invoice.number}.docx`);
    // Inline previews and HEAD requests must not send emails.
    await authorized('get', `/${invoice.id}/pdf`, user).expect(200);
    await authorized('head', `/${invoice.id}/pdf?download=1`, user).expect(200);
    assert.equal(sent.length, before + 1);
  }

  for (const failure of ['throw', 'unaccepted', 'slow']) {
    const invoice = (await authorized('post', '', mihhail).send({ id: randomUUID(), kind: 'invoice', data }).expect(201)).body.document;
    const pendingBeforeDraft = pendingNotifications.length;
    await authorized('get', `/${invoice.id}/pdf?download=1`, mihhail).expect(200);
    assert.equal(pendingNotifications.length, pendingBeforeDraft);
    await authorized('post', `/${invoice.id}/finalize`, mihhail).send({ version: invoice.version }).expect(200);
    await pool.query("UPDATE financial_deliveries SET created_at=NOW()-INTERVAL '2 minutes' WHERE document_id=$1", [invoice.id]);
    smtpFailure = failure === 'throw';
    smtpReject = failure === 'unaccepted';
    let release;
    if (failure === 'slow') smtpGate = new Promise(resolve => { release = resolve; });
    const before = sent.length;
    // The response completes even while SMTP is still waiting on the gate.
    const result = await authorized('get', `/${invoice.id}/pdf?download=1`, mihhail).expect(200);
    assert.equal(result.body.subarray(0, 5).toString(), '%PDF-');
    release?.();
    await Promise.all(pendingNotifications.splice(0));
    smtpGate = null;
    smtpFailure = smtpReject = false;
    assert.equal(sent.length, before + 1);
    assert.equal((await pool.query("SELECT status FROM financial_deliveries WHERE document_id=$1 AND purpose='download'", [invoice.id])).rows[0].status,
      failure === 'slow' ? 'SENT' : 'UNCERTAIN');
    await authorized('get', `/${invoice.id}/pdf?download=1`, other).expect(200);
    await Promise.all(pendingNotifications.splice(0));
    assert.equal(sent.length, before + 1);
  }

  // Old drafts get missing fields while keeping their own address, buyer, dates, prices and identifiers.
  const historical = { ...issuer, address: 'Varasem müüja aadress', phone: 'Varasem telefon' };
  delete historical.mobile;
  delete historical.website;
  const draft = await db.createFinancialDocument({ id: randomUUID(), kind: 'invoice',
    data: validateFinancialData({ ...data, email: 'buyer@example.test', phone: '+372 5550 0000', contact: 'Testkontakt' }, historical),
    issuer: historical, actor: egor.id,
  });
  draft.number = "NT-AR-2026-009000";
  await pool.query("UPDATE financial_documents SET number=$2 WHERE id=$1", [draft.id, draft.number]);
  configuredIssuer = { ...issuer, address: 'Uus müüja aadress', mobile: '+372 5555 0000' };
  const opened = (await authorized('get', `/${draft.id}`).expect(200)).body.document;
  const completedIssuer = { ...historical, mobile: configuredIssuer.mobile, website: configuredIssuer.website };
  assert.deepEqual(opened.issuer, completedIssuer);
  assert.deepEqual(opened.data, draft.data);
  assert.deepEqual((await db.getFinancialDocument(draft.id)).issuer, historical);

  // Downloading an enriched draft and then confirming it shares one copy.

  const beforeDraft = sent.length;
  await authorized('get', `/${draft.id}/pdf?download=1`).expect(200);
  await Promise.all(pendingNotifications.splice(0));
  await authorized('post', `/${draft.id}/finalize`).send({ version: draft.version }).expect(200);
  await authorized('get', `/${draft.id}/pdf?download=1`).expect(200);
  await Promise.all(pendingNotifications.splice(0));
  assert.equal(sent.length, beforeDraft + 1);
  const archived = await db.getFinancialDocument(draft.id, true);
  assert.deepEqual(archived.issuer, completedIssuer);
  assert.equal(archived.number, draft.number);
  assert.deepEqual(archived.data, draft.data);
  for (const kind of ['invoice', 'quotation']) {
    const newDoc = (await authorized('post', '').send({ id: randomUUID(), kind, data,
      issuer: { name: 'Client-supplied seller' },
    }).expect(201)).body.document;
    assert.deepEqual(newDoc.issuer, configuredIssuer);
    assert.equal(newDoc.data.customer, data.customer);
    const changedData = { ...newDoc.data, customer: 'Uus klient', contact: 'Teine kontakt' };
    configuredIssuer = { ...configuredIssuer, name: 'Hiljem muudetud müüja' };
    const edited = (await authorized('patch', `/${newDoc.id}`).send({ version: newDoc.version,
      data: changedData, issuer: configuredIssuer,
    }).expect(200)).body.document;
    assert.deepEqual(edited.issuer, newDoc.issuer);
    assert.deepEqual(edited.data, changedData);
    assert.equal(edited.number, newDoc.number);
  }
  const stillArchived = await db.getFinancialDocument(draft.id, true);
  assert.deepEqual(stillArchived.issuer, archived.issuer);
  assert.deepEqual(stillArchived.pdf, archived.pdf);
  assert.deepEqual(stillArchived.docx, archived.docx);

});

test("migration renames verified identities without creating users or merging conflicts", async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const migrations = await loadMigrations();
  for (const m of migrations.filter((m) => m.version < "011"))
    await engine.exec(m.sql);
  await engine.query(`INSERT INTO users(id,email,name,role,created_at,updated_at,google_subject) VALUES
    ('old','egor@noortetugi.ee','Egor','admin',NOW(),NOW(),'stable'),
    ('sem','mihhail@noortetugi.ee','Mihhail Semiyanov','member',NOW(),NOW(),'sem-sub'),
    ('conflict','mihhail.semiyanov@noortetugi.ee','Conflicting record','member',NOW(),NOW(),'other-sub')`);
  await engine.exec(migrations.find((m) => m.version === "011").sql);
  const old = (await engine.query("SELECT * FROM users WHERE id='old'"))
    .rows[0];
  assert.equal(old.email, "egor.stepanov@noortetugi.ee");
  assert.equal(old.google_subject, "stable");
  assert.equal(old.role, "admin");
  assert.equal(
    (await engine.query("SELECT email FROM users WHERE id='sem'")).rows[0]
      .email,
    "mihhail@noortetugi.ee",
  );
  assert.equal(
    (await engine.query("SELECT * FROM financial_access")).rows.length,
    1,
  );
});
