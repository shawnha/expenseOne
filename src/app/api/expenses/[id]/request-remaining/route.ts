import { NextRequest, NextResponse } from "next/server";
import { prePaidSplit } from "@/lib/utils/pre-paid";
import { recordRemainingPaymentAction } from "@/services/remaining-payment.service";
import { getPrePaidFixedAmount } from "@/services/expense.service";
import { revalidatePath } from "next/cache";
import { requireAuth, errorResponse, handleError, validateOrigin, validateUUID } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { expenses, users } from "@/lib/db/schema";
import { hasExpenseDelegationAccess } from "@/lib/db/expense-company-access";
import { canRequestRemainingFor } from "@/lib/expense-edit-access";
import { eq, and } from "drizzle-orm";
import { createNotification } from "@/services/notification.service";
import { notifySlackRemainingPaymentRequest } from "@/services/slack.service";
import { sendPushToAdmins } from "@/services/push.service";

type RouteContext = { params: Promise<{ id: string }> };

// ---------------------------------------------------------------------------
// POST /api/expenses/[id]/request-remaining -- request remaining payment
// ---------------------------------------------------------------------------
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const csrfError = validateOrigin(request);
    if (csrfError) return csrfError;

    const user = await requireAuth();
    const id = validateUUID((await context.params).id);

    // Fetch the expense
    const [expense] = await db
      .select()
      .from(expenses)
      .where(eq(expenses.id, id));

    if (!expense) {
      return errorResponse("NOT_FOUND", "비용을 찾을 수 없습니다.");
    }

    // Only the submitter can request remaining payment
    const canDelegate = expense.submittedById !== user.id &&
      await hasExpenseDelegationAccess(user.id, expense.companyId);
    if (!canRequestRemainingFor(expense, { ...user, canDelegate })) {
      return errorResponse("FORBIDDEN", "본인 또는 담당 법인의 비용만 후지급 요청할 수 있습니다.");
    }

    // 후지급은 입금요청에만 있는 흐름이다. 법카 건은 제출 즉시 APPROVED라, 선지급
    // 플래그만 붙이면 관리자 승인 없이 후지급 요청을 만들 수 있었다.
    if (expense.type !== "DEPOSIT_REQUEST") {
      return errorResponse("VALIDATION_ERROR", "입금요청만 후지급 요청할 수 있습니다.");
    }

    // Must be APPROVED
    if (expense.status !== "APPROVED") {
      return errorResponse("VALIDATION_ERROR", "승인된 비용만 후지급 요청할 수 있습니다.");
    }

    // Must be a prepaid expense with partial percentage
    if (!expense.isPrePaid) {
      return errorResponse("VALIDATION_ERROR", "선지급 비용만 후지급 요청할 수 있습니다.");
    }

    if (expense.prePaidPercentage == null || expense.prePaidPercentage >= 100) {
      return errorResponse("VALIDATION_ERROR", "부분 선지급 비용만 후지급 요청할 수 있습니다.");
    }

    // Must not already be requested
    if (expense.remainingPaymentRequested) {
      return errorResponse("VALIDATION_ERROR", "이미 후지급 요청이 되었습니다.");
    }

    const updated = await recordRemainingPaymentAction(id, "request", { ...user, expectedCompanyId: expense.companyId });

    if (!updated) {
      return errorResponse("VALIDATION_ERROR", "비용 상태가 변경되었습니다. 페이지를 새로고침해주세요.");
    }

    // Notify all ADMINs
    const admins = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "ADMIN"), eq(users.isActive, true)));

    // 계산은 lib/utils/pre-paid 한 곳에서 — 금액으로 정한 선지급이면 그 금액 그대로 뺀다.
    const prePaidFixedAmount = await getPrePaidFixedAmount(updated.id);
    const split = prePaidSplit({ ...updated, prePaidFixedAmount });
    const remainingAmount = split?.remainingAmount ?? 0;

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

    // 인앱 알림 + Slack + 푸시 — 알림 실패가 요청 처리를 막지 않도록 allSettled
    await Promise.allSettled([
      ...admins.map((admin) =>
        createNotification({
          recipientId: admin.id,
          type: "REMAINING_PAYMENT_REQUEST",
          title: "후지급 요청이 등록되었습니다",
          message: `${user.name}님이 "${updated.title}" 건의 후지급(${remainingAmount.toLocaleString()}원)을 요청했습니다.`,
          relatedExpenseId: updated.id,
        })
      ),
      notifySlackRemainingPaymentRequest({
        category: updated.category,
        submitterEmail: user.email,
        submitterName: user.name,
        title: updated.title,
        amount: updated.amount,
        prePaidPercentage: updated.prePaidPercentage ?? expense.prePaidPercentage,
        prePaidFixedAmount,
        expenseUrl: `${appUrl}/expenses/${updated.id}`,
        companyId: updated.companyId ?? undefined,
        currency: updated.currency,
        amountOriginal: updated.amountOriginal,
        dueDate: updated.dueDate,
      }).catch((err) => {
        console.error("Failed to send remaining-payment Slack notification:", err);
      }),
      sendPushToAdmins(
        "후지급 요청",
        `${updated.title} - ${remainingAmount.toLocaleString()}원`,
        `/expenses/${updated.id}`,
      ),
    ]);

    revalidatePath("/");
    revalidatePath("/expenses");
    revalidatePath("/admin/pending");
    revalidatePath("/admin/expenses");

    return NextResponse.json({ data: updated });
  } catch (err) {
    return handleError(err);
  }
}
