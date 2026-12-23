import { index, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { expenseSchema } from "./schema";

export const expenseDelegationActions = expenseSchema.table("expense_delegation_actions", {
  id: uuid("id").primaryKey().defaultRandom(),
  expenseId: uuid("expense_id").notNull(),
  companyId: uuid("company_id").notNull(),
  actorId: uuid("actor_id").notNull(),
  actorName: text("actor_name").notNull(),
  action: text("action").$type<"EDIT" | "RESUBMIT" | "REQUEST_REMAINING">().notNull(),
  previousRejectionReason: text("previous_rejection_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("idx_expense_delegation_actions_expense").on(table.expenseId, table.createdAt)]);
