import Link from "next/link";
import { formatExpenseAmount } from "@/lib/utils/expense-utils";
import type { getUnrequestedRemainingPayments } from "@/services/expense.service";
import { getPrepaidLegs } from "@/services/prepaid-legs.service";
import { CloseRemainingButton } from "@/components/expenses/close-remaining-button";
import { LegBankText } from "@/components/expenses/prepaid-leg-bank";

/**
 * 남은 잔금 — 선금만 승인됐고 아직 후지급 요청이 없는 건. 이미 따로 냈을 수 있어 후지급 승인(송금 신호) 버튼은 두지 않는다.
 * 대신 은행 출금 상태를 보여 주고, 이미 나간 잔금은 관리자가 「지급 완료로 표시」로 닫는다(알림 없음).
 */
export async function RemainingBalanceSection({ items }: { items: Awaited<ReturnType<typeof getUnrequestedRemainingPayments>> }) {
  if (items.length === 0) return null;
  const legs = await getPrepaidLegs(items.map((i) => i.id));
  return (
    <div className="glass p-3 sm:p-4 lg:p-5 animate-fade-up-1">
      <div className="flex items-center gap-2">
        <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">남은 잔금</h2>
        <span className="glass-badge glass-badge-orange">{items.length}건</span>
      </div>
      <p className="mt-1 mb-3 text-[12px] text-[var(--apple-secondary-label)] break-keep">
        선금만 승인했고 아직 후지급 요청이 없어요. 은행에서 잔금이 나갔거나 다른 요청으로 냈으면 「지급 완료로 표시」로 닫아 주세요.
      </p>
      <ul className="flex flex-col divide-y divide-[var(--apple-separator)]">
        {items.map((item) => (
          <li key={item.id} className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:gap-3">
            <div className="min-w-0 flex-1">
              <Link
                href={`/expenses/${item.id}`}
                className="block truncate text-sm font-medium text-[var(--apple-label)] transition-colors hover:text-[var(--apple-blue)]"
              >
                {item.title}
              </Link>
              <p className="mt-0.5 text-[12px] text-[var(--apple-secondary-label)]">
                {[item.submitterName, item.companyName, item.accountHolder && `받는 분 ${item.accountHolder}`].filter(Boolean).join(" · ")}
                {" · 총 "}
                {formatExpenseAmount(item.amount, item.currency, item.amountOriginal)}
                {` · 선금 ${item.prePaidAmount.toLocaleString("ko-KR")}원`}
              </p>
              {item.laterRequests.length > 0 && (
                <p className="mt-0.5 text-[12px] text-[var(--apple-orange)] break-keep">
                  같은 계좌로 나중에 올린 요청이 있어요. 잔금을 이미 냈는지 확인하세요:{" "}
                  {item.laterRequests.map((o, i) => (
                    <span key={o.id}>
                      {i > 0 && ", "}
                      <Link href={`/expenses/${o.id}`} className="underline underline-offset-2">
                        {o.title} {Number(o.amount).toLocaleString("ko-KR")}원
                      </Link>
                    </span>
                  ))}
                </p>
              )}
            </div>
            <div className="flex shrink-0 flex-col items-start gap-1.5 sm:items-end">
              <span className="text-sm font-semibold tabular-nums text-[var(--apple-label)]">
                잔금 {item.remainingAmount.toLocaleString("ko-KR")}원
              </span>
              <span className="text-[12px]">
                <LegBankText leg={legs === null ? null : legs.get(item.id)?.balance} asOf={legs?.get(item.id)?.bankAsOf} />
              </span>
              <CloseRemainingButton
                expenseId={item.id}
                remainingAmount={item.remainingAmount}
                bankDate={legs?.get(item.id)?.balance.state === "PAID" ? legs.get(item.id)!.balance.date : null}
                className="h-9 px-4"
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
