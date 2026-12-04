// Deployment safety (Functional Update 1.1, preview readiness).
//
// Vercel runs Preview deployments with NODE_ENV=production, so the staff app
// cannot rely on NODE_ENV to tell Preview and Production apart. VERCEL_ENV is
// the source of truth. In a Preview deployment every outward-facing
// integration is fail-closed unless the owner has explicitly pointed it at a
// safe test destination:
//
//  - database:  the staff API refuses to start unless PREVIEW_DATABASE_ISOLATED=true
//               (the owner confirms Preview uses its own database, never Production);
//  - files:     ... and unless PREVIEW_BLOB_ISOLATED=true (its own Blob store);
//  - e-mail:    nothing is delivered to the real recipients. Messages are redirected
//               to PREVIEW_MAIL_REDIRECT (one Workspace address) or suppressed;
//  - GitHub:    publishing to `main` is impossible. Publishing works only when the
//               Preview GITHUB_BRANCH names a separate, non-production branch;
//  - Drive:     archival is disabled unless PREVIEW_DRIVE_ARCHIVE_ALLOWED=true
//               (the owner has pointed the Preview Drive variables at test folders).
//
// Nothing here reads or logs secret values.

export const DEPLOYMENT_ENVIRONMENTS = Object.freeze(["production", "preview", "development"]);
export const PRODUCTION_BRANCHES = Object.freeze(["main", "master", "production"]);

/** "production" | "preview" | "development" for this process. */
export function deploymentEnvironment(vercelEnv, production) {
  const value = String(vercelEnv ?? "").trim().toLowerCase();
  if (DEPLOYMENT_ENVIRONMENTS.includes(value)) return value;
  // Self-hosted (no Vercel): NODE_ENV decides, as before.
  return production ? "production" : "development";
}

export function isProductionBranch(branch) {
  return PRODUCTION_BRANCHES.includes(String(branch ?? "").trim().toLowerCase());
}

/** True when this deployment may commit to the configured GitHub branch. */
export function githubPublishingAllowed(config) {
  if (config?.deploymentEnvironment !== "preview") return true;
  return !isProductionBranch(config.githubBranch);
}

const list = (value) => (Array.isArray(value) ? value : value ? [value] : [])
  .map((entry) => String(typeof entry === "object" ? entry?.address ?? "" : entry).trim())
  .filter(Boolean);

/**
 * Wraps a nodemailer-like transport so a Preview deployment never reaches the
 * original recipients. With a redirect address, the message (attachments
 * included, test data only) goes to that single internal address with the
 * intended recipients listed at the top; without one, nothing is sent.
 * The returned result reports the intended recipients as accepted only when the
 * redirected copy was accepted (or the message was deliberately suppressed), so
 * test flows complete and the response says so (previewRedirectedTo /
 * previewSuppressed).
 */
export function previewMailTransport(transport, { redirect = "", logger = console } = {}) {
  const target = String(redirect || "").trim().toLowerCase();
  return Object.freeze({
    preview: true,
    async sendMail(message = {}) {
      const intended = [...list(message.to), ...list(message.cc), ...list(message.bcc)];
      const summary = { to: list(message.to), cc: list(message.cc), bcc: list(message.bcc) };
      if (!target || !transport) {
        logger.info?.("preview_mail_suppressed", { recipients: intended.length });
        return { accepted: intended, rejected: [], messageId: message.messageId || "", previewSuppressed: true };
      }
      const header = [
        "*** PREVIEW / TEST — see kiri EI läinud algsetele saajatele. ***",
        "*** PREVIEW / TEST — this message was NOT sent to the original recipients. ***",
        `Algne To: ${summary.to.join(", ") || "—"}`,
        `Algne Cc: ${summary.cc.join(", ") || "—"}`,
        `Algne Bcc: ${summary.bcc.join(", ") || "—"}`,
        "",
        ""
      ].join("\n");
      const result = await transport.sendMail({
        ...message,
        to: target,
        cc: undefined,
        bcc: undefined,
        subject: `[PREVIEW] ${String(message.subject || "")}`,
        text: header + String(message.text || "")
      });
      const accepted = list(result?.accepted).map((entry) => entry.toLowerCase());
      const delivered = accepted.includes(target);
      return { ...result, accepted: delivered ? intended : [], rejected: delivered ? [] : intended, previewRedirectedTo: target };
    }
  });
}

/**
 * Names (never values) of the Preview safety settings that block the staff
 * API, or [] when the deployment may serve it.
 */
export function previewBlockers(config) {
  if (config?.deploymentEnvironment !== "preview") return [];
  // Both stores must be confirmed separate from Production: a Preview that
  // shares the production Blob store could write test files next to real ones.
  return [
    ...(config.previewDatabaseIsolated ? [] : ["PREVIEW_DATABASE_ISOLATED"]),
    ...(config.previewBlobIsolated ? [] : ["PREVIEW_BLOB_ISOLATED"])
  ];
}

/** Non-secret description of the deployment safety state (for /health and reports). */
export function deploymentSafetySummary(config) {
  const preview = config?.deploymentEnvironment === "preview";
  return Object.freeze({
    environment: config?.deploymentEnvironment ?? "development",
    databaseIsolated: preview ? Boolean(config.previewDatabaseIsolated) : null,
    blobIsolated: preview ? Boolean(config.previewBlobIsolated) : null,
    mail: preview ? (config.previewMailRedirect ? "redirected" : "suppressed") : "live",
    githubPublishing: githubPublishingAllowed(config) ? (preview ? "preview-branch" : "enabled") : "disabled",
    driveArchive: config?.googleDriveArchiveEnabled ? "enabled" : "disabled",
    aiReceiptExtraction: config?.aiReceiptExtractionEnabled ? "enabled" : "disabled"
  });
}
