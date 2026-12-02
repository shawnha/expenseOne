import { bigint, date, index, pgSchema, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

const schema = pgSchema("expenseone");

/**
 * 입금요청 ↔ 매입 세금계산서 대조에서 관리자가 직접 정한 것(0041). 자동 짝은 저장하지 않는다.
 * decision: LINKED(아래 links 의 계산서가 짝) / NOT_NEEDED(계산서를 안 받는 건).
 * expense_id 는 FK 없음(expenses 에 RI 트리거를 붙이지 않는다) — 읽을 때 JOIN 으로 거른다.
 */
export const expenseInvoiceChecks = schema.table("expense_invoice_checks", {
  expenseId: uuid("expense_id").primaryKey(),
  decision: varchar("decision", { length: 20 }).$type<"LINKED" | "NOT_NEEDED">().notNull(),
  note: varchar("note", { length: 300 }),
  decidedById: uuid("decided_by_id").notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
});

/** LINKED 의 계산서. invoice_id 는 hanahone_erp.invoices.id 참조(FK 없음), 값은 그때 복사해 둔다. */
export const expenseInvoiceLinks = schema.table(
  "expense_invoice_links",
  {
    expenseId: uuid("expense_id").notNull(),
    invoiceId: bigint("invoice_id", { mode: "number" }).notNull(),
    issueDate: date("issue_date").notNull(),
    counterparty: varchar("counterparty", { length: 200 }),
    counterpartyBizNo: varchar("counterparty_biz_no", { length: 20 }),
    documentNo: varchar("document_no", { length: 100 }),
    total: bigint("total", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.expenseId, t.invoiceId] }), index("idx_expense_invoice_links_invoice").on(t.invoiceId)],
);

/** 계산서 대조 열람 초대(0042). 고른 법인만 읽기. users FK 없음. */
export const invoiceCheckViewers = schema.table(
  "invoice_check_viewers",
  {
    userId: uuid("user_id").notNull(),
    companyId: uuid("company_id").notNull(),
    grantedById: uuid("granted_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.companyId] })],
);
