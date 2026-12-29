"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { categoryKey } from "@/lib/category-slack";
import { CATEGORY_OPTIONS } from "@/lib/validations/expense-form";

type Row = { name: string; enabled: boolean; shared: boolean };

export function CategoryManager({ initial }: { initial: Row[] }) {
  const [rows, setRows] = useState(initial);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const key = categoryKey(search);
  const matches = rows.filter(r => categoryKey(r.name).includes(key) || r.name.includes(search.trim()));
  const canCreate = key && !matches.some(r => categoryKey(r.name) === key);

  async function save(row: Row, mode: "create" | "shared" | "enabled") {
    const label = row.enabled ? "켜짐" : "꺼짐";
    if (!window.confirm(`‘${row.name}’ 설정을 저장할까요?\n전 법인 슬랙 알림 ${label} · 공통 목록 ${row.shared ? "표시" : "숨김"}\n이후 제출과 승인부터 적용됩니다.`)) return;
    setSaving(true);
    try {
      const response = await fetch("/api/category-slack", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: row.name, enabled: mode === "shared" ? undefined : row.enabled, shared: mode === "enabled" ? undefined : row.shared }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error();
      const saved = { ...row, enabled: result.enabled, shared: result.shared };
      setRows(prev => mode === "create" ? [saved, ...prev] : prev.map(r => r.name === row.name ? saved : r));
      setEnabled(true);
      toast.success(`${row.name} · 슬랙 알림 ${saved.enabled ? "켜짐" : "꺼짐"}`);
    } catch {
      toast.error("저장하지 못했습니다. 새로고침 후 다시 시도해 주세요.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-title3 font-semibold">카테고리 관리</h1>
      <p className="text-sm text-[var(--apple-secondary-label)]">
        공통 목록에 추가하면 모든 법인이 검색해 쓸 수 있습니다. 슬랙 설정은 직접 입력한 같은 이름에도 전 법인 공통으로 적용됩니다.
      </p>
      <Input type="search" maxLength={100} aria-label="카테고리 검색 또는 추가" placeholder="카테고리 검색 또는 새 이름 입력"
        value={search} onChange={e => setSearch(e.target.value)} />
      {canCreate && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> 슬랙 알림</label>
          <button className="rounded-full bg-[var(--apple-blue)] px-4 py-2 text-white" disabled={saving}
            onClick={() => save({ name: search.trim(), enabled, shared: true }, "create")}>공통 카테고리 추가</button>
        </div>
      )}
      <div className="glass-card divide-y divide-[var(--glass-border)] px-4">
        {matches.map(r => (
          <div key={r.name} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <span className="min-w-24 flex-1 break-all font-medium">{r.name}</span>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={r.shared} disabled={saving || CATEGORY_OPTIONS.some(o => o.label === r.name)}
                aria-label={r.name + " 공통 목록"} onChange={() => save({ ...r, shared: !r.shared }, "shared")} /> 공통 목록
            </label>
            <button role="switch" aria-label={r.name + " 슬랙 알림"} aria-checked={r.enabled} disabled={saving}
              className="glass-input min-h-9 rounded-full px-3 text-xs font-semibold aria-checked:text-[var(--apple-blue)]"
              onClick={() => save({ ...r, enabled: !r.enabled }, "enabled")}>
              슬랙 {r.enabled ? "켜짐" : "꺼짐"}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
