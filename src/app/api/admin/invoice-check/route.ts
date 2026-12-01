import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAdmin } from "@/lib/api-utils";

// ---------------------------------------------------------------------------
// /api/admin/invoice-check — 입금요청 ↔ 매입 세금계산서 대조 (관리자 전용)
// GET  ?month=YYYY-MM&company=<slug>  → 그 달 승인 입금요청마다 짝 계산서·상태
// POST { action: "link", expenseId, invoiceIds, note? } | { action: "notNeeded", expenseId, note? } | { action: "clear", expenseId }
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";

const monthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const querySchema = z.object({
  month: monthSchema,
  company: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
});

const noteSchema = z.string().trim().max(300).nullish().transform((v) => v || null);
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("link"), expenseId: z.uuid(), invoiceIds: z.array(z.number().int().positive()).min(1).max(6), note: noteSchema }),
  z.object({ action: z.literal("notNeeded"), expenseId: z.uuid(), note: noteSchema }),
  z.object({ action: z.literal("clear"), expenseId: z.uuid() }),
]);

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();
    const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "달을 확인해주세요.");
    const { getInvoiceCheck } = await import("@/services/invoice-check.service");
    const data = await getInvoiceCheck({ month: parsed.data.month, companySlug: parsed.data.company });
    return NextResponse.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return handleError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin();
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "요청 내용을 확인해주세요.");
    const svc = await import("@/services/invoice-check.service");
    const b = parsed.data;
    if (b.action === "link") await svc.linkInvoices(admin.id, b.expenseId, b.invoiceIds, b.note);
    else if (b.action === "notNeeded") await svc.markNotNeeded(admin.id, b.expenseId, b.note);
    else await svc.clearDecision(b.expenseId);
    return NextResponse.json({ data: { ok: true } });
  } catch (err) {
    return handleError(err);
  }
}
