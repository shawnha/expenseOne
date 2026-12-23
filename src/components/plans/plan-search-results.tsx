import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { CompanyBadge } from "@/components/companies/company-badge";
import { formatKRW } from "@/lib/utils/expense-utils";
import type { BoardResult } from "@/services/plan.service";
import { PLAN_STATUS_LABEL } from "./plan-client";

interface PlanSearchResultsProps {
  results: NonNullable<BoardResult["searchResults"]>;
  search: string;
  params: Record<string, string>;
}

export function PlanSearchResults({ results, search, params }: PlanSearchResultsProps) {
  const { items, page, hasMore } = results;
  const pageHref = (nextPage: number) => {
    const query = new URLSearchParams(params);
    if (nextPage === 1) query.delete("searchPage");
    else query.set("searchPage", String(nextPage));
    return `/plans?${query.toString()}`;
  };
  const returnQuery = new URLSearchParams({ returnSearch: new URLSearchParams(params).toString() });
  const pageLinkClass = "inline-flex min-h-11 items-center gap-1 rounded-xl px-3 text-sm font-medium text-[var(--apple-blue)] hover:bg-[var(--apple-blue)]/10";

  return (
    <section className="glass p-3 sm:p-4 lg:p-5" aria-label="비용계획 검색 결과">
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3">
        <h2 className="min-w-0 break-words text-subheadline font-semibold text-[var(--apple-label)]">‘{search}’ 검색 결과</h2>
        <p className="text-xs text-[var(--apple-secondary-label)]">전체 기간 · 예정일 최신순</p>
      </div>
      {items.length === 0 ? (
        <p className="py-8 text-center text-sm text-[var(--apple-secondary-label)]">검색 조건에 맞는 비용계획이 없습니다.</p>
      ) : (
        <ul className="divide-y divide-[var(--apple-separator)]">
          {items.map((item) => (
            <li key={item.id}>
              <Link href={`/plans/${item.id}?${returnQuery.toString()}`} className="flex flex-col gap-2 rounded-lg px-2 py-3 transition-colors hover:bg-[var(--apple-blue)]/5 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 break-words text-sm font-semibold text-[var(--apple-label)]">{item.title}</span>
                    <CompanyBadge name={item.companyName} slug={item.companySlug} />
                  </div>
                  <p className="mt-1 break-words text-xs text-[var(--apple-secondary-label)]">
                    {[item.datePrecision === "DAY" ? item.plannedDateLabel : `${item.plannedDate.slice(0, 4)}년 ${item.plannedDateLabel}`, item.projectName, item.brandName, item.vendorName, item.ownerName].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-2 sm:justify-end">
                  <span className={`glass-badge ${item.status === "PLANNED" && item.paid ? "glass-badge-green" : "glass-badge-gray"}`}>
                    {item.status === "PLANNED" && item.paid ? "지급 완료" : PLAN_STATUS_LABEL[item.status] ?? item.status}
                  </span>
                  <span className="text-sm font-semibold tabular-nums text-[var(--apple-label)]">{formatKRW(item.amount)}</span>
                  <ChevronRight className="hidden size-4 text-[var(--apple-secondary-label)] sm:block" aria-hidden="true" />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(page > 1 || hasMore) && (
        <nav className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--apple-separator)] pt-2" aria-label="검색 결과 페이지">
          <div>{page > 1 && <Link className={pageLinkClass} href={pageHref(page - 1)}><ChevronLeft className="size-4" aria-hidden="true" /> 이전</Link>}</div>
          <span className="text-xs tabular-nums text-[var(--apple-secondary-label)]">{page} 페이지</span>
          <div>{hasMore && page < 10000 && <Link className={pageLinkClass} href={pageHref(page + 1)}>다음 <ChevronRight className="size-4" aria-hidden="true" /></Link>}</div>
        </nav>
      )}
    </section>
  );
}
