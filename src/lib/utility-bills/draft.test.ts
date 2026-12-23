import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toUtilityBillOcrFields, utilityBillModelSchema } from "../ocr-engine/prompt";
import { billDraftFromOcr, utilityBillRequestSchema } from "./draft";

const single = utilityBillModelSchema.parse({
  kind: "single", location: "3층", billing_month: "2026-12", due_date: "2027-01-05",
  total_amount: 123000, text_top: "up", confidence: "high", note: "",
  accounts: [{ bank_name: "신한", account_number: "001-123-456789", account_holder: "전기요금 수납" }],
});

describe("전기요금 고지서 한 건씩", () => {
  it("고지서마다 날짜·금액·계좌를 담고 계좌 앞자리 0을 보존한다", () => {
    const first = billDraftFromOcr("bill-a.pdf", toUtilityBillOcrFields(single));
    const second = billDraftFromOcr("bill-b.pdf", toUtilityBillOcrFields({ ...single, location: "4층", total_amount: 43000, accounts: [
      { bank_name: "우리", account_number: "002-123-456789", account_holder: null },
    ] }));
    assert.deepEqual(first.fields, {
      title: "전기요금 · 3층 · 2026-12", amount: "123000", dueDate: "2027-01-05",
      bankName: "신한은행", accountNumber: "001123456789", accountHolder: "전기요금 수납",
    });
    assert.deepEqual(second.fields, {
      title: "전기요금 · 4층 · 2026-12", amount: "43000", dueDate: "2027-01-05",
      bankName: "우리은행", accountNumber: "002123456789", accountHolder: "",
    });
  });

  it("여러 은행이 적혀 있으면 자동 선택하지 않고, 부분 계좌와 불명확한 농협을 건너뛴다", () => {
    const response = toUtilityBillOcrFields({ ...single, accounts: [
      ...single.accounts,
      { bank_name: "우리", account_number: "0123456789012", account_holder: null },
      { bank_name: "국민", account_number: "****12345678", account_holder: null },
      { bank_name: "농협", account_number: "111222333444", account_holder: null },
    ] });
    const draft = billDraftFromOcr("bill.pdf", response);
    assert.equal(draft.fields.accountNumber, "");
    assert.equal(draft.fields.bankName, "");
    assert.deepEqual(draft.accounts.map((a) => a.bankName), ["신한은행", "우리은행"]);
  });

  it("한 파일에 납부 건이 여러 개면 보류하고, 읽기 실패나 낮은 신뢰도면 직접 확인할 빈칸을 둔다", () => {
    const merged = billDraftFromOcr("merged.pdf", toUtilityBillOcrFields({ ...single, kind: "multiple" }));
    assert.equal(merged.blocked, true);
    assert.deepEqual(merged.accounts, []);
    assert.equal(merged.fields.amount, "");
    assert.equal(billDraftFromOcr("manual.pdf").blocked, false);
    const low = billDraftFromOcr("blurred.pdf", toUtilityBillOcrFields({ ...single, confidence: "low" }));
    assert.equal(low.fields.amount, "");
    assert.equal(low.fields.accountNumber, "");
    assert.deepEqual(low.accounts, []);
  });

  it("존재하지 않는 기한, 마스킹된 계좌, 빈 예금주와 DB 범위 밖 금액은 제출할 수 없다", () => {
    assert.equal(toUtilityBillOcrFields({ ...single, total_amount: -500, due_date: "2026-02-30" }).totalAmount, null);
    assert.equal(toUtilityBillOcrFields({ ...single, due_date: "2026-02-30" }).utilityBill?.dueDate, null);
    const valid = { companyId: "89c923e1-3293-4062-8bcd-2f73709a5532", category: "전기요금", title: "3층 전기요금",
      amount: 60000, dueDate: "2026-12-31", bankName: "신한은행", accountNumber: "001-123-456789", accountHolder: "전기요금 수납" };
    assert.equal(utilityBillRequestSchema.parse(valid).accountNumber, "001123456789");
    for (const invalid of [{ dueDate: "2026-02-30" }, { accountNumber: "****12345678" }, { accountHolder: " " }, { amount: 2147483648 }]) {
      assert.equal(utilityBillRequestSchema.safeParse({ ...valid, ...invalid }).success, false);
    }
  });
});
