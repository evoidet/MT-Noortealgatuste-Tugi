import assert from "node:assert/strict";
import test from "node:test";
import PizZip from "pizzip";
import { buildExpenseZip, expensePackageInstructions } from "../src/expense-package.js";

test("expense package has one named folder, unchanged documents and forwarding instructions", () => {
  const result = buildExpenseZip({
    fileBase: "kuluaruanne_ka-test_maasikas_mari",
    reportNumber: "KA-TEST",
    submitterEmail: "mari@noortetugi.ee",
    financeMailbox: "finance@noortetugi.ee",
    copyEmails: ["egor.stepanov@noortetugi.ee", "mihhail.komarov@noortetugi.ee"],
    files: [
      { filename: "report.pdf", content: Buffer.from("pdf") },
      { filename: "ka-test_r01_maksekinnitus_lhv.pdf", content: Buffer.from("bank") }
    ]
  });
  assert.equal(result.contentType, "application/zip");
  assert.match(result.filename, /^kuluaruanne_ka-test_maasikas_mari\.zip$/);
  const zip = new PizZip(result.content);
  assert.equal(zip.file(/report\.pdf$/)[0].asText(), "pdf");
  assert.equal(zip.file(/maksekinnitus_lhv\.pdf$/)[0].asText(), "bank");
  const guide = zip.file(/JUHEND\.txt$/)[0].asText();
  assert.match(guide, /finance@noortetugi\.ee/);
  assert.match(guide, /egor\.stepanov@noortetugi\.ee/);
  assert.match(guide, /mihhail\.komarov@noortetugi\.ee/);
  assert.match(guide, /pangast eksporditud PDF-i/);
  assert.match(expensePackageInstructions({ reportNumber: "KA-TEST" }), /DigiDoc4/);
  // Without configuration no address is invented.
  assert.doesNotMatch(expensePackageInstructions({ reportNumber: "KA-TEST" }), /@/);
});
