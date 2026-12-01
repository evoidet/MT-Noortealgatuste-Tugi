-- Keep every existing document number and sequence. New drafts reserve no number.
ALTER TABLE financial_documents ALTER COLUMN number DROP NOT NULL;
ALTER TABLE financial_documents ADD CONSTRAINT financial_issued_number
 CHECK (status = 'DRAFT' OR number IS NOT NULL);
ALTER TABLE financial_documents ADD COLUMN finalized_from_version INTEGER;
ALTER TABLE financial_documents ADD COLUMN adopted_download_id UUID REFERENCES financial_deliveries(id);

-- Existing manual references can repeat. Index their lookup without rewriting them.
CREATE INDEX financial_invoice_reference_idx ON financial_documents ((data->>'referenceNumber')) WHERE kind='invoice';
CREATE INDEX legacy_invoice_reference_idx ON submissions
 ((translate(data_json->>'referenceNumber', ' ' || chr(160) || chr(8239), ''))) WHERE type='invoice';

CREATE TABLE financial_settings (
 singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
 version INTEGER NOT NULL CHECK (version > 0),
 config JSONB NOT NULL CHECK (jsonb_typeof(config) = 'object'),
 updated_by TEXT NOT NULL REFERENCES users(id),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
