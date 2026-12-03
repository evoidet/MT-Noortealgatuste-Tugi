import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { toRepositoryNewsItem } from "./news-publishing.js";

// Use the actual legacy catalogue rather than a second, drifting slug list.
/** @typedef {{ id: string, date?: string, published?: boolean, eventId?: string }} LegacyNewsItem */
/** @type {{ NEWS_ITEMS?: Array<LegacyNewsItem>, NEWS_CATALOGUE?: Array<LegacyNewsItem> }} */
const window = {};
vm.runInNewContext(await readFile(new URL("../../news-data.js", import.meta.url), "utf8"),
  { window }, { timeout: 1000 });
export const legacyNewsSlugs = new Set((window.NEWS_CATALOGUE || window.NEWS_ITEMS).map((item) => item.id));
/** Repository articles as defined in news-data.js (before admin overrides). */
export const legacyNewsItems = Object.freeze((window.NEWS_CATALOGUE || window.NEWS_ITEMS || []).map((item) => Object.freeze({
  id: String(item.id),
  date: String(item.date || ""),
  published: item.published === true,
  eventId: String(item.eventId || "")
})));

export async function publishedArticlesForReconciliation(database, publicSiteOrigin) {
  const submissions = await database.listNewsForReconciliation();
  return Promise.all(submissions.map(async (submission) =>
    toRepositoryNewsItem(submission, await database.listAttachments(submission.id), publicSiteOrigin)));
}

export function assertPublishedArticlesPreserved(articles, catalogue) {
  if (!Array.isArray(catalogue)) throw new Error("The repository news catalogue must be an array.");
  const ids = new Set(catalogue.map((item) => item.submissionId));
  if (articles.some((article) => !ids.has(article.submissionId))) {
    throw new Error("Published news is missing from the repository catalogue. Run news:reconcile -- --apply, then deploy the resulting main commit.");
  }
}
