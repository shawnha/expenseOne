import { categoryKey } from "./category-slack";
import { CATEGORY_OPTIONS } from "./validations/expense-form";

export function sharedMatches(names: string[], query: string) {
  const seen = new Set(CATEGORY_OPTIONS.map(option => categoryKey(option.value)));
  const search = query.normalize("NFC").trim().toLowerCase();
  return names.filter(name => {
    const key = categoryKey(name);
    if (!key || seen.has(key) || !key.includes(search)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => Number(categoryKey(b) === search) - Number(categoryKey(a) === search)
    || a.localeCompare(b, "ko"));
}
