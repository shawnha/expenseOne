"use client";

import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { formatKRW } from "@/lib/utils/expense-utils";

type Include = "approved" | "pending";
type Preview = { count: number; total: number; pending: number; skipped: { brandName: string; reason: string }[] };

const RECEIVER_MAX = 10;

export function SettlementTransferPanel({ companyId, companyName, month }: {
  companyId: string | null; companyName: string | null; month: string;
}) {
  const [include, setInclude] = useState<Include>("approved");
  const [receiver, setReceiver] = useState(() => (companyName ?? "").slice(0, RECEIVER_MAX));
  const [loaded, setLoaded] = useState<{ key: string; preview: Preview | null; message: string } | null>(null);

  const query = companyId
    ? new URLSearchParams({ month, company: companyId, include, receiver: receiver.trim() }).toString()
    : "";
  const previewKey = companyId ? `${companyId}|${month}|${include}` : "";

  useEffect(() => {
    if (!companyId) return;
    const controller = new AbortController();
    const key = `${companyId}|${month}|${include}`;
    fetch(`/api/admin/brand-settlements/transfer-file?${new URLSearchParams({ month, company: companyId, include }).toString()}&preview=1`, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.data) throw new Error(body?.error?.message ?? "미리보기를 불러오지 못했습니다.");
        setLoaded({ key, preview: body.data as Preview, message: "" });
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setLoaded({ key, preview: null, message: e instanceof Error ? e.message : "미리보기를 불러오지 못했습니다." });
      });
    return () => controller.abort();
  }, [companyId, month, include]);

  const current = loaded && loaded.key === previewKey ? loaded : null;
  const preview = current?.preview ?? null;
  const state: "idle" | "loading" | "error" = !current ? "loading" : current.preview ? "idle" : "error";
  const message = current?.message ?? "";

  if (!companyId) {
    return <p className="glass px-4 py-3 text-sm text-[var(--apple-secondary-label)]">법인을 고르면 대량이체 파일을 받을 수 있어요.</p>;
  }

  const empty = !!preview && preview.count === 0;
  return (
    <section aria-label="대량이체 파일" className="glass space-y-3 p-4 sm:p-5">
      <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">대량이체 파일</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-footnote font-medium text-[var(--apple-secondary-label)]">포함 범위</legend>
          <div className="flex w-fit max-w-full gap-1 rounded-full bg-[var(--apple-tertiary-system-fill)] p-1">
            {([["approved", "승인된 요청만"], ["pending", "승인 대기 포함"]] as const).map(([value, label]) => (
              <label key={value} className={`flex min-h-11 cursor-pointer items-center rounded-full px-4 text-sm font-medium has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50 ${include === value ? "bg-[var(--bg-content,#fff)] text-[var(--apple-label)] shadow-sm" : "text-[var(--apple-secondary-label)]"}`}>
                <input type="radio" name="transfer-include" value={value} checked={include === value} onChange={() => setInclude(value)} className="sr-only" />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="grid gap-1.5 text-footnote font-medium text-[var(--apple-secondary-label)]">
          받는분 통장표시
          <input value={receiver} maxLength={RECEIVER_MAX} onChange={(e) => setReceiver(e.target.value)}
            className="h-11 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] px-3 text-base font-normal text-[var(--apple-label)] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm" />
        </label>
      </div>

      <div aria-live="polite" className="space-y-1 text-sm">
        {state === "loading" && <p className="flex items-center gap-1.5 text-[var(--apple-secondary-label)]"><Loader2 className="size-4 animate-spin" aria-hidden="true" />확인하는 중…</p>}
        {state === "error" && <p className="text-[var(--apple-red)]">{message}</p>}
        {state === "idle" && preview && (
          <>
            <p className="font-medium tabular-nums text-[var(--apple-label)]">{preview.count}건 · 합계 {formatKRW(preview.total)}</p>
            {include === "approved" && preview.pending > 0 && (
              <p className="text-[var(--apple-orange)]">승인 대기 {preview.pending}건은 빠져 있어요.</p>
            )}
            {preview.skipped.length > 0 && (
              <ul className="space-y-0.5 text-footnote text-[var(--apple-secondary-label)]">
                {preview.skipped.map((s, i) => <li key={`${s.brandName}-${i}`}>{s.brandName}: {s.reason}</li>)}
              </ul>
            )}
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {empty || state !== "idle" || !preview ? (
          <span aria-disabled="true" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[var(--apple-tertiary-system-fill)] px-5 text-sm font-medium text-[var(--apple-secondary-label)]">
            <Download className="size-4" aria-hidden="true" />파일 받기
          </span>
        ) : (
          <a href={`/api/admin/brand-settlements/transfer-file?${query}`}
            className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[var(--apple-blue)] px-5 text-sm font-medium text-white apple-press">
            <Download className="size-4" aria-hidden="true" />파일 받기
          </a>
        )}
        <p className="text-footnote text-[var(--apple-secondary-label)]">은행 업로드 화면에서 첫 줄(항목 이름)을 지워야 하면 지우고 올려주세요.</p>
      </div>
    </section>
  );
}
