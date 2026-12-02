// ---------------------------------------------------------------------------
// 입금요청 ↔ 매입 세금계산서 대조 (관리자 전용)
//
// 계산서는 ERP(hanahone_erp.invoices)가 클로브로 하루 4번 홈택스에서 모은 것을 **읽기만** 한다.
// 자동 짝은 볼 때마다 다시 맞추고(lib/invoice-check/match.ts), 관리자가 정한 것만 0041 표에 저장한다.
//
// ⚠️ ERP 를 못 읽으면 에러를 그대로 올린다. 빈 목록으로 넘기면 전부 「아직 없음」으로 보여 틀린 결론이 된다.
// ⚠️ 권한: 관리자는 4개 법인 모두, 초대받은 사람(0042)은 고른 법인만 읽는다 — getInvoiceCheckAccess 가 정하고
//    라우트·페이지가 그 범위만 넘긴다. 연결·계산서 없음·되돌리기·계산서 고르기는 관리자만.
// ---------------------------------------------------------------------------

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { companies } from "@/lib/db/schema";
import { expenseInvoiceChecks, expenseInvoiceLinks, invoiceCheckViewers } from "@/lib/db/schema-invoice-check";
import {
  WINDOW_AFTER_DAYS,
  WINDOW_BEFORE_DAYS,
  matchInvoices,
  type CheckExpense,
  type CheckInvoice,
  type CheckStatus,
  type Decision,
} from "@/lib/invoice-check/match";
import { AppError } from "./attachment.service";

/** 익스펜스원 회사 slug → ERP 법인 코드 (hanahone_erp.entities 이름으로 확인, 2026-12-02). HOI 는 원화 계산서가 없다. */
export const COMPANY_ENTITY: Record<string, string> = {
  korea: "HOK",
  retail: "HOR",
  partners: "HOP",
  wholesale: "HOW",
};

export interface InvoiceRef {
  id: number;
  issueDate: string;
  counterparty: string | null;
  bizNo: string | null;
  documentNo: string | null;
  supply: number;
  total: number;
}

export interface InvoiceCheckRow {
  expenseId: string;
  title: string;
  amount: number;
  date: string;
  accountHolder: string | null;
  companySlug: string;
  companyName: string;
  submitterName: string | null;
  /** 비용계획에서 만든 입금요청 */
  fromPlan: boolean;
  status: CheckStatus;
  invoices: InvoiceRef[];
  sharedWith: { id: string; title: string; amount: number }[];
  diff: number;
  vatGap: boolean;
  personalHint: boolean;
  note: string | null;
  decidedByName: string | null;
}

export interface InvoiceCheckView {
  month: string;
  rows: InvoiceCheckRow[];
  /** 법인별 ERP 계산서 마지막 적재 시각(ISO) */
  freshness: { entityCode: string; companySlug: string; loadedAt: string | null }[];
}

function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return {
    start: iso(new Date(Date.UTC(y, m - 1, 1))),
    end: iso(new Date(Date.UTC(y, m, 0))),
    // 옆 달 비용이 같은 계산서를 먼저 가져가는지까지 보려고 앞뒤 한 달씩 함께 맞춘다
    wideStart: iso(new Date(Date.UTC(y, m - 2, 1))),
    wideEnd: iso(new Date(Date.UTC(y, m + 1, 0))),
  };
}

const num = (v: unknown) => Math.round(Number(v ?? 0));
const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

type ExpenseRow = {
  id: string; title: string; amount: number; date: string; account_holder: string | null; account_number: string | null;
  slug: string; company_name: string; submitter_name: string | null; settlement_biz_no: string | null; from_plan: boolean;
};

/** 대조 대상: 승인된 원화 입금요청, 원천징수 아님. */
async function loadExpenses(from: string, to: string, companySlugs: string[]): Promise<ExpenseRow[]> {
  if (companySlugs.length === 0) return [];
  const rows = await db.execute<ExpenseRow>(sql`
    SELECT e.id, e.title, e.amount, e.transaction_date::text AS date, e.account_holder, e.account_number,
           c.slug, c.name AS company_name, u.name AS submitter_name,
           (SELECT b.biz_no FROM expenseone.brand_settlement_subjects b
             WHERE b.source_type = 'REQUEST' AND b.source_id = e.id AND b.biz_no IS NOT NULL LIMIT 1) AS settlement_biz_no,
           EXISTS (SELECT 1 FROM expenseone.plan_expense_links p WHERE p.expense_id = e.id) AS from_plan
      FROM expenseone.expenses e
      JOIN expenseone.companies c ON c.id = e.company_id
      LEFT JOIN expenseone.users u ON u.id = e.submitted_by_id
     WHERE e.type = 'DEPOSIT_REQUEST' AND e.status = 'APPROVED'
       AND e.currency = 'KRW' AND NOT e.has_freelancer_withholding
       AND e.transaction_date BETWEEN ${from}::date AND ${to}::date
       AND c.slug IN (${sql.join(companySlugs.map((x) => sql`${x}`), sql`, `)})`);
  return [...rows].map((r) => ({ ...r, amount: num(r.amount) }));
}

type InvoiceDbRow = {
  id: string; entity_code: string; issue_date: string; counterparty: string | null; biz_no: string | null;
  document_no: string | null; amount: string; total: string;
};

const toInvoice = (r: InvoiceDbRow): CheckInvoice & InvoiceRef => ({
  id: Number(r.id), entityCode: r.entity_code, issueDate: r.issue_date, counterparty: r.counterparty,
  bizNo: digits(r.biz_no) || null, documentNo: r.document_no, supply: num(r.amount), total: num(r.total),
});

async function loadInvoices(entityCodes: string[], from: string, to: string) {
  if (entityCodes.length === 0) return [];
  const rows = await db.execute<InvoiceDbRow>(sql`
    SELECT i.id::text AS id, i.entity_code, i.issue_date::text AS issue_date, i.counterparty,
           i.counterparty_biz_no AS biz_no, i.document_no, i.amount::text AS amount, i.total::text AS total
      FROM hanahone_erp.invoices i
     WHERE i.direction = 'purchase' AND i.source_kind = 'tax_invoice' AND i.status <> 'cancelled'
       AND i.entity_code IN (${sql.join(entityCodes.map((c) => sql`${c}`), sql`, `)})
       AND i.issue_date BETWEEN (${from}::date - ${WINDOW_BEFORE_DAYS}::int) AND (${to}::date + ${WINDOW_AFTER_DAYS}::int)`);
  return [...rows].map(toInvoice);
}

type DecisionRow = {
  expense_id: string; decision: "LINKED" | "NOT_NEEDED"; note: string | null; decided_by_name: string | null;
  invoice_id: string | null; issue_date: string | null; counterparty: string | null; counterparty_biz_no: string | null;
  document_no: string | null; total: string | null;
};

async function loadDecisions(expenseIds: string[]) {
  const decisions = new Map<string, Decision>();
  const meta = new Map<string, { note: string | null; by: string | null }>();
  const snapshots = new Map<number, InvoiceRef>();
  if (expenseIds.length === 0) return { decisions, meta, snapshots };
  const rows = await db.execute<DecisionRow>(sql`
    SELECT c.expense_id, c.decision, c.note, u.name AS decided_by_name,
           l.invoice_id::text AS invoice_id, l.issue_date::text AS issue_date, l.counterparty, l.counterparty_biz_no,
           l.document_no, l.total::text AS total
      FROM expenseone.expense_invoice_checks c
      LEFT JOIN expenseone.users u ON u.id = c.decided_by_id
      LEFT JOIN expenseone.expense_invoice_links l ON l.expense_id = c.expense_id
     WHERE c.expense_id IN (${sql.join(expenseIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
  for (const r of rows) {
    meta.set(r.expense_id, { note: r.note, by: r.decided_by_name });
    if (r.decision === "NOT_NEEDED") {
      decisions.set(r.expense_id, { kind: "NOT_NEEDED" });
      continue;
    }
    const prev = decisions.get(r.expense_id);
    const ids = prev?.kind === "LINKED" ? prev.invoiceIds : [];
    if (r.invoice_id) {
      const id = Number(r.invoice_id);
      ids.push(id);
      snapshots.set(id, {
        id, issueDate: r.issue_date!, counterparty: r.counterparty, bizNo: r.counterparty_biz_no,
        documentNo: r.document_no, supply: 0, total: num(r.total),
      });
    }
    decisions.set(r.expense_id, { kind: "LINKED", invoiceIds: ids });
  }
  return { decisions, meta, snapshots };
}

/** 같은 계좌로 전에 확정한 계산서의 사업자번호 — 예금주가 대표자 개인 이름이어도 다음 달부터 알아본다. */
async function loadLearnedBizNos(): Promise<Map<string, string[]>> {
  const rows = await db.execute<{ acct: string; biz_no: string }>(sql`
    SELECT DISTINCT regexp_replace(coalesce(e.account_number, ''), '[^0-9]', '', 'g') AS acct,
           regexp_replace(l.counterparty_biz_no, '[^0-9]', '', 'g') AS biz_no
      FROM expenseone.expense_invoice_links l
      JOIN expenseone.expenses e ON e.id = l.expense_id
     WHERE l.counterparty_biz_no IS NOT NULL AND coalesce(e.account_number, '') <> ''`);
  const out = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.acct || r.biz_no.length !== 10) continue;
    out.set(r.acct, [...(out.get(r.acct) ?? []), r.biz_no]);
  }
  return out;
}

async function loadFreshness(entityCodes: string[]) {
  if (entityCodes.length === 0) return new Map<string, string>();
  const rows = await db.execute<{ entity_code: string; loaded_at: string | null }>(sql`
    SELECT i.entity_code, max(greatest(i.created_at, i.updated_at))::text AS loaded_at
      FROM hanahone_erp.invoices i
     WHERE i.direction = 'purchase' AND i.source_kind = 'tax_invoice'
       AND i.entity_code IN (${sql.join(entityCodes.map((c) => sql`${c}`), sql`, `)})
     GROUP BY 1`);
  return new Map([...rows].map((r) => [r.entity_code, r.loaded_at ? new Date(r.loaded_at).toISOString() : null] as const).filter((x): x is [string, string] => !!x[1]));
}

/** 볼 수 있는 법인 slug(ERP 대조가 되는 법인만). 관리자는 전부, 그 밖은 초대받은 활성 법인. 없으면 빈 배열. */
export async function getInvoiceCheckAccess(user: { id: string; role: string }): Promise<{ isAdmin: boolean; companySlugs: string[] }> {
  if (user.role === "ADMIN") return { isAdmin: true, companySlugs: Object.keys(COMPANY_ENTITY) };
  const rows = await db.execute<{ slug: string }>(sql`
    SELECT c.slug
      FROM expenseone.invoice_check_viewers v
      JOIN expenseone.companies c ON c.id = v.company_id AND c.is_active = true
      JOIN expenseone.users u ON u.id = v.user_id AND u.is_active = true
     WHERE v.user_id = ${user.id}::uuid
     ORDER BY c.sort_order, c.name`);
  return { isAdmin: false, companySlugs: [...rows].map((r) => r.slug).filter((s) => COMPANY_ENTITY[s]) };
}

/** companySlugs: 호출하는 쪽이 권한으로 이미 줄인 법인 목록. */
export async function getInvoiceCheck(params: { month: string; companySlugs: string[] }): Promise<InvoiceCheckView> {
  const { month } = params;
  const r = monthRange(month);
  const slugs = params.companySlugs.filter((s) => COMPANY_ENTITY[s]);
  const entityCodes = [...new Set(slugs.map((s) => COMPANY_ENTITY[s]).filter(Boolean))];

  const [expenseRows, invoices, learned, freshness] = await Promise.all([
    loadExpenses(r.wideStart, r.wideEnd, slugs),
    loadInvoices(entityCodes, r.wideStart, r.wideEnd),
    loadLearnedBizNos(),
    loadFreshness(entityCodes),
  ]);
  const { decisions, meta, snapshots } = await loadDecisions(expenseRows.map((e) => e.id));

  const checkExpenses: CheckExpense[] = expenseRows.map((e) => ({
    id: e.id,
    entityCode: COMPANY_ENTITY[e.slug] ?? null,
    amount: e.amount,
    date: e.date,
    accountHolder: e.account_holder,
    knownBizNos: [
      ...(e.settlement_biz_no ? [digits(e.settlement_biz_no)] : []),
      ...(learned.get(digits(e.account_number)) ?? []),
    ],
  }));
  // 연결해 둔 계산서가 이번에 읽은 범위 밖이면 복사해 둔 값으로 보여 준다
  const invoiceById = new Map<number, InvoiceRef>(snapshots);
  for (const i of invoices) invoiceById.set(i.id, i);
  const results = matchInvoices(checkExpenses, [...invoices, ...[...snapshots.values()].filter((s) => !invoices.some((i) => i.id === s.id)).map((s) => ({ ...s, entityCode: "_snapshot" }))], decisions);

  const byId = new Map(expenseRows.map((e) => [e.id, e]));
  const rows: InvoiceCheckRow[] = expenseRows
    .filter((e) => e.date >= r.start && e.date <= r.end)
    .map((e) => {
      const res = results.get(e.id)!;
      const m = meta.get(e.id);
      return {
        expenseId: e.id,
        title: e.title,
        amount: e.amount,
        date: e.date,
        accountHolder: e.account_holder,
        companySlug: e.slug,
        companyName: e.company_name,
        submitterName: e.submitter_name,
        fromPlan: !!e.from_plan,
        status: res.status,
        invoices: res.invoiceIds.map((id) => invoiceById.get(id)).filter((x): x is InvoiceRef => !!x),
        sharedWith: res.sharedWith.map((id) => byId.get(id)).filter((x): x is ExpenseRow => !!x)
          .map((x) => ({ id: x.id, title: x.title, amount: x.amount })),
        diff: res.diff,
        vatGap: res.vatGap,
        personalHint: res.personalHint,
        note: m?.note ?? null,
        decidedByName: m?.by ?? null,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.expenseId.localeCompare(b.expenseId));

  return {
    month,
    rows,
    freshness: slugs
      .filter((s) => COMPANY_ENTITY[s])
      .map((s) => ({ entityCode: COMPANY_ENTITY[s], companySlug: s, loadedAt: freshness.get(COMPANY_ENTITY[s]) ?? null })),
  };
}

// --- 관리자가 정하기 ----------------------------------------------------------------------

async function loadEligibleExpense(expenseId: string) {
  const rows = await db.execute<{ id: string; slug: string; transaction_date: string }>(sql`
    SELECT e.id, c.slug, e.transaction_date::text AS transaction_date
      FROM expenseone.expenses e JOIN expenseone.companies c ON c.id = e.company_id
     WHERE e.id = ${expenseId}::uuid AND e.type = 'DEPOSIT_REQUEST' AND e.status = 'APPROVED'`);
  const e = [...rows][0];
  if (!e) throw new AppError("NOT_FOUND", "승인된 입금요청을 찾을 수 없습니다.");
  const entityCode = COMPANY_ENTITY[e.slug];
  if (!entityCode) throw new AppError("VALIDATION_ERROR", "이 법인은 ERP 계산서와 대조할 수 없습니다.");
  return { ...e, entityCode };
}

/** 이 비용의 짝을 계산서들로 정한다(기존 결정을 덮어쓴다). */
export async function linkInvoices(adminId: string, expenseId: string, invoiceIds: number[], note: string | null) {
  const e = await loadEligibleExpense(expenseId);
  const ids = [...new Set(invoiceIds)];
  const rows = await db.execute<InvoiceDbRow>(sql`
    SELECT i.id::text AS id, i.entity_code, i.issue_date::text AS issue_date, i.counterparty,
           i.counterparty_biz_no AS biz_no, i.document_no, i.amount::text AS amount, i.total::text AS total
      FROM hanahone_erp.invoices i
     WHERE i.direction = 'purchase' AND i.id IN (${sql.join(ids.map((id) => sql`${id}::bigint`), sql`, `)})`);
  const found = [...rows].map(toInvoice);
  if (found.length !== ids.length) throw new AppError("NOT_FOUND", "계산서를 찾을 수 없습니다. 새로고침 후 다시 골라 주세요.");
  if (found.some((i) => i.entityCode !== e.entityCode)) {
    throw new AppError("VALIDATION_ERROR", "다른 법인이 받은 계산서는 연결할 수 없습니다.");
  }
  await db.transaction(async (tx) => {
    await tx
      .insert(expenseInvoiceChecks)
      .values({ expenseId, decision: "LINKED", note, decidedById: adminId })
      .onConflictDoUpdate({
        target: expenseInvoiceChecks.expenseId,
        set: { decision: "LINKED", note, decidedById: adminId, decidedAt: sql`now()` },
      });
    await tx.delete(expenseInvoiceLinks).where(sql`${expenseInvoiceLinks.expenseId} = ${expenseId}::uuid`);
    await tx.insert(expenseInvoiceLinks).values(
      found.map((i) => ({
        expenseId,
        invoiceId: i.id,
        issueDate: i.issueDate,
        counterparty: i.counterparty?.slice(0, 200) ?? null,
        counterpartyBizNo: i.bizNo,
        documentNo: i.documentNo?.slice(0, 100) ?? null,
        total: i.total,
      })),
    );
  });
}

/** 계산서를 받지 않는 건(개인 계좌·보험·해외 등). */
export async function markNotNeeded(adminId: string, expenseId: string, note: string | null) {
  await loadEligibleExpense(expenseId);
  await db.transaction(async (tx) => {
    await tx.delete(expenseInvoiceLinks).where(sql`${expenseInvoiceLinks.expenseId} = ${expenseId}::uuid`);
    await tx
      .insert(expenseInvoiceChecks)
      .values({ expenseId, decision: "NOT_NEEDED", note, decidedById: adminId })
      .onConflictDoUpdate({
        target: expenseInvoiceChecks.expenseId,
        set: { decision: "NOT_NEEDED", note, decidedById: adminId, decidedAt: sql`now()` },
      });
  });
}

/** 정한 것을 지우고 자동 대조로 되돌린다. */
export async function clearDecision(expenseId: string) {
  await db.delete(expenseInvoiceChecks).where(sql`${expenseInvoiceChecks.expenseId} = ${expenseId}::uuid`);
}

export interface InvoiceCandidate extends InvoiceRef {
  /** 이미 연결해 둔 다른 비용 제목 */
  linkedTo: string[];
}

/** 계산서 고르기: 같은 법인, 입금일 앞 75일~뒤 60일. q 는 상호·사업자번호·금액. */
export async function searchCandidates(expenseId: string, q: string): Promise<InvoiceCandidate[]> {
  const e = await loadEligibleExpense(expenseId);
  const term = q.trim();
  const amount = Number(term.replace(/[,원\s]/g, ""));
  const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const bizLike = digits(term);
  const rows = await db.execute<InvoiceDbRow & { linked_to: string[] | null }>(sql`
    SELECT i.id::text AS id, i.entity_code, i.issue_date::text AS issue_date, i.counterparty,
           i.counterparty_biz_no AS biz_no, i.document_no, i.amount::text AS amount, i.total::text AS total,
           (SELECT array_agg(x.title) FROM expenseone.expense_invoice_links l
              JOIN expenseone.expenses x ON x.id = l.expense_id
             WHERE l.invoice_id = i.id AND l.expense_id <> ${expenseId}::uuid) AS linked_to
      FROM hanahone_erp.invoices i
     WHERE i.direction = 'purchase' AND i.source_kind = 'tax_invoice' AND i.status <> 'cancelled'
       AND i.entity_code = ${e.entityCode}
       AND i.issue_date BETWEEN (${e.transaction_date}::date - ${WINDOW_BEFORE_DAYS}::int) AND (${e.transaction_date}::date + ${WINDOW_AFTER_DAYS}::int)
       ${term
         ? sql`AND (i.counterparty ILIKE ${like}
                 ${bizLike.length >= 3 ? sql`OR regexp_replace(coalesce(i.counterparty_biz_no, ''), '[^0-9]', '', 'g') LIKE ${`%${bizLike}%`}` : sql``}
                 ${Number.isFinite(amount) && amount > 0 ? sql`OR i.total = ${amount} OR i.amount = ${amount}` : sql``})`
         : sql``}
     ORDER BY abs(i.issue_date - ${e.transaction_date}::date), i.id
     LIMIT 50`);
  return [...rows].map((r) => ({ ...toInvoice(r), linkedTo: r.linked_to ?? [] }));
}

// --- 계산서 한 장 보기 --------------------------------------------------------------------

export interface InvoiceParty {
  companyName: string | null;
  bizNo: string | null;
  ceoName: string | null;
  businessType: string | null;
  businessItem: string | null;
}

export interface InvoiceDetailItem {
  date: string | null;
  name: string | null;
  spec: string | null;
  quantity: string | null;
  unitPrice: number | null;
  supply: number | null;
  vat: number | null;
  note: string | null;
}

export interface InvoiceDetail {
  id: number;
  approvalNo: string | null;
  /** 작성일자 */
  writeDate: string;
  /** 발급일(홈택스 전송일) — 없으면 null */
  issuedOn: string | null;
  kind: string | null;
  receiptOrCharge: string | null;
  modificationReason: string | null;
  supplier: InvoiceParty;
  buyer: InvoiceParty;
  items: InvoiceDetailItem[];
  /** 품목이 없을 때 대신 보여 줄 한 줄 요약 */
  itemSummary: string | null;
  supply: number;
  vat: number;
  total: number;
  note: string | null;
  status: string;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);
const numOrNull = (v: unknown) => {
  const n = Number(v);
  return v == null || v === "" || !Number.isFinite(n) ? null : Math.round(n);
};
const ymd = (v: unknown) => {
  const s = str(v);
  if (!s) return null;
  const d = s.replace(/\D/g, "");
  return d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : null;
};

/**
 * 계산서 한 장을 세금계산서 모양으로. raw_data 는 통째로 내보내지 않고 칸을 골라 담는다
 * (matchedTransactions·mappedAmount 같은 ERP 내부 값이 섞여 있다).
 * 권한: 이 비용의 법인이 allowedSlugs 안이고, 계산서가 그 법인의 매입 계산서일 때만.
 * 클로브 형태는 세 가지다 — mcp(공급자·품목까지), 옛 평면(설명 한 줄), raw_data 없음(칸 값만).
 */
export async function getInvoiceDetail(expenseId: string, invoiceId: number, allowedSlugs: string[]): Promise<InvoiceDetail> {
  const er = await db.execute<{ slug: string; company_name: string }>(sql`
    SELECT c.slug, c.name AS company_name
      FROM expenseone.expenses e JOIN expenseone.companies c ON c.id = e.company_id
     WHERE e.id = ${expenseId}::uuid AND e.type = 'DEPOSIT_REQUEST' AND e.status = 'APPROVED'`);
  const e = [...er][0];
  if (!e || !allowedSlugs.includes(e.slug) || !COMPANY_ENTITY[e.slug]) {
    throw new AppError("FORBIDDEN", "이 계산서를 볼 권한이 없습니다.");
  }
  const rows = await db.execute<{
    id: string; entity_code: string; issue_date: string; counterparty: string | null; biz_no: string | null;
    document_no: string | null; description: string | null; note: string | null; status: string;
    amount: string; vat: string; total: string; raw: Record<string, unknown> | null;
  }>(sql`
    SELECT i.id::text AS id, i.entity_code, i.issue_date::text AS issue_date, i.counterparty, i.counterparty_biz_no AS biz_no,
           i.document_no, i.description, i.note, i.status, i.amount::text AS amount, i.vat::text AS vat, i.total::text AS total,
           i.raw_data AS raw
      FROM hanahone_erp.invoices i
     WHERE i.id = ${invoiceId}::bigint AND i.direction = 'purchase' AND i.source_kind = 'tax_invoice'`);
  const i = [...rows][0];
  if (!i) throw new AppError("NOT_FOUND", "계산서를 찾을 수 없습니다. ERP에서 지워졌을 수 있어요.");
  if (i.entity_code !== COMPANY_ENTITY[e.slug]) throw new AppError("FORBIDDEN", "이 계산서를 볼 권한이 없습니다.");

  const mcp = (i.raw && typeof i.raw.mcp === "object" && i.raw.mcp) ? (i.raw.mcp as Record<string, unknown>) : null;
  const flat = i.raw && !mcp ? i.raw : null;
  const items: InvoiceDetailItem[] = Array.isArray(mcp?.items)
    ? (mcp!.items as Record<string, unknown>[]).map((it) => ({
        date: ymd(it.date),
        name: str(it.name),
        spec: str(it.standards),
        quantity: str(it.quantity),
        unitPrice: numOrNull(it.unitPrice),
        supply: numOrNull(it.supplyValue),
        vat: numOrNull(it.taxAmount),
        note: str(it.note),
      }))
    : [];
  return {
    id: Number(i.id),
    approvalNo: i.document_no ?? str(mcp?.id),
    writeDate: i.issue_date,
    issuedOn: ymd(mcp?.issueDate) ?? ymd(flat?.issue_date_raw),
    kind: str(mcp?.invoiceKind) ?? str(flat?.tax_type),
    receiptOrCharge: str(mcp?.receiptOrCharge),
    modificationReason: str(mcp?.modificationReason) ?? str(flat?.amend),
    supplier: {
      companyName: str(mcp?.supplierCompanyName) ?? i.counterparty,
      bizNo: digits(str(mcp?.supplierRegNumber) ?? i.biz_no) || null,
      ceoName: str(mcp?.supplierName),
      businessType: str(mcp?.supplierBusinessTypes),
      businessItem: str(mcp?.supplierBusinessItems),
    },
    buyer: {
      companyName: str(mcp?.contractorCompanyName) ?? e.company_name,
      bizNo: digits(str(mcp?.contractorRegNumber) ?? str(flat?.entity_biz_no)) || null,
      ceoName: str(mcp?.contractorName),
      businessType: str(mcp?.contractorBusinessTypes),
      businessItem: str(mcp?.contractorBusinessItems),
    },
    items,
    itemSummary: str(mcp?.itemSummary) ?? str(mcp?.repItems) ?? i.description,
    supply: num(i.amount),
    vat: num(i.vat),
    total: num(i.total),
    note: str(mcp?.note) ?? str(mcp?.memo),
    status: i.status,
  };
}

// --- 열람 초대 (관리자) ---------------------------------------------------------------------

export interface InvoiceCheckViewer {
  userId: string;
  name: string;
  email: string;
  isActive: boolean;
  companies: { id: string; slug: string; name: string }[];
}

/** 초대할 수 있는 법인(ERP 대조가 되는 활성 법인). */
export async function getInviteCompanies() {
  const rows = await db.select({ id: companies.id, slug: companies.slug, name: companies.name })
    .from(companies)
    .where(and(eq(companies.isActive, true), inArray(companies.slug, Object.keys(COMPANY_ENTITY))))
    .orderBy(companies.sortOrder, companies.name);
  return rows;
}

export async function listInvoiceCheckViewers(): Promise<InvoiceCheckViewer[]> {
  const rows = await db.execute<{ user_id: string; name: string; email: string; is_active: boolean; company_id: string; slug: string; company_name: string }>(sql`
    SELECT v.user_id, u.name, u.email, u.is_active, c.id AS company_id, c.slug, c.name AS company_name
      FROM expenseone.invoice_check_viewers v
      JOIN expenseone.users u ON u.id = v.user_id
      JOIN expenseone.companies c ON c.id = v.company_id
     ORDER BY u.name, c.sort_order, c.name`);
  const out = new Map<string, InvoiceCheckViewer>();
  for (const r of rows) {
    const v = out.get(r.user_id) ?? { userId: r.user_id, name: r.name, email: r.email, isActive: r.is_active, companies: [] };
    v.companies.push({ id: r.company_id, slug: r.slug, name: r.company_name });
    out.set(r.user_id, v);
  }
  return [...out.values()];
}

/** 초대할 사람 찾기: 활성 사용자 중 관리자가 아닌 사람(관리자는 이미 다 본다). */
export async function searchInviteUsers(q: string) {
  const term = q.trim();
  if (term.length < 1) return [];
  const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const rows = await db.execute<{ id: string; name: string; email: string; department: string | null }>(sql`
    SELECT u.id, u.name, u.email, u.department
      FROM expenseone.users u
     WHERE u.is_active = true AND u.role <> 'ADMIN'
       AND (u.name ILIKE ${like} OR u.email ILIKE ${like})
     ORDER BY u.name
     LIMIT 20`);
  return [...rows];
}

/** 이 사람이 볼 법인을 통째로 바꾼다. 빈 배열 = 초대 취소. */
export async function setInvoiceCheckViewer(userId: string, companyIds: string[], grantedById: string) {
  const ids = [...new Set(companyIds)];
  await db.transaction(async (tx) => {
    const target = await tx.execute<{ role: string; is_active: boolean }>(sql`
      SELECT role, is_active FROM expenseone.users WHERE id = ${userId}::uuid`);
    const u = [...target][0];
    if (!u) throw new AppError("NOT_FOUND", "사용자를 찾을 수 없습니다.");
    if (ids.length > 0) {
      if (!u.is_active) throw new AppError("VALIDATION_ERROR", "비활성 사용자는 초대할 수 없습니다.");
      const valid = await tx.select({ id: companies.id }).from(companies)
        .where(and(inArray(companies.id, ids), eq(companies.isActive, true), inArray(companies.slug, Object.keys(COMPANY_ENTITY))));
      if (valid.length !== ids.length) throw new AppError("VALIDATION_ERROR", "볼 법인을 다시 골라 주세요.");
    }
    const granted = await tx.select({ id: invoiceCheckViewers.companyId }).from(invoiceCheckViewers)
      .where(eq(invoiceCheckViewers.userId, userId));
    const next = new Set(ids);
    const revoked = granted.map((g) => g.id).filter((id) => !next.has(id));
    if (revoked.length > 0) {
      await tx.delete(invoiceCheckViewers)
        .where(and(eq(invoiceCheckViewers.userId, userId), inArray(invoiceCheckViewers.companyId, revoked)));
    }
    if (ids.length > 0) {
      await tx.insert(invoiceCheckViewers)
        .values(ids.map((companyId) => ({ userId, companyId, grantedById })))
        .onConflictDoNothing();
    }
  });
}

/** 메뉴에 「계산서 대조」를 보일지 — 관리자가 아닌 사람 중 초대받은 사람. */
export async function hasInvoiceCheckInvite(userId: string): Promise<boolean> {
  const rows = await db.execute<{ ok: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM expenseone.invoice_check_viewers v
        JOIN expenseone.companies c ON c.id = v.company_id AND c.is_active = true
       WHERE v.user_id = ${userId}::uuid
         AND c.slug IN (${sql.join(Object.keys(COMPANY_ENTITY).map((s) => sql`${s}`), sql`, `)})
    ) AS ok`);
  return !![...rows][0]?.ok;
}
