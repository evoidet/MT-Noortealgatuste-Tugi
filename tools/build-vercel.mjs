import { optimizeImages } from "./optimize-images.mjs";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const toolsDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(toolsDirectory, "..");
const outputDirectory = resolve(projectRoot, "dist");
const expectedOutputDirectory = resolve(projectRoot, "dist");
// Publish only reviewed public entry points, never arbitrary root-level files.
const publicFiles = new Set([
  "index.html", "uudised.html", "vorgustik.html", "laager.html", "street.html",
  "tunnustusgala.html", "privaatsuspoliitika.html", "dokumendid.html",
  "style.css", "seasonal-effects.css", "home.css", "news.css", "vorgustik.css", "camp.css", "street.css",
  "gala.css", "privacy.css", "documents.css", "translations.js", "i18n.js",
  "script.js", "seasonal-effects.js", "site-config.js", "sender-init.js", "news-data.js", "published-news.json", "news-home.js",
  "responsive-images.js", "news.js", "news-photo-lightbox.js", "favicon.ico", "favicon.png",
  "apple-touch-icon.png", "robots.txt", "sitemap.xml",
  "site-content.js", "partners.js", "published-partners.json", "content-components.css"
]);

async function runNodeScript(relativePath, args = []) {
  const scriptPath = resolve(projectRoot, relativePath);
  await new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: projectRoot,
      env: process.env,
      stdio: "inherit"
    });
    child.once("error", rejectRun);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolveRun();
        return;
      }
      rejectRun(new Error(
        `${relativePath} failed${signal ? ` with signal ${signal}` : ` with exit code ${code}`}.`
      ));
    });
  });
}

if (process.env.VERCEL_ENV === "production") {
  await runNodeScript("staff-app/scripts/db-migrate.mjs");
  await runNodeScript("staff-app/scripts/db-check.mjs");
  const newsReconciliationEnabled =
    process.env.NEWS_RECONCILIATION_CHECK?.trim().toLowerCase() !== "false";
  if (newsReconciliationEnabled) {
    await runNodeScript("staff-app/scripts/reconcile-news.mjs", ["--check"]);
  } else {
    console.log("Skipped news reconciliation check because NEWS_RECONCILIATION_CHECK=false.");
  }
} else if (process.env.VERCEL_ENV === "preview" &&
    process.env.PREVIEW_DATABASE_ISOLATED?.trim().toLowerCase() === "true" &&
    process.env.PREVIEW_RUN_MIGRATIONS?.trim().toLowerCase() === "true") {
  // Only the owner-confirmed, isolated Preview database is migrated, and only
  // when explicitly requested. Production data is never touched from Preview.
  await runNodeScript("staff-app/scripts/db-migrate.mjs");
  await runNodeScript("staff-app/scripts/db-check.mjs");
}

if (outputDirectory !== expectedOutputDirectory || dirname(outputDirectory) !== projectRoot) {
  throw new Error("Refusing to clean an unexpected build output directory.");
}

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });

for (const entry of await readdir(projectRoot, { withFileTypes: true })) {
  if (!entry.isFile() || !publicFiles.has(entry.name)) continue;
  await cp(resolve(projectRoot, entry.name), resolve(outputDirectory, entry.name));
}

// Photos prepared for draft articles are not deployed until the article is published.
// Content steps run whenever the site has a news catalogue.
const contentTools = existsSync(resolve(projectRoot, "news-data.js"))
  ? {
      ...(await import("./build-content.mjs")),
      ...(await import("../scripts/lib/news-catalog.mjs"))
    }
  : null;
const draftAssetPrefixes = contentTools
  ? contentTools.draftAssetPaths(
      contentTools.loadNewsItems(await readFile(resolve(projectRoot, "news-data.js"), "utf8"), {
        overrides: await contentTools.loadSiteContentOverrides(projectRoot)
      })
    )
  : [];

// Team JPGs are rebuild sources, never public downloads. Only their WebP variants ship.
await cp(resolve(projectRoot, "assets"), resolve(outputDirectory, "assets"), {
  recursive: true,
  filter: (source) => {
    const relative = source.slice(resolve(projectRoot, "assets").length).replaceAll("\\", "/");
    return !relative.includes("Zone.Identifier") &&
      !draftAssetPrefixes.some((prefix) => relative === prefix || relative.startsWith(`${prefix}/`)) &&
      !/^\/team\/[^/]+\.jpg$/i.test(relative) &&
      relative !== "/team/optimized/report.json";
  },
});
await cp(resolve(projectRoot, "staff-app/public"), resolve(outputDirectory, "admin"), { recursive: true });

// Draft text removal, folder galleries, article pages and sitemap. Runs before
// image optimisation so the generated article pages get responsive images too.
if (contentTools) {
  const content = await contentTools.buildContent(projectRoot, outputDirectory);
  console.log(`Content: ${content.articles} public articles, ${content.galleries} galleries, drafts excluded: ${content.draftIds.join(", ") || "none"}.`);
}

await optimizeImages(projectRoot, outputDirectory, publicFiles);

console.log("Prepared the public site and staff admin assets in dist/.");
