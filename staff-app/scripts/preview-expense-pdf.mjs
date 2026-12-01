// Renders synthetic Kuluaruanne PDFs for visual review. No real personal or
// bank data: names and IBANs are fictitious.
// Usage (repository root): node staff-app/scripts/preview-expense-pdf.mjs
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expenseDocumentModel, generateExpensePdf } from "../src/expense-document.js";

const output = resolve("staff-app/private/generated/expense-pdf-review");
await mkdir(output, { recursive: true });

const attachment = (n, name) => ({ id: `att-${n}`, originalName: name });
const base = {
  projectCode: "G01", project: "G01 – Noorte Tunnustusgala", documentDate: "2026-11-16",
  email: "oie.ooaar@example.test", accountHolder: "Õie Ööäär", iban: "EE371010101010101010",
  claimantRole: "Vabatahtlik, gala korraldusmeeskond", expenseCategory: "Transport",
  purpose: "Transport Noorte Tunnustusgala ettevalmistusele ja tagasi.",
  activity: "Osalesin gala ürituse ettevalmistamisel Kohtla-Järvel.",
  result: "Saal ja tehnika olid õigeks ajaks valmis.",
};
const short = {
  ...base,
  items: [
    { date: "2026-11-14", vendor: "Bolt Operations OÜ", description: "Transpordikulu üritusele", documentNumber: "EE1326-1434735",
      amount: 9.05, requestedEUR: 9.05, totalEUR: 9.05, receiptAttachmentIds: ["att-1"], paymentAttachmentIds: ["att-3"] },
    { date: "2026-11-15", vendor: "Bolt Operations OÜ", description: "Transpordikulu tagasi", documentNumber: "EE1326-1442291",
      amount: 11.96, requestedEUR: 11.96, totalEUR: 11.96, receiptAttachmentIds: ["att-2"], paymentAttachmentIds: ["att-3"] },
  ],
};
const long = {
  ...base,
  activity: "Pikk tegevuse kirjeldus õäöüšž. ".repeat(125).slice(0, 3999),
  purpose: "Eesmärk ja vajalikkus. ".repeat(170).slice(0, 3999),
  participants: "Osalejad: noored Ida-Virumaalt. ".repeat(60).slice(0, 1999),
  items: Array.from({ length: 50 }, (_, index) => ({
    date: "2026-11-14", vendor: `Pikk müüja nimi ${index + 1} OÜ ${"väga pikk ".repeat(6)}`,
    description: `Kulu ${index + 1}: ${"kirjeldus mitmel real õäöü ".repeat(8)}`, documentNumber: `TSEKK-${1000 + index}`,
    amount: 10.01 + index, requestedEUR: 10.01 + index, totalEUR: 12.5 + index,
  })),
};
const cases = {
  short: { data: short, attachments: [attachment(1, "Bolt 14.11.pdf"), attachment(2, "Bolt 15.11.pdf"), attachment(3, "LHV väljavõte nov.pdf")],
    approver: { name: "", role: "" } },
  long: { data: long, attachments: [attachment(9, "lisa.pdf")], approver: { name: "Mari Maasikas", role: "finantsjuht" } },
};
for (const [name, input] of Object.entries(cases)) {
  const model = expenseDocumentModel({ ...input, submission: { id: "6559a6ad-0000-4000-8000-000000000000" },
    recipient: { name: "Õie Ööäär" } });
  const buffer = await generateExpensePdf(model);
  await writeFile(resolve(output, `${name}.pdf`), buffer);
  console.log(name, model.fileBase, model.total, buffer.length);
}
