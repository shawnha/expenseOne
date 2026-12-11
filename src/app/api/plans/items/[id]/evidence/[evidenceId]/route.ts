import { NextRequest, NextResponse } from "next/server";
import { validateOrigin } from "@/lib/api-utils";
import { handlePlanError, planJson, requirePlanActor, requireUuidParam } from "@/lib/plans/api";
import { planEvidenceUrl, removePlanEvidence } from "@/services/plan-evidence.service";

// ---------------------------------------------------------------------------
// GET    /api/plans/items/[id]/evidence/[evidenceId]            -- 보기(서명 주소로 이동)
// GET    …?download=1                                            -- 내려받기
// GET    …?format=json                                           -- 서명 주소만 JSON 으로(화면에서 파일로 가져올 때)
// DELETE /api/plans/items/[id]/evidence/[evidenceId]             -- 지우기(표시만)
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string; evidenceId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const actor = await requirePlanActor();
    const params = await context.params;
    const id = requireUuidParam(params.id, "계획");
    const evidenceId = requireUuidParam(params.evidenceId, "서류");
    const search = request.nextUrl.searchParams;
    const url = await planEvidenceUrl(actor, id, evidenceId, search.get("download") === "1");
    if (search.get("format") === "json") return planJson({ url });
    return NextResponse.redirect(url, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return handlePlanError(err);
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const actor = await requirePlanActor();
    const csrfError = validateOrigin(request);
    if (csrfError) return csrfError;
    const params = await context.params;
    const id = requireUuidParam(params.id, "계획");
    const evidenceId = requireUuidParam(params.evidenceId, "서류");
    await removePlanEvidence(actor, id, evidenceId);
    return planJson({ ok: true });
  } catch (err) {
    return handlePlanError(err);
  }
}
