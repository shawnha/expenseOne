// ---------------------------------------------------------------------------
// 선금·잔금이 은행에서 실제로 나갔는지 — 부분 선지급 입금요청마다 두 줄(선금·잔금)로 본다.
//
// 왜: 예전 체크는 플래그만 봤다(선금 = 승인됨, 잔금 = 후지급 승인). 작성자가 후지급을 요청하기 전에는
// 관리자가 잔금이 나갔는지 알 길이 없었다(2026-12-10 오너 지적).
//
// 원칙(계산서 대조 payment.ts 와 같다): 틀린 「나감」이 제일 나쁘다.
// - 출금은 ERP 은행 기록(hanahone_erp.transactions)만 본다. 카드 결제는 빼고, 출금 한 건은 한 번만 쓴다.
// - 같은 법인의 다른 입금요청도 함께 맞춰 남의 출금을 가져오지 않게 한다.
// - 같은 계좌로 같은 금액을 기다리는 다른 건이 아직 안 나갔으면 「확인 필요」(선금·잔금이 같은 금액인 건이 서로 바뀔 수 있다).
// - ERP 를 못 읽으면 null(화면은 「은행 기록 못 읽음」) — 「안 나감」으로 보여 주지 않는다.
// 읽기만 한다. 쓰기 없음.
// ---------------------------------------------------------------------------
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { prePaidSplit } from "@/lib/utils/pre-paid";
import { matchPayments, type BankOut, type PayTarget } from "@/lib/invoice-check/payment";
import { COMPANY_ENTITY, loadBankOuts } from "@/services/invoice-check.service";
import { assignLegs, type LegStatus } from "@/lib/prepaid-legs";

export type { LegState, LegStatus } from "@/lib/prepaid-legs";
export interface PrepaidLegs {
  deposit: LegStatus;
  balance: LegStatus;
  /** 은행 기록을 마지막으로 받은 날(그 법인) — 오늘 보낸 건이 아직 안 들어왔을 수 있다 */
  bankAsOf: string | null;
}

const LOOKBACK_DAYS = 120;
const num = (v: unknown) => Math.round(Number(v ?? 0));
const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const kstDay = (ts: string) => new Date(new Date(ts).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
const todayKst = () => kstDay(new Date().toISOString());

type Row = {
  id: string; amount: string; status: string; approved_at: string | null; date: string; account_holder: string | null; account_number: string | null;
  slug: string; is_pre_paid: boolean; pre_paid_percentage: number | null; pre_paid_fixed: string | null;
};

/**
 * ids 의 부분 선지급 건마다 선금·잔금 출금 상태. 부분 선지급이 아닌 id 는 결과에 없다.
 * ERP 은행 기록을 못 읽으면 null.
 */
export async function getPrepaidLegs(ids: string[]): Promise<Map<string, PrepaidLegs> | null> {
  const out = new Map<string, PrepaidLegs>();
  if (ids.length === 0) return out;
  try {
    const wanted = new Set(ids);
    const own = await db.execute<Row>(sql`
      SELECT e.id, e.amount::text AS amount, e.status, e.approved_at::text AS approved_at, e.transaction_date::text AS date,
             e.account_holder, e.account_number, c.slug, e.is_pre_paid, e.pre_paid_percentage, pp.amount::text AS pre_paid_fixed
        FROM expenseone.expenses e
        JOIN expenseone.companies c ON c.id = e.company_id
        LEFT JOIN expenseone.expense_pre_paid_amounts pp ON pp.expense_id = e.id
       WHERE e.id IN (${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)})
         AND e.type = 'DEPOSIT_REQUEST' AND e.currency = 'KRW'`);
    const ownRows = [...own].filter((r) => COMPANY_ENTITY[r.slug]);
    if (ownRows.length === 0) return out;

    const slugs = [...new Set(ownRows.map((r) => r.slug))];
    const earliest = ownRows.map((r) => r.date).sort()[0];
    const from = addDays(earliest, -LOOKBACK_DAYS);
    const to = todayKst();

    // 같은 법인의 다른 승인 건도 함께 — 남의 출금을 가져가지 않게
    const others = await db.execute<Row>(sql`
      SELECT e.id, e.amount::text AS amount, e.status, e.approved_at::text AS approved_at, e.transaction_date::text AS date,
             e.account_holder, e.account_number, c.slug, e.is_pre_paid, e.pre_paid_percentage, pp.amount::text AS pre_paid_fixed
        FROM expenseone.expenses e
        JOIN expenseone.companies c ON c.id = e.company_id
        LEFT JOIN expenseone.expense_pre_paid_amounts pp ON pp.expense_id = e.id
       WHERE e.type = 'DEPOSIT_REQUEST' AND e.status = 'APPROVED' AND e.currency = 'KRW'
         AND NOT e.has_freelancer_withholding
         AND e.transaction_date BETWEEN ${from}::date AND ${to}::date
         AND c.slug IN (${sql.join(slugs.map((x) => sql`${x}`), sql`, `)})`);

    const rows = new Map<string, Row>();
    for (const r of [...others, ...ownRows]) rows.set(r.id, r);
    const entityCodes = [...new Set(slugs.map((s) => COMPANY_ENTITY[s]))];
    const outs = (await loadBankOuts(entityCodes, addDays(from, -10), to)).filter((o) => !o.card);
    const bankAsOf = new Map<string, string>();
    for (const o of outs) if (!bankAsOf.has(o.entityCode) || bankAsOf.get(o.entityCode)! < o.date) bankAsOf.set(o.entityCode, o.date);

    const legsOf = new Map<string, { pre: number; rem: number } | null>();
    const targets: PayTarget[] = [];
    for (const r of rows.values()) {
      const total = num(r.amount);
      const split = prePaidSplit({
        amount: total, isPrePaid: r.is_pre_paid, prePaidPercentage: r.pre_paid_percentage,
        prePaidFixedAmount: r.pre_paid_fixed == null ? null : num(r.pre_paid_fixed),
      });
      const legs = split && split.remainingAmount > 0 ? { pre: split.prePaidAmount, rem: split.remainingAmount } : null;
      legsOf.set(r.id, legs);
      const ref = r.approved_at ? kstDay(r.approved_at) : r.date;
      targets.push({
        key: r.id, entityCode: COMPANY_ENTITY[r.slug], expenseId: r.id, refDate: ref,
        parts: legs ? [legs.pre, legs.rem] : [total],
        names: [r.account_holder],
        from: addDays(r.date < ref ? r.date : ref, -10),
        to: legs ? to : addDays(ref, 45),
      });
    }

    // matchPayments 는 대상 순서에 따라 결과가 갈릴 수 있다 — 화면을 열 때마다 같은 답이 나오게 정렬
    targets.sort((a, b) => a.refDate.localeCompare(b.refDate) || a.key.localeCompare(b.key));
    const pays = matchPayments(targets, outs);
    const outById = new Map<string, BankOut>(outs.map((o) => [o.id, o]));

    for (const id of wanted) {
      const legs = legsOf.get(id);
      const row = rows.get(id);
      if (!legs || !row) continue;
      const entity = COMPANY_ENTITY[row.slug];
      const pay = pays.get(id);
      const hits = (pay?.outIds ?? []).map((x) => outById.get(x)).filter((o): o is BankOut => !!o);
      const acct = digits(row.account_number);
      const rivalAmounts = acct ? [...rows.values()].flatMap((o) => {
        if (o.id === id || COMPANY_ENTITY[o.slug] !== entity || digits(o.account_number) !== acct) return [];
        if (pays.get(o.id)?.state === "PAID") return [];
        const ol = legsOf.get(o.id);
        return ol ? [ol.pre, ol.rem] : [num(o.amount)];
      }) : [];
      const { deposit, balance } = assignLegs(legs, hits, rivalAmounts);
      out.set(id, { deposit, balance, bankAsOf: bankAsOf.get(entity) ?? null });
    }
    return out;
  } catch (err) {
    console.error("[PrepaidLegs] 은행 기록을 읽지 못함", err instanceof Error ? err.message : "");
    return null;
  }
}
