import { redirect } from "next/navigation";
import { getCachedCurrentUser } from "@/lib/supabase/cached";
import { getMyCustomCategories } from "@/services/category.service";
import { getActiveCompanies } from "@/services/company.service";
import { UtilityBillForm } from "./utility-bill-form";

export const dynamic = "force-dynamic";

export default async function UtilityBillsPage() {
  const user = await getCachedCurrentUser();
  if (!user) redirect("/login");
  const [companies, categories] = await Promise.all([getActiveCompanies(), getMyCustomCategories(user.id)]);
  return <UtilityBillForm
    companies={companies.map(({ id, name, slug, currency }) => ({ id, name, slug, currency: currency ?? "KRW" }))}
    categories={categories}
    userCompanyId={user.companyId}
  />;
}
