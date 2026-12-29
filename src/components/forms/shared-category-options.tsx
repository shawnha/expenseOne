"use client";

import { useEffect, useState } from "react";
import { sharedMatches } from "@/lib/shared-categories";

export function SharedCategoryOptions({ companyId, query, select }: {
  companyId: string;
  query: string;
  select: (name: string) => void;
}) {
  const [names, setNames] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/shared-categories?companyId=${encodeURIComponent(companyId)}`, {
      cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data.categories)) throw new Error();
      if (!controller.signal.aborted) setNames(data.categories);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [companyId]);

  const hint = "text-xs text-[var(--apple-secondary-label)]";
  if (failed) return <p className={hint}>목록을 불러오지 못했어요. 직접 입력할 수 있습니다.</p>;
  if (!names) return <p role="status" className={hint}>법인 카테고리 검색 중…</p>;
  const matches = sharedMatches(names, query);
  if (!matches.length) return <p className={hint}>일치하는 카테고리가 없으면 입력한 이름으로 등록됩니다.</p>;
  return (
    <div className="space-y-1.5">
      <p className={hint}>공통·법인 카테고리 · {matches.length}개</p>
      <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto" role="group" aria-label="법인 카테고리">
        {matches.map(name => (
          <button type="button" key={name} onClick={() => select(name)}
            className="glass-input min-h-9 max-w-full break-all rounded-xl px-3 py-1 text-left text-sm">
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
