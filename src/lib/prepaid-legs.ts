// ---------------------------------------------------------------------------
// 선금·잔금 두 줄에 은행 출금을 나눠 붙인다 — 순수 함수(prepaid-legs.test.ts).
// 출금 찾기(matchPayments)는 서비스가 하고, 여기서는 찾은 출금을 어느 줄에 붙일지만 정한다.
// ---------------------------------------------------------------------------

export type LegState = "PAID" | "CHECK" | "NONE";
export interface LegStatus {
  amount: number;
  state: LegState;
  /** 은행 출금일(YYYY-MM-DD). PAID·CHECK 일 때만. */
  date: string | null;
}

/** 이체 수수료가 출금액에 함께 찍힌다(payment.ts 와 같은 값). */
const MAX_FEE = 500;
const fits = (amount: number, want: number) => amount >= want && amount - want <= MAX_FEE;

/**
 * @param hits 이 건에 붙은 출금들(날짜순으로 다시 정렬한다)
 * @param rivalAmounts 같은 계좌로 아직 안 나간 다른 건의 금액들 — 같은 금액이면 이 출금이 누구 것인지 확신할 수 없어 CHECK
 */
export function assignLegs(
  legs: { pre: number; rem: number },
  hits: { date: string; amount: number }[],
  rivalAmounts: number[],
): { deposit: LegStatus; balance: LegStatus } {
  const deposit: LegStatus = { amount: legs.pre, state: "NONE", date: null };
  const balance: LegStatus = { amount: legs.rem, state: "NONE", date: null };
  const sorted = [...hits].sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount);
  for (const h of sorted) {
    // 한 번에 다 보낸 출금 → 두 줄 모두
    if (fits(h.amount, legs.pre + legs.rem)) {
      Object.assign(deposit, { state: "PAID", date: h.date });
      Object.assign(balance, { state: "PAID", date: h.date });
      continue;
    }
    // 선금이 먼저 나간다 — 같은 금액이면 이른 출금이 선금
    const leg = deposit.state === "NONE" && fits(h.amount, legs.pre) ? deposit
      : balance.state === "NONE" && fits(h.amount, legs.rem) ? balance : null;
    if (leg) Object.assign(leg, { state: "PAID", date: h.date });
  }
  for (const leg of [deposit, balance]) {
    if (leg.state === "PAID" && rivalAmounts.some((x) => Math.abs(x - leg.amount) <= MAX_FEE)) leg.state = "CHECK";
  }
  return { deposit, balance };
}
