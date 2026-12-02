import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getCachedCurrentUser } from "@/lib/supabase/cached";
import { currentSettlementMonth } from "@/lib/validations/brand-settlement";
import { getInvoiceCheckAccess } from "@/services/invoice-check.service";
import { InvoiceCheckClient } from "./invoice-check-client";

// 입금요청 ↔ 매입 세금계산서 대조. 관리자는 4개 법인 모두 보고 고친다.
// 관리자가 초대한 사람(0042)은 고른 법인만 읽는다. 데이터는 클라이언트가 /api/invoice-check 로 읽는다.

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function lastMonthKst() {
  const [y, m] = currentSettlementMonth().split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const COMPANY_LABEL: Record<string, string> = { korea: "코리아", retail: "리테일", partners: "파트너스", wholesale: "홀세일" };

async function Content({ searchParams }: PageProps) {
  const user = await getCachedCurrentUser();
  if (!user) redirect("/login");
  const access = await getInvoiceCheckAccess({ id: user.id, role: user.role });
  if (access.companySlugs.length === 0) redirect("/");

  const sp = await searchParams;
  const monthParam = typeof sp.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : null;
  const companyParam = typeof sp.company === "string" ? sp.company : "";
  // 초대받은 사람이 법인 하나만 보면 그 법인으로 바로 연다.
  const company = access.companySlugs.includes(companyParam)
    ? companyParam
    : !access.isAdmin && access.companySlugs.length === 1 ? access.companySlugs[0] : undefined;

  return (
    <InvoiceCheckClient
      month={monthParam ?? lastMonthKst()}
      company={company}
      isAdmin={access.isAdmin}
      companies={access.companySlugs.map((slug) => ({ slug, label: COMPANY_LABEL[slug] ?? slug }))}
    />
  );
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
