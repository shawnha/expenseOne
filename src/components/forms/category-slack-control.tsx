"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { categoryKey } from "@/lib/category-slack";
import { getCategoryLabel } from "@/lib/utils/expense-utils";

export function CategorySlackControl({ category }: { category: string }) {
  const [muted, setMuted] = useState<string[] | null>(null);
  const [admin, setAdmin] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/category-slack", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (controller.signal.aborted) return;
        setAdmin(data.admin);
        setMuted(data.muted);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [retry]);

  const key = categoryKey(category || "");
  if (!key) return null;
  if (failed) return (
    <button type="button" className="text-xs text-[var(--apple-blue)]"
      onClick={() => { setFailed(false); setRetry(n => n + 1); }}>
      슬랙 설정을 불러오지 못했어요. 다시 시도
    </button>
  );
  if (!muted) return null;
  if (!admin) return muted.includes(key)
    ? <p className="text-xs text-[var(--apple-secondary-label)]">모든 법인에서 슬랙 알림 꺼짐</p>
    : null;

  async function change(enabled: boolean) {
    const name = getCategoryLabel(category.trim());
    if (!window.confirm(`모든 법인에서 ‘${name}’ 카테고리의 슬랙 알림을 ${enabled ? "켤까요" : "끌까요"}? 비용 제출과 별개로 즉시 저장됩니다.`)) return;
    setSaving(true);
    try {
      const response = await fetch("/api/category-slack", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, enabled }),
      });
      if (!response.ok || !(await response.json()).ok) throw new Error();
      setMuted(prev => prev && (enabled ? prev.filter(k => k !== key) : [...prev, key]));
      toast.success(`${name} · 슬랙 알림 ${enabled ? "켜짐" : "꺼짐"}`);
    } catch {
      toast.error("슬랙 설정을 저장하지 못했어요. 제출 전에 다시 확인해 주세요.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <label className="flex flex-wrap items-center gap-2 py-1 text-sm">
      <input type="checkbox" checked={!muted.includes(key)} disabled={saving}
        onChange={event => void change(event.target.checked)} />
      슬랙에 알림 보내기
      <span className="text-xs text-[var(--apple-secondary-label)]">
        {saving ? "저장 중…" : "모든 법인에 적용 · 즉시 저장"}
      </span>
    </label>
  );
}
