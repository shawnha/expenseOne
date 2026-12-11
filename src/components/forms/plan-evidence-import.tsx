"use client";

import { useEffect, useState } from "react";
import { FileStack, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { depositDocTypeFromPlanEvidence } from "@/lib/plans/evidence-ui";
import type { PlanEvidenceItem } from "@/services/plan-evidence.service";

// ---------------------------------------------------------------------------
// 계획에 올려 둔 서류를 입금요청 첨부로 가져오는 한 번의 탭. 자동으로 가져오지 않는다.
// 서명 주소(60초)로 받아 File 로 만들어 부모에 넘기면, 부모는 직접 고른 파일과 같은 길(줄이기·OCR·업로드)로 태운다.
// 파일 이름과 MIME 은 원본 그대로 둔다(서명 주소의 응답 헤더는 믿지 않는다).
// ---------------------------------------------------------------------------

export interface ImportedEvidence {
  file: File;
  /** 입금요청 폼의 서류 종류 */
  documentType: string;
}

async function fetchEvidenceFile(planId: string, item: PlanEvidenceItem): Promise<File> {
  const meta = await fetch(`/api/plans/items/${planId}/evidence/${item.id}?format=json`, { headers: { Accept: "application/json" } });
  if (!meta.ok) throw new Error("meta");
  const { data } = (await meta.json()) as { data?: { url?: string } };
  if (!data?.url) throw new Error("url");
  const blob = await fetch(data.url);
  if (!blob.ok) throw new Error("blob");
  return new File([await blob.blob()], item.fileName, { type: item.mimeType });
}

export function PlanEvidenceImport({
  planId,
  onImport,
}: {
  planId: string;
  onImport: (items: ImportedEvidence[]) => void;
}) {
  const [list, setList] = useState<{ planId: string; items: PlanEvidenceItem[] } | null>(null);
  const [importing, setImporting] = useState(false);
  // 계획마다 이미 가져온 서류 id — 같은 서류를 두 번 붙이지 않는다
  const [imported, setImported] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    let alive = true;
    void fetch(`/api/plans/items/${planId}/evidence`, { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) return [];
        const json = (await res.json()) as { data?: PlanEvidenceItem[] };
        return json.data ?? [];
      })
      .catch(() => [] as PlanEvidenceItem[])
      .then((items) => {
        if (alive) setList({ planId, items });
      });
    return () => {
      alive = false;
    };
  }, [planId]);

  // 다른 계획으로 바꾸는 중이면 이전 계획의 목록은 쓰지 않는다
  const items = list && list.planId === planId ? list.items : [];
  const todo = items.filter((it) => !imported.has(it.id));
  if (items.length === 0) return null;

  const handleImport = async () => {
    if (importing || todo.length === 0) return;
    setImporting(true);
    const done: ImportedEvidence[] = [];
    const doneIds: string[] = [];
    let failed = 0;
    for (const it of todo) {
      try {
        const file = await fetchEvidenceFile(planId, it);
        done.push({ file, documentType: depositDocTypeFromPlanEvidence(it.documentType) });
        doneIds.push(it.id);
      } catch {
        failed += 1;
      }
    }
    setImporting(false);
    if (done.length > 0) {
      setImported((prev) => new Set([...prev, ...doneIds]));
      onImport(done);
    }
    if (failed > 0) toast.error(`서류 ${failed}개를 가져오지 못했어요. 다시 눌러 주세요.`);
  };

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] p-3">
      <FileStack className="size-4 shrink-0 text-[var(--apple-secondary-label)]" aria-hidden="true" />
      {todo.length > 0 ? (
        <>
          <p className="min-w-0 flex-1 text-footnote text-[var(--apple-label)] break-keep">
            계획에 올려 둔 서류가 {todo.length}개 있어요
          </p>
          <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => void handleImport()} disabled={importing}>
            {importing && <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {importing ? "가져오는 중…" : `계획 서류 ${todo.length}개 가져오기`}
          </Button>
        </>
      ) : (
        <p role="status" className="text-footnote text-[var(--apple-secondary-label)]">
          계획 서류를 모두 가져왔어요
        </p>
      )}
    </div>
  );
}
