import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAdmin, errorResponse, handleError, validateOrigin, validateUUID } from "@/lib/api-utils";
import { closeRemainingPayment } from "@/services/remaining-payment.service";
import { syncPlanPaidSafely } from "@/services/plan-auto-paid";

type RouteContext = { params: Promise<{ id: string }> };

// ---------------------------------------------------------------------------
// POST /api/expenses/[id]/close-remaining -- 관리자: 잔금을 「이미 나감」으로 닫는다 (ADMIN only)
// 작성자 후지급 요청을 기다리지 않는다. 알림·Slack 을 보내지 않는다(이미 나간 돈이다).
// ---------------------------------------------------------------------------
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const csrfError = validateOrigin(request);
    if (csrfError) return csrfError;
    const admin = await requireAdmin();
    const id = validateUUID((await context.params).id);

    const updated = await closeRemainingPayment(id);
    if (!updated) {
      return errorResponse("VALIDATION_ERROR", "잔금을 닫을 수 없는 상태예요. 새로고침해 주세요.");
    }
    // 걸린 비용계획이 다 나갔으면 「지급 완료」 — 후지급 승인과 같은 규칙
    await syncPlanPaidSafely(id, admin.id, "approved");

    revalidatePath("/");
    revalidatePath("/expenses");
    revalidatePath(`/expenses/${id}`);
    revalidatePath("/admin/pending");
    revalidatePath("/admin/expenses");
    return NextResponse.json({ data: { id } });
  } catch (error) {
    return handleError(error);
  }
}
