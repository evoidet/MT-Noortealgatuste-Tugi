const referenceWeights = [7, 3, 1];

export function estonianReferenceCheckDigit(base) {
  if (typeof base !== 'string' || !/^\d{1,19}$/.test(base))
    throw new RangeError('Viitenumbri alus peab sisaldama 1–19 numbrit.');
  let sum = 0;
  for (let offset = 0; offset < base.length; offset += 1) {
    sum += Number(base[base.length - offset - 1]) * referenceWeights[offset % referenceWeights.length];
  }
  return (10 - sum % 10) % 10;
}

const invalidReference = (message) => Object.assign(new Error(message), { status: 422 });

export function invoicePaymentReference({ number, date, projectNumber = '', policy }) {
  const projectless = policy?.projectless ?? 'year-sequence';
  if (!projectNumber && projectless === 'omit') return '';

  const year = /^\d{4}(?=-)/.exec(date)?.[0];
  const suffix = /^NT-AR-\d{4}-(\d{6,})$/.exec(number)?.[1];
  if (!year || !suffix) throw invalidReference('Arve numbrist ja kuupäevast ei saa makse viitenumbrit koostada.');

  const project = projectNumber || (projectless === 'configured-project' ? policy.projectCode : '');
  if ((project || projectless === 'configured-project') && !/^\d{2}$/.test(project))
    throw invalidReference('Makse viitenumbri projekti number peab olema kahekohaline.');

  const sequence = suffix.replace(/^0+(?=\d)/, '');
  // Different reference lengths distinguish project and projectless invoices,
  // including when the shared invoice sequence gains digits.
  let width = Math.max(sequence.length, project ? 3 : 6);
  if (width % 2 !== (project ? 1 : 0)) width += 1;
  const base = `${year}${project}${sequence.padStart(width, '0')}`;
  if (base.length > 19) throw invalidReference('Arve järjekorranumber on pangaviite jaoks liiga pikk.');
  return `${base}${estonianReferenceCheckDigit(base)}`;
}
