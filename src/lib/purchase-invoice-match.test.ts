/** 실행: npm run test:unit (이름·금액은 모두 지어낸 값) */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { matchIssuedInvoices, type IssueLine, type SalesInvoice } from "./purchase-invoice-match";

const line = (id: string, supply: number, o: Partial<IssueLine> = {}): IssueLine => ({
  id, entityCode: "AAA", bizNo: "1234567890", date: "2026-03-10", supply, vat: supply / 10, issued: false, reverted: false, ...o,
});
const inv = (id: number, supply: number, o: Partial<SalesInvoice> = {}): SalesInvoice => ({
  id, entityCode: "AAA", bizNo: "1234567890", counterparty: "가나약국", issueDate: "2026-03-31", supply, total: Math.round(supply * 1.1), ...o,
});
const ids = (ls: IssueLine[], is: SalesInvoice[]) => Object.fromEntries([...matchIssuedInvoices(ls, is)].map(([k, v]) => [k, v.id]));

describe("matchIssuedInvoices", () => {
  it("합계가 같거나, 줄 합계를 공급가액으로 발행했으면 맞춘다", () => {
    assert.deepEqual(ids([line("a", 1000)], [inv(1, 1000)]), { a: 1 });
    assert.deepEqual(ids([line("a", 1000)], [inv(1, 1100, { total: 1210 })]), { a: 1 });
  });
  it("금액 1원 차이·다른 사업자·다른 법인·사업자번호 없음·기간 밖은 안 맞춘다", () => {
    assert.deepEqual(ids([line("a", 1000)], [inv(1, 1001, { total: 1101 })]), {});
    assert.deepEqual(ids([line("a", 1000)], [inv(1, 1000, { bizNo: "9999999999" })]), {});
    assert.deepEqual(ids([line("a", 1000)], [inv(1, 1000, { entityCode: "BBB" })]), {});
    assert.deepEqual(ids([line("a", 1000, { bizNo: "" })], [inv(1, 1000, { bizNo: "" })]), {});
    assert.deepEqual(ids([line("a", 1000)], [inv(1, 1000, { issueDate: "2026-07-01" })]), {});
  });
  it("여러 줄을 한 장으로 — 조합이 하나일 때만", () => {
    assert.deepEqual(ids([line("a", 1000), line("b", 2500)], [inv(1, 3500)]), { a: 1, b: 1 });
    assert.deepEqual(ids([line("a", 1000), line("b", 2500), line("c", 2500)], [inv(1, 3500)]), {});
  });
  it("계산서 한 장은 한 번만 — 이미 발행 표시된 줄이 먼저 쓴다", () => {
    assert.deepEqual(ids([line("new", 1000, { date: "2026-03-01" }), line("old", 1000, { issued: true })], [inv(1, 1000)]), { old: 1 });
  });
  it("취소된 계산서와 사람이 되돌린 줄은 안 맞춘다", () => {
    assert.deepEqual(ids([line("a", 1000)], [inv(1, 1000), inv(2, -1000)]), {});
    assert.deepEqual(ids([line("a", 1000, { reverted: true })], [inv(1, 1000)]), {});
  });
});
