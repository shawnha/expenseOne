import { redirect } from "next/navigation";
import { getCachedCurrentUser } from "@/lib/supabase/cached";
import { adminCategories } from "@/services/category-slack.service";
import { CategoryManager } from "./category-manager";

export default async function CategoriesPage() {
  const user = await getCachedCurrentUser();
  if (user?.role !== "ADMIN") redirect("/");
  return <CategoryManager initial={await adminCategories()} />;
}
