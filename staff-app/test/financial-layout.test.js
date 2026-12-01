import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import PizZip from 'pizzip';
import { generateFinancialArtifacts, FinancialPaginationError } from '../src/financial-pdf.js';
import { generateFinancialDocx } from '../src/financial-docx.js';
import { organization } from '../src/organization.js';
import { totals } from '../public/financial-values.js';

const issuer = { ...organization, vatRegistered: false, vatRate: 0 };
const descriptions = [
  'Projekti veebilehe loomine', 'Koolituse ettevalmistamine', 'Tööde tutvustamine',
];
const longService = 'Ürituse ettevalmistamine, osalejate juhendamine ja mitmekeelne kommunikatsioon. '.repeat(5).trim();
const invoiceDetails = { notes: 'Tööd anti üle 28.10.2026.', completion: 'Üleandmine kinnitati.' };
const quotationDetails = {
  objectives: 'Noored õpivad kontrollima väite algallikat.',
  preparation: 'Lepime koolidega kokku töötubade ajad.',
  methodology: 'Õpilased harjutavad väite kontrollimist rühmades.',
  experts: 'Mari Näide · meediaekspert · Test MTÜ\nJuhib töötuba. Osalemine kinnitatud.',
};

function record(kind, options = {}) {
  const items = options.items || descriptions.slice(0, options.itemCount || 1).map(description => ({ description, quantity: '1,0050', unit: 'teenus', unitPrice: '50,00' }));
  return {
    kind, issuer, number: `NT-${kind === 'invoice' ? 'AR' : 'HP'}-2026-000001`,
    data: {
      format: 'simple', date: '2026-10-29', dueDate: '2026-11-05', currency: 'EUR',
      customer: 'Testklient ÕÄÖÜ', address: 'Testi tänav 1',
      referenceNumber: kind === 'invoice' ? '2026040068' : '',
      items, totals: totals(items), ...options,
    },
  };
}

function pdfPages(pdf) {
  const source = pdf.toString('latin1');
  const pages = [...source.matchAll(/\/Type \/Page\b\s*\/Parent[^\r\n]+[\r\n]+\/MediaBox \[([^\]]+)\]/g)];
  assert.ok(pages.length, 'PDF contains page objects');
  for (const [, box] of pages) assert.equal(box, '0 0 595.28 841.89');
  return pages.length;
}

function wordPackage(docx) {
  const zip = new PizZip(docx);
  return { zip, xml: zip.file('word/document.xml').asText() };
}

for (const kind of ['invoice', 'quotation']) {
  const details = kind === 'invoice' ? invoiceDetails : quotationDetails;
  for (const [label, options, count] of [
    ['simple with one item and no optional fields', {}, 1],
    ['simple with three items', { itemCount: 3, project: 'Testprojekt' }, 1],
    ['simple with long service description', { items: [{ description: longService, quantity: 1, unit: 'teenus', unitPrice: 60 }] }, 1],
    ['detailed without additional information', { format: 'detailed', details }, 1],
    ['detailed with empty appendix', { format: 'detailed', includeDetails: true, appendix: true, details: { notes: '   ' } }, 1],
    ['detailed with inline information', { format: 'detailed', includeDetails: true, details }, 1],
    ['detailed with requested appendix', { format: 'detailed', includeDetails: true, appendix: true, details }, 2],
  ]) {
    test(`${kind} ${label} produces ${count} A4 page(s)`, async () => {
      const data = record(kind, options);
      const result = await generateFinancialArtifacts(data);
      assert.equal(result.pageCount, count);
      assert.equal(pdfPages(result.pdf), count);
      const { xml, zip } = wordPackage(result.docx);
      assert.match(xml, /<w:pgSz [^>]*w:w="11906" [^>]*w:h="16838"/);
      assert.equal((xml.match(/<w:spacing\b[^>]*w:lineRule="atLeast"/g) || []).length, count, 'logo paragraphs allow the image height');
      const images = zip.file(/^word\/media\/[^/]+\.png$/);
      const logo = await readFile(new URL('../private/templates/documents/financial/logo.png', import.meta.url));
      assert.ok(images.some(file => file.asNodeBuffer().equals(logo)));
      assert.equal((xml.match(/<w:pageBreakBefore\/>/g) || []).length, count - 1);
      const total = kind === 'invoice' ? 'TASUDA KOKKU' : 'PAKKUMISE KOGUMAKSUMUS';
      assert.ok(xml.includes(total));
      assert.ok(xml.includes(data.number));
      if (count === 2) assert.ok(xml.indexOf(total) < xml.indexOf('<w:pageBreakBefore/>'));
      const footer = zip.file('word/footer1.xml').asText();
      assert.match(footer, /Käibemaksu ei lisandu/);
      assert.doesNotMatch(xml, /Täitjale|\[0,00\]|\{#items\}|>—</);
      assert.equal(xml.includes(kind === 'invoice' ? 'Üleandmine kinnitati' : 'Mari Näide'), Boolean(options.includeDetails && options.details === details));
      if (!options.project) assert.doesNotMatch(xml, /Projekti \/ lepingu viide/);
      if (!options.items) assert.equal((xml.match(/>50,25<\/w:t>/g) || []).length, options.itemCount || 1);
    });
  }
}

test('simple format retains detailed data in the editor and omits it from exports', async () => {
  const { xml } = wordPackage(await generateFinancialDocx(record('quotation', {
    includeDetails: true, appendix: true, details: quotationDetails,
  })));
  assert.doesNotMatch(xml, /Mari Näide|TEGEVUSPLAAN|<w:pageBreakBefore\/>/);
});

test('quotation appendix includes populated expert fields and excludes empty experts', async () => {
  const data = record('quotation', {
    format: 'detailed', includeDetails: true, appendix: true,
    experts: [{ name: 'Mari Näide', role: 'Juhendaja', organization: 'Test MTÜ', responsibilities: 'Viib läbi töötoa.', status: 'Kinnitatud' }, {}],
  });
  const { docx, pageCount } = await generateFinancialArtifacts(data);
  assert.equal(pageCount, 2);
  const { xml } = wordPackage(docx);
  for (const value of ['EKSPERDID', 'Mari Näide', 'Juhendaja', 'Test MTÜ', 'Viib läbi töötoa.', 'Kinnitatud']) assert.ok(xml.includes(value), value);
  assert.doesNotMatch(xml, /PROJEKTI ÜLEVAADE|TEGEVUSPLAAN|TÄIENDAVAD TINGIMUSED/);
});

test('an oversized financial page and an oversized appendix both fail before export', async () => {
  const items = Array.from({ length: 80 }, () => ({ description: longService, quantity: 1, unit: 'teenus', unitPrice: 1 }));
  await assert.rejects(generateFinancialArtifacts(record('invoice', { items })), error =>
    error instanceof FinancialPaginationError && error.expectedPageCount === 1 && /Lühendage/.test(error.message));
  await assert.rejects(generateFinancialArtifacts(record('quotation', {
    format: 'detailed', includeDetails: true, appendix: true, details: {
      preparation: 'Tekst\n'.repeat(80),
    },
  })), error => error instanceof FinancialPaginationError && error.expectedPageCount === 2 && /Lisa ei mahu/.test(error.message));
});
