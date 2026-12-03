// Optional browser check: run with Playwright available (or via NODE_PATH).
// Serves only public assets and uses synthetic API responses; no providers.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const root = new URL("../../", import.meta.url);
const files = new Map([
  ["/admin/", "staff-app/public/index.html"],
  ...["app.js", "api.js", "styles.css", "previews.js", "document-values.js", "staff-translations.js", "news-local-image.js"].map((name) => [`/admin/${name}`, `staff-app/public/${name}`]),
  ["/", "index.html"],
  ...["uudised.html", "style.css", "news.css", "home.css", "translations.js", "i18n.js", "assets/logo.png", "assets/logo-header.png",
    "news-data.js", "news.js", "news-home.js", "news-photo-lightbox.js", "script.js", "site-config.js", "sender-init.js"].map((name) => [`/${name}`, name])
]);
const server = createServer(async (req, res) => {
  const file = files.get(new URL(req.url, "http://localhost").pathname);
  if (!file) { res.writeHead(404).end(); return; }
  const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".png") ? "image/png" : "text/html";
  res.writeHead(200, { "Content-Type": type });
  res.end(await readFile(new URL(file, root)));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
const failures = [];
try {
  for (const width of [320, 390, 768, 1280]) {
    for (const language of ["et", "ru", "en"]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.on("pageerror", (error) => failures.push(error.message));
      let item;
      let failSubmit = true;
      const png = await readFile(new URL("assets/logo.png", root));
      const user = { id: "writer", name: "Synthetic Writer", email: "writer@noortetugi.ee", role: "member" };
      const permissions = ["news:create", "news:read:own", "news:update:own", "news:submit:own", "expense:create"];
      await page.route("**/api/staff/**", async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        let result = {};
        let status = 200;
        if (path.endsWith("/download")) {
          await route.fulfill({ contentType: "image/png", body: png }); return;
        }
        if (path.endsWith("/session")) result = { authenticated: true, user, permissions, csrfToken: "synthetic", aiAvailable: true };
        else if (path.endsWith("/ai/improve")) result = { suggestion: "Parandatud kokkuvõte." };
        else if (path.endsWith("/upload-intent")) result = { upload: { attachmentId: "synthetic-image", uploadUrl: `${origin}/api/staff/synthetic-upload`, method: "PUT" } };
        else if (path.endsWith("/synthetic-upload")) result = {};
        else if (path.endsWith("/complete")) {
          item.attachments = [{ id: "synthetic-image", submissionId: item.id, kind: "primary", storageStatus: "ready", originalName: "synthetic.png", mimeType: "image/png", size: png.length }];
          result = { attachment: item.attachments[0] };
        }
        else if (path.endsWith("/submit")) {
          if (failSubmit) {
            failSubmit = false; status = 422;
            result = { error: "VALIDATION_ERROR", fields: [{ field: "title", message: "Kontrolli pealkirja. ".repeat(12) }] };
          } else { item.status = "SUBMITTED"; result = { item }; }
        } else if (path === "/api/staff/submissions" && req.method() === "POST") {
          const body = req.postDataJSON();
          item = { id: "00000000-0000-4000-8000-000000000001", type: body.type, data: body.data,
            creatorId: user.id, creatorName: user.name, creatorEmail: user.email, status: "DRAFT", attachments: [], reviews: [] };
          result = { item }; status = 201;
        } else if (req.method() === "PATCH") { item.data = req.postDataJSON().data; result = { item }; }
        else if (path === "/api/staff/submissions") result = { items: item ? [item] : [] };
        else result = { item };
        await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(result) });
      });
      await page.goto(`${origin}/admin/`);
      await page.locator("#authenticatedShell").waitFor({ state: "visible" });
      await page.evaluate((lang) => window.I18N.setLanguage(lang), language);
      const nav = page.locator('[data-feature="news"]:visible');
      assert.equal(await nav.innerText(), `✦\n${{ et: "Uudised", ru: "Новости", en: "News" }[language]}`);
      await nav.click();
      await page.locator('[data-action="start-form"][data-type="news"]').click();
      // Incomplete news drafts must save without publication validation.
      await page.locator('[data-action="save-draft"]').click();
      await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
      assert.equal(item.status, "DRAFT");
      const title = "Pikk uudis ".repeat(16).trim();
      await page.locator("#newsTitle").fill(title);
      await page.locator("#newsSlug").fill("synthetic-news");
      await page.locator("#newsDate").fill("2026-09-05");
      await page.locator("#newsSummary").fill("Uudise kokkuvõte. ".repeat(20));
      await page.locator("#newsContent").fill("Pikk lõik ".repeat(200));
      await page.locator("#newsAuthor").fill("Synthetic Writer");
      const registrationUrl = "https://example.org/register";
      await page.locator('[data-action="add-line"][data-type="news-link"]').click();
      await page.locator('[id^="newsLinkLabel"]').fill("Registreeru");
      await page.locator('[id^="newsLinkUrl"]').fill(registrationUrl);
      await page.locator("#newsMainImage").setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: png });
      await page.locator('[data-action="open-ai"][data-target="newsSummary"]').click();
      await page.locator("#aiGenerateButton").click();
      await page.locator("#aiUseButton:enabled").waitFor();
      assert.notEqual(await page.locator("#newsSummary").inputValue(), "Parandatud kokkuvõte.");
      await page.locator("#aiUseButton").click();
      assert.equal(await page.locator("#newsSummary").inputValue(), "Parandatud kokkuvõte.");
      if (language === "et") {
        for (const id of ["newsSummary", "newsSlug", "newsDate", "newsAuthor"]) {
          await page.locator(`#${id}`).fill("");
          assert.equal(await page.locator(`#${id}`).getAttribute("required"), null);
        }
      }
      await page.locator('[data-action="save-draft"]').click();
      await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
      await nav.click();
      await page.locator('[data-action="open-submission"]').click();
      await page.locator('[data-action="edit-submission"]').click();
      assert.equal(await page.locator("#newsTitle").inputValue(), title);
      assert.equal(await page.locator('[id^="newsLinkUrl"]').inputValue(), registrationUrl);
      assert.equal(item.attachments.length, 1);
      await checkLayout(page, width, `${language} editor`);
      await page.locator('#submissionForm button[type="submit"]').click();
      await page.locator(".staff-preview-view").waitFor();
      assert.equal(await page.locator(`a.news-article-link[href="${registrationUrl}"]`).innerText(), "Registreeru\n↗");
      await checkLayout(page, width, `${language} preview`);
      await page.locator('[data-action="submit-preview"]').click();
      await page.locator(".staff-validation-summary").waitFor();
      await checkLayout(page, width, `${language} validation`);
      await page.locator('[data-action="submit-preview"]').click();
      await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
      assert.equal(item.status, "SUBMITTED");
      await page.locator("#userMenuButton").click();
      await checkLayout(page, width, `${language} account`);
      // Admin navigation is the densest mobile case.
      user.role = "admin";
      permissions.push("news:review", "expense:review", "audit:read");
      await page.reload();
      await page.locator("#authenticatedShell").waitFor({ state: "visible" });
      await checkLayout(page, width, `${language} admin navigation`);
      if (process.env.BROWSER_SCREENSHOT_DIR && width === 390 && language === "et") {
        await page.screenshot({ path: `${process.env.BROWSER_SCREENSHOT_DIR}/news-navigation.png`, fullPage: true });
        await page.locator('[data-feature="news"]:visible').click();
        await page.locator('[data-action="open-submission"]').click();
        await page.screenshot({ path: `${process.env.BROWSER_SCREENSHOT_DIR}/news-preview.png`, fullPage: true });
      }
      console.log(`PASS ${width}px ${language}: draft/save/reopen/preview/error/submit/account/admin navigation`);
      await page.close();
    }
  }
  for (const width of [320, 390, 768, 1440]) for (const language of ["et", "ru", "en"]) for (const type of ["expense", "invoice"]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (error) => failures.push(error.message));
    let item, authenticated = false;
    const user = { id: "fixture", name: "Synthetic Finance", email: "fixture@example.test", role: "member" };
    await page.route("**/*", async (route) => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (!req.url().startsWith(origin)) return route.abort();
      if (!path.startsWith("/api/staff/")) return route.continue();
      let result = {};
      if (path.endsWith("/session")) result = { authenticated, user, csrfToken: "synthetic",
        permissions: ["expense:create", "invoice:create", ...["expense", "invoice"].flatMap((t) => ["read", "update", "submit"].map((a) => `${t}:${a}:own`))],
        reimbursementRecipients: [{ email: user.email, name: user.name }],
        // The real /session sends the active Kuluaruanne project list.
        expensePolicy: { rules: { requireReceiptPerRow: true, requirePaymentProof: true },
          projects: [{ code: "G01", name: "Noorte Tunnustusgala", label: "G01 – Noorte Tunnustusgala" }] } };
      else if (path.endsWith("/logout")) authenticated = false;
      else if (path.endsWith("/submit")) { item.status = type === "invoice" ? "APPROVED" : "SUBMITTED"; result = { item }; }
      else if (path.endsWith("/submissions") && req.method() === "POST") {
        item = { id: "synthetic-finance", type, data: req.postDataJSON().data, creatorId: user.id,
          creatorName: user.name, creatorEmail: user.email, status: "DRAFT", attachments: [], reviews: [] }; result = { item };
      } else if (req.method() === "PATCH") { item.data = req.postDataJSON().data; result = { item }; }
      else if (path.endsWith("/submissions")) result = { items: item ? [item] : [] };
      else result = { item };
      return route.fulfill({ json: result });
    });
    await page.goto(`${origin}/admin/`);
    await page.locator("#loginView").waitFor({ state: "visible" });
    await checkLayout(page, width, "login");
    authenticated = true;
    await page.reload();
    await page.locator("#authenticatedShell").waitFor({ state: "visible" });
    await page.evaluate((lang) => window.I18N.setLanguage(lang), language);
    // New invoices live in the financial module; the legacy invoice form is
    // reached through its archive card on the home view.
    if (type === "invoice") await page.locator('[data-action="navigate"][data-view="mine"][data-type="invoice"]').click();
    await page.locator(`[data-action="start-form"][data-type="${type}"]`).click();
    // Required selects (project, reimbursement recipient) take their first real option.
    for (const select of await page.locator("#submissionForm select[required]").all()) {
      const value = await select.evaluate((el) => [...el.options].find((option) => option.value)?.value);
      assert.ok(value, "required select offers a choice");
      await select.selectOption(value);
    }
    // Typed fields get values of their type (email, IBAN) so the form's own
    // validation accepts the draft; free text stays long to exercise layout.
    for (const field of await page.locator("#submissionForm input[required], #submissionForm textarea[required]").all()) {
      const inputType = await field.getAttribute("type");
      const id = await field.getAttribute("id");
      await field.fill(inputType === "date" ? "2026-09-09" : inputType === "number" ? "12.35"
        : inputType === "email" ? "fixture@example.test"
        : /Iban$/.test(id || "") ? "EE382200221020145685"
        : "Synthetic long text ".repeat(5));
    }
    await checkLayout(page, width, `${type} editor ${language}`);
    await page.locator('[data-action="save-draft"]').click();
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
    assert.ok(item, `${type} saved`);
    item.status = "NEEDS_CHANGES";
    if (type === "expense") item.attachments = [{ id: "synthetic-receipt", kind: "primary", storageStatus: "ready", originalName: "receipt.pdf", mimeType: "application/pdf", size: 100 }];
    item.reviews = [{ decision: "needs_changes", comment: "Synthetic correction requested" }];
    await page.locator('#brandHomeButton').click();
    await page.locator('[data-action="open-submission"]').first().click();
    await page.locator('[data-action="edit-submission"]').click();
    // Kuluaruanne selects the project by code; the invoice keeps free text.
    assert.equal(await page.locator(`#${type}Project`).inputValue(), type === "expense" ? item.data.projectCode : item.data.project);
    await page.locator('#submissionForm button[type="submit"]').click();
    await page.locator(".staff-preview-view").waitFor();
    await checkLayout(page, width, `${type} preview ${language}`);
    await page.locator('[data-action="submit-preview"]').click();
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
    assert.equal(item.status, type === "invoice" ? "APPROVED" : "SUBMITTED");
    await page.locator("#userMenuButton").click();
    await page.locator("#logoutButton").click();
    await page.locator("#loginView").waitFor({ state: "visible" });
    console.log(`PASS finance ${width}px ${language} ${type}: login/save/correction/reopen/preview/submit/logout`);
    await page.close();
  }
  for (const width of [390, 1280]) {
  for (const language of ["et", "ru", "en"]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (error) => failures.push(error.message));
    const title = { et: "Avaldatud uudis", ru: "Опубликованная новость", en: "Published news" }[language];
    await page.route("**/published-news.json", async (route) => {
      await route.fulfill({ json: [
        { submissionId: "11111111-1111-4111-8111-111111111111", id: "published-browser", sourceLanguage: language,
          published: true, category: "events", title, excerpt: "Public summary",
          content: ["Public article body", "<img src=x onerror=alert(1)>"], date: "2026-09-05",
          featured: true, image: "/assets/logo.png", registrationUrl: "https://example.org/register",
          translations: { [language]: { title, excerpt: "Public summary", content: ["Public article body", "<img src=x onerror=alert(1)>"] } } },
        { submissionId: "22222222-2222-4222-8222-222222222222", id: "legacy-browser", sourceLanguage: language,
          published: true, category: "events", title: "Legacy article", excerpt: "", content: ["Legacy body"],
          date: "2026-09-04", translations: { [language]: { title: "Legacy article", content: ["Legacy body"] } } }
      ] });
    });
    await page.goto(`${origin}/?lang=${language}`);
    await page.locator('#homeNewsList a[href*="published-browser"]').first().waitFor();
    assert.ok((await page.locator("#homeNewsList").innerText()).includes(title));
    await page.goto(`${origin}/uudised.html?lang=${language}&id=published-browser`);
    await page.locator("#newsArticleContent h1").waitFor();
    assert.equal(await page.locator("#newsArticleContent h1").innerText(), title);
    assert.ok((await page.locator("#newsArticleContent").innerText()).includes("Public article body"));
    assert.equal(await page.locator("#newsArticleContent img[onerror]").count(), 0);
    assert.equal(await page.locator('a.news-article-link[href="https://example.org/register"]').innerText(), {
      et: "Registreeru\n↗",
      ru: "Зарегистрироваться\n↗",
      en: "Register\n↗"
    }[language]);
    await checkLayout(page, width, `${language} public article`);
    await page.goto(`${origin}/uudised.html?lang=${language}&id=legacy-browser`);
    await page.locator("#newsArticleContent h1").waitFor();
    assert.equal(await page.locator("#newsArticleContent .news-article-link").count(), 0);
    await checkLayout(page, width, `${language} legacy public article`);
    console.log(`PASS public ${width}px ${language}: linked and legacy article rendering`);
    await page.close();
  }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

async function checkLayout(page, width, label) {
  const result = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    overflowing: [...document.querySelectorAll("input, textarea, .staff-bottom-nav-button, .staff-preview-canvas, .staff-news-preview, .staff-news-preview h1, .staff-news-preview p, #userMenu")]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 1 || el.getBoundingClientRect().left < -1)
      .map((el) => el.id || el.className),
    smallButtons: [...document.querySelectorAll(".staff-bottom-nav-button")]
      .filter((el) => el.getClientRects().length)
      .filter((el) => el.getBoundingClientRect().width < 44 || el.getBoundingClientRect().height < 44).length
  }));
  assert.ok(result.scrollWidth <= width, `${width} ${label}: page overflow ${JSON.stringify(result)}`);
  assert.deepEqual(result.overflowing, [], `${width} ${label}`);
  assert.equal(result.smallButtons, 0, `${width} ${label}: tap targets`);
}
