// Synthetic browser check for Kuluaruanne 2.0 rows: project list, per-row
// receipt/payment links and a shared payment proof. Blocks external network.
// Run from the repository root: node staff-app/test/expense-rows.browser.mjs <playwright path>
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.argv[2] || 'playwright');
const output = resolve('staff-app/private/generated/expense-rows-review');
await mkdir(output, { recursive: true });

const id = '6f1d2c3b-0000-4000-8000-000000000001';
const attachment = (suffix, name) => ({ id: `a0000000-0000-4000-8000-00000000000${suffix}`, originalName: name,
  mimeType: 'application/pdf', kind: 'additional', size: 2048, storageStatus: 'ready' });
const attachments = [attachment(1, 'bolt-14-11.pdf'), attachment(2, 'bolt-15-11.pdf'), attachment(3, 'LHV-valjavote-november.pdf')];
let draft = {
  id, type: 'expense', status: 'DRAFT', revision: 1, creatorId: 'synthetic',
  reimbursementRecipientEmail: 'synthetic@example.test', reimbursementRecipientName: 'Õie Ööäär',
  attachments, reviews: [],
  data: {
    project: 'Vana vabatekst', projectCode: '', email: 'synthetic@example.test', accountHolder: 'Õie Ööäär',
    iban: 'EE371010101010101010', expenseCategory: 'Transport', date: '2026-11-15', location: 'Narva',
    activity: 'Osalesin Noorte Tunnustusgala korraldamisel.', purpose: 'Transport üritusele ja tagasi.',
    result: 'Üritus toimus.',
    items: [
      { key: 'row1', date: '2026-11-14', documentNumber: 'EE1326-1434735', vendor: 'Bolt', description: 'Transpordikulu üritusele',
        amount: 9.05, receiptAttachmentIds: [attachments[0].id], paymentAttachmentIds: [attachments[2].id] },
      { key: 'row2', date: '2026-11-15', documentNumber: 'EE1326-1442291', vendor: 'Bolt', description: 'Transpordikulu tagasi',
        amount: 11.96, receiptAttachmentIds: [], paymentAttachmentIds: [] },
    ],
  },
};
const initialDraft = structuredClone(draft);
const patches = [];
// AI receipt reading is off by default (owner decision 2026-12-04).
let aiReceiptExtractionAvailable = false;
const aiRequests = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const json = (data, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  if (path.endsWith('/ai-extract-expense')) { aiRequests.push(path); return json({ items: [], warnings: [] }); }
  if (path === '/api/staff/session') return json({ authenticated: true, csrfToken: 'synthetic', aiAvailable: true,
    aiReceiptExtractionAvailable,
    user: { id: 'synthetic', name: 'Õie Ööäär', email: 'synthetic@example.test', role: 'member' },
    permissions: ['expense:create', 'expense:read:own', 'expense:update:own', 'expense:submit:own'],
    financialAccess: false, documentTemplates: { expense: true },
    reimbursementRecipients: [{ email: 'synthetic@example.test', name: 'Õie Ööäär' }],
    expensePolicy: { rules: { requireReceiptPerRow: true, requirePaymentProof: true }, projects: [
      { code: 'G01', name: 'Noorte Tunnustusgala', label: 'G01 – Noorte Tunnustusgala' },
      { code: 'O01', name: 'Organisatsiooni üldtegevus ja areng', label: 'O01 – Organisatsiooni üldtegevus ja areng' },
    ] } });
  if (path === '/api/staff/submissions') return json({ items: [draft] });
  if (path === `/api/staff/submissions/${id}/signing-status`) return json({
    status: 'issues', containerName: 'kuluaruanne_ka-6f1d2c3b_ooaar_oie.asice', signatureCount: 1,
    signatureValidity: 'not_verified', required: false,
    issues: [{ code: 'REPORT_CHANGED', message: 'Konteineris olev kuluaruanne ei vasta praegusele aruandele. Lae komplekt uuesti alla ja allkirjasta uuesti.' }],
  });
  if (path === `/api/staff/submissions/${id}`) {
    if (req.method === 'PATCH') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      patches.push(body.data);
      draft = { ...draft, data: body.data, revision: draft.revision + 1 };
    }
    return json({ item: draft });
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
  for (const width of [1440, 390]) {
    draft = structuredClone(initialDraft);
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await page.goto(`${origin}/admin/?submission=${id}`);
    const edit = page.locator('[data-action="edit-submission"]').first();
    await edit.waitFor({ timeout: 10000 }).catch(async () => {
      await page.screenshot({ path: resolve(output, `expense-rows-${width}-failure.png`), fullPage: true });
    });
    if (await edit.count()) await edit.click();
    const project = page.locator('#expenseProject');
    await project.waitFor();
    // Old free text is visible but not selectable as a listed project.
    assert.match(await project.locator('option').first().innerText(), /Vana vabatekst.*vana väärtus/);
    assert.equal(await project.inputValue(), '');
    const rows = page.locator('[data-line-item="expense"]');
    assert.equal(await rows.count(), 2);
    assert.equal(await rows.nth(0).locator('[data-expense-link="receipt"]:checked').count(), 1);
    assert.equal(await rows.nth(0).locator('[data-expense-link="payment"]:checked').count(), 1);
    assert.equal(await rows.nth(1).locator('[data-expense-link]:checked').count(), 0);
    assert.equal(await rows.nth(0).locator('input[type="file"]').count(), 2);
    // Signing section: instructions, download link and the structural status.
    const signing = page.locator('.staff-signing-section');
    assert.equal(await signing.locator('.staff-signing-steps li').count(), 4);
    assert.match(await signing.locator('a[download]').getAttribute('href'), new RegExp(`/submissions/${id}/signing-container$`));
    await page.locator('#expenseSigningStatus[data-state="issues"]').waitFor();
    assert.match(await page.locator('#expenseSigningStatus').innerText(), /kuluaruanne_ka-6f1d2c3b_ooaar_oie\.asice/);
    assert.doesNotMatch(await signing.innerText(), /kehtiv allkiri|allkiri on kehtiv/i);
    // Disabled by default: no AI receipt button is offered at all.
    assert.equal(await page.locator('[data-action="extract-expense-documents"]').count(), 0);
    await page.screenshot({ path: resolve(output, `expense-rows-${width}.png`), fullPage: true });
    // No horizontal page scroll; report the widest offenders if there is one.
    const overflow = await page.evaluate(() => {
      const limit = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth <= limit) return [];
      return [...document.querySelectorAll('body *')]
        .map((element) => ({ element, right: element.getBoundingClientRect().right }))
        .filter(({ right }) => right > limit + 1)
        .slice(0, 8)
        .map(({ element, right }) => `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}#${element.id} → ${Math.round(right)}px`);
    });
    assert.deepEqual(overflow, [], `width ${width}`);

    if (width === 1440) {
      await project.selectOption('G01');
      // Link the second receipt and the shared bank statement to row 2.
      await rows.nth(1).locator(`[data-expense-link="receipt"][value="${attachments[1].id}"] + .staff-checkbox-mark`).click();
      await rows.nth(1).locator(`[data-expense-link="payment"][value="${attachments[2].id}"] + .staff-checkbox-mark`).click();
      await page.locator('[data-action="save-draft"], button:has-text("Salvesta")').first().click();
      await page.waitForFunction(() => document.querySelector('.staff-toast, [role="status"]'));
      const saved = patches.at(-1);
      assert.equal(saved.projectCode, 'G01');
      assert.equal(saved.project, 'G01 – Noorte Tunnustusgala');
      assert.deepEqual(saved.items[1].receiptAttachmentIds, [attachments[1].id]);
      assert.deepEqual(saved.items[1].paymentAttachmentIds, [attachments[2].id]);
      assert.deepEqual(saved.items[0].paymentAttachmentIds, [attachments[2].id]);
      assert.equal(saved.amount, 21.01);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  // Enabled for an environment: the button carries a clear external-service
  // notice and asks for confirmation; cancelling sends nothing.
  aiReceiptExtractionAvailable = true;
  for (const width of [390, 1440]) {
    draft = structuredClone(initialDraft);
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await page.goto(`${origin}/admin/?submission=${id}`);
    const edit = page.locator('[data-action="edit-submission"]').first();
    await edit.waitFor({ timeout: 10000 });
    await edit.click();
    const button = page.locator('[data-action="extract-expense-documents"]');
    await button.waitFor();
    assert.match(await page.locator('.staff-ai-notice').innerText(), /OpenAI/);
    const dialogs = [];
    page.once('dialog', (dialog) => { dialogs.push(dialog.message()); dialog.dismiss(); });
    await button.click();
    await page.waitForTimeout(300);
    assert.equal(dialogs.length, 1);
    assert.match(dialogs[0], /OpenAI/);
    assert.deepEqual(aiRequests, [], 'cancelled confirmation sends no documents');
    await page.screenshot({ path: resolve(output, `expense-ai-notice-${width}.png`), fullPage: false });
    await page.close();
  }
  console.log('expense rows browser check passed:', output);
} finally {
  await browser?.close();
  server.close();
}
