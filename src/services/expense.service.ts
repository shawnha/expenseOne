import { getPersonalCardForExpense } from "@/services/personal-card.service";
import { db } from "@/lib/db";
import { visibleExpenseCompanies, hasExpenseDelegationAccess, canActForExpenseCompany } from "@/lib/db/expense-company-access";
import { expenseDelegationActions } from "@/lib/db/expense-delegation-actions";
import { expenseDateRange, remainingPaymentDateLabels } from "@/lib/db/remaining-payment-dates";
import {
  expenses,
  attachments,
  users,
  companies,
  purchaseInvoiceLines,
  expensePrePaidAmounts,
} from "@/lib/db/schema";
import {
  eq,
  and,
  or,
  desc,
  asc,
  gte,
  lte,
  lt,
  ilike,
  count,
  sum,
  exists,
  inArray,
  isNull,
  not,
  sql,
} from "drizzle-orm";
import { normalizeBizNo } from "@/lib/validations/expense";
import type { PurchaseLineInput } from "@/lib/validations/expense";
import {
  approvedEditNoticeMessage,
  findMoneyFieldChanges,
  isApprovedDepositEdit,
  type MoneyFieldKey,
} from "@/lib/expense-approved-edit";
import type {
  CreateExpenseInput,
  RefundSubmitInput,
  UpdateExpenseInput,
  ExpenseQueryInput,
} from "@/lib/validations/expense";
import { signedAmount } from "@/lib/db/amount";
import {
  notifyExpenseApproved,
  notifyExpenseRejected,
  notifyNewDepositRequest,
  notifyApprovalReverted,
  notifyApprovedExpenseEdited,
} from "./notification.service";
import { notifySlackCorporateCard, notifySlackDepositRequest, notifySlackRefund, updateSlackExpenseMessage, deleteSlackExpenseMessage } from "./slack.service";
import { sendPushToAdmins } from "./push.service";
import { expenseBundleItems, expenseBundles } from "@/lib/db/schema-expense-bundle";
import { AppError } from "./attachment.service";
import { getExchangeRate, convertToKRW } from "./exchange-rate.service";
import { formatExpenseAmount } from "@/lib/utils/expense-utils";
import { syncPlanPaidSafely } from "./plan-auto-paid";
import { planPrePaidFixedCreate, planPrePaidFixedUpdate, prePaidSplit, type PrePaidFixedWrite } from "@/lib/utils/pre-paid";

// ---------------------------------------------------------------------------
// createExpense
// ---------------------------------------------------------------------------
/**
 * 금액으로 정한 선지급금(원). 비율로 정한 건·선지급 아님은 null.
 * 선지급금을 계산하는 곳(알림·Slack·후지급 라우트)은 이 값을 lib/utils/pre-paid 에 같이 넘겨야 한다.
 */
export async function getPrePaidFixedAmount(expenseId: string): Promise<number | null> {
  const [row] = await db
    .select({ amount: expensePrePaidAmounts.amount })
    .from(expensePrePaidAmounts)
    .where(eq(expensePrePaidAmounts.expenseId, expenseId));
  return row?.amount ?? null;
}

/** 여러 건의 금액 지정 선지급금. supabase 로 읽는 화면(홈 최근 내역)이 칩에 금액을 붙일 때 쓴다. */
export async function getPrePaidFixedAmounts(expenseIds: string[]): Promise<Map<string, number>> {
  if (expenseIds.length === 0) return new Map();
  const rows = await db
    .select({ expenseId: expensePrePaidAmounts.expenseId, amount: expensePrePaidAmounts.amount })
    .from(expensePrePaidAmounts)
    .where(inArray(expensePrePaidAmounts.expenseId, expenseIds));
  return new Map(rows.map((r) => [r.expenseId, r.amount]));
}

/** 선지급 금액 표(expense_pre_paid_amounts)에 계획대로 쓴다. 트랜잭션 안에서 부른다. */
async function writePrePaidFixed(
  tx: Pick<typeof db, "insert" | "delete">,
  expenseId: string,
  write: PrePaidFixedWrite,
) {
  if (write === "none") return;
  if (write === "delete") {
    await tx.delete(expensePrePaidAmounts).where(eq(expensePrePaidAmounts.expenseId, expenseId));
    return;
  }
  await tx
    .insert(expensePrePaidAmounts)
    .values({ expenseId, amount: write.amount })
    .onConflictDoUpdate({
      target: expensePrePaidAmounts.expenseId,
      set: { amount: write.amount, updatedAt: new Date() },
    });
}

export async function createExpense(
  // 반품(REFUND)은 createRefund에서 별도 처리 — 여기서는 제외
  input: Exclude<CreateExpenseInput, { type: "REFUND" }>,
  userId: string,
  userName: string,
  userEmail: string,
  userCompanyId?: string | null,
  /** 법카 묶음 올리기: 건마다 슬랙·푸시를 보내지 않는다(묶음이 끝나고 한 번 보낸다). 다른 호출은 기본값 그대로. */
  opts: { skipNotify?: boolean; initialAttachment?: typeof attachments.$inferInsert } = {},
) {
  const isCorporateCard = input.type === "CORPORATE_CARD";
  // 폼에서 고른 회사를 그대로 사용한다. 소속과 비용 귀속 법인이 다른 경우가
  // 실제로 존재하므로(코리아가 리테일/HOI 업무를 대행하는 등) 소속으로 제한하지
  // 않는다. 수정(updateExpense) 경로도 companyId를 그대로 통과시키므로 등록/수정
  // 동작이 일치한다. 다만 존재하지 않거나 비활성인 회사는 거부한다 — 예전처럼
  // 조용히 프로필 회사로 덮어쓰면 제출자가 잘못된 법인에 기록된 걸 알 수 없다.
  let companyId = userCompanyId;
  if (input.companyId && input.companyId !== userCompanyId) {
    const [selected] = await db
      .select({ id: companies.id })
      .from(companies)
      .where(
        and(eq(companies.id, input.companyId), eq(companies.isActive, true)),
      );
    if (!selected) {
      throw new AppError("VALIDATION_ERROR", "선택한 회사를 찾을 수 없습니다.");
    }
    companyId = selected.id;
  }

  if (!companyId) {
    throw new AppError("VALIDATION_ERROR", "회사가 지정되지 않았습니다. 설정에서 회사를 선택해주세요.");
  }

  // Look up the company's currency for USD conversion
  const [companyRow] = await db
    .select({ currency: companies.currency })
    .from(companies)
    .where(eq(companies.id, companyId));

  const companyCurrency = companyRow?.currency ?? "KRW";

  let finalAmount = input.amount;
  let amountOriginal: number | null = null;
  let exchangeRate: string | null = null;
  let currency = "KRW";

  // USD conversion: check user's submitted currency first, fallback to company currency
  const isUSD = input.currency === "USD" || (input.currency == null && companyCurrency === "USD");
  if (isUSD) {
    const rateResult = await getExchangeRate("USD", input.transactionDate);
    if (!rateResult) {
      throw new AppError("VALIDATION_ERROR", "환율 정보를 조회할 수 없습니다. 잠시 후 다시 시도해주세요.");
    }
    finalAmount = convertToKRW(input.amount, rateResult.rate);
    amountOriginal = input.amount; // cents from the form
    exchangeRate = String(rateResult.rate);
    currency = "USD";
  }

  type NewExpense = typeof expenses.$inferInsert;
  let prePaidWrite: PrePaidFixedWrite = "none";

  const baseData: Partial<NewExpense> = {
    type: input.type,
    status: isCorporateCard ? "APPROVED" : "SUBMITTED",
    title: input.title,
    description: input.description ?? null,
    amount: finalAmount,
    currency,
    amountOriginal,
    exchangeRate,
    category: input.category,
    transactionDate: input.transactionDate,
    submittedById: userId,
    companyId,
    hasFreelancerWithholding: input.hasFreelancerWithholding ?? false,
    // 호점 — 리테일 마트/약국 실비 구분. 폼에서 해당 조건일 때만 값이 온다.
    branch: input.branch ?? null,
  };

  // 사입(약국 납품 → 세금계산서 발행 대상). 법카·입금요청 양쪽에서 쓸 수 있다.
  // 약국별 정보는 비용을 만든 뒤 purchase_invoice_lines에 넣는다(아래).
  if (input.isPurchase) {
    baseData.isPurchase = true;
  }

  if (isCorporateCard) {
    baseData.merchantName = input.merchantName || null;
    baseData.isUrgent = input.isUrgent ?? false;
    // Auto-approve corporate card
    baseData.approvedAt = new Date();
    if (input.personalCardId) {
      baseData.cardLastFour = await getPersonalCardForExpense(userId, companyId, input.personalCardId);
    } else {
      const [userProfile] = await db.select({ cardLastFour: users.cardLastFour })
        .from(users).where(eq(users.id, userId));
      if (userProfile?.cardLastFour) baseData.cardLastFour = userProfile.cardLastFour;
    }
  } else {
    baseData.bankName = input.bankName;
    baseData.accountHolder = input.accountHolder;
    baseData.accountNumber = input.accountNumber;
    baseData.isUrgent = input.isUrgent ?? false;
    baseData.isPrePaid = input.isPrePaid ?? false;
    baseData.prePaidPercentage = input.prePaidPercentage ?? null;
    baseData.dueDate = input.dueDate ?? null;
    // 선지급을 금액으로 정했으면 그 금액은 별도 표에, 비율 칸엔 환산 비율(ERP·필터·칩용)을 적는다.
    const plan = planPrePaidFixedCreate({
      amount: finalAmount,
      currency,
      isPrePaid: baseData.isPrePaid,
      prePaidFixedAmount: input.prePaidFixedAmount,
    });
    if (!plan.ok) throw new AppError("VALIDATION_ERROR", plan.message);
    if (plan.prePaidPercentage !== undefined) baseData.prePaidPercentage = plan.prePaidPercentage;
    prePaidWrite = plan.write;
  }

  // 비용과 선지급 금액은 한 번에 — 금액 줄만 빠지면 환산 비율로 계산돼 실제 송금액과 어긋난다.
  const expense = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(expenses)
      .values({ ...baseData, id: opts.initialAttachment?.expenseId } as NewExpense)
      .returning();
    await writePrePaidFixed(tx, row.id, prePaidWrite);
    if (opts.initialAttachment) await tx.insert(attachments).values(opts.initialAttachment);
    return row;
  });

  // 약국 줄. 한 번 들여온 물건을 여러 약국에 나눠 납품할 수 있어서 배열이다.
  if (input.isPurchase && input.purchaseLines?.length) {
    await replacePurchaseLines(expense.id, input.purchaseLines);
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

  // Await notifications to prevent Vercel serverless from killing them
  // Save Slack message ts for future updates
  if (isCorporateCard && opts.skipNotify) {
    // 묶음 — createCardBatch 가 끝에 한 번 보낸다
  } else if (isCorporateCard) {
    const [slackResult] = await Promise.allSettled([
      notifySlackCorporateCard({
        submitterEmail: userEmail,
        submitterName: userName,
        title: expense.title,
        amount: expense.amount,
        category: expense.category,
        expenseUrl: `${appUrl}/expenses/${expense.id}`,
        companyId: companyId ?? undefined,
        currency: expense.currency,
        amountOriginal: expense.amountOriginal,
        merchantName: expense.merchantName,
        description: expense.description,
      }),
      sendPushToAdmins(
        "새 법카사용",
        `${expense.title} - ${formatExpenseAmount(expense.amount, expense.currency, expense.amountOriginal)}`,
        `${appUrl}/expenses/${expense.id}`,
      ).catch((err) => {
        console.error("[Push] 법카사용 알림 실패:", err);
      }),
    ]);
    // Save Slack message ts (primary + mirror)
    if (slackResult.status === "fulfilled" && slackResult.value) {
      await db.update(expenses).set({
        slackMessageTs: slackResult.value.primary?.ts ?? null,
        slackChannelId: slackResult.value.primary?.channel ?? null,
        mirrorSlackMessageTs: slackResult.value.mirror?.ts ?? null,
        mirrorSlackChannelId: slackResult.value.mirror?.channel ?? null,
      }).where(eq(expenses.id, expense.id)).catch(() => {});
    }
  } else {
    const [, slackResult] = await Promise.allSettled([
      notifyNewDepositRequest(expense.id, expense.title, userName, {
        amount: expense.amount,
        category: expense.category,
        submitterEmail: userEmail,
        companyId: companyId,
        isUrgent: expense.isUrgent ?? false,
        currency: expense.currency,
        amountOriginal: expense.amountOriginal,
      }).catch((err) => {
        console.error("Failed to send new deposit request notification:", err);
      }),
      notifySlackDepositRequest({
        submitterEmail: userEmail,
        submitterName: userName,
        title: expense.title,
        amount: expense.amount,
        category: expense.category,
        expenseUrl: `${appUrl}/expenses/${expense.id}`,
        companyId: companyId ?? undefined,
        currency: expense.currency,
        amountOriginal: expense.amountOriginal,
        dueDate: expense.dueDate,
        isUrgent: expense.isUrgent ?? false,
        isPrePaid: expense.isPrePaid ?? false,
        prePaidPercentage: expense.prePaidPercentage,
        prePaidFixedAmount: typeof prePaidWrite === "object" ? prePaidWrite.amount : null,
        description: expense.description,
        hasFreelancerWithholding: expense.hasFreelancerWithholding ?? false,
      }),
    ]);
    // Save Slack message ts (primary + mirror)
    if (slackResult.status === "fulfilled" && slackResult.value) {
      await db.update(expenses).set({
        slackMessageTs: slackResult.value.primary?.ts ?? null,
        slackChannelId: slackResult.value.primary?.channel ?? null,
        mirrorSlackMessageTs: slackResult.value.mirror?.ts ?? null,
        mirrorSlackChannelId: slackResult.value.mirror?.channel ?? null,
      }).where(eq(expenses.id, expense.id)).catch(() => {});
    }
  }

  return expense;
}

// ---------------------------------------------------------------------------
// createRefund -- 반품/환불 등록
//   회사·카테고리·통화·환율·가맹점은 원거래에서 상속.
//   이미 일어난 사실의 기록이므로 즉시 APPROVED (법카사용과 동일).
// ---------------------------------------------------------------------------
export async function createRefund(
  input: RefundSubmitInput,
  userId: string,
  userRole: "MEMBER" | "ADMIN",
  userName: string,
  userEmail: string,
) {
  // 1. 원거래 조회
  const [original] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, input.originalExpenseId));

  if (!original) {
    throw new AppError("NOT_FOUND", "원거래를 찾을 수 없습니다.");
  }
  if (original.type === "REFUND") {
    throw new AppError("VALIDATION_ERROR", "반품 건에 대해 다시 반품할 수 없습니다.");
  }
  if (original.status !== "APPROVED") {
    throw new AppError("VALIDATION_ERROR", "승인된 비용만 반품할 수 있습니다.");
  }
  // MEMBER는 본인이 제출한 비용만 반품 가능
  if (userRole === "MEMBER" && original.submittedById !== userId) {
    throw new AppError("FORBIDDEN", "본인이 제출한 비용만 반품할 수 있습니다.");
  }

  // 2. 기존 반품 누계 조회 — 환불 가능 잔액 검증
  //    (원거래 통화 기준: USD면 amountOriginal 센트, KRW면 amount 원)
  const isUSD = original.currency === "USD";
  const priorRefunds = await db
    .select({
      amount: expenses.amount,
      amountOriginal: expenses.amountOriginal,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.originalExpenseId, original.id),
        eq(expenses.type, "REFUND"),
      ),
    );

  const originalTotal = isUSD ? (original.amountOriginal ?? 0) : original.amount;
  const refundedSoFar = priorRefunds.reduce(
    (acc, r) => acc + (isUSD ? (r.amountOriginal ?? 0) : r.amount),
    0,
  );
  const remaining = originalTotal - refundedSoFar;

  if (input.amount > remaining) {
    const unit = isUSD ? "센트" : "원";
    throw new AppError(
      "VALIDATION_ERROR",
      `환불 금액이 환불 가능 잔액(${remaining.toLocaleString("ko-KR")}${unit})을 초과합니다.`,
    );
  }

  // 3. KRW 환산 — 원거래의 환율을 그대로 사용해 전액 반품 시 정확히 상쇄되도록 함
  let finalAmount = input.amount;
  let amountOriginal: number | null = null;
  let exchangeRate: string | null = null;
  if (isUSD) {
    let rate = original.exchangeRate ? Number(original.exchangeRate) : null;
    if (!rate) {
      const rateResult = await getExchangeRate("USD", input.transactionDate);
      if (!rateResult) {
        throw new AppError("VALIDATION_ERROR", "환율 정보를 조회할 수 없습니다. 잠시 후 다시 시도해주세요.");
      }
      rate = rateResult.rate;
    }
    // 전액(잔액) 반품이면 원거래 KRW 금액에서 기존 반품 KRW를 뺀 잔액으로 정확히 상쇄
    const priorKrw = priorRefunds.reduce((acc, r) => acc + r.amount, 0);
    const exactRemainder = original.amount - priorKrw;
    finalAmount =
      input.amount === remaining && exactRemainder > 0
        ? exactRemainder
        : convertToKRW(input.amount, rate);
    amountOriginal = input.amount;
    exchangeRate = String(rate);
  }

  type NewExpense = typeof expenses.$inferInsert;

  const [refund] = await db
    .insert(expenses)
    .values({
      type: "REFUND",
      status: "APPROVED",
      approvedAt: new Date(),
      title: `[반품] ${original.title}`.slice(0, 200),
      description: input.description ?? null,
      amount: finalAmount,
      currency: original.currency,
      amountOriginal,
      exchangeRate,
      category: original.category,
      merchantName: original.merchantName,
      cardLastFour: original.cardLastFour,
      transactionDate: input.transactionDate,
      submittedById: userId,
      companyId: original.companyId,
      originalExpenseId: original.id,
    } as NewExpense)
    .returning();

  // Slack 알림 — 실패해도 등록 자체는 성공 처리 (법카사용과 동일 패턴)
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  await notifySlackRefund({
    submitterEmail: userEmail,
    submitterName: userName,
    title: refund.title,
    amount: refund.amount,
    category: refund.category,
    expenseUrl: `${appUrl}/expenses/${refund.id}`,
    originalTitle: original.title,
    companyId: original.companyId ?? undefined,
    currency: refund.currency,
    amountOriginal: refund.amountOriginal,
    description: refund.description,
  }).catch((err) => {
    console.error("Failed to send refund Slack notification:", err);
  });

  return refund;
}

/**
 * 아직 처리 안 된 입금요청 — 사이드 메뉴 「승인 대기」 숫자(countPendingApprovals)와 같은 기준:
 * 제출된 입금요청 + 후지급 요청(선지급 승인 뒤 잔금 요청이 아직 승인 안 된 것).
 * 칸이 모두 NOT NULL 이라 not() 으로 뒤집어도 NULL 로 빠지는 행이 없다.
 */
const awaitingPayment = and(
  eq(expenses.type, "DEPOSIT_REQUEST"),
  or(
    eq(expenses.status, "SUBMITTED"),
    and(
      eq(expenses.status, "APPROVED"),
      eq(expenses.isPrePaid, true),
      eq(expenses.remainingPaymentRequested, true),
      eq(expenses.remainingPaymentApproved, false),
    ),
  ),
)!;

// ---------------------------------------------------------------------------
// getExpenses -- list with filters, sort, pagination
// ---------------------------------------------------------------------------
type ExpenseListQuery = ExpenseQueryInput & {
  includeRemainingPaymentDates?: boolean;
  /**
   * 묶음(0040)을 한 줄로 접는다 — 같은 묶음에서 조건에 맞는 비용 중 가장 최근 것 한 줄만 남기고 건수·합계를 붙인다.
   * 페이지 나누기 전에 SQL 에서 접으므로 묶음이 두 페이지에 걸쳐 쪼개지지 않는다. total 은 줄(묶음) 수, totalAmount 는 비용 합 그대로.
   * 목록 화면(/expenses, /admin/expenses)만 켠다. 다른 호출은 예전과 똑같다.
   */
  collapseBundles?: boolean;
};

export function getExpenses(
  query: ExpenseListQuery,
  userId: string,
  userRole: "MEMBER" | "ADMIN",
  ownOnly: boolean = true,
) {
  return listExpenses(query, userId, userRole === "ADMIN" && !ownOnly ? "all" : "own");
}

export function getCompanyExpenses(query: ExpenseListQuery, userId: string) {
  return listExpenses(query, userId, "company");
}

async function listExpenses(query: ExpenseListQuery, userId: string, scope: "own" | "all" | "company") {
  const { page, limit } = query;
  const offset = (page - 1) * limit;

  // Build WHERE conditions
  const conditions: ReturnType<typeof eq>[] = [];

  if (scope === "own") {
    conditions.push(eq(expenses.submittedById, userId));
  } else if (scope === "company") {
    // Resolve grants in the list query so a revoked grant also takes effect
    // when the request uses an old company filter or a cached profile.
    const companyFilter = query.company ? sql`WHERE c.slug = ${query.company}` : sql.empty();
    conditions.push(
      inArray(expenses.type, ["DEPOSIT_REQUEST", "CORPORATE_CARD"]),
      sql`${expenses.companyId} IN (SELECT c.id FROM (${visibleExpenseCompanies(userId)}) c ${companyFilter})`,
    );
  }

  if (query.type) {
    conditions.push(eq(expenses.type, query.type));
  }
  if (query.status) {
    conditions.push(eq(expenses.status, query.status));
  }
  if (query.category) {
    conditions.push(eq(expenses.category, query.category));
  }
  const dateRange = expenseDateRange(query.startDate, query.endDate, query.includeRemainingPaymentDates === true);
  if (dateRange) conditions.push(dateRange);
  if (query.search) {
    const escaped = query.search.replace(/[%_\\]/g, "\\$&");
    const searchTerm = `%${escaped}%`;
    conditions.push(
      or(
        ilike(expenses.title, searchTerm),
        ilike(expenses.merchantName, searchTerm),
        ...(scope === "company" ? [] : [
          ilike(expenses.description, searchTerm),
          ilike(expenses.accountHolder, searchTerm),
          ilike(expenses.bankName, searchTerm),
          ilike(expenses.accountNumber, searchTerm),
          ilike(expenses.cardLastFour, searchTerm),
        ]),
        ilike(expenses.category, searchTerm),
        exists(
          db
            .select({ one: sql`1` })
            .from(users)
            .where(
              and(
                eq(users.id, expenses.submittedById),
                or(
                  ilike(users.name, searchTerm),
                  scope === "company" ? undefined : ilike(users.email, searchTerm),
                ),
              ),
            ),
        ),
      )!,
    );
  }
  if (query.company && scope !== "company") {
    const { getCompanyBySlug } = await import("@/services/company.service");
    const company = await getCompanyBySlug(query.company);
    if (company) {
      conditions.push(eq(expenses.companyId, company.id));
    }
  }
  if (query.autoClassified === "auto") {
    conditions.push(eq(expenses.autoClassified, true));
  } else if (query.autoClassified === "manual") {
    conditions.push(eq(expenses.autoClassified, false));
  }
  if (query.freelancer === "true") {
    conditions.push(eq(expenses.hasFreelancerWithholding, true));
  }
  if (query.prePaid === "true") {
    conditions.push(eq(expenses.isPrePaid, true));
  } else if (query.prePaid === "remaining") {
    // 잔금이 남은 선지급 건 = 아직 보낼 돈이 남은 건.
    //
    // 비율이 100이거나 NULL이면 잔금이 없다. NULL을 100과 같이 보는 건
    // PrePaidBadge와 같은 규칙이다 — 거기서도 `percentage != null &&
    // percentage < 100`일 때만 "선지급 N%"를 붙이고, 아니면 그냥 "선지급"이다.
    // (`<` 비교는 NULL이면 결과가 NULL이라 자연스럽게 빠진다.)
    //
    // 후지급이 승인됐으면 잔금까지 나간 것이므로 제외한다. '요청됨'은 아직
    // 안 나갔으니 남겨둔다 — 오히려 관리자가 처리해야 할 건이다.
    conditions.push(
      and(
        eq(expenses.isPrePaid, true),
        lt(expenses.prePaidPercentage, 100),
        eq(expenses.remainingPaymentApproved, false),
      )!,
    );
  }
  // 목록 위 「처리 대기」 칸(only)과 그 아래 날짜순 목록(exclude)이 같은 건을 두 번 보여주지 않게 나눈다.
  if (query.pending === "only") {
    conditions.push(awaitingPayment);
  } else if (query.pending === "exclude") {
    conditions.push(not(awaitingPayment));
  }

  if (query.bundle) {
    conditions.push(sql`${expenses.id} IN (SELECT bi.expense_id FROM expenseone.expense_bundle_items bi WHERE bi.bundle_id = ${query.bundle}::uuid)`);
  }

  const whereClause =
    conditions.length > 0 ? and(...conditions) : undefined;
  const collapse = query.collapseBundles === true && !query.bundle;

  // Build ORDER BY
  const sortColumn = query.sortBy ?? "createdAt";
  const sortDir = query.sortOrder ?? "desc";

  const orderByMap = {
    createdAt: expenses.createdAt,
    amount: expenses.amount,
    status: expenses.status,
  } as const;

  const orderColumn = orderByMap[sortColumn] ?? expenses.createdAt;
  const orderFn = sortDir === "asc" ? asc : desc;

  // 후지급 요청됐지만 아직 승인 안 된 건은 관리자 액션이 필요하므로 목록 맨 앞으로
  const remainingPaymentPriority = sql`CASE WHEN ${expenses.remainingPaymentRequested} = true AND ${expenses.remainingPaymentApproved} = false THEN 0 ELSE 1 END`;
  // 승인을 기다리는 긴급 건은 관리자가 먼저 봐야 하므로 승인 대기 목록에서 맨 앞으로.
  // 승인·반려가 끝난 건은 더 급할 게 없으니 SUBMITTED 일 때만 올린다.
  const urgentPriority = sql`CASE WHEN ${expenses.isUrgent} = true AND ${expenses.status} = 'SUBMITTED' THEN 0 ELSE 1 END`;

  // Subquery for attachment count per expense
  const attachmentCountSq = db
    .select({
      expenseId: attachments.expenseId,
      attachmentCount: count().as("attachment_count"),
    })
    .from(attachments)
    .groupBy(attachments.expenseId)
    .as("att_count");

  // 묶음 접기: 조건에 맞는 비용을 묶음(없으면 자기 자신)별로 나눠 대표 한 줄(rn=1)과 건수·합계를 구한다.
  const groupKey = sql`coalesce(${expenseBundleItems.bundleId}, ${expenses.id})`;
  const heads = db
    .select({
      headId: sql<string>`${expenses.id}`.as("head_id"),
      bundleId: sql<string | null>`${expenseBundleItems.bundleId}`.as("head_bundle_id"),
      rn: sql<number>`row_number() OVER (PARTITION BY ${groupKey} ORDER BY ${expenses.createdAt} DESC, ${expenses.id} DESC)`.as("head_rn"),
      memberCount: sql<number>`count(*) OVER (PARTITION BY ${groupKey})`.as("head_member_count"),
      memberTotal: sql<string>`sum(${signedAmount}) OVER (PARTITION BY ${groupKey})`.as("head_member_total"),
    })
    .from(expenses)
    .leftJoin(expenseBundleItems, eq(expenseBundleItems.expenseId, expenses.id))
    .where(whereClause)
    .as("bundle_heads");

  const listSelect = {
    expense: expenses,
    submitter: {
      id: users.id,
      name: users.name,
      email: users.email,
    },
    attachmentCount: attachmentCountSq.attachmentCount,
    companyName: companies.name,
    companySlug: companies.slug,
    prePaidFixedAmount: expensePrePaidAmounts.amount,
    remainingPaymentDates: query.includeRemainingPaymentDates ? remainingPaymentDateLabels : sql<null>`NULL`,
  };
  const listOrder = query.pending === "only"
    // 처리 대기는 긴급 먼저, 그다음 입금 기일이 급한 순, 기일이 없으면 오래 기다린 순.
    ? [urgentPriority, sql`${expenses.dueDate} ASC NULLS LAST`, asc(expenses.createdAt)]
    : query.status === "SUBMITTED"
      ? [remainingPaymentPriority, urgentPriority, orderFn(orderColumn)]
      : [remainingPaymentPriority, orderFn(orderColumn)];

  type BundleInfo = { id: string; title: string; count: number; total: number };
  const collapsedRows = collapse
    ? db
        .select({
          ...listSelect,
          bundleId: heads.bundleId,
          bundleTitle: expenseBundles.title,
          memberCount: heads.memberCount,
          memberTotal: heads.memberTotal,
        })
        .from(expenses)
        .innerJoin(heads, and(eq(heads.headId, expenses.id), eq(heads.rn, 1)))
        .leftJoin(expenseBundles, eq(expenseBundles.id, heads.bundleId))
        .leftJoin(users, eq(expenses.submittedById, users.id))
        .leftJoin(attachmentCountSq, eq(expenses.id, attachmentCountSq.expenseId))
        .leftJoin(companies, eq(expenses.companyId, companies.id))
        .leftJoin(expensePrePaidAmounts, eq(expensePrePaidAmounts.expenseId, expenses.id))
        .orderBy(...listOrder)
        .limit(limit)
        .offset(offset)
        .then((rows) => rows.map((r) => ({
          ...r,
          bundle: r.bundleId
            ? ({ id: r.bundleId, title: r.bundleTitle ?? "묶음", count: Number(r.memberCount), total: Number(r.memberTotal) } satisfies BundleInfo)
            : null,
        })))
    : null;

  // Execute queries in parallel
  const [items, totalResult, amountResult] = await Promise.all([
    collapsedRows ?? db
      .select({
        expense: expenses,
        submitter: {
          id: users.id,
          name: users.name,
          email: users.email,
        },
        attachmentCount: attachmentCountSq.attachmentCount,
        companyName: companies.name,
        companySlug: companies.slug,
        prePaidFixedAmount: expensePrePaidAmounts.amount,
        remainingPaymentDates: query.includeRemainingPaymentDates ? remainingPaymentDateLabels : sql<null>`NULL`,
      })
      .from(expenses)
      .leftJoin(users, eq(expenses.submittedById, users.id))
      .leftJoin(attachmentCountSq, eq(expenses.id, attachmentCountSq.expenseId))
      .leftJoin(companies, eq(expenses.companyId, companies.id))
      .leftJoin(expensePrePaidAmounts, eq(expensePrePaidAmounts.expenseId, expenses.id))
      .where(whereClause)
      .orderBy(
        ...(query.pending === "only"
          // 처리 대기는 긴급 먼저, 그다음 입금 기일이 급한 순, 기일이 없으면 오래 기다린 순.
          ? [urgentPriority, sql`${expenses.dueDate} ASC NULLS LAST`, asc(expenses.createdAt)]
          : query.status === "SUBMITTED"
            ? [remainingPaymentPriority, urgentPriority, orderFn(orderColumn)]
            : [remainingPaymentPriority, orderFn(orderColumn)]),
      )
      .limit(limit)
      .offset(offset),
    collapse
      ? db.select({ count: count() }).from(heads).where(eq(heads.rn, 1))
      : db.select({ count: count() }).from(expenses).where(whereClause),
    // 반품(REFUND)은 차감 처리된 net 합계
    db
      .select({ totalAmount: sql<string>`coalesce(sum(${signedAmount}), 0)` })
      .from(expenses)
      .where(whereClause),
  ]);

  const total = totalResult[0]?.count ?? 0;
  const totalAmount = Number(amountResult[0]?.totalAmount ?? 0);

  return {
    data: items.map((row) => ({
      ...row.expense,
      prePaidFixedAmount: row.prePaidFixedAmount ?? null,
      submitter: row.submitter,
      attachmentCount: Number(row.attachmentCount ?? 0),
      companyName: row.companyName ?? null,
      companySlug: row.companySlug ?? null,
      ...(query.includeRemainingPaymentDates && { remainingPaymentDates: row.remainingPaymentDates }),
      bundle: ("bundle" in row ? (row.bundle as BundleInfo | null) : null),
    })),
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      totalAmount,
    },
  };
}

// ---------------------------------------------------------------------------
// getPendingRemainingPayments -- 후지급 승인 대기 목록 (관리자 승인 대기 큐용)
//   부분 선지급 건 중 후지급이 요청됐지만 아직 승인되지 않은 비용
// ---------------------------------------------------------------------------
/**
 * 사이드 메뉴 「승인 대기」 숫자 — 승인 대기 화면(/admin/pending)과 같은 기준:
 * 제출된 입금요청 + 후지급 요청(선지급 승인 뒤 잔금 요청이 아직 승인 안 된 것).
 */
export async function countPendingApprovals(): Promise<number> {
  const [row] = await db
    .select({
      n: sql<number>`count(*) FILTER (WHERE ${expenses.status} = 'SUBMITTED')
                   + count(*) FILTER (WHERE ${expenses.status} = 'APPROVED' AND ${expenses.isPrePaid}
                                        AND ${expenses.remainingPaymentRequested} AND NOT ${expenses.remainingPaymentApproved})`,
    })
    .from(expenses)
    .where(eq(expenses.type, "DEPOSIT_REQUEST"));
  return Number(row?.n ?? 0);
}

export async function getPendingRemainingPayments(company?: string) {
  const conditions: ReturnType<typeof eq>[] = [
    eq(expenses.isPrePaid, true),
    eq(expenses.remainingPaymentRequested, true),
    eq(expenses.remainingPaymentApproved, false),
    eq(expenses.status, "APPROVED"),
    // 후지급은 입금요청에만 있는 흐름이다. 법카 건에 선지급 플래그를 붙여 요청하는
    // 우회가 막히기 전에 쌓인 행이 있어도 승인 대기 큐에는 올리지 않는다.
    eq(expenses.type, "DEPOSIT_REQUEST"),
  ];

  if (company) {
    const { getCompanyBySlug } = await import("@/services/company.service");
    const companyRow = await getCompanyBySlug(company);
    if (companyRow) {
      conditions.push(eq(expenses.companyId, companyRow.id));
    }
  }

  const rows = await db
    .select({
      id: expenses.id,
      title: expenses.title,
      amount: expenses.amount,
      currency: expenses.currency,
      amountOriginal: expenses.amountOriginal,
      isPrePaid: expenses.isPrePaid,
      prePaidPercentage: expenses.prePaidPercentage,
      prePaidFixedAmount: expensePrePaidAmounts.amount,
      accountHolder: expenses.accountHolder,
      dueDate: expenses.dueDate,
      updatedAt: expenses.updatedAt,
      submitterName: users.name,
      companyName: companies.name,
      companySlug: companies.slug,
    })
    .from(expenses)
    .leftJoin(users, eq(expenses.submittedById, users.id))
    .leftJoin(companies, eq(expenses.companyId, companies.id))
    .leftJoin(expensePrePaidAmounts, eq(expensePrePaidAmounts.expenseId, expenses.id))
    .where(and(...conditions))
    .orderBy(desc(expenses.updatedAt));

  return rows.map((row) => {
    // 계산은 lib/utils/pre-paid 한 곳에서 — 금액으로 정한 건은 그 금액이 그대로 나온다.
    const split = prePaidSplit(row);
    return {
      ...row,
      prePaidAmount: split?.prePaidAmount ?? 0,
      remainingAmount: split?.remainingAmount ?? row.amount,
    };
  });
}

/**
 * 잔금이 남았는데 아직 아무도 후지급을 요청하지 않은 건 — 승인 대기 화면에 「남은 잔금」으로 보여 준다.
 * 선금만 승인하고 나면 어디에도 안 보여 다 낸 것으로 착각한다(2026-12-08 오너 지적).
 *
 * ⚠️ 잔금을 새 입금요청으로 따로 올려 이미 낸 경우가 있다. 그대로 또 보내지 않도록
 * 같은 법인에서 같은 계좌로 나중에 올라온 요청을 함께 돌려준다. 여기서 바로 승인하게 만들지 않는다.
 */
export async function getUnrequestedRemainingPayments(userId: string, company?: string) {
  const companyFilter = company ? sql`WHERE c.slug = ${company}` : sql.empty();
  const conditions = [
    eq(expenses.type, "DEPOSIT_REQUEST"),
    eq(expenses.status, "APPROVED"),
    eq(expenses.isPrePaid, true),
    lt(expenses.prePaidPercentage, 100),
    eq(expenses.remainingPaymentRequested, false),
    eq(expenses.remainingPaymentApproved, false),
    sql`${expenses.companyId} IN (SELECT c.id FROM (${visibleExpenseCompanies(userId)}) c ${companyFilter})`,
  ];
  const rows = await db
    .select({
      id: expenses.id,
      title: expenses.title,
      amount: expenses.amount,
      amountOriginal: expenses.amountOriginal,
      currency: expenses.currency,
      isPrePaid: expenses.isPrePaid,
      prePaidPercentage: expenses.prePaidPercentage,
      prePaidFixedAmount: expensePrePaidAmounts.amount,
      accountHolder: expenses.accountHolder,
      transactionDate: expenses.transactionDate,
      submitterName: users.name,
      companyName: companies.name,
      laterRequests: sql<{ id: string; title: string; amount: number }[] | null>`(
        SELECT jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'amount', o.amount) ORDER BY o.created_at)
          FROM expenseone.expenses o
         WHERE o.id <> "expenses"."id" AND o.type = 'DEPOSIT_REQUEST' AND o.status IN ('SUBMITTED', 'APPROVED')
           AND o.company_id = "expenses"."company_id" AND o.created_at > "expenses"."created_at"
           AND regexp_replace(coalesce(o.account_number, ''), '[^0-9]', '', 'g') <> ''
           AND regexp_replace(o.account_number, '[^0-9]', '', 'g') = regexp_replace("expenses"."account_number", '[^0-9]', '', 'g'))`,
    })
    .from(expenses)
    .leftJoin(users, eq(expenses.submittedById, users.id))
    .leftJoin(companies, eq(expenses.companyId, companies.id))
    .leftJoin(expensePrePaidAmounts, eq(expensePrePaidAmounts.expenseId, expenses.id))
    .where(and(...conditions))
    .orderBy(asc(expenses.transactionDate));
  return rows.flatMap((row) => {
    const split = prePaidSplit(row);
    if (!split || split.remainingAmount <= 0) return [];
    return [{ ...row, prePaidAmount: split.prePaidAmount, remainingAmount: split.remainingAmount, laterRequests: row.laterRequests ?? [] }];
  });
}

// ---------------------------------------------------------------------------
// getFreelancerWithholdingSummary -- 사업소득(프리랜서 원천징수) 대상자 집계
//   예금주(accountHolder)를 사업소득자로 보고 인별로 묶어 인원/건수/금액을 집계.
//   반려·취소 건은 제외(실제 지급 대상이 아님).
// ---------------------------------------------------------------------------
export interface FreelancerWithholdingFilter {
  startDate?: string;
  endDate?: string;
  company?: string;
}

export interface FreelancerWithholdingExpense {
  id: string;
  type: "CORPORATE_CARD" | "DEPOSIT_REQUEST";
  status: "SUBMITTED" | "APPROVED" | "REJECTED" | "CANCELLED";
  title: string;
  amount: number;
  currency: string;
  amountOriginal: number | null;
  transactionDate: string;
  bankName: string | null;
  accountNumber: string | null;
  submitterName: string | null;
  companyName: string | null;
}

export interface FreelancerWithholdingGroup {
  /** 예금주명. 미입력 건 버킷은 null */
  accountHolder: string | null;
  expenseCount: number;
  totalAmount: number;
  expenses: FreelancerWithholdingExpense[];
}

export async function getFreelancerWithholdingSummary(
  filter: FreelancerWithholdingFilter,
) {
  const conditions: ReturnType<typeof eq>[] = [
    eq(expenses.hasFreelancerWithholding, true),
    // 반려·취소 건은 실제 지급/신고 대상이 아니므로 제외
    inArray(expenses.status, ["SUBMITTED", "APPROVED"]),
  ];

  if (filter.startDate) {
    conditions.push(gte(expenses.transactionDate, filter.startDate));
  }
  if (filter.endDate) {
    conditions.push(lte(expenses.transactionDate, filter.endDate));
  }
  if (filter.company) {
    const { getCompanyBySlug } = await import("@/services/company.service");
    const company = await getCompanyBySlug(filter.company);
    if (company) {
      conditions.push(eq(expenses.companyId, company.id));
    }
  }

  const rows = await db
    .select({
      id: expenses.id,
      type: expenses.type,
      status: expenses.status,
      title: expenses.title,
      amount: expenses.amount,
      currency: expenses.currency,
      amountOriginal: expenses.amountOriginal,
      transactionDate: expenses.transactionDate,
      accountHolder: expenses.accountHolder,
      bankName: expenses.bankName,
      accountNumber: expenses.accountNumber,
      submitterName: users.name,
      companyName: companies.name,
    })
    .from(expenses)
    .leftJoin(users, eq(expenses.submittedById, users.id))
    .leftJoin(companies, eq(expenses.companyId, companies.id))
    .where(and(...conditions))
    .orderBy(desc(expenses.transactionDate));

  // 예금주명(공백 trim)으로 그룹핑. 미입력은 별도 버킷(null)으로.
  const groupMap = new Map<string, FreelancerWithholdingGroup>();
  const NO_HOLDER = "\u0000__no_holder__";

  for (const row of rows) {
    const holder = row.accountHolder?.trim() || null;
    const key = holder ?? NO_HOLDER;
    let group = groupMap.get(key);
    if (!group) {
      group = {
        accountHolder: holder,
        expenseCount: 0,
        totalAmount: 0,
        expenses: [],
      };
      groupMap.set(key, group);
    }
    group.expenseCount += 1;
    group.totalAmount += row.amount;
    group.expenses.push({
      id: row.id,
      type: row.type as FreelancerWithholdingExpense["type"],
      status: row.status as FreelancerWithholdingExpense["status"],
      title: row.title,
      amount: row.amount,
      currency: row.currency,
      amountOriginal: row.amountOriginal ?? null,
      transactionDate: row.transactionDate,
      bankName: row.bankName ?? null,
      accountNumber: row.accountNumber ?? null,
      submitterName: row.submitterName ?? null,
      companyName: row.companyName ?? null,
    });
  }

  // 금액 합계 내림차순 정렬, 예금주 미입력 버킷은 항상 맨 뒤
  const groups = Array.from(groupMap.values()).sort((a, b) => {
    if (a.accountHolder === null) return 1;
    if (b.accountHolder === null) return -1;
    return b.totalAmount - a.totalAmount;
  });

  const identifiedGroups = groups.filter((g) => g.accountHolder !== null);
  const unidentified = groups.find((g) => g.accountHolder === null) ?? null;

  return {
    groups,
    totals: {
      // "대상 인원"은 예금주가 식별된 인원만 카운트
      peopleCount: identifiedGroups.length,
      expenseCount: rows.length,
      totalAmount: rows.reduce((acc, r) => acc + r.amount, 0),
      unidentifiedCount: unidentified?.expenseCount ?? 0,
    },
  };
}

// ---------------------------------------------------------------------------
// getMartPharmacySummary -- 마트/약국 카테고리 비용 월별 집계
//   실비 청구 리스트를 세무법인에 전달하는 용도. category=MART_PHARMACY 비용을
//   거래월(YYYY-MM)별로 묶어 건수/순지출을 집계. 반려·취소 건은 제외,
//   반품(REFUND)은 음수로 차감해 순지출(net)로 계산.
// ---------------------------------------------------------------------------
export interface MartPharmacyFilter {
  startDate?: string;
  endDate?: string;
  company?: string;
  /** 호점 필터: "STORE_1" | "STORE_2" | "none"(미지정만). 없으면 전체. */
  branch?: string;
}

export interface MartPharmacyExpense {
  id: string;
  type: "CORPORATE_CARD" | "DEPOSIT_REQUEST" | "REFUND";
  status: "SUBMITTED" | "APPROVED" | "REJECTED" | "CANCELLED";
  title: string;
  /** 저장된 양수 금액 (KRW) */
  amount: number;
  /** REFUND이면 음수 — 월 순지출 계산용 */
  signedAmount: number;
  currency: string;
  amountOriginal: number | null;
  transactionDate: string;
  merchantName: string | null;
  submitterName: string | null;
  companyName: string | null;
  /** 호점 코드 STORE_1/STORE_2, 미지정이면 null */
  branch: string | null;
}

export interface MartPharmacyMonthGroup {
  /** 거래월 "YYYY-MM" */
  month: string;
  expenseCount: number;
  /** 순지출 (반품 차감) */
  totalAmount: number;
  expenses: MartPharmacyExpense[];
}

export async function getMartPharmacySummary(filter: MartPharmacyFilter) {
  const conditions: ReturnType<typeof eq>[] = [
    eq(expenses.category, "MART_PHARMACY"),
    // 반려·취소 건은 실제 정산 대상이 아니므로 제외 (REFUND는 항상 APPROVED라 포함됨)
    inArray(expenses.status, ["SUBMITTED", "APPROVED"]),
  ];

  if (filter.startDate) {
    conditions.push(gte(expenses.transactionDate, filter.startDate));
  }
  if (filter.endDate) {
    conditions.push(lte(expenses.transactionDate, filter.endDate));
  }
  if (filter.company) {
    const { getCompanyBySlug } = await import("@/services/company.service");
    const company = await getCompanyBySlug(filter.company);
    if (company) {
      conditions.push(eq(expenses.companyId, company.id));
    }
  }
  if (filter.branch === "none") {
    conditions.push(isNull(expenses.branch));
  } else if (filter.branch === "STORE_1" || filter.branch === "STORE_2") {
    conditions.push(eq(expenses.branch, filter.branch));
  }

  const rows = await db
    .select({
      id: expenses.id,
      type: expenses.type,
      status: expenses.status,
      title: expenses.title,
      amount: expenses.amount,
      currency: expenses.currency,
      amountOriginal: expenses.amountOriginal,
      transactionDate: expenses.transactionDate,
      merchantName: expenses.merchantName,
      branch: expenses.branch,
      submitterName: users.name,
      companyName: companies.name,
    })
    .from(expenses)
    .leftJoin(users, eq(expenses.submittedById, users.id))
    .leftJoin(companies, eq(expenses.companyId, companies.id))
    .where(and(...conditions))
    .orderBy(desc(expenses.transactionDate));

  // 거래월(YYYY-MM)별로 그룹핑
  const groupMap = new Map<string, MartPharmacyMonthGroup>();

  for (const row of rows) {
    const month = row.transactionDate.slice(0, 7); // "YYYY-MM"
    const signed = row.type === "REFUND" ? -row.amount : row.amount;
    let group = groupMap.get(month);
    if (!group) {
      group = { month, expenseCount: 0, totalAmount: 0, expenses: [] };
      groupMap.set(month, group);
    }
    group.expenseCount += 1;
    group.totalAmount += signed;
    group.expenses.push({
      id: row.id,
      type: row.type as MartPharmacyExpense["type"],
      status: row.status as MartPharmacyExpense["status"],
      title: row.title,
      amount: row.amount,
      signedAmount: signed,
      currency: row.currency,
      amountOriginal: row.amountOriginal ?? null,
      transactionDate: row.transactionDate,
      merchantName: row.merchantName ?? null,
      submitterName: row.submitterName ?? null,
      companyName: row.companyName ?? null,
      branch: row.branch ?? null,
    });
  }

  // 최신 월부터 정렬
  const groups = Array.from(groupMap.values()).sort((a, b) =>
    b.month.localeCompare(a.month),
  );

  const totalAmount = rows.reduce(
    (acc, r) => acc + (r.type === "REFUND" ? -r.amount : r.amount),
    0,
  );

  return {
    groups,
    totals: {
      monthCount: groups.length,
      expenseCount: rows.length,
      totalAmount,
      monthlyAverage: groups.length ? Math.round(totalAmount / groups.length) : 0,
    },
  };
}

// ---------------------------------------------------------------------------
// getExpenseById -- detail with attachments
// ---------------------------------------------------------------------------
export async function getExpenseById(
  expenseId: string,
  userId: string,
  userRole: "MEMBER" | "ADMIN",
) {
  const [result] = await db
    .select({
      expense: expenses,
      submitter: {
        id: users.id,
        name: users.name,
        email: users.email,
      },
      // 상세 화면에 회사를 띄우려면 이름이 필요하다. companyId만으로는 못 쓴다.
      company: {
        id: companies.id,
        name: companies.name,
        slug: companies.slug,
      },
      prePaidFixedAmount: expensePrePaidAmounts.amount,
      canDelegate: canActForExpenseCompany(userId, sql`${expenses.companyId}`),
    })
    .from(expenses)
    .leftJoin(users, eq(expenses.submittedById, users.id))
    .leftJoin(companies, eq(expenses.companyId, companies.id))
    .leftJoin(expensePrePaidAmounts, eq(expensePrePaidAmounts.expenseId, expenses.id))
    .where(eq(expenses.id, expenseId));

  if (!result) {
    throw new AppError("NOT_FOUND", "비용을 찾을 수 없습니다.");
  }

  const canDelegate = result.canDelegate === true;
  if (userRole === "MEMBER" && result.expense.submittedById !== userId && !canDelegate) {
    throw new AppError("FORBIDDEN", "본인 또는 담당 법인의 비용만 조회할 수 있습니다.");
  }

  // Fetch attachments (파일 이름 순 정렬 — 같은 이름끼리 묶이도록, 한글/숫자 자연정렬)
  const expenseAttachments = await db
    .select()
    .from(attachments)
    .where(eq(attachments.expenseId, expenseId));

  expenseAttachments.sort((a, b) =>
    a.fileName.localeCompare(b.fileName, "ko", { numeric: true, sensitivity: "base" }),
  );

  // 반품 ↔ 원거래 상호 링크
  // 이 비용이 반품이면: 원거래 요약 / 이 비용이 원거래면: 연결된 반품 목록
  let originalExpense: { id: string; title: string; amount: number } | null = null;
  let refunds: {
    id: string;
    title: string;
    amount: number;
    currency: string;
    amountOriginal: number | null;
    transactionDate: string;
  }[] = [];

  if (result.expense.type === "REFUND" && result.expense.originalExpenseId) {
    const [orig] = await db
      .select({ id: expenses.id, title: expenses.title, amount: expenses.amount })
      .from(expenses)
      .where(and(eq(expenses.id, result.expense.originalExpenseId),
        userRole === "MEMBER" && result.expense.submittedById !== userId
          ? eq(expenses.companyId, result.expense.companyId) : undefined));
    originalExpense = orig ?? null;
  } else if (result.expense.type !== "REFUND") {
    refunds = await db
      .select({
        id: expenses.id,
        title: expenses.title,
        amount: expenses.amount,
        currency: expenses.currency,
        amountOriginal: expenses.amountOriginal,
        transactionDate: expenses.transactionDate,
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.originalExpenseId, expenseId),
          eq(expenses.type, "REFUND"),
          userRole === "MEMBER" && result.expense.submittedById !== userId
            ? eq(expenses.companyId, result.expense.companyId) : undefined,
        ),
      )
      .orderBy(desc(expenses.transactionDate));
  }

  return {
    ...result.expense,
    canDelegate,
    delegationActions: result.expense.type === "DEPOSIT_REQUEST"
      ? await db.select().from(expenseDelegationActions)
        .where(and(eq(expenseDelegationActions.expenseId, expenseId), eq(expenseDelegationActions.companyId, result.expense.companyId)))
        .orderBy(asc(expenseDelegationActions.createdAt))
      : [],
    prePaidFixedAmount: result.prePaidFixedAmount ?? null,
    submitter: result.submitter,
    company: result.company,
    attachments: expenseAttachments,
    originalExpense,
    refunds,
  };
}

// ---------------------------------------------------------------------------
// updateExpense
// ---------------------------------------------------------------------------
export async function updateExpense(
  expenseId: string,
  input: UpdateExpenseInput,
  userId: string,
  userRole?: "MEMBER" | "ADMIN",
) {
  const isAdmin = userRole === "ADMIN";

  // 1. Fetch existing expense
  const [expense] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, expenseId));

  if (!expense) {
    throw new AppError("NOT_FOUND", "비용을 찾을 수 없습니다.");
  }

  const canManage = expense.type === "DEPOSIT_REQUEST" &&
    (expense.status === "SUBMITTED" || expense.status === "REJECTED") &&
    (isAdmin || await hasExpenseDelegationAccess(userId, expense.companyId));
  const delegatedEdit = canManage && expense.submittedById !== userId && !isAdmin;
  const resubmit = input.resubmit === true;
  if (resubmit && (!canManage || expense.status !== "REJECTED" || input.status !== undefined)) {
    throw new AppError("FORBIDDEN", "담당 법인의 반려된 입금요청만 다시 제출할 수 있습니다.");
  }
  const delegatedWorkflow = delegatedEdit || resubmit ||
    (canManage && expense.status === "REJECTED" && (!isAdmin || input.status === undefined));

  if (!isAdmin && expense.submittedById !== userId && !delegatedEdit) {
    throw new AppError("FORBIDDEN", "본인이 제출한 비용만 수정할 수 있습니다.");
  }

  // 반품 건은 수정 불가 — 잘못 등록했다면 삭제 후 다시 등록
  if (expense.type === "REFUND") {
    throw new AppError("VALIDATION_ERROR", "반품 건은 수정할 수 없습니다. 삭제 후 다시 등록해주세요.");
  }

  // 3. Check update eligibility — admins can edit any status
  if (!isAdmin && expense.status !== "SUBMITTED" && expense.status !== "APPROVED" && !canManage) {
    throw new AppError(
      "FORBIDDEN",
      "제출 또는 승인 상태의 비용만 수정할 수 있습니다.",
    );
  }

  if (delegatedWorkflow) {
    if (input.companyId !== undefined && input.companyId !== expense.companyId) {
      throw new AppError("FORBIDDEN", "대행 처리 시 비용의 법인을 변경할 수 없습니다.");
    }
    if (input.status !== undefined) {
      throw new AppError("FORBIDDEN", "대행 처리로 승인 또는 취소할 수 없습니다.");
    }
    if (input.purchaseLines !== undefined || input.isPurchase !== undefined) {
      throw new AppError("FORBIDDEN", "대행 처리에서 사입 내역 변경은 지원하지 않습니다.");
    }
    if (resubmit && (expense.remainingPaymentRequested || expense.remainingPaymentApproved)) {
      throw new AppError("VALIDATION_ERROR", "후지급 이력이 있는 건은 관리자에게 확인해 주세요.");
    }
  }

  // 사입 줄은 사입 건에만 붙는다. 사입이 아닌 비용에 줄이 들어가면 발행 추적에
  // 주인 없는 줄(고아 줄)이 생긴다. 빈 배열은 만들 줄이 없으니 통과시킨다.
  if (input.purchaseLines?.length && (input.isPurchase ?? expense.isPurchase) !== true) {
    throw new AppError("VALIDATION_ERROR", "사입 건에만 납품처 약국을 입력할 수 있습니다.");
  }

  // 선지급 금액 지정 — 별도 표(expense_pre_paid_amounts)와 비율 칸(환산 비율)을 함께 맞춘다.
  // 총액이 바뀌면 남은 금액 지정이 여전히 총액보다 작은지 다시 본다(lib/utils/pre-paid).
  const currentFixed = await getPrePaidFixedAmount(expenseId);
  const prePaidPlan = planPrePaidFixedUpdate(
    {
      amount: expense.amount,
      currency: expense.currency,
      isPrePaid: expense.isPrePaid,
      prePaidPercentage: expense.prePaidPercentage,
      prePaidFixedAmount: currentFixed,
    },
    input,
  );
  if (!prePaidPlan.ok) throw new AppError("VALIDATION_ERROR", prePaidPlan.message);
  // 금액 지정이 남으면 비율 칸은 서버가 정한 환산 비율이다(화면이 보낸 값은 버린다).
  // 안 보냈고 그대로면 키를 넣지 않는다 — 넣으면 제목만 고쳐도 Slack 이 다시 올라간다.
  const pctOverride =
    prePaidPlan.prePaidPercentage !== undefined &&
    (input.prePaidPercentage !== undefined || prePaidPlan.prePaidPercentage !== expense.prePaidPercentage)
      ? { prePaidPercentage: prePaidPlan.prePaidPercentage }
      : {};

  // 승인된 입금요청을 작성자가 고치는 경우 — **막지 않는다**(오너 결정 2026-09-23).
  // 대신 돈 관련 칸(금액·계좌·회사·선지급·원천징수·거래일·사입)이 실제로 바뀌었으면
  // 저장한 뒤 관리자에게 알린다. 판단 기준은 **DB에서 읽은** status·type 이다.
  const editInput: UpdateExpenseInput = { ...input, ...pctOverride };
  let moneyChanges: MoneyFieldKey[] = [];
  if (isApprovedDepositEdit(userRole, expense)) {
    // 줄 비교가 필요할 때만 조회한다. 입력 순서(sortOrder)로 읽어야 순서 비교가 맞다.
    const currentLines =
      input.purchaseLines !== undefined
        ? await db
            .select({
              pharmacyName: purchaseInvoiceLines.pharmacyName,
              pharmacyBizNo: purchaseInvoiceLines.pharmacyBizNo,
              supplyAmount: purchaseInvoiceLines.supplyAmount,
              vatAmount: purchaseInvoiceLines.vatAmount,
              purchaseItems: purchaseInvoiceLines.purchaseItems,
            })
            .from(purchaseInvoiceLines)
            .where(eq(purchaseInvoiceLines.expenseId, expenseId))
            .orderBy(asc(purchaseInvoiceLines.sortOrder))
        : [];

    moneyChanges = findMoneyFieldChanges({ ...expense, prePaidFixedAmount: currentFixed }, editInput, currentLines);
  }

  // 4. Update -- include ownership + eligibility checks in the WHERE clause
  //    to guard against concurrent state changes (TOCTOU).
  const updateConditions = [
    eq(expenses.id, expenseId),
  ];

  // Non-admin: enforce ownership and status constraints
  if (delegatedWorkflow) {
    updateConditions.push(
      eq(expenses.companyId, expense.companyId),
      eq(expenses.type, "DEPOSIT_REQUEST"),
      eq(expenses.status, expense.status),
      canActForExpenseCompany(userId, sql`${expenses.companyId}`),
    );
    if (resubmit) {
      updateConditions.push(eq(expenses.remainingPaymentRequested, false), eq(expenses.remainingPaymentApproved, false));
      updateConditions.push(exists(db.select({ id: attachments.id }).from(attachments).where(eq(attachments.expenseId, expenses.id))));
    }
  } else if (!isAdmin) {
    updateConditions.push(eq(expenses.submittedById, userId));
    updateConditions.push(
      or(
        eq(expenses.status, "SUBMITTED"),
        eq(expenses.status, "APPROVED"),
      )!,
    );
    // 입금요청은 읽을 때의 상태 그대로일 때만 쓴다. 위 잠금 판단은 읽은 status
    // 기준이라, 그 사이 관리자가 승인하면(SUBMITTED→APPROVED) 금액·계좌 변경이
    // 잠금 없이 승인 건에 써진다. 0행이면 아래에서 새로고침을 안내한다.
    if (expense.type === "DEPOSIT_REQUEST") {
      updateConditions.push(eq(expenses.status, expense.status));
    }
  }

  // Build the update set
  const { status: inputStatus, resubmit: resubmitInput, ...restInput } = editInput;
  void resubmitInput;

  const updateSet: Record<string, unknown> = {
    ...restInput,
    updatedAt: new Date(),
  };

  // 약국 줄은 별도 테이블이라 updateSet에 섞이면 안 된다. 아래에서 따로 처리한다.
  const purchaseLines = (restInput as { purchaseLines?: PurchaseLineInput[] }).purchaseLines;
  delete (updateSet as { purchaseLines?: unknown }).purchaseLines;
  // 선지급 금액도 별도 표다(아래 트랜잭션에서 writePrePaidFixed).
  delete (updateSet as { prePaidFixedAmount?: unknown }).prePaidFixedAmount;

  // Admin can explicitly set status. Non-admin edits no longer auto-reset
  // an APPROVED deposit request back to SUBMITTED — the common case is the
  // submitter attaching a late receipt or fixing a typo, and forcing
  // re-approval there just creates churn for the admin. updatedAt + Slack
  // re-post still capture the change for audit; if amount/account changed,
  // admin can spot it from the message and revert manually.
  if (resubmit) {
    updateSet.status = "SUBMITTED";
    updateSet.approvedById = null;
    updateSet.approvedAt = null;
    updateSet.rejectionReason = null;
  } else if (inputStatus && isAdmin) {
    updateSet.status = inputStatus;
  }

  // 비율 칸과 금액 표는 한 번에 바뀌어야 한다 — 한쪽만 바뀌면 화면마다 다른 선지급금이 나온다.
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(expenses)
      .set(updateSet)
      .where(and(...updateConditions))
      .returning();
    if (row) await writePrePaidFixed(tx, expenseId, prePaidPlan.write);
    if (row && delegatedWorkflow) {
      const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
      await tx.insert(expenseDelegationActions).values({
        expenseId, companyId: row.companyId, actorId: userId, actorName: actor?.name ?? "사용자",
        action: resubmit ? "RESUBMIT" : "EDIT",
        previousRejectionReason: resubmit ? expense.rejectionReason : null,
      });
    }
    return row;
  });

  if (!updated) {
    throw new AppError(
      "FORBIDDEN",
      "비용 상태가 변경되었습니다. 페이지를 새로고침해주세요.",
    );
  }

  // 사입 줄 갱신.
  //  - 사입 해제 → 줄 전부 삭제(발행 이력도 함께 사라진다. 해제란 곧 "사입이
  //    아니었다"는 뜻이라 발행 대상도 아니다)
  //  - 줄을 보냈으면 통째로 교체. **이미 발행 완료로 표시된 줄의 상태는 유지**한다 —
  //    품목 오타 하나 고쳤다고 발행 기록이 날아가면 그 건을 다시 발행하게 된다.
  if (restInput.isPurchase === false) {
    await db.delete(purchaseInvoiceLines).where(eq(purchaseInvoiceLines.expenseId, expenseId));
  } else if (purchaseLines) {
    await replacePurchaseLines(expenseId, purchaseLines);
  }

  // Update Slack message only when a field that actually appears in the Slack
  // message changed. 호점(branch) 지정·원천징수 플래그 같은 내부 정리용 변경은
  // Slack 메시지 내용과 무관하므로 재게시하지 않는다 (불필요한 알림 방지).
  const SLACK_RELEVANT_FIELDS = [
    "title",
    "amount",
    "category",
    "merchantName",
    "description",
    "dueDate",
    "isUrgent",
    "isPrePaid",
    "prePaidPercentage",
    "prePaidFixedAmount",
    "companyId",
    "currency",
    "amountOriginal",
  ];
  const touchesSlack = Object.keys(editInput).some((k) =>
    SLACK_RELEVANT_FIELDS.includes(k),
  );

  // Update Slack message if we posted one anywhere. 미러만 남아 있는 경우도
  // (원본 게시 실패 등) 재게시해야 리테일 채널이 옛 내용으로 남지 않는다.
  const hasPostedSlackMessage =
    (updated.slackMessageTs && updated.slackChannelId) ||
    (updated.mirrorSlackMessageTs && updated.mirrorSlackChannelId);
  if ((touchesSlack || resubmit) && hasPostedSlackMessage && !(delegatedWorkflow && updated.status === "REJECTED")) {
    // Look up submitter info
    const [submitter] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, updated.submittedById));

    if (submitter) {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
      try {
        const newSlack = await updateSlackExpenseMessage({
          slackMessageTs: updated.slackMessageTs,
          slackChannelId: updated.slackChannelId,
          mirrorSlackMessageTs: updated.mirrorSlackMessageTs,
          mirrorSlackChannelId: updated.mirrorSlackChannelId,
          submitterEmail: submitter.email,
          submitterName: submitter.name,
          type: updated.type as "CORPORATE_CARD" | "DEPOSIT_REQUEST",
          title: updated.title,
          amount: updated.amount,
          category: updated.category,
          expenseUrl: `${appUrl}/expenses/${updated.id}`,
          companyId: updated.companyId,
          currency: updated.currency,
          amountOriginal: updated.amountOriginal,
          merchantName: updated.merchantName,
          description: updated.description,
          dueDate: updated.dueDate,
          isUrgent: updated.isUrgent,
          isPrePaid: updated.isPrePaid,
          prePaidPercentage: updated.prePaidPercentage,
          prePaidFixedAmount:
            typeof prePaidPlan.write === "object"
              ? prePaidPlan.write.amount
              : prePaidPlan.write === "delete"
                ? null
                : currentFixed,
          hasFreelancerWithholding: updated.hasFreelancerWithholding,
        });
        // 재게시 결과로 좌표를 항상 덮어쓴다. 한쪽이 실패해 null이 되면
        // 그 좌표는 지워져야 한다 — 이미 삭제된 메시지를 가리키게 두면
        // 다음 수정 때 존재하지 않는 ts로 chat.delete를 호출하게 된다.
        await db.update(expenses).set({
          slackMessageTs: newSlack.primary?.ts ?? null,
          slackChannelId: newSlack.primary?.channel ?? null,
          mirrorSlackMessageTs: newSlack.mirror?.ts ?? null,
          mirrorSlackChannelId: newSlack.mirror?.channel ?? null,
        }).where(eq(expenses.id, updated.id)).catch(() => {});
      } catch (err) {
        console.error("[Slack] 메시지 수정 실패:", err);
      }
    }
  }

  // 승인 뒤 돈이 바뀌었으면 관리자에게 알린다. 알림이 실패해도 수정은 이미 끝난 일이다.
  if (moneyChanges.length > 0) {
    try {
      const [editor] = await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, userId));
      await notifyApprovedExpenseEdited(
        updated.id,
        updated.title,
        approvedEditNoticeMessage(editor?.name ?? "누군가", updated.title, moneyChanges),
        userId,
      );
    } catch (err) {
      console.error("[Notification] 승인 후 수정 알림 실패:", err);
    }
  }

  if (resubmit) {
    const [actor] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId));
    if (actor) await Promise.allSettled([
      notifyNewDepositRequest(updated.id, updated.title, `${actor.name} (재제출)`, {
        amount: updated.amount, category: updated.category, submitterEmail: actor.email,
        companyId: updated.companyId, isUrgent: updated.isUrgent,
      }),
    ]);
  }
  return updated;
}

// ---------------------------------------------------------------------------
// deleteExpense
// ---------------------------------------------------------------------------
export async function deleteExpense(
  expenseId: string,
  userId: string,
  userRole: "MEMBER" | "ADMIN" = "MEMBER",
) {
  const [expense] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, expenseId));

  if (!expense) {
    throw new AppError("NOT_FOUND", "비용을 찾을 수 없습니다.");
  }

  const isAdmin = userRole === "ADMIN";

  if (!isAdmin && expense.submittedById !== userId) {
    throw new AppError("FORBIDDEN", "본인이 제출한 비용만 삭제할 수 있습니다.");
  }

  if (expense.status !== "SUBMITTED" && expense.status !== "CANCELLED" && expense.status !== "APPROVED") {
    throw new AppError(
      "FORBIDDEN",
      "삭제할 수 없는 상태입니다.",
    );
  }

  // Members may not delete an APPROVED deposit request — that record represents
  // a payment decision by an admin and may already be paid out.
  // Auto-APPROVED corporate-card entries can still be deleted by the submitter
  // since approval there is not an admin action.
  if (
    !isAdmin &&
    expense.status === "APPROVED" &&
    expense.type === "DEPOSIT_REQUEST"
  ) {
    throw new AppError(
      "FORBIDDEN",
      "승인된 입금요청은 관리자만 삭제할 수 있습니다.",
    );
  }

  // Cascade will handle attachments in DB; also clean up storage
  const expenseAttachments = await db
    .select()
    .from(attachments)
    .where(eq(attachments.expenseId, expenseId));

  // Delete from storage (best-effort)
  if (expenseAttachments.length > 0) {
    const { createClient } = await import("@/lib/supabase/server");
    const supabase = await createClient();
    const fileKeys = expenseAttachments.map((a) => a.fileKey);
    await supabase.storage.from("attachments").remove(fileKeys);
  }

  const deleteConditions = [eq(expenses.id, expenseId)];
  if (!isAdmin) {
    deleteConditions.push(eq(expenses.submittedById, userId));
  }

  const [deleted] = await db
    .delete(expenses)
    .where(and(...deleteConditions))
    .returning();

  if (!deleted) {
    throw new AppError(
      "FORBIDDEN",
      "비용 상태가 변경되었습니다. 페이지를 새로고침해주세요.",
    );
  }

  // Delete Slack message on delete (primary + mirror)
  await deleteSlackExpenseMessage({
    slackMessageTs: deleted.slackMessageTs,
    slackChannelId: deleted.slackChannelId,
    mirrorSlackMessageTs: deleted.mirrorSlackMessageTs,
    mirrorSlackChannelId: deleted.mirrorSlackChannelId,
  }).catch((err) => console.error("[Slack] 삭제 메시지 제거 실패:", err));

  return deleted;
}

// ---------------------------------------------------------------------------
// cancelExpense
// ---------------------------------------------------------------------------
export async function cancelExpense(expenseId: string, userId: string) {
  const [expense] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, expenseId));

  if (!expense) {
    throw new AppError("NOT_FOUND", "비용을 찾을 수 없습니다.");
  }

  if (expense.submittedById !== userId) {
    throw new AppError("FORBIDDEN", "본인이 제출한 비용만 취소할 수 있습니다.");
  }

  if (expense.status !== "SUBMITTED" && expense.status !== "APPROVED") {
    throw new AppError("FORBIDDEN", "취소할 수 없는 상태입니다.");
  }

  // Block member-initiated cancel on APPROVED deposit requests.
  // Approval there is an explicit admin payment decision; cancellation has to
  // go through an admin reversal so audit trail is preserved.
  if (
    expense.status === "APPROVED" &&
    expense.type === "DEPOSIT_REQUEST"
  ) {
    throw new AppError(
      "FORBIDDEN",
      "승인된 입금요청은 취소할 수 없습니다. 관리자에게 문의해주세요.",
    );
  }

  // Build status whitelist that matches the type-specific rules above.
  const allowedStatuses =
    expense.type === "DEPOSIT_REQUEST"
      ? [eq(expenses.status, "SUBMITTED")]
      : [eq(expenses.status, "SUBMITTED"), eq(expenses.status, "APPROVED")];

  const [updated] = await db
    .update(expenses)
    .set({ status: "CANCELLED", updatedAt: new Date() })
    .where(
      and(
        eq(expenses.id, expenseId),
        eq(expenses.submittedById, userId),
        or(...allowedStatuses),
      ),
    )
    .returning();

  if (!updated) {
    throw new AppError("FORBIDDEN", "비용 상태가 변경되었습니다. 페이지를 새로고침해주세요.");
  }

  // Delete Slack message on cancel (primary + mirror)
  await deleteSlackExpenseMessage({
    slackMessageTs: updated.slackMessageTs,
    slackChannelId: updated.slackChannelId,
    mirrorSlackMessageTs: updated.mirrorSlackMessageTs,
    mirrorSlackChannelId: updated.mirrorSlackChannelId,
  }).catch((err) => console.error("[Slack] 취소 메시지 삭제 실패:", err));

  return updated;
}

// ---------------------------------------------------------------------------
// approveExpense -- ADMIN only
// ---------------------------------------------------------------------------
export async function approveExpense(
  expenseId: string,
  adminId: string,
  options?: {
    /**
     * 승인 알림(인앱·푸시·Slack)을 보내지 않는다.
     *
     * 오래 밀린 건을 한꺼번에 입금하고 몰아서 승인할 때 쓴다. 그때는 이미
     * 입금이 끝난 뒤라 요청자에게 알릴 내용이 없고, 건수만큼 알림과 Slack
     * 메시지가 쏟아져 오히려 실제 알림이 묻힌다.
     * 기본값은 보내는 쪽이다 — 조용히 넘어가는 게 기본이면 안 된다.
     */
    skipNotification?: boolean;
  },
) {
  const [expense] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, expenseId));

  if (!expense) {
    throw new AppError("NOT_FOUND", "비용을 찾을 수 없습니다.");
  }

  if (expense.type !== "DEPOSIT_REQUEST") {
    throw new AppError(
      "FORBIDDEN",
      "입금요청만 승인할 수 있습니다.",
    );
  }

  if (expense.status !== "SUBMITTED") {
    throw new AppError(
      "FORBIDDEN",
      "SUBMITTED 상태의 입금요청만 승인할 수 있습니다.",
    );
  }

  // Use WHERE with status check to prevent race conditions (TOCTOU).
  // If another admin has already approved/rejected, this will return no rows.
  const [updated] = await db
    .update(expenses)
    .set({
      status: "APPROVED",
      approvedById: adminId,
      approvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(expenses.id, expenseId),
        eq(expenses.status, "SUBMITTED"),
      ),
    )
    .returning();

  if (!updated) {
    throw new AppError(
      "FORBIDDEN",
      "이미 처리된 요청입니다. 페이지를 새로고침해주세요.",
    );
  }

  // 이 입금요청이 걸린 비용계획에 「지급 완료」를 자동으로 찍는다(걸린 건이 다 나갔을 때만). 일괄 승인도 거친다.
  await syncPlanPaidSafely(updated.id, adminId, "approved");

  if (options?.skipNotification) {
    return updated;
  }

  // Look up names and emails for Slack mention
  const [adminUser, submitterUser] = await Promise.all([
    db.select({ name: users.name }).from(users).where(eq(users.id, adminId)),
    db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, expense.submittedById)),
  ]);

  // Send notification to the submitter
  await notifyExpenseApproved(
    expense.submittedById,
    expense.id,
    expense.title,
    {
      category: updated.category,
      amount: expense.amount,
      approverName: adminUser[0]?.name ?? "관리자",
      submitterName: submitterUser[0]?.name ?? "요청자",
      submitterEmail: submitterUser[0]?.email ?? "",
      companyId: expense.companyId,
      accountHolder: expense.accountHolder,
      isUrgent: expense.isUrgent,
      dueDate: expense.dueDate,
      description: expense.description,
      isPrePaid: expense.isPrePaid,
      prePaidPercentage: expense.prePaidPercentage,
      prePaidFixedAmount: await getPrePaidFixedAmount(expense.id),
    },
  );

  return updated;
}

// ---------------------------------------------------------------------------
// revertApproval -- ADMIN only. 승인 번복: APPROVED → SUBMITTED로 되돌림
// ---------------------------------------------------------------------------
export async function revertApproval(expenseId: string, adminId: string) {
  const [expense] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, expenseId));

  if (!expense) {
    throw new AppError("NOT_FOUND", "비용을 찾을 수 없습니다.");
  }

  if (expense.type !== "DEPOSIT_REQUEST") {
    throw new AppError(
      "FORBIDDEN",
      "입금요청만 승인 취소할 수 있습니다.",
    );
  }

  if (expense.status !== "APPROVED") {
    throw new AppError(
      "FORBIDDEN",
      "APPROVED 상태의 입금요청만 승인 취소할 수 있습니다.",
    );
  }

  // Use WHERE with status check to prevent race conditions (TOCTOU).
  // 후지급 플래그도 함께 리셋 — 재승인 시 낡은 후지급 상태가 남지 않도록.
  const [updated] = await db
    .update(expenses)
    .set({
      status: "SUBMITTED",
      approvedById: null,
      approvedAt: null,
      remainingPaymentRequested: false,
      remainingPaymentApproved: false,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(expenses.id, expenseId),
        eq(expenses.status, "APPROVED"),
      ),
    )
    .returning();

  if (!updated) {
    throw new AppError(
      "FORBIDDEN",
      "이미 처리된 요청입니다. 페이지를 새로고침해주세요.",
    );
  }

  // 승인으로 자동으로 찍힌 「지급 완료」였으면 지운다(사람이 직접 찍은 표시는 둔다).
  await syncPlanPaidSafely(updated.id, adminId, "unapproved");

  // Look up submitter for notification
  const [submitterUser] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, expense.submittedById));

  await notifyApprovalReverted(
    expense.submittedById,
    expense.id,
    expense.title,
    {
      category: updated.category,
      amount: expense.amount,
      submitterName: submitterUser?.name ?? "요청자",
      submitterEmail: submitterUser?.email ?? "",
      companyId: expense.companyId,
      currency: expense.currency,
      amountOriginal: expense.amountOriginal,
    },
  );

  return updated;
}

// ---------------------------------------------------------------------------
// rejectExpense -- ADMIN only
// ---------------------------------------------------------------------------
export async function rejectExpense(
  expenseId: string,
  adminId: string,
  rejectionReason: string,
) {
  const [expense] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, expenseId));

  if (!expense) {
    throw new AppError("NOT_FOUND", "비용을 찾을 수 없습니다.");
  }

  if (expense.type !== "DEPOSIT_REQUEST") {
    throw new AppError(
      "FORBIDDEN",
      "입금요청만 반려할 수 있습니다.",
    );
  }

  if (expense.status !== "SUBMITTED") {
    throw new AppError(
      "FORBIDDEN",
      "SUBMITTED 상태의 입금요청만 반려할 수 있습니다.",
    );
  }

  // Use WHERE with status check to prevent race conditions (TOCTOU).
  const [updated] = await db
    .update(expenses)
    .set({
      status: "REJECTED",
      rejectionReason,
      approvedById: adminId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(expenses.id, expenseId),
        eq(expenses.status, "SUBMITTED"),
      ),
    )
    .returning();

  if (!updated) {
    throw new AppError(
      "FORBIDDEN",
      "이미 처리된 요청입니다. 페이지를 새로고침해주세요.",
    );
  }

  // Send notification to the submitter
  await notifyExpenseRejected(
    expense.submittedById,
    expense.id,
    expense.title,
    rejectionReason,
  );

  return updated;
}

// ---------------------------------------------------------------------------
// 사입 → 약국 세금계산서 발행 관리
//
// 사용자가 발행을 두 번 놓쳤다. 그래서 "어디에 적어두느냐"보다 **미발행이
// 남아 있다는 걸 계속 드러내는 것**이 이 기능의 핵심이다.
//
// 사입 한 건 = 약국 여러 줄. 한 번 들여온 물건을 여러 약국에 나눠 납품하는
// 경우가 있어서다. 세금계산서는 공급받는자가 한 명이라 보통 약국 수만큼
// 발행하므로, 발행 여부도 줄마다 갖는다.
//
// 달을 묶는 기준은 비용의 거래일(transactionDate)이다. 납품일을 따로 받지
// 않기로 했고, 사입 시점이 곧 매입 시점이라 월 단위 정산과 어긋나지 않는다.
// ---------------------------------------------------------------------------

/**
 * 계산서 금액. 부가세는 **저장된 값**을 쓰고 합계는 둘의 합이다.
 *
 * 예전엔 공급가액에서 round(×0.1)로 파생했는데, 사용자가 총액으로 입력하면
 * 그 방식으로는 총액의 약 9%가 표현되지 않는다(drizzle/0018 참고).
 * vatAmount가 없는 옛 데이터만 파생으로 폴백한다.
 */
export function deriveInvoiceAmounts(supplyAmount: number, vatAmount?: number | null) {
  const vat = vatAmount ?? Math.round(supplyAmount * 0.1);
  return { supply: supplyAmount, vat, total: supplyAmount + vat };
}

/**
 * 발행 기한. 월말 일괄 → **익월 10일**까지.
 * 예: 2026-09 매입분 → 2026-10-10.
 */
export function invoiceDueDate(yearMonth: string): string {
  const [y, m] = yearMonth.split("-").map(Number);
  const dueY = m === 12 ? y + 1 : y;
  const dueM = m === 12 ? 1 : m + 1;
  return `${dueY}-${String(dueM).padStart(2, "0")}-10`;
}

/**
 * 약국 줄을 통째로 교체한다.
 *
 * **이미 발행 완료로 표시된 줄의 상태는 살린다.** 품목 오타 하나 고쳤다고
 * 발행 기록이 날아가면 그 건을 다시 발행하게 되고, 그게 이 기능이 막으려는
 * 실수다. 같은 줄인지는 (약국명, 사업자번호)로 판단한다 — 금액은 수정 대상이라
 * 키로 쓸 수 없다.
 */
async function replacePurchaseLines(expenseId: string, lines: PurchaseLineInput[]) {
  const existing = await db
    .select({
      pharmacyName: purchaseInvoiceLines.pharmacyName,
      pharmacyBizNo: purchaseInvoiceLines.pharmacyBizNo,
      invoiceIssuedAt: purchaseInvoiceLines.invoiceIssuedAt,
    })
    .from(purchaseInvoiceLines)
    .where(eq(purchaseInvoiceLines.expenseId, expenseId));

  const issuedBefore = new Map(
    existing
      .filter((r) => r.invoiceIssuedAt)
      .map((r) => [`${r.pharmacyName}|${r.pharmacyBizNo ?? ""}`, r.invoiceIssuedAt!]),
  );

  await db.delete(purchaseInvoiceLines).where(eq(purchaseInvoiceLines.expenseId, expenseId));
  if (lines.length === 0) return;

  await db.insert(purchaseInvoiceLines).values(
    lines.map((l, i) => {
      const bizNo = l.pharmacyBizNo ? normalizeBizNo(l.pharmacyBizNo) : null;
      const name = l.pharmacyName.trim();
      return {
        expenseId,
        pharmacyName: name,
        pharmacyBizNo: bizNo,
        supplyAmount: l.supplyAmount,
        vatAmount: l.vatAmount ?? Math.round(l.supplyAmount * 0.1),
        purchaseItems: l.purchaseItems?.trim() || null,
        invoiceIssuedAt: issuedBefore.get(`${name}|${bizNo ?? ""}`) ?? null,
        sortOrder: i,
      };
    }),
  );
}

export interface PurchaseInvoiceLineRow {
  id: string;
  expenseId: string;
  pharmacyName: string;
  pharmacyBizNo: string | null;
  supplyAmount: number;
  vat: number;
  total: number;
  purchaseItems: string | null;
  invoiceIssuedAt: Date | null;
}

export interface PurchaseInvoiceExpense {
  id: string;
  transactionDate: string;
  title: string;
  /** 매입 원가(비용 금액). 마진 확인용. */
  cost: number;
  companyName: string | null;
  submitterName: string | null;
  lines: PurchaseInvoiceLineRow[];
  unissuedCount: number;
}

export interface PurchaseInvoiceMonth {
  yearMonth: string;
  dueDate: string;
  expenses: PurchaseInvoiceExpense[];
  lineCount: number;
  issuedCount: number;
  unissuedCount: number;
  /** 미발행 줄의 합계 — 실제로 발행해야 할 금액. */
  unissuedTotal: number;
  totalSupply: number;
  totalVat: number;
  totalAmount: number;
}

/**
 * 사입 건을 **월별로** 묶어 돌려준다. 각 건 안에 약국 줄이 들어 있다.
 * 미발행이 남은 달이 위로 온다 — 할 일이 있는 달을 먼저 보여주는 게 목적이다.
 */
export async function getPurchaseInvoiceSummary(filter: {
  startDate?: string;
  endDate?: string;
  company?: string;
  status?: "all" | "unissued" | "issued";
}): Promise<PurchaseInvoiceMonth[]> {
  const conditions: ReturnType<typeof eq>[] = [
    eq(expenses.isPurchase, true),
    // 반려·취소는 실제 매입이 아니므로 발행 대상이 아니다.
    inArray(expenses.status, ["SUBMITTED", "APPROVED"]),
  ];
  if (filter.startDate) conditions.push(gte(expenses.transactionDate, filter.startDate));
  if (filter.endDate) conditions.push(lte(expenses.transactionDate, filter.endDate));
  if (filter.company) {
    const { getCompanyBySlug } = await import("@/services/company.service");
    const company = await getCompanyBySlug(filter.company);
    if (company) conditions.push(eq(expenses.companyId, company.id));
  }

  const rows = await db
    .select({
      expenseId: expenses.id,
      transactionDate: expenses.transactionDate,
      title: expenses.title,
      cost: expenses.amount,
      companyName: companies.name,
      submitterName: users.name,
      lineId: purchaseInvoiceLines.id,
      pharmacyName: purchaseInvoiceLines.pharmacyName,
      pharmacyBizNo: purchaseInvoiceLines.pharmacyBizNo,
      supplyAmount: purchaseInvoiceLines.supplyAmount,
      vatAmount: purchaseInvoiceLines.vatAmount,
      purchaseItems: purchaseInvoiceLines.purchaseItems,
      invoiceIssuedAt: purchaseInvoiceLines.invoiceIssuedAt,
      sortOrder: purchaseInvoiceLines.sortOrder,
    })
    .from(expenses)
    // inner join — 약국 줄이 없는 사입 건은 발행할 게 없으므로 이 화면에 안 나온다.
    .innerJoin(purchaseInvoiceLines, eq(purchaseInvoiceLines.expenseId, expenses.id))
    .leftJoin(companies, eq(expenses.companyId, companies.id))
    .leftJoin(users, eq(expenses.submittedById, users.id))
    .where(and(...conditions))
    .orderBy(desc(expenses.transactionDate), asc(purchaseInvoiceLines.sortOrder));

  // 상태 필터는 **줄 단위**로 건다. 한 건 안에 발행/미발행이 섞일 수 있어서다.
  const filtered = rows.filter((r) => {
    if (filter.status === "unissued") return !r.invoiceIssuedAt;
    if (filter.status === "issued") return !!r.invoiceIssuedAt;
    return true;
  });

  const byMonth = new Map<string, Map<string, PurchaseInvoiceExpense>>();
  for (const r of filtered) {
    const ym = r.transactionDate.slice(0, 7);
    const monthMap = byMonth.get(ym) ?? new Map<string, PurchaseInvoiceExpense>();
    const exp =
      monthMap.get(r.expenseId) ??
      {
        id: r.expenseId,
        transactionDate: r.transactionDate,
        title: r.title,
        cost: r.cost,
        companyName: r.companyName,
        submitterName: r.submitterName,
        lines: [],
        unissuedCount: 0,
      };
    const { vat, total } = deriveInvoiceAmounts(r.supplyAmount, r.vatAmount);
    exp.lines.push({
      id: r.lineId,
      expenseId: r.expenseId,
      pharmacyName: r.pharmacyName,
      pharmacyBizNo: r.pharmacyBizNo,
      supplyAmount: r.supplyAmount,
      vat,
      total,
      purchaseItems: r.purchaseItems,
      invoiceIssuedAt: r.invoiceIssuedAt,
    });
    if (!r.invoiceIssuedAt) exp.unissuedCount++;
    monthMap.set(r.expenseId, exp);
    byMonth.set(ym, monthMap);
  }

  const months: PurchaseInvoiceMonth[] = [...byMonth.entries()].map(([ym, expMap]) => {
    const list = [...expMap.values()];
    const allLines = list.flatMap((e) => e.lines);
    const unissued = allLines.filter((l) => !l.invoiceIssuedAt);
    return {
      yearMonth: ym,
      dueDate: invoiceDueDate(ym),
      expenses: list,
      lineCount: allLines.length,
      issuedCount: allLines.length - unissued.length,
      unissuedCount: unissued.length,
      unissuedTotal: unissued.reduce((a, l) => a + l.total, 0),
      totalSupply: allLines.reduce((a, l) => a + l.supplyAmount, 0),
      totalVat: allLines.reduce((a, l) => a + l.vat, 0),
      totalAmount: allLines.reduce((a, l) => a + l.total, 0),
    };
  });

  months.sort((a, b) => {
    if ((a.unissuedCount > 0) !== (b.unissuedCount > 0)) return a.unissuedCount > 0 ? -1 : 1;
    return b.yearMonth.localeCompare(a.yearMonth);
  });
  return months;
}

/**
 * 발행 완료 표시(또는 해제). ADMIN 전용 — 라우트에서 권한을 건다.
 *
 * lineIds를 배열로 받는 이유: 계산서 한 장으로 여러 약국을 처리한 경우
 * (같은 사업자의 여러 지점 등) 한 번에 체크해야 한다.
 */
export async function setInvoiceIssued(lineIds: string[], issued: boolean) {
  if (lineIds.length === 0) return [];
  const updated = await db
    .update(purchaseInvoiceLines)
    .set({ invoiceIssuedAt: issued ? new Date() : null, updatedAt: new Date() })
    .where(inArray(purchaseInvoiceLines.id, lineIds))
    .returning({ id: purchaseInvoiceLines.id, invoiceIssuedAt: purchaseInvoiceLines.invoiceIssuedAt });

  if (updated.length === 0) {
    throw new AppError("NOT_FOUND", "발행 대상을 찾을 수 없습니다.");
  }
  return updated;
}
