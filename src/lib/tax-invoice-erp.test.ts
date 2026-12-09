/** ERP 일괄 발행 연계 도우미 단위 테스트. 실행: npm run test:unit */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { erpLinkEnabled, evidenceLabel, isClosingWait, manualCheckReason, parseErpStatusRows } from "./tax-invoice-erp";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

describe("ERP 연계 스위치", () => {
  it("on 일 때만 켜진다", () => {
    assert.equal(erpLinkEnabled({ ERP_EO_LINK: "on" }), true);
    assert.equal(erpLinkEnabled({ ERP_EO_LINK: " ON " }), true);
    assert.equal(erpLinkEnabled({}), false);
    assert.equal(erpLinkEnabled({ ERP_EO_LINK: "1" }), false);
  });
});

describe("ERP 상태 읽기", () => {
  it("같은 문서에 묶인 두 요청은 각자 같은 증거를 가진다", () => {
    const ev = { invoice_id: 7, document_no: "DOC-1", approval_no: "20261130-1", approval_no_source: "nts" };
    const m = parseErpStatusRows([
      { id: A.toUpperCase(), state: "issued", document_id: "3", request_id: 9, approved_at: null, evidence: ev },
      { id: B, state: "issued", document_id: 3, request_id: "9", approved_at: null, evidence: ev },
    ], [A, B]);
    assert.equal(m.size, 2);
    assert.deepEqual(m.get(A)!.evidence, m.get(B)!.evidence);
    assert.equal(m.get(A)!.documentId, 3);
    assert.equal(evidenceLabel(m.get(A)!.evidence), "승인번호 20261130-1");
  });
  it("모르는 낱말·빠진 요청은 오류(조용히 빼지 않는다)", () => {
    assert.throws(() => parseErpStatusRows([{ id: A, state: "done" }], [A]));
    assert.throws(() => parseErpStatusRows([{ id: A, state: "new" }], [A, B]));
    assert.throws(() => parseErpStatusRows([{ state: "new" }], []));
  });
  it("국세청 번호가 아니면 «문서번호»", () => {
    assert.equal(evidenceLabel({ invoiceId: 1, documentNo: "D-9", approvalNo: null, approvalNoSource: "document_no" }), "문서번호 D-9");
    assert.equal(evidenceLabel({ invoiceId: 1, documentNo: null, approvalNo: "C-1", approvalNoSource: "clobe" }), "문서번호 C-1");
    assert.equal(evidenceLabel(null), null);
  });
  it("닫기 대기 = 익스펜스원 발행 대기 + ERP 발행 완료", () => {
    const s = { id: A, state: "issued" as const, documentId: 1, requestId: 1, approvedAt: null, evidence: null };
    assert.equal(isClosingWait("REQUESTED", s), true);
    assert.equal(isClosingWait("ISSUED", s), false);
    assert.equal(isClosingWait("REQUESTED", { ...s, state: "accepted" }), false);
  });
  it("확인 함수 사유", () => {
    assert.equal(manualCheckReason(null), null);
    assert.equal(manualCheckReason("  "), null);
    assert.equal(manualCheckReason("ERP 가 발행 중이에요"), "ERP 가 발행 중이에요");
  });
});
