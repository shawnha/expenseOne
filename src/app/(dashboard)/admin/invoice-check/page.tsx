import { redirect } from "next/navigation";

// 옛 주소 — 초대받은 사람도 보도록 /invoice-check 로 옮겼다(2026-12-02).
export default async function OldInvoiceCheckPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const qs = new URLSearchParams();
  for (const k of ["month", "company"]) if (typeof sp[k] === "string") qs.set(k, sp[k] as string);
  redirect(`/invoice-check${qs.size ? `?${qs}` : ""}`);
}
