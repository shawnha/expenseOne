/** 대량이체 파일 단위 테스트. 실행: npm run test:unit */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { pendingTransferPreview, selectedTransferPlan, transferPreview } from "./selected-transfer";
import { BANK_LIST } from "../banks";
import { TRANSFER_BANK_CODES, TRANSFER_BANK_LABELS, buildTransferXls, planTransfer, type TransferSource } from "./transfer-file";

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
  it("코드가 있는 은행은 모두 파일용 이름이 있다", () => {
    for (const bank of BANK_LIST) assert.equal(Boolean(TRANSFER_BANK_LABELS[bank]), Boolean(TRANSFER_BANK_CODES[bank]), bank);
  });
  it("지역농축협은 농협은행과 다른 코드·다른 이름", () => {
    assert.equal(TRANSFER_BANK_CODES["지역농축협"], "012");
    assert.equal(TRANSFER_BANK_CODES["NH농협은행"], "011");
    assert.equal(TRANSFER_BANK_LABELS["지역농축협"], "지역농축협");
    assert.equal(TRANSFER_BANK_LABELS["NH농협은행"], "농협은행");
  });
  it("계좌의 하이픈을 빼고 앞자리 0을 지킨다", () => {
    const plan = planTransfer([row()], "브랜드10월정산");
    assert.equal(plan.lines[0].accountNumber, "03250270404013");
    assert.equal(plan.lines[0].bankLabel, "기업은행");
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
  it("직접 입력한 줄임말도 파일용 이름으로 바꾼다", () => {
    const plan = planTransfer([row({ bankName: "국민" }), row({ brandName: "B", bankName: "지역농협" }), row({ brandName: "C", bankName: "하나 은행" })], "");
    assert.deepEqual(plan.lines.map((l) => l.bankLabel), ["국민은행", "지역농축협", "하나은행"]);
  });
  it("「지역농축협(한반도농협)」은 지역농축협, 「농협(한반도농협)」은 확인 필요로 뺀다", () => {
    const plan = planTransfer([row({ bankName: "지역농축협(한반도농협)" }), row({ brandName: "B", bankName: "농협(한반도농협)" })], "");
    assert.deepEqual(plan.lines.map((l) => l.bankLabel), ["지역농축협"]);
    assert.deepEqual(plan.skipped.map((s) => s.brandName), ["B"]);
  });
});

describe("buildTransferXls", () => {
  it("머리글 없이 첫 줄부터 8열, 은행은 이름, 계좌는 문자 칸", async () => {
    const bytes = await buildTransferXls(planTransfer([row()], "메모"), "한아원파트너스");
    const book = XLSX.read(bytes, { type: "buffer" });
    const sheet = book.Sheets[book.SheetNames[0]];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true });
    assert.equal(aoa.length, 1);
    assert.deepEqual(aoa[0], ["기업은행", "03250270404013", 143028, "주식회사 니코트", "", "", "한아원파트너스", "메모 니코트"]);
    const withBiz = XLSX.read(await buildTransferXls(planTransfer([row({ bizNo: "7618600832" })], "m"), "r"), { type: "buffer" });
    assert.equal(withBiz.Sheets[withBiz.SheetNames[0]]["E1"].v, "7618600832");
    assert.equal(sheet["B1"].t, "s");
    assert.equal(sheet["C1"].t, "n");
  });
});


describe("선택한 브랜드 대량이체", () => {
  const first = { ...row(), id: "a", status: "APPROVED", companyId: "x", companyName: "회사", revision: "1" };
  const second = { ...first, id: "b", bankName: "우리", amount: 200, status: "SUBMITTED" };
  const picked = [second, first].map(transferPreview);

  it("선택 순서, 은행 이름, 계좌 앞자리와 합계를 보존하고 미선택 건은 제외한다", async () => {
    const plan = selectedTransferPlan([first, { ...first, id: "c" }, second], picked, "x", "정산")!;
    assert.equal(plan.total, 143228);
    assert.equal("accountNumber" in picked[0], false);
    const book = XLSX.read(await buildTransferXls(plan, "회사"), { type: "buffer" });
    const sheet = book.Sheets.Sheet1;
    assert.equal(sheet["!ref"], "A1:H2");
    assert.deepEqual([sheet.A1.v, sheet.A2.v, sheet.B1.v, sheet.C1.v], ["우리은행", "기업은행", "03250270404013", 200]);
  });

  it("전체 비용 체크 건은 승인 대기만 허용하며 수취 정보가 바뀌면 중단한다", () => {
    const chosen = [pendingTransferPreview(second)];
    const exportRows = (row: typeof second) => selectedTransferPlan([first, row], chosen, "x", "", true);
    assert.equal(exportRows(second)?.total, 200);
    assert.equal(exportRows({ ...second, accountNumber: "1234567890" }), null);
    assert.equal(selectedTransferPlan([first], [pendingTransferPreview(first)], "x", "", true), null);
  });

  it("같은 계좌로 보내는 정산과 발주도 선택한 요청별로 한 파일에 쓴다", async () => {
    const rows = ["11월분 정산", "12월 발주"].map((title, i) => ({
      ...second, id: String(i), title, brandName: title, amount: 100 + i,
    }));
    const plan = selectedTransferPlan(rows, rows.map(pendingTransferPreview), "x", "", true)!;
    const file = XLSX.read(await buildTransferXls(plan, "회사"), { type: "buffer" });
    const sheet = file.Sheets.Sheet1;
    assert.equal(sheet["!ref"], "A1:H2");
    assert.equal(sheet.B1.v, sheet.B2.v);
    assert.deepEqual([sheet.C1.v, sheet.C2.v, sheet.H1.v, sheet.H2.v], [100, 101, "11월분 정산", "12월 발주"]);
  });

  it("누락·중복·다른 법인·취소·정보 변경·선지급은 파일 전체를 보류한다", () => {
    for (const change of [{amount: 3}, {companyId: "y"}, {accountNumber: "111111111"}, {status: "CANCELLED"}, {revision: "2"}]) {
      assert.equal(selectedTransferPlan([first, {...second, ...change}], picked, "x", ""), null);
    }
    assert.equal(selectedTransferPlan([first], picked, "x", ""), null);
    assert.equal(selectedTransferPlan([first], [picked[1], picked[1]], "x", ""), null);
    const advance = { ...first, isPrePaid: true };
    assert.equal(selectedTransferPlan([advance], [transferPreview(advance)], "x", ""), null);
  });
});
