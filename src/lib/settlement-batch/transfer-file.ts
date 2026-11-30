// ---------------------------------------------------------------------------
// 우리은행 대량이체(총괄기재) 업로드 파일.
//
// 은행 샘플(Downloads/(총괄기재)대량이체샘플.xls)은 머리글 없이 8열이다:
//   입금은행 · 입금계좌번호 · 이체금액 · 수취인 · 생년월일/사업자번호 · CMS코드 · 받는분 통장표시 · 내부메모
// 첫 줄부터 이체 내용이다 — 머리글을 넣으면 업로드가 첫 줄을 이체 건으로 읽는다(2026-11-30 운영 요청).
//
// - 은행은 샘플처럼 **이름**으로 쓴다(샘플: "우리", "우리은행", "신한은행", "국민", "020"). 운영 요청(2026-11-30).
//   이름은 TRANSFER_BANK_LABELS. 코드표(TRANSFER_BANK_CODES)는 "이체 가능한 은행" 판정과 대조용으로 남긴다.
//   NH농협은행(011)과 지역농축협(012)은 다른 기관이라 이름도 「농협은행」·「지역농축협」으로 구분한다.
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

/** 파일 1열에 쓰는 은행 이름. 샘플의 「○○은행」 모양에 맞추고 KB·IBK 같은 앞말은 뺀다. */
export const TRANSFER_BANK_LABELS: Partial<Record<BankName, string>> = {
  KB국민은행: "국민은행",
  신한은행: "신한은행",
  하나은행: "하나은행",
  우리은행: "우리은행",
  SC제일은행: "SC제일은행",
  한국씨티은행: "씨티은행",
  IBK기업은행: "기업은행",
  NH농협은행: "농협은행",
  지역농축협: "지역농축협",
  Sh수협은행: "수협은행",
  대구은행: "대구은행",
  부산은행: "부산은행",
  광주은행: "광주은행",
  전북은행: "전북은행",
  경남은행: "경남은행",
  제주은행: "제주은행",
  카카오뱅크: "카카오뱅크",
  케이뱅크: "케이뱅크",
  토스뱅크: "토스뱅크",
  KDB산업은행: "산업은행",
  새마을금고: "새마을금고",
  신협: "신협",
  우체국: "우체국",
  저축은행: "저축은행",
};

/** 화면·문서용 열 이름. 파일에는 넣지 않는다. */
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
  /** 파일 1열: 은행 이름(TRANSFER_BANK_LABELS) */
  bankLabel: string;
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
    const bankLabel = bank && TRANSFER_BANK_CODES[bank] ? TRANSFER_BANK_LABELS[bank] : undefined;
    if (!bankLabel) { skip(row.bankName ? `이체 파일에 쓸 수 없는 은행(${row.bankName})` : "은행 없음"); continue; }
    const accountNumber = (row.accountNumber ?? "").replace(/[\s-]/g, "");
    if (!/^\d{6,20}$/.test(accountNumber)) { skip("계좌번호 확인 필요"); continue; }
    const accountHolder = (row.accountHolder ?? "").trim();
    if (!accountHolder) { skip("예금주 없음"); continue; }
    lines.push({
      bankLabel, accountNumber, amount: row.amount, accountHolder,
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
  // 머리글 없이 첫 줄부터 이체 건
  const rows: unknown[][] = [
    ...plan.lines.map((line) => [
      text(line.bankLabel), text(line.accountNumber), { t: "n", v: line.amount, z: "#,##0" }, text(line.accountHolder),
      text(line.bizNo), text(""), text(receiverText), text(line.memo),
    ]),
  ];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet["!cols"] = [{ wch: 12 }, { wch: 18 }, { wch: 12 }, { wch: 24 }, { wch: 18 }, { wch: 10 }, { wch: 16 }, { wch: 28 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Sheet1");
  return XLSX.write(book, { type: "buffer", bookType: "biff8" }) as Uint8Array;
}
