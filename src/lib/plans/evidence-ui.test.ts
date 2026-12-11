import { test } from "node:test";
import assert from "node:assert/strict";
import {
  depositDocTypeFromPlanEvidence,
  groupEvidenceByType,
  planEvidenceTypeLabel,
  planPrefillFromOcr,
} from "./evidence-ui";
import type { OcrFields } from "@/lib/ocr/types";

const base: OcrFields = {
  docType: "견적서",
  merchantName: null,
  totalAmount: null,
  amountIncludesVat: "yes",
  supplyAmount: null,
  vatAmount: null,
  currency: "KRW",
  date: null,
  bankName: null,
  accountHolder: null,
  accountNumber: null,
  cardLast4: null,
  confidence: "high",
  note: "",
};

test("서류 한 장: 금액·상호·날짜를 뽑는다", () => {
  const p = planPrefillFromOcr([{ ...base, totalAmount: 110000, merchantName: " 테스트상사 ", date: "2026-01-05" }]);
  assert.deepEqual(p, { amount: 110000, amountCount: 1, vendorName: "테스트상사", date: "2026-01-05" });
});

test("서류가 비어 있으면 모두 null", () => {
  assert.deepEqual(planPrefillFromOcr([base]), { amount: null, amountCount: 0, vendorName: null, date: null });
  assert.deepEqual(planPrefillFromOcr([]), { amount: null, amountCount: 0, vendorName: null, date: null });
});

test("외화 서류는 금액에 쓰지 않는다", () => {
  const p = planPrefillFromOcr([{ ...base, totalAmount: 22.5, currency: "USD" }]);
  assert.equal(p.amount, null);
});

test("날짜 형식이 아니면 버린다", () => {
  assert.equal(planPrefillFromOcr([{ ...base, date: "2026.01.05" }]).date, null);
});

test("종류별로 묶고, 모르는 종류는 견적서로 본다", () => {
  const g = groupEvidenceByType([
    { n: 1, documentType: "INVOICE" },
    { n: 2, documentType: undefined },
    { n: 3, documentType: "INVOICE" },
    { n: 4, documentType: "BANK_COPY" },
  ]);
  assert.deepEqual(g.map((x) => [x.type, x.items.map((i) => i.n)]), [["INVOICE", [1, 3]], ["ESTIMATE", [2, 4]]]);
});

test("입금요청 서류 종류로 바꾼다", () => {
  assert.equal(depositDocTypeFromPlanEvidence("ESTIMATE"), "ESTIMATE");
  assert.equal(depositDocTypeFromPlanEvidence("RECEIPT"), "RECEIPT");
  assert.equal(depositDocTypeFromPlanEvidence("INVOICE"), "OTHER");
  assert.equal(depositDocTypeFromPlanEvidence("CONTRACT"), "OTHER");
  assert.equal(planEvidenceTypeLabel("CONTRACT"), "계약서");
});
