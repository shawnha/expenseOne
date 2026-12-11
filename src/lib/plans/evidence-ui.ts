import { combineAmountSuggestions, type CombinedAmountSuggestion } from "@/lib/ocr/suggest";
import type { OcrFields } from "@/lib/ocr/types";
import { PLAN_AMOUNT_MAX } from "@/lib/validations/plan";

// ---------------------------------------------------------------------------
// 계획 서류(plan evidence) 화면 쪽 순수 로직. 서버 규칙(형식·크기·개수)은 plan-evidence.service 가 정하고,
// 여기는 화면 문구·종류 변환·OCR 채움 계산·업로드 호출만 맡는다.
// ---------------------------------------------------------------------------

export const PLAN_EVIDENCE_TYPE_OPTIONS = [
  { value: "ESTIMATE", label: "견적서" },
  { value: "INVOICE", label: "청구서" },
  { value: "CONTRACT", label: "계약서" },
  { value: "RECEIPT", label: "영수증" },
  { value: "OTHER", label: "기타" },
] as const;

export type PlanEvidenceTypeValue = (typeof PLAN_EVIDENCE_TYPE_OPTIONS)[number]["value"];

export const PLAN_EVIDENCE_DEFAULT_TYPE: PlanEvidenceTypeValue = "ESTIMATE";
/** 서버 한도와 같다 — 한 번에 10개, 계획당 30개. */
export const PLAN_EVIDENCE_PICK_MAX = 10;
export const PLAN_EVIDENCE_TOTAL_MAX = 30;

export function planEvidenceTypeLabel(type: string): string {
  return PLAN_EVIDENCE_TYPE_OPTIONS.find((o) => o.value === type)?.label ?? "기타";
}

/** 계획 서류 종류 → 입금요청 폼의 서류 종류(견적서·통장사본·신분증·사업자등록증·영수증·기타) 중 가장 가까운 것. */
export function depositDocTypeFromPlanEvidence(type: string): string {
  if (type === "ESTIMATE") return "ESTIMATE";
  if (type === "RECEIPT") return "RECEIPT";
  return "OTHER";
}

export interface PlanEvidencePrefill {
  /** 합계(부가세 포함, KRW 원). 읽은 금액이 없으면 null */
  amount: number | null;
  /** 금액을 읽은 서류 수 */
  amountCount: number;
  vendorName: string | null;
  /** YYYY-MM-DD */
  date: string | null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 읽은 서류들에서 계획 칸에 넣을 후보를 뽑는다. 원화 금액만 쓴다(계획은 KRW).
 * 상호·날짜는 읽은 순서대로 처음 나온 값.
 */
export function planPrefillFromOcr(list: OcrFields[]): PlanEvidencePrefill {
  const combined: CombinedAmountSuggestion | null = combineAmountSuggestions(list);
  // 종류가 섞인 서류 합계(confident=false)는 넣지 않는다 — 같은 거래 서류를 겹쳐 더했을 수 있다
  const amount = combined && combined.confident && combined.total > 0 && combined.total <= PLAN_AMOUNT_MAX ? combined.total : null;
  const vendorName = list.map((f) => f.merchantName?.trim()).find((v): v is string => !!v) ?? null;
  const date = list.map((f) => f.date).find((d): d is string => !!d && ISO_DATE.test(d)) ?? null;
  return { amount, amountCount: amount != null ? (combined?.count ?? 0) : 0, vendorName, date };
}

/** 한 번의 올리기를 종류별 묶음으로 나눈다(서버는 요청 하나에 종류 하나만 받는다). 순서는 처음 나온 종류 순. */
export function groupEvidenceByType<T extends { documentType?: string }>(items: T[]): { type: PlanEvidenceTypeValue; items: T[] }[] {
  const groups = new Map<PlanEvidenceTypeValue, T[]>();
  for (const item of items) {
    const known = PLAN_EVIDENCE_TYPE_OPTIONS.some((o) => o.value === item.documentType);
    const type = (known ? item.documentType : PLAN_EVIDENCE_DEFAULT_TYPE) as PlanEvidenceTypeValue;
    groups.set(type, [...(groups.get(type) ?? []), item]);
  }
  return [...groups.entries()].map(([type, list]) => ({ type, items: list }));
}

export interface UploadEvidenceResult {
  ok: boolean;
  /** 올라간 개수 */
  uploaded: number;
  message?: string;
}

/**
 * 계획에 서류를 올린다. 종류별로 한 번씩 보낸다. 중간에 실패하면 거기서 멈추고, 이미 올라간 개수를 알려 준다.
 * planFetch 는 JSON 본문 전용이라(Content-Type 고정) multipart 는 직접 fetch 한다.
 */
export async function uploadPlanEvidence(
  planId: string,
  items: { file: File; documentType?: string }[],
): Promise<UploadEvidenceResult> {
  let uploaded = 0;
  for (const group of groupEvidenceByType(items)) {
    const form = new FormData();
    for (const it of group.items) form.append("files", it.file, it.file.name);
    form.append("documentType", group.type);
    try {
      const res = await fetch(`/api/plans/items/${planId}/evidence`, { method: "POST", body: form, headers: { Accept: "application/json" } });
      if (!(res.headers.get("content-type") ?? "").includes("application/json")) {
        return { ok: false, uploaded, message: "세션이 만료되었습니다. 새로고침 후 다시 시도해주세요." };
      }
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        return { ok: false, uploaded, message: json?.error?.message ?? "서류를 올리지 못했어요." };
      }
      uploaded += group.items.length;
    } catch {
      return { ok: false, uploaded, message: "네트워크 오류가 발생했습니다. 잠시 후 다시 시도해주세요." };
    }
  }
  return { ok: true, uploaded };
}
