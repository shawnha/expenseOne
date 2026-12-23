BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE expenseone.expense_delegation_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id uuid NOT NULL,
  company_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  action text NOT NULL CHECK (action IN ('EDIT', 'RESUBMIT', 'REQUEST_REMAINING')),
  previous_rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_expense_delegation_actions_expense
  ON expenseone.expense_delegation_actions (expense_id, created_at);
ALTER TABLE expenseone.expense_delegation_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON expenseone.expense_delegation_actions FROM PUBLIC, anon, authenticated;
COMMIT;
