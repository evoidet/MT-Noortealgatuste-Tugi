import { Router } from "express";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { createInvoiceNotifier, invoiceSnapshotKey as snapshotKey } from './invoice-notifications.js';
import { waitUntil } from '@vercel/functions';
import { assertInvoiceAttachments } from './mail.js';
import { acceptedByAll, financeRecipientPolicy } from './finance-recipients.js';
import { safeOperationalError } from './safe-errors.js';
import { generateFinancialDocx, financialFilename, financialFileStem, DOCX_MIME } from './financial-docx.js';
import { money } from '../public/financial-values.js';
import { z } from "zod";
import { completeDraftIssuer, financialIssuer } from "./organization.js";
import { financialSettings, financialSettingsInput } from "./financial-settings.js";
import { invoicePaymentReference } from "./financial-numbering.js";
import { FinancialPaginationError, generateFinancialArtifacts, generateFinancialPdf } from "./financial-pdf.js";
import {
  financialKind,
  validateFinancialData,
  deliverySchema,
} from "./financial-validation.js";
const uuid = z.string().uuid();
const draftVersion = z.number().int().positive();
const missingIssuer = () => Object.assign(new Error("Käibemaksu staatus vajab administraatori kinnitust."), { status: 503 });
const changedDocument = () => Object.assign(new Error("Dokument on muutunud. Laadige see uuesti."), { status: 409 });

export function financialRoutes({
  database,
  auth,
  mailService,
  recipients: recipientPolicy = undefined,
  limiter,
  issuer = financialIssuer,
  background = waitUntil,
  logger = console,
}) {
  const router = Router();
  const financeEmail = mailService.financeEmail;
  // Central recipient policy (finance mailbox + configured copies per kind).
  const recipients = recipientPolicy ?? mailService.recipients ?? financeRecipientPolicy({ financeNotificationEmail: financeEmail });
  // Authentication and CSRF reuse the existing middleware, authorization is checked for EVERY route.
  router.use(auth.requireSession, async (req, res, next) => {
    try {
      if (!(await database.hasFinancialAccess(req.user.id)))
        return res.status(403).json({ error: "FORBIDDEN" });
      next();
    } catch (error) {
      next(error);
    }
  });
  router.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (!["GET", "HEAD"].includes(req.method))
      return limiter(req, res, () => auth.verifyCsrf(req, res, next));
    next();
  });
  const route = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof z.ZodError)
        return res
          .status(422)
          .json({ error: "Kontrollige sisestatud andmeid." });
      if (error instanceof FinancialPaginationError)
        return res.status(422).json({ error: error.message, pageCount: error.pageCount, expectedPages: error.expectedPageCount });
      if ([409, 422, 503].includes(error.status))
        return res.status(error.status).json({ error: error.message });
      next(error);
    }
  };
  async function get(id) {
    const doc = await database.getFinancialDocument(uuid.parse(id));
    if (!doc)
      throw Object.assign(new Error("Dokumenti ei leitud."), { status: 422 });
    return doc.status === 'DRAFT' ? { ...doc, issuer: completeDraftIssuer(doc.issuer, issuer()) } : doc;
  }
  async function settings() {
    return financialSettings(await database.getFinancialSettings());
  }
  async function correctionNumber(doc) {
    return doc.correction_of ? (await get(doc.correction_of)).number : undefined;
  }
  function displayRecord(doc, correction_number, referencePolicy, preview = false) {
    const number = doc.number || `NT-${doc.kind === "invoice" ? "AR" : "HP"}-${doc.data.date.slice(0, 4)}-000000`;
    const data = { ...doc.data };
    if (doc.kind === "invoice" && !data.referenceNumber) {
      data.referenceNumber = invoicePaymentReference({
        number, date: data.date, projectNumber: data.projectNumber, policy: referencePolicy,
      });
    }
    return { ...doc, number, data, correction_number, preview };
  }
  function verifiedTotals(doc) {
    const { totals } = validateFinancialData(doc.data, doc.issuer, true);
    if (!isDeepStrictEqual(totals, doc.data.totals))
      throw Object.assign(new Error("Dokumendi summad ei vasta salvestatud ridadele."), { status: 422 });
  }
  async function render(record) {
    try {
      return await generateFinancialArtifacts(record);
    } catch (error) {
      if (error instanceof FinancialPaginationError) throw error;
      logger.error("financial_document_generation_failed", safeOperationalError(error, "DOCUMENT_GENERATION_FAILED"));
      throw Object.assign(new Error("Dokumendi failide loomine ebaõnnestus."), { status: 503 });
    }
  }
  async function generateHistorical(doc, format) {
    const record = { ...doc, correction_number: await correctionNumber(doc) };
    try {
      if (format === 'docx') return await generateFinancialDocx(record);
      return await generateFinancialPdf(record);
    } catch (error) {
      logger.error('financial_document_generation_failed', safeOperationalError(error, 'DOCUMENT_GENERATION_FAILED'));
      throw Object.assign(new Error(`Dokumendi ${format.toUpperCase()}-faili loomine ebaõnnestus.`), { status: 503 });
    }
  }
  async function artifact(doc, stored, format) {
    return Buffer.from(stored?.[format] || await generateHistorical(doc, format));
  }
  async function invoiceFormats(doc, stored) {
    verifiedTotals(doc);
    const [pdf, docx] = await Promise.all([artifact(doc, stored, 'pdf'), artifact(doc, stored, 'docx')]);
    assertInvoiceAttachments(pdf, docx);
    return { pdf, docx };
  }
  async function storedArtifacts(doc) {
    return doc.status === 'DRAFT' ? null : database.getFinancialDocument(doc.id, true);
  }
  async function exported(doc, format) {
    if (doc.status !== "DRAFT") {
      validateFinancialData(doc.data, doc.issuer, true);
      const stored = await storedArtifacts(doc);
      if (format === "pdf" && !stored.pdf && doc.kind === "quotation")
        throw Object.assign(new Error("Dokument on Wordi vormingus. Laadige alla Wordi fail."), { status: 409 });
      return { record: doc, stored, buffer: await artifact(doc, stored, format) };
    }
    verifiedTotals(doc);
    const { referencePolicy } = await settings();
    const record = displayRecord(doc, await correctionNumber(doc), referencePolicy, !doc.number);
    const stored = await render(record);
    return { record, stored, buffer: stored[format] };
  }
  function logFailure(event, error) {
    logger.error(event, safeOperationalError(error, 'INVOICE_EMAIL_UNCERTAIN'));
  }
  const notifyDownload = createInvoiceNotifier({ database, mailService, logger });
  async function copyDownload(doc, stored, actor) {
    try {
      await notifyDownload(doc, await invoiceFormats(doc, stored), actor);
    } catch (error) { logFailure('invoice_download_artifact_failed', error); }
  }
  router.get(
    "/settings",
    route(async (req, res) =>
      res.json({
        ...await settings(),
        issuer: issuer(),
        financeEmail: recipients.mailbox,
        // Internal recipients of confirmation copies, per document kind.
        internalRecipients: { invoice: recipients.internalList('invoice'), quotation: recipients.internalList('quotation') },
        canManageSettings: req.user.role === "admin",
      }),
    ),
  );
  router.put("/settings", route(async (req, res) => {
    if (req.user.role !== "admin") return res.status(403).json({ error: "FORBIDDEN" });
    const { version, ...config } = financialSettingsInput.parse(req.body);
    // Invoice and expense settings are edited separately; keep the part the
    // request does not carry.
    if (!config.expense) {
      const current = await database.getFinancialSettings();
      if (current?.config?.expense) config.expense = current.config.expense;
    }
    const saved = await database.updateFinancialSettings({ version, config, actor: req.user.id });
    res.json(financialSettings(saved));
  }));
  router.post("/preview", route(async (req, res) => {
    const kind = financialKind.parse(req.body.kind);
    const doc = req.body.id ? await get(req.body.id) : null;
    if (doc && (doc.status !== "DRAFT" || doc.kind !== kind || doc.version !== draftVersion.parse(req.body.version)))
      throw changedDocument();
    const org = doc ? doc.issuer : issuer();
    if (!org) throw missingIssuer();
    const data = validateFinancialData({
      ...req.body.data, referenceNumber: doc?.number ? doc.data.referenceNumber : "",
    }, org, true);
    const correctionOf = doc ? doc.correction_of : (req.body.correctionOf ? uuid.parse(req.body.correctionOf) : null);
    const correction = correctionOf ? await get(correctionOf) : null;
    if (correction && (correction.kind !== kind || correction.status === "DRAFT")) throw changedDocument();
    const { referencePolicy } = await settings();
    const record = displayRecord({ ...doc, kind, issuer: org, data, status: "DRAFT" }, correction?.number, referencePolicy, true);
    try {
      const { pdf, pageCount } = await render(record);
      res.json({ pageCount, expectedPages: pageCount, pdfBase64: pdf.toString("base64") });
    } catch (error) {
      if (!(error instanceof FinancialPaginationError)) throw error;
      res.json({ pageCount: error.pageCount, expectedPages: error.expectedPageCount, warning: error.message });
    }
  }));
  router.get(
    "/",
    route(async (req, res) =>
      res.json(
        await database.listFinancialDocuments({
          search: String(req.query.search || ""),
          status: String(req.query.status || ""),
          offset: req.query.offset,
          kind: z.enum(["", "invoice", "quotation"]).parse(req.query.kind || ""),
        }),
      ),
    ),
  );
  router.post(
    "/",
    route(async (req, res) => {
      const kind = financialKind.parse(req.body.kind);
      const org = issuer();
      if (!org) throw missingIssuer();
      const document = await database.createFinancialDocument({
        id: uuid.parse(req.body.id),
        kind,
        data: validateFinancialData({ ...req.body.data, referenceNumber: "" }, org),
        issuer: org,
        actor: req.user.id,
        correctionOf: req.body.correctionOf
          ? uuid.parse(req.body.correctionOf)
          : null,
      });
      res.status(201).json({ document });
    }),
  );
  router.get(
    "/:id",
    route(async (req, res) =>
      res.json({
        document: await get(req.params.id),
        history: await database.financialHistory(req.params.id),
      }),
    ),
  );
  router.patch(
    "/:id",
    route(async (req, res) => {
      const doc = await get(req.params.id);
      const document = await database.updateFinancialDocument({
        id: doc.id,
        version: draftVersion.parse(req.body.version),
        data: validateFinancialData({
          ...req.body.data, referenceNumber: doc.number ? doc.data.referenceNumber : "",
        }, doc.issuer),
        issuer: doc.issuer,
        actor: req.user.id,
      });
      res.json({ document });
    }),
  );
  router.get(
    "/:id/pdf",
    route(async (req, res) => {
      const doc = await get(req.params.id);
      const { record, stored, buffer } = await exported(doc, "pdf");
      res
        .set({
          "Content-Type": "application/pdf",
          "Content-Disposition": `${req.query.download === "1" ? "attachment" : "inline"}; filename="${financialFileStem(doc.number || "Mustand")}.pdf"`,
        })
        .send(buffer);
      if (doc.kind === "invoice" && doc.number && req.method === "GET" && req.query.download === "1")
        background(copyDownload(record, { ...stored, pdf: buffer }, req.user.id));
    }),
  );
  router.get('/:id/docx', route(async (req,res) => {
    const doc = await get(req.params.id);
    const { record, stored, buffer } = await exported(doc, "docx");
    res.set({ 'Content-Type': DOCX_MIME,
      'Content-Disposition': `attachment; filename="${financialFilename({ ...doc, number: doc.number || "Mustand" })}"` }).send(buffer);
    if (doc.kind === "invoice" && doc.number && req.method === "GET")
      background(copyDownload(record, { ...stored, docx: buffer }, req.user.id));
  }));
  router.post(
    "/:id/finalize",
    route(async (req, res) => {
      const doc = await get(req.params.id);
      const version = draftVersion.parse(req.body.version);
      if (doc.status !== "DRAFT") {
        if (doc.finalized_from_version !== version) throw changedDocument();
        return res.json({ document: doc, confirmationDelivery: doc.confirmation_delivery_status });
      }
      if (version !== doc.version) throw changedDocument();
      verifiedTotals(doc);
      const correction = await correctionNumber(doc);
      const { referencePolicy } = await settings();
      // Check the layout before entering the transaction or allocating a number.
      const checked = await render(displayRecord(doc, correction, referencePolicy));
      const invoice = doc.kind === "invoice";
      const kind = invoice ? 'invoice' : 'quotation';
      const recipient = recipients.mailbox;
      const internalList = recipients.internalList(kind);
      const title = invoice ? "arve" : "hinnapakkumine";
      const issuance = { delivery: null };
      let document = await database.finalizeFinancialDocument({
          id: doc.id,
          version,
          issuer: doc.issuer,
          actor: req.user.id,
          prepare: async (numbered) => {
            const record = displayRecord(numbered, correction, referencePolicy);
            const { docx, pdf } = doc.number ? checked : await render(record);
            if (invoice) assertInvoiceAttachments(pdf, docx);
            const confirmation = {
              deliveryId: randomUUID(), recipient,
              ...(invoice ? { snapshotKey: snapshotKey(record) } : {}),
              subject: `Kinnitatud ${title} – ${record.number}`,
              message: [`Kinnitatud ${title}: ${record.number}`, `Tellija: ${record.data.customer}`,
                `Kogusumma: ${money(record.data.totals.total)}`,
                `Kinnitamise aeg: ${new Date().toLocaleString("et-EE", { timeZone: "Europe/Tallinn" })}`,
                `Kinnitaja: ${req.user.name}`, "", "Kinnitatud dokumendi PDF- ja Wordi failid on manuses."].join("\n"),
            };
            issuance.delivery = { ...confirmation, number: record.number, pdf, docx, filename: financialFilename(record), invoice, kind, audience: 'internal' };
            return { docx, pdf, data: record.data, confirmation };
          },
      });
      const claimed = document.confirmationClaimed;
      delete document.confirmationClaimed;
      if (!claimed) return res.json({ document, confirmationDelivery: document.confirmation_delivery_status });
      const { delivery } = issuance;
      let accepted = false;
      try {
        const result = await mailService.sendFinancialDocument(delivery);
        accepted = acceptedByAll(result, internalList);
        if (!accepted) logFailure('financial_confirmation_email_unaccepted', null);
      } catch (error) { logFailure('financial_confirmation_email_failed', error); }
      let warning = accepted ? '' : 'Dokument on kinnitatud, kuid e-kirja saatmine ebaõnnestus või vajab kontrolli. Ärge saatke uuesti enne postkasti kontrollimist.';
      try {
        document = await database.finishFinancialConfirmation({ id: doc.id, deliveryId: delivery.deliveryId, actor: req.user.id, accepted });
      } catch (error) {
        logFailure('financial_confirmation_status_failed', error);
        warning = 'Dokument on kinnitatud, kuid e-kirja saatmise staatuse salvestamine vajab administraatori kontrolli. Ärge saatke uuesti.';
      }
      res.json({ document, confirmationDelivery: accepted ? 'SENT' : 'UNCERTAIN', ...(warning ? { warning } : {}) });
    }),
  );
  router.post(
    "/:id/send",
    route(async (req, res) => {
      const message = deliverySchema.parse(req.body);
      const doc = await get(req.params.id);
      // Internal copies are sent once at confirmation; the send form is for customers.
      if (doc.confirmation_delivery_status && recipients.isAuthorised(message.recipient))
        return res.status(409).json({ error: 'Kinnitamise e-kiri on juba töödeldud. Kordussaatmine pole lubatud.' });
      if (!mailService.available)
        return res
          .status(503)
          .json({ error: "E-posti saatmine ei ole seadistatud." });
      if (doc.status !== 'READY')
        return res.status(409).json({ error: 'Dokument ei ole saatmiseks valmis.' });
      // Prepare any missing historical invoice format before creating a delivery claim.
      const invoice = doc.kind === 'invoice';
      const attachments = invoice ? await invoiceFormats(doc, await storedArtifacts(doc)) : null;
      const { row, deliveryId } = await database.claimFinancialDelivery({
        id: doc.id,
        actor: req.user.id,
        ...message,
      });
      let accepted = false;
      try {
        const result = await mailService.sendFinancialDocument({
          ...message,
          number: row.number,
          pdf: attachments?.pdf ?? row.pdf,
          docx: attachments?.docx ?? row.docx,
          invoice,
          kind: invoice ? 'invoice' : 'quotation',
          filename: financialFilename(row),
          deliveryId,
        });
        // The customer plus the blind internal archive copy must be accepted.
        const internalList = recipients.internalList(invoice ? 'invoice' : 'quotation');
        const expected = recipients.isAuthorised(message.recipient) ? internalList : [message.recipient, ...internalList];
        accepted = acceptedByAll(result, expected);
      } catch (error) {
        /* SMTP outcomes can be ambiguous: never automatically retry a financial email.
           The failure is logged (without message content) so it can be investigated. */
        logger.error("financial_email_uncertain", { documentId: doc.id, deliveryId,
          ...safeOperationalError(error, "FINANCIAL_EMAIL_UNCERTAIN") });
      }
      const document = await database.finishFinancialDelivery({
        id: doc.id,
        deliveryId,
        actor: req.user.id,
        accepted,
      });
      res
        .status(accepted ? 200 : 409)
        .json({
          document,
          ...(!accepted
            ? {
                error:
                  "Saatmise tulemus vajab kontrolli. Ärge saatke uuesti enne postkasti kontrollimist.",
              }
            : {}),
        });
    }),
  );
  return router;
}
