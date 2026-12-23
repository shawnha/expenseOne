import Link from "next/link";
import { formatExpenseAmount } from "@/lib/utils/expense-utils";
import type { getUnrequestedRemainingPayments } from "@/services/expense.service";

/** 남은 잔금 — 선금만 나갔고 아직 후지급 요청이 없는 건. 이미 따로 냈을 수 있어 승인 버튼은 두지 않는다. */
export function RemainingBalanceSection({ items, companyView = false }: {
  items: Awaited<ReturnType<typeof getUnrequestedRemainingPayments>>;
  companyView?: boolean;
}) {
  if (items.length === 0 && !companyView) return null;
  return (
    <div className="glass p-3 sm:p-4 lg:p-5 animate-fade-up-1">
      <div className="flex items-center gap-2">
        <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">남은 잔금</h2>
        <span className="glass-badge glass-badge-orange">{items.length}건</span>
      </div>
      <p className="mt-1 mb-3 text-[12px] text-[var(--apple-secondary-label)] break-keep">
        {companyView
          ? (items.length === 0 ? "후지급 요청이 필요한 잔금이 없습니다." : "전체 기간의 후지급 요청 전 잔금입니다. 상세에서 후지급 요청을 대행할 수 있어요.")
          : "선금만 승인했고 아직 후지급 요청이 없어요. 작성자 또는 담당 법인 리더가 후지급을 요청하면 승인할 수 있어요."}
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
            <span className="shrink-0 text-sm font-semibold tabular-nums text-[var(--apple-label)]">
              잔금 {item.remainingAmount.toLocaleString("ko-KR")}원
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
