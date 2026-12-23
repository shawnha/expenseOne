import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";

export function hasExpenseCompanyGrant(userId: SQL, companyId: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM expenseone.brand_settlement_viewers v
    WHERE v.user_id = ${userId} AND v.company_id = ${companyId}
  )`;
}

export const visibleExpenseCompanies = (userId: string) => sql`
  SELECT c.id, c.name, c.slug, c.sort_order
    FROM expenseone.companies c
    JOIN expenseone.users u ON u.id = ${userId}::uuid AND u.is_active = true
   WHERE u.role = 'ADMIN' OR (c.is_active = true AND ${hasExpenseCompanyGrant(sql`u.id`, sql`c.id`)})`;

export function canActForExpenseCompany(userId: string, companyId: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM expenseone.users u
    WHERE u.id = ${userId}::uuid AND u.is_active = true
      AND (u.role = 'ADMIN' OR EXISTS (
        SELECT 1 FROM expenseone.companies c
        WHERE c.id = ${companyId} AND c.is_active = true
          AND ${hasExpenseCompanyGrant(sql`u.id`, sql`c.id`)}
      ))
  )`;
}

export async function hasExpenseDelegationAccess(userId: string, companyId: string) {
  const rows = await db.execute<{ allowed: boolean }>(sql`
    SELECT ${canActForExpenseCompany(userId, sql`${companyId}::uuid`)} AS allowed
  `);
  return rows[0]?.allowed === true;
}
