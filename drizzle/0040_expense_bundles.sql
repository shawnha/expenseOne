BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- 0040 비용 묶음 — 2026-11-30
-- 메타광고처럼 한 번에 쪼개 결제된 법카 여러 건을 「법카 여러 건 한 번에」에서 묶음으로 올린다.
-- 비용(expenses)은 결제마다 그대로 남기고(카드 명세·ERP 대조), 목록에서는 묶음 한 줄로 접고 슬랙은 묶음 한 번만 올린다.
-- expenses 에는 칸·FK·트리거를 더하지 않는다(ERP 복제 CHECK, 결합 검토 P2). expense_id 는 FK 없이 두고 읽을 때 JOIN 으로 거른다.
-- 건수·합계는 저장하지 않는다(비용이 지워지면 어긋남) — 읽을 때 JOIN 으로 센다.
-- id 는 브라우저가 만든다: 시간 초과로 다시 올려도 같은 묶음에 붙고 슬랙 메시지를 새로 올리지 않고 고친다.
CREATE TABLE expenseone.expense_bundles (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES expenseone.companies (id),
  title varchar(200) NOT NULL,
  created_by_id uuid NOT NULL REFERENCES expenseone.users (id),
  slack_message_ts varchar(50),
  slack_channel_id varchar(50),
  mirror_slack_message_ts varchar(50),
  mirror_slack_channel_id varchar(50),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT expense_bundles_title_len CHECK (length(btrim(title)) BETWEEN 1 AND 200)
);
CREATE INDEX idx_expense_bundles_creator ON expenseone.expense_bundles (created_by_id, created_at DESC);

CREATE TABLE expenseone.expense_bundle_items (
  expense_id uuid PRIMARY KEY,
  bundle_id uuid NOT NULL REFERENCES expenseone.expense_bundles (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_expense_bundle_items_bundle ON expenseone.expense_bundle_items (bundle_id);

ALTER TABLE expenseone.expense_bundles ENABLE ROW LEVEL SECURITY;
ALTER TABLE expenseone.expense_bundle_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON expenseone.expense_bundles FROM anon, authenticated;
REVOKE ALL ON expenseone.expense_bundle_items FROM anon, authenticated;

SELECT relname, relrowsecurity FROM pg_class
 WHERE oid IN ('expenseone.expense_bundles'::regclass, 'expenseone.expense_bundle_items'::regclass);
SELECT table_name, grantee, count(*) FROM information_schema.role_table_grants
 WHERE table_schema = 'expenseone' AND table_name IN ('expense_bundles', 'expense_bundle_items') GROUP BY 1, 2 ORDER BY 1, 2;
COMMIT;
