// Content management (functional update 1.0): partners and the media library.
// Loaded lazily from app.js. Every request is authorised again on the server
// (content:manage); this module only shapes the interface.
import { request, ApiError } from "./api.js";

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const call = (path = "", options = {}) => request(`/content${path}`, options);

const CATEGORY_NAMES = { funder: "Rahastaja", sponsor: "Sponsor", cooperation: "Koostööpartner", supporter: "Toetaja" };
const FOLDER_NAMES = {
  news: "Uudised", events: "Sündmused", projects: "Projektid", "tunnustusgala-2025": "Tunnustusgala 2025",
  "tunnustusgala-2026": "Tunnustusgala 2026", "partner-logos": "Partnerite logod", team: "Meeskond", "brand-assets": "Brändi materjalid"
};
const TARGET_TYPES = { news: "Uudis", event: "Sündmus", project: "Projekt" };
// Vercel functions accept request bodies up to ~4.5 MB. Larger photos are
// downscaled in the browser before upload; logos are normally far smaller.
const UPLOAD_LIMIT_BYTES = 3.5 * 1024 * 1024;
const LOGO_REQUIREMENTS = "Eelistatud SVG-st eksporditud PNG või WebP läbipaistva taustaga, vähemalt 600 px lai. " +
  "Logo kuvatakse moonutamata (proportsioonid säilivad).";

const view = { root: null, name: "partners", targets: null, media: [], partners: [], publication: null,
  filters: { folder: "", q: "" }, editing: null, busy: false };

function errorMessage(error) {
  if (error instanceof ApiError) {
    const payload = error.payload || {};
    const issues = Array.isArray(payload.issues) ? payload.issues.map((issue) => issue.message).filter(Boolean) : [];
    if (issues.length) return issues.join(" ");
    if (typeof payload.message === "string") return payload.message;
    if (error.status === 403) return "Sul puudub sisuhalduse õigus.";
    if (error.status === 409) return "Andmeid muudeti vahepeal. Laadi leht uuesti ja proovi uuesti.";
    if (error.status === 413) return "Fail on liiga suur.";
  }
  return "Toiming ebaõnnestus. Proovi uuesti.";
}

function notice(message, tone = "info") {
  const target = view.root?.querySelector("[data-content-notice]");
  if (!target) return;
  target.textContent = message;
  target.dataset.tone = tone;
  target.hidden = !message;
  target.setAttribute("role", tone === "error" ? "alert" : "status");
}

async function guarded(work, success = "") {
  if (view.busy) return;
  view.busy = true;
  view.root?.setAttribute("aria-busy", "true");
  try {
    await work();
    if (success) notice(success, "success");
  } catch (error) {
    notice(errorMessage(error), "error");
  } finally {
    view.busy = false;
    view.root?.removeAttribute("aria-busy");
  }
}

function thumb(media, width = 320) {
  return media ? `/api/staff/public/media/${encodeURIComponent(media.id)}?w=${width}` : "";
}

function shell(title, intro, body, actions = "") {
  return `
    <section class="content-admin" aria-labelledby="contentTitle">
      <header class="staff-view-header content-admin-heading">
        <div class="staff-view-heading">
          <span class="staff-eyebrow">Sisuhaldus</span>
          <h1 id="contentTitle">${esc(title)}</h1>
          ${intro ? `<p>${esc(intro)}</p>` : ""}
        </div>
        <div class="content-admin-actions">${actions}</div>
      </header>
      <p class="content-notice" data-content-notice hidden></p>
      ${body}
    </section>`;
}

async function loadTargets() {
  if (!view.targets) view.targets = await call("/targets");
  return view.targets;
}

// ---------------------------------------------------------------- partners

async function loadPartners() {
  const [payload, media] = await Promise.all([call("/partners"), call("/media?folder=partner-logos")]);
  view.partners = payload.items || [];
  view.publication = payload.publication || null;
  view.media = media.items || [];
}

function publicationBar() {
  const publication = view.publication || {};
  const pending = publication.pendingChanges;
  const last = publication.lastPublishedAt ? new Date(publication.lastPublishedAt).toLocaleString("et-EE") : "pole veel avaldatud";
  return `
    <div class="content-publication${pending ? " is-pending" : ""}" role="status">
      <div>
        <strong>${pending ? "Avaldamata muudatused" : "Avalik leht on ajakohane"}</strong>
        <small>Viimati avaldatud: ${esc(last)}. Avaldamine salvestab partnerite nimekirja veebilehe repositooriumisse ja käivitab uue versiooni.</small>
      </div>
      <a class="staff-button staff-button--ghost" href="/api/staff/content/partners/preview" target="_blank" rel="noopener">Eelvaade (JSON)</a>
      <button class="staff-button staff-button--primary" type="button" data-content-action="publish-partners"${pending ? "" : " disabled"}>Avalda veebilehel</button>
    </div>`;
}

function partnerCard(partner) {
  const logo = view.media.find((item) => item.id === partner.logoMediaId);
  const links = (partner.links || []).map((link) => `${TARGET_TYPES[link.targetType] || link.targetType}: ${link.targetId}`);
  return `
    <article class="content-card${partner.status === "archived" ? " is-archived" : ""}">
      <div class="content-card-logo content-card-logo--${esc(partner.logoBackground || "light")}">
        ${logo ? `<img src="${esc(thumb(logo))}" alt="${esc(logo.altText || partner.name)}" loading="lazy">` : `<span>${esc(partner.name)}</span>`}
      </div>
      <div class="content-card-body">
        <h2>${esc(partner.name)}</h2>
        <p class="content-card-meta">${esc(CATEGORY_NAMES[partner.category] || partner.category)} · prioriteet ${esc(partner.priority)}
          ${partner.logoSize === "featured" ? " · esiletõstetud" : ""}${partner.status === "archived" ? " · <strong>arhiveeritud</strong>" : ""}</p>
        <p class="content-card-meta">${links.length ? `Seotud: ${esc(links.join(", "))}` : "Ühegi lehega sidumata — avalikult ei kuvata."}</p>
        ${logo ? "" : `<p class="content-card-warning">Logo puudub: kuvatakse ainult nimi.</p>`}
      </div>
      <div class="content-card-actions">
        <button class="staff-button staff-button--ghost" type="button" data-content-action="edit-partner" data-id="${esc(partner.id)}">Muuda</button>
      </div>
    </article>`;
}

function renderPartnerList() {
  const active = view.partners.filter((partner) => partner.status !== "archived");
  const archived = view.partners.filter((partner) => partner.status === "archived");
  view.root.innerHTML = shell("Partnerid ja toetajad",
    "Lisa partner üks kord ja seo ta uudiste, sündmuste või projektidega. Avalikult kuvatakse ainult aktiivsed ja kinnitatud partnerid.",
    `${publicationBar()}
     <div class="content-grid">${active.length ? active.map(partnerCard).join("") :
       `<p class="staff-empty-copy">Partnereid pole veel lisatud. Lisa ainult kinnitatud partnerid.</p>`}</div>
     ${archived.length ? `<details class="content-archive"><summary>Arhiveeritud (${archived.length})</summary>
       <div class="content-grid">${archived.map(partnerCard).join("")}</div></details>` : ""}`,
    `<button class="staff-button staff-button--primary" type="button" data-content-action="new-partner">＋ Lisa partner</button>`);
}

function option(value, label, selected) {
  return `<option value="${esc(value)}"${String(value) === String(selected ?? "") ? " selected" : ""}>${esc(label)}</option>`;
}

function textInput(id, label, value, { type = "text", required = false, hint = "", wide = false, max = "" } = {}) {
  return `
    <label class="staff-field${wide ? " staff-field--wide" : ""}" for="${id}">
      <span class="staff-field-label"><span>${esc(label)}${required ? ' <span aria-hidden="true">*</span>' : ""}</span></span>
      ${type === "textarea"
        ? `<textarea id="${id}" name="${id}" rows="3"${max ? ` maxlength="${max}"` : ""}>${esc(value)}</textarea>`
        : `<input id="${id}" name="${id}" type="${type}" value="${esc(value)}"${required ? " required" : ""}${max ? ` maxlength="${max}"` : ""}>`}
      ${hint ? `<small>${esc(hint)}</small>` : ""}
    </label>`;
}

function selectInput(id, label, options, { hint = "", wide = false } = {}) {
  return `
    <label class="staff-field${wide ? " staff-field--wide" : ""}" for="${id}">
      <span class="staff-field-label"><span>${esc(label)}</span></span>
      <select id="${id}" name="${id}">${options}</select>
      ${hint ? `<small>${esc(hint)}</small>` : ""}
    </label>`;
}

function targetOptions(targets, type, selected) {
  if (type === "news") {
    return targets.news.map((item) => option(item.id, item.title ? `${item.title} (${item.id})` : item.id, selected)).join("");
  }
  if (type === "event") return targets.events.map((item) => option(item.id, `${item.id} — ${item.status}`, selected)).join("");
  return targets.projects.map((item) => option(item.code, `${item.code}${item.title ? ` — ${item.title}` : ""}`, selected)).join("");
}

function linkRow(targets, link = {}) {
  const type = link.targetType || "event";
  return `
    <div class="content-link-row" data-link-row>
      <label><span class="content-visually-hidden">Seose tüüp</span>
        <select data-link-type>${Object.entries(TARGET_TYPES).map(([value, label]) => option(value, label, type)).join("")}</select></label>
      <label><span class="content-visually-hidden">Seotud leht</span>
        <select data-link-target>${targetOptions(targets, type, link.targetId)}</select></label>
      <label><span class="content-visually-hidden">Järjekord</span>
        <input data-link-order type="number" min="0" max="10000" value="${esc(link.displayOrder ?? 100)}" title="Järjekord"></label>
      <label><span class="content-visually-hidden">Logo suurus sellel lehel</span>
        <select data-link-size>${option("", "Partneri vaikesuurus", link.logoSize || "")}${option("standard", "Tavaline", link.logoSize)}${option("featured", "Esiletõstetud", link.logoSize)}</select></label>
      <button class="staff-button staff-button--ghost" type="button" data-content-action="remove-link" aria-label="Eemalda seos">✕</button>
    </div>`;
}

async function renderPartnerForm(partner = null) {
  const targets = await loadTargets();
  view.editing = partner;
  const data = partner || { category: "supporter", priority: 100, logoSize: "standard", logoBackground: "light", status: "active", logoRequirements: LOGO_REQUIREMENTS };
  const logos = view.media;
  const selectedLogo = logos.find((item) => item.id === data.logoMediaId);
  view.root.innerHTML = shell(partner ? `Muuda: ${partner.name}` : "Uus partner",
    "Kasuta ainult kinnitatud partneri andmeid ja logot. Logo laaditakse üles meediakogu kausta „Partnerite logod“.",
    `<form class="content-form" data-content-form="partner" novalidate>
      <section class="staff-form-section">
        <div class="staff-form-grid">
          ${textInput("partnerName", "Organisatsiooni nimi", data.name, { required: true, max: 200, wide: true })}
          ${selectInput("partnerCategory", "Kategooria", Object.entries(CATEGORY_NAMES).map(([value, label]) => option(value, label, data.category)).join(""))}
          ${textInput("partnerUrl", "Veebileht", data.websiteUrl, { type: "url", hint: "Ainult https:// aadress." })}
          ${textInput("partnerPriority", "Prioriteet", data.priority, { type: "number", hint: "Väiksem number kuvatakse eespool." })}
          ${selectInput("partnerSize", "Logo suurus", option("standard", "Tavaline", data.logoSize) + option("featured", "Esiletõstetud (nt peamine rahastaja)", data.logoSize))}
          ${selectInput("partnerBackground", "Logo taust", option("light", "Hele", data.logoBackground) + option("dark", "Tume (heledale logole)", data.logoBackground))}
          ${selectInput("partnerStatus", "Olek", option("active", "Aktiivne", data.status) + option("archived", "Arhiveeritud (avalikult ei kuvata)", data.status))}
          ${textInput("partnerDescription", "Lühikirjeldus", data.description, { type: "textarea", max: 1000, wide: true })}
          ${textInput("partnerAcknowledgement", "Toetuse viide", data.acknowledgement, { type: "textarea", max: 300, wide: true,
            hint: "Nt nõutud rahastaja lause (EL-i toetuse viide). Kuvatakse logo all täpselt sellisena." })}
          ${textInput("partnerRequirements", "Logo kasutamise nõuded", data.logoRequirements, { type: "textarea", max: 1000, wide: true,
            hint: "Siseteave: kuvamisnõuded, kontaktisik, kinnituse kuupäev. Avalikult ei kuvata." })}
        </div>
      </section>
      <section class="staff-form-section">
        <h2 class="content-subtitle">Logo</h2>
        <div class="content-logo-picker">
          <div class="content-card-logo content-card-logo--${esc(data.logoBackground || "light")}" data-logo-preview>
            ${selectedLogo ? `<img src="${esc(thumb(selectedLogo))}" alt="">` : "<span>Logo puudub</span>"}
          </div>
          <div class="staff-form-grid">
            ${selectInput("partnerLogo", "Vali meediakogust", option("", "— Logo puudub —", data.logoMediaId || "") +
              logos.map((item) => option(item.id, item.originalName + (item.altText ? ` — ${item.altText}` : ""), data.logoMediaId)).join(""), { wide: true })}
            <label class="staff-field staff-field--wide" for="partnerLogoUpload">
              <span class="staff-field-label"><span>…või laadi uus logo üles</span></span>
              <input id="partnerLogoUpload" type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp">
              <small>${esc(LOGO_REQUIREMENTS)}</small>
            </label>
          </div>
        </div>
      </section>
      <section class="staff-form-section">
        <h2 class="content-subtitle">Kus partnerit kuvatakse</h2>
        <p class="content-help">Seose eemaldamine ei kustuta partnerit. Muudatused jõuavad veebilehele pärast nuppu „Avalda veebilehel“.</p>
        <div data-links>${(data.links || []).map((link) => linkRow(targets, link)).join("")}</div>
        <button class="staff-add-line" type="button" data-content-action="add-link">＋ Lisa seos</button>
      </section>
      <div class="content-form-actions">
        <button class="staff-button staff-button--ghost" type="button" data-content-action="back">Tagasi</button>
        ${partner ? `<button class="staff-button staff-button--danger" type="button" data-content-action="delete-partner">Kustuta</button>` : ""}
        <button class="staff-button staff-button--primary" type="submit">Salvesta</button>
      </div>
    </form>`);
}

function readPartnerForm(form) {
  const value = (id) => form.querySelector(`#${id}`)?.value?.trim() ?? "";
  return {
    name: value("partnerName"),
    category: value("partnerCategory"),
    websiteUrl: value("partnerUrl"),
    priority: Number(value("partnerPriority") || 100),
    logoSize: value("partnerSize"),
    logoBackground: value("partnerBackground"),
    status: value("partnerStatus"),
    description: value("partnerDescription"),
    acknowledgement: value("partnerAcknowledgement"),
    logoRequirements: value("partnerRequirements"),
    logoMediaId: value("partnerLogo")
  };
}

function readLinks(form) {
  return [...form.querySelectorAll("[data-link-row]")].map((row) => ({
    targetType: row.querySelector("[data-link-type]").value,
    targetId: row.querySelector("[data-link-target]").value,
    displayOrder: Number(row.querySelector("[data-link-order]").value || 100),
    logoSize: row.querySelector("[data-link-size]").value || null
  })).filter((link) => link.targetId);
}

async function savePartner(form) {
  const fields = readPartnerForm(form);
  if (!fields.name) throw new ApiError("validation", 422, { message: "Sisesta organisatsiooni nimi." });
  const upload = form.querySelector("#partnerLogoUpload")?.files?.[0];
  if (upload) {
    const media = await uploadMedia(upload, { folder: "partner-logos", altText: `${fields.name} logo` });
    fields.logoMediaId = media.id;
  }
  let partner = view.editing;
  if (partner) {
    partner = (await call(`/partners/${encodeURIComponent(partner.id)}`, {
      method: "PATCH", json: { ...fields, version: partner.version }
    })).item;
  } else {
    partner = (await call("/partners", { method: "POST", json: fields })).item;
  }
  partner = (await call(`/partners/${encodeURIComponent(partner.id)}/links`, {
    method: "PUT", json: { version: partner.version, links: readLinks(form) }
  })).item;
  await loadPartners();
  renderPartnerList();
}

// ------------------------------------------------------------------- media

// Large photos are scaled to at most 2560 px and re-encoded as JPEG so the
// upload fits the server limit. PNG/WebP files under the limit (logos with
// transparency) are sent untouched.
async function prepareUpload(file) {
  if (file.size <= UPLOAD_LIMIT_BYTES || typeof createImageBitmap !== "function") return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  for (const quality of [0.86, 0.78, 0.7]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= UPLOAD_LIMIT_BYTES) {
      return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
    }
  }
  throw new ApiError("too_large", 413, { message: "Pilt on ka pärast vähendamist liiga suur." });
}

async function uploadMedia(file, fields, replaceId = "") {
  const prepared = await prepareUpload(file);
  const body = new FormData();
  for (const [key, value] of Object.entries(fields || {})) if (value) body.append(key, value);
  body.append("file", prepared, prepared.name);
  const path = replaceId ? `/media/${encodeURIComponent(replaceId)}/replace` : "/media";
  return (await call(path, { method: "POST", body })).item;
}

async function loadMedia() {
  const params = new URLSearchParams();
  if (view.filters.folder) params.set("folder", view.filters.folder);
  if (view.filters.q) params.set("q", view.filters.q);
  const query = params.toString();
  const payload = await call(query ? `/media?${query}` : "/media");
  view.media = payload.items || [];
}

function folderOptions(selected, includeAll = false) {
  return (includeAll ? option("", "Kõik kaustad", selected) : "") +
    Object.entries(FOLDER_NAMES).map(([value, label]) => option(value, label, selected)).join("");
}

function mediaCard(item) {
  const dimensions = item.width && item.height ? `${item.width}×${item.height}` : "";
  return `
    <article class="content-card content-card--media">
      <a class="content-media-thumb" href="${esc(item.url)}" target="_blank" rel="noopener">
        <img src="${esc(thumb(item))}" alt="${esc(item.altText || "")}" loading="lazy" width="320" height="200">
      </a>
      <div class="content-card-body">
        <h2 title="${esc(item.originalName)}">${esc(item.originalName)}</h2>
        <p class="content-card-meta">${esc(FOLDER_NAMES[item.folder] || item.folder)}${dimensions ? ` · ${dimensions}` : ""} · ${Math.round(item.size / 1024)} KB</p>
        ${item.altText ? "" : `<p class="content-card-warning">Alt-tekst puudub.</p>`}
        ${item.credit ? `<p class="content-card-meta">© ${esc(item.credit)}</p>` : ""}
      </div>
      <div class="content-card-actions">
        <button class="staff-button staff-button--ghost" type="button" data-content-action="edit-media" data-id="${esc(item.id)}">Muuda</button>
        <button class="staff-button staff-button--ghost" type="button" data-content-action="copy-url" data-url="${esc(item.url)}">Kopeeri link</button>
      </div>
    </article>`;
}

function renderMediaList() {
  view.root.innerHTML = shell("Meediakogu",
    "Avalike piltide kogu: uudised, sündmused, projektid ja partnerite logod. Finantsdokumente siia ei laadita — need on eraldi kaitstud.",
    `<form class="content-upload" data-content-form="upload">
       <div class="staff-form-grid">
         ${selectInput("mediaFolder", "Kaust", folderOptions(view.filters.folder || "news"))}
         ${textInput("mediaAlt", "Alt-tekst", "", { max: 300, hint: "Kirjelda pilti nägemispuudega kasutajale." })}
         ${textInput("mediaCredit", "Autor / foto krediit", "", { max: 200 })}
         ${textInput("mediaUsage", "Kasutusõigused", "", { max: 1000, hint: "Nt „Noortetugi, kasutamiseks veebis ja sotsiaalmeedias“." })}
         <label class="staff-field staff-field--wide" for="mediaFile">
           <span class="staff-field-label"><span>Pildid (JPG, PNG, WebP)</span></span>
           <input id="mediaFile" type="file" multiple accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" required>
           <small>Suured fotod vähendatakse enne üleslaadimist automaatselt.</small>
         </label>
       </div>
       <button class="staff-button staff-button--primary" type="submit">Laadi üles</button>
     </form>
     <form class="content-filters" data-content-form="filter" role="search">
       ${selectInput("filterFolder", "Kaust", folderOptions(view.filters.folder, true))}
       ${textInput("filterQuery", "Otsi", view.filters.q, { type: "search", max: 120 })}
       <button class="staff-button staff-button--ghost" type="submit">Otsi</button>
     </form>
     <div class="content-grid content-grid--media">${view.media.length ? view.media.map(mediaCard).join("") :
       `<p class="staff-empty-copy">Faile ei leitud.</p>`}</div>`);
}

async function renderMediaForm(item) {
  const [usage, targets] = await Promise.all([call(`/media/${encodeURIComponent(item.id)}/usage`), loadTargets()]);
  view.editing = item;
  const inUse = usage.partners.length || usage.news.length;
  view.root.innerHTML = shell(item.originalName, "Muuda faili andmeid, asenda fail või kustuta see, kui seda ei kasutata.",
    `<form class="content-form" data-content-form="media">
       <div class="content-media-edit">
         <img src="${esc(thumb(item, 640))}" alt="${esc(item.altText || "")}">
         <div class="staff-form-grid">
           ${selectInput("editFolder", "Kaust", folderOptions(item.folder))}
           ${textInput("editAlt", "Alt-tekst", item.altText, { max: 300, wide: true })}
           ${textInput("editCredit", "Autor / foto krediit", item.credit, { max: 200 })}
           ${selectInput("editProject", "Projekt", option("", "—", item.projectCode || "") +
             targets.projects.map((project) => option(project.code, project.code, item.projectCode)).join(""))}
           ${selectInput("editEvent", "Sündmus", option("", "—", item.eventId || "") +
             targets.events.map((event) => option(event.id, event.id, item.eventId)).join(""))}
           ${textInput("editUsage", "Kasutusõigused", item.usageNotes, { type: "textarea", max: 1000, wide: true })}
           <label class="staff-field staff-field--wide" for="replaceFile">
             <span class="staff-field-label"><span>Asenda fail</span></span>
             <input id="replaceFile" type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp">
             <small>Aadress jääb samaks, nii et kõik seda kasutavad lehed näitavad uut faili.</small>
           </label>
         </div>
       </div>
       <section class="staff-form-section">
         <h2 class="content-subtitle">Kasutus</h2>
         ${inUse ? `<ul class="content-usage">
           ${usage.partners.map((partner) => `<li>Partneri logo: ${esc(partner.name)}</li>`).join("")}
           ${usage.news.map((news) => `<li>Uudis: ${esc(news.title || news.id)} (${esc(String(news.status).toLowerCase())})</li>`).join("")}
         </ul>` : `<p class="content-help">Faili ei kasutata praegu üheski partneris ega uudises.</p>`}
       </section>
       <div class="content-form-actions">
         <button class="staff-button staff-button--ghost" type="button" data-content-action="back">Tagasi</button>
         <button class="staff-button staff-button--danger" type="button" data-content-action="delete-media"${inUse ? ' disabled title="Kasutusel olevat faili ei saa kustutada."' : ""}>Kustuta</button>
         <button class="staff-button staff-button--primary" type="submit">Salvesta</button>
       </div>
     </form>`);
}

// ----------------------------------------------------------------- events

async function showList() {
  view.editing = null;
  if (view.name === "partners") {
    await loadPartners();
    renderPartnerList();
  } else {
    await loadMedia();
    renderMediaList();
  }
}

async function onClick(event) {
  const button = event.target.closest("[data-content-action]");
  if (!button || !view.root.contains(button) || button.disabled) return;
  const action = button.dataset.contentAction;
  const form = button.closest("form");

  if (action === "new-partner") return guarded(() => renderPartnerForm(null));
  if (action === "edit-partner") {
    return guarded(async () => {
      const partner = (await call(`/partners/${encodeURIComponent(button.dataset.id)}`)).item;
      await renderPartnerForm(partner);
    });
  }
  if (action === "back") return guarded(showList);
  if (action === "add-link") {
    const targets = await loadTargets();
    form.querySelector("[data-links]").insertAdjacentHTML("beforeend", linkRow(targets));
    return;
  }
  if (action === "remove-link") {
    button.closest("[data-link-row]")?.remove();
    return;
  }
  if (action === "delete-partner") {
    const partner = view.editing;
    if (!partner) return;
    if (partner.links?.length) {
      notice("Partner on veel lehtedega seotud. Eemalda seosed või arhiveeri partner.", "error");
      return;
    }
    if (!window.confirm(`Kustutada partner „${partner.name}“? Logo jääb meediakogusse alles.`)) return;
    return guarded(async () => {
      await call(`/partners/${encodeURIComponent(partner.id)}`, { method: "DELETE", json: { version: partner.version } });
      await showList();
    }, "Partner kustutati. Avalda muudatus veebilehel.");
  }
  if (action === "publish-partners") {
    if (!window.confirm("Avaldada partnerite muudatused avalikul veebilehel?")) return;
    return guarded(async () => {
      const result = await call("/partners/publish", { method: "POST", json: {} });
      await loadPartners();
      renderPartnerList();
      notice(result.unchanged ? "Muudatusi polnud — veebileht oli juba ajakohane." :
        "Avaldatud. Veebileht uueneb mõne minuti jooksul.", "success");
    });
  }
  if (action === "edit-media") {
    const item = view.media.find((entry) => entry.id === button.dataset.id);
    if (item) return guarded(() => renderMediaForm(item));
  }
  if (action === "copy-url") {
    const url = new URL(button.dataset.url, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      notice("Link kopeeriti.", "success");
    } catch {
      window.prompt("Kopeeri link:", url);
    }
    return;
  }
  if (action === "delete-media") {
    const item = view.editing;
    if (!item || !window.confirm(`Kustutada fail „${item.originalName}“ jäädavalt?`)) return;
    return guarded(async () => {
      await call(`/media/${encodeURIComponent(item.id)}`, { method: "DELETE", json: {} });
      await showList();
    }, "Fail kustutati.");
  }
}

function onChange(event) {
  const target = event.target;
  if (target.matches?.("[data-link-type]")) {
    const row = target.closest("[data-link-row]");
    loadTargets().then((targets) => {
      row.querySelector("[data-link-target]").innerHTML = targetOptions(targets, target.value, "");
    });
  }
  if (target.id === "partnerLogo" || target.id === "partnerBackground") {
    const form = target.closest("form");
    const preview = form.querySelector("[data-logo-preview]");
    const logo = view.media.find((item) => item.id === form.querySelector("#partnerLogo").value);
    preview.className = `content-card-logo content-card-logo--${form.querySelector("#partnerBackground").value}`;
    preview.innerHTML = logo ? `<img src="${esc(thumb(logo))}" alt="">` : "<span>Logo puudub</span>";
  }
}

async function onSubmit(event) {
  const form = event.target.closest("[data-content-form]");
  if (!form) return;
  event.preventDefault();
  const kind = form.dataset.contentForm;

  if (kind === "partner") return guarded(() => savePartner(form), "Partner salvestati. Avalda muudatus veebilehel.");
  if (kind === "filter") {
    view.filters = { folder: form.querySelector("#filterFolder").value, q: form.querySelector("#filterQuery").value.trim() };
    return guarded(showList);
  }
  if (kind === "upload") {
    const files = [...(form.querySelector("#mediaFile").files || [])];
    if (!files.length) return notice("Vali vähemalt üks pilt.", "error");
    const fields = {
      folder: form.querySelector("#mediaFolder").value,
      altText: form.querySelector("#mediaAlt").value.trim(),
      credit: form.querySelector("#mediaCredit").value.trim(),
      usageNotes: form.querySelector("#mediaUsage").value.trim()
    };
    return guarded(async () => {
      for (const file of files) await uploadMedia(file, fields);
      await showList();
    }, `${files.length === 1 ? "Fail laaditi" : `${files.length} faili laaditi`} üles.`);
  }
  if (kind === "media") {
    const item = view.editing;
    const replacement = form.querySelector("#replaceFile").files?.[0];
    return guarded(async () => {
      await call(`/media/${encodeURIComponent(item.id)}`, { method: "PATCH", json: {
        folder: form.querySelector("#editFolder").value,
        altText: form.querySelector("#editAlt").value.trim(),
        credit: form.querySelector("#editCredit").value.trim(),
        usageNotes: form.querySelector("#editUsage").value.trim(),
        projectCode: form.querySelector("#editProject").value,
        eventId: form.querySelector("#editEvent").value
      } });
      if (replacement) await uploadMedia(replacement, {}, item.id);
      await showList();
    }, "Muudatused salvestati.");
  }
}

export async function mountContent(root, { view: name = "partners" } = {}) {
  if (view.root && view.root !== root) {
    view.root.removeEventListener("click", view.handlers.click);
    view.root.removeEventListener("change", view.handlers.change);
    view.root.removeEventListener("submit", view.handlers.submit);
  }
  if (view.root !== root) {
    view.handlers = { click: (event) => void onClick(event), change: onChange, submit: (event) => void onSubmit(event) };
    root.addEventListener("click", view.handlers.click);
    root.addEventListener("change", view.handlers.change);
    root.addEventListener("submit", view.handlers.submit);
  }
  view.root = root;
  view.name = name;
  view.filters = { folder: "", q: "" };
  root.innerHTML = `<p class="staff-empty-copy">Laadimine…</p>`;
  try {
    await showList();
  } catch (error) {
    root.innerHTML = shell(name === "partners" ? "Partnerid ja toetajad" : "Meediakogu", "", "");
    notice(errorMessage(error), "error");
  }
}
