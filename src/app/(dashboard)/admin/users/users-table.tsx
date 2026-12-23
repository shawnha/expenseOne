"use client";

import Link from "next/link";

import { useState, useRef, useCallback, useEffect, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Loader2, Trash2, ChevronDown, Check, UserX, UserCheck, Building2, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SettlementCompaniesForm } from "./[id]/settlement-companies/settlement-companies-form";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { CompanyBadge, companyBadgeStyle } from "@/components/companies/company-badge";
import type { UserRole } from "@/types";

interface CompanyOption {
  id: string;
  name: string;
  slug: string;
}

interface GowidCard {
  id: string;
  cardLastFour: string;
  cardAlias: string | null;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
  createdAt: string;
  cardLastFour: string | null;
  companyId: string | null;
  companyName: string | null;
  companySlug: string | null;
  gowidCards?: GowidCard[];
  settlementCompanyIds?: string[];
}

function CompanyLabel({
  companyId,
  companyName,
  companySlug,
  companies,
  disabled,
  onChange,
  onManageLeader,
}: {
  companyId: string | null;
  companyName: string | null;
  companySlug: string | null;
  companies: CompanyOption[];
  disabled?: boolean;
  onChange?: (companyId: string | null) => void;
  onManageLeader?: () => void;
}) {
  if (!onChange || companies.length === 0) {
    return companyName && companySlug ? (
      <CompanyBadge name={companyName} slug={companySlug} />
    ) : (
      <span className="text-xs text-[var(--apple-tertiary-label)]">미지정</span>
    );
  }

  return (
    <DropdownMenu modal={true}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={<button type="button" />}
        className={cn(
          "inline-flex items-center gap-0.5 cursor-pointer hover:opacity-70 transition-opacity disabled:opacity-40 outline-none",
          companySlug
            ? cn("px-2 py-0.5 rounded-md text-[12px] font-medium whitespace-nowrap", companyBadgeStyle(companySlug))
            : "text-xs text-[var(--apple-orange)] font-medium"
        )}
      >
        {companyName ?? "미지정"}
        <ChevronDown className="size-3 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={4}>
        {companies.map((c) => (
          <DropdownMenuItem
            key={c.id}
            onClick={() => {
              if (c.id !== companyId) onChange(c.id);
            }}
            className="flex items-center justify-between gap-4"
          >
            {c.name}
            {c.id === companyId && <Check className="size-3.5 text-[var(--apple-blue)]" />}
          </DropdownMenuItem>
        ))}
        {onManageLeader && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onManageLeader}>담당 법인 설정</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface UsersTableProps {
  users: UserRow[];
  currentUserId: string;
  companies?: CompanyOption[];
  unmappedCards?: GowidCard[];
}

/* ------------------------------------------------------------------ */
/* Apple HIG typography tokens (used across all cells)                */
/*   - cell text: 13px / leading-normal                               */
/*   - primary: --apple-label                                         */
/*   - secondary: --apple-secondary-label                             */
/*   - badge: glass-badge (11px pill)                                 */
/* ------------------------------------------------------------------ */

const CELL = "text-[13px] leading-normal";
const PRIMARY = `${CELL} font-medium text-[var(--apple-label)]`;
const SECONDARY = `${CELL} text-[var(--apple-secondary-label)]`;

function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}.${m}.${day}`;
}

function EditableCell({
  value,
  placeholder,
  disabled,
  onSave,
  inputProps,
}: {
  value: string;
  placeholder?: string;
  disabled?: boolean;
  onSave: (newValue: string) => void;
  inputProps?: React.InputHTMLAttributes<HTMLInputElement>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset draft on edit-mode entry
      setDraft(value);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [editing, value]);

  function handleSave() {
    const trimmed = draft.trim();
    setEditing(false);
    if (trimmed !== value && trimmed.length > 0) {
      onSave(trimmed);
    }
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") handleSave();
    if (e.key === "Escape") setEditing(false);
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={handleSave}
        onKeyDown={handleKeyDown}
        className="w-full bg-transparent border-b border-[var(--apple-blue)] text-[13px] font-medium text-[var(--apple-label)] outline-none py-0.5 px-0"
        {...inputProps}
      />
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => !disabled && setEditing(true)}
      className="group flex items-center gap-1 text-left disabled:cursor-default"
    >
      <span className={value ? PRIMARY : `${SECONDARY} italic`}>
        {value || placeholder || "-"}
      </span>
      {!disabled && (
        <Pencil className="size-3 text-[var(--apple-tertiary-label)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
      )}
    </button>
  );
}

type AccessRole = UserRole | "LEADER";

const ROLE_OPTIONS: { value: AccessRole; label: string }[] = [
  { value: "MEMBER", label: "크루" },
  { value: "LEADER", label: "리더" },
  { value: "ADMIN", label: "관리자" },
];

function accessRole(user: UserRow): AccessRole {
  if (user.role === "ADMIN") return "ADMIN";
  return user.settlementCompanyIds?.length ? "LEADER" : "MEMBER";
}

function LeaderCompanies({ user, companies, onEdit }: {
  user: UserRow;
  companies: CompanyOption[];
  onEdit: () => void;
}) {
  if (accessRole(user) !== "LEADER") return null;
  const names = companies.filter((company) => user.settlementCompanyIds?.includes(company.id)).map(({ name }) => name);

  return (
    <button type="button" onClick={onEdit} aria-label={`${user.name} 담당 법인 편집`}
      className="inline-flex min-h-8 max-w-56 items-center gap-1 rounded-md text-left text-xs font-medium text-[var(--apple-blue)] hover:underline">
      <span className="break-keep">담당 {names.join(", ")}</span>
      <Pencil className="size-3 shrink-0" aria-hidden="true" />
    </button>
  );
}

function RoleLabel({
  role,
  interactive,
  disabled,
  onChange,
}: {
  role: AccessRole;
  interactive: boolean;
  disabled?: boolean;
  onChange?: (newRole: AccessRole) => void;
}) {
  const current = ROLE_OPTIONS.find((o) => o.value === role) ?? ROLE_OPTIONS[0];
  const badgeClass = role === "ADMIN" ? "glass-badge glass-badge-blue"
    : role === "LEADER" ? "glass-badge glass-badge-green" : "glass-badge glass-badge-gray";

  if (!interactive) {
    return <span className={badgeClass}>{current.label}</span>;
  }

  return (
    <DropdownMenu modal={true}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={<button type="button" />}
        className={`${badgeClass} inline-flex items-center gap-0.5 cursor-pointer hover:opacity-70 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed outline-none min-h-[44px] min-w-[44px] justify-center sm:min-h-0 sm:min-w-0`}
      >
        {current.label}
        <ChevronDown className="size-3 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={4}>
        {ROLE_OPTIONS.map((opt) => (
          <DropdownMenuItem
            key={opt.value}
            onClick={() => {
              if (opt.value !== role) onChange?.(opt.value);
            }}
            className="flex items-center justify-between gap-4 min-h-[44px] sm:min-h-0"
          >
            {opt.label}
            {opt.value === role && <Check className="size-3.5 text-[var(--apple-blue)]" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ------------------------------------------------------------------ */
/* iOS-style long-press context menu for mobile                       */
/* ------------------------------------------------------------------ */

interface ContextMenuState {
  user: UserRow;
  x: number;
  y: number;
}

function useLongPress(
  onLongPress: (e: React.TouchEvent<HTMLDivElement>) => void,
  onPressStart?: () => void,
  onPressEnd?: () => void,
  delay = 500,
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const movedRef = useRef(false);
  const activeRef = useRef(false);

  const start = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      // Prevent text selection on long press
      e.preventDefault();
      movedRef.current = false;
      activeRef.current = true;
      onPressStart?.();
      timerRef.current = setTimeout(() => {
        if (!movedRef.current && activeRef.current) {
          if (navigator.vibrate) navigator.vibrate(10);
          onLongPress(e);
          onPressEnd?.();
        }
      }, delay);
    },
    [onLongPress, onPressStart, onPressEnd, delay],
  );

  const move = useCallback(() => {
    movedRef.current = true;
    onPressEnd?.();
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [onPressEnd]);

  const end = useCallback(() => {
    activeRef.current = false;
    onPressEnd?.();
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [onPressEnd]);

  return { onTouchStart: start, onTouchMove: move, onTouchEnd: end, onTouchCancel: end };
}

function MobileContextMenu({
  menu,
  currentUserId,
  updatingId,
  deletingId,
  companies,
  onCompanyChange,
  onToggleActive,
  onDelete,
  onClose,
}: {
  menu: ContextMenuState;
  currentUserId: string;
  updatingId: string | null;
  deletingId: string | null;
  companies: CompanyOption[];
  onCompanyChange: (userId: string, companyId: string | null) => void;
  onToggleActive: (userId: string, isActive: boolean) => void;
  onDelete: (userId: string) => void;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({
    opacity: 0,
    position: "fixed",
    left: 0,
    top: 0,
  });

  const { user } = menu;
  const isSelf = user.id === currentUserId;
  const isUpdating = updatingId === user.id;
  const isDeleting = deletingId === user.id;

  // Position the menu centered horizontally, near the touch point
  useEffect(() => {
    const el = menuRef.current;
    if (!el) return;

    // Wait a frame for the menu to render its full height
    requestAnimationFrame(() => {
      const menuW = el.offsetWidth;
      const menuH = el.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      // Center horizontally on screen
      let left = (vw - menuW) / 2;

      // Position above the touch point
      let top = menu.y - menuH - 16;

      // If no room above, show below
      if (top < 60) {
        top = menu.y + 16;
      }

      // Clamp to viewport
      if (top + menuH > vh - 80) top = vh - 80 - menuH;
      if (top < 60) top = 60;
      if (left < 12) left = 12;
      if (left + menuW > vw - 12) left = vw - 12 - menuW;

      setMenuStyle({
        position: "fixed",
        left,
        top,
        opacity: 1,
        transform: "scale(1)",
      });
    });
  }, [menu.x, menu.y]);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  // Prevent body scroll while menu is open
  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  const handleAction = (action: () => void) => {
    action();
    onClose();
  };

  if (showDeleteConfirm) {
    return (
      <>
        {/* Backdrop */}
        <div className="fixed inset-0 z-[9998] bg-black/30 backdrop-blur-sm" onClick={() => setShowDeleteConfirm(false)} />
        {/* Confirm dialog */}
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-6">
          <div className="w-full max-w-[300px] rounded-2xl backdrop-blur-xl bg-white/90 dark:bg-black/90 shadow-2xl border border-[var(--glass-border)] overflow-hidden">
            <div className="p-5 text-center">
              <p className="text-subheadline font-semibold text-[var(--apple-label)] mb-1">사용자 삭제</p>
              <p className="text-[13px] text-[var(--apple-secondary-label)] leading-relaxed">
                <strong>{user.name}</strong> ({user.email})을(를) 삭제하시겠습니까?
                모든 경비 내역과 알림이 함께 삭제됩니다.
              </p>
            </div>
            <div className="border-t border-[var(--apple-separator)]">
              <button
                type="button"
                onClick={() => {
                  setShowDeleteConfirm(false);
                  onClose();
                }}
                className="w-full px-4 py-3 text-[15px] text-[var(--apple-blue)] font-normal active:bg-black/5 border-b border-[var(--apple-separator)]"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => {
                  onDelete(user.id);
                  setShowDeleteConfirm(false);
                  onClose();
                }}
                disabled={isDeleting}
                className="w-full px-4 py-3 text-[15px] text-[var(--apple-red)] font-semibold active:bg-black/5 disabled:opacity-50"
              >
                {isDeleting ? "삭제 중..." : "삭제"}
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {/* Backdrop overlay */}
      <div
        className="fixed inset-0 z-[9998] bg-black/10"
        onClick={onClose}
      />
      {/* Context menu */}
      <div
        ref={menuRef}
        style={{
          ...menuStyle,
          transition: "opacity 0.15s ease, transform 0.15s ease",
          transformOrigin: "center top",
        }}
        className="z-[9999] w-[220px] rounded-2xl backdrop-blur-xl bg-white/80 dark:bg-black/80 shadow-2xl border border-[var(--glass-border)] overflow-hidden"
      >
        {/* User info header */}
        <div className="px-4 py-2.5 border-b border-[var(--apple-separator)]">
          <p className="text-[13px] font-semibold text-[var(--apple-label)] truncate">{user.name}</p>
          <p className="text-[12px] text-[var(--apple-secondary-label)] truncate">{user.email}</p>
        </div>

        {!isSelf && (
          <>
            {/* Company change */}
            {companies.length > 0 && (
              <div className="border-b border-[var(--apple-separator)]">
                <div className="px-4 pt-2.5 pb-1">
                  <span className="text-[12px] font-medium text-[var(--apple-tertiary-label)] uppercase tracking-wider">소속 회사</span>
                </div>
                {companies.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={isUpdating}
                    onClick={() => handleAction(() => onCompanyChange(user.id, c.id))}
                    className="w-full px-4 py-2.5 flex items-center gap-3 active:bg-black/5 disabled:opacity-50"
                  >
                    <Building2 className="size-[18px] text-[var(--apple-secondary-label)]" />
                    <span className="text-[14px] text-[var(--apple-label)] flex-1 text-left">{c.name}</span>
                    {user.companyId === c.id && <Check className="size-4 text-[var(--apple-blue)]" />}
                  </button>
                ))}
              </div>
            )}

            {/* Active toggle */}
            <button
              type="button"
              disabled={isUpdating}
              onClick={() =>
                handleAction(() => onToggleActive(user.id, !user.isActive))
              }
              className="w-full px-4 py-3 flex items-center gap-3 active:bg-black/5 disabled:opacity-50 border-b border-[var(--apple-separator)]"
            >
              {user.isActive ? (
                <UserX className="size-[18px] text-[var(--apple-secondary-label)]" />
              ) : (
                <UserCheck className="size-[18px] text-[var(--apple-secondary-label)]" />
              )}
              <span className="text-[14px] text-[var(--apple-label)]">
                {user.isActive ? "비활성화" : "활성화"}
              </span>
            </button>

            {/* Delete (destructive) */}
            <button
              type="button"
              disabled={isDeleting}
              onClick={() => setShowDeleteConfirm(true)}
              className="w-full px-4 py-3 flex items-center gap-3 active:bg-black/5 disabled:opacity-50"
            >
              <Trash2 className="size-[18px] text-[var(--apple-red)]" />
              <span className="text-[14px] text-[var(--apple-red)] font-medium">사용자 삭제</span>
            </button>
          </>
        )}
      </div>
    </>
  );
}

function MobileUserCard({
  user,
  companies,
  currentUserId,
  onRoleChange,
  onEditLeader,
  onLongPress,
}: {
  user: UserRow;
  companies: CompanyOption[];
  currentUserId: string;
  onRoleChange: (role: AccessRole) => void;
  onEditLeader: () => void;
  onLongPress: (user: UserRow, x: number, y: number) => void;
}) {
  const isSelf = user.id === currentUserId;
  const [pressing, setPressing] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const longPressHandlers = useLongPress(
    useCallback(
      () => {
        if (isSelf) return;
        const el = cardRef.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          onLongPress(user, rect.left + rect.width / 2, rect.top);
        }
      },
      [user, onLongPress, isSelf],
    ),
    useCallback(() => !isSelf && setPressing(true), [isSelf]),
    useCallback(() => setPressing(false), []),
    500,
  );

  return (
    <div
      ref={cardRef}
      {...(isSelf ? {} : longPressHandlers)}
      className={`rounded-xl p-4 bg-[var(--apple-system-background)] border border-[var(--glass-border)] shadow-sm space-y-3 select-none transition-all duration-300 ease-out ${
        pressing ? "scale-[0.98] brightness-95" : ""
      } ${!user.isActive ? "opacity-50" : ""}`}
      style={{ WebkitTouchCallout: "none", WebkitUserSelect: "none", touchAction: "pan-y" }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className={PRIMARY}>{user.name}</p>
          <p className={`${SECONDARY} truncate`}>{user.email}</p>
        </div>
        <span className={user.isActive ? "glass-badge glass-badge-green" : "glass-badge glass-badge-red"}>
          {user.isActive ? "활성" : "비활성"}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <RoleLabel role={accessRole(user)} interactive={!isSelf} onChange={onRoleChange} />
        {user.companyName && user.companySlug && (
          <CompanyBadge name={user.companyName} slug={user.companySlug} />
        )}
        {user.cardLastFour && (
          <span className={SECONDARY}>카드 ****-{user.cardLastFour}</span>
        )}
        <span className={SECONDARY}>{formatDate(user.createdAt)}</span>
      </div>

      <LeaderCompanies user={user} companies={companies} onEdit={onEditLeader} />
      {!isSelf && (
        <p className="text-[12px] text-[var(--apple-tertiary-label)] text-center">
          길게 눌러서 관리
        </p>
      )}
    </div>
  );
}

export function UsersTable({ users: initialUsers, currentUserId, companies = [], unmappedCards: initialUnmapped = [] }: UsersTableProps) {
  const [userList, setUserList] = useState(initialUsers);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [unmappedCards, setUnmappedCards] = useState(initialUnmapped);
  const [leaderEditor, setLeaderEditor] = useState<{ user: UserRow; assignLeader: boolean } | null>(null);

  // 카드 번호 직접 입력 대상 사용자 (null이면 닫힘)
  const [addCardFor, setAddCardFor] = useState<{ id: string; name: string } | null>(null);

  // 아직 동기화되지 않은 카드를 관리자가 직접 등록한다.
  // GoWid 키가 없는 법인(파트너스 등)이나 갓 발급된 카드는 동기화로 안 들어온다.
  const handleCreateCard = async (userId: string, cardLastFour: string) => {
    setUpdatingId(userId);
    try {
      const res = await fetch("/api/gowid/card-mappings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardLastFour, userId }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error?.message ?? "카드 추가에 실패했습니다.");
        return false;
      }
      setUserList((prev) =>
        prev.map((u) =>
          u.id === userId
            ? {
                ...u,
                gowidCards: [
                  ...(u.gowidCards ?? []),
                  { id: json.data.id, cardLastFour, cardAlias: null },
                ],
              }
            : u,
        ),
      );
      toast.success(`카드 ${cardLastFour}가 추가되었습니다.`);
      return true;
    } catch {
      toast.error("카드 추가에 실패했습니다.");
      return false;
    } finally {
      setUpdatingId(null);
    }
  };

  // Assign a GoWid card to a user
  const handleAssignCard = async (userId: string, mappingId: string) => {
    setUpdatingId(userId);
    try {
      const res = await fetch("/api/gowid/card-mappings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mappingId, userId }),
      });
      if (res.ok) {
        const card = unmappedCards.find((c) => c.id === mappingId);
        if (card) {
          setUserList((prev) =>
            prev.map((u) =>
              u.id === userId
                ? { ...u, gowidCards: [...(u.gowidCards ?? []), card] }
                : u,
            ),
          );
          setUnmappedCards((prev) => prev.filter((c) => c.id !== mappingId));
        }
        toast.success("카드가 매핑되었습니다.");
      } else {
        toast.error("카드 매핑에 실패했습니다.");
      }
    } catch {
      toast.error("카드 매핑에 실패했습니다.");
    } finally {
      setUpdatingId(null);
    }
  };

  // Unassign a GoWid card from a user
  const handleUnassignCard = async (userId: string, mappingId: string) => {
    setUpdatingId(userId);
    try {
      const res = await fetch("/api/gowid/card-mappings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mappingId, userId: null }),
      });
      if (res.ok) {
        const user = userList.find((u) => u.id === userId);
        const card = user?.gowidCards?.find((c) => c.id === mappingId);
        if (card) {
          setUnmappedCards((prev) => [...prev, card]);
          setUserList((prev) =>
            prev.map((u) =>
              u.id === userId
                ? { ...u, gowidCards: (u.gowidCards ?? []).filter((c) => c.id !== mappingId) }
                : u,
            ),
          );
        }
        toast.success("카드 매핑이 해제되었습니다.");
      }
    } catch {
      toast.error("카드 매핑 해제에 실패했습니다.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleFieldChange = async (userId: string, field: "name" | "cardLastFour", value: string) => {
    setUpdatingId(userId);
    try {
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, [field]: value }),
      });
      if (res.ok) {
        setUserList((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, [field]: value } : u)),
        );
        toast.success(field === "name" ? "이름이 변경되었습니다." : "카드번호가 변경되었습니다.");
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error?.message ?? "변경에 실패했습니다.");
      }
    } catch {
      toast.error("요청 중 오류가 발생했습니다.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleCompanyChange = async (userId: string, companyId: string | null) => {
    setUpdatingId(userId);
    try {
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, companyId }),
      });
      if (res.ok) {
        const company = companies.find((c) => c.id === companyId);
        setUserList((prev) =>
          prev.map((u) =>
            u.id === userId
              ? { ...u, companyId: companyId, companyName: company?.name ?? null, companySlug: company?.slug ?? null }
              : u
          ),
        );
        toast.success("소속 회사가 변경되었습니다.");
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error?.message ?? "회사 변경에 실패했습니다.");
      }
    } catch {
      toast.error("요청 중 오류가 발생했습니다.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleRoleChange = async (user: UserRow, newRole: AccessRole) => {
    if (newRole === "LEADER") {
      setLeaderEditor({ user, assignLeader: true });
      return;
    }

    setUpdatingId(user.id);
    try {
      const res = await fetch(`/api/admin/users/${user.id}/settlement-companies`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessRole: newRole, companyIds: [] }),
      });
      if (res.ok) {
        setUserList((prev) =>
          prev.map((u) => (u.id === user.id ? { ...u, role: newRole, settlementCompanyIds: [] } : u)),
        );
        toast.success("역할이 변경되었습니다.");
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error?.message ?? "역할 변경에 실패했습니다.");
      }
    } catch {
      toast.error("요청 중 오류가 발생했습니다.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleToggleActive = async (userId: string, isActive: boolean) => {
    setUpdatingId(userId);
    try {
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, isActive }),
      });
      if (res.ok) {
        setUserList((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, isActive } : u)),
        );
        toast.success(isActive ? "계정이 활성화되었습니다." : "계정이 비활성화되었습니다.");
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error?.message ?? "상태 변경에 실패했습니다.");
      }
    } catch {
      toast.error("요청 중 오류가 발생했습니다.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDelete = async (userId: string) => {
    setDeletingId(userId);
    try {
      const res = await fetch("/api/admin/users", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      if (res.ok) {
        setUserList((prev) => prev.filter((u) => u.id !== userId));
        toast.success("사용자가 삭제되었습니다.");
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error?.message ?? "사용자 삭제에 실패했습니다.");
      }
    } catch {
      toast.error("요청 중 오류가 발생했습니다.");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="glass p-3 sm:p-4 lg:p-5">
      <div className="flex items-center gap-2 mb-4">
        <h2 className="text-subheadline font-semibold text-[var(--apple-label)]">전체 사용자</h2>
        <span className="glass-badge glass-badge-gray">{userList.length}명</span>
      </div>

      {/* Desktop table */}
      <div className="hidden lg:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={SECONDARY}>이름</TableHead>
              <TableHead className={SECONDARY}>이메일</TableHead>
              <TableHead className={SECONDARY}>회사</TableHead>
              <TableHead className={SECONDARY}>역할</TableHead>
              <TableHead className={SECONDARY}>카드번호</TableHead>
              <TableHead className={SECONDARY}>상태</TableHead>
              <TableHead className={SECONDARY}>가입일</TableHead>
              <TableHead className={`${SECONDARY} text-right`}>관리</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {userList.map((user) => {
              const isSelf = user.id === currentUserId;
              const isUpdating = updatingId === user.id;
              const isDeleting = deletingId === user.id;
              return (
                <TableRow
                  key={user.id}
                  className={`hover:bg-[rgba(0,0,0,0.03)] dark:hover:bg-[rgba(255,255,255,0.05)] ${!user.isActive ? "opacity-50" : ""}`}
                >
                  <TableCell>
                    <EditableCell
                      value={user.name}
                      disabled={isSelf || isUpdating}
                      onSave={(v) => handleFieldChange(user.id, "name", v)}
                    />
                  </TableCell>
                  <TableCell className={SECONDARY}>{user.email}</TableCell>
                  <TableCell>
                    <div className="flex flex-col items-start gap-1">
                      <CompanyLabel
                        companyId={user.companyId}
                        companyName={user.companyName}
                        companySlug={user.companySlug}
                        companies={companies}
                        disabled={isUpdating}
                        onChange={isSelf ? undefined : (cid) => handleCompanyChange(user.id, cid)}
                        onManageLeader={user.role === "ADMIN" ? undefined : () => setLeaderEditor({ user, assignLeader: accessRole(user) !== "LEADER" })}
                      />
                      <LeaderCompanies user={user} companies={companies} onEdit={() => setLeaderEditor({ user, assignLeader: false })} />
                    </div>
                  </TableCell>
                  <TableCell>
                    <RoleLabel
                      role={accessRole(user)}
                      interactive={!isSelf}
                      disabled={isUpdating}
                      onChange={(newRole) => void handleRoleChange(user, newRole)}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      {(user.gowidCards ?? []).map((card) => (
                        <span
                          key={card.id}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[12px] font-mono bg-[rgba(0,122,255,0.1)] text-[#007AFF] dark:bg-[rgba(0,122,255,0.2)]"
                        >
                          {card.cardLastFour}
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => handleUnassignCard(user.id, card.id)}
                              className="ml-0.5 text-[12px] opacity-60 hover:opacity-100"
                              title="매핑 해제"
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                      {(user.gowidCards ?? []).length === 0 && !unmappedCards.length && (
                        <span className="text-[12px] text-[var(--apple-tertiary-label)]">미등록</span>
                      )}
                      {!isSelf && (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={<button type="button" />}
                            disabled={isUpdating}
                            className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[12px] font-medium text-[var(--apple-blue)] bg-[rgba(0,122,255,0.06)] hover:bg-[rgba(0,122,255,0.12)] transition-colors"
                          >
                            + 카드
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start" sideOffset={4}>
                            {unmappedCards.map((card) => (
                              <DropdownMenuItem
                                key={card.id}
                                onClick={() => handleAssignCard(user.id, card.id)}
                              >
                                {card.cardLastFour}
                                {card.cardAlias && (
                                  <span className="ml-1.5 text-[var(--apple-secondary-label)]">
                                    ({card.cardAlias})
                                  </span>
                                )}
                              </DropdownMenuItem>
                            ))}
                            {/* 동기화로 안 들어온 카드(신규 발급, GoWid 키 없는 법인)는
                                여기서 번호를 직접 넣는다. 예전엔 이 경로가 없어서
                                목록에 없는 카드는 아예 등록할 수 없었다. */}
                            <DropdownMenuItem
                              onClick={() => setAddCardFor({ id: user.id, name: user.name })}
                            >
                              <Plus className="size-3.5" />
                              카드번호 직접 입력
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <span className={user.isActive ? "glass-badge glass-badge-green" : "glass-badge glass-badge-red"}>
                      {user.isActive ? "활성" : "비활성"}
                    </span>
                  </TableCell>
                  <TableCell className={SECONDARY}>{formatDate(user.createdAt)}</TableCell>
                  <TableCell className="text-right">
                    {isSelf ? (
                      <span className={SECONDARY}>-</span>
                    ) : (
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant={user.isActive ? "destructive" : "default"}
                          disabled={isUpdating || isDeleting}
                          onClick={() => handleToggleActive(user.id, !user.isActive)}
                          className="rounded-xl text-[12px] h-7"
                        >
                          {isUpdating && <Loader2 className="size-3 animate-spin" />}
                          {user.isActive ? "비활성화" : "활성화"}
                        </Button>
                        <AlertDialog>
                          <AlertDialogTrigger
                            render={
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={isDeleting}
                                className="rounded-xl text-red-500 hover:text-red-600 hover:bg-red-50 h-7 w-7 p-0"
                              />
                            }
                          >
                            {isDeleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>사용자 삭제</AlertDialogTitle>
                              <AlertDialogDescription>
                                <strong>{user.name}</strong> ({user.email}) 사용자를 삭제하시겠습니까?
                                <br />
                                해당 사용자의 모든 경비 내역과 알림이 함께 삭제됩니다. 이 작업은 되돌릴 수 없습니다.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>취소</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() => handleDelete(user.id)}
                                className="bg-red-500 hover:bg-red-600"
                              >
                                삭제
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {/* Mobile cards — long-press for context menu */}
      <div className="space-y-3 lg:hidden">
        {userList.map((user) => (
          <MobileUserCard
            key={user.id}
            user={user}
            companies={companies}
            currentUserId={currentUserId}
            onRoleChange={(role) => void handleRoleChange(user, role)}
            onEditLeader={() => setLeaderEditor({ user, assignLeader: false })}
            onLongPress={(u, x, y) => setContextMenu({ user: u, x, y })}
          />
        ))}
      </div>

      {/* Long-press context menu portal */}
      {contextMenu && (
        <MobileContextMenu
          menu={contextMenu}
          currentUserId={currentUserId}
          updatingId={updatingId}
          deletingId={deletingId}
          companies={companies}
          onCompanyChange={handleCompanyChange}
          onToggleActive={handleToggleActive}
          onDelete={handleDelete}
          onClose={() => setContextMenu(null)}
        />
      )}

      <Dialog open={leaderEditor !== null} onOpenChange={(open) => !open && setLeaderEditor(null)}>
        {leaderEditor && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{leaderEditor.user.name} 담당 법인</DialogTitle>
              <DialogDescription>비용 조회와 입금요청 수정·재제출, 후지급 요청을 대행할 법인을 선택하세요.</DialogDescription>
            </DialogHeader>
            <SettlementCompaniesForm
              userId={leaderEditor.user.id}
              companies={companies}
              selectedIds={leaderEditor.user.settlementCompanyIds ?? []}
              assignLeader={leaderEditor.assignLeader}
              onSaved={(companyIds) => {
                setUserList((prev) => prev.map((user) => user.id === leaderEditor.user.id
                  ? { ...user, role: "MEMBER", settlementCompanyIds: companyIds }
                  : user));
                setLeaderEditor(null);
                toast.success("담당 법인을 저장했습니다.");
              }}
            />
            <Link href="/admin/companies" className="text-sm font-medium text-[var(--apple-blue)]">새 법인 등록</Link>
          </DialogContent>
        )}
      </Dialog>

      {/* 카드번호 직접 입력 — 동기화로 안 들어온 카드용 */}
      <AddCardDialog
        key={addCardFor?.id ?? "none"}
        target={addCardFor}
        busy={updatingId === addCardFor?.id}
        onClose={() => setAddCardFor(null)}
        onSubmit={async (lastFour) => {
          if (!addCardFor) return;
          const ok = await handleCreateCard(addCardFor.id, lastFour);
          if (ok) setAddCardFor(null);
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 카드번호 직접 입력 다이얼로그
// ---------------------------------------------------------------------------

function AddCardDialog({
  target,
  busy,
  onClose,
  onSubmit,
}: {
  target: { id: string; name: string } | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (cardLastFour: string) => void | Promise<void>;
}) {
  // 대상이 바뀌면 부모가 key로 리마운트시키므로 입력값이 자동으로 비워진다.
  const [value, setValue] = useState("");

  const valid = /^\d{4}$/.test(value);

  return (
    <AlertDialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>카드번호 추가</AlertDialogTitle>
          <AlertDialogDescription>
            {target?.name}님에게 매핑할 법인카드 끝 4자리를 입력하세요.
            고위드 동기화로 아직 들어오지 않은 카드도 여기서 등록할 수 있습니다.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <input
          autoFocus
          inputMode="numeric"
          maxLength={4}
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/\D/g, "").slice(0, 4))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && valid && !busy) onSubmit(value);
          }}
          placeholder="1234"
          className="w-full rounded-xl border border-[var(--apple-separator)] bg-[var(--apple-secondary-system-background)] px-3 py-2 text-center text-lg tracking-[0.3em] tabular-nums outline-none focus:border-[var(--apple-blue)]"
        />

        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>취소</AlertDialogCancel>
          <AlertDialogAction
            disabled={!valid || busy}
            onClick={(e) => {
              e.preventDefault();
              onSubmit(value);
            }}
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            추가
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
