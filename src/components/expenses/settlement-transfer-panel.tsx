"use client";

import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { formatKRW } from "@/lib/utils/expense-utils";

type Item = {
  id: string;
  brandName: string;
  status: "APPROVED" | "SUBMITTED";
  amount: number;
  currency: string;
  bankName: string | null;
  bankLabel: string | null;
  accountHolder: string | null;
  accountTail: string | null;
  reason: string | null;
};
type Loaded = { key: string; items: Item[] | null; message: string; selected: Set<string> };

const RECEIVER_MAX = 10;
const MAX_IDS = 300;
const statusLabel: Record<Item["status"], string> = { SUBMITTED: "승인 대기", APPROVED: "승인" };
const statusStyle: Record<Item["status"], string> = { SUBMITTED: "glass-badge-orange", APPROVED: "glass-badge-green" };

export function SettlementTransferPanel({ companyId, companyName, month }: {
  companyId: string | null; companyName: string | null; month: string;
}) {
  const [receiver, setReceiver] = useState(() => (companyName ?? "").slice(0, RECEIVER_MAX));
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  const key = companyId ? `${companyId}|${month}` : "";

  useEffect(() => {
    if (!companyId) return;
    const controller = new AbortController();
    const k = `${companyId}|${month}`;
    fetch(`/api/admin/brand-settlements/transfer-file?${new URLSearchParams({ month, company: companyId }).toString()}&preview=1`, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.data?.items) throw new Error(body?.error?.message ?? "목록을 불러오지 못했습니다.");
        const items = body.data.items as Item[];
        setLoaded({ key: k, items, message: "", selected: new Set(items.filter((i) => !i.reason).map((i) => i.id)) });
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setLoaded({ key: k, items: null, message: e instanceof Error ? e.message : "목록을 불러오지 못했습니다.", selected: new Set() });
      });
    return () => controller.abort();
  }, [companyId, month]);

  if (!companyId) {
    return <p className="glass px-4 py-3 text-sm text-[var(--apple-secondary-label)]">법인을 고르면 대량이체 파일을 받을 수 있어요.</p>;
  }

  const current = loaded && loaded.key === key ? loaded : null;
  const items = current?.items ?? null;
  const state: "loading" | "error" | "ready" = !current ? "loading" : items ? "ready" : "error";
  const selected = current?.selected ?? new Set<string>();
  const selectable = (items ?? []).filter((i) => !i.reason);
  const chosen = selectable.filter((i) => selected.has(i.id));
  const total = chosen.reduce((sum, i) => sum + i.amount, 0);
  const allChecked = selectable.length > 0 && chosen.length === selectable.length;
  const someChecked = chosen.length > 0 && !allChecked;
  const overLimit = chosen.length > MAX_IDS;
  const canDownload = state === "ready" && chosen.length > 0 && !overLimit;

  const setSelected = (ids: string[]) =>
    setLoaded((prev) => (prev && prev.key === key ? { ...prev, selected: new Set(ids) } : prev));
  const toggle = (id: string) =>
    setSelected(selected.has(id) ? chosen.filter((i) => i.id !== id).map((i) => i.id) : [...chosen.map((i) => i.id), id]);
  const approvedIds = selectable.filter((i) => i.status === "APPROVED").map((i) => i.id);
  const onlyApproved = approvedIds.length > 0 && chosen.length === approvedIds.length && chosen.every((i) => i.status === "APPROVED");

  const href = canDownload
    ? `/api/admin/brand-settlements/transfer-file?${new URLSearchParams({ month, company: companyId, receiver: receiver.trim() }).toString()}&ids=${chosen.map((i) => i.id).join(",")}`
    : "";

  return (
    <section aria-label="대량이체 파일" className="glass space-y-3 p-4 sm:p-5">
      <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">대량이체 파일</h2>

      <label className="grid gap-1.5 text-footnote font-medium text-[var(--apple-secondary-label)] sm:max-w-xs">
        받는분 통장표시
        <input value={receiver} maxLength={RECEIVER_MAX} onChange={(e) => setReceiver(e.target.value)}
          className="h-11 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] px-3 text-base font-normal text-[var(--apple-label)] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm" />
      </label>

      <div aria-live="polite">
        {state === "loading" && <p className="flex items-center gap-1.5 text-sm text-[var(--apple-secondary-label)]"><Loader2 className="size-4 animate-spin" aria-hidden="true" />확인하는 중…</p>}
        {state === "error" && <p className="text-sm text-[var(--apple-red)]">{current?.message}</p>}
        {state === "ready" && items && items.length === 0 && <p className="text-sm text-[var(--apple-secondary-label)]">이 달에 받을 수 있는 정산 요청이 없어요.</p>}
      </div>

      {state === "ready" && items && items.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm font-medium text-[var(--apple-label)]">
              <input type="checkbox" checked={allChecked} disabled={selectable.length === 0}
                ref={(el) => { if (el) el.indeterminate = someChecked; }}
                onChange={() => setSelected(allChecked ? [] : selectable.map((i) => i.id))}
                className="size-5 shrink-0 accent-[var(--apple-blue)]" />
              전체 선택
            </label>
            {approvedIds.length > 0 && (
              <button type="button" aria-pressed={onlyApproved} onClick={() => setSelected(approvedIds)}
                className={`inline-flex h-11 items-center rounded-full px-4 text-sm font-medium apple-press ${onlyApproved ? "bg-[var(--apple-blue)] text-white" : "bg-[var(--apple-tertiary-system-fill)] text-[var(--apple-secondary-label)]"}`}>
                승인만
              </button>
            )}
          </div>

          <ul className="divide-y divide-[var(--glass-border)] rounded-xl border border-[var(--glass-border)]">
            {items.map((item) => {
              const disabled = !!item.reason;
              const bank = item.bankLabel ?? item.bankName;
              return (
                <li key={item.id}>
                  <label className={`flex min-h-11 items-start gap-3 px-3 py-2.5 ${disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}>
                    <input type="checkbox" disabled={disabled} checked={!disabled && selected.has(item.id)} onChange={() => toggle(item.id)}
                      className="mt-0.5 size-5 shrink-0 accent-[var(--apple-blue)]" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="min-w-0 break-words text-sm font-medium text-[var(--apple-label)]">{item.brandName}</span>
                        <span className={`glass-badge shrink-0 ${statusStyle[item.status]}`}>{statusLabel[item.status]}</span>
                      </span>
                      <span className="mt-0.5 block break-words text-footnote text-[var(--apple-secondary-label)]">
                        {[bank, item.accountHolder, item.accountTail ? `···${item.accountTail}` : null].filter(Boolean).join(" · ") || "계좌 정보 없음"}
                      </span>
                      {item.reason && <span className="mt-0.5 block text-footnote text-[var(--apple-red)]">{item.reason}</span>}
                    </span>
                    <span className="shrink-0 text-sm font-medium tabular-nums text-[var(--apple-label)]">{formatKRW(item.amount)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <p className="w-full text-sm font-medium tabular-nums text-[var(--apple-label)]">고른 {chosen.length}건 · 합계 {formatKRW(total)}</p>
        {overLimit && <p className="w-full text-footnote text-[var(--apple-red)]">한 번에 {MAX_IDS}건까지 받을 수 있어요.</p>}
        {canDownload ? (
          <a href={href} className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[var(--apple-blue)] px-5 text-sm font-medium text-white apple-press">
            <Download className="size-4" aria-hidden="true" />고른 {chosen.length}건 파일 받기
          </a>
        ) : (
          <span aria-disabled="true" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[var(--apple-tertiary-system-fill)] px-5 text-sm font-medium text-[var(--apple-secondary-label)]">
            <Download className="size-4" aria-hidden="true" />고른 {chosen.length}건 파일 받기
          </span>
        )}
        <p className="text-footnote text-[var(--apple-secondary-label)]">은행 업로드 파일은 머리글 없이, 은행은 이름으로 들어가요.</p>
      </div>
    </section>
  );
}
