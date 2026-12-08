/** 실행: npm run test:unit (금액은 지어낸 값) */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { billLine } from "./purchase-billing";
import { toPurchasePayload } from "../components/forms/purchase-payload";

const retail = { companySlug: "retail", requestTotal: 110_009 };
const line = (amount: string) => ({ amount, vatMode: "INCLUSIVE" as const });

describe("billLine", () => {
  it("리테일: 입금요청 금액 × 1.1, 부가세 원 미만은 버린다", () => {
    assert.deepEqual(billLine(line("110009"), 1, retail), { supply: 110_009, vat: 11_000, total: 121_009 });
  });
  it("리테일: 한 곳이고 비웠으면 입금요청 금액, 여러 곳이면 약국별로 넣은 금액만", () => {
    assert.equal(billLine(line(""), 1, retail).total, 121_009);
    assert.equal(billLine(line(""), 2, retail).total, 0);
    assert.equal(billLine(line("1,000"), 2, retail).total, 1_100);
  });
  it("다른 법인은 예전 그대로(기본 부가세 포함)", () => {
    const other = { companySlug: "korea", requestTotal: 5_000 };
    assert.deepEqual(billLine(line("1100"), 1, other), { supply: 1_000, vat: 100, total: 1_100 });
    assert.equal(billLine(line(""), 1, other).total, 0);
  });
});

describe("toPurchasePayload", () => {
  it("화면에 보인 금액을 그대로 보낸다", () => {
    const v = { isPurchase: true, lines: [{ pharmacyName: "가나약국", pharmacyBizNo: "", purchaseItems: "", ...line("") }] };
    const p = toPurchasePayload(v, retail);
    assert.equal(p.purchaseLines?.[0].supplyAmount, 110_009);
    assert.equal(p.purchaseLines?.[0].vatAmount, 11_000);
    assert.deepEqual(toPurchasePayload({ ...v, isPurchase: false }, retail), { isPurchase: false });
  });
});
