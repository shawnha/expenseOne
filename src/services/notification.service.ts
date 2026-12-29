import { db } from "@/lib/db";
import { notifications, users } from "@/lib/db/schema";
import { eq, and, desc, count, lt, inArray } from "drizzle-orm";
import { notifySlackApproved, notifySlackApprovalReverted } from "./slack.service";
import { sendPushToUser, sendPushToAdmins } from "./push.service";
import { prePaidSplit } from "@/lib/utils/pre-paid";

// ---------------------------------------------------------------------------
// createNotification
// ---------------------------------------------------------------------------
export async function createNotification(data: {
  recipientId: string;
  type: "DEPOSIT_APPROVED" | "DEPOSIT_REJECTED" | "NEW_DEPOSIT_REQUEST" | "REMAINING_PAYMENT_REQUEST" | "REMAINING_PAYMENT_APPROVED" | "NEW_USER_JOINED" | "DUE_DATE_REMINDER" | "GOWID_NEW_TRANSACTION";
  title: string;
  message: string;
  relatedExpenseId?: string | null;
  linkUrl?: string | null;
}) {
  const [notification] = await db
    .insert(notifications)
    .values({
      recipientId: data.recipientId,
      type: data.type,
      title: data.title,
      message: data.message,
      relatedExpenseId: data.relatedExpenseId ?? null,
      linkUrl: data.linkUrl ?? null,
    })
    .returning();

  return notification;
}

// ---------------------------------------------------------------------------
// getNotifications -- paginated list for a user
// ---------------------------------------------------------------------------
export async function getNotifications(
  userId: string,
  page = 1,
  limit = 20,
) {
  // 첫 페이지 조회 시 오래된 알림 정리 (비동기, 응답 차단 안 함)
  if (page === 1) {
    cleanupNotifications(userId).catch(() => {});
  }

  const offset = (page - 1) * limit;

  const [items, totalResult] = await Promise.all([
    db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientId, userId))
      .orderBy(desc(notifications.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: count() })
      .from(notifications)
      .where(eq(notifications.recipientId, userId)),
  ]);

  const total = totalResult[0]?.count ?? 0;

  return {
    data: items,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

// ---------------------------------------------------------------------------
// getUnreadCount
// ---------------------------------------------------------------------------
export async function getUnreadCount(userId: string): Promise<number> {
  const result = await db
    .select({ count: count() })
    .from(notifications)
    .where(
      and(
        eq(notifications.recipientId, userId),
        eq(notifications.isRead, false),
      ),
    );

  return result[0]?.count ?? 0;
}

// ---------------------------------------------------------------------------
// markAsRead -- single notification
// ---------------------------------------------------------------------------
export async function markAsRead(notificationId: string, userId: string) {
  const [updated] = await db
    .update(notifications)
    .set({
      isRead: true,
      readAt: new Date(),
    })
    .where(
      and(
        eq(notifications.id, notificationId),
        eq(notifications.recipientId, userId),
      ),
    )
    .returning();

  return updated ?? null;
}

// ---------------------------------------------------------------------------
// markAllAsRead
// ---------------------------------------------------------------------------
export async function markAllAsRead(userId: string) {
  await db
    .update(notifications)
    .set({
      isRead: true,
      readAt: new Date(),
    })
    .where(
      and(
        eq(notifications.recipientId, userId),
        eq(notifications.isRead, false),
      ),
    );
}

// ---------------------------------------------------------------------------
// cleanupNotifications -- 30일 지난 읽은 알림 삭제 + 최대 200건 유지
// ---------------------------------------------------------------------------
const MAX_NOTIFICATIONS = 200;
const CLEANUP_DAYS = 30;

export async function cleanupNotifications(userId: string) {
  try {
    // 1) 30일 지난 읽은 알림 삭제
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - CLEANUP_DAYS);

    await db
      .delete(notifications)
      .where(
        and(
          eq(notifications.recipientId, userId),
          eq(notifications.isRead, true),
          lt(notifications.createdAt, cutoff),
        ),
      );

    // 2) 200건 초과 시 오래된 읽은 알림부터 삭제
    const totalResult = await db
      .select({ count: count() })
      .from(notifications)
      .where(eq(notifications.recipientId, userId));

    const total = totalResult[0]?.count ?? 0;

    if (total > MAX_NOTIFICATIONS) {
      const excess = total - MAX_NOTIFICATIONS;
      // 읽은 알림 중 가장 오래된 것부터 삭제
      const oldReadIds = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.recipientId, userId),
            eq(notifications.isRead, true),
          ),
        )
        .orderBy(notifications.createdAt)
        .limit(excess);

      if (oldReadIds.length > 0) {
        await db
          .delete(notifications)
          .where(
            inArray(
              notifications.id,
              oldReadIds.map((r) => r.id),
            ),
          );
      }
    }
  } catch (err) {
    console.error("[Notification Cleanup] 실패:", err);
  }
}

// ---------------------------------------------------------------------------
// Helper: build expense URL
// ---------------------------------------------------------------------------
function expenseUrl(expenseId: string): string {
  const base = process.env.NEXT_PUBLIC_APP_URL || "https://expenseone.vercel.app";
  return `${base}/expenses/${expenseId}`;
}

// ---------------------------------------------------------------------------
// notifyExpenseApproved -- send approval notification to submitter
// ---------------------------------------------------------------------------
export async function notifyExpenseApproved(
  submitterId: string,
  expenseId: string,
  expenseTitle: string,
  extra?: {
    category: string;
    amount: number;
    approverName: string;
    submitterName: string;
    submitterEmail: string;
    companyId?: string | null;
    accountHolder?: string | null;
    isUrgent?: boolean;
    dueDate?: string | null;
    description?: string | null;
    isPrePaid?: boolean;
    prePaidPercentage?: number | null;
    prePaidFixedAmount?: number | null;
  },
) {
  // 부분 선지급이면 "잔금은 후지급 요청을 해야 나간다"를 승인 알림에서 바로 말한다 —
  // 상세 맨 아래 버튼만으로는 요청해야 한다는 걸 몰라 잔금이 묵었다(2026-10-16 오너).
  const split = extra ? prePaidSplit(extra) : null;
  const message = split
    ? `"${expenseTitle}" 선지급 ${split.prePaidAmount.toLocaleString("ko-KR")}원이 승인되었습니다. 잔금 ${split.remainingAmount.toLocaleString("ko-KR")}원은 상세 화면에서 후지급 요청을 해주세요.`
    : `"${expenseTitle}" 입금요청이 승인되었습니다.`;
  const notification = await createNotification({
    recipientId: submitterId,
    type: "DEPOSIT_APPROVED",
    title: "입금요청이 승인되었습니다",
    message,
    relatedExpenseId: expenseId,
  });

  // Await Slack + Push to prevent Vercel serverless from killing them
  const sideEffects: Promise<unknown>[] = [];

  if (extra) {
    sideEffects.push(
      notifySlackApproved({
        category: extra.category,
        submitterEmail: extra.submitterEmail,
        submitterName: extra.submitterName,
        approverName: extra.approverName,
        title: expenseTitle,
        amount: extra.amount,
        expenseUrl: expenseUrl(expenseId),
        companyId: extra.companyId ?? undefined,
        accountHolder: extra.accountHolder,
        isUrgent: extra.isUrgent,
        dueDate: extra.dueDate,
        description: extra.description,
        isPrePaid: extra.isPrePaid,
        prePaidPercentage: extra.prePaidPercentage,
        prePaidFixedAmount: extra.prePaidFixedAmount,
      }).catch((err) => console.error("[Slack] 승인 알림 실패:", err)),
    );
  }

  sideEffects.push(
    sendPushToUser(
      submitterId,
      "입금요청 승인",
      message,
      expenseUrl(expenseId),
    ).catch((err) => console.error("[Push] 승인 알림 실패:", err)),
  );

  await Promise.allSettled(sideEffects);

  return notification;
}

// ---------------------------------------------------------------------------
// notifyExpenseRejected -- send rejection notification to submitter
// ---------------------------------------------------------------------------
export async function notifyExpenseRejected(
  submitterId: string,
  expenseId: string,
  expenseTitle: string,
  rejectionReason: string,
) {
  const notification = await createNotification({
    recipientId: submitterId,
    type: "DEPOSIT_REJECTED",
    title: "입금요청이 반려되었습니다",
    message: `"${expenseTitle}" 입금요청이 반려되었습니다. 사유: ${rejectionReason}`,
    relatedExpenseId: expenseId,
  });

  // Await Push to prevent Vercel serverless from killing it
  await sendPushToUser(
    submitterId,
    "입금요청 반려",
    `"${expenseTitle}" 입금요청이 반려되었습니다.`,
    expenseUrl(expenseId),
  ).catch((err) => console.error("[Push] 반려 알림 실패:", err));

  return notification;
}

// ---------------------------------------------------------------------------
// notifyNewDepositRequest -- notify all ADMINs about a new deposit request
// ---------------------------------------------------------------------------
export async function notifyNewDepositRequest(
  expenseId: string,
  expenseTitle: string,
  submitterName: string,
  extra?: {
    amount: number;
    category: string;
    submitterEmail: string;
    companyId?: string | null;
    isUrgent?: boolean;
    currency?: string | null;
    amountOriginal?: number | null;
  },
) {
  // Find all active ADMINs
  const admins = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(and(eq(users.role, "ADMIN"), eq(users.isActive, true)));

  if (admins.length === 0) return [];

  const urgentPrefix = extra?.isUrgent ? "🚨 [긴급] " : "";

  const notificationValues = admins.map((admin) => ({
    recipientId: admin.id,
    type: "NEW_DEPOSIT_REQUEST" as const,
    title: `${urgentPrefix}새 입금요청이 등록되었습니다`,
    message: `${submitterName}님이 "${expenseTitle}" 입금요청을 제출했습니다.`,
    relatedExpenseId: expenseId,
  }));

  const created = await db
    .insert(notifications)
    .values(notificationValues)
    .returning();

  // Await Push to prevent Vercel serverless from killing it
  const pushAmount = extra?.amount
    ? `${extra.amount.toLocaleString()}원`
    : "";
  await sendPushToAdmins(
    `${urgentPrefix}새 입금요청`,
    `${submitterName} - "${expenseTitle}" ${pushAmount}`,
    expenseUrl(expenseId),
  ).catch((err) => console.error("[Push] 새 입금요청 알림 실패:", err));

  return created;
}

// ---------------------------------------------------------------------------
// notifyApprovedExpenseEdited -- 승인된 입금요청의 돈 관련 칸이 바뀌면 관리자에게 알림
//
// 2026-09-23 오너 결정으로 작성자도 승인 뒤 수정이 된다(막지 않는다). 대신 승인한 내용과
// 지급할 내용이 조용히 어긋나지 않도록 알린다. 알림 종류는 새로 만들지 않고
// NEW_DEPOSIT_REQUEST 를 그대로 쓴다 — notification_type 에 값을 더하면 ERP 복제가 멈춘다.
// ---------------------------------------------------------------------------
export async function notifyApprovedExpenseEdited(
  expenseId: string,
  expenseTitle: string,
  message: string,
  editorId: string,
) {
  const admins = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "ADMIN"), eq(users.isActive, true)));

  // 고친 사람이 관리자면 자기 자신에게는 보내지 않는다.
  const recipients = admins.filter((a) => a.id !== editorId);
  if (recipients.length === 0) return [];

  const created = await db
    .insert(notifications)
    .values(
      recipients.map((admin) => ({
        recipientId: admin.id,
        type: "NEW_DEPOSIT_REQUEST" as const,
        title: "승인된 입금요청이 수정되었습니다",
        message,
        relatedExpenseId: expenseId,
      })),
    )
    .returning();

  await sendPushToAdmins(
    "승인된 입금요청 수정",
    message,
    expenseUrl(expenseId),
  ).catch((err) => console.error("[Push] 승인 후 수정 알림 실패:", err));

  return created;
}

// ---------------------------------------------------------------------------
// notifyApprovalReverted -- 승인 번복 시 요청자에게 알림
// ---------------------------------------------------------------------------
export async function notifyApprovalReverted(
  submitterId: string,
  expenseId: string,
  expenseTitle: string,
  extra?: {
    category: string;
    amount: number;
    submitterName: string;
    submitterEmail: string;
    companyId?: string | null;
    currency?: string | null;
    amountOriginal?: number | null;
  },
) {
  // NOTE: notification_type은 DB enum이라 신규 값 추가에 마이그레이션이 필요.
  // 알림 UI는 type으로 분기하지 않으므로 DEPOSIT_REJECTED를 재사용한다.
  const notification = await createNotification({
    recipientId: submitterId,
    type: "DEPOSIT_REJECTED",
    title: "입금요청 승인이 취소되었습니다",
    message: `"${expenseTitle}" 입금요청 승인이 취소되어 승인 대기 상태로 변경되었습니다.`,
    relatedExpenseId: expenseId,
  });

  // Await Slack + Push to prevent Vercel serverless from killing them
  const sideEffects: Promise<unknown>[] = [];

  if (extra) {
    sideEffects.push(
      notifySlackApprovalReverted({
        category: extra.category,
        submitterEmail: extra.submitterEmail,
        submitterName: extra.submitterName,
        title: expenseTitle,
        amount: extra.amount,
        expenseUrl: expenseUrl(expenseId),
        companyId: extra.companyId ?? undefined,
        currency: extra.currency,
        amountOriginal: extra.amountOriginal,
      }).catch((err) => console.error("[Slack] 승인 취소 알림 실패:", err)),
    );
  }

  sideEffects.push(
    sendPushToUser(
      submitterId,
      "입금요청 승인 취소",
      `"${expenseTitle}" 승인이 취소되어 승인 대기 상태로 변경되었습니다.`,
      expenseUrl(expenseId),
    ).catch((err) => console.error("[Push] 승인 취소 알림 실패:", err)),
  );

  await Promise.allSettled(sideEffects);

  return notification;
}

// ---------------------------------------------------------------------------
// 세금계산서 발행 요청(drizzle/0026) 알림. 알림 종류는 새로 만들지 않는다 — notification_type 에
// 값을 더하면 ERP 복제 CHECK 가 멈춘다. 요청은 NEW_DEPOSIT_REQUEST, 발행 완료는 DEPOSIT_APPROVED 를
// 빌려 쓰고, 누르면 linkUrl(세금계산서 화면)로 간다.
// ---------------------------------------------------------------------------

function appUrl(path: string): string {
  const base = process.env.NEXT_PUBLIC_APP_URL || "https://expenseone.vercel.app";
  return `${base}${path}`;
}

/** 새 발행 요청 → 관리자 전원(요청한 사람이 관리자면 본인 제외). */
export async function notifyTaxInvoiceRequested(args: {
  requestId: string;
  requesterId: string;
  requesterName: string;
  buyerName: string;
  total: number;
}) {
  const admins = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "ADMIN"), eq(users.isActive, true)));
  const recipients = admins.filter((a) => a.id !== args.requesterId);
  if (recipients.length === 0) return [];

  const link = `/tax-invoices?focus=${args.requestId}`;
  const message = `${args.requesterName}님이 "${args.buyerName}" 세금계산서 발행을 요청했습니다 (${args.total.toLocaleString("ko-KR")}원).`;
  const created = await db
    .insert(notifications)
    .values(
      recipients.map((admin) => ({
        recipientId: admin.id,
        type: "NEW_DEPOSIT_REQUEST" as const,
        title: "세금계산서 발행 요청",
        message,
        linkUrl: link,
      })),
    )
    .returning();

  await sendPushToAdmins("세금계산서 발행 요청", message, appUrl(link)).catch((err) =>
    console.error("[Push] 세금계산서 요청 알림 실패:", err),
  );
  return created;
}

/** 발행 완료 → 요청한 사람. */
export async function notifyTaxInvoiceIssued(args: {
  requestId: string;
  requesterId: string;
  buyerName: string;
  total: number;
}) {
  const link = `/tax-invoices?focus=${args.requestId}`;
  const message = `"${args.buyerName}" 세금계산서가 발행되었습니다 (${args.total.toLocaleString("ko-KR")}원).`;
  const created = await createNotification({
    recipientId: args.requesterId,
    type: "DEPOSIT_APPROVED",
    title: "세금계산서 발행 완료",
    message,
    linkUrl: link,
  });
  await sendPushToUser(args.requesterId, "세금계산서 발행 완료", message, appUrl(link)).catch((err) =>
    console.error("[Push] 세금계산서 발행 알림 실패:", err),
  );
  return created;
}
