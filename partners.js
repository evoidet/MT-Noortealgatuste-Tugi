/* =========================================================
   PARTNERS.JS — "PARTNERID JA TOETAJAD" COMPONENT

   Partners are managed in the staff panel (/admin → Partnerid) and
   published to /published-partners.json. Any element with
     data-partners-target="news:<article-id>" | "event:<event-id>" | "project:<code>"
   receives the partner section for that content. The element stays
   hidden when no partners are associated, so no empty section appears.

   Logos are never cropped, stretched or recoloured: they are shown with
   object-fit: contain inside a padded box (see content-components.css).
   ========================================================= */

(function (windowObject) {
  "use strict";

  const CATEGORY_ORDER = ["funder", "sponsor", "cooperation", "supporter"];
  let cataloguePromise = null;
  let headingCounter = 0;

  const t = function (key, variables) {
    return windowObject.I18N?.t?.(key, variables) || "";
  };

  const escapeHtml = function (value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  };

  const safeUrl = function (value, { allowRelative = false } = {}) {
    const text = String(value || "").trim();
    if (allowRelative && /^\/(?!\/)[^\s]*$/.test(text)) return text;
    try {
      const url = new URL(text);
      return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
    } catch {
      return "";
    }
  };

  const loadCatalogue = function () {
    if (!cataloguePromise) {
      cataloguePromise = (async function () {
        try {
          const response = await windowObject.fetch("/published-partners.json", { credentials: "omit" });
          if (!response.ok) return null;
          const payload = await response.json();
          return payload && typeof payload === "object" && payload.partners && payload.targets ? payload : null;
        } catch {
          return null;
        }
      })();
    }
    return cataloguePromise;
  };

  const partnersFor = function (catalogue, target) {
    const links = Array.isArray(catalogue?.targets?.[target]) ? catalogue.targets[target] : [];
    return links
      .map(function (link) {
        const partner = catalogue.partners[link.partnerId];
        if (!partner || partner.status !== "active" || !partner.name) return null;
        return { ...partner, size: link.size || partner.size || "standard", order: Number(link.order) || 0 };
      })
      .filter(Boolean)
      .sort(function (a, b) {
        if (a.size !== b.size) return a.size === "featured" ? -1 : 1;
        if (a.order !== b.order) return a.order - b.order;
        const categoryDelta = CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category);
        if (categoryDelta) return categoryDelta;
        return (Number(a.priority) || 0) - (Number(b.priority) || 0);
      });
  };

  const cardHtml = function (partner) {
    const name = String(partner.name);
    const url = safeUrl(partner.url);
    const logo = partner.logo && safeUrl(partner.logo.src, { allowRelative: true });
    const width = Number(partner.logo?.width);
    const height = Number(partner.logo?.height);
    const dimensions = width > 0 && height > 0
      ? ` width="${Math.round(width)}" height="${Math.round(height)}"`
      : "";
    const background = partner.logo?.background === "dark" ? "dark" : "light";
    const category = t(`partners.category.${partner.category}`);
    const inner = `
      <span class="partner-card-logo">
        ${logo
          ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(partner.logo.alt || t("partners.logoAlt", { name: name }) || name)}"${dimensions} loading="lazy" decoding="async">`
          : `<span class="partner-card-name">${escapeHtml(name)}</span>`}
      </span>
      ${category ? `<span class="partner-card-category">${escapeHtml(category)}</span>` : ""}
      ${partner.acknowledgement ? `<span class="partner-card-acknowledgement">${escapeHtml(partner.acknowledgement)}</span>` : ""}
    `;
    const classes = `partner-card partner-card--${partner.size === "featured" ? "featured" : "standard"}`;
    return url
      ? `<a class="${classes}" data-background="${background}" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(t("partners.openWebsite", { name: name }) || name)}">${inner}</a>`
      : `<div class="${classes}" data-background="${background}">${inner}</div>`;
  };

  const sectionHtml = function (partners) {
    const featured = partners.filter(function (partner) { return partner.size === "featured"; });
    const standard = partners.filter(function (partner) { return partner.size !== "featured"; });
    headingCounter += 1;
    const headingId = `partners-title-${headingCounter}`;
    return `
      <section class="partners-section" aria-labelledby="${headingId}">
        <span class="partners-section-label">${escapeHtml(t("partners.label"))}</span>
        <h2 id="${headingId}">${escapeHtml(t("partners.title") || "Partnerid ja toetajad")}</h2>
        ${featured.length ? `<div class="partners-grid partners-grid--featured">${featured.map(cardHtml).join("")}</div>` : ""}
        ${standard.length ? `<div class="partners-grid partners-grid--standard">${standard.map(cardHtml).join("")}</div>` : ""}
      </section>
    `;
  };

  const renderInto = async function (element) {
    const target = element.getAttribute("data-partners-target") || "";
    if (!/^(news|event|project):[A-Za-z0-9-]+$/.test(target)) {
      element.hidden = true;
      return;
    }
    const catalogue = await loadCatalogue();
    const partners = partnersFor(catalogue, target);
    if (!partners.length) {
      element.hidden = true;
      element.innerHTML = "";
      return;
    }
    element.innerHTML = sectionHtml(partners);
    element.hidden = false;
    element.querySelectorAll("img").forEach(function (image) {
      // A broken logo falls back to the organisation name, never an empty box.
      image.addEventListener("error", function () {
        const name = document.createElement("span");
        name.className = "partner-card-name";
        name.textContent = image.alt;
        image.replaceWith(name);
      }, { once: true });
    });
  };

  const renderAll = function (root) {
    const scope = root || windowObject.document;
    if (!scope?.querySelectorAll || typeof windowObject.fetch !== "function") return Promise.resolve();
    return Promise.all([...scope.querySelectorAll("[data-partners-target]")].map(renderInto));
  };

  windowObject.SitePartners = Object.freeze({
    renderAll: renderAll,
    partnersFor: partnersFor,
    sectionHtml: sectionHtml
  });

  if (windowObject.document) {
    const run = function () { renderAll(windowObject.document); };
    if (windowObject.document.readyState === "loading") {
      windowObject.document.addEventListener("DOMContentLoaded", run, { once: true });
    } else {
      run();
    }
  }
})(window);
