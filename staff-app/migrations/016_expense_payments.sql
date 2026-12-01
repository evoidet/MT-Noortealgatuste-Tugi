-- Kuluaruanne 2.0: record that an APPROVED expense report was paid out.
-- Additive only: no existing row, status or constraint changes. Approval
-- (reviews) and payment stay separate facts; a report is never treated as
-- paid because it was approved. No accounting entry is created here.
CREATE TABLE IF NOT EXISTS expense_payments (
  submission_id TEXT PRIMARY KEY REFERENCES submissions(id) ON DELETE RESTRICT,
  paid_on DATE NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  -- LHV transaction reference / archive ID from the bank statement. One bank
  -- payout may cover several reports, so it is not unique.
  bank_reference TEXT NOT NULL CHECK (length(bank_reference) BETWEEN 1 AND 120),
  -- Optional later link to the accounting entry (raamatupidamiskanne); filled
  -- by the accounting process, never by this application automatically.
  ledger_reference TEXT CHECK (ledger_reference IS NULL OR length(ledger_reference) <= 120),
  -- Per-row classification: [{ "rowKey", "budgetLine", "fundingSource" }].
  allocations JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(allocations) = 'array'),
  note TEXT CHECK (note IS NULL OR length(note) <= 2000),
  recorded_by TEXT NOT NULL REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS expense_payments_bank_reference_idx
  ON expense_payments (bank_reference);
