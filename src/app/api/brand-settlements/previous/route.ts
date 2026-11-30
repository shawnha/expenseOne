import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAuth } from "@/lib/api-utils";
import { settlementMonthSchema } from "@/lib/validations/brand-settlement";

// ---------------------------------------------------------------------------
// GET /api/brand-settlements/previous?company=&month= — 「지난 정산 불러오기」
//
// 본인이 올렸던 브랜드 정산만, 브랜드별 가장 최근 한 건의 계좌·카테고리. 금액은 주지 않는다(매달 다르다).
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";

const querySchema = z.object({ company: z.uuid(), month: settlementMonthSchema });

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "법인과 정산월을 확인해주세요.");
    const { getMyPreviousSettlements } = await import("@/services/brand-settlement.service");
    const data = await getMyPreviousSettlements(user.id, parsed.data.company, parsed.data.month);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return handleError(err);
  }
}
