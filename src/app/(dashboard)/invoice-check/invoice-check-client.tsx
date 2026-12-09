"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type { InvoiceCheckRow, InvoiceCheckView } from "@/services/invoice-check.service";
import type { CheckStatus } from "@/lib/invoice-check/match";
import { InvoicePickerSheet } from "./invoice-picker-sheet";
import { InvoiceSheet } from "./invoice-sheet";
import { ViewersSheet } from "./viewers-sheet";
import { fmtMd, paidFor, PaymentBadge, pillGhost, pillPrimary, signedWon, STATUS_STYLE, won } from "./invoice-parts";

function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function kstShort(iso: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(iso));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hh = g("hour") === "24" ? "00" : g("hour");
  return `${g("month")}.${g("day")} ${hh}:${g("minute")}`;
}

type Filter = "attention" | "MISSING" | "DIFF" | "REVIEW" | "OK" | "NOT_NEEDED" | "NO_REQUEST" | "UNPAID" | "UNMAPPED" | "all";

const STATUS_ORDER: Record<CheckStatus, number> = {
  MISSING: 0, DIFF: 1, REVIEW: 2, PENDING: 3, NO_REQUEST: 4, MATCHED: 5, LINKED: 6, NOT_NEEDED: 7, VOIDED: 8, UNMAPPED: 9,
};

const isAttention = (s: CheckStatus) => s === "MISSING" || s === "DIFF" || s === "REVIEW";

/** 아직 다 보내지 않았거나 확인이 필요한 건 */
const isUnpaid = (r: InvoiceCheckRow) => r.status !== "VOIDED" && (r.payment.state === "UNPAID" || r.payment.state === "PARTIAL" || r.payment.state === "LIKELY");

function matchesFilter(r: InvoiceCheckRow, f: Filter) {
  const s = r.status;
  switch (f) {
    case "UNPAID": return isUnpaid(r);
    case "NO_REQUEST": return r.kind === "INVOICE";
    case "all": return true;
    case "attention": return isAttention(s);
    case "OK": return s === "MATCHED" || s === "LINKED";
    default: return s === f;
  }
}

interface Company { slug: string; label: string }

const GRID = "lg:grid-cols-[2.75rem_minmax(0,1.25fr)_6rem_6rem_minmax(0,1.2fr)_6.5rem_5.5rem]";

/** 입금액과 계산서 합계를 나란히 — 같으면 초록 체크, 다르면 주황 */
function Money({ row, invTotal, className = "" }: { row: InvoiceCheckRow; invTotal: number; className?: string }) {
  if (row.invoices.length === 0) return <span className={`text-[var(--apple-secondary-label)] ${className}`}>-</span>;
  if (row.kind === "INVOICE") return <span className={`tabular-nums text-[var(--apple-label)] ${className}`}>{won(invTotal)}</span>;
  const same = invTotal === paidFor(row);
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${same ? "text-[var(--apple-green)]" : "text-[var(--apple-orange)]"} ${className}`}>
      {same && <Check aria-label="금액 같음" className="size-3.5 shrink-0" />}
      {won(invTotal)}
    </span>
  );
}

function ReviewRow({ row, onOpen, isAdmin }: { row: InvoiceCheckRow; onOpen: () => void; isAdmin: boolean }) {
  const st = STATUS_STYLE[row.status];
  const invTotal = row.invoices.reduce((a, i) => a + i.total, 0);
  // 나눠 낸 건은 함께 쓰는 입금요청까지 더한 합과 견준다(한 장 = 여러 건 합).
  const delta = invTotal - paidFor(row);
  const showDelta = row.kind === "REQUEST" && row.invoices.length > 0 && delta !== 0;
  const multi = row.invoices.length > 1;
  const nameCls = row.status === "REVIEW" ? "font-semibold text-[var(--apple-blue)]" : "text-[var(--apple-label)]";
  const shown = row.invoices.slice(0, 3);

  const planBadge = row.fromPlan && (
    <span className="ml-1.5 inline-flex h-4 items-center rounded-full bg-[var(--apple-tertiary-system-fill)] px-1.5 align-middle text-[10px] font-medium text-[var(--apple-secondary-label)]">계획</span>
  );
  // 초대받은 사람은 남의 비용 상세를 못 연다 — 글자로만 보이고 누르면 계산서 시트가 열린다.
  const titleLink = isAdmin && row.expenseId ? (
    <Link href={`/expenses/${row.expenseId}`} className="pointer-events-auto relative z-10 block max-w-full truncate text-[14px] font-medium text-[var(--apple-label)] hover:underline">
      {row.title}{planBadge}
    </Link>
  ) : (
    <p className="block max-w-full truncate text-[14px] font-medium text-[var(--apple-label)]">{row.title}{planBadge}</p>
  );
  const holder = (
    <p className="truncate text-[12px] text-[var(--apple-secondary-label)]">
      {[row.kind === "INVOICE" && "계산서만 도착", row.accountHolder && `받는 분 ${row.accountHolder}`, row.status === "MISSING" && row.personalHint && "개인 계좌일 수 있어요"].filter(Boolean).join(" · ") || row.submitterName || ""}
    </p>
  );

  return (
    <li className="relative px-3 py-2 transition-colors hover:bg-[var(--apple-tertiary-system-fill)]/60 sm:px-4">
      <button type="button" onClick={onOpen} aria-label={`${row.title} 계산서 보기`} className="absolute inset-0 z-0 cursor-pointer" />

      {/* 모바일·좁은 화면 */}
      <div className="pointer-events-none relative flex flex-col gap-0.5 lg:hidden">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">{titleLink}</div>
          <span className={`inline-flex shrink-0 items-center gap-1 text-[12px] font-medium ${st.text}`}>
            <span className={`size-1.5 rounded-full ${st.dot}`} />{st.label}
          </span>
        </div>
        <p className="flex flex-wrap items-center gap-x-2 text-[12px] tabular-nums text-[var(--apple-secondary-label)]">
          <span>{fmtMd(row.date)}</span>
          {row.amount > 0 && <span>요청 <span className="font-medium text-[var(--apple-label)]">{won(row.amount)}</span></span>}
          <PaymentBadge row={row} />
          {row.invoices.length > 0 && (
            <span>계산서{multi ? ` ${row.invoices.length}장` : ""} <Money row={row} invTotal={invTotal} className="font-medium" /></span>
          )}
          {showDelta && <span className="text-[var(--apple-orange)]">{signedWon(delta)}</span>}
          {row.sharedWith.length > 0 && <span>나눠 낸 {row.sharedWith.length + 1}건 합</span>}
        </p>
        {row.invoices.length > 0 ? (
          <p className="truncate text-[11px] tabular-nums text-[var(--apple-secondary-label)]">
            <span className={row.status === "REVIEW" ? nameCls : ""}>{row.invoices[0].counterparty ?? "상호 없음"}</span>
            {" · "}{row.invoices[0].issueDate.slice(0, 10).replace(/-/g, ".")}{" · "}<span className="font-mono">{row.invoices[0].documentNo ?? "승인번호 없음"}</span>
            {row.invoices.some((i) => i.correction) && <span className="text-[var(--apple-orange)]"> · 수정 발행</span>}
            {multi && ` 외 ${row.invoices.length - 1}장`}
          </p>
        ) : (
          row.accountHolder && <p className="truncate text-[11px] text-[var(--apple-secondary-label)]">받는 분 {row.accountHolder}</p>
        )}
      </div>

      {/* 넓은 화면 */}
      <div className={`pointer-events-none relative hidden items-center gap-x-3 lg:grid ${GRID}`}>
        <p className="text-[12px] tabular-nums text-[var(--apple-secondary-label)]">{fmtMd(row.date)}</p>
        <div className="min-w-0">{titleLink}{holder}</div>
        <div className="text-right tabular-nums">
          <p className="text-[13px] font-medium text-[var(--apple-label)]">{row.amount > 0 ? won(row.amount) : "-"}</p>
          {row.fullAmount != null && row.fullAmount !== row.amount && (
            <p className="text-[11px] text-[var(--apple-secondary-label)]">총 {won(row.fullAmount)} 중 선금</p>
          )}
          {row.sharedWith.length > 0 && (
            <p className="text-[11px] text-[var(--apple-secondary-label)]" title="이 계산서 한 장을 여러 입금요청이 나눠 냈어요">
              {row.sharedWith.length + 1}건 합 {won(paidFor(row))}
            </p>
          )}
        </div>
        <p className="text-right text-[13px] font-medium">
          <Money row={row} invTotal={invTotal} className="justify-end" />
        </p>
        <div className="min-w-0 text-[12px] tabular-nums">
          {row.invoices.length === 0 ? (
            <span className="text-[var(--apple-secondary-label)]">
              {row.status === "NOT_NEEDED" ? "계산서 없음" : row.status === "UNMAPPED" ? "대조 불가" : "붙은 계산서 없음"}
            </span>
          ) : (
            <>
              {multi && <p className="text-[11px] text-[var(--apple-secondary-label)]">{row.invoices.length}장 · 합계 {won(invTotal)}</p>}
              {shown.map((i) => (
                <p key={i.id} className="truncate text-[var(--apple-secondary-label)]" title={i.documentNo ?? undefined}>
                  <span className={nameCls}>{i.counterparty ?? "상호 없음"}</span>
                  {" · "}{i.issueDate.slice(0, 10).replace(/-/g, ".")}{" · "}<span className="font-mono text-[11px]">{i.documentNo ?? "승인번호 없음"}</span>
                  {i.correction && <span className="text-[var(--apple-orange)]"> · 수정 발행</span>}
                </p>
              ))}
              {row.invoices.length > shown.length && <p className="text-[11px] text-[var(--apple-secondary-label)]">외 {row.invoices.length - shown.length}장</p>}
            </>
          )}
        </div>
        <PaymentBadge row={row} />
        <div className="text-right">
          <span className={`inline-flex items-center gap-1 text-[12px] font-medium ${st.text}`}>
            <span className={`size-1.5 rounded-full ${st.dot}`} />{st.label}
          </span>
          {showDelta && <p className="text-[12px] tabular-nums text-[var(--apple-orange)]">{signedWon(delta)}</p>}
        </div>
      </div>
    </li>
  );
}

export function InvoiceCheckClient({ month, company, isAdmin, companies }: {
  month: string; company?: string; isAdmin: boolean; companies: Company[];
}) {
  const router = useRouter();
  const [view, setView] = useState<InvoiceCheckView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [tab, setTab] = useState<string>(company ?? "");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [picker, setPicker] = useState<InvoiceCheckRow | null>(null);
  const [viewersOpen, setViewersOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const reqSeq = useRef(0);

  useEffect(() => { setTab(company ?? ""); }, [company]);

  // 법인 탭마다 건수를 보여 주려고 볼 수 있는 법인 전체를 한 번에 읽고, 탭은 화면에서 나눈다.
  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const seq = ++reqSeq.current;
    if (!opts?.silent) { setLoading(true); setView(null); }
    setError(false);
    try {
      const res = await fetch(`/api/invoice-check?${new URLSearchParams({ month, v: "2" })}`, { cache: "no-store" });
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
  }, [month]);

  useEffect(() => { void load(); }, [load]);

  async function post(body: Record<string, unknown>, expenseId: string | null, okMsg: string) {
    if (!expenseId) return false;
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

  const multiCompany = companies.length > 1;
  const allRows = useMemo(() => view?.rows ?? [], [view]);
  const tabRows = useMemo(() => (tab ? allRows.filter((r) => r.companySlug === tab) : allRows), [allRows, tab]);

  const companyAttention = useMemo(() => {
    const m: Record<string, number> = {};
    for (const r of allRows) if (isAttention(r.status)) m[r.companySlug] = (m[r.companySlug] ?? 0) + 1;
    return m;
  }, [allRows]);

  const counts = useMemo(() => {
    const c = { MISSING: 0, DIFF: 0, REVIEW: 0, OK: 0, NOT_NEEDED: 0, UNMAPPED: 0, NO_REQUEST: 0, UNPAID: 0, all: 0 };
    for (const r of tabRows) {
      c.all++;
      if (isUnpaid(r)) c.UNPAID++;
      if (r.kind === "INVOICE") c.NO_REQUEST++;
      else if (r.status === "MATCHED" || r.status === "LINKED") c.OK++;
      else if (r.status !== "PENDING" && r.status !== "VOIDED") c[r.status]++;
    }
    return c;
  }, [tabRows]);

  const groups = useMemo(() => {
    const rows = tabRows
      .filter((r) => matchesFilter(r, filter))
      .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.date.localeCompare(b.date));
    const order = companies.map((c) => c.slug);
    const by = new Map<string, InvoiceCheckRow[]>();
    for (const r of rows) by.set(r.companySlug, [...(by.get(r.companySlug) ?? []), r]);
    return [...by.entries()]
      .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
      .map(([slug, list]) => ({ slug, label: companies.find((c) => c.slug === slug)?.label ?? list[0].companyName, rows: list }));
  }, [tabRows, filter, companies]);
  const rowCount = groups.reduce((a, g) => a + g.rows.length, 0);

  const detailRow = detailId ? allRows.find((r) => r.key === detailId) ?? null : null;

  const [y, m] = month.split("-").map(Number);
  const href = (mo: string, co: string) => {
    const p = new URLSearchParams({ month: mo });
    if (co) p.set("company", co);
    return `/invoice-check?${p}`;
  };
  function pickTab(slug: string) {
    setTab(slug);
    router.replace(href(month, slug), { scroll: false });
  }

  const chips: { key: Filter; label: string; count: number }[] = [
    { key: "attention", label: "확인할 건", count: counts.MISSING + counts.DIFF + counts.REVIEW },
    { key: "MISSING", label: "계산서 안 옴", count: counts.MISSING },
    { key: "DIFF", label: "금액 다름", count: counts.DIFF },
    { key: "REVIEW", label: "확인 필요", count: counts.REVIEW },
    { key: "UNPAID", label: "입금 기록 없음", count: counts.UNPAID },
    { key: "NO_REQUEST", label: "계산서만 있음", count: counts.NO_REQUEST },
    { key: "OK", label: "맞음", count: counts.OK },
    { key: "NOT_NEEDED", label: "계산서 없음", count: counts.NOT_NEEDED },
    { key: "UNMAPPED", label: "대조 불가", count: counts.UNMAPPED },
    { key: "all", label: "전체", count: counts.all },
  ];

  const tabs = [
    ...(multiCompany ? [{ slug: "", label: "전체", n: Object.values(companyAttention).reduce((a, b) => a + b, 0) }] : []),
    ...(multiCompany ? companies.map((c) => ({ slug: c.slug, label: c.label, n: companyAttention[c.slug] ?? 0 })) : []),
  ];
  const freshness = (view?.freshness ?? []).filter((f) => !tab || f.companySlug === tab);

  return (
    <div className="flex flex-col gap-3 sm:gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-[-0.02em] text-[var(--apple-label)] sm:text-2xl">계산서 대조</h1>
          <p className="mt-1 text-[13px] text-[var(--apple-secondary-label)]">
            {isAdmin
              ? "이 달 입금요청과 홈택스에 온 매입 세금계산서를 모두 보여 주고, 은행 출금 기록으로 입금 여부를 확인해요. 원천징수 건은 빼요."
              : "초대받은 법인의 매입 세금계산서와 입금 여부를 볼 수 있어요. 고치기는 관리자만 해요."}
          </p>
        </div>
        {isAdmin && (
          <button type="button" onClick={() => setViewersOpen(true)} className={`${pillGhost} shrink-0`}>볼 사람</button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <nav aria-label="월 이동" className="flex items-center gap-1">
          <Link href={href(shiftMonth(month, -1), tab)} prefetch={false} aria-label="이전 달"
            className="inline-flex size-10 items-center justify-center rounded-full text-[var(--apple-blue)] hover:bg-[var(--apple-tertiary-system-fill)] sm:size-9">
            <ChevronLeft aria-hidden="true" className="size-5" />
          </Link>
          <p className="min-w-[6.5rem] text-center text-base font-semibold tabular-nums text-[var(--apple-label)]">{y}년 {m}월</p>
          <Link href={href(shiftMonth(month, 1), tab)} prefetch={false} aria-label="다음 달"
            className="inline-flex size-10 items-center justify-center rounded-full text-[var(--apple-blue)] hover:bg-[var(--apple-tertiary-system-fill)] sm:size-9">
            <ChevronRight aria-hidden="true" className="size-5" />
          </Link>
        </nav>
        {tabs.length > 0 && (
          <div role="tablist" aria-label="법인" className="flex max-w-full gap-1 overflow-x-auto rounded-full bg-[var(--apple-tertiary-system-fill)] p-0.5">
            {tabs.map((t) => {
              const active = tab === t.slug;
              return (
                <button key={t.slug || "all"} type="button" role="tab" aria-selected={active} onClick={() => pickTab(t.slug)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-[13px] font-medium transition-colors ${
                    active ? "bg-[var(--apple-tertiary-system-background)] text-[var(--apple-label)] shadow-sm" : "text-[var(--apple-secondary-label)]"}`}>
                  {t.label}
                  {view && t.n > 0 && <span className="tabular-nums text-[var(--apple-red)]">{t.n}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {view && (
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-[var(--apple-secondary-label)]">
          <span>마지막 확인:</span>
          {freshness.map((f, i) => (
            <span key={f.entityCode} className="inline-flex items-center gap-1 tabular-nums">
              {i > 0 && <span aria-hidden="true">·</span>}
              <span>{companies.find((c) => c.slug === f.companySlug)?.label ?? f.entityCode} 계산서 {f.loadedAt ? kstShort(f.loadedAt) : "기록 없음"}, 은행 {f.bankAt ? kstShort(f.bankAt) : "기록 없음"}</span>
            </span>
          ))}
        </p>
      )}

      {view && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="상태 필터">
          {chips.map((c) => {
            const active = filter === c.key;
            return (
              <button key={c.key} type="button" onClick={() => setFilter(c.key)} aria-pressed={active}
                className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] transition-colors ${
                  active ? "bg-[var(--apple-blue)] text-white" : "glass-input text-[var(--apple-label)]"}`}>
                {c.label}
                <span className={`tabular-nums ${active ? "text-white/85" : "text-[var(--apple-secondary-label)]"}`}>{c.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {loading && !view && (
        <div className="flex flex-col gap-2" aria-busy="true" aria-label="불러오는 중">
          <div className="flex gap-2">
            {[0, 1, 2, 3].map((i) => <div key={i} className="h-7 w-20 animate-pulse rounded-full bg-[var(--apple-tertiary-system-fill)]" />)}
          </div>
          <div className="overflow-hidden rounded-2xl border border-[var(--apple-separator)]">
            {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-12 animate-pulse border-b border-[var(--apple-separator)] bg-[var(--apple-tertiary-system-fill)]/50 last:border-b-0" />)}
          </div>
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

      {view && rowCount === 0 && (
        <div className="rounded-2xl border border-[var(--apple-separator)] p-8 text-center text-sm text-[var(--apple-secondary-label)]">
          이 달에 확인할 건이 없어요
        </div>
      )}

      {view && rowCount > 0 && (
        <div className="overflow-hidden rounded-2xl border border-[var(--apple-separator)] bg-[var(--bg-content,transparent)]">
          <div className={`hidden gap-x-3 border-b border-[var(--apple-separator)] bg-[var(--apple-tertiary-system-fill)]/50 px-4 py-1.5 text-[11px] font-medium text-[var(--apple-secondary-label)] lg:grid ${GRID}`}>
            <span>날짜</span><span>입금요청</span><span className="text-right">요청 금액</span><span className="text-right">계산서 합계</span>
            <span>계산서 (상대방 · 작성일자 · 승인번호)</span><span>입금 여부</span><span className="text-right">상태</span>
          </div>
          {groups.map((g) => (
            <section key={g.slug} aria-label={g.label}>
              {!tab && multiCompany && (
                <h2 className="border-b border-[var(--apple-separator)] bg-[var(--apple-tertiary-system-fill)]/40 px-3 py-1 text-[12px] font-semibold text-[var(--apple-secondary-label)] sm:px-4">
                  {g.label} <span className="tabular-nums font-normal">{g.rows.length}</span>
                </h2>
              )}
              <ul className="divide-y divide-[var(--apple-separator)] [&:not(:last-child)]:border-b [&:not(:last-child)]:border-[var(--apple-separator)]">
                {g.rows.map((r) => <ReviewRow key={r.key} row={r} isAdmin={isAdmin} onOpen={() => setDetailId(r.key)} />)}
              </ul>
            </section>
          ))}
        </div>
      )}

      <InvoiceSheet
        row={picker ? null : detailRow}
        isAdmin={isAdmin}
        busy={!!busyId}
        onClose={() => setDetailId(null)}
        onApprove={async (r) => {
          const ok = await post({ action: "link", expenseId: r.expenseId, invoiceIds: r.invoices.map((i) => i.id) }, r.expenseId, "계산서를 연결했어요");
          if (ok) setDetailId(null);
        }}
        onPick={(r) => setPicker(r)}
        onNotNeeded={async (r, note) => {
          const ok = await post({ action: "notNeeded", expenseId: r.expenseId, note: note || undefined }, r.expenseId, "계산서 없음으로 표시했어요");
          if (ok) setDetailId(null);
          return ok;
        }}
        onClear={async (r) => {
          const ok = await post({ action: "clear", expenseId: r.expenseId }, r.expenseId, "자동 대조로 되돌렸어요");
          if (ok) setDetailId(null);
        }}
      />

      {isAdmin && (
        <InvoicePickerSheet
          row={picker}
          onClose={() => setPicker(null)}
          onLink={async (ids, note) => {
            if (!picker) return;
            const ok = await post({ action: "link", expenseId: picker.expenseId, invoiceIds: ids, note: note || undefined }, picker.expenseId, "계산서를 연결했어요");
            if (ok) { setPicker(null); setDetailId(null); }
          }}
        />
      )}
      {isAdmin && <ViewersSheet open={viewersOpen} onClose={() => setViewersOpen(false)} />}
    </div>
  );
}
