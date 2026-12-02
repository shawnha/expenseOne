import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAdmin } from "@/lib/api-utils";

// ---------------------------------------------------------------------------
// /api/admin/invoice-check — 입금요청 ↔ 매입 세금계산서 대조 (관리자 전용)
// 읽기는 GET /api/invoice-check(초대받은 사람도). 여기는 고치기만.
// POST { action: "link", expenseId, invoiceIds, note? } | { action: "notNeeded", expenseId, note? } | { action: "clear", expenseId }
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";

const noteSchema = z.string().trim().max(300).nullish().transform((v) => v || null);
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("link"), expenseId: z.uuid(), invoiceIds: z.array(z.number().int().positive()).min(1).max(6), note: noteSchema }),
  z.object({ action: z.literal("notNeeded"), expenseId: z.uuid(), note: noteSchema }),
  z.object({ action: z.literal("clear"), expenseId: z.uuid() }),
]);

// 배포 직후 옛 화면(옛 번들)이 아직 부르는 읽기 — 새 경로로 넘긴다. 2026-12 말 지워도 된다.
export async function GET(request: NextRequest) {
  const { GET: read } = await import("@/app/api/invoice-check/route");
  return read(request);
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
