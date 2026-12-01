import { z } from "zod";
import { detailLabels, optionalFieldLabels, termLabels } from "../public/financial-values.js";
import { categoryId, financialFormat, projectNumber } from "./financial-validation.js";
import { expensePolicy, expenseSettingsInput } from "./expense-policy.js";

const termDefaults = z.object(Object.fromEntries(
  Object.keys(termLabels).map(key => [key, z.string().trim().max(1500).optional()]),
));

function profile(kind) {
  return z.object({
    format: financialFormat,
    description: z.string().trim().max(1000),
    visibleFields: z.array(z.enum(Object.keys(optionalFieldLabels))).max(Object.keys(optionalFieldLabels).length),
    sections: z.array(z.enum(Object.keys(detailLabels[kind]))).max(Object.keys(detailLabels[kind]).length),
    terms: termDefaults,
  }).partial();
}

const invoice = profile("invoice");
const quotation = profile("quotation");
const referencePolicy = z.object({
  projectless: z.enum(["year-sequence", "omit", "configured-project"]),
  projectCode: z.union([projectNumber, z.literal("")]).default(""),
}).refine(value => value.projectless !== "configured-project" || value.projectCode !== "");

export const financialSettingsInput = z.object({
  version: z.number().int().nonnegative(),
  defaults: z.object({ invoice, quotation }),
  referencePolicy,
  categories: z.array(z.object({
    id: categoryId,
    name: z.string().trim().min(1).max(100),
    invoice: invoice.optional(),
    quotation: quotation.optional(),
  })).max(50).refine(categories => new Set(categories.map(category => category.id)).size === categories.length),
  // Kuluaruanne projects, approver and document rules. The invoice settings
  // form omits this key; the route then keeps the saved value.
  expense: expenseSettingsInput.optional(),
});

function organizationDefaults(kind, saved) {
  return {
    format: "simple",
    description: "",
    visibleFields: Object.keys(optionalFieldLabels).filter(key =>
      kind === "invoice" ? key !== "serviceName" : !["supplyDate", "explanation"].includes(key),
    ),
    sections: Object.keys(detailLabels[kind]),
    terms: {},
    ...saved,
  };
}

export function financialSettings(saved) {
  const config = saved?.config;
  return {
    settingsVersion: saved?.version ?? 0,
    categories: config?.categories ?? [],
    defaults: {
      invoice: organizationDefaults("invoice", config?.defaults?.invoice),
      quotation: organizationDefaults("quotation", config?.defaults?.quotation),
    },
    referencePolicy: config?.referencePolicy ?? { projectless: "year-sequence", projectCode: "" },
    expense: expensePolicy(config?.expense),
  };
}
