import { z } from "zod";
import { expenseDocumentKey, isIbanChecksumValid, isValidIban, normalizeIban } from "../public/document-values.js";

// Calendar date in Estonia; expense dates are entered as local dates.
function tallinnToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Tallinn" }).format(now);
}

const toCentsExact = (value) => Math.round(Number(value || 0) * 100);

const optionalText = (maximum) => z.string().trim().max(maximum).optional().default("");
const requiredText = (maximum) => z.string().trim().min(1).max(maximum);
const isoDate = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  });
const optionalDate = isoDate.optional().or(z.literal(""));
const numericInput = z.union([z.number(), z.string()]).transform(Number);
const money = numericInput.pipe(z.number().finite().min(0).max(10_000_000));
const optionalMoney = z.union([money, z.literal(""), z.null()]).optional().transform((value) => value === "" || value === null || value === undefined ? 0 : value);
// Expense rows have several legacy monetary aliases. Preserve an omitted alias
// as omitted so document preparation cannot mistake a schema default of 0 for
// an explicitly supplied gross amount.
const optionalExpenseMoney = z.union([money, z.literal(""), z.null()]).optional()
  .transform((value) => value === "" || value === null || value === undefined ? undefined : value);
const ibanInput = z.string().trim().max(50)
  .transform(normalizeIban)
  .refine((value) => !value || isValidIban(value));
const identifier = z.string().trim().max(100).regex(/^[\p{L}\p{N} ._\-/]*$/u).optional().default("");

function isSafePublicImageUrl(value) {
  if (!value) return true;
  if (value.startsWith("/") && !value.startsWith("//")) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isSafeExternalUrl(value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export const newsUrlValidationMessages = Object.freeze({
  registrationUrl: "Registration URL is invalid.",
  image: "Image URL is invalid.",
  linkLabel: "Please enter link text.",
  linkUrl: "Please enter a valid HTTPS URL."
});

const imagePositionToken = "(?:left|center|right|top|bottom|(?:100|[1-9]?\\d)%)";
const imagePositionPattern = new RegExp(`^${imagePositionToken}(?:\\s+${imagePositionToken})?$`);
const detectToProtectPrefix = "Meil on suur rõõm teatada, et meie esimene Erasmus+ projekt „Detect to Protect“";
const detectToProtectLinks = Object.freeze([
  { label: "Rohkem infot", url: "https://drive.google.com/file/d/13RPUWnFmn0ZCOxL1NhGIVkXiEGU0gB8B/view?usp=sharing" },
  { label: "Registreeru", url: "https://docs.google.com/forms/d/e/1FAIpQLSdplr-1qJB0OuEBsfPKmByK4zJK_UitA9sOHVQdI9G78t0_mA/viewform" }
]);

// Validate the persisted paragraph representation as well as textarea input.
// A successful draft must remain valid when the same data is submitted again.
const newsContent = z.union([
  z.string().trim().max(30_000),
  z.array(z.string().trim().max(30_000)).max(60)
]).transform(paragraphs).refine((value) => value.length <= 60 && value.join("\n\n").length <= 30_000,
  { message: "Article text is too long." });

const localizedNews = z.object({
  title: optionalText(180),
  excerpt: optionalText(600),
  imageAlt: optionalText(240),
  displayDate: optionalText(100),
  content: z.array(z.string().trim().max(6_000)).max(60).optional().default([])
}).strict();

const newsFields = z.object({
  slug: optionalText(180),
  language: z.enum(["et", "en", "ru"]).optional().default("et"),
  date: optionalDate,
  category: z.enum(["achievements", "events", "initiatives", "opportunities"]).optional().default("events"),
  title: optionalText(180),
  summary: optionalText(600),
  excerpt: optionalText(600),
  author: optionalText(160),
  authorRole: optionalText(160),
  content: newsContent.optional().default([]),
  project: optionalText(160),
  registrationUrl: optionalText(2_048),
  links: z.array(z.object({
    label: z.string().trim().max(160),
    url: z.string().trim().max(2_048)
  }).strict()).max(10).optional().default([]),
  image: optionalText(2_048),
  imageAlt: optionalText(240),
  imagePosition: z.string().trim().max(60).regex(imagePositionPattern).optional().default("center center"),
  imageFit: z.enum(["cover", "contain"]).optional().default("cover"),
  featured: z.boolean().optional().default(false),
  // Functional update 1.0: list placement, scheduling, relations, CTA and SEO.
  pinned: z.boolean().optional().default(false),
  publishAt: z.union([
    z.string().trim().max(40).refine((value) => Number.isFinite(Date.parse(value)), "Vigane avaldamisaeg."),
    z.literal("")
  ]).optional().default(""),
  eventId: z.union([z.string().trim().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), z.literal("")]).optional().default(""),
  projectCode: z.union([z.string().trim().toUpperCase().regex(/^[A-Z]\d{2}$/), z.literal("")]).optional().default(""),
  relatedIds: z.array(z.string().trim().max(180).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).max(3).optional().default([]),
  cta: z.object({
    label: z.string().trim().max(80),
    url: z.string().trim().max(2_048),
    kind: z.enum(["link", "registration"]).optional().default("link")
  }).strict().optional(),
  seoTitle: optionalText(90),
  seoDescription: optionalText(300),
  ogImage: optionalText(2_048),
  placeholder: z.literal(false).optional().default(false),
  published: z.literal(false).optional().default(false),
  publicationPending: z.boolean().optional().default(false),
  translations: z.object({
    et: localizedNews.optional(),
    en: localizedNews.optional(),
    ru: localizedNews.optional()
  }).strict().optional(),
  mainImageAttachmentId: z.string().uuid().optional().or(z.literal("")),
  additionalImageAttachmentIds: z.array(z.string().uuid()).max(24).optional().default([])
}).strict();

// Empty optional news inputs have one representation before schema validation.
// Keep unknown keys so strict validation still detects misspelled fields.
const newsDraft = z.preprocess((input) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key,
    Object.hasOwn(newsFields.shape, key) && (value === null || value === "") ? undefined : value
  ]));
}, newsFields);

// Attachment IDs linked to one expense row. One payment confirmation may be
// linked to several rows.
const attachmentIdList = z.array(z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/))
  .max(20).transform((ids) => [...new Set(ids)]);

const expenseItem = z.object({
  key: z.string().trim().max(64).regex(/^[A-Za-z0-9-]*$/).optional(),
  receiptAttachmentIds: attachmentIdList.optional(),
  paymentAttachmentIds: attachmentIdList.optional(),
  description: optionalText(500),
  provider: optionalText(240),
  vendor: optionalText(240),
  date: optionalDate,
  expenseDate: optionalDate,
  documentNumber: optionalText(120),
  sourceDocument: optionalText(240),
  sourceDocumentNumber: optionalText(120),
  originalTotal: optionalExpenseMoney,
  currency: z.string().trim().toUpperCase().max(3).optional().default("EUR"),
  totalEUR: optionalExpenseMoney,
  requestedEUR: optionalExpenseMoney,
  ineligibleEUR: optionalExpenseMoney,
  previouslyReimbursedEUR: optionalExpenseMoney,
  amount: optionalExpenseMoney
}).strict();

const expenseDraft = z.object({
  reimbursementRecipientEmail: z.string().trim().email().max(254).optional().or(z.literal("")),
  documentNumber: identifier,
  documentDate: optionalDate,
  project: optionalText(240),
  // Project code from the configured list (e.g. G01); "project" keeps the
  // display label used by documents and older reports.
  projectCode: z.string().trim().toUpperCase().regex(/^([A-Z]\d{2})?$/).optional().default(""),
  person: optionalText(200),
  claimantName: optionalText(200),
  personalCode: identifier,
  claimantRole: optionalText(160),
  date: optionalDate,
  location: optionalText(500),
  period: optionalText(240),
  route: optionalText(500),
  activity: optionalText(4_000),
  purpose: optionalText(4_000),
  goal: optionalText(4_000),
  result: optionalText(4_000),
  participants: optionalText(2_000),
  necessity: optionalText(4_000),
  whereWhen: optionalText(2_000),
  expenseCategory: optionalText(240),
  fundingSource: optionalText(240),
  budgetLine: optionalText(240),
  amount: optionalExpenseMoney,
  requestedTotalEUR: optionalExpenseMoney,
  email: z.string().trim().email().max(254).optional().or(z.literal("")),
  phone: optionalText(60),
  accountHolder: optionalText(200),
  iban: ibanInput.optional().default(""),
  submittedTo: optionalText(200),
  signatureName: optionalText(200),
  signatureDate: optionalDate,
  items: z.array(expenseItem).max(50).optional().default([])
}).strict();

const invoiceItem = z.object({
  description: optionalText(500),
  quantity: numericInput.pipe(z.number().finite().min(0.0001).max(1_000_000)).optional().default(1),
  unit: optionalText(60),
  unitPrice: optionalMoney,
  amount: optionalMoney,
  total: optionalMoney
}).strict();

const invoiceDraft = z.object({
  invoiceNumber: identifier,
  client: optionalText(240),
  clientName: optionalText(240),
  registryCode: identifier,
  registrationCode: identifier,
  address: optionalText(500),
  buyerContact: optionalText(240),
  invoiceDate: optionalDate,
  dueDate: optionalDate,
  transactionPeriod: optionalText(240),
  description: optionalText(2_000),
  amount: optionalMoney,
  project: optionalText(240),
  referenceNumber: identifier,
  additionalInfo: optionalText(2_000),
  currency: z.enum(["EUR"]).optional().default("EUR"),
  vatAmount: optionalMoney,
  items: z.array(invoiceItem).max(50).optional().default([])
}).strict();

const schemas = Object.freeze({ news: newsDraft, expense: expenseDraft, invoice: invoiceDraft });

function paragraphs(value) {
  if (Array.isArray(value)) return value.map((entry) => entry.trim()).filter(Boolean);
  return String(value || "")
    .split(/\r?\n\s*\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * @param {string} type
 * @param {any} data
 * @param {{ now?: Date }} [options]
 */
function ensureFinal(type, data, options = {}) {
  const { now } = options;
  const missing = [];
  // Field-specific problems other than "required"; reported together with
  // missing fields so the user sees every correction in one pass.
  const invalid = [];
  const requireValue = (key, value) => {
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
      missing.push(key);
    }
  };
  if (type === "news") {
    requireValue("title", data.title);
    requireValue("content", paragraphs(data.content));
    const issues = [];
    if (data.slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.slug)) {
      issues.push({ path: "slug", code: "invalid_format" });
    }
    if (data.registrationUrl && !isSafeExternalUrl(data.registrationUrl)) {
      issues.push({ path: "registrationUrl", code: "custom", message: newsUrlValidationMessages.registrationUrl });
    }
    if (data.image && !isSafePublicImageUrl(data.image)) {
      issues.push({ path: "image", code: "custom", message: newsUrlValidationMessages.image });
    }
    data.links.forEach((link, index) => {
      if (!link.label && !link.url) return;
      if (!link.label) issues.push({ path: `links.${index}.label`, code: "required", message: newsUrlValidationMessages.linkLabel });
      if (!link.url || !isSafeExternalUrl(link.url)) {
        issues.push({ path: `links.${index}.url`, code: "custom", message: newsUrlValidationMessages.linkUrl });
      }
    });
    if (data.cta && (data.cta.label || data.cta.url)) {
      if (!data.cta.label) issues.push({ path: "cta.label", code: "required", message: newsUrlValidationMessages.linkLabel });
      if (!data.cta.url || !isSafeExternalUrl(data.cta.url)) {
        issues.push({ path: "cta.url", code: "custom", message: newsUrlValidationMessages.linkUrl });
      }
    }
    if (data.ogImage && !isSafePublicImageUrl(data.ogImage)) {
      issues.push({ path: "ogImage", code: "custom", message: newsUrlValidationMessages.image });
    }
    if (issues.length) {
      throw Object.assign(new Error("Submission data is invalid."), { code: "VALIDATION_ERROR", issues });
    }
  } else if (type === "expense") {
    // The display label is derived from projectCode when the report is submitted.
    requireValue("project", data.project || data.projectCode);
    requireValue("person", data.person || data.claimantName);
    requireValue("email", data.email);
    requireValue("accountHolder", data.accountHolder);
    requireValue("iban", data.iban);
    requireValue("expenseCategory", data.expenseCategory);
    requireValue("date", data.date);
    requireValue("location", data.location);
    requireValue("activity", data.activity);
    requireValue("goal", data.goal);
    requireValue("result", data.result);
    requireValue("items", data.items);
    data.items.forEach((item, index) => {
      requireValue(`items.${index}.date`, item.date || item.expenseDate);
      requireValue(
        `items.${index}.documentNumber`,
        item.documentNumber || item.sourceDocumentNumber || item.sourceDocument
      );
      requireValue(`items.${index}.vendor`, item.vendor || item.provider);
      requireValue(`items.${index}.description`, item.description);
      if (!(item.requestedEUR > 0 || item.amount > 0)) {
        missing.push(`items.${index}.amount`);
      }
    });
    if (!(data.requestedTotalEUR > 0 || data.amount > 0 || data.items.some((item) => item.requestedEUR > 0))) {
      missing.push("amount");
    }
    if (data.iban && !isIbanChecksumValid(data.iban)) {
      invalid.push({ field: "iban", reason: "invalid_checksum" });
    }
    const today = tallinnToday(now);
    if (data.date && data.date > today) invalid.push({ field: "date", reason: "future_date" });
    const seenDocuments = new Set();
    data.items.forEach((item, index) => {
      const itemDate = item.date || item.expenseDate;
      if (itemDate && itemDate > today) {
        invalid.push({ field: `items.${index}.date`, reason: "future_date" });
      }
      if (item.currency && item.currency !== "EUR" && !(item.originalTotal > 0)) {
        invalid.push({ field: `items.${index}.currency`, reason: "original_amount_required" });
      }
      const key = expenseDocumentKey(item);
      if (key && seenDocuments.has(key)) {
        invalid.push({ field: `items.${index}.documentNumber`, reason: "duplicate" });
      } else if (key) {
        seenDocuments.add(key);
      }
    });
  } else if (type === "invoice") {
    requireValue("invoiceNumber", data.invoiceNumber);
    requireValue("client", data.client || data.clientName);
    requireValue("registrationCode", data.registrationCode || data.registryCode);
    requireValue("address", data.address);
    requireValue("invoiceDate", data.invoiceDate);
    requireValue("dueDate", data.dueDate);
    requireValue("project", data.project);
    requireValue("items", data.items);
    data.items.forEach((item, index) => {
      requireValue(`items.${index}.description`, item.description);
      if (!(item.quantity > 0)) missing.push(`items.${index}.quantity`);
      if (!(item.unitPrice > 0)) missing.push(`items.${index}.unitPrice`);
    });
    if (!(data.amount > 0 || data.items.some((item) => item.amount > 0 || item.unitPrice > 0))) {
      missing.push("amount");
    }
    if (!data.description && data.items.every((item) => !item.description)) missing.push("description");
    if (data.invoiceDate && data.dueDate && data.dueDate < data.invoiceDate) {
      missing.push("dueDate");
    }
  }
  if (missing.length || invalid.length) {
    const error = new Error("Submission is incomplete.");
    error.code = "INCOMPLETE_SUBMISSION";
    error.fields = [...new Set(missing), ...invalid];
    throw error;
  }
}

/**
 * @param {string} type
 * @param {unknown} input
 * @param {{ final?: boolean, now?: Date }} [options]
 */
export function validateSubmissionData(type, input, options = {}) {
  const { final = false, now } = options;
  const schema = schemas[type];
  if (!schema) {
    const error = new Error("Unsupported submission type.");
    error.code = "INVALID_SUBMISSION_TYPE";
    throw error;
  }
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const error = new Error("Submission data is invalid.");
    error.code = "VALIDATION_ERROR";
    error.issues = result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      code: issue.code,
      ...(type === "news" && newsUrlValidationMessages[issue.path.join(".")]
        ? { message: newsUrlValidationMessages[issue.path.join(".")] } : {})
    }));
    throw error;
  }
  if (type === "news") {
    result.data.content = paragraphs(result.data.content);
    if (!result.data.summary && result.data.excerpt) result.data.summary = result.data.excerpt;
    const links = result.data.links.filter((link) => link.label || link.url);
    if (result.data.registrationUrl && isSafeExternalUrl(result.data.registrationUrl) &&
        !links.some((link) => link.url === result.data.registrationUrl)) {
      links.push({ label: "Registreeru", url: result.data.registrationUrl });
    }
    result.data.links = final
      ? links.filter((link, index) => links.findIndex((other) => other.url === link.url) === index)
      : links;
    if (result.data.content[0]?.startsWith(detectToProtectPrefix)) {
      result.data.content = result.data.content.filter((paragraph) =>
        paragraph !== detectToProtectLinks[0].url);
      const otherLinks = result.data.links.filter((link) =>
        !detectToProtectLinks.some((required) => required.url === link.url));
      result.data.links = [...otherLinks.slice(0, 8), ...detectToProtectLinks];
    }
  }
  if (type === "expense") {
    if (!result.data.goal && result.data.purpose) result.data.goal = result.data.purpose;
    if (result.data.items.length) {
      result.data.items = result.data.items.map((item) => {
        const requestedEUR = toCentsExact(item.requestedEUR || item.amount) / 100;
        // Old drafts can already contain synthetic zeroes for totalEUR and
        // originalTotal. Prefer the first positive gross alias, then the UI's
        // single amount field, and persist one canonical gross value.
        const grossSource = [item.totalEUR, item.originalTotal, item.amount, requestedEUR]
          .find((value) => Number(value) > 0) || 0;
        return {
          ...item,
          provider: item.provider || item.vendor,
          sourceDocumentNumber: item.sourceDocumentNumber || item.documentNumber || item.sourceDocument,
          totalEUR: toCentsExact(grossSource) / 100,
          requestedEUR
        };
      });
      // Sum whole cents: 0.1 + 0.2 style float drift never reaches the total.
      result.data.amount = result.data.items.reduce((sum, item) => sum + toCentsExact(item.requestedEUR), 0) / 100;
      result.data.requestedTotalEUR = result.data.amount;
    }
  }
  if (type === "invoice") {
    if (!result.data.registryCode && result.data.registrationCode) {
      result.data.registryCode = result.data.registrationCode;
    }
    if (result.data.items.length) {
      result.data.items = result.data.items.map((item) => {
        // Use the same cent-based calculation as the generated invoice so
        // fractional input cannot produce different saved and document totals.
        const unitPriceCents = Math.round(item.unitPrice * 100);
        const amount = Math.round(item.quantity * unitPriceCents) / 100;
        return { ...item, unitPrice: unitPriceCents / 100, amount, total: amount };
      });
      result.data.amount = result.data.items.reduce((sum, item) => sum + Math.round(item.amount * 100), 0) / 100;
    }
  }
  // Derived totals must obey the same bounds as persisted input; otherwise a
  // draft can save successfully but fail validation when reopened unchanged.
  if (type === "expense" || type === "invoice") {
    const totals = [["amount", result.data.amount], ...result.data.items.map((item, index) =>
      [`items.${index}.amount`, item.amount])];
    const issues = totals.filter(([, value]) => value !== undefined && !money.safeParse(value).success)
      .map(([path]) => ({ path, code: "too_big" }));
    if (issues.length) {
      throw Object.assign(new Error("Submission data is invalid."), { code: "VALIDATION_ERROR", issues });
    }
  }
  if (final) ensureFinal(type, result.data, { now });
  return result.data;
}

export const reviewSchema = z.object({
  decision: z.enum(["approve", "needs_changes", "reject"]),
  comment: z.string().trim().max(4_000).optional().default("")
}).strict().superRefine((value, context) => {
  if (["needs_changes", "reject"].includes(value.decision) && !value.comment) {
    context.addIssue({ code: "custom", path: ["comment"], message: "Comment is required." });
  }
});

export const aiRequestSchema = z.object({
  text: z.string().trim().min(1).max(8_000),
  field: z.enum([
    "news.title",
    "news.summary",
    "news.content",
    "expense.activity",
    "expense.goal",
    "expense.result",
    "expense.necessity",
    "expense.participants",
    "invoice.description",
    "invoice.additionalInfo",
    "resignation.reason"
  ]),
  mode: z.enum(["fix_language", "formal", "news"]),
  language: z.enum(["et", "en", "ru"])
}).strict();
