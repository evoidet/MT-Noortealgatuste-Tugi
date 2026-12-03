import PizZip from 'pizzip';
import { previewMailTransport } from "./deployment-safety.js";
import nodemailer from "nodemailer";
import { DOCX_MIME, financialFileStem } from "./financial-docx.js";
import { financeRecipientPolicy } from "./finance-recipients.js";

const isEmail = (value) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(value || "").trim());

function cleanHeader(value, fallback = "") {
  return String(value ?? fallback)
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function cleanLine(value, fallback = "—") {
  const normalized = String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, 1_000);
  return normalized || fallback;
}

function formatAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("et-EE", {
    style: "currency",
    currency: "EUR"
  }).format(amount);
}

function mailUnavailableError() {
  const error = new Error("Expense notification email is not configured.");
  error.code = "MAIL_NOT_CONFIGURED";
  return error;
}

function mailAttachmentError() {
  const error = new Error("Expense notification attachments are invalid.");
  error.code = "MAIL_ATTACHMENT_INVALID";
  return error;
}

export function assertInvoiceAttachments(pdf, docx) {
  try {
    if (!pdf || !docx) throw mailAttachmentError();
    const buffer = Buffer.from(pdf);
    if (buffer.subarray(0, 5).toString() !== '%PDF-' || !/%%EOF\s*$/.test(buffer.subarray(-32).toString()))
      throw mailAttachmentError();
    const zip = new PizZip(docx);
    if (!zip.file('[Content_Types].xml') || !zip.file('word/document.xml')?.asText().includes('<w:body'))
      throw mailAttachmentError();
  } catch {
    throw Object.assign(mailAttachmentError(), { status: 503, message: 'Arve PDF- või Wordi fail on puudu või vigane.' });
  }
}

function normalizedAttachments(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 101) {
    throw mailAttachmentError();
  }
  return value.map((attachment) => {
    const filename = cleanHeader(attachment?.filename);
    const contentType = cleanHeader(attachment?.contentType, "application/octet-stream");
    const content = Buffer.isBuffer(attachment?.content) || typeof attachment?.content === "string"
      ? attachment.content
      : attachment?.content instanceof Uint8Array
        ? Buffer.from(attachment.content)
        : null;
    if (!filename || !content || !contentType || Buffer.byteLength(content) === 0) {
      throw mailAttachmentError();
    }
    return { filename, content, contentType };
  });
}

function expenseMessageId(submission, recipient) {
  const id = String(submission?.id || "submission").replace(/[^a-z0-9-]/gi, "-").slice(0, 80);
  const revision = Number.isSafeInteger(Number(submission?.revision)) ? Number(submission.revision) : 0;
  const updated = new Date(submission?.updatedAt || 0).getTime();
  const timestamp = Number.isFinite(updated) && updated > 0 ? updated : 0;
  const domain = String(recipient || "").split("@").at(-1)?.toLowerCase() || "noortetugi.ee";
  return `<expense-${id}-r${revision}-${timestamp}@${domain}>`;
}

export function createMailService(config, overrides = {}) {
  const configured = Boolean(config.smtpHost && config.mailFrom && config.financeNotificationEmail);
  const createTransport = overrides.createTransport ?? ((options) => nodemailer.createTransport(options));
  const baseTransport = overrides.transport ?? (configured
    ? createTransport({
        host: config.smtpHost,
        port: config.smtpPort,
        secure: config.smtpSecure,
        requireTLS: config.smtpRequireTls,
        auth: config.smtpUser
          ? { user: config.smtpUser, pass: config.smtpPassword }
          : undefined,
        connectionTimeout: config.mailConnectionTimeoutMs,
        greetingTimeout: config.mailConnectionTimeoutMs,
        socketTimeout: Math.max(config.mailConnectionTimeoutMs * 2, 20_000),
        logger: false,
        debug: false
      })
    : null);
  // A Preview deployment never reaches real recipients (deployment-safety.js).
  const transport = config.deploymentEnvironment === "preview" && baseTransport
    ? previewMailTransport(baseTransport, { redirect: config.previewMailRedirect })
    : baseTransport;

  const recipients = financeRecipientPolicy(config);

  /**
   * Sends a generated invoice/quotation.
   * - audience "internal" (default; also invoiceCopy): finance mailbox + the
   *   configured copies for the kind. `recipient` from the caller is ignored.
   * - audience "customer": the explicitly confirmed customer address; the
   *   internal archive copy is a blind copy, so customers never see internal
   *   addresses.
   */
  async function sendFinancialDocument({ recipient, subject, message, number = '', pdf = null, docx = null, filename = '',
    deliveryId, invoiceCopy = false, invoice = invoiceCopy, kind = invoice ? 'invoice' : 'quotation',
    audience = invoiceCopy ? 'internal' : undefined }) {
    if (!transport || !config.mailFrom || !recipients.mailbox) throw mailUnavailableError();
    if (invoice) assertInvoiceAttachments(pdf, docx);
    const target = audience ?? (recipients.isAuthorised(recipient) ? 'internal' : 'customer');
    let envelope;
    if (target === 'internal') {
      const internal = recipients.internal(kind);
      recipients.assertAuthorised([internal.to, internal.cc]);
      envelope = { to: internal.to, cc: internal.cc.length ? internal.cc : undefined };
    } else {
      if (!isEmail(recipient)) throw Object.assign(new Error('Invalid customer recipient.'), { code: 'MAIL_RECIPIENT_INVALID', status: 422 });
      const customer = String(recipient).trim();
      const bcc = recipients.internalList(kind).filter((email) => email !== customer.toLowerCase());
      envelope = { to: customer, bcc: bcc.length ? bcc : undefined };
    }
    const stem = financialFileStem(number);
    const attachments = [];
    const pdfAttachment = pdf && { filename: `${stem}.pdf`, content: pdf, contentType: 'application/pdf' };
    if (invoice && pdfAttachment) attachments.push(pdfAttachment);
    if (docx) attachments.push({ filename: invoice ? `${stem}.docx` : filename, content: docx, contentType: DOCX_MIME });
    if (!invoice && pdfAttachment) attachments.push(pdfAttachment);
    return transport.sendMail({
      from: config.mailFrom, ...envelope,
      replyTo: recipients.mailbox,
      messageId: `<finance-${deliveryId}@noortetugi.ee>`,
      subject: cleanHeader(subject), text: message,
      disableFileAccess: true, disableUrlAccess: true,
      attachments: normalizedAttachments(attachments)
    });
  }

  return Object.freeze({
    financeEmail: recipients.mailbox,
    recipients,
    available: Boolean(transport && config.mailFrom && recipients.mailbox),
    sendFinancialDocument,

    /** Internal notification with the full expense package (sensitive). */
    async sendExpenseSubmitted({ submission, reviewUrl, attachments }) {
      if (!transport || !config.mailFrom || !recipients.mailbox) {
        throw mailUnavailableError();
      }

      const data = submission?.data ?? {};
      const submitter = cleanHeader(submission?.creatorName || submission?.creatorEmail, "Töötaja");
      const reimbursementRecipient = cleanLine(
        submission?.reimbursementRecipientName || data.person || submission?.creatorName || submission?.creatorEmail
      );
      const reimbursementRecipientEmail = cleanLine(
        submission?.reimbursementRecipientEmail || submission?.creatorEmail
      );
      const project = cleanHeader(data.project, "Projekt puudub");
      const subject = `Uus kuluaruanne — ${submitter} — ${project}`;
      const submittedAt = cleanLine(submission?.submittedAt || submission?.updatedAt);
      const mailAttachments = normalizedAttachments(attachments);
      // Recipients come only from the central finance configuration. Form data
      // (data.email) and the submitter never receive this message.
      const envelope = recipients.internal("expense");
      recipients.assertAuthorised([envelope.to, envelope.cc]);
      const creatorEmail = String(submission?.creatorEmail || "").trim().toLowerCase();

      return transport.sendMail({
        from: config.mailFrom,
        to: envelope.to,
        cc: envelope.cc.length ? envelope.cc : undefined,
        // Replies go to the authenticated Workspace account, never to an
        // address typed into the form.
        replyTo: isEmail(creatorEmail) ? creatorEmail : recipients.mailbox,
        messageId: expenseMessageId(submission, recipients.mailbox),
        subject,
        disableFileAccess: true,
        disableUrlAccess: true,
        text: [
          "Uus kuluaruanne ootab kontrollimist.",
          "",
          `Esitaja: ${cleanLine(submission?.creatorName || submission?.creatorEmail)}`,
          `Hüvitise saaja: ${reimbursementRecipient} (${reimbursementRecipientEmail})`,
          `Projekt: ${cleanLine(data.project)}`,
          `Kuupäev: ${cleanLine(data.date)}`,
          `Summa: ${formatAmount(data.amount)}`,
          `Esitamise ID: ${cleanLine(submission?.id)}`,
          `Esitamise aeg: ${submittedAt}`,
          `Turvaline kontrollimise link: ${cleanLine(reviewUrl)}`,
          "",
          "Komplekt on lisatud ZIP-arhiivina. Arhiivis on aruanne, kuludokumendid, maksekinnitused ja allkirjastamise juhend.",
          `Kui allkirjastatud konteinerit veel ei lisatud, avage arhiiv, allkirjastage .asice DigiDoc4-s ning saatke see aadressile ${recipients.mailbox}.`,
          ...(envelope.cc.length ? [`Koopia: ${envelope.cc.join(", ")}.`] : []),
          "",
          "Link nõuab Google Workspace'i sisselogimist ja finants- või administraatoriõigust.",
          `Manuseid: ${mailAttachments.length}`
        ].join("\n"),
        attachments: mailAttachments
      });
    },

    /**
     * Optional short confirmation to the signed-in submitter. Text only: no
     * attachments, no bank details, no amounts. The address is the
     * authenticated Workspace account, never form data.
     */
    async sendExpenseConfirmation({ submission, reportNumber, reviewUrl }) {
      if (!transport || !config.mailFrom) throw mailUnavailableError();
      const to = String(submission?.creatorEmail || "").trim().toLowerCase();
      if (!isEmail(to)) throw Object.assign(new Error("Submitter address is missing."), { code: "MAIL_RECIPIENT_INVALID" });
      return transport.sendMail({
        from: config.mailFrom,
        to,
        replyTo: recipients.mailbox,
        messageId: `<expense-confirmation-${String(submission?.id || "x").replace(/[^a-z0-9-]/gi, "-").slice(0, 80)}-r${Number(submission?.revision) || 0}@noortetugi.ee>`,
        subject: cleanHeader(`Kuluaruanne ${reportNumber} on esitatud`),
        disableFileAccess: true,
        disableUrlAccess: true,
        text: [
          `Teie kuluaruanne ${cleanLine(reportNumber)} on esitatud ja edastatud finantsmeeskonnale.`,
          "Kinnitus tähendab ainult, et aruanne on kätte saadud. See ei tähenda, et aruanne on heaks kiidetud ega et hüvitis on välja makstud.",
          `Projekt: ${cleanLine(submission?.data?.project)}`,
          `Esitamise aeg: ${cleanLine(submission?.submittedAt || submission?.updatedAt)}`,
          "",
          `Aruande olekut näete töökeskkonnas: ${cleanLine(reviewUrl)}`,
          "",
          "See on automaatne kinnitus. Dokumente ega pangaandmeid selles kirjas ei saadeta."
        ].join("\n")
      });
    }
  });
}

export const __mailTestUtils = Object.freeze({
  cleanHeader,
  cleanLine,
  expenseMessageId,
  formatAmount,
  normalizedAttachments
});
