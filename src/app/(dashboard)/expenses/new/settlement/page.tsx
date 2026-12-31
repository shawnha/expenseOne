import { getActiveCompanies } from "@/services/company.service";
import { getCachedCurrentUser } from "@/lib/supabase/cached";
import { getMyCustomCategories } from "@/services/category.service";
import SettlementBatchForm from "./settlement-batch-form";

export const dynamic = "force-dynamic";

export default async function SettlementBatchPage() {
  const authUser = await getCachedCurrentUser();
  const [companies, myCategories] = await Promise.all([
    getActiveCompanies(),
    authUser ? getMyCustomCategories(authUser.id) : Promise.resolve<string[]>([]),
  ]);
  const serialized = companies.map((c) => ({
    id: c.id,
    name: c.name,
    slug: c.slug,
    currency: c.currency ?? "KRW",
  }));
  return <SettlementBatchForm isAdmin={authUser?.role === "ADMIN"} initialCompanies={serialized} myCategories={myCategories} />;
}
