// Shared browser/server arithmetic: decimal input -> integer units, half-up per line.
export const termLabels = Object.freeze({
  delivery: "Täitmise koht / tarneviis",
  costs: "Hinna sisu ja lisakulud",
  payment: "Maksetingimused",
  confirmation: "Kinnitamine",
  changes: "Muudatused",
  annexes: "Lisad",
});
export const optionalFieldLabels = Object.freeze({
  registrationCode: "Registrikood",
  contact: "Kontaktisik",
  email: "E-post",
  phone: "Telefon",
  execution: "Täitmise aeg",
  supplyDate: "Kauba / teenuse kuupäev",
  project: "Projekti / lepingu viide",
  reference: "Viide",
  explanation: "Selgitus",
  serviceName: "Teenuse või projekti nimi",
});
export const detailLabels = Object.freeze({
  invoice: Object.freeze({
    description: "Teenuse täpsem kirjeldus",
    project: "Projekti teave",
    contract: "Lepingu viited",
    deliverables: "Üleantavad tulemused",
    completion: "Tööde valmimine",
    conditions: "Lisatingimused",
    notes: "Selgitavad märkused",
  }),
  quotation: Object.freeze({
    description: "Projekti kirjeldus",
    objectives: "Eesmärgid",
    audience: "Sihtrühm",
    outcomes: "Oodatavad tulemused",
    preparation: "Ettevalmistus",
    activities: "Tegevused",
    methodology: "Metoodika",
    timeline: "Ajakava",
    deliverables: "Üleantavad tulemused",
    experts: "Meeskond ja eksperdid",
    payment: "Täiendavad maksetingimused",
    requirements: "Projekti erinõuded",
    contractual: "Täiendav lepinguteave",
  }),
});
export const expertFieldLabels = Object.freeze({
  name: "Nimi",
  role: "Roll",
  organization: "Organisatsioon",
  responsibilities: "Vastutus",
  status: "Osalemise staatus",
});
export function decimalUnits(value, precision = 2) {
  const text = String(value ?? "")
    .trim()
    .replace(",", ".");
  if (!new RegExp(`^\\d{1,9}(?:\\.\\d{1,${precision}})?$`).test(text))
    throw new Error("Vigane arv.");
  const [whole, fraction = ""] = text.split(".");
  return (
    BigInt(whole) * 10n ** BigInt(precision) +
    BigInt(fraction.padEnd(precision, "0"))
  );
}
export function totals(items, vatRate = 0, { allowIncomplete = false } = {}) {
  const lines = items.map((item) => {
    const missingQuantity = String(item.quantity ?? "").trim() === "";
    const missingPrice = String(item.unitPrice ?? "").trim() === "";
    if (allowIncomplete && (missingQuantity || missingPrice)) {
      if (!missingQuantity && decimalUnits(item.quantity, 4) === 0n)
        throw new Error("Kogus peab olema suurem kui null.");
      if (!missingPrice) decimalUnits(item.unitPrice);
      return null;
    }
    const quantity = decimalUnits(item.quantity, 4);
    const price = decimalUnits(item.unitPrice);
    if (quantity === 0n) throw new Error("Kogus peab olema suurem kui null.");
    const cents = (quantity * price + 5000n) / 10000n;
    if (cents > 100000000000n) throw new Error("Summa on liiga suur.");
    return Number(cents);
  });
  const subtotal = lines.reduce((sum, value) => sum + (value ?? 0), 0);
  const vat = Number(
    (BigInt(subtotal) * decimalUnits(vatRate) + 5000n) / 10000n,
  );
  return { lines, subtotal, vat, total: subtotal + vat };
}
export const money = (cents) =>
  new Intl.NumberFormat("et-EE", { style: "currency", currency: "EUR", useGrouping: "always" }).format(
    cents / 100,
  );
export const dateText = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value || "")
    ? value.split("-").reverse().join(".")
    : "";

export function sellerContactLines(issuer) {
  return [
    ['Telefon', issuer.phone], ['Mobiil', issuer.mobile], ['Veebileht', issuer.website],
  ].filter(([, value]) => value?.trim()).map(([label, value]) => `${label}: ${value.trim()}`);
}

export function sellerVatDescription(issuer) {
  if (!issuer.vatRegistered) return 'Ei ole käibemaksukohustuslane.';
  return issuer.vatNumber ? `Käibemaksukohustuslase number: ${issuer.vatNumber}.` : 'Käibemaksukohustuslane.';
}
