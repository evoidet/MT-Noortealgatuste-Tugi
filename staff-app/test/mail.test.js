import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

import { createMailService } from "../src/mail.js";
import { createInvoiceNotifier } from '../src/invoice-notifications.js';
import { acceptedByAll, financeRecipientPolicy } from "../src/finance-recipients.js";

const invoiceDocx = await readFile(new URL('../private/templates/documents/financial/invoice.docx', import.meta.url));
const invoicePdf = Buffer.from('%PDF-test\n%%EOF\n');

test('invoice notification errors record uncertainty and log no raw SMTP details', async () => {
  const logs = [];
  let finished;
  const notify = createInvoiceNotifier({
    database: {
      async claimInvoiceDownload() { return 'claim'; },
      async finishInvoiceDownload(result) { finished = result; },
    },
    mailService: { async sendFinancialDocument() { throw Object.assign(new Error('private SMTP response'), {
      code: 'EAUTH', response: 'private provider credentials', responseCode: 535,
    }); } },
    logger: { error(...args) { logs.push(args); } },
  });
  await notify({ id: 'invoice', number: 'NT-TEST', data: { customer: 'Synthetic', totals: { total: 100 } } }, { pdf: invoicePdf, docx: invoiceDocx }, 'actor');
  assert.deepEqual(finished, { deliveryId: 'claim', accepted: false });
  assert.equal(logs[0][1].code, 'EAUTH');
  assert.equal(logs[0][1].responseCode, 535);
  assert.doesNotMatch(JSON.stringify(logs), /private|credentials/);
});

test('automatic invoice copies go to the finance mailbox and configured invoice copies, never to the caller', async () => {
  let captured;
  const service = createMailService(mailConfig(), {
    transport: { async sendMail(message) { captured = message; return { accepted: [message.to, ...(message.cc || [])] }; } },
  });
  const mail = { recipient: 'wrong@example.test', invoiceCopy: true, number: 'NT-AR-TEST',
    pdf: invoicePdf, docx: invoiceDocx, deliveryId: 'test', subject: 'Invoice', message: 'Details' };
  for (const attachments of [{ docx: null }, { pdf: null }, { docx: Buffer.from('broken') }]) {
    await assert.rejects(service.sendFinancialDocument({ ...mail, ...attachments }), { code: 'MAIL_ATTACHMENT_INVALID' });
    assert.equal(captured, undefined);
  }
  await service.sendFinancialDocument(mail);
  assert.equal(captured.to, 'finance@noortetugi.ee');
  assert.deepEqual(captured.cc, ['egor.stepanov@noortetugi.ee']);
  assert.equal(captured.bcc, undefined);
  assert.doesNotMatch(JSON.stringify([captured.to, captured.cc, captured.bcc]), /wrong@example/);
  assert.equal(captured.attachments[0].filename, 'NT-AR-TEST.pdf');
  assert.equal(captured.attachments[0].contentType, 'application/pdf');
  assert.deepEqual(captured.attachments[0].content, invoicePdf);
  assert.equal(captured.attachments[1].filename, 'NT-AR-TEST.docx');
  assert.deepEqual(captured.attachments[1].content, invoiceDocx);
});

test("customer delivery keeps internal recipients blind; internal delivery uses the central policy", async () => {
  const messages = [];
  const service = createMailService(mailConfig(), {
    transport: { async sendMail(message) { messages.push(message); return { accepted: [] }; } },
  });
  assert.equal(service.financeEmail, "finance@noortetugi.ee");
  const document = { subject: "Hinnapakkumine TEST-001", message: "Test", docx: Buffer.from("docx"), filename: "TEST-001.docx", deliveryId: "test" };
  await service.sendFinancialDocument({ ...document, recipient: "customer@example.test" });
  assert.equal(messages[0].to, "customer@example.test");
  assert.equal(messages[0].cc, undefined);
  assert.deepEqual(messages[0].bcc, ["finance@noortetugi.ee", "mati.kask@noortetugi.ee"]);
  assert.equal(messages[0].replyTo, "finance@noortetugi.ee");
  await service.sendFinancialDocument({ ...document, recipient: "FINANCE@noortetugi.ee" });
  assert.equal(messages[1].to, "finance@noortetugi.ee");
  assert.deepEqual(messages[1].cc, ["mati.kask@noortetugi.ee"]);
  assert.equal(messages[1].bcc, undefined);
  await assert.rejects(service.sendFinancialDocument({ ...document, recipient: "not-an-address" }), { code: "MAIL_RECIPIENT_INVALID" });
});

function mailConfig(overrides = {}) {
  return {
    smtpHost: "smtp.example.test",
    smtpPort: 587,
    smtpSecure: false,
    smtpRequireTls: true,
    smtpUser: "",
    smtpPassword: "",
    mailConnectionTimeoutMs: 5_000,
    mailFrom: "Noorte Tugi <staff@example.test>",
    financeNotificationEmail: "finance@noortetugi.ee",
    financeCopyEmails: {
      expense: ["egor.stepanov@noortetugi.ee", "mihhail.komarov@noortetugi.ee"],
      invoice: ["egor.stepanov@noortetugi.ee"],
      quotation: ["mati.kask@noortetugi.ee"],
    },
    ...overrides,
  };
}

function expenseSubmission(overrides = {}) {
  return {
    id: "9f71c168-43d7-4c51-aa5f-e4b6384db777",
    creatorName: "Mari Maasikas",
    creatorEmail: "mari@noortetugi.ee",
    reimbursementRecipientName: "Sofia Germ",
    reimbursementRecipientEmail: "sofia@noortetugi.ee",
    revision: 3,
    updatedAt: "2026-08-30T10:14:00.000Z",
    submittedAt: "2026-08-30T10:15:00.000Z",
    data: {
      project: "Noorte arengupäev",
      date: "2026-08-29",
      amount: 42.5,
    },
    ...overrides,
  };
}

function expenseAttachments() {
  return [
    {
      filename: "kuluaruanne-KA-TEST.docx",
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      content: Buffer.from("generated-docx"),
    },
    {
      filename: "tsekk.pdf",
      contentType: "application/pdf",
      content: Buffer.from("%PDF-1.7 test attachment"),
    },
  ];
}

test("mail service reports unavailable configuration without creating a transport", async () => {
  const service = createMailService({
    smtpHost: "",
    mailFrom: "",
    financeNotificationEmail: "",
  });

  assert.equal(service.available, false);
  await assert.rejects(
    () => service.sendExpenseSubmitted({ submission: expenseSubmission(), reviewUrl: "https://staff.example.test/admin" }),
    (error) => error?.code === "MAIL_NOT_CONFIGURED",
  );
});

test("mail service passes exact Gmail direct-TLS auth to an injectable transport factory", () => {
  let options;
  const transport = { async sendMail() {} };
  const service = createMailService(mailConfig({
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecure: true,
    smtpRequireTls: false,
    smtpUser: "staff@noortetugi.ee",
    smtpPassword: "test-google-app-password",
    mailFrom: "Noorte Tugi <staff@noortetugi.ee>",
  }), {
    createTransport(value) {
      options = value;
      return transport;
    },
  });

  assert.equal(service.available, true);
  assert.equal(options.host, "smtp.gmail.com");
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
  assert.equal(options.requireTLS, false);
  assert.deepEqual(options.auth, {
    user: "staff@noortetugi.ee",
    pass: "test-google-app-password",
  });
  assert.equal(options.connectionTimeout, 5_000);
  assert.equal(options.greetingTimeout, 5_000);
  assert.equal(options.socketTimeout, 20_000);
  assert.equal(options.logger, false);
  assert.equal(options.debug, false);
});

test("mail service sends a plain-text expense summary to the configured finance recipient", async () => {
  const sent = [];
  const transport = {
    async sendMail(message) {
      sent.push(message);
      return { messageId: "test-message" };
    },
  };
  const service = createMailService(mailConfig(), { transport });

  assert.equal(service.available, true);
  await service.sendExpenseSubmitted({
    submission: expenseSubmission(),
    reviewUrl: "https://staff.example.test/admin?submission=9f71c168-43d7-4c51-aa5f-e4b6384db777",
    attachments: expenseAttachments(),
  });

  assert.equal(sent.length, 1);
  const [message] = sent;
  assert.equal(message.from, "Noorte Tugi <staff@example.test>");
  assert.equal(message.to, "finance@noortetugi.ee");
  // Only the configured internal copies; the submitter is not copied.
  assert.deepEqual(message.cc, [
    "egor.stepanov@noortetugi.ee",
    "mihhail.komarov@noortetugi.ee"
  ]);
  assert.equal(message.bcc, undefined);
  assert.equal(message.replyTo, "mari@noortetugi.ee");
  assert.equal(
    message.messageId,
    "<expense-9f71c168-43d7-4c51-aa5f-e4b6384db777-r3-1788084840000@noortetugi.ee>",
  );
  assert.equal(message.html, undefined);
  assert.equal(message.disableFileAccess, true);
  assert.equal(message.disableUrlAccess, true);
  assert.equal(message.attachments.length, 2);
  assert.deepEqual(
    message.attachments.map(({ filename, contentType, content }) => ({ filename, contentType, size: content.length })),
    [
      {
        filename: "kuluaruanne-KA-TEST.docx",
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        size: 14,
      },
      { filename: "tsekk.pdf", contentType: "application/pdf", size: 24 },
    ],
  );
  assert.match(message.subject, /Mari Maasikas/);
  assert.match(message.subject, /Noorte arengupäev/);
  assert.match(message.text, /Esitaja: Mari Maasikas/);
  assert.match(message.text, /Hüvitise saaja: Sofia Germ \(sofia@noortetugi\.ee\)/);
  assert.match(message.text, /Projekt: Noorte arengupäev/);
  assert.match(message.text, /42,50\s*€/u);
  assert.match(message.text, /9f71c168-43d7-4c51-aa5f-e4b6384db777/);
  assert.match(message.text, /https:\/\/staff\.example\.test\/admin\?submission=/);
  assert.match(message.text, /Manuseid: 2/);
  assert.match(message.text, /finance@noortetugi\.ee/);
  assert.match(message.text, /Koopia: egor\.stepanov@noortetugi\.ee, mihhail\.komarov@noortetugi\.ee/);
});

test("mail subject strips header injection and recipient cannot be overridden by submission data", async () => {
  const sent = [];
  const transport = { sendMail: async (message) => sent.push(message) };
  const service = createMailService(mailConfig(), { transport });

  await service.sendExpenseSubmitted({
    submission: expenseSubmission({
      creatorName: "Mari\r\nBcc: attacker@example.test",
      data: {
        project: "Projekt\r\nCc: attacker@example.test",
        date: "2026-08-29",
        amount: 10,
        email: "attacker@example.test",
      },
    }),
    reviewUrl: "https://staff.example.test/admin?submission=safe-id",
    attachments: expenseAttachments(),
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "finance@noortetugi.ee");
  assert.equal(/[\r\n]/.test(sent[0].subject), false);
  assert.equal(sent[0].attachments.length, 2);
  // SECURITY: an address typed into the form never receives financial documents.
  assert.doesNotMatch(JSON.stringify([sent[0].to, sent[0].cc, sent[0].bcc, sent[0].replyTo]), /attacker/);
});

test("SECURITY: sensitive expense packages reach only authorised internal recipients", async () => {
  const sent = [];
  const service = createMailService(mailConfig(), { transport: { sendMail: async (message) => sent.push(message) } });
  for (const email of ["outsider@gmail.com", "finance@noortetugi.ee.evil.test", "Mari <x@evil.test>"]) {
    await service.sendExpenseSubmitted({
      submission: expenseSubmission({ creatorEmail: "mari@noortetugi.ee",
        data: { project: "P", date: "2026-08-29", amount: 10, email, iban: "EE371010101010101010" } }),
      reviewUrl: "https://staff.example.test/admin", attachments: expenseAttachments(),
    });
  }
  const authorised = new Set(["finance@noortetugi.ee", "egor.stepanov@noortetugi.ee", "mihhail.komarov@noortetugi.ee"]);
  for (const message of sent) {
    for (const address of [message.to, ...(message.cc || []), ...(message.bcc || [])]) {
      assert.ok(authorised.has(address), `${address} must not receive the package`);
    }
    assert.equal(message.replyTo, "mari@noortetugi.ee");
  }
});

test("SECURITY: the recipient policy rejects any address outside the configured internal list", () => {
  const policy = financeRecipientPolicy(mailConfig());
  assert.equal(policy.isAuthorised("FINANCE@noortetugi.ee"), true);
  assert.equal(policy.isAuthorised("applicant@gmail.com"), false);
  assert.throws(() => policy.assertAuthorised(["finance@noortetugi.ee", ["applicant@gmail.com"]]), { code: "FINANCE_RECIPIENT_NOT_AUTHORISED" });
  assert.throws(() => financeRecipientPolicy({}).assertAuthorised([]), { code: "FINANCE_RECIPIENT_NOT_AUTHORISED" });
  assert.deepEqual(policy.internal("expense"), { to: "finance@noortetugi.ee", cc: ["egor.stepanov@noortetugi.ee", "mihhail.komarov@noortetugi.ee"] });
  assert.equal(acceptedByAll({ accepted: ["finance@noortetugi.ee"] }, policy.internalList("invoice")), false);
  assert.equal(acceptedByAll({ accepted: ["finance@noortetugi.ee", "EGOR.STEPANOV@noortetugi.ee"] }, policy.internalList("invoice")), true);
});

test("submitter confirmation is text only, goes to the signed-in account and carries no bank data", async () => {
  const sent = [];
  const service = createMailService(mailConfig(), { transport: { sendMail: async (message) => sent.push(message) } });
  await service.sendExpenseConfirmation({ reportNumber: "KA-9F71C168", reviewUrl: "https://staff.example.test/admin",
    submission: expenseSubmission({ data: { project: "P", email: "other@gmail.com", iban: "EE371010101010101010" } }) });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "mari@noortetugi.ee");
  assert.equal(sent[0].cc, undefined);
  assert.equal(sent[0].attachments, undefined);
  assert.match(sent[0].subject, /KA-9F71C168/);
  assert.doesNotMatch(sent[0].text, /EE37|other@gmail/);
});

test("mail transport failures are propagated to the asynchronous notification caller", async () => {
  const providerError = Object.assign(new Error("provider unavailable"), { code: "ETIMEDOUT" });
  const transport = {
    async sendMail() {
      throw providerError;
    },
  };
  const service = createMailService(mailConfig(), { transport });

  await assert.rejects(
    () => service.sendExpenseSubmitted({
      submission: expenseSubmission(),
      reviewUrl: "https://staff.example.test/admin?submission=safe-id",
      attachments: expenseAttachments(),
    }),
    (error) => error === providerError,
  );
});

test("mail service rejects empty generated or uploaded attachments", async () => {
  const service = createMailService(mailConfig(), {
    transport: { async sendMail() {} },
  });
  await assert.rejects(
    () => service.sendExpenseSubmitted({
      submission: expenseSubmission(),
      reviewUrl: "https://staff.example.test/admin?submission=safe-id",
      attachments: [{
        filename: "empty.pdf",
        contentType: "application/pdf",
        content: Buffer.alloc(0),
      }],
    }),
    (error) => error?.code === "MAIL_ATTACHMENT_INVALID",
  );
});

test("mail attachments accept only materialized content without file or URL objects", async () => {
  let sent = false;
  const service = createMailService(mailConfig(), {
    transport: { async sendMail() { sent = true; } }
  });
  await assert.rejects(() => service.sendExpenseSubmitted({
    submission: expenseSubmission(),
    reviewUrl: "https://staff.example.test/admin",
    attachments: [{
      filename: "unsafe.pdf",
      contentType: "application/pdf",
      content: { path: "https://unused.invalid/attachment.pdf" }
    }]
  }), { code: "MAIL_ATTACHMENT_INVALID" });
  assert.equal(sent, false);
});
