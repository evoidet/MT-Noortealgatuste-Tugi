import { readFile } from 'node:fs/promises';
import PizZip from 'pizzip';
import Docxtemplater from 'docxtemplater';
import {
  BorderStyle, Document, Footer, HeightRule, ImageRun, LineRuleType, Packer,
  Paragraph, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType,
} from 'docx';
import { money, dateText, sellerContactLines, sellerVatDescription, termLabels } from '../public/financial-values.js';
import { invoiceFields } from './invoice-layout.js';
import { financialFont, financialPage } from './financial-layout.js';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const financialFileStem = (number) => number.replace(/[^\w.-]/g, '_');
export const financialFilename = (record) => `${record.kind === 'invoice' ? 'Arve' : 'Hinnapakkumine'}_${financialFileStem(record.number)}.docx`;
function quotationFields(record) {
  const { data: d, issuer: o } = record;
  const value = (v) => String(v || '—');
  const amount = (n) => money(n).replace(/\s*€/g, '').trim();
  const items = d.items.map((item, i) => ({
    index: String(i + 1), description: item.description, quantity: String(item.quantity).replace('.', ','),
    unit: item.unit, unitPrice: amount(Math.round(Number(String(item.unitPrice).replace(',', '.')) * 100)),
    lineTotal: amount(d.totals.lines[i]),
  }));
  while (items.length < 3) items.push({ index: '', description: '', quantity: '', unit: '', unitPrice: '', lineTotal: '' });
  return {
    reference: value(d.reference),
    number: record.number, date: dateText(d.date), dueDate: dateText(d.dueDate), currency: d.currency,
    execution: value(d.execution),
    project: value([d.project, record.correction_number ? `Parandus: ${record.correction_number}` : ''].filter(Boolean).join('\n')),
    sellerName: o.name, sellerRegistry: o.registrationCode, sellerAddress: o.address, sellerEmail: o.email,
    sellerContacts: sellerContactLines(o).join('\n'),
    customer: d.customer, registrationCode: value(d.registrationCode), address: d.address,
    buyerContactPerson: d.contact ? `Kontaktisik: ${d.contact}` : '',
    buyerChannels: [d.email && `E-post: ${d.email}`, d.phone && `Telefon: ${d.phone}`].filter(Boolean).join(' / '),
    items, subtotal: money(d.totals.subtotal), vat: o.vatRegistered ? `${o.vatRate}% · ${money(d.totals.vat)}` : 'Ei lisandu', total: money(d.totals.total),
    iban: o.iban, bic: o.bic, bank: o.bank,
    footerVat: sellerVatDescription(o),
    footerBank: `${o.name}  |  ${o.bank}  |  IBAN: ${o.iban}  |  BIC/SWIFT: ${o.bic}`,
    ...Object.fromEntries(Object.keys(termLabels).map(k => [k, value(d.terms?.[k])])),
  };
}

export async function generateFinancialDocx(record) {
  if (!['invoice', 'quotation'].includes(record.kind)) throw new Error('Invalid financial document kind');
  if (record.data.format) {
    const { generateFinancialArtifacts } = await import('./financial-pdf.js');
    return (await generateFinancialArtifacts(record)).docx;
  }
  const fields = record.kind === 'invoice' ? invoiceFields(record) : quotationFields(record);
  const source = await readFile(new URL(`../private/templates/documents/financial/${record.kind}.docx`, import.meta.url));
  const template = new Docxtemplater(new PizZip(source), { paragraphLoop: true, linebreaks: true });
  template.render(fields);
  return template.getZip().generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const twips = (points) => Math.round(points * 20);
const pixels = (points) => Math.round(points * 4 / 3);
const spacing = (height) => ({ before: 0, after: 0, line: twips(height), lineRule: LineRuleType.EXACT });
const noBorder = { style: BorderStyle.NONE, size: 0 };
const assetUrl = new URL('../private/templates/documents/financial/', import.meta.url);

export async function renderFinancialDocx(record, layout) {
  const [logo, font] = await Promise.all([
    readFile(new URL('logo.png', assetUrl)), readFile(new URL('DejaVuSans.ttf', assetUrl)),
  ]);
  const paragraph = (value) => new Paragraph({
    alignment: value.align,
    widowControl: false,
    ...(value.image ? { spacing: { before: 0, after: 0, lineRule: LineRuleType.AT_LEAST, line: twips(value.height) }, children: [new ImageRun({
      data: logo, type: 'png', transformation: { width: pixels(value.image.width), height: pixels(value.image.height) },
      altText: { name: 'Logo', title: record.issuer.name, description: record.issuer.name },
    })] } : {
      spacing: spacing(value.lineHeight),
      children: value.lines.map((line, index) => new TextRun({
        text: line, break: index ? 1 : undefined, bold: value.bold, color: value.color, size: Math.round(value.size * 2), font: financialFont,
      })),
    }),
  });
  const renderTable = ({ columns, rows }) => new Table({
    columnWidths: columns.map(twips),
    width: { size: twips(columns.reduce((sum, col) => sum + col, 0)), type: WidthType.DXA },
    indent: { size: twips(rows[0].cells[0].padding), type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    borders: { top: noBorder, right: noBorder, bottom: noBorder, left: noBorder, insideHorizontal: noBorder, insideVertical: noBorder },
    rows: rows.map(r => new TableRow({
      cantSplit: true,
      tableHeader: r.header,
      // Word applies cell margins around the row's minimum content height.
      height: { value: twips(r.height - 2 * r.padding), rule: HeightRule.ATLEAST },
      children: r.cells.map(c => {
        const rule = c.stroke ? { style: BorderStyle.SINGLE, size: 4, color: c.stroke } : noBorder;
        return new TableCell({
          width: { size: twips(c.width), type: WidthType.DXA },
          columnSpan: c.span,
          verticalAlign: c.align || 'center',
          shading: { fill: c.fill },
          borders: { top: rule, right: rule, bottom: rule, left: rule },
          margins: { left: twips(c.padding), right: twips(c.padding), top: twips(r.padding), bottom: twips(r.padding) },
          children: c.paragraphs.map(paragraph),
        });
      }),
    })),
  });
  const children = layout.pages.flatMap((blocks, page) => blocks.map((block, index) => 'rows' in block ? renderTable(block) :
    new Paragraph({ spacing: spacing(block.height), pageBreakBefore: page > 0 && index === 0, widowControl: false })));
  const document = new Document({
    title: `${layout.title} ${record.number}`,
    creator: record.issuer.name,
    fonts: [{ name: financialFont, data: font }],
    styles: { default: { document: { run: { font: financialFont, size: 18 }, paragraph: { spacing: spacing(11) } } } },
    sections: [{
      properties: { page: {
        size: { width: twips(financialPage.width), height: twips(financialPage.height) },
        margin: {
          left: twips(financialPage.left), right: twips(financialPage.left), top: twips(financialPage.top),
          bottom: twips(layout.wordBottom), footer: twips(financialPage.footer),
        },
      } },
      footers: { default: new Footer({ children: layout.footer.map(paragraph) }) },
      children,
    }],
  });
  return Packer.toBuffer(document);
}
