-- 018: unique expense report numbers.
-- The official number is KA-<first 8 characters of the record id> (approved
-- convention, KULUARUANNE-2.0-AUDIT.md). This index guarantees that two
-- expense reports can never share a number, also under concurrent creation.
-- Additive and non-destructive: no row is changed or renumbered. If historical
-- duplicates already exist, the index is not created and a warning is raised;
-- the application-level check in createSubmission still prevents new ones.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM submissions WHERE type = 'expense'
    GROUP BY lower(left(id, 8)) HAVING count(*) > 1
  ) THEN
    RAISE WARNING 'Duplicate KA report numbers exist; submissions_expense_report_number_key was not created.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS submissions_expense_report_number_key
      ON submissions (lower(left(id, 8))) WHERE type = 'expense';
  END IF;
END
$$;
