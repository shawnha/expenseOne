/**
 * OCR 결과 → 폼에 넣을 금액·계좌 후보. 여기서는 무엇을 제안할지만 계산한다.
 * 입금요청 폼은 2026-10-26 오너 결정으로 **빈 칸이면 바로 넣고 띠로 확인 + 제출 전 요약**을 받는다
 * (lib/deposit-prefill). 값이 이미 있으면 「적용」 칩으로 남는다. 법카 폼은 지금처럼 칩만(원장 금액이 기준).
 */
import type { OcrFields } from "./types";
import { applyVatAndWithholding } from "@/lib/utils/deposit-amount";
import { normalizeBankName, type BankName } from "@/lib/banks";
import { accountKey } from "@/lib/utils/autofill";

export interface AmountSuggestion {
  /** 폼 금액 칸에 들어갈 값(공급가 또는 합계, 원) */
  base: number;
  /** true면 폼을 「부가세 별도」로 두고 base에 10%를 더한다 */
  vatExclusive: boolean;
  /** 부가세까지 반영한 금액(원천징수 전) — 칩에 보여 줄 값 */
  total: number;
}

const isWon = (n: number | null): n is number => n !== null && Number.isInteger(n) && n > 0;

/**
 * 원화 문서에서 금액 제안. 외화·금액 없음이면 null.
 * - 공급가+부가세가 따로 있고 폼 계산(공급가×1.1 반올림)과 맞으면 → 공급가 + 「부가세 별도」
 * - VAT 별도 금액만 적힌 문서(견적서 등) → 그 금액 + 「부가세 별도」 (폼이 10%를 더해 보여 준다)
 * - 그 밖에 합계가 있으면 → 합계 + 「부가세 포함」
 */
export function suggestAmountKRW(f: OcrFields): AmountSuggestion | null {
  if (f.currency && f.currency.toUpperCase() !== "KRW") return null;

  const total = isWon(f.totalAmount) ? f.totalAmount : null;
  const supply = isWon(f.supplyAmount) ? f.supplyAmount : null;
  const vat = f.vatAmount !== null && Number.isInteger(f.vatAmount) && f.vatAmount >= 0 ? f.vatAmount : null;

  if (supply !== null && vat !== null && vat > 0) {
    const computed = applyVatAndWithholding(supply, true, false);
    // 폼이 만드는 금액이 문서 합계(없으면 공급가+부가세)와 같을 때만 공급가 방식으로 제안
    const docTotal = total ?? supply + vat;
    if (computed === docTotal) return { base: supply, vatExclusive: true, total: computed };
  }

  // 문서 부가세 끝수가 폼 반올림과 달라 공급가 방식이 안 맞으면, 문서의 공급가+부가세를 합계로 쓴다
  if (total === null && supply !== null && vat !== null && vat > 0) {
    return { base: supply + vat, vatExclusive: false, total: supply + vat };
  }
  if (total === null) return null;
  if (f.amountIncludesVat === "no") {
    return { base: total, vatExclusive: true, total: applyVatAndWithholding(total, true, false) };
  }
  return { base: total, vatExclusive: false, total };
}

/** 입금요청 안전 판정용 통화. 기존 후보 함수의 반환값은 다른 폼에서 그대로 쓴다. */
export function suggestAmountKRWWithCurrency(f: OcrFields): (AmountSuggestion & { currency: string | null }) | null {
  const amount = suggestAmountKRW(f);
  return amount ? { ...amount, currency: f.currency?.trim().toUpperCase() || null } : null;
}

/** 서류 여러 장을 합친 금액 제안. */
export interface CombinedAmountSuggestion extends AmountSuggestion {
  currency: string | null;
  /** 금액을 읽은 서류 수 */
  count: number;
  /** 실제로 더한 장별 합계(부가세 포함) */
  parts: number[];
  /** 같은 거래의 다른 서류라 뺀 장 수(예: 견적서와 세금계산서가 같은 금액) */
  dropped: number;
  /**
   * single = 한 장 · same = 여러 장이 같은 거래(같은 금액, 다른 종류) · summary = 다른 장들의 합과 같은 묶음 계산서
   * sum = 같은 종류 여러 장을 더함 · mixed = 종류가 섞인 채 더함(확신 없음)
   */
  mode: "single" | "same" | "summary" | "sum" | "mixed";
  /** false 면 자동으로 채우지 않고 「적용」 칩으로만 보여 준다 */
  confident: boolean;
}

/** 같은 금액으로 볼 오차(원) — 장마다 끝수 처리가 다를 수 있다. */
const SAME_TOLERANCE = 10;

/**
 * 첨부 서류가 여러 장일 때 금액 하나로 합친다(2026-12-11 청구서 6장에 한 장 금액만 들어간 제보).
 * 한 거래의 서류 여러 장(견적서·거래명세서·세금계산서)은 금액이 같다 — 이것을 더하면 몇 배로 부풀어 송금 사고가 난다.
 * 1) 세 장 이상에서 한 장이 나머지 합과 같으면 묶음 계산서 → 그 장만.
 * 2) 종류가 **다른** 서류와 금액이 같으면 같은 거래의 다른 서류로 보고 뺀다(같은 종류끼리 같은 금액은 따로 더한다 — 같은 금액 청구서 두 장).
 * 3) 남은 게 한 장이면 그 금액, 모두 같은 종류면 더한다. 종류가 섞인 채 금액이 다르면 더하되 자동으로 채우지 않는다(confident=false).
 * 더할 때는 장마다 합계(부가세 포함)를 더한다 — 공급가를 더해 10% 를 다시 붙이면 반올림이 어긋난다.
 * 외화 서류는 여기서 빠진다(원화 금액만). 외화 안내는 폼이 따로 한다.
 */
export function combineAmountSuggestions(fields: OcrFields[]): CombinedAmountSuggestion | null {
  const docs = fields
    .map((f) => ({ s: suggestAmountKRWWithCurrency(f), type: f.docType ?? "기타" }))
    .filter((d): d is { s: NonNullable<ReturnType<typeof suggestAmountKRWWithCurrency>>; type: OcrFields["docType"] } => !!d.s);
  if (docs.length === 0) return null;
  const count = docs.length;
  if (count === 1) return { ...docs[0].s, count, parts: [docs[0].s.total], dropped: 0, mode: "single", confident: true };

  const totals = docs.map((d) => d.s.total);
  const all = totals.reduce((a, b) => a + b, 0);
  if (count >= 3) {
    const i = totals.findIndex((t) => Math.abs(t - (all - t)) <= SAME_TOLERANCE);
    if (i >= 0) return { ...docs[i].s, count, parts: [totals[i]], dropped: count - 1, mode: "summary", confident: true };
  }

  // 많은 종류부터 남긴다 — 청구서 다섯 장 + 그중 한 장과 같은 세금계산서면 세금계산서를 뺀다.
  const typeCount = new Map<string, number>();
  for (const d of docs) typeCount.set(d.type, (typeCount.get(d.type) ?? 0) + 1);
  const ordered = docs.map((d, i) => ({ d, i }))
    .sort((a, b) => (typeCount.get(b.d.type)! - typeCount.get(a.d.type)!) || a.i - b.i)
    .map((x) => x.d);
  const kept: typeof docs = [];
  for (const d of ordered) {
    const dup = kept.some((k) => k.type !== d.type && Math.abs(k.s.total - d.s.total) <= SAME_TOLERANCE);
    if (!dup) kept.push(d);
  }
  const dropped = count - kept.length;
  if (kept.length === 1) return { ...kept[0].s, count, parts: [kept[0].s.total], dropped, mode: "same", confident: true };
  const parts = kept.map((k) => k.s.total);
  const total = parts.reduce((a, b) => a + b, 0);
  const oneType = kept.every((k) => k.type === kept[0].type);
  return { base: total, vatExclusive: false, total, currency: "KRW", count, parts, dropped, mode: oneType ? "sum" : "mixed", confident: oneType };
}

export interface AccountSuggestion {
  /** 목록 이름으로 못 맞추면 null — 은행은 직원이 고른다 */
  bankName: BankName | null;
  accountHolder: string;
  /** 숫자만 (폼 계좌 칸과 같은 형식) */
  accountNumber: string;
}

/** 예금주와 계좌번호(숫자 8자리 이상)가 다 있을 때만 제안 */
export function suggestAccount(f: OcrFields): AccountSuggestion | null {
  const holder = f.accountHolder?.trim();
  const number = accountKey(f.accountNumber);
  if (!holder || number.length < 8) return null;
  return { bankName: normalizeBankName(f.bankName), accountHolder: holder, accountNumber: number };
}

/** 법카(GoWid) 결제 금액과 영수증 원화 합계가 다르면 영수증 금액, 같거나 비교 불가면 null */
export function cardAmountMismatch(f: OcrFields, cardAmountKRW: number): number | null {
  if (f.currency && f.currency.toUpperCase() !== "KRW") return null;
  if (!isWon(f.totalAmount) || !(cardAmountKRW > 0)) return null;
  return f.totalAmount === cardAmountKRW ? null : f.totalAmount;
}
