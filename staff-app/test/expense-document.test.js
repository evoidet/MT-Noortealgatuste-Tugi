import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";

import {
  expenseAttachmentNames, expenseDocumentModel, expenseFileBase, expenseReportNumber, fileSlug, generateExpensePdf,
} from "../src/expense-document.js";

// Fictitious people and accounts only.
const submission = { id: "6559a6ad-1111-4222-8333-444455556666" };

function pdfText(buffer) {
  // Page content streams are Flate-compressed; collect the readable glyph runs.
  const source = buffer.toString("latin1");
  let text = "";
  for (const match of source.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try { text += inflateSync(Buffer.from(match[1], "latin1")).toString("latin1"); } catch { /* fonts, images */ }
  }
  return text;
}

const pageCount = (buffer) => (buffer.toString("latin1").match(/\/Type \/Page\b/g) || []).length;

test("file names use the existing report id and an ASCII last_first name", () => {
  assert.equal(expenseReportNumber({}, submission), "KA-6559A6AD");
  assert.equal(expenseReportNumber({ documentNumber: "KA-2026-099" }, submission), "KA-2026-099");
  assert.equal(expenseFileBase("KA-6559A6AD", "Õie Ööäär"), "kuluaruanne_ka-6559a6ad_ooaar_oie");
  assert.equal(expenseFileBase("KA-6559A6AD", "Mari-Liis  Šarõ Žukova"), "kuluaruanne_ka-6559a6ad_zukova_mari-liis-saro");
  assert.equal(expenseFileBase("KA-1", ""), "kuluaruanne_ka-1_taotleja_x");
  assert.equal(fileSlug('../../a<b>:"c|?*'), "a-b-c");
});

test("attachment names show rows and role, stay unique and keep the extension", () => {
  const items = [
    { receiptAttachmentIds: ["r1"], paymentAttachmentIds: ["bank"] },
    { receiptAttachmentIds: ["r2"], paymentAttachmentIds: ["bank"] },
  ];
  const names = expenseAttachmentNames("KA-6559A6AD", items, [
    { id: "r1", originalName: "Bolt 14.11.PDF" },
    { id: "r2", originalName: "Bolt 14.11.pdf" },
    { id: "bank", originalName: "LHV väljavõte.pdf" },
    { id: "x1", originalName: "kutse.jpeg" },
    { id: "x2", originalName: "kutse.jpeg" },
  ]);
  assert.deepEqual([...names.values()], [
    "ka-6559a6ad_r01_kuludokument_bolt-14-11.pdf",
    "ka-6559a6ad_r02_kuludokument_bolt-14-11.pdf",
    "ka-6559a6ad_r01-02_maksekinnitus_lhv-valjavote.pdf",
    "ka-6559a6ad_lisa_kutse.jpg",
    "ka-6559a6ad_lisa_kutse-2.jpg",
  ]);
});

test("the document model totals in cents and never names an unassigned approver", () => {
  const model = expenseDocumentModel({
    submission,
    recipient: { name: "Õie Ööäär" },
    data: {
      project: "G01 – Noorte Tunnustusgala", iban: "EE371010101010101010",
      items: [
        { date: "2026-11-14", vendor: "Takso", description: "Üritusele", documentNumber: "EE1326-1434735", amount: 9.05, requestedEUR: 9.05, totalEUR: 9.05 },
        { date: "2026-11-15", vendor: "Takso", description: "Tagasi", documentNumber: "EE1326-1442291", amount: 11.96, requestedEUR: 11.96, totalEUR: 11.96 },
        { date: "2026-11-15", vendor: "Pood", description: "Osaliselt", documentNumber: "P-1", amount: 0.1, requestedEUR: 0.1, totalEUR: 0.3 },
      ],
    },
  });
  assert.equal(model.total, "21,11 €");
  assert.equal(model.excluded, "0,20 €");
  assert.equal(model.items[1].date, "15.11.2026");
  assert.deepEqual(model.approver, { name: "", role: "" });
  assert.equal(model.fileBase, "kuluaruanne_ka-6559a6ad_ooaar_oie");
});

test("the PDF is a valid A4 document that grows to more pages for long reports", async () => {
  const short = await generateExpensePdf(expenseDocumentModel({
    submission, recipient: { name: "Õie Ööäär" },
    data: { items: [{ date: "2026-11-14", vendor: "Takso", description: "Transport", documentNumber: "T-1", amount: 9.05 }] },
  }));
  assert.equal(short.subarray(0, 5).toString(), "%PDF-");
  assert.match(short.toString("latin1"), /\/MediaBox \[0 0 595\.28 841\.89\]/);
  assert.match(pdfText(short), /Tj|TJ/);

  const long = await generateExpensePdf(expenseDocumentModel({
    submission, recipient: { name: "Õie Ööäär" },
    data: {
      activity: "Pikk tekst õäöü. ".repeat(250).slice(0, 4000),
      items: Array.from({ length: 50 }, (_, index) => ({
        date: "2026-11-14", vendor: `Müüja ${index}`, description: "kirjeldus ".repeat(40), documentNumber: `T-${index}`, amount: 1,
      })),
    },
  }));
  assert.ok(pageCount(long) > pageCount(short), "long reports continue on further pages");
});
