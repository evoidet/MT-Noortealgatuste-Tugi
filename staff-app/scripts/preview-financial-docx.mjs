// Offline only: synthetic records, no database, configuration or mail transport.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generateFinancialArtifacts } from '../src/financial-pdf.js';
import { organization } from '../src/organization.js';
import { totals } from '../public/financial-values.js';

const root = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + sep) : new URL('../private/generated/financial-docx/', import.meta.url);
await mkdir(root, { recursive: true });
const issuer = { ...organization, vatRegistered: false, vatRate: 0, vatNumber: '' };
const specimen = (description) => ({ description, quantity: '1,5', unit: 'teenus', unitPrice: '500,00' });
const longLine = 'Noorteürituse ettevalmistamine ja korraldamine, osalejate juhendamine, mitmekeelne kommunikatsioon ning tagasiside analüüs. ';
const details = {
  invoice: { deliverables: 'Ürituse kava ja osalejate juhendmaterjal.', completion: 'Tööd anti üle 28.10.2026.' },
  quotation: {
    objectives: 'Noored õpivad hindama sotsiaalmeedias levivate väidete usaldusväärsust.',
    audience: 'Ida-Virumaa gümnaasiumide õpilased.',
    preparation: 'Lepime koolidega kokku töötubade ajad ja kutsume juhendajad.',
    methodology: 'Õpilased kontrollivad väikestes rühmades postituse algallikat.',
    deliverables: 'Töötoa materjalid ja tagasiside kokkuvõte.',
  },
};

for (const kind of ['invoice', 'quotation']) {
  const invoice = kind === 'invoice';
  for (const [variant, options] of Object.entries({
    simple: { format: 'simple', items: [specimen('Projekti veebilehe loomine')] },
    long: { format: 'simple', items: [specimen(longLine.repeat(5).trim()), specimen('Materjalid'), specimen('Juhendamine')] },
    compact: { format: 'detailed', items: [specimen('Koolituste korraldamine'), specimen('Materjalid')] },
    inline: { format: 'detailed', includeDetails: true, details: { [invoice ? 'notes' : 'objectives']: 'Koolituse kava kinnitatakse enne tegevuste algust.' }, items: [specimen('Projekti koordineerimine')] },
    appendix: {
      format: 'detailed', includeDetails: true, appendix: true, details: details[kind],
      items: [specimen('Koolituste korraldamine'), specimen('Materjalid'), specimen('Juhendamine')],
      ...(!invoice ? { experts: [{
        name: 'Mari Näide', role: 'Juhendaja', organization: 'Test MTÜ',
        responsibilities: 'Viib töötoa läbi.', status: 'Kinnitatud',
      }] } : {}),
    },
    'near-capacity': { format: 'simple', items: Array.from({ length: invoice ? 5 : 6 }, (_, i) => specimen(`Teenus ${i + 1}: ${longLine.trim()}`)) },
  })) {
    const data = {
      date: '2026-10-29', dueDate: '2026-11-05', currency: 'EUR',
      reference: 'Noorteürituse kokkulepe', referenceNumber: invoice ? '2026040068' : '',
      ...(invoice ? { supplyDate: '2026-10-28' } : { execution: 'Jaanuar–juuni 2027', serviceName: 'Noorte meediapädevuse koolitus' }),
      customer: 'Testklient ÕÄÖÜ', address: 'Testi tänav 1, Tallinn', registrationCode: '12345678',
      contact: 'Testisik', email: 'test@example.test', project: 'Koostööprojekt',
      terms: invoice ? { payment: 'Tasumine 14 päeva jooksul.' } : { confirmation: 'Kinnitus palume saata e-posti teel.' },
      ...options, totals: totals(options.items),
    };
    const number = invoice ? 'NT-AR-2026-000001' : 'NT-HP-2026-000001';
    const { docx, pdf, pageCount } = await generateFinancialArtifacts({ kind, number, data, issuer });
    const filename = `${kind}-${variant}`;
    await Promise.all([
      writeFile(new URL(`${filename}.docx`, root), docx), writeFile(new URL(`${filename}.pdf`, root), pdf),
    ]);
    console.log(`${filename} ${pageCount} A4`);
  }
}
