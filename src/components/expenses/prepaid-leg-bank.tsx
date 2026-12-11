import type { LegStatus } from "@/services/prepaid-legs.service";

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/**
 * 선금·잔금 한 줄의 은행 출금 상태 글자. 공용(상세·승인 대기).
 * - undefined: 은행을 안 봤다(보여 줄 것 없음) · null: ERP 를 못 읽음
 */
export function LegBankText({ leg, asOf }: { leg: LegStatus | null | undefined; asOf?: string | null }) {
  if (leg === undefined) return null;
  if (leg === null) return <span className="text-[var(--apple-tertiary-label)]">은행 기록 못 읽음</span>;
  if (leg.state === "PAID" && leg.date) return <span className="text-[var(--apple-green)]">{md(leg.date)} 출금 확인</span>;
  if (leg.state === "CHECK" && leg.date) {
    return <span className="text-[var(--apple-orange)]">{md(leg.date)} 같은 금액 출금 · 다른 건 것일 수 있어 확인 필요</span>;
  }
  return (
    <span className="text-[var(--apple-tertiary-label)]">
      은행 출금 없음{asOf ? ` (${md(asOf)} 기록까지)` : ""}
    </span>
  );
}
