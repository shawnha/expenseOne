import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { companies, expenses, users } from "@/lib/db/schema";
import { brandSettlementSubjects, brandSettlementViewers } from "@/lib/db/schema-brand-settlement";
import { visibleExpenseCompanies } from "@/lib/db/expense-company-access";
import { rowsOf } from "@/lib/plans/rows";
import type { SettlementSource, SettlementSubject } from "@/lib/validations/brand-settlement";
import type { DocumentType, ExpenseStatus } from "@/types";
import { AppError } from "./attachment.service";

const PAGE_SIZE = 20;

export async function getSettlementCompanies(userId: string) {
  return rowsOf<{ id: string; name: string; slug: string }>(
    await db.execute(sql`SELECT id, name, slug FROM (${visibleExpenseCompanies(userId)}) c ORDER BY sort_order, name`),
  );
}

export function getSettlementViewerCompanies(userId: string) {
  return db.select({ companyId: brandSettlementViewers.companyId })
    .from(brandSettlementViewers)
    .where(eq(brandSettlementViewers.userId, userId));
}

export async function saveSettlementViewerCompanies(
  userId: string,
  companyIds: string[],
  grantedById: string,
  role?: "MEMBER" | "ADMIN",
) {
  await db.transaction(async (tx) => {
    const [target] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    if (!target) throw new AppError("NOT_FOUND", "사용자를 찾을 수 없습니다.");

    if (companyIds.length > 0) {
      const valid = await tx.select({ id: companies.id }).from(companies)
        .where(and(inArray(companies.id, companyIds), eq(companies.isActive, true)));
      if (valid.length !== companyIds.length) throw new AppError("VALIDATION_ERROR", "활성 법인을 선택해 주세요.");
    }

    // Preserve an existing grant's creator and timestamp. Unchecked grants,
    // including inactive companies, are revoked.
    const granted = await tx.select({ id: brandSettlementViewers.companyId }).from(brandSettlementViewers)
      .where(eq(brandSettlementViewers.userId, userId));
    const next = new Set(companyIds);
    const revoked = granted.filter(({ id }) => !next.has(id)).map(({ id }) => id);
    if (revoked.length > 0) {
      await tx.delete(brandSettlementViewers)
        .where(and(eq(brandSettlementViewers.userId, userId), inArray(brandSettlementViewers.companyId, revoked)));
    }
    if (companyIds.length > 0) {
      await tx.insert(brandSettlementViewers)
        .values(companyIds.map((companyId) => ({ userId, companyId, grantedById })))
        .onConflictDoNothing();
    }
    if (role) {
      await tx.update(users).set({ role, updatedAt: new Date() }).where(eq(users.id, userId));
    }
  });
}

export async function getSettlementSubject(source: SettlementSource, id: string, companyId: string) {
  const [subject] = await db.select({
    brandName: brandSettlementSubjects.brandName,
    periodMonth: brandSettlementSubjects.periodMonth,
  })
    .from(brandSettlementSubjects)
    .where(and(
      eq(brandSettlementSubjects.sourceType, source),
      eq(brandSettlementSubjects.sourceId, id),
      eq(brandSettlementSubjects.companyId, companyId),
    ));
  return subject ? { brandName: subject.brandName, month: subject.periodMonth.slice(0, 7) } : null;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function updateSubject(
  tx: Pick<Transaction, "insert" | "delete">,
  source: SettlementSource,
  id: string,
  companyId: string,
  actorId: string,
  subject: SettlementSubject | null,
) {
  if (!subject) {
    await tx.delete(brandSettlementSubjects).where(and(
      eq(brandSettlementSubjects.sourceType, source),
      eq(brandSettlementSubjects.sourceId, id),
    ));
    return;
  }

  const data = {
    companyId,
    brandName: subject.brandName,
    periodMonth: `${subject.month}-01`,
    updatedById: actorId,
    updatedAt: new Date(),
    // 관리자 화면처럼 사업자번호를 안 보내는 곳에서 저장해도 지워지지 않게, 보낸 경우에만 쓴다.
    ...(subject.bizNo !== undefined ? { bizNo: subject.bizNo } : {}),
  };
  await tx.insert(brandSettlementSubjects).values({ sourceType: source, sourceId: id, ...data })
    .onConflictDoUpdate({
      target: [brandSettlementSubjects.sourceType, brandSettlementSubjects.sourceId],
      set: data,
    });
}

export async function saveSettlementSubject(
  source: SettlementSource,
  id: string,
  actorId: string,
  subject: SettlementSubject | null,
) {
  if (source === "PLAN") {
    const [{ withPlanTx }, { loadAccess, requirePlanAccess }, { PlanError }] = await Promise.all([
      import("@/lib/db/plans-client"),
      import("@/lib/plans/permissions"),
      import("@/lib/plans/errors"),
    ]);
    await withPlanTx(async (tx) => {
      const access = await loadAccess(tx, { userId: actorId, role: "ADMIN" });
      try {
        const plan = await requirePlanAccess(tx, access, id, { forUpdate: true });
        if (subject && plan.status === "CANCELLED") {
          throw new AppError("VALIDATION_ERROR", "취소된 비용계획은 등록할 수 없습니다.");
        }
        await updateSubject(tx, source, id, plan.companyId, actorId, subject);
      } catch (err) {
        if (err instanceof PlanError && err.code === "NOT_FOUND") {
          throw new AppError("NOT_FOUND", "비용계획을 찾을 수 없습니다.");
        }
        throw err;
      }
    });
    return;
  }

  await db.transaction(async (tx) => {
    const [request] = await tx.select({ companyId: expenses.companyId })
      .from(expenses)
      .where(and(eq(expenses.id, id), eq(expenses.type, "DEPOSIT_REQUEST")))
      .for("update");
    if (!request) throw new AppError("NOT_FOUND", "입금요청을 찾을 수 없습니다.");
    await updateSubject(tx, source, id, request.companyId, actorId, subject);
  });
}

export interface SettlementRequest {
  id: string;
  title: string;
  amount: number;
  currency: string;
  amountOriginal: number | null;
  status: ExpenseStatus;
  dueDate: string | null;
  submitterName: string;
  isPrePaid: boolean;
  prePaidPercentage: number | null;
  prePaidFixedAmount: number | null;
  remainingPaymentRequested: boolean;
  remainingPaymentApproved: boolean;
  evidence: DocumentType[];
}

interface SettlementRow {
  id: string;
  source_type: SettlementSource;
  company_name: string;
  brand_name: string;
  title: string;
  planned_on: string | null;
  expected_amount: number | null;
  requests: SettlementRequest[];
  total: number;
}

export async function getSettlementReview(userId: string, filters: {
  month: string;
  companyId?: string;
  search?: string;
  page: number;
  limit?: number;
}) {
  const { month, companyId, search, page, limit = PAGE_SIZE } = filters;
  const searchTerm = search ? `%${search.replace(/[%_\\]/g, "\\$&")}%` : undefined;

  const rows = rowsOf<SettlementRow>(await db.execute(sql`
    WITH companies AS (${visibleExpenseCompanies(userId)}),
    subjects AS (
      SELECT s.*, c.name AS company_name
      FROM expenseone.brand_settlement_subjects s JOIN companies c ON c.id = s.company_id
      WHERE s.period_month = ${`${month}-01`}::date
        ${companyId ? sql`AND s.company_id = ${companyId}::uuid` : sql.empty()}
    ),
    review AS (
      SELECT s.source_id AS id, s.source_type, s.company_id, s.company_name, s.brand_name,
             p.title, p.planned_date AS planned_on, p.amount AS expected_amount
      FROM subjects s
      JOIN expenseone.cost_plans p ON p.id = s.source_id AND p.company_id = s.company_id
        AND p.deleted_at IS NULL AND p.status <> 'CANCELLED'
        AND EXISTS (SELECT 1 FROM expenseone.plan_projects j WHERE j.id = p.project_id AND j.deleted_at IS NULL)
      WHERE s.source_type = 'PLAN'
      UNION ALL
      SELECT s.source_id, s.source_type, s.company_id, s.company_name, s.brand_name, e.title, NULL, NULL
      FROM subjects s JOIN expenseone.expenses e ON e.id = s.source_id
        AND e.company_id = s.company_id AND e.type = 'DEPOSIT_REQUEST'
      WHERE s.source_type = 'REQUEST' AND NOT EXISTS (
        SELECT 1
        FROM expenseone.plan_expense_links l
        JOIN subjects ps ON ps.source_id = l.plan_id AND ps.source_type = 'PLAN' AND ps.company_id = l.company_id
        JOIN expenseone.cost_plans p ON p.id = l.plan_id AND p.company_id = l.company_id
          AND p.deleted_at IS NULL AND p.status <> 'CANCELLED'
        AND EXISTS (SELECT 1 FROM expenseone.plan_projects j WHERE j.id = p.project_id AND j.deleted_at IS NULL)
        WHERE l.expense_id = e.id AND l.company_id = e.company_id AND l.unlinked_at IS NULL
      )
    ),
    page AS (
      SELECT *, count(*) OVER ()::int AS total FROM review
      ${searchTerm ? sql`WHERE brand_name ILIKE ${searchTerm} OR title ILIKE ${searchTerm}` : sql.empty()}
      ORDER BY planned_on NULLS LAST, brand_name, id
      LIMIT ${limit} OFFSET ${(page - 1) * limit}
    )
    SELECT p.id, p.source_type, p.company_name, p.brand_name, p.title,
           p.planned_on::text, p.expected_amount, p.total, COALESCE(r.requests, '[]'::jsonb) AS requests
    FROM page p
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'id', e.id, 'title', e.title, 'amount', e.amount, 'currency', e.currency, 'amountOriginal', e.amount_original,
        'status', e.status, 'dueDate', e.due_date, 'submitterName', u.name, 'isPrePaid', e.is_pre_paid,
        'prePaidPercentage', e.pre_paid_percentage, 'prePaidFixedAmount', prepaid.amount,
        'remainingPaymentRequested', e.remaining_payment_requested, 'remainingPaymentApproved', e.remaining_payment_approved,
        'evidence', ARRAY(SELECT DISTINCT a.document_type::text FROM expenseone.attachments a WHERE a.expense_id = e.id ORDER BY 1)
      ) ORDER BY e.created_at, e.id) AS requests
      FROM expenseone.expenses e
      JOIN expenseone.users u ON u.id = e.submitted_by_id
      LEFT JOIN expenseone.expense_pre_paid_amounts prepaid ON prepaid.expense_id = e.id
      WHERE e.company_id = p.company_id AND e.type = 'DEPOSIT_REQUEST'
        AND ((p.source_type = 'REQUEST' AND e.id = p.id) OR (
          p.source_type = 'PLAN' AND EXISTS (
            SELECT 1 FROM expenseone.plan_expense_links l
            WHERE l.plan_id = p.id AND l.company_id = p.company_id AND l.expense_id = e.id AND l.unlinked_at IS NULL
          )
        ))
    ) r ON true
    ORDER BY p.planned_on NULLS LAST, p.brand_name, p.id
  `));
  const total = rows[0]?.total ?? 0;
  return { rows, total, totalPages: Math.ceil(total / limit) };
}

// ---------------------------------------------------------------------------
// 브랜드 정산 한 번에 올리기 (/expenses/new/settlement)
//
// 요청 한 건 = 입금요청 한 건 + 정산 대상 한 줄(brand_settlement_subjects, REQUEST).
// 만들기는 POST /api/expenses 한 건씩 — 응답이 끊겨도 중복은 그 한 줄로 끝난다.
// ---------------------------------------------------------------------------

/** 같은 법인·정산월·브랜드로 살아 있는(대기·승인) 요청이 이미 있으면 막는다. PK가 막아주지 않는다. */
export async function assertNoActiveSettlement(companyId: string, subject: SettlementSubject) {
  const rows = rowsOf<{ title: string }>(await db.execute(sql`
    SELECT e.title
    FROM expenseone.brand_settlement_subjects s
    JOIN expenseone.expenses e ON e.id = s.source_id AND e.company_id = s.company_id
    WHERE s.source_type = 'REQUEST' AND s.company_id = ${companyId}::uuid
      AND s.period_month = ${`${subject.month}-01`}::date
      AND lower(btrim(s.brand_name)) = lower(btrim(${subject.brandName}))
      AND e.status IN ('SUBMITTED', 'APPROVED')
    LIMIT 1
  `));
  if (rows[0]) {
    throw new AppError("VALIDATION_ERROR", `${subject.brandName} ${subject.month} 정산은 이미 올라가 있습니다. (${rows[0].title})`);
  }
}

/** 방금 만든 본인 입금요청에 정산 대상을 단다. 법인은 요청에서 읽는다. */
export async function attachSettlementToOwnRequest(expenseId: string, actorId: string, subject: SettlementSubject) {
  await db.transaction(async (tx) => {
    const [request] = await tx.select({ companyId: expenses.companyId, submittedById: expenses.submittedById })
      .from(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.type, "DEPOSIT_REQUEST")))
      .for("update");
    if (!request || request.submittedById !== actorId) throw new AppError("NOT_FOUND", "입금요청을 찾을 수 없습니다.");
    await updateSubject(tx, "REQUEST", expenseId, request.companyId, actorId, subject);
  });
}

export interface PreviousSettlement {
  brandName: string;
  month: string;
  bankName: string | null;
  accountHolder: string | null;
  accountNumber: string | null;
  category: string;
  bizNo: string | null;
}

/**
 * 내가 올렸던 브랜드 정산을 브랜드별 가장 최근 것 하나씩. 계좌·카테고리만 채우는 용도라 금액은 주지 않는다.
 * 반려·취소된 요청의 계좌는 틀렸을 수 있어 뺀다.
 */
export async function getMyPreviousSettlements(userId: string, companyId: string, beforeMonth: string) {
  return rowsOf<PreviousSettlement>(await db.execute(sql`
    SELECT DISTINCT ON (lower(btrim(s.brand_name)))
      s.brand_name AS "brandName", to_char(s.period_month, 'YYYY-MM') AS month,
      e.bank_name AS "bankName", e.account_holder AS "accountHolder", e.account_number AS "accountNumber",
      e.category, s.biz_no AS "bizNo"
    FROM expenseone.brand_settlement_subjects s
    JOIN expenseone.expenses e ON e.id = s.source_id AND e.company_id = s.company_id
    WHERE s.source_type = 'REQUEST' AND s.company_id = ${companyId}::uuid
      AND e.submitted_by_id = ${userId}::uuid AND e.type = 'DEPOSIT_REQUEST'
      AND e.status IN ('SUBMITTED', 'APPROVED')
      AND s.period_month < ${`${beforeMonth}-01`}::date
    ORDER BY lower(btrim(s.brand_name)), s.period_month DESC, e.created_at DESC
  `)).sort((a, b) => a.brandName.localeCompare(b.brandName, "ko"));
}

export interface TransferRow {
  id: string;
  brandName: string;
  title: string;
  status: ExpenseStatus;
  amount: number;
  currency: string;
  isPrePaid: boolean;
  bankName: string | null;
  accountHolder: string | null;
  accountNumber: string | null;
  bizNo: string | null;
}

/**
 * 대량이체 파일에 들어갈 정산 요청(관리자 전용 — 계좌가 나간다). 정산 대상으로 등록된 입금요청만.
 * 반려·취소는 빼고, 어느 상태를 넣을지는 호출부가 고른다.
 */
export async function getSettlementTransferRows(filters: {
  month: string;
  companyId: string;
  statuses: ExpenseStatus[];
}) {
  return rowsOf<TransferRow>(await db.execute(sql`
    SELECT e.id, s.brand_name AS "brandName", e.title, e.status, e.amount, e.currency, e.is_pre_paid AS "isPrePaid",
           e.bank_name AS "bankName", e.account_holder AS "accountHolder", e.account_number AS "accountNumber",
           s.biz_no AS "bizNo"
    FROM expenseone.brand_settlement_subjects s
    JOIN expenseone.expenses e ON e.id = s.source_id AND e.company_id = s.company_id AND e.type = 'DEPOSIT_REQUEST'
    WHERE s.source_type = 'REQUEST' AND s.company_id = ${filters.companyId}::uuid
      AND s.period_month = ${`${filters.month}-01`}::date
      AND e.status IN (${sql.join(filters.statuses.map((s) => sql`${s}::expenseone.expense_status`), sql`, `)})
    ORDER BY s.brand_name, e.created_at, e.id
  `));
}

// 화면과 다운로드에서 같은 월·대상 조건을 사용한다. 계획 자체는 송금하지 않고
// 같은 법인에서 현재 연결된 입금요청만 포함한다. 요청별 한 행으로 중복을 막는다.
export async function getSelectedTransferRows(month: string, scope: "registered" | "requests" | "pending", ids: string[]) {
  if (!ids.length) return [];
  const start = `${month}-01`;
  return rowsOf<TransferRow & { companyId: string; companyName: string; revision: string }>(await db.execute(sql`
    SELECT e.id, e.company_id AS "companyId", c.name AS "companyName",
      coalesce(s.brand_name, e.title) AS "brandName", e.title, e.status, e.amount, e.currency,
      e.is_pre_paid AS "isPrePaid", e.bank_name AS "bankName", e.account_holder AS "accountHolder",
      e.account_number AS "accountNumber", s.biz_no AS "bizNo", e.updated_at::text AS revision
    FROM expenseone.expenses e JOIN expenseone.companies c ON c.id = e.company_id
    LEFT JOIN expenseone.brand_settlement_subjects s ON s.source_type = 'REQUEST'
      AND s.source_id = e.id AND s.company_id = e.company_id
    WHERE e.id IN (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})
      AND e.type = 'DEPOSIT_REQUEST' AND e.status IN ('APPROVED', 'SUBMITTED')
      AND ${scope === "pending" ? sql`e.status = 'SUBMITTED'` : scope === "requests"
        ? sql`e.transaction_date >= ${start}::date AND e.transaction_date < ${start}::date + interval '1 month'`
        : sql`(s.period_month = ${start}::date OR (s.source_id IS NULL AND EXISTS (
          SELECT 1 FROM expenseone.plan_expense_links l
          JOIN expenseone.cost_plans p ON p.id = l.plan_id AND p.company_id = l.company_id
            AND p.deleted_at IS NULL AND p.status <> 'CANCELLED'
          JOIN expenseone.plan_projects j ON j.id = p.project_id AND j.deleted_at IS NULL
          JOIN expenseone.brand_settlement_subjects ps ON ps.source_type = 'PLAN'
            AND ps.source_id = p.id AND ps.company_id = p.company_id AND ps.period_month = ${start}::date
          WHERE l.expense_id = e.id AND l.company_id = e.company_id AND l.unlinked_at IS NULL
        )))`}
    ORDER BY e.id
  `));
}
