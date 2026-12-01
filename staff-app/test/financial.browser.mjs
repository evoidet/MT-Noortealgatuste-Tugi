// Browser UI only, synthetic HTTP responses; no provider or database connection.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { createRequire } from "node:module";
import PDFDocument from "pdfkit";
import { organization } from "../src/organization.js";
import { totals } from "../public/financial-values.js";
const { chromium } = createRequire(import.meta.url)(process.argv[2] || "playwright");
const output = resolve("staff-app/private/generated/browser-review");
await mkdir(output, { recursive: true });
let doc,
  financeAccess = true,
  actor = { name: "Egor Stepanov", email: "egor.stepanov@noortetugi.ee" },
  uncertainDelivery = false,
  sends = 0,
  saves = 0,
  settingsVersion = 0;
const downloads = [];
let categories = [{
  id: "koolitus",
  name: "Koolitus",
  quotation: {
    format: "detailed",
    description: "Koolituse ettevalmistus ja läbiviimine",
    visibleFields: ["project", "reference"],
    sections: ["objectives", "activities", "experts"],
    terms: { payment: "Arve alusel 14 päeva jooksul." },
  },
}];
let defaults = {};
let referencePolicy = { projectless: "year-sequence", projectCode: "" };
async function samplePdf(pages) {
  const pdf = new PDFDocument({ size: "A4", autoFirstPage: false });
  const chunks = [];
  pdf.on("data", chunk => chunks.push(chunk));
  for (let i = 0; i < pages; i++) pdf.addPage().text(`Preview page ${i + 1}`);
  pdf.end();
  await new Promise(resolve => pdf.on("end", resolve));
  return Buffer.concat(chunks);
}
const pdfs = await Promise.all([samplePdf(1), samplePdf(2)]);
const issuer = {
  ...organization,
  vatRegistered: false,
  vatRate: 0,
  vatNumber: "",
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost"),
    path = url.pathname;
  const json = (value, status = 200) =>
    res
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify(value));
  if (path === "/api/staff/session")
    return json({
      authenticated: true,
      csrfToken: "synthetic",
      user: {
        id: "test",
        name: actor.name,
        email: actor.email,
        role: actor.role || "member",
      },
      permissions: ["news:create", "expense:create"],
      financialAccess: financeAccess,
      documentTemplates: {},
      reimbursementRecipients: [],
    });
  if (path === "/api/staff/submissions") return json({ submissions: [] });
  if (path === '/api/staff/resignations/settings') return json({ employer: organization, recipient: organization.email, submissionSupported: false, submissionExplanation: 'Elektrooniline esitamine ei ole veel toetatud.' });
  if (path === '/api/staff/resignations') return json({ items: [] });
  if (path === "/api/staff/financial/settings" && req.method === "GET")
    return json({ issuer, financeEmail: "egor.stepanov@noortetugi.ee", categories, defaults, referencePolicy,
      settingsVersion, canManageSettings: actor.role === "admin" });
  if (path.startsWith("/api/staff/financial")) {
    if (req.method === "GET") {
      if (/\/(pdf|docx)$/.test(path)) {
        const extension = path.split("/").at(-1);
        downloads.push(extension);
        return res.writeHead(200, {
          "Content-Type": extension === "pdf" ? "application/pdf" : "application/octet-stream",
          "Content-Disposition": `attachment; filename="test.${extension}"`,
        }).end(extension === "pdf" ? pdfs[0] : "Synthetic Word attachment");
      }
      return json(
        path === "/api/staff/financial"
          ? { documents: doc ? [doc] : [], hasMore: false }
          : { document: doc, history: [] },
      );
    }
    assert.equal(req.headers["x-csrf-token"], "synthetic");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    if (path.endsWith("/settings")) {
      assert.equal(req.method, "PUT");
      assert.equal(actor.role, "admin");
      assert.equal(body.version, settingsVersion);
      ({ categories, defaults, referencePolicy } = body);
      return json({ categories, defaults, referencePolicy, settingsVersion: ++settingsVersion });
    }
    if (path.endsWith("/preview")) {
      if (body.id) assert.equal(body.version, doc.version);
      if (body.data.items.some(item => !item.unitPrice))
        return json({ error: "Kontrollige kuupäevi, tellija andmeid ja kauba või teenuse ridu." }, 422);
      const pageCount = body.data.format === "detailed" && body.data.includeDetails && body.data.appendix ? 2 : 1;
      if (body.data.details.objectives === "Pikk tekst")
        return json({ pageCount: 3, expectedPages: pageCount, warning: "Lühendage täiendavat infot ja kontrollige eelvaadet uuesti." });
      return json({ pageCount, expectedPages: pageCount, pdfBase64: pdfs[pageCount - 1].toString("base64") });
    }
    if (path.endsWith("/finalize")) {
      assert.equal(body.version, doc.version);
      doc = { ...doc, number: "TEST-HP-000001", status: "READY", has_docx: true, has_pdf: true, confirmation_delivery_status: 'SENT', version: doc.version + 1 };
    }
    else if (path.endsWith("/send")) {
      assert.equal(body.confirmed, true);
      sends++;
      doc = { ...doc, status: uncertainDelivery ? "UNCERTAIN" : "SENT" };
      if (uncertainDelivery) return res.writeHead(409, { "Content-Type": "application/json" }).end(JSON.stringify({ document: doc, error: "Saatmise tulemus vajab kontrolli." }));
    } else {
      saves++;
      doc = {
        ...doc,
        id: body.id || doc.id,
        kind: body.kind || doc.kind,
        issuer,
        number: null,
        status: "DRAFT",
        creator_name: "Testkasutaja",
        version: (doc?.version || 0) + 1,
        data: { ...body.data, totals: totals(body.data.items, 0, { allowIncomplete: true }) },
      };
    }
    return json({ document: doc });
  }
  let file;
  if (path === "/admin" || path === "/admin/")
    file = "staff-app/public/index.html";
  else if (/^\/admin\/[a-z-]+\.(js|css)$/.test(path))
    file = `staff-app/public/${path.split("/").at(-1)}`;
  else if (
    ["/style.css", "/news.css", "/translations.js", "/i18n.js"].includes(
      path,
    ) ||
    /^\/assets\/[a-zA-Z0-9_./-]+$/.test(path)
  )
    file = path.slice(1);
  if (!file || file.includes("..")) return res.writeHead(404).end();
  try {
    const bytes = await readFile(file);
    res
      .writeHead(200, {
        "Content-Type":
          {
            ".html": "text/html",
            ".js": "text/javascript",
            ".css": "text/css",
            ".png": "image/png",
          }[extname(file)] || "application/octet-stream",
      })
      .end(bytes);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Verify the link stays available when the browser declines to open a tab.
  await page.addInitScript(() => { window.open = () => null; });
  await page.route("**/*", (r) =>
    r.request().url().startsWith(origin) ? r.continue() : r.abort(),
  );
  for (const width of [1440, 390]) {
   await page.setViewportSize({ width, height: 900 });
   for (const identity of [{ name: "Egor Stepanov", email: "egor.stepanov@noortetugi.ee" }, { name: "Mihhail Komarov", email: "mihhail.komarov@noortetugi.ee" }]) {
    actor = identity;
    await page.goto(`${origin}/admin`);
    for (const [kind, heading] of [["invoice", "Arved"], ["quotation", "Hinnapakkumised"]]) {
      await page.locator(`.staff-action-card[data-view="financial"][data-type="${kind}"]`).click();
      await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      assert.equal(await page.locator(`.staff-sidebar-nav [data-view="financial"][data-type="${kind}"]`).getAttribute("aria-current"), "page");
      await page.locator(`[data-finance="new-${kind}"]`).click();
      await page.getByRole("heading", { name: kind === "invoice" ? "Müüja" : "Pakkuja", exact: true }).waitFor();
      assert.equal(await page.getByLabel("Tellija nimi", { exact: true }).inputValue(), "");
      await page.getByText(`Mobiil: ${issuer.mobile}`, { exact: false }).waitFor();
      await page.getByLabel("Viide", { exact: true }).fill("Testviide");
      assert.equal(await page.locator('[name="projectNumber"]').count(), kind === "invoice" ? 1 : 0);
      assert.equal(await page.locator('[name="format"][value="simple"]').isChecked(), true);
      assert.equal(await page.locator("[data-detailed]").isVisible(), false);
      if (kind === "invoice") {
        await page.getByLabel("Projekti number viitenumbri jaoks (2 numbrit)", { exact: true }).fill("04");
        await page.locator('[name="format"][value="detailed"]').check();
        await page.getByLabel("Lisa täiendav info", { exact: true }).check();
        await page.getByText("Teenuse ja projekti andmed", { exact: true }).click();
        await page.getByLabel("Teenuse täpsem kirjeldus").fill("Kohapealne modereerimine");
      }
      await page.locator("#brandHomeButton").click();
    }
   }
   await page.screenshot({path:resolve(output,`financial-actions-${width}.png`),fullPage:true});
  }
  await page.screenshot({path:resolve(output,"financial-actions-mobile.png"),fullPage:true});
  await page.locator('.staff-action-card[data-view="resignation"]').click();
  await page.getByRole('button', { name: 'Loo uus avaldus', exact: true }).waitFor();
  await page.locator("#brandHomeButton").click();
  await page.locator('.staff-action-card[data-view="financial"][data-type="quotation"]').click();
  await page
    .getByRole("button", { name: "Hinnapakkumised → Loo uus hinnapakkumine" })
    .click();
  assert.equal(await page.getByRole("button", { name: "Dokumentide seaded" }).count(), 0);
  await page.getByRole("button", { name: "Eelvaade", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Kontrollige kuupäevi" }).waitFor();
  assert.equal(saves, 0);
  await page.getByRole("button", { name: "Salvesta mustand", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Mustand salvestatud." }).waitFor();
  assert.equal(doc.number, null);
  assert.equal(doc.data.items[0].unitPrice, "");
  await page.getByLabel("Projekti kategooria", { exact: true }).selectOption("koolitus");
  assert.equal(await page.locator('[name="format"][value="detailed"]').isChecked(), true);
  assert.equal(await page.getByLabel("Kirjeldus", { exact: true }).inputValue(), "Koolituse ettevalmistus ja läbiviimine");
  assert.equal(await page.getByLabel("Maksetingimused", { exact: true }).inputValue(), "Arve alusel 14 päeva jooksul.");
  assert.equal(await page.locator('[name="phone"]').isVisible(), false);
  await page.getByLabel("Kuva kõik lisaväljad", { exact: true }).check();
  await page.getByLabel("Telefon", { exact: true }).fill("+372 5555 0101");
  await page.getByLabel("Kuva kõik lisaväljad", { exact: true }).uncheck();
  assert.equal(await page.locator('[name="phone"]').isVisible(), true);
  await page.getByLabel("Tellija nimi", { exact: true }).fill("Testklient");
  await page.getByLabel("Aadress", { exact: true }).fill("Testi 1, Tallinn");
  await page.getByLabel("Viide", { exact: true }).fill("Kokkulepe 2026-10");
  await page.getByLabel("Kirjeldus", { exact: true }).fill("Testteenus");
  await page.getByLabel("Ühiku hind (€)", { exact: true }).fill("123,45");
  await page.getByLabel("Lisa tegevusplaan ja täiendav info", { exact: true }).check();
  await page.locator("summary", { hasText: "Projekti ülevaade" }).click();
  await page.getByLabel("Eesmärgid", { exact: true }).fill("Pikk tekst");
  await page.locator("summary", { hasText: "Meeskond ja eksperdid" }).click();
  await page.getByRole("button", { name: "Lisa ekspert", exact: true }).click();
  await page.locator('[name="expert-name"]').fill("Mari Test");
  await page.locator('[name="expert-role"]').fill("Koolitaja");
  await page.getByLabel("Paiguta täiendav info eraldi lehele", { exact: true }).check();
  await page.getByRole("button", { name: "Eelvaade", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Lühendage täiendavat infot" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Väljasta dokument", exact: true }).count(), 0);
  await page.getByLabel("Eesmärgid", { exact: true }).fill("Õppida üritust kavandama.");
  await page.locator('[name="format"][value="simple"]').check();
  assert.equal(await page.locator('[name="expert-name"]').isVisible(), false);
  await page.getByRole("button", { name: "Eelvaade", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Lehekülgi: 1" }).waitFor();
  assert.equal(saves, 1);
  await page.locator('[name="format"][value="detailed"]').check();
  assert.equal(await page.locator('[name="expert-name"]').inputValue(), "Mari Test");
  assert.equal(await page.getByLabel("Paiguta täiendav info eraldi lehele", { exact: true }).isChecked(), true);
  assert.equal(await page.getByRole("button", { name: "Väljasta dokument", exact: true }).count(), 0);
  await page
    .getByRole("button", { name: "Salvesta mustand", exact: true })
    .click();
  await page.getByRole("status").filter({ hasText: "Mustand salvestatud." }).waitFor();
  assert.equal(doc.data.experts[0].name, "Mari Test");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    true,
  );
  await page.screenshot({
    path: resolve(output, "financial-mobile.png"),
    fullPage: true,
  });
  await page.reload();
  await page.locator('.staff-action-card[data-view="financial"][data-type="quotation"]').click();
  await page
    .getByRole("button", { name: "Ava mustand", exact: true })
    .click();
  assert.equal(
    await page.getByLabel("Tellija nimi", { exact: true }).inputValue(),
    "Testklient",
  );
  assert.equal(await page.getByLabel("Viide", { exact: true }).inputValue(), "Kokkulepe 2026-10");
  await page.getByRole("button", { name: "Eelvaade", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Lehekülgi: 2" }).waitFor();
  assert.match(await page.getByRole("link", { name: "Ava PDF-eelvaade" }).getAttribute("href"), /^blob:/);
  for (const [extension, label] of [["pdf", "Laadi alla PDF"], ["docx", "Laadi alla Word"]]) {
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: label, exact: true }).click();
    assert.equal((await downloaded).suggestedFilename(), `test.${extension}`);
  }
  assert.deepEqual(downloads, ["pdf", "docx"]);
  assert.equal(saves, 2);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Väljasta dokument", exact: true }).click();
  await page.getByRole("link", { name: "Laadi alla Word", exact: true }).waitFor();
  await page.getByRole("link", { name: "Laadi alla PDF", exact: true }).waitFor();
  await page.getByRole('status').filter({hasText:'E-posti teenus võttis PDF- ja Wordi failid saatmiseks vastu'}).waitFor();
  await page.getByRole("heading", { name: "Saada e-postiga" }).waitFor();
  assert.equal(sends, 0);
  await page.getByLabel("Saaja e-post").fill("customer@example.test");
  await page
    .getByRole("button", { name: "Saada dokument", exact: true })
    .click();
  assert.equal(sends, 0);
  await page.getByRole("checkbox").check();
  uncertainDelivery = true;
  await page.getByRole("button", { name: "Saada dokument", exact: true }).click();
  await page.getByText("Saatmise tulemus vajab kontrolli.", { exact: true }).waitFor();
  assert.equal(await page.locator('form[data-finance-form="send"]').count(), 0);
  assert.equal(sends, 1);
  // Independent successful-delivery fixture; no real retry or provider is involved.
  uncertainDelivery = false;
  doc.status = "READY";
  await page.reload();
  await page.locator('.staff-action-card[data-view="financial"][data-type="quotation"]').click();
  await page.getByRole("button", { name: "TEST-HP-000001", exact: true }).click();
  await page.getByLabel("Saaja e-post").fill("customer@example.test");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Saada dokument", exact: true })
    .click();
  await page
    .getByText("Testklient · 123,45", { exact: false })
    .first()
    .waitFor();
  await page.waitForFunction(
    () => !document.querySelector('form[data-finance-form="send"]'),
  );
  assert.equal(sends, 2);
  actor.role = "admin";
  await page.reload();
  await page.locator('.staff-action-card[data-view="financial"][data-type="quotation"]').click();
  await page.getByRole("button", { name: "Dokumentide seaded", exact: true }).click();
  await page.getByRole("button", { name: "Lisa kategooria", exact: true }).click();
  const categoryEditor = page.locator("[data-category-id]").last();
  await categoryEditor.getByLabel("Kategooria nimi").fill("Veebiarendus");
  const profile = categoryEditor.locator('[data-profile="quotation"]');
  await profile.getByLabel("Kohanda selle dokumendi vaikeseadeid").check();
  await profile.getByLabel("Teenuse vaikekirjeldus").fill("Projekti veebilehe loomine");
  await page.getByLabel("Viitenumbri reegel").selectOption("configured-project");
  await page.getByLabel("Projektita arve projektikood").fill("09");
  await page.getByRole("button", { name: "Salvesta seaded", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Seaded salvestatud." }).waitFor();
  assert.equal(settingsVersion, 1);
  assert.equal(referencePolicy.projectCode, "09");
  assert.equal(categories.at(-1).quotation.description, "Projekti veebilehe loomine");
  await page.getByRole("button", { name: "← Dokumentide loend", exact: true }).click();
  await page.locator('[data-finance="new-quotation"]').click();
  await page.getByLabel("Projekti kategooria").selectOption({ label: "Veebiarendus" });
  assert.equal(await page.getByLabel("Kirjeldus", { exact: true }).inputValue(), "Projekti veebilehe loomine");
  financeAccess = false;
  await page.reload();
  assert.equal(
    await page.locator('.staff-action-card[data-view="financial"]').count(),
    0,
  );
  assert.equal(
    await page.locator('.staff-action-card[data-view="resignation"]').count(),
    1,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: desktop and mobile financial forms, category settings, draft persistence, measured preview, both downloads, confirmation, customer delivery and access.",
  );
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
