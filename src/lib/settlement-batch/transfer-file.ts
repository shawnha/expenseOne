// ---------------------------------------------------------------------------
// 우리은행 대량이체(총괄기재) 업로드 파일.
//
// 은행 샘플(Downloads/(총괄기재)대량이체샘플.xls)은 머리글 없이 8열이다:
//   입금은행 · 입금계좌번호 · 이체금액 · 수취인 · 생년월일/사업자번호 · CMS코드 · 받는분 통장표시 · 내부메모
// 운영 요청에 따라 맨 위에 항목 이름 한 줄을 둔다(업로드 화면이 머리글을 못 넘기면 첫 줄을 지우고 올린다).
//
// - 은행은 금융결제원 3자리 코드로 쓴다. 샘플이 "020"을 받으므로 코드가 이름 표기 차이보다 안전하다.
//   코드는 토스페이먼츠 기관 코드표의 「금융결제원 공식 코드」 열과 대조했다(2026-11-30).
//   표에 없는 한국수출입은행은 넣지 않는다 — 그 은행 건은 파일에서 빠지고 사유가 보인다.
// - 계좌번호는 **문자** 칸. 숫자 칸이면 앞자리 0이 사라진다(0325…, 0219… 같은 계좌가 실제로 있다).
// - 원화·선지급 아님만 넣는다. 달러·선지급 건은 이체액이 요청액과 달라 사람이 따로 본다.
// ---------------------------------------------------------------------------

import { normalizeBankName, type BankName } from "@/lib/banks";

export const TRANSFER_BANK_CODES: Partial<Record<BankName, string>> = {
  KB국민은행: "004",
  신한은행: "088",
  하나은행: "081",
  우리은행: "020",
  SC제일은행: "023",
  한국씨티은행: "027",
  IBK기업은행: "003",
  NH농협은행: "011",
  지역농축협: "012",
  Sh수협은행: "007",
  대구은행: "031",
  부산은행: "032",
  광주은행: "034",
  전북은행: "037",
  경남은행: "039",
  제주은행: "035",
  카카오뱅크: "090",
  케이뱅크: "089",
  토스뱅크: "092",
  KDB산업은행: "002",
  새마을금고: "045",
  신협: "048",
  우체국: "071",
  저축은행: "050",
};

export const TRANSFER_HEADER = [
  "입금은행", "입금계좌번호", "이체금액", "수취인", "생년월일/사업자번호", "CMS코드", "받는분 통장표시내용", "내부 메모",
] as const;

export interface TransferSource {
  brandName: string;
  title: string;
  amount: number;
  currency: string;
  isPrePaid: boolean;
  bankName: string | null;
  accountHolder: string | null;
  accountNumber: string | null;
  bizNo?: string | null;
}

export interface TransferLine {
  bankCode: string;
  accountNumber: string;
  amount: number;
  accountHolder: string;
  /** 생년월일/사업자번호 칸. 모르면 빈칸 */
  bizNo: string;
  memo: string;
}

export interface TransferPlan {
  lines: TransferLine[];
  total: number;
  skipped: { brandName: string; reason: string }[];
}

/** 받는분 통장에 찍히는 글자. 은행이 보통 한글 7자 안팎에서 자르므로 짧게 둔다. */
export const RECEIVER_TEXT_MAX = 10;

export function planTransfer(rows: TransferSource[], memoPrefix: string): TransferPlan {
  const lines: TransferLine[] = [];
  const skipped: TransferPlan["skipped"] = [];
  for (const row of rows) {
    const skip = (reason: string) => skipped.push({ brandName: row.brandName, reason });
    if (row.currency !== "KRW") { skip("원화가 아닌 요청"); continue; }
    if (row.isPrePaid) { skip("선지급 요청 — 이체액을 따로 확인"); continue; }
    if (!Number.isSafeInteger(row.amount) || row.amount <= 0) { skip("금액 확인 필요"); continue; }
    // 수정 화면은 은행을 직접 타이핑한다("국민", "지역농협" 등). 목록 이름으로 맞춘 뒤 코드를 찾는다.
    const bank = normalizeBankName(row.bankName);
    const bankCode = bank ? TRANSFER_BANK_CODES[bank] : undefined;
    if (!bankCode) { skip(row.bankName ? `은행 코드 없음(${row.bankName})` : "은행 없음"); continue; }
    const accountNumber = (row.accountNumber ?? "").replace(/[\s-]/g, "");
    if (!/^\d{6,20}$/.test(accountNumber)) { skip("계좌번호 확인 필요"); continue; }
    const accountHolder = (row.accountHolder ?? "").trim();
    if (!accountHolder) { skip("예금주 없음"); continue; }
    lines.push({
      bankCode, accountNumber, amount: row.amount, accountHolder,
      bizNo: /^\d{10}$/.test(row.bizNo ?? "") ? (row.bizNo as string) : "",
      memo: `${memoPrefix} ${row.brandName}`.trim().slice(0, 40),
    });
  }
  return { lines, total: lines.reduce((sum, line) => sum + line.amount, 0), skipped };
}

/** .xls(BIFF8) 바이트. 서버에서만 부른다. */
export async function buildTransferXls(plan: TransferPlan, receiverText: string): Promise<Uint8Array> {
  const XLSX = await import("xlsx");
  const text = (v: string) => ({ t: "s", v, z: "@" });
  const rows: unknown[][] = [
    TRANSFER_HEADER.map((h) => text(h)),
    ...plan.lines.map((line) => [
      text(line.bankCode), text(line.accountNumber), { t: "n", v: line.amount, z: "#,##0" }, text(line.accountHolder),
      text(line.bizNo), text(""), text(receiverText), text(line.memo),
    ]),
  ];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet["!cols"] = [{ wch: 8 }, { wch: 18 }, { wch: 12 }, { wch: 24 }, { wch: 18 }, { wch: 10 }, { wch: 16 }, { wch: 28 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Sheet1");
  return XLSX.write(book, { type: "buffer", bookType: "biff8" }) as Uint8Array;
}
