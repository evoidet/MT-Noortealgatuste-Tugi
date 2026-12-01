import { z } from "zod";

// Shared supplier identity. VAT is intentionally explicit, never inferred from an address.
export const organization = Object.freeze({
  name: "MTÜ Noortealgatuste Tugi",
  registrationCode: "80652930",
  address: "Ida-Viru maakond, Kohtla-Järve linn, Ahtme linnaosa, Maleva tn 35-32, 31025",
  email: "juhatus@noortetugi.ee",
  phone: "+372 5695 5261",
  mobile: "+372 5887 9888",
  website: "noortetugi.ee",
  bank: "AS LHV Pank",
  iban: "EE077700771011606476",
  bic: "LHVBEE22",
});
const issuerDetails = z.strictObject({
  name: z.string().trim().min(1).max(150),
  registrationCode: z.string().trim().regex(/^\d{8}$/),
  address: z.string().trim().min(1).max(300),
  email: z.email().max(254),
  phone: z.string().trim().max(80),
  mobile: z.string().trim().max(80),
  website: z.string().trim().max(150),
  bank: z.string().trim().min(1).max(100),
  iban: z.string().trim().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/),
  bic: z.string().trim().regex(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/),
}).partial();

export function financialIssuer(env = process.env) {
  const status = env.FINANCE_VAT_REGISTERED;
  if (!["true", "false"].includes(status)) return null;
  const vatRegistered = status === "true";
  const vatNumber = String(env.FINANCE_VAT_NUMBER || "").trim();
  const rate = Number(env.FINANCE_VAT_RATE);
  if (
    vatRegistered &&
    (!/^EE\d{9}$/.test(vatNumber) ||
      !Number.isFinite(rate) ||
      rate <= 0 ||
      rate > 100)
  )
    return null;
  let details = {};
  try {
    if (env.FINANCE_ISSUER_DETAILS)
      details = issuerDetails.parse(JSON.parse(env.FINANCE_ISSUER_DETAILS));
  } catch {
    return null;
  }
  return {
    ...organization,
    ...details,
    vatRegistered,
    vatNumber: vatRegistered ? vatNumber : "",
    vatRate: vatRegistered ? rate : 0,
  };
}

export function completeDraftIssuer(saved, configured) {
  if (!configured) return saved;
  const { vatRegistered, vatNumber, vatRate, ...details } = configured;
  const issuer = { ...saved };
  for (const [key, value] of Object.entries(details)) {
    const stored = issuer[key];
    if (stored == null || (typeof stored === "string" && !stored.trim())) issuer[key] = value;
  }
  // VAT and the saved amounts belong to the same snapshot.
  if (typeof issuer.vatRegistered !== "boolean") Object.assign(issuer, { vatRegistered, vatNumber, vatRate });
  return issuer;
}
