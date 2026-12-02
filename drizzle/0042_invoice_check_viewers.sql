BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- 0042 계산서 대조 열람 초대 — 2026-12-02
-- 관리자가 초대한 사람은 고른 법인의 「계산서 대조」를 읽기만 한다(연결·계산서 없음·되돌리기는 관리자만).
-- brand_settlement_viewers 와 따로 둔다 — 그 표는 비용·정산 열람까지 연다(visibleExpenseCompanies).
-- users 에는 FK 를 걸지 않는다(0035 와 같게, users 에 RI 트리거를 더하지 않는다).
CREATE TABLE expenseone.invoice_check_viewers (
  user_id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES expenseone.companies (id) ON DELETE CASCADE,
  granted_by_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, company_id)
);

ALTER TABLE expenseone.invoice_check_viewers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON expenseone.invoice_check_viewers FROM PUBLIC, anon, authenticated;

SELECT relname, relrowsecurity FROM pg_class WHERE oid = 'expenseone.invoice_check_viewers'::regclass;
SELECT grantee, count(*) FROM information_schema.role_table_grants
 WHERE table_schema = 'expenseone' AND table_name = 'invoice_check_viewers' GROUP BY 1 ORDER BY 1;
COMMIT;
