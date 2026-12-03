import { currentEmail } from "./staff-identities.js";
import { financialRoutes } from "./financial-routes.js";
import { resignationRoutes } from './resignation-routes.js';
import { waitUntil } from '@vercel/functions';
import { createInvoiceNotifier } from './invoice-notifications.js';
import { financeRecipientPolicy } from "./finance-recipients.js";
import { generateLegacyInvoicePdf } from './documents.js';
import { financialFileStem } from './financial-docx.js';
import { createHash } from "node:crypto";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import express from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import helmet from "helmet";
import { createAiAssistant, safeAiError } from "./ai.js";
import { createAuth } from "./auth.js";
import {
  generateSubmissionDocument,
  getDocumentTemplateAvailability
} from "./documents.js";
import { archiveFingerprint, createDriveArchiveService } from "./drive-archive.js";
import { assertInvoiceAttachments, createMailService } from "./mail.js";
import { createGitHubFilePublisher, createGitHubNewsPublisher } from "./github-news.js";
import { deploymentSafetySummary } from "./deployment-safety.js";
import { contentRoutes, PARTNERS_FILE, SITE_CONTENT_FILE } from "./content-routes.js";
import { publishedArticlesForReconciliation } from "./news-reconciliation.js";
import { safeOperationalError } from "./safe-errors.js";
import { toRepositoryNewsItem } from "./news-publishing.js";
import {
  canCreateType,
  canEditSubmission,
  canReadAttachment,
  canReadSubmission,
  canReviewType,
  canSubmitSubmission,
  hasPermission,
  permissionsForUser,
  requirePermission
} from "./permissions.js";
import {
  createClientUploadGrant,
  createUploadMiddleware,
  deleteAttachmentPermanently,
  deleteStoredFile,
  downloadFilenameHeader,
  openPrivateAttachment,
  persistUploadedFileWithRecord,
  readPrivateAttachment,
  validateClientUploadMetadata,
  verifyClientUploadedFile
} from "./storage.js";
import { expenseDocumentKey } from "../public/document-values.js";
import { ASICE_MIME, buildUnsignedAsice, inspectAsice } from "./asice.js";
import { expenseAttachmentNames, expenseDocumentModel, expenseReportNumber, generateExpensePdf, PDF_CONTENT_TYPE } from "./expense-document.js";
import { buildExpenseZip } from "./expense-package.js";
import { expenseDocumentIssues, expensePolicy, expenseProjectIssues, expenseProjectLabel, findExpenseProject, usesRowDocumentLinks } from "./expense-policy.js";
import { aiRequestSchema, newsUrlValidationMessages, reviewSchema, validateSubmissionData } from "./validation.js";

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const publicDirectory = resolve(sourceDirectory, "../public");
const adminHtmlPath = resolve(publicDirectory, "index.html");
const sharedSiteDirectory = resolve(sourceDirectory, "../..");
const sharedAssetsDirectory = resolve(sharedSiteDirectory, "assets");
const sharedPublicFiles = new Map([
  ["/style.css", resolve(sharedSiteDirectory, "style.css")],
  ["/news.css", resolve(sharedSiteDirectory, "news.css")],
  ["/translations.js", resolve(sharedSiteDirectory, "translations.js")],
  ["/i18n.js", resolve(sharedSiteDirectory, "i18n.js")]
]);

const statusForDecision = Object.freeze({
  approve: "APPROVED",
  needs_changes: "NEEDS_CHANGES",
  reject: "REJECTED"
});

const auditPrefix = Object.freeze({ news: "NEWS", expense: "EXPENSE", invoice: "INVOICE" });
const userValidationCodes = new Set([
  "VALIDATION_ERROR",
  "INCOMPLETE_SUBMISSION",
  "DOCUMENT_VALIDATION_ERROR",
  "PRIMARY_ATTACHMENT_REQUIRED",
  "REIMBURSEMENT_RECIPIENT_NOT_ALLOWED",
  "INVOICE_ARCHIVE_FAILED"
]);
const validationFieldAliases = Object.freeze({
  documentDate: "date",
  "recipient.name": "person",
  "recipient.email": "email",
  "recipient.accountHolder": "accountHolder",
  "recipient.iban": "iban",
  activityName: "project",
  expenseType: "expenseCategory",
  whereWhen: "location",
  activitiesAndRole: "activity",
  necessity: "goal"
});
const validationFieldLabels = Object.freeze({
  slug: "URL-i tunnus",
  title: "Pealkiri",
  date: "Aruande kuupäev",
  summary: "Kokkuvõte",
  content: "Sisu",
  author: "Autor",
  project: "Tegevus / projekt",
  person: "Hüvitise saaja",
  reimbursementRecipientEmail: "Hüvitise saaja",
  email: "Kontakt / e-post",
  accountHolder: "Kontoomanik",
  iban: "IBAN",
  claimantRole: "Roll seoses MTÜ tegevusega",
  expenseCategory: "Kulu liik",
  fundingSource: "Rahastusallikas / eelarverida",
  location: "Koht",
  activity: "Tegevuse kirjeldus",
  goal: "Kulu eesmärk ja vajalikkus",
  result: "Tulemus",
  participants: "Osalejad / kasusaajad",
  items: "Kuluread",
  amount: "Kogusumma",
  attachments: "Peamine kuludokument",
  invoiceNumber: "Arve number",
  client: "Klient",
  registrationCode: "Registrikood",
  address: "Aadress",
  invoiceDate: "Arve kuupäev",
  dueDate: "Maksetähtpäev",
  currency: "Valuuta"
});

function normalizedValidationField(value) {
  let field = String(value || "document")
    .replace(/\[(\d+)\]/g, ".$1")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 180) || "document";
  field = validationFieldAliases[field] || field;
  const item = /^items\.(\d+)\.(.+)$/.exec(field);
  if (item) {
    const aliases = {
      expenseDate: "date",
      documentReference: "documentNumber",
      sourceDocument: "documentNumber",
      sourceDocumentNumber: "documentNumber",
      provider: "vendor",
      grossAmount: "amount",
      requestedAmount: "amount",
      excludedAmount: "amount"
    };
    field = `items.${item[1]}.${aliases[item[2]] || item[2]}`;
  }
  if (/^attachments\.\d+\.name$/.test(field)) field = "attachments";
  return field;
}

function validationReason(error, issue = {}) {
  if (typeof issue.reason === "string" && issue.reason) return issue.reason.slice(0, 80);
  if (typeof issue.code === "string" && issue.code) return issue.code.slice(0, 80);
  if (error?.code === "INCOMPLETE_SUBMISSION" || error?.code === "PRIMARY_ATTACHMENT_REQUIRED") {
    return "required";
  }
  return "invalid";
}

function rawValidationIssues(error) {
  if (error?.code === "PRIMARY_ATTACHMENT_REQUIRED") {
    return [{ field: "attachments", reason: "required" }];
  }
  if (error?.code === "DOCUMENT_VALIDATION_ERROR") {
    const details = error?.details;
    if (Array.isArray(details?.issues)) return details.issues;
    return details && typeof details === "object" ? [details] : [{ field: "document", reason: "invalid" }];
  }
  if (Array.isArray(error?.fields)) {
    return error.fields.map((field) => typeof field === "string" ? { field } : field);
  }
  if (Array.isArray(error?.issues)) return error.issues.map((issue) => ({ field: issue.path, ...issue }));
  return [];
}

function validationFieldLabel(field) {
  const item = /^items\.(\d+)\.(.+)$/.exec(field);
  if (item) {
    const number = Number(item[1]) + 1;
    const labels = {
      date: "kuupäev",
      documentNumber: "dokumendi number",
      vendor: "müüja või teenuseosutaja",
      description: "kirjeldus",
      amount: "summa",
      currency: "valuuta",
      receipt: "kuludokument",
      payment: "maksekinnitus",
      documents: "lisad"
    };
    return `Kulu ${number} ${labels[item[2]] || "väli"}`;
  }
  return validationFieldLabels[field] || field;
}

const expensePaymentSchema = z.object({
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())),
  amountEUR: z.union([z.number(), z.string()]).transform(Number)
    .pipe(z.number().finite().positive().max(10_000_000)),
  bankReference: z.string().trim().min(1).max(120),
  note: z.string().trim().max(2_000).optional().default(""),
  allocations: z.array(z.object({
    rowKey: z.string().trim().max(64),
    budgetLine: z.string().trim().max(240).optional().default(""),
    fundingSource: z.string().trim().max(240).optional().default("")
  }).strict()).max(50).optional().default([])
}).strict();

function paymentFieldMessage(field) {
  return {
    paidOn: "Sisesta väljamakse kuupäev.",
    amountEUR: "Sisesta makstud summa.",
    bankReference: "Sisesta LHV pangatehingu viide või arhiveerimistunnus.",
    note: "Selgitus on liiga pikk."
  }[field] || "Palun kontrolli välja.";
}

function containerIssueMessage(issue) {
  const file = issue.file ? ` (${String(issue.file).slice(0, 120)})` : "";
  switch (issue.code) {
    case "NOT_ASICE": return "Fail ei ole DigiDoc4 ASiC-E konteiner (.asice).";
    case "TOO_LARGE": return "Konteiner on liiga suur või sisaldab liiga palju faile.";
    case "NOT_SIGNED": return "Konteineris pole ühtegi allkirja. Ava konteiner DigiDoc4-s ja allkirjasta see.";
    case "REPORT_CHANGED": return "Konteineris olev kuluaruanne ei vasta praegusele aruandele. Lae komplekt uuesti alla ja allkirjasta uuesti.";
    case "FILE_CHANGED": return `Konteineris olev fail erineb aruandele lisatud failist${file}.`;
    case "FILE_MISSING": return `Konteinerist puudub fail${file}. Lae komplekt uuesti alla.`;
    case "FILE_EXTRA": return `Konteineris on lisafail, mida aruandes pole${file}.`;
    case "SIGNATURE_SCOPE_INCOMPLETE": return "Allkiri ei hõlma kõiki konteineri faile. Allkirjasta konteiner uuesti DigiDoc4-s.";
    default: return "Konteinerit ei õnnestunud kontrollida.";
  }
}

function userValidationMessage(field, reason) {
  const label = validationFieldLabel(field);
  if (field === "signedContainer") {
    return reason === "SIGNED_CONTAINER_REQUIRED"
      ? "Lisa DigiDoc4-s allkirjastatud kuluaruande konteiner (.asice)."
      : containerIssueMessage({ code: reason });
  }
  if (field === "attachments") return "Palun lisa peamine kuludokument.";
  if (field === "items") return "Palun lisa vähemalt üks korrektne kulurida.";
  if (field === "email" && reason !== "required") return "Palun sisesta korrektne e-posti aadress.";
  if (field === "iban" && reason === "invalid_checksum") {
    return "IBAN-i kontrollnumber ei klapi. Kontrolli, et kontonumber on õigesti sisestatud.";
  }
  if (reason === "duplicate") {
    return `${label}: sama kuludokument (sama number ja summa) on selles aruandes juba olemas.`;
  }
  if (reason === "duplicate_other_report") {
    return `${label}: see kuludokument on juba esitatud teises kuluaruandes. Kui osa kulust on juba hüvitatud, märgi see summa real eraldi.`;
  }
  if (reason === "future_date") return `${label}: kuupäev ei saa olla tulevikus.`;
  if (reason === "project_not_selected") return "Palun vali projekt loetelust.";
  if (reason === "unknown_project") {
    return "Valitud projekt ei ole enam aktiivne. Palun vali projekt loetelust uuesti.";
  }
  if (reason === "receipt_required") return `${label}: lisa arve või tšekk, mille alusel kulu hüvitatakse.`;
  if (reason === "payment_proof_required") {
    return `${label}: lisa maksekinnitus (nt pangaväljavõte või kaardimakse kinnitus). Üks kinnitus võib kehtida mitmele reale.`;
  }
  if (reason === "attachment_missing") {
    return `${label}: seotud fail on eemaldatud või pole veel üles laaditud. Vali fail uuesti.`;
  }
  if (reason === "original_amount_required") {
    return `${label}: välisvaluutas kulu puhul lisa summa algses valuutas ja eurodes.`;
  }
  if (field === "iban" && reason !== "required") return "Palun sisesta korrektne IBAN.";
  if (reason === "amount_reconciliation") {
    return `${label}: hüvitatav ja mittehüvitatav osa ei tohi kokku ületada kulu kogusummat.`;
  }
  if (field.endsWith("amount") || field === "amount") {
    return `Palun sisesta väljale „${label}“ nullist suurem korrektne summa.`;
  }
  if ((field.endsWith("date") || field.endsWith("Date")) && reason !== "required") {
    return `Palun sisesta väljale „${label}“ korrektne kuupäev.`;
  }
  if (reason === "required") return `Palun täida väli „${label}“.`;
  if (reason === "too_long" || reason === "too_big") return `Väli „${label}“ on liiga pikk.`;
  if (reason === "unsupported_currency") return "Dokumendis saab kasutada ainult toetatud valuutat.";
  return `Palun kontrolli välja „${label}“.`;
}

function userValidationIssues(error) {
  const seen = new Set();
  const issues = [];
  for (const issue of rawValidationIssues(error)) {
    const field = normalizedValidationField(issue?.field ?? issue?.path);
    const reason = validationReason(error, issue);
    const key = `${field}:${reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Only retain known, fixed URL messages. Never forward arbitrary schema or
    // provider messages that could contain submitted values or internal data.
    const linkPart = /^links\.\d+\.(label|url)$/.exec(field)?.[1];
    const urlMessage = newsUrlValidationMessages[field] ||
      (linkPart === "label" ? newsUrlValidationMessages.linkLabel :
       linkPart === "url" ? newsUrlValidationMessages.linkUrl : "");
    issues.push({ field, message: urlMessage && issue.message === urlMessage
      ? urlMessage : userValidationMessage(field, reason) });
  }
  return issues;
}

function safeDocumentValidationIssues(error) {
  if (error?.code !== "DOCUMENT_VALIDATION_ERROR") return [];
  return rawValidationIssues(error).map((issue) => ({
    field: String(issue?.field || "document").slice(0, 180),
    reason: validationReason(error, issue)
  }));
}

function asyncRoute(handler) {
  return (request, response, next) => Promise.resolve(handler(request, response, next)).catch(next);
}

function safeSubmissionType(value) {
  return ["news", "expense", "invoice"].includes(value) ? value : null;
}

function submissionSummaryData(submission) {
  const data = submission?.data ?? {};
  if (submission?.type === "news") {
    return {
      slug: data.slug,
      title: data.title,
      date: data.date,
      category: data.category,
      author: data.author,
      featured: Boolean(data.featured)
    };
  }
  if (submission?.type === "expense") {
    return {
      project: data.project,
      person: data.person || data.claimantName,
      date: data.date,
      amount: data.requestedTotalEUR || data.amount || 0
    };
  }
  if (submission?.type === "invoice") {
    return {
      invoiceNumber: data.invoiceNumber,
      client: data.client || data.clientName,
      invoiceDate: data.invoiceDate,
      dueDate: data.dueDate,
      amount: data.amount || 0,
      currency: data.currency || "EUR"
    };
  }
  return {};
}

async function submissionRelations(submissionId, database) {
  const [attachments, reviews] = await Promise.all([
    database.listAttachments(submissionId),
    database.listReviews(submissionId)
  ]);
  return { attachments, reviews };
}

async function summarizeSubmission(submission, database, detailed = false, relations = null) {
  const { attachments: storedAttachments, reviews } = relations ?? await submissionRelations(submission.id, database);
  const attachments = storedAttachments.map((attachment) => ({
    id: attachment.id,
    name: attachment.originalName,
    mimeType: attachment.mimeType,
    kind: attachment.kind,
    size: attachment.size,
    createdAt: attachment.createdAt,
    downloadUrl: `/api/staff/attachments/${attachment.id}/download`
  }));
  return {
    ...submission,
    data: detailed ? submission.data : submissionSummaryData(submission),
    attachments,
    reviews: detailed ? reviews : reviews.slice(0, 1)
  };
}

function newsStage(response, stage) {
  if (response.locals.newsOperation) response.locals.newsStage = stage;
}

function newsFailure(response) {
  const operation = response.locals.newsOperation;
  if (!operation) return null;
  return {
    ok: false,
    error: {
      create: "NEWS_CREATE_FAILED", save: "NEWS_SAVE_FAILED",
      submit: "NEWS_SUBMIT_FAILED", image: "NEWS_IMAGE_UPLOAD_FAILED"
    }[operation],
    message: operation === "image" ? "Image upload failed."
      : operation === "submit" ? "Unable to submit the news article. Please try again."
      : "Unable to save the news article. Please try again.",
    ...(operation === "image" ? { field: "image" } : {}),
    stage: response.locals.newsStage || "database"
  };
}

function validationResponse(response, error) {
  if (error?.code === "23505" && error?.constraint === "submissions_news_slug_unique") {
    response.status(409).json({ error: "NEWS_SLUG_CONFLICT" });
    return true;
  }
  const knownCodes = new Set([
    "INVALID_SUBMISSION_TYPE",
    "VALIDATION_ERROR",
    "INCOMPLETE_SUBMISSION",
    "PRIMARY_ATTACHMENT_REQUIRED",
    "FILE_REQUIRED",
    "FILE_TOO_LARGE",
    "FILE_TYPE_NOT_ALLOWED",
    "FILE_EXTENSION_MISMATCH",
    "FILE_SIZE_MISMATCH",
    "BLOB_NOT_CONFIGURED",
    "BLOB_NOT_FOUND",
    "BLOB_NOT_PRIVATE",
    "BLOB_PATH_INVALID",
    "BLOB_PATH_MISMATCH",
    "BLOB_READ_FAILED",
    "BLOB_INTEGRITY_FAILED",
    "BLOB_CLEANUP_REQUIRED",
    "INVALID_ATTACHMENT_STATE",
    "AI_UNAVAILABLE",
    "AI_PROVIDER_FAILED",
    "AI_EMPTY_RESPONSE",
    "AI_INVALID_RESPONSE",
    "AI_INCOMPLETE_RESPONSE",
    "AI_FACT_GUARD_REJECTED",
    "DOCUMENT_VALIDATION_ERROR",
    "DOCUMENT_TEMPLATE_UNAVAILABLE",
    "INVALID_WORKFLOW_STATE",
    "SUBMISSION_DELIVERY_FAILED",
    "SUBMISSION_IN_PROGRESS",
    "SUBMISSION_SCHEMA_NOT_READY",
    "SUBMISSION_DELIVERY_UNCERTAIN",
    "SUBMISSION_DELIVERY_PENDING",
    "REIMBURSEMENT_RECIPIENT_NOT_ALLOWED",
    "INVOICE_ARCHIVE_FAILED",
    "NEWS_SLUG_CONFLICT",
    "NEWS_EXPORT_INVALID",
    "GITHUB_NETWORK_ERROR",
    "GITHUB_AUTHENTICATION_FAILED",
    "GITHUB_REPOSITORY_NOT_FOUND",
    "GITHUB_NEWS_FILE_INVALID",
    "GITHUB_DIRECT_COMMIT_REJECTED",
    "GITHUB_RATE_LIMITED",
    "GITHUB_CONFLICT",
    "GITHUB_PUBLISH_FAILED",
    "GITHUB_PUBLISHING_DISABLED",
    "IDEMPOTENCY_KEY_CONFLICT"
  ]);
  if (!knownCodes.has(error.code)) return false;
  const status = error.status || (userValidationCodes.has(error.code)
    ? 422
    : error.code === "SUBMISSION_DELIVERY_FAILED"
    ? 502
    : ["AI_EMPTY_RESPONSE", "AI_INVALID_RESPONSE", "AI_INCOMPLETE_RESPONSE"].includes(error.code)
    ? 502
    : ["AI_UNAVAILABLE", "DOCUMENT_TEMPLATE_UNAVAILABLE", "BLOB_INTEGRITY_FAILED"].includes(error.code)
    ? 503
    : ["INVALID_WORKFLOW_STATE", "NEWS_SLUG_CONFLICT"].includes(error.code)
      ? 409
      : 400);
  const payload = { error: error.code };
  if (userValidationCodes.has(error.code)) {
    payload.message = "Dokumendis on parandamist vajavaid välju.";
    payload.fields = userValidationIssues(error);
    const urlIssue = payload.fields.find((issue) =>
      newsUrlValidationMessages[issue.field] === issue.message);
    if (urlIssue) {
      payload.field = urlIssue.field;
      payload.message = urlIssue.message;
    }
  } else {
    if (Array.isArray(error.fields)) payload.fields = error.fields;
    if (Array.isArray(error.issues)) payload.issues = error.issues;
  }
  if (response.locals.newsOperation) {
    payload.ok = false;
    payload.stage = userValidationCodes.has(error.code) ? "validation"
      : error.code === "SUBMISSION_SCHEMA_NOT_READY" ? "schema"
      : response.locals.newsStage || "database";
    if (response.locals.newsOperation === "image" && !userValidationCodes.has(error.code)) {
      payload.field = "image";
      payload.message = "Image upload failed.";
    }
  }
  response.status(status).json(payload);
  return true;
}

function createLimiter({ windowMs, limit, prefix }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator(request) {
      return `${prefix}:${request.user?.id ?? ipKeyGenerator(request.ip)}`;
    },
    handler(_request, response) {
      response.status(429).json({ error: "TOO_MANY_REQUESTS" });
    }
  });
}

function submissionDeliveryError(cause) {
  const error = new Error("The expense submission could not be delivered.", { cause });
  error.code = "SUBMISSION_DELIVERY_FAILED";
  error.status = 502;
  return error;
}

function expenseDeliveryKey(submission) {
  return `${Number(submission?.revision) || 0}:${String(submission?.updatedAt || "")}`;
}

async function reconcileBlobStorage({ config, database, limit = 25 }) {
  const cutoff = new Date(Date.now() - 30 * 60_000).toISOString();
  const [abandoned, deletePending] = await Promise.all([
    database.listPendingAttachmentsBefore(cutoff, limit),
    database.listDeletePendingAttachments(limit)
  ]);
  let removed = 0;
  let remaining = 0;
  for (const attachment of [...abandoned, ...deletePending]) {
    // SQLite imports remain pending until the explicit Blob transfer script
    // assigns a pathname. Reconciliation must never discard those records.
    if (!attachment.blobPathname) continue;
    try {
      await deleteStoredFile({ config, attachment });
      await database.deleteAttachment(attachment.id);
      removed += 1;
    } catch {
      remaining += 1;
    }
  }
  return { removed, remaining };
}

/** Kuluaruanne main PDF and its standard file name. */
async function renderExpensePdf(input) {
  const model = expenseDocumentModel(input);
  return { buffer: await generateExpensePdf(model), filename: `${model.fileBase}.pdf`, model };
}

export function createStaffApp({
  config,
  database,
  background = waitUntil,
  mailService = createMailService(config),
  aiAssistant = createAiAssistant(config),
  driveArchiveService = createDriveArchiveService(config),
  documentGenerator = generateSubmissionDocument,
  expensePdfGenerator = renderExpensePdf,
  clientUploadGrantCreator = createClientUploadGrant,
  clientUploadedFileVerifier = verifyClientUploadedFile,
  privateAttachmentReader = readPrivateAttachment,
  privateAttachmentOpener = openPrivateAttachment,
  newsPublisher = config.environment === "test" && (!config.githubToken || !config.githubRepository)
    ? {
        publish: async () => ({ published: true, unchanged: false, operation: "add", commitSha: "test-commit" }),
        remove: async () => ({ removed: true, unchanged: false, commitSha: "test-commit" })
      }
    : createGitHubNewsPublisher(config, {
      loadPublishedArticles: () => publishedArticlesForReconciliation(database, config.publicSiteOrigin)
    }),
  contentFilePublisher = config.environment === "test" && (!config.githubToken || !config.githubRepository)
    ? { write: async () => ({ unchanged: false, commitSha: "test-commit" }) }
    : createGitHubFilePublisher(config, PARTNERS_FILE),
  siteContentPublisher = config.environment === "test" && (!config.githubToken || !config.githubRepository)
    ? { write: async () => ({ unchanged: false, commitSha: "test-commit" }) }
    : createGitHubFilePublisher(config, SITE_CONTENT_FILE),
  contentBlobClient = undefined
}) {
  const app = express();
  // One recipient policy for every financial email (see finance-recipients.js).
  const financeRecipients = mailService.recipients ?? financeRecipientPolicy(config);
  const notifyInvoice = createInvoiceNotifier({ database, mailService, recipients: financeRecipients });
  async function notifyLegacyInvoice(submission, actor, { docx: downloadedDocx = undefined, generatedPdf = undefined } = {}) {
    try {
      const { record, buffer } = generatedPdf || await generateLegacyInvoicePdf(submission);
      const docx = downloadedDocx || (await documentGenerator('invoice', submission.data)).buffer;
      await notifyInvoice(record, { pdf: buffer, docx }, actor, true);
    } catch (error) {
      console.error('legacy_invoice_copy_failed', safeOperationalError(error, 'INVOICE_COPY_FAILED'));
    }
  }
  const auth = createAuth({ config, database });
  const ai = aiAssistant;
  const upload = createUploadMiddleware(config);
  const authLimiter = createLimiter({ windowMs: 15 * 60_000, limit: 30, prefix: "auth" });
  const mutationLimiter = createLimiter({ windowMs: 15 * 60_000, limit: 180, prefix: "write" });
  const uploadLimiter = createLimiter({ windowMs: 10 * 60_000, limit: 40, prefix: "upload" });
  const aiLimiter = createLimiter({ windowMs: 10 * 60_000, limit: 12, prefix: "ai" });
  const publicMediaLimiter = createLimiter({ windowMs: 15 * 60_000, limit: 300, prefix: "public-media" });
  const permissionContext = Object.freeze({ invoiceCreatorEmail: config.invoiceCreatorEmail });
  const reimbursementRecipientMap = config.reimbursementRecipients instanceof Map
    ? config.reimbursementRecipients
    : new Map();

  async function prepareNewsData(data) {
    const localized = await ai.prepareNews({
      title: data.title,
      summary: data.summary || data.excerpt || "",
      content: data.content,
      imageAlt: data.imageAlt || ""
    });
    const source = localized[localized.sourceLanguage];
    return validateSubmissionData("news", {
      ...data,
      language: localized.sourceLanguage,
      title: source.title,
      summary: source.summary,
      excerpt: source.summary,
      content: source.content,
      imageAlt: source.imageAlt,
      translations: Object.fromEntries(["et", "ru", "en"].map((language) => [language, {
        title: localized[language].title,
        excerpt: localized[language].summary,
        content: localized[language].content,
        imageAlt: localized[language].imageAlt,
        displayDate: ""
      }]))
    }, { final: true });
  }

  function availableReimbursementRecipients(user) {
    if (reimbursementRecipientMap.size > 0) {
      return [...reimbursementRecipientMap].map(([email, name]) => ({ email, name }));
    }
    return user?.email ? [{ email: String(user.email).trim().toLowerCase(),
      name: String(user.name || user.email).trim() }] : [];
  }

  function reimbursementRecipientError() {
    return Object.assign(new Error("The reimbursement recipient is not approved."), {
      code: "REIMBURSEMENT_RECIPIENT_NOT_ALLOWED",
      status: 422,
      fields: [{ field: "reimbursementRecipientEmail", message: "Vali kinnitatud hüvitise saaja." }]
    });
  }

  function selectedReimbursementRecipient(value, user) {
    const requested = currentEmail(value);
    const ownEmail = currentEmail(user?.email);
    if (reimbursementRecipientMap.size === 0) {
      if (!requested || requested === ownEmail) {
        return { email: ownEmail, name: String(user?.name || user?.email || "").trim() };
      }
      throw reimbursementRecipientError();
    }
    const email = requested || (reimbursementRecipientMap.has(ownEmail) ? ownEmail : "");
    const name = reimbursementRecipientMap.get(email);
    if (!email || !name) throw reimbursementRecipientError();
    return { email, name };
  }

  function submissionReimbursementRecipient(submission) {
    if (!submission?.reimbursementRecipientEmail) {
      return {
        email: String(submission?.creatorEmail || "").trim().toLowerCase(),
        name: String(submission?.creatorName || submission?.creatorEmail || "").trim()
      };
    }
    const email = String(submission.reimbursementRecipientEmail).trim().toLowerCase();
    const currentName = reimbursementRecipientMap.get(email);
    if (reimbursementRecipientMap.size > 0 && !currentName) {
      throw reimbursementRecipientError();
    }
    return {
      email,
      name: String(currentName || submission.reimbursementRecipientName || email).trim()
    };
  }

  // The official expense report number (KA-<first 8 of the record UUID>) is
  // generated by the server. Client input can never set or replace it. A
  // number already stored on a record (historical/imported reports, written
  // directly by the import scripts) is preserved unchanged.
  function protectOfficialNumber(type, data, existing = null) {
    if (type !== "expense") return data;
    const { documentNumber: _clientNumber, number: _clientLegacyNumber, ...rest } = data;
    // "" (the schema default) means "use the generated KA number".
    return { ...rest, documentNumber: String(existing?.data?.documentNumber || "").trim() };
  }

  function prepareSubmissionInput(type, input, user, existing = null) {
    let data = protectOfficialNumber(type, validateSubmissionData(type, input ?? {}), existing);
    if (type !== "expense") return { data };
    const recipient = selectedReimbursementRecipient(data.reimbursementRecipientEmail, user);
    data = {
      ...data,
      reimbursementRecipientEmail: recipient.email,
      person: recipient.name
    };
    return { data, recipient };
  }

  async function withEditableSubmission(request, response, submissionId, work) {
    return database.withSubmissionLock(submissionId, async () => {
      const submission = await database.getSubmission(submissionId);
      if (!submission) return response.status(404).json({ error: "NOT_FOUND" });
      if (submission.type === "news" && request.route?.path?.includes("/attachments")) {
        response.locals.newsOperation = "image";
        newsStage(response, "database");
      }
      if (!canEditSubmission(request.user, submission, permissionContext)) {
        return response.status(403).json({ error: "FORBIDDEN" });
      }
      if (submission.type === "expense") {
        const delivery = await database.getExpenseDeliveryState(submission.id);
        if (delivery !== "ready") {
          // The browser saves before submit. Preserve an identical retry so a
          // delivered expense can finish its database transition after a reload.
          if (request.method === "PATCH" && isDeepStrictEqual(
            submission.data,
            protectOfficialNumber(submission.type, validateSubmissionData(submission.type, request.body?.data ?? {}), submission)
          )) {
            return response.json({ item: await summarizeSubmission(submission, database, true) });
          }
          return response.status(409).json({ error: delivery === "sent"
            ? "SUBMISSION_DELIVERY_PENDING" : "SUBMISSION_DELIVERY_UNCERTAIN" });
        }
      }
      return work(submission);
    });
  }

  function validateNewsImageReferences(data, attachments) {
    const ready = (id, primary) => attachments.some((attachment) => attachment.id === id &&
      (attachment.kind === "primary") === primary && attachment.mimeType?.startsWith("image/") &&
      (!attachment.storageStatus || attachment.storageStatus === "ready"));
    if ((data.mainImageAttachmentId && !ready(data.mainImageAttachmentId, true)) ||
      (data.additionalImageAttachmentIds || []).some((id) => !ready(id, false))) {
      throw Object.assign(new Error("A selected news image is not available."), {
        code: "VALIDATION_ERROR", fields: [{ field: "image", reason: "invalid" }]
      });
    }
  }

  async function auditSafely(entry, logMessage = "Completed operation could not be audited:") {
    try {
      await database.audit(entry);
      return true;
    } catch (error) {
      console.error(logMessage, safeOperationalError(error, "AUDIT_FAILED"));
      return false;
    }
  }

  function logExpenseStage(submissionId, stage, status, metadata = {}) {
    if (config.environment === "test") return;
    console.info("Expense submission stage:", { submissionId, stage, status, ...metadata });
  }

  function safeDrivePreparationError(error, fallback) {
    return safeOperationalError(
      error?.driveArchiveCode
        ? { code: error.driveArchiveCode, name: error.name }
        : error,
      fallback
    );
  }

  // Settings outages or a database without migration 015 fall back to the
  // conservative defaults instead of blocking expense work.
  async function loadExpensePolicy() {
    try {
      const saved = typeof database.getFinancialSettings === "function"
        ? await database.getFinancialSettings() : null;
      return expensePolicy(saved?.config?.expense);
    } catch (error) {
      console.error("Expense policy could not be loaded:", safeOperationalError(error, "EXPENSE_POLICY_UNAVAILABLE"));
      return expensePolicy();
    }
  }

  // A receipt (same number and gross amount) may be claimed by only one
  // report, unless the row declares the part already reimbursed elsewhere.
  // The response names the row only, never the other report or its author.
  async function assertExpenseDocumentsNotClaimed(submissionId, items = []) {
    if (typeof database.listClaimedExpenseItems !== "function") return;
    const claimed = new Set((await database.listClaimedExpenseItems(submissionId))
      .map(({ item }) => expenseDocumentKey(item)).filter(Boolean));
    const fields = items.flatMap((item, index) => {
      const key = expenseDocumentKey(item);
      return key && claimed.has(key) && !(Number(item.previouslyReimbursedEUR) > 0)
        ? [{ field: `items.${index}.documentNumber`, reason: "duplicate_other_report" }] : [];
    });
    if (fields.length) {
      throw Object.assign(new Error("An expense document was already submitted."), {
        code: "INCOMPLETE_SUBMISSION", status: 422, fields
      });
    }
  }

  const isContainer = (attachment) => attachment?.mimeType === ASICE_MIME;

  // The exact files a DigiDoc container must hold for this report revision:
  // the main PDF and every uploaded document under its standard name.
  async function expenseSigningFiles(submission, attachments) {
    const policy = await loadExpensePolicy();
    const documents = attachments.filter((attachment) => !isContainer(attachment) &&
      (!attachment.storageStatus || attachment.storageStatus === "ready"));
    const pdf = await expensePdfGenerator({
      data: submission.data, submission, attachments: documents,
      recipient: submissionReimbursementRecipient(submission), approver: policy.approver
    });
    const names = expenseAttachmentNames(expenseReportNumber(submission.data, submission),
      submission.data?.items, documents);
    const files = [{ name: pdf.filename, content: pdf.buffer, mimeType: PDF_CONTENT_TYPE }];
    for (const attachment of documents) {
      const opened = await privateAttachmentReader({ config, attachment });
      files.push({ name: names.get(attachment.id), content: opened.buffer, mimeType: attachment.mimeType });
    }
    return { fileBase: pdf.filename.replace(/\.pdf$/, ""), reportFile: pdf.filename, files, policy };
  }

  /**
   * Structural check of the newest uploaded container. Never a signature
   * validity verdict: see src/asice.js.
   */
  async function expenseContainerCheck(submission, attachments) {
    const container = attachments.filter((attachment) => isContainer(attachment) &&
      (!attachment.storageStatus || attachment.storageStatus === "ready")).at(-1);
    const signing = await expenseSigningFiles(submission, attachments);
    if (!container) return { status: "missing", signing };
    const opened = await privateAttachmentReader({ config, attachment: container });
    const result = inspectAsice(opened.buffer, {
      reportFile: signing.reportFile,
      files: signing.files.map((file) => ({
        name: file.name, sha256: createHash("sha256").update(file.content).digest("hex")
      }))
    });
    return {
      status: result.structureOk ? "structure_ok" : "issues",
      container, signing, signatureCount: result.signatureCount,
      issues: result.issues.map((issue) => ({ ...issue, message: containerIssueMessage(issue) }))
    };
  }

  async function prepareExpensePackage(submission, attachments) {
    const reimbursementRecipient = submissionReimbursementRecipient(submission);
    const policy = await loadExpensePolicy();
    let generated;
    let generatedPdf;
    try {
      generated = await documentGenerator("expense", submission.data, {
        submission,
        attachments,
        creator: { name: submission.creatorName, email: submission.creatorEmail },
        reimbursementRecipient,
        approver: policy.approver
      });
      generatedPdf = await expensePdfGenerator({
        data: submission.data, submission, attachments,
        recipient: reimbursementRecipient, approver: policy.approver
      });
    } catch (error) {
      if (error && typeof error === "object") error.expenseStage = "document-generation";
      throw error;
    }
    const generatedBytes = /** @type {unknown} */ (generated?.buffer);
    const generatedBuffer = Buffer.isBuffer(generatedBytes)
      ? generatedBytes
      : generatedBytes instanceof Uint8Array
        ? Buffer.from(generatedBytes)
        : null;
    if (!generatedBuffer?.length || !generated?.filename || !generated?.contentType) {
      throw Object.assign(new Error("The generated expense document is invalid."), {
        code: "DOCUMENT_GENERATION_INVALID",
        driveArchiveCode: "DRIVE_GENERATED_DOCUMENT_INVALID",
        expenseStage: "document-generation"
      });
    }
    logExpenseStage(submission.id, "document-generation", "complete");

    // The PDF is the main document to sign; it comes first in mail and Drive.
    const mailAttachments = [];
    const archiveFiles = [];
    if (generatedPdf?.buffer?.length && generatedPdf.filename) {
      mailAttachments.push({ filename: generatedPdf.filename, contentType: PDF_CONTENT_TYPE, content: generatedPdf.buffer });
      archiveFiles.push({ itemKey: "generated-pdf", filename: generatedPdf.filename,
        contentType: PDF_CONTENT_TYPE, content: Buffer.from(generatedPdf.buffer) });
    }
    mailAttachments.push({
      filename: generated.filename,
      contentType: generated.contentType,
      content: generatedBuffer
    });
    archiveFiles.push({
      itemKey: "generated-document",
      filename: generated.filename,
      contentType: generated.contentType,
      content: Buffer.from(generatedBuffer)
    });
    // Same names as inside the DigiDoc container; a signed container itself
    // shares the report's base name.
    const standardNames = expenseAttachmentNames(expenseReportNumber(submission.data, submission),
      submission.data?.items, attachments.filter((attachment) => !isContainer(attachment)));
    const containerName = (generatedPdf?.filename || generated.filename).replace(/\.(pdf|docx)$/, ".asice");
    for (const attachment of attachments) {
      let opened;
      try {
        opened = await privateAttachmentReader({ config, attachment });
      } catch (error) {
        if (error && typeof error === "object") {
          error.driveArchiveCode = "DRIVE_ATTACHMENT_DOWNLOAD_FAILED";
        }
        throw error;
      }
      if (!Buffer.isBuffer(opened?.buffer) || opened.buffer.length === 0) {
        throw Object.assign(new Error("A private attachment returned invalid content."), {
          code: "BLOB_READ_FAILED",
          driveArchiveCode: "DRIVE_ATTACHMENT_BODY_INVALID"
        });
      }
      // Standard name only; the file content is passed on unchanged.
      const filename = isContainer(attachment)
        ? containerName : standardNames.get(attachment.id) || attachment.originalName;
      mailAttachments.push({
        filename,
        contentType: attachment.mimeType,
        content: opened.buffer
      });
      archiveFiles.push({
        itemKey: `attachment:${attachment.id}`,
        filename,
        contentType: attachment.mimeType,
        content: Buffer.from(opened.buffer)
      });
    }
    if (generatedPdf?.buffer?.length && !attachments.some(isContainer)) {
      const unsignedFiles = mailAttachments
        .filter((entry) => entry.filename !== generated.filename)
        .map((entry) => ({ name: entry.filename, content: entry.content, mimeType: entry.contentType }));
      mailAttachments.push({
        filename: containerName,
        contentType: ASICE_MIME,
        content: buildUnsignedAsice(unsignedFiles)
      });
    }
    const zip = buildExpenseZip({
      fileBase: generatedPdf?.filename?.replace(/\.pdf$/, "") || generated.filename.replace(/\.docx$/, ""),
      reportNumber: expenseReportNumber(submission.data, submission),
      // Contact line only; addresses typed into the form are never recipients.
      submitterEmail: submission.creatorEmail,
      financeMailbox: config.financeNotificationEmail,
      copyEmails: config.financeCopyEmails?.expense || [],
      files: mailAttachments
    });
    logExpenseStage(submission.id, "prepare", "complete", {
      attachmentCount: mailAttachments.length,
      mailPackage: zip.filename
    });
    return { mailAttachments: [zip], archiveFiles };
  }

  async function attemptExpenseDriveArchive(submission, archiveFiles, user, ipHash) {
    if (!driveArchiveService.enabled) return null;
    try {
      const sourceFingerprint = archiveFingerprint(submission, archiveFiles);
      const existing = await database.getDriveArchive(submission.id);
      if (existing?.status === "complete" && existing.folderUrl &&
          existing.sourceFingerprint === sourceFingerprint) return existing.folderUrl;
      const archived = await driveArchiveService.archiveExpense({
        submission,
        submitterEmail: user.email,
        recipientEmail: submissionReimbursementRecipient(submission).email,
        files: archiveFiles
      });
      try {
        await database.recordDriveArchive({
          submissionId: submission.id,
          parentFolderId: archived.parentFolderId,
          sourceFingerprint,
          folderId: archived.folderId,
          folderUrl: archived.folderUrl,
          status: "complete",
          archivedAt: archived.archivedAt
        });
      } catch (error) {
        throw Object.assign(new Error("Drive archive completion state could not be written."), {
          code: "DRIVE_ARCHIVE_STATE_WRITE_FAILED",
          cause: error
        });
      }
      await auditSafely({
        user,
        action: "EXPENSE_DRIVE_ARCHIVED",
        targetType: "expense",
        targetId: submission.id,
        metadata: { fileCount: archived.fileCount },
        ipHash
      }, "Expense Drive archive success could not be audited:");
      logExpenseStage(submission.id, "drive_archive", "complete", {
        fileCount: archived.fileCount
      });
      return archived.folderUrl;
    } catch (error) {
      const safe = safeOperationalError(error, "DRIVE_ARCHIVE_FAILED");
      console.error("Expense Drive archival failed:", {
        submissionId: submission.id,
        stage: "drive_archive",
        code: safe.code,
        message: "Google Drive archival did not complete."
      });
      try {
        await database.recordDriveArchive({
          submissionId: submission.id,
          status: safe.code === "DRIVE_FOLDER_NOT_CONFIGURED" ? "not_configured" : "failed",
          errorCode: safe.code
        });
      } catch (databaseError) {
        console.error("Expense Drive archive state write failed:", {
          submissionId: submission.id,
          stage: "drive_archive",
          ...safeOperationalError(databaseError, "DRIVE_ARCHIVE_STATE_FAILED")
        });
      }
      await auditSafely({
        user,
        action: "EXPENSE_DRIVE_ARCHIVE_FAILED",
        targetType: "expense",
        targetId: submission.id,
        metadata: { code: safe.code },
        ipHash
      }, "Expense Drive archive failure could not be audited:");
      return null;
    }
  }

  async function attemptInvoiceDriveArchive(submission, document, user, ipHash) {
    try {
      const sourceFingerprint = archiveFingerprint(submission);
      const existing = await database.getInvoiceDriveArchive(submission.id);
      if (existing?.status === "complete" && existing.fileUrl &&
          existing.sourceFingerprint === sourceFingerprint) return existing.fileUrl;
      const bytes = document?.buffer;
      const buffer = Buffer.isBuffer(bytes)
        ? bytes
        : bytes instanceof Uint8Array ? Buffer.from(bytes) : null;
      if (!buffer?.length || !document?.filename || !document?.contentType) {
        throw Object.assign(new Error("The generated invoice document is invalid."), {
          code: "DRIVE_GENERATED_DOCUMENT_INVALID"
        });
      }
      const archived = await driveArchiveService.archiveInvoice({
        submission,
        file: {
          itemKey: "issued-invoice",
          filename: document.filename,
          contentType: document.contentType,
          content: Buffer.from(buffer)
        }
      });
      try {
        await database.recordInvoiceDriveArchive({
          submissionId: submission.id,
          fileId: archived.fileId,
          sourceFingerprint,
          fileUrl: archived.fileUrl,
          status: "complete",
          archivedAt: archived.archivedAt
        });
      } catch (error) {
        throw Object.assign(new Error("Invoice archive completion state could not be written."), {
          code: "DRIVE_ARCHIVE_STATE_WRITE_FAILED",
          cause: error
        });
      }
      await auditSafely({
        user,
        action: "INVOICE_DRIVE_ARCHIVED",
        targetType: "invoice",
        targetId: submission.id,
        ipHash
      }, "Invoice Drive archive success could not be audited:");
      return archived.fileUrl;
    } catch (error) {
      const safe = safeOperationalError(error, "DRIVE_ARCHIVE_FAILED");
      console.error("Invoice Drive archival failed:", {
        submissionId: submission.id,
        stage: "drive_archive",
        code: safe.code,
        message: "Google Drive archival did not complete."
      });
      try {
        await database.recordInvoiceDriveArchive({
          submissionId: submission.id,
          status: safe.code === "DRIVE_INVOICE_FOLDER_NOT_CONFIGURED" ? "not_configured" : "failed",
          errorCode: safe.code
        });
      } catch (databaseError) {
        console.error("Invoice Drive archive state write failed:", {
          submissionId: submission.id,
          stage: "drive_archive",
          ...safeOperationalError(databaseError, "DRIVE_ARCHIVE_STATE_WRITE_FAILED")
        });
      }
      await auditSafely({
        user,
        action: "INVOICE_DRIVE_ARCHIVE_FAILED",
        targetType: "invoice",
        targetId: submission.id,
        metadata: { code: safe.code },
        ipHash
      }, "Invoice Drive archive failure could not be audited:");
      throw Object.assign(new Error("Invoice Drive archival did not complete."), {
        code: "INVOICE_ARCHIVE_FAILED",
        status: 503
      });
    }
  }

  async function retryCompletedExpenseArchive(submission, user, ipHash) {
    if (!driveArchiveService.enabled) return;
    try {
      const existing = await database.getDriveArchive(submission.id);
      if (existing?.status === "complete") return;
      const attachments = await database.listAttachments(submission.id);
      const preparedPackage = await prepareExpensePackage(submission, attachments);
      await attemptExpenseDriveArchive(submission, preparedPackage.archiveFiles, user, ipHash);
    } catch (error) {
      console.error("Expense Drive archive retry preparation failed:", {
        submissionId: submission.id,
        stage: "drive_archive",
        ...safeDrivePreparationError(error, "DRIVE_ARCHIVE_PREPARE_FAILED")
      });
    }
  }

  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", config.trustProxy);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        connectSrc: ["'self'", "https://blob.vercel-storage.com", "https://*.blob.vercel-storage.com"],
        fontSrc: ["'self'", "data:"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        // The News form explicitly supports HTTPS image URLs as well as uploads.
        imgSrc: ["'self'", "https:", "data:", "blob:"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        upgradeInsecureRequests: config.production ? [] : null
      }
    },
    crossOriginEmbedderPolicy: false,
    hsts: config.production ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    referrerPolicy: { policy: "no-referrer" }
  }));
  app.use((request, response, next) => {
    response.set("Permissions-Policy", "camera=(), geolocation=(), microphone=(), payment=(), usb=()");
    if (request.path.startsWith("/admin") || request.path.startsWith("/api/staff")) {
      response.set("Cache-Control", "no-store, max-age=0");
      response.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    }
    next();
  });
  app.use(express.json({ limit: "256kb", strict: true }));
  // Published image requests have their own publication/attachment checks below.
  // Avoid a session lookup/write for every image requested by a signed-in member.
  app.use((request, response, next) => (
    request.path.startsWith('/api/staff/public/news/') || request.path.startsWith('/api/staff/public/media/')
  ) ? next() : auth.optionalSession(request, response, next));

  app.use("/assets", express.static(sharedAssetsDirectory, {
    dotfiles: "deny",
    etag: !config.production,
    fallthrough: false,
    index: false,
    maxAge: config.production ? "1h" : 0
  }));
  sharedPublicFiles.forEach((filePath, route) => {
    app.get(route, (_request, response) => response.sendFile(filePath));
  });

  app.get("/healthz", (_request, response) => response.json({ ok: true }));
  app.get("/api/staff/health", asyncRoute(async (_request, response) => {
    try {
      await database.healthCheck();
      await database.assertSubmissionSchema();
      await database.assertReimbursementRecipientSchema?.();
      await database.assertInvoiceDriveArchiveSchema?.();
      response.json({ ok: true, database: "ok",
        ...(config.deploymentEnvironment === "preview" ? { deployment: deploymentSafetySummary(config) } : {}) });
    } catch {
      response.status(503).json({ ok: false, database: "unavailable" });
    }
  }));
  app.get("/api/staff/auth/google", authLimiter, asyncRoute(auth.beginGoogleLogin));
  app.get("/api/staff/auth/google/callback", authLimiter, asyncRoute(auth.completeGoogleLogin));
  app.get("/api/staff/session", asyncRoute(async (request, response) => {
    const payload = auth.sessionPayload(request);
    if (payload.authenticated) {
      payload.permissions = permissionsForUser(request.user, permissionContext);
      payload.financialAccess = database.hasFinancialAccess ? await database.hasFinancialAccess(request.user.id) : false;
      payload.aiAvailable = ai.available;
      payload.aiReceiptExtractionAvailable = Boolean(ai.available && config.aiReceiptExtractionEnabled);
      payload.documentTemplates = getDocumentTemplateAvailability();
      payload.reimbursementRecipients = availableReimbursementRecipients(request.user);
      const policy = await loadExpensePolicy();
      payload.expensePolicy = {
        projects: policy.projects.filter((project) => project.active)
          .map(({ code, name }) => ({ code, name, label: expenseProjectLabel({ code, name }) })),
        rules: policy.rules
      };

    }
    response.json(payload);
  }));

  app.get(
    "/api/staff/public/news/:submissionId/attachments/:attachmentId",
    publicMediaLimiter,
    asyncRoute(async (request, response, next) => {
      const [submission, attachment] = await Promise.all([
        database.getSubmission(request.params.submissionId),
        database.getAttachment(request.params.attachmentId)
      ]);
      if (
        !submission ||
        submission.type !== "news" ||
        submission.status !== "PUBLISHED" ||
        !attachment ||
        attachment.submissionId !== submission.id
      ) {
        return response.status(404).json({ error: "NOT_FOUND" });
      }
      let opened;
      try {
        opened = await privateAttachmentOpener({ config, attachment });
      } catch {
        return response.status(404).json({ error: "NOT_FOUND" });
      }
      if (!opened || opened.statusCode !== 200 || !opened.stream) {
        return response.status(404).json({ error: "NOT_FOUND" });
      }
      if (request.query.w !== undefined || request.query.format !== undefined) {
        const width = Number(request.query.w);
        const format = String(request.query.format || 'webp');
        if (![480, 960, 1440].includes(width) || !['webp','avif'].includes(format) || !attachment.mimeType.startsWith('image/')) {
          await opened.stream.cancel();
          return response.status(400).json({ error: 'INVALID_IMAGE_VARIANT' });
        }
        try {
          const { responsivePublicImage } = await import('./public-image.js');
          const buffer = await responsivePublicImage(opened, width, format);
          return response.set({ 'Content-Type': `image/${format}`, 'Cache-Control': 'public, max-age=3600, s-maxage=86400', 'X-Content-Type-Options': 'nosniff' }).send(buffer);
        } catch (error) {
          // A cold gallery can exceed the decoder queue. Preserve a working
          // image by streaming its original bytes instead of returning a 503.
          if (error.code !== 'IMAGE_BUSY') return response.status(422).json({ error: 'IMAGE_PROCESSING_FAILED' });
        }
      }
      response.set({
        "Content-Type": attachment.mimeType,
        "Content-Length": String(opened.blob.size),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=3600, s-maxage=86400, immutable"
      });
      const stream = Readable.fromWeb(opened.stream);
      stream.once("error", next);
      response.once("close", () => stream.destroy());
      stream.pipe(response);
    })
  );
  // Media library images are public website assets (partner logos, photos).
  // Only rows of media_assets are served here; submission and finance
  // attachments are never reachable through this route.
  app.get(
    "/api/staff/public/media/:id",
    publicMediaLimiter,
    asyncRoute(async (request, response, next) => {
      if (!/^[0-9a-f-]{36}$/i.test(request.params.id)) return response.status(404).json({ error: "NOT_FOUND" });
      const media = await database.getMedia(request.params.id);
      if (!media) return response.status(404).json({ error: "NOT_FOUND" });
      let opened;
      try {
        opened = await privateAttachmentOpener({ config, attachment: media, ...(contentBlobClient ? { blobClient: contentBlobClient } : {}) });
      } catch {
        return response.status(404).json({ error: "NOT_FOUND" });
      }
      if (!opened || opened.statusCode !== 200 || !opened.stream) {
        return response.status(404).json({ error: "NOT_FOUND" });
      }
      // Replacing a file keeps its URL, so caches are short and revalidated by ETag.
      const cacheControl = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
      response.set("ETag", `"${media.sha256.slice(0, 32)}"`);
      if (request.query.w !== undefined || request.query.format !== undefined) {
        const width = Number(request.query.w);
        const format = String(request.query.format || "webp");
        if (![480, 960, 1440].includes(width) || !["webp", "avif"].includes(format)) {
          await opened.stream.cancel();
          return response.status(400).json({ error: "INVALID_IMAGE_VARIANT" });
        }
        try {
          const { responsivePublicImage } = await import("./public-image.js");
          const buffer = await responsivePublicImage(opened, width, format);
          return response.set({ "Content-Type": `image/${format}`, "Cache-Control": cacheControl, "X-Content-Type-Options": "nosniff" }).send(buffer);
        } catch (error) {
          if (error.code !== "IMAGE_BUSY") return response.status(422).json({ error: "IMAGE_PROCESSING_FAILED" });
        }
      }
      response.set({
        "Content-Type": media.mimeType,
        "Content-Length": String(opened.blob.size),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": cacheControl
      });
      const stream = Readable.fromWeb(opened.stream);
      stream.once("error", next);
      response.once("close", () => stream.destroy());
      stream.pipe(response);
    })
  );

  app.post("/api/staff/logout", auth.requireSession, auth.verifyCsrf, auth.logout);

  app.use("/api/staff", auth.requireSession);

  app.use("/api/staff/content", contentRoutes({
    config,
    database,
    auth,
    limiter: mutationLimiter,
    filePublisher: contentFilePublisher,
    siteContentPublisher,
    blobClient: contentBlobClient
  }));

  app.use("/api/staff/financial", financialRoutes({ database, auth, mailService, recipients: financeRecipients, background, limiter: mutationLimiter }));
  app.use('/api/staff/resignations', resignationRoutes({ database, auth, limiter: mutationLimiter }));

  app.get("/api/staff/submissions", asyncRoute(async (request, response) => {
    const scope = request.query.scope === "review" ? "review" : "mine";
    const type = request.query.type ? safeSubmissionType(String(request.query.type)) : null;
    if (request.query.type && !type) return response.status(400).json({ error: "INVALID_SUBMISSION_TYPE" });
    // stage=payment: approved expense reports waiting for a recorded payout.
    const paymentStage = scope === "review" && request.query.stage === "payment" &&
      canReviewType(request.user, "expense");
    const submissions = paymentStage
      ? await database.listReviewableSubmissions(["expense"], { type: "expense", statuses: ["APPROVED"] })
      : scope === "review"
      ? await database.listReviewableSubmissions(
          ["news", "expense", "invoice"].filter((entry) => canReviewType(request.user, entry)),
          { type }
        )
      : await database.listSubmissionsByCreator(request.user.id, { type });
    response.json({ items: await Promise.all(
      submissions.filter(submission => submission.type !== 'resignation').map((submission) => summarizeSubmission(submission, database))
    ) });
  }));

  app.post("/api/staff/submissions", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    const type = safeSubmissionType(request.body?.type);
    if (!type) return response.status(400).json({ error: "INVALID_SUBMISSION_TYPE" });
    if (type === "news") response.locals.newsOperation = "create";
    if (!canCreateType(request.user, type, permissionContext)) {
      return response.status(403).json({ error: "FORBIDDEN" });
    }
    try {
      newsStage(response, "validation");
      const { data, recipient } = prepareSubmissionInput(type, request.body?.data ?? {}, request.user);
      const idempotencyKey = type === "news" ? request.get("Idempotency-Key") : undefined;
      if (idempotencyKey && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
        return response.status(400).json({ error: "INVALID_IDEMPOTENCY_KEY" });
      }
      newsStage(response, "database");
      const submission = await database.createSubmission({
        type,
        creatorId: request.user.id,
        data,
        idempotencyKey: idempotencyKey?.toLowerCase(),
        reimbursementRecipientEmail: recipient?.email,
        reimbursementRecipientName: recipient?.name
      });
      await auditSafely({
        user: request.user,
        action: `${auditPrefix[type]}_CREATED`,
        targetType: type,
        targetId: submission.id,
        ipHash: auth.clientIpHash(request)
      });
      newsStage(response, "response");
      // A newly created news draft has no relations. Querying them after its
      // transaction commits can turn a successful create into a false failure.
      const relations = type === "news" && !submission.replayed ? { attachments: [], reviews: [] } : null;
      response.status(201).json({ item: await summarizeSubmission(submission, database, true, relations),
        replayed: Boolean(submission.replayed) });
    } catch (error) {
      if (!validationResponse(response, error)) throw error;
    }
  }));

  app.get("/api/staff/submissions/:id", asyncRoute(async (request, response) => {
    const submission = await database.getSubmission(request.params.id);
    if (!submission) return response.status(404).json({ error: "NOT_FOUND" });
    if (!canReadSubmission(request.user, submission, permissionContext)) {
      return response.status(404).json({ error: "NOT_FOUND" });
    }
    const item = await summarizeSubmission(submission, database, true);
    if (submission.type === "expense") {
      // The author sees when the report was paid; reviewers see the details.
      const { enabled, payment } = await readExpensePayment(submission.id).catch(() => ({ enabled: false, payment: null }));
      item.paymentsEnabled = enabled;
      item.payment = payment && (canReviewType(request.user, "expense") ? payment
        : { paidOn: payment.paidOn, amountCents: payment.amountCents });
    }
    response.json({ item });
  }));

  app.patch("/api/staff/submissions/:id", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    return withEditableSubmission(request, response, request.params.id, async (submission) => {
    if (submission.type === "news") response.locals.newsOperation = "save";
    try {
      newsStage(response, "validation");
      const preparedInput = prepareSubmissionInput(
        submission.type,
        request.body?.data ?? {},
        request.user,
        submission
      );
      const data = submission.type === "news" && submission.status === "PUBLISHED"
        ? { ...preparedInput.data, publicationPending: true }
        : preparedInput.data;
      const { recipient } = preparedInput;
      newsStage(response, "response");
      const relations = submission.type === "news" ? await submissionRelations(submission.id, database) : null;
      newsStage(response, "database");
      const updated = await database.updateSubmission({
        id: submission.id,
        userId: request.user.id,
        data,
        reimbursementRecipientEmail: recipient?.email,
        reimbursementRecipientName: recipient?.name
      });
      await auditSafely({
        user: request.user,
        action: `${auditPrefix[submission.type]}_UPDATED`,
        targetType: submission.type,
        targetId: submission.id,
        ipHash: auth.clientIpHash(request)
      });
      response.json({ item: await summarizeSubmission(updated, database, true, relations) });
    } catch (error) {
      if (!validationResponse(response, error)) throw error;
    }
    });
  }));

  app.post("/api/staff/submissions/:id/submit", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    const initial = await database.getSubmission(request.params.id);
    if (!initial) return response.status(404).json({ error: "NOT_FOUND" });
    if (initial.type === "news") response.locals.newsOperation = "submit";
    const canOwnSubmit = initial.creatorId === request.user.id &&
      hasPermission(request.user, `${initial.type}:submit:own`, permissionContext);
    if (!canOwnSubmit) {
      return response.status(403).json({ error: "FORBIDDEN" });
    }
    try {
      let newsRelations;
      newsStage(response, "database");
      let invoiceArtifacts;
      const updated = await database.withSubmissionLock(initial.id, async () => {
        const submission = await database.getSubmission(initial.id);
        if (!submission) return null;
        // Resolve every response dependency before changing the saved article.
        // A later read outage must not report a committed publication as failed.
        if (submission.type === "news") {
          newsStage(response, "response");
          newsRelations = await submissionRelations(submission.id, database);
        }
        // News submission is direct publication: the GitHub commit to main is
        // the external publication boundary for every authorized staff member.
        const directNewsPublish = submission.type === "news";
        const finalStatus = submission.type === "invoice"
          ? "APPROVED"
          : directNewsPublish
            ? "PUBLISHED"
            : "SUBMITTED";

        // A completed expense retry may finish an independent Drive archive,
        // but it never returns to the SMTP path.
        if (submission.status === finalStatus) {
          let publishData;
          if (submission.type === "news") {
            publishData = validateSubmissionData("news", submission.data, { final: true });
            validateNewsImageReferences(publishData, newsRelations.attachments);
            if (submission.data?.publicationPending === true) {
              newsStage(response, "ai");
              publishData = await prepareNewsData(publishData);
            }
            newsStage(response, "github");
            const publication = await newsPublisher.publish(
              toRepositoryNewsItem({ ...submission, data: publishData }, newsRelations.attachments, config.publicSiteOrigin),
              { preserveExisting: submission.data?.publicationPending !== true }
            );
            if (!publication?.published) {
              throw Object.assign(new Error("GitHub did not confirm news reconciliation."), {
                code: "GITHUB_PUBLISH_FAILED", status: 502
              });
            }
          }
          if (submission.type === "expense") {
            await retryCompletedExpenseArchive(
              submission,
              request.user,
              auth.clientIpHash(request)
            );
          }
          if (submission.data?.publicationPending === true) {
            newsStage(response, "database");
            try {
              return await database.updateSubmission({
                id: submission.id,
                userId: request.user.id,
                data: { ...publishData, publicationPending: false },
                event: "PUBLISHED_EDIT_CONFIRMED"
              });
            } catch (error) {
              console.error("Published edit finalization failed:", safeOperationalError(error));
              throw error;
            }
          }
          return submission;
        }
        if (!canSubmitSubmission(request.user, submission, permissionContext)) {
          throw Object.assign(new Error("The submission workflow state changed."), {
            code: "INVALID_WORKFLOW_STATE",
            status: 409
          });
        }
        const priorDelivery = submission.type === "expense"
          ? await database.getExpenseDeliveryState(submission.id) : "ready";
        if (priorDelivery === "uncertain") {
          throw Object.assign(new Error("Notification delivery requires reconciliation."), {
            code: "SUBMISSION_DELIVERY_UNCERTAIN", status: 409
          });
        }

        try {
          newsStage(response, "schema");
          await database.assertSubmissionSchema(submission.type);
          if (submission.type === "expense") {
            await database.assertReimbursementRecipientSchema?.();
          }
          if (submission.type === "invoice") await database.assertInvoiceDriveArchiveSchema?.();
          if (directNewsPublish) await database.assertNewsPublicationSchema();
        } catch (error) {
          console.error("Submission schema preflight failed:", {
            submissionId: submission.id, stage: "schema", ...safeOperationalError(error)
          });
          throw Object.assign(new Error("Submission schema needs migration."), {
            code: "SUBMISSION_SCHEMA_NOT_READY", status: 503
          });
        }
        if (submission.type === "expense") submissionReimbursementRecipient(submission);

        if (submission.type === "expense") {
          logExpenseStage(submission.id, "prepare", "started");
        }
        let data;
        try {
          newsStage(response, "validation");
          data = validateSubmissionData(submission.type, submission.data, { final: true });
          if (submission.type === "news") {
            data.slug ||= `news-${submission.id}`;
            data.date ||= new Date().toISOString().slice(0, 10);
            newsStage(response, "ai");
            data = await prepareNewsData(data);
          }
          if (submission.type === "expense") {
            logExpenseStage(submission.id, "validate", "complete");
          }
        } catch (error) {
          if (submission.type === "expense") {
            console.error("Expense submission validation failed:", {
              submissionId: submission.id,
              stage: "validate",
              ...safeOperationalError(error, "VALIDATION_FAILED")
            });
          }
          throw error;
        }
        const attachments = newsRelations?.attachments ?? await database.listAttachments(submission.id);
        if (submission.type === "news") validateNewsImageReferences(data, attachments);
        // Row-linked reports prove every row with its own documents; older
        // reports keep the single primary-document rule.
        const rowLinked = submission.type === "expense" && usesRowDocumentLinks(data);
        if (submission.type === "expense" && !rowLinked &&
            !attachments.some((attachment) => attachment.kind === "primary")) {
          const error = new Error("A primary expense attachment is required.");
          error.code = "PRIMARY_ATTACHMENT_REQUIRED";
          error.status = 422;
          error.fields = ["attachments"];
          throw error;
        }
        if (submission.type === "expense" && priorDelivery !== "sent") {
          const policy = await loadExpensePolicy();
          const fields = [
            ...expenseProjectIssues(data, policy),
            ...expenseDocumentIssues(data, attachments, policy)
          ];
          if (fields.length) {
            throw Object.assign(new Error("Expense report is incomplete."), {
              code: "INCOMPLETE_SUBMISSION", status: 422, fields
            });
          }
          // An uploaded container must match this report; a missing one only
          // blocks when the regulation makes signing before submission mandatory.
          if (attachments.some(isContainer) || policy.rules.requireSignedContainer) {
            const check = await expenseContainerCheck({ ...submission, data }, attachments);
            const containerFields = check.status === "missing"
              ? [{ field: "signedContainer", reason: "SIGNED_CONTAINER_REQUIRED" }]
              : (check.issues || []).map((issue) => ({ field: "signedContainer", reason: issue.code }));
            if (containerFields.length) {
              throw Object.assign(new Error("The signed container does not match the report."), {
                code: "INCOMPLETE_SUBMISSION", status: 422, fields: containerFields
              });
            }
          }
          const project = findExpenseProject(policy, data.projectCode);
          if (project) data.project = expenseProjectLabel(project);
          await assertExpenseDocumentsNotClaimed(submission.id, data.items);
        }

        newsStage(response, "database");
        const prepared = priorDelivery === "sent" || isDeepStrictEqual(submission.data, data)
          ? submission
          : await database.updateSubmission({
              id: submission.id,
              userId: request.user.id,
              data,
              event: "SUBMIT_VALIDATED"
            });
        if (!prepared) return null;

        let invoiceDocument;
        if (prepared.type === "invoice") {
          // Never confirm an invoice that cannot produce its final document.
          try {
            invoiceDocument = await documentGenerator("invoice", prepared.data, {
              submission: prepared,
              attachments,
              creator: { name: prepared.creatorName, email: prepared.creatorEmail }
            });
            const generatedPdf = await generateLegacyInvoicePdf(prepared);
            assertInvoiceAttachments(generatedPdf.buffer, invoiceDocument.buffer);
            invoiceArtifacts = { docx: invoiceDocument.buffer, generatedPdf };
          } catch (error) {
            const validationIssues = safeDocumentValidationIssues(error);
            console.error("Invoice final document generation failed:", {
              submissionId: prepared.id,
              stage: "prepare",
              ...safeOperationalError(error, "DOCUMENT_GENERATION_FAILED"),
              ...(validationIssues.length ? { validationIssues } : {})
            });
            throw error;
          }
          await attemptInvoiceDriveArchive(
            prepared,
            invoiceDocument,
            request.user,
            auth.clientIpHash(request)
          );
        }

        if (prepared.type === "expense") {
          const deliveryKey = expenseDeliveryKey(prepared);
          const deliveryState = await database.getExpenseDeliveryState(prepared.id, deliveryKey);
          if (deliveryState === "uncertain") {
            throw Object.assign(new Error("Notification delivery requires reconciliation."), {
              code: "SUBMISSION_DELIVERY_UNCERTAIN", status: 409
            });
          }
          let delivered = priorDelivery === "sent" || deliveryState === "sent";
          let expensePackage;
          if (!delivered || driveArchiveService.enabled) {
            try {
              expensePackage = await prepareExpensePackage(prepared, attachments);
            } catch (error) {
              if (delivered) {
                console.error("Expense Drive archive preparation failed:", {
                  submissionId: prepared.id,
                  stage: "drive_archive",
                  ...safeDrivePreparationError(error, "DRIVE_ARCHIVE_PREPARE_FAILED")
                });
              } else {
                const validationIssues = safeDocumentValidationIssues(error);
                const stage = error?.expenseStage === "document-generation"
                  ? "document-generation"
                  : "prepare";
                console.error("Expense submission preparation failed:", {
                  submissionId: prepared.id,
                  stage,
                  ...safeOperationalError(error),
                  ...(validationIssues.length ? { validationIssues } : {})
                });
                await auditSafely({
                  user: request.user,
                  action: "EXPENSE_NOTIFICATION_FAILED",
                  targetType: prepared.type,
                  targetId: prepared.id,
                  metadata: { stage, code: safeOperationalError(error).code, deliveryKey },
                  ipHash: auth.clientIpHash(request)
                }, "Expense preparation failure could not be audited:");
                if (error?.code === "DOCUMENT_VALIDATION_ERROR") throw error;
                throw submissionDeliveryError(error);
              }
            }
          }
          if (!delivered) {
            const mailAttachments = expensePackage.mailAttachments;

            const reviewUrl = new URL("/admin", config.baseUrl);
            reviewUrl.searchParams.set("submission", prepared.id);
            reviewUrl.searchParams.set("scope", "review");
            // This durable marker must commit BEFORE invoking SMTP. A timeout,
            // process termination or failed success marker then blocks automatic
            // retransmission instead of risking a duplicate notification.
            await database.audit({
              user: request.user, action: "EXPENSE_NOTIFICATION_STARTED",
              targetType: "expense", targetId: prepared.id,
              metadata: { deliveryKey, revision: prepared.revision },
              ipHash: auth.clientIpHash(request)
            });
            const driveArchivePromise = expensePackage && driveArchiveService.enabled
              ? attemptExpenseDriveArchive(
                  prepared,
                  expensePackage.archiveFiles,
                  request.user,
                  auth.clientIpHash(request)
                )
              : Promise.resolve(null);
            try {
              await mailService.sendExpenseSubmitted({
                submission: prepared,
                reviewUrl: reviewUrl.href,
                attachments: mailAttachments
              });
              delivered = true;
              logExpenseStage(prepared.id, "smtp", "complete");
            } catch (error) {
              await driveArchivePromise;
              console.error("Expense notification delivery failed:", {
                submissionId: prepared.id,
                stage: "smtp",
                ...safeOperationalError(error, "MAIL_DELIVERY_FAILED")
              });
              await auditSafely({
                user: request.user,
                action: "EXPENSE_NOTIFICATION_FAILED",
                targetType: prepared.type,
                targetId: prepared.id,
                metadata: {
                  stage: "smtp",
                  code: safeOperationalError(error, "MAIL_DELIVERY_FAILED").code,
                  deliveryKey
                },
                ipHash: auth.clientIpHash(request)
              }, "Expense notification failure could not be audited:");
              // Only an explicit SMTP rejection or a pre-delivery connection/
              // authentication failure proves no message was accepted.
              const definitelyRejected = ["EAUTH", "MAIL_NOT_CONFIGURED", "MAIL_ATTACHMENT_INVALID"].includes(error?.code) ||
                (Number.isInteger(error?.responseCode) && error.responseCode >= 400 && error.responseCode <= 599) ||
                (["ECONNECTION", "EDNS", "ETIMEDOUT"].includes(error?.code) && error?.command === "CONN");
              if (definitelyRejected) {
                await database.audit({
                  user: request.user, action: "EXPENSE_NOTIFICATION_REJECTED",
                  targetType: "expense", targetId: prepared.id, metadata: { deliveryKey },
                  ipHash: auth.clientIpHash(request)
                });
              }
              throw submissionDeliveryError(error);
            }

            if (delivered) {
              await database.audit({
                user: request.user,
                action: "EXPENSE_NOTIFICATION_SENT",
                targetType: prepared.type,
                targetId: prepared.id,
                metadata: {
                  deliveryKey,
                  revision: prepared.revision,
                  attachmentCount: mailAttachments.length
                },
                ipHash: auth.clientIpHash(request)
              });
              // Optional, text-only confirmation to the signed-in submitter
              // (EXPENSE_SUBMITTER_CONFIRMATION). Never blocks the submission.
              if (config.expenseSubmitterConfirmation && typeof mailService.sendExpenseConfirmation === "function") {
                try {
                  await mailService.sendExpenseConfirmation({ submission: prepared,
                    reportNumber: expenseReportNumber(prepared.data, prepared), reviewUrl: reviewUrl.href });
                } catch (error) {
                  console.error("Expense submitter confirmation failed:", { submissionId: prepared.id,
                    ...safeOperationalError(error, "MAIL_CONFIRMATION_FAILED") });
                }
              }
            }
            await driveArchivePromise;
          } else if (expensePackage && driveArchiveService.enabled) {
            await attemptExpenseDriveArchive(
              prepared,
              expensePackage.archiveFiles,
              request.user,
              auth.clientIpHash(request)
            );
          }
        }

        let publication = null;
        if (prepared.type === "news") {
          const article = toRepositoryNewsItem(prepared, attachments, config.publicSiteOrigin);
          if (!article) {
            throw Object.assign(new Error("The repository news article could not be generated."), {
              code: "NEWS_EXPORT_INVALID", status: 422
            });
          }
          newsStage(response, "github");
          publication = await newsPublisher.publish(article);
          if (!publication?.published) {
            throw Object.assign(new Error("GitHub did not confirm news publication."), {
              code: "GITHUB_PUBLISH_FAILED", status: 502
            });
          }
        }

        newsStage(response, "database");
        let finalized;
        try {
          finalized = await database.setSubmissionStatus({
            id: prepared.id,
            status: finalStatus,
            userId: request.user.id,
            event: prepared.type === "invoice"
              ? "CONFIRMED"
              : directNewsPublish
                ? "PUBLISHED"
                : "SUBMITTED"
          });
        } catch (error) {
          console.error("Submission final status update failed:", {
            submissionId: prepared.id,
            stage: "finalize",
            ...safeOperationalError(error, "STATUS_UPDATE_FAILED")
          });
          throw error;
        }
        if (!finalized) return null;

        await auditSafely({
          user: request.user,
          action: prepared.type === "invoice"
            ? "INVOICE_CONFIRMED"
            : directNewsPublish
              ? "NEWS_PUBLISHED"
              : `${auditPrefix[prepared.type]}_SUBMITTED`,
          targetType: prepared.type,
          targetId: prepared.id,
          ipHash: auth.clientIpHash(request),
          ...(publication ? { metadata: {
            commitSha: publication.commitSha || null,
            path: publication.path || "published-news.json",
            unchanged: publication.unchanged === true
          } } : {})
        }, "Submission completion could not be audited:");
        return finalized;
      });
      if (!updated) return response.status(404).json({ error: "NOT_FOUND" });
      if (invoiceArtifacts) background(notifyLegacyInvoice(updated, request.user.id, invoiceArtifacts));
      response.json({ item: await summarizeSubmission(updated, database, true, newsRelations) });
    } catch (error) {
      if (!validationResponse(response, error)) throw error;
    }
  }));

  app.post("/api/staff/submissions/:id/review", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    return database.withSubmissionLock(request.params.id, async () => {
    const submission = await database.getSubmission(request.params.id);
    if (!submission) return response.status(404).json({ error: "NOT_FOUND" });
    if (!canReviewType(request.user, submission.type)) return response.status(403).json({ error: "FORBIDDEN" });
    if (submission.creatorId === request.user.id) {
      return response.status(403).json({ error: "SELF_REVIEW_FORBIDDEN" });
    }
    if (!["SUBMITTED", "UNDER_REVIEW"].includes(submission.status)) {
      return response.status(409).json({ error: "INVALID_WORKFLOW_STATE" });
    }
    const parsed = reviewSchema.safeParse(request.body);
    if (!parsed.success) {
      return response.status(400).json({
        error: "VALIDATION_ERROR",
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code }))
      });
    }
    /** @type {string} */
    let nextStatus = statusForDecision[parsed.data.decision];
    if (submission.type === "news" && parsed.data.decision === "approve") nextStatus = "PUBLISHED";
    if (nextStatus === "PUBLISHED") {
      const data = validateSubmissionData("news", submission.data, { final: true });
      const attachments = await database.listAttachments(submission.id);
      validateNewsImageReferences(data, attachments);
      try {
        await database.assertSubmissionSchema("news");
        await database.assertNewsPublicationSchema();
      } catch (error) {
        console.error("News publication schema preflight failed:", {
          submissionId: submission.id, stage: "schema", ...safeOperationalError(error)
        });
        return response.status(503).json({ error: "SUBMISSION_SCHEMA_NOT_READY" });
      }
      response.locals.newsOperation = "submit";
      newsStage(response, "github");
      const publication = await newsPublisher.publish(
        toRepositoryNewsItem(submission, attachments, config.publicSiteOrigin)
      );
      if (!publication?.published) {
        throw Object.assign(new Error("GitHub did not confirm news publication."), {
          code: "GITHUB_PUBLISH_FAILED", status: 502
        });
      }
    }
    const updated = await database.addReview({
      submissionId: submission.id,
      reviewerId: request.user.id,
      decision: parsed.data.decision,
      comment: parsed.data.comment,
      nextStatus
    });
    const action = parsed.data.decision === "approve"
      ? `${auditPrefix[submission.type]}_APPROVED`
      : parsed.data.decision === "needs_changes"
        ? `${auditPrefix[submission.type]}_RETURNED`
        : `${auditPrefix[submission.type]}_REJECTED`;
    await auditSafely({
      user: request.user,
      action,
      targetType: submission.type,
      targetId: submission.id,
      metadata: { decision: parsed.data.decision },
      ipHash: auth.clientIpHash(request)
    });
    response.json({ item: await summarizeSubmission(updated, database, true) });
    });
  }));

  // ---------- News lifecycle: unpublish and delete (functional update 1.0) ----------

  const canManageNews = (user, submission) => submission?.type === "news" && (
    submission.creatorId === user.id || hasPermission(user, "news:unpublish:all")
  );

  // Unpublishing removes the article from published-news.json first and only
  // then returns it to DRAFT. A failed GitHub commit leaves it PUBLISHED, so
  // the operation can simply be retried; removal of an absent article is a no-op.
  app.post("/api/staff/submissions/:id/unpublish", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    return database.withSubmissionLock(request.params.id, async () => {
      const submission = await database.getSubmission(request.params.id);
      if (!submission || !canManageNews(request.user, submission)) return response.status(404).json({ error: "NOT_FOUND" });
      if (submission.status !== "PUBLISHED") {
        return response.status(409).json({ error: "NEWS_NOT_PUBLISHED", message: "Uudis ei ole avaldatud." });
      }
      let result;
      try {
        result = await newsPublisher.remove(submission.id, { title: submission.data?.title || "" });
      } catch (error) {
        console.error("news_unpublish_failed", { submissionId: submission.id, ...safeOperationalError(error, "NEWS_UNPUBLISH_FAILED") });
        return response.status(error.status || 502).json({
          error: error.code || "NEWS_UNPUBLISH_FAILED",
          message: "Uudise eemaldamine veebilehelt ebaõnnestus. Proovige uuesti."
        });
      }
      const updated = await database.setSubmissionStatus({
        id: submission.id,
        status: "DRAFT",
        userId: request.user.id,
        event: "NEWS_UNPUBLISHED",
        expectedStatuses: ["PUBLISHED"]
      });
      await auditSafely({
        user: request.user,
        action: "NEWS_UNPUBLISHED",
        targetType: "news",
        targetId: submission.id,
        metadata: { slug: submission.data?.slug || "", commitSha: result.commitSha || null, unchanged: Boolean(result.unchanged) },
        ipHash: auth.clientIpHash(request)
      });
      response.json({ item: await summarizeSubmission(updated, database, true) });
    });
  }));

  // Only unpublished news can be deleted. Published articles must be
  // unpublished first, so nothing public ever points at deleted images.
  app.delete("/api/staff/submissions/:id", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    return database.withSubmissionLock(request.params.id, async () => {
      const submission = await database.getSubmission(request.params.id);
      if (!submission || !canManageNews(request.user, submission)) return response.status(404).json({ error: "NOT_FOUND" });
      if (!["DRAFT", "NEEDS_CHANGES"].includes(submission.status)) {
        return response.status(409).json({ error: "NEWS_DELETE_NOT_ALLOWED", message: "Avaldatud uudist ei saa kustutada. Eemaldage see enne veebilehelt." });
      }
      const attachments = await database.listAttachments(submission.id, { includePending: true });
      for (const attachment of attachments) {
        if (attachment.storageStatus === "ready") {
          await deleteAttachmentPermanently({
            config,
            attachment,
            markDeletePending: () => database.markAttachmentDeletePending(attachment.id),
            deleteRecord: () => database.deleteAttachment(attachment.id)
          });
        } else {
          if (attachment.blobPathname) await deleteStoredFile({ config, attachment }).catch(() => {});
          await database.deleteAttachment(attachment.id);
        }
      }
      const deleted = await database.deleteNewsDraft(submission.id);
      if (!deleted) return response.status(409).json({ error: "NEWS_DELETE_NOT_ALLOWED" });
      await auditSafely({
        user: request.user,
        action: "NEWS_DELETED",
        targetType: "news",
        targetId: submission.id,
        metadata: { slug: submission.data?.slug || "", title: String(submission.data?.title || "").slice(0, 180), attachments: attachments.length },
        ipHash: auth.clientIpHash(request)
      });
      response.status(204).end();
    });
  }));

  app.post(
    "/api/staff/submissions/:id/attachments",
    uploadLimiter,
    auth.verifyCsrf,
    (request, response, next) => upload(request, response, (error) => error ? next(error) : next()),
    asyncRoute((request, response) => withEditableSubmission(request, response, request.params.id, async (submission) => {
      try {
        const existing = await database.listAttachments(submission.id, { includePending: true });
        if (existing.filter((attachment) => attachment.storageStatus !== "delete_pending").length >= 100) {
          return response.status(400).json({ error: "FILE_COUNT_LIMIT" });
        }
        const kind = request.body?.kind === "primary" ? "primary" : "additional";
        newsStage(response, "upload");
        const attachment = await persistUploadedFileWithRecord({
          config,
          submission,
          file: request.file,
          createRecord: (stored) => {
            newsStage(response, "database");
            return database.createAttachment({
              submissionId: submission.id,
              uploaderId: request.user.id,
              kind,
              ...stored
            });
          }
        });
        await auditSafely({
          user: request.user,
          action: `${auditPrefix[submission.type]}_ATTACHMENT_ADDED`,
          targetType: submission.type,
          targetId: submission.id,
          metadata: { attachmentId: attachment.id, mimeType: attachment.mimeType, size: attachment.size },
          ipHash: auth.clientIpHash(request)
        });
        response.status(201).json({
          attachment: {
            id: attachment.id,
            name: attachment.originalName,
            mimeType: attachment.mimeType,
            kind: attachment.kind,
            size: attachment.size,
            downloadUrl: `/api/staff/attachments/${attachment.id}/download`
          }
        });
      } catch (error) {
        if (!validationResponse(response, error)) throw error;
      }
    }))
  );

  app.post(
    "/api/staff/submissions/:id/attachments/upload-intent",
    uploadLimiter,
    auth.verifyCsrf,
    asyncRoute((request, response) => withEditableSubmission(request, response, request.params.id, async (submission) => {
      try {
        // Opportunistically finish durable cleanup left by interrupted uploads
        // or deletions. Failures remain retryable and do not block a new grant.
        try {
          await reconcileBlobStorage({ config, database });
        } catch {
          console.error("Blob reconciliation could not run.");
        }
        const idempotencyKey = request.get("Idempotency-Key")?.toLowerCase();
        if (idempotencyKey && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
          return response.status(400).json({ error: "INVALID_IDEMPOTENCY_KEY" });
        }
        const kind = request.body?.kind === "primary" ? "primary" : "additional";
        newsStage(response, "validation");
        const metadata = validateClientUploadMetadata({ config, submission,
          originalName: request.body?.originalName, mimeType: request.body?.mimeType, size: request.body?.size });
        newsStage(response, "database");
        const previous = idempotencyKey
          ? await database.getAttachment(idempotencyKey, { includePending: true }) : null;
        if (previous && (previous.submissionId !== submission.id || previous.uploaderId !== request.user.id ||
          previous.kind !== kind || previous.size !== metadata.size ||
          previous.mimeType !== metadata.mimeType || previous.originalName !== metadata.originalName)) {
          return response.status(409).json({ error: "IDEMPOTENCY_KEY_CONFLICT" });
        }
        if (previous?.storageStatus === "ready") {
          return response.json({ upload: { attachmentId: previous.id, status: "ready" } });
        }
        if (previous && previous.storageStatus !== "pending") {
          return response.status(409).json({ error: "INVALID_ATTACHMENT_STATE" });
        }
        const existing = await database.listAttachments(submission.id, { includePending: true });
        if (!previous && existing.filter((attachment) => attachment.storageStatus !== "delete_pending").length >= 100) {
          return response.status(400).json({ error: "FILE_COUNT_LIMIT" });
        }
        newsStage(response, "upload");
        const grant = await clientUploadGrantCreator({
          config,
          submission,
          pathname: previous?.blobPathname,
          originalName: request.body?.originalName,
          mimeType: request.body?.mimeType,
          size: request.body?.size
        });
        newsStage(response, "database");
        const attachment = previous || await database.createPendingAttachment({
          submissionId: submission.id,
          uploaderId: request.user.id,
          idempotencyKey,
          blobPathname: grant.pathname,
          originalName: grant.originalName,
          mimeType: grant.mimeType,
          size: grant.size,
          kind
        });
        response.status(201).json({
          upload: {
            attachmentId: attachment.id,
            uploadUrl: grant.uploadUrl,
            method: grant.method,
            headers: grant.headers,
            expiresAt: grant.expiresAt
          }
        });
      } catch (error) {
        if (!validationResponse(response, error)) throw error;
      }
    }))
  );

  app.post(
    "/api/staff/submissions/:id/attachments/:attachmentId/complete",
    uploadLimiter,
    auth.verifyCsrf,
    asyncRoute((request, response) => withEditableSubmission(request, response, request.params.id, async (submission) => {
      const pending = await database.getAttachment(request.params.attachmentId, { includePending: true });
      if (!pending || pending.submissionId !== submission.id) {
        return response.status(404).json({ error: "NOT_FOUND" });
      }
      if (
        (pending.uploaderId !== request.user.id && request.user.role !== "admin")
      ) {
        return response.status(403).json({ error: "FORBIDDEN" });
      }
      if (pending.storageStatus === "ready") {
        return response.json({
          attachment: {
            id: pending.id,
            name: pending.originalName,
            mimeType: pending.mimeType,
            kind: pending.kind,
            size: pending.size,
            downloadUrl: `/api/staff/attachments/${pending.id}/download`
          }
        });
      }
      if (pending.storageStatus !== "pending") {
        return response.status(409).json({ error: "INVALID_ATTACHMENT_STATE" });
      }
      try {
        newsStage(response, "upload");
        const stored = await clientUploadedFileVerifier({
          config,
          submission,
          attachment: pending
        });
        newsStage(response, "database");
        const attachment = await database.markAttachmentReady(pending.id, stored);
        if (!attachment) throw Object.assign(new Error("Attachment state changed."), {
          code: "INVALID_ATTACHMENT_STATE",
          status: 409
        });
        try {
          await database.audit({
            user: request.user,
            action: `${auditPrefix[submission.type]}_ATTACHMENT_ADDED`,
            targetType: submission.type,
            targetId: submission.id,
            metadata: { attachmentId: attachment.id, mimeType: attachment.mimeType, size: attachment.size },
            ipHash: auth.clientIpHash(request)
          });
        } catch (error) {
          // The Blob and ready metadata are already durable. An audit outage
          // must not roll back an attachment the user successfully uploaded.
          console.error("Attachment completion audit failed:", {
            submissionId: submission.id,
            ...safeOperationalError(error, "ATTACHMENT_AUDIT_FAILED")
          });
        }
        response.status(201).json({
          attachment: {
            id: attachment.id,
            name: attachment.originalName,
            mimeType: attachment.mimeType,
            kind: attachment.kind,
            size: attachment.size,
            downloadUrl: `/api/staff/attachments/${attachment.id}/download`
          }
        });
      } catch (error) {
        const invalidUpload = [
          "FILE_REQUIRED", "FILE_TOO_LARGE", "FILE_TYPE_NOT_ALLOWED",
          "FILE_EXTENSION_MISMATCH", "FILE_SIZE_MISMATCH", "BLOB_NOT_PRIVATE", "BLOB_PATH_MISMATCH"
        ].includes(error?.code);
        if (invalidUpload) {
          try {
            const current = await database.getAttachment(pending.id, { includePending: true });
            if (current?.storageStatus === "pending") {
              if (current.blobPathname) await deleteStoredFile({ config, attachment: current });
              await database.deleteAttachment(current.id);
            }
          } catch {
            // The pending row remains durable for reconcileBlobStorage().
          }
        }
        if (!validationResponse(response, error)) throw error;
      }
    }))
  );

  app.get("/api/staff/attachments/:id/download", asyncRoute(async (request, response, next) => {
    const attachment = await database.getAttachment(request.params.id);
    if (!attachment) return response.status(404).json({ error: "NOT_FOUND" });
    const submission = await database.getSubmission(attachment.submissionId);
    if (!submission || !canReadAttachment(request.user, submission, permissionContext)) {
      return response.status(404).json({ error: "NOT_FOUND" });
    }
    const opened = await privateAttachmentOpener({ config, attachment });
    if (!opened || opened.statusCode !== 200 || !opened.stream) {
      return response.status(404).json({ error: "NOT_FOUND" });
    }
    const contentDisposition = downloadFilenameHeader(attachment.originalName);
    const inlineImage = request.query.inline === "1" && attachment.mimeType.startsWith("image/");
    response.set({
      "Content-Type": attachment.mimeType,
      "Content-Length": String(opened.blob.size),
      "Content-Disposition": inlineImage
        ? contentDisposition.replace(/^attachment;/, "inline;")
        : contentDisposition,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store"
    });
    const stream = Readable.fromWeb(opened.stream);
    stream.once("error", next);
    response.once("close", () => stream.destroy());
    stream.pipe(response);
  }));

  app.delete("/api/staff/attachments/:id", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    const initial = await database.getAttachment(request.params.id, { includePending: true });
    if (!initial) return response.status(404).json({ error: "NOT_FOUND" });
    return withEditableSubmission(request, response, initial.submissionId, async (submission) => {
      const attachment = await database.getAttachment(request.params.id, { includePending: true });
      if (!attachment || attachment.submissionId !== submission.id) return response.status(404).json({ error: "NOT_FOUND" });
      if (attachment.storageStatus === "ready") {
        await deleteAttachmentPermanently({
          config,
          attachment,
          markDeletePending: () => database.markAttachmentDeletePending(attachment.id),
          deleteRecord: () => database.deleteAttachment(attachment.id)
        });
      } else {
        if (attachment.blobPathname) await deleteStoredFile({ config, attachment });
        await database.deleteAttachment(attachment.id);
      }
      await auditSafely({
        user: request.user,
        action: `${auditPrefix[submission.type]}_ATTACHMENT_DELETED`,
        targetType: submission.type,
        targetId: submission.id,
        metadata: { attachmentId: attachment.id },
        ipHash: auth.clientIpHash(request)
      });
      response.status(204).end();
    });
  }));

  app.post("/api/staff/storage/reconcile", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    if (request.user.role !== "admin") return response.status(403).json({ error: "FORBIDDEN" });
    response.json(await reconcileBlobStorage({ config, database, limit: 100 }));
  }));

  app.get("/api/staff/submissions/:id/document", asyncRoute(async (request, response) => {
    const submission = await database.getSubmission(request.params.id);
    if (!submission || !canReadSubmission(request.user, submission, permissionContext)) {
      return response.status(404).json({ error: "NOT_FOUND" });
    }
    if (!["expense", "invoice"].includes(submission.type)) {
      return response.status(400).json({ error: "DOCUMENT_NOT_AVAILABLE" });
    }
    const storedAttachments = await database.listAttachments(submission.id);
    const attachments = storedAttachments.map((entry) => ({
      id: entry.id,
      name: entry.originalName,
      mimeType: entry.mimeType
    }));
    try {
      if (submission.type === "expense" && request.query.format === "pdf") {
        const policy = await loadExpensePolicy();
        const generatedPdf = await expensePdfGenerator({
          data: submission.data, submission, attachments: storedAttachments,
          recipient: submissionReimbursementRecipient(submission), approver: policy.approver
        });
        response.set({
          "Content-Type": PDF_CONTENT_TYPE,
          "Content-Disposition": downloadFilenameHeader(generatedPdf.filename),
          "Cache-Control": "private, no-store"
        }).send(generatedPdf.buffer);
        return;
      }
      if (submission.type === 'invoice' && request.query.format === 'pdf') {
        const generatedPdf = await generateLegacyInvoicePdf(submission);
        response.set({
          "Content-Type": "application/pdf",
          "Content-Disposition": downloadFilenameHeader(financialFileStem(generatedPdf.record.number) + ".pdf"),
          "Cache-Control": "private, no-store",
        }).send(generatedPdf.buffer);
        if (request.method === 'GET')
          background(notifyLegacyInvoice(submission, request.user.id, { generatedPdf }));
        return;
      }
      const document = await documentGenerator(submission.type, submission.data, {
        submission,
        attachments,
        creator: { name: submission.creatorName, email: submission.creatorEmail },
        ...(submission.type === "expense"
          ? { reimbursementRecipient: submissionReimbursementRecipient(submission) }
          : {})
      });
      response.set({
        "Content-Type": document.contentType,
        "Content-Disposition": downloadFilenameHeader(document.filename),
        "Cache-Control": "private, no-store"
      });
      response.send(document.buffer);
      if (submission.type === 'invoice' && request.method === 'GET')
        background(notifyLegacyInvoice(submission, request.user.id, { docx: document.buffer }));
    } catch (error) {
      console.error("Staff document generation failed:", {
        submissionId: submission.id,
        type: submission.type,
        ...safeOperationalError(error, "DOCUMENT_GENERATION_FAILED")
      });
      if (!validationResponse(response, error)) throw error;
    }
  }));

  // Payment of an APPROVED report, recorded by finance after the bank
  // transfer. This is a record of a fact: it never starts a payment and never
  // posts to accounting.
  async function readExpensePayment(submissionId) {
    if (typeof database.getExpensePayment !== "function") return { enabled: false, payment: null };
    try {
      return { enabled: true, payment: await database.getExpensePayment(submissionId) };
    } catch (error) {
      if (error?.code === "42P01") return { enabled: false, payment: null }; // migration 016 not applied
      throw error;
    }
  }

  app.post("/api/staff/submissions/:id/payment", mutationLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    return database.withSubmissionLock(request.params.id, async () => {
      const submission = await database.getSubmission(request.params.id);
      if (!submission || submission.type !== "expense") return response.status(404).json({ error: "NOT_FOUND" });
      if (!canReviewType(request.user, "expense")) return response.status(403).json({ error: "FORBIDDEN" });
      if (submission.creatorId === request.user.id) return response.status(403).json({ error: "SELF_PAYMENT_FORBIDDEN" });
      if (submission.status !== "APPROVED") return response.status(409).json({ error: "INVALID_WORKFLOW_STATE" });
      const parsed = expensePaymentSchema.safeParse(request.body);
      if (!parsed.success) {
        return response.status(422).json({ error: "VALIDATION_ERROR", message: "Dokumendis on parandamist vajavaid välju.",
          fields: parsed.error.issues.map((issue) => ({ field: issue.path.join("."),
            message: paymentFieldMessage(issue.path.join(".")) })) });
      }
      const input = parsed.data;
      const fields = [];
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Tallinn" }).format(new Date());
      if (input.paidOn > today) fields.push({ field: "paidOn", message: "Väljamakse kuupäev ei saa olla tulevikus." });
      const approvedCents = (submission.data?.items || [])
        .reduce((sum, item) => sum + Math.round(Number(item.requestedEUR ?? item.amount ?? 0) * 100), 0);
      const amountCents = Math.round(input.amountEUR * 100);
      if (amountCents !== approvedCents && !input.note) {
        fields.push({ field: "note", message: "Makstud summa erineb hüvitatavast summast. Lisa selgitus." });
      }
      if (fields.length) {
        return response.status(422).json({ error: "VALIDATION_ERROR", message: "Dokumendis on parandamist vajavaid välju.", fields });
      }
      const current = await readExpensePayment(submission.id);
      if (!current.enabled) return response.status(503).json({ error: "EXPENSE_PAYMENTS_NOT_ENABLED" });
      const record = { paidOn: input.paidOn, amountCents, bankReference: input.bankReference,
        allocations: input.allocations, note: input.note };
      const same = (payment) => payment && payment.paidOn === record.paidOn && payment.amountCents === record.amountCents &&
        payment.bankReference === record.bankReference;
      if (current.payment) {
        return same(current.payment)
          ? response.json({ payment: current.payment, replayed: true })
          : response.status(409).json({ error: "EXPENSE_ALREADY_PAID", payment: current.payment });
      }
      const payment = await database.recordExpensePayment({ submissionId: submission.id, ...record, userId: request.user.id });
      if (!same(payment)) return response.status(409).json({ error: "EXPENSE_ALREADY_PAID", payment });
      await auditSafely({ user: request.user, action: "EXPENSE_PAYMENT_RECORDED", targetType: "expense",
        targetId: submission.id, metadata: { amountCents, paidOn: input.paidOn, matchesApproved: amountCents === approvedCents },
        ipHash: auth.clientIpHash(request) });
      response.status(201).json({ payment });
    });
  }));

  // Unsigned DigiDoc4 container with the report PDF and every document under
  // its standard name. Only the report's author downloads it to sign.
  app.get("/api/staff/submissions/:id/signing-container", asyncRoute(async (request, response) => {
    const submission = await database.getSubmission(request.params.id);
    if (!submission || submission.type !== "expense" || submission.creatorId !== request.user.id ||
        !canReadSubmission(request.user, submission, permissionContext)) {
      return response.status(404).json({ error: "NOT_FOUND" });
    }
    try {
      const data = validateSubmissionData("expense", submission.data, { final: true });
      const attachments = await database.listAttachments(submission.id);
      const policy = await loadExpensePolicy();
      const fields = [...expenseProjectIssues(data, policy),
        ...expenseDocumentIssues(data, attachments.filter((entry) => !isContainer(entry)), policy)];
      if (fields.length) {
        throw Object.assign(new Error("Expense report is incomplete."), {
          code: "INCOMPLETE_SUBMISSION", status: 422, fields
        });
      }
      const signing = await expenseSigningFiles(submission, attachments);
      response.set({
        "Content-Type": ASICE_MIME,
        "Content-Disposition": downloadFilenameHeader(`${signing.fileBase}.asice`),
        "Cache-Control": "private, no-store"
      }).send(buildUnsignedAsice(signing.files));
      await auditSafely({ user: request.user, action: "EXPENSE_SIGNING_CONTAINER_DOWNLOADED",
        targetType: "expense", targetId: submission.id, metadata: { revision: submission.revision },
        ipHash: auth.clientIpHash(request) });
    } catch (error) {
      console.error("Expense signing container failed:", {
        submissionId: submission.id, ...safeOperationalError(error, "SIGNING_CONTAINER_FAILED")
      });
      if (!validationResponse(response, error)) throw error;
    }
  }));

  // Structural status of the newest uploaded signed container.
  app.get("/api/staff/submissions/:id/signing-status", asyncRoute(async (request, response) => {
    const submission = await database.getSubmission(request.params.id);
    if (!submission || submission.type !== "expense" ||
        !canReadSubmission(request.user, submission, permissionContext)) {
      return response.status(404).json({ error: "NOT_FOUND" });
    }
    const check = await expenseContainerCheck(submission, await database.listAttachments(submission.id));
    response.set("Cache-Control", "private, no-store").json({
      status: check.status,
      containerName: `${check.signing.fileBase}.asice`,
      signatureCount: check.signatureCount ?? 0,
      issues: (check.issues ?? []).map(({ code, message }) => ({ code, message })),
      // Explicit so no client can present this as a validity verdict.
      signatureValidity: "not_verified",
      required: check.signing.policy.rules.requireSignedContainer === true
    });
  }));

  app.post("/api/staff/ai/improve", aiLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    const parsed = aiRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return response.status(400).json({ error: "VALIDATION_ERROR" });
    }
    const submissionType = parsed.data.field.split(".")[0];
    if (submissionType === 'resignation' && (parsed.data.language !== 'et' || parsed.data.mode !== 'fix_language' || /\b\d{11}\b/.test(parsed.data.text))) {
      return response.status(422).json({ error: 'Keeleparandus toetab ainult eestikeelse põhjenduse parandamist. Eemaldage tekstist isikukoodid.' });
    }
    if (!canCreateType(request.user, submissionType, permissionContext)) {
      return response.status(403).json({ error: "FORBIDDEN" });
    }
    try {
      const suggestion = await ai.improve(parsed.data);
      await auditSafely({
        user: request.user,
        action: "AI_TEXT_IMPROVED",
        targetType: parsed.data.field.split(".")[0],
        metadata: { field: parsed.data.field, mode: parsed.data.mode, language: parsed.data.language },
        ipHash: auth.clientIpHash(request)
      });
      response.json({ suggestion });
    } catch (error) {
      const diagnostic = safeAiError(error);
      console.error("AI correction failed:", { field: parsed.data.field, mode: parsed.data.mode,
        language: parsed.data.language, ...diagnostic });
      if (!validationResponse(response, error)) {
        response.status(diagnostic.reason === "internal" ? 500 : 502).json({ error: "AI_PROVIDER_FAILED" });
      }
    }
  }));

  app.post("/api/staff/submissions/:id/ai-extract-expense", aiLimiter, auth.verifyCsrf, asyncRoute(async (request, response) => {
    const submission = await database.getSubmission(request.params.id);
    if (!submission || submission.type !== "expense" || submission.creatorId !== request.user.id ||
        !canReadSubmission(request.user, submission, permissionContext) || !["DRAFT", "NEEDS_CHANGES"].includes(submission.status)) {
      return response.status(404).json({ error: "NOT_FOUND" });
    }
    // Receipt images go to an external AI service: off unless enabled for this
    // environment (AI_RECEIPT_EXTRACTION_ENABLED). Checked before any file is read.
    if (!config.aiReceiptExtractionEnabled) {
      return response.status(403).json({ error: "AI_RECEIPT_EXTRACTION_DISABLED" });
    }
    try {
      const attachments = (await database.listAttachments(submission.id))
        .filter((entry) => !isContainer(entry) && (!entry.storageStatus || entry.storageStatus === "ready"))
        .filter((entry) => entry.mimeType === "application/pdf" || /^image\/(?:jpeg|png|webp)$/.test(entry.mimeType))
        .slice(0, 12);
      const files = [];
      let totalBytes = 0;
      for (const attachment of attachments) {
        const opened = await privateAttachmentReader({ config, attachment });
        totalBytes += opened.buffer.length;
        if (totalBytes > 25 * 1024 * 1024) {
          throw Object.assign(new Error("Expense documents exceed the AI analysis limit."), { code: "AI_DOCUMENTS_TOO_LARGE", status: 413 });
        }
        files.push({ name: attachment.originalName, mimeType: attachment.mimeType, buffer: opened.buffer });
      }
      const extraction = await ai.extractExpenseDocuments(files);
      const attachmentByName = new Map(attachments.map((entry) => [entry.originalName, entry.id]));
      extraction.items = extraction.items.map((item) => ({
        ...item,
        sourceAttachmentId: attachmentByName.get(item.sourceFile) || ""
      }));
      await auditSafely({ user: request.user, action: "AI_EXPENSE_DOCUMENTS_EXTRACTED", targetType: "expense",
        targetId: submission.id, metadata: { fileCount: files.length, itemCount: extraction.items.length },
        ipHash: auth.clientIpHash(request) });
      response.json({ ...extraction, humanReviewRequired: true });
    } catch (error) {
      const diagnostic = safeAiError(error);
      console.error("AI expense extraction failed:", { submissionId: submission.id, ...diagnostic });
      if (!validationResponse(response, error)) {
        response.status(error?.status === 413 ? 413 : diagnostic.reason === "internal" ? 500 : 502)
          .json({ error: error?.code === "AI_DOCUMENTS_TOO_LARGE" ? error.code : "AI_PROVIDER_FAILED" });
      }
    }
  }));

  app.get("/api/staff/audit", requirePermission("audit:read"), asyncRoute(async (_request, response) => {
    response.json({ items: await database.listAudit() });
  }));

  app.get("/api/staff/export/news", requirePermission("news:export"), asyncRoute(async (_request, response) => {
    const submissions = (await database.listSubmissions())
      .filter((submission) => submission.type === "news" && submission.status === "READY_FOR_EXPORT");
    const items = await Promise.all(submissions.map(async (submission) => ({
        id: submission.id,
        approvedAt: submission.updatedAt,
        revision: submission.revision,
        data: submission.data,
        attachments: (await database.listAttachments(submission.id)).map((attachment) => ({
          id: attachment.id,
          name: attachment.originalName,
          mimeType: attachment.mimeType,
          size: attachment.size,
          downloadUrl: `/api/staff/attachments/${attachment.id}/download`
        }))
      })));
    response.json({ schemaVersion: 1, exportedAt: new Date().toISOString(), items });
  }));

  app.use("/admin", express.static(publicDirectory, {
    dotfiles: "deny",
    etag: !config.production,
    fallthrough: true,
    index: false,
    maxAge: 0
  }));
  app.get(["/admin", "/admin/", "/admin/*path"], asyncRoute(async (_request, response) => {
    response.type("html").send(await readFile(adminHtmlPath, "utf8"));
  }));

  app.use((request, response) => response.status(404).json({ error: "NOT_FOUND" }));
  app.use((error, request, response, _next) => {
    // Close incomplete streams without passing provider details to Express's
    // default error logger (which prints the original error/stack).
    if (response.headersSent) {
      console.error("Staff response stream failed:", safeOperationalError(error, "STREAM_FAILED"));
      return response.destroy();
    }
    if (error?.type === "entity.too.large") {
      return response.status(413).json({ error: "REQUEST_TOO_LARGE" });
    }
    if (error?.type === "entity.parse.failed") {
      return response.status(400).json({ error: "INVALID_JSON" });
    }
    if (error?.code === "LIMIT_FILE_SIZE") {
      return response.status(413).json({ error: "FILE_TOO_LARGE" });
    }
    if (error?.name === "MulterError") {
      return response.status(400).json({ error: "UPLOAD_INVALID" });
    }
    if (validationResponse(response, error)) return;
    console.error("Staff app request failed:", {
      method: request.method,
      path: request.route?.path || "/api/staff",
      stage: response.locals.newsStage || (request.route?.path?.endsWith("/submit") ? "submit"
        : request.route?.path?.includes("attachments") ? (request.method === "GET" ? "attachment-read" : "upload")
        : request.route?.path?.includes("document") ? "prepare"
        : request.route?.path?.includes("submissions") ? "draft" : "request"),
      ...(typeof request.params?.id === "string" && /^[a-f0-9-]{36}$/i.test(request.params.id)
        ? { submissionId: request.params.id } : {}),
      ...safeOperationalError(error, "UNEXPECTED_ERROR")
    });
    const newsError = newsFailure(response);
    response.status(newsError?.stage === "upload" ? 502 : 500).json(newsError ?? { error: "REQUEST_FAILED" });
  });

  return { app, auth, ai, mailService };
}
