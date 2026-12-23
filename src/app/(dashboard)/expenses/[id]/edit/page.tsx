import { redirect } from "next/navigation";
import { getCachedCurrentUser } from "@/lib/supabase/cached";
import { getActiveCompanies } from "@/services/company.service";
import { getMyCustomCategories } from "@/services/category.service";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getExpenseById } from "@/services/expense.service";
import { canEditExpense } from "@/lib/expense-edit-access";
import type {
  ExpenseType,
  ExpenseStatus,
  DocumentType,
} from "@/types";
import { EditExpenseForm } from "./edit-expense-form";

export interface CompanyOption {
  id: string;
  name: string;
  slug: string;
  currency: string;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ExistingAttachment {
  id: string;
  documentType: DocumentType;
  fileName: string;
  fileUrl: string;
  fileSize: number;
  mimeType: string;
}

export interface ExpenseEditData {
  id: string;
  type: ExpenseType;
  status: ExpenseStatus;
  title: string;
  description: string | null;
  amount: number;
  /** 원문 통화(KRW/USD). 승인된 입금요청의 읽기 전용 금액 표시에 쓴다. */
  currency: string;
  /** USD 건의 원문 금액(센트). KRW 건은 null. */
  amountOriginal: number | null;
  category: string;
  merchantName: string | null;
  transactionDate: string;
  cardLastFour: string | null;
  bankName: string | null;
  accountHolder: string | null;
  accountNumber: string | null;
  isUrgent: boolean;
  isPrePaid: boolean;
  prePaidPercentage: number | null;
  dueDate: string | null;
  createdAt: string;
  companyId: string | null;
  hasFreelancerWithholding: boolean;
  /** 사입 여부. 승인 후엔 잠금 필드라 요약 카드에만 보여준다. */
  isPurchase: boolean;
  /** 후지급 플래그. 법카 사용으로 변경 버튼을 숨기는 조건(서버 규칙과 동일). */
  remainingPaymentRequested: boolean;
  remainingPaymentApproved: boolean;
}

// ---------------------------------------------------------------------------
// Data fetching + permission check
// ---------------------------------------------------------------------------

async function getExpenseForEdit(id: string): Promise<{
  expense: ExpenseEditData;
  attachments: ExistingAttachment[];
  /** 작성자. 관리자가 남의 건을 고칠 때 카드·카테고리는 작성자 것을 쓴다. */
  submittedById: string;
  delegated: boolean;
} | null> {
  const viewer = await getCachedCurrentUser();
  if (!viewer) redirect("/login");

  const expense = await getExpenseById(id, viewer.id, viewer.role).catch(() => null);
  if (!expense || !canEditExpense(expense, { ...viewer, canDelegate: expense.canDelegate })) return null;

  return {
    submittedById: expense.submittedById,
    delegated: viewer.role !== "ADMIN" && (expense.submittedById !== viewer.id || expense.status === "REJECTED"),
    expense: {
      ...expense,
      type: expense.type as ExpenseType,
      status: expense.status as ExpenseStatus,
      createdAt: expense.createdAt.toISOString(),
    },
    attachments: expense.attachments.map((a) => ({ ...a, documentType: a.documentType as DocumentType })),
  };
}

// ---------------------------------------------------------------------------
// Page (Server Component)
// ---------------------------------------------------------------------------

interface EditExpensePageProps {
  params: Promise<{ id: string }>;
}

export default async function EditExpensePage({ params }: EditExpensePageProps) {
  const { id } = await params;
  const result = await getExpenseForEdit(id);

  if (!result) {
    // Cannot edit: redirect back to detail page
    redirect(`/expenses/${id}?error=edit_not_allowed`);
  }

  // 카드·카테고리는 **작성자** 것이다. 관리자가 남의 건을 고칠 때(2026-10-04) 관리자 카드로 "카드 내역이
  // 안 합쳐진다"를 판단하면 틀린다 — 법카 변경(convertDepositRequestToCard)은 작성자 카드를 붙인다.
  // 남의 사용자 행이라 RLS 와 무관하게 서버 DB 로 읽는다.
  const ownerId = result.submittedById;
  const [companies, myCategories, viewer, ownerCard] = await Promise.all([
    getActiveCompanies(),
    getMyCustomCategories(ownerId),
    getCachedCurrentUser(),
    db.select({ cardLastFour: users.cardLastFour }).from(users).where(eq(users.id, ownerId)),
  ]);
  const initialCompanies: CompanyOption[] = companies.filter((c) => !result.delegated || c.id === result.expense.companyId).map((c) => ({
    id: c.id,
    name: c.name,
    slug: c.slug,
    currency: c.currency,
  }));

  return (
    <EditExpenseForm
      expense={result.expense}
      existingAttachments={result.attachments}
      initialCompanies={initialCompanies}
      myCategories={myCategories}
      viewerIsAdmin={viewer?.role === "ADMIN"}
      delegated={result.delegated}
      viewerCardLastFour={ownerCard[0]?.cardLastFour ?? null}
    />
  );
}
