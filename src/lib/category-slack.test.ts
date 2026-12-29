import test from "node:test";
import assert from "node:assert/strict";
import { categoryKey, allowCategorySlack } from "./category-slack";

import { sharedMatches } from "./shared-categories";

test("이사 기본 차단 및 관리자 해제는 모든 입력 경로에 적용", async () => {
  const blocked = async (keys: string[]) => keys.includes("이사");
  for (const name of ["이사", " 이사 ", "이사".normalize("NFD")]) {
    assert.equal(await allowCategorySlack([name], blocked), false);
    assert.equal(await allowCategorySlack([name], async () => false), true);
  }
  assert.equal(await allowCategorySlack(["이사회"], blocked), true);
});

test("공통·법인 이름 중복 제거와 검색", () => {
  assert.deepEqual(sharedMatches(["이사", " 이사 ", "이사회", "식비"], "이사"), ["이사", "이사회"]);
  assert.deepEqual(sharedMatches(["ODD", "기타", "aBC", "ABC"], ""), ["aBC"]);
});

test("직접 입력, 프리셋, 혼합 묶음에 공통 설정 적용", async () => {
  assert.equal(categoryKey("마트/약국"), categoryKey("MART_PHARMACY"));
  const muted = async (keys: string[]) => keys.includes("odd") || keys.includes("이사");
  assert.equal(await allowCategorySlack(["oDd "], muted), false);
  assert.equal(await allowCategorySlack(["식비", "ODD"], muted), false);
  assert.equal(await allowCategorySlack(["식비", "이사"], muted), false);
  assert.equal(await allowCategorySlack(["식비"], muted), true);
  assert.equal(await allowCategorySlack(["식비"], async () => { throw new Error(); }), false);
});
