/**
 * 세금계산서 발행 요청 순수 도우미 단위 테스트.
 * 실행: npm run test:unit
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bizNoDigits,
  checkIssuedInvoices,
  findHometaxMatch,
  formatBizNo,
  isValidBizNoChecksum,
  issueDeadline,
  issuerName,
  summarizeItems,
} from "./tax-invoice";

describe("사업자등록번호", () => {
  it("숫자만 남기고 3-2-5 로 적는다", () => {
    assert.equal(bizNoDigits("124-81-00998"), "1248100998");
    assert.equal(formatBizNo("1248100998"), "124-81-00998");
    assert.equal(formatBizNo("12345"), "12345");
  });
  it("검증번호 — 실제 번호는 통과, 한 자리 틀리면 실패", () => {
    assert.equal(isValidBizNoChecksum("124-81-00998"), true);
    assert.equal(isValidBizNoChecksum("220-81-62517"), true);
    assert.equal(isValidBizNoChecksum("124-81-00997"), false);
    assert.equal(isValidBizNoChecksum("123"), false);
  });
});

describe("summarizeItems", () => {
  it("두 개까지 적고 나머지는 외 N건", () => {
    assert.equal(summarizeItems(["A", "B"]), "A, B");
    assert.equal(summarizeItems(["A", "B", "C", "D"]), "A, B 외 2건");
    assert.equal(summarizeItems([" ", ""]), "");
  });
});

describe("findHometaxMatch", () => {
  const req = { issuerCode: "HOW", bizNo: "124-81-00998", total: 110_000, supplyDate: "2026-09-20" };
  it("법인·사업자번호·합계가 같고 공급일 7일 전 이후면 맞춘다", () => {
    const hit = findHometaxMatch(req, [
      { issuerCode: "HOW", bizNo: "1248100998", total: 110_000, issueDate: "2026-09-22" },
    ]);
    assert.equal(hit?.issueDate, "2026-09-22");
  });
  it("금액·법인·날짜 중 하나라도 어긋나면 없음", () => {
    assert.equal(
      findHometaxMatch(req, [
        { issuerCode: "HOW", bizNo: "1248100998", total: 100_000, issueDate: "2026-09-22" },
        { issuerCode: "HOK", bizNo: "1248100998", total: 110_000, issueDate: "2026-09-22" },
        { issuerCode: "HOW", bizNo: "1248100998", total: 110_000, issueDate: "2026-09-01" },
      ]),
      null,
    );
  });
});

describe("issueDeadline / issuerName", () => {
  it("다음 달 10일, 12월은 해를 넘긴다", () => {
    assert.equal(issueDeadline("2026-09-23"), "2026-10-10");
    assert.equal(issueDeadline("2026-12-31"), "2027-01-10");
  });
  it("법인 이름", () => {
    assert.equal(issuerName("HOW"), "한아원홀세일");
    assert.equal(issuerName("XXX"), "XXX");
  });
});

describe("checkIssuedInvoices — 발행 확인", () => {
  const req = (id: string, total: number, supplyDate: string, status: "REQUESTED" | "ISSUED" | "CANCELLED" = "ISSUED", bizNo = "1111111119") =>
    ({ id, issuerCode: "HOK", bizNo, supply: Math.round(total / 1.1), total, supplyDate, status });
  const inv = (key: string, total: number, issueDate: string, bizNo = "1111111119", supply = Math.round(total / 1.1)) =>
    ({ key, issuerCode: "HOK", bizNo, issueDate, supply, total });

  it("합계가 같은 한 장", () => {
    const r = checkIssuedInvoices([req("a", 110_000, "2026-11-06")], [inv("x", 110_000, "2026-11-30")]);
    assert.equal(r.get("a")!.state, "MATCHED");
  });
  it("요청 네 건을 한 장에 묶어 발행", () => {
    const rs = [req("a", 30_000, "2026-11-09"), req("b", 20_000, "2026-11-26"), req("c", 30_000, "2026-11-27"), req("d", 90_000, "2026-11-30")];
    const r = checkIssuedInvoices(rs, [inv("x", 170_000, "2026-11-30")]);
    for (const id of ["a", "b", "c", "d"]) {
      assert.equal(r.get(id)!.state, "GROUPED");
      assert.deepEqual(r.get(id)!.groupIds.sort(), ["a", "b", "c", "d"]);
    }
  });
  it("한 장이 한 건과 같으면 그 건만 맞고, 다른 건은 묶음으로 쓰지 않는다", () => {
    const r = checkIssuedInvoices([req("a", 50_000, "2026-11-01"), req("b", 50_000, "2026-11-02")], [inv("x", 50_000, "2026-11-30")]);
    assert.equal(r.get("a")!.state, "MATCHED");
    assert.equal(r.get("b")!.state, "NOT_FOUND");
  });
  it("묶음 조합이 둘 이상이면 정하지 않는다", () => {
    const rs = [req("a", 10_000, "2026-11-01"), req("b", 20_000, "2026-11-02"), req("c", 30_000, "2026-11-03")];
    const r = checkIssuedInvoices(rs, [inv("x", 30_000 + 0, "2026-11-30")]);
    // c 한 건과 같아 c 가 맞고, a+b 는 남은 계산서가 없다
    assert.equal(r.get("c")!.state, "MATCHED");
    const r2 = checkIssuedInvoices([req("a", 10_000, "2026-11-01"), req("b", 20_000, "2026-11-02"), req("c", 10_000, "2026-11-03"), req("d", 20_000, "2026-11-04")],
      [inv("x", 30_000, "2026-11-30")]);
    assert.equal(r2.get("a")!.state, "AMOUNT_DIFF");
  });
  it("합계가 다르면 차이, 다른 거래처·기간 밖·취소 계산서는 쓰지 않는다", () => {
    const r = checkIssuedInvoices([req("a", 110_000, "2026-11-06"), req("b", 110_000, "2026-11-06", "ISSUED", "2222222227")], [
      inv("x", 100_000, "2026-11-30"),
      inv("y", 110_000, "2027-03-01", "2222222227"),
      inv("z", 110_000, "2026-11-10", "2222222227"),
      inv("z-", -110_000, "2026-11-12", "2222222227"),
    ]);
    assert.equal(r.get("a")!.state, "AMOUNT_DIFF");
    assert.equal(r.get("b")!.state, "NOT_FOUND");
  });
  it("공급가가 다르면 표시한다", () => {
    const r = checkIssuedInvoices([req("a", 110_000, "2026-11-06")], [inv("x", 110_000, "2026-11-30", "1111111119", 99_000)]);
    assert.equal(r.get("a")!.supplyDiff, true);
  });
  it("취소된 요청은 대조하지 않는다", () => {
    const r = checkIssuedInvoices([req("a", 110_000, "2026-11-06", "CANCELLED")], [inv("x", 110_000, "2026-11-30")]);
    assert.equal(r.has("a"), false);
  });
});
