import { z } from "zod";

export const settlementMonthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
export const settlementSubjectSchema = z.object({
  brandName: z.string().trim().min(1).max(100),
  month: settlementMonthSchema,
  /** 공급하는 자 사업자등록번호(숫자 10자리). 빼면 기존 값을 그대로 둔다. */
  bizNo: z.string().regex(/^\d{10}$/).nullish(),
}).strict();
export const settlementSourceSchema = z.enum(["PLAN", "REQUEST"]);
export type SettlementSource = z.infer<typeof settlementSourceSchema>;
export type SettlementSubject = z.infer<typeof settlementSubjectSchema>;

export function currentSettlementMonth() {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: "Asia/Seoul" }).format(new Date());
}
