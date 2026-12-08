import { db } from "@/lib/db";
import { companies, expenses, purchaseInvoiceLines } from "@/lib/db/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { matchIssuedInvoices, type IssueLine, type SalesInvoice } from "@/lib/purchase-invoice-match";
import { COMPANY_ENTITY } from "@/services/invoice-check.service";

// ---------------------------------------------------------------------------
// 사입 세금계산서: 실제로 발행된 매출 계산서(ERP 수집분, 읽기만)가 확인되면 「발행 완료」를 자동으로 표시한다.
// 매일 9시 미발행 알림 직전에 돈다(purchase-invoice-reminder.service).
// ---------------------------------------------------------------------------

const digits = (s: string | null) => (s ?? "").replace(/\D/g, "");

async function load() {
  const rows = await db
    .select({
      id: purchaseInvoiceLines.id,
      bizNo: purchaseInvoiceLines.pharmacyBizNo,
      supply: purchaseInvoiceLines.supplyAmount,
      vat: purchaseInvoiceLines.vatAmount,
      issuedAt: purchaseInvoiceLines.invoiceIssuedAt,
      // 줄을 고치는 곳은 발행 표시/해제뿐이다(비용 수정은 줄을 새로 만든다).
      // 그래서 미발행인데 고친 흔적이 있으면 사람이 되돌린 것.
      touched: sql<boolean>`${purchaseInvoiceLines.updatedAt} > ${purchaseInvoiceLines.createdAt}`,
      date: expenses.transactionDate,
      slug: companies.slug,
    })
    .from(purchaseInvoiceLines)
    .innerJoin(expenses, eq(expenses.id, purchaseInvoiceLines.expenseId))
    .innerJoin(companies, eq(companies.id, expenses.companyId))
    .where(and(eq(expenses.isPurchase, true), inArray(expenses.status, ["SUBMITTED", "APPROVED"])));

  const lines: IssueLine[] = rows
    .filter((r) => COMPANY_ENTITY[r.slug] && digits(r.bizNo).length === 10)
    .map((r) => ({
      id: r.id, entityCode: COMPANY_ENTITY[r.slug], bizNo: digits(r.bizNo), date: r.date, supply: r.supply, vat: r.vat,
      issued: !!r.issuedAt, reverted: !r.issuedAt && r.touched,
    }));
  if (lines.length === 0) return { lines, invoices: [] as SalesInvoice[] };

  const bizNos = [...new Set(lines.map((l) => l.bizNo))];
  const found = await db.execute<{ id: string; entity_code: string; issue_date: string; counterparty: string | null; biz_no: string; amount: string; total: string }>(sql`
    SELECT i.id::text AS id, i.entity_code, i.issue_date::text AS issue_date, i.counterparty,
           regexp_replace(i.counterparty_biz_no, '\\D', '', 'g') AS biz_no, i.amount::text AS amount, i.total::text AS total
      FROM hanahone_erp.invoices i
     WHERE i.direction = 'sales' AND i.source_kind = 'tax_invoice' AND i.status <> 'cancelled'
       AND regexp_replace(i.counterparty_biz_no, '\\D', '', 'g') IN (${sql.join(bizNos.map((b) => sql`${b}`), sql`, `)})`);
  const invoices: SalesInvoice[] = [...found].map((r) => ({
    id: Number(r.id), entityCode: r.entity_code, issueDate: r.issue_date, counterparty: r.counterparty ?? "",
    bizNo: r.biz_no, supply: Math.round(Number(r.amount)), total: Math.round(Number(r.total)),
  }));
  return { lines, invoices };
}

/** 줄 id → 확인된 계산서(화면 표시용). 못 읽어도 화면은 떠야 한다. */
export async function getIssuedInvoiceEvidence(): Promise<Record<string, { issueDate: string; total: number }>> {
  try {
    const { lines, invoices } = await load();
    return Object.fromEntries([...matchIssuedInvoices(lines, invoices)].map(([id, i]) => [id, { issueDate: i.issueDate, total: i.total }]));
  } catch (err) {
    console.error("[PurchaseInvoiceAuto] 계산서 확인 실패:", err);
    return {};
  }
}

/** 계산서가 확인된 미발행 줄을 발행 완료로 바꾸고 그 수를 돌려준다. */
export async function autoMarkIssuedInvoices(): Promise<number> {
  const { lines, invoices } = await load();
  const open = new Set(lines.filter((l) => !l.issued).map((l) => l.id));
  const ids = [...matchIssuedInvoices(lines, invoices).keys()].filter((id) => open.has(id));
  if (ids.length === 0) return 0;
  const now = new Date();
  const done = await db
    .update(purchaseInvoiceLines)
    .set({ invoiceIssuedAt: now, updatedAt: now })
    // 읽은 뒤 사람이 눌렀다 되돌렸으면 건드리지 않는다
    .where(and(inArray(purchaseInvoiceLines.id, ids), isNull(purchaseInvoiceLines.invoiceIssuedAt), eq(purchaseInvoiceLines.updatedAt, purchaseInvoiceLines.createdAt)))
    .returning({ id: purchaseInvoiceLines.id });
  console.log(`[PurchaseInvoiceAuto] 발행 완료 자동 표시 ${done.length}줄`, done.map((d) => d.id));
  return done.length;
}
