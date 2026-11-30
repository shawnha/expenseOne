/** 대량이체 파일 단위 테스트. 실행: npm run test:unit */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { BANK_LIST } from "../banks";
import { TRANSFER_BANK_CODES, TRANSFER_HEADER, buildTransferXls, planTransfer, type TransferSource } from "./transfer-file";

const row = (over: Partial<TransferSource> = {}): TransferSource => ({
  brandName: "니코트", title: "브랜드 10월 정산 - 니코트", amount: 143028, currency: "KRW", isPrePaid: false,
  bankName: "IBK기업은행", accountHolder: "주식회사 니코트", accountNumber: "032-5027-0404013", ...over,
});

describe("planTransfer", () => {
  it("은행 목록 전부에 코드가 있다(공식 표에 없는 수출입은행만 빼고)", () => {
    for (const bank of BANK_LIST) {
      if (bank === "한국수출입은행") assert.equal(TRANSFER_BANK_CODES[bank], undefined);
      else assert.match(TRANSFER_BANK_CODES[bank] ?? "", /^\d{3}$/, bank);
    }
  });
  it("지역농축협은 농협은행과 다른 코드", () => {
    assert.equal(TRANSFER_BANK_CODES["지역농축협"], "012");
    assert.equal(TRANSFER_BANK_CODES["NH농협은행"], "011");
  });
  it("계좌의 하이픈을 빼고 앞자리 0을 지킨다", () => {
    const plan = planTransfer([row()], "브랜드10월정산");
    assert.equal(plan.lines[0].accountNumber, "03250270404013");
    assert.equal(plan.lines[0].bankCode, "003");
    assert.equal(plan.lines[0].memo, "브랜드10월정산 니코트");
    assert.equal(plan.total, 143028);
  });
  it("달러·선지급·은행 모름·계좌 이상은 빼고 이유를 남긴다", () => {
    const plan = planTransfer([
      row({ brandName: "A", currency: "USD" }),
      row({ brandName: "B", isPrePaid: true }),
      row({ brandName: "C", bankName: "어느은행" }),
      row({ brandName: "D", accountNumber: "12" }),
      row({ brandName: "E", accountHolder: " " }),
      row({ brandName: "F", amount: 1000 }),
    ], "");
    assert.deepEqual(plan.lines.map((l) => l.amount), [1000]);
    assert.deepEqual(plan.skipped.map((s) => s.brandName), ["A", "B", "C", "D", "E"]);
  });
});

describe("은행 표기", () => {
  it("직접 입력한 줄임말도 코드로 바꾼다", () => {
    const plan = planTransfer([row({ bankName: "국민" }), row({ brandName: "B", bankName: "지역농협" }), row({ brandName: "C", bankName: "하나 은행" })], "");
    assert.deepEqual(plan.lines.map((l) => l.bankCode), ["004", "012", "081"]);
  });
});

describe("buildTransferXls", () => {
  it("머리글 한 줄 + 8열, 계좌는 문자 칸", async () => {
    const bytes = await buildTransferXls(planTransfer([row()], "메모"), "한아원파트너스");
    const book = XLSX.read(bytes, { type: "buffer" });
    const sheet = book.Sheets[book.SheetNames[0]];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true });
    assert.deepEqual(aoa[0], [...TRANSFER_HEADER]);
    assert.deepEqual(aoa[1], ["003", "03250270404013", 143028, "주식회사 니코트", "", "", "한아원파트너스", "메모 니코트"]);
    const withBiz = XLSX.read(await buildTransferXls(planTransfer([row({ bizNo: "7618600832" })], "m"), "r"), { type: "buffer" });
    assert.equal(withBiz.Sheets[withBiz.SheetNames[0]]["E2"].v, "7618600832");
    assert.equal(sheet["B2"].t, "s");
    assert.equal(sheet["C2"].t, "n");
  });
});
