import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAuth, validateOrigin } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { attachments, expenses } from "@/lib/db/schema";
import { todayKST } from "@/lib/plans/pick-ui";
import { MAX_UTILITY_BILL_BYTES, UTILITY_BILL_DOCUMENT, utilityBillRequestSchema } from "@/lib/utility-bills/draft";
import { depositRequestSubmitSchema } from "@/lib/validations/expense";
import { AppError, discardExpenseAttachmentFile, storeExpenseAttachment, validateUploadFile } from "@/services/attachment.service";
import { createExpense } from "@/services/expense.service";

export const maxDuration = 60;

async function getSubmittedBill(id: string, userId: string, prefix: string) {
  const [row] = await db.select({ id: expenses.id, fileKey: attachments.fileKey })
    .from(expenses)
    .innerJoin(attachments, and(eq(attachments.expenseId, expenses.id), like(attachments.fileKey, `${prefix}%`)))
    .where(and(eq(expenses.id, id), eq(expenses.submittedById, userId), eq(expenses.type, "DEPOSIT_REQUEST")))
    .limit(1);
  return row;
}

export async function POST(request: NextRequest) {
  try {
    const originError = validateOrigin(request);
    if (originError) return originError;
    const user = await requireAuth();
    const form = await request.formData();
    const id = z.uuidv4().safeParse(form.get("requestId"));
    const file = form.get("file");
    const raw = form.get("data");
    if (!id.success || !(file instanceof File) || file.size === 0 || typeof raw !== "string") {
      return errorResponse("VALIDATION_ERROR", "고지서와 납부 정보를 확인해주세요.");
    }
    if (file.size > MAX_UTILITY_BILL_BYTES) return errorResponse("VALIDATION_ERROR", "고지서는 파일당 4MB까지 올릴 수 있어요.");
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return errorResponse("VALIDATION_ERROR", "납부 정보를 읽을 수 없습니다."); }
    const parsed = utilityBillRequestSchema.safeParse(input);
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", parsed.error.issues[0].message);
    const expenseInput = depositRequestSubmitSchema.parse({ ...parsed.data, type: "DEPOSIT_REQUEST", currency: "KRW", transactionDate: todayKST() });

    // 같은 고지서 행을 다시 제출할 때 비용 PK를 재사용한다. 소유자와 초기 증빙을 확인한 건만 재응답한다.
    const prefix = `${id.data}/utility-bill/`;
    if (await getSubmittedBill(id.data, user.id, prefix)) return NextResponse.json({ data: { id: id.data } });
    await validateUploadFile(file);
    const stored = await storeExpenseAttachment({
      file, expenseId: id.data, fileKey: `${prefix}${randomUUID()}`, documentType: UTILITY_BILL_DOCUMENT, uploadedById: user.id,
    });
    try {
      const expense = await createExpense(expenseInput, user.id, user.name, user.email, user.companyId, { initialAttachment: stored });
      return NextResponse.json({ data: { id: expense.id } }, { status: 201 });
    } catch (error) {
      const existing = await getSubmittedBill(id.data, user.id, prefix);
      const code = (error as { cause?: { code?: string } })?.cause?.code;
      // 결과가 불확실하면 실제 저장된 파일을 지우지 않는다.
      if ((existing && existing.fileKey !== stored.fileKey) || (!existing && (error instanceof AppError || code === "23505"))) {
        await discardExpenseAttachmentFile(stored.fileKey).catch(() => console.error("[UtilityBill] unused file cleanup failed"));
      }
      if (existing) return NextResponse.json({ data: { id: existing.id } });
      if (code === "23505") return errorResponse("VALIDATION_ERROR", "이 요청 번호는 이미 사용되었습니다. 비용 목록에서 확인해주세요.");
      throw error;
    }
  } catch (error) {
    return handleError(error);
  }
}
