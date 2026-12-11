// ---------------------------------------------------------------------------
// 비용계획 서류(plan_evidence) — 견적서·계약서·거래명세서 등을 계획에 미리 올려 둔다.
// 표·비공개 버킷(plan-evidence)은 처음부터 있었고 이 파일이 처음 쓰는 곳이다.
//
// 권한: 보기 = 계획 상세를 볼 수 있는 사람(includeReadOnly), 올리기·지우기 = 계획을 고칠 수 있는 사람.
//   접근이 안 되면 상세와 똑같이 404(존재를 알려 주지 않는다).
// 파일 경로는 CHECK 가 `${companyId}/${planId}/${id}${ext}` 로 강제한다 — id 를 먼저 만든다.
// 지우기는 표시만(deleted_at). 저장소 파일은 남긴다(되살리기·감사).
// ---------------------------------------------------------------------------
import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { sql } from "drizzle-orm";
import { withPlanTx } from "@/lib/db/plans-client";
import { loadAccess, requirePlanAccess } from "@/lib/plans/permissions";
import { PlanError } from "@/lib/plans/errors";
import { rowsOf } from "@/lib/plans/rows";

const BUCKET = "plan-evidence";
export const PLAN_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const PLAN_EVIDENCE_MAX_FILES = 10;
export const PLAN_EVIDENCE_TYPES = ["ESTIMATE", "INVOICE", "CONTRACT", "RECEIPT", "OTHER"] as const;
export type PlanEvidenceType = (typeof PLAN_EVIDENCE_TYPES)[number];

const MIME_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "application/pdf": ".pdf",
};

export interface PlanEvidenceItem {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  documentType: PlanEvidenceType;
  uploadedAt: string;
  uploadedByName: string | null;
}

interface Actor { id: string; role: "MEMBER" | "ADMIN" }

function storage() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new PlanError("INTERNAL_ERROR", "서류 저장소가 설정되지 않았습니다.");
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key).storage.from(BUCKET);
}

/** 파일 하나 검사 — 형식·크기. 확장자는 MIME 으로 정한다(파일 이름의 확장자는 믿지 않는다). */
export function checkEvidenceFile(file: { type: string; size: number }): { ext: string } | { error: string } {
  const ext = MIME_EXT[file.type];
  if (!ext) return { error: "사진(JPG·PNG·WEBP·HEIC) 또는 PDF 만 올릴 수 있어요." };
  if (file.size <= 0) return { error: "빈 파일은 올릴 수 없어요." };
  if (file.size > PLAN_EVIDENCE_MAX_BYTES) return { error: "파일 하나는 10MB 까지예요." };
  return { ext };
}

const cleanName = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255) || "서류";

export async function listPlanEvidence(actor: Actor, planId: string): Promise<PlanEvidenceItem[]> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, { userId: actor.id, role: actor.role });
    await requirePlanAccess(tx, access, planId, { includeReadOnly: true });
    const rows = rowsOf<{ id: string; file_name: string; file_size: number; mime_type: string; document_type: PlanEvidenceType; uploaded_at: string; uploader: string | null }>(
      await tx.execute(sql`SELECT e.id, e.file_name, e.file_size, e.mime_type, e.document_type,
                                  e.uploaded_at, u.name AS uploader
          FROM expenseone.plan_evidence e
          LEFT JOIN expenseone.users u ON u.id = e.uploaded_by_id
         WHERE e.plan_id = ${planId}::uuid AND e.deleted_at IS NULL AND e.upload_status = 'UPLOADED'
         ORDER BY e.uploaded_at, e.id`),
    );
    return rows.map((r) => ({
      id: r.id,
      fileName: r.file_name,
      fileSize: Number(r.file_size),
      mimeType: r.mime_type,
      documentType: r.document_type,
      uploadedAt: new Date(r.uploaded_at).toISOString(),
      uploadedByName: r.uploader,
    }));
  }, { readOnly: true });
}

/**
 * 서류 올리기. 저장소에 먼저 올리고 표에 적는다 — 표 쓰기가 실패하면 올린 파일을 지운다.
 * 같은 계획에 같은 내용(sha256)이 이미 있으면 건너뛴다(시간 초과 뒤 다시 보내도 한 벌만).
 */
export async function addPlanEvidence(
  actor: Actor,
  planId: string,
  files: File[],
  documentType: PlanEvidenceType,
): Promise<PlanEvidenceItem[]> {
  if (files.length === 0) throw new PlanError("VALIDATION_ERROR", "올릴 서류를 골라 주세요.");
  if (files.length > PLAN_EVIDENCE_MAX_FILES) throw new PlanError("VALIDATION_ERROR", `한 번에 ${PLAN_EVIDENCE_MAX_FILES}개까지 올릴 수 있어요.`);
  const prepared = await Promise.all(files.map(async (file) => {
    const check = checkEvidenceFile(file);
    if ("error" in check) throw new PlanError("VALIDATION_ERROR", `${cleanName(file.name)}: ${check.error}`);
    const bytes = Buffer.from(await file.arrayBuffer());
    return { file, bytes, ext: check.ext, fileName: cleanName(file.name), sha256: createHash("sha256").update(bytes).digest("hex") };
  }));

  // 1) 권한·계획 법인 확인 (쓰기 권한)
  const plan = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, { userId: actor.id, role: actor.role });
    const row = await requirePlanAccess(tx, access, planId);
    const existing = rowsOf<{ sha256: string | null; n: number }>(await tx.execute(sql`
      SELECT sha256, count(*) OVER () AS n FROM expenseone.plan_evidence
       WHERE plan_id = ${planId}::uuid AND deleted_at IS NULL AND upload_status = 'UPLOADED'`));
    return { companyId: row.companyId, hashes: new Set(existing.map((e) => e.sha256)), count: Number(existing[0]?.n ?? 0) };
  }, { readOnly: true });

  const fresh = prepared.filter((p, i) => !plan.hashes.has(p.sha256) && prepared.findIndex((q) => q.sha256 === p.sha256) === i);
  if (plan.count + fresh.length > 30) throw new PlanError("VALIDATION_ERROR", "한 계획에 서류는 30개까지예요.");
  if (fresh.length === 0) return listPlanEvidence(actor, planId);

  // 2) 저장소에 올리기
  const bucket = storage();
  const uploaded: { id: string; path: string; p: (typeof fresh)[number] }[] = [];
  try {
    for (const p of fresh) {
      const id = randomUUID();
      const path = `${plan.companyId}/${planId}/${id}${p.ext}`;
      const { error } = await bucket.upload(path, p.bytes, { contentType: p.file.type, upsert: false });
      if (error) throw new PlanError("INTERNAL_ERROR", "서류를 저장하지 못했어요. 다시 시도해 주세요.");
      uploaded.push({ id, path, p });
    }
    // 3) 표에 적기 — 권한을 같은 트랜잭션에서 다시 본다(그 사이 권한이 빠졌을 수 있다)
    await withPlanTx(async (tx) => {
      const access = await loadAccess(tx, { userId: actor.id, role: actor.role });
      const row = await requirePlanAccess(tx, access, planId, { forUpdate: true });
      if (row.companyId !== plan.companyId) throw new PlanError("CONFLICT", "계획의 법인이 바뀌었어요. 다시 올려 주세요.");
      for (const { id, path, p } of uploaded) {
        await tx.execute(sql`INSERT INTO expenseone.plan_evidence
            (id, plan_id, company_id, object_path, file_ext, file_name, file_size, mime_type, sha256,
             document_type, upload_status, uploaded_at, uploaded_by_id)
          VALUES (${id}::uuid, ${planId}::uuid, ${plan.companyId}::uuid, ${path}, ${p.ext}, ${p.fileName},
                  ${p.file.size}, ${p.file.type}, ${p.sha256}, ${documentType}, 'UPLOADED', now(), ${actor.id}::uuid)`);
      }
    });
  } catch (err) {
    if (uploaded.length) {
      try {
        // COMMIT 응답이 끊긴 경우엔 표에 적혔을 수 있다 — 적힌 것은 지우지 않는다.
        const saved = await withPlanTx(async (tx) => rowsOf<{ id: string }>(await tx.execute(sql`
          SELECT id FROM expenseone.plan_evidence WHERE id IN (${sql.join(uploaded.map((u) => sql`${u.id}::uuid`), sql`, `)})`)), { readOnly: true });
        const kept = new Set(saved.map((s) => s.id));
        const orphans = uploaded.filter((u) => !kept.has(u.id)).map((u) => u.path);
        if (orphans.length) await bucket.remove(orphans);
      } catch {
        console.error("[PlanEvidence] 실패한 업로드 정리 못 함");
      }
    }
    throw err;
  }
  return listPlanEvidence(actor, planId);
}

export async function removePlanEvidence(actor: Actor, planId: string, evidenceId: string): Promise<void> {
  await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, { userId: actor.id, role: actor.role });
    await requirePlanAccess(tx, access, planId);
    const rows = rowsOf<{ id: string }>(await tx.execute(sql`
      UPDATE expenseone.plan_evidence SET deleted_at = now(), deleted_by_id = ${actor.id}::uuid
       WHERE id = ${evidenceId}::uuid AND plan_id = ${planId}::uuid AND deleted_at IS NULL
       RETURNING id`));
    if (!rows[0]) throw new PlanError("NOT_FOUND", "서류를 찾을 수 없습니다.");
  });
}

/** 60초짜리 서명 주소. download 면 내려받기 이름을 붙인다. */
export async function planEvidenceUrl(actor: Actor, planId: string, evidenceId: string, download: boolean): Promise<string> {
  const row = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, { userId: actor.id, role: actor.role });
    await requirePlanAccess(tx, access, planId, { includeReadOnly: true });
    return rowsOf<{ object_path: string; file_name: string }>(await tx.execute(sql`
      SELECT object_path, file_name FROM expenseone.plan_evidence
       WHERE id = ${evidenceId}::uuid AND plan_id = ${planId}::uuid AND deleted_at IS NULL
         AND upload_status = 'UPLOADED'`))[0];
  }, { readOnly: true });
  if (!row) throw new PlanError("NOT_FOUND", "서류를 찾을 수 없습니다.");
  const { data, error } = await storage().createSignedUrl(row.object_path, 60, download ? { download: row.file_name } : undefined);
  if (error || !data) throw new PlanError("INTERNAL_ERROR", "서류를 열지 못했어요.");
  return data.signedUrl;
}
