"use client";

import React, { useRef, useCallback, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Home,
  Receipt,
  LayoutDashboard,
  Clock,
  BarChart3,
  Users,
  Building2,
  Bell,
  Settings,
  CreditCard,
  UserCheck,
  ShoppingBag,
  Landmark,
  FileText,
  Repeat,
  ReceiptText,
  FileCheck2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ExpenseOneLogo } from "@/components/layout/expense-one-logo";
import { PlansNavGate, PlansNavIcon } from "@/components/plans/plans-nav-gate";
import { badgeCount, badgeText, useNavBadges, type NavBadges } from "@/components/layout/use-nav-badges";
import type { User } from "@/types";

interface NavItem {
  label: string;
  href: string;
  icon: React.ReactNode;
  /** 비용계획 스위치가 켜진 사람에게만 보이는 항목(PlansNavGate). */
  gated?: boolean;
  /** 아이콘 위 숫자(GET /api/nav/badges). 오너 요청 2026-09-28 — 무엇에 새 소식이 있는지 메뉴에서 바로. */
  badgeKey?: keyof NavBadges;
  /** 숫자의 뜻(툴팁·스크린리더). */
  badgeLabel?: string;
}

const mainNavItems: NavItem[] = [
  { label: "홈", href: "/", icon: <Home className="size-[18px] [stroke-width:1.8]" /> },
  { label: "비용 관리", href: "/expenses", icon: <Receipt className="size-[18px] [stroke-width:1.8]" /> },
  { label: "반복 지급", href: "/expenses/recurring", icon: <Repeat className="size-[18px] [stroke-width:1.8]" /> },
  { label: "세금계산서", href: "/tax-invoices", icon: <ReceiptText className="size-[18px] [stroke-width:1.8]" />, badgeKey: "taxInvoices", badgeLabel: "발행 대기" },
  {
    label: "비용계획",
    href: "/plans",
    icon: <PlansNavIcon className="size-[18px]" />,
    gated: true,
    badgeKey: "plans",
    badgeLabel: "새 소식이 있는 계획",
  },
];

/** 관리자 메뉴 묶음 — 묶음 사이에 짧은 구분선을 그린다. */
const adminNavGroups: NavItem[][] = [
  [
    { label: "대시보드", href: "/admin", icon: <LayoutDashboard className="size-[18px] [stroke-width:1.8]" /> },
    { label: "승인 대기", href: "/admin/pending", icon: <Clock className="size-[18px] [stroke-width:1.8]" />, badgeKey: "pending", badgeLabel: "승인 대기" },
    { label: "전체 비용", href: "/admin/expenses", icon: <Receipt className="size-[18px] [stroke-width:1.8]" /> },
    { label: "리포트", href: "/admin/reports", icon: <BarChart3 className="size-[18px] [stroke-width:1.8]" /> },
  ],
  [
    { label: "사업소득", href: "/admin/freelancers", icon: <UserCheck className="size-[18px] [stroke-width:1.8]" /> },
    { label: "마트/약국", href: "/admin/mart-pharmacy", icon: <ShoppingBag className="size-[18px] [stroke-width:1.8]" /> },
    { label: "사입 계산서", href: "/admin/purchase-invoice", icon: <FileText className="size-[18px] [stroke-width:1.8]" /> },
    { label: "계산서 대조", href: "/invoice-check", icon: <FileCheck2 className="size-[18px] [stroke-width:1.8]" /> },
  ],
  [
    { label: "사용자 관리", href: "/admin/users", icon: <Users className="size-[18px] [stroke-width:1.8]" /> },
    { label: "카테고리 관리", href: "/admin/categories", icon: <ReceiptText className="size-[18px] [stroke-width:1.8]" /> },
    { label: "회사 관리", href: "/admin/companies", icon: <Landmark className="size-[18px] [stroke-width:1.8]" /> },
    { label: "부서 관리", href: "/admin/departments", icon: <Building2 className="size-[18px] [stroke-width:1.8]" /> },
    { label: "고위드 카드", href: "/admin/gowid", icon: <CreditCard className="size-[18px] [stroke-width:1.8]" /> },
  ],
];

const bottomNavItems: NavItem[] = [
  { label: "알림", href: "/notifications", icon: <Bell className="size-[18px] [stroke-width:1.8]" /> },
  { label: "설정", href: "/settings", icon: <Settings className="size-[18px] [stroke-width:1.8]" /> },
];

interface SidebarProps {
  user: User;
  /** 계산서 대조에 초대받은 사람(관리자 아님) — 위쪽 메뉴에 「계산서 대조」를 더한다. */
  invoiceCheck?: boolean;
}

const invoiceCheckNavItem: NavItem = adminNavGroups.flat().find((i) => i.href === "/invoice-check")!;

/* ---- Icon-only NavLink (used in desktop icon rail) ---- */
function RailNavLink({
  item,
  isActive,
  badge = null,
}: {
  item: NavItem;
  isActive: boolean;
  /** 0 이면 null — 숫자를 그리지 않는다. */
  badge?: number | null;
}) {
  const iconRef = useRef<HTMLSpanElement>(null);
  const [tip, setTip] = useState<{ top: number; left: number } | null>(null);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const showTip = useCallback((el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setTip({ top: rect.top + rect.height / 2, left: rect.right + 8 });
  }, []);
  const hideTip = useCallback(() => setTip(null), []);
  // 숫자의 뜻이 메뉴 이름과 같으면(승인 대기) 「승인 대기 22건」으로 — 「승인 대기 · 승인 대기 22」처럼 겹치지 않게.
  const badgeLabel = item.badgeLabel && item.badgeLabel !== item.label ? item.badgeLabel : null;
  const badgeDesc = badge != null ? (badgeLabel ? `${badgeLabel} ${badge}건` : `${badge}건`) : null;
  const tipText = badgeDesc ? (badgeLabel ? `${item.label} · ${badgeDesc}` : `${item.label} ${badgeDesc}`) : item.label;

  const handleClick = useCallback(() => {
    const el = iconRef.current;
    if (el) {
      el.classList.remove("nav-icon-bounce");
      void el.offsetWidth;
      el.classList.add("nav-icon-bounce");
    }
  }, []);

  return (
    <Link
      href={item.href}
      data-menu-tour={item.href === "/expenses" ? "expenses" : undefined}
      prefetch={true}
      onClick={() => {
        // 누르면 숨긴다 — 태블릿 터치는 mouseleave 가 오지 않아 툴팁이 화면을 옮긴 뒤에도 남는다.
        hideTip();
        handleClick();
      }}
      // 마우스일 때만 보인다(터치·펜은 길게 누르기 메뉴와 겹친다).
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") showTip(e.currentTarget);
      }}
      onPointerLeave={hideTip}
      onFocus={(e) => {
        if (e.currentTarget.matches(":focus-visible")) showTip(e.currentTarget);
      }}
      onBlur={hideTip}
      aria-label={badgeDesc ? `${item.label}, ${badgeDesc}` : item.label}
      className={cn(
        "group relative flex size-9 shrink-0 items-center justify-center overflow-visible rounded-xl apple-press",
        "transition-all duration-[350ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
        isActive
          ? "text-[var(--apple-blue)]"
          : "text-[var(--apple-secondary-label)] hover:bg-[rgba(0,0,0,0.04)] dark:hover:bg-[rgba(255,255,255,0.06)] hover:text-[var(--apple-label)]"
      )}
    >
      {/* Glass Lens — magnifier pill behind active icon (matches tab bar) */}
      {isActive && (
        <div className="glass-lens absolute inset-0 rounded-xl" />
      )}
      <span
        ref={iconRef}
        className={cn(
          "relative z-[1] transition-colors duration-[350ms]",
          isActive ? "text-[var(--apple-blue)]" : "text-[var(--apple-secondary-label)]"
        )}
      >
        {item.icon}
      </span>
      {/* 배지는 둥근 링크 밖으로 살짝 걸치되 사이드바 스크롤 영역 안에 둔다. */}
      {badge != null && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-1 -top-1 z-[2] flex h-4 min-w-4 items-center justify-center whitespace-nowrap rounded-full bg-[color-mix(in_srgb,var(--apple-red)_76%,black)] px-1 text-[11px] font-bold leading-none text-white tabular-nums"
        >
          {badgeText(badge)}
        </span>
      )}
      {/* 툴팁은 nav 스크롤 영역을 벗어나므로 body에 그린다. */}
      {mounted &&
        tip &&
        createPortal(
          <span
            style={{ position: "fixed", top: tip.top, left: tip.left, transform: "translateY(-50%)" }}
            className="pointer-events-none px-2 py-1 rounded-lg bg-[var(--apple-label)] text-[var(--apple-system-background)] text-xs font-medium whitespace-nowrap z-[100]"
          >
            {tipText}
          </span>,
          document.body,
        )}
    </Link>
  );
}

/* ---- Desktop icon rail content (56px, icons only with tooltips) ---- */
function RailContent({ user, invoiceCheck = false }: { user: User; invoiceCheck?: boolean }) {
  const pathname = usePathname();
  const isAdmin = user.role === "ADMIN";
  const badges = useNavBadges();
  const badgeFor = (item: NavItem) => (item.badgeKey ? badgeCount(badges[item.badgeKey]) : null);
  function isActive(href: string) {
    if (href === "/") return pathname === "/";
    if (href === "/admin") return pathname === "/admin";
    // 반복 지급(/expenses/recurring)은 따로 메뉴가 있다 — 비용 관리까지 같이 켜지지 않게.
    if (href === "/expenses" && pathname.startsWith("/expenses/recurring")) return false;
    return pathname === href || pathname.startsWith(href + "/");
  }

  return (
    <div className="flex h-full flex-col items-center">
      {/* Logo (icon only) */}
      <div className="flex h-14 items-center justify-center relative z-[2]">
        <Link href="/" aria-label="홈" className="apple-press">
          <ExpenseOneLogo size="sm" showIcon className="[&>span:last-child]:hidden" />
        </Link>
      </div>

      {/* Navigation */}
      <nav className="flex flex-1 flex-col items-center gap-1.5 overflow-y-auto py-2 w-full px-2">
        {mainNavItems.map((item) => {
          const link = <RailNavLink key={item.href} item={item} isActive={isActive(item.href)} badge={badgeFor(item)} />;
          // 게이트는 렌더를 막을 뿐 계획 코드를 끌어오지 않는다 — 사이드바는 모든 화면에 있다.
          return item.gated ? <PlansNavGate key={item.href}>{link}</PlansNavGate> : link;
        })}
        {!isAdmin && invoiceCheck && (
          <RailNavLink item={invoiceCheckNavItem} isActive={isActive(invoiceCheckNavItem.href)} />
        )}

        {isAdmin && (
          <div className="mt-4 flex flex-col items-center gap-1.5 w-full">
            {adminNavGroups.map((group, i) => (
              <React.Fragment key={group[0].href}>
                <div className={cn("w-6 h-px bg-[var(--apple-separator)] opacity-50", i === 0 ? "mb-1" : "my-1")} />
                {group.map((item) => (
                  <RailNavLink key={item.href} item={item} isActive={isActive(item.href)} badge={badgeFor(item)} />
                ))}
              </React.Fragment>
            ))}
          </div>
        )}

        <div className="mt-auto" />

        <div className="mt-4 flex flex-col items-center gap-1.5 w-full">
          {bottomNavItems.map((item) => (
            <RailNavLink key={item.href} item={item} isActive={isActive(item.href)} />
          ))}
        </div>
      </nav>
    </div>
  );
}

export function Sidebar({ user, invoiceCheck }: SidebarProps) {
  return (
    <aside className="hidden h-screen w-14 shrink-0 overflow-visible glass-sidebar lg:block">
      <RailContent user={user} invoiceCheck={invoiceCheck} />
    </aside>
  );
}

