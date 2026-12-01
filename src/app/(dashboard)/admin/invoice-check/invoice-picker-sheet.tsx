"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Checkbox } from "@/components/ui/checkbox";
import type { InvoiceCandidate, InvoiceCheckRow } from "@/services/invoice-check.service";
import { fmtBizNo, fmtDate, won } from "./invoice-parts";

const MAX_PICK = 6;

export function InvoicePickerSheet({ row, onClose, onLink }: {
  row: InvoiceCheckRow | null;
  onClose: () => void;
  onLink: (invoiceIds: number[], note: string) => Promise<void>;
}) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [items, setItems] = useState<InvoiceCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [picked, setPicked] = useState<Map<number, InvoiceCandidate>>(new Map());
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const expenseId = row?.expenseId;

  // 열릴 때마다 처음 상태로
  useEffect(() => {
    setQ(""); setDebounced(""); setItems([]); setPicked(new Map()); setNote(""); setError(false);
  }, [expenseId]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (!expenseId) return;
    const ctrl = new AbortController();
    setLoading(true); setError(false);
    const qs = new URLSearchParams({ expenseId, q: debounced });
    fetch(`/api/admin/invoice-check/candidates?${qs}`, { signal: ctrl.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) {
          const j = await res.json().catch(() => null);
          throw new Error(j?.error?.message ?? "fail");
        }
        return res.json() as Promise<{ data: InvoiceCandidate[] }>;
      })
      .then((j) => setItems(j.data))
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        setError(true);
        toast.error(e instanceof Error && e.message !== "fail" ? e.message : "계산서 후보를 읽지 못했어요.");
      })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [expenseId, debounced]);

  function toggle(c: InvoiceCandidate) {
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(c.id)) next.delete(c.id);
      else if (next.size >= MAX_PICK) toast.error(`계산서는 최대 ${MAX_PICK}장까지 고를 수 있어요.`);
      else next.set(c.id, c);
      return next;
    });
  }

  const sum = [...picked.values()].reduce((a, c) => a + c.total, 0);
  const diff = row ? sum - row.amount : 0;
  // 이미 골라 둔 것은 검색 결과에 없어도 맨 위에 보여준다
  const shown = [...picked.values(), ...items.filter((c) => !picked.has(c.id))];

  return (
    <Sheet open={!!row} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <SheetContent side="bottom" className="max-h-[88dvh] gap-0 p-0">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
          <SheetHeader className="pr-12">
            <SheetTitle>계산서 고르기</SheetTitle>
            <SheetDescription className="break-words">
              {row ? `${row.title} · ${won(row.amount)}` : ""}
            </SheetDescription>
          </SheetHeader>

          <div className="px-4 pb-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="상호 · 사업자번호 · 금액 검색" aria-label="계산서 검색"
              className="glass-input h-10 w-full rounded-full px-4 text-base outline-none sm:text-sm" />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-2">
            {loading && items.length === 0 && (
              <div className="flex flex-col gap-2" aria-busy="true">
                {[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-[var(--apple-tertiary-system-fill)]" />)}
              </div>
            )}
            {error && <p className="py-6 text-center text-sm text-[var(--apple-red)]">계산서 후보를 읽지 못했어요. 검색어를 바꾸거나 다시 열어 주세요.</p>}
            {!loading && !error && shown.length === 0 && (
              <p className="py-6 text-center text-sm text-[var(--apple-secondary-label)]">맞는 계산서가 없어요</p>
            )}
            <ul className="flex flex-col gap-2">
              {shown.map((c) => {
                const on = picked.has(c.id);
                return (
                  <li key={c.id}>
                    <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                      on ? "border-[var(--apple-blue)] bg-[var(--apple-blue)]/8" : "border-[var(--apple-separator)]"
                    }`}>
                      <Checkbox checked={on} onCheckedChange={() => toggle(c)} className="mt-0.5" />
                      <span className="min-w-0 flex-1 text-[13px] tabular-nums text-[var(--apple-label)]">
                        <span className="block break-words font-medium">{c.counterparty ?? "상호 없음"} · {fmtBizNo(c.bizNo)}</span>
                        <span className="block text-[12px] text-[var(--apple-secondary-label)]">
                          {fmtDate(c.issueDate)} · 공급가액 {won(c.supply)} · 합계 {won(c.total)}
                        </span>
                        {c.linkedTo.length > 0 && (
                          <span className="mt-0.5 block break-words text-[12px] text-[var(--apple-orange)]">
                            다른 입금요청에 연결됨: {c.linkedTo.join(", ")}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="flex flex-col gap-2 border-t border-[var(--apple-separator)] p-4">
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="메모 (선택)" aria-label="메모"
              className="glass-input h-10 w-full rounded-full px-4 text-base outline-none sm:text-sm" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] tabular-nums text-[var(--apple-secondary-label)]">
                {picked.size > 0 ? (
                  <>
                    {picked.size}장 합계 {won(sum)} · 입금 {won(row?.amount ?? 0)} ·{" "}
                    <span className={diff === 0 ? "text-[var(--apple-green)]" : "text-[var(--apple-orange)]"}>
                      차액 {diff > 0 ? "+" : diff < 0 ? "-" : ""}{won(Math.abs(diff))}
                    </span>
                  </>
                ) : "계산서를 골라 주세요 (최대 6장)"}
              </p>
              <button type="button" disabled={picked.size === 0 || saving}
                onClick={async () => { setSaving(true); try { await onLink([...picked.keys()], note.trim()); } finally { setSaving(false); } }}
                className="inline-flex h-9 items-center rounded-full bg-[var(--apple-blue)] px-5 text-sm font-medium text-white disabled:opacity-50">
                {saving ? "연결 중…" : "연결"}
              </button>
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
