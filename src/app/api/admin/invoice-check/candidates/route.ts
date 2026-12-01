import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAdmin } from "@/lib/api-utils";

// GET /api/admin/invoice-check/candidates?expenseId=<uuid>&q=<상호·사업자번호·금액> — 계산서 고르기 (관리자 전용)
export const dynamic = "force-dynamic";

const querySchema = z.object({ expenseId: z.uuid(), q: z.string().max(100).default("") });

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();
    const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "요청 내용을 확인해주세요.");
    const { searchCandidates } = await import("@/services/invoice-check.service");
    const data = await searchCandidates(parsed.data.expenseId, parsed.data.q);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return handleError(err);
  }
}
