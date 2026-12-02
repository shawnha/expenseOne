"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Checkbox } from "@/components/ui/checkbox";
import type { InvoiceCheckViewer } from "@/services/invoice-check.service";
import { pillGhost, pillPrimary } from "./invoice-parts";

interface Company { id: string; slug: string; name: string }
interface UserHit { id: string; name: string; email: string; department: string | null }

async function errMsg(res: Response, fallback: string) {
  const j = await res.json().catch(() => null);
  return j?.error?.message ?? fallback;
}

export function ViewersSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [viewers, setViewers] = useState<InvoiceCheckViewer[]>([]);
  // 초대 취소는 두 번 눌러 확정(브라우저 확인창 대신)
  const [revoking, setRevoking] = useState<string | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<{ id: string; name: string; email: string } | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [hits, setHits] = useState<UserHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch("/api/admin/invoice-check/viewers", { cache: "no-store" });
      if (!res.ok) throw new Error(await errMsg(res, "목록을 읽지 못했어요."));
      const j = await res.json() as { data: { viewers: InvoiceCheckViewer[]; companies: Company[] } };
      setViewers(j.data.viewers); setCompanies(j.data.companies);
    } catch (e) {
      setError(e instanceof Error ? e.message : "목록을 읽지 못했어요.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (!open) return;
    setTarget(null); setQ(""); setDebounced(""); setHits([]);
    void reload();
  }, [open, reload]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (!open || !debounced) { setHits([]); return; }
    const ctrl = new AbortController();
    setSearching(true);
    fetch(`/api/admin/invoice-check/viewers?${new URLSearchParams({ q: debounced })}`, { signal: ctrl.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(await errMsg(res, "검색하지 못했어요."));
        const j = await res.json() as { data: { users: UserHit[] } };
        setHits(j.data.users);
      })
      .catch((e) => { if (!ctrl.signal.aborted) toast.error(e instanceof Error ? e.message : "검색하지 못했어요."); })
      .finally(() => { if (!ctrl.signal.aborted) setSearching(false); });
    return () => ctrl.abort();
  }, [debounced, open]);

  function startEdit(u: { id: string; name: string; email: string }, current: string[]) {
    setTarget(u); setChecked(new Set(current));
  }

  async function save(userId: string, companyIds: string[], okMsg: string) {
    setSaving(true);
    try {
      const res = await fetch("/api/admin/invoice-check/viewers", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId, companyIds }),
      });
      if (!res.ok) { toast.error(await errMsg(res, "저장하지 못했어요.")); return false; }
      toast.success(okMsg);
      setTarget(null); setQ(""); setHits([]);
      await reload();
      return true;
    } catch {
      toast.error("저장하지 못했어요. 네트워크를 확인해 주세요.");
      return false;
    } finally { setSaving(false); }
  }

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <SheetContent side="bottom" className="max-h-[88dvh] gap-0 p-0">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
          <SheetHeader className="pr-12">
            <SheetTitle>볼 사람</SheetTitle>
            <SheetDescription>초대한 사람은 고른 법인의 계산서 대조를 볼 수만 있어요. 고치기는 관리자만.</SheetDescription>
          </SheetHeader>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            {target ? (
              <div className="flex flex-col gap-3 rounded-xl border border-[var(--apple-separator)] p-3">
                <div>
                  <p className="text-sm font-semibold text-[var(--apple-label)]">{target.name}</p>
                  <p className="break-all text-[12px] text-[var(--apple-secondary-label)]">{target.email}</p>
                </div>
                <div className="flex flex-col gap-2" role="group" aria-label="볼 수 있는 법인">
                  {companies.map((c) => (
                    <label key={c.id} className="flex cursor-pointer items-center gap-2.5 text-sm text-[var(--apple-label)]">
                      <Checkbox checked={checked.has(c.id)} onCheckedChange={(v) => setChecked((prev) => {
                        const n = new Set(prev); if (v) n.add(c.id); else n.delete(c.id); return n;
                      })} />
                      {c.name}
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" disabled={saving || checked.size === 0} className={pillPrimary}
                    onClick={() => save(target.id, [...checked], "저장했어요")}>
                    {saving ? "저장 중…" : "저장"}
                  </button>
                  <button type="button" disabled={saving} className={pillGhost} onClick={() => setTarget(null)}>취소</button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div>
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름으로 사람 찾기" aria-label="사람 검색"
                    className="glass-input h-10 w-full rounded-full px-4 text-base outline-none sm:text-sm" />
                  {debounced && (
                    <ul className="mt-2 flex flex-col divide-y divide-[var(--apple-separator)] rounded-xl border border-[var(--apple-separator)]">
                      {searching && hits.length === 0 && <li className="p-3 text-sm text-[var(--apple-secondary-label)]">찾는 중…</li>}
                      {!searching && hits.length === 0 && <li className="p-3 text-sm text-[var(--apple-secondary-label)]">찾는 사람이 없어요</li>}
                      {hits.map((u) => (
                        <li key={u.id}>
                          <button type="button" onClick={() => startEdit(u, viewers.find((v) => v.userId === u.id)?.companies.map((c) => c.id) ?? [])}
                            className="flex w-full flex-col items-start px-3 py-2 text-left hover:bg-[var(--apple-tertiary-system-fill)]">
                            <span className="text-sm font-medium text-[var(--apple-label)]">{u.name}{u.department ? ` · ${u.department}` : ""}</span>
                            <span className="break-all text-[12px] text-[var(--apple-secondary-label)]">{u.email}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <p className="mb-1.5 text-[12px] font-medium text-[var(--apple-secondary-label)]">지금 초대된 사람</p>
                  {loading && viewers.length === 0 && <div className="h-14 animate-pulse rounded-xl bg-[var(--apple-tertiary-system-fill)]" aria-busy="true" />}
                  {error && <p role="alert" className="text-sm text-[var(--apple-red)]">{error}</p>}
                  {!loading && !error && viewers.length === 0 && (
                    <p className="py-4 text-center text-sm text-[var(--apple-secondary-label)]">아직 초대한 사람이 없어요</p>
                  )}
                  <ul className="flex flex-col divide-y divide-[var(--apple-separator)] rounded-xl border border-[var(--apple-separator)] empty:hidden">
                    {viewers.map((v) => (
                      <li key={v.userId} className="flex flex-col gap-1.5 p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[var(--apple-label)]">
                              {v.name}{!v.isActive && <span className="ml-1.5 text-[12px] text-[var(--apple-secondary-label)]">(비활성)</span>}
                            </p>
                            <p className="break-all text-[12px] text-[var(--apple-secondary-label)]">{v.email}</p>
                          </div>
                          <div className="flex shrink-0 gap-1.5">
                            <button type="button" disabled={saving} className={pillGhost}
                              onClick={() => startEdit({ id: v.userId, name: v.name, email: v.email }, v.companies.map((c) => c.id))}>수정</button>
                            {revoking === v.userId ? (
                              <>
                                <button type="button" disabled={saving}
                                  className={`${pillGhost} border-[var(--apple-red)]/40 text-[var(--apple-red)]`}
                                  onClick={() => { setRevoking(null); void save(v.userId, [], "초대를 취소했어요"); }}>정말 취소</button>
                                <button type="button" disabled={saving} className={pillGhost} onClick={() => setRevoking(null)}>그대로 두기</button>
                              </>
                            ) : (
                              <button type="button" disabled={saving} className={pillGhost} onClick={() => setRevoking(v.userId)}>초대 취소</button>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {v.companies.map((c) => (
                            <span key={c.id} className="inline-flex h-6 items-center rounded-full bg-[var(--apple-blue)]/12 px-2.5 text-[12px] font-medium text-[var(--apple-blue)]">{c.name}</span>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
