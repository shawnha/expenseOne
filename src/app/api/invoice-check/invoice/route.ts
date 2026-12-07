import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAuth } from "@/lib/api-utils";

// GET /api/invoice-check/invoice?expenseId=<uuid>&invoiceId=<n> — 계산서 한 장을 세금계산서 모양으로.
// 볼 수 있는 법인이 받은 매입 계산서일 때만(service 가 확인). 계산서만 있는 줄은 expenseId 없이 부른다.
export const dynamic = "force-dynamic";

const querySchema = z.object({ expenseId: z.uuid().optional(), invoiceId: z.coerce.number().int().positive() });

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "요청 내용을 확인해주세요.");
    const svc = await import("@/services/invoice-check.service");
    const access = await svc.getInvoiceCheckAccess(user);
    if (access.companySlugs.length === 0) return errorResponse("FORBIDDEN", "계산서 대조를 볼 권한이 없습니다.");
    const data = await svc.getInvoiceDetail(parsed.data.expenseId ?? null, parsed.data.invoiceId, access.companySlugs);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return handleError(err);
  }
}
