// ---------------------------------------------------------------------------
// 세금계산서 발행 요청 ↔ ERP 일괄 발행 연계 — 순수 도우미 (DB·Next 없음, 단위 테스트: tax-invoice-erp.test.ts)
//
// ERP(⑤ 결선 계약 2026-12-09 §3.5·§3.6)가 익스펜스원 요청을 읽어 발행하고, 결과를 요청 UUID 별로 돌려준다.
// 익스펜스원은 ERP 표에 쓰지 않고, 두 함수만 부른다:
//   - hanahone_erp.erp_tax_invoice_eo_status(uuid[])           → 요청별 ERP 상태(카드 표시)
//   - hanahone_erp.erp_tax_invoice_eo_manual_check(uuid, text) → 발행 완료·수정·취소 전에 같은 잠금을 잡고 사유 또는 null
// 켜는 스위치는 환경변수 ERP_EO_LINK=on. 꺼져 있으면 지금과 똑같이 동작한다.
// ---------------------------------------------------------------------------

export const ERP_EO_STATES = [
  "new",
  "excluded",
  "checking",
  "awaiting_approval",
  "approved",
  "accepted",
  "issued",
  "unknown",
  "correction",
  "manual",
  "source_cancelled",
  "source_missing",
] as const;
export type ErpEoState = (typeof ERP_EO_STATES)[number];

export const ERP_EO_STATE_LABEL: Record<ErpEoState, string> = {
  new: "새 요청",
  excluded: "제외(다시 준비 가능)",
  checking: "확인 대기",
  awaiting_approval: "승인 대기",
  approved: "승인됨",
  accepted: "접수됨(발행 중)",
  issued: "발행 완료",
  unknown: "불명 · 대조 중",
  correction: "정정 확인",
  manual: "수동 처리 · 증거 확인",
  source_cancelled: "요청 취소됨",
  source_missing: "요청 없음",
};

/** ERP 가 발행을 이미 호출했을 수 있는 상태 — 이때 익스펜스원 수정·취소는 ERP 확인 함수가 막는다. */
export const ERP_EO_CALLED: readonly ErpEoState[] = ["accepted", "issued", "unknown", "correction"];

export type ManualAction = "issue" | "update" | "cancel";

export interface ErpEoEvidence {
  invoiceId: number | null;
  documentNo: string | null;
  approvalNo: string | null;
  /** nts = 국세청 승인번호, clobe = 클로브 번호, document_no = 문서번호로 대신함 */
  approvalNoSource: "nts" | "clobe" | "document_no" | null;
}

export interface ErpEoStatus {
  id: string;
  state: ErpEoState;
  documentId: number | null;
  requestId: number | null;
  approvedAt: string | null;
  evidence: ErpEoEvidence | null;
}

export function erpLinkEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.ERP_EO_LINK ?? "").trim().toLowerCase() === "on";
}

const toInt = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
};
const toStr = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/**
 * erp_tax_invoice_eo_status 의 행들을 읽는다. 모르는 상태 낱말·빠진 id 는 버리지 않고 오류로 올린다 —
 * 조용히 빼면 카드가 «ERP 상태 없음»으로 보여 진행 중인 발행을 가린다.
 */
export function parseErpStatusRows(rows: readonly Record<string, unknown>[], askedIds: readonly string[]): Map<string, ErpEoStatus> {
  const out = new Map<string, ErpEoStatus>();
  for (const r of rows) {
    const id = toStr(r.id)?.toLowerCase();
    const state = toStr(r.state);
    if (!id) throw new Error("ERP 상태에 id 가 없습니다");
    if (!state || !(ERP_EO_STATES as readonly string[]).includes(state)) throw new Error(`ERP 상태 낱말을 모릅니다: ${String(r.state)}`);
    const ev = r.evidence && typeof r.evidence === "object" ? (r.evidence as Record<string, unknown>) : null;
    const src = toStr(ev?.approval_no_source);
    out.set(id, {
      id,
      state: state as ErpEoState,
      documentId: toInt(r.document_id),
      requestId: toInt(r.request_id),
      approvedAt: toStr(r.approved_at),
      evidence: ev
        ? {
            invoiceId: toInt(ev.invoice_id),
            documentNo: toStr(ev.document_no),
            approvalNo: toStr(ev.approval_no),
            approvalNoSource: src === "nts" || src === "clobe" || src === "document_no" ? src : null,
          }
        : null,
    });
  }
  const missing = askedIds.filter((id) => !out.has(id.toLowerCase()));
  if (missing.length) throw new Error(`ERP 상태가 ${missing.length}건 빠졌습니다`);
  return out;
}

/** 카드에 보일 번호 한 줄: 국세청 번호일 때만 «승인번호». */
export function evidenceLabel(ev: ErpEoEvidence | null): string | null {
  if (!ev) return null;
  const no = ev.approvalNo ?? ev.documentNo;
  if (!no) return null;
  return `${ev.approvalNoSource === "nts" ? "승인번호" : "문서번호"} ${no}`;
}

/** 익스펜스원 «발행 완료»를 누를 때 ERP 가 발행했다면 카드에 «닫기 대기». */
export function isClosingWait(requestStatus: string, erp: ErpEoStatus | null): boolean {
  return requestStatus === "REQUESTED" && erp?.state === "issued";
}

/** 확인 함수가 돌려준 값 → 막을 사유(없으면 null). 빈 문자열도 «사유 없음». */
export function manualCheckReason(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
