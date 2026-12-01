import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getCachedCurrentUser } from "@/lib/supabase/cached";
import { currentSettlementMonth } from "@/lib/validations/brand-settlement";
import { InvoiceCheckClient } from "./invoice-check-client";

// 입금요청 ↔ 매입 세금계산서 대조 (관리자 전용). 데이터는 클라이언트가 API 로 읽는다.

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function lastMonthKst() {
  const [y, m] = currentSettlementMonth().split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function Content({ searchParams }: PageProps) {
  const user = await getCachedCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "ADMIN") redirect("/");

  const sp = await searchParams;
  const monthParam = typeof sp.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : null;
  const company = typeof sp.company === "string" && sp.company ? sp.company : undefined;

  return <InvoiceCheckClient month={monthParam ?? lastMonthKst()} company={company} />;
}

export default function InvoiceCheckPage(props: PageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex animate-pulse flex-col gap-4">
          <div className="h-6 w-40 rounded-lg bg-[var(--apple-tertiary-system-fill)]" />
          <div className="h-16 rounded-2xl bg-[var(--apple-tertiary-system-fill)]" />
          <div className="h-64 rounded-2xl bg-[var(--apple-tertiary-system-fill)]" />
        </div>
      }
    >
      <Content {...props} />
    </Suspense>
  );
}
