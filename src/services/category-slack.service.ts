import { and, eq, inArray, sql } from "drizzle-orm";
import { boolean, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import { expenseSchema, expenses } from "@/lib/db/schema";
import { allowCategorySlack, categoryKey } from "@/lib/category-slack";
import { CATEGORY_OPTIONS } from "@/lib/validations/expense-form";

const settings = expenseSchema.table("category_settings", {
  key: text("category_key").primaryKey(),
  name: text("name").notNull(),
  enabled: boolean("slack_enabled").notNull(),
  shared: boolean("shared").notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
});

export async function mutedCategoryKeys(sharedOnly = false) {
  const rows = await db.select({ key: settings.key }).from(settings)
    .where(and(eq(settings.enabled, false), sharedOnly ? eq(settings.shared, true) : undefined));
  return rows.map(row => row.key);
}

export async function sharedNames() {
  const rows = await db.select({ name: settings.name }).from(settings).where(eq(settings.shared, true));
  return rows.map(row => row.name);
}

export async function adminCategories() {
  const [used, configured] = await Promise.all([
    db.selectDistinct({ name: expenses.category }).from(expenses),
    db.select({ name: settings.name, enabled: settings.enabled, shared: settings.shared }).from(settings),
  ]);
  const categories = new Map<string, { name: string; enabled: boolean; shared: boolean }>();
  for (const { name } of used) {
    if (name.trim()) categories.set(categoryKey(name), { name: name.trim(), enabled: true, shared: false });
  }
  for (const row of configured) categories.set(categoryKey(row.name), row);
  for (const option of CATEGORY_OPTIONS) {
    const key = categoryKey(option.value);
    categories.set(key, { name: option.label, enabled: categories.get(key)?.enabled ?? true, shared: true });
  }
  return [...categories.values()].sort((a,b) => Number(a.enabled) - Number(b.enabled) || a.name.localeCompare(b.name, "ko"));
}

export async function setCategorySlack(category: string, enabled: boolean | undefined, adminId: string, shared?: boolean) {
  const key = categoryKey(category);
  if (!key) throw new Error("카테고리를 입력하세요.");
  const values = { updatedBy: adminId, updatedAt: sql`now()` };
  const [saved] = await db.insert(settings).values({ key, name: category.trim(), ...values, enabled: enabled ?? true, shared: shared ?? false })
    .onConflictDoUpdate({ target: settings.key, set: { ...values, enabled, shared } })
    .returning({ enabled: settings.enabled, shared: settings.shared });
  return saved;
}

export function canPostCategorySlack(categories: string[]) {
  return allowCategorySlack(categories, async keys => {
    const rows = await db.select({ key: settings.key }).from(settings)
      .where(and(inArray(settings.key, keys), eq(settings.enabled, false))).limit(1);
    return rows.length > 0;
  });
}
