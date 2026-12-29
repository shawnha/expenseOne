BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE expenseone.category_settings (
  category_key text PRIMARY KEY CHECK (btrim(category_key) <> ''),
  name varchar(100) NOT NULL,
  slack_enabled boolean NOT NULL,
  shared boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE expenseone.category_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON expenseone.category_settings FROM PUBLIC, anon, authenticated;
INSERT INTO expenseone.category_settings (category_key, name, slack_enabled, shared)
VALUES ('이사', '이사', false, true);
COMMIT;
