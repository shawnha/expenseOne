// ---------------------------------------------------------------------------
// 「정산서 한 번에 올리기」 순수 로직 — 파일 → 줄 배정, OCR 결과 병합(직원이 고친 칸은 보존),
// 사업자번호 표기. 화면(settlement-batch-form.tsx)은 이 함수들을 부르기만 한다.
// ---------------------------------------------------------------------------

export type DraftField = "brandName" | "bankName" | "accountHolder" | "accountNumber" | "amount" | "bizNo";
export const DRAFT_FIELDS: readonly DraftField[] = ["brandName", "bankName", "accountHolder", "accountNumber", "amount", "bizNo"];

export const normBrand = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

export const bizNoDigits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "").slice(0, 10);

/** 1234567890 → 123-45-67890 (입력 중에도 자리까지만) */
export function formatBizNo(v: string | null | undefined): string {
  const d = bizNoDigits(v);
  if (d.length <= 3) return d;
  if (d.length <= 5) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
}

/** 비어 있으면 통과, 값이 있으면 정확히 10자리 */
export const isValidBizNo = (digits: string) => digits === "" || /^\d{10}$/.test(digits);

export interface ExistingRow { key: string; brandName: string; hasSettlementFile: boolean }
export interface FileAssignment {
  fileIndex: number;
  /** 붙일 기존 줄의 key. null 이면 새 줄 */
  rowKey: string | null;
  brand: string | null;
}

/**
 * 파일마다 어느 줄에 붙일지 정한다.
 * - 파일 이름의 브랜드가 정산서 없는 기존 줄과 같으면 그 줄(한 줄에 한 번만)
 * - 아니면 새 줄. 새 줄은 maxNewRows 까지만, 넘치면 skipped 에 넣는다.
 */
export function assignFilesToRows(
  existing: ExistingRow[],
  files: { name: string }[],
  brandOf: (fileName: string) => string | null,
  maxNewRows: number,
): { assignments: FileAssignment[]; skipped: number[] } {
  const free = new Map<string, string>(); // 정규화한 브랜드 → 줄 key (정산서 없는 줄)
  for (const r of existing) {
    const k = normBrand(r.brandName);
    if (k && !r.hasSettlementFile && !free.has(k)) free.set(k, r.key);
  }
  const assignments: FileAssignment[] = [];
  const skipped: number[] = [];
  let created = 0;
  files.forEach((f, fileIndex) => {
    const brand = brandOf(f.name);
    const k = normBrand(brand);
    const rowKey = k ? free.get(k) ?? null : null;
    if (rowKey) { free.delete(k); assignments.push({ fileIndex, rowKey, brand }); return; }
    if (created >= maxNewRows) { skipped.push(fileIndex); return; }
    created++;
    assignments.push({ fileIndex, rowKey: null, brand });
  });
  return { assignments, skipped };
}

export interface DraftValues {
  brandName: string; bankName: string; accountHolder: string; accountNumber: string; amount: string; bizNo: string;
}

/**
 * OCR 결과를 줄에 합친다. 직원이 만진 칸(touched)과 OCR 가 못 읽은 빈 값은 건드리지 않는다.
 * 예외: 줄에 이미 있던 계좌(「지난 정산 불러오기」 등)가 정산서 끝자리와 다르면 그 계좌는 비운다 —
 * 틀린 계좌로 돈이 나가지 않게. 직원이 직접 친 계좌면 남기고 accountConflict 로 알린다.
 */
export function mergeDraft(
  row: Pick<DraftValues, DraftField>,
  draft: Pick<DraftValues, DraftField> & { accountTail?: string },
  touched: ReadonlySet<DraftField>,
): Partial<Record<DraftField, string>> & { accountConflict?: boolean } {
  const patch: Partial<Record<DraftField, string>> & { accountConflict?: boolean } = {};
  const tail = draft.accountTail ?? "";
  const current = row.accountNumber.replace(/\D/g, "");
  if (tail && current && !current.endsWith(tail) && !draft.accountNumber) {
    if (touched.has("accountNumber")) patch.accountConflict = true;
    else patch.accountNumber = "";
  }
  for (const f of DRAFT_FIELDS) {
    if (touched.has(f)) continue;
    const next = f === "bizNo" ? bizNoDigits(draft.bizNo) : (draft[f] ?? "");
    if (!next) continue;
    if (next !== row[f]) patch[f] = next;
  }
  return patch;
}

/** 지난 정산이 모두 같은 카테고리 하나일 때만 그 값을 돌려준다 */
export function commonCategory(list: { category?: string | null }[]): string | null {
  const cats = new Set(list.map((p) => p.category).filter((c): c is string => !!c));
  return cats.size === 1 ? [...cats][0] : null;
}

export const OCR_FAILED_WARNING = "자동으로 읽지 못했어요. 직접 입력해주세요.";
