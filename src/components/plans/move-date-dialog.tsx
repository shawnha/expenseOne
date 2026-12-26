"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { defaultMoveChoice, moveChoiceKey, moveChoiceOptions, type MoveChoice } from "@/lib/plans/move";
import type { DatePrecision } from "@/lib/plans/diff";
import { DateWheel } from "./date-wheel";
import { monthLabel } from "./plan-client";

// ---------------------------------------------------------------------------
// 드래그로 다른 달에 놓았을 때 뜨는 작은 창. 확인(옮기기)을 눌러야 옮긴다.
// 취소·Esc·바깥 누르기는 onOpenChange(false) 로만 나가고 아무것도 바꾸지 않는다.
// ---------------------------------------------------------------------------

export interface MoveDateCard {
  id: string;
  title: string;
  plannedDate: string;
  datePrecision: DatePrecision;
}

const MAX_TITLE = 24;
function clip(title: string): string {
  const t = title.trim();
  return t.length > MAX_TITLE ? `${t.slice(0, MAX_TITLE - 1)}…` : t;
}

export function MoveDateDialog({
  open,
  onOpenChange,
  cards,
  targetMonth,
  skipped = 0,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cards: ReadonlyArray<MoveDateCard>;
  /** "YYYY-MM" */
  targetMonth: string;
  /** 창을 띄우기 전에 이미 빠진 카드 수(취소·마감·다른 프로젝트). 안내만 한다. */
  skipped?: number;
  onConfirm: (choice: MoveChoice) => void;
}) {
  const multi = cards.length > 1;
  const options = useMemo(() => moveChoiceOptions(targetMonth, multi), [targetMonth, multi]);
  const [key, setKey] = useState(() => moveChoiceKey(defaultMoveChoice(cards, targetMonth)));
  const picked = options.find((o) => o.key === key) ?? options[0];

  const label = monthLabel(targetMonth).replace(/^\d+년 /, "");
  const title = multi ? `${cards.length}개 계획 → ${label}` : `'${clip(cards[0]?.title ?? "")}' → ${label}`;
  const preview = picked ? (picked.choice.kind === "keep" ? "각자 일자 유지" : `모두 ${picked.label}`) : "";

  const confirm = () => {
    if (picked) onConfirm(picked.choice);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-xs">
        <DialogHeader>
          <DialogTitle className="text-headline">{title}</DialogTitle>
          <DialogDescription>옮길 날짜를 고르세요. 옮기기를 눌러야 바뀝니다.</DialogDescription>
        </DialogHeader>
        <DateWheel
          options={options}
          value={picked?.key ?? ""}
          onChange={setKey}
          onSubmit={confirm}
          ariaLabel={`${label} 날짜 고르기`}
          autoFocus
        />
        {(multi || skipped > 0) && (
          <p className="text-center text-caption1 text-[var(--apple-secondary-label)]" aria-live="polite">
            {multi && preview}
            {multi && skipped > 0 && " · "}
            {skipped > 0 && `${skipped}개는 옮길 수 없어 건너뜁니다`}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button type="button" onClick={confirm}>
            옮기기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
