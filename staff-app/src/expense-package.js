import PizZip from "pizzip";

// Addresses come from the central finance configuration
// (config.financeNotificationEmail / config.financeCopyEmails.expense), never
// from constants or from form data.

/** @param {{ reportNumber?: string, submitterEmail?: string, financeMailbox?: string, copyEmails?: string[] }} [options] */
export function expensePackageInstructions({ reportNumber, submitterEmail = "", financeMailbox = "", copyEmails = [] } = {}) {
  const copies = (copyEmails || []).filter(Boolean);
  return [
    `KULUARUANNE ${String(reportNumber || "").trim()}`,
    "",
    "1. Kontrolli, et aruande PDF/DOCX, kõik kuludokumendid ja maksekinnitused on olemas.",
    "2. Kasuta pangast eksporditud PDF-i. Ekraanipilt ei asenda maksekinnituse PDF-i.",
    "3. Ava .asice fail DigiDoc4-s, allkirjasta ID-kaardi, Mobiil-ID või Smart-ID-ga ja salvesta.",
    financeMailbox ? `4. Saada allkirjastatud .asice aadressile ${financeMailbox}.` : "4. Lisa allkirjastatud .asice töökeskkonnas aruande juurde.",
    copies.length ? `5. Lisa koopiasse ${copies.join(" ja ")}.` : "",
    submitterEmail ? `Esitaja kontakt: ${submitterEmail}.` : "",
    "",
    "Ära nimeta ega muuda arhiivis olevaid tõendusfaile käsitsi. Süsteem on nimed juba standardiseerinud."
  ].filter(Boolean).join("\r\n");
}

/** @param {{ fileBase?: string, reportNumber?: string, submitterEmail?: string, financeMailbox?: string, copyEmails?: string[], files?: Array<{filename?: string, content?: Buffer | Uint8Array | string}> }} input */
export function buildExpenseZip({ fileBase, reportNumber, submitterEmail, financeMailbox, copyEmails, files }) {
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
  folder.file("JUHEND.txt", expensePackageInstructions({ reportNumber, submitterEmail, financeMailbox, copyEmails }));
  return {
    filename: `${safeBase}.zip`,
    contentType: "application/zip",
    content: zip.generate({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } })
  };
}
