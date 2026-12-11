/**
 * 선금·잔금 줄 나누기 단위 테스트. 실행: npm run test:unit
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assignLegs } from "./prepaid-legs";

describe("assignLegs", () => {
  it("같은 금액 두 줄에 출금이 하나면 선금만", () => {
    const r = assignLegs({ pre: 100_000, rem: 100_000 }, [{ date: "2026-11-07", amount: 100_000 }], []);
    assert.equal(r.deposit.state, "PAID");
    assert.equal(r.deposit.date, "2026-11-07");
    assert.equal(r.balance.state, "NONE");
  });
  it("같은 금액 두 줄에 출금이 둘이면 이른 것이 선금", () => {
    const r = assignLegs({ pre: 100_000, rem: 100_000 }, [
      { date: "2026-12-01", amount: 100_000 },
      { date: "2026-11-07", amount: 100_000 },
    ], []);
    assert.equal(r.deposit.date, "2026-11-07");
    assert.equal(r.balance.date, "2026-12-01");
  });
  it("한 번에 다 보낸 출금은 두 줄 모두", () => {
    const r = assignLegs({ pre: 30_000, rem: 70_000 }, [{ date: "2026-11-07", amount: 100_300 }], []);
    assert.equal(r.deposit.state, "PAID");
    assert.equal(r.balance.state, "PAID");
  });
  it("금액이 다른 두 줄은 금액으로 나눈다(수수료 500원까지)", () => {
    const r = assignLegs({ pre: 30_000, rem: 70_000 }, [{ date: "2026-11-01", amount: 70_400 }], []);
    assert.equal(r.deposit.state, "NONE");
    assert.equal(r.balance.state, "PAID");
  });
  it("같은 계좌로 같은 금액을 기다리는 다른 건이 있으면 확인 필요", () => {
    const r = assignLegs({ pre: 50_000, rem: 50_000 }, [{ date: "2026-11-07", amount: 50_000 }], [50_000]);
    assert.equal(r.deposit.state, "CHECK");
    assert.equal(r.balance.state, "NONE");
  });
  it("다른 건 금액이 다르면 그대로 PAID", () => {
    const r = assignLegs({ pre: 50_000, rem: 50_000 }, [{ date: "2026-11-07", amount: 50_000 }], [80_000]);
    assert.equal(r.deposit.state, "PAID");
  });
});
