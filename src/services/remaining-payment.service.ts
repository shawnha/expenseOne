import { and, eq, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { expenses } from "@/lib/db/schema";
import { remainingPaymentDates } from "@/lib/db/remaining-payment-dates";
import { canActForExpenseCompany } from "@/lib/db/expense-company-access";
import { expenseDelegationActions } from "@/lib/db/expense-delegation-actions";

export function recordRemainingPaymentAction(expenseId: string, action: "request" | "approve", requester?: { id: string; name: string; expectedCompanyId?: string }) {
  const isRequest = action === "request";
  return db.transaction(async (tx) => {
    const occurredAt = new Date();
    if (isRequest && !requester) throw new Error("Requester is required");
    const change = isRequest ? { remainingPaymentRequested: true } : { remainingPaymentApproved: true };
    const [updated] = await tx.update(expenses)
      .set({ ...change, updatedAt: occurredAt })
      .where(and(
        eq(expenses.id, expenseId),
        eq(expenses.type, "DEPOSIT_REQUEST"),
        eq(expenses.status, "APPROVED"),
        eq(expenses.isPrePaid, true),
        eq(expenses.remainingPaymentRequested, !isRequest),
        eq(expenses.remainingPaymentApproved, false),
        isRequest ? lt(expenses.prePaidPercentage, 100) : undefined,
        isRequest && requester?.expectedCompanyId ? eq(expenses.companyId, requester.expectedCompanyId) : undefined,
        isRequest && requester ? or(
          eq(expenses.submittedById, requester.id),
          canActForExpenseCompany(requester.id, sql`${expenses.companyId}`),
        ) : undefined,
      ))
      .returning();
    if (!updated) return null;

    const dates = isRequest ? { requestedAt: occurredAt, approvedAt: null } : { approvedAt: occurredAt };
    await tx.insert(remainingPaymentDates).values({ expenseId, ...dates })
      .onConflictDoUpdate({ target: remainingPaymentDates.expenseId, set: dates });
    if (isRequest && requester && updated.submittedById !== requester.id) {
      await tx.insert(expenseDelegationActions).values({
        expenseId, companyId: updated.companyId,
        actorId: requester.id, actorName: requester.name,
        action: "REQUEST_REMAINING",
      });
    }
    return updated;
  });
}
