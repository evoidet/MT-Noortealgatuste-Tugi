// Browser check (functional update 1.1) on the built site in dist/:
// - home page project archive (status, years, filters) at mobile, tablet and desktop widths;
// - /uudised/<slug> pages: direct access, refresh and unknown slugs, with the
//   same rewrite as vercel.json (/uudised/:slug -> /uudised/:slug.html).
// Run after `npm run build`: node staff-app/test/project-archive.browser.mjs [path-to-playwright]
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)(process.argv[2] || "playwright");
const root = fileURLToPath(new URL("../../dist/", import.meta.url));
const vercel = JSON.parse(await readFile(new URL("../../vercel.json", import.meta.url), "utf8"));
const articleRewrite = vercel.rewrites.find((rule) => rule.source.startsWith("/uudised/:slug"));
assert.ok(articleRewrite, "vercel.json rewrites /uudised/:slug");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webp": "image/webp",
  ".avif": "image/avif", ".jpg": "image/jpeg", ".json": "application/json", ".ico": "image/x-icon", ".svg": "image/svg+xml" };

const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  if (pathname.startsWith("/api/")) return response.writeHead(404).end();
  const article = pathname.match(/^\/uudised\/([a-z0-9-]+)$/);
  const routed = pathname === "/" ? "/index.html" : article ? `/uudised/${article[1]}.html` : pathname;
  const target = resolve(root, `.${routed}`);
  if (!target.startsWith(resolve(root) + sep)) return response.writeHead(404).end();
  let bytes;
  try {
    bytes = await readFile(target);
  } catch {
    return response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
  }
  response.writeHead(200, { "Content-Type": types[extname(target)] || "application/octet-stream" }).end(bytes);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  await context.route("**/*", (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  for (const width of [390, 820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${origin}/?lang=et`, { waitUntil: "networkidle" });
    const filters = page.locator("[data-project-filters]");
    await filters.scrollIntoViewIfNeeded();
    assert.equal(await filters.isVisible(), true, `filters visible at ${width}px`);
    const labels = await filters.locator("button").allInnerTexts();
    assert.deepEqual(labels, ["Kõik", "Aktiivne", "Lõpetatud", "2026", "2025"], `filters at ${width}px`);
    const cards = page.locator("[data-project-archive] [data-project-slug]");
    const visible = async () => (await cards.evaluateAll((all) => all.filter((card) => !card.hidden)
      .map((card) => card.getAttribute("data-project-slug"))));
    assert.deepEqual(await visible(), ["tunnustusgala", "projektikirjutamise-laager", "street-dance-jam"]);
    assert.equal(await page.locator('[data-project-slug="tunnustusgala"] [data-project-meta]').innerText(), "Aktiivne · 2025, 2026");

    await filters.getByRole("button", { name: "Lõpetatud" }).click();
    assert.deepEqual(await visible(), ["projektikirjutamise-laager", "street-dance-jam"]);
    await filters.getByRole("button", { name: "2025" }).click();
    assert.deepEqual(await visible(), ["street-dance-jam"], "status and year combine");
    assert.equal(await filters.getByRole("button", { name: "2025" }).getAttribute("aria-pressed"), "true");
    await filters.getByRole("button", { name: "Aktiivne" }).click();
    assert.deepEqual(await visible(), ["tunnustusgala"]);
    assert.equal(await page.locator("[data-project-empty]").isHidden(), true);
    await filters.getByRole("button", { name: "Kõik" }).click();
    assert.equal((await visible()).length, 3);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no horizontal scroll at ${width}px`);
    await page.locator("#projects").screenshot({ path: resolve(root, `../staff-app/private/generated/projects-${width}.png`) }).catch(() => {});
  }

  await page.goto(`${origin}/?lang=en`, { waitUntil: "networkidle" });
  assert.deepEqual(await page.locator("[data-project-filters] button").allInnerTexts(), ["All", "Active", "Completed", "2026", "2025"]);

  // Article URLs: direct access, refresh, metadata, unknown slug.
  const slug = "ida-virumaa-noorte-tunnustusgala-toimub-taas";
  for (const pass of ["direct", "refresh"]) {
    const response = pass === "direct"
      ? await page.goto(`${origin}/uudised/${slug}`, { waitUntil: "networkidle" })
      : await page.reload({ waitUntil: "networkidle" });
    assert.equal(response.status(), 200, pass);
    await page.locator("#newsArticleContent h1").waitFor();
    assert.match(await page.locator("#newsArticleContent h1").innerText(), /Tunnustusgala/i, pass);
    assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), `https://www.noortetugi.ee/uudised/${slug}`);
    assert.equal(await page.locator('meta[property="og:type"]').getAttribute("content"), "article");
    assert.match(await page.locator('meta[property="og:image"]').getAttribute("content"), /^https:\/\/www\.noortetugi\.ee\//);
  }
  const draft = await page.goto(`${origin}/uudised/ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt`);
  assert.equal(draft.status(), 404, "the gala summary draft has no public page");
  assert.equal((await page.goto(`${origin}/uudised/olematu-artikkel`)).status(), 404);

  assert.deepEqual(errors, []);
  console.log("PASS: project archive (390/820/1440 px, et/en) and /uudised/<slug> direct access, refresh, metadata, 404s");
} finally {
  await browser.close();
  server.close();
}
