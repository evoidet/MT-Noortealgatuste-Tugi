import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '../scripts/db-migrate.mjs';
import { openDatabase } from '../src/database.js';
import { estonianReferenceCheckDigit, invoicePaymentReference } from '../src/financial-numbering.js';

test('Estonian bank references use the official check digit and configured projectless policy', () => {
  assert.equal(estonianReferenceCheckDigit('12131295'), 2);
  assert.equal(estonianReferenceCheckDigit('202604006'), 8);
  assert.equal(estonianReferenceCheckDigit('10'), 7);
  assert.equal(estonianReferenceCheckDigit('0000'), 0);
  for (const invalid of ['', '123 a', '1'.repeat(20), 123]) {
    assert.throws(() => estonianReferenceCheckDigit(invalid), RangeError);
  }

  const invoice = { number: 'NT-AR-2026-000006', date: '2026-11-20' };
  assert.equal(invoicePaymentReference({ ...invoice, projectNumber: '04' }), '2026040068');
  assert.equal(invoicePaymentReference({ ...invoice, policy: { projectless: 'configured-project', projectCode: '04' } }), '2026040068');
  assert.equal(invoicePaymentReference({ ...invoice, policy: { projectless: 'omit' } }), '');
  assert.equal(invoicePaymentReference({ ...invoice, projectNumber: '04', policy: { projectless: 'omit' } }), '2026040068');
  assert.match(invoicePaymentReference(invoice), /^2026000006\d$/);
  assert.throws(() => invoicePaymentReference({ ...invoice, projectNumber: '2026-04' }), { status: 422 });
  assert.throws(() => invoicePaymentReference({ ...invoice, policy: { projectless: 'configured-project', projectCode: '' } }), { status: 422 });
  assert.throws(() => invoicePaymentReference({ ...invoice, number: 'NT-HP-2026-000006' }), { status: 422 });
  assert.throws(() => invoicePaymentReference({ ...invoice, number: 'NT-AR-2026-10000000000000', projectNumber: '04' }), { status: 422 });
  for (const sequence of ['000999', '001000', '1000000', '1000000000000']) {
    const current = { ...invoice, number: `NT-AR-2026-${sequence}` };
    const withProject = invoicePaymentReference({ ...current, projectNumber: '04' });
    const withoutProject = invoicePaymentReference(current);
    assert.equal(withProject.length % 2, 0);
    assert.equal(withoutProject.length % 2, 1);
  }
});

async function setup(t, beforeUpgrade = async () => {}) {
  const engine = new PGlite();
  t.after(() => engine.close());
  const migrations = await loadMigrations();
  let tail = Promise.resolve();
  const pool = {
    query: (sql, values) => engine.query(sql, values),
    async connect() {
      const previous = tail;
      let release;
      tail = new Promise(resolve => { release = resolve; });
      await previous;
      return { query: pool.query, release };
    },
  };
  const database = openDatabase(null, { pool });
  const upgradeIndex = migrations.findIndex(migration => migration.version === '015');
  for (const migration of migrations.slice(0, upgradeIndex)) await engine.exec(migration.sql);
  const user = await database.upsertUser({ googleSubject: 'numbering-test', email: 'numbering@example.test', name: 'Numbering Test', role: 'admin' });
  await beforeUpgrade(pool, user.id);
  for (const migration of migrations.slice(upgradeIndex)) await engine.exec(migration.sql);
  return { database, actor: user.id, query: pool.query };
}

const draftData = { date: '2026-11-20', referenceNumber: '' };
const pdf = Buffer.from('synthetic pdf');
const docx = Buffer.from('synthetic docx');

test('drafts reserve no number and concurrent finalization claims one number, snapshot and email', async (t) => {
  const { database, actor, query } = await setup(t);
  const input = { id: randomUUID(), kind: 'invoice', data: draftData, issuer: {}, actor };
  const draft = await database.createFinancialDocument(input);
  assert.equal(draft.number, null);
  assert.equal((await database.createFinancialDocument(input)).id, draft.id);
  const saved = await database.updateFinancialDocument({ ...input, version: draft.version, data: { ...draftData, projectNumber: '04' } });
  assert.equal(saved.number, null);
  assert.equal((await query('SELECT is_called FROM financial_invoice_number')).rows[0].is_called, false);
  assert.equal((await database.getFinancialDocument(draft.id)).number, null);

  let renderCount = 0;
  const prepare = async (numbered) => {
    renderCount += 1;
    return {
      pdf, docx,
      data: { ...numbered.data, referenceNumber: invoicePaymentReference({ number: numbered.number, ...numbered.data }) },
      confirmation: { deliveryId: randomUUID(), recipient: 'accounting@example.test', subject: numbered.number, message: 'Synthetic test' },
    };
  };
  await assert.rejects(database.finalizeFinancialDocument({ id: draft.id, version: draft.version, actor, prepare }), { status: 409 });
  const submit = () => database.finalizeFinancialDocument({ id: draft.id, version: saved.version, actor, prepare });
  const results = await Promise.all([submit(), submit(), submit()]);
  assert.equal(renderCount, 1);
  assert.equal(results.filter(result => result.confirmationClaimed).length, 1);
  assert.ok(results.every(result => result.number === 'NT-AR-2026-000001' && result.data.referenceNumber === '2026040013'));
  assert.ok(results.every(result => result.has_pdf && result.has_docx && result.finalized_from_version === saved.version));
  const stored = await database.getFinancialDocument(draft.id, true);
  assert.deepEqual(Buffer.from(stored.pdf), pdf);
  assert.deepEqual(Buffer.from(stored.docx), docx);
  assert.equal((await database.financialHistory(draft.id)).filter(event => event.action === 'FINALIZED').length, 1);
  assert.equal(Number((await query('SELECT COUNT(*) AS n FROM financial_deliveries')).rows[0].n), 1);

  const quote = await database.createFinancialDocument({ ...input, id: randomUUID(), kind: 'quotation' });
  const other = await database.createFinancialDocument({ ...input, id: randomUUID() });
  const [quoted, invoiced] = await Promise.all([quote, other].map(doc =>
    database.finalizeFinancialDocument({ id: doc.id, version: doc.version, actor, pdf, docx })));
  assert.equal(quoted.number, 'NT-HP-2026-000001');
  assert.equal(invoiced.number, 'NT-AR-2026-000002');

  const retry = await database.createFinancialDocument({ ...input, id: randomUUID() });
  const finalizeRetry = (prepare) => database.finalizeFinancialDocument({ id: retry.id, version: retry.version, actor, prepare });
  await assert.rejects(finalizeRetry(async () => { throw new Error('Synthetic generation failure'); }), /generation failure/);
  const unissued = await database.getFinancialDocument(retry.id);
  assert.equal(unissued.status, 'DRAFT');
  assert.equal(unissued.number, null);
  assert.equal(unissued.has_pdf, false);
  assert.ok(![invoiced.number, results[0].number].includes((await finalizeRetry(prepare)).number));
});

test('existing numbers, manual references and issued artifacts survive the additive migration', async (t) => {
  const draftId = randomUUID();
  const issuedId = randomUUID();
  const historicalDelivery = randomUUID();
  const saved = { ...draftData, referenceNumber: '1234561' };
  const { database, actor } = await setup(t, async (pool, owner) => {
    for (const [id, status, bytes] of [[draftId, 'DRAFT', null], [issuedId, 'READY', pdf]]) {
      const { n } = (await pool.query("SELECT nextval('financial_invoice_number') AS n")).rows[0];
      const number = `NT-AR-2026-${String(n).padStart(6, '0')}`;
      await pool.query(`INSERT INTO financial_documents(id,kind,number,data,issuer,creator_id,status,pdf)
        VALUES($1,'invoice',$2,$3,'{}',$4,$5,$6)`, [id, number, JSON.stringify(saved), owner, status, bytes]);
    }
    await pool.query(`UPDATE financial_documents SET confirmed_at=NOW(),confirmation_delivery_status='SENDING' WHERE id=$1`, [issuedId]);
    await pool.query(`INSERT INTO financial_deliveries(id,document_id,actor_id,recipient,subject,message,status,purpose,created_at)
      VALUES($1,$2,$3,'accounting@example.test','Synthetic invoice','Test','SENDING','download',NOW()-INTERVAL '1 second')`,
    [historicalDelivery, issuedId, owner]);
  });
  const stored = await database.getFinancialDocument(issuedId, true);
  assert.equal(stored.number, 'NT-AR-2026-000002');
  assert.deepEqual(stored.data, saved);
  assert.deepEqual(Buffer.from(stored.pdf), pdf);
  assert.equal(stored.finalized_from_version, null);
  await database.finishInvoiceDownload({ deliveryId: historicalDelivery, accepted: true });
  assert.equal((await database.getFinancialDocument(issuedId)).confirmation_delivery_status, 'SENT');
  const legacy = await database.getFinancialDocument(draftId);
  const confirmed = await database.finalizeFinancialDocument({ id: legacy.id, version: legacy.version, actor, pdf, docx });
  assert.equal(confirmed.number, 'NT-AR-2026-000001');
  assert.deepEqual(confirmed.data, saved);
  const fresh = await database.createFinancialDocument({ id: randomUUID(), kind: 'invoice', data: draftData, issuer: {}, actor });
  const next = await database.finalizeFinancialDocument({ id: fresh.id, version: fresh.version, actor, pdf, docx });
  assert.equal(next.number, 'NT-AR-2026-000003');
});

test('issuance adopts a specific in-flight draft download and ignores other completions', async (t) => {
  const { database, actor, query } = await setup(t);
  const id = randomUUID();
  const draft = await database.createFinancialDocument({ id, kind: 'invoice', data: draftData, issuer: {}, actor });
  await query("UPDATE financial_documents SET number='NT-AR-2026-000005' WHERE id=$1", [id]);
  const notification = { id, actor, recipient: 'accounting@example.test', subject: 'Synthetic invoice', message: 'Test' };
  const previousDelivery = await database.claimInvoiceDownload({ ...notification, snapshotKey: 'previous-draft' });
  const currentDelivery = await database.claimInvoiceDownload({ ...notification, snapshotKey: 'issued-snapshot' });
  // Force clock ordering opposite from lock acquisition order.
  await query("UPDATE financial_deliveries SET created_at=NOW()+INTERVAL '1 minute' WHERE id=$1", [currentDelivery]);
  const issued = await database.finalizeFinancialDocument({ id, version: draft.version, actor, pdf, docx,
    confirmation: { ...notification, snapshotKey: 'issued-snapshot', deliveryId: randomUUID() },
  });
  assert.equal(issued.confirmationClaimed, false);
  assert.equal(issued.adopted_download_id, currentDelivery);
  assert.equal(issued.confirmation_delivery_status, 'SENDING');
  await database.finishInvoiceDownload({ deliveryId: previousDelivery, accepted: true });
  assert.equal((await database.getFinancialDocument(id)).confirmation_delivery_status, 'SENDING');
  await database.finishInvoiceDownload({ deliveryId: currentDelivery, accepted: false });
  assert.equal((await database.getFinancialDocument(id)).confirmation_delivery_status, 'UNCERTAIN');
});

test('new automatic payment references reject collisions with financial and legacy invoices', async (t) => {
  const { database, actor, query } = await setup(t);
  const financialId = randomUUID();
  const legacyId = randomUUID();
  const firstReference = invoicePaymentReference({ ...draftData, number: 'NT-AR-2026-000001' });
  const secondReference = invoicePaymentReference({ ...draftData, number: 'NT-AR-2026-000002' });
  const legacyReference = secondReference.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1 $2 $3');
  await query(`INSERT INTO financial_documents(id,kind,number,data,issuer,creator_id)
    VALUES($1,'invoice','NT-AR-2025-000008',$2,'{}',$3)`, [financialId, JSON.stringify({ ...draftData, referenceNumber: firstReference }), actor]);
  await query(`INSERT INTO submissions(id,type,creator_id,status,data_json,created_at,updated_at)
    VALUES($1,'invoice',$2,'APPROVED',$3,NOW(),NOW())`, [legacyId, actor, JSON.stringify({ referenceNumber: legacyReference })]);

  const prepare = async (record) => ({ pdf, docx, confirmation: null, data: {
    ...record.data,
    referenceNumber: record.data.referenceNumber || invoicePaymentReference({ ...record.data, number: record.number }),
  } });
  const draftFor = () => database.createFinancialDocument({ id: randomUUID(), kind: 'invoice', data: draftData, issuer: {}, actor });
  const issue = (draft) => database.finalizeFinancialDocument({ id: draft.id, version: draft.version, actor, prepare });
  const draft = await draftFor();
  const newNumberConflict = { status: 409, message: /järgmist järjekorranumbrit/ };
  await assert.rejects(issue(draft), newNumberConflict);
  await assert.rejects(issue(draft), newNumberConflict);
  const unchanged = await database.getFinancialDocument(draft.id);
  assert.equal(unchanged.status, 'DRAFT');
  assert.equal(unchanged.number, null);
  assert.equal(unchanged.data.referenceNumber, '');
  assert.equal((await issue(draft)).number, 'NT-AR-2026-000003');

  const numbered = await draftFor();
  await query("UPDATE financial_documents SET number='NT-AR-2026-000001' WHERE id=$1", [numbered.id]);
  await assert.rejects(issue(numbered), { status: 409, message: /projektinumbrit/ });
  const updated = await database.updateFinancialDocument({ id: numbered.id, version: numbered.version,
    data: { ...draftData, projectNumber: '04' }, issuer: {}, actor,
  });
  assert.equal((await issue(updated)).number, 'NT-AR-2026-000001');
  assert.equal((await issue(await database.getFinancialDocument(financialId))).data.referenceNumber, firstReference);
  assert.equal((await query('SELECT data_json FROM submissions WHERE id=$1', [legacyId])).rows[0].data_json.referenceNumber, legacyReference);
});

test('financial settings serialize concurrent changes with optimistic versions', async (t) => {
  const { database, actor } = await setup(t);
  assert.equal(await database.getFinancialSettings(), null);
  const config = { categories: [], defaults: { format: 'simple' } };
  const first = await database.updateFinancialSettings({ version: 0, config, actor });
  assert.deepEqual(first, { version: 1, config });
  const contenders = await Promise.allSettled([
    database.updateFinancialSettings({ version: first.version, config: { policy: 'omit' }, actor }),
    database.updateFinancialSettings({ version: first.version, config: { policy: 'year-sequence' }, actor }),
  ]);
  const winner = contenders.find(result => result.status === 'fulfilled');
  const loser = contenders.find(result => result.status === 'rejected');
  assert.equal(winner.value.version, 2);
  assert.equal(loser.reason.status, 409);
  assert.deepEqual(await database.getFinancialSettings(), winner.value);
});
