// Synthetic browser check for the finance view: payment-stage list, search,
// reject button and recording a payment. Blocks external network.
// Run from the repository root: node staff-app/test/expense-finance.browser.mjs <playwright path>
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.argv[2] || 'playwright');
const output = resolve('staff-app/private/generated/expense-finance-review');
await mkdir(output, { recursive: true });

const report = (n, person, project, status) => ({
  id: `${n}0000000-0000-4000-8000-00000000000${n}`, type: 'expense', status, revision: 2,
  creatorId: `member-${n}`, creatorName: person, reimbursementRecipientName: person,
  updatedAt: '2026-11-20T10:00:00.000Z', attachments: [], reviews: [],
  data: { project, person, amount: 21.01, items: [{ key: 'r1', date: '2026-11-14', documentNumber: `T-${n}`,
    vendor: 'Takso', description: 'Transport', amount: 21.01, requestedEUR: 21.01 }] },
});
const approved = [report(1, 'Õie Ööäär', 'G01 – Noorte Tunnustusgala', 'APPROVED'), report(2, 'Mari Maasikas', 'L01 – Projektikirjutamise laager', 'APPROVED')];
const submitted = [report(3, 'Jüri Põld', 'O01 – Organisatsiooni üldtegevus ja areng', 'SUBMITTED')];
const payments = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const json = (data, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  if (path === '/api/staff/session') return json({ authenticated: true, csrfToken: 'synthetic',
    user: { id: 'finance', name: 'Finants Kontroll', email: 'finance@example.test', role: 'finance' },
    permissions: ['expense:create', 'expense:review', 'expense:read:all'], financialAccess: false,
    documentTemplates: { expense: true }, reimbursementRecipients: [], expensePolicy: { projects: [], rules: {} } });
  if (path === '/api/staff/submissions') {
    return json({ items: url.searchParams.get('stage') === 'payment' ? approved : submitted });
  }
  const match = /^\/api\/staff\/submissions\/([^/]+)(\/payment)?$/.exec(path);
  if (match) {
    const item = [...approved, ...submitted].find((entry) => entry.id === match[1]);
    if (match[2] && req.method === 'POST') {
      assert.equal(req.headers['x-csrf-token'], 'synthetic');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      payments.push(body);
      item.payment = { paidOn: body.paidOn, amountCents: Math.round(body.amountEUR * 100), bankReference: body.bankReference };
      return json({ payment: item.payment }, 201);
    }
    return json({ item: { ...item, paymentsEnabled: true } });
  }
  let file;
  if (['/admin', '/admin/'].includes(path)) file = 'staff-app/public/index.html';
  else if (/^\/admin\/[a-z-]+\.(js|css)$/.test(path)) file = 'staff-app/public/' + path.split('/').at(-1);
  else if (['/style.css', '/news.css', '/translations.js', '/i18n.js', '/assets/logo.png', '/assets/logo-header.png'].includes(path)) file = path.slice(1);
  if (!file) return res.writeHead(404).end();
  try { res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' })[extname(file)] }).end(await readFile(file)); }
  catch { res.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());

  // A submitted report offers approve, return and reject.
  await page.goto(`${origin}/admin/?submission=${submitted[0].id}&scope=review`);
  await page.locator('[data-action="open-review"][data-decision="reject"]').waitFor();
  assert.equal(await page.locator('[data-action="open-review"]').count(), 3);

  await page.goto(`${origin}/admin/?scope=review`);
  await page.locator('[data-action="navigate"][data-view="review"], [data-view="review"]').first().click().catch(() => {});
  const paymentFilter = page.locator('[data-action="filter-submissions"][data-stage="payment"]');
  await paymentFilter.waitFor();
  await paymentFilter.click();
  const cards = page.locator('#submissionList .staff-submission-card');
  await cards.first().waitFor();
  assert.equal(await cards.count(), 2);
  await page.locator('[data-list-search]').fill('maasikas');
  assert.equal(await page.locator('#submissionList .staff-submission-card:not([hidden])').count(), 1);
  await page.locator('[data-list-search]').fill('KA-10000000');
  assert.equal(await page.locator('#submissionList .staff-submission-card:not([hidden])').count(), 1);
  await page.locator('[data-list-search]').fill('ei leidu');
  await page.locator('.staff-search-empty').waitFor();
  await page.screenshot({ path: resolve(output, 'payment-list.png'), fullPage: true });
  await page.locator('[data-list-search]').fill('');

  await cards.first().click();
  const form = page.locator('#expensePaymentForm');
  await form.waitFor();
  assert.equal(await page.locator('#paymentAmount').inputValue(), '21.01');
  await page.locator('#paymentPaidOn').fill('2026-11-21');
  await page.locator('#paymentBankReference').fill('LHV-SYNTH-77');
  // Without confirming the transfer nothing is sent.
  await page.locator('[data-action="record-payment"]').click();
  assert.equal(payments.length, 0);
  await page.locator('#paymentConfirm + .staff-checkbox-mark').click();
  await page.locator('[data-action="record-payment"]').click();
  await page.locator('.staff-payment-section[data-state="paid"]').waitFor();
  assert.deepEqual(payments, [{ paidOn: '2026-11-21', amountEUR: 21.01, bankReference: 'LHV-SYNTH-77', note: '' }]);
  assert.match(await page.locator('.staff-payment-section').innerText(), /21\.11\.2026/);
  await page.screenshot({ path: resolve(output, 'payment-recorded.png'), fullPage: true });
  assert.deepEqual(errors, []);
  console.log('expense finance browser check passed:', output);
} finally {
  await browser?.close();
  server.close();
}
