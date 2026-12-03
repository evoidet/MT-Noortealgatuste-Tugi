// Browser smoke test for the content admin screens (partners and media) and
// the grouped navigation. Synthetic in-memory API only; no real services.
// Run from the repository root: node staff-app/test/content-admin.browser.mjs [path-to-playwright]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.argv[2] || 'playwright');
const output = resolve('staff-app/private/generated/content-admin-review');
await mkdir(output, { recursive: true });

const logo = { id: '11111111-1111-4111-8111-111111111111', folder: 'partner-logos', originalName: 'logo.png', size: 2048,
  width: 400, height: 100, altText: 'Näidis logo', credit: '', usageNotes: '', projectCode: null, eventId: null,
  url: '/api/staff/public/media/11111111-1111-4111-8111-111111111111' };
const partners = new Map();
const calls = [];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const json = (data, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  const body = async () => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString() || '{}');
  };
  if (path === '/api/staff/session') return json({ authenticated: true, csrfToken: 'synthetic',
    user: { id: 'synthetic', name: 'Sisu Toimetaja', email: 'editor@example.test', role: 'editor' },
    permissions: ['news:create', 'content:manage'], financialAccess: false, documentTemplates: {}, reimbursementRecipients: [] });
  if (path === '/api/staff/submissions') return json({ items: [] });
  if (path.startsWith('/api/staff/public/media/')) return res.writeHead(200, { 'Content-Type': 'image/png' }).end(png);
  if (path.startsWith('/api/staff/content/')) {
    if (req.method !== 'GET') assert.equal(req.headers['x-csrf-token'], 'synthetic');
    const route = path.slice('/api/staff/content'.length);
    calls.push(`${req.method} ${route}`);
    if (route === '/targets') return json({ news: [{ id: 'naide-uudis', title: 'Näide', source: 'legacy' }],
      events: [{ id: 'tunnustusgala-2026', status: 'completed' }], projects: [{ code: 'G01', title: 'Tunnustusgala' }],
      mediaFolders: ['news', 'partner-logos'] });
    if (route === '/media') return json({ items: [logo], folders: [] });
    if (route === `/media/${logo.id}/usage`) return json({ partners: [...partners.values()].filter((p) => p.logoMediaId === logo.id)
      .map((p) => ({ id: p.id, name: p.name })), news: [] });
    if (route === '/partners' && req.method === 'GET') return json({ items: [...partners.values()],
      publication: { pendingChanges: partners.size > 0, lastPublishedAt: null } });
    if (route === '/partners' && req.method === 'POST') {
      const input = await body();
      const partner = { ...input, id: '22222222-2222-4222-8222-222222222222', version: 1, links: [] };
      partners.set(partner.id, partner);
      return json({ item: partner }, 201);
    }
    const match = route.match(/^\/partners\/([^/]+)(\/links)?$/);
    if (match) {
      const partner = partners.get(match[1]);
      if (req.method === 'GET') return json({ item: partner });
      const input = await body();
      assert.equal(input.version, partner.version);
      if (match[2]) partner.links = input.links;
      else Object.assign(partner, input);
      partner.version++;
      return json({ item: partner });
    }
    return json({ error: 'NOT_FOUND' }, 404);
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.goto(origin + '/admin');

  const sidebar = page.locator('.staff-sidebar-nav');
  await sidebar.locator('[data-view="partners"]').waitFor({ state: 'visible' });
  assert.equal(await sidebar.locator('#navGroupFinance').isVisible(), false, 'finance group hidden without finance access');
  assert.equal(await sidebar.locator('#navGroupContent').isVisible(), true);
  await page.screenshot({ path: resolve(output, 'navigation.png') });

  await sidebar.locator('[data-view="partners"]').click();
  await page.getByRole('heading', { name: 'Partnerid ja toetajad' }).waitFor();
  await page.getByRole('button', { name: '＋ Lisa partner' }).click();
  await page.locator('#partnerName').fill('Näidis Sihtasutus');
  await page.locator('#partnerCategory').selectOption('funder');
  await page.locator('#partnerUrl').fill('https://example.org/');
  await page.locator('#partnerLogo').selectOption(logo.id);
  await page.locator('[data-logo-preview] img').waitFor();
  await page.getByRole('button', { name: '＋ Lisa seos' }).click();
  await page.locator('[data-link-type]').selectOption('project');
  await page.locator('[data-link-target]').selectOption('G01');
  await page.screenshot({ path: resolve(output, 'partner-form.png'), fullPage: true });
  await page.getByRole('button', { name: 'Salvesta' }).click();
  await page.getByText('Partner salvestati').waitFor();
  const saved = [...partners.values()][0];
  assert.equal(saved.name, 'Näidis Sihtasutus');
  assert.equal(saved.logoMediaId, logo.id);
  assert.deepEqual(saved.links.map((link) => `${link.targetType}:${link.targetId}`), ['project:G01']);
  assert.ok(await page.locator('.content-publication.is-pending').isVisible(), 'pending publication is shown');
  await page.screenshot({ path: resolve(output, 'partners.png'), fullPage: true });

  await sidebar.locator('[data-view="media"]').click();
  await page.getByRole('heading', { name: 'Meediakogu' }).waitFor();
  await page.getByRole('button', { name: 'Muuda' }).first().click();
  await page.getByText('Partneri logo: Näidis Sihtasutus').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Kustuta' }).isDisabled(), true, 'media in use cannot be deleted');
  await page.screenshot({ path: resolve(output, 'media-edit.png'), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Tagasi' }).click();
  await page.locator('.content-card--media').first().waitFor();
  await page.screenshot({ path: resolve(output, 'media-mobile.png'), fullPage: true });

  assert.deepEqual(errors, []);
  console.log('content admin browser smoke test passed; screenshots in', output);
} finally {
  await browser?.close();
  server.close();
}
