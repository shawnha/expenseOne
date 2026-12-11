"use client";

import { useCallback, useEffect, useState } from "react";
import { FileText, ImageIcon, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatFileSize, type FileWithPreview } from "@/lib/validations/expense-form";
import {
  PLAN_EVIDENCE_PICK_MAX,
  PLAN_EVIDENCE_TOTAL_MAX,
  planEvidenceTypeLabel,
  uploadPlanEvidence,
} from "@/lib/plans/evidence-ui";
import type { PlanEvidenceItem } from "@/services/plan-evidence.service";
import { formatStamp, planFetch } from "./plan-client";
import { PlanEvidencePicker } from "./plan-evidence-picker";
import { useSubmitLock } from "./use-submit-lock";

// ---------------------------------------------------------------------------
// 계획 상세의 「서류」. 계획을 볼 수 있는 사람은 목록을 보고(새 탭으로 열기),
// 고칠 수 있는 사람(canEdit)만 추가·삭제한다. 삭제는 표시만 하고 파일은 남는다(서버).
// ---------------------------------------------------------------------------

export function PlanEvidenceSection({ planId, canEdit }: { planId: string; canEdit: boolean }) {
  const [items, setItems] = useState<PlanEvidenceItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [picked, setPicked] = useState<FileWithPreview[]>([]);
  const [uploading, setUploading] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<PlanEvidenceItem | null>(null);
  const [removing, setRemoving] = useState(false);
  const withLock = useSubmitLock();

  useEffect(() => {
    let alive = true;
    void planFetch<PlanEvidenceItem[]>(`/api/plans/items/${planId}/evidence`).then((res) => {
      if (!alive) return;
      if (res.ok) setItems(res.data);
      else setLoadFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [planId]);

  const room = Math.max(0, Math.min(PLAN_EVIDENCE_PICK_MAX, PLAN_EVIDENCE_TOTAL_MAX - (items?.length ?? 0)));

  const closeAdd = useCallback((open: boolean) => {
    if (!open && uploading) return;
    setAddOpen(open);
    if (!open) setPicked([]);
  }, [uploading]);

  const handleUpload = () =>
    withLock(async () => {
      if (picked.length === 0) return;
      setUploading(true);
      const up = await uploadPlanEvidence(planId, picked.map((f) => ({ file: f.file, documentType: f.documentType })));
      // 올라간 만큼은 서버에 있으니 목록은 늘 다시 읽는다
      const list = await planFetch<PlanEvidenceItem[]>(`/api/plans/items/${planId}/evidence`);
      if (list.ok) setItems(list.data);
      setUploading(false);
      if (!up.ok) {
        toast.error(up.message ?? "서류를 올리지 못했어요.");
        if (up.uploaded > 0) {
          setPicked([]);
          setAddOpen(false);
        }
        return;
      }
      toast.success(`서류 ${up.uploaded}개를 올렸어요.`);
      setPicked([]);
      setAddOpen(false);
    });

  const handleRemove = () =>
    withLock(async () => {
      if (!removeTarget) return;
      setRemoving(true);
      const res = await planFetch<{ ok: true }>(`/api/plans/items/${planId}/evidence/${removeTarget.id}`, { method: "DELETE" });
      setRemoving(false);
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      setItems((prev) => (prev ?? []).filter((x) => x.id !== removeTarget.id));
      setRemoveTarget(null);
      toast.success("서류를 지웠어요.");
    });

  return (
    <section className="glass p-4 sm:p-5" aria-label="서류">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-headline text-[var(--apple-label)]">
          서류{items && items.length > 0 ? <span className="ml-1.5 text-subheadline font-normal text-[var(--apple-secondary-label)]">{items.length}</span> : null}
        </h2>
        {canEdit && (
          <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => setAddOpen(true)} disabled={items === null || room === 0}>
            <Plus className="size-3.5" aria-hidden="true" />
            서류 추가
          </Button>
        )}
      </div>

      {items === null ? (
        loadFailed ? (
          <p className="mt-3 text-footnote text-[var(--apple-secondary-label)]">서류 목록을 불러오지 못했어요. 새로고침해 주세요.</p>
        ) : (
          <div className="mt-3 h-12 rounded-xl bg-[var(--apple-tertiary-system-fill)] animate-pulse" />
        )
      ) : items.length === 0 ? (
        <p className="mt-3 text-footnote text-[var(--apple-secondary-label)] break-keep">
          올려 둔 서류가 없어요. 견적서·계약서를 올려 두면 입금요청을 만들 때 한 번에 가져올 수 있어요.
        </p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {items.map((it) => (
            <li key={it.id} className="flex items-center gap-2 rounded-xl border border-[var(--apple-separator)] pl-3 pr-1">
              <a
                href={`/api/plans/items/${planId}/evidence/${it.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg py-2 hover:underline"
              >
                {it.mimeType.startsWith("image/") ? (
                  <ImageIcon className="size-5 shrink-0 text-[var(--apple-secondary-label)]" aria-hidden="true" />
                ) : (
                  <FileText className="size-5 shrink-0 text-[var(--apple-red)]" aria-hidden="true" />
                )}
                <span className="min-w-0">
                  <span className="block truncate text-footnote font-medium text-[var(--apple-label)]">{it.fileName}</span>
                  <span className="block truncate text-caption2 tabular-nums text-[var(--apple-secondary-label)]">
                    {planEvidenceTypeLabel(it.documentType)} · {formatFileSize(it.fileSize)}
                    {it.uploadedByName ? ` · ${it.uploadedByName}` : ""} · {formatStamp(it.uploadedAt)}
                  </span>
                </span>
                <span className="sr-only">(새 탭에서 열기)</span>
              </a>
              {canEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0 text-muted-foreground hover:text-destructive"
                  onClick={() => setRemoveTarget(it)}
                  aria-label={`${it.fileName} 지우기`}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* 추가 */}
      {addOpen && (
        <Dialog open onOpenChange={closeAdd}>
          <DialogContent showCloseButton={false} className="sm:max-w-lg max-h-[86dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="text-headline text-[var(--apple-label)]">서류 추가</DialogTitle>
            </DialogHeader>
            <PlanEvidencePicker files={picked} onFilesChange={setPicked} maxFiles={room} disabled={uploading} />
            <DialogFooter>
              <Button type="button" variant="outline" size="lg" onClick={() => closeAdd(false)} disabled={uploading}>
                닫기
              </Button>
              <Button type="button" size="lg" onClick={() => void handleUpload()} disabled={uploading || picked.length === 0}>
                {uploading ? "올리는 중..." : `올리기${picked.length > 0 ? ` (${picked.length})` : ""}`}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* 지우기 확인 */}
      <Dialog open={removeTarget !== null} onOpenChange={(open) => !open && !removing && setRemoveTarget(null)}>
        <DialogContent showCloseButton={false} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-headline text-[var(--apple-label)]">서류를 지울까요?</DialogTitle>
          </DialogHeader>
          <p className="text-footnote text-[var(--apple-secondary-label)] break-keep">
            「{removeTarget?.fileName}」이(가) 목록에서 빠집니다.
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" onClick={() => setRemoveTarget(null)} disabled={removing}>
              닫기
            </Button>
            <Button type="button" variant="destructive" size="lg" onClick={() => void handleRemove()} disabled={removing}>
              {removing ? "지우는 중..." : "지우기"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
