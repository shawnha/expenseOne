BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- 앱을 먼저 되돌린다.
ALTER TABLE expenseone.brand_settlement_subjects DROP COLUMN IF EXISTS biz_no;
COMMIT;
