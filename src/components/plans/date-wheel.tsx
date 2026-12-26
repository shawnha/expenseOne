"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// 세로 날짜 휠(데스크톱). scroll-snap 으로 한 칸씩 멈추고, 가운데 줄이 고른 값이다.
// 마우스 휠·항목 클릭·키보드(↑↓ Home End, Enter = onSubmit) 모두 같은 값(value)을 바꾼다.
// 값은 부모가 쥔다 — 스크롤이 멈추면 가운데 칸을 onChange 로 올리고, 밖에서 값이 바뀌면 그 칸으로 굴린다.
// ---------------------------------------------------------------------------

export interface WheelOption {
  key: string;
  label: string;
}

const ITEM_H = 40;
const VISIBLE = 5;
const PAD = ((VISIBLE - 1) / 2) * ITEM_H;
const SETTLE_MS = 90;

export function DateWheel({
  options,
  value,
  onChange,
  onSubmit,
  ariaLabel,
  autoFocus = false,
}: {
  options: ReadonlyArray<WheelOption>;
  value: string;
  onChange: (key: string) => void;
  /** Enter. */
  onSubmit?: () => void;
  ariaLabel: string;
  autoFocus?: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const baseId = useId();
  const index = Math.max(0, options.findIndex((o) => o.key === value));

  const indexAtScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return 0;
    return Math.min(options.length - 1, Math.max(0, Math.round(el.scrollTop / ITEM_H)));
  }, [options.length]);

  // 처음 자리: 애니메이션 없이 바로.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el) el.scrollTop = index * ITEM_H;
    // 마운트 때 한 번만 — 이후 변화는 아래 효과가 맡는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 밖에서(클릭·키보드) 값이 바뀌면 그 칸으로 굴린다. 스크롤로 고른 값이면 이미 그 자리라 아무 일도 없다.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (indexAtScroll() === index && Math.abs(el.scrollTop - index * ITEM_H) < 1) return;
    if (indexAtScroll() === index && settleTimer.current) return; // 사용자가 굴리는 중
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: index * ITEM_H, behavior: reduce ? "auto" : "smooth" });
  }, [index, indexAtScroll]);

  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    [],
  );

  const onScroll = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      const next = options[indexAtScroll()];
      if (next && next.key !== value) onChange(next.key);
    }, SETTLE_MS);
  }, [options, indexAtScroll, value, onChange]);

  const step = useCallback(
    (to: number) => {
      const next = options[Math.min(options.length - 1, Math.max(0, to))];
      if (next) onChange(next.key);
    },
    [options, onChange],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    switch (e.key) {
      case "ArrowUp":
        e.preventDefault();
        step(index - 1);
        break;
      case "ArrowDown":
        e.preventDefault();
        step(index + 1);
        break;
      case "Home":
        e.preventDefault();
        step(0);
        break;
      case "End":
        e.preventDefault();
        step(options.length - 1);
        break;
      case "Enter":
        if (onSubmit) {
          e.preventDefault();
          onSubmit();
        }
        break;
    }
  };

  return (
    <div className="relative mx-auto w-full max-w-60" style={{ height: ITEM_H * VISIBLE }}>
      {/* 가운데 줄 강조 — 스크롤 상자 뒤에 깔아 마스크(흐림)에 먹히지 않게 한다. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 rounded-xl bg-[var(--apple-tertiary-system-fill)]"
        style={{ height: ITEM_H }}
      />
      <div
        ref={scrollerRef}
        role="listbox"
        aria-label={ariaLabel}
        aria-activedescendant={`${baseId}-${index}`}
        tabIndex={0}
        autoFocus={autoFocus}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        className="relative h-full snap-y snap-mandatory overflow-y-auto overscroll-contain rounded-xl outline-none [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-[var(--apple-blue)] [&::-webkit-scrollbar]:hidden [mask-image:linear-gradient(to_bottom,transparent,black_28%,black_72%,transparent)]"
      >
        <div style={{ paddingTop: PAD, paddingBottom: PAD }}>
          {options.map((o, i) => {
            const selected = i === index;
            return (
              <div
                key={o.key}
                id={`${baseId}-${i}`}
                role="option"
                aria-selected={selected}
                onClick={() => onChange(o.key)}
                className={cn(
                  "flex cursor-pointer snap-center items-center justify-center text-[17px] tabular-nums transition-colors",
                  selected
                    ? "font-semibold text-[var(--apple-label)]"
                    : "text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)]",
                )}
                style={{ height: ITEM_H }}
              >
                {o.label}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
