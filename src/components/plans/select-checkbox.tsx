"use client";

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePlanBoard } from "./board-context";

/** 카드 왼쪽 위의 둥근 선택 체크박스(데스크톱). 마우스를 올리면 보이고, 하나라도 선택되면 모든 카드에 계속 보인다. */
export function SelectCheckbox({ cardId, title }: { cardId: string; title: string }) {
  const board = usePlanBoard();
  if (!board) return null;
  const selected = board.selectedIds.has(cardId);
  // 하나라도 선택됐으면 모든 카드에 계속 보인다.
  const alwaysVisible = board.hasSelection;
  const onToggle = () => board.toggleSelect(cardId);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={`${title} 선택`}
      title="선택 (⌘/Ctrl+클릭도 됩니다)"
      onClick={(e) => {
        // 카드는 링크 안에 있다 — 상세로 가지 않게.
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      className={cn(
        "absolute -left-1.5 -top-1.5 z-10 flex size-6 items-center justify-center rounded-full border transition-opacity focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--apple-blue)]",
        selected
          ? "border-[var(--apple-blue)] bg-[var(--apple-blue)] text-white opacity-100"
          : "border-[var(--apple-separator)] bg-[var(--apple-system-background)] text-transparent group-hover/plan:opacity-100",
        !selected && (alwaysVisible ? "opacity-100" : "opacity-0"),
      )}
    >
      <Check className="size-3.5" strokeWidth={3} aria-hidden="true" />
    </button>
  );
}
