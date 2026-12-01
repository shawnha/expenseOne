// ---------------------------------------------------------------------------
// 입금요청 ↔ 매입 세금계산서 대조 (관리자 전용)
//
// 계산서는 ERP(hanahone_erp.invoices)가 클로브로 하루 4번 홈택스에서 모은 것을 **읽기만** 한다.
// 자동 짝은 볼 때마다 다시 맞추고(lib/invoice-check/match.ts), 관리자가 정한 것만 0041 표에 저장한다.
//
// ⚠️ ERP 를 못 읽으면 에러를 그대로 올린다. 빈 목록으로 넘기면 전부 「아직 없음」으로 보여 틀린 결론이 된다.
// ⚠️ 권한: 매입 계산서는 4개 법인 모두 관리자 전원에게 보인다(라우트·페이지에서 ADMIN 확인).
// ---------------------------------------------------------------------------

import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { expenseInvoiceChecks, expenseInvoiceLinks } from "@/lib/db/schema-invoice-check";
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
  slug: string; company_name: string; submitter_name: string | null; settlement_biz_no: string | null;
};

/** 대조 대상: 승인된 원화 입금요청, 원천징수 아님. */
async function loadExpenses(from: string, to: string, companySlug?: string): Promise<ExpenseRow[]> {
  const rows = await db.execute<ExpenseRow>(sql`
    SELECT e.id, e.title, e.amount, e.transaction_date::text AS date, e.account_holder, e.account_number,
           c.slug, c.name AS company_name, u.name AS submitter_name,
           (SELECT b.biz_no FROM expenseone.brand_settlement_subjects b
             WHERE b.source_type = 'REQUEST' AND b.source_id = e.id AND b.biz_no IS NOT NULL LIMIT 1) AS settlement_biz_no
      FROM expenseone.expenses e
      JOIN expenseone.companies c ON c.id = e.company_id
      LEFT JOIN expenseone.users u ON u.id = e.submitted_by_id
     WHERE e.type = 'DEPOSIT_REQUEST' AND e.status = 'APPROVED'
       AND e.currency = 'KRW' AND NOT e.has_freelancer_withholding
       AND e.transaction_date BETWEEN ${from}::date AND ${to}::date
       ${companySlug ? sql`AND c.slug = ${companySlug}` : sql``}`);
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

export async function getInvoiceCheck(params: { month: string; companySlug?: string }): Promise<InvoiceCheckView> {
  const { month, companySlug } = params;
  const r = monthRange(month);
  const slugs = companySlug ? [companySlug] : Object.keys(COMPANY_ENTITY);
  const entityCodes = [...new Set(slugs.map((s) => COMPANY_ENTITY[s]).filter(Boolean))];

  const [expenseRows, invoices, learned, freshness] = await Promise.all([
    loadExpenses(r.wideStart, r.wideEnd, companySlug),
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
