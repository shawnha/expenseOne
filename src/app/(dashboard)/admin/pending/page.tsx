import Link from "next/link";
import { BellRing } from "lucide-react";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getCachedCurrentUser } from "@/lib/supabase/cached";
import { getExpenses, getPendingRemainingPayments, getUnrequestedRemainingPayments } from "@/services/expense.service";
import { AdminCompanyFilter } from "@/components/admin/company-filter";
import { ApproveRemainingButton } from "@/components/expenses/approve-remaining-button";
import { formatExpenseAmount } from "@/lib/utils/expense-utils";
import { PendingTable } from "./pending-table";
import type { PendingExpense } from "./pending-table";

// ---------------------------------------------------------------------------
// Server-side data fetching
// ---------------------------------------------------------------------------

interface PendingPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

async function getPendingExpenses(company?: string): Promise<PendingExpense[]> {
  const user = await getCachedCurrentUser();
  if (!user) {
    redirect("/login");
  }

  if (user.role !== "ADMIN") {
    redirect("/");
  }

  const result = await getExpenses(
    {
      page: 1,
      limit: 100,
      type: "DEPOSIT_REQUEST",
      status: "SUBMITTED",
      company,
    },
    user.id,
    user.role,
    false, // ownOnly = false — admin sees all
  );

  return result.data.map((item) => ({
    id: item.id,
    title: item.title,
    amount: item.amount,
    category: item.category,
    createdAt: item.createdAt?.toISOString() ?? "",
    submitter: item.submitter
      ? { name: item.submitter.name, email: item.submitter.email }
      : null,
    attachmentCount: item.attachmentCount ?? 0,
    isUrgent: item.isUrgent ?? false,
    isPrePaid: item.isPrePaid ?? false,
    prePaidPercentage: item.prePaidPercentage ?? null,
    prePaidFixedAmount: item.prePaidFixedAmount ?? null,
    hasFreelancerWithholding: item.hasFreelancerWithholding ?? false,
    companyName: item.companyName ?? null,
    companySlug: item.companySlug ?? null,
  }));
}

// ---------------------------------------------------------------------------
// Page (Server Component)
// ---------------------------------------------------------------------------

export default async function AdminPendingPage({ searchParams }: PendingPageProps) {
  const resolvedParams = await searchParams;
  const company = typeof resolvedParams.company === "string" ? resolvedParams.company : undefined;
  const [expenses, remainingPayments, unrequested] = await Promise.all([
    getPendingExpenses(company),
    getPendingRemainingPayments(company),
    getUnrequestedRemainingPayments(company),
  ]);

  return (
    <div className="flex flex-col gap-4 sm:gap-5 lg:gap-6">
      {/* Header */}
      <div className="animate-fade-up">
        <h1 className="text-title3 text-[var(--apple-label)]">승인 대기</h1>
        <p className="text-sm text-[var(--apple-secondary-label)] mt-0.5">
          승인이 필요한 입금요청을 처리하세요.
        </p>
      </div>

      {/* Company Filter */}
      <Suspense fallback={null}>
        <div className="animate-fade-up">
          <AdminCompanyFilter paramName="company" />
        </div>
      </Suspense>

      {/* 후지급 승인 대기 — 부분 선지급 건의 잔금 지급 최종 승인 */}
      {remainingPayments.length > 0 && (
        <div className="glass p-3 sm:p-4 lg:p-5 animate-fade-up-1">
          <div className="flex items-center gap-2 mb-4">
            <BellRing className="size-4 text-[var(--apple-orange)]" aria-hidden="true" />
            <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">후지급 승인 대기</h2>
            <span className="glass-badge glass-badge-orange animate-spring-pop">{remainingPayments.length}건</span>
          </div>

          <ul className="flex flex-col gap-2">
            {remainingPayments.map((item) => (
              <li
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center gap-3 px-3.5 py-3 rounded-xl border border-[rgba(255,149,0,0.35)] bg-[rgba(255,149,0,0.06)]"
              >
                <div className="flex-1 min-w-0">
                  <Link
                    href={`/expenses/${item.id}`}
                    className="text-sm font-medium text-[var(--apple-label)] hover:text-[var(--apple-blue)] transition-colors truncate block"
                  >
                    {item.title}
                  </Link>
                  <p className="text-[12px] text-[var(--apple-secondary-label)] mt-0.5">
                    {item.submitterName ?? "-"}
                    {item.companyName ? ` · ${item.companyName}` : ""}
                    {" · 총 "}
                    {formatExpenseAmount(item.amount, item.currency, item.amountOriginal)}
                    {item.prePaidFixedAmount != null
                      ? ` · 선지급 ${item.prePaidAmount.toLocaleString("ko-KR")}원 완료`
                      : ` · 선지급 ${item.prePaidPercentage}% 완료`}
                    {item.dueDate ? ` · 기일 ${item.dueDate.replace(/-/g, ".")}` : ""}
                  </p>
                </div>
                <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                  <span className="text-sm font-semibold tabular-nums text-[var(--apple-label)]">
                    후지급 {item.remainingAmount.toLocaleString("ko-KR")}원
                  </span>
                  <ApproveRemainingButton expenseId={item.id} remainingAmount={item.remainingAmount} expenseTitle={item.title} accountHolder={item.accountHolder} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 남은 잔금 — 선금만 나갔고 아직 후지급 요청이 없는 건. 이미 따로 냈을 수 있어 승인 버튼은 두지 않는다. */}
      {unrequested.length > 0 && (
        <div className="glass p-3 sm:p-4 lg:p-5 animate-fade-up-1">
          <div className="flex items-center gap-2">
            <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">남은 잔금</h2>
            <span className="glass-badge glass-badge-orange">{unrequested.length}건</span>
          </div>
          <p className="mt-1 mb-3 text-[12px] text-[var(--apple-secondary-label)] break-keep">
            선금만 승인했고 아직 후지급 요청이 없어요. 작성자가 후지급을 요청하면 승인할 수 있어요.
          </p>
          <ul className="flex flex-col divide-y divide-[var(--apple-separator)]">
            {unrequested.map((item) => (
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
      )}

      <div className="glass p-3 sm:p-4 lg:p-5 animate-fade-up-1">
        <div className="flex items-center gap-2 mb-4">
          <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">대기 중인 요청</h2>
          {expenses.length > 0 && (
            <span className="glass-badge glass-badge-orange animate-spring-pop">{expenses.length}건</span>
          )}
        </div>

        <PendingTable expenses={expenses} />
      </div>
    </div>
  );
}
