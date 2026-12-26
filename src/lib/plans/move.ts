import {
  addMonths,
  daysInMonth,
  isMonthPart,
  MONTH_PART_LABEL,
  MONTH_PARTS,
  monthKeyOf,
  monthPartDate,
  parseIsoDate,
  parseMonth,
  type DatePrecision,
  type MonthPart,
} from "./diff";

// ---------------------------------------------------------------------------
// 카드를 다른 달로 옮길 때의 날짜 계산 (DB·React 없음, 단위 테스트 대상)
//
// 규칙:
//   - DAY   : 날짜(일)는 그대로 두고 달만 바꾼다. 그 달에 없는 날이면 말일로 자른다(31일 → 30일·28일).
//   - 월 단위 : 초·중순·말을 지킨 채 옮긴 달의 구간 끝날(10일·20일·말일, CHECK cost_plans_month_end 와 같은 규칙).
// 문자열만 다룬다 — diff.ts 와 같은 이유(시간대에 따라 하루가 밀리지 않게).
// ---------------------------------------------------------------------------

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * planned_date 를 targetMonth("YYYY-MM") 로 옮긴 날짜. 형식이 틀리면 null.
 * 같은 달이면 정규화만 한 값(월 단위면 구간 끝날)을 돌려준다.
 */
export function moveDateToMonth(date: string, precision: DatePrecision, targetMonth: string): string | null {
  const d = parseIsoDate(date);
  const m = parseMonth(targetMonth);
  if (!d || !m) return null;
  if (isMonthPart(precision)) return monthPartDate(m.year, m.month, precision);
  const day = Math.min(d.day, daysInMonth(m.year, m.month));
  return `${m.year}-${pad2(m.month)}-${pad2(day)}`;
}

/** 한 달 앞·뒤로(delta = ±1 …). 연도 넘김은 addMonths 가 맡는다. */
export function shiftDateByMonths(date: string, precision: DatePrecision, delta: number): string | null {
  if (!parseIsoDate(date)) return null;
  return moveDateToMonth(date, precision, addMonths(monthKeyOf(date), delta));
}

// ---------------------------------------------------------------------------
// 드래그로 옮길 때 날짜 고르기(휠) — 오너 요청 2026-12-02.
// 고를 수 있는 것: (여러 장일 때) 「일자 그대로」 · 초/중순/말 · 1일~말일.
// 고른 값 + 카드 → { plannedDate, datePrecision } 짝. 서버(normalizePlannedDate)와 같은 규칙.
// ---------------------------------------------------------------------------

export type MoveChoice = { kind: "keep" } | { kind: "part"; part: MonthPart } | { kind: "day"; day: number };

export interface MoveChoiceOption {
  key: string;
  label: string;
  choice: MoveChoice;
}

export function moveChoiceKey(c: MoveChoice): string {
  return c.kind === "keep" ? "keep" : c.kind === "part" ? `part:${c.part}` : `day:${c.day}`;
}

/** 휠 항목. 형식이 틀린 달이면 빈 배열. */
export function moveChoiceOptions(targetMonth: string, includeKeep: boolean): MoveChoiceOption[] {
  const m = parseMonth(targetMonth);
  if (!m) return [];
  const opts: MoveChoiceOption[] = [];
  const push = (choice: MoveChoice, label: string) => opts.push({ key: moveChoiceKey(choice), label, choice });
  if (includeKeep) push({ kind: "keep" }, "일자 그대로");
  for (const part of MONTH_PARTS) push({ kind: "part", part }, `${m.month}월 ${MONTH_PART_LABEL[part]}`);
  const last = daysInMonth(m.year, m.month);
  for (let d = 1; d <= last; d++) push({ kind: "day", day: d }, `${m.month}월 ${d}일`);
  return opts;
}

/** 카드 하나를 targetMonth 로 옮길 때 고른 값의 결과. keep = 지금 드래그와 같다(precision 유지). */
export function resolveMoveChoice(
  card: { plannedDate: string; datePrecision: DatePrecision },
  targetMonth: string,
  choice: MoveChoice,
): { plannedDate: string; datePrecision: DatePrecision } | null {
  const m = parseMonth(targetMonth);
  if (!m || !parseIsoDate(card.plannedDate)) return null;
  if (choice.kind === "keep") {
    const d = moveDateToMonth(card.plannedDate, card.datePrecision, targetMonth);
    return d ? { plannedDate: d, datePrecision: card.datePrecision } : null;
  }
  if (choice.kind === "part") return { plannedDate: monthPartDate(m.year, m.month, choice.part), datePrecision: choice.part };
  const last = daysInMonth(m.year, m.month);
  if (!Number.isInteger(choice.day) || choice.day < 1 || choice.day > last) return null;
  return { plannedDate: `${m.year}-${pad2(m.month)}-${pad2(choice.day)}`, datePrecision: "DAY" };
}

/**
 * 휠의 처음 자리 — 손대지 않고 확인하면 예전 드래그와 같은 결과가 되게.
 * 여러 장 = 「일자 그대로」. 한 장 = 월 단위면 그 구간, DAY 면 같은 일(말일로 자름).
 */
export function defaultMoveChoice(
  cards: ReadonlyArray<{ plannedDate: string; datePrecision: DatePrecision }>,
  targetMonth: string,
): MoveChoice {
  if (cards.length !== 1) return { kind: "keep" };
  const card = cards[0];
  if (isMonthPart(card.datePrecision)) return { kind: "part", part: card.datePrecision };
  const moved = moveDateToMonth(card.plannedDate, "DAY", targetMonth);
  const day = moved ? Number(moved.slice(8, 10)) : NaN;
  return Number.isInteger(day) && day >= 1 ? { kind: "day", day } : { kind: "keep" };
}
