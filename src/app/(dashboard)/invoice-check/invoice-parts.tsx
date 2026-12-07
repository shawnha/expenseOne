import type { InvoiceRef, PaymentInfo } from "@/services/invoice-check.service";
import type { CheckStatus } from "@/lib/invoice-check/match";

export const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
export const fmtDate = (d: string) => d.slice(0, 10).replace(/-/g, ".");
/** 입금일처럼 올해 안이면 월.일만 */
export const fmtMd = (d: string) => d.slice(5, 10).replace(/-/g, ".");
export const signedWon = (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : ""}${won(Math.abs(n))}`;

export function fmtBizNo(v: string | null) {
  const d = (v ?? "").replace(/\D/g, "");
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : v || "사업자번호 없음";
}

/** 승인번호는 길어서 앞 8자 … 뒤 6자만 보여 준다(전체는 title 로). */
export function shortNo(no: string | null) {
  if (!no) return "승인번호 없음";
  return no.length > 16 ? `${no.slice(0, 8)}…${no.slice(-6)}` : no;
}

export const STATUS_STYLE: Record<CheckStatus, { label: string; text: string; dot: string }> = {
  MATCHED: { label: "맞음", text: "text-[var(--apple-green)]", dot: "bg-[var(--apple-green)]" },
  LINKED: { label: "직접 연결", text: "text-[var(--apple-green)]", dot: "bg-[var(--apple-green)]" },
  REVIEW: { label: "확인 필요", text: "text-[var(--apple-blue)]", dot: "bg-[var(--apple-blue)]" },
  DIFF: { label: "금액 다름", text: "text-[var(--apple-orange)]", dot: "bg-[var(--apple-orange)]" },
  MISSING: { label: "아직 없음", text: "text-[var(--apple-red)]", dot: "bg-[var(--apple-red)]" },
  NOT_NEEDED: { label: "계산서 없음", text: "text-[var(--apple-secondary-label)]", dot: "bg-[var(--apple-secondary-label)]" },
  PENDING: { label: "승인 대기", text: "text-[var(--apple-blue)]", dot: "bg-[var(--apple-blue)]" },
  NO_REQUEST: { label: "입금요청 없음", text: "text-[var(--apple-secondary-label)]", dot: "bg-[var(--apple-secondary-label)]" },
  UNMAPPED: { label: "대조 불가", text: "text-[var(--apple-secondary-label)]", dot: "bg-[var(--apple-secondary-label)]" },
};

export const pill = "inline-flex h-8 items-center justify-center rounded-full px-3 text-[13px] font-medium transition-colors disabled:opacity-50";
export const pillGhost = `${pill} border border-[var(--apple-separator)] text-[var(--apple-label)] hover:bg-[var(--apple-tertiary-system-fill)]`;
export const pillPrimary = `${pill} bg-[var(--apple-blue)] text-white hover:opacity-90`;

/** 「발행일 · 상호 · 사업자번호 · 합계」 한 줄씩 */
export function InvoiceLines({ invoices }: { invoices: InvoiceRef[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {invoices.map((i) => (
        <li key={i.id} className="break-words text-[12px] tabular-nums text-[var(--apple-label)]">
          {fmtDate(i.issueDate)} · {i.counterparty ?? "상호 없음"} · {fmtBizNo(i.bizNo)} · {won(i.total)}
        </li>
      ))}
    </ul>
  );
}

/** 이 계산서(들)에 견줄 입금액 — 나눠 낸 건이면 함께 쓰는 입금요청까지 더한다. */
export function paidFor(row: { amount: number; sharedWith: { amount: number }[] }) {
  return row.amount + row.sharedWith.reduce((a, s) => a + s.amount, 0);
}

export const PAYMENT_STYLE: Record<PaymentInfo["state"], { label: string; text: string; hint: string }> = {
  PAID: { label: "입금됨", text: "text-[var(--apple-green)]", hint: "은행 출금 기록에서 확인했어요" },
  PARTIAL: { label: "일부 입금", text: "text-[var(--apple-orange)]", hint: "아직 덜 보낸 금액이 있어요" },
  LIKELY: { label: "입금 확인 필요", text: "text-[var(--apple-blue)]", hint: "금액이 같은 출금은 있는데 받는 사람 이름이 달라요" },
  UNPAID: { label: "입금 기록 없음", text: "text-[var(--apple-red)]", hint: "은행 출금 기록에서 찾지 못했어요. 카드 결제나 자동이체·상계는 안 보일 수 있어요" },
  WAIT_BANK: { label: "은행 확인 전", text: "text-[var(--apple-secondary-label)]", hint: "마지막 은행 확인 뒤에 승인됐어요. 다음 확인 때 나와요" },
};

/** 입금 여부. 부분 선지급에서 선금만 나간 건은 「선금 입금됨」. */
export function paymentLabel(row: { payment: PaymentInfo; fullAmount: number | null }) {
  if (row.payment.state === "PAID" && row.fullAmount != null) return "선금 입금됨";
  return PAYMENT_STYLE[row.payment.state].label;
}

export function PaymentBadge({ row, className = "" }: { row: { payment: PaymentInfo; fullAmount: number | null }; className?: string }) {
  const p = PAYMENT_STYLE[row.payment.state];
  return (
    <span title={p.hint} className={`inline-flex flex-wrap items-baseline gap-x-1 text-[12px] font-medium ${p.text} ${className}`}>
      {paymentLabel(row)}
      {row.payment.date && <span className="font-normal tabular-nums">{fmtMd(row.payment.date)}</span>}
    </span>
  );
}
