export function companyPlansLink(
  companies: readonly { id: string; slug: string }[],
  company?: string | string[],
  search?: string | string[],
) {
  const selected = companies.find(c => c.slug === company || c.id === company)
    ?? (companies.length === 1 ? companies[0] : undefined);
  const query = new URLSearchParams();
  if (selected) query.set("companyId", selected.id);
  if (typeof search === "string" && search.trim()) query.set("search", search.trim().slice(0, 200));
  return query.size ? `/plans?${query}` : "/plans";
}
