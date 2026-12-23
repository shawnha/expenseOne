import { CheckCircle2, FileText, Loader2 } from "lucide-react";

export type ScanStage = "queued" | "reading";

/** 정산서를 읽는 동안 위쪽에 보이는 진행 안내. 움직임은 prefers-reduced-motion 이면 멈춘다. */
export function SettlementScanProgress({ total, reading, queued, documentLabel = "정산서" }: { total: number; reading: number; queued: number; documentLabel?: string }) {
  if (total === 0) return null;
  const pending = reading + queued;
  const finished = total - pending;
  return (
    <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] p-4" role="status" aria-live="polite" aria-busy={pending > 0}>
      <div className="flex items-center gap-4">
        {pending > 0 ? (
          <div className="relative grid h-16 w-12 shrink-0 place-items-center overflow-hidden rounded-lg border border-[var(--apple-separator)] bg-[var(--apple-system-background)]" aria-hidden="true">
            <FileText className="size-7 text-[var(--apple-blue)]" />
            <span className="absolute inset-x-0 top-0 h-5 border-b-2 border-[var(--apple-blue)] bg-[color-mix(in_srgb,var(--apple-blue)_16%,transparent)] motion-safe:animate-[settlement-scan_1.6s_ease-in-out_infinite_alternate] motion-reduce:translate-y-[22px]" />
          </div>
        ) : (
          <CheckCircle2 className="size-6 shrink-0 text-[var(--apple-blue)]" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-[var(--apple-label)]">{pending > 0 ? `${documentLabel}를 읽고 있어요` : documentLabel === "정산서" ? "정산서 확인 완료" : `${documentLabel} 읽기 완료`}</p>
          <p className="mt-1 text-xs text-[var(--apple-secondary-label)]">
            {pending > 0 ? `읽는 중 ${reading}개 · 대기 ${queued}개` : "읽은 값은 제출 전에 꼭 확인해주세요."}
          </p>
          <p className="mt-1 text-xs tabular-nums text-[var(--apple-secondary-label)]">{finished} / {total}개 읽음</p>
        </div>
        {pending > 0 && <Loader2 className="size-4 shrink-0 animate-spin text-[var(--apple-secondary-label)] motion-reduce:animate-none" aria-hidden="true" />}
      </div>
      <style>{`@keyframes settlement-scan { from { transform: translateY(0); } to { transform: translateY(44px); } }`}</style>
    </div>
  );
}
