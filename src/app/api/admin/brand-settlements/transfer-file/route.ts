import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAdmin } from "@/lib/api-utils";
import { settlementMonthSchema } from "@/lib/validations/brand-settlement";
import { RECEIVER_TEXT_MAX, buildTransferXls, planTransfer } from "@/lib/settlement-batch/transfer-file";
import type { ExpenseStatus } from "@/types";

// ---------------------------------------------------------------------------
// GET /api/admin/brand-settlements/transfer-file — 브랜드 정산 대량이체 .xls (관리자 전용)
//
// 계좌번호가 그대로 나가는 파일이라 레이아웃이 아니라 여기서 다시 관리자 확인을 한다.
// 정산 조회 담당자(brand_settlement_viewers)에게는 계좌를 보여주지 않는다(#45) — 이 경로도 열지 않는다.
// ?preview=1 이면 파일 대신 건수·합계·빠진 건만 JSON으로 준다(화면 표시용).
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";

const querySchema = z.object({
  month: settlementMonthSchema,
  company: z.uuid(),
  include: z.enum(["approved", "pending"]).default("approved"),
  receiver: z.string().trim().max(RECEIVER_TEXT_MAX).default(""),
  preview: z.literal("1").optional(),
});

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();
    const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "법인과 정산월을 확인해주세요.");
    const { month, company, include, receiver, preview } = parsed.data;

    const [{ getSettlementTransferRows }, { db }, { companies }, { eq }] = await Promise.all([
      import("@/services/brand-settlement.service"),
      import("@/lib/db"),
      import("@/lib/db/schema"),
      import("drizzle-orm"),
    ]);
    const [target] = await db.select({ name: companies.name, slug: companies.slug }).from(companies).where(eq(companies.id, company));
    if (!target) return errorResponse("NOT_FOUND", "법인을 찾을 수 없습니다.");

    // 대기 건수는 「승인된 요청만」일 때도 알려줘야 하므로 둘 다 읽고 여기서 거른다.
    const all = await getSettlementTransferRows({ month, companyId: company, statuses: ["APPROVED", "SUBMITTED"] });
    const allowed: ExpenseStatus[] = include === "pending" ? ["APPROVED", "SUBMITTED"] : ["APPROVED"];
    const rows = all.filter((r) => allowed.includes(r.status));
    const memoPrefix = `브랜드${Number(month.slice(5))}월정산`;
    const plan = planTransfer(rows, memoPrefix);
    const headers = { "Cache-Control": "private, no-store" };

    if (preview) {
      const pending = all.filter((r) => r.status === "SUBMITTED").length;
      return NextResponse.json({ data: { count: plan.lines.length, total: plan.total, pending, skipped: plan.skipped } }, { headers });
    }
    if (plan.lines.length === 0) return errorResponse("NOT_FOUND", "파일에 넣을 정산 요청이 없습니다.");

    const bytes = await buildTransferXls(plan, receiver || target.name.slice(0, RECEIVER_TEXT_MAX));
    const filename = `${target.name}_브랜드${month.replace("-", "")}정산_대량이체.xls`;
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        ...headers,
        "Content-Type": "application/vnd.ms-excel",
        "Content-Disposition": `attachment; filename="settlement-transfer-${target.slug}-${month}.xls"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    });
  } catch (err) {
    return handleError(err);
  }
}
