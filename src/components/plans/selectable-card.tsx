"use client";

import type { PlanCard } from "@/services/plan.service";
import { usePlanBoard } from "./board-context";
import { PlanCardItem } from "./plan-card";
import { SelectCheckbox } from "./select-checkbox";

/**
 * 카드 한 장 + 데스크톱 선택 장식(왼쪽 위 체크박스, 선택된 카드의 파란 테두리).
 * 카드 본체(plan-card.tsx)와 따로 둔 이유: 본체는 제스처·메뉴가 얽힌 큰 컴포넌트라 여기서 더하지 않는다.
 */
export function SelectablePlanCard(props: { card: PlanCard; showCompany?: boolean; showProject?: boolean }) {
  const board = usePlanBoard();
  const { card } = props;
  const selectable = board !== null && board.canDrag && card.canManage && card.status === "PLANNED";
  const selected = selectable && board.selectedIds.has(card.id);
  return (
    <div className="group/plan relative">
      <PlanCardItem {...props} />
      {selectable && <SelectCheckbox cardId={card.id} title={card.title} />}
      {selected && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 rounded-[20px] ring-2 ring-[var(--apple-blue)]" />
      )}
    </div>
  );
}
