import PDFDocument from "pdfkit";
import { fileURLToPath } from "node:url";
import { formatDate, formatMoney } from "../public/document-values.js";
import { organization } from "./organization.js";

// Kuluaruanne 2.0 main document (PDF) and the shared file-naming standard.
// The PDF is the document that is signed in DigiDoc4 and archived; the
// existing DOCX stays available with the same base name.

const assets = fileURLToPath(new URL("../private/templates/documents/financial/", import.meta.url));
const green = "#0e3b03";
const pale = "#f7faf0";
const border = "#b9c9ad";
const muted = "#55707a";
const ink = "#1f2a1f";
const left = 43;
const width = 514;
const top = 38;
const bottom = 770;

export const PDF_CONTENT_TYPE = "application/pdf";

/** The report's existing unique identifier, e.g. KA-6559A6AD. */
export function expenseReportNumber(data = {}, submission = {}) {
  const explicit = String(data.documentNumber || data.number || "").trim();
  if (explicit) return explicit;
  return submission?.id ? `KA-${String(submission.id).slice(0, 8).toUpperCase()}` : "KA-MUSTAND";
}

/** Lowercase ASCII slug: Estonian letters lose their diacritics, other characters become "-". */
export function fileSlug(value, fallback = "x", maxLength = 40) {
  const slug = String(value ?? "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return slug || fallback;
}

/**
 * kuluaruanne_<report-id>_<lastname>_<firstname>. The last word of the name is
 * the family name; every other word is part of the first name.
 */
export function expenseFileBase(reportNumber, personName) {
  const words = String(personName || "").trim().split(/\s+/).filter(Boolean);
  const lastName = words.length ? words.at(-1) : "";
  const firstName = words.slice(0, -1).join(" ");
  return ["kuluaruanne", fileSlug(reportNumber, "ka"), fileSlug(lastName, "taotleja"), fileSlug(firstName, "x")]
    .join("_");
}

function extension(name) {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ""));
  return match ? `.${match[1].toLowerCase().replace("jpeg", "jpg")}` : "";
}

function rowList(rows) {
  return rows.map((row) => String(row).padStart(2, "0")).join("-");
}

/**
 * Archive/mail names for the uploaded files: <report-id>_<rows>_<role>_<original>.<ext>.
 * File contents are never changed. Names are unique within one report.
 * @param {string} reportNumber
 * @param {any[]} items
 * @param {Array<{ id: string, originalName?: string }>} attachments
 */
export function expenseAttachmentNames(reportNumber, items = [], attachments = []) {
  const roles = new Map();
  items.forEach((item, index) => {
    for (const [role, ids] of [["kuludokument", item?.receiptAttachmentIds], ["maksekinnitus", item?.paymentAttachmentIds]]) {
      for (const id of ids || []) {
        const entry = roles.get(id) || { role, rows: [] };
        // A file used as both receipt and proof keeps the receipt label.
        if (entry.role !== role && role === "kuludokument") entry.role = role;
        if (!entry.rows.includes(index + 1)) entry.rows.push(index + 1);
        roles.set(id, entry);
      }
    }
  });
  const report = fileSlug(reportNumber, "ka");
  const used = new Set();
  const names = new Map();
  for (const attachment of attachments) {
    const entry = roles.get(attachment.id);
    const stem = fileSlug(String(attachment.originalName || "fail").replace(/\.[^.]*$/, ""), "fail", 40);
    const base = entry
      ? `${report}_r${rowList(entry.rows)}_${entry.role}_${stem}`
      : `${report}_lisa_${stem}`;
    let name = `${base}${extension(attachment.originalName)}`;
    for (let copy = 2; used.has(name); copy += 1) name = `${base}-${copy}${extension(attachment.originalName)}`;
    used.add(name);
    names.set(attachment.id, name);
  }
  return names;
}

const cents = (value) => Math.round(Number(value || 0) * 100);

/**
 * Everything the PDF prints, derived from validated report data.
 * @param {{ data: any, submission?: any, recipient?: { name?: string, email?: string },
 *   approver?: { name?: string, role?: string }, attachments?: any[], status?: string }} input
 */
export function expenseDocumentModel({ data, submission = {}, recipient = {}, approver = {}, attachments: allAttachments = [] }) {
  // A signed DigiDoc container holds this PDF; listing it would change the
  // PDF that was signed.
  const attachments = allAttachments.filter((attachment) => attachment?.mimeType !== "application/vnd.etsi.asic-e+zip");
  const number = expenseReportNumber(data, submission);
  const items = (data.items || []).map((item, index) => {
    const requested = cents(item.requestedEUR ?? item.amount);
    const gross = cents(item.totalEUR ?? item.amount);
    return {
      number: String(index + 1),
      date: formatDate(item.date || item.expenseDate),
      vendor: String(item.vendor || item.provider || "—"),
      description: String(item.description || "—"),
      documentNumber: String(item.sourceDocumentNumber || item.documentNumber || item.sourceDocument || "—"),
      amount: formatMoney(requested),
      requested,
      excluded: Math.max(0, gross - requested),
    };
  });
  const total = items.reduce((sum, item) => sum + item.requested, 0);
  const excluded = items.reduce((sum, item) => sum + item.excluded, 0);
  const names = expenseAttachmentNames(number, data.items, attachments);
  const name = String(recipient.name || data.person || data.accountHolder || "—");
  // Dates come from the report content only (report date, else the latest
  // expense date). Status changes therefore never alter the PDF bytes, so a
  // container signed before submission still matches afterwards.
  const reportDate = data.documentDate || data.date ||
    (data.items || []).map((item) => item.date || item.expenseDate).filter(Boolean).sort().at(-1) || "";
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(reportDate) ? new Date(`${reportDate}T00:00:00.000Z`) : null;
  return {
    number,
    fileBase: expenseFileBase(number, name),
    generatedAt: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : new Date(0),
    date: reportDate ? formatDate(reportDate) : "—",
    project: String(data.project || data.projectCode || "—"),
    purpose: String(data.purpose || data.goal || "—"),
    activity: String(data.activity || "—"),
    result: String(data.result || "—"),
    participants: String(data.participants || ""),
    category: String(data.expenseCategory || "—"),
    applicant: {
      name,
      role: String(data.claimantRole || "—"),
      email: String(data.email || recipient.email || "—"),
      accountHolder: String(data.accountHolder || name),
      iban: String(data.iban || "—"),
    },
    items,
    total: formatMoney(total),
    excluded: excluded ? formatMoney(excluded) : "",
    attachments: attachments.map((attachment) => ({
      name: names.get(attachment.id) || String(attachment.originalName || "fail"),
      original: String(attachment.originalName || ""),
    })),
    approver: {
      name: String(approver.name || "").trim(),
      role: String(approver.role || "").trim(),
    },
  };
}

/** @param {ReturnType<typeof expenseDocumentModel>} model */
export function generateExpensePdf(model) {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({
      size: "A4", margin: 0, bufferPages: true,
      // A fixed date makes the same report revision produce byte-identical
      // PDFs, so a signed container can be compared with the current report.
      info: { Title: `Kuluaruanne ${model.number}`, Author: organization.name,
        Subject: "Kulude hüvitamise avaldus ja kuluaruanne",
        CreationDate: model.generatedAt, ModDate: model.generatedAt },
    });
    const chunks = [];
    pdf.on("data", (chunk) => chunks.push(chunk));
    pdf.on("error", reject);
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.registerFont("body", assets + "DejaVuSans.ttf");
    pdf.registerFont("bold", assets + "DejaVuSans-Bold.ttf");

    const font = ({ bold = false, color = ink, size = 9.5 } = {}) =>
      pdf.font(bold ? "bold" : "body").fontSize(size).fillColor(color);
    const padding = 6;
    const textHeight = (part, w) => {
      font(part);
      return pdf.heightOfString(part.text || " ", { width: w, lineGap: 1 });
    };
    const cellHeight = (parts, w) => parts.reduce((sum, part) => sum + textHeight(part, w - 2 * padding), 0);
    const rowHeight = (columns, cells, min = 22) =>
      Math.max(min, 2 * padding + Math.max(...cells.map((parts, i) => cellHeight(parts, columns[i]))));
    let y = top;
    let repeatHeader = null;
    const newPage = () => { pdf.addPage(); y = top; repeatHeader?.(); };
    const ensure = (h) => { if (y + h > bottom) newPage(); };

    // Rows never split: a single cell is limited in length by validation, so a
    // row always fits on an empty page. Long tables continue on the next page
    // with the column headings repeated.
    function row(columns, cells, { fills = [], min = 22, stroke = border, header = false } = {}) {
      const h = rowHeight(columns, cells, min);
      if (!header) ensure(h);
      let x = left;
      cells.forEach((parts, i) => {
        pdf.lineWidth(0.5).rect(x, y, columns[i], h).fillAndStroke(fills[i] || "#ffffff", stroke);
        let lineY = y + padding;
        for (const part of parts) {
          font(part).text(part.text, x + padding, lineY, { width: columns[i] - 2 * padding, align: part.align || "left", lineGap: 1 });
          lineY += textHeight(part, columns[i] - 2 * padding);
        }
        x += columns[i];
      });
      y += h;
    }
    const heading = (text) => {
      ensure(40);
      y += 12;
      font({ bold: true, size: 11, color: green }).text(text, left, y, { width });
      y += 17;
    };
    // Free text up to 4 000 characters: flows across pages, split at the
    // largest prefix that fits the remaining space.
    function flow(title, text) {
      const style = { size: 9 };
      ensure(34);
      font({ bold: true, size: 8.5, color: green }).text(title, left, y, { width });
      y += 13;
      let rest = String(text || "—");
      while (rest) {
        const space = bottom - y;
        if (textHeight({ ...style, text: rest }, width) <= space) {
          font(style).text(rest, left, y, { width, lineGap: 1 });
          y += textHeight({ ...style, text: rest }, width) + 8;
          return;
        }
        const chars = Array.from(rest);
        let low = 0;
        let high = chars.length;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          if (textHeight({ ...style, text: chars.slice(0, mid).join("") }, width) <= space) low = mid;
          else high = mid - 1;
        }
        // Prefer breaking after a space so words stay whole.
        const prefix = chars.slice(0, low).join("");
        const cut = low && prefix.lastIndexOf(" ") > low * 0.6 ? prefix.lastIndexOf(" ") : low;
        if (cut > 0) font(style).text(chars.slice(0, cut).join("").trimEnd(), left, y, { width, lineGap: 1 });
        rest = chars.slice(cut).join("").trimStart();
        newPage();
      }
    }
    const label = (text) => ({ text, bold: true, color: green, size: 8.5 });
    const value = (text, extra = {}) => ({ text, size: 9, ...extra });

    // A. Organisatsiooni andmed
    pdf.image(assets + "logo.png", left + 1, y, { fit: [165, 60] });
    font({ size: 8.5, color: muted }).text(
      [organization.name, `Registrikood ${organization.registrationCode}`, organization.address, `${organization.email} · ${organization.website}`].join("\n"),
      left + 230, y + 2, { width: width - 230, align: "right", lineGap: 1.5 });
    y += 72;

    // B. KULUARUANNE
    font({ bold: true, size: 20, color: green }).text("KULUARUANNE", left, y, { width });
    y += 25;
    font({ size: 9.5, color: muted }).text("Kulude hüvitamise avaldus ja kuluaruanne", left, y, { width });
    y += 20;
    const pair = [104, 153, 104, 153];
    const wide = [104, 410];
    const pairFills = [pale, "#ffffff", pale, "#ffffff"];
    row(pair, [[label("Kuluaruande number")], [value(model.number, { bold: true })],
      [label("Koostamise kuupäev")], [value(model.date)]], { fills: pairFills });
    row(wide, [[label("Projekt")], [value(model.project)]], { fills: [pale] });
    row(wide, [[label("Kulu liik")], [value(model.category)]], { fills: [pale] });
    y += 12;
    flow("Kulude hüvitamise eesmärk", model.purpose);
    flow("Seos MTÜ tegevusega", model.activity);
    flow("Tulemus", model.result);
    if (model.participants) flow("Osalejad / kasusaajad", model.participants);

    // C. Taotleja andmed
    heading("Taotleja andmed");
    row(pair, [[label("Ees- ja perekonnanimi")], [value(model.applicant.name)],
      [label("Amet või roll")], [value(model.applicant.role)]], { fills: pairFills });
    row(pair, [[label("E-posti aadress")], [value(model.applicant.email)],
      [label("Kontoomanik")], [value(model.applicant.accountHolder)]], { fills: pairFills });
    row(wide, [[label("Pangakonto (IBAN)")], [value(model.applicant.iban, { bold: true })]], { fills: [pale] });

    // D. Kulude andmed
    heading("Kulude andmed");
    const columns = [26, 62, 104, 150, 100, 72];
    const titles = ["Nr", "Kuupäev", "Müüja / teenusepakkuja", "Kulu kirjeldus", "Dokumendi nr", "Summa"];
    const headerCells = titles.map((text, i) => [{ text, bold: true, color: "#ffffff", size: 8, align: i === 5 ? "right" : "left" }]);
    const drawHeader = () => row(columns, headerCells, { fills: columns.map(() => green), stroke: green, header: true });
    ensure(rowHeight(columns, headerCells) + 30);
    drawHeader();
    repeatHeader = drawHeader;
    for (const item of model.items) {
      row(columns, [
        [value(item.number, { size: 8.5 })], [value(item.date, { size: 8.5 })], [value(item.vendor, { size: 8.5 })],
        [value(item.description, { size: 8.5 })], [value(item.documentNumber, { size: 8.5 })],
        [value(item.amount, { size: 8.5, align: "right" })],
      ]);
    }
    repeatHeader = null;
    ensure(28);
    row([width - 110, 110], [
      [{ text: "Hüvitamisele kuuluv summa kokku", bold: true, color: "#ffffff", align: "right" }],
      [{ text: model.total, bold: true, color: "#ffffff", align: "right" }],
    ], { fills: [green, green], stroke: green, min: 26 });
    if (model.excluded) {
      font({ size: 8, color: muted }).text(`Dokumentide summast ei kuulu hüvitamisele ${model.excluded}.`, left, y + 4, { width });
      y += 14;
    }

    // E. Lisadokumendid
    heading("Lisadokumendid");
    if (!model.attachments.length) {
      font({ size: 9, color: muted }).text("Lisad puuduvad.", left, y, { width });
      y += 14;
    }
    for (const [index, attachment] of model.attachments.entries()) {
      const text = `${index + 1}. ${attachment.name}`;
      const h = textHeight({ text, size: 8.5 }, width) + 3;
      ensure(h);
      font({ size: 8.5 }).text(text, left, y, { width, lineGap: 1 });
      y += h;
    }

    // F. Kinnitamine — states the process only; nothing here claims that the
    // report is signed or approved.
    // Keep the whole approval block (heading, table, declaration) on one page.
    ensure(175);
    heading("Kinnitamine");
    const approverName = model.approver.name || "Määratakse finantsreglemendiga";
    const signature = [150, 150, 214];
    row(signature, [[label("Roll")], [label("Nimi")], [label("Allkiri ja kuupäev")]], { fills: [pale, pale, pale] });
    row(signature, [
      [value("Taotleja")], [value(model.applicant.name)], [value("Digitaalallkiri ja ajatempel", { color: muted })],
    ], { min: 30 });
    row(signature, [
      [value(model.approver.role ? `Kinnitaja (${model.approver.role})` : "Kinnitaja")],
      [value(approverName, { color: model.approver.name ? ink : muted })],
      [value("Digitaalallkiri ja ajatempel", { color: muted })],
    ], { min: 30 });
    ensure(40);
    y += 8;
    font({ size: 8, color: muted }).text(
      "Taotleja kinnitab allkirjaga, et kulud on tehtud MTÜ Noortealgatuste Tugi tegevuse eesmärgil, " +
      "lisatud dokumendid on ehtsad ja samu kulusid ei ole varem hüvitatud. Kuluaruanne loetakse kinnitatuks " +
      "alles pärast kinnitaja digitaalallkirja; kinnitamine ei tähenda väljamakse tegemist.",
      left, y, { width, lineGap: 1.5 });

    const { count } = pdf.bufferedPageRange();
    for (let i = 0; i < count; i += 1) {
      pdf.switchToPage(i);
      font({ size: 7.5, color: "#526455" }).text(
        `${organization.name} · Kuluaruanne ${model.number} · Lehekülg ${i + 1} / ${count}`,
        left, 800, { width, align: "center", lineBreak: false });
    }
    pdf.end();
  });
}
