import { and, eq, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { expenses } from "@/lib/db/schema";
import { remainingPaymentDates } from "@/lib/db/remaining-payment-dates";

export function recordRemainingPaymentAction(expenseId: string, action: "request" | "approve") {
  const isRequest = action === "request";
  return db.transaction(async (tx) => {
    const occurredAt = new Date();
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
      ))
      .returning();
    if (!updated) return null;

    const dates = isRequest ? { requestedAt: occurredAt, approvedAt: null } : { approvedAt: occurredAt };
    await tx.insert(remainingPaymentDates).values({ expenseId, ...dates })
      .onConflictDoUpdate({ target: remainingPaymentDates.expenseId, set: dates });
    return updated;
  });
}

/**
 * 관리자가 잔금을 「이미 나감」으로 닫는다 — 작성자의 후지급 요청을 기다리지 않는다(2026-12-11 오너 지시).
 * 잔금을 다른 입금요청으로 따로 냈거나, 은행 기록으로 나간 게 보이는 경우. 요청·승인 플래그를 한 번에 켜고
 * 날짜 표에 남긴다(요청 시각이 이미 있으면 그대로). 알림·Slack 은 보내지 않는다 — 돈을 보내라는 신호가 아니다.
 */
export function closeRemainingPayment(expenseId: string) {
  return db.transaction(async (tx) => {
    const occurredAt = new Date();
    // 이미 작성자가 요청한 건이면 그 요청 시각을 남긴다. 요청 전이면(번복 뒤 남은 옛 시각 포함) 지금으로 덮는다.
    const [prev] = await tx.select({ requested: expenses.remainingPaymentRequested })
      .from(expenses).where(eq(expenses.id, expenseId)).for("update");
    if (!prev) return null;
    const [updated] = await tx.update(expenses)
      .set({ remainingPaymentRequested: true, remainingPaymentApproved: true, updatedAt: occurredAt })
      .where(and(
        eq(expenses.id, expenseId),
        eq(expenses.type, "DEPOSIT_REQUEST"),
        eq(expenses.status, "APPROVED"),
        eq(expenses.isPrePaid, true),
        lt(expenses.prePaidPercentage, 100),
        eq(expenses.remainingPaymentApproved, false),
      ))
      .returning();
    if (!updated) return null;
    const dates = prev.requested ? { approvedAt: occurredAt } : { requestedAt: occurredAt, approvedAt: occurredAt };
    await tx.insert(remainingPaymentDates).values({ expenseId, requestedAt: occurredAt, approvedAt: occurredAt })
      .onConflictDoUpdate({ target: remainingPaymentDates.expenseId, set: dates });
    return updated;
  });
}
