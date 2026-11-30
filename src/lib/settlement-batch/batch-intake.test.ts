/** 정산서 한 번에 올리기 순수 로직 테스트. 실행: npm run test:unit */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assignFilesToRows, bizNoDigits, commonCategory, formatBizNo, isValidBizNo, mergeDraft, type DraftField } from "./batch-intake";
import { brandFromFileName } from "./ocr-draft";

describe("사업자번호", () => {
  it("표기와 검증", () => {
    assert.equal(formatBizNo("1234567890"), "123-45-67890");
    assert.equal(formatBizNo("12345"), "123-45");
    assert.equal(formatBizNo("12"), "12");
    assert.equal(bizNoDigits("123-45-67890999"), "1234567890");
    assert.ok(isValidBizNo(""));
    assert.ok(isValidBizNo("1234567890"));
    assert.ok(!isValidBizNo("123456789"));
  });
});

describe("assignFilesToRows", () => {
  const rows = [
    { key: "a", brandName: "쿠자", hasSettlementFile: false },
    { key: "b", brandName: "니코트", hasSettlementFile: true },
  ];
  it("같은 브랜드의 빈 줄에만 붙이고, 한 줄에 한 번만", () => {
    const files = [{ name: "쿠자_2026-10_정산서.pdf" }, { name: "쿠자_2026-10_정산서(2).pdf" }, { name: "니코트_2026-10_정산서.pdf" }, { name: "scan.jpg" }];
    const r = assignFilesToRows(rows, files, brandFromFileName, 10);
    assert.deepEqual(r.assignments.map((a) => a.rowKey), ["a", null, null, null]);
    assert.deepEqual(r.skipped, []);
  });
  it("새 줄 한도를 넘으면 건너뛴다", () => {
    const r = assignFilesToRows([], [{ name: "a.pdf" }, { name: "b.pdf" }, { name: "c.pdf" }], () => null, 2);
    assert.equal(r.assignments.length, 2);
    assert.deepEqual(r.skipped, [2]);
  });
  it("대소문자·공백은 같은 브랜드", () => {
    const r = assignFilesToRows([{ key: "x", brandName: " ABC ", hasSettlementFile: false }], [{ name: "abc_2026-10_정산서.pdf" }], brandFromFileName, 5);
    assert.equal(r.assignments[0].rowKey, "x");
  });
});

describe("mergeDraft", () => {
  const row = { brandName: "쿠자", bankName: "", accountHolder: "내가 쓴 예금주", accountNumber: "", amount: "", bizNo: "" };
  const draft = { brandName: "쿠자", bankName: "하나은행", accountHolder: "OCR 예금주", accountNumber: "123456789012", amount: "384750", bizNo: "567-81-01840" };
  it("직원이 만진 칸은 덮어쓰지 않는다", () => {
    const p = mergeDraft(row, draft, new Set<DraftField>(["accountHolder"]));
    assert.equal(p.accountHolder, undefined);
    assert.equal(p.bankName, "하나은행");
    assert.equal(p.amount, "384750");
    assert.equal(p.bizNo, "5678101840");
    assert.equal(p.brandName, undefined); // 같은 값
  });
  it("OCR 가 비워 둔 칸은 기존 값을 지우지 않는다", () => {
    const p = mergeDraft({ ...row, amount: "100" }, { ...draft, amount: "" }, new Set());
    assert.equal("amount" in p, false);
  });
});

describe("commonCategory", () => {
  it("하나뿐일 때만", () => {
    assert.equal(commonCategory([{ category: "정산" }, { category: "정산" }]), "정산");
    assert.equal(commonCategory([{ category: "정산" }, { category: "기타" }]), null);
    assert.equal(commonCategory([{}]), null);
  });
});

describe("mergeDraft 계좌 끝자리", () => {
  const base = { brandName: "쿠자", bankName: "KB국민은행", accountHolder: "주식회사 케이즈", accountNumber: "43391007112804", amount: "", bizNo: "" };
  const draft = { brandName: "쿠자", bankName: "하나은행", accountHolder: "주식회사 케이즈", accountNumber: "", amount: "384750", bizNo: "5678101840", accountTail: "999" };
  it("불러온 계좌가 끝자리와 다르면 비운다", () => {
    const p = mergeDraft(base, draft, new Set());
    assert.equal(p.accountNumber, "");
    assert.equal(p.accountConflict, undefined);
  });
  it("직접 친 계좌는 남기고 알린다", () => {
    const p = mergeDraft(base, draft, new Set(["accountNumber"] as const));
    assert.equal(p.accountNumber, undefined);
    assert.equal(p.accountConflict, true);
  });
  it("끝자리가 맞으면 그대로", () => {
    const p = mergeDraft(base, { ...draft, accountTail: "804" }, new Set());
    assert.equal(p.accountNumber, undefined);
  });
});
