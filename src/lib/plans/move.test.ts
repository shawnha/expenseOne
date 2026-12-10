/**
 * 카드 월 이동 날짜 계산 단위 테스트.
 * 실행: npm run test:unit
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { moveDateToMonth, shiftDateByMonths } from "./move";

describe("moveDateToMonth — DAY 는 날짜 유지, 없는 날은 말일로", () => {
  it("같은 일자로 옮긴다", () => {
    assert.equal(moveDateToMonth("2026-09-15", "DAY", "2026-10"), "2026-10-15");
    assert.equal(moveDateToMonth("2026-09-01", "DAY", "2026-11"), "2026-11-01");
  });
  it("31일 → 30일 달이면 30일, 2월이면 28일", () => {
    assert.equal(moveDateToMonth("2026-01-31", "DAY", "2026-04"), "2026-04-30");
    assert.equal(moveDateToMonth("2026-01-31", "DAY", "2026-02"), "2026-02-28");
    assert.equal(moveDateToMonth("2026-03-30", "DAY", "2026-02"), "2026-02-28");
  });
  it("윤년 2월은 29일", () => {
    assert.equal(moveDateToMonth("2028-01-31", "DAY", "2028-02"), "2028-02-29");
    assert.equal(moveDateToMonth("2027-01-31", "DAY", "2027-02"), "2027-02-28");
  });
  it("해를 넘긴다", () => {
    assert.equal(moveDateToMonth("2026-12-20", "DAY", "2027-01"), "2027-01-20");
    assert.equal(moveDateToMonth("2027-01-05", "DAY", "2026-12"), "2026-12-05");
  });
  it("같은 달이면 그대로", () => {
    assert.equal(moveDateToMonth("2026-09-15", "DAY", "2026-09"), "2026-09-15");
  });
});

describe("moveDateToMonth — MONTH 는 옮긴 달의 말일", () => {
  it("말일로 잡는다(윤년 포함)", () => {
    assert.equal(moveDateToMonth("2026-09-30", "MONTH", "2026-10"), "2026-10-31");
    assert.equal(moveDateToMonth("2026-09-30", "MONTH", "2028-02"), "2028-02-29");
    assert.equal(moveDateToMonth("2026-12-31", "MONTH", "2027-01"), "2027-01-31");
  });
  it("말일이 아닌 값이 들어와도 말일로 정규화한다", () => {
    assert.equal(moveDateToMonth("2026-09-03", "MONTH", "2026-09"), "2026-09-30");
  });
});

describe("moveDateToMonth — 초·중순은 구간을 지킨 채 옮긴다", () => {
  it("초는 옮긴 달 10일, 중순은 20일", () => {
    assert.equal(moveDateToMonth("2026-10-10", "MONTH_EARLY", "2026-11"), "2026-11-10");
    assert.equal(moveDateToMonth("2026-10-20", "MONTH_MID", "2027-02"), "2027-02-20");
    assert.equal(shiftDateByMonths("2026-12-10", "MONTH_EARLY", 1), "2027-01-10");
    assert.equal(shiftDateByMonths("2026-10-20", "MONTH_MID", -1), "2026-09-20");
  });
});

describe("moveDateToMonth — 잘못된 입력", () => {
  it("형식·달력 오류는 null", () => {
    assert.equal(moveDateToMonth("2026-02-30", "DAY", "2026-03"), null);
    assert.equal(moveDateToMonth("2026-09-15", "DAY", "2026-13"), null);
    assert.equal(moveDateToMonth("bad", "DAY", "2026-10"), null);
  });
});

describe("shiftDateByMonths — 이전 달 / 다음 달", () => {
  it("한 달 앞뒤, 연도 경계", () => {
    assert.equal(shiftDateByMonths("2026-12-15", "DAY", 1), "2027-01-15");
    assert.equal(shiftDateByMonths("2026-01-15", "DAY", -1), "2025-12-15");
    assert.equal(shiftDateByMonths("2026-03-31", "DAY", -1), "2026-02-28");
    assert.equal(shiftDateByMonths("2026-10-31", "MONTH", 1), "2026-11-30");
    assert.equal(shiftDateByMonths("2026-11-30", "MONTH", -1), "2026-10-31");
  });
  it("잘못된 날짜는 null", () => {
    assert.equal(shiftDateByMonths("2026-9-1", "DAY", 1), null);
  });
});

import { defaultMoveChoice, moveChoiceOptions, resolveMoveChoice } from "./move";

describe("드래그 날짜 휠", () => {
  it("항목: 그대로(여러 장) · 초/중순/말 · 1일~말일", () => {
    const one = moveChoiceOptions("2026-02", false);
    assert.deepEqual(one.slice(0, 4).map((o) => o.label), ["2월 초", "2월 중순", "2월 말", "2월 1일"]);
    assert.equal(one.at(-1)!.label, "2월 28일");
    assert.equal(one.length, 3 + 28);
    const many = moveChoiceOptions("2026-12", true);
    assert.equal(many[0].label, "일자 그대로");
    assert.equal(many.length, 1 + 3 + 31);
    assert.deepEqual(moveChoiceOptions("2026-13", true), []);
    assert.equal(new Set(many.map((o) => o.key)).size, many.length);
  });
  it("그대로 = 예전 드래그(일 유지·말일 자름, precision 유지)", () => {
    assert.deepEqual(resolveMoveChoice({ plannedDate: "2026-10-31", datePrecision: "DAY" }, "2026-11", { kind: "keep" }), {
      plannedDate: "2026-11-30",
      datePrecision: "DAY",
    });
    assert.deepEqual(resolveMoveChoice({ plannedDate: "2026-11-20", datePrecision: "MONTH_MID" }, "2026-12", { kind: "keep" }), {
      plannedDate: "2026-12-20",
      datePrecision: "MONTH_MID",
    });
  });
  it("일 고르면 DAY, 구간 고르면 그 구간 끝날", () => {
    const card = { plannedDate: "2026-11-30", datePrecision: "MONTH" as const };
    assert.deepEqual(resolveMoveChoice(card, "2026-12", { kind: "day", day: 5 }), { plannedDate: "2026-12-05", datePrecision: "DAY" });
    assert.deepEqual(resolveMoveChoice({ plannedDate: "2026-11-03", datePrecision: "DAY" }, "2026-12", { kind: "part", part: "MONTH" }), {
      plannedDate: "2026-12-31",
      datePrecision: "MONTH",
    });
    assert.deepEqual(resolveMoveChoice(card, "2026-12", { kind: "part", part: "MONTH_EARLY" }), {
      plannedDate: "2026-12-10",
      datePrecision: "MONTH_EARLY",
    });
  });
  it("없는 날·틀린 값은 null", () => {
    const card = { plannedDate: "2026-11-03", datePrecision: "DAY" as const };
    assert.equal(resolveMoveChoice(card, "2027-02", { kind: "day", day: 29 }), null);
    assert.equal(resolveMoveChoice(card, "2027-02", { kind: "day", day: 0 }), null);
    assert.equal(resolveMoveChoice(card, "bad", { kind: "keep" }), null);
  });
  it("처음 자리: 손대지 않고 확인하면 예전과 같다", () => {
    assert.deepEqual(defaultMoveChoice([{ plannedDate: "2026-10-31", datePrecision: "DAY" }], "2026-11"), { kind: "day", day: 30 });
    assert.deepEqual(defaultMoveChoice([{ plannedDate: "2026-11-10", datePrecision: "MONTH_EARLY" }], "2026-12"), { kind: "part", part: "MONTH_EARLY" });
    assert.deepEqual(
      defaultMoveChoice(
        [
          { plannedDate: "2026-11-03", datePrecision: "DAY" },
          { plannedDate: "2026-11-09", datePrecision: "DAY" },
        ],
        "2026-12",
      ),
      { kind: "keep" },
    );
    // 한 장의 기본값을 풀면 keep 과 같은 결과
    for (const card of [
      { plannedDate: "2026-01-31", datePrecision: "DAY" as const },
      { plannedDate: "2026-11-30", datePrecision: "MONTH" as const },
    ]) {
      assert.deepEqual(
        resolveMoveChoice(card, "2026-02", defaultMoveChoice([card], "2026-02")),
        resolveMoveChoice(card, "2026-02", { kind: "keep" }),
      );
    }
  });
});
