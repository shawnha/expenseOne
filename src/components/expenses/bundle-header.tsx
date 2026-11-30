import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { formatKRW } from "@/lib/utils/expense-utils";

interface BundleHeaderProps {
  summary: { id: string; title: string; count: number; total: number } | null;
  /** 묶음 없이 보던 같은 목록 주소 */
  backHref: string;
}

/** 묶음을 펼쳐 볼 때 목록 위에 붙는 머리 카드. 묶음이 없으면 빈 상태 */
export function BundleHeader({ summary, backHref }: BundleHeaderProps) {
  return (
    <div className="glass flex items-center justify-between gap-3 p-4 sm:p-5 animate-fade-up">
      <div className="min-w-0">
        {summary ? (
          <>
            <p className="break-words text-subheadline font-semibold text-[var(--apple-label)]">묶음 · {summary.title}</p>
            <p className="mt-0.5 text-footnote tabular-nums text-[var(--apple-secondary-label)]">
              {summary.count}건 · 합계 {formatKRW(summary.total)}
            </p>
          </>
        ) : (
          <p className="text-subheadline font-semibold text-[var(--apple-label)]">묶음을 찾을 수 없어요</p>
        )}
      </div>
      <Link
        href={backHref}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full glass-subtle px-4 text-[13px] font-medium text-[var(--apple-blue)] apple-press"
      >
        <ArrowLeft className="size-4" aria-hidden />
        목록으로
      </Link>
    </div>
  );
}
