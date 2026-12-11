import { NextRequest } from "next/server";
import { validateOrigin } from "@/lib/api-utils";
import { handlePlanError, planJson, requirePlanActor, requireUuidParam } from "@/lib/plans/api";
import { PlanError } from "@/lib/plans/errors";
import { addPlanEvidence, listPlanEvidence, PLAN_EVIDENCE_TYPES, type PlanEvidenceType } from "@/services/plan-evidence.service";

// ---------------------------------------------------------------------------
// GET  /api/plans/items/[id]/evidence -- 계획 서류 목록
// POST /api/plans/items/[id]/evidence -- 서류 올리기 (multipart: files[], documentType)
// 접근 권한이 없으면 404 (계획 상세와 같다).
// ---------------------------------------------------------------------------

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    const actor = await requirePlanActor();
    const id = requireUuidParam((await context.params).id, "계획");
    return planJson(await listPlanEvidence(actor, id));
  } catch (err) {
    return handlePlanError(err);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const actor = await requirePlanActor();
    const csrfError = validateOrigin(request);
    if (csrfError) return csrfError;
    const id = requireUuidParam((await context.params).id, "계획");
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new PlanError("VALIDATION_ERROR", "서류를 읽지 못했어요.");
    }
    const files = form.getAll("files").filter((f): f is File => f instanceof File);
    const rawType = String(form.get("documentType") ?? "OTHER");
    const documentType: PlanEvidenceType = (PLAN_EVIDENCE_TYPES as readonly string[]).includes(rawType)
      ? (rawType as PlanEvidenceType)
      : "OTHER";
    return planJson(await addPlanEvidence(actor, id, files, documentType), 201);
  } catch (err) {
    return handlePlanError(err);
  }
}
