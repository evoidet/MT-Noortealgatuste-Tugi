// Browser smoke test for the content admin screens (partners, media and, since
// 1.1, events/projects/article photos), the grouped navigation and the mobile
// and tablet "More" menu. Synthetic in-memory API only; no real services.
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
const photo = { ...logo, id: '33333333-3333-4333-8333-333333333333', folder: 'tunnustusgala-2026', originalName: 'gala-laval.jpg',
  altText: 'Gala laval', url: '/api/staff/public/media/33333333-3333-4333-8333-333333333333' };
const SUMMARY = 'ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt';
const site = { value: {}, version: 0, published: false };
let financialAccess = false;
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
    permissions: ['news:create', 'content:manage'], financialAccess, documentTemplates: {}, reimbursementRecipients: [] });
  if (path === '/api/staff/submissions') return json({ items: [] });
  if (path.startsWith('/api/staff/public/media/')) return res.writeHead(200, { 'Content-Type': 'image/png' }).end(png);
  if (path.startsWith('/api/staff/content/')) {
    if (req.method !== 'GET') assert.equal(req.headers['x-csrf-token'], 'synthetic');
    const route = path.slice('/api/staff/content'.length);
    calls.push(`${req.method} ${route}`);
    if (route === '/targets') return json({ news: [{ id: 'naide-uudis', title: 'Näide', source: 'legacy' }],
      events: [{ id: 'tunnustusgala-2026', status: 'completed' }], projects: [{ code: 'G01', title: 'Tunnustusgala' }],
      mediaFolders: ['news', 'partner-logos'] });
    if (route === '/media') {
      const folder = url.searchParams.get('folder');
      return json({ items: [logo, photo].filter((item) => !folder || item.folder === folder), folders: [] });
    }
    if (route === '/site-content' && req.method === 'GET') return json({
      settings: { value: site.value, version: site.version },
      defaults: {
        events: [{ id: 'tunnustusgala-2026', titleKey: '', status: 'completed', albumUrl: '' }],
        projects: [{ slug: 'tunnustusgala', code: 'G01', titleKey: '', status: 'active', years: [2025, 2026] }],
        articles: [{ id: SUMMARY, published: false, date: '2026-12-03', eventId: 'tunnustusgala-2026', titleKey: '',
          codeText: {
            et: { title: 'Gala toimus', excerpt: 'Lühidalt', content: 'Esimene lõik.\n\nTeine lõik.' },
            en: { title: 'The gala took place', excerpt: 'In short', content: 'First paragraph.' },
            ru: { title: 'Гала состоялась', excerpt: 'Кратко', content: 'Первый абзац.' }
          } }]
      },
      eventStatuses: ['auto', 'upcoming', 'registration_open', 'registration_closed', 'in_progress', 'completed', 'cancelled'],
      publication: { pendingChanges: site.version > 0 && !site.published, lastPublishedAt: null }
    });
    if (route === '/site-content' && req.method === 'PUT') {
      const input = await body();
      assert.equal(input.version, site.version, 'optimistic version is sent');
      Object.assign(site, { value: input.value, version: site.version + 1, published: false });
      return json({ settings: { value: site.value, version: site.version } });
    }
    if (route === '/site-content/publish' && req.method === 'POST') {
      site.published = true;
      return json({ published: true, unchanged: false, commitSha: 'synthetic' });
    }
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

  // ---- Mobile (390 px): bottom navigation + "More" menu -------------------
  const more = page.locator('#moreMenuButton');
  const menu = page.locator('#moreMenu');
  const noHorizontalScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.equal(await page.locator('.staff-sidebar').isVisible(), false, 'sidebar is hidden on mobile');
  assert.equal(await more.isVisible(), true, 'More is in the bottom navigation');
  assert.ok(await noHorizontalScroll(), 'no horizontal scrolling on mobile');
  const bottomButtons = await page.locator('.staff-bottom-nav-button:visible').count();
  assert.ok(bottomButtons <= 5, `bottom navigation stays uncrowded (${bottomButtons} buttons)`);
  await more.click();
  await menu.waitFor({ state: 'visible' });
  assert.equal(await more.getAttribute('aria-expanded'), 'true');
  for (const name of ['Partnerid', 'Meediakogu', 'Sündmused ja projektid', 'Uudised']) {
    assert.ok(await menu.getByRole('button', { name, exact: true }).isVisible(), `More menu offers ${name}`);
  }
  assert.equal(await menu.getByRole('button', { name: 'Arved' }).count(), 0, 'finance items need finance access');
  await page.screenshot({ path: resolve(output, 'more-menu-mobile.png') });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await more.getAttribute('aria-expanded'), 'false');

  await more.click();
  await menu.getByRole('button', { name: 'Sündmused ja projektid' }).click();
  await menu.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: 'Sündmused ja projektid' }).waitFor();
  assert.ok(await noHorizontalScroll(), 'site content screen fits the mobile width');
  await page.locator('#siteEvent0Album').fill('https://photos.example.org/gala-2026');
  await page.locator('#siteArticle0Publication').selectOption('published');
  await page.locator('#siteArticle0Date').fill('2026-12-10');
  await page.locator('#siteArticle0Cover').selectOption(photo.id);
  await page.locator('.content-site-gallery summary').click();
  await page.locator(`[data-gallery-photo][value="${photo.id}"]`).check();
  await page.getByText('Galerii (1 valitud)').waitFor();
  await page.locator('#siteProject0Years').fill('2025, 2026');
  await page.screenshot({ path: resolve(output, 'site-content-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Salvesta' }).click();
  await page.getByText('Salvestatud.').waitFor();
  assert.deepEqual(site.value.events['tunnustusgala-2026'], { status: '', albumUrl: 'https://photos.example.org/gala-2026' });
  assert.deepEqual(site.value.articles[SUMMARY], { publication: 'published', date: '2026-12-10', coverMediaId: photo.id, galleryMediaIds: [photo.id] });
  assert.deepEqual(site.value.projects.tunnustusgala, { status: '', years: [2025, 2026] });
  await page.getByRole('button', { name: 'Avalda veebilehel' }).click();
  await page.getByText('Avaldatud.').waitFor();
  assert.equal(site.published, true);

  // Final article text: prefilled from the code, edited in the admin panel,
  // saved for all three languages so old and new wording never mix.
  await page.locator('.content-site-text summary').click();
  assert.equal(await page.locator('#siteArticle0TextetTitle').inputValue(), 'Gala toimus', 'prefilled from the code');
  assert.equal(await page.locator('#siteArticle0TextruContent').inputValue(), 'Первый абзац.');
  assert.ok(await noHorizontalScroll(), 'article text editor fits the mobile width');
  await page.locator('#siteArticle0TextetContent').fill('Lõplik esimene lõik.\n\nLõplik teine lõik.');
  await page.screenshot({ path: resolve(output, 'site-article-text-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Salvesta' }).click();
  await page.getByText('Salvestatud.').waitFor();
  assert.deepEqual(site.value.articles[SUMMARY].text, {
    et: { title: 'Gala toimus', excerpt: 'Lühidalt', content: 'Lõplik esimene lõik.\n\nLõplik teine lõik.' },
    en: { title: 'The gala took place', excerpt: 'In short', content: 'First paragraph.' },
    ru: { title: 'Гала состоялась', excerpt: 'Кратко', content: 'Первый абзац.' }
  });
  assert.equal(site.published, false, 'the change waits for "Avalda veebilehel"');
  await page.getByRole('button', { name: 'Avalda veebilehel' }).click();
  await page.getByText('Avaldatud.').waitFor();

  // ---- Tablet (820 px): same menu, laid out in columns ---------------------
  await page.setViewportSize({ width: 820, height: 1180 });
  assert.equal(await more.isVisible(), true, 'More is available on tablets');
  await more.click();
  await menu.waitFor({ state: 'visible' });
  assert.ok(await noHorizontalScroll(), 'no horizontal scrolling on tablet');
  await page.screenshot({ path: resolve(output, 'more-menu-tablet.png') });
  await menu.locator('.staff-more-close').click();
  await menu.waitFor({ state: 'hidden' });

  // ---- Desktop (1440 px): sidebar only ------------------------------------
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(await more.isVisible(), false, 'no bottom navigation on desktop');
  assert.equal(await sidebar.locator('[data-view="site-content"]').isVisible(), true);
  await more.evaluate((button) => button.click());
  assert.equal(await menu.isVisible(), false, 'the menu never covers the desktop layout');
  await page.keyboard.press('Escape');

  // ---- Finance users see finance in the More menu -------------------------
  financialAccess = true;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await more.waitFor({ state: 'visible' });
  await more.click();
  for (const name of ['Arved', 'Hinnapakkumised']) {
    assert.ok(await menu.getByRole('button', { name, exact: true }).isVisible(), `More menu offers ${name} with finance access`);
  }
  await page.screenshot({ path: resolve(output, 'more-menu-finance-mobile.png') });

  assert.deepEqual(errors, []);
  console.log('content admin browser smoke test passed; screenshots in', output);
} finally {
  await browser?.close();
  server.close();
}
