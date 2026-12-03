// Central policy for who may receive financial documents.
//
// Four separate concepts (Functional Update 1.1, finance security):
//  1. Applicant contact information — data entered in a form (e.g. data.email).
//     It is shown inside documents but is NEVER used as an email recipient.
//  2. Internal finance notification recipients — the finance mailbox plus the
//     configured copy list for the document kind (config.financeCopyEmails).
//  3. Authorised document recipients — the internal recipients above. Only
//     they may receive sensitive attachments (bank details, receipts, signed
//     ASICE containers, generated reports).
//  4. Submission confirmation recipient — the signed-in Workspace account that
//     created the submission; receives a short text-only confirmation without
//     attachments or bank details (optional, EXPENSE_SUBMITTER_CONFIRMATION).
//
// Customer-facing invoice/quotation delivery (POST /financial/:id/send) is a
// separate, explicit staff action with a confirmed recipient; the internal
// archive copy is sent as a blind copy so customers never see internal
// addresses.

export const FINANCE_DOCUMENT_KINDS = Object.freeze(["expense", "invoice", "quotation"]);

const normalize = (value) => String(value ?? "").trim().toLowerCase();
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export class FinanceRecipientError extends Error {
  constructor(addresses) {
    super("Financial documents may only be sent to authorised internal recipients.");
    this.name = "FinanceRecipientError";
    this.code = "FINANCE_RECIPIENT_NOT_AUTHORISED";
    this.status = 500;
    this.rejected = addresses;
  }
}

export function financeRecipientPolicy(config = {}) {
  const mailbox = normalize(config.financeNotificationEmail);
  const configured = config.financeCopyEmails || {};
  const copyLists = Object.fromEntries(FINANCE_DOCUMENT_KINDS.map((kind) => [kind,
    Object.freeze([...new Set((configured[kind] || []).map(normalize))].filter((email) => EMAIL.test(email) && email !== mailbox))]));
  const authorised = new Set([mailbox, ...Object.values(copyLists).flat()].filter(Boolean));

  const kindOf = (kind) => {
    if (!FINANCE_DOCUMENT_KINDS.includes(kind)) throw new Error(`Unknown financial document kind: ${kind}`);
    return kind;
  };

  return Object.freeze({
    mailbox,
    /** Internal copy addresses for one document kind (finance mailbox excluded). */
    copies: (kind) => copyLists[kindOf(kind)],
    /** Envelope for an internal notification with sensitive attachments. */
    internal: (kind) => ({ to: mailbox, cc: [...copyLists[kindOf(kind)]] }),
    /** Every address that must accept an internal notification. */
    internalList: (kind) => [mailbox, ...copyLists[kindOf(kind)]].filter(Boolean),
    isAuthorised: (email) => authorised.has(normalize(email)),
    /** Throws unless every address is an authorised internal recipient. */
    assertAuthorised(addresses) {
      const rejected = addresses.flat().map(normalize).filter((email) => email && !authorised.has(email));
      if (rejected.length || !mailbox) throw new FinanceRecipientError(rejected);
    }
  });
}

/** Lower-cased addresses an SMTP result reports as accepted. */
export function acceptedAddresses(result) {
  return new Set((result?.accepted || []).map((value) => normalize(typeof value === "object" ? value?.address : value)));
}

/** True when the SMTP server accepted every expected address. */
export function acceptedByAll(result, expected) {
  const accepted = acceptedAddresses(result);
  return expected.filter(Boolean).every((email) => accepted.has(normalize(email)));
}
