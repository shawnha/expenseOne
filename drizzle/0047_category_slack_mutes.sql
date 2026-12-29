BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE expenseone.category_slack_mutes (
  category_key text PRIMARY KEY CHECK (btrim(category_key) <> ''),
  muted_by uuid NOT NULL,
  muted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE expenseone.category_slack_mutes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON expenseone.category_slack_mutes FROM PUBLIC, anon, authenticated;
COMMIT;
