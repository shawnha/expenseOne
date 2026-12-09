/**
 * 입금요청 ↔ 매입 세금계산서 대조 단위 테스트. 사례는 2026년 10월 운영 데이터를 줄인 것.
 * 실행: npm run test:unit
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cancelCredits, correctionChains, looksPersonal, matchInvoices, namesMatch, originalDocNoOf, type CheckExpense, type CheckInvoice, type Decision } from "./match";

let n = 0;
const ex = (p: Partial<CheckExpense> & { amount: number; date: string; accountHolder: string }): CheckExpense => ({
  id: p.id ?? `e${++n}`, entityCode: "HOK", knownBizNos: [], ...p,
});
const inv = (p: Partial<CheckInvoice> & { id: number; total: number; issueDate: string; counterparty: string }): CheckInvoice => ({
  entityCode: "HOK", bizNo: null, supply: Math.round(p.total / 1.1), ...p,
});
const run = (es: CheckExpense[], is: CheckInvoice[], d = new Map<string, Decision>()) => matchInvoices(es, is, d);

describe("이름 맞추기", () => {
  it("예금주의 대표자+상호 표기를 알아본다", () => {
    assert.ok(namesMatch("홍길동(예시창고)", "예시창고"));
    assert.ok(namesMatch("이몽룡 예시몰댓", "예시몰댓(yesi more tha"));
    assert.ok(namesMatch("트러스트 컴퍼니", "(주)트러스트컴퍼니"));
    assert.ok(namesMatch("에프알엘코리아", "에프알엘코리아주식회사"));
    assert.ok(namesMatch("비앤지인터내셔날(주)", "비앤지인터내셔날(주)본사"));
    assert.ok(namesMatch("주식회사 리뷰노트", "주식회사 리뷰노트(REVIEW NOTE)"));
  });
  it("다른 상대방은 맞추지 않는다", () => {
    assert.ok(!namesMatch("박지윤", "씬웍스 (SceneWorks)"));
    assert.ok(!namesMatch("김현우", "킹메이커"));
    assert.ok(!namesMatch("(주)백상", "(주)백상사"), "2글자 키는 통째로 같을 때만");
    assert.ok(!namesMatch("트러스트 컴퍼니", "킹메이커컴퍼니"), "흔한 말(컴퍼니) 조각으로 맞추지 않는다");
    assert.ok(!namesMatch("에이비 코리아", "주식회사 한아원코리아"), "흔한 말(코리아) 조각으로 맞추지 않는다");
    assert.ok(!namesMatch("이몽룡 스튜디오", "메이 스튜디오"));
  });
  it("개인 계좌", () => {
    assert.ok(looksPersonal("빙근희"));
    assert.ok(looksPersonal("김정아"));
    assert.ok(!looksPersonal("삼성화재"));
    assert.ok(!looksPersonal("홍길동(예시창고)"));
  });
});

describe("수정 계산서", () => {
  it("마이너스는 앞선 같은 금액 계산서를 지우고 재발행분은 남긴다", () => {
    const left = cancelCredits([
      inv({ id: 1, total: 440_000, issueDate: "2026-10-06", counterparty: "주식회사 성원디피에스", bizNo: "1058710366" }),
      inv({ id: 2, total: -440_000, issueDate: "2026-10-13", counterparty: "주식회사 성원디피에스", bizNo: "1058710366" }),
      inv({ id: 3, total: 440_000, issueDate: "2026-10-13", counterparty: "주식회사 성원디피에스", bizNo: "1058710366" }),
    ]);
    assert.deepEqual(left.map((i) => i.id), [3]);
  });
  it("당초 승인번호가 있으면 그 원본을 지운다 — 재발행분이 앞 날짜여도 남긴다", () => {
    const party = { counterparty: "예시상사", bizNo: "1234567890" };
    const left = cancelCredits([
      inv({ id: 1, total: 500_000, issueDate: "2026-11-19", documentNo: "20261119-00000000-00000002", ...party }),
      inv({ id: 2, total: 500_000, issueDate: "2026-12-08", documentNo: "20261208-00000000-00000001", ...party }),
      inv({ id: 3, total: -500_000, issueDate: "2026-12-08", originalDocNo: "20261208-00000000-00000001", ...party }),
    ]);
    assert.deepEqual(left.map((i) => i.id), [1]);
  });
  it("비고에서 당초 승인번호를 읽는다", () => {
    assert.equal(originalDocNoOf("당초 승인번호 (20261208-10000000-00000001)"), "20261208-10000000-00000001");
    assert.equal(originalDocNoOf(null), null);
    assert.equal(originalDocNoOf("메모"), null);
  });
});

describe("같은 계좌의 다른 예금주 표기", () => {
  it("대표자 이름만 적은 건도 같은 계좌의 상호로 합을 맞춘다", () => {
    const a = ex({ id: "a", amount: 300_000, date: "2026-11-06", accountHolder: "홍길동(예시상사)" });
    const b = ex({ id: "b", amount: 200_000, date: "2026-11-30", accountHolder: "홍길동", holderAliases: ["홍길동(예시상사)"] });
    const r = run([a, b], [inv({ id: 1, total: 500_000, issueDate: "2026-11-19", counterparty: "예시상사" })]);
    assert.equal(r.get("a")!.status, "MATCHED");
    assert.equal(r.get("b")!.status, "MATCHED");
  });
  it("별칭이 없으면 개인 이름만으로는 맞추지 않는다", () => {
    const b = ex({ id: "b", amount: 500_000, date: "2026-11-30", accountHolder: "홍길동" });
    const r = run([b], [inv({ id: 1, total: 500_000, issueDate: "2026-11-19", counterparty: "예시상사" })]);
    assert.equal(r.get("b")!.status, "REVIEW");
  });
});

describe("대조", () => {
  it("상대방+금액 → 맞음, 날짜가 가까운 쪽", () => {
    const e = ex({ amount: 1_050_000, date: "2026-10-19", accountHolder: "주식회사 카니비비안" });
    const r = run([e], [
      inv({ id: 1, total: 1_050_000, issueDate: "2026-11-27", counterparty: "주식회사 카니비비안" }),
      inv({ id: 2, total: 1_050_000, issueDate: "2026-10-16", counterparty: "주식회사 카니비비안" }),
    ]).get(e.id)!;
    assert.equal(r.status, "MATCHED");
    assert.deepEqual(r.invoiceIds, [2]);
  });

  it("계산서 한 장은 한 번만 — 두 번째 비용은 다른 장", () => {
    const a = ex({ amount: 990_000, date: "2026-10-14", accountHolder: "킹메이커코퍼레이션" });
    const b = ex({ amount: 2_365_000, date: "2026-10-14", accountHolder: "킹메이커코퍼레이션" });
    const r = run([a, b], [
      inv({ id: 1, total: 990_000, issueDate: "2026-10-15", counterparty: "킹메이커코퍼레이션" }),
      inv({ id: 2, total: 2_365_000, issueDate: "2026-10-15", counterparty: "킹메이커코퍼레이션" }),
    ]);
    assert.deepEqual(r.get(a.id)!.invoiceIds, [1]);
    assert.deepEqual(r.get(b.id)!.invoiceIds, [2]);
  });

  it("비용 두 건 합 = 계산서 한 장 (나눠 낸 사입)", () => {
    const a = ex({ amount: 2_941_290, date: "2026-10-12", accountHolder: "주식회사 닥터더마퍼트", entityCode: "HOP" });
    const b = ex({ amount: 333_300, date: "2026-10-19", accountHolder: "주식회사 닥터더마퍼트", entityCode: "HOP" });
    const r = run([a, b], [inv({ id: 9, total: 3_274_590, issueDate: "2026-10-31", counterparty: "주식회사 닥터더마퍼트", entityCode: "HOP" })]);
    assert.equal(r.get(a.id)!.status, "MATCHED");
    assert.deepEqual(r.get(a.id)!.sharedWith, [b.id]);
    assert.deepEqual(r.get(b.id)!.invoiceIds, [9]);
  });

  it("금액만 같으면 확인 필요 (예금주가 대표자 개인 이름)", () => {
    const e = ex({ amount: 2_301_090, date: "2026-10-13", accountHolder: "박지윤" });
    const r = run([e], [inv({ id: 1, total: 2_301_090, issueDate: "2026-10-13", counterparty: "씬웍스 (SceneWorks)" })]).get(e.id)!;
    assert.equal(r.status, "REVIEW");
  });

  it("사업자번호를 알면 이름이 달라도 맞음", () => {
    const e = ex({ amount: 5_500_000, date: "2026-10-27", accountHolder: "김현우", knownBizNos: ["1234567890"] });
    const r = run([e], [inv({ id: 1, total: 5_500_000, issueDate: "2026-10-16", counterparty: "킹메이커", bizNo: "1234567890" })]).get(e.id)!;
    assert.equal(r.status, "MATCHED");
  });

  it("상대방 계산서가 금액이 다르면 차액, 공급가액과 같으면 부가세 차이", () => {
    const e = ex({ amount: 700_000, date: "2026-10-01", accountHolder: "유미특허법인" });
    const r = run([e], [inv({ id: 1, total: 770_000, supply: 700_000, issueDate: "2026-10-01", counterparty: "유미특허법인" })]).get(e.id)!;
    assert.equal(r.status, "DIFF");
    assert.equal(r.diff, 70_000);
    assert.ok(r.vatGap);
  });

  it("없으면 아직 없음, 개인 계좌 표시", () => {
    const e = ex({ amount: 50_000, date: "2026-10-30", accountHolder: "빙근희" });
    const r = run([e], []).get(e.id)!;
    assert.equal(r.status, "MISSING");
    assert.ok(r.personalHint);
  });

  it("다른 법인 계산서는 쓰지 않는다, 기간 밖도", () => {
    const e = ex({ amount: 88_000, date: "2026-10-06", accountHolder: "(주)백상" });
    const r = run([e], [
      inv({ id: 1, total: 88_000, issueDate: "2026-10-08", counterparty: "(주)백상", entityCode: "HOR" }),
      inv({ id: 2, total: 88_000, issueDate: "2027-01-08", counterparty: "(주)백상" }),
    ]).get(e.id)!;
    assert.equal(r.status, "MISSING");
  });

  it("관리자가 정한 것이 이긴다 — 연결한 계산서는 자동 대조에 다시 안 쓴다", () => {
    const a = ex({ id: "a", amount: 1_000, date: "2026-10-01", accountHolder: "갑회사" });
    const b = ex({ id: "b", amount: 1_000, date: "2026-10-02", accountHolder: "갑회사" });
    const c = ex({ id: "c", amount: 5, date: "2026-10-02", accountHolder: "보험" });
    const d = new Map<string, Decision>([["b", { kind: "LINKED", invoiceIds: [1] }], ["c", { kind: "NOT_NEEDED" }]]);
    const r = run([a, b, c], [inv({ id: 1, total: 1_000, issueDate: "2026-10-01", counterparty: "갑회사" })], d);
    assert.equal(r.get("b")!.status, "LINKED");
    assert.equal(r.get("b")!.diff, 0);
    assert.equal(r.get("a")!.status, "MISSING");
    assert.equal(r.get("c")!.status, "NOT_NEEDED");
  });

  it("법인 없음 → 대조 불가", () => {
    const e = ex({ amount: 1, date: "2026-10-01", accountHolder: "x", entityCode: null });
    assert.equal(run([e], []).get(e.id)!.status, "UNMAPPED");
  });
});

describe("부분 선지급", () => {
  const deposit = () => ex({ id: "dep", amount: 10_000_000, fullAmount: 20_000_000, date: "2026-11-06", accountHolder: "홍길동(예시식품)" });
  it("선금 + 잔금 = 계산서 한 장 (합이 맞으면)", () => {
    const rest = ex({ id: "rest", amount: 13_000_000, date: "2026-11-30", accountHolder: "홍길동(예시식품)" });
    const r = run([deposit(), rest], [inv({ id: 1, total: 23_000_000, issueDate: "2026-11-30", counterparty: "예시식품" })]);
    assert.equal(r.get("dep")!.status, "MATCHED");
    assert.equal(r.get("rest")!.status, "MATCHED");
    assert.equal(r.get("dep")!.basis, 10_000_000);
  });
  it("잔금 전에 총액으로 온 계산서도 맞음", () => {
    const r = run([deposit()], [inv({ id: 1, total: 20_000_000, issueDate: "2026-11-30", counterparty: "예시식품" })]).get("dep")!;
    assert.equal(r.status, "MATCHED");
    assert.equal(r.basis, 20_000_000);
  });
});

describe("수정 이력", () => {
  const party = { counterparty: "예시상사", bizNo: "1234567890" };
  it("재발행분 비고의 당초 승인번호로 원본·취소를 잇는다", () => {
    const { reissued, voided } = correctionChains([
      inv({ id: 1, total: 500_000, issueDate: "2026-11-19", documentNo: "20261119-10261208-00000002", originalDocNo: "20261208-10261208-00000001", ...party }),
      inv({ id: 2, total: 500_000, issueDate: "2026-12-08", documentNo: "20261208-10261208-00000001", ...party }),
      inv({ id: 3, total: -500_000, issueDate: "2026-12-08", documentNo: "20261208-10261208-00000003", originalDocNo: "20261208-10261208-00000001", ...party }),
    ]);
    assert.deepEqual([...reissued.keys()], [1]);
    assert.equal(reissued.get(1)!.original.id, 2);
    assert.equal(reissued.get(1)!.cancel.id, 3);
    assert.equal(voided.length, 0);
  });
  it("비고가 없으면 취소와 같은 날 발급된 같은 금액 한 장을 재발행분으로 본다", () => {
    const { reissued } = correctionChains([
      inv({ id: 1, total: 440_000, issueDate: "2026-10-06", documentNo: "20261006-10261006-1", ...party }),
      inv({ id: 2, total: -440_000, issueDate: "2026-10-13", documentNo: "20261013-10261013-2", ...party }),
      inv({ id: 3, total: 440_000, issueDate: "2026-10-13", documentNo: "20261013-10261013-3", ...party }),
    ]);
    assert.equal(reissued.get(3)?.original.id, 1);
  });
  it("재발행분이 없으면 원본+취소를 따로 남긴다", () => {
    const { reissued, voided } = correctionChains([
      inv({ id: 1, total: 100_000, issueDate: "2026-10-06", documentNo: "20261006-10261006-1", ...party }),
      inv({ id: 2, total: -100_000, issueDate: "2026-10-20", documentNo: "20261020-10261020-2", ...party }),
      inv({ id: 3, total: 100_000, issueDate: "2026-11-01", documentNo: "20261101-10261101-3", ...party }),
    ]);
    assert.equal(reissued.size, 0, "다른 날 발급된 같은 금액은 재발행분으로 추정하지 않는다");
    assert.deepEqual(voided.map((v) => [v.original.id, v.cancel.id]), [[1, 2]]);
  });
});
