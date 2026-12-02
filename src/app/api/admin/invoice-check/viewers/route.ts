import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAdmin } from "@/lib/api-utils";

// ---------------------------------------------------------------------------
// /api/admin/invoice-check/viewers — 계산서 대조 열람 초대 (관리자 전용)
// GET            → { viewers, companies }   초대된 사람·초대할 수 있는 법인
// GET ?q=<이름>  → { users }                초대할 사람 찾기(관리자 아닌 활성 사용자)
// PUT { userId, companyIds } → 그 사람이 볼 법인을 통째로 바꾼다(빈 배열 = 초대 취소)
// 알림은 보내지 않는다.
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";

const putSchema = z.object({ userId: z.uuid(), companyIds: z.array(z.uuid()).max(10) });

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();
    const svc = await import("@/services/invoice-check.service");
    const q = request.nextUrl.searchParams.get("q");
    if (q != null) {
      const users = await svc.searchInviteUsers(q.slice(0, 50));
      return NextResponse.json({ data: { users } }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const [viewers, companies] = await Promise.all([svc.listInvoiceCheckViewers(), svc.getInviteCompanies()]);
    return NextResponse.json({ data: { viewers, companies } }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return handleError(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const admin = await requireAdmin();
    const parsed = putSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "요청 내용을 확인해주세요.");
    const svc = await import("@/services/invoice-check.service");
    await svc.setInvoiceCheckViewer(parsed.data.userId, parsed.data.companyIds, admin.id);
    return NextResponse.json({ data: { ok: true } });
  } catch (err) {
    return handleError(err);
  }
}
