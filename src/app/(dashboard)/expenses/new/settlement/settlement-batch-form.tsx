"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowLeft, ChevronDown, FileUp, History, Loader2, Paperclip, Plus, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CompanySelector } from "@/components/forms/company-selector";
import { CategorySelectField } from "@/components/forms/category-select-field";
import { BANK_LIST } from "@/lib/banks";
import { depositRequestSubmitSchema } from "@/lib/validations/expense";
import { ALLOWED_FILE_EXTENSIONS, ALLOWED_MIME_TYPES, MAX_FILE_SIZE } from "@/lib/validations/expense-form";
import { currentSettlementMonth } from "@/lib/validations/brand-settlement";
import { formatKRW } from "@/lib/utils/expense-utils";
import { submitSettlementDocument, type BatchFile } from "@/lib/settlement-batch/submit";
import { brandFromFileName, draftFromSettlementOcr, type PreviousAccount } from "@/lib/settlement-batch/ocr-draft";
import {
  OCR_FAILED_WARNING, assignFilesToRows, bizNoDigits, commonCategory, formatBizNo, isValidBizNo, mergeDraft, normBrand,
  type DraftField,
} from "@/lib/settlement-batch/batch-intake";
import { readDocument } from "@/lib/ocr-client";
import { SettlementScanProgress, type ScanStage } from "./settlement-scan-progress";

type Company = { id: string; name: string; slug: string; currency: string };
type Status = "idle" | "reading" | "running" | "done" | "attachment-failed" | "unknown" | "failed";

interface Row {
  key: string;
  brandName: string;
  accountHolder: string;
  bankName: string;
  accountNumber: string;
  amount: string;
  bizNo: string;
  memo: string;
  settlementFiles: File[];
  bankFiles: File[];
  status: Status;
  expenseId?: string;
  message?: string;
  linkWarning?: boolean;
  errors?: string[];
  /** 정산서 OCR 가 남긴 확인 안내 */
  warnings?: string[];
  scan?: ScanStage;
}

const MAX_ROWS = 40;
const STATUS_LABEL: Record<Status, string> = {
  idle: "대기", reading: "읽는 중", running: "올리는 중", done: "완료", "attachment-failed": "첨부 실패", unknown: "확인 필요", failed: "실패",
};
const STATUS_STYLE: Record<Status, string> = {
  idle: "glass-badge-gray", reading: "glass-badge-blue", running: "glass-badge-blue", done: "glass-badge-green",
  "attachment-failed": "glass-badge-orange", unknown: "glass-badge-orange", failed: "glass-badge-red",
};
const fieldLabel = "grid min-w-0 gap-1.5 text-footnote font-medium text-[var(--apple-secondary-label)]";
const control = "h-11 w-full min-w-0 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] px-3 py-0 text-base font-normal leading-5 text-[var(--apple-label)] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 md:text-sm";

let seq = 0;
const newRow = (init: Partial<Row> = {}): Row => ({
  key: `r${++seq}`, brandName: "", accountHolder: "", bankName: "", accountNumber: "", amount: "", bizNo: "", memo: "",
  settlementFiles: [], bankFiles: [], status: "idle", ...init,
});

const todayKST = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
const previousMonthKST = () => {
  const [y, m] = currentSettlementMonth().split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const cleanAccount = (v: string) => v.replace(/[\s-]/g, "");
const parseAmount = (v: string) => (/^\d+$/.test(v.replace(/,/g, "")) ? Number(v.replace(/,/g, "")) : NaN);
const isEmptyRow = (r: Row) => r.status === "idle" && !r.brandName && !r.accountHolder && !r.bankName && !r.accountNumber && !r.amount && !r.bizNo && !r.memo && !r.settlementFiles.length && !r.bankFiles.length && !r.expenseId;
const isLocked = (r: Row) => r.status === "running" || r.status === "done" || r.status === "unknown" || r.status === "attachment-failed";

function validateRow(r: Row, base: { month: string; companyId: string; category: string; dueDate: string }) {
  const errors: string[] = [];
  const brand = r.brandName.trim();
  if (!brand) errors.push("브랜드명을 입력해주세요.");
  else if (brand.length > 100) errors.push("브랜드명은 100자 이내로 입력해주세요.");
  if (!r.accountHolder.trim()) errors.push("예금주를 입력해주세요.");
  if (!r.bankName) errors.push("은행을 선택해주세요.");
  const account = cleanAccount(r.accountNumber);
  if (!/^\d{8,20}$/.test(account)) errors.push("계좌번호는 숫자 8~20자리로 입력해주세요.");
  const amount = parseAmount(r.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0) errors.push("금액을 입력해주세요.");
  if (!isValidBizNo(r.bizNo)) errors.push("사업자번호는 숫자 10자리로 입력해주세요.");
  if (r.memo.length > 1800) errors.push("메모는 1800자 이내로 입력해주세요.");
  if (r.settlementFiles.length === 0) errors.push("정산서 파일을 첨부해주세요.");
  if (errors.length) return { errors };
  const parsed = depositRequestSubmitSchema.safeParse({
    type: "DEPOSIT_REQUEST",
    title: `브랜드 ${Number(base.month.slice(5))}월 정산 - ${brand}`,
    description: r.memo.trim() || null,
    amount, currency: "KRW", category: base.category, companyId: base.companyId,
    transactionDate: todayKST(), dueDate: base.dueDate || null,
    bankName: r.bankName, accountHolder: r.accountHolder.trim(), accountNumber: account,
    isUrgent: false, isPrePaid: false,
  });
  if (!parsed.success) return { errors: [parsed.error.issues[0]?.message ?? "입력을 확인해주세요."] };
  return { errors: [], payload: { ...parsed.data, settlement: { brandName: brand, month: base.month, bizNo: r.bizNo || null } } };
}

const MAX_PARALLEL_OCR = 2;
type PreviousRow = PreviousAccount & { category?: string | null };

function pickFiles(list: FileList | null, current: File[], max: number): { files: File[]; error?: string } {
  const next = [...current];
  let error: string | undefined;
  for (const f of Array.from(list ?? [])) {
    if (!(ALLOWED_MIME_TYPES as readonly string[]).includes(f.type) && !/\.(heic|heif)$/i.test(f.name)) { error = `${f.name}: 이미지 또는 PDF만 첨부할 수 있어요.`; continue; }
    if (f.size > MAX_FILE_SIZE) { error = `${f.name}: 10MB 이하만 첨부할 수 있어요.`; continue; }
    if (next.length >= max) { error = `파일은 최대 ${max}개까지 첨부할 수 있어요.`; break; }
    next.push(f);
  }
  return { files: next, error };
}

export default function SettlementBatchForm({ initialCompanies, myCategories, isAdmin }: { isAdmin: boolean; initialCompanies: Company[]; myCategories: string[] }) {
  const [companyId, setCompanyId] = useState(initialCompanies.length === 1 ? initialCompanies[0].id : "");
  const [month, setMonth] = useState(previousMonthKST);
  const [category, setCategory] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [rows, setRows] = useState<Row[]>(() => [newRow()]);
  const [running, setRunning] = useState(false);
  const [loadingPrev, setLoadingPrev] = useState(false);
  const runningRef = useRef(false);
  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; }, [rows]);
  const [dragging, setDragging] = useState(false);
  const aliveRef = useRef(true);
  const ocrQueue = useRef<{ key: string; file: File; month: string; previous: Promise<PreviousRow[]> }[]>([]);
  const ocrActive = useRef(0);
  const controllers = useRef(new Map<string, AbortController>());
  const touchedRef = useRef(new Map<string, Set<DraftField>>());

  // 화면을 떠나면 진행 중인 읽기를 모두 멈춘다.
  useEffect(() => {
    aliveRef.current = true;
    const map = controllers.current;
    return () => { aliveRef.current = false; ocrQueue.current = []; map.forEach((c) => c.abort()); map.clear(); };
  }, []);

  const patch = (key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));

  useEffect(() => {
    if (!running) return;
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [running]);

  const active = rows.filter((r) => r.status !== "done");
  const total = useMemo(() => rows.reduce((s, r) => { const a = parseAmount(r.amount); return s + (Number.isFinite(a) ? a : 0); }, 0), [rows]);
  const doneCount = rows.filter((r) => r.status === "done").length;
  const baseReady = !!companyId && !!month && !!category.trim();
  const readingRows = rows.filter((r) => r.status === "reading");
  const scanReading = readingRows.filter((r) => r.scan === "reading").length;
  const scanQueued = readingRows.length - scanReading;
  const [scanTotal, setScanTotal] = useState(0);
  useEffect(() => { if (readingRows.length === 0 && scanTotal !== 0) { const t = setTimeout(() => setScanTotal(0), 4000); return () => clearTimeout(t); } }, [readingRows.length, scanTotal]);
  const canSubmit = !running && readingRows.length === 0 && baseReady && rows.some((r) => r.status === "idle" || r.status === "failed" || r.status === "attachment-failed");

  async function loadPrevious() {
    if (!companyId) { toast.error("법인을 먼저 선택해주세요."); return; }
    setLoadingPrev(true);
    try {
      const res = await fetch(`/api/brand-settlements/previous?company=${companyId}&month=${month}`, { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(body?.data)) throw new Error(body?.error?.message ?? "지난 정산을 불러오지 못했습니다.");
      const list = body.data as (PreviousRow & { bankName: string; accountHolder: string; accountNumber: string })[];
      if (list.length === 0) { toast.info("불러올 지난 정산이 없어요."); return; }
      const cat = commonCategory(list);
      if (!category.trim() && cat) setCategory(cat);
      const rs = rowsRef.current;
      const norm = normBrand;
      const have = new Set(rs.map((r) => norm(r.brandName)).filter(Boolean));
      const untouched = (r: Row) => isEmptyRow(r);
      const kept = rs.filter((r) => !untouched(r));
      const adds = list.filter((p) => !have.has(norm(p.brandName))).slice(0, Math.max(0, MAX_ROWS - kept.length))
        .map((p) => newRow({ brandName: p.brandName, bankName: p.bankName ?? "", accountHolder: p.accountHolder ?? "", accountNumber: p.accountNumber ?? "", bizNo: bizNoDigits(p.bizNo) }));
      if (adds.length === 0) { toast.info("이미 모두 들어 있어요."); return; }
      setRows([...kept, ...adds]);
      toast.success(`${adds.length}개 브랜드를 불러왔어요. 금액과 정산서만 채워주세요.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "지난 정산을 불러오지 못했습니다.");
    } finally {
      setLoadingPrev(false);
    }
  }

  async function runRow(row: Row, base: { month: string; companyId: string; category: string; dueDate: string }) {
    const files: BatchFile[] = [
      ...row.settlementFiles.map((file) => ({ file, documentType: "OTHER" })),
      ...row.bankFiles.map((file) => ({ file, documentType: "BANK_COPY" })),
    ];
    let payload: unknown = null;
    if (!row.expenseId) {
      const v = validateRow(row, base);
      if (v.errors.length || !v.payload) { patch(row.key, { status: "failed", message: v.errors[0], errors: v.errors }); return "failed" as const; }
      payload = v.payload;
    }
    patch(row.key, { status: "running", message: undefined, errors: undefined });
    const result = await submitSettlementDocument({
      payload, files, expenseId: row.expenseId,
      onCreated: (id, linked) => patch(row.key, { expenseId: id, linkWarning: linked === false ? true : undefined }),
      fetcher: fetch,
    });
    if (result.status === "done") patch(row.key, { status: "done", expenseId: result.expenseId, message: undefined, linkWarning: result.settlementLinked === false ? true : undefined });
    else if (result.status === "attachment-failed") patch(row.key, { status: "attachment-failed", expenseId: result.expenseId, message: result.message });
    else patch(row.key, { status: result.status, message: result.message });
    return result.status;
  }

  async function submitAll(onlyKey?: string) {
    if (runningRef.current) return;
    if (rowsRef.current.some((r) => r.status === "reading")) { toast.error("정산서를 읽는 중이에요. 잠시만 기다려주세요."); return; }
    if (!baseReady) { toast.error("법인, 정산월, 카테고리를 확인해주세요."); return; }
    const base = { month, companyId, category: category.trim(), dueDate };
    const targets = rowsRef.current.filter((r) => (onlyKey ? r.key === onlyKey : true) && (r.status === "idle" || r.status === "failed" || r.status === "attachment-failed"));
    if (targets.length === 0) return;
    if (!onlyKey) {
      // 한 줄이라도 입력이 틀리면 아무것도 올리지 않는다(일부만 올라간 채로 헷갈리지 않게).
      const seen = new Map<string, number>();
      const checked = new Map<string, string[]>();
      for (const r of rowsRef.current) {
        if (r.status === "done" || r.expenseId) continue;
        const errs = validateRow(r, base).errors;
        const k = r.brandName.trim().toLowerCase();
        if (k) { seen.set(k, (seen.get(k) ?? 0) + 1); }
        checked.set(r.key, errs);
      }
      setRows((rs) => rs.map((r) => {
        const errs = [...(checked.get(r.key) ?? [])];
        const k = r.brandName.trim().toLowerCase();
        if (r.status !== "done" && !r.expenseId && k && (seen.get(k) ?? 0) > 1) errs.push("같은 브랜드가 두 줄 있어요.");
        return r.status === "done" || r.expenseId ? r : { ...r, errors: errs.length ? errs : undefined };
      }));
      const anyBad = [...checked.values()].some((e) => e.length) || [...seen.values()].some((n) => n > 1);
      if (anyBad) { toast.error("입력을 확인해주세요. 빨간 안내가 있는 줄을 고치면 올릴 수 있어요."); return; }
    }
    runningRef.current = true;
    setRunning(true);
    // 상태는 렌더 뒤에야 rowsRef에 반영되므로, 결과는 여기서 직접 센다.
    const outcome = new Map(rowsRef.current.map((r) => [r.key, r.status] as const));
    try {
      for (const r of targets) {
        const latest = rowsRef.current.find((x) => x.key === r.key);
        if (!latest || latest.status === "done" || latest.status === "unknown") continue;
        outcome.set(r.key, await runRow(latest, base));
      }
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
    const statuses = [...outcome.values()];
    const ok = statuses.filter((st) => st === "done").length;
    if (statuses.every((st) => st === "done")) toast.success(`${ok}건을 모두 올렸어요.`);
    else toast.warning(`${ok}건 완료. 나머지는 줄의 안내를 확인해주세요.`);
  }

  const dropOcr = (key: string) => {
    controllers.current.get(key)?.abort();
    controllers.current.delete(key);
    ocrQueue.current = ocrQueue.current.filter((j) => j.key !== key);
    touchedRef.current.delete(key);
  };
  const removeRow = (key: string) => { dropOcr(key); setRows((rs) => (rs.length > 1 ? rs.filter((r) => r.key !== key) : [newRow()])); };

  async function runOcrJob(job: { key: string; file: File; month: string; previous: Promise<PreviousRow[]> }) {
    const ctrl = new AbortController();
    controllers.current.set(job.key, ctrl);
    patch(job.key, { scan: "reading" });
    const result = await readDocument(job.file, ctrl.signal, "settlement");
    const previous = await job.previous;
    if (ctrl.signal.aborted || !aliveRef.current || controllers.current.get(job.key) !== ctrl) return;
    controllers.current.delete(job.key);
    if (!result) {
      const brand = brandFromFileName(job.file.name);
      const touched = touchedRef.current.get(job.key) ?? new Set<DraftField>();
      setRows((rs) => rs.map((r) => (r.key !== job.key ? r : {
        ...r, status: "idle", scan: undefined, warnings: [OCR_FAILED_WARNING],
        brandName: !touched.has("brandName") && !r.brandName && brand ? brand : r.brandName,
      })));
      return;
    }
    const draft = draftFromSettlementOcr({ fileName: job.file.name, fields: result.fields, previous, month: job.month });
    const touched = touchedRef.current.get(job.key) ?? new Set<DraftField>();
    setRows((rs) => rs.map((r) => {
      if (r.key !== job.key) return r;
      const { accountConflict, ...merged } = mergeDraft(r, draft, touched);
      const warnings = [...draft.warnings];
      if (accountConflict) warnings.push(`입력한 계좌번호가 정산서 끝자리(${draft.accountTail})와 달라요. 확인해주세요.`);
      return { ...r, ...merged, status: "idle", scan: undefined, warnings: warnings.length ? warnings : undefined };
    }));
  }

  function pumpOcr() {
    while (aliveRef.current && ocrActive.current < MAX_PARALLEL_OCR && ocrQueue.current.length > 0) {
      const job = ocrQueue.current.shift()!;
      if (!rowsRef.current.some((r) => r.key === job.key)) continue;
      ocrActive.current++;
      runOcrJob(job).catch(() => {}).finally(() => { ocrActive.current--; pumpOcr(); });
    }
  }

  async function fetchPrevious(): Promise<PreviousRow[]> {
    try {
      const res = await fetch(`/api/brand-settlements/previous?company=${companyId}&month=${month}`, { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(body?.data)) throw new Error("previous");
      const list = body.data as PreviousRow[];
      const cat = commonCategory(list);
      if (cat && aliveRef.current) setCategory((c) => (c.trim() ? c : cat));
      return list;
    } catch {
      if (aliveRef.current) toast.warning("지난 정산을 불러오지 못해 정산서만으로 채웠어요. 계좌번호를 확인해주세요.");
      return [];
    }
  }

  function addSettlementFiles(list: FileList | null) {
    if (running || !list || list.length === 0) return;
    if (!companyId) { toast.error("법인을 먼저 선택해주세요."); return; }
    const picked = pickFiles(list, [], 500);
    if (picked.error) toast.error(picked.error);
    if (picked.files.length === 0) return;
    const current = rowsRef.current;
    const kept = current.filter((r) => !isEmptyRow(r));
    const { assignments, skipped } = assignFilesToRows(
      kept.map((r) => ({ key: r.key, brandName: r.brandName, hasSettlementFile: r.settlementFiles.length > 0 })),
      picked.files, brandFromFileName, Math.max(0, MAX_ROWS - kept.length),
    );
    if (skipped.length) toast.error(`줄은 최대 ${MAX_ROWS}개예요. ${skipped.length}개 파일은 넣지 못했어요.`);
    if (assignments.length === 0) return;
    const previous = fetchPrevious();
    const jobs: typeof ocrQueue.current = [];
    const attach = new Map<string, File>();
    const created: Row[] = [];
    for (const a of assignments) {
      const file = picked.files[a.fileIndex];
      if (a.rowKey) { attach.set(a.rowKey, file); jobs.push({ key: a.rowKey, file, month, previous }); continue; }
      const row = newRow({ brandName: a.brand ?? "", settlementFiles: [file], status: "reading", scan: "queued" });
      if (a.brand) touchedRef.current.set(row.key, new Set<DraftField>());
      created.push(row);
      jobs.push({ key: row.key, file, month, previous });
    }
    const next = [...kept.map((r) => { const f = attach.get(r.key); return f ? { ...r, settlementFiles: [f], status: "reading" as const, scan: "queued" as const, warnings: undefined } : r; }), ...created];
    rowsRef.current = next;
    setRows(next);
    setScanTotal((n) => n + jobs.length);
    ocrQueue.current.push(...jobs);
    pumpOcr();
  }
  const addRow = () => setRows((rs) => (rs.length >= MAX_ROWS ? rs : [...rs, newRow()]));

  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-28">
      <div className="animate-fade-up">
        <Link href="/expenses/new" className="inline-flex min-h-11 items-center gap-1 text-footnote font-medium text-[var(--apple-blue)]">
          <ArrowLeft className="size-4" aria-hidden="true" />비용 제출
        </Link>
        <h1 className="text-title3 text-[var(--apple-label)]">브랜드 정산 한 번에</h1>
        <p className="mt-1 text-footnote text-[var(--apple-secondary-label)]">브랜드마다 입금요청이 하나씩 만들어져요. 제목은 자동으로 붙습니다.</p>
      </div>

      <section className="glass space-y-4 p-4 sm:p-5" aria-label="공통 정보">
        <CompanySelector value={companyId} initialCompanies={initialCompanies} onChange={(id) => {
          // 읽는 중에 법인을 바꾸면 다른 법인의 지난 계좌로 채운 줄이 새 법인으로 올라갈 수 있다
          if (rowsRef.current.some((r) => r.status === "reading")) { toast.error("정산서를 다 읽은 뒤에 법인을 바꿔주세요."); return; }
          setCompanyId(id);
        }} />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={fieldLabel}>
            정산월
            <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} disabled={running || readingRows.length > 0 || rows.some((r) => !!r.expenseId)} className={control} />
          </label>
          <label className={fieldLabel}>
            지급 희망일 (선택)
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} disabled={running} className={control} />
          </label>
        </div>
        <CategorySelectField companyId={companyId} value={category} onChange={setCategory} myCategories={myCategories} />
      </section>

      <section aria-label="정산서 한 번에 올리기">
        <label
          onDragOver={(e) => { if (running) return; e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); addSettlementFiles(e.dataTransfer.files); }}
          className={`flex min-h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-5 text-center transition-colors focus-within:ring-3 focus-within:ring-ring/50 ${dragging ? "border-[var(--apple-blue)] bg-[color-mix(in_srgb,var(--apple-blue)_8%,transparent)]" : "border-[var(--glass-border)] bg-[var(--glass-bg-subtle)]"} ${running ? "pointer-events-none opacity-50" : ""}`}>
          <FileUp className="size-7 text-[var(--apple-blue)]" aria-hidden="true" />
          <span className="text-subheadline font-semibold text-[var(--apple-label)]">정산서 한 번에 올리기</span>
          <span className="text-footnote text-[var(--apple-secondary-label)]">PDF나 사진을 여러 개 골라주세요. 브랜드마다 줄이 만들어지고 값이 채워져요.<span className="hidden sm:inline"> 여기로 끌어다 놓아도 돼요.</span></span>
          <input type="file" multiple accept={ALLOWED_FILE_EXTENSIONS} disabled={running} className="sr-only"
            onChange={(e) => { addSettlementFiles(e.target.files); e.target.value = ""; }} />
        </label>
        <div className="mt-3"><SettlementScanProgress total={scanTotal} reading={scanReading} queued={scanQueued} /></div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">브랜드 {rows.length}줄</h2>
        <Button type="button" variant="outline" onClick={loadPrevious} disabled={running || loadingPrev} className="h-11 rounded-full px-4">
          {loadingPrev ? <Loader2 className="animate-spin" aria-hidden="true" /> : <History aria-hidden="true" />}지난 정산 불러오기
        </Button>
      </div>

      <ul className="space-y-3">
        {rows.map((r, i) => {
          const locked = isLocked(r);
          const amountNum = parseAmount(r.amount);
          const set = (p: Partial<Row>) => {
            const t = touchedRef.current.get(r.key) ?? new Set<DraftField>();
            for (const k of Object.keys(p)) if (k === "brandName" || k === "bankName" || k === "accountHolder" || k === "accountNumber" || k === "amount" || k === "bizNo") t.add(k);
            touchedRef.current.set(r.key, t);
            patch(r.key, { ...p, errors: undefined });
          };
          return (
            <li key={r.key} className="glass space-y-3 p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-footnote font-semibold tabular-nums text-[var(--apple-secondary-label)]">{i + 1}</span>
                  <span className={`glass-badge ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                </div>
                {r.status !== "done" && r.status !== "running" && !r.expenseId && (
                  <button type="button" onClick={() => removeRow(r.key)} disabled={running} aria-label={`${i + 1}번 줄 삭제`}
                    className="flex size-11 items-center justify-center rounded-full text-[var(--apple-secondary-label)] hover:bg-[var(--apple-tertiary-system-fill)] disabled:opacity-50">
                    <X className="size-4" aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <label className={fieldLabel}>브랜드명
                  <Input value={r.brandName} maxLength={100} disabled={locked} onChange={(e) => set({ brandName: e.target.value })} className={control} />
                </label>
                <label className={fieldLabel}>예금주
                  <Input value={r.accountHolder} maxLength={100} disabled={locked} onChange={(e) => set({ accountHolder: e.target.value })} className={control} />
                </label>
                <label className={fieldLabel}>은행
                  <span className="relative block min-w-0">
                    <select value={r.bankName} disabled={locked} onChange={(e) => set({ bankName: e.target.value })} className={`${control} appearance-none pr-9`}>
                      <option value="">선택</option>
                      {r.bankName && !(BANK_LIST as readonly string[]).includes(r.bankName) && <option value={r.bankName}>{r.bankName}</option>}
                      {BANK_LIST.map((b) => <option key={b} value={b}>{b}</option>)}
                    </select>
                    <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-[var(--apple-secondary-label)]" />
                  </span>
                </label>
                <label className={fieldLabel}>사업자번호 (선택)
                  <Input value={formatBizNo(r.bizNo)} inputMode="numeric" maxLength={12} placeholder="000-00-00000" disabled={locked}
                    onChange={(e) => set({ bizNo: bizNoDigits(e.target.value) })} className={`${control} tabular-nums`} />
                </label>
                <label className={fieldLabel}>계좌번호
                  <Input value={r.accountNumber} inputMode="numeric" maxLength={40} disabled={locked}
                    onChange={(e) => set({ accountNumber: e.target.value })}
                    onBlur={() => !locked && patch(r.key, { accountNumber: cleanAccount(r.accountNumber) })} className={`${control} tabular-nums`} />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                <label className={fieldLabel}>금액 (원)
                  <Input value={r.amount} inputMode="numeric" disabled={locked}
                    onChange={(e) => set({ amount: e.target.value.replace(/[^\d,]/g, "") })} className={`${control} tabular-nums`} />
                  {Number.isFinite(amountNum) && amountNum > 0 && <span className="tabular-nums text-[var(--apple-label)]">{formatKRW(amountNum)}</span>}
                </label>
                <label className={fieldLabel}>메모 (선택)
                  <Textarea value={r.memo} maxLength={1800} rows={1} disabled={locked} onChange={(e) => set({ memo: e.target.value })}
                    className="min-h-11 rounded-xl text-base md:text-sm" />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <FilePicker label="정산서 (필수)" files={r.settlementFiles} disabled={locked}
                  onChange={(files) => set({ settlementFiles: files })} max={8} />
                <FilePicker label="통장사본 (선택)" files={r.bankFiles} disabled={locked}
                  onChange={(files) => set({ bankFiles: files })} max={2} />
              </div>
              {r.warnings && r.warnings.length > 0 && (
                <div className="rounded-xl bg-[color-mix(in_srgb,var(--apple-orange)_10%,transparent)] p-3">
                  <ul className="space-y-0.5 text-footnote text-[var(--apple-orange)]">{r.warnings.map((m) => <li key={m}>{m}</li>)}</ul>
                  <button type="button" onClick={() => patch(r.key, { warnings: undefined })}
                    className="mt-1 inline-flex min-h-11 items-center rounded-full px-3 text-footnote font-medium text-[var(--apple-label)] hover:bg-[var(--apple-tertiary-system-fill)]">확인했어요</button>
                </div>
              )}
              {r.errors && r.errors.length > 0 && (
                <ul role="alert" className="space-y-0.5 text-footnote text-[var(--apple-red)]">{r.errors.map((m) => <li key={m}>{m}</li>)}</ul>
              )}
              {r.message && !r.errors && (
                <p role="status" className={`text-footnote ${r.status === "done" ? "text-[var(--apple-secondary-label)]" : "text-[var(--apple-red)]"}`}>{r.message}</p>
              )}
              {r.linkWarning && <p className="text-footnote text-[var(--apple-orange)]">정산 연결 실패 — 관리자에게 알려주세요.</p>}
              {r.status === "attachment-failed" && !running && (
                <Button type="button" variant="outline" onClick={() => submitAll(r.key)} className="h-11 rounded-full px-4">
                  <Paperclip aria-hidden="true" />첨부만 다시
                </Button>
              )}
              {r.status === "done" && r.expenseId && (
                <Link href={`/expenses/${r.expenseId}`} className="inline-flex min-h-11 items-center text-footnote font-medium text-[var(--apple-blue)]">올린 요청 보기</Link>
              )}
            </li>
          );
        })}
      </ul>

      <Button type="button" variant="outline" onClick={addRow} disabled={running || rows.length >= MAX_ROWS} className="h-11 rounded-full px-4">
        <Plus aria-hidden="true" />행 추가
      </Button>

      <div className="glass fixed inset-x-0 bottom-0 z-30 mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 rounded-b-none p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:bottom-4 sm:rounded-[20px] sm:p-4">
        <p className="text-footnote text-[var(--apple-secondary-label)]">
          {active.length}건{doneCount > 0 && ` (완료 ${doneCount}건)`} · 합계 <span className="text-subheadline font-semibold tabular-nums text-[var(--apple-label)]">{formatKRW(total)}</span>
        </p>
        {isAdmin && doneCount > 0 && !running && (
          <Link href={`/expenses?view=settlements&company=${companyId}&month=${month}`} prefetch={false}
            target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-[var(--apple-blue)]">
            대량이체 대상 선택 ↗
          </Link>
        )}
        <Button type="button" onClick={() => submitAll()} disabled={!canSubmit} className="h-11 rounded-full px-6">
          {running ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Send aria-hidden="true" />}
          {running ? "올리는 중…" : "제출"}
        </Button>
      </div>
    </div>
  );
}

function FilePicker({ label, files, onChange, disabled, max }: { label: string; files: File[]; onChange: (f: File[]) => void; disabled: boolean; max: number }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="grid min-w-0 gap-1.5 text-footnote font-medium text-[var(--apple-secondary-label)]">
      <span>{label}</span>
      <label className={`inline-flex h-11 w-fit cursor-pointer items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] px-4 text-sm font-medium text-[var(--apple-label)] ${disabled ? "pointer-events-none opacity-50" : ""}`}>
        <Paperclip className="size-4" aria-hidden="true" />파일 선택
        <input type="file" multiple accept={ALLOWED_FILE_EXTENSIONS} disabled={disabled} className="sr-only"
          onChange={(e) => { const r = pickFiles(e.target.files, files, max); setError(r.error ?? null); onChange(r.files); e.target.value = ""; }} />
      </label>
      {files.length > 0 && (
        <ul className="space-y-1">
          {files.map((f, idx) => (
            <li key={`${f.name}-${idx}`} className="flex min-w-0 items-center justify-between gap-2 font-normal text-[var(--apple-label)]">
              <span className="min-w-0 truncate">{f.name}</span>
              {!disabled && (
                <button type="button" aria-label={`${f.name} 삭제`} onClick={() => onChange(files.filter((_, j) => j !== idx))}
                  className="flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--apple-secondary-label)] hover:bg-[var(--apple-tertiary-system-fill)]"><X className="size-3.5" aria-hidden="true" /></button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <span className="font-normal text-[var(--apple-red)]">{error}</span>}
    </div>
  );
}
