import { createHash } from "node:crypto";
import { planTransfer, type TransferSource } from "./transfer-file";

type Candidate = TransferSource & {
  id: string;
  companyId: string;
  companyName: string;
  status: string;
  revision: string;
};

export function transferPreview(row: Candidate) {
  const plan = planTransfer([row], "");
  const line = plan.lines[0];
  return {
    id: row.id, companyId: row.companyId, companyName: row.companyName,
    title: row.title, status: row.status, amount: row.amount,
    bank: line?.bankLabel, tail: line?.accountNumber.slice(-4), holder: line?.accountHolder,
    reason: plan.skipped[0]?.reason,
    version: createHash("sha256").update(JSON.stringify([
      row.id, row.companyId, row.revision, row.status, row.title, row.brandName, line,
    ])).digest("hex"),
  };
}

export type TransferPreview = ReturnType<typeof transferPreview>;

// 전체 비용에서는 정산 등록 정보와 무관하게 화면에 표시된 입금요청의 이체 정보를 비교한다.
export function pendingTransferPreview(row: Omit<Candidate, "brandName" | "revision">) {
  return transferPreview({ ...row, brandName: row.title, bizNo: null, revision: "" });
}

export function selectedTransferPlan(rows: Candidate[], selected: { id: string; version: string }[], company: string, prefix: string, pendingOnly = false) {
  const byId = new Map(rows.map(row => [row.id, row]));
  if (!selected.length || selected.length > 300 || new Set(selected.map(s => s.id)).size !== selected.length) return null;
  const picked: Candidate[] = [];
  for (const { id, version } of selected) {
    const row = byId.get(id);
    if (!row || row.companyId !== company) return null;
    if (pendingOnly ? row.status !== "SUBMITTED" : !["APPROVED", "SUBMITTED"].includes(row.status)) return null;
    const preview = pendingOnly ? pendingTransferPreview(row) : transferPreview(row);
    if (preview.version !== version) return null;
    picked.push(row);
  }
  const plan = planTransfer(picked, prefix);
  return plan.skipped.length ? null : plan;
}
