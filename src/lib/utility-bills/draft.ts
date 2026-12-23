import { z } from "zod";
import { BANK_LIST, normalizeBankName } from "@/lib/banks";
import type { OcrFields } from "@/lib/ocr/types";
import { OCR_MAX_UPLOAD_BYTES } from "@/lib/ocr/types";

export const MAX_UTILITY_BILL_BYTES = OCR_MAX_UPLOAD_BYTES;
export const MAX_UTILITY_BILLS = 20;
export const UTILITY_BILL_CATEGORY = "전기요금";
export const UTILITY_BILL_DOCUMENT = "전기요금 고지서";

export const cleanBillAccount = (value: string) => value.trim().replace(/[\s-]/g, "");

export const utilityBillRequestSchema = z.object({
  companyId: z.uuid("비용을 부담할 법인을 선택해주세요."),
  category: z.string().trim().min(1, "카테고리를 선택해주세요.").max(100),
  title: z.string().trim().min(1, "제목을 입력해주세요.").max(200),
  amount: z.number().int().min(1, "납부금액을 확인해주세요.").max(2147483647),
  dueDate: z.iso.date("납부기한을 확인해주세요.").nullable(),
  bankName: z.enum(BANK_LIST, "은행을 선택해주세요."),
  accountNumber: z.string().transform(cleanBillAccount).pipe(z.string().regex(/^\d{8,20}$/, "계좌번호 전체를 확인해주세요.")),
  accountHolder: z.string().trim().min(1, "예금주를 입력해주세요.").max(100),
});

export type BillAccount = { bankName: string; accountNumber: string; accountHolder: string };
export type BillFields = { title: string; amount: string; dueDate: string } & BillAccount;
export type BillDraft = {
  fields: BillFields;
  accounts: BillAccount[];
  blocked: boolean;
  warning: string | null;
};

export function billDraftFromOcr(fileName: string, ocr?: OcrFields): BillDraft {
  const bill = ocr?.utilityBill;
  const single = bill?.kind === "single";
  const candidates = new Map<string, BillAccount>();
  for (const candidate of single ? bill.accounts : []) {
    // '농협'만 보이면 농협은행과 지역농축협을 구분할 수 없다.
    const bankName = candidate.bankName.trim().replace(/\s/g, "") === "농협" ? null : normalizeBankName(candidate.bankName);
    const accountNumber = cleanBillAccount(candidate.accountNumber);
    if (!bankName || !/^\d{8,20}$/.test(accountNumber)) continue;
    const accountHolder = candidate.accountHolder?.trim().slice(0, 100) ?? "";
    const key = `${bankName}:${accountNumber}`;
    const prior = candidates.get(key);
    candidates.set(key, { bankName, accountNumber, accountHolder: prior && prior.accountHolder !== accountHolder ? "" : accountHolder });
  }
  const accounts = [...candidates.values()];
  // 은행 후보가 여럿이거나 일부 은행을 못 읽었을 때는 자동으로 고르지 않는다.
  const only = single && bill.accounts.length === 1 ? accounts[0] : undefined;
  const reliable = single && ocr?.confidence !== "low";
  const label = [bill?.location?.trim(), bill?.billingMonth].filter(Boolean).join(" · ");
  const baseName = fileName.replace(/\.[^.]+$/, "").trim();
  const amount = ocr?.totalAmount;
  const blocked = bill?.kind === "multiple";
  return {
    fields: {
      title: (label ? `전기요금 · ${label}` : baseName || UTILITY_BILL_CATEGORY).slice(0, 200),
      amount: reliable && typeof amount === "number" && Number.isSafeInteger(amount) && amount > 0 && amount <= 2147483647 ? String(amount) : "",
      dueDate: reliable && bill.dueDate ? bill.dueDate : "",
      bankName: reliable && only ? only.bankName : "",
      accountNumber: reliable && only ? only.accountNumber : "",
      accountHolder: reliable && only ? only.accountHolder : "",
    },
    accounts: reliable ? accounts : [],
    blocked,
    warning: blocked
      ? "한 파일에 여러 납부 건이 있어요. 고지서별로 파일을 나누어 다시 올려주세요."
      : !reliable
        ? "자동으로 읽지 못한 정보는 원본을 보고 입력해주세요."
        : !only && bill.accounts.length > 0
          ? "원본과 대조한 뒤 이 고지서에 사용할 은행과 계좌를 선택하거나 직접 입력해주세요."
          : null,
  };
}
