import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAuth } from "@/lib/api-utils";

// ---------------------------------------------------------------------------
// GET /api/invoice-check?month=YYYY-MM&company=<slug> — 계산서 대조 읽기
// 관리자: 4개 법인 모두. 초대받은 사람(0042): 고른 법인만. 그 밖은 403.
// 고치기(연결·계산서 없음·되돌리기)는 POST /api/admin/invoice-check(관리자만).
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";

const querySchema = z.object({
  month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/),
  company: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
});

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "달을 확인해주세요.");
    const svc = await import("@/services/invoice-check.service");
    const access = await svc.getInvoiceCheckAccess(user);
    if (access.companySlugs.length === 0) return errorResponse("FORBIDDEN", "계산서 대조를 볼 권한이 없습니다.");
    const { company } = parsed.data;
    if (company && !access.companySlugs.includes(company)) return errorResponse("FORBIDDEN", "이 법인을 볼 권한이 없습니다.");
    const data = await svc.getInvoiceCheck({ month: parsed.data.month, companySlugs: company ? [company] : access.companySlugs });
    return NextResponse.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return handleError(err);
  }
}
