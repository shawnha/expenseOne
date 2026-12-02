"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type DragEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarRange, ChevronDown, ChevronLeft, ChevronRight, Users } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { CompanyBadge } from "@/components/companies/company-badge";
import { formatKRW } from "@/lib/utils/expense-utils";
import {
  ALL_MONTHS,
  drawerProjects,
  groupByProject,
  resolveMobileMonth,
  shouldGroupByProject,
  shouldShowSummaryStrip,
  stepMobileMonth,
  type MobileMonthState,
  type ProjectGroup,
} from "@/lib/plans/board";
import { groupByMonth, monthRange, parseMonth, plannedDateLabel, type DatePrecision } from "@/lib/plans/diff";
import { moveDateToMonth, resolveMoveChoice, shiftDateByMonths, type MoveChoice } from "@/lib/plans/move";
import { erpToggleToast } from "@/lib/plans/erp";
import { paidToggleToast, unpaidNote } from "@/lib/plans/paid";
import type { BoardMonth, BoardResult, PlanCard, PlanErpState, PlanPaidState } from "@/services/plan.service";
import { PlanBoardContext, usePlanBoard, type DragState, type PlanBoardActions } from "./board-context";
import { SelectablePlanCard } from "./selectable-card";
import { MoveDateDialog } from "./move-date-dialog";
import { PlanCreateButton, PlanDialog, type PlanEditTarget } from "./plan-dialog";
import { ProjectDialog, ProjectOpenButton } from "./project-dialog";
import { jsonBody, monthLabel, planFetch } from "./plan-client";
import { DESKTOP_POINTER_QUERY, useMediaQuery } from "./use-media-query";

// ---------------------------------------------------------------------------
// 월별 보드 본문 (v1.1: 클라이언트 컴포넌트).
//
// 첫 버전은 서버 컴포넌트였다. 이제 카드를 다른 달로 끌어다 놓고(낙관적 갱신 + 되돌리기),
// 프로젝트 서랍을 접었다 펴고, 카드 메뉴에서 바로 수정·삭제를 열어야 하므로 보드 전체가
// 클라이언트로 내려왔다. 데이터는 여전히 서버가 한 번에 준다(BoardResult) — 여기서는 그 위에
// "아직 서버가 모르는 이동" 만 겹쳐 그린다. 서버가 새로 그려 주면(router.refresh) 겹친 것은 버린다.
//
// 프로젝트가 최상위다: 필터가 '전체'이고 범위 안 프로젝트가 둘 이상이면 프로젝트마다 서랍 하나.
// 데스크톱은 달을 나란히(최대 4열), 모바일은 위에서 아래로 쌓는다.
// ---------------------------------------------------------------------------

interface MonthBoardProps {
  board: BoardResult;
  /** 법인 필터가 걸려 있지 않으면 카드마다 법인을 적는다. */
  showCompany: boolean;
  /** 보드에 걸린 법인. 빈 상태에서 계획을 추가할 때 그대로 이어받는다. */
  companyId?: string;
  /** 보드에 걸린 프로젝트. 있으면 서랍 없이 그 프로젝트만 그린다. */
  projectId?: string;
  /** 지금 달(KST, 서버 계산). 네 달을 나란히 놓으면 어느 칸이 이번 달인지 표시가 없으면 알 수 없다. */
  currentMonth?: string;
}

/**
 * 서버가 준 카드 위에 겹치는 값. 달 이동이 바꾸는 것은 예정일·날짜 단위(초/중순/말)·version 뿐이다.
 * "ERP 반영함"·"지급 완료" 표시는 version 을 올리지 않으므로 따로 겹친다.
 */
interface LocalPatch {
  plannedDate: string;
  datePrecision: DatePrecision;
  version: number;
  erpApplied: boolean;
  paid: boolean;
}

interface DialogState {
  card: PlanCard;
  mode: "edit" | "cancel";
}

type DateValue = { plannedDate: string; datePrecision: DatePrecision };
type MovedCard = { status: "moved"; id: string; title: string; prev: DateValue };
type MoveOutcome =
  | MovedCard
  | { status: "skipped" }
  | { status: "failed"; message: string; conflict: boolean };

/** 드롭 뒤 날짜 휠 창을 기다리는 이동. 확인 전에는 화면·서버 어느 쪽도 바뀌지 않는다. */
interface MoveRequest {
  ids: string[];
  targetMonth: string;
  /** 창을 띄우기 전에 이미 빠진 카드 수(취소·마감·다른 프로젝트). */
  skipped: number;
}

const MAX_TOAST_TITLE = 24;
function clipTitle(title: string): string {
  const t = title.trim();
  return t.length > MAX_TOAST_TITLE ? `${t.slice(0, MAX_TOAST_TITLE - 1)}…` : t;
}

export function MonthBoard({ board, showCompany, companyId, projectId, currentMonth }: MonthBoardProps) {
  const router = useRouter();
  const canDrag = useMediaQuery(DESKTOP_POINTER_QUERY);

  const keys = useMemo(() => monthRange(board.from, board.monthCount).keys, [board.from, board.monthCount]);
  const baseItems = useMemo(() => board.months.flatMap((m) => m.items), [board.months]);

  // 겹친 이동은 **그 보드에 대해서만** 유효하다. 서버가 새 board 를 주면 자연히 빈 것으로 읽힌다.
  const [patches, setPatches] = useState<{ board: BoardResult; map: Record<string, LocalPatch> }>({
    board,
    map: {},
  });
  const patchMap = patches.board === board ? patches.map : undefined;

  const patchedItems = useMemo(
    () =>
      baseItems.map((card) => {
        const p = patchMap?.[card.id];
        if (!p) return card;
        return {
          ...card,
          plannedDate: p.plannedDate,
          datePrecision: p.datePrecision,
          plannedDateLabel: plannedDateLabel(p.plannedDate, p.datePrecision),
          version: p.version,
          erpApplied: p.erpApplied,
          paid: p.paid,
        };
      }),
    [baseItems, patchMap],
  );

  // 지급 완료는 달 안에서 맨 아래로(서버 ORDER BY 와 같은 규칙). 표시를 켠 그 자리에서 바로 내려가야
  // 하므로 서버 응답을 기다리지 않고 여기서 다시 세운다. 같은 무리 안에서는 서버가 준 순서 그대로.
  const items = useMemo(() => {
    if (!patchedItems.some((c) => c.paid)) return patchedItems;
    return patchedItems
      .map((card, index) => ({ card, index }))
      .sort((a, b) => Number(a.card.paid) - Number(b.card.paid) || a.index - b.index)
      .map((x) => x.card);
  }, [patchedItems]);

  // 비동기 흐름(PATCH 응답·토스트의 되돌리기)이 **그때의** 최신 카드·보드를 읽을 수 있게.
  // 되돌리기는 몇 초 뒤에 눌리는데 그 사이 서버가 보드를 새로 줬을 수 있다.
  const itemsRef = useRef(items);
  const boardRef = useRef(board);
  useEffect(() => {
    itemsRef.current = items;
    boardRef.current = board;
  }, [items, board]);

  const applyPatch = useCallback((cardId: string, patch: Partial<LocalPatch>) => {
    setPatches((prev) => {
      const latest = boardRef.current;
      const map = prev.board === latest ? prev.map : {};
      const current = itemsRef.current.find((c) => c.id === cardId);
      if (!current) return prev;
      const merged: LocalPatch = {
        plannedDate: patch.plannedDate ?? map[cardId]?.plannedDate ?? current.plannedDate,
        datePrecision: patch.datePrecision ?? map[cardId]?.datePrecision ?? current.datePrecision,
        version: patch.version ?? map[cardId]?.version ?? current.version,
        erpApplied: patch.erpApplied ?? map[cardId]?.erpApplied ?? current.erpApplied,
        paid: patch.paid ?? map[cardId]?.paid ?? current.paid,
      };
      return { board: latest, map: { ...map, [cardId]: merged } };
    });
  }, []);

  const [dragging, setDragging] = useState<DragState | null>(null);
  const [swipeOpenId, setSwipeOpenId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  /** PATCH 가 나가 있는 카드. 같은 카드를 연달아 옮기면 두 번째는 옛 version 으로 나가 409 가 된다(QA D-04). */
  const inflight = useRef(new Set<string>());

  // --- 달 옮기기: 낙관적 갱신 → PATCH → 실패면 원위치, 성공이면 '되돌리기' 토스트 ---------------

  const patchDate = useCallback(
    (cardId: string, version: number, plannedDate: string, datePrecision?: DatePrecision) =>
      planFetch<{ id: string; version: number }>(`/api/plans/items/${cardId}`, {
        method: "PATCH",
        // precision 이 안 바뀌면 보내지 않는다(서버가 기존 값으로 정규화).
        body: JSON.stringify({ version, plannedDate, ...(datePrecision ? { datePrecision } : {}) }),
      }),
    [],
  );

  /**
   * 한 번의 이동: 낙관적으로 먼저 옮기고(날짜+단위 둘 다) PATCH, 실패면 둘 다 원위치.
   * 성공하면 이동 전 값을 돌려준다. 토스트·refresh 는 부르는 쪽이 한다(여러 장을 묶어 한 번만 띄우려고).
   */
  const performMove = useCallback(
    async (cardId: string, next: DateValue): Promise<MoveOutcome> => {
      const card = itemsRef.current.find((c) => c.id === cardId);
      if (!card || card.status !== "PLANNED") return { status: "skipped" };
      if (inflight.current.has(cardId)) return { status: "skipped" };
      const prev: DateValue = { plannedDate: card.plannedDate, datePrecision: card.datePrecision };
      if (next.plannedDate === prev.plannedDate && next.datePrecision === prev.datePrecision) return { status: "skipped" };

      inflight.current.add(cardId);
      applyPatch(cardId, next);
      try {
        const precisionChanged = next.datePrecision !== prev.datePrecision;
        const res = await patchDate(cardId, card.version, next.plannedDate, precisionChanged ? next.datePrecision : undefined);
        if (!res.ok) {
          applyPatch(cardId, prev);
          // 낙관적 잠금에 걸렸으면 화면의 version 이 옛것이다 — 부르는 쪽이 서버 것으로 다시 그린다.
          return { status: "failed", message: res.message, conflict: res.code === "CONFLICT" };
        }
        applyPatch(cardId, { version: res.data.version });
        return { status: "moved", id: cardId, title: card.title, prev };
      } finally {
        inflight.current.delete(cardId);
      }
    },
    [applyPatch, patchDate],
  );

  /** 성공한 이동 전부를 순서대로 되돌린다. */
  const undoMoves = useCallback(
    async (moved: MovedCard[]) => {
      let done = 0;
      let conflict = false;
      let message: string | null = null;
      for (const m of moved) {
        const r = await performMove(m.id, m.prev);
        if (r.status === "moved") done += 1;
        else if (r.status === "failed") {
          conflict = conflict || r.conflict;
          message = message ?? r.message;
        }
      }
      if (message) toast.error(message);
      if (conflict) router.refresh();
      if (done > 0) toast.success(moved.length === 1 ? `'${clipTitle(moved[0].title)}' 계획을 되돌렸습니다.` : `${done}개 계획을 되돌렸습니다.`);
    },
    [performMove, router],
  );

  /** 이동 결과 토스트 하나(+ 되돌리기 하나). attempted = 실제로 옮기려 한 장수, skipped = 건너뛴 장수. */
  const announceMoves = useCallback(
    (moved: MovedCard[], attempted: number, skipped: number, targetMonth: string) => {
      const note = skipped > 0 ? ` · ${skipped}개는 건너뜀` : "";
      if (moved.length === 0) {
        if (attempted === 0) toast.message(`옮길 계획이 없습니다${note}`);
        return;
      }
      const outside = !keys.includes(targetMonth) ? " (지금 범위 밖)" : "";
      const text =
        moved.length < attempted
          ? `${attempted}개 중 ${moved.length}개 옮김`
          : moved.length === 1
            ? `'${clipTitle(moved[0].title)}' → ${monthLabel(targetMonth)}`
            : `${moved.length}개 계획 → ${monthLabel(targetMonth)}`;
      toast.success(`${text}${outside}${note}`, {
        duration: 6000,
        action: { label: "되돌리기", onClick: () => void undoMoves(moved) },
      });
    },
    [keys, undoMoves],
  );

  /** 메뉴 경로(이전·다음 달 / moveToMonth): 한 장을 바로 옮긴다. precision 은 그대로. */
  const moveTo = useCallback(
    async (cardId: string, nextDate: string) => {
      const card = itemsRef.current.find((c) => c.id === cardId);
      if (!card) return;
      const r = await performMove(cardId, { plannedDate: nextDate, datePrecision: card.datePrecision });
      if (r.status === "failed") {
        toast.error(r.message);
        if (r.conflict) router.refresh();
        return;
      }
      if (r.status === "moved") announceMoves([r], 1, 0, nextDate.slice(0, 7));
    },
    [performMove, announceMoves, router],
  );

  /** 날짜 휠에서 「옮기기」: 고른 값을 카드마다 풀어 순서대로 하나씩 PATCH(동시 X). 토스트는 한 번. */
  const executeMove = useCallback(
    async (ids: string[], targetMonth: string, choice: MoveChoice, prefiltered: number) => {
      let skipped = prefiltered;
      const plan: Array<{ id: string; next: DateValue }> = [];
      for (const id of ids) {
        const card = itemsRef.current.find((c) => c.id === id);
        const next = card && card.status === "PLANNED" ? resolveMoveChoice(card, targetMonth, choice) : null;
        if (!card || !next || (next.plannedDate === card.plannedDate && next.datePrecision === card.datePrecision)) {
          skipped += 1;
          continue;
        }
        plan.push({ id, next });
      }
      const moved: MovedCard[] = [];
      let failed = 0;
      let conflict = false;
      let message: string | null = null;
      for (const step of plan) {
        const r = await performMove(step.id, step.next);
        if (r.status === "moved") moved.push(r);
        else if (r.status === "failed") {
          failed += 1;
          conflict = conflict || r.conflict;
          message = message ?? r.message;
        } else skipped += 1;
      }
      if (message) toast.error(message);
      if (conflict) router.refresh();
      announceMoves(moved, moved.length + failed, skipped, targetMonth);
    },
    [performMove, announceMoves, router],
  );

  const moveToMonth = useCallback(
    (cardId: string, targetMonth: string) => {
      const card = itemsRef.current.find((c) => c.id === cardId);
      if (!card || !parseMonth(targetMonth)) return;
      const next = moveDateToMonth(card.plannedDate, card.datePrecision, targetMonth);
      if (next) void moveTo(cardId, next);
    },
    [moveTo],
  );

  const shiftMonth = useCallback(
    (cardId: string, delta: 1 | -1) => {
      const card = itemsRef.current.find((c) => c.id === cardId);
      if (!card) return;
      const next = shiftDateByMonths(card.plannedDate, card.datePrecision, delta);
      if (next) void moveTo(cardId, next);
    },
    [moveTo],
  );

  // --- ERP 반영 표시(대표): 낙관적 갱신 → POST → 실패면 원래대로 -------------------------------
  // version 을 건드리지 않는 표시라 달 이동과 서로 막지 않는다. 이중 제출은 카드의 useSubmitLock 이 막는다.

  const toggleErpApplied = useCallback(
    async (cardId: string) => {
      const card = itemsRef.current.find((c) => c.id === cardId);
      if (!card || card.status !== "PLANNED") return;
      const prev = card.erpApplied;
      const next = !prev;
      applyPatch(cardId, { erpApplied: next });
      const res = await planFetch<PlanErpState>(`/api/plans/items/${cardId}/erp`, jsonBody({ applied: next }));
      if (!res.ok) {
        applyPatch(cardId, { erpApplied: prev });
        toast.error(res.message);
        return;
      }
      // 서버가 이미 그 상태였으면(다른 대표가 먼저) 응답이 곧 사실이다.
      applyPatch(cardId, { erpApplied: res.data.erpAppliedAt !== null });
      toast.success(erpToggleToast(next));
    },
    [applyPatch],
  );

  // --- 지급 완료 표시(참여자 누구나): ERP 표시와 같은 낙관적 흐름 ------------------------------

  const togglePaid = useCallback(
    async (cardId: string) => {
      const card = itemsRef.current.find((c) => c.id === cardId);
      if (!card || card.status !== "PLANNED") return;
      const prev = card.paid;
      const next = !prev;
      applyPatch(cardId, { paid: next });
      const res = await planFetch<PlanPaidState>(`/api/plans/items/${cardId}/paid`, jsonBody({ paid: next }));
      if (!res.ok) {
        applyPatch(cardId, { paid: prev });
        toast.error(res.message);
        return;
      }
      // 서버가 이미 그 상태였으면(다른 참여자가 먼저) 응답이 곧 사실이다.
      applyPatch(cardId, { paid: res.data.paidAt !== null });
      toast.success(paidToggleToast(next));
    },
    [applyPatch],
  );

  // --- 여러 장 선택 · 드래그 시작 · 드롭 → 날짜 휠 창 -----------------------------------------
  // 상태는 전부 이 보드에 산다: selected(고른 카드 id), dragging(끄는 중인 묶음), moveRequest(창을 기다리는 이동).
  const [selectedRaw, setSelectedRaw] = useState<ReadonlySet<string>>(() => new Set());
  const [moveRequest, setMoveRequest] = useState<MoveRequest | null>(null);

  // 서버가 새로 그려 사라졌거나 더는 옮길 수 없게 된(취소·마감) 카드는 선택에서 빠진 것으로 본다.
  const selectedIds = useMemo<ReadonlySet<string>>(() => {
    if (selectedRaw.size === 0) return selectedRaw;
    return new Set(items.filter((c) => selectedRaw.has(c.id) && c.status === "PLANNED").map((c) => c.id));
  }, [selectedRaw, items]);

  const toggleSelect = useCallback((cardId: string) => {
    setSelectedRaw((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }, []);
  const clearSelection = useCallback(() => setSelectedRaw(new Set()), []);

  // Esc = 선택 해제. 창(다이얼로그)·메뉴가 열려 있으면 그쪽 Esc 이므로 건드리지 않는다.
  useEffect(() => {
    if (selectedRaw.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      setSelectedRaw(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedRaw.size]);

  // 여러 장을 끌 때 드래그 이미지를 「3개」 pill 로 바꾼다. 카드 쪽 dragstart 뒤에 창(window)에서 받는다.
  useEffect(() => {
    if (selectedIds.size < 2) return;
    const onDragStart = (e: globalThis.DragEvent) => {
      const id = (e.target instanceof Element ? e.target.closest("[data-plan-id]") : null)?.getAttribute("data-plan-id");
      if (!id || !selectedIds.has(id) || !e.dataTransfer) return;
      const pill = document.createElement("div");
      pill.textContent = `${selectedIds.size}개`;
      pill.style.cssText =
        "position:fixed;top:-100px;left:-100px;padding:6px 14px;border-radius:9999px;background:#007AFF;color:#fff;font:600 14px -apple-system,system-ui,sans-serif;";
      document.body.appendChild(pill);
      e.dataTransfer.setDragImage(pill, 20, 16);
      setTimeout(() => pill.remove(), 0);
    };
    window.addEventListener("dragstart", onDragStart);
    return () => window.removeEventListener("dragstart", onDragStart);
  }, [selectedIds]);

  const startDrag = useCallback(
    (cardId: string): number => {
      const card = itemsRef.current.find((c) => c.id === cardId);
      if (!card || card.status !== "PLANNED") return 0;
      const group = selectedIds.has(cardId)
        ? itemsRef.current.filter((c) => selectedIds.has(c.id) && c.status === "PLANNED")
        : [card];
      setDragging({
        ids: group.map((c) => c.id),
        byId: Object.fromEntries(group.map((c) => [c.id, true as const])),
        months: group.map((c) => c.plannedDate.slice(0, 7)),
        projectIds: group.map((c) => c.projectId),
      });
      return group.length;
    },
    [selectedIds],
  );

  const requestMove = useCallback((ids: string[], targetMonth: string, dropProjectId?: string) => {
    if (!parseMonth(targetMonth)) return;
    const eligible = ids.filter((id) => {
      const c = itemsRef.current.find((x) => x.id === id);
      return c && c.status === "PLANNED" && (dropProjectId === undefined || c.projectId === dropProjectId);
    });
    if (eligible.length === 0) {
      toast.message("옮길 수 있는 계획이 없습니다.");
      return;
    }
    setMoveRequest({ ids: eligible, targetMonth, skipped: ids.length - eligible.length });
  }, []);

  const confirmMove = useCallback(
    (choice: MoveChoice) => {
      const req = moveRequest;
      if (!req) return;
      setMoveRequest(null);
      setSelectedRaw(new Set());
      void executeMove(req.ids, req.targetMonth, choice, req.skipped);
    },
    [moveRequest, executeMove],
  );

  const moveDialogCards = useMemo(
    () =>
      moveRequest
        ? moveRequest.ids
            .map((id) => items.find((c) => c.id === id))
            .filter((c): c is PlanCard => c !== undefined && c.status === "PLANNED")
        : [],
    [moveRequest, items],
  );

  const actions = useMemo<PlanBoardActions>(
    () => ({
      canDrag,
      dragging,
      setDragging,
      startDrag,
      requestMove,
      selectedIds,
      hasSelection: selectedIds.size > 0,
      toggleSelect,
      clearSelection,
      moveToMonth,
      shiftMonth,
      openEdit: (card) => setDialog({ card, mode: "edit" }),
      createDepositRequest: (card) => router.push(`/expenses/new/deposit-request?plan=${card.id}`),
      prefetchDepositRequest: (card) => router.prefetch(`/expenses/new/deposit-request?plan=${card.id}`),
      linkCardPayment: (card) => router.push(`/plans/${card.id}?link=card`),
      openDelete: (card) => setDialog({ card, mode: "cancel" }),
      swipeOpenId,
      setSwipeOpenId,
      isExecutive: board.isExecutive,
      toggleErpApplied,
      togglePaid,
    }),
    [canDrag, dragging, startDrag, requestMove, selectedIds, toggleSelect, clearSelection, moveToMonth, shiftMonth, swipeOpenId, board.isExecutive, toggleErpApplied, togglePaid, router],
  );

  // --- 모바일 달 탭: 한 달씩 보기(lib/plans/board.ts) ------------------------------------
  // 데스크톱·태블릿(sm 이상)은 달을 나란히 놓으므로 탭이 없다 — 숨기는 것도 CSS(max-sm:hidden)라 영향이 없다.

  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [monthTab, setMonthTab] = useState<MobileMonthState>({ selected: null, pending: null });
  const [rangePending, startRangeTransition] = useTransition();
  const shownMonth = resolveMobileMonth(keys, monthTab, currentMonth);
  const tabsTopRef = useRef<HTMLDivElement>(null);

  /**
   * 탭을 바꾸면 보드 첫머리로 — 아래쪽에서 바꾸면 짧아진 목록 밑의 빈 곳에 남는다.
   * 스크롤 상자는 창이 아니라 main 이다(레이아웃). 표시(0px)가 main 위로 지나갔을 때만 올린다.
   */
  const revealBoardTop = useCallback(() => {
    const anchor = tabsTopRef.current;
    const scroller = anchor?.closest("main");
    if (anchor && scroller && anchor.getBoundingClientRect().top < scroller.getBoundingClientRect().top) {
      anchor.scrollIntoView({ block: "start" });
    }
  }, []);

  const selectMonth = useCallback(
    (month: string) => {
      setMonthTab({ selected: month, pending: null });
      revealBoardTop();
    },
    [revealBoardTop],
  );

  const stepMonth = useCallback(
    (delta: 1 | -1) => {
      const step = stepMobileMonth(keys, shownMonth, delta);
      if (step.from === null) {
        selectMonth(step.month);
        return;
      }
      // 범위 끝: 주소의 from 을 한 달 밀고(툴바 ‹ › 와 같은 URL), 새 범위가 오면 그 달을 연다.
      // 새 범위가 오기 전까지는 보던 탭(shownMonth)을 그대로 둔다 — 기본값(이번 달)으로 튀지 않게.
      setMonthTab({ selected: step.month === ALL_MONTHS ? ALL_MONTHS : shownMonth, pending: step.month });
      const next = new URLSearchParams(searchParams.toString());
      next.set("from", step.from);
      startRangeTransition(() => router.push(`${pathname}?${next.toString()}`, { scroll: false }));
      revealBoardTop();
    },
    [keys, shownMonth, selectMonth, searchParams, pathname, router, revealBoardTop],
  );

  // --- 묶기 ---------------------------------------------------------------------------

  const shelf = useMemo(() => drawerProjects(board.projects, projectId), [board.projects, projectId]);
  const grouped = shouldGroupByProject(shelf.length);
  const months = useMemo(() => groupByMonth(items, keys), [items, keys]);
  const groups = useMemo(
    () => (grouped ? groupByProject(items, shelf, keys) : []),
    [grouped, items, shelf, keys],
  );

  const hasEditablePlans = items.some((card) => card.canManage && card.status === "PLANNED");

  const editTarget: PlanEditTarget | null = dialog
    ? {
        id: dialog.card.id,
        version: dialog.card.version,
        companyId: dialog.card.companyId,
        companyName: dialog.card.companyName,
        projectId: dialog.card.projectId,
        brandId: dialog.card.brandId,
        brandName: dialog.card.brandName,
        title: dialog.card.title,
        amount: dialog.card.amount,
        plannedDate: dialog.card.plannedDate,
        datePrecision: dialog.card.datePrecision,
        vendorName: dialog.card.vendorName,
        description: dialog.card.description,
        status: dialog.card.status,
      }
    : null;

  if (items.length === 0 && !grouped) {
    return <BoardEmptyState hasProject={board.projects.length > 0} companyId={companyId} />;
  }

  return (
    <PlanBoardContext.Provider value={actions}>
      {/* 달 탭을 바꿀 때 스크롤을 올릴 자리. 높이 0 — 부모 flex 의 gap(모바일 16px)은 -mb-4 로 상쇄한다. */}
      {items.length > 0 && (
        <>
          <div ref={tabsTopRef} aria-hidden="true" className="-mb-4 sm:hidden" />
          <MonthTabs
            months={months}
            shown={shownMonth}
            currentMonth={currentMonth}
            busy={rangePending}
            onSelect={selectMonth}
            onStep={stepMonth}
          />
        </>
      )}
      {grouped ? (
        <div className="flex flex-col gap-4">
          {items.length > 0 && shouldShowSummaryStrip(groups.length) && <SummaryStrip months={months} currentMonth={currentMonth} />}
          {groups.map((group, index) => (
            <ProjectDrawer
              key={group.project.id}
              group={group}
              index={index}
              currentMonth={currentMonth}
              mobileMonth={shownMonth}
            />
          ))}
        </div>
      ) : (
        // grid-cols-1(= minmax(0,1fr)) 이 없으면 모바일의 암묵 열이 가장 긴 한 줄짜리 제목만큼 넓어져
        // 카드가 화면 밖으로 밀린다(9/29 오너 제보, 390px 에서 열 451px).
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {months.map((month, index) => (
            <MonthColumn
              key={month.month}
              month={month}
              index={index}
              currentMonth={currentMonth}
              showCompany={showCompany}
              showProject
              hiddenOnMobile={shownMonth !== ALL_MONTHS && month.month !== shownMonth}
            />
          ))}
        </div>
      )}

      {canDrag && hasEditablePlans && (
        <p className="text-caption2 text-[var(--apple-tertiary-label)]">
          카드를 다른 달 칸으로 끌어다 놓으면 날짜를 고르는 창이 뜹니다. 체크해서 여러 개를 한꺼번에 옮길 수 있어요. 오른쪽 클릭이나 … 버튼으로도 옮길 수 있습니다.
        </p>
      )}

      {canDrag && selectedIds.size > 0 && (
        <div
          role="status"
          className="glass-strong fixed bottom-6 left-1/2 z-40 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-full px-4 py-2 text-footnote text-[var(--apple-label)]"
        >
          <span className="font-semibold tabular-nums">{selectedIds.size}개 선택됨</span>
          <span className="hidden text-[var(--apple-secondary-label)] md:inline">다른 달 칸으로 끌어 옮기세요</span>
          <button
            type="button"
            onClick={clearSelection}
            className="rounded-full px-2.5 py-1 font-medium text-[var(--apple-blue)] transition-colors hover:bg-[var(--apple-tertiary-system-fill)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--apple-blue)]"
          >
            선택 해제
          </button>
        </div>
      )}

      {moveRequest && moveDialogCards.length > 0 && (
        <MoveDateDialog
          key={`${moveRequest.targetMonth}:${moveRequest.ids.join(",")}`}
          open
          onOpenChange={(open) => {
            if (!open) setMoveRequest(null);
          }}
          cards={moveDialogCards}
          targetMonth={moveRequest.targetMonth}
          skipped={moveRequest.skipped}
          onConfirm={confirmMove}
        />
      )}

      {dialog && editTarget && (
        <PlanDialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          plan={editTarget}
          initialMode={dialog.mode}
        />
      )}
    </PlanBoardContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// 달 칸 하나 = 드롭 대상(머리 + 몸통 전체).
// ---------------------------------------------------------------------------

function MonthColumn({
  month,
  index,
  currentMonth,
  showCompany,
  showProject,
  dropProjectId,
  compactWhenEmpty = false,
  hiddenOnMobile = false,
}: {
  month: BoardMonth;
  index: number;
  currentMonth?: string;
  showCompany: boolean;
  showProject: boolean;
  /** 서랍 안에서는 같은 프로젝트의 카드만 받는다. 없으면(서랍 밖) 아무 카드나. */
  dropProjectId?: string;
  /**
   * 모바일(sm 미만)에서 빈 달을 한 줄("10월 · 계획 없음")로 접는다(QA D2-08) — 서랍마다 빈 칸 4개가
   * 세로로 쌓이면 프로젝트 5개에 8화면이 넘는다. 모바일엔 드래그가 없으니 드롭 대상도 필요 없다.
   */
  compactWhenEmpty?: boolean;
  /** 모바일 달 탭에서 다른 달을 고른 상태 — sm 미만에서만 숨긴다. */
  hiddenOnMobile?: boolean;
}) {
  const board = usePlanBoardStrict();
  const dragging = board.dragging;
  // 끄는 것 중 하나라도 다른 달이면(서랍 안에서는 그 프로젝트 카드 중에서) 받는다.
  const accepts =
    dragging !== null &&
    dragging.ids.some(
      (_, i) => dragging.months[i] !== month.month && (dropProjectId === undefined || dragging.projectIds[i] === dropProjectId),
    );

  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const lastDrag = useRef<DragState | null>(null);

  const onDragEnter = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!accepts || !dragging) return;
      e.preventDefault();
      // dragenter/leave 는 자식 요소를 지날 때마다 쌍으로 온다. 깊이를 세되, 새 드래그(새 객체)면 0 부터 —
      // 취소된 드래그는 leave 를 남기지 않을 수 있어서 id 가 같아도 다시 센다.
      if (lastDrag.current !== dragging) {
        lastDrag.current = dragging;
        depth.current = 0;
      }
      depth.current += 1;
      setOver(true);
    },
    [accepts, dragging],
  );

  const onDragOver = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!accepts) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    [accepts],
  );

  const onDragLeave = useCallback(() => {
    if (!accepts) return;
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setOver(false);
  }, [accepts]);

  const onDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      if (!accepts || !dragging) return;
      board.requestMove(dragging.ids, month.month, dropProjectId);
      board.setDragging(null);
    },
    [accepts, dragging, board, month.month, dropProjectId],
  );

  const highlight = accepts && over;
  const compact = compactWhenEmpty && month.items.length === 0;
  const note = unpaidNote(month.unpaidTotal, month.paidCount);

  return (
    <>
      {compact && !hiddenOnMobile && (
        <p className="flex min-h-11 items-center justify-between gap-2 rounded-2xl border border-dashed border-[var(--apple-separator)] px-4 text-footnote text-[var(--apple-secondary-label)] sm:hidden">
          <span className="inline-flex items-center gap-1.5">
            {monthLabel(month.month)}
            {month.month === currentMonth && <span className="glass-badge glass-badge-blue">이번 달</span>}
          </span>
          <span>계획 없음</span>
        </p>
      )}
      <section
        aria-label={monthLabel(month.month)}
        className={cn(
          "flex flex-col gap-2.5 rounded-[22px] transition-[box-shadow,background-color] duration-150 animate-fade-up",
          (compact || hiddenOnMobile) && "max-sm:hidden",
          accepts && "ring-2 ring-[var(--apple-blue)]/25",
          highlight && "bg-[var(--apple-blue)]/8 ring-[var(--apple-blue)]",
        )}
        style={{ animationDelay: `${index * 50}ms` }}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {/* 달 머리 — 합계는 예정 건만 센다(취소·마감 제외) */}
        {/* 네 달이 한 줄에 서므로 머리 높이는 늘 두 줄로 같게 — 내용(이번 달·지급 메모)에 따라 줄이 늘면 칸이 들쭉날쭉하다. */}
        <header className="glass-subtle flex flex-col gap-0.5 px-4 py-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="shrink-0 whitespace-nowrap text-headline text-[var(--apple-label)]">
              {monthLabel(month.month)}
            </h2>
            <p className="min-w-0 truncate text-[15px] font-semibold tabular-nums text-[var(--apple-label)]">
              {formatKRW(month.total)}
            </p>
          </div>
          {/* 4열에서 칸이 좁으면(≈250px) 첫 줄에 월·칩·합계가 다 안 들어간다 — 칩은 둘째 줄 건수 앞에 둔다.
              칩이 글자보다 높으니 줄 높이를 고정해 이번 달 칸만 커지지 않게 한다. */}
          <div className="flex h-[18px] items-center justify-between gap-2 text-caption2 tabular-nums text-[var(--apple-secondary-label)]">
            <span className="flex shrink-0 items-center gap-1.5">
              {month.month === currentMonth && <span className="glass-badge glass-badge-blue">이번 달</span>}
              {month.count}건
            </span>
            {/* 지급 완료가 있을 때만 "아직 나갈 돈" 을 따로 적는다(0025) — 없으면 합계와 같은 말이다. */}
            {note && (
              // 좁으면 "지급 완료 N건" 쪽이 먼저 줄고 미지급 금액은 끝까지 보인다.
              <span className="flex min-w-0 items-center" title={note}>
                <span className="truncate">{note.slice(0, note.lastIndexOf(" · ") + 2)}</span>
                <span className="shrink-0 whitespace-pre">{note.slice(note.lastIndexOf(" · ") + 2)}</span>
              </span>
            )}
          </div>
        </header>

        {month.items.length === 0 ? (
          <p
            className={cn(
              "rounded-2xl border border-dashed border-[var(--apple-separator)] px-4 py-6 text-center text-footnote text-[var(--apple-secondary-label)]",
              highlight && "border-[var(--apple-blue)] text-[var(--apple-blue)]",
            )}
          >
            {accepts ? "여기에 놓으면 이 달로 옮깁니다" : "계획이 없습니다"}
          </p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {month.items.map((card) => (
              <SelectablePlanCard key={card.id} card={card} showCompany={showCompany} showProject={showProject} />
            ))}
            {accepts && (
              <p
                className={cn(
                  "rounded-2xl border border-dashed border-[var(--apple-separator)] px-4 py-3 text-center text-caption1 text-[var(--apple-secondary-label)]",
                  highlight && "border-[var(--apple-blue)] text-[var(--apple-blue)]",
                )}
                aria-hidden="true"
              >
                여기에 놓으면 이 달로 옮깁니다
              </p>
            )}
          </div>
        )}
      </section>
    </>
  );
}

/** 카드와 같은 훅을 쓰되, 달 칸은 보드 밖에 놓일 일이 없으므로 null 을 허용하지 않는다. */
function usePlanBoardStrict(): PlanBoardActions {
  const board = usePlanBoard();
  if (!board) throw new Error("MonthColumn 은 MonthBoard 안에서만 쓴다");
  return board;
}

// ---------------------------------------------------------------------------
// 프로젝트 서랍. 접힘은 localStorage 에 프로젝트 id 로 기억한다(기기·브라우저마다 따로).
// ---------------------------------------------------------------------------

const DRAWER_KEY_PREFIX = "expenseone.plans.drawer.";

function readCollapsed(projectId: string): boolean {
  try {
    return window.localStorage.getItem(DRAWER_KEY_PREFIX + projectId) === "collapsed";
  } catch {
    return false;
  }
}

function writeCollapsed(projectId: string, collapsed: boolean): void {
  try {
    if (collapsed) window.localStorage.setItem(DRAWER_KEY_PREFIX + projectId, "collapsed");
    else window.localStorage.removeItem(DRAWER_KEY_PREFIX + projectId);
  } catch {
    // 사파리 개인 정보 보호 모드 등 — 기억하지 못할 뿐, 접고 펴는 것은 된다.
  }
}

function ProjectDrawer({
  group,
  index,
  currentMonth,
  mobileMonth,
}: {
  group: ProjectGroup<PlanCard>;
  index: number;
  currentMonth?: string;
  /** 모바일 달 탭(ALL_MONTHS 면 네 달 모두). */
  mobileMonth: string;
}) {
  const { project } = group;
  const [collapsed, setCollapsed] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const bodyId = `plan-drawer-${project.id}`;

  // 저장된 접힘은 마운트 뒤에 읽는다 — 렌더 중에 읽으면 서버 HTML 과 어긋난다(하이드레이션 오류).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage 는 클라이언트에서만 읽을 수 있다
    setCollapsed(readCollapsed(project.id));
  }, [project.id]);

  const toggle = useCallback(() => {
    setCollapsed((prev) => {
      writeCollapsed(project.id, !prev);
      return !prev;
    });
  }, [project.id]);

  return (
    <section
      aria-labelledby={`${bodyId}-title`}
      // 글래스 위에 글래스를 겹치지 않는다(DESIGN.md) — 서랍은 테두리만 두고 안의 달 머리·카드가 글래스다.
      className="rounded-[22px] border border-[var(--apple-separator)] p-2 sm:p-3 animate-fade-up"
      style={{ animationDelay: `${index * 50}ms` }}
    >
      <div className="flex items-center justify-between gap-2 px-1 sm:px-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
          <button
            type="button"
            onClick={toggle}
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            className="flex min-h-11 min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl px-1.5 py-1.5 text-left transition-colors hover:bg-[var(--apple-tertiary-system-fill)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--apple-blue)]"
          >
            <ChevronDown
              className={cn(
                "size-5 shrink-0 text-[var(--apple-secondary-label)] transition-transform duration-200",
                collapsed && "-rotate-90",
              )}
              aria-hidden="true"
            />
            <span id={`${bodyId}-title`} className="min-w-0 flex-1 truncate text-headline text-[var(--apple-label)]">
              {project.name}
            </span>
            <CompanyBadge name={project.companyName} slug={project.companySlug} />
          </button>
          <button
            type="button"
            aria-label={`${project.name} 참여자 ${project.memberCount}명 ${project.canManageMembers ? "관리" : "보기"}`}
            aria-haspopup="dialog"
            onClick={() => setMembersOpen(true)}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-[var(--apple-separator)] bg-[var(--apple-tertiary-system-fill)] px-3 text-sm font-semibold text-[var(--apple-label)] transition-colors hover:border-[var(--apple-blue)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--apple-blue)]"
          >
            <Users className="size-4" aria-hidden="true" />
            참여자 {project.memberCount}명
          </button>
        </div>
        <span className="shrink-0 text-right">
          <span className="block text-[15px] font-semibold tabular-nums text-[var(--apple-label)]">
            {formatKRW(group.total)}
          </span>
          <span className="block text-caption2 tabular-nums text-[var(--apple-secondary-label)]">
            {group.count}건
          </span>
        </span>
      </div>
      {membersOpen && <ProjectDialog open projectId={project.id} viewMembers={!project.canManageMembers} onOpenChange={setMembersOpen} />}

      <div id={bodyId} hidden={collapsed} className="mt-2">
        {group.count === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-dashed border-[var(--apple-separator)] px-4 py-3">
            <p className="text-footnote text-[var(--apple-secondary-label)]">이 기간에 계획이 없습니다.</p>
            {project.canManageMembers && (
              <PlanCreateButton
                label="계획 추가"
                variant="outline"
                size="sm"
                defaultCompanyId={project.companyId}
                defaultProjectId={project.id}
              />
            )}
          </div>
        ) : (
          // grid-cols-1 — 위 보드 격자와 같은 이유(모바일에서 긴 제목이 열을 넓히지 않게).
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {group.months.map((month, i) => (
              <MonthColumn
                key={month.month}
                month={month}
                index={i}
                currentMonth={currentMonth}
                // 서랍 머리가 법인·프로젝트를 이미 말한다 — 카드마다 되풀이하지 않는다.
                showCompany={false}
                showProject={false}
                dropProjectId={project.id}
                compactWhenEmpty
                hiddenOnMobile={mobileMonth !== ALL_MONTHS && month.month !== mobileMonth}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 모바일 달 탭 — 스크롤해도 헤더 밑에 붙어 있다. ‹ › 는 한 달씩(범위 끝이면 범위를 민다).
// main 의 위 패딩(16px)만큼 -top-4 로 올려야 헤더에 딱 붙는다(top-0 이면 틈으로 카드가 비친다).
// 바뀐 계획이 있는 달은 탭에 점을 찍는다 — 한 달만 보여도 다른 달의 새 소식을 놓치지 않게.
// ---------------------------------------------------------------------------

function MonthTabs({
  months,
  shown,
  currentMonth,
  busy,
  onSelect,
  onStep,
}: {
  months: BoardMonth[];
  shown: string;
  currentMonth?: string;
  busy: boolean;
  onSelect: (month: string) => void;
  onStep: (delta: 1 | -1) => void;
}) {
  const tabs = [
    { key: ALL_MONTHS, label: "전체", changed: false, current: false },
    ...months.map((m) => ({
      key: m.month,
      label: `${Number(m.month.slice(5))}월`,
      changed: m.items.some((c) => c.change !== null),
      current: m.month === currentMonth,
    })),
  ];
  const stepClass =
    "flex size-11 shrink-0 items-center justify-center rounded-full text-[var(--apple-secondary-label)] transition-colors active:bg-[var(--apple-tertiary-system-fill)] disabled:opacity-40";

  return (
    <nav
      aria-label="달 고르기"
      className={cn(
        "glass-header sticky -top-4 z-20 -mx-4 border-b border-[var(--glass-border)] px-2 py-1.5 sm:hidden",
        busy && "opacity-70",
      )}
    >
      <div className="flex items-center gap-1">
        <button type="button" aria-label="이전 달" className={stepClass} disabled={busy} onClick={() => onStep(-1)}>
          <ChevronLeft className="size-5" aria-hidden="true" />
        </button>
        <div
          role="radiogroup"
          aria-label="보이는 달"
          className="grid min-w-0 flex-1 gap-0.5 rounded-full border border-[var(--glass-border)] bg-[var(--apple-system-grouped-background)] p-1"
          style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
        >
          {tabs.map((t) => {
            const selected = t.key === shown;
            return (
              <button
                key={t.key}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={t.key === ALL_MONTHS ? "네 달 모두" : `${monthLabel(t.key)}${t.current ? " (이번 달)" : ""}${t.changed ? ", 바뀐 계획 있음" : ""}`}
                onClick={() => onSelect(t.key)}
                className={cn(
                  "relative min-h-9 truncate rounded-full px-1 text-[13px] font-medium tabular-nums transition-all duration-200",
                  selected
                    ? "bg-[var(--apple-blue)] text-white shadow-[0_2px_8px_rgba(0,122,255,0.25)]"
                    : t.current
                      ? "text-[var(--apple-blue)]"
                      : "text-[var(--apple-secondary-label)]",
                )}
              >
                {t.label}
                {t.changed && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute right-1.5 top-1.5 size-1.5 rounded-full",
                      selected ? "bg-white" : "bg-[var(--apple-orange)]",
                    )}
                  />
                )}
              </button>
            );
          })}
        </div>
        <button type="button" aria-label="다음 달" className={stepClass} disabled={busy} onClick={() => onStep(1)}>
          <ChevronRight className="size-5" aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// 서랍 모드의 전체 요약 — 필터 전체에 대한 달별 합계. 서랍 머리는 프로젝트 소계뿐이라 이게 없으면
// "이번 달에 다 합쳐서 얼마" 를 볼 자리가 없다.
// ---------------------------------------------------------------------------

function SummaryStrip({ months, currentMonth }: { months: BoardMonth[]; currentMonth?: string }) {
  return (
    <div className="glass-subtle grid grid-cols-2 gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-4" aria-label="달별 합계">
      {months.map((m) => (
        <div key={m.month} className="min-w-0">
          <p className="flex items-center gap-1.5 text-caption1 text-[var(--apple-secondary-label)]">
            <span className="truncate">{monthLabel(m.month)}</span>
            {m.month === currentMonth && <span className="glass-badge glass-badge-blue">이번 달</span>}
          </p>
          <p className="text-[15px] font-semibold tabular-nums text-[var(--apple-label)]">{formatKRW(m.total)}</p>
          <p className="text-caption2 tabular-nums text-[var(--apple-secondary-label)]">{m.count}건</p>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

/**
 * 아무것도 없을 때. 프로젝트가 하나도 없으면 계획부터 권해 봐야 막힌다 —
 * 계획은 반드시 프로젝트에 달리므로 **프로젝트 만들기를 앞세운다**.
 */
function BoardEmptyState({ hasProject, companyId }: { hasProject: boolean; companyId?: string }) {
  return (
    <div className="glass flex flex-col items-center gap-3 px-6 py-14 text-center animate-fade-up">
      <span className="flex size-12 items-center justify-center rounded-full bg-[var(--apple-tertiary-system-fill)]">
        <CalendarRange className="size-6 text-[var(--apple-secondary-label)]" aria-hidden="true" />
      </span>
      <div>
        <p className="text-headline text-[var(--apple-label)]">
          {hasProject ? "이 기간에 등록된 계획이 없습니다" : "아직 참여 중인 프로젝트가 없습니다"}
        </p>
        <p className="mt-1 text-footnote text-[var(--apple-secondary-label)]">
          {hasProject
            ? "달을 옮기거나 새 계획을 추가해보세요."
            : "프로젝트를 먼저 만들면 그 아래에 비용계획을 쌓을 수 있습니다."}
        </p>
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        {hasProject && <PlanCreateButton label="계획 추가" defaultCompanyId={companyId} />}
        <ProjectOpenButton label="프로젝트 만들기" variant={hasProject ? "outline" : "default"} />
      </div>
    </div>
  );
}
