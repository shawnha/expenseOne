// ---------------------------------------------------------------------------
// 입금요청 ↔ 매입 세금계산서 대조 — 순수 함수 (DB·Next 없음, 단위 테스트: match.test.ts)
//
// 승인된 입금요청(원화, 원천징수 아님)마다 ERP 가 홈택스에서 모은 매입 세금계산서
// (hanahone_erp.invoices direction=purchase, source_kind=tax_invoice) 중 짝을 찾는다.
//
// 원칙
// - 「맞음」은 **상대방 + 금액**이 둘 다 맞을 때만. 금액만 같으면 「확인 필요」(우연히 같은 금액이 흔하다).
//   틀린 「맞음」은 빠진 계산서를 가린다 — 이 화면에서 제일 나쁜 실패다.
// - 계산서 한 장은 한 번만 쓴다(나눠 낸 잔금처럼 여러 비용이 한 장을 함께 쓰는 경우는 묶음으로 한 번).
// - 상대방은 사업자번호가 있으면 그걸로(브랜드 정산 biz_no, 같은 계좌로 전에 확정한 계산서의 번호),
//   없으면 이름으로. 계좌 예금주는 「유정숙(고고창고)」「김병준 메이비몰댓」처럼 대표자+상호가 섞여 있다.
// - 수정(마이너스) 계산서는 같은 상대방·같은 금액의 앞선 계산서를 지운다(취소 후 재발행).
// - 관리자가 정한 것(LINKED·NOT_NEEDED)이 언제나 이긴다.
// ---------------------------------------------------------------------------

export type CheckStatus =
  | "MATCHED" // 상대방·금액 맞음 (자동)
  | "LINKED" // 관리자가 짝을 정함
  | "REVIEW" // 금액만 같음 — 상대방 이름이 달라 확인 필요
  | "DIFF" // 상대방 계산서는 있는데 금액이 다름
  | "MISSING" // 아직 없음
  | "NOT_NEEDED" // 계산서 안 받는 건 (관리자가 정함)
  | "PENDING" // 계산서는 왔고 입금요청이 승인 대기 (계산서에서 시작한 줄)
  | "NO_REQUEST" // 계산서는 왔는데 짝이 되는 입금요청이 없음 (계산서에서 시작한 줄)
  | "UNMAPPED"; // 법인이 ERP 에 없어 대조 불가

export interface CheckExpense {
  id: string;
  /** ERP 법인 코드(HOK·HOR·HOP·HOW). 없으면 대조 불가. */
  entityCode: string | null;
  /** 지금까지 보내기로 승인한 원화 금액(부분 선지급이면 선금만). */
  amount: number;
  /** 부분 선지급이면 요청 총액 — 잔금을 보내기 전에 총액으로 계산서가 올 수 있다. */
  fullAmount?: number;
  /** YYYY-MM-DD */
  date: string;
  accountHolder: string | null;
  /** 알고 있는 상대방 사업자번호(숫자 10자리) — 브랜드 정산 biz_no, 같은 계좌로 전에 확정한 번호. */
  knownBizNos: string[];
  /** 같은 계좌로 받은 다른 입금요청의 예금주 표기 — 「권용석」「권용석(상호)」처럼 건마다 다르게 적는다. */
  holderAliases?: string[];
}

export interface CheckInvoice {
  id: number;
  entityCode: string;
  /** YYYY-MM-DD */
  issueDate: string;
  counterparty: string | null;
  /** 숫자만 */
  bizNo: string | null;
  /** 공급가액 */
  supply: number;
  total: number;
  /** 홈택스 승인번호 */
  documentNo?: string | null;
  /** 수정 계산서가 적어 둔 당초 승인번호 — 마이너스 계산서가 지울 원본을 정확히 가리킨다. */
  originalDocNo?: string | null;
}

export type Decision =
  | { kind: "LINKED"; invoiceIds: number[] }
  | { kind: "NOT_NEEDED" };

export interface CheckResult {
  expenseId: string;
  status: CheckStatus;
  /** 짝(또는 후보) 계산서 id. MATCHED/LINKED/REVIEW/DIFF 에서 채운다. */
  invoiceIds: number[];
  /** 함께 한 장을 쓰는 다른 비용(나눠 낸 잔금 등). */
  sharedWith: string[];
  /** 계산서 합계 − (이 비용 + 함께 쓰는 비용) 합. DIFF·LINKED 에서 의미 있음. */
  diff: number;
  /** 비용 금액이 계산서의 공급가액과 같다 = 부가세만큼 차이. */
  vatGap: boolean;
  /** 견준 금액 — amount, 총액 계산서와 맞았으면 fullAmount. */
  basis: number;
  /** 예금주가 개인 이름처럼 보인다(계산서가 없는 건일 수 있음). MISSING 에서만. */
  personalHint: boolean;
}

/** 계산서 발행일이 입금일보다 이만큼 앞서거나(월말 발행·다음 달 지급) 뒤일 수 있다. */
export const WINDOW_BEFORE_DAYS = 75;
export const WINDOW_AFTER_DAYS = 60;
/** 여러 장/여러 건 합으로 맞출 때 최대 개수 */
const MAX_SUBSET = 4;

// --- 이름 ------------------------------------------------------------------------------

const CORP_MARKERS = /\(주\)|㈜|주식회사|유한회사|\(유\)|유한책임회사|합자회사|합명회사|사단법인|재단법인|\(사\)|\(재\)|본사|본점/g;

function clean(s: string): string {
  return s.toLowerCase().replace(CORP_MARKERS, "").replace(/[\s\-_.,·&'"()[\]{}]/g, "");
}

/** 상호에 흔히 붙는 말 — 띄어 쓴 조각이 이것뿐이면 상대방을 가리지 못한다. */
const GENERIC_TOKENS = new Set([
  "코리아", "korea", "컴퍼니", "company", "코퍼레이션", "corporation", "corp", "인터내셔날", "인터내셔널", "international",
  "스튜디오", "studio", "그룹", "group", "디자인", "design", "글로벌", "global", "본사", "지점", "대표", "inc", "co", "ltd",
]);

interface NameKeys {
  /** 이름 전체(괄호 안·밖 각각) — 3글자 이상이면 포함 관계도 같은 이름으로 본다. */
  full: string[];
  /** 띄어 쓴 조각(대표자+상호) — 똑같을 때만, 흔한 말은 뺀다. */
  tokens: string[];
}

/** 이름 후보들: 괄호 밖 / 괄호 안 / 띄어 쓴 조각(대표자+상호). 2글자 미만은 버린다. */
export function nameKeys(raw: string | null | undefined): NameKeys {
  if (!raw) return { full: [], tokens: [] };
  const s = raw.replace(CORP_MARKERS, " ");
  const full = new Set<string>([clean(s)]);
  const outer = s.replace(/\([^)]*\)?/g, " ");
  full.add(clean(outer));
  for (const m of s.matchAll(/\(([^)]*)\)?/g)) full.add(clean(m[1] ?? ""));
  const tokens = new Set<string>();
  const parts = outer.split(/\s+/).map(clean).filter(Boolean);
  if (parts.length > 1) for (const t of parts) tokens.add(t);
  const ok = (k: string) => k.length >= 2 && !GENERIC_TOKENS.has(k);
  return { full: [...full].filter(ok), tokens: [...tokens].filter(ok) };
}

/** 같은 이름인지: 같거나, 3글자 이상 전체 이름이 다른 전체 이름에 통째로 들어 있거나, 띄어 쓴 조각이 똑같으면. */
export function namesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = nameKeys(a);
  const kb = nameKeys(b);
  for (const x of ka.full) {
    for (const y of kb.full) {
      if (x === y) return true;
      if (x.length >= 3 && y.includes(x)) return true;
      if (y.length >= 3 && x.includes(y)) return true;
    }
  }
  const all = (k: NameKeys) => new Set([...k.full, ...k.tokens]);
  const fa = all(ka);
  const fb = all(kb);
  return ka.tokens.some((t) => fb.has(t)) || kb.tokens.some((t) => fa.has(t));
}

/** 법인 표시가 없고 한글 2~4글자뿐이면 개인 계좌로 본다. */
export function looksPersonal(holder: string | null | undefined): boolean {
  if (!holder) return false;
  if (/\(주\)|㈜|주식회사|유한|법인|회사|코리아|컴퍼니|화재|보험|생명|은행|카드|공사|공단|협회|조합|병원|의원|약국|센터|상사|산업|물산|기업|상회|\(|\s/.test(holder)) return false;
  return /^[가-힣]{2,4}$/.test(holder.trim());
}

// --- 날짜 ------------------------------------------------------------------------------

function dayNum(d: string): number {
  return Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
}

function inWindow(e: CheckExpense, inv: CheckInvoice): boolean {
  const gap = dayNum(inv.issueDate) - dayNum(e.date);
  return gap >= -WINDOW_BEFORE_DAYS && gap <= WINDOW_AFTER_DAYS;
}

function sameParty(e: CheckExpense, inv: CheckInvoice): boolean {
  if (inv.bizNo && e.knownBizNos.includes(inv.bizNo)) return true;
  return [e.accountHolder, ...(e.holderAliases ?? [])].some((h) => namesMatch(h, inv.counterparty));
}

// --- 수정 계산서 정리 ---------------------------------------------------------------------

/** 수정 계산서 비고의 「당초 승인번호 (20261208-…)」 */
export function originalDocNoOf(note: string | null | undefined): string | null {
  const m = /당초\s*승인번호\s*\(?\s*([0-9]{8}-[0-9A-Za-z]{8}-[0-9A-Za-z]{8})/.exec(note ?? "");
  return m ? m[1] : null;
}

/**
 * 마이너스 계산서가 당초 승인번호를 적어 뒀으면 그 원본을 지운다(재발행분이 원본보다 앞 날짜일 수 있다).
 * 없으면 같은 법인·같은 상대방(사업자번호, 없으면 이름)·같은 절대금액의 앞선 계산서와 함께 뺀다.
 * 짝이 없는 마이너스(일부 감액)는 자동 대조에서만 뺀다.
 */
export function cancelCredits(invoices: CheckInvoice[]): CheckInvoice[] {
  const sorted = [...invoices].sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.id - b.id);
  const removed = new Set<number>();
  for (const neg of sorted) {
    if (neg.total >= 0) continue;
    removed.add(neg.id);
    const byRef = neg.originalDocNo
      ? sorted.find((p) => p.documentNo === neg.originalDocNo && p.total === -neg.total && p.entityCode === neg.entityCode && !removed.has(p.id))
      : undefined;
    const target = byRef ?? sorted
      .filter(
        (p) =>
          p.total === -neg.total &&
          !removed.has(p.id) &&
          p.entityCode === neg.entityCode &&
          p.issueDate <= neg.issueDate &&
          p.id !== neg.id &&
          (neg.bizNo && p.bizNo ? p.bizNo === neg.bizNo : namesMatch(p.counterparty, neg.counterparty)),
      )
      // 앞선 날짜를 먼저(같은 날 재발행분은 남긴다)
      .sort((a, b) => (a.issueDate < neg.issueDate ? 0 : 1) - (b.issueDate < neg.issueDate ? 0 : 1) || b.issueDate.localeCompare(a.issueDate) || a.id - b.id)[0];
    if (target) removed.add(target.id);
  }
  return invoices.filter((i) => !removed.has(i.id));
}

// --- 부분합 ------------------------------------------------------------------------------

/** items 중 2~MAX_SUBSET 개로 target 을 만드는 조합(앞에서부터 찾은 첫 번째). */
function findSubset<T>(items: T[], value: (t: T) => number, target: number): T[] | null {
  const n = Math.min(items.length, 12);
  const pick: T[] = [];
  function go(start: number, sum: number): boolean {
    if (pick.length >= 2 && sum === target) return true;
    if (pick.length >= MAX_SUBSET) return false;
    for (let i = start; i < n; i++) {
      pick.push(items[i]);
      if (go(i + 1, sum + value(items[i]))) return true;
      pick.pop();
    }
    return false;
  }
  return go(0, 0) ? [...pick] : null;
}

// --- 대조 --------------------------------------------------------------------------------

/**
 * expenses 전체(보여 줄 달 앞뒤 한 달씩 포함 — 계산서를 옆 달 비용이 먼저 가져가는지 보려고)를 한 번에 맞춘다.
 * 결과는 expenses 와 같은 순서가 아니라 id 로 찾는다.
 */
export function matchInvoices(
  expenses: CheckExpense[],
  rawInvoices: CheckInvoice[],
  decisions: Map<string, Decision>,
): Map<string, CheckResult> {
  const invoices = cancelCredits(rawInvoices).filter((i) => i.total > 0);
  const byId = new Map(rawInvoices.map((i) => [i.id, i]));
  const used = new Set<number>();
  const out = new Map<string, CheckResult>();
  const amountOf = new Map(expenses.map((e) => [e.id, e.amount]));
  const base = (id: string): CheckResult => ({
    basis: amountOf.get(id) ?? 0,
    expenseId: id, status: "MISSING", invoiceIds: [], sharedWith: [], diff: 0, vatGap: false, personalHint: false,
  });

  const order = [...expenses].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  // 0) 관리자가 정한 것
  const linkedBy = new Map<number, string[]>();
  for (const e of order) {
    const d = decisions.get(e.id);
    if (!d) continue;
    if (d.kind === "NOT_NEEDED") {
      out.set(e.id, { ...base(e.id), status: "NOT_NEEDED" });
      continue;
    }
    for (const iid of d.invoiceIds) {
      used.add(iid);
      linkedBy.set(iid, [...(linkedBy.get(iid) ?? []), e.id]);
    }
  }
  for (const e of order) {
    const d = decisions.get(e.id);
    if (d?.kind !== "LINKED") continue;
    const shared = [...new Set(d.invoiceIds.flatMap((iid) => linkedBy.get(iid) ?? []))].filter((x) => x !== e.id);
    const invTotal = d.invoiceIds.reduce((s, iid) => s + (byId.get(iid)?.total ?? 0), 0);
    const others = shared.reduce((s, x) => s + (amountOf.get(x) ?? 0), 0);
    const basis = e.fullAmount != null && invTotal === e.fullAmount + others ? e.fullAmount : e.amount;
    out.set(e.id, { ...base(e.id), status: "LINKED", invoiceIds: d.invoiceIds, sharedWith: shared, basis, diff: invTotal - basis - others });
  }

  const open = () => order.filter((e) => !out.has(e.id));
  for (const e of open()) {
    if (!e.entityCode) out.set(e.id, { ...base(e.id), status: "UNMAPPED" });
  }
  const free = (e: CheckExpense) =>
    invoices
      .filter((i) => !used.has(i.id) && i.entityCode === e.entityCode && inWindow(e, i))
      .sort((a, b) => Math.abs(dayNum(a.issueDate) - dayNum(e.date)) - Math.abs(dayNum(b.issueDate) - dayNum(e.date)) || a.id - b.id);

  // 1) 상대방 + 금액 한 장
  for (const e of open()) {
    const hit = free(e).find((i) => i.total === e.amount && sameParty(e, i));
    if (hit) {
      used.add(hit.id);
      out.set(e.id, { ...base(e.id), status: "MATCHED", invoiceIds: [hit.id] });
    }
  }

  // 2) 한 장 = 같은 상대방 비용 여러 건의 합 (사입 나눠 지급, 촬영비 따로 지급 등)
  for (const inv of [...invoices].sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.id - b.id)) {
    if (used.has(inv.id)) continue;
    const group = open().filter((e) => e.entityCode === inv.entityCode && inWindow(e, inv) && sameParty(e, inv));
    if (group.length < 2) continue;
    const sub = findSubset(group, (e) => e.amount, inv.total);
    if (!sub) continue;
    used.add(inv.id);
    for (const e of sub) {
      out.set(e.id, { ...base(e.id), status: "MATCHED", invoiceIds: [inv.id], sharedWith: sub.filter((x) => x.id !== e.id).map((x) => x.id) });
    }
  }

  // 3) 비용 한 건 = 같은 상대방 계산서 여러 장의 합
  for (const e of open()) {
    const cands = free(e).filter((i) => sameParty(e, i));
    const sub = findSubset(cands, (i) => i.total, e.amount);
    if (!sub) continue;
    for (const i of sub) used.add(i.id);
    out.set(e.id, { ...base(e.id), status: "MATCHED", invoiceIds: sub.map((i) => i.id) });
  }

  // 3-1) 부분 선지급인데 총액으로 온 계산서 한 장
  for (const e of open()) {
    if (e.fullAmount == null) continue;
    const hit = free(e).find((i) => i.total === e.fullAmount && sameParty(e, i));
    if (hit) {
      used.add(hit.id);
      out.set(e.id, { ...base(e.id), status: "MATCHED", invoiceIds: [hit.id], basis: e.fullAmount });
    }
  }

  // 4) 금액만 같음 → 확인 필요
  for (const e of open()) {
    const hit = free(e).find((i) => i.total === e.amount || i.total === e.fullAmount);
    if (hit) {
      used.add(hit.id);
      out.set(e.id, { ...base(e.id), status: "REVIEW", invoiceIds: [hit.id], basis: hit.total });
    }
  }

  // 5) 같은 상대방인데 금액이 다름 — 가장 가까운 한 장을 보여 준다(쓴 것으로 치지 않는다)
  for (const e of open()) {
    const near = free(e).find((i) => sameParty(e, i));
    if (near) {
      out.set(e.id, {
        ...base(e.id), status: "DIFF", invoiceIds: [near.id], diff: near.total - e.amount, vatGap: near.supply === e.amount,
      });
    }
  }

  // 6) 나머지는 아직 없음
  for (const e of open()) {
    out.set(e.id, { ...base(e.id), status: "MISSING", personalHint: looksPersonal(e.accountHolder) });
  }
  return out;
}
