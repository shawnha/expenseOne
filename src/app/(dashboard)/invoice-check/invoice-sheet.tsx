"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { InvoiceCheckRow, InvoiceDetail } from "@/services/invoice-check.service";
import { CorrectionTrail, fmtBizNo, fmtDate, paidFor, PaymentBadge, paymentStyle, pillGhost, pillPrimary, signedWon, STATUS_STYLE, won } from "./invoice-parts";

type Loaded = { state: "loading" } | { state: "error"; message: string } | { state: "ok"; data: InvoiceDetail };

const B = "border-[var(--apple-blue)]/35";
const LABEL = "text-[var(--apple-secondary-label)]";

function Party({ title, p }: { title: string; p: InvoiceDetail["supplier"] }) {
  const rows: [string, string][] = [
    ["등록번호", p.bizNo ? fmtBizNo(p.bizNo) : "-"],
    ["상호", p.companyName ?? "-"],
    ["성명", p.ceoName ?? "-"],
    ["업태", p.businessType ?? "-"],
    ["종목", p.businessItem ?? "-"],
  ];
  return (
    <div className="min-w-0">
      <p className={`border-b ${B} bg-[var(--apple-blue)]/8 px-2 py-1 text-center text-[11px] font-semibold text-[var(--apple-blue)]`}>{title}</p>
      <dl className="flex flex-col text-[11px] sm:text-[12px]">
        {rows.map(([k, v]) => (
          <div key={k} className={`grid grid-cols-[2.9rem_minmax(0,1fr)] gap-1 border-b ${B} px-2 py-1 last:border-b-0`}>
            <dt className={LABEL}>{k}</dt>
            <dd className="break-words font-medium tabular-nums text-[var(--apple-label)]">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function InvoiceForm({ d }: { d: InvoiceDetail }) {
  const modified = !!d.modificationReason;
  const num = (n: number | null) => (n == null ? "-" : n.toLocaleString("ko-KR"));
  return (
    <div className={`overflow-hidden rounded-lg border ${B} bg-[var(--bg-content,transparent)] text-[var(--apple-label)]`}>
      <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b ${B} px-3 py-2.5`}>
        <p className="text-base font-bold tracking-[0.12em] text-[var(--apple-blue)] sm:text-lg">
          {modified ? "수정전자세금계산서" : "전자세금계산서"}
        </p>
        <div className="text-right text-[11px] tabular-nums">
          <p className={LABEL}>승인번호</p>
          <p className="break-all font-medium">{d.approvalNo ?? "-"}</p>
        </div>
      </div>
      {modified && (
        <p className={`border-b ${B} px-3 py-1 text-[11px] text-[var(--apple-orange)]`}>수정 사유: {d.modificationReason}</p>
      )}
      <div className={`grid grid-cols-2 border-b ${B} text-[11px] tabular-nums sm:text-[12px]`}>
        <p className={`border-r ${B} px-3 py-1.5`}><span className={LABEL}>작성일자 </span>{fmtDate(d.writeDate)}</p>
        <p className="px-3 py-1.5"><span className={LABEL}>발급일 </span>{d.issuedOn ? fmtDate(d.issuedOn) : "-"}</p>
      </div>
      <div className={`grid grid-cols-2 border-b ${B}`}>
        <div className={`border-r ${B}`}><Party title="공급자" p={d.supplier} /></div>
        <Party title="공급받는자" p={d.buyer} />
      </div>
      <div className={`grid grid-cols-3 border-b ${B} text-[11px] tabular-nums sm:text-[12px]`}>
        <p className={`border-r ${B} px-2 py-1.5`}><span className={`block ${LABEL}`}>작성일자</span>{fmtDate(d.writeDate)}</p>
        <p className={`border-r ${B} px-2 py-1.5`}><span className={`block ${LABEL}`}>공급가액</span>{won(d.supply)}</p>
        <p className="px-2 py-1.5"><span className={`block ${LABEL}`}>세액</span>{won(d.vat)}</p>
      </div>
      <div className={`overflow-x-auto border-b ${B}`}>
        <table className="w-full min-w-[34rem] border-collapse text-[11px] tabular-nums sm:text-[12px]">
          <thead>
            <tr className={`bg-[var(--apple-blue)]/8 text-[var(--apple-blue)] [&>th]:border-b [&>th]:border-[var(--apple-blue)]/35 [&>th]:px-2 [&>th]:py-1 [&>th]:font-semibold`}>
              <th className="text-left">월일</th><th className="text-left">품목</th><th className="text-left">규격</th>
              <th className="text-right">수량</th><th className="text-right">단가</th><th className="text-right">공급가액</th>
              <th className="text-right">세액</th><th className="text-left">비고</th>
            </tr>
          </thead>
          <tbody>
            {d.items.length === 0 ? (
              <tr>
                <td colSpan={8} className={`px-2 py-2 ${d.itemSummary ? "" : LABEL}`}>{d.itemSummary ?? "품목 정보 없음"}</td>
              </tr>
            ) : d.items.map((it, i) => (
              <tr key={i} className={`border-b ${B} last:border-b-0 [&>td]:px-2 [&>td]:py-1`}>
                <td className="whitespace-nowrap">{it.date ? it.date.slice(-5).replace("-", ".") : "-"}</td>
                <td className="break-words">{it.name ?? "-"}</td>
                <td>{it.spec ?? "-"}</td>
                <td className="text-right">{it.quantity ?? "-"}</td>
                <td className="text-right">{num(it.unitPrice)}</td>
                <td className="text-right">{num(it.supply)}</td>
                <td className="text-right">{num(it.vat)}</td>
                <td className="break-words">{it.note ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2.5">
        <div>
          <p className={`text-[11px] ${LABEL}`}>합계금액</p>
          <p className="text-base font-bold tabular-nums">{won(d.total)}</p>
        </div>
        <p className="rounded-full border border-[var(--apple-blue)]/35 px-2.5 py-0.5 text-[11px] text-[var(--apple-blue)]">
          이 금액을 {d.receiptOrCharge ?? "청구"}함
        </p>
      </div>
      {d.note && <p className={`border-t ${B} px-3 py-1.5 text-[11px] ${LABEL}`}>비고: {d.note}</p>}
    </div>
  );
}

export function InvoiceSheet({ row, isAdmin, busy, onClose, onApprove, onPick, onNotNeeded, onClear }: {
  row: InvoiceCheckRow | null;
  isAdmin: boolean;
  busy: boolean;
  onClose: () => void;
  onApprove: (row: InvoiceCheckRow) => void;
  onPick: (row: InvoiceCheckRow) => void;
  onNotNeeded: (row: InvoiceCheckRow, note: string) => Promise<boolean>;
  onClear: (row: InvoiceCheckRow) => void;
}) {
  const rowKey = row?.key;
  const [idx, setIdx] = useState(0);
  const [cache, setCache] = useState<Record<string, Loaded>>({});
  const [askNote, setAskNote] = useState(false);
  const [memo, setMemo] = useState("");

  useEffect(() => { setIdx(0); setAskNote(false); setMemo(""); }, [rowKey]);

  const inv = row?.invoices[Math.min(idx, Math.max(row.invoices.length - 1, 0))];
  const key = rowKey && inv ? `${rowKey}:${inv.id}` : null;
  const cur = key ? cache[key] : undefined;

  useEffect(() => {
    if (!key || !row || !inv || cache[key]?.state === "ok") return;
    const ctrl = new AbortController();
    setCache((c) => ({ ...c, [key]: { state: "loading" } }));
    fetch(`/api/invoice-check/invoice?${new URLSearchParams({ ...(row.expenseId ? { expenseId: row.expenseId } : {}), invoiceId: String(inv.id) })}`, { signal: ctrl.signal, cache: "no-store" })
      .then(async (res) => {
        const j = await res.json().catch(() => null);
        if (!res.ok) throw new Error(j?.error?.message ?? "계산서를 읽지 못했어요.");
        setCache((c) => ({ ...c, [key]: { state: "ok", data: j.data as InvoiceDetail } }));
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        setCache((c) => ({ ...c, [key]: { state: "error", message: e instanceof Error ? e.message : "계산서를 읽지 못했어요." } }));
      });
    return () => ctrl.abort();
    // cache 는 일부러 의존성에서 뺐다(자기 갱신 루프 방지)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const invTotal = row ? row.invoices.reduce((a, i) => a + i.total, 0) : 0;
  // 나눠 낸 건은 함께 쓰는 입금요청까지 더한 합과 견준다.
  const delta = row?.kind === "REQUEST" ? invTotal - paidFor(row) : 0;
  const st = row ? STATUS_STYLE[row.status] : null;
  const canPick = !!row && row.status !== "UNMAPPED";
  const canApprove = !!row && (row.status === "REVIEW" || row.status === "DIFF") && row.invoices.length > 0;
  const canNotNeeded = !!row && ["MISSING", "REVIEW", "DIFF", "MATCHED"].includes(row.status);
  const canClear = !!row && (row.status === "LINKED" || row.status === "NOT_NEEDED");

  return (
    <Sheet open={!!row} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="bottom" className="max-h-[92dvh] gap-0 p-0">
        {row && st && (
          <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
            <SheetHeader className="pr-12">
              <SheetTitle className="break-words">
                {isAdmin && row.expenseId ? <Link href={`/expenses/${row.expenseId}`} className="hover:underline">{row.title}</Link> : row.title}
              </SheetTitle>
              <SheetDescription className="break-words">
                {[fmtDate(row.date), row.accountHolder && `받는 분 ${row.accountHolder}`, row.companyName, row.submitterName].filter(Boolean).join(" · ")}
              </SheetDescription>
            </SheetHeader>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
              <div className="mb-3 grid grid-cols-[1fr_1fr_auto] items-center gap-2 rounded-xl bg-[var(--apple-tertiary-system-fill)] px-3 py-2 text-[13px] tabular-nums">
                <div>
                  <p className="text-[11px] text-[var(--apple-secondary-label)]">입금요청</p>
                  <p className="font-semibold text-[var(--apple-label)]">{row.amount > 0 ? won(row.amount) : "-"}</p>
                  {row.fullAmount != null && row.fullAmount !== row.amount && (
                    <p className="text-[11px] text-[var(--apple-secondary-label)]">총 {won(row.fullAmount)} 중 선금</p>
                  )}
                  {row.sharedWith.length > 0 && (
                    <p className="text-[11px] text-[var(--apple-secondary-label)]">{row.sharedWith.length + 1}건 합 {won(paidFor(row))}</p>
                  )}
                </div>
                <div>
                  <p className="text-[11px] text-[var(--apple-secondary-label)]">계산서 합계</p>
                  <p className={`font-semibold ${row.invoices.length === 0 ? "text-[var(--apple-secondary-label)]" : delta === 0 ? "text-[var(--apple-green)]" : "text-[var(--apple-orange)]"}`}>
                    {row.invoices.length === 0 ? "-" : won(invTotal)}
                  </p>
                </div>
                <div className="text-right">
                  <span className={`inline-flex items-center gap-1 text-[12px] font-medium ${st.text}`}>
                    <span className={`size-1.5 rounded-full ${st.dot}`} />{st.label}
                  </span>
                  {row.kind === "REQUEST" && row.invoices.length > 0 && (
                    <p className={`text-[12px] ${delta === 0 ? "text-[var(--apple-green)]" : "text-[var(--apple-orange)]"}`}>
                      {delta === 0 ? <Check aria-label="금액 같음" className="ml-auto size-3.5" /> : signedWon(delta)}
                    </p>
                  )}
                </div>
              </div>

              <p className="mb-2 flex flex-wrap items-baseline gap-x-2 text-[12px] text-[var(--apple-secondary-label)]">
                <PaymentBadge row={row} />
                {row.payment.state === "PARTIAL" && row.payment.paid > 0 && <span className="tabular-nums">{won(row.payment.paid)} 보냄</span>}
                <span>{paymentStyle(row).hint}</span>
              </p>
              {row.vatGap && <p className="mb-2 text-[12px] text-[var(--apple-orange)]">입금액이 공급가액과 같아요 — 부가세만큼 차이</p>}
              {row.status === "LINKED" && (
                <p className="mb-2 text-[12px] text-[var(--apple-secondary-label)]">직접 연결{row.decidedByName ? ` · ${row.decidedByName}` : ""}{row.note ? ` · ${row.note}` : ""}</p>
              )}
              {row.status === "NOT_NEEDED" && (
                <p className="mb-2 text-[12px] text-[var(--apple-secondary-label)]">{row.note ? `메모: ${row.note}` : "메모 없음"}{row.decidedByName ? ` · ${row.decidedByName}` : ""}</p>
              )}
              {row.status === "MISSING" && row.personalHint && (
                <p className="mb-2 text-[12px] text-[var(--apple-secondary-label)]">개인 계좌 — 계산서가 없는 건일 수 있어요</p>
              )}
              {row.sharedWith.length > 0 && (
                <p className="mb-2 text-[12px] text-[var(--apple-secondary-label)]">
                  이 계산서 한 장을 함께 쓰는 입금요청: {row.sharedWith.map((s) => `${s.title} ${won(s.amount)}`).join(", ")}
                </p>
              )}

              {row.invoices.length > 1 && (
                <div role="tablist" aria-label="계산서 선택" className="mb-2 flex flex-wrap gap-1.5">
                  {row.invoices.map((i, n) => (
                    <button key={i.id} type="button" role="tab" aria-selected={n === idx} onClick={() => setIdx(n)}
                      className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12px] tabular-nums transition-colors ${
                        n === idx ? "bg-[var(--apple-blue)] text-white" : "glass-input text-[var(--apple-label)]"}`}>
                      {n + 1}/{row.invoices.length} · {won(i.total)}
                    </button>
                  ))}
                </div>
              )}

              {inv && <CorrectionTrail inv={inv} />}
              {row.status === "VOIDED" && (
                <p className="mb-2 text-[12px] text-[var(--apple-secondary-label)]">원본 계산서가 취소(마이너스) 계산서로 지워졌고, 다시 발행된 계산서는 아직 없어요. 두 장을 눌러 볼 수 있어요.</p>
              )}
              {row.invoices.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[var(--apple-separator)] p-6 text-center text-sm text-[var(--apple-secondary-label)]">
                  {row.status === "NOT_NEEDED" ? "계산서가 필요 없는 건으로 표시돼 있어요" : "붙은 계산서가 없어요"}
                </p>
              ) : !cur || cur.state === "loading" ? (
                <div className="flex flex-col gap-2" aria-busy="true" aria-label="불러오는 중">
                  <div className="h-12 animate-pulse rounded-lg bg-[var(--apple-tertiary-system-fill)]" />
                  <div className="h-40 animate-pulse rounded-lg bg-[var(--apple-tertiary-system-fill)]" />
                </div>
              ) : cur.state === "error" ? (
                <p role="alert" className="rounded-xl border border-[var(--apple-red)]/30 p-4 text-sm text-[var(--apple-label)]">{cur.message}</p>
              ) : (
                <InvoiceForm d={cur.data} />
              )}
            </div>

            {isAdmin && row.expenseId && (
              <div className="border-t border-[var(--apple-separator)] p-4">
                {askNote ? (
                  <form className="flex flex-wrap items-center gap-2"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const ok = await onNotNeeded(row, memo.trim());
                      if (ok) { setAskNote(false); setMemo(""); }
                    }}>
                    <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={200} placeholder="메모 (예: 개인, 보험료)"
                      aria-label="계산서 없음 메모" className="glass-input h-9 min-w-0 flex-1 rounded-full px-3.5 text-base outline-none sm:text-sm" />
                    <button type="submit" disabled={busy} className={pillPrimary}>확인</button>
                    <button type="button" onClick={() => { setAskNote(false); setMemo(""); }} className={pillGhost}>취소</button>
                  </form>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {canApprove && <button type="button" disabled={busy} className={pillPrimary} onClick={() => onApprove(row)}>이 계산서가 맞아요</button>}
                    {canPick && <button type="button" disabled={busy} className={pillGhost} onClick={() => onPick(row)}>계산서 고르기</button>}
                    {canNotNeeded && <button type="button" disabled={busy} className={pillGhost} onClick={() => setAskNote(true)}>계산서 없음</button>}
                    {canClear && <button type="button" disabled={busy} className={pillGhost} onClick={() => onClear(row)}>되돌리기</button>}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
