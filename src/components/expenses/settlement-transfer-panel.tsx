"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { formatKRW } from "@/lib/utils/expense-utils";
import type { TransferPreview } from "@/lib/settlement-batch/selected-transfer";

type Selection = {
  items: Map<string, TransferPreview>;
  selected: Set<string>;
  company?: string;
  busy: boolean;
  toggle: (id: string) => void;
};

const TransferContext = createContext<Selection | null>(null);

export function TransferCheck({ id }: { id: string }) {
  const ctx = useContext(TransferContext);
  const item = ctx?.items.get(id);
  if (!ctx || !item) return null;
  const other = !!ctx.company && ctx.company !== item.companyId;
  const reason = item.reason || (other ? "다른 법인은 따로 선택하세요" : "");
  return (
    <label className="flex min-h-11 shrink-0 items-center justify-center px-3" title={reason || item.title}>
      <input className="size-5 accent-[var(--apple-blue)]" type="checkbox"
        checked={ctx.selected.has(id)} disabled={ctx.busy || !!reason}
        aria-label={`${item.title} 대량이체 선택 ${reason}`} onChange={() => ctx.toggle(id)} />
    </label>
  );
}

export function TransferInfo({ id }: { id: string }) {
  const item = useContext(TransferContext)?.items.get(id);
  if (!item) return null;
  return <span className={`block text-xs ${item.reason ? "text-[var(--apple-red)]" : "text-[var(--apple-secondary-label)]"}`}>
    {item.reason ?? `${item.bank} ···${item.tail} · ${item.holder}`}
  </span>;
}

export function SettlementTransferPanel({ items, month, scope, children }: {
  items: TransferPreview[]; month: string; scope: "registered" | "requests"; children: ReactNode;
}) {
  const [selected, setSelected] = useState(new Set<string>());
  const [receiver, setReceiver] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const byId = new Map(items.map(i => [i.id, i]));
  const chosen = items.filter(i => selected.has(i.id));
  const eligible = items.filter(i => !i.reason);
  const company = chosen[0]?.companyId ?? (new Set(eligible.map(i => i.companyId)).size === 1 ? eligible[0]?.companyId : undefined);
  const available = eligible.filter(i => i.companyId === company);
  const total = chosen.reduce((sum, i) => sum + i.amount, 0);
  const pending = chosen.filter(i => i.status === "SUBMITTED").length;

  function change(ids: Set<string>) {
    setSelected(ids);
    setError("");
    setReview(false);
    if (!ids.size) setReceiver("");
    else if (!selected.size) setReceiver(byId.get([...ids][0])!.companyName.slice(0, 10));
  }
  function toggle(id: string) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    change(next);
  }
  async function download() {
    if (!company || busy || !chosen.length || !receiver.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/brand-settlements/transfer-file", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month, scope, company, receiver, selected: chosen.map(({ id, version }) => ({ id, version })) }),
      });
      if (!res.ok || !res.headers.get("content-type")?.includes("application/vnd.ms-excel")) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message ?? "파일을 받지 못했습니다. 로그인 상태를 확인하세요.");
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await res.blob());
      link.download = `${chosen[0].companyName}_${month}_${scope === "registered" ? "브랜드정산" : "입금요청"}_대량이체.xls`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "파일 생성 실패");
    } finally {
      setBusy(false);
    }
  }

  return (
    <TransferContext.Provider value={{ items: byId, selected, company, busy, toggle }}>
      {items.length > 0 && (
        <section aria-label="대량이체" className="glass space-y-2 p-3 text-sm sm:p-4"
          style={chosen.length ? { position: "sticky", top: 0, zIndex: 20, background: "var(--apple-bg)", maxHeight: "70dvh", overflowY: "auto" } : undefined}>
          <div className="flex flex-wrap items-center gap-3">
            <strong aria-live="polite" className="mr-auto tabular-nums">대량이체 · {chosen.length}건 · {formatKRW(total)}</strong>
            {company && available.length > 0 && <>
              <button type="button" disabled={busy} onClick={() => change(new Set(available.map(i => i.id)))}>전체 선택</button>
              <button type="button" disabled={busy || !available.some(i => i.status === "APPROVED")}
                className="disabled:opacity-40" onClick={() => change(new Set(available.filter(i => i.status === "APPROVED").map(i => i.id)))}>승인만 선택</button>
            </>}
            {!!chosen.length && <button type="button" disabled={busy} onClick={() => change(new Set())}>선택 해제</button>}
            <button type="button" disabled={busy || !chosen.length || chosen.length > 300} aria-expanded={review}
              className="min-h-9 rounded-full bg-[var(--apple-blue)] px-4 font-semibold text-white disabled:opacity-40"
              onClick={() => setReview(!review)}>{review ? "접기" : "선택 건 대량이체"}</button>
          </div>
          <p className="text-xs text-[var(--apple-secondary-label)]">
            {chosen.length > 300 ? "한 번에 300건까지 선택하세요." : chosen.length ? `${chosen[0].companyName} · ${month}` : "아래에서 이체할 요청을 선택하세요."}
            {" "}현재 페이지에서 한 법인씩 우리은행 업로드 파일을 만듭니다.
          </p>
          {pending > 0 && <p className="text-[var(--apple-orange)]">승인 대기 {pending}건이 포함됩니다. 승인 여부와 기존 이체 내역을 확인하세요.</p>}
          {review && !!chosen.length && <>
            <ul className="max-h-56 divide-y divide-[var(--apple-separator)] overflow-y-auto">
              {chosen.map(i => <li key={i.id} className="flex items-center justify-between gap-2 py-2">
                <div>{i.title} · {i.status === "APPROVED" ? "승인" : "승인 대기"}<TransferInfo id={i.id} /></div>
                <strong className="shrink-0 tabular-nums">{formatKRW(i.amount)}</strong>
              </li>)}
            </ul>
            <div className="flex flex-wrap items-center gap-3">
              <label>받는 분 통장 표시 <input className="glass-input h-10 w-40 rounded-lg px-2" maxLength={10}
                value={receiver} disabled={busy} onChange={e => setReceiver(e.target.value)} /></label>
              <button type="button" onClick={download} disabled={busy || !receiver.trim() || chosen.length > 300}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[var(--apple-blue)] px-4 text-white disabled:opacity-40">
                <Download className="size-4" />{busy ? "생성 중…" : `${chosen.length}건 파일 받기 (.xls)`}
              </button>
            </div>
            <p className="text-xs text-[var(--apple-secondary-label)]">파일을 받아도 승인이나 송금은 처리되지 않습니다.</p>
            {error && <p role="alert" className="text-[var(--apple-red)]">{error}</p>}
          </>}
        </section>
      )}
      {children}
    </TransferContext.Provider>
  );
}
