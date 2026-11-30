// ---------------------------------------------------------------------------
// 정산서 OCR 결과 → 「브랜드 정산 한 번에」 한 줄.
//
// 정산서는 계좌번호를 끝자리만 적는 경우가 많다. 그래서 전체 번호는 지난 정산(본인 요청)에서 가져오고,
// 끝자리가 맞을 때만 쓴다. 은행·예금주·금액·사업자번호는 정산서 기준으로 넣고, 지난번과 다르면 경고를 남긴다.
// 금액은 「지급 금액」을 쓴다 — 선급금 차감 등으로 「정산 금액」과 다를 수 있다.
// ---------------------------------------------------------------------------

import { normalizeBankName } from "@/lib/banks";
import type { OcrFields } from "@/lib/ocr/types";

export interface PreviousAccount {
  brandName: string;
  bankName: string | null;
  accountHolder: string | null;
  accountNumber: string | null;
  bizNo?: string | null;
}

export interface SettlementDraft {
  brandName: string;
  bankName: string;
  accountHolder: string;
  accountNumber: string;
  amount: string;
  bizNo: string;
  /** 정산서에 적힌 계좌 끝자리(있을 때만). 줄에 이미 있던 계좌와 맞춰 볼 때 쓴다. */
  accountTail: string;
  /** 직원이 꼭 봐야 하는 차이·빈칸 */
  warnings: string[];
}

const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
const norm = (v: string | null | undefined) => (v ?? "").replace(/\(주\)|㈜|주식회사|\s/g, "").toLowerCase();
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

/** 파일 이름 "니코트_2026-10_정산서_….pdf" → "니코트". 규칙에 안 맞으면 null */
export function brandFromFileName(name: string): string | null {
  const m = name.replace(/\.[^.]+$/, "").match(/^(.+?)[_\s-]+(?:20\d{2}[-.]?\d{1,2}|\d{1,2}월|정산)/);
  const brand = m?.[1]?.trim();
  return brand && brand.length <= 100 ? brand : null;
}

export function draftFromSettlementOcr(input: {
  fileName: string;
  fields: OcrFields;
  previous: PreviousAccount[];
  month: string;
}): SettlementDraft {
  const { fields, previous, month } = input;
  const s = fields.settlement;
  const warnings: string[] = [];
  const bizNo = s?.supplierBizNo ?? "";

  // 1) 지난 정산 찾기: 사업자번호 → 파일 이름의 브랜드 → 예금주 순
  const fileBrand = brandFromFileName(input.fileName);
  const prev =
    (bizNo && previous.find((p) => p.bizNo === bizNo)) ||
    (fileBrand && previous.find((p) => norm(p.brandName) === norm(fileBrand))) ||
    (fields.accountHolder && previous.find((p) => norm(p.accountHolder) === norm(fields.accountHolder))) ||
    null;

  const supplier = (s?.supplierName ?? fields.merchantName ?? "").replace(/\(주\)|㈜|주식회사/g, "").trim();
  const brandName = (fileBrand ?? prev?.brandName ?? supplier).slice(0, 100);
  if (!brandName) warnings.push("브랜드명을 읽지 못했어요.");

  // 2) 은행: 정산서 기준
  const ocrBank = normalizeBankName(fields.bankName);
  const prevBank = normalizeBankName(prev?.bankName);
  const bankName = ocrBank ?? prevBank ?? "";
  if (!ocrBank && fields.bankName) warnings.push(`정산서 은행 「${fields.bankName}」을 목록에서 찾지 못했어요.`);
  if (ocrBank && prevBank && ocrBank !== prevBank) warnings.push(`지난번 은행(${prevBank})과 정산서 은행(${ocrBank})이 달라요. 정산서 기준으로 넣었어요.`);
  if (!bankName) warnings.push("은행을 골라주세요.");

  // 3) 예금주: 정산서 기준
  const accountHolder = (fields.accountHolder ?? prev?.accountHolder ?? "").trim();
  if (fields.accountHolder && prev?.accountHolder && norm(fields.accountHolder) !== norm(prev.accountHolder)) {
    warnings.push(`지난번 예금주(${prev.accountHolder})와 정산서 예금주(${fields.accountHolder})가 달라요.`);
  }
  if (!accountHolder) warnings.push("예금주를 입력해주세요.");

  // 4) 계좌: 전체 번호가 보이면 그것, 끝자리만 보이면 지난 계좌의 끝자리가 같을 때만
  const ocrFull = digits(fields.accountNumber);
  const tail = s?.accountTail ?? "";
  const prevAccount = digits(prev?.accountNumber);
  let accountNumber = "";
  if (ocrFull.length >= 8) {
    accountNumber = ocrFull;
    if (prevAccount && prevAccount !== ocrFull) warnings.push("지난번 계좌번호와 정산서 계좌번호가 달라요. 정산서 기준으로 넣었어요.");
  } else if (prevAccount && (!tail || prevAccount.endsWith(tail))) {
    accountNumber = prevAccount;
    if (!tail) warnings.push("정산서에 계좌번호가 없어 지난번 계좌를 넣었어요. 확인해주세요.");
  } else if (prevAccount && tail) {
    warnings.push(`지난번 계좌(끝자리 ${prevAccount.slice(-tail.length)})와 정산서(끝자리 ${tail})가 달라요. 계좌번호를 입력해주세요.`);
  } else {
    warnings.push(tail ? `계좌번호 전체를 입력해주세요(정산서 끝자리 ${tail}).` : "계좌번호를 입력해주세요.");
  }

  // 5) 금액: 지급 금액 우선
  const currency = fields.currency?.toUpperCase();
  const payout = s?.payoutAmount ?? null;
  const total = fields.totalAmount;
  const pick = payout ?? total;
  let amount = "";
  if (currency && currency !== "KRW") warnings.push("원화가 아닌 정산서예요. 금액을 직접 입력해주세요.");
  else if (pick !== null && Number.isSafeInteger(pick) && pick > 0) {
    amount = String(pick);
    if (payout !== null && total !== null && payout !== total) {
      warnings.push(`정산 금액 ${won(total)}과 지급 금액 ${won(payout)}이 달라요. 지급 금액으로 넣었어요.`);
    }
  } else warnings.push("금액을 입력해주세요.");

  // 6) 정산월
  if (s?.settlementMonth && s.settlementMonth !== month) {
    warnings.push(`정산서는 ${s.settlementMonth}분이에요(선택한 정산월 ${month}).`);
  }
  if (fields.confidence === "low") warnings.push("정산서를 흐리게 읽었어요. 값을 한 번 더 확인해주세요.");

  return { brandName, bankName, accountHolder, accountNumber, amount, bizNo, accountTail: tail, warnings };
}
