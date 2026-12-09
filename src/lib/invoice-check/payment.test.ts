/** 입금 여부 단위 테스트. 이름·금액은 모두 지어낸 값. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bankNameMatches, matchPayments, personalNameTypo, type BankOut, type PayTarget } from "./payment";

let n = 0;
const out = (date: string, amount: number, counterparty: string, p: Partial<BankOut> = {}): BankOut => ({
  id: `b${++n}`, entityCode: "HOP", date, amount, counterparty, expenseId: null, ...p,
});
const tgt = (key: string, amount: number | number[], name: string, refDate: string, p: Partial<PayTarget> = {}): PayTarget => ({
  key, entityCode: "HOP", parts: Array.isArray(amount) ? amount : [amount], names: [name], refDate,
  from: "2026-09-01", to: "2026-12-31", expenseId: key, allowLikely: true, ...p,
});
const state = (ts: PayTarget[], os: BankOut[]) => Object.fromEntries([...matchPayments(ts, os)].map(([k, v]) => [k, v.state]));

describe("통장 이름", () => {
  it("은행 이름이 붙고 잘린 이름을 알아본다", () => {
    for (const [b, h] of [["국민홍길동(가나다라", "홍길동"], ["신한(주)새봄", "(주)새봄"], ["기업주식회사마바사아", "주식회사 마바사아자차"],
      ["국민김하나(테스트샵", "테스트샵코퍼레이션"], ["하나주식회사 샘플상", "주식회사 샘플상회점"], ["기업김하나", "김하나 예시상점"]]) assert.ok(bankNameMatches(b, h), `${b} / ${h}`);
    assert.ok(!bankNameMatches("국민김두리", "박세나"));
    assert.ok(!bankNameMatches("케이최다섯", "이네모"));
  });
});

describe("입금 여부", () => {
  it("이체 수수료 250원이 붙어도 입금됨, 모자라면 아님", () => {
    assert.deepEqual(state([tgt("a", 130_000, "주식회사예시원", "2026-11-13")], [out("2026-11-13", 130_250, "기업주식회사예시원")]), { a: "PAID" });
    assert.deepEqual(state([tgt("a", 130_000, "주식회사예시원", "2026-11-13")], [out("2026-11-13", 129_000, "기업주식회사예시원")]), { a: "NONE" });
  });
  it("매달 같은 금액은 가까운 날짜끼리, 출금 한 건은 한 번만", () => {
    const r = matchPayments([tgt("11월", 1_000_000, "주식회사 예시식품점", "2026-11-20"), tgt("10월", 1_000_000, "주식회사 예시식품점", "2026-10-20")],
      [out("2026-10-19", 1_000_000, "국민주식회사 예시식")]);
    assert.equal(r.get("10월")!.state, "PAID");
    assert.equal(r.get("11월")!.state, "NONE");
  });
  it("ERP 가 다른 입금요청에 이어 둔 출금은 쓰지 않는다", () => {
    const os = [out("2026-11-03", 50_000, "케이이네모", { expenseId: "other" })];
    assert.deepEqual(state([tgt("a", 50_000, "이네모", "2026-11-03")], os), { a: "NONE" });
  });
  it("한 번에 보낸 정산은 합이 딱 맞을 때만", () => {
    const ts = [1_000, 2_000, 3_000].map((a, i) => tgt(`s${i}`, a, `브랜드${i}호점`, "2026-11-30", { batchKey: "k" }));
    assert.deepEqual(state(ts, [out("2026-11-30", 6_000, "브랜드정산")]), { s0: "PAID", s1: "PAID", s2: "PAID" });
    assert.deepEqual(state(ts, [out("2026-11-30", 6_250, "브랜드정산")]), { s0: "NONE", s1: "NONE", s2: "NONE" });
  });
  it("선금·잔금 두 번, 한 번만 나갔으면 일부", () => {
    const t = [tgt("a", [3_000_000, 3_000_000], "정여섯", "2026-10-27")];
    assert.deepEqual(state(t, [out("2026-10-27", 3_000_000, "토뱅정여섯"), out("2026-11-18", 3_000_000, "토뱅정여섯")]), { a: "PAID" });
    assert.deepEqual(state(t, [out("2026-10-27", 3_000_000, "토뱅정여섯")]), { a: "PARTIAL" });
    assert.deepEqual(state(t, [out("2026-10-27", 3_000_000, "토뱅정여섯", { expenseId: "a" })]), { a: "PARTIAL" });
  });
  it("금액만 같으면 확인 필요, 같은 금액을 기다리는 건이 둘이면 아님", () => {
    const o = [out("2026-11-16", 335_000, "기업강일곱")];
    assert.deepEqual(state([tgt("a", 335_000, "박칠곱", "2026-11-16")], o), { a: "LIKELY" }, "성이 다르면 확인 필요");
    assert.deepEqual(state([tgt("a", 335_000, "강칠곱", "2026-11-16")], o), { a: "PAID" }, "성이 같고 한 글자 오타면 입금됨");
    assert.deepEqual(state([tgt("a", 335_000, "강칠곱", "2026-11-16"), tgt("b", 335_000, "홍길동", "2026-11-16")], o), { a: "NONE", b: "NONE" });
  });
  it("같은 거래처 계산서 두 장을 한 번에", () => {
    const ts = [8_000_000, 7_000].map((a, i) => tgt(`i${i}`, a, "예시자산개발 주식회사", "2026-11-25", { expenseId: null, batchKey: "x", batchNeedsName: true, allowLikely: false }));
    assert.deepEqual(state(ts, [out("2026-11-30", 8_007_000, "기업예시자산개발(주")]), { i0: "PAID", i1: "PAID" });
  });
  it("다른 법인 출금은 쓰지 않는다", () => {
    assert.deepEqual(state([tgt("a", 1_000, "오여덟", "2026-11-11")], [out("2026-11-11", 1_000, "카카오여덟", { entityCode: "HOK" })]), { a: "NONE" });
  });
});

describe("개인 이름 한 글자 오타", () => {
  it("성이 같고 한 글자만 다르면 같은 사람으로 본다", () => {
    assert.ok(personalNameTypo("기업홍길동", "홍길둥"));
    assert.ok(!personalNameTypo("기업홍길동", "김길동"), "성이 다르면 아님");
    assert.ok(!personalNameTypo("기업홍길동", "홍길"), "길이가 다르면 아님");
    assert.ok(!personalNameTypo("기업홍길동", "홍갈둥"), "두 글자 다르면 아님");
    assert.ok(!personalNameTypo("기업홍길", "홍길이"), "두 글자 이름은 아님");
    assert.ok(!personalNameTypo("주식회사 예시", "홍길동"));
  });
  it("금액이 같고 승인 무렵이면 입금됨", () => {
    const r = matchPayments([tgt("e", 335_000, "홍길둥", "2026-11-16", { allowLikely: true })], [out("2026-11-16", 335_000, "기업홍길동")]);
    assert.equal(r.get("e")!.state, "PAID");
  });
});
