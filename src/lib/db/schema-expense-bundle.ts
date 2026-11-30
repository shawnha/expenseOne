import { index, pgSchema, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

const schema = pgSchema("expenseone");

/**
 * 비용 묶음(0040). 법카 여러 건을 한 번에 올릴 때 하나로 묶어 목록에서는 한 줄, 슬랙은 한 번.
 * 비용(expenses)은 결제마다 그대로 남는다. 건수·합계는 저장하지 않고 읽을 때 센다.
 * id 는 브라우저가 만든다 — 다시 올려도 같은 묶음에 붙는다.
 */
export const expenseBundles = schema.table(
  "expense_bundles",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id").notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    createdById: uuid("created_by_id").notNull(),
    slackMessageTs: varchar("slack_message_ts", { length: 50 }),
    slackChannelId: varchar("slack_channel_id", { length: 50 }),
    mirrorSlackMessageTs: varchar("mirror_slack_message_ts", { length: 50 }),
    mirrorSlackChannelId: varchar("mirror_slack_channel_id", { length: 50 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_expense_bundles_creator").on(table.createdById, table.createdAt)],
);

/** 묶음에 든 비용. expense_id 는 FK 없음(expenses 에 RI 트리거를 붙이지 않는다) — 읽을 때 JOIN 으로 거른다. */
export const expenseBundleItems = schema.table(
  "expense_bundle_items",
  {
    expenseId: uuid("expense_id").primaryKey(),
    bundleId: uuid("bundle_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_expense_bundle_items_bundle").on(table.bundleId)],
);
