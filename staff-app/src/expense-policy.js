import { z } from "zod";

// Kuluaruanne rules that depend on the financial regulation (finantsreglement),
// which is still being drafted. They are stored in the existing
// financial_settings.config under "expense" and are never hard-coded into
// generated documents.

// Seed list from the accounting workbook "Projektide ülevaade"
// (Obsidian: 40-Processes/Finants/Projektikoodid.md, 27.11.2026).
// Saved settings replace this list completely.
export const DEFAULT_EXPENSE_PROJECTS = Object.freeze([
  { code: "G01", name: "Noorte Tunnustusgala", active: true },
  { code: "L01", name: "Projektikirjutamise laager", active: true },
  { code: "O01", name: "Organisatsiooni üldtegevus ja areng", active: true },
  { code: "K01", name: "Koolitusprogramm", active: true },
  { code: "K02", name: "K-J Koolidemokraatia – ideest otsuseni", active: true },
  { code: "L02", name: "Lõbusad õppevideod eesti keele õppimiseks", active: true },
  { code: "E01", name: "Erasmus", active: false },
].map((project) => Object.freeze(project)));

// Requiring both documents is the conservative default; the regulation may
// relax either rule. No minimum amount or submission deadline is applied:
// those must come from this organization's own regulation.
export const DEFAULT_EXPENSE_RULES = Object.freeze({
  requireReceiptPerRow: true,
  requirePaymentProof: true,
  // The current process signs after submission, so a signed DigiDoc container
  // is optional until the financial regulation decides otherwise. An uploaded
  // container is always checked.
  requireSignedContainer: false,
});

export const projectCode = z.string().trim().toUpperCase().regex(/^[A-Z]\d{2}$/);

export const expenseSettingsInput = z.object({
  projects: z.array(z.object({
    code: projectCode,
    name: z.string().trim().min(1).max(160),
    active: z.boolean().default(true),
  }).strict()).max(100)
    .refine((projects) => new Set(projects.map((project) => project.code)).size === projects.length,
      { message: "Projektikoodid peavad olema unikaalsed." }),
  approver: z.object({
    name: z.string().trim().max(160).default(""),
    role: z.string().trim().max(160).default(""),
  }).strict(),
  rules: z.object({
    requireReceiptPerRow: z.boolean(),
    requirePaymentProof: z.boolean(),
    requireSignedContainer: z.boolean().optional(),
  }).strict(),
}).partial().strict();

/** @param {unknown} saved the stored financial_settings.config.expense value */
export function expensePolicy(saved) {
  const parsed = expenseSettingsInput.safeParse(saved ?? {});
  const value = parsed.success ? parsed.data : {};
  return {
    projects: (value.projects ?? DEFAULT_EXPENSE_PROJECTS).map((project) => ({ ...project })),
    approver: { name: value.approver?.name ?? "", role: value.approver?.role ?? "" },
    rules: { ...DEFAULT_EXPENSE_RULES, ...(value.rules ?? {}) },
    configured: Boolean(parsed.success && saved),
  };
}

export function findExpenseProject(policy, code) {
  const normalized = String(code || "").trim().toUpperCase();
  return policy.projects.find((project) => project.code === normalized) || null;
}

export function expenseProjectLabel(project) {
  return project ? `${project.code} – ${project.name}` : "";
}

/**
 * Reports created with per-row document links carry the link arrays on their
 * rows. Older reports keep the single primary-attachment rule.
 * @param {any} data
 */
export function usesRowDocumentLinks(data) {
  return Array.isArray(data?.items) && data.items.some((item) =>
    Array.isArray(item?.receiptAttachmentIds) || Array.isArray(item?.paymentAttachmentIds));
}

/**
 * Field issues for missing or unknown row documents. Never throws.
 * @param {any} data validated expense data
 * @param {Array<{id: string, storageStatus?: string, mimeType?: string}>} attachments
 * @param {{ rules: { requireReceiptPerRow: boolean, requirePaymentProof: boolean, requireSignedContainer?: boolean } }} policy
 */
export function expenseDocumentIssues(data, attachments, policy) {
  if (!usesRowDocumentLinks(data)) return [];
  // A signed container is not a row document.
  const ready = new Set(attachments
    .filter((attachment) => attachment.mimeType !== "application/vnd.etsi.asic-e+zip")
    .filter((attachment) => !attachment.storageStatus || attachment.storageStatus === "ready")
    .map((attachment) => attachment.id));
  const issues = [];
  data.items.forEach((item, index) => {
    const receipts = item.receiptAttachmentIds ?? [];
    const payments = item.paymentAttachmentIds ?? [];
    if ([...receipts, ...payments].some((id) => !ready.has(id))) {
      issues.push({ field: `items.${index}.documents`, reason: "attachment_missing" });
    }
    if (policy.rules.requireReceiptPerRow && !receipts.some((id) => ready.has(id))) {
      issues.push({ field: `items.${index}.receipt`, reason: "receipt_required" });
    }
    if (policy.rules.requirePaymentProof && !payments.some((id) => ready.has(id))) {
      issues.push({ field: `items.${index}.payment`, reason: "payment_proof_required" });
    }
  });
  return issues;
}

/**
 * @param {any} data validated expense data
 * @param {ReturnType<typeof expensePolicy>} policy
 */
export function expenseProjectIssues(data, policy) {
  if (!policy.projects.length) return [];
  const project = findExpenseProject(policy, data.projectCode);
  if (!data.projectCode) return [{ field: "project", reason: "project_not_selected" }];
  if (!project || !project.active) return [{ field: "project", reason: "unknown_project" }];
  return [];
}
