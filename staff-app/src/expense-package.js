import PizZip from "pizzip";
export const EXPENSE_FINANCE_EMAIL = "finance@noortetugi.ee";
export const EXPENSE_COPY_EMAILS = Object.freeze([
  "egor.stepanov@noortetugi.ee",
  "mihhail.komarov@noortetugi.ee"
]);

/** @param {{ reportNumber?: string, submitterEmail?: string }} [options] */
export function expensePackageInstructions({ reportNumber, submitterEmail = "" } = {}) {
  return [
    `KULUARUANNE ${String(reportNumber || "").trim()}`,
    "",
    "1. Kontrolli, et aruande PDF/DOCX, kõik kuludokumendid ja maksekinnitused on olemas.",
    "2. Kasuta pangast eksporditud PDF-i. Ekraanipilt ei asenda maksekinnituse PDF-i.",
    "3. Ava .asice fail DigiDoc4-s, allkirjasta ID-kaardi, Mobiil-ID või Smart-ID-ga ja salvesta.",
    `4. Saada allkirjastatud .asice aadressile ${EXPENSE_FINANCE_EMAIL}.`,
    `5. Lisa koopiasse ${EXPENSE_COPY_EMAILS.join(" ja ")}.`,
    submitterEmail ? `6. Saatja/kontakt: ${submitterEmail}.` : "",
    "",
    "Ära nimeta ega muuda arhiivis olevaid tõendusfaile käsitsi. Süsteem on nimed juba standardiseerinud."
  ].filter(Boolean).join("\r\n");
}

/** @param {{ fileBase?: string, reportNumber?: string, submitterEmail?: string, files?: Array<{filename?: string, content?: Buffer | Uint8Array | string}> }} input */
export function buildExpenseZip({ fileBase, reportNumber, submitterEmail, files }) {
  const safeBase = String(fileBase || "kuluaruanne")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100) || "kuluaruanne";
  const zip = new PizZip();
  const folder = zip.folder(safeBase);
  for (const file of files || []) {
    if (!file?.filename || !file?.content) continue;
    folder.file(file.filename, file.content, { binary: true });
  }
  folder.file("JUHEND.txt", expensePackageInstructions({ reportNumber, submitterEmail }));
  return {
    filename: `${safeBase}.zip`,
    contentType: "application/zip",
    content: zip.generate({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } })
  };
}
