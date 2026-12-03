import { api, ApiError, setCsrfToken } from "./api.js";
import { isIbanChecksumValid, isValidIban, normalizeIban } from "./document-values.js";
import { prepareNewsImage, saveNewsImageToDirectory } from "./news-local-image.js";
import {
  contentToParagraphs,
  escapeHtml,
  formatDateTime,
  formatMoney,
  renderSubmissionPreview,
  statusKey,
  t,
  typeKey
} from "./previews.js";

const state = {
  session: null,
  view: "boot",
  listScope: "mine",
  listType: "",
  financialKind: "",
  current: null,
  formType: null,
  editingId: null,
  createRequestKey: null,
  preview: null,
  pendingFiles: new Map(),
  localNewsFile: null,
  localNewsImage: null,
  uploadedFiles: new Set(),
  rowUploadLinks: new Map(),
  objectUrls: [],
  ai: {
    requestId: 0,
    target: null,
    field: "",
    suggestion: ""
  },
  review: {
    submissionId: null,
    decision: ""
  },
  lastSubmitted: null,
  formOperation: false,
  previewing: false,
  submitting: false,
  submissionAttempted: false,
  deliveryError: null,
  validationIssues: []
};

const elements = {
  app: document.getElementById("staffApp"),
  boot: document.getElementById("bootView"),
  login: document.getElementById("loginView"),
  denied: document.getElementById("deniedView"),
  deniedMessage: document.getElementById("deniedMessage"),
  shell: document.getElementById("authenticatedShell"),
  loginButton: document.getElementById("loginButton"),
  deniedRetryButton: document.getElementById("deniedRetryButton"),
  viewRoot: document.getElementById("viewRoot"),
  main: document.getElementById("staffMain"),
  userName: document.getElementById("userName"),
  userEmail: document.getElementById("userEmail"),
  userRole: document.getElementById("userRole"),
  userInitial: document.getElementById("userInitial"),
  userMenu: document.getElementById("userMenu"),
  userMenuButton: document.getElementById("userMenuButton"),
  logoutButton: document.getElementById("logoutButton"),
  aiDialog: document.getElementById("aiDialog"),
  aiMode: document.getElementById("aiMode"),
  aiOriginal: document.getElementById("aiOriginal"),
  aiSuggestion: document.getElementById("aiSuggestion"),
  aiGenerateButton: document.getElementById("aiGenerateButton"),
  aiUseButton: document.getElementById("aiUseButton"),
  reviewDialog: document.getElementById("reviewDialog"),
  reviewDecisionDescription: document.getElementById("reviewDecisionDescription"),
  reviewComment: document.getElementById("reviewComment"),
  reviewCommentHint: document.getElementById("reviewCommentHint"),
  reviewConfirmButton: document.getElementById("reviewConfirmButton"),
  toastRegion: document.getElementById("toastRegion")
};

function applyTranslations(root = document) {
  window.I18N?.apply(root);
  document.title = t("staff.meta.title");
}

function showOnly(view) {
  elements.boot.hidden = view !== "boot";
  elements.login.hidden = view !== "login";
  elements.denied.hidden = view !== "denied";
  elements.shell.hidden = view !== "shell";
}

function safeLoginUrl(value) {
  try {
    const url = new URL(value || "/api/staff/auth/google", window.location.origin);
    const allowedExternal = url.protocol === "https:" && url.hostname === "accounts.google.com";
    return url.origin === window.location.origin || allowedExternal
      ? url.href
      : "/api/staff/auth/google";
  } catch (error) {
    return "/api/staff/auth/google";
  }
}

function loginUrlForCurrentPage(value) {
  const url = new URL(safeLoginUrl(value));
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (url.origin === window.location.origin && returnTo.startsWith("/admin")) {
    url.searchParams.set("returnTo", returnTo);
  }
  return url.href;
}

function normalizePermissions() {
  return new Set(
    (Array.isArray(state.session?.permissions) ? state.session.permissions : [])
      .map((permission) => String(permission || "").trim().toLowerCase())
      .filter(Boolean)
  );
}

function role() {
  return String(state.session?.user?.role || "member").toLowerCase();
}

function hasAnyPermission(...names) {
  const permissions = normalizePermissions();
  return names.some((name) => permissions.has(name.toLowerCase()));
}

function canCreate(type) {
  return hasAnyPermission(`${type}:create`);
}

function canReview() {
  return hasAnyPermission(
    "review:read",
    "submissions:review",
    "news:review",
    "expense:review",
    "invoice:review"
  ) || ["finance", "admin"].includes(role());
}

function canReviewType(type) {
  return hasAnyPermission(`${type}:review`);
}

function canManageContent() {
  return hasAnyPermission("content:manage");
}

function canAudit() {
  return hasAnyPermission("audit:read", "admin:audit") || role() === "admin";
}

function templateAvailable(type) {
  const availability = state.session?.documentTemplates;
  return !availability || availability[type] !== false;
}

function availableTypes(scope) {
  const types = ["news", "expense", "invoice"];
  return scope === "review"
    ? types.filter(canReviewType)
    : types.filter(canCreate);
}

function configureAuthenticatedShell() {
  const user = state.session.user || {};
  const displayName = user.name || user.email || t("staff.header.unknownUser");
  elements.userName.textContent = displayName;
  elements.userEmail.textContent = user.email || "";
  elements.userRole.textContent = t(`staff.role.${role()}`);
  elements.userInitial.textContent = displayName.trim().charAt(0).toLocaleUpperCase() || "•";

  document.querySelectorAll('[data-requires="review"]').forEach((element) => {
    element.hidden = !canReview();
  });

  document.querySelectorAll('[data-requires="audit"]').forEach((element) => {
    element.hidden = !canAudit();
  });
  document.querySelectorAll('[data-feature]').forEach((element) => {
    element.hidden = !canCreate(element.dataset.feature);
  });

  document.querySelectorAll('[data-financial-access]').forEach(element => { element.hidden = !state.session?.financialAccess; });
  document.querySelectorAll('[data-requires="content"]').forEach((element) => {
    element.hidden = !canManageContent();
  });
  document.querySelectorAll("[data-nav-group]").forEach((group) => {
    group.hidden = ![...group.querySelectorAll("button")].some((button) => !button.hidden);
  });
  void refreshReviewBadge();
}

function friendlyErrorKey(error) {
  if (!(error instanceof ApiError)) {
    return "staff.errors.unexpected";
  }

  const code = error.code || error.payload?.error || error.message;
  // Gateways may send HTML for these statuses; preserve the actionable cause.
  if (error.status === 401) return "staff.errors.sessionExpired";
  if (error.status === 403) return "staff.errors.forbidden";
  if (error.status === 413) return "staff.errors.fileTooLarge";
  const codeKeys = {
    NEWS_CREATE_FAILED: "staff.errors.newsSaveFailed",
    NEWS_SAVE_FAILED: "staff.errors.newsSaveFailed",
    NEWS_SUBMIT_FAILED: "staff.errors.newsSubmitFailed",
    NEWS_RESPONSE_FAILED: "staff.errors.invalidResponse",
    NEWS_IMAGE_UPLOAD_FAILED: "staff.errors.imageUploadFailed",
    NEWS_SLUG_CONFLICT: "staff.errors.newsSlugConflict",
    GITHUB_NETWORK_ERROR: "staff.errors.newsPublishFailed",
    GITHUB_AUTHENTICATION_FAILED: "staff.errors.newsPublishConfiguration",
    GITHUB_REPOSITORY_NOT_FOUND: "staff.errors.newsPublishConfiguration",
    GITHUB_NEWS_FILE_INVALID: "staff.errors.newsPublishConfiguration",
    GITHUB_DIRECT_COMMIT_REJECTED: "staff.errors.newsPublishDirectCommit",
    GITHUB_RATE_LIMITED: "staff.errors.newsPublishFailed",
    GITHUB_CONFLICT: "staff.errors.newsPublishFailed",
    GITHUB_PUBLISH_FAILED: "staff.errors.newsPublishFailed",
    BLOB_UPLOAD_FAILED: "staff.errors.imageUploadFailed",
    BLOB_NOT_CONFIGURED: "staff.errors.imageUploadFailed",
    BLOB_NOT_FOUND: "staff.errors.imageUploadFailed",
    BLOB_NOT_PRIVATE: "staff.errors.imageUploadFailed",
    BLOB_PATH_MISMATCH: "staff.errors.imageUploadFailed",
    BLOB_READ_FAILED: "staff.errors.imageUploadFailed",
    BLOB_INTEGRITY_FAILED: "staff.errors.imageUploadFailed",
    FILE_SIZE_MISMATCH: "staff.errors.imageUploadFailed",
    FILE_EXTENSION_MISMATCH: "staff.errors.fileType",
    INVALID_API_RESPONSE: "staff.errors.invalidResponse",
    INVALID_ATTACHMENT_RESPONSE: "staff.errors.invalidResponse",
    invalid_submission_response: "staff.errors.invalidResponse",
    missing_submission_id: "staff.errors.invalidResponse",
    invalid_upload_grant: "staff.errors.invalidResponse",
    PRIMARY_ATTACHMENT_REQUIRED: "staff.errors.primaryAttachmentRequired",
    DOCUMENT_TEMPLATE_UNAVAILABLE: "staff.errors.templateUnavailable",
    DOCUMENT_VALIDATION_ERROR: "staff.errors.documentValidation",
    SUBMISSION_DELIVERY_FAILED: "staff.errors.submissionFailed",
    SUBMISSION_IN_PROGRESS: "staff.errors.submissionInProgress",
    SUBMISSION_SCHEMA_NOT_READY: "staff.errors.submissionSchemaNotReady",
    SUBMISSION_DELIVERY_UNCERTAIN: "staff.errors.submissionDeliveryUncertain",
    SUBMISSION_DELIVERY_PENDING: "staff.errors.submissionDeliveryPending",
    FILE_COUNT_LIMIT: "staff.errors.fileCountLimit",
    NEWS_LOCAL_IMAGE_NOT_SAVED: "staff.news.localImageNotSaved",
    AI_UNAVAILABLE: "staff.ai.unavailable",
    AI_PROVIDER_FAILED: "staff.ai.failed",
    AI_EMPTY_RESPONSE: "staff.ai.failed",
    AI_INVALID_RESPONSE: "staff.ai.failed",
    AI_INCOMPLETE_RESPONSE: "staff.ai.incomplete",
    AI_FACT_GUARD_REJECTED: "staff.ai.factsChanged",
    SELF_REVIEW_FORBIDDEN: "staff.errors.selfReview"
  };
  if (codeKeys[code]) return codeKeys[code];
  if (error.status === 0) return "staff.errors.network";
  if (error.status === 400 || error.status === 422) return "staff.errors.validation";
  if (error.status === 401) return "staff.errors.sessionExpired";
  if (error.status === 403) return "staff.errors.forbidden";
  if (error.status === 404) return "staff.errors.notFound";
  if (error.status === 409) return "staff.errors.conflict";
  if (error.status === 413) return "staff.errors.fileTooLarge";
  if (error.status === 415) return "staff.errors.fileType";
  if (error.status === 429) return "staff.errors.rateLimit";
  if (error.status >= 500) return "staff.errors.serverUnavailable";
  return "staff.errors.unexpected";
}

function showToast(key, tone = "info", variables = {}) {
  const toast = document.createElement("div");
  toast.className = `staff-toast staff-toast--${tone}`;
  toast.setAttribute("role", tone === "error" ? "alert" : "status");
  toast.textContent = t(key, variables);
  elements.toastRegion.append(toast);

  window.setTimeout(() => {
    toast.classList.add("is-leaving");
    window.setTimeout(() => toast.remove(), 220);
  }, 4200);
}

function handleError(error, options = {}) {
  if (error instanceof ApiError && error.status === 401 && options.allowSessionReset !== false) {
    showToast("staff.errors.sessionExpired", "error");
    void loadSession();
    return;
  }

  if (state.formType === "news" && renderSubmissionValidation(error)) return;
  showToast(friendlyErrorKey(error), "error");
}

function safeClientError(error) {
  return {
    name: String(error?.name || "Error").slice(0, 80),
    status: Number.isFinite(error?.status) ? error.status : undefined,
    code: String(error instanceof ApiError
      ? error.code || error?.payload?.error || "API_ERROR"
      : "CLIENT_ERROR").slice(0, 80),
    stage: ["database", "response", "upload", "validation", "authentication", "schema", "github"].includes(error?.stage)
      ? error.stage : undefined
  };
}

function handlePreviewError(error) {
  if (error instanceof ApiError) {
    console.error("Staff preview request failed:", safeClientError(error));
    handleError(error);
    return;
  }
  console.error("Staff preview could not be rendered:", safeClientError(error));
  showToast("staff.errors.previewFailed", "error");
}

function handleSubmissionError(error) {
  const code = error instanceof ApiError ? error.code || error.payload?.error : "";
  if (["SUBMISSION_SCHEMA_NOT_READY", "SUBMISSION_DELIVERY_UNCERTAIN", "SUBMISSION_DELIVERY_PENDING"].includes(code)) {
    state.deliveryError = code;
    renderSubmissionDeliveryState();
    return;
  }
  if (renderSubmissionValidation(error)) return;
  if (error instanceof ApiError) {
    console.error("Staff submission request failed:", safeClientError(error));
    handleError(error);
    return;
  }
  console.error("Staff submission could not be completed:", safeClientError(error));
  showToast(friendlyErrorKey(error) === "staff.errors.submissionInProgress"
    ? "staff.errors.submissionInProgress"
    : "staff.errors.submissionFailed", "error");
}

function renderSubmissionDeliveryState() {
  const preview = document.querySelector(".staff-preview-view");
  if (!preview || !state.deliveryError) return;
  preview.querySelector(".staff-delivery-notice")?.remove();
  const notice = document.createElement("section");
  notice.className = "staff-validation-summary staff-delivery-notice";
  notice.setAttribute("role", "alert");
  notice.setAttribute("tabindex", "-1");
  notice.textContent = t(friendlyErrorKey(new ApiError(state.deliveryError, 409, { error: state.deliveryError })));
  preview.querySelector(".staff-preview-canvas")?.before(notice);
  if (["SUBMISSION_DELIVERY_PENDING", "SUBMISSION_DELIVERY_UNCERTAIN"].includes(state.deliveryError)) {
    const selector = state.deliveryError === "SUBMISSION_DELIVERY_UNCERTAIN"
      ? '[data-action="edit-preview"], [data-action="save-preview"], [data-action="submit-preview"]'
      : '[data-action="edit-preview"], [data-action="save-preview"]';
    preview.querySelectorAll(selector).forEach((control) => { control.disabled = true; });
  }
  notice.focus({ preventScroll: true });
  notice.scrollIntoView({ behavior: "smooth", block: "center" });
}

function structuredValidation(error) {
  if (!(error instanceof ApiError) ||
      (![400, 422].includes(error.status) && error.code !== "NEWS_IMAGE_UPLOAD_FAILED")) return null;
  const fields = Array.isArray(error.payload?.fields)
    ? error.payload.fields
      .map((issue) => ({
        field: String(issue?.field || "").slice(0, 180),
        message: state.formType === "news" && error.code === "VALIDATION_ERROR" &&
          ((issue?.field === "registrationUrl" && issue.message === "Registration URL is invalid.") ||
           (issue?.field === "image" && issue.message === "Image URL is invalid."))
          ? t(issue.field === "registrationUrl" ? "staff.errors.registrationUrlInvalid" : "staff.errors.imageUrlInvalid")
          : String(issue?.message || "").trim().slice(0, 500)
      }))
      .filter((issue) => issue.field || issue.message)
    : [];
  if (!fields.length) return null;
  return {
    message: String(error.payload?.message || t("staff.errors.documentValidation")).trim().slice(0, 500),
    fields
  };
}

function renderSubmissionValidation(error) {
  const validation = structuredValidation(error);
  if (!validation) return false;
  const form = document.getElementById("submissionForm");
  if (form && state.formType === "news" &&
      validation.fields.some((issue) => document.getElementById(validationControlId("news", issue.field)))) {
    form.querySelectorAll('[aria-invalid="true"]').forEach(clearControlValidation);
    state.validationIssues = validation.fields;
    applyFormValidationIssues(state.formType);
    return true;
  }
  const preview = document.querySelector(".staff-preview-view");
  if (!preview) return false;
  preview.querySelector(".staff-validation-summary")?.remove();
  state.validationIssues = validation.fields;
  const summary = document.createElement("section");
  summary.className = "staff-validation-summary";
  summary.setAttribute("role", "alert");
  summary.setAttribute("tabindex", "-1");

  const heading = document.createElement("strong");
  heading.textContent = validation.message;
  summary.append(heading);
  const list = document.createElement("ul");
  validation.fields.forEach((issue) => {
    const item = document.createElement("li");
    item.textContent = issue.message || t("staff.errors.validation");
    list.append(item);
  });
  summary.append(list);

  const edit = document.createElement("button");
  edit.className = "staff-button staff-button--ghost";
  edit.type = "button";
  edit.dataset.action = "edit-preview";
  edit.textContent = t("staff.errors.correctFields");
  summary.append(edit);
  preview.querySelector(".staff-preview-canvas")?.before(summary);
  summary.focus({ preventScroll: true });
  summary.scrollIntoView({ behavior: "smooth", block: "center" });
  return true;
}

function validationControlId(type, field) {
  const direct = {
    expense: {
      project: "expenseProject",
      person: "expenseReimbursementRecipient",
      reimbursementRecipientEmail: "expenseReimbursementRecipient",
      email: "expenseContactEmail",
      accountHolder: "expenseAccountHolder",
      iban: "expenseIban",
      claimantRole: "expenseClaimantRole",
      expenseCategory: "expenseCategory",
      fundingSource: "expenseFundingSource",
      date: "expenseDate",
      location: "expenseLocation",
      activity: "expenseActivity",
      goal: "expensePurpose",
      result: "expenseResult",
      participants: "expenseParticipants",
      amount: "expenseItemAmount0",
      attachments: "expensePrimaryDocument"
    },
    invoice: {
      invoiceNumber: "invoiceNumber",
      client: "invoiceClient",
      registrationCode: "invoiceRegistrationCode",
      address: "invoiceAddress",
      invoiceDate: "invoiceDate",
      dueDate: "invoiceDueDate",
      project: "invoiceProject",
      amount: "invoiceUnitPrice0"
    },
    news: {
      slug: "newsSlug",
      title: "newsTitle",
      date: "newsDate",
      summary: "newsSummary",
      content: "newsContent",
      author: "newsAuthor",
      registrationUrl: "newsRegistrationUrl",
      image: "newsImage",
      mainImageAttachmentId: "newsMainImage",
      additionalImageAttachmentIds: "newsAdditionalImages"
    }
  };
  if (direct[type]?.[field]) return direct[type][field];
  const link = /^links\.(\d+)\.(label|url)$/.exec(field);
  if (type === "news" && link) {
    const row = document.querySelectorAll('[data-line-item="news-link"]')[Number(link[1])];
    return row?.querySelector(`[id^="newsLink${link[2] === "label" ? "Label" : "Url"}"]`)?.id || "";
  }
  const item = /^items\.(\d+)\.(.+)$/.exec(field);
  if (!item) return "";
  const index = item[1];
  const prefixes = type === "expense"
    ? {
      date: "expenseItemDate",
      documentNumber: "expenseDocumentNumber",
      vendor: "expenseVendor",
      description: "expenseItemDescription",
      amount: "expenseItemAmount"
    }
    : {
      description: "invoiceItemDescription",
      quantity: "invoiceQuantity",
      unitPrice: "invoiceUnitPrice"
    };
  return prefixes[item[2]] ? `${prefixes[item[2]]}${index}` : "";
}

function applyFormValidationIssues(type) {
  if (!state.validationIssues.length) return;
  let firstControl = null;
  state.validationIssues.forEach((issue, index) => {
    const control = document.getElementById(validationControlId(type, issue.field));
    if (!control) return;
    firstControl ||= control;
    const descriptionId = `staffServerValidation${index}`;
    control.setAttribute("aria-invalid", "true");
    control.setAttribute("aria-describedby", descriptionId);
    const container = control.closest(".staff-field, .staff-file-field");
    container?.classList.add("staff-field--invalid");
    container?.querySelector(".staff-field-error")?.remove();
    if (container && issue.message) {
      const message = document.createElement("small");
      message.id = descriptionId;
      message.className = "staff-field-error";
      message.textContent = issue.message;
      container.append(message);
    }
  });
  if (firstControl) {
    firstControl.focus({ preventScroll: true });
    firstControl.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function clearControlValidation(control) {
  control?.setCustomValidity?.("");
  if (!control?.matches?.("[aria-invalid='true']")) return;
  const container = control.closest(".staff-field, .staff-file-field");
  control.removeAttribute("aria-invalid");
  control.removeAttribute("aria-describedby");
  container?.classList.remove("staff-field--invalid");
  container?.querySelector(".staff-field-error")?.remove();
  if (state.formType === "news") {
    state.validationIssues = state.validationIssues.filter((issue) => validationControlId("news", issue.field) !== control.id);
  }
}

function setBusy(button, busy, key = "staff.common.working") {
  if (!button) return;

  if (busy) {
    button.dataset.previousHtml = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="staff-button-spinner" aria-hidden="true"></span><span>${escapeHtml(t(key))}</span>`;
  } else {
    button.disabled = false;

    if (button.dataset.previousHtml) {
      button.innerHTML = button.dataset.previousHtml;
      delete button.dataset.previousHtml;
    }
  }
}

function beginFormOperation(button, key) {
  state.formOperation = true;
  const controls = [...elements.shell.querySelectorAll("button, input, select, textarea")]
    .map((control) => ({ control, disabled: control.disabled }));
  setBusy(button, true, key);
  controls.forEach(({ control }) => { control.disabled = true; });
  elements.viewRoot.setAttribute("aria-busy", "true");
  return () => {
    state.formOperation = false;
    setBusy(button, false);
    controls.forEach(({ control, disabled }) => { control.disabled = disabled; });
    elements.viewRoot.removeAttribute("aria-busy");
    renderSubmissionDeliveryState();
  };
}

function pageHeader({ eyebrow, title, description = "", backView = "" }) {
  return `
    <header class="staff-view-header">
      <div class="staff-view-heading">
        ${backView ? `
          <button class="staff-back-button" type="button" data-action="navigate" data-view="${escapeHtml(backView)}">
            <span aria-hidden="true">←</span>
            <span>${escapeHtml(t("staff.common.back"))}</span>
          </button>
        ` : ""}
        <span class="staff-eyebrow">${escapeHtml(t(eyebrow))}</span>
        <h1>${escapeHtml(t(title))}</h1>
        ${description ? `<p>${escapeHtml(t(description))}</p>` : ""}
      </div>
    </header>
  `;
}

function renderLoading(key = "staff.common.loading") {
  elements.viewRoot.innerHTML = `
    <div class="staff-inline-loading" role="status">
      <span class="staff-loader" aria-hidden="true"></span>
      <p>${escapeHtml(t(key))}</p>
    </div>
  `;
}

function setActiveNavigation(view) {
  const navView = ["form", "preview", "detail"].includes(view) ? "mine" : view;
  const navType = view === "financial" ? state.financialKind : ["form", "preview"].includes(view) ? state.formType
    : view === "detail" ? state.current?.type : state.listType;

  document.querySelectorAll("[data-action='navigate'][data-view]").forEach((button) => {
    const active = button.dataset.view === navView &&
      (button.dataset.type || "") === (["mine", "financial"].includes(navView) ? navType || "" : "");
    button.classList.toggle("is-active", active);

    if (active) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  });
}

function focusMain() {
  window.requestAnimationFrame(() => elements.main?.focus({ preventScroll: true }));
}

async function loadSession() {
  showOnly("boot");
  state.view = "boot";

  try {
    const session = await api.session();

    if (!session?.authenticated) {
      const authError = new URLSearchParams(window.location.search).get("auth");
      if (["denied", "failed", "expired", "unavailable"].includes(authError)) {
        state.session = null;
        setCsrfToken("");
        showOnly("denied");
        state.view = "denied";
        elements.deniedMessage.textContent = t(`staff.auth.${authError}`);
        return;
      }
      state.session = null;
      setCsrfToken("");
      elements.loginButton.href = loginUrlForCurrentPage(session?.loginUrl);
      showOnly("login");
      state.view = "login";
      applyTranslations(elements.login);
      return;
    }

    if (!session.user?.email) {
      showOnly("denied");
      state.view = "denied";
      return;
    }

    state.session = session;
    setCsrfToken(session.csrfToken);
    configureAuthenticatedShell();
    showOnly("shell");
    const params = new URLSearchParams(window.location.search);
    const submissionId = params.get("submission");
    const requestedScope = params.get("scope") === "review" ? "review" : "mine";
    if (submissionId && (requestedScope !== "review" || canReview())) {
      await navigate("detail", { id: submissionId, scope: requestedScope });
    } else {
      await navigate("home");
    }
  } catch (error) {
    showOnly("denied");
    state.view = "denied";
    elements.deniedMessage.textContent = t(friendlyErrorKey(error));
  }
}

function releaseObjectUrls() {
  state.objectUrls.forEach((url) => URL.revokeObjectURL(url));
  state.objectUrls = [];
}

function resetFormState() {
  releaseObjectUrls();
  state.pendingFiles = new Map();
  state.localNewsFile = null;
  state.localNewsImage = null;
  state.uploadedFiles = new Set();
  state.rowUploadLinks = new Map();
  state.formType = null;
  state.editingId = null;
  state.createRequestKey = null;
  state.preview = null;
  state.lastSubmitted = null;
  state.previewing = false;
  state.submitting = false;
  state.submissionAttempted = false;
  state.deliveryError = null;
  state.validationIssues = [];
}

// Mobile "More" menu: a copy of the visible desktop sidebar items, so both
// navigations always offer the same views with the same permission checks.
function moreMenuOpen() {
  return !document.getElementById("moreMenu")?.hidden;
}

function closeMoreMenu({ focusButton = false } = {}) {
  const menu = document.getElementById("moreMenu");
  const button = document.getElementById("moreMenuButton");
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  button?.setAttribute("aria-expanded", "false");
  if (focusButton) button?.focus();
}

function openMoreMenu() {
  const menu = document.getElementById("moreMenu");
  const list = menu?.querySelector("[data-more-list]");
  const sidebar = document.querySelector(".staff-sidebar-nav");
  if (!menu || !list || !sidebar) return;
  list.replaceChildren();
  let loose = null;
  for (const node of sidebar.children) {
    if (node.hidden) continue;
    const copy = node.cloneNode(true);
    copy.querySelectorAll("[hidden]").forEach((element) => element.remove());
    copy.querySelectorAll("[id]").forEach((element) => element.removeAttribute("id"));
    copy.removeAttribute("aria-labelledby");
    copy.removeAttribute("role");
    // Ungrouped items (home, my submissions) share one column on tablets.
    if (copy.classList.contains("staff-nav-button")) {
      if (!loose) {
        loose = document.createElement("div");
        loose.className = "staff-nav-group";
        list.append(loose);
      }
      loose.append(copy);
    } else {
      loose = null;
      list.append(copy);
    }
  }
  menu.hidden = false;
  document.getElementById("moreMenuButton")?.setAttribute("aria-expanded", "true");
  list.querySelector("button")?.focus();
}

async function navigate(view, options = {}) {
  closeMoreMenu();
  elements.userMenu.hidden = true;
  elements.userMenuButton.setAttribute("aria-expanded", "false");

  if (!["form", "preview", "detail"].includes(view) && options.keepFormState !== true) {
    resetFormState();
  }

  if (view === "review" && !canReview()) {
    showToast("staff.errors.forbidden", "error");
    return;
  }

  if (view === "audit" && !canAudit()) {
    showToast("staff.errors.forbidden", "error");
    return;
  }

  state.view = view;
  if (view === "financial") state.financialKind = options.type || "";
  setActiveNavigation(view);

  if (view === "home") {
    renderHome();
  } else if (view === "resignation") {
    const { mountResignation } = await import('./resignation.js');
    if (state.view !== 'resignation') return;
    await mountResignation(elements.viewRoot, { user: state.session.user });
  } else if (view === "financial") {
    if (!state.session?.financialAccess) return;
    const { mountFinancial } = await import('./financial.js');
    if (state.view !== "financial") return;
    await mountFinancial(elements.viewRoot, { kind: state.financialKind });
  } else if (view === "partners" || view === "media" || view === "site-content") {
    if (!canManageContent()) {
      showToast("staff.errors.forbidden", "error");
      return;
    }
    const { mountContent } = await import("./content.js");
    if (state.view !== view) return;
    await mountContent(elements.viewRoot, { view });
  } else if (view === "mine") {
    await renderList("mine", options.type || "");
  } else if (view === "review") {
    await renderList("review", options.type || "");
  } else if (view === "audit") {
    await renderAudit();
  } else if (view === "detail" && options.id) {
    await renderDetail(options.id, options.scope || "mine");
  }

  focusMain();
}

function homeCard({ type, icon, title, text }) {
  if (!canCreate(type)) return "";

  return `
    <button class="staff-action-card staff-action-card--${escapeHtml(type)}" type="button" data-action="start-form" data-type="${escapeHtml(type)}">
      <span class="staff-action-icon" aria-hidden="true">${icon}</span>
      <span class="staff-action-copy">
        <strong>${escapeHtml(t(title))}</strong>
        <small>${escapeHtml(t(text))}</small>
      </span>
      <span class="staff-action-arrow" aria-hidden="true">→</span>
    </button>
  `;
}

function renderHome() {
  const firstName = String(state.session?.user?.name || "").trim().split(/\s+/)[0] || "";
  elements.viewRoot.innerHTML = `
    <section class="staff-home">
      <header class="staff-home-intro">
        <div>
          <span class="staff-eyebrow">${escapeHtml(t("staff.home.eyebrow"))}</span>
          <h1>${escapeHtml(t("staff.home.greeting", { name: firstName }))}</h1>
          <p>${escapeHtml(t("staff.home.description"))}</p>
        </div>
        <div class="staff-home-status">
          <span aria-hidden="true">✓</span>
          <p>
            <strong>${escapeHtml(t("staff.home.signedIn"))}</strong>
            <small>${escapeHtml(state.session?.user?.email || "")}</small>
          </p>
        </div>
      </header>

      <section aria-labelledby="quickActionsTitle">
        <div class="staff-section-heading">
          <div>
            <span>${escapeHtml(t("staff.home.quickEyebrow"))}</span>
            <h2 id="quickActionsTitle">${escapeHtml(t("staff.home.quickTitle"))}</h2>
          </div>
        </div>
        <div class="staff-action-grid">
          ${state.session?.financialAccess ? `<button class="staff-action-card staff-action-card--invoice" type="button" data-action="navigate" data-view="financial" data-type="invoice"><span class="staff-action-icon" aria-hidden="true">€</span><span class="staff-action-copy"><strong>Arved</strong><small>Koosta ja saada arveid.</small></span><span class="staff-action-arrow" aria-hidden="true">→</span></button>
          <button class="staff-action-card" type="button" data-action="navigate" data-view="financial" data-type="quotation"><span class="staff-action-icon" aria-hidden="true">▤</span><span class="staff-action-copy"><strong>Hinnapakkumised</strong><small>Koosta ja saada hinnapakkumisi.</small></span><span class="staff-action-arrow" aria-hidden="true">→</span></button>` : ''}
          ${homeCard({
            type: "expense",
            icon: "€",
            title: "staff.home.addExpense",
            text: "staff.home.addExpenseText"
          })}
          <button class="staff-action-card staff-action-card--mine" type="button" data-action="navigate" data-view="mine">
            <span class="staff-action-icon" aria-hidden="true">▤</span>
            <span class="staff-action-copy">
              <strong>${escapeHtml(t("staff.home.mySubmissions"))}</strong>
              <small>${escapeHtml(t("staff.home.mySubmissionsText"))}</small>
            </span>
            <span class="staff-action-arrow" aria-hidden="true">→</span>
          </button>
          ${homeCard({
            type: "news",
            icon: "✦",
            title: "staff.home.addNews",
            text: "staff.home.addNewsText"
          })}
          ${canCreate("invoice") ? '<button class="staff-action-card staff-action-card--archive" type="button" data-action="navigate" data-view="mine" data-type="invoice"><span class="staff-action-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9m-9 4h4"/></svg></span><span class="staff-action-copy"><strong>Varasemad arved</strong><small>Vaata ja halda varem koostatud arveid.</small></span><span class="staff-action-arrow" aria-hidden="true">→</span></button>' : ''}
          <button class="staff-action-card staff-action-card--departure" type="button" data-action="navigate" data-view="resignation"><span class="staff-action-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5m5-12 4 4-4 4m-6-4h10"/></svg></span><span class="staff-action-copy"><strong>Lahkumisavaldus</strong><small>Koosta organisatsioonist lahkumise või rollist loobumise avaldus.</small></span><span class="staff-action-arrow" aria-hidden="true">→</span></button>
        </div>
        ${availableTypes("mine").some((type) => ["expense", "invoice"].includes(type) && !templateAvailable(type)) ? `
          <aside class="staff-template-warning" role="status">
            <span aria-hidden="true">!</span>
            <p>${escapeHtml(t("staff.templates.configure"))}</p>
          </aside>
        ` : ""}
      </section>

      <section class="staff-recent" aria-labelledby="recentTitle">
        <div class="staff-section-heading">
          <div>
            <span>${escapeHtml(t("staff.home.recentEyebrow"))}</span>
            <h2 id="recentTitle">${escapeHtml(t("staff.home.recentTitle"))}</h2>
          </div>
          <button class="staff-text-button" type="button" data-action="navigate" data-view="mine">
            ${escapeHtml(t("staff.common.viewAll"))}<span aria-hidden="true">→</span>
          </button>
        </div>
        <div id="recentSubmissions" class="staff-list-compact">
          <div class="staff-inline-loading staff-inline-loading--small" role="status">
            <span class="staff-loader" aria-hidden="true"></span>
            <p>${escapeHtml(t("staff.common.loading"))}</p>
          </div>
        </div>
      </section>
    </section>
  `;
  void loadRecentSubmissions();
}

function extractList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.submissions)) return payload.submissions;
  if (Array.isArray(payload?.items)) return payload.items;
  return [];
}

function extractSubmission(payload) {
  if (payload?.submission && typeof payload.submission === "object") return payload.submission;
  if (payload?.item && typeof payload.item === "object") return payload.item;
  return payload && typeof payload === "object" ? payload : null;
}

function normalizeSubmission(record) {
  if (!record || typeof record !== "object") return null;
  return {
    ...record,
    type: record.type || record.kind || "unknown",
    status: record.status || "DRAFT",
    data: record.data && typeof record.data === "object"
      ? record.data
      : record.payload && typeof record.payload === "object"
        ? record.payload
        : {}
  };
}

function submissionTitle(record) {
  const data = record.data || {};

  if (record.type === "news") return data.title || t("staff.news.untitled");
  if (record.type === "expense") return data.project || data.person || t("staff.expense.untitled");
  if (record.type === "invoice") return data.client || data.invoiceNumber || t("staff.invoice.untitled");
  return t("staff.common.untitled");
}

function submissionCard(record, scope = "mine", compact = false) {
  const item = normalizeSubmission(record);
  if (!item) return "";
  const updated = item.updatedAt || item.createdAt;

  return `
    <button
      class="staff-submission-card${compact ? " staff-submission-card--compact" : ""}"
      type="button"
      data-action="open-submission"
      data-id="${escapeHtml(item.id || "")}"
      data-scope="${escapeHtml(scope)}"
    >
      <span class="staff-type-icon staff-type-icon--${escapeHtml(item.type)}" aria-hidden="true">
        ${item.type === "news" ? "✦" : item.type === "expense" ? "€" : "↗"}
      </span>
      <span class="staff-submission-copy">
        <span class="staff-submission-topline">
          <small>${escapeHtml(t(typeKey(item.type)))}</small>
          <span class="staff-status staff-status--${escapeHtml(String(item.status).toLowerCase())}">${escapeHtml(t(statusKey(item.status)))}</span>
        </span>
        <strong>${escapeHtml(submissionTitle(item))}</strong>
        ${item.type === "expense" ? `<small>${escapeHtml([
          item.id ? `KA-${String(item.id).slice(0, 8).toUpperCase()}` : "",
          item.data?.person || item.reimbursementRecipientName || "",
          Number(item.data?.amount) > 0 ? formatMoney(Number(item.data.amount)) : ""
        ].filter(Boolean).join(" · "))}</small>` : ""}
        <small>${escapeHtml(t("staff.list.updated", { date: formatDateTime(updated) }))}</small>
      </span>
      <span class="staff-submission-arrow" aria-hidden="true">→</span>
    </button>
  `;
}

async function loadRecentSubmissions() {
  const target = document.getElementById("recentSubmissions");
  if (!target) return;

  try {
    const payload = await api.listSubmissions({ scope: "mine" });
    const items = extractList(payload).map(normalizeSubmission).filter(Boolean).slice(0, 4);

    if (!document.body.contains(target)) return;

    target.innerHTML = items.length
      ? items.map((item) => submissionCard(item, "mine", true)).join("")
      : emptyState("staff.home.emptyTitle", "staff.home.emptyText", "small");
  } catch (error) {
    if (document.body.contains(target)) {
      target.innerHTML = inlineError("staff.errors.listLoad");
    }
  }
}

async function refreshReviewBadge() {
  const badge = document.getElementById("reviewBadge");
  if (!badge || !canReview()) {
    if (badge) badge.hidden = true;
    return;
  }
  try {
    const payload = await api.listSubmissions({ scope: "review" });
    const count = extractList(payload).length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
  } catch {
    badge.hidden = true;
  }
}

function emptyState(titleKey, textKey, size = "") {
  return `
    <div class="staff-empty-state${size ? ` staff-empty-state--${size}` : ""}">
      <span class="staff-empty-symbol" aria-hidden="true">○</span>
      <h2>${escapeHtml(t(titleKey))}</h2>
      <p>${escapeHtml(t(textKey))}</p>
    </div>
  `;
}

function inlineError(key) {
  return `
    <div class="staff-inline-error" role="alert">
      <span aria-hidden="true">!</span>
      <p>${escapeHtml(t(key))}</p>
      <button type="button" data-action="reload-view">${escapeHtml(t("staff.common.tryAgain"))}</button>
    </div>
  `;
}

async function renderList(scope, type = "", stage = "") {
  state.listScope = scope;
  const review = scope === "review";
  const filterTypes = availableTypes(scope);
  if (type && !filterTypes.includes(type)) type = "";
  // Finance: approved expense reports waiting for a recorded payment.
  const paymentStage = review && stage === "payment" && filterTypes.includes("expense");
  state.listType = type;
  setActiveNavigation(scope);

  elements.viewRoot.innerHTML = `
    <section class="staff-list-view">
      ${pageHeader({
        eyebrow: review ? "staff.list.reviewEyebrow" : "staff.list.mineEyebrow",
        title: review ? "staff.list.reviewTitle" : type ? typeKey(type) : "staff.list.mineTitle",
        description: review ? "staff.list.reviewDescription" : "staff.list.mineDescription"
      })}

      ${!review && type && canCreate(type) ? `
        <button class="staff-button staff-button--primary" type="button" data-action="start-form" data-type="${escapeHtml(type)}">
          ${escapeHtml(t(`staff.home.add${type.charAt(0).toUpperCase() + type.slice(1)}`))}
        </button>` : ""}

      <div class="staff-filter-row" role="group" aria-label="${escapeHtml(t("staff.list.filterLabel"))}">
        ${["", ...filterTypes].map((value) => `
          <button
            class="staff-filter-button${value === type && !paymentStage ? " is-active" : ""}"
            type="button"
            data-action="filter-submissions"
            data-type="${escapeHtml(value)}"
          >${escapeHtml(t(value ? typeKey(value) : "staff.list.allTypes"))}</button>
        `).join("")}
        ${review && filterTypes.includes("expense") ? `
          <button class="staff-filter-button${paymentStage ? " is-active" : ""}" type="button"
            data-action="filter-submissions" data-type="expense" data-stage="payment"
          >${escapeHtml(t("staff.list.paymentStage"))}</button>` : ""}
      </div>

      <label class="staff-field staff-list-search" for="submissionSearch">
        <span class="staff-field-label"><span>${escapeHtml(t("staff.list.search"))}</span></span>
        <input id="submissionSearch" type="search" autocomplete="off" data-list-search>
      </label>

      <div id="submissionList" class="staff-submission-list">
        <div class="staff-inline-loading" role="status">
          <span class="staff-loader" aria-hidden="true"></span>
          <p>${escapeHtml(t("staff.common.loading"))}</p>
        </div>
      </div>
    </section>
  `;

  try {
    const payload = await api.listSubmissions({ scope, type, stage: paymentStage ? "payment" : "" });
    const items = extractList(payload).map(normalizeSubmission).filter(Boolean);
    const target = document.getElementById("submissionList");

    if (!target || state.view !== scope) return;

    target.innerHTML = items.length
      ? items.map((item) => submissionCard(item, scope)).join("")
      : emptyState(
          review ? "staff.list.reviewEmptyTitle" : "staff.list.mineEmptyTitle",
          review ? "staff.list.reviewEmptyText" : "staff.list.mineEmptyText"
        );
  } catch (error) {
    const target = document.getElementById("submissionList");
    if (target) target.innerHTML = inlineError("staff.errors.listLoad");
  }
}

function field({
  id,
  name = id,
  label,
  value = "",
  type = "text",
  required = false,
  placeholder = "",
  hint = "",
  wide = false,
  min = "",
  max = "",
  maxLength = "",
  step = "",
  inputmode = "",
  ai = null,
  rows = 5,
  autocomplete = "off",
  requiredMessage = "",
  invalidMessage = ""
}) {
  const attributes = [
    `id="${escapeHtml(id)}"`,
    `name="${escapeHtml(name)}"`,
    `type="${escapeHtml(type)}"`,
    `value="${escapeHtml(value)}"`,
    `autocomplete="${escapeHtml(autocomplete)}"`,
    required ? "required" : "",
    requiredMessage ? `data-required-message="${escapeHtml(t(requiredMessage))}"` : "",
    invalidMessage ? `data-invalid-message="${escapeHtml(t(invalidMessage))}"` : "",
    placeholder ? `placeholder="${escapeHtml(t(placeholder))}"` : "",
    min !== "" ? `min="${escapeHtml(min)}"` : "",
    max !== "" ? `max="${escapeHtml(max)}"` : "",
    maxLength !== "" ? `maxlength="${escapeHtml(maxLength)}"` : "",
    step !== "" ? `step="${escapeHtml(step)}"` : "",
    inputmode ? `inputmode="${escapeHtml(inputmode)}"` : ""
  ].filter(Boolean).join(" ");

  const control = type === "textarea"
    ? `<textarea ${attributes.replace(`type="${escapeHtml(type)}" value="${escapeHtml(value)}" `, "")} rows="${rows}">${escapeHtml(value)}</textarea>`
    : `<input ${attributes}>`;

  return `
    <label class="staff-field${wide ? " staff-field--wide" : ""}" for="${escapeHtml(id)}">
      <span class="staff-field-label">
        <span>${escapeHtml(t(label))}${required ? `<span aria-hidden="true"> *</span>` : ""}</span>
        ${ai ? aiButton(id, ai.field, ai.mode) : ""}
      </span>
      ${control}
      ${hint ? `<small>${escapeHtml(t(hint))}</small>` : ""}
    </label>
  `;
}

function aiButton(targetId, fieldName, mode = "fix_language") {
  if (!state.session?.aiAvailable) return "";

  return `
    <button
      class="staff-ai-button"
      type="button"
      data-action="open-ai"
      data-target="${escapeHtml(targetId)}"
      data-field="${escapeHtml(fieldName)}"
      data-mode="${escapeHtml(mode)}"
    >
      <span aria-hidden="true">✦</span>
      <span>${escapeHtml(t("staff.ai.improve"))}</span>
    </button>
  `;
}

function selectField({
  id, label, value = "", options, required = false, wide = false, hint = "", requiredMessage = ""
}) {
  return `
    <label class="staff-field${wide ? " staff-field--wide" : ""}" for="${escapeHtml(id)}">
      <span class="staff-field-label"><span>${escapeHtml(t(label))}${required ? `<span aria-hidden="true"> *</span>` : ""}</span></span>
      <select id="${escapeHtml(id)}" name="${escapeHtml(id)}"${required ? " required" : ""}${requiredMessage ? ` data-required-message="${escapeHtml(t(requiredMessage))}"` : ""}>
        ${options.map((option) => `
          <option value="${escapeHtml(option.value)}"${String(option.value) === String(value) ? " selected" : ""}>
            ${escapeHtml(option.labelText ?? t(option.label))}
          </option>
        `).join("")}
      </select>
      ${hint ? `<small>${escapeHtml(t(hint))}</small>` : ""}
    </label>
  `;
}

function checkboxField({ id, label, checked = false, hint = "" }) {
  return `
    <label class="staff-checkbox staff-field--wide" for="${escapeHtml(id)}">
      <input id="${escapeHtml(id)}" name="${escapeHtml(id)}" type="checkbox"${checked ? " checked" : ""}>
      <span class="staff-checkbox-mark" aria-hidden="true"></span>
      <span>
        <strong>${escapeHtml(t(label))}</strong>
        ${hint ? `<small>${escapeHtml(t(hint))}</small>` : ""}
      </span>
    </label>
  `;
}

function fileField({ id, label, group, accept, multiple = false, hint }) {
  const count = state.pendingFiles.get(group)?.length || 0;
  return `
    <label class="staff-file-field staff-field--wide" for="${escapeHtml(id)}">
      <span class="staff-file-icon" aria-hidden="true">＋</span>
      <span class="staff-file-copy">
        <strong>${escapeHtml(t(label))}</strong>
        <small>${escapeHtml(count
          ? t("staff.files.selectedCount", { count })
          : t(hint))}</small>
      </span>
      <input
        id="${escapeHtml(id)}"
        type="file"
        accept="${escapeHtml(accept)}"
        data-file-group="${escapeHtml(group)}"
        ${multiple ? "multiple" : ""}
      >
      <span class="staff-file-action">${escapeHtml(t("staff.files.choose"))}</span>
    </label>
  `;
}

function reviewBanner(record) {
  const reviews = Array.isArray(record?.reviews) ? record.reviews : [];
  const latest = reviews.find((entry) => entry?.comment);
  const directComment = record?.reviewComment || record?.latestReview?.comment;
  const comment = directComment || latest?.comment;

  if (!comment) return "";

  return `
    <aside class="staff-review-banner" role="status">
      <span class="staff-review-banner-icon" aria-hidden="true">↩</span>
      <div>
        <strong>${escapeHtml(t("staff.review.returnedTitle"))}</strong>
        <p>${escapeHtml(comment)}</p>
      </div>
    </aside>
  `;
}

function localNewsImagePath(value) {
  if (!value) return "";
  try {
    const url = new URL(value, window.location.origin);
    return url.origin === window.location.origin && !url.search && !url.hash &&
      /^\/assets\/news\/uploads\/news-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/.test(url.pathname)
      ? url.pathname : "";
  } catch {
    return "";
  }
}

function localNewsImageField(data) {
  const path = localNewsImagePath(data.image);
  return `
    <label class="staff-file-field staff-field--wide" for="newsLocalImage">
      <span class="staff-file-icon" aria-hidden="true">＋</span>
      <span class="staff-file-copy">
        <strong>${escapeHtml(t("staff.news.localImage"))}</strong>
        <small>${escapeHtml(state.localNewsFile?.name || t("staff.news.localImageHint"))}</small>
      </span>
      <input id="newsLocalImage" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.bmp,image/jpeg,image/png,image/webp,image/gif,image/bmp">
      <span class="staff-file-action">${escapeHtml(t("staff.files.choose"))}</span>
    </label>
    <div class="staff-field staff-field--wide">
      <div>
        <button class="staff-button staff-button--ghost" type="button" data-action="save-news-local-image">${escapeHtml(t("staff.news.localImageSave"))}</button>
        <button class="staff-button staff-button--ghost" type="button" data-action="clear-news-local-image">${escapeHtml(t("staff.news.localImageClear"))}</button>
      </div>
      <small id="newsLocalImageStatus" role="status">${escapeHtml(path
        ? t("staff.news.localImageSaved", { path }) : t("staff.news.localImageInstructions"))}</small>
    </div>
  `;
}

function updateLocalNewsImageSelection() {
  const input = document.getElementById("newsLocalImage");
  const copy = input?.closest(".staff-file-field")?.querySelector(".staff-file-copy small");
  if (copy) copy.textContent = state.localNewsFile?.name || t("staff.news.localImageHint");
}

async function saveLocalNewsImage(button) {
  if (state.formType !== "news") return;
  const file = state.localNewsFile;
  if (!file) return showToast("staff.news.localImageChoose", "error");
  const queued = state.pendingFiles.get("news-main")?.[0];
  if ((queued && (!state.localNewsImage || state.uploadedFiles.has(fileFingerprint(queued)))) ||
      state.current?.attachments?.some((entry) => entry.kind === "primary")) {
    return showToast("staff.news.localImageConflict", "error");
  }
  if (typeof window.showDirectoryPicker !== "function") {
    return showToast("staff.news.localImageUnsupported", "error");
  }
  const finishOperation = beginFormOperation(button, "staff.news.localImageSaving");
  try {
    // Open the picker within the click gesture, before asynchronous image decoding.
    const directory = await window.showDirectoryPicker({ id: "news-images", mode: "readwrite" });
    const prepared = await prepareNewsImage(file);
    const saved = await saveNewsImageToDirectory(directory, prepared);
    state.localNewsImage = { path: saved.path, blob: prepared.blob };
    // A local copy is not a deployed asset. Persist the prepared image through
    // the same private Blob upload as the main-image picker when saving.
    state.pendingFiles.set("news-main", [new File([prepared.blob], saved.filename, {
      type: prepared.blob.type
    })]);
    state.localNewsFile = null;
    document.getElementById("newsLocalImage").value = "";
    document.getElementById("newsImage").value = new URL(saved.path, window.location.origin).href;
    updateLocalNewsImageSelection();
    document.getElementById("newsLocalImageStatus").textContent = t("staff.news.localImageSaved", { path: saved.path });
    showToast("staff.news.localImageSaved", "success", { path: saved.path });
  } catch (error) {
    if (error.name !== "AbortError") {
      const keys = {
        "unsupported-image": "staff.news.localImageInvalid",
        "invalid-image": "staff.news.localImageInvalid",
        "image-too-large": "staff.news.localImageTooLarge",
        "browser-unsupported": "staff.news.localImageUnsupported",
        "folder-invalid": "staff.news.localImageFolder"
      };
      showToast(keys[error.code] || (["NotAllowedError", "SecurityError"].includes(error.name)
        ? "staff.news.localImagePermission" : "staff.news.localImageFailed"), "error");
    }
  } finally {
    finishOperation();
  }
}

function newsForm(data) {
  const links = Array.isArray(data.links) && data.links.length
    ? data.links
    : data.registrationUrl ? [{ label: t("staff.news.legacyRegistrationLabel"), url: data.registrationUrl }] : [];
  return `
    <input id="newsRegistrationUrl" type="hidden" value="">
    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>01</span>
        <div>
          <h2>${escapeHtml(t("staff.news.basicSection"))}</h2>
          <p>${escapeHtml(t("staff.news.basicSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${field({ id: "newsTitle", label: "staff.news.title", value: data.title, required: true, maxLength: 180, wide: true, placeholder: "staff.news.titlePlaceholder", ai: { field: "news.title", mode: "news" } })}
        ${field({ id: "newsSlug", label: "staff.news.slug", value: data.slug || data.id, placeholder: "staff.news.slugPlaceholder", hint: "staff.news.slugHint" })}
        ${field({ id: "newsDate", label: "staff.news.date", value: data.date, type: "date" })}
        ${selectField({
          id: "newsCategory",
          label: "staff.news.category",
          value: data.category || "initiatives",
          options: ["achievements", "events", "initiatives", "opportunities"].map((value) => ({
            value,
            label: `news.categories.${value}`
          }))
        })}
        ${field({ id: "newsProject", label: "staff.news.project", value: data.project, placeholder: "staff.news.projectPlaceholder" })}
        ${field({ id: "newsAuthor", label: "staff.news.author", value: data.author ?? state.session?.user?.name, autocomplete: "name" })}
        ${field({ id: "newsAuthorRole", label: "staff.news.authorRole", value: data.authorRole, placeholder: "staff.news.authorRolePlaceholder" })}
        ${field({ id: "newsSummary", label: "staff.news.summary", value: data.summary || data.excerpt, type: "textarea", maxLength: 600, rows: 4, wide: true, placeholder: "staff.news.summaryPlaceholder", ai: { field: "news.summary", mode: "news" } })}
      </div>
    </section>

    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>03</span>
        <div>
          <h2>${escapeHtml(t("staff.news.linksSection"))}</h2>
          <p>${escapeHtml(t("staff.news.linksSectionText"))}</p>
        </div>
      </div>
      <div id="newsLinks" class="staff-line-items">
        ${links.map(newsLinkRow).join("")}
      </div>
      <button class="staff-add-line" type="button" data-action="add-line" data-type="news-link">
        <span aria-hidden="true">＋</span><span>${escapeHtml(t("staff.news.addLink"))}</span>
      </button>
    </section>

    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>02</span>
        <div>
          <h2>${escapeHtml(t("staff.news.contentSection"))}</h2>
          <p>${escapeHtml(t("staff.news.contentSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${field({ id: "newsContent", label: "staff.news.content", value: Array.isArray(data.content) ? data.content.join("\n\n") : data.content, type: "textarea", maxLength: 30000, rows: 14, required: true, wide: true, placeholder: "staff.news.contentPlaceholder", hint: "staff.news.contentHint", ai: { field: "news.content", mode: "news" } })}
      </div>
    </section>

    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>04</span>
        <div>
          <h2>${escapeHtml(t("staff.news.imagesSection"))}</h2>
          <p>${escapeHtml(t("staff.news.imagesSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${field({ id: "newsImage", label: "staff.news.imageUrl", value: localNewsImagePath(data.image) ? new URL(data.image, window.location.origin).href : data.image, inputmode: "url", wide: true, placeholder: "staff.news.imageUrlPlaceholder", hint: "staff.news.imageUrlHint" })}
        ${field({ id: "newsImageAlt", label: "staff.news.imageAlt", value: data.imageAlt, wide: true, placeholder: "staff.news.imageAltPlaceholder" })}
        ${field({ id: "newsImagePosition", label: "staff.news.imagePosition", value: data.imagePosition || "center center", hint: "staff.news.imagePositionHint" })}
        ${selectField({
          id: "newsImageFit",
          label: "staff.news.imageFit",
          value: data.imageFit || "cover",
          options: [
            { value: "cover", label: "staff.news.imageFitCover" },
            { value: "contain", label: "staff.news.imageFitContain" }
          ]
        })}
        ${localNewsImageField(data)}
        ${fileField({ id: "newsMainImage", label: "staff.news.mainImage", group: "news-main", accept: ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp", hint: "staff.news.mainImageHint" })}
        ${fileField({ id: "newsAdditionalImages", label: "staff.news.additionalImages", group: "news-additional", accept: ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp", multiple: true, hint: "staff.news.additionalImagesHint" })}
        ${checkboxField({ id: "newsFeatured", label: "staff.news.featured", checked: Boolean(data.featured), hint: "staff.news.featuredHint" })}
      </div>
    </section>
    ${newsPublishingSection(data)}
  `;
}

// ISO timestamp <-> value of an <input type="datetime-local"> in local time.
function isoToLocalInput(value) {
  const time = Date.parse(value || "");
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localInputToIso(value) {
  const time = Date.parse(value || "");
  return value && Number.isFinite(time) ? new Date(time).toISOString() : "";
}

// Optional placement, relations, call-to-action and social metadata. Every
// field may stay empty; the public article hides sections without content.
function newsPublishingSection(data) {
  const cta = data.cta || {};
  const projects = state.session?.expensePolicy?.projects || [];
  return `
    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>05</span>
        <div>
          <h2>${escapeHtml(t("staff.news.publishingSection"))}</h2>
          <p>${escapeHtml(t("staff.news.publishingSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${checkboxField({ id: "newsPinned", label: "staff.news.pinned", checked: Boolean(data.pinned), hint: "staff.news.pinnedHint" })}
        ${field({ id: "newsPublishAt", label: "staff.news.publishAt", value: isoToLocalInput(data.publishAt), type: "datetime-local", hint: "staff.news.publishAtHint" })}
        ${field({ id: "newsEventId", label: "staff.news.eventId", value: data.eventId, placeholder: "staff.news.eventIdPlaceholder", hint: "staff.news.eventIdHint" })}
        ${selectField({
          id: "newsProjectCode",
          label: "staff.news.projectCode",
          value: data.projectCode || "",
          options: [
            { value: "", labelText: t("staff.news.projectCodeNone") },
            ...projects.map((project) => ({ value: project.code, labelText: project.label || project.code }))
          ]
        })}
        ${field({ id: "newsRelatedIds", label: "staff.news.relatedIds", value: (data.relatedIds || []).join(", "), wide: true, hint: "staff.news.relatedIdsHint" })}
        ${field({ id: "newsCtaLabel", label: "staff.news.ctaLabel", value: cta.label, maxLength: 80 })}
        ${field({ id: "newsCtaUrl", label: "staff.news.ctaUrl", value: cta.url, inputmode: "url", placeholder: "staff.news.ctaUrlPlaceholder" })}
        ${selectField({
          id: "newsCtaKind",
          label: "staff.news.ctaKind",
          value: cta.kind || "link",
          options: [
            { value: "link", label: "staff.news.ctaKindLink" },
            { value: "registration", label: "staff.news.ctaKindRegistration" }
          ],
          hint: "staff.news.ctaKindHint"
        })}
        ${field({ id: "newsSeoTitle", label: "staff.news.seoTitle", value: data.seoTitle, maxLength: 90, wide: true })}
        ${field({ id: "newsSeoDescription", label: "staff.news.seoDescription", value: data.seoDescription, type: "textarea", rows: 3, maxLength: 300, wide: true })}
        ${field({ id: "newsOgImage", label: "staff.news.ogImage", value: data.ogImage, inputmode: "url", wide: true, hint: "staff.news.ogImageHint" })}
      </div>
    </section>
  `;
}

function newsLinkRow(link = {}, index = 0) {
  return `
    <fieldset class="staff-line-item" data-line-item="news-link">
      <legend>${escapeHtml(t("staff.news.linkLegend", { number: index + 1 }))}</legend>
      <button class="staff-line-remove" type="button" data-action="remove-line" data-i18n-aria-label="staff.common.remove"><span aria-hidden="true">×</span></button>
      <div class="staff-form-grid">
        ${field({ id: `newsLinkLabel${index}`, label: "staff.news.linkLabel", value: link.label, maxLength: 160 })}
        ${field({ id: `newsLinkUrl${index}`, label: "staff.news.linkUrl", value: link.url, inputmode: "url", maxLength: 2048, placeholder: "staff.news.registrationUrlPlaceholder" })}
      </div>
      <div class="staff-line-order">
        <button type="button" class="staff-button staff-button--ghost" data-action="move-link" data-direction="up">↑</button>
        <button type="button" class="staff-button staff-button--ghost" data-action="move-link" data-direction="down">↓</button>
      </div>
    </fieldset>`;
}

const EXPENSE_FILE_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.docx,.xlsx,application/pdf,image/jpeg,image/png,image/webp";

function expenseRowKey() {
  const random = globalThis.crypto?.randomUUID?.().replace(/-/g, "");
  return (random || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).slice(0, 24);
}

// Saved, ready attachments of the open report: the files a row can link to.
function linkableExpenseAttachments() {
  const attachments = Array.isArray(state.current?.attachments) ? state.current.attachments : [];
  return attachments.filter((attachment) => attachment?.id &&
    (!attachment.storageStatus || attachment.storageStatus === "ready"));
}

function expenseLinkList(key, role, selectedIds) {
  const attachments = linkableExpenseAttachments();
  if (!attachments.length) {
    return `<small class="staff-link-empty">${escapeHtml(t("staff.expense.linkedFilesEmpty"))}</small>`;
  }
  const selected = new Set(selectedIds || []);
  return attachments.map((attachment) => `
    <label class="staff-checkbox staff-checkbox--compact">
      <input type="checkbox" data-expense-link="${escapeHtml(role)}" value="${escapeHtml(attachment.id)}"${selected.has(attachment.id) ? " checked" : ""}>
      <span class="staff-checkbox-mark" aria-hidden="true"></span>
      <span>${escapeHtml(attachmentName(attachment))}</span>
    </label>`).join("");
}

function expenseItemRow(item = {}, index = 0) {
  const key = item.key || expenseRowKey();
  return `
    <fieldset class="staff-line-item" data-line-item="expense" data-row-key="${escapeHtml(key)}">
      <legend>${escapeHtml(t("staff.expense.itemLegend", { number: index + 1 }))}</legend>
      <button class="staff-line-remove" type="button" data-action="remove-line" data-i18n-aria-label="staff.common.remove">
        <span aria-hidden="true">×</span>
      </button>
      <div class="staff-form-grid">
        ${field({ id: `expenseItemDate${index}`, label: "staff.expense.itemDate", value: item.date, type: "date", required: true, requiredMessage: "staff.errors.expenseItemDateRequired" })}
        ${field({ id: `expenseDocumentNumber${index}`, label: "staff.expense.documentNumber", value: item.documentNumber, required: true, placeholder: "staff.expense.documentNumberPlaceholder", requiredMessage: "staff.errors.expenseDocumentNumberRequired" })}
        ${field({ id: `expenseVendor${index}`, label: "staff.expense.vendor", value: item.vendor, required: true, requiredMessage: "staff.errors.expenseVendorRequired" })}
        ${field({ id: `expenseItemDescription${index}`, label: "staff.expense.itemDescription", value: item.description, required: true, wide: true, placeholder: "staff.expense.itemDescriptionPlaceholder", requiredMessage: "staff.errors.expenseDescriptionRequired" })}
        ${field({ id: `expenseItemAmount${index}`, label: "staff.common.amount", value: item.amount, type: "number", required: true, min: "0.01", step: "0.01", inputmode: "decimal", requiredMessage: "staff.errors.expenseAmountRequired", invalidMessage: "staff.errors.expenseAmountInvalid" })}
        ${fileField({ id: `expenseReceiptFile${index}`, label: "staff.expense.receiptDocument", group: `expense-row:${key}:receipt`, accept: EXPENSE_FILE_ACCEPT, multiple: true, hint: "staff.expense.receiptDocumentHint" })}
        ${fileField({ id: `expensePaymentFile${index}`, label: "staff.expense.paymentProof", group: `expense-row:${key}:payment`, accept: EXPENSE_FILE_ACCEPT, multiple: true, hint: "staff.expense.paymentProofHint" })}
        <div class="staff-field staff-field--wide staff-expense-links">
          <span class="staff-field-label"><span>${escapeHtml(t("staff.expense.linkedFiles"))}</span></span>
          <div class="staff-expense-link-columns">
            <div><strong>${escapeHtml(t("staff.expense.linkReceipt"))}</strong>${expenseLinkList(key, "receipt", item.receiptAttachmentIds)}</div>
            <div><strong>${escapeHtml(t("staff.expense.linkPayment"))}</strong>${expenseLinkList(key, "payment", item.paymentAttachmentIds)}</div>
          </div>
        </div>
      </div>
    </fieldset>
  `;
}

function expenseForm(data) {
  const items = Array.isArray(data.items) && data.items.length ? data.items : [{}];
  const reimbursementRecipients = state.session?.reimbursementRecipients || [];
  const ownRecipientEmail = state.session?.user?.email || "";
  const selectedRecipientEmail = data.reimbursementRecipientEmail ||
    (reimbursementRecipients.some((recipient) => recipient.email === ownRecipientEmail)
      ? ownRecipientEmail
      : reimbursementRecipients[0]?.email || "");
  const selectedRecipient = reimbursementRecipients.find((recipient) => recipient.email === selectedRecipientEmail);
  const contactEmail = data.email || selectedRecipientEmail;
  const accountHolder = data.accountHolder || data.person || selectedRecipient?.name || "";
  return `
    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>01</span>
        <div>
          <h2>${escapeHtml(t("staff.expense.generalSection"))}</h2>
          <p>${escapeHtml(t("staff.expense.generalSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${selectField({
          id: "expenseProject",
          label: "staff.expense.project",
          value: data.projectCode || "",
          required: true,
          hint: "staff.expense.projectHint",
          requiredMessage: "staff.errors.expenseProjectRequired",
          options: [
            // An older free-text project is shown but cannot be submitted.
            { value: "", labelText: data.project && !data.projectCode
              ? t("staff.expense.projectLegacy", { value: data.project })
              : t("staff.expense.projectSelectPlaceholder") },
            ...(state.session?.expensePolicy?.projects || []).map((project) => ({
              value: project.code, labelText: project.label
            }))
          ]
        })}
        ${selectField({
          id: "expenseReimbursementRecipient",
          label: "staff.expense.reimbursementRecipient",
          value: selectedRecipientEmail,
          required: true,
          requiredMessage: "staff.errors.expenseRecipientRequired",
          options: reimbursementRecipients.map((recipient) => ({
            value: recipient.email,
            labelText: `${recipient.name} — ${recipient.email}`
          }))
        })}
        ${field({ id: "expenseContactEmail", label: "staff.expense.contactEmail", value: contactEmail, type: "email", required: true, maxLength: 254, placeholder: "staff.expense.contactEmailPlaceholder", hint: "staff.expense.bankDetailsHint", autocomplete: "email", requiredMessage: "staff.errors.expenseContactEmailRequired", invalidMessage: "staff.errors.expenseContactEmailInvalid" })}
        ${field({ id: "expenseAccountHolder", label: "staff.expense.accountHolder", value: accountHolder, required: true, maxLength: 200, placeholder: "staff.expense.accountHolderPlaceholder", autocomplete: "name", requiredMessage: "staff.errors.expenseAccountHolderRequired" })}
        ${field({ id: "expenseIban", label: "staff.expense.iban", value: data.iban, required: true, maxLength: 50, placeholder: "staff.expense.ibanPlaceholder", autocomplete: "off", requiredMessage: "staff.errors.expenseIbanRequired", invalidMessage: "staff.errors.expenseIbanInvalid" })}
        ${field({ id: "expenseClaimantRole", label: "staff.expense.claimantRole", value: data.claimantRole, maxLength: 160, placeholder: "staff.expense.claimantRolePlaceholder", hint: "staff.expense.claimantRoleHint" })}
        ${field({ id: "expenseCategory", label: "staff.expense.expenseCategory", value: data.expenseCategory, required: true, maxLength: 240, placeholder: "staff.expense.expenseCategoryPlaceholder", hint: "staff.expense.expenseCategoryHint", requiredMessage: "staff.errors.expenseCategoryRequired" })}
        ${field({ id: "expenseFundingSource", label: "staff.expense.fundingSource", value: data.fundingSource, maxLength: 240, placeholder: "staff.expense.fundingSourcePlaceholder", hint: "staff.expense.fundingSourceHint" })}
        ${field({ id: "expenseDate", label: "staff.expense.date", value: data.date, type: "date", required: true, requiredMessage: "staff.errors.expenseDateRequired" })}
        ${field({ id: "expenseLocation", label: "staff.expense.location", value: data.location, required: true, placeholder: "staff.expense.locationPlaceholder", requiredMessage: "staff.errors.expenseLocationRequired" })}
        ${field({ id: "expenseActivity", label: "staff.expense.activity", value: data.activity, type: "textarea", rows: 5, required: true, wide: true, placeholder: "staff.expense.activityPlaceholder", requiredMessage: "staff.errors.expenseActivityRequired", ai: { field: "expense.activity", mode: "formal" } })}
        ${field({ id: "expensePurpose", label: "staff.expense.purpose", value: data.purpose, type: "textarea", rows: 5, required: true, wide: true, placeholder: "staff.expense.purposePlaceholder", requiredMessage: "staff.errors.expensePurposeRequired", ai: { field: "expense.goal", mode: "formal" } })}
        ${field({ id: "expenseResult", label: "staff.expense.result", value: data.result, type: "textarea", rows: 5, required: true, wide: true, placeholder: "staff.expense.resultPlaceholder", requiredMessage: "staff.errors.expenseResultRequired", ai: { field: "expense.result", mode: "formal" } })}
        ${field({ id: "expenseParticipants", label: "staff.expense.participants", value: data.participants, type: "textarea", rows: 3, wide: true, maxLength: 2000, placeholder: "staff.expense.participantsPlaceholder", hint: "staff.expense.participantsHint", ai: { field: "expense.participants", mode: "formal" } })}
      </div>
    </section>

    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>02</span>
        <div>
          <h2>${escapeHtml(t("staff.expense.costSection"))}</h2>
          <p>${escapeHtml(t("staff.expense.costSectionText"))}</p>
        </div>
      </div>
      <div id="expenseItems" class="staff-line-items">
        ${items.map(expenseItemRow).join("")}
      </div>
      <button class="staff-add-line" type="button" data-action="add-line" data-type="expense">
        <span aria-hidden="true">＋</span>
        <span>${escapeHtml(t("staff.expense.addItem"))}</span>
      </button>
      <div class="staff-form-total">
        <span>${escapeHtml(t("staff.common.total"))}</span>
        <strong id="expenseLiveTotal">${escapeHtml(formatMoney(0))}</strong>
      </div>
    </section>

    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>03</span>
        <div>
          <h2>${escapeHtml(t("staff.expense.documentsSection"))}</h2>
          <p>${escapeHtml(t("staff.expense.documentsSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${fileField({ id: "expenseAdditionalDocuments", label: "staff.expense.otherDocuments", group: "expense-additional", accept: EXPENSE_FILE_ACCEPT, multiple: true, hint: "staff.expense.otherDocumentsHint" })}
      </div>
      ${state.session?.aiReceiptExtractionAvailable ? `
      <div class="staff-signing-actions">
        <button class="staff-button staff-button--secondary" type="button" data-action="extract-expense-documents">
          <span aria-hidden="true">✦</span><span>${escapeHtml(t("staff.expense.aiExtract"))}</span>
        </button>
        <small>${escapeHtml(t("staff.expense.aiExtractHint"))}</small>
        <small class="staff-ai-notice" role="note">${escapeHtml(t("staff.expense.aiExtractNotice"))}</small>
      </div>` : ""}
    </section>

    ${expenseSigningSection()}
  `;
}

function expenseSigningSection() {
  const id = state.editingId;
  const required = state.session?.expensePolicy?.rules?.requireSignedContainer === true;
  return `
    <section class="staff-form-section staff-signing-section">
      <div class="staff-form-section-heading">
        <span>04</span>
        <div>
          <h2>${escapeHtml(t("staff.expense.signingSection"))}</h2>
          <p>${escapeHtml(t("staff.expense.signingSectionText"))}</p>
        </div>
      </div>
      <ol class="staff-signing-steps">
        ${[1, 2, 3, 4].map((step) => `<li>${escapeHtml(t(`staff.expense.signingStep${step}`))}</li>`).join("")}
      </ol>
      <p class="staff-signing-note">${escapeHtml(t(required ? "staff.expense.signingRequired" : "staff.expense.signingOptional"))}</p>
      <div class="staff-signing-actions">
        ${id
          ? `<a class="staff-button staff-button--secondary" href="/api/staff/submissions/${encodeURIComponent(id)}/signing-container" download>
               <span aria-hidden="true">↓</span><span>${escapeHtml(t("staff.expense.signingDownload"))}</span>
             </a>`
          : `<small>${escapeHtml(t("staff.expense.signingSaveFirst"))}</small>`}
      </div>
      <div class="staff-form-grid">
        ${fileField({ id: "expenseSignedContainer", label: "staff.expense.signedContainer", group: "expense-signed", accept: ".asice,application/vnd.etsi.asic-e+zip", hint: "staff.expense.signedContainerHint" })}
      </div>
      <div id="expenseSigningStatus" class="staff-signing-status" role="status" aria-live="polite"></div>
    </section>
  `;
}

// Shows the structural check of the newest uploaded container. Wording never
// claims that a signature is valid.
async function refreshExpenseSigningStatus() {
  const target = document.getElementById("expenseSigningStatus");
  if (!target || !state.editingId) return;
  try {
    const result = await api.expenseSigningStatus(state.editingId);
    target.replaceChildren();
    const name = document.createElement("small");
    name.textContent = t("staff.expense.signingContainerName", { name: result.containerName });
    const line = document.createElement("strong");
    if (result.status === "structure_ok") {
      line.textContent = t("staff.expense.signingStatusOk", { count: result.signatureCount });
      target.dataset.state = "ok";
      target.append(line, name);
    } else if (result.status === "issues") {
      line.textContent = t("staff.expense.signingStatusIssues");
      const list = document.createElement("ul");
      for (const issue of result.issues || []) {
        const item = document.createElement("li");
        item.textContent = issue.message;
        list.append(item);
      }
      target.dataset.state = "issues";
      target.append(line, list, name);
    } else {
      line.textContent = t("staff.expense.signingStatusMissing");
      target.dataset.state = "missing";
      target.append(line, name);
    }
  } catch {
    target.replaceChildren();
  }
}

function updateExpenseRecipientDetails() {
  const select = document.getElementById("expenseReimbursementRecipient");
  const contact = document.getElementById("expenseContactEmail");
  const accountHolder = document.getElementById("expenseAccountHolder");
  const recipients = state.session?.reimbursementRecipients || [];
  const selected = recipients.find((recipient) => recipient.email === select?.value);
  if (!selected) return;

  const knownEmails = new Set(recipients.map((recipient) => recipient.email));
  const knownNames = new Set(recipients.map((recipient) => recipient.name));
  if (contact && (!contact.value.trim() || knownEmails.has(contact.value.trim().toLowerCase()))) {
    contact.value = selected.email;
    clearControlValidation(contact);
  }
  if (accountHolder && (!accountHolder.value.trim() || knownNames.has(accountHolder.value.trim()))) {
    accountHolder.value = selected.name;
    clearControlValidation(accountHolder);
  }
}

function invoiceItemRow(item = {}, index = 0) {
  return `
    <fieldset class="staff-line-item" data-line-item="invoice">
      <legend>${escapeHtml(t("staff.invoice.itemLegend", { number: index + 1 }))}</legend>
      <button class="staff-line-remove" type="button" data-action="remove-line" data-i18n-aria-label="staff.common.remove"><span aria-hidden="true">×</span></button>
      <div class="staff-form-grid">
        ${field({ id: `invoiceItemDescription${index}`, label: "staff.invoice.itemDescription", value: item.description, required: true, wide: true, ai: { field: "invoice.description", mode: "formal" } })}
        ${field({ id: `invoiceQuantity${index}`, label: "staff.invoice.quantity", value: item.quantity ?? 1, type: "number", required: true, min: "0.01", step: "0.01", inputmode: "decimal" })}
        ${field({ id: `invoiceUnit${index}`, label: "staff.invoice.unit", value: item.unit || t("staff.invoice.defaultUnit"), required: true })}
        ${field({ id: `invoiceUnitPrice${index}`, label: "staff.invoice.unitPrice", value: item.unitPrice, type: "number", required: true, min: "0.01", step: "0.01", inputmode: "decimal" })}
        <div class="staff-line-total">
          <span>${escapeHtml(t("staff.common.lineTotal"))}</span>
          <strong data-invoice-line-total>${escapeHtml(formatMoney(0))}</strong>
        </div>
      </div>
    </fieldset>
  `;
}

function invoiceForm(data) {
  const items = Array.isArray(data.items) && data.items.length ? data.items : [{}];
  return `
    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>01</span>
        <div>
          <h2>${escapeHtml(t("staff.invoice.detailsSection"))}</h2>
          <p>${escapeHtml(t("staff.invoice.detailsSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${field({ id: "invoiceNumber", label: "staff.invoice.invoiceNumber", value: data.invoiceNumber, required: true, placeholder: "staff.invoice.invoiceNumberPlaceholder" })}
        ${field({ id: "invoiceDate", label: "staff.invoice.invoiceDate", value: data.invoiceDate, type: "date", required: true })}
        ${field({ id: "invoiceDueDate", label: "staff.invoice.dueDate", value: data.dueDate, type: "date", required: true })}
        ${selectField({
          id: "invoiceCurrency",
          label: "staff.invoice.currency",
          value: data.currency || "EUR",
          required: true,
          options: [{ value: "EUR", label: "staff.invoice.currencyEur" }]
        })}
        ${field({ id: "invoiceProject", label: "staff.invoice.project", value: data.project, required: true, placeholder: "staff.invoice.projectPlaceholder" })}
        ${field({ id: "invoiceReferenceNumber", label: "staff.invoice.referenceNumber", value: data.referenceNumber, placeholder: "staff.invoice.referenceNumberPlaceholder" })}
      </div>
    </section>

    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>02</span>
        <div>
          <h2>${escapeHtml(t("staff.invoice.clientSection"))}</h2>
          <p>${escapeHtml(t("staff.invoice.clientSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${field({ id: "invoiceClient", label: "staff.invoice.client", value: data.client, required: true, wide: true, autocomplete: "organization" })}
        ${field({ id: "invoiceRegistrationCode", label: "staff.invoice.registrationCode", value: data.registrationCode, required: true, inputmode: "numeric" })}
        ${field({ id: "invoiceAddress", label: "staff.invoice.address", value: data.address, required: true, wide: true, autocomplete: "street-address" })}
      </div>
    </section>

    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>03</span>
        <div>
          <h2>${escapeHtml(t("staff.invoice.itemsSection"))}</h2>
          <p>${escapeHtml(t("staff.invoice.itemsSectionText"))}</p>
        </div>
      </div>
      <div id="invoiceItems" class="staff-line-items">
        ${items.map(invoiceItemRow).join("")}
      </div>
      <button class="staff-add-line" type="button" data-action="add-line" data-type="invoice">
        <span aria-hidden="true">＋</span>
        <span>${escapeHtml(t("staff.invoice.addItem"))}</span>
      </button>
      <div class="staff-form-total">
        <span>${escapeHtml(t("staff.common.total"))}</span>
        <strong id="invoiceLiveTotal">${escapeHtml(formatMoney(0, data.currency || "EUR"))}</strong>
      </div>
    </section>

    <section class="staff-form-section">
      <div class="staff-form-section-heading">
        <span>04</span>
        <div>
          <h2>${escapeHtml(t("staff.invoice.notesSection"))}</h2>
          <p>${escapeHtml(t("staff.invoice.notesSectionText"))}</p>
        </div>
      </div>
      <div class="staff-form-grid">
        ${field({ id: "invoiceAdditionalInfo", label: "staff.invoice.additionalInfo", value: data.additionalInfo, type: "textarea", rows: 5, wide: true, placeholder: "staff.invoice.additionalInfoPlaceholder", ai: { field: "invoice.additionalInfo", mode: "formal" } })}
      </div>
    </section>
  `;
}

function renderForm(type, record = null) {
  if (!canCreate(type)) {
    showToast("staff.errors.forbidden", "error");
    return;
  }

  const normalized = normalizeSubmission(record);
  const data = normalized?.data || {};
  state.view = "form";
  state.formType = type;
  state.editingId = normalized?.id || state.editingId || null;
  state.current = normalized;
  setActiveNavigation("form");

  const titleKey = state.editingId
    ? `staff.${type}.editTitle`
    : `staff.${type}.createTitle`;
  const body = type === "news"
    ? newsForm(data)
    : type === "expense"
      ? expenseForm(data)
      : invoiceForm(data);

  elements.viewRoot.innerHTML = `
    <section class="staff-form-view">
      ${pageHeader({
        eyebrow: `staff.${type}.eyebrow`,
        title: titleKey,
        description: `staff.${type}.formDescription`,
        backView: "mine"
      })}
      ${reviewBanner(normalized)}
      <form id="submissionForm" class="staff-form" data-type="${escapeHtml(type)}" novalidate>
        ${body}
        <footer class="staff-form-footer">
          <p>
            <span aria-hidden="true">●</span>
            <span>${escapeHtml(t("staff.form.draftNotice"))}</span>
          </p>
          <div>
            <button class="staff-button staff-button--ghost" type="button" data-action="save-draft">
              <span aria-hidden="true">✓</span>
              <span>${escapeHtml(t("staff.form.saveDraft"))}</span>
            </button>
            <button class="staff-button staff-button--primary" type="submit">
              <span>${escapeHtml(t("staff.form.preview"))}</span>
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </footer>
      </form>
    </section>
  `;

  applyTranslations(elements.viewRoot);
  updateLiveTotals();
  focusMain();
  applyFormValidationIssues(type);
  if (type === "expense") refreshExpenseSigningStatus();
}

function inputValue(id) {
  return document.getElementById(id)?.value?.trim() || "";
}

function numberValue(id) {
  const raw = document.getElementById(id)?.value;
  if (raw === "" || raw === undefined) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function collectNewsData() {
  const mainFiles = state.pendingFiles.get("news-main") || [];
  const additionalFiles = state.pendingFiles.get("news-additional") || [];
  const data = {
    language: state.current?.data?.language || "et",
    ...(state.current?.data?.translations ? { translations: state.current.data.translations } : {}),
    slug: inputValue("newsSlug"),
    date: inputValue("newsDate"),
    category: inputValue("newsCategory"),
    project: inputValue("newsProject"),
    registrationUrl: inputValue("newsRegistrationUrl"),
    links: [...(document.querySelectorAll?.('[data-line-item="news-link"]') || [])].map((row) => ({
      label: row.querySelector('[id^="newsLinkLabel"]')?.value?.trim() || "",
      url: row.querySelector('[id^="newsLinkUrl"]')?.value?.trim() || ""
    })),
    title: inputValue("newsTitle"),
    summary: inputValue("newsSummary"),
    excerpt: inputValue("newsSummary"),
    author: inputValue("newsAuthor"),
    authorRole: inputValue("newsAuthorRole"),
    content: contentToParagraphs(inputValue("newsContent")),
    image: localNewsImagePath(inputValue("newsImage")) || inputValue("newsImage"),
    imageAlt: inputValue("newsImageAlt"),
    imagePosition: inputValue("newsImagePosition") || "center center",
    imageFit: inputValue("newsImageFit") || "cover",
    featured: Boolean(document.getElementById("newsFeatured")?.checked),
    pinned: Boolean(document.getElementById("newsPinned")?.checked),
    publishAt: localInputToIso(inputValue("newsPublishAt")),
    eventId: inputValue("newsEventId").toLowerCase(),
    projectCode: inputValue("newsProjectCode"),
    relatedIds: inputValue("newsRelatedIds").split(/[\s,]+/).map((value) => value.trim().toLowerCase()).filter(Boolean).slice(0, 3),
    ...(inputValue("newsCtaLabel") || inputValue("newsCtaUrl") ? { cta: {
      label: inputValue("newsCtaLabel"), url: inputValue("newsCtaUrl"), kind: inputValue("newsCtaKind") || "link"
    } } : {}),
    seoTitle: inputValue("newsSeoTitle"),
    seoDescription: inputValue("newsSeoDescription"),
    ogImage: inputValue("newsOgImage"),
    placeholder: false,
    published: false
  };

  if (mainFiles[0]) {
    const url = URL.createObjectURL(mainFiles[0]);
    state.objectUrls.push(url);
    data._mainImagePreview = url;
  } else if (state.localNewsImage?.path === data.image) {
    const url = URL.createObjectURL(state.localNewsImage.blob);
    state.objectUrls.push(url);
    data._mainImagePreview = url;
  }

  if (additionalFiles.length) {
    data._additionalImagePreviews = additionalFiles.map((file) => {
      const url = URL.createObjectURL(file);
      state.objectUrls.push(url);
      return url;
    });
  }

  return data;
}

function collectExpenseItems() {
  const linked = (row, role) => [...row.querySelectorAll(`[data-expense-link="${role}"]:checked`)]
    .map((input) => input.value);
  return [...document.querySelectorAll('[data-line-item="expense"]')].map((row) => ({
    key: row.dataset.rowKey || expenseRowKey(),
    receiptAttachmentIds: linked(row, "receipt"),
    paymentAttachmentIds: linked(row, "payment"),
    date: row.querySelector('[id^="expenseItemDate"]')?.value || "",
    documentNumber: row.querySelector('[id^="expenseDocumentNumber"]')?.value?.trim() || "",
    vendor: row.querySelector('[id^="expenseVendor"]')?.value?.trim() || "",
    description: row.querySelector('[id^="expenseItemDescription"]')?.value?.trim() || "",
    amount: Number(row.querySelector('[id^="expenseItemAmount"]')?.value) || 0
  }));
}

function collectExpenseData() {
  const items = collectExpenseItems();
  const reimbursementRecipientEmail = inputValue("expenseReimbursementRecipient");
  const reimbursementRecipient = (state.session?.reimbursementRecipients || [])
    .find((recipient) => recipient.email === reimbursementRecipientEmail);
  const projectCode = inputValue("expenseProject");
  const project = (state.session?.expensePolicy?.projects || []).find((entry) => entry.code === projectCode);
  return {
    projectCode,
    // Keep an older free-text value until a listed project is chosen.
    project: project?.label || (projectCode ? projectCode : state.current?.data?.project || ""),
    person: reimbursementRecipient?.name || "",
    reimbursementRecipientEmail,
    email: inputValue("expenseContactEmail"),
    accountHolder: inputValue("expenseAccountHolder"),
    iban: normalizeIban(inputValue("expenseIban")),
    claimantRole: inputValue("expenseClaimantRole"),
    expenseCategory: inputValue("expenseCategory"),
    fundingSource: inputValue("expenseFundingSource"),
    date: inputValue("expenseDate"),
    location: inputValue("expenseLocation"),
    activity: inputValue("expenseActivity"),
    purpose: inputValue("expensePurpose"),
    result: inputValue("expenseResult"),
    participants: inputValue("expenseParticipants"),
    items,
    amount: items.reduce((sum, item) => sum + Math.round((Number(item.amount) || 0) * 100), 0) / 100
  };
}

function collectInvoiceItems() {
  return [...document.querySelectorAll('[data-line-item="invoice"]')].map((row) => {
    const quantity = Number(row.querySelector('[id^="invoiceQuantity"]')?.value) || 0;
    const unitPrice = Number(row.querySelector('[id^="invoiceUnitPrice"]')?.value) || 0;
    return {
      description: row.querySelector('[id^="invoiceItemDescription"]')?.value?.trim() || "",
      quantity,
      unit: row.querySelector('[id^="invoiceUnit"]')?.value?.trim() || "",
      unitPrice,
      total: quantity * unitPrice
    };
  });
}

function collectInvoiceData() {
  const items = collectInvoiceItems();
  return {
    invoiceNumber: inputValue("invoiceNumber"),
    invoiceDate: inputValue("invoiceDate"),
    dueDate: inputValue("invoiceDueDate"),
    currency: inputValue("invoiceCurrency") || "EUR",
    project: inputValue("invoiceProject"),
    referenceNumber: inputValue("invoiceReferenceNumber"),
    client: inputValue("invoiceClient"),
    registrationCode: inputValue("invoiceRegistrationCode"),
    address: inputValue("invoiceAddress"),
    additionalInfo: inputValue("invoiceAdditionalInfo"),
    items,
    amount: items.reduce((sum, item) => sum + (Number(item.total) || 0), 0)
  };
}

function collectFormData() {
  if (state.formType === "news") return collectNewsData();
  if (state.formType === "expense") return collectExpenseData();
  if (state.formType === "invoice") return collectInvoiceData();
  return {};
}

function cleanSubmissionData(data) {
  return Object.fromEntries(
    Object.entries(data || {})
      .filter(([key]) => !key.startsWith("_"))
      .map(([key, value]) => [
        key,
        Array.isArray(value)
          ? value.map((entry) => entry && typeof entry === "object"
              ? cleanSubmissionData(entry)
              : entry)
          : value && typeof value === "object"
            ? cleanSubmissionData(value)
            : value
      ])
  );
}

function newsUrlValidationIssues(data) {
  const issues = [];
  for (const field of ["registrationUrl", "image"]) {
    const input = data[field];
    const value = typeof input === "string" ? input.trim() : input;
    if (value === undefined || value === null || value === "") continue;
    let valid = typeof value === "string" && value.length <= 2048;
    if (valid && field === "image" && value.startsWith("/") && !value.startsWith("//")) {
      // Existing site-relative image paths are supported by the backend.
    } else if (valid) {
      try {
        const url = new URL(value);
        valid = url.protocol === "https:" &&
          !url.username && !url.password;
      } catch {
        valid = false;
      }
    }
    if (!valid) issues.push({ field, message: t(field === "registrationUrl"
      ? "staff.errors.registrationUrlInvalid" : "staff.errors.imageUrlInvalid") });
  }
  (data.links || []).forEach((link, index) => {
    if (!link.label && !link.url) return;
    if (!link.label) issues.push({ field: `links.${index}.label`, message: t("staff.errors.linkLabelRequired") });
    let valid = Boolean(link.url) && link.url.length <= 2048;
    if (valid) {
      try {
        const url = new URL(link.url);
        valid = url.protocol === "https:" && !url.username && !url.password;
      } catch { valid = false; }
    }
    if (!valid) issues.push({ field: `links.${index}.url`, message: t("staff.errors.linkUrlInvalid") });
  });
  return issues;
}

function validateNewsUrlFields() {
  const data = {};
  for (const [field, id] of [["registrationUrl", "newsRegistrationUrl"], ["image", "newsImage"]]) {
    const control = document.getElementById(id);
    if (!control) continue;
    clearControlValidation(control);
    control.value = control.value.trim();
    data[field] = control.value;
  }
  // A selected image is uploaded separately; its stored attachment takes
  // precedence over the optional URL. Never validate a preview/blob URL.
  if (state.pendingFiles.get("news-main")?.length) data.image = "";
  data.links = [...(document.querySelectorAll?.('[data-line-item="news-link"]') || [])].map((row) => {
    const label = row.querySelector('[id^="newsLinkLabel"]');
    const url = row.querySelector('[id^="newsLinkUrl"]');
    clearControlValidation(label);
    clearControlValidation(url);
    label.value = label.value.trim();
    url.value = url.value.trim();
    return { label: label.value, url: url.value };
  });
  const issues = newsUrlValidationIssues(data);
  if (!issues.length) return true;
  state.validationIssues = issues;
  applyFormValidationIssues("news");
  return false;
}

function validateCurrentForm() {
  const form = document.getElementById("submissionForm");
  if (!form) return false;
  if (state.formType === "news" && !validateNewsUrlFields()) return false;

  form.querySelectorAll("[required]").forEach((control) => {
    control.setCustomValidity("");
    const value = String(control.value || "").trim();
    if (!value) {
      control.setCustomValidity(control.dataset?.requiredMessage || t("staff.errors.requiredFields"));
    } else if ((control.validity?.typeMismatch || control.validity?.rangeUnderflow || control.validity?.badInput) &&
        control.dataset?.invalidMessage) {
      control.setCustomValidity(control.dataset.invalidMessage);
    }
  });

  if (state.formType === "expense") {
    const iban = document.getElementById("expenseIban");
    if (iban?.value) {
      iban.value = normalizeIban(iban.value);
      if (!iban.value) {
        iban.setCustomValidity(iban.dataset?.requiredMessage || t("staff.errors.expenseIbanRequired"));
      } else if (!isValidIban(iban.value)) {
        iban.setCustomValidity(iban.dataset?.invalidMessage || t("staff.errors.expenseIbanInvalid"));
      } else if (!isIbanChecksumValid(iban.value)) {
        iban.setCustomValidity(t("staff.errors.expenseIbanChecksum"));
      }
    }
  }
  const valid = form.checkValidity();

  if (!valid) {
    form.classList.add("was-validated");
    form.reportValidity();
    showToast("staff.errors.requiredFields", "error");
  }

  return valid;
}

function fileFingerprint(file) {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

function pendingFiles() {
  return [...state.pendingFiles.values()].flat();
}

function previewAttachments() {
  const persisted = Array.isArray(state.current?.attachments) ? state.current.attachments : [];
  const persistedFingerprints = new Set(persisted.map((attachment) =>
    `${attachmentName(attachment)}:${Number(attachment.size) || 0}:${attachment.kind || "additional"}`
  ));
  const pending = [];
  for (const [group, files] of state.pendingFiles.entries()) {
    const kind = group.endsWith("-primary") || group === "news-main" ? "primary" : "additional";
    for (const file of files) {
      const fingerprint = `${file.name}:${Number(file.size) || 0}:${kind}`;
      if (persistedFingerprints.has(fingerprint)) continue;
      pending.push({
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        kind,
        pending: true
      });
    }
  }
  return [...persisted, ...pending];
}

// "expense-row:<rowKey>:receipt|payment" groups upload files for one row.
function expenseRowGroup(group) {
  const match = /^expense-row:([A-Za-z0-9-]+):(receipt|payment)$/.exec(group);
  return match ? { key: match[1], role: match[2] } : null;
}

async function uploadPendingFiles(submissionId) {
  const hasRowGroups = [...state.pendingFiles.keys()].some((group) => expenseRowGroup(group));
  const liveRows = new Set(hasRowGroups && typeof document.querySelectorAll === "function"
    ? [...document.querySelectorAll('[data-line-item="expense"]')].map((row) => row.dataset.rowKey)
    : []);
  for (const [group, groupFiles] of state.pendingFiles.entries()) {
    const kind = group.endsWith("-primary") || group === "news-main" ? "primary" : "additional";
    const rowGroup = expenseRowGroup(group);
    // Files chosen on a row that was removed before saving are not uploaded.
    if (rowGroup && liveRows.size && !liveRows.has(rowGroup.key)) continue;
    const files = groupFiles.filter((file) => !state.uploadedFiles.has(fileFingerprint(file)));
    for (const file of files) {
      try {
        const uploaded = await api.uploadAttachment(submissionId, file, kind);
        const attachmentId = uploaded?.attachment?.id || uploaded?.item?.id || uploaded?.id;
        // Remembered across retries: a later save still links an upload whose
        // follow-up data save failed.
        if (rowGroup && attachmentId) {
          state.rowUploadLinks.set(fileFingerprint(file), { ...rowGroup, id: attachmentId });
        }
      } catch (error) {
        if (!group.startsWith("news-") ||
            ([401, 403].includes(error.status) && error.code !== "BLOB_UPLOAD_FAILED")) throw error;
        throw new ApiError("NEWS_IMAGE_UPLOAD_FAILED", [401, 403].includes(error.status) ? 502 : error.status || 502, {
          error: "NEWS_IMAGE_UPLOAD_FAILED", stage: "upload",
          message: t("staff.errors.imageUploadFailed"),
          fields: [{ field: kind === "primary" ? "mainImageAttachmentId" : "additionalImageAttachmentIds",
            message: t("staff.errors.imageUploadFailed") }]
        });
      }
      state.uploadedFiles.add(fileFingerprint(file));
    }
  }
}

async function saveData(type, data) {
  if (type === "news" && state.localNewsFile) {
    throw new ApiError("NEWS_LOCAL_IMAGE_NOT_SAVED", 400);
  }
  const cleanData = cleanSubmissionData(data);
  if (type === "news" && (state.localNewsImage?.path === cleanData.image || state.pendingFiles.get("news-main")?.length)) {
    cleanData.image = "";
  }
  let saved;

  if (state.editingId) {
    const payload = await api.updateSubmission(state.editingId, cleanData);
    saved = normalizeSubmission(extractSubmission(payload));
    if (!saved?.id || saved.id !== state.editingId) {
      throw new ApiError("invalid_submission_response", 500, payload);
    }
  } else {
    if (type === "news") state.createRequestKey ||= globalThis.crypto?.randomUUID?.();
    const payload = await api.createSubmission(type, cleanData, state.createRequestKey);
    saved = normalizeSubmission(extractSubmission(payload));

    if (!saved?.id) {
      throw new ApiError("missing_submission_id", 500, payload);
    }

    state.editingId = saved.id;
    // A previous create may have committed before its response was lost. Keep
    // any edits made since that attempt when the server recovers the draft.
    if (payload?.replayed) {
      const updated = await api.updateSubmission(saved.id, cleanData);
      const recovered = normalizeSubmission(extractSubmission(updated));
      if (recovered?.id !== saved.id) throw new ApiError("invalid_submission_response", 502, updated);
      saved = recovered;
    }
  }

  await uploadPendingFiles(saved.id || state.editingId);
  let savedData = cleanData;
  if (type === "expense" && state.rowUploadLinks.size && Array.isArray(cleanData.items)) {
    const linkedData = linkUploadedExpenseFiles(cleanData);
    if (JSON.stringify(linkedData) !== JSON.stringify(cleanData)) {
      const payload = await api.updateSubmission(saved.id || state.editingId, linkedData);
      saved = normalizeSubmission(extractSubmission(payload)) || saved;
      savedData = linkedData;
    }
  }
  state.current = {
    ...saved,
    type,
    data: savedData
  };
  if (type === "expense" && state.preview?.type === "expense") {
    state.preview = { ...state.preview, data: savedData };
  }
  return state.current;
}

function linkUploadedExpenseFiles(data) {
  const links = [...state.rowUploadLinks.values()];
  return {
    ...data,
    items: data.items.map((item) => {
      const add = (role, ids = []) => [...new Set([...ids,
        ...links.filter((link) => link.key === item.key && link.role === role).map((link) => link.id)])];
      return {
        ...item,
        receiptAttachmentIds: add("receipt", item.receiptAttachmentIds),
        paymentAttachmentIds: add("payment", item.paymentAttachmentIds)
      };
    })
  };
}

async function saveDraft(button) {
  if (state.formOperation) return null;
  if (state.formType !== "news" && !validateCurrentForm()) return null;
  const data = collectFormData();
  const finishOperation = beginFormOperation(button, "staff.form.saving");

  try {
    const saved = await saveData(state.formType, data);
    showToast("staff.form.saved", "success");
    return saved;
  } catch (error) {
    handleError(error);
    return null;
  } finally {
    finishOperation();
  }
}

async function extractExpenseDocuments(button) {
  if (state.formOperation || state.formType !== "expense") return;
  if (!state.session?.aiReceiptExtractionAvailable) return;
  // Receipt images leave the organisation: ask every time.
  if (!window.confirm(t("staff.expense.aiExtractConfirm"))) return;
  const finishOperation = beginFormOperation(button, "staff.expense.aiExtracting");
  try {
    const saved = await saveData("expense", collectExpenseData());
    const refreshed = normalizeSubmission(extractSubmission(await api.getSubmission(saved.id)));
    if (!refreshed?.id) throw new ApiError("invalid_submission_response", 500);
    state.current = refreshed;
    const result = await api.extractExpenseDocuments(refreshed.id);
    if (!Array.isArray(result.items) || !result.items.length) {
      showToast("staff.expense.aiExtractEmpty", "error");
      return;
    }
    const existing = collectExpenseItems().filter((item) => item.date || item.documentNumber || item.vendor || item.description || item.amount);
    const replace = !existing.length || window.confirm(t("staff.expense.aiReplaceConfirm", { count: result.items.length }));
    if (!replace) return;
    const items = result.items.map((item) => {
      const id = item.sourceAttachmentId ? [item.sourceAttachmentId] : [];
      return {
        key: expenseRowKey(), date: item.date, documentNumber: item.documentNumber,
        vendor: item.vendor, description: item.description, amount: item.amount,
        receiptAttachmentIds: item.evidenceType === "payment" ? [] : id,
        paymentAttachmentIds: item.evidenceType === "receipt" ? [] : id
      };
    });
    const updated = { ...refreshed, data: { ...collectExpenseData(), items } };
    renderForm("expense", updated);
    if (result.warnings?.length) {
      window.alert(`${t("staff.expense.aiWarnings")}\n\n${result.warnings.map((entry) => `• ${entry}`).join("\n")}`);
    }
    showToast("staff.expense.aiExtracted", "success", { count: items.length });
  } catch (error) {
    handleError(error);
  } finally {
    finishOperation();
  }
}

function documentPreviewOptions(type, data, attachments, submission = state.current) {
  if (type !== "expense") return { attachments };
  const recipientEmail = submission?.reimbursementRecipientEmail || data.reimbursementRecipientEmail;
  const approvedRecipient = (state.session?.reimbursementRecipients || [])
    .find((recipient) => recipient.email === recipientEmail);
  const reimbursementRecipient = approvedRecipient || (recipientEmail ? {
    email: recipientEmail,
    name: submission?.reimbursementRecipientName || data.person || recipientEmail
  } : {
    email: submission?.creatorEmail || state.session?.user?.email || "",
    name: submission?.creatorName || submission?.creatorEmail || state.session?.user?.name || data.person || "—"
  });
  return {
    attachments,
    submission: { id: submission?.id || state.editingId },
    reimbursementRecipient
  };
}

function renderPreview(type, data, attachments = previewAttachments()) {
  state.view = "preview";
  state.preview = { type, data, attachments };
  setActiveNavigation("preview");

  elements.viewRoot.innerHTML = `
    <section class="staff-preview-view staff-preview-view--${escapeHtml(type)}">
      ${pageHeader({
        eyebrow: "staff.preview.eyebrow",
        title: "staff.preview.title",
        description: `staff.${type}.previewDescription`,
        backView: ""
      })}
      <div class="staff-preview-toolbar">
        <div>
          <span aria-hidden="true">◉</span>
          <p>
            <strong>${escapeHtml(t("staff.preview.label"))}</strong>
            <small>${escapeHtml(t("staff.preview.notPublished"))}</small>
          </p>
        </div>
        <button class="staff-button staff-button--ghost" type="button" data-action="edit-preview">
          <span aria-hidden="true">←</span>
          <span>${escapeHtml(t(type === "expense" ? "staff.preview.back" : "staff.preview.edit"))}</span>
        </button>
      </div>
      <div class="staff-preview-canvas">
        ${renderSubmissionPreview(type, data, documentPreviewOptions(type, data, attachments))}
      </div>
      <footer class="staff-preview-actions">
        <button class="staff-button staff-button--ghost" type="button" data-action="save-preview">
          <span aria-hidden="true">✓</span>
          <span>${escapeHtml(t("staff.form.saveDraft"))}</span>
        </button>
        <button class="staff-button staff-button--primary" type="button" data-action="submit-preview">
          <span>${escapeHtml(t(type === "invoice" ? "staff.preview.createInvoice" : "staff.preview.confirmSubmit"))}</span>
          <span aria-hidden="true">→</span>
        </button>
      </footer>
    </section>
  `;
  focusMain();
  renderSubmissionDeliveryState();
}

async function openPreview(button) {
  if (state.formOperation || state.previewing || !state.formType) return;
  if (!validateCurrentForm()) return;
  state.previewing = true;
  const finishOperation = beginFormOperation(button, "staff.common.working");
  releaseObjectUrls();
  const type = state.formType;
  const collected = collectFormData();
  const transientData = Object.fromEntries(
    Object.entries(collected).filter(([key]) => key.startsWith("_"))
  );

  try {
    const saved = await saveData(type, collected);
    const payload = await api.getSubmission(saved.id);
    const refreshed = normalizeSubmission(extractSubmission(payload));
    if (refreshed?.id !== saved.id) throw new ApiError("invalid_submission_response", 502, payload);
    state.current = refreshed;
    state.editingId = refreshed.id;
    state.validationIssues = [];
    renderPreview(type, { ...refreshed.data, ...transientData }, previewAttachments());
  } catch (error) {
    handlePreviewError(error);
  } finally {
    state.previewing = false;
    finishOperation();
  }
}

function hasPrimaryExpenseDocument() {
  const existing = Array.isArray(state.current?.attachments)
    ? state.current.attachments.some((attachment) => attachment.kind === "primary")
    : false;
  return existing || (state.pendingFiles.get("expense-primary")?.length || 0) > 0;
}

function renderSubmissionSuccess(type, record) {
  state.view = "success";
  state.lastSubmitted = { type, record };
  setActiveNavigation("mine");
  elements.viewRoot.innerHTML = `
    <section class="staff-success-view" role="status">
      <span class="staff-success-icon" aria-hidden="true">✓</span>
      <span class="staff-eyebrow">${escapeHtml(t("staff.success.eyebrow"))}</span>
      <h1>${escapeHtml(t(`staff.success.${type}Title`))}</h1>
      <p>${escapeHtml(t(`staff.success.${type}Text`))}</p>
      <div class="staff-success-actions">
        <button class="staff-button staff-button--primary" type="button" data-action="navigate" data-view="mine">
          ${escapeHtml(t("staff.home.mySubmissions"))}
        </button>
        <button class="staff-button staff-button--ghost" type="button" data-action="navigate" data-view="home">
          ${escapeHtml(t("staff.navigation.home"))}
        </button>
      </div>
    </section>
  `;
  focusMain();
}

async function recoverCompletedSubmission(error) {
  if ((!state.submissionAttempted && !(error instanceof ApiError && [403, 409].includes(error.status))) ||
      !state.editingId || !state.preview) {
    return false;
  }
  try {
    const payload = await api.getSubmission(state.editingId);
    const record = normalizeSubmission(extractSubmission(payload));
    const completedStatuses = state.preview.type === "invoice"
      ? ["approved"]
      : state.preview.type === "news"
        ? ["published"]
        : ["submitted"];
    if (record?.id !== state.editingId || !completedStatuses.includes(String(record.status || "").toLowerCase())) return false;
    if (state.preview.type === "news") {
      // A legacy PUBLISHED database row alone is not proof that GitHub has it.
      // The idempotent submit endpoint reconciles the repository before success.
      const confirmed = normalizeSubmission(extractSubmission(await api.submitSubmission(record.id)));
      if (confirmed?.id !== record.id || String(confirmed.status || "").toLowerCase() !== "published") return false;
    }
    const type = state.preview.type;
    showToast(`staff.success.${type}Toast`, "success");
    resetFormState();
    renderSubmissionSuccess(type, record);
    return true;
  } catch {
    return false;
  }
}

async function savePreview(button, submit = false) {
  if (state.formOperation || !state.preview) return;
  if (state.deliveryError === "SUBMISSION_DELIVERY_UNCERTAIN") return;
  if (submit && state.submitting) return;
  // Row-linked reports are checked per row by the server; older reports keep
  // the single primary-document requirement.
  const rowLinkedExpense = (state.preview.data?.items || []).some((item) =>
    Array.isArray(item?.receiptAttachmentIds));
  if (submit && state.preview.type === "expense" && !rowLinkedExpense && !hasPrimaryExpenseDocument()) {
    showToast("staff.errors.primaryAttachmentRequired", "error");
    return;
  }
  if (submit) {
    state.submitting = true;
    state.deliveryError = null;
    state.validationIssues = [];
    document.querySelector(".staff-delivery-notice")?.remove();
    document.querySelector(".staff-validation-summary")?.remove();
  }
  const operationLabel = submit
    ? state.preview.type === "news" ? "staff.news.publishing" : "staff.preview.submitting"
    : "staff.form.saving";
  const finishOperation = beginFormOperation(button, operationLabel);

  try {
    // A disconnected response does not prove the submit failed. Confirm its
    // persisted status before trying to PATCH a now-finalized submission.
    if (submit && state.submissionAttempted && await recoverCompletedSubmission(null)) return;
    const saved = await saveData(state.preview.type, state.preview.data);

    if (submit) {
      state.submissionAttempted = true;
      const payload = await api.submitSubmission(saved.id);
      const submitted = normalizeSubmission(extractSubmission(payload));
      const completedStatuses = state.preview.type === "invoice"
        ? ["approved"] : state.preview.type === "news" ? ["published"] : ["submitted"];
      if (!submitted?.id || submitted.id !== saved.id ||
          !completedStatuses.includes(String(submitted.status || "").toLowerCase())) {
        throw new ApiError("invalid_submission_response", 500, payload);
      }
      showToast(`staff.success.${state.preview.type}Toast`, "success");
      const submittedType = state.preview.type;
      resetFormState();
      renderSubmissionSuccess(submittedType, submitted);
    } else {
      showToast("staff.form.saved", "success");
    }
  } catch (error) {
    if (submit) {
      if (!await recoverCompletedSubmission(error)) handleSubmissionError(error);
    } else {
      handleError(error);
    }
  } finally {
    if (submit) state.submitting = false;
    finishOperation();
  }
}

function updateLineLegends(type) {
  document.querySelectorAll(`[data-line-item="${type}"]`).forEach((row, index) => {
    const legend = row.querySelector("legend");
    if (legend) legend.textContent = t(type === "news-link" ? "staff.news.linkLegend" : `staff.${type}.itemLegend`, { number: index + 1 });
  });
}

function updateLiveTotals() {
  const expenseTotal = collectExpenseItems().reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const expenseTarget = document.getElementById("expenseLiveTotal");
  if (expenseTarget) expenseTarget.textContent = formatMoney(expenseTotal);

  const currency = inputValue("invoiceCurrency") || "EUR";
  let invoiceTotal = 0;

  document.querySelectorAll('[data-line-item="invoice"]').forEach((row) => {
    const quantity = Number(row.querySelector('[id^="invoiceQuantity"]')?.value) || 0;
    const unitPrice = Number(row.querySelector('[id^="invoiceUnitPrice"]')?.value) || 0;
    const lineTotal = quantity * unitPrice;
    invoiceTotal += lineTotal;
    const target = row.querySelector("[data-invoice-line-total]");
    if (target) target.textContent = formatMoney(lineTotal, currency);
  });

  const invoiceTarget = document.getElementById("invoiceLiveTotal");
  if (invoiceTarget) invoiceTarget.textContent = formatMoney(invoiceTotal, currency);
}

function isEditableStatus(status) {
  return ["draft", "needs_changes"].includes(String(status || "").toLowerCase());
}

function isReviewableStatus(status) {
  return ["submitted", "under_review"].includes(String(status || "").toLowerCase());
}

function attachmentName(attachment) {
  return attachment.originalName || attachment.filename || attachment.name || t("staff.files.attachment");
}

function formatFileSize(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) return "";
  if (size < 1024) return t("staff.files.bytes", { count: size });
  if (size < 1024 * 1024) return t("staff.files.kilobytes", { count: Math.round(size / 1024) });
  return t("staff.files.megabytes", { count: (size / (1024 * 1024)).toFixed(1) });
}

function attachmentsSection(record, editable = false) {
  const attachments = Array.isArray(record.attachments) ? record.attachments : [];
  return `
    <section class="staff-detail-section">
      <div class="staff-section-heading">
        <div>
          <span>${escapeHtml(t("staff.files.eyebrow"))}</span>
          <h2>${escapeHtml(t("staff.files.title"))}</h2>
        </div>
      </div>
      <div class="staff-attachment-list">
        ${attachments.length ? attachments.map((attachment) => `
          <a class="staff-attachment" href="/api/staff/attachments/${encodeURIComponent(attachment.id)}/download" target="_blank" rel="noopener">
            <span class="staff-attachment-icon" aria-hidden="true">▧</span>
            <span>
              <strong>${escapeHtml(attachmentName(attachment))}</strong>
              <small>${escapeHtml(formatFileSize(attachment.size))}</small>
            </span>
            <span aria-hidden="true">↓</span>
          </a>
        `).join("") : `<p class="staff-empty-copy">${escapeHtml(t("staff.files.empty"))}</p>`}
      </div>
      ${editable ? `
        <label class="staff-detail-upload">
          <input
            type="file"
            data-upload-submission="${escapeHtml(record.id)}"
            accept=".pdf,.jpg,.jpeg,.png,.webp,.docx,.xlsx,application/pdf,image/jpeg,image/png,image/webp"
            multiple
          >
          <span aria-hidden="true">＋</span>
          <span>${escapeHtml(t("staff.files.addMore"))}</span>
        </label>
      ` : ""}
    </section>
  `;
}

function detailActions(record, scope) {
  const editable = isEditableStatus(record.status) && scope !== "review";
  const reviewable = scope === "review" && isReviewableStatus(record.status) && canReview();
  const hasDocument = ["expense", "invoice"].includes(record.type);
  const documentAction = hasDocument && templateAvailable(record.type)
    ? `<a class="staff-button staff-button--secondary" href="/api/staff/submissions/${encodeURIComponent(record.id)}/document" target="_blank" rel="noopener">
         <span aria-hidden="true">↓</span><span>${escapeHtml(t("staff.detail.document"))}</span>
       </a>${['invoice', 'expense'].includes(record.type) ? `<a class="staff-button staff-button--secondary" href="/api/staff/submissions/${encodeURIComponent(record.id)}/document?format=pdf" target="_blank" rel="noopener">↓ PDF</a>` : ''}`
    : hasDocument
      ? `<p class="staff-template-warning staff-template-warning--inline" role="status">${escapeHtml(t(`staff.templates.${record.type}Missing`))}</p>`
      : "";

  if (reviewable) {
    return `
      <div class="staff-review-actions">
        <button class="staff-button staff-button--success" type="button" data-action="open-review" data-decision="approve" data-id="${escapeHtml(record.id)}">
          <span aria-hidden="true">✓</span><span>${escapeHtml(t("staff.review.approve"))}</span>
        </button>
        <button class="staff-button staff-button--warning" type="button" data-action="open-review" data-decision="needs_changes" data-id="${escapeHtml(record.id)}">
          <span aria-hidden="true">↩</span><span>${escapeHtml(t("staff.review.needsChanges"))}</span>
        </button>
        ${record.type === "expense" ? `
        <button class="staff-button staff-button--danger" type="button" data-action="open-review" data-decision="reject" data-id="${escapeHtml(record.id)}">
          <span aria-hidden="true">✕</span><span>${escapeHtml(t("staff.review.reject"))}</span>
        </button>` : ""}
        ${documentAction}
      </div>
    `;
  }

  return `
    <div class="staff-detail-actions">
      ${editable ? `
        <button class="staff-button staff-button--ghost" type="button" data-action="edit-submission" data-id="${escapeHtml(record.id)}">
          <span aria-hidden="true">✎</span><span>${escapeHtml(t("staff.detail.edit"))}</span>
        </button>
      ` : ""}
      ${newsManagementActions(record, scope)}
      ${documentAction}
    </div>
  `;
}

// Published news can be withdrawn (it returns to draft and leaves the public
// site); drafts can be deleted. The server re-checks ownership/permissions.
function newsManagementActions(record, scope) {
  if (record.type !== "news") return "";
  const canManage = scope === "mine" || hasAnyPermission("news:unpublish:all");
  if (!canManage) return "";
  const status = String(record.status || "").toLowerCase();
  const id = escapeHtml(record.id);
  if (status === "published") {
    return `<button class="staff-button staff-button--warning" type="button" data-action="unpublish-news" data-id="${id}">
      <span aria-hidden="true">↧</span><span>${escapeHtml(t("staff.news.unpublish"))}</span></button>`;
  }
  if (isEditableStatus(status)) {
    return `<button class="staff-button staff-button--danger" type="button" data-action="delete-news" data-id="${id}">
      <span aria-hidden="true">✕</span><span>${escapeHtml(t("staff.news.delete"))}</span></button>`;
  }
  return "";
}

async function manageNews(button, kind) {
  const id = button.dataset.id;
  if (!id || !window.confirm(t(kind === "unpublish" ? "staff.news.unpublishConfirm" : "staff.news.deleteConfirm"))) return;
  button.disabled = true;
  try {
    if (kind === "unpublish") {
      await api.unpublishSubmission(id);
      showToast("staff.news.unpublished", "success");
      await renderDetail(id, state.listScope === "review" ? "review" : "mine");
    } else {
      await api.deleteSubmission(id);
      showToast("staff.news.deleted", "success");
      await navigate("mine", { type: "news" });
    }
  } catch (error) {
    button.disabled = false;
    handleError(error);
  }
}

function creatorName(record) {
  return record.creator?.name || record.creatorName || record.createdBy?.name || record.creator?.email || record.creatorEmail || "";
}

async function renderDetail(id, scope = "mine") {
  state.view = "detail";
  renderLoading("staff.detail.loading");

  try {
    const payload = await api.getSubmission(id);
    const record = normalizeSubmission(extractSubmission(payload));

    if (!record?.id) throw new ApiError("not_found", 404, payload);
    state.current = record;
    state.editingId = record.id;
    state.formType = record.type;

    const editable = isEditableStatus(record.status) && scope !== "review";
    elements.viewRoot.innerHTML = `
      <section class="staff-detail-view">
        ${pageHeader({
          eyebrow: typeKey(record.type),
          title: `staff.${record.type}.detailTitle`,
          description: "staff.detail.description",
          backView: scope === "review" ? "review" : "mine"
        })}

        <div class="staff-detail-summary">
          <span class="staff-type-icon staff-type-icon--${escapeHtml(record.type)}" aria-hidden="true">
            ${record.type === "news" ? "✦" : record.type === "expense" ? "€" : "↗"}
          </span>
          <div>
            <small>${escapeHtml(t(typeKey(record.type)))}</small>
            <h2>${escapeHtml(submissionTitle(record))}</h2>
            <p>${escapeHtml(t("staff.detail.updated", { date: formatDateTime(record.updatedAt || record.createdAt) }))}</p>
          </div>
          <span class="staff-status staff-status--${escapeHtml(String(record.status).toLowerCase())}">${escapeHtml(t(statusKey(record.status)))}</span>
        </div>

        ${creatorName(record) ? `
          <p class="staff-detail-owner">${escapeHtml(t("staff.detail.createdBy", { name: creatorName(record) }))}</p>
        ` : ""}
        ${reviewBanner(record)}
        ${detailActions(record, scope)}
        ${record.type === "expense" ? expensePaymentSection(record, scope) : ""}

        <section class="staff-detail-section staff-detail-section--preview">
          <div class="staff-section-heading">
            <div>
              <span>${escapeHtml(t("staff.preview.eyebrow"))}</span>
              <h2>${escapeHtml(t("staff.detail.previewTitle"))}</h2>
            </div>
          </div>
          <div class="staff-preview-canvas">
            ${renderSubmissionPreview(record.type, record.data, documentPreviewOptions(record.type, record.data, record.attachments, record))}
          </div>
        </section>

        ${attachmentsSection(record, editable)}
      </section>
    `;
    applyTranslations(elements.viewRoot);
  } catch (error) {
    elements.viewRoot.innerHTML = `
      ${pageHeader({
        eyebrow: "staff.detail.eyebrow",
        title: "staff.errors.notFoundTitle",
        description: "staff.errors.notFound",
        backView: scope === "review" ? "review" : "mine"
      })}
      ${inlineError(friendlyErrorKey(error))}
    `;
  }
}

// Client-side search over the loaded cards (number, project, person, title).
function filterSubmissionCards(query) {
  const list = document.getElementById("submissionList");
  if (!list) return;
  const needle = String(query || "").trim().toLocaleLowerCase("et");
  let visible = 0;
  for (const card of list.querySelectorAll(":scope > *:not(.staff-search-empty)")) {
    const match = !needle || card.textContent.toLocaleLowerCase("et").includes(needle);
    card.hidden = !match;
    if (match) visible += 1;
  }
  list.querySelector(".staff-search-empty")?.remove();
  if (needle && !visible) {
    const empty = document.createElement("p");
    empty.className = "staff-search-empty";
    empty.setAttribute("role", "status");
    empty.textContent = t("staff.list.searchEmpty");
    list.append(empty);
  }
}

// Approval and payment are separate facts: an approved report shows
// "payment pending" until finance records the actual bank transfer.
function expensePaymentSection(record, scope) {
  if (record.status !== "APPROVED") return "";
  const payment = record.payment;
  if (payment) {
    return `
      <section class="staff-detail-section staff-payment-section" data-state="paid">
        <h2>${escapeHtml(t("staff.payment.title"))}</h2>
        <p>${escapeHtml(t("staff.payment.paid", { date: String(payment.paidOn).split("-").reverse().join("."), amount: formatMoney(payment.amountCents / 100) }))}</p>
        ${payment.bankReference ? `<p><small>${escapeHtml(t("staff.payment.reference", { reference: payment.bankReference }))}</small></p>` : ""}
      </section>`;
  }
  const canRecord = scope === "review" && canReview() && record.creatorId !== state.session?.user?.id;
  if (!canRecord) {
    return `<section class="staff-detail-section staff-payment-section"><h2>${escapeHtml(t("staff.payment.title"))}</h2>
      <p>${escapeHtml(t("staff.payment.notPaid"))}</p></section>`;
  }
  if (record.paymentsEnabled === false) {
    return `<section class="staff-detail-section staff-payment-section"><h2>${escapeHtml(t("staff.payment.title"))}</h2>
      <p>${escapeHtml(t("staff.payment.notEnabled"))}</p></section>`;
  }
  const total = (record.data?.items || []).reduce((sum, item) =>
    sum + Math.round(Number(item.requestedEUR ?? item.amount ?? 0) * 100), 0) / 100;
  return `
    <section class="staff-detail-section staff-payment-section">
      <h2>${escapeHtml(t("staff.payment.title"))}</h2>
      <p>${escapeHtml(t("staff.payment.intro"))}</p>
      <form id="expensePaymentForm" class="staff-form-grid" data-id="${escapeHtml(record.id)}" novalidate>
        ${field({ id: "paymentPaidOn", label: "staff.payment.paidOn", type: "date", required: true })}
        ${field({ id: "paymentAmount", label: "staff.payment.amount", type: "number", value: total.toFixed(2), required: true, min: "0.01", step: "0.01", inputmode: "decimal" })}
        ${field({ id: "paymentBankReference", label: "staff.payment.bankReference", required: true, maxLength: 120 })}
        ${field({ id: "paymentNote", label: "staff.payment.note", type: "textarea", rows: 2, wide: true, maxLength: 2000 })}
        ${checkboxField({ id: "paymentConfirm", label: "staff.payment.confirm" })}
        <div class="staff-field--wide">
          <button class="staff-button staff-button--primary" type="button" data-action="record-payment" data-id="${escapeHtml(record.id)}">
            ${escapeHtml(t("staff.payment.submit"))}
          </button>
        </div>
      </form>
    </section>`;
}

async function submitExpensePayment(button) {
  const id = button.dataset.id;
  const confirm = document.getElementById("paymentConfirm");
  if (!id || !confirm?.checked) {
    confirm?.focus();
    showToast("staff.payment.confirm", "error");
    return;
  }
  setBusy(button, true, "staff.form.saving");
  try {
    await api.recordExpensePayment(id, {
      paidOn: inputValue("paymentPaidOn"),
      amountEUR: Number(inputValue("paymentAmount")),
      bankReference: inputValue("paymentBankReference"),
      note: inputValue("paymentNote")
    });
    showToast("staff.payment.saved", "success");
    await renderDetail(id, "review");
  } catch (error) {
    const fields = Array.isArray(error?.payload?.fields) ? error.payload.fields : [];
    if (fields.length) {
      showToast(fields.map((issue) => issue.message).filter(Boolean).join(" ") || "staff.errors.validation", "error");
    } else {
      handleError(error);
    }
  } finally {
    setBusy(button, false);
  }
}

function openReviewDialog(id, decision) {
  state.review.submissionId = id;
  state.review.decision = decision;
  elements.reviewComment.value = "";
  elements.reviewDecisionDescription.textContent = t(`staff.review.decision.${decision}`);
  const commentRequired = decision !== "approve";
  elements.reviewComment.required = commentRequired;
  elements.reviewCommentHint.textContent = t(
    commentRequired ? "staff.review.commentRequired" : "staff.review.commentOptional"
  );
  elements.reviewConfirmButton.className = `staff-button staff-button--${
    decision === "approve" ? "success" : decision === "reject" ? "danger" : "warning"
  }`;
  elements.reviewDialog.showModal();
  elements.reviewComment.focus();
}

function closeReviewDialog() {
  elements.reviewDialog.close();
  state.review.submissionId = null;
  state.review.decision = "";
}

async function confirmReview() {
  const { submissionId, decision } = state.review;
  const comment = elements.reviewComment.value.trim();

  if (!submissionId || !decision) return;

  if (decision !== "approve" && !comment) {
    elements.reviewComment.focus();
    showToast("staff.review.commentRequired", "error");
    return;
  }

  setBusy(elements.reviewConfirmButton, true, "staff.review.saving");

  try {
    await api.reviewSubmission(submissionId, decision, comment);
    closeReviewDialog();
    showToast(`staff.review.success.${decision}`, "success");
    await navigate("review");
  } catch (error) {
    handleError(error);
  } finally {
    setBusy(elements.reviewConfirmButton, false);
  }
}

function auditActionKey(action) {
  const normalized = String(action || "other").trim().toLowerCase();
  const known = new Set([
    "news_created",
    "news_submitted",
    "news_approved",
    "news_returned",
    "expense_created",
    "expense_submitted",
    "expense_approved",
    "expense_returned",
    "expense_notification_sent",
    "expense_notification_failed",
    "invoice_created",
    "invoice_confirmed",
    "login_success",
    "logout"
  ]);
  return `staff.audit.action.${known.has(normalized) ? normalized : "other"}`;
}

async function renderAudit() {
  state.view = "audit";
  elements.viewRoot.innerHTML = `
    <section class="staff-audit-view">
      ${pageHeader({
        eyebrow: "staff.audit.eyebrow",
        title: "staff.audit.title",
        description: "staff.audit.description"
      })}
      <div id="auditList" class="staff-audit-list">
        <div class="staff-inline-loading" role="status">
          <span class="staff-loader" aria-hidden="true"></span>
          <p>${escapeHtml(t("staff.common.loading"))}</p>
        </div>
      </div>
    </section>
  `;

  try {
    const payload = await api.audit();
    const entries = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.entries)
        ? payload.entries
        : Array.isArray(payload?.items)
          ? payload.items
          : [];
    const target = document.getElementById("auditList");
    if (!target) return;

    target.innerHTML = entries.length ? `
      <div class="staff-audit-table-wrap">
        <table class="staff-audit-table">
          <thead>
            <tr>
              <th>${escapeHtml(t("staff.audit.time"))}</th>
              <th>${escapeHtml(t("staff.audit.user"))}</th>
              <th>${escapeHtml(t("staff.audit.actionLabel"))}</th>
              <th>${escapeHtml(t("staff.audit.item"))}</th>
            </tr>
          </thead>
          <tbody>
            ${entries.map((entry) => `
              <tr>
                <td data-label="${escapeHtml(t("staff.audit.time"))}">${escapeHtml(formatDateTime(entry.createdAt || entry.timestamp))}</td>
                <td data-label="${escapeHtml(t("staff.audit.user"))}">${escapeHtml(entry.actorName || entry.actorEmail || entry.user?.email || t("staff.common.notProvided"))}</td>
                <td data-label="${escapeHtml(t("staff.audit.actionLabel"))}"><span class="staff-audit-action">${escapeHtml(t(auditActionKey(entry.action || entry.event)))}</span></td>
                <td data-label="${escapeHtml(t("staff.audit.item"))}">${escapeHtml(entry.resourceType ? t(typeKey(entry.resourceType)) : t("staff.audit.system"))}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    ` : emptyState("staff.audit.emptyTitle", "staff.audit.emptyText");
  } catch (error) {
    const target = document.getElementById("auditList");
    if (target) target.innerHTML = inlineError("staff.errors.auditLoad");
  }
}

function openAiDialog(button) {
  const target = document.getElementById(button.dataset.target || "");
  if (!target) return;

  const text = target.value.trim();

  if (!text) {
    target.focus();
    showToast("staff.ai.emptyText", "error");
    return;
  }

  state.ai.target = target;
  state.ai.requestId += 1;
  setBusy(elements.aiGenerateButton, false);
  state.ai.field = button.dataset.field || target.name || target.id;
  state.ai.suggestion = "";
  elements.aiOriginal.textContent = text;
  elements.aiSuggestion.textContent = t("staff.ai.suggestionEmpty");
  elements.aiMode.value = button.dataset.mode || "fix_language";
  elements.aiUseButton.disabled = true;
  elements.aiDialog.showModal();
  elements.aiGenerateButton.focus();
}

function closeAiDialog() {
  state.ai.requestId += 1;
  elements.aiDialog.close();
  state.ai.target = null;
  state.ai.field = "";
  state.ai.suggestion = "";
}

async function generateAiSuggestion() {
  if (!state.ai.target) return;
  const target = state.ai.target;
  const original = target.value.trim();

  if (!original) {
    showToast("staff.ai.emptyText", "error");
    return;
  }

  const requestId = ++state.ai.requestId;
  state.ai.suggestion = "";
  setBusy(elements.aiGenerateButton, true, "staff.ai.working");
  elements.aiSuggestion.textContent = t("staff.ai.working");
  elements.aiUseButton.disabled = true;

  try {
    const payload = await api.improveText({
      text: original,
      field: state.ai.field,
      mode: elements.aiMode.value,
      language: window.I18N?.getLanguage() || "et"
    });
    if (requestId !== state.ai.requestId || state.ai.target !== target || !elements.aiDialog.open) return;
    const value = payload?.suggestion ?? payload?.text ?? payload?.outputText;
    const suggestion = typeof value === "string" ? value.trim() : "";

    if (!suggestion) {
      throw new ApiError("empty_ai_response", 502, payload);
    }

    state.ai.suggestion = suggestion;
    elements.aiSuggestion.textContent = suggestion;
    elements.aiUseButton.disabled = false;
  } catch (error) {
    if (requestId !== state.ai.requestId || state.ai.target !== target || !elements.aiDialog.open) return;
    elements.aiSuggestion.textContent = t(friendlyErrorKey(error));
    handleError(error);
  } finally {
    if (requestId === state.ai.requestId) setBusy(elements.aiGenerateButton, false);
  }
}

function useAiSuggestion() {
  if (!state.ai.target || !state.ai.suggestion) return;
  const target = state.ai.target;
  target.value = state.ai.suggestion;
  target.dispatchEvent(new Event("input", { bubbles: true }));
  closeAiDialog();
  target.focus();
  showToast("staff.ai.applied", "success");
}

function addLine(type) {
  const container = document.getElementById(type === "expense" ? "expenseItems" : type === "invoice" ? "invoiceItems" : "newsLinks");
  if (!container) return;
  if (type === "news-link" && container.children.length >= 10) return showToast("staff.news.linkLimit", "error");
  const uniqueIndex = Date.now();
  container.insertAdjacentHTML(
    "beforeend",
    type === "expense" ? expenseItemRow({}, uniqueIndex) : type === "invoice" ? invoiceItemRow({}, uniqueIndex) : newsLinkRow({}, uniqueIndex)
  );
  applyTranslations(container.lastElementChild);
  updateLineLegends(type);
  updateLiveTotals();
  container.lastElementChild?.querySelector("input")?.focus();
}

function removeLine(button) {
  const row = button.closest("[data-line-item]");
  if (!row) return;
  const type = row.dataset.lineItem;
  const rows = document.querySelectorAll(`[data-line-item="${type}"]`);

  if (type !== "news-link" && rows.length <= 1) {
    showToast(`staff.${type}.oneItemRequired`, "error");
    return;
  }

  row.remove();
  updateLineLegends(type);
  updateLiveTotals();
}

function moveNewsLink(button) {
  const row = button.closest('[data-line-item="news-link"]');
  if (!row) return;
  const sibling = button.dataset.direction === "up" ? row.previousElementSibling : row.nextElementSibling;
  if (!sibling) return;
  if (button.dataset.direction === "up") row.parentElement.insertBefore(row, sibling);
  else row.parentElement.insertBefore(sibling, row);
  updateLineLegends("news-link");
}

function slugify(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
}

function updateSelectedFiles(input) {
  const group = input.dataset.fileGroup;
  if (!group) return;
  const files = [...(input.files || [])];
  if (group === "news-main" && files.length && (state.localNewsFile || localNewsImagePath(inputValue("newsImage")))) {
    input.value = "";
    showToast("staff.news.localImageConflict", "error");
    return;
  }
  state.pendingFiles.set(group, files);
  const copy = input.closest(".staff-file-field")?.querySelector(".staff-file-copy small");
  if (copy) {
    copy.textContent = files.length
      ? t("staff.files.selectedCount", { count: files.length })
      : t("staff.files.noneSelected");
  }
}

async function uploadDetailFiles(input) {
  const id = input.dataset.uploadSubmission;
  const files = [...(input.files || [])];
  if (!id || !files.length) return;
  input.disabled = true;

  try {
    for (const file of files) {
      await api.uploadAttachment(id, file, "additional");
    }
    showToast("staff.files.uploaded", "success", { count: files.length });
    await renderDetail(id, "mine");
  } catch (error) {
    handleError(error);
  } finally {
    input.disabled = false;
  }
}

async function editSubmission(id) {
  try {
    let record = state.current?.id === id ? state.current : null;

    if (!record) {
      record = normalizeSubmission(extractSubmission(await api.getSubmission(id)));
    }

    if (!record || !isEditableStatus(record.status)) {
      showToast("staff.errors.notEditable", "error");
      return;
    }

    renderForm(record.type, record);
  } catch (error) {
    handleError(error);
  }
}

async function handleLogout() {
  setBusy(elements.logoutButton, true, "staff.header.loggingOut");

  try {
    await api.logout();
    state.session = null;
    setCsrfToken("");
    resetFormState();
    await loadSession();
  } catch (error) {
    handleError(error, { allowSessionReset: false });
  } finally {
    setBusy(elements.logoutButton, false);
  }
}

async function handleAction(button) {
  if (state.formOperation || button.disabled) return;
  const action = button.dataset.action;

  if (action === "navigate") {
    await navigate(button.dataset.view, { type: button.dataset.type || "" });
    return;
  }

  if (action === "toggle-more") {
    if (moreMenuOpen()) closeMoreMenu();
    else openMoreMenu();
    return;
  }

  if (action === "close-more") {
    closeMoreMenu({ focusButton: true });
    return;
  }

  if (action === "start-form") {
    resetFormState();
    renderForm(button.dataset.type);
    return;
  }

  if (action === "filter-submissions") {
    await renderList(state.listScope, button.dataset.type || "", button.dataset.stage || "");
    return;
  }

  if (action === "record-payment") {
    await submitExpensePayment(button);
    return;
  }

  if (action === "open-submission") {
    await navigate("detail", { id: button.dataset.id, scope: button.dataset.scope });
    return;
  }

  if (action === "save-draft") {
    await saveDraft(button);
    return;
  }

  if (action === "extract-expense-documents") {
    await extractExpenseDocuments(button);
    return;
  }

  if (action === "save-news-local-image") {
    await saveLocalNewsImage(button);
    return;
  }

  if (action === "clear-news-local-image") {
    state.localNewsFile = null;
    document.getElementById("newsLocalImage").value = "";
    updateLocalNewsImageSelection();
    return;
  }

  if (action === "edit-preview") {
    if (state.preview) {
      renderForm(state.preview.type, {
        ...(state.current || {}),
        id: state.editingId,
        type: state.preview.type,
        data: state.preview.data,
        status: state.current?.status || "DRAFT"
      });
    }
    return;
  }

  if (action === "save-preview") {
    await savePreview(button, false);
    return;
  }

  if (action === "submit-preview") {
    await savePreview(button, true);
    return;
  }

  if (action === "add-line") {
    addLine(button.dataset.type);
    return;
  }

  if (action === "remove-line") {
    removeLine(button);
    return;
  }

  if (action === "move-link") {
    moveNewsLink(button);
    return;
  }

  if (action === "unpublish-news" || action === "delete-news") {
    await manageNews(button, action === "unpublish-news" ? "unpublish" : "delete");
    return;
  }

  if (action === "edit-submission") {
    await editSubmission(button.dataset.id);
    return;
  }

  if (action === "open-review") {
    openReviewDialog(button.dataset.id, button.dataset.decision);
    return;
  }

  if (action === "close-review") {
    closeReviewDialog();
    return;
  }

  if (action === "confirm-review") {
    await confirmReview();
    return;
  }

  if (action === "open-ai") {
    openAiDialog(button);
    return;
  }

  if (action === "close-ai") {
    closeAiDialog();
    return;
  }

  if (action === "generate-ai") {
    await generateAiSuggestion();
    return;
  }

  if (action === "use-ai") {
    useAiSuggestion();
    return;
  }

  if (action === "reload-view") {
    await navigate(state.view === "detail" ? state.listScope : state.view);
  }
}

function attachEvents() {
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && moreMenuOpen()) closeMoreMenu({ focusButton: true });
  });
  // The menu only exists on narrow screens; widening the window closes it.
  window.matchMedia?.("(min-width: 901px)").addEventListener?.("change", (query) => {
    if (query.matches) closeMoreMenu();
  });

  document.addEventListener("click", (event) => {
    const languageButton = event.target.closest(".lang-button[data-lang]");
    if (!languageButton || !["form", "preview"].includes(state.view)) return;
    // The shared site switcher reloads the page; keep this form and its files in memory.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (state.formOperation || languageButton.disabled) return;
    window.I18N?.setLanguage(languageButton.dataset.lang, { reload: false });
    const url = new URL(window.location.href);
    url.searchParams.set("lang", languageButton.dataset.lang);
    window.history.replaceState(null, "", url);
  }, true);

  document.addEventListener("click", async (event) => {
    const actionButton = event.target.closest("[data-action]");

    if (actionButton) {
      event.preventDefault();
      await handleAction(actionButton);
      return;
    }

    if (
      !elements.userMenu.hidden &&
      !elements.userMenu.contains(event.target) &&
      !elements.userMenuButton.contains(event.target)
    ) {
      elements.userMenu.hidden = true;
      elements.userMenuButton.setAttribute("aria-expanded", "false");
    }
  });

  document.addEventListener("submit", (event) => {
    if (event.target.id !== "submissionForm") return;
    event.preventDefault();
    const button = event.submitter || event.target.querySelector('button[type="submit"]');
    void openPreview(button);
  });

  document.addEventListener("change", (event) => {
    const target = event.target;
    clearControlValidation(target);

    if (target.id === "newsLocalImage") {
      state.localNewsFile = target.files?.[0] || null;
      updateLocalNewsImageSelection();
    }

    if (target.matches("[data-file-group]")) {
      updateSelectedFiles(target);
    }

    if (target.matches("[data-upload-submission]")) {
      void uploadDetailFiles(target);
    }

    if (target.id === "invoiceCurrency") {
      updateLiveTotals();
    }

    if (target.id === "expenseReimbursementRecipient") {
      updateExpenseRecipientDetails();
    }
  });

  document.addEventListener("input", (event) => {
    clearControlValidation(event.target);
    if (event.target.matches?.("[data-list-search]")) {
      filterSubmissionCards(event.target.value);
      return;
    }
    if (
      event.target.matches('[id^="expenseItemAmount"]') ||
      event.target.matches('[id^="invoiceQuantity"]') ||
      event.target.matches('[id^="invoiceUnitPrice"]')
    ) {
      updateLiveTotals();
    }

    if (event.target.id === "newsTitle") {
      const slug = document.getElementById("newsSlug");
      if (slug && (!slug.value || slug.dataset.autoGenerated === "true")) {
        slug.value = slugify(event.target.value);
        slug.dataset.autoGenerated = "true";
      }
    }

    if (event.target.id === "newsSlug") {
      event.target.dataset.autoGenerated = "false";
    }
  });

  elements.userMenuButton.addEventListener("click", () => {
    const open = elements.userMenu.hidden;
    elements.userMenu.hidden = !open;
    elements.userMenuButton.setAttribute("aria-expanded", String(open));
  });

  elements.logoutButton.addEventListener("click", () => void handleLogout());
  elements.deniedRetryButton.addEventListener("click", () => {
    window.history.replaceState(null, "", "/admin");
    void loadSession();
  });

  elements.aiDialog.addEventListener("click", (event) => {
    if (event.target === elements.aiDialog) closeAiDialog();
  });
  elements.aiDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeAiDialog();
  });

  elements.reviewDialog.addEventListener("click", (event) => {
    if (event.target === elements.reviewDialog) closeReviewDialog();
  });

  document.addEventListener("i18n:language-changed", () => {
    document.title = t("staff.meta.title");
    if (!state.session || state.formOperation) return;
    configureAuthenticatedShell();

    if (state.view === "home") renderHome();
    else if (state.view === "form" && state.formType) {
      renderForm(state.formType, { ...(state.current || {}), data: collectFormData() });
    }
    else if (state.view === "preview" && state.preview) {
      renderPreview(state.preview.type, state.preview.data, state.preview.attachments);
    }
    else if (state.view === "detail" && state.current) {
      void renderDetail(state.current.id, state.listScope);
    }
  });
}

async function init() {
  applyTranslations();
  attachEvents();
  await loadSession();
}

void init();
