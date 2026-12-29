import { eq, inArray } from "drizzle-orm";
import { text, uuid } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import { expenseSchema } from "@/lib/db/schema";
import { allowCategorySlack, categoryKey, isMovingCategory } from "@/lib/category-slack";

const mutes = expenseSchema.table("category_slack_mutes", {
  key: text("category_key").primaryKey(),
  mutedBy: uuid("muted_by").notNull(),
});

export async function mutedCategoryKeys() {
  const rows = await db.select({ key: mutes.key }).from(mutes);
  return rows.map(row => row.key);
}

export async function setCategorySlack(category: string, enabled: boolean, adminId: string) {
  const key = categoryKey(category);
  if (!key || isMovingCategory(key)) throw new Error("변경할 수 없는 카테고리입니다.");
  if (enabled) {
    await db.delete(mutes).where(eq(mutes.key, key));
  } else {
    await db.insert(mutes).values({ key, mutedBy: adminId }).onConflictDoNothing();
  }
}

export function canPostCategorySlack(categories: string[]) {
  return allowCategorySlack(categories, async keys => {
    const rows = await db.select({ key: mutes.key }).from(mutes).where(inArray(mutes.key, keys)).limit(1);
    return rows.length > 0;
  });
}
