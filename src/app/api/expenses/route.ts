import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAuth, errorResponse, handleError, validateOrigin, validateUUID, jsonWithCache } from "@/lib/api-utils";
import {
  createExpenseSchema,
  expenseQuerySchema,
} from "@/lib/validations/expense";
import {
  createExpense,
  createRefund,
  getExpenses,
} from "@/services/expense.service";

// ---------------------------------------------------------------------------
// GET /api/expenses -- list expenses (filtered, sorted, paginated)
// ---------------------------------------------------------------------------
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const { searchParams } = request.nextUrl;

    // Parse query parameters
    const rawQuery: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      rawQuery[key] = value;
    });

    const parsed = expenseQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return errorResponse(
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => i.message).join(", "),
      );
    }

    // Admin can request all expenses with ownOnly=false
    const ownOnly = parsed.data.ownOnly === "false" && user.role === "ADMIN" ? false : true;
    const result = await getExpenses(parsed.data, user.id, user.role, ownOnly);

    return jsonWithCache(result, 0, 30);
  } catch (err) {
    return handleError(err);
  }
}

// ---------------------------------------------------------------------------
// POST /api/expenses -- create expense
// ---------------------------------------------------------------------------
export async function POST(request: NextRequest) {
  try {
    const csrfError = validateOrigin(request);
    if (csrfError) return csrfError;
    const user = await requireAuth();
    const body = await request.json();

    const parsed = createExpenseSchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse(
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => i.message).join(", "),
      );
    }

    // 반복 지급 알림에서 들어온 폼(?occurrence=…)이면 그 회차에 붙인다. 이미 올라간 회차면 막는다.
    const occurrenceId =
      parsed.data.type === "DEPOSIT_REQUEST" && typeof body?.recurringOccurrenceId === "string"
        ? validateUUID(body.recurringOccurrenceId)
        : null;
    // 계획에서 불러온 폼이면 제출 뒤 그 계획에 잇는다(아래). ID 형식은 비용을 만들기 **전에** 검사한다.
    const planId =
      !occurrenceId &&
      (parsed.data.type === "DEPOSIT_REQUEST" || parsed.data.type === "CORPORATE_CARD") &&
      typeof body?.planId === "string"
        ? validateUUID(body.planId)
        : null;
    // 알림으로 연 법카 폼(?gowidTxId=)이면 비용을 만들기 **전에** 그 결제를 잡는다 — 이미 다른 경로(한 번에
    // 올리기 등)로 올라간 결제면 여기서 멈춘다. 예전엔 비용을 먼저 만들고 나중에 consume 해서 두 번 올라갔다.
    // 「브랜드 정산 한 번에 올리기」에서 온 건이면 {brandName, month}가 같이 온다. 중복(같은 법인·월·브랜드)은 만들기 **전에** 막는다.
    let settlement: import("@/lib/validations/brand-settlement").SettlementSubject | null = null;
    if (body?.settlement != null) {
      if (parsed.data.type !== "DEPOSIT_REQUEST") return errorResponse("VALIDATION_ERROR", "정산은 입금요청으로만 올릴 수 있습니다.");
      if (!parsed.data.companyId) return errorResponse("VALIDATION_ERROR", "정산할 법인을 선택해주세요.");
      const { settlementSubjectSchema } = await import("@/lib/validations/brand-settlement");
      const subject = settlementSubjectSchema.safeParse(body.settlement);
      if (!subject.success) return errorResponse("VALIDATION_ERROR", "브랜드명과 정산월을 확인해주세요.");
      settlement = subject.data;
      const { assertNoActiveSettlement } = await import("@/services/brand-settlement.service");
      await assertNoActiveSettlement(parsed.data.companyId, settlement);
    }
    const gowidTxIdParam = new URL(request.url).searchParams.get("gowidTxId");
    const gowidTxId =
      gowidTxIdParam && parsed.data.type === "CORPORATE_CARD" ? validateUUID(gowidTxIdParam) : null;
    const gowid = gowidTxId ? await import("@/services/gowid.service") : null;
    if (gowidTxId && gowid && !(await gowid.claimGowidTransactionForSubmit(gowidTxId, user.id))) {
      return errorResponse("VALIDATION_ERROR", "이미 올린 결제입니다. 비용 목록에서 확인해주세요.");
    }
    // 계획 DB 풀(plans-client)은 이 경로에서만 필요하다 — 평소 입금요청 제출엔 불러오지 않는다(결합 검토 P6).
    const recurring = occurrenceId ? await import("@/services/recurring-expense.service") : null;
    if (occurrenceId && recurring) await recurring.reserveOccurrenceForSubmit(occurrenceId, { id: user.id, role: user.role });

    let expense: Awaited<ReturnType<typeof createExpense>>;
    try {
      expense =
        parsed.data.type === "REFUND"
          ? await createRefund(parsed.data, user.id, user.role, user.name, user.email)
          : await createExpense(parsed.data, user.id, user.name, user.email, user.companyId);
    } catch (err) {
      if (occurrenceId && recurring) await recurring.releaseOccurrenceReservation(occurrenceId);
      if (gowidTxId && gowid) await gowid.releaseGowidClaim(gowidTxId).catch(() => {});
      throw err;
    }

    // 잡아 둔 고위드 거래에 만든 비용을 단다 (비용은 이미 있으니 실패해도 되돌리지 않는다)
    if (gowidTxId && gowid && expense.id) {
      await gowid.linkGowidTransaction(gowidTxId, expense.id).catch((err) =>
        console.error("[GoWid] link staging failed:", err instanceof Error ? err.name : "unknown"),
      );
    }

    if (occurrenceId && recurring && expense.id) await recurring.attachSubmittedExpense(occurrenceId, expense.id, user.id);

    // 비용계획에서 불러온 폼(?plan=… / 「내 비용계획에서 불러오기」 / 법카 「계획에 연결」)이면 제출한 비용을 그 계획에 잇는다.
    // 연결 규칙(볼 수 있는 계획·같은 법인·본인 비용·중복)은 linkExpenses 한 곳에서 본다. 실패해도 비용은 그대로 둔다.
    let planLinked: boolean | undefined;
    if (planId && expense.id) {
      planLinked = false;
      try {
        const { isCostPlanningAllowed } = await import("@/lib/plans/flag");
        if (await isCostPlanningAllowed(user.id)) {
          const { linkExpenses } = await import("@/services/plan.service");
          const { linkIds } = await linkExpenses({ id: user.id, role: user.role, name: user.name }, planId, [expense.id]);
          planLinked = linkIds.length > 0;
        }
      } catch (err) {
        console.error("[Plans] link after create failed:", err instanceof Error ? err.name : "unknown");
      }
    }

    // 정산 대상 연결. 실패하면 요청은 그대로 두고 응답에 알린다(관리자가 요청 상세에서 다시 등록할 수 있다).
    let settlementLinked: boolean | undefined;
    if (settlement && expense.id) {
      settlementLinked = false;
      try {
        const { attachSettlementToOwnRequest } = await import("@/services/brand-settlement.service");
        await attachSettlementToOwnRequest(expense.id, user.id, settlement);
        settlementLinked = true;
      } catch (err) {
        console.error("[BrandSettlement] link after create failed:", err instanceof Error ? err.name : "unknown");
      }
    }

    // 법카 폼의 「정기 결제」 체크(0031). 표시 규칙은 markCardSubscription 한 곳. 실패해도 비용은 그대로 둔다.
    let subscriptionMarked: boolean | undefined;
    if (body?.cardSubscription === true && parsed.data.type === "CORPORATE_CARD" && expense.id) {
      subscriptionMarked = false;
      try {
        const { markCardSubscription } = await import("@/services/card-subscription.service");
        await markCardSubscription({ id: user.id, role: user.role }, expense.id);
        subscriptionMarked = true;
      } catch (err) {
        console.error("[CardSubscription] mark after create failed:", err instanceof Error ? err.name : "unknown");
      }
    }

    revalidatePath("/");
    revalidatePath("/expenses");
    revalidatePath("/admin/pending");

    const extra = {
      ...(planLinked === undefined ? {} : { planLinked }),
      ...(subscriptionMarked === undefined ? {} : { subscriptionMarked }),
      ...(settlementLinked === undefined ? {} : { settlementLinked }),
    };
    return NextResponse.json({ data: { ...expense, ...extra } }, { status: 201 });
  } catch (err) {
    return handleError(err);
  }
}
