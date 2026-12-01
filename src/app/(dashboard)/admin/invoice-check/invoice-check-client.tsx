"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AdminCompanyFilter } from "@/components/admin/company-filter";
import type { InvoiceCheckRow, InvoiceCheckView } from "@/services/invoice-check.service";
import type { CheckStatus } from "@/lib/invoice-check/match";
import { InvoicePickerSheet } from "./invoice-picker-sheet";
import { InvoiceLines, won, fmtDate } from "./invoice-parts";

function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const ENTITY_LABEL: Record<string, string> = { korea: "코리아", retail: "리테일", partners: "파트너스", wholesale: "홀세일" };

function kstShort(iso: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(iso));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hh = g("hour") === "24" ? "00" : g("hour");
  return `${g("month")}.${g("day")} ${hh}:${g("minute")}`;
}

type Filter = "attention" | "MISSING" | "DIFF" | "REVIEW" | "OK" | "NOT_NEEDED" | "UNMAPPED" | "all";

const STATUS_ORDER: Record<CheckStatus, number> = {
  MISSING: 0, DIFF: 1, REVIEW: 2, MATCHED: 3, LINKED: 4, NOT_NEEDED: 5, UNMAPPED: 6,
};

const STATUS_STYLE: Record<CheckStatus, { label: string; cls: string }> = {
  MATCHED: { label: "맞음", cls: "bg-[var(--apple-green)]/15 text-[var(--apple-green)]" },
  LINKED: { label: "직접 연결", cls: "bg-[var(--apple-green)]/15 text-[var(--apple-green)]" },
  REVIEW: { label: "확인 필요", cls: "bg-[var(--apple-blue)]/15 text-[var(--apple-blue)]" },
  DIFF: { label: "금액 다름", cls: "bg-[var(--apple-orange)]/15 text-[var(--apple-orange)]" },
  MISSING: { label: "아직 없음", cls: "bg-[var(--apple-red)]/15 text-[var(--apple-red)]" },
  NOT_NEEDED: { label: "계산서 없음", cls: "bg-[var(--apple-tertiary-system-fill)] text-[var(--apple-secondary-label)]" },
  UNMAPPED: { label: "대조 불가", cls: "bg-[var(--apple-tertiary-system-fill)] text-[var(--apple-secondary-label)]" },
};

function matchesFilter(s: CheckStatus, f: Filter) {
  switch (f) {
    case "all": return true;
    case "attention": return s === "MISSING" || s === "DIFF" || s === "REVIEW";
    case "OK": return s === "MATCHED" || s === "LINKED";
    default: return s === f;
  }
}

const pill = "inline-flex h-8 items-center rounded-full px-3 text-[13px] font-medium transition-colors disabled:opacity-50";
const pillGhost = `${pill} border border-[var(--apple-separator)] text-[var(--apple-label)] hover:bg-[var(--apple-tertiary-system-fill)]`;
const pillPrimary = `${pill} bg-[var(--apple-blue)] text-white hover:opacity-90`;

export function InvoiceCheckClient({ month, company }: { month: string; company?: string }) {
  const [view, setView] = useState<InvoiceCheckView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<Filter>("attention");
  const [picker, setPicker] = useState<InvoiceCheckRow | null>(null);
  const [notNeededFor, setNotNeededFor] = useState<string | null>(null);
  const [memo, setMemo] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const reqSeq = useRef(0);

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const seq = ++reqSeq.current;
    if (!opts?.silent) { setLoading(true); setView(null); }
    setError(false);
    try {
      const qs = new URLSearchParams({ month });
      if (company) qs.set("company", company);
      const res = await fetch(`/api/admin/invoice-check?${qs}`, { cache: "no-store" });
      if (!res.ok) throw new Error("load failed");
      const json = (await res.json()) as { data: InvoiceCheckView };
      if (seq !== reqSeq.current) return;
      setView(json.data);
    } catch {
      if (seq !== reqSeq.current) return;
      setError(true);
      if (opts?.silent) setView(null);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [month, company]);

  useEffect(() => { void load(); }, [load]);

  async function post(body: Record<string, unknown>, expenseId: string, okMsg: string) {
    setBusyId(expenseId);
    try {
      const res = await fetch("/api/admin/invoice-check", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        toast.error(j?.error?.message ?? "저장하지 못했어요. 다시 시도해 주세요.");
        return false;
      }
      toast.success(okMsg);
      await load({ silent: true });
      return true;
    } catch {
      toast.error("저장하지 못했어요. 네트워크를 확인해 주세요.");
      return false;
    } finally {
      setBusyId(null);
    }
  }

  const counts = useMemo(() => {
    const c = { MISSING: 0, DIFF: 0, REVIEW: 0, OK: 0, NOT_NEEDED: 0, UNMAPPED: 0, all: 0 };
    for (const r of view?.rows ?? []) {
      c.all++;
      if (r.status === "MATCHED" || r.status === "LINKED") c.OK++;
      else c[r.status]++;
    }
    return c;
  }, [view]);

  const rows = useMemo(() => {
    return (view?.rows ?? [])
      .filter((r) => matchesFilter(r.status, filter))
      .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.date.localeCompare(b.date));
  }, [view, filter]);

  const [y, m] = month.split("-").map(Number);
  const href = (mo: string) => {
    const p = new URLSearchParams({ month: mo });
    if (company) p.set("company", company);
    return `/admin/invoice-check?${p}`;
  };

  const chips: { key: Filter; label: string; count: number }[] = [
    { key: "attention", label: "확인할 건", count: counts.MISSING + counts.DIFF + counts.REVIEW },
    { key: "MISSING", label: "아직 없음", count: counts.MISSING },
    { key: "DIFF", label: "금액 다름", count: counts.DIFF },
    { key: "REVIEW", label: "확인 필요", count: counts.REVIEW },
    { key: "OK", label: "맞음", count: counts.OK },
    { key: "NOT_NEEDED", label: "계산서 없음", count: counts.NOT_NEEDED },
    { key: "UNMAPPED", label: "대조 불가", count: counts.UNMAPPED },
    { key: "all", label: "전체", count: counts.all },
  ];

  const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;

  return (
    <div className="flex flex-col gap-4 sm:gap-5">
      <div>
        <h1 className="text-xl font-bold tracking-[-0.02em] text-[var(--apple-label)] sm:text-2xl">계산서 대조</h1>
        <p className="mt-1 text-[13px] text-[var(--apple-secondary-label)]">
          승인된 입금요청마다 홈택스 매입 세금계산서(ERP가 하루 4번 모음)를 찾아 붙여요. 원천징수 건은 빼요.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <nav aria-label="월 이동" className="flex items-center gap-1">
          <Link href={href(shiftMonth(month, -1))} prefetch={false} aria-label="이전 달"
            className="inline-flex size-10 items-center justify-center rounded-full text-[var(--apple-blue)] hover:bg-[var(--apple-tertiary-system-fill)] sm:size-9">
            <ChevronLeft aria-hidden="true" className="size-5" />
          </Link>
          <p className="min-w-[6.5rem] text-center text-base font-semibold tabular-nums text-[var(--apple-label)]">{y}년 {m}월</p>
          <Link href={href(shiftMonth(month, 1))} prefetch={false} aria-label="다음 달"
            className="inline-flex size-10 items-center justify-center rounded-full text-[var(--apple-blue)] hover:bg-[var(--apple-tertiary-system-fill)] sm:size-9">
            <ChevronRight aria-hidden="true" className="size-5" />
          </Link>
        </nav>
        <AdminCompanyFilter />
      </div>

      {view && (
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-[var(--apple-secondary-label)]">
          <span>계산서 기준:</span>
          {view.freshness.map((f, i) => {
            const stale = !f.loadedAt || new Date(f.loadedAt).getTime() < twoDaysAgo;
            return (
              <span key={f.entityCode} className="inline-flex items-center gap-1 tabular-nums">
                {i > 0 && <span aria-hidden="true">·</span>}
                <span className={stale ? "font-medium text-[var(--apple-orange)]" : undefined}>
                  {ENTITY_LABEL[f.companySlug] ?? f.entityCode} {f.loadedAt ? kstShort(f.loadedAt) : "기록 없음"}
                </span>
                {stale && (
                  <span className="rounded-full bg-[var(--apple-orange)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--apple-orange)]">오래됨</span>
                )}
              </span>
            );
          })}
        </p>
      )}

      {view && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="상태 필터">
          {chips.map((c) => {
            const active = filter === c.key;
            return (
              <button key={c.key} type="button" onClick={() => setFilter(c.key)} aria-pressed={active}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm transition-colors ${
                  active ? "bg-[var(--apple-blue)] text-white" : "glass-input text-[var(--apple-label)]"
                }`}>
                {c.label}
                <span className={`tabular-nums ${active ? "text-white/85" : "text-[var(--apple-secondary-label)]"}`}>{c.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {loading && !view && (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="불러오는 중">
          <div className="flex gap-2">
            {[0, 1, 2, 3].map((i) => <div key={i} className="h-8 w-24 animate-pulse rounded-full bg-[var(--apple-tertiary-system-fill)]" />)}
          </div>
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-28 animate-pulse rounded-2xl bg-[var(--apple-tertiary-system-fill)]" />)}
        </div>
      )}

      {error && !view && !loading && (
        <div role="alert" className="flex flex-col items-start gap-3 rounded-2xl border border-[var(--apple-red)]/30 bg-[var(--apple-red)]/8 p-4">
          <p className="text-sm font-medium text-[var(--apple-label)]">ERP 계산서를 읽지 못했어요. 잠시 후 다시 열어 주세요.</p>
          <button type="button" onClick={() => void load()} className={pillPrimary}>
            <RefreshCw className="mr-1.5 size-3.5" /> 다시 시도
          </button>
        </div>
      )}

      {view && rows.length === 0 && (
        <div className="rounded-2xl border border-[var(--apple-separator)] p-8 text-center text-sm text-[var(--apple-secondary-label)]">
          이 달에 확인할 건이 없어요
        </div>
      )}

      {view && rows.length > 0 && (
        <ul className="flex flex-col gap-2.5">
          {rows.map((r) => {
            const st = STATUS_STYLE[r.status];
            const busy = busyId === r.expenseId;
            const canPick = r.status !== "UNMAPPED";
            const canApprove = r.status === "REVIEW" || r.status === "DIFF";
            const canNotNeeded = ["MISSING", "REVIEW", "DIFF", "MATCHED"].includes(r.status);
            const canClear = r.status === "LINKED" || r.status === "NOT_NEEDED";
            const showDiff = r.status === "DIFF" || (r.status === "LINKED" && r.diff !== 0);
            const invTotal = r.invoices.reduce((a, i) => a + i.total, 0);
            return (
              <li key={r.expenseId} className="rounded-2xl border border-[var(--apple-separator)] bg-[var(--bg-content,transparent)] p-3 sm:p-4">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] tabular-nums text-[var(--apple-secondary-label)]">{fmtDate(r.date)}</p>
                    <Link href={`/expenses/${r.expenseId}`} className="mt-0.5 block break-words text-[15px] font-semibold text-[var(--apple-label)] hover:underline">
                      {r.title}
                    </Link>
                    <p className="mt-0.5 break-words text-[12px] text-[var(--apple-secondary-label)]">
                      {[r.accountHolder && `받는 분 ${r.accountHolder}`, r.companyName, r.submitterName].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <p className="text-[15px] font-semibold tabular-nums text-[var(--apple-label)]">{won(r.amount)}</p>
                    <span className={`inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-medium ${st.cls}`}>
                      {st.label}
                    </span>
                  </div>
                </div>

                {r.status === "LINKED" && (
                  <p className="mt-2 text-[12px] text-[var(--apple-secondary-label)]">
                    직접 연결{r.decidedByName ? ` · ${r.decidedByName}` : ""}{r.note ? ` · ${r.note}` : ""}
                  </p>
                )}
                {r.status === "NOT_NEEDED" && (
                  <p className="mt-2 text-[12px] text-[var(--apple-secondary-label)]">
                    {r.note ? `메모: ${r.note}` : "메모 없음"}{r.decidedByName ? ` · ${r.decidedByName}` : ""}
                  </p>
                )}

                {r.invoices.length > 0 && (
                  <div className="mt-2.5 rounded-xl bg-[var(--apple-tertiary-system-fill)] p-2.5">
                    {r.invoices.length > 1 && (
                      <p className="mb-1 text-[12px] font-medium text-[var(--apple-label)]">
                        계산서 {r.invoices.length}장 합계 <span className="tabular-nums">{won(invTotal)}</span>
                      </p>
                    )}
                    <InvoiceLines invoices={r.invoices} />
                  </div>
                )}

                {r.sharedWith.length > 0 && (
                  <p className="mt-2 text-[12px] text-[var(--apple-secondary-label)]">
                    이 계산서 한 장을 함께 쓰는 입금요청:{" "}
                    {r.sharedWith.map((s) => `${s.title} ${won(s.amount)}`).join(", ")}
                  </p>
                )}

                {showDiff && (
                  <div className="mt-2 text-[12px] tabular-nums text-[var(--apple-orange)]">
                    <p className="font-medium">
                      계산서 {won(invTotal)} · 입금 {won(r.amount)} · 차액 {r.diff > 0 ? "+" : r.diff < 0 ? "-" : ""}{won(Math.abs(r.diff))}
                    </p>
                    {r.vatGap && <p>입금액이 공급가액과 같아요 — 부가세만큼 차이</p>}
                  </div>
                )}

                {r.status === "MISSING" && r.personalHint && (
                  <p className="mt-2 text-[12px] text-[var(--apple-secondary-label)]">개인 계좌 — 계산서가 없는 건일 수 있어요</p>
                )}

                {notNeededFor === r.expenseId ? (
                  <form className="mt-3 flex flex-wrap items-center gap-2"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const ok = await post({ action: "notNeeded", expenseId: r.expenseId, note: memo.trim() || undefined }, r.expenseId, "계산서 없음으로 표시했어요");
                      if (ok) { setNotNeededFor(null); setMemo(""); }
                    }}>
                    <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={200} placeholder="메모 (예: 개인, 보험료)"
                      aria-label="계산서 없음 메모"
                      className="glass-input h-9 min-w-0 flex-1 rounded-full px-3.5 text-base outline-none sm:text-sm" />
                    <button type="submit" disabled={busy} className={pillPrimary}>확인</button>
                    <button type="button" onClick={() => { setNotNeededFor(null); setMemo(""); }} className={pillGhost}>취소</button>
                  </form>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {canApprove && r.invoices.length > 0 && (
                      <button type="button" disabled={busy} className={pillPrimary}
                        onClick={() => post({ action: "link", expenseId: r.expenseId, invoiceIds: r.invoices.map((i) => i.id) }, r.expenseId, "계산서를 연결했어요")}>
                        이 계산서가 맞아요
                      </button>
                    )}
                    {canPick && <button type="button" disabled={busy} className={pillGhost} onClick={() => setPicker(r)}>계산서 고르기</button>}
                    {canNotNeeded && <button type="button" disabled={busy} className={pillGhost} onClick={() => { setNotNeededFor(r.expenseId); setMemo(""); }}>계산서 없음</button>}
                    {canClear && (
                      <button type="button" disabled={busy} className={pillGhost}
                        onClick={() => post({ action: "clear", expenseId: r.expenseId }, r.expenseId, "자동 대조로 되돌렸어요")}>
                        되돌리기
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <InvoicePickerSheet
        row={picker}
        onClose={() => setPicker(null)}
        onLink={async (ids, note) => {
          if (!picker) return;
          const ok = await post({ action: "link", expenseId: picker.expenseId, invoiceIds: ids, note: note || undefined }, picker.expenseId, "계산서를 연결했어요");
          if (ok) setPicker(null);
        }}
      />
    </div>
  );
}
