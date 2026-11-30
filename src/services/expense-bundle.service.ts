/**
 * 비용 묶음(0040) 읽기. 건수·합계는 저장하지 않고 여기서 센다(취소 건 제외).
 * 볼 수 있는지(내 비용·법인·관리자)는 부르는 쪽 목록 쿼리가 거른다 — 여기서는 이름·숫자만 준다.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { expenses } from "@/lib/db/schema";
import { expenseBundleItems, expenseBundles } from "@/lib/db/schema-expense-bundle";

export interface BundleSummary {
  id: string;
  title: string;
  count: number;
  total: number;
  createdById: string;
}

export async function getBundleSummary(bundleId: string): Promise<BundleSummary | null> {
  const [row] = await db
    .select({
      id: expenseBundles.id,
      title: expenseBundles.title,
      createdById: expenseBundles.createdById,
      count: sql<number>`count(${expenses.id}) FILTER (WHERE ${expenses.status} <> 'CANCELLED')::int`,
      total: sql<number>`coalesce(sum(${expenses.amount}) FILTER (WHERE ${expenses.status} <> 'CANCELLED'), 0)::bigint`,
    })
    .from(expenseBundles)
    .leftJoin(expenseBundleItems, eq(expenseBundleItems.bundleId, expenseBundles.id))
    .leftJoin(expenses, eq(expenses.id, expenseBundleItems.expenseId))
    .where(eq(expenseBundles.id, bundleId))
    .groupBy(expenseBundles.id);
  return row ? { ...row, count: Number(row.count), total: Number(row.total) } : null;
}

/** 이 비용이 든 묶음(없으면 null). 상세 화면의 「묶음 n건」 칩용. */
export async function getBundleForExpense(expenseId: string): Promise<BundleSummary | null> {
  const [link] = await db
    .select({ bundleId: expenseBundleItems.bundleId })
    .from(expenseBundleItems)
    .innerJoin(expenses, and(eq(expenses.id, expenseBundleItems.expenseId)))
    .where(eq(expenseBundleItems.expenseId, expenseId))
    .limit(1);
  return link ? getBundleSummary(link.bundleId) : null;
}
