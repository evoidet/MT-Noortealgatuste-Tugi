import { readFile } from "node:fs/promises";
import vm from "node:vm";

// The public site's event/project registry (site-content.js) is the single
// source of truth. The staff app evaluates it instead of keeping a copy.
/** @type {{ SITE_CONTENT?: { events: Array<any>, projects: Array<any> } }} */
const sandboxWindow = {};
vm.runInNewContext(await readFile(new URL("../../site-content.js", import.meta.url), "utf8"),
  { window: sandboxWindow, Date, URL, Promise }, { timeout: 1000 });

const content = sandboxWindow.SITE_CONTENT || { events: [], projects: [] };

export const siteEvents = Object.freeze(content.events.map((event) => Object.freeze({
  id: String(event.id),
  titleKey: String(event.titleKey || ""),
  projectCode: String(event.projectCode || ""),
  status: String(event.status || ""),
  albumUrl: String(event.albumUrl || "")
})));

export const siteProjects = Object.freeze(content.projects.map((project) => Object.freeze({
  code: String(project.code || ""),
  slug: String(project.slug || ""),
  titleKey: String(project.titleKey || ""),
  status: String(project.status || ""),
  years: Object.freeze((Array.isArray(project.years) ? project.years : []).map(Number).filter(Number.isInteger))
})));

export const knownEventIds = new Set(siteEvents.map((event) => event.id));
export const knownProjectCodes = new Set(siteProjects.map((project) => project.code).filter(Boolean));
