import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAdmin, validateOrigin } from "@/lib/api-utils";
import { settlementMonthSchema } from "@/lib/validations/brand-settlement";
import { RECEIVER_TEXT_MAX, buildTransferXls, planTransfer } from "@/lib/settlement-batch/transfer-file";
import { selectedTransferPlan } from "@/lib/settlement-batch/selected-transfer";
import type { ExpenseStatus } from "@/types";

// ---------------------------------------------------------------------------
// GET /api/admin/brand-settlements/transfer-file — 브랜드 정산 대량이체 .xls (관리자 전용)
//
// 계좌번호가 그대로 나가는 파일이라 레이아웃이 아니라 여기서 다시 관리자 확인을 한다.
// 정산 조회 담당자(brand_settlement_viewers)에게는 계좌를 보여주지 않는다(#45) — 이 경로도 열지 않는다.
// ?preview=1 이면 파일 대신 JSON(화면 표시용): 그 달 승인·승인 대기 정산 요청 전부를 줄마다
//   파일에 넣을 수 있는지(은행 이름) 또는 빠지는 이유와 함께 준다. 화면이 체크박스로 고른다.
// ?ids=a,b,c 이면 그 요청만 파일에 넣는다(같은 법인·정산월·승인/대기 안에서만 — 다른 건은 무시).
//   ids 가 없으면 include(approved|pending)로 거른다(이전 동작).
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";

const querySchema = z.object({
  month: settlementMonthSchema,
  company: z.uuid(),
  include: z.enum(["approved", "pending"]).default("approved"),
  receiver: z.string().trim().max(RECEIVER_TEXT_MAX).default(""),
  preview: z.literal("1").optional(),
  ids: z.string().max(300 * 37).optional()
    .transform((v) => (v === undefined ? undefined : v.split(",")))
    .pipe(z.array(z.uuid()).min(1).max(300).optional()),
});

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();
    const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "법인과 정산월을 확인해주세요.");
    const { month, company, include, receiver, preview, ids } = parsed.data;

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
    const memoPrefix = `브랜드${Number(month.slice(5))}월정산`;
    const headers = { "Cache-Control": "private, no-store" };

    if (preview) {
      // 줄마다 따로 판정 — 화면은 이 결과로 체크박스를 그리고, 빠지는 줄은 고를 수 없게 한다.
      const items = all.map((r) => {
        const one = planTransfer([r], memoPrefix);
        const line = one.lines[0];
        return {
          id: r.id, brandName: r.brandName, status: r.status, amount: r.amount, currency: r.currency,
          bankName: r.bankName, bankLabel: line?.bankLabel ?? null, accountHolder: r.accountHolder,
          accountTail: line ? line.accountNumber.slice(-4) : null,
          reason: line ? null : (one.skipped[0]?.reason ?? "확인 필요"),
        };
      });
      return NextResponse.json({ data: { items } }, { headers });
    }

    const picked = ids ? new Set(ids) : null;
    const allowed: ExpenseStatus[] = include === "pending" ? ["APPROVED", "SUBMITTED"] : ["APPROVED"];
    const rows = picked ? all.filter((r) => picked.has(r.id)) : all.filter((r) => allowed.includes(r.status));
    const plan = planTransfer(rows, memoPrefix);
    if (ids && (ids.length !== picked?.size || plan.lines.length !== ids.length)) {
      return errorResponse("VALIDATION_ERROR", "선택한 정산 요청을 다시 확인해주세요.");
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

const selectionSchema = z.object({
  month: settlementMonthSchema,
  company: z.uuid(),
  scope: z.enum(["registered", "requests"]),
  receiver: z.string().trim().min(1).max(RECEIVER_TEXT_MAX),
  selected: z.array(z.object({ id: z.uuid(), version: z.string().regex(/^[0-9a-f]{64}$/) })).min(1).max(300),
});

const exportSchema = z.union([
  selectionSchema,
  selectionSchema.omit({ month: true }).extend({ scope: z.literal("pending") }),
]);

// 계좌·금액은 서버가 다시 조회한다. 한 건이라도 바뀌거나 빠지면 부분 파일을 만들지 않는다.
export async function POST(request: NextRequest) {
  try {
    const invalid = validateOrigin(request);
    if (invalid) return invalid;
    await requireAdmin();
    const parsed = exportSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "선택 내역과 통장 표시를 확인하세요.");
    const { company, scope, receiver, selected } = parsed.data;
    const month = parsed.data.scope === "pending" ? "" : parsed.data.month;
    const { getSelectedTransferRows } = await import("@/services/brand-settlement.service");
    const rows = await getSelectedTransferRows(month, scope, selected.map(i => i.id));
    const label = scope === "registered" ? "브랜드정산" : "입금요청";
    const prefix = scope === "registered" ? `브랜드${Number(month.slice(5))}월정산` : "";
    const plan = selectedTransferPlan(rows, selected, company, prefix, scope === "pending");
    if (!plan) return errorResponse("VALIDATION_ERROR", "선택 내역이 바뀌었습니다. 새로고침 후 계좌와 금액을 다시 확인해 주세요.");
    const bytes = await buildTransferXls(plan, receiver);
    const filename = `${rows[0].companyName}_${month && month + "_"}${label}_대량이체.xls`;
    return new NextResponse(Buffer.from(bytes), { headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "application/vnd.ms-excel",
      "Content-Disposition": `attachment; filename="transfer-${month || scope}.xls"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    } });
  } catch (err) {
    return handleError(err);
  }
}
