import {
  dateText, decimalUnits, detailLabels, expertFieldLabels, money, sellerContactLines, sellerVatDescription, termLabels,
} from '../public/financial-values.js';

export const financialPage = Object.freeze({ width: 595.28, height: 841.89, left: 42, top: 34, bottom: 57, footer: 25 });
export const financialFont = 'DejaVu Sans';
const width = 511.28;
const green = '0E3B03';
const pale = 'F7FAF0';
const light = 'E9F1CB';
const ink = '1F2A1F';
const paper = 'FFFFFF';
const border = 'B9C9AD';
const muted = '526455';

const part = (text, { size = 9.5, bold = false, color = ink, align = 'left' } = {}) =>
  ({ text: String(text ?? ''), size, bold, color, align });
const cell = (paragraphs, { fill = paper, span = 1, stroke = border, padding = 6, align = 'center' } = {}) =>
  ({ paragraphs, fill, span, stroke, padding, align });
const row = (cells, { padding = 4, minimum = 0, header = false } = {}) => ({ cells, padding, minimum, header });
const table = (columns, rows) => ({ columns, rows });
const gap = (height) => ({ height });
const pairs = (entries) => Array.from({ length: Math.ceil(entries.length / 2) }, (_, i) => entries.slice(i * 2, i * 2 + 2));
const dashDate = (value) => dateText(value) || value;
const amount = (cents) => cents == null ? '' : money(cents).replace(/\s*€$/, '');

function headingRow(title, logo, preview = false) {
  return table([239, width - 239], [row([
    cell([{ image: logo, align: 'left' }], { stroke: null, padding: 0 }),
    cell([
      part(title, { color: green, bold: true, align: 'right', size: 24 }),
      ...(preview ? [part('MUSTAND', { color: muted, bold: true, align: 'right', size: 9 })] : []),
    ], { stroke: null, padding: 0 }),
  ], { padding: 0, minimum: logo.height + 2 })]);
}

function information(record, invoice) {
  const d = record.data;
  const values = [
    [invoice ? 'Arve number' : 'Pakkumise nr', record.number],
    [invoice ? 'Arve kuupäev' : 'Kuupäev', dashDate(d.date)],
    [invoice ? 'Maksetähtaeg' : 'Kehtib kuni', dashDate(d.dueDate)],
    ['Valuuta', d.currency || 'EUR'],
    [invoice ? 'Tehingu aeg' : 'Täitmise aeg', dashDate(d.supplyDate) || d.execution],
    ...(invoice && d.supplyDate && d.execution && d.execution !== dateText(d.supplyDate) ? [['Teenuse periood', d.execution]] : []),
    ['Projekti / lepingu viide', [d.project, record.correction_number && `Parandus: ${record.correction_number}`].filter(Boolean).join('\n')],
    ['Viide', d.reference],
    ...(invoice ? [['Viitenumber', d.referenceNumber]] : []),
  ].filter(([, value]) => value);
  const rows = pairs(values);
  if (!invoice && d.serviceName) rows.push([['Pakkumise ese', d.serviceName]]);
  return table([95, 161, 93, width - 349], rows.map(entries => row(entries.flatMap(([label, value]) => [
    cell([part(label, { bold: true, color: green, size: 9 })], { fill: pale }),
    cell([part(value)], { span: entries.length === 1 ? 3 : 1 }),
  ]))));
}

function parties({ data: d, issuer: o }, invoice) {
  const seller = [
    o.registrationCode && `Registrikood: ${o.registrationCode}`,
    o.address && `Aadress: ${o.address}`,
    o.email && `E-post: ${o.email}`,
    ...sellerContactLines(o),
  ];
  const buyer = [
    d.registrationCode && `Registrikood: ${d.registrationCode}`,
    d.address && `Aadress: ${d.address}`,
    d.contact && `Kontaktisik: ${d.contact}`,
    d.email && `E-post: ${d.email}`,
    d.phone && `Telefon: ${d.phone}`,
  ];
  const party = (label, name, details, fill) => cell([
    part(label, { size: 9, bold: true, color: green }),
    part(name, { size: 11, bold: true }),
    ...details.filter(Boolean).map(value => part(value, { size: 9 })),
  ], { fill, align: 'top' });
  return table([width / 2, width / 2], [row([
    party(invoice ? 'MÜÜJA' : 'PAKKUJA', o.name, seller, pale),
    party(invoice ? 'OSTJA' : 'TELLIJA', d.customer, buyer, paper),
  ], { padding: 6 })]);
}

function items({ items: lines, totals }, invoice) {
  const columns = invoice ? [32, 221, 58, 48, 76, width - 435] : [28, 223, 50, 54, 78, width - 433];
  const alignments = ['center', 'left', 'right', 'left', 'right', 'right'];
  const headings = ['Nr', invoice ? 'Kauba / teenuse kirjeldus' : 'Teenuse kirjeldus', 'Kogus', 'Ühik', 'Ühiku hind (€)', 'Summa (€)'];
  const header = row(headings.map((label, i) => cell([
    part(label, { bold: true, color: paper, size: 9, align: alignments[i] }),
  ], { fill: green, stroke: green })), { header: true, minimum: 23 });
  return table(columns, [header, ...lines.map((line, i) => row([
    String(i + 1), line.description, String(line.quantity).replace('.', ','), line.unit,
    String(line.unitPrice ?? '').trim() ? amount(Number(decimalUnits(line.unitPrice))) : '', amount(totals.lines[i]),
  ].map((value, column) => cell([part(value, { align: alignments[column] })])), { minimum: 21 }))]);
}

function totals({ data: d, issuer: o }, invoice) {
  const summary = [
    [invoice ? 'Summa' : 'Summa ilma käibemaksuta', money(d.totals.subtotal)],
    ['Käibemaks', o.vatRegistered ? `${String(o.vatRate).replace('.', ',')}% · ${money(d.totals.vat)}` : 'Ei lisandu'],
    [invoice ? 'TASUDA KOKKU' : 'PAKKUMISE KOGUMAKSUMUS', money(d.totals.total)],
  ];
  return table([width - 114, 114], summary.map((entries, i) => row(entries.map((value, j) => cell([
    part(value, { size: i === 2 ? 11 : 9.5, align: 'right', bold: i === 2 || j === 0, color: i === 2 ? paper : green }),
  ], { fill: i === 2 ? green : paper, stroke: i === 2 ? green : border })), { minimum: i === 2 ? 24 : 20 })));
}

function conditions({ data: d, issuer: o, number }, invoice) {
  const terms = Object.entries(termLabels).filter(([key]) => d.terms?.[key]).map(([key, label]) => `${label}: ${d.terms[key]}`);
  const values = invoice ? [
    `Saaja: ${o.name}`,
    `IBAN: ${o.iban}   |   BIC/SWIFT: ${o.bic}   |   Pank: ${o.bank}`,
    `Selgitus: ${[...new Set([`Arve ${number}`, d.explanation?.trim()].filter(Boolean))].join(' · ')}`,
    d.referenceNumber && `Viitenumber: ${d.referenceNumber}`,
    d.referenceNumber
      ? 'Makse selgitusse palume märkida arve number ning viitenumber sisestada makse viitenumbri väljale.'
      : 'Makse selgitusse palume märkida arve number.',
    ...terms,
  ].filter(Boolean) : terms;
  return values.length ? [gap(10), table([width], [row([cell([
    part(invoice ? 'MAKSEANDMED' : 'PAKKUMISE TINGIMUSED', { bold: true, color: green, size: 10 }),
    ...values.map(value => part(value, { size: 9 })),
  ], { fill: light, stroke: green })], { padding: 6 })])] : [];
}

/** @type {[string, string[]][]} */
const quotationSections = [
  ['PROJEKTI ÜLEVAADE', ['description', 'objectives', 'audience', 'outcomes']],
  ['TEGEVUSPLAAN', ['preparation', 'activities', 'methodology', 'timeline', 'deliverables']],
  ['EKSPERDID', ['experts']],
  ['TÄIENDAVAD TINGIMUSED', ['payment', 'requirements', 'contractual']],
];

function additionalSections({ kind, data: d }) {
  if (d.format !== 'detailed' || !d.includeDetails) return [];
  const labels = detailLabels[kind];
  /** @type {[string, string[]][]} */
  const sections = kind === 'quotation' ? quotationSections : [['TÄIENDAV INFO', Object.keys(labels)]];
  return sections.flatMap(([heading, keys]) => {
    const populated = keys.filter(key => d.details?.[key]?.trim());
    const experts = heading === 'EKSPERDID' ? (d.experts || []).map(expert => Object.entries(expertFieldLabels)
      .filter(([key]) => expert[key]?.trim()).map(([key, label]) => part(`${label}: ${expert[key]}`))) : [];
    const entries = [
      ...populated.map(key => [part(labels[key], { size: 9, bold: true, color: green }), part(d.details[key])]),
      ...experts.filter(entry => entry.length),
    ];
    if (!entries.length) return [];
    return [gap(10), table([width], [
      row([cell([part(heading, { bold: true, color: paper, size: 10 })], { fill: green, stroke: green })]),
      ...entries.map(paragraphs => row([cell(paragraphs)], { padding: 5 })),
    ])];
  });
}

function wrapLine(line, width, measure) {
  const wrapped = [];
  let current = '';
  for (const word of line.trim().split(/(?<=\s)(?=\S)/u)) {
    const text = word.trimEnd();
    if (measure(current + text) <= width) {
      current += word;
      continue;
    }
    if (current) wrapped.push(current.trimEnd());
    current = '';
    if (measure(text) > width) {
      // Hard-wrap an oversized identifier without shortening its content.
      for (const character of Array.from(text)) {
        if (current && measure(current + character) > width) {
          wrapped.push(current);
          current = '';
        }
        current += character;
      }
      current += word.slice(text.length);
    } else {
      current = word;
    }
  }
  return [...wrapped, current.trimEnd()];
}

function measurePart(value, availableWidth, textWidth, compact = false) {
  if (value.image) return { ...value, height: value.image.height + 2 };
  // Leave room for Word's glyph positioning and font substitution on other platforms.
  const measure = (text) => textWidth(value, text);
  const lines = value.text.replace(/\r\n?/g, '\n').replaceAll('\t', '    ').split('\n')
    .flatMap(line => wrapLine(line, availableWidth - 3, measure));
  const lineHeight = Math.ceil(value.size * (compact ? 1.17 : 1.23) * 2) / 2;
  return { ...value, lines, lineHeight, height: lines.length * lineHeight };
}

function measureTable(block, textWidth, compact) {
  const rows = block.rows.map(value => {
    let column = 0;
    const cells = value.cells.map(c => {
      const cellWidth = block.columns.slice(column, column + c.span).reduce((sum, part) => sum + part, 0);
      column += c.span;
      const paragraphs = c.paragraphs.map(p => measurePart(p, cellWidth - 2 * c.padding, textWidth, compact));
      return { ...c, paragraphs, width: cellWidth, height: paragraphs.reduce((sum, p) => sum + p.height, 0) };
    });
    const padding = compact && value.padding > 0 ? Math.max(2, value.padding - 2) : value.padding;
    const minimum = compact ? Math.max(0, value.minimum - 2) : value.minimum;
    const height = Math.max(minimum, 2 * padding + Math.max(...cells.map(c => c.height)));
    return { ...value, cells, padding, height };
  });
  return { ...block, rows, height: rows.reduce((sum, r) => sum + r.height, 0) };
}

export function layoutFinancialDocument(record, textWidth, compact = false) {
  const { issuer, kind } = record;
  if (kind !== 'invoice' && kind !== 'quotation') throw new Error('Invalid financial document kind');
  const invoice = kind === 'invoice';
  const title = invoice ? 'ARVE' : 'HINNAPAKKUMINE';
  const scale = compact ? 0.84 : 1;
  const logo = invoice ? { width: 226.8 * scale, height: 91.8 * scale } : { width: 187.1 * scale, height: 75.8 * scale };
  const details = additionalSections(record);
  const appendix = Boolean(record.data.appendix && details.length);
  const pages = [[
    headingRow(title, logo, record.preview), gap(9), information(record, invoice), gap(10),
    parties(record, invoice), gap(10), items(record.data, invoice), gap(8), totals(record, invoice),
    ...conditions(record, invoice), ...(!appendix ? details : []),
  ]];
  if (appendix) pages.push([
    gap(1), headingRow(title, logo, record.preview), gap(7), table([width], [row([cell([
      part(invoice ? 'Arve lisa' : 'Tegevusplaan ja metoodika', { bold: true, color: green, size: 15 }),
      part(`${invoice ? 'Arve' : 'Pakkumise nr'} ${record.number}`, { color: muted }),
    ], { padding: 0, stroke: null })])]), ...details,
  ]);
  const footerVat = issuer.vatRegistered ? sellerVatDescription(issuer) : invoice
    ? 'Käibemaksu ei lisandu, sest müüja ei ole käibemaksukohustuslane. Täname õigeaegse tasumise eest!'
    : 'Käibemaksu ei lisandu, sest pakkuja ei ole käibemaksukohustuslane.';
  const footer = [footerVat, ...(!invoice ? [
    `${issuer.name}  |  ${issuer.bank}  |  IBAN: ${issuer.iban}  |  BIC/SWIFT: ${issuer.bic}`,
  ] : [])].map(text => measurePart(part(text, { size: 8, color: muted, align: 'center' }), width, textWidth));
  const footerHeight = footer.reduce((sum, p) => sum + p.height, 0);
  const wordBottom = Math.max(financialPage.bottom, financialPage.footer + footerHeight + 10);
  // Word adds small amounts of space around cell borders and table separators.
  // Reserve room for that growth without reducing the font size.
  const contentHeight = financialPage.height - financialPage.top - wordBottom - 22;
  return {
    pages: pages.map(blocks => blocks.map(block => 'rows' in block ? measureTable(block, textWidth, compact) :
      compact && block.height > 1 ? gap(Math.round(block.height * 0.65)) : block)),
    contentHeight, wordBottom, footer, footerHeight, title,
  };
}
