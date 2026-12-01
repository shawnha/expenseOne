BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- 0041 입금요청 ↔ 매입 세금계산서 대조 — 2026-12-02
-- 관리자가 「계산서 대조」 화면에서 자동 짝이 틀렸거나 없을 때 직접 정한 것만 저장한다.
-- 자동 짝은 저장하지 않는다(볼 때마다 ERP hanahone_erp.invoices 에서 다시 맞춘다).
-- expenses 에는 칸·FK·트리거를 더하지 않는다(ERP 복제 CHECK). expense_id 는 FK 없이, 읽을 때 JOIN 으로 거른다.
-- hanahone_erp 표에는 쓰지 않는다 — invoice_id 는 참조만 하고, 계산서가 다시 적재돼도 알아볼 수 있게 값을 복사해 둔다.

-- 비용마다 하나: LINKED(이 계산서들이 짝) / NOT_NEEDED(계산서를 안 받는 건: 개인·보험·해외 등)
CREATE TABLE expenseone.expense_invoice_checks (
  expense_id uuid PRIMARY KEY,
  decision varchar(20) NOT NULL,
  note varchar(300),
  decided_by_id uuid NOT NULL REFERENCES expenseone.users (id),
  decided_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT expense_invoice_checks_decision CHECK (decision IN ('LINKED', 'NOT_NEEDED'))
);

-- LINKED 의 계산서들. 한 비용에 계산서 여러 장, 한 계산서에 비용 여러 건(나눠 낸 잔금) 모두 가능.
CREATE TABLE expenseone.expense_invoice_links (
  expense_id uuid NOT NULL REFERENCES expenseone.expense_invoice_checks (expense_id) ON DELETE CASCADE,
  invoice_id bigint NOT NULL,
  issue_date date NOT NULL,
  counterparty varchar(200),
  counterparty_biz_no varchar(20),
  document_no varchar(100),
  total bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (expense_id, invoice_id)
);
CREATE INDEX idx_expense_invoice_links_invoice ON expenseone.expense_invoice_links (invoice_id);

ALTER TABLE expenseone.expense_invoice_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE expenseone.expense_invoice_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON expenseone.expense_invoice_checks FROM anon, authenticated;
REVOKE ALL ON expenseone.expense_invoice_links FROM anon, authenticated;

SELECT relname, relrowsecurity FROM pg_class
 WHERE oid IN ('expenseone.expense_invoice_checks'::regclass, 'expenseone.expense_invoice_links'::regclass);
SELECT table_name, grantee, count(*) FROM information_schema.role_table_grants
 WHERE table_schema = 'expenseone' AND table_name IN ('expense_invoice_checks', 'expense_invoice_links') GROUP BY 1, 2 ORDER BY 1, 2;
COMMIT;
