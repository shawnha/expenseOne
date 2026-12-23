import { db } from "@/lib/db";
import { canDeleteAttachment, canUploadAttachment } from "@/lib/expense-edit-access";
import { hasExpenseDelegationAccess, canActForExpenseCompany } from "@/lib/db/expense-company-access";
import { attachments, expenses } from "@/lib/db/schema";
import { and, eq, inArray, sql, sum } from "drizzle-orm";
import { createClient as createServerClient } from "@supabase/supabase-js";

// Service-role client for Storage operations (bypasses RLS)
export function getStorageClient() {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "application/pdf",
];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const MAX_TOTAL_SIZE_PER_EXPENSE = 50 * 1024 * 1024; // 50 MB
const STORAGE_BUCKET = "attachments";

// Magic byte signatures for file type verification.
// HEIC/HEIF require a structural check (ftyp box + brand), not a fixed prefix.
const MAGIC_BYTES: Record<string, number[][]> = {
  "image/jpeg": [[0xff, 0xd8, 0xff]],
  "image/png": [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  "image/webp": [[0x52, 0x49, 0x46, 0x46]], // RIFF header (WebP)
  "application/pdf": [[0x25, 0x50, 0x44, 0x46]], // %PDF
};

// HEIC/HEIF use the ISO Base Media File Format. Bytes 4-7 are 'ftyp'
// and bytes 8-11 are the major brand. iPhone photos most commonly come
// as 'heic' (single image) or 'heix' (newer iOS). We also accept the
// HEIF still-image brand 'mif1' and the HEVC sequence brands.
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1"]);

async function verifyHeicHeif(file: File): Promise<boolean> {
  // Read first 12 bytes: 4 size + 4 'ftyp' + 4 brand
  const buffer = await file.slice(0, 12).arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 12) return false;

  // bytes 4..7 must spell 'ftyp'
  if (
    bytes[4] !== 0x66 || // f
    bytes[5] !== 0x74 || // t
    bytes[6] !== 0x79 || // y
    bytes[7] !== 0x70    // p
  ) {
    return false;
  }

  const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  return HEIC_BRANDS.has(brand);
}

/**
 * Verify file content matches declared MIME type using magic bytes.
 * This prevents MIME type spoofing where an attacker sends a malicious
 * file with a forged Content-Type header.
 */
async function verifyMagicBytes(file: File, declaredMime: string): Promise<boolean> {
  if (declaredMime === "image/heic" || declaredMime === "image/heif") {
    return verifyHeicHeif(file);
  }

  const signatures = MAGIC_BYTES[declaredMime];
  if (!signatures) return false;

  const headerSize = Math.max(...signatures.map((s) => s.length));
  const buffer = await file.slice(0, headerSize).arrayBuffer();
  const bytes = new Uint8Array(buffer);

  return signatures.some((sig) =>
    sig.every((byte, i) => bytes[i] === byte),
  );
}

/**
 * 파일 하나의 형식·내용·크기 검사. 비용 첨부와 반복 지급 첨부(recurring-expense.service)가 같은 규칙을 쓴다.
 */
export async function validateUploadFile(file: File): Promise<void> {
  // 1. Validate MIME type (Content-Type header)
  if (!ALLOWED_MIME_TYPES.includes(file.type)) {
    throw new AppError(
      "VALIDATION_ERROR",
      `허용되지 않는 파일 형식입니다. 허용 형식: JPEG, PNG, WebP, PDF`,
    );
  }

  // 1b. Verify file content matches declared MIME type (magic bytes)
  const isValidContent = await verifyMagicBytes(file, file.type);
  if (!isValidContent) {
    throw new AppError(
      "VALIDATION_ERROR",
      `파일 내용이 선언된 형식과 일치하지 않습니다. 유효한 JPEG, PNG, WebP, PDF 파일만 업로드해주세요.`,
    );
  }

  // 2. Validate individual file size
  if (file.size > MAX_FILE_SIZE) {
    throw new AppError(
      "VALIDATION_ERROR",
      `파일 크기가 10MB를 초과합니다.`,
    );
  }
}

/** 업로드한 파일의 첨부 레코드. 호출자가 적절한 권한과 파일 형식을 확인한 뒤 사용한다. */
export async function storeExpenseAttachment(params: {
  file: File;
  expenseId: string;
  fileKey: string;
  documentType: string;
  uploadedById: string;
}) {
  const { file, expenseId, fileKey, documentType, uploadedById } = params;
  const bucket = getStorageClient().storage.from(STORAGE_BUCKET);
  const { error } = await bucket.upload(fileKey, file, { contentType: file.type, upsert: false });
  if (error) {
    console.error("Supabase storage upload error:", error.message);
    throw new AppError("INTERNAL_ERROR", "파일 업로드에 실패했습니다. 잠시 후 다시 시도해주세요.");
  }
  return {
    expenseId,
    documentType,
    fileName: file.name,
    fileKey,
    fileUrl: bucket.getPublicUrl(fileKey).data.publicUrl,
    fileSize: file.size,
    mimeType: file.type,
    uploadedById,
  };
}

export async function discardExpenseAttachmentFile(fileKey: string) {
  const { error } = await getStorageClient().storage.from(STORAGE_BUCKET).remove([fileKey]);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// uploadAttachment
// ---------------------------------------------------------------------------
export async function uploadAttachment(params: {
  file: File;
  expenseId: string;
  documentType: string;
  uploadedById: string;
  /** 관리자는 남의 비용에도 올린다(2026-10-04). uploadedById 는 올린 관리자 그대로 — 누가 올렸는지 남는다. */
  uploaderRole: "MEMBER" | "ADMIN";
}) {
  const { file, expenseId, documentType, uploadedById, uploaderRole } = params;

  await validateUploadFile(file);

  // 3. Check total size per expense
  const existing = await db
    .select({ totalSize: sum(attachments.fileSize) })
    .from(attachments)
    .where(eq(attachments.expenseId, expenseId));

  const currentTotal = Number(existing[0]?.totalSize ?? 0);
  if (currentTotal + file.size > MAX_TOTAL_SIZE_PER_EXPENSE) {
    throw new AppError(
      "VALIDATION_ERROR",
      `비용당 총 첨부파일 크기가 50MB를 초과합니다.`,
    );
  }

  // 4. Verify expense exists AND the uploader may attach (작성자 또는 관리자 — lib/expense-edit-access.ts)
  const [expense] = await db
    .select({ id: expenses.id, companyId: expenses.companyId, submittedById: expenses.submittedById, status: expenses.status, type: expenses.type })
    .from(expenses)
    .where(eq(expenses.id, expenseId));

  if (!expense) {
    throw new AppError("NOT_FOUND", "비용을 찾을 수 없습니다.");
  }

  // REJECTED / CANCELLED stays blocked — those are dead-end states.
  // APPROVED is now allowed: deposit requests sometimes need late
  // receipts (e.g. 영수증 보충), and corporate-card entries are
  // auto-APPROVED at creation so the initial upload has to land here too.
  // Audit trail is preserved by the delete restriction below.
  const canDelegate = await hasExpenseDelegationAccess(uploadedById, expense.companyId);
  if (!canUploadAttachment(expense, { id: uploadedById, role: uploaderRole, canDelegate })) {
    throw new AppError(
      "FORBIDDEN",
      expense.status === "REJECTED" || expense.status === "CANCELLED"
        ? "반려/취소된 비용에는 파일을 첨부할 수 없습니다."
        : "본인이 제출한 비용에만 파일을 첨부할 수 있습니다.",
    );
  }

  // 5. Upload to Supabase Storage
  const timestamp = Date.now();
  const sanitizedName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const fileKey = `${expenseId}/${timestamp}_${sanitizedName}`;

  const values = await storeExpenseAttachment({ file, expenseId, fileKey, documentType, uploadedById });
  if (uploaderRole !== "ADMIN" && (expense.submittedById !== uploadedById || expense.status === "REJECTED")) {
    try {
      return await db.transaction(async (tx) => {
        const [current] = await tx.select({ id: expenses.id }).from(expenses).where(and(
          eq(expenses.id, expenseId),
          eq(expenses.companyId, expense.companyId),
          eq(expenses.type, "DEPOSIT_REQUEST"),
          inArray(expenses.status, ["SUBMITTED", "REJECTED"]),
          canActForExpenseCompany(uploadedById, sql`${expenses.companyId}`),
        )).for("update");
        if (!current) throw new AppError("FORBIDDEN", "비용 상태나 담당 법인 권한이 변경되었습니다.");
        const [attachment] = await tx.insert(attachments).values(values).returning();
        return attachment;
      });
    } catch (error) {
      await discardExpenseAttachmentFile(fileKey).catch(() => undefined);
      throw error;
    }
  }
  const [attachment] = await db.insert(attachments).values(values).returning();

  return attachment;
}

// ---------------------------------------------------------------------------
// deleteAttachment
// ---------------------------------------------------------------------------
export async function deleteAttachment(
  attachmentId: string,
  actor: { id: string; role: "MEMBER" | "ADMIN" },
) {
  // 1. Find the attachment
  const [attachment] = await db
    .select()
    .from(attachments)
    .where(eq(attachments.id, attachmentId));

  if (!attachment) {
    throw new AppError("NOT_FOUND", "첨부파일을 찾을 수 없습니다.");
  }

  // 2. 권한 — 올린 사람 또는 관리자(2026-10-04, lib/expense-edit-access.ts).
  // REJECTED는 dead-end이므로 첨부 삭제 차단. APPROVED는 후속으로
  // 영수증을 교체하는 케이스가 있어 허용 — 새 영수증을 올린 뒤 옛 것을
  // 지우는 흐름을 막으면 사용자가 같은 비용에 영수증 2장을 남기게 된다.
  const [expense] = await db
    .select({ status: expenses.status, submittedById: expenses.submittedById, companyId: expenses.companyId })
    .from(expenses)
    .where(eq(expenses.id, attachment.expenseId));

  if (!canDeleteAttachment(attachment, expense, actor) ||
      (actor.role !== "ADMIN" && expense && expense.submittedById !== actor.id &&
        !await hasExpenseDelegationAccess(actor.id, expense.companyId))) {
    throw new AppError(
      "FORBIDDEN",
      expense?.status === "REJECTED"
        ? "반려된 비용의 첨부파일은 삭제할 수 없습니다."
        : "본인이 업로드한 파일만 삭제할 수 있습니다.",
    );
  }

  // 3. Delete from Supabase Storage
  const supabase = getStorageClient();
  const { error: storageError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .remove([attachment.fileKey]);

  if (storageError) {
    console.error("Storage delete error:", storageError);
    // Continue to delete DB record even if storage delete fails
  }

  // 4. Delete from DB
  const [deleted] = await db
    .delete(attachments)
    .where(eq(attachments.id, attachmentId))
    .returning();

  return deleted;
}

// ---------------------------------------------------------------------------
// getAttachmentsByExpenseId
// ---------------------------------------------------------------------------
export async function getAttachmentsByExpenseId(expenseId: string) {
  const rows = await db
    .select()
    .from(attachments)
    .where(eq(attachments.expenseId, expenseId));

  // 파일 이름 순 정렬 (같은 이름끼리 묶이도록, 한글/숫자 자연정렬)
  rows.sort((a, b) =>
    a.fileName.localeCompare(b.fileName, "ko", { numeric: true, sensitivity: "base" }),
  );

  return rows;
}

// ---------------------------------------------------------------------------
// AppError helper
// ---------------------------------------------------------------------------
export class AppError extends Error {
  constructor(
    public code:
      | "VALIDATION_ERROR"
      | "UNAUTHORIZED"
      | "FORBIDDEN"
      | "NOT_FOUND"
      | "INTERNAL_ERROR",
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}
