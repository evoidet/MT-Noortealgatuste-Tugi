import { detailLabels, optionalFieldLabels, termLabels } from "./financial-values.js";

const esc = (value = "") => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const labels = { invoice: "Arve", quotation: "Hinnapakkumine" };
const option = (value, label, selected) =>
  `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`;
const checkbox = (name, value, label, checked) =>
  `<label class="financial-choice"><input type="checkbox" name="${name}" value="${value}"${checked ? " checked" : ""}> ${label}</label>`;

export function documentFields(kind) {
  const unused = kind === "invoice" ? ["serviceName"] : ["supplyDate", "explanation"];
  return Object.entries(optionalFieldLabels).filter(([key]) => !unused.includes(key));
}

export function documentProfile(settings, kind, categoryId = "") {
  const specific = settings.categories?.find(category => category.id === categoryId)?.[kind];
  const defaults = settings.defaults?.[kind] || {};
  return {
    format: "simple",
    description: "",
    visibleFields: documentFields(kind).map(([key]) => key),
    sections: Object.keys(detailLabels[kind]),
    ...defaults,
    ...specific,
    terms: { ...defaults.terms, ...specific?.terms },
  };
}

function profileForm(kind, profile, customization) {
  const inherits = customization === false;
  return `<fieldset class="financial-settings-profile" data-profile="${kind}">
    <legend>${labels[kind]}</legend>
    ${customization !== undefined ? checkbox("customizeProfile", "1", "Kohanda selle dokumendi vaikeseadeid", customization) : ""}
    <div data-profile-fields${inherits ? " hidden" : ""}>
      <label>Vaikevorm<select name="format" aria-label="Vaikevorm">${option("simple", "Lihtne", profile.format)}${option("detailed", "Põhjalik", profile.format)}</select></label>
      <label>Teenuse vaikekirjeldus<input name="description" maxlength="1000" value="${esc(profile.description)}"></label>
      <details><summary>Vaikimisi nähtavad lisaväljad</summary><div class="financial-fields">
        ${documentFields(kind).map(([key, label]) => checkbox("visibleFields", key, label, profile.visibleFields.includes(key))).join("")}
      </div></details>
      <details><summary>Vaikimisi nähtavad täiendava info väljad</summary><div class="financial-fields">
        ${Object.entries(detailLabels[kind]).map(([key, label]) => checkbox("sections", key, label, profile.sections.includes(key))).join("")}
      </div></details>
      <details><summary>Vaiketingimused</summary><div class="financial-fields">
        ${Object.entries(termLabels).map(([key, label]) => `<label>${label}<textarea name="term-${key}" maxlength="1500">${esc(profile.terms[key])}</textarea></label>`).join("")}
      </div></details>
    </div>
  </fieldset>`;
}

export function financialCategoryForm(settings, category = { id: crypto.randomUUID(), name: "" }) {
  return `<details class="financial-disclosure" data-category-id="${esc(category.id)}"${category.name ? "" : " open"}>
    <summary>${esc(category.name || "Uus kategooria")}</summary>
    <label>Kategooria nimi<input name="categoryName" maxlength="80" value="${esc(category.name)}" required></label>
    ${Object.keys(labels).map(kind => profileForm(kind, documentProfile(settings, kind, category.id), Boolean(category[kind]))).join("")}
    <button type="button" data-finance="remove-category">Eemalda kategooria</button>
  </details>`;
}

export function createFinancialSettingsForm(settings) {
  const rule = settings.referencePolicy?.projectless || "year-sequence";
  return `<form data-finance-form="settings">
    <h3>Organisatsiooni vaikeseaded</h3>
    <div class="financial-fields" data-organizational-profiles>
      ${Object.keys(labels).map(kind => profileForm(kind, documentProfile(settings, kind))).join("")}
    </div>
    <h3>Projektita arve viitenumber</h3>
    <div class="financial-fields">
      <label>Viitenumbri reegel<select name="projectless" aria-label="Viitenumbri reegel">
        ${option("year-sequence", "Aasta ja arve järjekorranumber", rule)}
        ${option("omit", "Jäta viitenumber määramata", rule)}
        ${option("configured-project", "Aasta, määratud projektikood ja arve järjekorranumber", rule)}
      </select></label>
      <label data-reference-project${rule === "configured-project" ? "" : " hidden"}>Projektita arve projektikood
        <input name="projectCode" inputmode="numeric" maxlength="2" pattern="[0-9]{2}" value="${esc(settings.referencePolicy?.projectCode)}"${rule === "configured-project" ? " required" : " disabled"}>
      </label>
    </div>
    <h3>Kategooriad</h3>
    <p>Kategooriad määravad dokumendi loomisel eeltäidetud väärtused.</p>
    <div data-financial-categories>${(settings.categories || []).map(category => financialCategoryForm(settings, category)).join("")}</div>
    <div class="financial-toolbar">
      <button type="button" data-finance="add-category">Lisa kategooria</button>
      <button type="submit">Salvesta seaded</button>
    </div>
  </form>`;
}

function readProfile(fieldset) {
  const read = name => fieldset.querySelector(`[name="${name}"]`).value;
  const selected = name => Array.from(fieldset.querySelectorAll(`[name="${name}"]:checked`), input => input.value);
  return {
    format: read("format"),
    description: read("description"),
    visibleFields: selected("visibleFields"),
    sections: selected("sections"),
    terms: Object.fromEntries(Object.keys(termLabels).map(key => [key, read(`term-${key}`)])),
  };
}

export function readFinancialSettingsForm(form, version) {
  const projectless = form.querySelector('[name="projectless"]').value;
  return {
    version,
    referencePolicy: {
      projectless,
      projectCode: projectless === "configured-project" ? form.querySelector('[name="projectCode"]').value : "",
    },
    defaults: Object.fromEntries(Array.from(form.querySelectorAll("[data-organizational-profiles] [data-profile]"),
      fieldset => [fieldset.dataset.profile, readProfile(fieldset)])),
    categories: Array.from(form.querySelectorAll("[data-category-id]"), section => {
      const overrides = Array.from(section.querySelectorAll("[data-profile]"))
        .filter(fieldset => fieldset.querySelector('[name="customizeProfile"]').checked)
        .map(fieldset => [fieldset.dataset.profile, readProfile(fieldset)]);
      return { id: section.dataset.categoryId, name: section.querySelector('[name="categoryName"]').value, ...Object.fromEntries(overrides) };
    }),
  };
}
