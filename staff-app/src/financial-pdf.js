import PDFDocument from "pdfkit";
import { fileURLToPath } from "node:url";
import { money, dateText, sellerContactLines, sellerVatDescription, termLabels } from "../public/financial-values.js";
import { generateInvoicePdf } from './invoice-pdf.js';
import { financialPage, layoutFinancialDocument } from './financial-layout.js';
import { renderFinancialDocx } from './financial-docx.js';

const assets = fileURLToPath(
  new URL("../private/templates/documents/financial/", import.meta.url),
);
export const templates = Object.freeze({
  quotation: {
    title: "HINNAPAKKUMINE",
    number: "Pakkumise nr",
    due: "Kehtib kuni",
    supplier: "PAKKUJA",
    customer: "TELLIJA",
    total: "PAKKUMISE KOGUMAKSUMUS",
  },
});
export async function generateFinancialPdf(record) {
  if (record.data.format) return (await generateFinancialArtifacts(record)).pdf;
  if (record.kind === 'invoice') return generateInvoicePdf(record);
  return generateLegacyQuotationPdf(record);
}

export class FinancialPaginationError extends Error {
  status = 422;
  code = 'FINANCIAL_PAGINATION';
  constructor(pageCount, expectedPageCount, appendix = false) {
    super(appendix
      ? 'Lisa ei mahu ühele A4 lehele. Lühendage lisa teksti või eemaldage mõni jaotis.'
      : expectedPageCount === 2
        ? 'Arve või pakkumise põhiosa ei mahu ühele A4 lehele. Lühendage kirjeldusi või jagage teenused eraldi dokumentideks.'
        : 'Dokument ei mahu ühele A4 lehele. Lühendage kirjeldusi, liigutage täiendav info lisale või jagage teenused eraldi dokumentideks.');
    this.pageCount = pageCount;
    this.expectedPageCount = expectedPageCount;
  }
}

function pdfFont(pdf, part) {
  return pdf.font(part.bold ? 'bold' : 'regular').fontSize(part.size).fillColor(`#${part.color}`);
}

function drawParagraph(pdf, part, x, y, width) {
  if (part.image) {
    pdf.image(`${assets}logo.png`, x, y + 1, part.image);
    return;
  }
  pdfFont(pdf, part);
  for (const line of part.lines) {
    const leftover = width - pdf.widthOfString(line);
    const indent = part.align === 'right' ? leftover : part.align === 'center' ? leftover / 2 : 0;
    pdf.text(line, x + Math.max(0, indent), y, { lineBreak: false });
    y += part.lineHeight;
  }
}

function drawTable(pdf, block, y) {
  for (const row of block.rows) {
    let x = financialPage.left;
    for (const cell of row.cells) {
      pdf.rect(x, y, cell.width, row.height);
      if (cell.stroke) pdf.lineWidth(0.5).fillAndStroke(`#${cell.fill}`, `#${cell.stroke}`);
      else pdf.fill(`#${cell.fill}`);
      let textY = y + (cell.align === 'top' ? row.padding : (row.height - cell.height) / 2);
      for (const paragraph of cell.paragraphs) {
        drawParagraph(pdf, paragraph, x + cell.padding, textY, cell.width - 2 * cell.padding);
        textY += paragraph.height;
      }
      x += cell.width;
    }
    y += row.height;
  }
}

function finishPdf(pdf) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    pdf.on('data', chunk => chunks.push(chunk));
    pdf.on('error', reject);
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.end();
  });
}

function validatePdfPages(bytes, expectedPageCount) {
  // PDFKit emits a flat A4 page tree and uncompressed object dictionaries.
  const source = bytes.toString('latin1');
  const tree = source.match(/^(\d+) 0 obj\n<<\n\/Type \/Pages\n\/Count (\d+)\n\/Kids \[([^\]]*)\]/m);
  const pages = [...source.matchAll(/^(\d+) 0 obj\n<<\n\/Type \/Page\n\/Parent (\d+) 0 R\n\/MediaBox \[([^\]]+)\]/gm)];
  if (!tree || Number(tree[2]) !== pages.length || tree[3] !== pages.map(page => `${page[1]} 0 R`).join(' ') ||
      pages.some(page => page[2] !== tree[1] || page[3] !== `0 0 ${financialPage.width} ${financialPage.height}`)) {
    throw new Error('Financial PDF page tree or A4 geometry is invalid');
  }
  const pageCount = pages.length;
  if (pageCount !== expectedPageCount) throw new FinancialPaginationError(pageCount, expectedPageCount);
  return pageCount;
}

export async function generateFinancialArtifacts(record) {
  const pdf = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false, bufferPages: true });
  pdf.registerFont('regular', `${assets}DejaVuSans.ttf`);
  pdf.registerFont('bold', `${assets}DejaVuSans-Bold.ttf`);
  const widthOf = (part, text) => pdf.font(part.bold ? 'bold' : 'regular').fontSize(part.size).widthOfString(text);
  const overflowingPages = ({ pages, contentHeight }) => pages.map(blocks => blocks.reduce((sum, b) => sum + b.height, 0) > contentHeight);
  let layout = layoutFinancialDocument(record, widthOf);
  if (overflowingPages(layout).some(Boolean)) layout = layoutFinancialDocument(record, widthOf, true);
  const expectedPageCount = layout.pages.length;
  const overflow = overflowingPages(layout);
  if (overflow.some(Boolean)) throw new FinancialPaginationError(null, expectedPageCount, !overflow[0]);

  for (const blocks of layout.pages) {
    pdf.addPage();
    const { width, height } = pdf.page;
    let y = financialPage.top;
    for (const block of blocks) {
      if ('rows' in block) drawTable(pdf, block, y);
      y += block.height;
    }
    y = height - financialPage.footer - layout.footerHeight;
    for (const paragraph of layout.footer) {
      drawParagraph(pdf, paragraph, financialPage.left, y, width - 2 * financialPage.left);
      y += paragraph.height;
    }
  }
  const [pdfBytes, docx] = await Promise.all([finishPdf(pdf), renderFinancialDocx(record, layout)]);
  return { pdf: pdfBytes, docx, pageCount: validatePdfPages(pdfBytes, expectedPageCount) };
}

function generateLegacyQuotationPdf(record) {
  return new Promise((resolve, reject) => {
    const d = new PDFDocument({
      size: "A4",
      margins: { top: 38, bottom: 72, left: 38, right: 38 },
      bufferPages: true,
    });
    const chunks = [];
    d.on("data", (c) => chunks.push(c));
    d.on("error", reject);
    d.on("end", () => resolve(Buffer.concat(chunks)));
    const t = templates[record.kind],
      data = record.data,
      org = record.issuer;
    d.registerFont("body", `${assets}DejaVuSans.ttf`);
    d.registerFont("bold", `${assets}DejaVuSans-Bold.ttf`);
    const left = 38,
      width = 519,
      bottom = 752;
    let y = 38;
    const font = (bold = false, size = 9) =>
      d
        .font(bold ? "bold" : "body")
        .fontSize(size)
        .fillColor("#1f2a1f");
    function room(height) {
      if (y + height > bottom) {
        d.addPage();
        y = 38;
        return true;
      }
      return false;
    }
    function paragraph(text, bold = false, size = 9) {
      font(bold, size);
      const h = d.heightOfString(text, { width, lineGap: 2 });
      if (h > bottom - 38) {
        // PDFKit flows long optional prose safely across pages with the reserved footer margin.
        d.text(text, left, y, { width, lineGap: 2 });
        y = d.y + 7;
        return;
      }
      room(h + 7);
      d.text(text, left, y, { width, lineGap: 2 });
      y += h + 7;
    }
    function band(text) {
      room(30);
      d.rect(left, y, width, 23).fill("#e9f1cb");
      font(true, 10);
      d.text(text, left + 8, y + 6, { width: width - 16 });
      y += 31;
    }
    d.image(`${assets}logo.png`, left, y, { fit: [175, 60] });
    font(true, 20);
    d.fillColor("#0e3b03").text(t.title, 240, y + 16, {
      width: 317,
      align: "right",
    });
    y += 79;
    paragraph(
      `${t.number}: ${record.number}     Kuupäev: ${dateText(data.date)}     ${t.due}: ${dateText(data.dueDate)}`,
      true,
    );
    paragraph(
      `Valuuta: EUR${data.execution ? `     Täitmise aeg: ${data.execution}` : ""}`,
    );
    if (data.project) paragraph(`Projekti / lepingu viide: ${data.project}`);
    if (record.correction_of)
      paragraph(
        `Parandus dokumendile: ${record.correction_number || record.correction_of}`,
      );
    if (record.status === "DRAFT") paragraph("MUSTAND", true);
    const seller = [
      org.name,
      `Registrikood: ${org.registrationCode}`,
      org.address,
      org.email,
      ...sellerContactLines(org),
      sellerVatDescription(org),
    ].join("\n");
    const buyer = [
      data.customer,
      data.registrationCode && `Registrikood: ${data.registrationCode}`,
      data.address,
      data.contact,
      data.email,
      data.phone,
    ]
      .filter(Boolean)
      .join("\n");
    font();
    const blockH =
      Math.max(
        d.heightOfString(seller, { width: 245, lineGap: 2 }),
        d.heightOfString(buyer, { width: 251, lineGap: 2 }),
      ) + 42;
    if (blockH > 600) {
      band(t.supplier);
      paragraph(seller);
      band(t.customer);
      paragraph(buyer);
    } else {
      room(blockH);
      font(true, 10);
      d.text(t.supplier, left, y);
      d.text(t.customer, 306, y);
      y += 20;
      font();
      d.text(seller, left, y, { width: 245, lineGap: 2 });
      d.text(buyer, 306, y, { width: 251, lineGap: 2 });
      y += blockH - 12;
    }
    const widths = [23, 221, 53, 48, 86, 88];
    function rowHeight(values, header = false) {
      font(header, 8);
      return Math.max(
        29,
        ...values.map(
          (v, i) => d.heightOfString(String(v), { width: widths[i] - 10 }) + 14,
        ),
      );
    }
    function drawRow(values, header = false) {
      const h = rowHeight(values, header);
      let x = left;
      values.forEach((v, i) => {
        d.rect(x, y, widths[i], h).fillAndStroke(
          header ? "#0e3b03" : "#f7faf0",
          "#d7dfcf",
        );
        font(header, 8);
        d.fillColor(header ? "#ffffff" : "#1f2a1f");
        d.text(String(v), x + 5, y + 7, {
          width: widths[i] - 10,
          align: i > 1 ? "right" : "left",
        });
        x += widths[i];
      });
      y += h;
    }
    const headings = ["Nr", "Kauba / teenuse kirjeldus", "Kogus", "Ühik", "Ühiku hind (€)", "Summa (€)"];
    const headerHeight = rowHeight(headings, true);
    function tableHeader() {
      room(headerHeight + 29);
      drawRow(headings, true);
    }
    function nextTablePage() {
      d.addPage();
      y = 38;
      tableHeader();
    }
    function splitCell(value, column, availableHeight) {
      font(false, 8);
      const characters = Array.from(value);
      let low = 0, high = characters.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const height = d.heightOfString(characters.slice(0, mid).join(""), { width: widths[column] - 10 });
        if (height <= availableHeight - 14) low = mid;
        else high = mid - 1;
      }
      return [characters.slice(0, low).join("").trimEnd(), characters.slice(low).join("").trimStart()];
    }
    function row(values) {
      let remaining = values.map(String);
      const fullHeight = rowHeight(remaining);
      // Keep ordinary rows together; split oversized cells explicitly so PDFKit
      // cannot flow one column to another page while leaving its borders behind.
      if (fullHeight <= bottom - 38 - headerHeight && y + fullHeight > bottom)
        nextTablePage();
      do {
        if (bottom - y < 29) nextTablePage();
        const parts = remaining.map((value, i) => splitCell(value, i, bottom - y));
        drawRow(parts.map(([part]) => part));
        remaining = parts.map(([, rest]) => rest);
        if (remaining.some(Boolean)) nextTablePage();
      } while (remaining.some(Boolean));
    }
    tableHeader();
    data.items.forEach((item, i) =>
      row([
        i + 1,
        item.description,
        String(item.quantity).replace(".", ","),
        item.unit,
        money(
          Math.round(Number(String(item.unitPrice).replace(",", ".")) * 100),
        ),
        money(data.totals.lines[i]),
      ]),
    );
    y += 14;
    room(100);
    paragraph(`Summa: ${money(data.totals.subtotal)}`);
    paragraph(
      org.vatRegistered
        ? `Käibemaks ${org.vatRate}%: ${money(data.totals.vat)}`
        : "Käibemaks: ei lisandu. Pakkuja ei ole käibemaksukohustuslane.",
    );
    band(`${t.total}: ${money(data.totals.total)}`);
    const terms = Object.entries(data.terms || {}).filter(([, value]) => value);
    if (terms.length) {
      font();
      const firstTerm = `${termLabels[terms[0][0]]}: ${terms[0][1]}`;
      room(31 + Math.min(100, d.heightOfString(firstTerm, { width, lineGap: 2 }) + 7));
      band("PAKKUMISE TINGIMUSED");
      for (const [key, value] of terms)
        paragraph(`${termLabels[key]}: ${value}`);
    }
    const pages = d.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) {
      d.switchToPage(i);
      font(false, 7);
      // Footer lives outside the flowing body. Disable automatic page creation here.
      d.page.margins.bottom = 0;
      d.moveTo(left, 773).lineTo(557, 773).strokeColor("#587580").stroke();
      d.text(
        `${org.name} · Registrikood ${org.registrationCode}\n${org.bank} · IBAN ${org.iban} · BIC/SWIFT ${org.bic}`,
        left,
        782,
        { width: 460, lineBreak: false },
      );
      d.text(`${i + 1} / ${pages.count}`, 510, 782, {
        width: 47,
        align: "right",
        lineBreak: false,
      });
    }
    d.end();
  });
}
