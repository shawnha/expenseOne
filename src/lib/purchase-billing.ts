import { breakdownFor, type VatBreakdown, type VatMode } from "./utils/vat";

// ---------------------------------------------------------------------------
// 사입 약국 계산서 금액
//
// 리테일(2026-12-09 오너 확인): **입금요청(매입) 금액을 공급가액으로** 놓고 부가세 10%를 더해 발행한다
// = 입금요청 금액 × 1.1. 부가세는 원 미만을 버린다(실제 발행분과 같다).
// 다른 법인은 예전처럼 약국에 청구할 금액을 직접 넣고 부가세 포함/별도를 고른다.
// ---------------------------------------------------------------------------

export interface PurchaseBilling {
  /** 회사 slug */
  companySlug: string | null;
  /** 이 비용의 원화 금액. 아직 모르면 0 */
  requestTotal: number;
}

export function usesRequestMarkup(b: PurchaseBilling): boolean {
  return b.companySlug === "retail";
}

/** 약국 한 줄의 계산서 금액. 리테일에서 약국이 한 곳이고 금액을 비웠으면 입금요청 금액 전체를 쓴다. */
export function billLine(line: { amount: string; vatMode: VatMode }, lineCount: number, b: PurchaseBilling): VatBreakdown {
  const typed = Number(line.amount.replace(/\D/g, "")) || 0;
  if (!usesRequestMarkup(b)) return breakdownFor(typed, line.vatMode);
  const supply = typed || (lineCount === 1 ? b.requestTotal : 0);
  const vat = Math.floor(supply / 10);
  return { supply, vat, total: supply + vat };
}
