BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 정산 상대(공급하는 자) 사업자등록번호. 정산서 OCR이나 직원 입력으로 채우고 대량이체 파일 5열에 쓴다.
-- expenses 에는 칸을 더하지 않는다(ERP 복제 CHECK). 숫자 10자리만.
ALTER TABLE expenseone.brand_settlement_subjects
  ADD COLUMN biz_no varchar(10) CHECK (biz_no IS NULL OR biz_no ~ '^[0-9]{10}$');
COMMIT;
