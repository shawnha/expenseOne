import { CATEGORY_OPTIONS } from "./validations/expense-form";

// 직접 입력한 프리셋 이름과 버튼으로 고른 코드도 같은 설정을 따른다.
export function categoryKey(category: string) {
  const value = category.normalize("NFC").trim().toLowerCase();
  return CATEGORY_OPTIONS.find(o =>
    o.value.toLowerCase() === value || o.label.toLowerCase() === value
  )?.value.toLowerCase() ?? value;
}

export function isMovingCategory(category: string) {
  return categoryKey(category) === "이사";
}

export async function allowCategorySlack(categories: string[], hasMute: (keys: string[]) => Promise<boolean>) {
  const keys = [...new Set(categories.map(categoryKey))];
  if (!keys.length || keys.includes("") || categories.some(isMovingCategory)) return false;
  // 설정을 읽지 못하면 채널 공개를 보류한다. 비용 처리와 푸시는 계속 진행한다.
  try {
    return !(await hasMute(keys));
  } catch {
    console.error("[Slack] 카테고리 설정 조회 실패로 게시 보류");
    return false;
  }
}
