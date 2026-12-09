// ---------------------------------------------------------------------------
// 입금 여부 — 은행 출금 기록(ERP hanahone_erp.transactions)으로 확인. 순수 함수 (payment.test.ts)
//
// 원칙: 틀린 「입금됨」이 제일 나쁘다(안 보낸 돈을 보낸 줄 안다). 그래서
// - 「입금됨」은 ERP 가 그 입금요청에 이어 둔 출금이거나, 받는 사람 + 금액이 맞는 출금일 때만.
// - 출금 한 건은 한 번만 쓴다. ERP 가 다른 입금요청에 이어 둔 출금은 쓰지 않는다.
// - 한 번에 보낸 이체(브랜드 정산 여러 건)는 묶음 합이 딱 맞을 때만.
// - 금액만 같으면 「확인 필요」.
// ---------------------------------------------------------------------------

import { namesMatch } from "./match";

export interface BankOut {
  id: string;
  entityCode: string;
  /** YYYY-MM-DD */
  date: string;
  amount: number;
  counterparty: string | null;
  /** ERP 가 이어 둔 익스펜스원 비용 */
  expenseId: string | null;
  /** 카드 결제 — 이체 수수료가 없으니 금액이 똑같아야 한다 */
  card?: boolean;
}

export interface PayTarget {
  /** 입금요청 id 또는 "inv:<계산서 id>" */
  key: string;
  entityCode: string;
  /** 보내야 할 금액들. 보통 하나, 선금·잔금으로 나눠 보낸 건은 둘(합쳐 보낸 것도 본다). */
  parts: number[];
  names: (string | null)[];
  /** 가장 그럴듯한 날(승인일·작성일자) */
  refDate: string;
  from: string;
  to: string;
  expenseId: string | null;
  /** 한 번에 보냈을 수 있는 묶음 */
  batchKey?: string | null;
  /** 묶음 이체도 받는 사람 이름이 맞아야 하는지(같은 거래처 계산서 여러 장) */
  batchNeedsName?: boolean;
  /** 금액·날짜만으로 「확인 필요」까지 볼지 */
  allowLikely?: boolean;
}

export type PayState = "PAID" | "PARTIAL" | "LIKELY" | "NONE";
export interface PayResult { state: PayState; date: string | null; paid: number; outIds: string[] }

/** 이체 수수료가 출금액에 함께 찍힌다. */
const MAX_FEE = 500;
const LIKELY_DAYS = 3;
const BATCH_DAYS = 3;
const MIN_UNNAMED_BATCH = 3;

const BANK_PREFIX = /^(국민|기업|신한|하나|우리|농협|카카|카뱅|토뱅|케이|우체|SC|경남|부산|대구|광주|전북|제주|수협|신협|새마|산업|씨티)/;

const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const gap = (a: string, b: string) => Math.abs(dayNum(a) - dayNum(b));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const amountOk = (o: BankOut, want: number) => o.amount >= want && o.amount - want <= (o.card ? 0 : MAX_FEE);

/** 통장에 찍힌 이름(앞에 은행 이름, 뒤가 잘림)과 받는 사람이 같은지. */
export function bankNameMatches(bank: string | null, name: string | null): boolean {
  if (!bank || !name) return false;
  const stripped = bank.replace(BANK_PREFIX, "");
  return namesMatch(bank, name) || (stripped.length >= 2 && stripped !== bank && namesMatch(stripped, name));
}

/**
 * 개인 이름 한 글자 오타(예금주를 손으로 적다 «재»를 «제»로) — 둘 다 한글 2~4글자, 성(첫 글자)이 같고 같은 길이에서 한 글자만 다르다.
 * 금액이 정확히 같고 승인 무렵(LIKELY_DAYS)일 때만 쓴다.
 */
export function personalNameTypo(bank: string | null, name: string | null): boolean {
  if (!bank || !name) return false;
  const a = bank.replace(BANK_PREFIX, "").trim();
  const b = name.trim();
  if (!/^[가-힣]{2,4}$/.test(a) || !/^[가-힣]{2,4}$/.test(b) || a.length !== b.length || a === b || a[0] !== b[0]) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  return diff === 1 && a.length >= 3;
}

export function matchPayments(targets: PayTarget[], outs: BankOut[]): Map<string, PayResult> {
  const res = new Map<string, PayResult>();
  const used = new Set<string>();
  const done = (t: PayTarget, state: PayState, hits: BankOut[], paid: number) => {
    for (const h of hits) used.add(h.id);
    res.set(t.key, { state, date: hits.map((h) => h.date).sort().at(-1) ?? null, paid, outIds: hits.map((h) => h.id) });
  };
  const open = () => targets.filter((t) => !res.has(t.key));

  // 1) ERP 가 이어 둔 출금
  const linked = new Map<string, BankOut[]>();
  for (const o of outs) if (o.expenseId) linked.set(o.expenseId, [...(linked.get(o.expenseId) ?? []), o]);
  const part = new Map<string, BankOut[]>();
  for (const t of targets) {
    const hits = t.expenseId ? linked.get(t.expenseId) ?? [] : [];
    if (hits.length === 0) continue;
    const got = sum(hits.map((h) => h.amount));
    if (got >= sum(t.parts)) done(t, "PAID", hits, sum(t.parts));
    else part.set(t.key, hits); // 나머지를 아래에서 더 찾는다
  }

  // 남의 입금요청에 이어진 출금은 뺀다
  const pool = outs.filter((o) => !o.expenseId);
  const near = (t: PayTarget, o: BankOut) =>
    !used.has(o.id) && o.entityCode === t.entityCode && o.date >= t.from && o.date <= t.to;
  const named = (t: PayTarget, o: BankOut) => t.names.some((n) => bankNameMatches(o.counterparty, n));

  // 2) 받는 사람 + 금액. 날짜가 가장 가까운 짝부터(매달 같은 금액을 보내는 거래처)
  const pairs = open()
    .filter((t) => !part.has(t.key))
    .flatMap((t) => pool.filter((o) => near(t, o) && amountOk(o, sum(t.parts)) && named(t, o))
      .map((o) => ({ t, o, g: gap(o.date, t.refDate), fee: o.amount - sum(t.parts) })))
    .sort((a, b) => a.g - b.g || a.fee - b.fee || a.t.key.localeCompare(b.t.key) || a.o.id.localeCompare(b.o.id));
  for (const { t, o } of pairs) {
    if (res.has(t.key) || used.has(o.id)) continue;
    done(t, "PAID", [o], sum(t.parts));
  }

  // 2-1) 개인 이름 한 글자 오타 + 금액 정확히 같음 + 승인 무렵 — 같은 금액을 기다리는 다른 건이 없을 때만
  for (const t of open()) {
    if (part.has(t.key) || t.parts.length !== 1) continue;
    const want = t.parts[0];
    const hits = pool.filter((o) => near(t, o) && o.amount === want && gap(o.date, t.refDate) <= LIKELY_DAYS
      && t.names.some((n) => personalNameTypo(o.counterparty, n)));
    const rivals = open().filter((x) => x !== t && x.entityCode === t.entityCode && sum(x.parts) === want);
    if (hits.length === 1 && rivals.length === 0) done(t, "PAID", hits, want);
  }

  // 3) 선금·잔금으로 나눠 보낸 것
  for (const t of open()) {
    if (t.parts.length < 2) continue;
    const hits = [...(part.get(t.key) ?? [])];
    const left = [...t.parts];
    for (const h of hits) {
      const i = left.findIndex((p) => amountOk(h, p));
      if (i >= 0) left.splice(i, 1);
    }
    for (const p of [...left]) {
      const o = pool.filter((x) => near(t, x) && !hits.includes(x) && amountOk(x, p) && named(t, x))
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))[0];
      if (o) { hits.push(o); left.splice(left.indexOf(p), 1); }
    }
    if (hits.length === 0) continue;
    const paid = sum(t.parts) - sum(left);
    done(t, left.length === 0 ? "PAID" : "PARTIAL", hits, left.length === 0 ? paid : Math.max(paid, 0));
  }
  for (const t of open()) {
    const hits = part.get(t.key);
    if (hits) done(t, "PARTIAL", hits, sum(hits.map((h) => h.amount)));
  }

  // 4) 한 번에 보낸 묶음 — 합이 딱 맞을 때만
  const groups = new Map<string, PayTarget[]>();
  for (const t of open()) if (t.batchKey) groups.set(t.batchKey, [...(groups.get(t.batchKey) ?? []), t]);
  for (const g of groups.values()) {
    if (g.length < (g[0].batchNeedsName ? 2 : MIN_UNNAMED_BATCH)) continue;
    const want = sum(g.flatMap((t) => t.parts));
    const o = pool.filter((x) => near(g[0], x) && (g[0].batchNeedsName
      ? amountOk(x, want) && g.every((t) => named(t, x))
      : x.amount === want && gap(x.date, g[0].refDate) <= BATCH_DAYS))
      .sort((a, b) => gap(a.date, g[0].refDate) - gap(b.date, g[0].refDate))[0];
    if (o) for (const t of g) done(t, "PAID", [o], sum(t.parts));
  }

  // 5) 금액만 같은 출금이 승인 무렵에 딱 하나, 같은 금액을 기다리는 건도 하나 → 확인 필요
  const likely = open().filter((t) => t.allowLikely);
  for (const t of likely) {
    const want = sum(t.parts);
    const hits = pool.filter((o) => near(t, o) && o.amount === want && gap(o.date, t.refDate) <= LIKELY_DAYS);
    const rivals = open().filter((x) => x !== t && x.entityCode === t.entityCode && sum(x.parts) === want);
    if (hits.length === 1 && rivals.length === 0) done(t, "LIKELY", hits, 0);
  }

  for (const t of open()) res.set(t.key, { state: "NONE", date: null, paid: 0, outIds: [] });
  return res;
}
