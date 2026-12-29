-- Roll back the application first. This removes saved category preferences.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
DROP TABLE expenseone.category_slack_mutes;
COMMIT;
