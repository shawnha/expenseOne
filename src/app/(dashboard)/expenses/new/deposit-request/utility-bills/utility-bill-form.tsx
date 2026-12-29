"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, FileUp, X } from "lucide-react";
import { toast } from "sonner";
import type { z } from "zod";
import { CompanySelector } from "@/components/forms/company-selector";
import { CategorySelectField } from "@/components/forms/category-select-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BANK_LIST } from "@/lib/banks";
import { readDocument } from "@/lib/ocr-client";
import {
  billDraftFromOcr, MAX_UTILITY_BILL_BYTES, MAX_UTILITY_BILLS, UTILITY_BILL_CATEGORY,
  utilityBillRequestSchema, type BillDraft, type BillFields,
} from "@/lib/utility-bills/draft";
import { formatKRW } from "@/lib/utils/expense-utils";
import { ALLOWED_FILE_EXTENSIONS, ALLOWED_MIME_TYPES } from "@/lib/validations/expense-form";
import { SettlementScanProgress } from "../../settlement/settlement-scan-progress";

type Company = { id: string; name: string; slug: string; currency: string };
type RequestData = z.output<typeof utilityBillRequestSchema>;
type Status = "queued" | "reading" | "review" | "submitting" | "submitted" | "unknown";
type Bill = BillDraft & {
  id: string;
  file: File;
  status: Status;
  confirmed: boolean;
  error?: string;
  submittedData?: RequestData;
};

const LABELS: Record<Status, string> = {
  queued: "읽기 대기", reading: "읽는 중", review: "확인 필요", submitting: "제출 중", submitted: "제출 완료", unknown: "등록 확인 필요",
};
const MAX_PARALLEL_OCR = 2;
const fieldClass = "grid min-w-0 gap-1.5 text-footnote font-medium text-[var(--apple-secondary-label)]";

export function UtilityBillForm({ companies, categories, userCompanyId }: {
  companies: Company[];
  categories: string[];
  userCompanyId: string | null;
}) {
  const [companyId, setCompanyId] = useState(() => companies.find((c) => c.id === userCompanyId)?.id ?? (companies.length === 1 ? companies[0].id : ""));
  const [category, setCategory] = useState(UTILITY_BILL_CATEGORY);
  const [rows, setRows] = useState<Bill[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const current = useRef<Bill[]>([]);
  const submitLock = useRef(false);
  const active = useRef(new Map<string, AbortController>());
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const controllers = active.current;
    return () => {
      alive.current = false;
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
    };
  }, []);

  useEffect(() => {
    if (!submitting) return;
    const warning = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warning);
    return () => window.removeEventListener("beforeunload", warning);
  }, [submitting]);

  function updateRows(update: (rows: Bill[]) => Bill[]) {
    if (!alive.current) return;
    current.current = update(current.current);
    setRows(current.current);
  }

  function patch(id: string, update: Partial<Bill>) {
    updateRows((list) => list.map((row) => row.id === id ? { ...row, ...update } : row));
  }

  function resetConfirmation() {
    updateRows((list) => list.map((row) => row.status === "review" ? { ...row, confirmed: false, error: undefined } : row));
  }

  function pumpOcr() {
    if (!alive.current) return;
    for (const row of current.current.filter((item) => item.status === "queued").slice(0, MAX_PARALLEL_OCR - active.current.size)) {
      const controller = new AbortController();
      active.current.set(row.id, controller);
      patch(row.id, { status: "reading" });
      void readDocument(row.file, controller.signal, "utility-bill").then((result) => {
        if (!controller.signal.aborted) patch(row.id, { ...billDraftFromOcr(row.file.name, result?.fields), status: "review" });
      }).finally(() => {
        active.current.delete(row.id);
        pumpOcr();
      });
    }
  }

  function addFiles(files: FileList | null) {
    if (!files || submitLock.current) return;
    const next = [...current.current];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      if (next.length === MAX_UTILITY_BILLS) { errors.push(`고지서는 한 번에 ${MAX_UTILITY_BILLS}개까지 올릴 수 있어요.`); break; }
      if (!(ALLOWED_MIME_TYPES as readonly string[]).includes(file.type) || file.size === 0 || file.size > MAX_UTILITY_BILL_BYTES) {
        errors.push(`${file.name} · 4MB 이하 PDF 또는 이미지 파일을 선택해주세요.`);
        continue;
      }
      if (next.some((row) => row.file.name === file.name && row.file.size === file.size && row.file.lastModified === file.lastModified)) {
        errors.push(`${file.name} · 이미 추가한 파일입니다.`);
        continue;
      }
      next.push({ id: crypto.randomUUID(), file, status: "queued", confirmed: false, ...billDraftFromOcr(file.name) });
    }
    updateRows(() => next);
    for (const error of errors.slice(0, 3)) toast.warning(error);
    pumpOcr();
  }

  function submitRows(retry?: Bill) {
    if (submitLock.current) return;
    const options = retry ? [retry] : current.current.filter((r) => r.status === "review" && r.confirmed && !r.blocked);
    if (options.length === 0) return;
    const jobs: { bill: Bill; data: RequestData }[] = [];
    for (const bill of options) {
      if (retry && bill.submittedData) { jobs.push({ bill, data: bill.submittedData }); continue; }
      const rawAmount = bill.fields.amount.trim().replaceAll(",", "");
      const parsed = utilityBillRequestSchema.safeParse({
        ...bill.fields, companyId, category, dueDate: bill.fields.dueDate || null,
        amount: /^\d+$/.test(rawAmount) ? Number(rawAmount) : 0,
      });
      if (parsed.success) jobs.push({ bill, data: parsed.data });
      else patch(bill.id, { error: parsed.error.issues[0].message });
    }
    if (jobs.length !== options.length) { toast.error("각 고지서의 입력 항목을 확인해주세요."); return; }

    submitLock.current = true;
    setSubmitting(true);
    void (async () => {
      let done = 0;
      for (const { bill, data } of jobs) {
        if (!alive.current) break;
        patch(bill.id, { status: "submitting", submittedData: data, error: undefined });
        const body = new FormData();
        body.append("file", bill.file);
        body.append("requestId", bill.id);
        body.append("data", JSON.stringify(data));
        try {
          const response = await fetch("/api/expenses/utility-bill", { method: "POST", body, redirect: "error" });
          const result = await response.json().catch(() => null);
          if (response.ok && result?.data?.id === bill.id) {
            patch(bill.id, { status: "submitted" });
            done++;
            continue;
          }
          if (response.status >= 400 && response.status < 500) {
            const error = result?.error?.message ?? "등록하지 못했습니다. 다시 확인해주세요.";
            patch(bill.id, retry ? { status: "unknown", error } : { status: "review", confirmed: false, submittedData: undefined, error });
            continue;
          }
        } catch {
          // 응답이 유실될 수 있어, 재시도 때 같은 요청 번호·납부 정보를 사용한다.
        }
        patch(bill.id, { status: "unknown", error: "등록 결과를 받지 못했습니다. 같은 요청으로 다시 확인할 수 있어요." });
      }
      if (alive.current) {
        if (done === jobs.length) toast.success(`입금요청 ${done}건을 제출했습니다.`);
        else toast.warning(`${done}건 제출 완료. 나머지 고지서의 안내를 확인해주세요.`);
      }
    })().finally(() => {
      submitLock.current = false;
      if (alive.current) setSubmitting(false);
    });
  }

  const reading = rows.filter((r) => r.status === "reading").length;
  const queued = rows.filter((r) => r.status === "queued").length;
  const ready = rows.filter((r) => r.status === "review" && r.confirmed && !r.blocked);
  const sent = rows.filter((r) => r.status === "submitted").length;
  const total = ready.reduce((sum, row) => sum + (Number(row.fields.amount.replaceAll(",", "")) || 0), 0);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="flex items-center gap-3">
        <Link href="/expenses/new/deposit-request" aria-label="입금요청으로 돌아가기" className="grid size-11 shrink-0 place-items-center rounded-full glass-subtle"><ArrowLeft className="size-4" aria-hidden="true" /></Link>
        <div>
          <h1 className="text-title3 text-[var(--apple-label)]">전기요금 고지서 여러 건</h1>
          <p className="mt-1 text-footnote text-[var(--apple-secondary-label)]">층별 고지서를 올리고, 확인한 건을 각각 입금요청으로 제출하세요.</p>
        </div>
      </header>

      <fieldset disabled={submitting} className="glass space-y-4 p-4 sm:p-5">
        <div>
          <p className="mb-2 text-footnote font-medium text-[var(--apple-secondary-label)]">공통 법인</p>
          {companies.length === 1 ? <p className="text-sm font-medium">{companies[0].name}</p> : (
            <CompanySelector initialCompanies={companies} value={companyId} userCompanyId={userCompanyId} onChange={(id) => {
              if (id === companyId) return;
              setCompanyId(id);
              resetConfirmation();
            }} />
          )}
        </div>
        <CategorySelectField companyId={companyId} value={category} myCategories={[...new Set([UTILITY_BILL_CATEGORY, ...categories])]} onChange={(value) => { setCategory(value); resetConfirmation(); }} />
      </fieldset>

      <label
        className="flex min-h-28 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-[var(--apple-separator)] px-4 py-3 text-center transition-colors hover:border-[var(--apple-blue)] focus-within:ring-2 focus-within:ring-[var(--apple-blue)]"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => { event.preventDefault(); addFiles(event.dataTransfer.files); }}
      >
        <FileUp className="size-5 text-[var(--apple-blue)]" aria-hidden="true" />
        <span className="text-sm font-semibold text-[var(--apple-label)]">고지서 파일 선택 또는 끌어놓기</span>
        <span className="text-xs text-[var(--apple-secondary-label)]">납부 건별로 파일 1개 · PDF 또는 이미지 · 파일당 4MB · 최대 {MAX_UTILITY_BILLS}개</span>
        <input type="file" multiple accept={ALLOWED_FILE_EXTENSIONS} disabled={submitting} className="sr-only" onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />
      </label>

      <SettlementScanProgress total={rows.length} reading={reading} queued={queued} documentLabel="고지서" />

      {rows.map((row) => (
        <BillRow key={row.id} row={row} submitting={submitting}
          onPatch={(update) => patch(row.id, update)}
          onRemove={() => {
            active.current.get(row.id)?.abort();
            updateRows((list) => list.filter((item) => item.id !== row.id));
          }}
          onRetry={() => submitRows(row)}
        />
      ))}

      {rows.length > 0 && (
        <div className="glass flex flex-wrap items-center justify-between gap-3 p-4">
          <p role="status" className="text-sm tabular-nums text-[var(--apple-label)]">
            확인 {ready.length}건{ready.length > 0 ? ` · ${formatKRW(total)}` : ""} · 제출 완료 {sent}건
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {sent > 0 && <Link href="/expenses" className="px-2 py-2 text-sm font-medium text-[var(--apple-blue)]">비용 목록</Link>}
            <Button type="button" size="lg" disabled={!companyId || !category.trim() || ready.length === 0 || submitting} onClick={() => submitRows()}>
              {submitting ? "제출 중…" : `확인한 ${ready.length}건 제출`}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function BillRow({ row, submitting, onPatch, onRemove, onRetry }: {
  row: Bill;
  submitting: boolean;
  onPatch: (update: Partial<Bill>) => void;
  onRemove: () => void;
  onRetry: () => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const editable = row.status === "review" && !row.blocked && !submitting;
  const pendingOcr = row.status === "queued" || row.status === "reading";
  const setFields = (patch: Partial<BillFields>) => onPatch({ fields: { ...row.fields, ...patch }, confirmed: false, error: undefined });

  useEffect(() => {
    const url = URL.createObjectURL(row.file);
    setPreview(url); // eslint-disable-line react-hooks/set-state-in-effect
    return () => URL.revokeObjectURL(url);
  }, [row.file]);

  return (
    <section aria-label={row.file.name} className="glass space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 break-words text-sm font-semibold text-[var(--apple-label)]">{row.file.name}</h2>
        <span className={`glass-badge ${row.status === "submitted" ? "glass-badge-green" : "glass-badge-gray"}`}>
          {row.confirmed && row.status === "review" ? "확인 완료" : LABELS[row.status]}
        </span>
        {preview && <a href={preview} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center px-2 text-sm font-medium text-[var(--apple-blue)]">원본 보기</a>}
        {!row.submittedData && <Button type="button" variant="ghost" size="icon-lg" disabled={submitting} aria-label={`${row.file.name} 제거`} onClick={onRemove}><X className="size-4" aria-hidden="true" /></Button>}
      </div>
      {!pendingOcr && row.warning && row.status === "review" && <p className="text-footnote text-[var(--apple-secondary-label)]">{row.warning}</p>}
      {row.error && <p role="alert" className="text-footnote text-[var(--apple-red)]">{row.error}</p>}
      {row.status === "unknown" && <Button type="button" variant="outline" disabled={submitting} onClick={onRetry}>같은 요청 다시 확인</Button>}
      {row.status === "submitted" && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{row.fields.title} · {formatKRW(Number(row.fields.amount.replaceAll(",", "")))}</span>
          <Link href={`/expenses/${row.id}`} className="font-medium text-[var(--apple-blue)]">입금요청 상세</Link>
        </div>
      )}
      {!pendingOcr && !row.blocked && row.status === "review" && (
        <fieldset disabled={!editable} className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className={`${fieldClass} sm:col-span-2 lg:col-span-1`}>입금요청 제목 (층·호실)
            <Input value={row.fields.title} maxLength={200} onChange={(e) => setFields({ title: e.target.value })} />
          </label>
          <label className={fieldClass}>납부금액 (원)
            <Input value={row.fields.amount} inputMode="numeric" maxLength={16} onChange={(e) => setFields({ amount: e.target.value })} />
          </label>
          <label className={fieldClass}>납부기한
            <Input type="date" value={row.fields.dueDate} onChange={(e) => setFields({ dueDate: e.target.value })} />
          </label>
          {row.accounts.length > 1 && (
            <div className={`${fieldClass} sm:col-span-2 lg:col-span-3`}>
              <label htmlFor={`${row.id}-account-choice`}>고지서의 납부 계좌 선택</label>
              <select id={`${row.id}-account-choice`} className="glass-input h-11 min-w-0 rounded-xl px-3" value={row.accounts.findIndex((account) => account.bankName === row.fields.bankName && account.accountNumber === row.fields.accountNumber)} onChange={(e) => {
                const account = row.accounts[Number(e.target.value)];
                if (account) setFields(account);
                else setFields({ bankName: "", accountNumber: "", accountHolder: "" });
              }}>
                <option value={-1}>은행·계좌를 선택하거나 직접 입력</option>
                {row.accounts.map((account, index) => <option key={`${account.bankName}:${account.accountNumber}`} value={index}>{account.bankName} · {account.accountNumber}</option>)}
              </select>
            </div>
          )}
          <div className={fieldClass}>
            <label htmlFor={`${row.id}-bank`}>은행</label>
            <select id={`${row.id}-bank`} className="glass-input h-10 min-w-0 rounded-xl px-3" value={row.fields.bankName} onChange={(e) => setFields({ bankName: e.target.value, accountNumber: "", accountHolder: "" })}>
              <option value="">은행 선택</option>
              {BANK_LIST.map((bank) => <option key={bank} value={bank}>{bank}</option>)}
            </select>
          </div>
          <label className={fieldClass}>납부 계좌번호
            <Input value={row.fields.accountNumber} inputMode="numeric" maxLength={30} onChange={(e) => setFields({ accountNumber: e.target.value })} />
          </label>
          <label className={fieldClass}>예금주
            <Input value={row.fields.accountHolder} maxLength={100} onChange={(e) => setFields({ accountHolder: e.target.value })} />
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--apple-label)] sm:col-span-2 lg:col-span-3">
            <input type="checkbox" className="size-4 accent-[var(--apple-blue)]" checked={row.confirmed} onChange={(e) => onPatch({ confirmed: e.target.checked })} />
            고지서의 납부금액과 기한, 계좌를 확인했습니다
          </label>
        </fieldset>
      )}
    </section>
  );
}
