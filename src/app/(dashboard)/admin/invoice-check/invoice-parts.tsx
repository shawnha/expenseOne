import type { InvoiceRef } from "@/services/invoice-check.service";

export const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
export const fmtDate = (d: string) => d.slice(0, 10).replace(/-/g, ".");

export function fmtBizNo(v: string | null) {
  const d = (v ?? "").replace(/\D/g, "");
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : v || "사업자번호 없음";
}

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
