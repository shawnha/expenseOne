import test from "node:test";
import assert from "node:assert/strict";
import { categoryKey, allowCategorySlack } from "./category-slack";

test("이사는 설정 조회 없이 차단하고 직함이나 다른 카테고리는 유지한다", async () => {
  let reads = 0;
  const none = async () => { reads++; return false; };
  for (const category of ["이사", " 이사 ", "이사".normalize("NFD")]) {
    assert.equal(await allowCategorySlack([category], none), false);
  }
  assert.equal(reads, 0);
  assert.equal(await allowCategorySlack(["이사회"], none), true);
  assert.equal(await allowCategorySlack(["기타"], none), true);
});

test("직접 입력, 프리셋, 혼합 묶음에 공통 설정 적용", async () => {
  assert.equal(categoryKey("마트/약국"), categoryKey("MART_PHARMACY"));
  const muted = async (keys: string[]) => keys.includes("odd");
  assert.equal(await allowCategorySlack(["oDd "], muted), false);
  assert.equal(await allowCategorySlack(["식비", "ODD"], muted), false);
  assert.equal(await allowCategorySlack(["식비", "이사"], muted), false);
  assert.equal(await allowCategorySlack(["식비"], muted), true);
  assert.equal(await allowCategorySlack(["식비"], async () => { throw new Error(); }), false);
});
