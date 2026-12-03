import { request } from "./api.js";
import { totals, money, dateText, sellerContactLines, sellerVatDescription, termLabels, detailLabels, optionalFieldLabels, expertFieldLabels } from "./financial-values.js";
import { createFinancialSettingsForm, readFinancialSettingsForm, financialCategoryForm, documentProfile, documentFields } from "./financial-settings.js";
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const statusNames = {
  DRAFT: "Mustand",
  READY: "Valmis",
  SENDING: "Saatmisel",
  SENT: "Saadetud",
  UNCERTAIN: "Vajab saatmise kontrolli",
};
const typeNames = { invoice: "Arve", quotation: "Hinnapakkumine" };
const call = (path = "", options = {}) => request(`/financial${path}`, options);
const formats = {
  simple: ["Lihtne", "Ühele lehele mahtuv dokument põhiteabega."],
  detailed: ["Põhjalik", "Võimaldab lisada täiendavat teavet ja soovi korral eraldi lisa."],
};
const detailGroups = {
  invoice: [["Teenuse ja projekti andmed", ["description", "project", "contract", "deliverables", "completion"]],
    ["Lisatingimused ja märkused", ["conditions", "notes"]]],
  quotation: [["Projekti ülevaade", ["description", "objectives", "audience", "outcomes"]],
    ["Tegevusplaan", ["preparation", "activities", "methodology", "timeline", "deliverables"]],
    ["Meeskond ja eksperdid", ["experts"]],
    ["Lisatingimused", ["payment", "requirements", "contractual"]]],
};
let previewUrl = "";
function releasePreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = "";
}
const today = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Tallinn" }).format(
    new Date(),
  );
export async function mountFinancial(root, { kind = "" } = {}) {
  const section = document.createElement("section");
  section.className = "staff-home financial";
  root.replaceChildren(section);
  let settings,
    current,
    offset = 0,
    search = "",
    status = "",
    createId = crypto.randomUUID(),
    savedValues,
    verifiedValues,
    formatEdited = false,
    manuallyEdited = new WeakSet(),
    working = false;
  const render = (html) => {
    releasePreview();
    verifiedValues = undefined;
    section.innerHTML = `<h1>DOKUMENDID</h1><p class="financial-error" role="alert" hidden></p>${html}`;
  };
  const error = (e) => {
    const box = section.querySelector('[role="alert"]');
    if (box) {
      box.hidden = false;
      const message = e.payload?.error || e.message;
      box.textContent = ({ 401: "Seanss on aegunud. Logige uuesti sisse.", 403: "Teil puudub selleks toiminguks õigus.", 429: "Liiga palju päringuid. Proovige veidi hiljem uuesti." })[e.status]
        || (typeof message === "string" && !/^[A-Z_]+$/.test(message) && !(e instanceof TypeError) ? message : "Toiming ebaõnnestus. Proovige uuesti.");
      box.scrollIntoView({ block: "nearest" });
    }
  };
  const button = (action, label) =>
    `<button type="button" data-finance="${action}">${label}</button>`;
  const input = (name, label, value = "", type = "text", placeholder = "", attrs = "") =>
    `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${attrs || 'maxlength="1500"'}></label>`;
  const textarea = (name, label, value, max = 1500, hint = "") =>
    `<label>${label}${hint ? `<small>${hint}</small>` : ""}<textarea name="${name}" maxlength="${max}">${esc(value)}</textarea></label>`;
  const check = (name, label, checked) =>
    `<label class="financial-choice"><input type="checkbox" name="${name}"${checked ? " checked" : ""}> ${label}</label>`;
  const title = doc => `${typeNames[doc.kind]} ${doc.number || "– mustand"}`;
  const idPath = id => `/api/staff/financial/${encodeURIComponent(id)}`;
  function settingsView(message = "") {
    current = null;
    render(`${button("list", "← Dokumentide loend")}<h2>Dokumentide seaded</h2>${message ? `<p role="status">${esc(message)}</p>` : ""}${createFinancialSettingsForm(settings)}`);
  }
  async function list() {
    const result = await call(
      `?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}&offset=${offset}&kind=${encodeURIComponent(kind)}`,
    );
    current = null;
    render(`${kind ? `<h2>${kind === "invoice" ? "Arved" : "Hinnapakkumised"}</h2>` : ""}<div class="financial-toolbar">${kind !== "quotation" ? button("new-invoice", "Arved → Loo uus arve") : ""}${kind !== "invoice" ? button("new-quotation", "Hinnapakkumised → Loo uus hinnapakkumine") : ""}${settings.canManageSettings ? button("settings", "Dokumentide seaded") : ""}</div>
      ${!settings.issuer ? "<p>Käibemaksu staatus vajab administraatori kinnitust. Uute dokumentide loomine pole veel võimalik.</p>" : ""}
      <form data-finance-form="filter" class="financial-toolbar">${input("search", "Otsi numbri või tellija järgi", search)}
      <label>Staatus<select name="status"><option value="">Kõik</option>${Object.entries(
        statusNames,
      )
        .map(
          ([key, label]) =>
            `<option value="${key}" ${key === status ? "selected" : ""}>${label}</option>`,
        )
        .join("")}</select></label><button>Otsi</button></form>
      <div class="financial-table"><table><thead><tr>${["Number", "Liik", "Kuupäev", "Tellija", "Summa", "Staatus", "Koostaja"].map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody>
      ${result.documents.map((d) => `<tr><td><button data-finance="open" data-id="${esc(d.id)}">${esc(d.number || "Ava mustand")}</button></td><td>${typeNames[d.kind]}</td><td>${dateText(d.data.date)}</td><td>${esc(d.data.customer)}</td><td>${d.data.totals.lines.includes(null) ? "—" : money(d.data.totals.total)}</td><td>${statusNames[d.status]}</td><td>${esc(d.creator_name)}</td></tr>`).join("") || '<tr><td colspan="7">Dokumente ei leitud.</td></tr>'}</tbody></table></div>
      <div class="financial-toolbar">${offset ? button("previous", "Eelmised") : ""}${result.hasMore ? button("next", "Järgmised") : ""}</div>`);
  }
  function row(item = { quantity: "1", unit: "teenus", unitPrice: "" }) {
    return `<fieldset class="financial-item"><legend>Kauba / teenuse rida</legend>${textarea("description", "Kirjeldus", item.description, 1000)}
      ${input("quantity", "Kogus", item.quantity, "text", "", 'inputmode="decimal" maxlength="14"')}${input("unit", "Ühik", item.unit, "text", "", 'maxlength="30"')}${input("unitPrice", "Ühiku hind (€)", item.unitPrice, "text", "", 'inputmode="decimal" maxlength="12"')}
      <output class="financial-line-total"></output>${button("remove-line", "Eemalda rida")}</fieldset>`;
  }
  function expertRow(expert = {}) {
    return `<fieldset class="financial-expert"><legend>Ekspert</legend><div class="financial-fields">
      ${Object.entries(expertFieldLabels).map(([key, label]) => key === "responsibilities"
        ? textarea(`expert-${key}`, label, expert[key])
        : input(`expert-${key}`, label, expert[key])).join("")}
      </div>${button("remove-expert", "Eemalda ekspert")}</fieldset>`;
  }
  function expertsEditor(data) {
    return `<div data-financial-experts>${(data.experts || []).map(expertRow).join("")}</div>
      ${button("add-expert", "Lisa ekspert")}
      ${textarea("detail-experts", "Märkused ekspertide kohta", data.details?.experts)}`;
  }
  function editor(doc, message = "") {
    current = doc;
    formatEdited = false;
    manuallyEdited = new WeakSet();
    const v = doc.data,
      quote = doc.kind === "quotation";
    const profile = documentProfile(settings, doc.kind, v.categoryId);
    const categories = settings.categories || [];
    const seller = doc.issuer;
    const optional = (key, type = "text", placeholder = "") =>
      `<div data-financial-optional="${key}">${input(key, optionalFieldLabels[key], v[key], type, placeholder)}</div>`;
    render(`${button("list", "← Dokumentide loend")}<h2>${esc(title(doc))}</h2>${message ? `<p role="status">${esc(message)}</p>` : ""}
      <form data-finance-form="save">
      <fieldset class="financial-formats"><legend>Dokumendi vorm</legend>
        ${Object.entries(formats).map(([format, [label, description]]) => `<label class="financial-format">
          <input type="radio" name="format" value="${format}"${(v.format || "simple") === format ? " checked" : ""}>
          <span><strong>${label}</strong><small>${description}</small></span></label>`).join("")}
      </fieldset>
      ${categories.length || v.categoryId ? `<label>Projekti kategooria<select name="categoryId" aria-label="Projekti kategooria"><option value="">Valimata</option>
        ${v.categoryId && !categories.some(category => category.id === v.categoryId) ? `<option value="${esc(v.categoryId)}" selected>Varasem kategooria</option>` : ""}
        ${categories.map(category => `<option value="${esc(category.id)}"${category.id === v.categoryId ? " selected" : ""}>${esc(category.name)}</option>`).join("")}</select></label>` : ""}
      <h3>${quote ? 'Pakkuja' : 'Müüja'}</h3>
      <p><strong>${esc(seller.name)}</strong><br>
      ${[`Registrikood: ${seller.registrationCode}`, `Aadress: ${seller.address}`, `E-post: ${seller.email}`,
        ...sellerContactLines(seller), `Pank: ${seller.bank}`, `IBAN: ${seller.iban}`, `BIC/SWIFT: ${seller.bic}`,
        sellerVatDescription(seller)].map(esc).join('<br>')}</p>
      <div class="financial-fields">
      ${input("date", "Kuupäev", v.date, "date")}${input("dueDate", quote ? "Kehtib kuni" : "Maksetähtaeg", v.dueDate, "date")}
      ${optional("execution", "text", "Kuupäev või periood")}
      ${quote ? optional("serviceName") : optional("supplyDate", "date")}
      ${optional("project")}
      ${optional("reference")}
      ${!quote ? input("projectNumber", "Projekti number viitenumbri jaoks (2 numbrit)", v.projectNumber, "text", "", 'inputmode="numeric" maxlength="2" pattern="[0-9]{2}"') + optional("explanation") : ""}
      ${!quote && doc.number && v.referenceNumber ? `<p>Viitenumber <strong>${esc(v.referenceNumber)}</strong></p>` : ""}</div>
      <h3>${quote ? 'Tellija' : 'Ostja'}</h3>
      <div class="financial-fields">${input("customer", "Tellija nimi", v.customer)}${optional("registrationCode")}
      ${input("address", "Aadress", v.address)}${optional("contact")}${optional("email", "email")}${optional("phone", "tel")}
      </div>
      <div data-extra-fields-control>${check("showAllFields", "Kuva kõik lisaväljad", false)}</div>
      <h3>Kaubad ja teenused</h3><div class="financial-items">${v.items.map(row).join("")}</div>${button("add-line", "Lisa kauba / teenuse rida")}<p class="financial-total" aria-live="polite"></p>
      <details class="financial-disclosure"${Object.values(v.terms || {}).some(Boolean) ? " open" : ""}><summary>Tingimused</summary>
        <div class="financial-fields">${Object.entries(termLabels).map(([key, label]) => textarea(`term-${key}`, label, v.terms?.[key])).join("")}</div>
      </details>
      <fieldset class="financial-details financial-disclosure" data-detailed>
        <legend>Täiendav info</legend>
        ${check("includeDetails", quote ? "Lisa tegevusplaan ja täiendav info" : "Lisa täiendav info", v.includeDetails)}
        <div data-details-fields>
          ${detailGroups[doc.kind].map(([group, keys]) => `<details data-detail-group${keys.some(key => v.details?.[key] || (key === "experts" && v.experts?.length)) ? " open" : ""}>
            <summary>${group}</summary>
            <div class="financial-fields">${keys.map(key => `<div data-financial-detail="${key}">
              ${key === "experts" ? expertsEditor(v) : textarea(`detail-${key}`, detailLabels[doc.kind][key], v.details?.[key])}
            </div>`).join("")}</div>
          </details>`).join("")}
          <div data-extra-details-control>${check("showAllDetails", "Kuva kõik täiendava info väljad", false)}</div>
          ${check("appendix", "Paiguta täiendav info eraldi lehele", v.appendix)}
        </div>
      </fieldset>
      <div class="financial-toolbar"><button type="submit">Salvesta mustand</button>${button("preview", "Eelvaade")}</div>
      <p role="status" data-financial-save-status hidden></p>
      <div class="financial-preview" data-financial-preview hidden></div></form>`);
    formState(profile);
    recalculate();
    savedValues = doc.id ? JSON.stringify(values()) : undefined;
  }
  function values() {
    const form = section.querySelector('form[data-finance-form="save"]');
    const read = (name, fallback = "") => form.querySelector(`[name="${name}"]`)?.value ?? fallback;
    const data = Object.fromEntries(
      [
        "date",
        "dueDate",
        "customer",
        "registrationCode",
        "address",
        "contact",
        "email",
        "phone",
        "execution",
        "project",
        "serviceName",
        "reference",
        "referenceNumber",
        "projectNumber",
        "explanation",
      ].map((k) => [k, read(k, current.data[k])]),
    );
    if (current.kind === "invoice") data.supplyDate = read("supplyDate");
    data.categoryId = read("categoryId", current.data.categoryId || "");
    data.format = form.querySelector('[name="format"]:checked').value;
    data.includeDetails = form.elements.includeDetails.checked;
    data.appendix = form.elements.appendix.checked;
    data.details = Object.fromEntries(Object.keys(detailLabels[current.kind]).map(key => [key, read(`detail-${key}`)]));
    if (current.kind === "quotation") data.experts = Array.from(form.querySelectorAll(".financial-expert"),
      expert => Object.fromEntries(Object.keys(expertFieldLabels).map(key => [key, expert.querySelector(`[name="expert-${key}"]`).value])))
      .filter(expert => Object.values(expert).some(value => value.trim()));
    data.currency = "EUR";
    data.items = [...form.querySelectorAll(".financial-item")].map((el) =>
      Object.fromEntries(
        ["description", "quantity", "unit", "unitPrice"].map((k) => [
          k,
          el.querySelector(`[name="${k}"]`).value,
        ]),
      ),
    );
    data.terms = Object.fromEntries(
      Object.keys(termLabels).map((k) => [k, read(`term-${k}`)]),
    );
    return data;
  }
  function formState(profile) {
    const form = section.querySelector('form[data-finance-form="save"]');
    const { elements } = form;
    const activeProfile = profile || documentProfile(settings, current.kind, elements.categoryId?.value || "");
    for (const [selector, configured, control, toggle] of [
      ["financial-optional", activeProfile.visibleFields, "extra-fields", elements.showAllFields],
      ["financial-detail", activeProfile.sections, "extra-details", elements.showAllDetails],
    ]) {
      let canReveal = false;
      for (const field of form.querySelectorAll(`[data-${selector}]`)) {
        const hasValue = Array.from(field.querySelectorAll("input, textarea")).some(input => input.value.trim());
        const visible = hasValue || configured.includes(field.getAttribute(`data-${selector}`));
        field.hidden = !visible && !toggle.checked;
        canReveal ||= !visible;
      }
      form.querySelector(`[data-${control}-control]`).hidden = !canReveal;
    }
    for (const group of form.querySelectorAll("[data-detail-group]")) {
      group.hidden = !group.querySelector("[data-financial-detail]:not([hidden])");
    }
    form.querySelector("[data-detailed]").hidden = elements.format.value !== "detailed";
    form.querySelector("[data-details-fields]").hidden = !elements.includeDetails.checked;
  }
  function applyCategory(select) {
    const form = select.form;
    const priorId = select.dataset.appliedCategory ?? current.data.categoryId;
    const previous = documentProfile(settings, current.kind, priorId);
    const profile = documentProfile(settings, current.kind, select.value);
    select.dataset.appliedCategory = select.value;
    if (!formatEdited && form.elements.format.value === previous.format) form.elements.format.value = profile.format;
    const prefill = (field, oldValue = "", newValue = "") => {
      if (!manuallyEdited.has(field) && (!field.value || field.value === oldValue)) field.value = newValue;
    };
    prefill(form.querySelector('[name="description"]'), previous.description, profile.description);
    for (const key of Object.keys(termLabels))
      prefill(form.elements[`term-${key}`], previous.terms[key], profile.terms[key]);
    if (Object.values(profile.terms).some(Boolean)) form.querySelector("details.financial-disclosure").open = true;
    recalculate();
  }
  function clearPreview() {
    const panel = section.querySelector("[data-financial-preview]");
    if (panel?.hidden) return;
    if (panel) {
      panel.replaceChildren();
      panel.hidden = true;
    }
    verifiedValues = undefined;
    releasePreview();
  }
  async function preview() {
    clearPreview();
    section.querySelector(".financial-error").hidden = true;
    const data = values();
    const document = current;
    const fingerprint = JSON.stringify(data);
    const result = await call("/preview", {
      method: "POST",
      json: {
        kind: document.kind,
        data,
        ...(document.id ? { id: document.id, version: document.version } : {}),
        ...(document.correction_of ? { correctionOf: document.correction_of } : {}),
      },
    });
    if (current !== document || fingerprint !== JSON.stringify(values())) return;
    if (result.pdfBase64) {
      const bytes = Uint8Array.from(atob(result.pdfBase64), character => character.charCodeAt(0));
      previewUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    }
    if (!result.warning && previewUrl) verifiedValues = fingerprint;
    const panel = section.querySelector("[data-financial-preview]");
    panel.hidden = false;
    panel.innerHTML = `<h3>Eelvaade</h3><p role="status">${Number.isInteger(result.pageCount) ? `Lehekülgi: <strong>${esc(result.pageCount)}</strong>` : ""}${result.warning ? `${Number.isInteger(result.pageCount) ? " · " : ""}Lubatud lehekülgi: ${esc(result.expectedPages)}` : ""}</p>
      ${result.warning ? `<p class="financial-error" role="alert">${esc(result.warning)}</p>` : ""}
      ${previewUrl && !document.number ? `<p>Dokumendi number${document.kind === "invoice" ? " ja viitenumber" : ""} määratakse väljastamisel.</p>` : ""}
      <div class="financial-toolbar">${previewUrl ? `<a href="${previewUrl}" target="_blank" rel="noopener">Ava PDF-eelvaade</a>` : ""}
        ${verifiedValues ? button("export-pdf", "Laadi alla PDF") + button("export-docx", "Laadi alla Word") + button("finalize", "Väljasta dokument") : ""}</div>`;
    if (previewUrl) window.open(previewUrl, "_blank", "noopener");
    panel.scrollIntoView({ block: "nearest" });
  }
  function recalculate() {
    const output = section.querySelector(".financial-total");
    if (!output) return;
    try {
      const sums = totals(values().items, current.issuer.vatRate, { allowIncomplete: true });
      output.textContent = sums.lines.includes(null)
        ? "Kogus või hind on täitmata. Mustandi saab salvestada; lõppsumma arvutatakse pärast kõigi ridade täitmist."
        : `Summa: ${money(sums.subtotal)} · Käibemaks: ${money(sums.vat)} · Kokku: ${money(sums.total)}`;
      section
        .querySelectorAll(".financial-line-total")
        .forEach(
          (el, i) => (el.textContent = `Summa: ${sums.lines[i] === null ? "—" : money(sums.lines[i])}`),
        );
    } catch {
      output.textContent = "Sisestage kogus ja ühiku hind.";
      section.querySelectorAll(".financial-line-total").forEach((el) => (el.textContent = "Summa: —"));
    }
  }
  async function save() {
    const data = values();
    const fingerprint = JSON.stringify(data);
    if (current.id && fingerprint === savedValues) return current;
    const result = await call(current.id ? `/${current.id}` : "", {
      method: current.id ? "PATCH" : "POST",
      json: current.id
        ? { data, version: current.version }
        : {
            id: createId,
            kind: current.kind,
            data,
            correctionOf: current.correction_of,
          },
    });
    current = result.document;
    createId = crypto.randomUUID();
    savedValues = fingerprint;
    section.querySelector("h2").textContent = title(current);
    return current;
  }
  async function open(id) {
    const result = await call(`/${id}`);
    current = result.document;
    if (current.status === "DRAFT") {
      editor(current);
      return;
    }
    const invoice = current.kind === "invoice";
    const files = [invoice || current.has_pdf ? "PDF" : "", invoice || current.has_docx ? "Word" : ""].filter(Boolean);
    const fileNames = files.includes("PDF") && files.includes("Word") ? "PDF- ja Wordi failid" : files.includes("Word") ? "Wordi faili" : "PDF-faili";
    render(`${button("list", "← Dokumentide loend")}<h2>${esc(title(current))}</h2><p>${esc(current.data.customer)} · ${money(current.data.totals.total)} · ${statusNames[current.status]}</p>
      <div class="financial-toolbar">${files.includes("PDF") ? `<a href="${idPath(id)}/pdf?download=1">Laadi alla PDF</a>` : ""}<a href="${idPath(id)}/docx">Laadi alla Word</a>${button("correct", "Loo seotud paranduse mustand")}</div>
      <p>Kinnitatud dokumenti ei muudeta. Parandus säilitatakse eraldi dokumendina ja algne dokument jääb ajalukku.</p>
      ${
        current.status === "READY"
          ? `<h3>Saada e-postiga</h3><form data-finance-form="send">${input("recipient", "Saaja e-post", current.data.email || (current.confirmation_delivery_status ? "" : settings.financeEmail), "email")}
      <p>${current.confirmation_delivery_status ? "See vorm on dokumendi saatmiseks kliendile. Kinnitamise e-kirja kordussaatmine ei ole lubatud." : "Ainult asutusesiseseks saatmiseks sisestage finantsjuhi aadress."} Finantsmeeskonna arhiivikoopia (kliendile nähtamatu): ${esc((settings.internalRecipients?.[current.kind] || [settings.financeEmail]).join(", "))}.</p>
      ${input("subject", "Teema", `${typeNames[current.kind]} ${current.number}`)}<label>Sõnum<textarea name="message" maxlength="10000">Tere!\n\nManuses on ${current.kind === "invoice" ? "arve" : "hinnapakkumine"} ${esc(current.number)}.\n\nLugupidamisega\nMTÜ Noortealgatuste Tugi</textarea></label>
      <p>${files.length > 1 ? "Manused" : "Manus"} · ${files.join(", ")}</p><label class="financial-choice"><input type="checkbox" name="confirmed" required> Kinnitan saaja, sõnumi ja ${files.length > 1 ? "manused" : "manuse"} ning soovin dokumendi saata.</label><button>Saada dokument</button></form>`
          : ""
      }
      ${["SENDING", "UNCERTAIN"].includes(current.status) ? "<p>Saatmise tulemus vajab administraatori kontrolli. Ärge looge kordussaatmist enne postkasti kontrollimist.</p>" : ""}
      ${current.confirmation_delivery_status ? `<p role="status">${current.confirmation_delivery_status === "SENT" ? `Dokument on kinnitatud. E-posti teenus võttis ${fileNames} saatmiseks vastu aadressile ${esc((settings.internalRecipients?.[current.kind] || [settings.financeEmail]).join(", "))}.` : "Dokument on kinnitatud. E-kirja saatmine on pooleli või vajab kontrolli; ärge saatke uuesti enne postkasti kontrollimist."}</p>` : ""}<h3>Ajalugu</h3><ul>${result.history.map((h) => `<li>${esc(new Date(h.created_at).toLocaleString("et-EE"))} · ${esc(h.actor_name)} · ${esc({ CREATED: "Loodud", UPDATED: "Muudetud", FINALIZED: "Kinnitatud", CONFIRMATION_SENT: "Kinnitamise e-kiri saadetud", CONFIRMATION_UNCERTAIN: "Kinnitatud; e-kirja saatmine vajab kontrolli", SEND_STARTED: "Saatmine alustatud", SENT: "Saadetud", UNCERTAIN: "Saatmine vajab kontrolli" }[h.action] || h.action)}</li>`).join("")}</ul>`);
  }
  section.addEventListener("input", ({ target }) => {
    if (target.form?.dataset.financeForm !== "save" || ["showAllFields", "showAllDetails"].includes(target.name)) return;
    manuallyEdited.add(target);
    clearPreview();
    const saveStatus = section.querySelector("[data-financial-save-status]");
    saveStatus.hidden = true;
    if (target.closest(".financial-item")) recalculate();
  });
  section.addEventListener("change", ({ target }) => {
    if (target.form?.dataset.financeForm === "settings") {
      if (target.name === "customizeProfile") {
        target.closest("[data-profile]").querySelector("[data-profile-fields]").hidden = !target.checked;
      } else if (target.name === "projectless") {
        const projectField = section.querySelector("[data-reference-project]");
        projectField.hidden = target.value !== "configured-project";
        projectField.querySelector("input").required = !projectField.hidden;
        projectField.querySelector("input").disabled = projectField.hidden;
      }
      return;
    }
    if (target.form?.dataset.financeForm !== "save") return;
    if (target.name === "format") formatEdited = true;
    if (target.name === "categoryId") applyCategory(target);
    formState();
  });
  section.addEventListener("click", async (event) => {
    const b = event.target.closest("[data-finance]");
    if (!b || working) return;
    working = true;
    b.disabled = true;
    try {
      const action = b.dataset.finance;
      if (action === "list") await list();
      else if (action === "open") await open(b.dataset.id);
      else if (action === "settings") settingsView();
      else if (action === "add-category") {
        const container = section.querySelector("[data-financial-categories]");
        container.insertAdjacentHTML("beforeend", financialCategoryForm(settings));
        container.lastElementChild.querySelector('[name="categoryName"]').focus();
      } else if (action === "remove-category") {
        b.closest("[data-category-id]").remove();
      }
      else if (action === "next" || action === "previous") {
        offset += action === "next" ? 50 : -50;
        await list();
      } else if (action.startsWith("new-")) {
        if (!settings.issuer)
          throw new Error(
            "Käibemaksu staatus vajab administraatori kinnitust.",
          );
        createId = crypto.randomUUID();
        const newKind = action.slice(4);
        const profile = documentProfile(settings, newKind);
        editor({
          kind: newKind,
          issuer: settings.issuer,
          data: {
            date: today(),
            dueDate: today(),
            format: profile.format,
            items: [{ description: profile.description, quantity: "1", unit: "teenus", unitPrice: "" }],
            terms: profile.terms,
          },
        });
      } else if (action === "add-line") {
        section
          .querySelector(".financial-items")
          .insertAdjacentHTML("beforeend", row());
        clearPreview();
        recalculate();
      } else if (action === "remove-line") {
        if (section.querySelectorAll(".financial-item").length > 1) {
          b.closest("fieldset").remove();
          clearPreview();
          recalculate();
        }
      } else if (action === "add-expert") {
        const experts = section.querySelector("[data-financial-experts]");
        experts.insertAdjacentHTML("beforeend", expertRow());
        experts.lastElementChild.querySelector("input").focus();
      } else if (action === "remove-expert") {
        b.closest(".financial-expert").remove();
        clearPreview();
      } else if (action === "preview") {
        if (b.form.reportValidity()) await preview();
      } else if (action === "export-pdf" || action === "export-docx" || action === "finalize") {
        const fingerprint = JSON.stringify(values());
        if (verifiedValues !== fingerprint || !b.form.reportValidity()) return;
        await save();
        if (verifiedValues !== fingerprint || JSON.stringify(values()) !== fingerprint) return;
        if (action !== "finalize") {
          const download = document.createElement("a");
          download.href = `${idPath(current.id)}/${action === "export-pdf" ? "pdf?download=1" : "docx"}`;
          download.download = "";
          download.click();
          return;
        }
        if (
          !window.confirm(
            `Väljastada dokument summas ${money(current.data.totals.total)}? PDF- ja Wordi failid saadetakse aadressile ${(settings.internalRecipients?.[current.kind] || [settings.financeEmail]).join(", ")}. Väljastatud dokumendi sisu enam muuta ei saa.`,
          )
        ) return;
        const result = await call(`/${current.id}/finalize`, {
          method: "POST",
          json: { version: current.version },
        });
        await open(current.id);
        if (result.warning) error(new Error(result.warning));
      } else if (action === "correct") {
        if (!settings.issuer) throw new Error("Käibemaksu staatus vajab administraatori kinnitust.");
        createId = crypto.randomUUID();
        editor({
          ...current,
          id: undefined,
          number: undefined,
          status: "DRAFT",
          issuer: settings.issuer,
          data: { ...current.data, referenceNumber: "" },
          correction_of: current.id,
        });
      }
    } catch (e) {
      error(e);
    } finally {
      b.disabled = false;
      working = false;
    }
  });
  section.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (working) return;
    working = true;
    const form = event.target,
      b = form.querySelector('button[type="submit"],button:not([type])');
    if (b) b.disabled = true;
    try {
      if (form.dataset.financeForm === "filter") {
        const f = new FormData(form);
        search = String(f.get("search"));
        status = String(f.get("status"));
        offset = 0;
        await list();
      }
      if (form.dataset.financeForm === "save") {
        await save();
        const saveStatus = section.querySelector("[data-financial-save-status]");
        saveStatus.hidden = savedValues !== JSON.stringify(values());
        saveStatus.textContent = "Mustand salvestatud.";
        section.querySelector(".financial-error").hidden = true;
      }
      if (form.dataset.financeForm === "settings") {
        const result = await call("/settings", {
          method: "PUT",
          json: readFinancialSettingsForm(form, settings.settingsVersion),
        });
        settings = { ...settings, ...result };
        settingsView("Seaded salvestatud.");
      }
      if (form.dataset.financeForm === "send") {
        const f = new FormData(form);
        await call(`/${current.id}/send`, {
          method: "POST",
          json: {
            recipient: f.get("recipient"),
            subject: f.get("subject"),
            message: f.get("message"),
            confirmed: f.get("confirmed") === "on",
          },
        });
        await open(current.id);
      }
    } catch (e) {
      if (form.dataset.financeForm === "send" && e.payload?.document) {
        try { await open(e.payload.document.id); } catch { /* Keep the original delivery warning. */ }
      }
      error(e);
    } finally {
      if (b) b.disabled = false;
      working = false;
    }
  });
  render("<p>Laadin dokumente…</p>");
  try {
    settings = await call("/settings");
    await list();
  } catch (e) {
    error(e);
  }
}
