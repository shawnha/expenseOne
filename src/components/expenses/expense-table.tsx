"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useCallback, useMemo } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SwipeableGroup, SwipeableRow, type SwipeAction } from "@/components/ui/swipeable-row";
import { getCategoryLabel, formatExpenseAmount, formatKRW } from "@/lib/utils/expense-utils";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { downloadTransfer } from "./download-transfer";
import type { TransferPreview } from "@/lib/settlement-batch/selected-transfer";
import { Download, BellRing, Pencil, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AdminQuickEditDialog } from "@/components/expenses/admin-quick-edit-dialog";
import { PrePaidBadge } from "@/components/expenses/pre-paid-badge";
import { WithholdingBadge } from "@/components/expenses/withholding-badge";
import { CompanyBadge } from "@/components/companies/company-badge";
import type { RemainingPaymentDateLabels } from "@/lib/db/remaining-payment-dates";
import type { ExpenseType, ExpenseStatus } from "@/types";

interface ExpenseRow {
  transfer?: TransferPreview;
  id: string;
  type: ExpenseType;
  status: ExpenseStatus;
  title: string;
  amount: number;
  currency?: string | null;
  amountOriginal?: number | null;
  category: string;
  createdAt: string;
  submitter: {
    id: string;
    name: string;
  } | null;
  isUrgent?: boolean;
  autoClassified?: boolean;
  companyName?: string | null;
  companySlug?: string | null;
  isPrePaid?: boolean;
  prePaidPercentage?: number | null;
  prePaidFixedAmount?: number | null;
  /** 제출자가 원천징수 3.3% 를 체크했나 — 체크했으면 amount 가 실지급액이다. */
  hasFreelancerWithholding?: boolean;
  remainingPaymentRequested?: boolean;
  remainingPaymentApproved?: boolean;
  remainingPaymentDates?: RemainingPaymentDateLabels | null;
  /** 입금 기일("yyyy-mm-dd") — 처리 대기 칸에서만 보여 준다. */
  dueDate?: string | null;
  /** 묶음의 대표 줄이면 묶음 정보(제목·건수·합계). 눌러서 묶음 안 비용을 펼쳐 본다. */
  bundle?: { id: string; title: string; count: number; total: number } | null;
}

/** 지금 보는 목록 주소에 ?bundle=id 를 붙인 주소(법인 보기 등 view 는 유지) */
function useBundleHref() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const view = searchParams.get("view");
  return useCallback(
    (bundleId: string) => `${pathname}?${view ? `view=${encodeURIComponent(view)}&` : ""}bundle=${bundleId}`,
    [pathname, view],
  );
}

function BundleBadge({ count }: { count: number }) {
  return <span className="glass-badge glass-badge-blue shrink-0">묶음 {count}건</span>;
}

// 부분 선지급 입금요청은 '승인'만으로 후지급 완료 여부를 알 수 없어 별도 배지로 표시.
// 3단계로 나눈다 — 요청 전(대기)은 관리자가 할 일이 없고, 요청됨은 승인이 필요하다.
// 예전엔 둘 다 "후지급 대기" 주황이라 요청이 왔는지 목록에서 알 수 없었다.
function RemainingPaymentBadge({ expense, isMine = false }: { expense: ExpenseRow; isMine?: boolean }) {
  if (
    expense.type !== "DEPOSIT_REQUEST" ||
    !expense.isPrePaid ||
    expense.prePaidPercentage == null ||
    expense.prePaidPercentage >= 100 ||
    expense.status !== "APPROVED"
  ) {
    return null;
  }
  if (expense.remainingPaymentApproved) {
    const date = expense.remainingPaymentDates?.approvedOn;
    return (
      <span className="glass-badge glass-badge-green shrink-0" title={date ? `후지급 승인일 ${date}` : undefined}>
        {date ? `후지급 승인 · ${date.slice(5).replace("-", ".")}` : "후지급 완료"}
      </span>
    );
  }
  if (expense.remainingPaymentRequested) {
    return (
      <span className="glass-badge glass-badge-orange shrink-0 inline-flex items-center gap-1 font-semibold">
        <BellRing className="size-3" aria-hidden="true" />
        {expense.remainingPaymentDates?.requestedOn
          ? `후지급 요청 · ${expense.remainingPaymentDates.requestedOn.slice(5).replace("-", ".")}`
          : "후지급 요청"}
      </span>
    );
  }
  // 제출자 본인에게는 "해야 할 일"로 보이게 한다. 남의 행(관리자 화면)은 할 일이 없어 회색.
  if (isMine) {
    return <span className="glass-badge glass-badge-blue shrink-0">후지급 요청 필요</span>;
  }
  return <span className="glass-badge glass-badge-gray shrink-0">후지급 대기</span>;
}

interface ExpenseTableProps {
  expenses: ExpenseRow[];
  showSubmitter?: boolean;
  isAdmin?: boolean;
  readOnly?: boolean;
  /** 현재 로그인 사용자 id — 본인 행의 후지급 배지를 "요청 필요"로 보여주는 데 쓴다. */
  currentUserId?: string;
  /** 입금 기일 칸을 보여 준다(목록 위 처리 대기 칸). */
  showDueDate?: boolean;
}

const TYPE_LABELS: Record<ExpenseType, { label: string; className: string }> = {
  CORPORATE_CARD: {
    label: "법카사용",
    className: "glass-badge glass-badge-blue",
  },
  DEPOSIT_REQUEST: {
    label: "입금요청",
    className: "glass-badge glass-badge-orange",
  },
  REFUND: {
    label: "반품",
    className: "glass-badge glass-badge-red",
  },
};

const STATUS_LABELS: Record<ExpenseStatus, { label: string; className: string }> = {
  SUBMITTED: {
    label: "제출",
    className: "glass-badge glass-badge-blue",
  },
  APPROVED: {
    label: "승인",
    className: "glass-badge glass-badge-green",
  },
  REJECTED: {
    label: "반려",
    className: "glass-badge glass-badge-red",
  },
  CANCELLED: {
    label: "취소",
    className: "glass-badge glass-badge-gray",
  },
};

const todayKST = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());

/** 입금 기일. 지났으면 빨강. 서버(UTC)와 브라우저가 같은 날로 보도록 한국 날짜 문자열끼리 비교한다. */
function DueDateLabel({ dueDate }: { dueDate?: string | null }) {
  if (!dueDate) return <span className="text-[var(--apple-secondary-label)]">기일 없음</span>;
  const overdue = dueDate < todayKST();
  return (
    <span className={cn("tabular-nums", overdue ? "font-medium text-[var(--apple-red)]" : "text-[var(--apple-label)]")}>
      {dueDate.replace(/-/g, ".")}
      {overdue && " 지남"}
    </span>
  );
}

function formatDateKR(dateStr: string): string {
  const d = new Date(dateStr);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}.${month}.${day}`;
}

export function ExpenseTable({ expenses, showSubmitter = false, isAdmin = false, readOnly = false, currentUserId, showDueDate = false }: ExpenseTableProps) {
  const router = useRouter();
  const bundleHref = useBundleHref();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editExpense] = useState<ExpenseRow | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  // 일괄 승인 확인 다이얼로그. 예전엔 네이티브 confirm()이라 '알림 보내지 않기'
  // 같은 옵션을 넣을 자리가 없었다(승인 대기 화면과 동작이 갈렸다).
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkSkipNotification, setBulkSkipNotification] = useState(false);

  // ── Bulk approve state (admin only, deposit-request SUBMITTED only) ──
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkApproving, setBulkApproving] = useState(false);

  const approvable = useMemo(
    () => expenses.filter(
      (e) => e.type === "DEPOSIT_REQUEST" && e.status === "SUBMITTED",
    ),
    [expenses],
  );
  const approvableIds = useMemo(
    () => new Set(approvable.map((e) => e.id)),
    [approvable],
  );

  const allApprovableSelected =
    approvable.length > 0 && approvable.every((e) => selectedIds.has(e.id));

  const toggleOne = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    setSelectedIds((prev) => {
      if (approvable.every((e) => prev.has(e.id))) {
        const next = new Set(prev);
        for (const e of approvable) next.delete(e.id);
        return next;
      }
      const next = new Set(prev);
      for (const e of approvable) next.add(e.id);
      return next;
    });
  }, [approvable]);

  const selected = useMemo(() => approvable.filter(e => selectedIds.has(e.id)), [approvable, selectedIds]);
  const selectedCount = selected.length;
  const selectedTotal = selected.reduce((sum, e) => sum + e.amount, 0);
  const [downloading, setDownloading] = useState(false);

  async function exportSelected() {
    if (!selectedCount || downloading || bulkApproving) return;
    const problem = selected.find(e => e.bundle || !e.transfer || e.transfer.reason);
    if (problem) {
      const reason = problem.bundle ? "묶음을 열어 개별 요청을 선택하세요" : problem.transfer?.reason ?? "법인 정보 확인 필요";
      toast.error(`${problem.title} · ${reason}. 해당 건을 제외하거나 수정해 주세요.`, { duration: 8000 });
      return;
    }
    const first = selected[0].transfer!;
    if (selected.some(e => e.transfer?.companyId !== first.companyId)) {
      toast.error("한 번에 한 법인의 요청만 선택해 주세요.");
      return;
    }
    setDownloading(true);
    try {
      await downloadTransfer({
        scope: "pending", company: first.companyId, receiver: first.companyName.slice(0, 10),
        selected: selected.map(e => ({ id: e.id, version: e.transfer!.version })),
      }, `${first.companyName}_입금요청_${todayKST()}_${selectedCount}건_대량이체.xls`);
      toast.success(`${selectedCount}건 대량이체 파일을 받았습니다. 승인과 송금은 별도입니다.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "파일 생성 실패");
    } finally {
      setDownloading(false);
    }
  }

  const handleBulkApprove = useCallback(async () => {
    if (selectedCount === 0 || bulkApproving) return;
    setBulkApproving(true);
    try {
      const res = await fetch("/api/expenses/bulk-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          expenseIds: selected.map(e => e.id),
          skipNotification: bulkSkipNotification,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error?.message ?? "승인 실패");
      }
      const { success, failed, errors } = json?.data ?? {};
      if (failed && failed > 0) {
        toast.warning(`${success}건 승인, ${failed}건 실패`);
        if (errors?.length) console.error("[bulk-approve errors]", errors);
      } else {
        toast.success(`${success}건 일괄 승인 완료`);
      }
      setSelectedIds(new Set());
      setBulkConfirmOpen(false);
      setBulkSkipNotification(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "승인 요청에 실패했습니다.");
    } finally {
      setBulkApproving(false);
    }
  }, [selected, selectedCount, bulkApproving, bulkSkipNotification, router]);

  const handleAdminDelete = useCallback(async (expenseId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirmId !== expenseId) {
      setConfirmId(expenseId);
      return;
    }
    setDeletingId(expenseId);
    try {
      const res = await fetch(`/api/expenses/${expenseId}`, { method: "DELETE" });
      if (res.ok) {
        toast.success("삭제되었습니다.");
        router.refresh();
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error?.message ?? "삭제에 실패했습니다.");
      }
    } catch {
      toast.error("요청 중 오류가 발생했습니다.");
    } finally {
      setDeletingId(null);
      setConfirmId(null);
    }
  }, [confirmId, router]);

  const handleQuickEdit = useCallback((expense: ExpenseRow) => {
    router.push(`/expenses/${expense.id}/edit`);
  }, [router]);

  return (
    <>
      {/* Bulk action toolbar — admin only, only shown when at least one
          deposit request is in SUBMITTED state on this page. Sticks to the
          top-left of the expense table area without taking over layout. */}
      {isAdmin && approvable.length > 0 && (
        <div className="hidden lg:flex flex-wrap gap-2 items-center justify-between glass px-4 py-2.5 mb-3 rounded-xl">
          <label className="flex items-center gap-2 text-sm text-[var(--apple-label)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allApprovableSelected}
              disabled={downloading || bulkApproving}
              onChange={toggleAll}
              className="size-4 accent-[var(--apple-blue)] cursor-pointer"
            />
            <span>
              승인 대기 입금요청 {approvable.length}건
              {selectedCount > 0 && (
                <span className="ml-2 text-[var(--apple-secondary-label)]">
                  · {selectedCount}건 선택 / {selectedTotal.toLocaleString()}원
                </span>
              )}
            </span>
          </label>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={exportSelected} disabled={!selectedCount || bulkApproving || downloading}
              title="선택한 입금요청을 우리은행용 XLS로 저장합니다. 승인 또는 송금은 처리되지 않습니다."
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--apple-blue)] px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-40">
              <Download className="size-4" aria-hidden="true" />
              {downloading ? "생성 중…" : "대량이체 파일 (.xls)"}
            </button>
            <button
              type="button"
              onClick={() => setBulkConfirmOpen(true)}
              disabled={selectedCount === 0 || bulkApproving || downloading}
              className={cn(
                "px-4 py-1.5 rounded-full text-sm font-semibold transition-colors apple-press",
                selectedCount === 0 || bulkApproving
                  ? "bg-[var(--apple-fill)] text-[var(--apple-tertiary-label)] cursor-not-allowed"
                  : "bg-[var(--apple-green)] text-white hover:bg-[color-mix(in_srgb,var(--apple-green)_85%,black)]",
              )}
            >
              {bulkApproving ? "승인 중..." : `선택 일괄 승인${selectedCount > 0 ? ` (${selectedCount})` : ""}`}
            </button>
          </div>
        </div>
      )}

      {/* Desktop table */}
      <div className="hidden lg:block glass p-4 overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              {isAdmin && approvable.length > 0 && (
                <TableHead className="w-[40px] pl-2">
                  <input
                    type="checkbox"
                    aria-label="전체 선택"
                    checked={allApprovableSelected}
                    disabled={downloading || bulkApproving}
                    onChange={toggleAll}
                    className="size-4 accent-[var(--apple-blue)] cursor-pointer"
                  />
                </TableHead>
              )}
              <TableHead className="min-w-[140px]">제목</TableHead>
              <TableHead className="w-[80px]">유형</TableHead>
              <TableHead className="w-[120px] text-right pr-6">금액</TableHead>
              <TableHead className="w-[100px]">카테고리</TableHead>
              <TableHead className="w-[72px]">상태</TableHead>
              {showDueDate && <TableHead className="w-[110px]">입금 기일</TableHead>}
              <TableHead className="w-[100px]">제출일</TableHead>
              {showSubmitter && <TableHead className="w-[80px]">제출자</TableHead>}
              {showSubmitter && <TableHead className="w-[100px]">회사</TableHead>}
              {isAdmin && <TableHead className="text-center w-[100px]">작업</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {expenses.map((expense) => {
              const typeInfo = TYPE_LABELS[expense.type];
              const statusInfo = STATUS_LABELS[expense.status];
              const canAdminDelete = ["SUBMITTED", "CANCELLED", "APPROVED"].includes(expense.status);
              const bundle = expense.bundle ?? null;
              const rowHref = bundle ? bundleHref(bundle.id) : `/expenses/${expense.id}`;
              return (
                <TableRow
                  key={expense.id}
                  className="cursor-pointer hover:bg-[rgba(0,0,0,0.03)] dark:hover:bg-[rgba(255,255,255,0.05)] transition-colors"
                  onClick={() => router.push(rowHref)}
                  tabIndex={0}
                  aria-label={bundle ? `${bundle.title} 묶음 ${bundle.count}건 펼쳐 보기` : `${expense.title} 상세 보기`}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      router.push(rowHref);
                    }
                  }}
                >
                  {isAdmin && approvable.length > 0 && (
                    <TableCell className="w-[40px] pl-2" onClick={(e) => e.stopPropagation()}>
                      {approvableIds.has(expense.id) ? (
                        <input
                          type="checkbox"
                          aria-label={`${expense.title} 선택`}
                          checked={selectedIds.has(expense.id)}
                          disabled={downloading || bulkApproving}
                          onChange={() => toggleOne(expense.id)}
                          className="size-4 accent-[var(--apple-blue)] cursor-pointer"
                        />
                      ) : (
                        <span className="inline-block size-4" aria-hidden="true" />
                      )}
                    </TableCell>
                  )}
                  <TableCell className="font-medium max-w-[200px] text-[var(--apple-label)]">
                    <span className={cn("flex items-center gap-1.5", readOnly && "flex-wrap")}>
                      <span className={readOnly ? "min-w-0 whitespace-normal break-words" : "truncate"}>{bundle ? bundle.title : expense.title}</span>
                      {bundle && <BundleBadge count={bundle.count} />}
                      {expense.isUrgent && <span className="glass-badge glass-badge-red shrink-0">긴급</span>}
                      <PrePaidBadge isPrePaid={expense.isPrePaid} percentage={expense.prePaidPercentage} fixedAmount={expense.prePaidFixedAmount} />
                      <WithholdingBadge applied={expense.hasFreelancerWithholding} />
                      {expense.autoClassified && <span className="glass-badge glass-badge-blue shrink-0">자동분류</span>}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className={typeInfo.className}>{typeInfo.label}</span>
                  </TableCell>
                  <TableCell
                    className={`text-right tabular-nums font-medium pr-6 ${
                      expense.type === "REFUND" ? "text-[var(--apple-red)]" : "text-[var(--apple-label)]"
                    }`}
                  >
                    {bundle ? (
                      formatKRW(bundle.total)
                    ) : (
                      <>
                        {expense.type === "REFUND" && "-"}
                        {formatExpenseAmount(expense.amount, expense.currency, expense.amountOriginal)}
                      </>
                    )}
                  </TableCell>
                  <TableCell className="text-[var(--apple-secondary-label)]">
                    {getCategoryLabel(expense.category)}
                  </TableCell>
                  <TableCell>
                    <span className="flex items-center gap-1.5">
                      <span className={statusInfo.className}>{statusInfo.label}</span>
                      <RemainingPaymentBadge expense={expense} isMine={!!currentUserId && expense.submitter?.id === currentUserId} />
                    </span>
                  </TableCell>
                  {showDueDate && (
                    <TableCell>
                      <DueDateLabel dueDate={expense.dueDate} />
                    </TableCell>
                  )}
                  <TableCell className="text-[var(--apple-secondary-label)]">
                    {formatDateKR(expense.createdAt)}
                  </TableCell>
                  {showSubmitter && (
                    <TableCell className="text-[var(--apple-secondary-label)]">{expense.submitter?.name ?? "-"}</TableCell>
                  )}
                  {showSubmitter && (
                    <TableCell>
                      {expense.companyName && expense.companySlug ? (
                        <CompanyBadge name={expense.companyName} slug={expense.companySlug} />
                      ) : (
                        <span className="text-xs text-[var(--apple-tertiary-label)]">-</span>
                      )}
                    </TableCell>
                  )}
                  {isAdmin && (
                    <TableCell className="text-center w-[100px]">
                      {!bundle && <div className="flex items-center justify-center gap-1">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleQuickEdit(expense);
                          }}
                          className="px-2.5 py-1 text-xs font-medium rounded-full text-[var(--apple-orange)] hover:bg-[rgba(255,149,0,0.1)] transition-colors apple-press"
                        >
                          수정
                        </button>
                        {canAdminDelete && (
                          <button
                            onClick={(e) => handleAdminDelete(expense.id, e)}
                            disabled={deletingId === expense.id}
                            className={cn(
                              "px-2.5 py-1 text-xs font-medium rounded-full transition-colors apple-press",
                              confirmId === expense.id
                                ? "bg-[var(--apple-red)] text-white hover:bg-[color-mix(in_srgb,var(--apple-red)_85%,black)]"
                                : "text-[var(--apple-red)] hover:bg-[rgba(255,59,48,0.1)]"
                            )}
                            onBlur={() => setConfirmId(null)}
                          >
                            {deletingId === expense.id ? "..." : confirmId === expense.id ? "확인" : "삭제"}
                          </button>
                        )}
                      </div>}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {/* Mobile cards */}
      <SwipeableGroup>
        <div className="flex flex-col gap-3 lg:hidden">
          {expenses.map((expense) => (
            <MobileExpenseCard
              key={expense.id}
              expense={expense}
              showSubmitter={showSubmitter}
              isAdmin={isAdmin}
              readOnly={readOnly}
              currentUserId={currentUserId}
              showDueDate={showDueDate}
              onQuickEdit={handleQuickEdit}
            />
          ))}
        </div>
      </SwipeableGroup>

      {/* Admin quick edit dialog */}
      {isAdmin && (
        <AdminQuickEditDialog
          expense={editExpense}
          open={editDialogOpen}
          onOpenChange={setEditDialogOpen}
        />
      )}

      {/* 일괄 승인 확인 — 승인 대기 화면과 같은 옵션을 제공한다 */}
      <Dialog
        open={bulkConfirmOpen}
        onOpenChange={(open) => {
          if (!open && !bulkApproving) {
            setBulkConfirmOpen(false);
            setBulkSkipNotification(false);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>일괄 승인 확인</DialogTitle>
            <DialogDescription>
              {selectedCount}건 ({selectedTotal.toLocaleString()}원)을 모두
              승인하시겠습니까?
            </DialogDescription>
          </DialogHeader>

          <label className="flex items-start gap-2.5 rounded-xl bg-[var(--apple-secondary-system-background)] p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={bulkSkipNotification}
              onChange={(e) => setBulkSkipNotification(e.target.checked)}
              disabled={bulkApproving}
              className="mt-0.5 size-4 shrink-0 accent-[var(--apple-blue)]"
            />
            <span className="text-[13px] leading-relaxed">
              <span className="font-medium text-[var(--apple-label)]">알림 보내지 않기</span>
              <span className="block text-[var(--apple-secondary-label)]">
                요청자 알림·푸시·Slack을 모두 건너뜁니다. 이미 입금을 마치고
                밀린 건을 정리할 때 사용하세요.
              </span>
            </span>
          </label>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setBulkConfirmOpen(false); setBulkSkipNotification(false); }}
              disabled={bulkApproving}
              className="rounded-full"
            >
              취소
            </Button>
            <Button
              onClick={handleBulkApprove}
              disabled={bulkApproving}
              className="rounded-full bg-[var(--apple-green)] hover:bg-[color-mix(in_srgb,var(--apple-green)_85%,black)]"
            >
              {bulkApproving ? "승인 중..." : `${selectedCount}건 승인`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ---------------------------------------------------------------------------
// Mobile Card using SwipeableRow
// ---------------------------------------------------------------------------

function MobileExpenseCard({
  expense,
  showSubmitter,
  isAdmin,
  readOnly,
  currentUserId,
  showDueDate,
  onQuickEdit,
}: {
  expense: ExpenseRow;
  showSubmitter: boolean;
  isAdmin: boolean;
  readOnly: boolean;
  currentUserId?: string;
  showDueDate: boolean;
  onQuickEdit: (expense: ExpenseRow) => void;
}) {
  const router = useRouter();
  const bundleHref = useBundleHref();
  const bundle = expense.bundle ?? null;
  const typeInfo = TYPE_LABELS[expense.type];
  const statusInfo = STATUS_LABELS[expense.status];

  const canDelete = ["SUBMITTED", "CANCELLED", "APPROVED"].includes(expense.status);

  const actions: SwipeAction[] = useMemo(() => {
    const result: SwipeAction[] = [];
    // 묶음 줄은 고치기·지우기 없이 펼쳐 본 뒤 건별로 한다.
    if (readOnly || bundle) return result;

    if (isAdmin) {
      // Admin: swipe shows edit (quick popup) and delete
      result.push({
        key: "edit",
        icon: <Pencil className="size-5" strokeWidth={2} />,
        label: "수정",
        color: "var(--apple-orange)",
        activeColor: "color-mix(in srgb, var(--apple-orange) 85%, black)",
        onAction: () => onQuickEdit(expense),
      });
    } else {
      // Member: swipe shows edit (navigate to edit page)
      const canEdit = ["SUBMITTED", "APPROVED"].includes(expense.status);
      if (canEdit) {
        result.push({
          key: "edit",
          icon: <Pencil className="size-5" strokeWidth={2} />,
          label: "수정",
          color: "var(--apple-orange)",
          activeColor: "color-mix(in srgb, var(--apple-orange) 85%, black)",
          onAction: () => router.push(`/expenses/${expense.id}/edit`),
        });
      }
    }

    if (canDelete) {
      result.push({
        key: "delete",
        icon: <Trash2 className="size-5" strokeWidth={2} />,
        label: "삭제",
        color: "var(--apple-red)",
        activeColor: "color-mix(in srgb, var(--apple-red) 80%, black)",
        requireConfirm: true,
        confirmLabel: "확인?",
        onAction: async () => {
          try {
            const res = await fetch(`/api/expenses/${expense.id}`, { method: "DELETE" });
            if (res.ok) {
              toast.success("삭제되었습니다.");
              router.refresh();
            } else {
              const json = await res.json().catch(() => null);
              toast.error(json?.error?.message ?? "삭제에 실패했습니다.");
            }
          } catch {
            toast.error("요청 중 오류가 발생했습니다.");
          }
        },
      });
    }

    return result;
  }, [expense, isAdmin, readOnly, bundle, canDelete, router, onQuickEdit]);

  return (
    <SwipeableRow
      id={expense.id}
      actions={actions}
      onTap={bundle ? () => router.push(bundleHref(bundle.id)) : () => router.push(`/expenses/${expense.id}`)}
      className="rounded-xl"
      enabled={actions.length > 0}
    >
      <div
        className="group relative flex flex-col gap-2 p-4 text-left rounded-xl bg-[var(--apple-system-background)] border border-[var(--glass-border)] shadow-sm cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--apple-blue)] focus-visible:ring-offset-1 outline-none"
        aria-label={bundle ? `${bundle.title} 묶음 ${bundle.count}건 펼쳐 보기` : `${expense.title} 상세 보기`}
      >
        <div className={cn("flex items-center justify-between gap-2", readOnly && "flex-wrap")}>
          <span className={cn("flex min-w-0 items-center gap-1.5", readOnly && "flex-wrap")}>
            <span className={cn("min-w-0 text-sm font-medium text-[var(--apple-label)]", readOnly ? "break-words" : "truncate")}>{bundle ? bundle.title : expense.title}</span>
            {bundle && <BundleBadge count={bundle.count} />}
            {expense.isUrgent && <span className="glass-badge glass-badge-red shrink-0">긴급</span>}
            <PrePaidBadge isPrePaid={expense.isPrePaid} percentage={expense.prePaidPercentage} fixedAmount={expense.prePaidFixedAmount} />
            <WithholdingBadge applied={expense.hasFreelancerWithholding} />
            {expense.autoClassified && <span className="glass-badge glass-badge-blue shrink-0">자동분류</span>}
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            <span className={statusInfo.className}>{statusInfo.label}</span>
            <RemainingPaymentBadge expense={expense} isMine={!!currentUserId && expense.submitter?.id === currentUserId} />
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className={typeInfo.className}>{typeInfo.label}</span>
            <span className="text-xs text-[var(--apple-secondary-label)]">
              {getCategoryLabel(expense.category)}
            </span>
          </div>
          <span
            className={`text-sm font-medium tabular-nums ${
              expense.type === "REFUND" ? "text-[var(--apple-red)]" : "text-[var(--apple-label)]"
            }`}
          >
            {bundle ? (
              formatKRW(bundle.total)
            ) : (
              <>
                {expense.type === "REFUND" && "-"}
                {formatExpenseAmount(expense.amount, expense.currency, expense.amountOriginal)}
              </>
            )}
          </span>
        </div>
        {showDueDate && (
          // 처리 대기 칸: 기일과 제출일을 한 줄 따로 — 회사·제출자와 한 줄이면 좁은 화면에서 글자가 쪼개진다.
          <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-[var(--apple-secondary-label)]">
            <span className="whitespace-nowrap">
              {expense.dueDate && "기일 "}
              <DueDateLabel dueDate={expense.dueDate} />
            </span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">제출 {formatDateKR(expense.createdAt)}</span>
          </div>
        )}
        <div className="flex items-center justify-between text-xs text-[var(--apple-secondary-label)]">
          <span className="flex items-center gap-1.5">
            {expense.companyName && expense.companySlug && (
              <CompanyBadge name={expense.companyName} slug={expense.companySlug} />
            )}
            {!showDueDate && formatDateKR(expense.createdAt)}
          </span>
          <div className="flex items-center gap-2">
            {/* Desktop action buttons */}
            {actions.length > 0 && (
              <div className="hidden sm:flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                {actions.map((action) => (
                  <button
                    key={action.key}
                    onClick={(e) => { e.stopPropagation(); action.onAction(); }}
                    className="p-1 rounded-lg transition-colors hover:bg-[rgba(0,0,0,0.05)] dark:hover:bg-[rgba(255,255,255,0.08)]"
                    style={{ color: action.color }}
                    aria-label={action.label}
                  >
                    <span className="block size-3.5">{action.icon}</span>
                  </button>
                ))}
              </div>
            )}
            {showSubmitter && expense.submitter && (
              <span>{expense.submitter.name}</span>
            )}
          </div>
        </div>
      </div>
    </SwipeableRow>
  );
}
