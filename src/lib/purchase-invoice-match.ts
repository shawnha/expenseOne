import { cancelCredits, type CheckInvoice } from "./invoice-check/match";

// ---------------------------------------------------------------------------
// 사입 약국 줄 ↔ 실제 발행한 매출 세금계산서 (DB 없음, 단위 테스트 대상)
//
// 잘못 맞추면 미발행 알림이 조용히 꺼져 발행을 놓친다. 그래서 **법인 + 사업자번호 + 금액이 원 단위까지**
// 맞을 때만 짝으로 본다. 애매하면 안 맞춘다 — 알림이 한 번 더 오는 쪽이 싸다.
// ---------------------------------------------------------------------------

export interface IssueLine {
  id: string;
  entityCode: string;
  bizNo: string;
  /** 비용 거래일 YYYY-MM-DD */
  date: string;
  supply: number;
  vat: number;
  issued: boolean;
  /** 사람이 「되돌리기」로 미발행에 둔 줄 — 자동으로 다시 켜지 않는다. */
  reverted: boolean;
}

export type SalesInvoice = CheckInvoice;

/** 계산서 작성일은 납품일 기준이라 지급(거래일)보다 앞설 수 있다. */
const BEFORE_DAYS = 45;
const AFTER_DAYS = 75;
const MAX_GROUP = 4;
const MAX_POOL = 12;

const day = (s: string) => Date.parse(`${s}T00:00:00Z`) / 86_400_000;

function fits(l: IssueLine, i: SalesInvoice): boolean {
  const gap = day(i.issueDate) - day(l.date);
  return l.entityCode === i.entityCode && l.bizNo.length === 10 && l.bizNo === i.bizNo && gap >= -BEFORE_DAYS && gap <= AFTER_DAYS;
}

/**
 * 합계끼리 같거나, 공급가액끼리 같거나, **줄의 합계가 계산서 공급가액과** 같으면 맞는 것으로 본다.
 * 마지막은 매입 총액을 공급가액으로 놓고 발행하는 실제 관행이다.
 */
function sameMoney(ls: IssueLine[], i: SalesInvoice): boolean {
  const supply = ls.reduce((a, l) => a + l.supply, 0);
  const total = supply + ls.reduce((a, l) => a + l.vat, 0);
  return total === i.total || supply === i.supply || total === i.supply;
}

function groups(pool: IssueLine[]): IssueLine[][] {
  const out: IssueLine[][] = [];
  const go = (start: number, pick: IssueLine[]) => {
    if (pick.length >= 2) out.push(pick);
    if (pick.length === MAX_GROUP) return;
    for (let k = start; k < pool.length; k++) go(k + 1, [...pick, pool[k]]);
  };
  go(0, []);
  return out;
}

/** 줄 id → 그 줄을 덮는 계산서. 이미 발행 표시된 줄이 먼저 가져가 같은 계산서를 두 번 쓰지 않는다. */
export function matchIssuedInvoices(lines: readonly IssueLine[], raw: readonly SalesInvoice[]): Map<string, SalesInvoice> {
  const live = new Set(cancelCredits([...raw]).map((i) => i.id));
  const invoices = raw.filter((i) => live.has(i.id) && i.total > 0).sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.id - b.id);
  const sorted = [...lines].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const out = new Map<string, SalesInvoice>();
  const used = new Set<number>();

  for (const target of [sorted.filter((l) => l.issued), sorted.filter((l) => !l.issued && !l.reverted)]) {
    for (const l of target) {
      const inv = invoices.find((i) => !used.has(i.id) && fits(l, i) && sameMoney([l], i));
      if (!inv) continue;
      used.add(inv.id);
      out.set(l.id, inv);
    }
    // 여러 줄을 한 장으로 발행한 것 — 가능한 조합이 딱 하나일 때만
    for (const inv of invoices) {
      if (used.has(inv.id)) continue;
      const pool = target.filter((l) => !out.has(l.id) && fits(l, inv));
      if (pool.length < 2 || pool.length > MAX_POOL) continue;
      const hit = groups(pool).filter((g) => sameMoney(g, inv));
      if (hit.length !== 1) continue;
      used.add(inv.id);
      for (const l of hit[0]) out.set(l.id, inv);
    }
  }
  return out;
}
