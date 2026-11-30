/** 정산서 OCR → 줄 변환 단위 테스트. 실행: npm run test:unit */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { OcrFields } from "../ocr/types";
import { normalizeBankName } from "../banks";
import { brandFromFileName, draftFromSettlementOcr } from "./ocr-draft";

const fields = (over: Partial<OcrFields> = {}, s: Partial<NonNullable<OcrFields["settlement"]>> = {}): OcrFields => ({
  docType: "기타", merchantName: "주식회사 케이즈", totalAmount: 384750, amountIncludesVat: "yes", supplyAmount: null, vatAmount: null,
  currency: "KRW", date: null, bankName: "하나은행", accountHolder: "주식회사 케이즈", accountNumber: null, cardLast4: null,
  confidence: "high", note: "",
  settlement: { supplierName: "주식회사 케이즈", supplierBizNo: "5678101840", payoutAmount: 384750, settlementMonth: "2026-10", accountTail: "804", ...s },
  ...over,
});
const prevKuja = { brandName: "쿠자", bankName: "KB국민은행", accountHolder: "주식회사 케이즈", accountNumber: "43391007112804", bizNo: null };

describe("draftFromSettlementOcr", () => {
  it("파일 이름에서 브랜드, 지난 계좌는 끝자리가 맞을 때만", () => {
    const d = draftFromSettlementOcr({ fileName: "쿠자_2026-10_정산서_20261129.pdf", fields: fields(), previous: [prevKuja], month: "2026-10" });
    assert.equal(d.brandName, "쿠자");
    assert.equal(d.accountNumber, "43391007112804");
    assert.equal(d.bizNo, "5678101840");
    assert.equal(d.amount, "384750");
  });
  it("지난번과 은행이 다르면 정산서 은행을 넣고 경고", () => {
    const d = draftFromSettlementOcr({ fileName: "쿠자_2026-10_정산서.pdf", fields: fields(), previous: [prevKuja], month: "2026-10" });
    assert.equal(d.bankName, "하나은행");
    assert.ok(d.warnings.some((w) => w.includes("KB국민은행") && w.includes("하나은행")));
  });
  it("끝자리가 다르면 계좌를 비우고 경고", () => {
    const d = draftFromSettlementOcr({ fileName: "쿠자_2026-10.pdf", fields: fields({}, { accountTail: "999" }), previous: [prevKuja], month: "2026-10" });
    assert.equal(d.accountNumber, "");
    assert.ok(d.warnings.some((w) => w.includes("999")));
  });
  it("지급 금액이 정산 금액과 다르면 지급 금액", () => {
    const d = draftFromSettlementOcr({ fileName: "클라_2026-10_정산서.pdf", fields: fields({ totalAmount: 223890 }, { payoutAmount: 12000 }), previous: [], month: "2026-10" });
    assert.equal(d.amount, "12000");
    assert.ok(d.warnings.some((w) => w.includes("223,890원")));
  });
  it("지난 정산이 없으면 계좌 입력을 안내", () => {
    const d = draftFromSettlementOcr({ fileName: "새브랜드.pdf", fields: fields(), previous: [], month: "2026-10" });
    assert.equal(d.brandName, "케이즈");
    assert.equal(d.accountNumber, "");
    assert.ok(d.warnings.some((w) => w.includes("끝자리 804")));
  });
  it("사업자번호로 지난 정산을 찾는다", () => {
    const d = draftFromSettlementOcr({ fileName: "scan.pdf", fields: fields(), previous: [{ ...prevKuja, bizNo: "5678101840" }], month: "2026-10" });
    assert.equal(d.brandName, "쿠자");
  });
  it("다른 달 정산서면 경고", () => {
    const d = draftFromSettlementOcr({ fileName: "쿠자_2026-09.pdf", fields: fields({}, { settlementMonth: "2026-09" }), previous: [prevKuja], month: "2026-10" });
    assert.ok(d.warnings.some((w) => w.includes("2026-09")));
  });
});

describe("은행·파일 이름", () => {
  it("지역농축협(조합명)은 지역농축협", () => {
    assert.equal(normalizeBankName("지역농축협(한반도농협)"), "지역농축협");
    assert.equal(normalizeBankName("NH농협은행"), "NH농협은행");
  });
  it("파일 이름 규칙", () => {
    assert.equal(brandFromFileName("페이지라벨기_2026-10_정산서_20261129.pdf"), "페이지라벨기");
    assert.equal(brandFromFileName("scan001.pdf"), null);
  });
});
