"use client";

import React, { useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { Home, Receipt, Plus, Bell, LayoutGrid } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRealtimeNotifications } from "@/hooks/use-realtime-notifications";
import { badgeCount, useNavBadges } from "@/components/layout/use-nav-badges";
import { isMenuPath } from "@/components/layout/tab-menu-items";

// 메뉴 시트는 열 때만 불러온다 — 탭 바는 모든 화면에 실린다.
const TabMenuSheet = dynamic(() => import("@/components/layout/tab-menu-sheet"), { ssr: false });

interface BottomTabBarProps {
  userId: string;
  isAdmin: boolean;
  unreadCount: number;
  /** 계산서 대조에 초대받은 사람(관리자 아님) — 메뉴에 「계산서 대조」를 더한다. */
  invoiceCheck?: boolean;
}

interface TabItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
  /** 알림 탭만 true — 누르면 실시간 알림 증가분을 비운다. 다른 탭의 숫자(메뉴 숫자)는 건드리지 않는다. */
  resetsNotifications?: boolean;
}

/** 앞 4칸은 링크. 5번째 「메뉴」 칸은 링크가 아니라 시트를 여는 버튼이라 따로 그린다. */
function getTabItems(badge: number): TabItem[] {
  return [
    { label: "홈", href: "/", icon: Home },
    { label: "비용", href: "/expenses", icon: Receipt },
    { label: "제출", href: "/expenses/new", icon: Plus },
    { label: "알림", href: "/notifications", icon: Bell, badge, resetsNotifications: true },
  ];
}

function isActivePath(pathname: string, href: string, allHrefs: string[]): boolean {
  if (href === "/") return pathname === "/";
  if (href === "/admin") return pathname === "/admin";
  if (pathname === href) return true;
  if (pathname.startsWith(href + "/")) {
    const hasMoreSpecific = allHrefs.some(
      (other) => other !== href && other.startsWith(href + "/") && (pathname === other || pathname.startsWith(other + "/"))
    );
    return !hasMoreSpecific;
  }
  return false;
}

// ---------------------------------------------------------------------------
// BottomTabBar — iOS 26 Liquid Glass with Lens Effect
// ---------------------------------------------------------------------------

export function BottomTabBar({ userId, isAdmin, unreadCount, invoiceCheck = false }: BottomTabBarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { realtimeUnreadDelta, resetDelta, readAllTriggered } = useRealtimeNotifications(userId);
  const totalUnread = readAllTriggered ? realtimeUnreadDelta : unreadCount + realtimeUnreadDelta;
  const [menuOpen, setMenuOpen] = useState(false);
  // 한 번 열린 뒤에는 마운트를 유지해 닫힘 애니메이션이 끊기지 않게 한다.
  const [menuMounted, setMenuMounted] = useState(false);

  const navBadges = useNavBadges();
  const menuBadge =
    (badgeCount(navBadges.plans) ?? 0) +
    (isAdmin ? (badgeCount(navBadges.pending) ?? 0) + (badgeCount(navBadges.taxInvoices) ?? 0) : 0);
  const tabs = getTabItems(totalUnread);
  const allHrefs = tabs.map((t) => t.href);
  const isSubmitTab = (href: string) => href === "/expenses/new";
  // 지금 경로가 메뉴 안 항목이면 「메뉴」 칸이 활성, 다른 칸은 꺼진다(예: /expenses/recurring 에서 「비용」이 같이 켜지지 않게).
  const menuActive = isMenuPath(pathname, isAdmin, { invoiceCheck });

  return (
    <>
      {menuMounted && (
        <TabMenuSheet
          open={menuOpen}
          onOpenChange={setMenuOpen}
          isAdmin={isAdmin}
          invoiceCheck={invoiceCheck}
          pathname={pathname}
          badges={navBadges}
          onNavigate={(href) => router.push(href)}
        />
      )}

      <div
        className={cn(
          "fixed bottom-0 left-0 right-0 z-50 lg:hidden",
          "flex justify-center",
          "pb-[max(8px,env(safe-area-inset-bottom,8px))]",
          "px-4",
          "select-none [-webkit-touch-callout:none]",
          "pointer-events-none"
        )}
      >
        <nav
          className={cn(
            "glass-tab-bar",
            "flex items-center justify-around",
            "w-full max-w-[420px]",
            "h-[64px] px-1",
            "pointer-events-auto"
          )}
        >
          {tabs.map((tab) => {
            const active = !menuActive && isActivePath(pathname, tab.href, allHrefs);
            const Icon = tab.icon;
            const isSubmit = isSubmitTab(tab.href);

            if (isSubmit) {
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  data-menu-tour="submit"
                  className={cn(
                    "relative flex flex-col items-center justify-center min-w-[56px] py-1",
                    "transition-all duration-[400ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
                    "apple-press"
                  )}
                  aria-label={tab.label}
                >
                  <div
                    className={cn(
                      "flex items-center justify-center",
                      "size-[44px] rounded-full",
                      "bg-gradient-to-b from-[#4A9FFF] to-[var(--apple-blue)]",
                      "shadow-[0_4px_16px_rgba(0,122,255,0.35),0_2px_6px_rgba(0,122,255,0.2)]",
                      "transition-all duration-[400ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
                      active && "scale-[1.08] shadow-[0_4px_20px_rgba(0,122,255,0.45),0_2px_8px_rgba(0,122,255,0.3)]"
                    )}
                  >
                    <Plus className="size-[22px] text-white [stroke-width:2.5]" />
                  </div>
                </Link>
              );
            }

            return (
              <Link
                key={tab.href}
                href={tab.href}
                data-menu-tour={tab.href === "/expenses" ? "expenses" : undefined}
                onClick={() => {
                  if (tab.resetsNotifications && tab.badge) resetDelta();
                }}
                className={cn(
                  "relative flex flex-col items-center justify-center gap-[2px] min-w-[56px] py-1 overflow-hidden",
                  "transition-all duration-[400ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
                  "apple-press"
                )}
                aria-label={tab.label}
              >
                {/* Glass Lens — magnifier pill behind active tab */}
                {active && (
                  <div className="glass-lens absolute inset-x-1 inset-y-0" />
                )}

                <div className="relative z-[1]">
                  <Icon
                    className={cn(
                      "transition-all duration-[400ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
                      active
                        ? "size-[24px] text-[var(--apple-blue)]"
                        : "size-[22px] text-[var(--apple-secondary-label)]",
                      "[stroke-width:1.8]"
                    )}
                  />
                  {tab.badge != null && tab.badge > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 flex items-center justify-center min-w-[16px] h-[16px] rounded-full bg-[var(--apple-red)] text-white text-[11px] font-bold px-1 shadow-[0_2px_8px_rgba(255,59,48,0.35)]">
                      {tab.badge > 99 ? "99+" : tab.badge}
                    </span>
                  )}
                </div>
                <span
                  className={cn(
                    "relative z-[1] text-[10px] font-medium transition-all duration-[400ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
                    active
                      ? "text-[var(--apple-label)]"
                      : "text-[var(--apple-secondary-label)]"
                  )}
                >
                  {tab.label}
                </span>
              </Link>
            );
          })}
          {/* 5번째 칸: 누르면 메뉴 시트가 열린다(길게 누르기 없음). */}
          <button
            type="button"
            aria-label={menuBadge > 0 ? "메뉴, 새 소식 있음" : "메뉴"}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => {
              setMenuMounted(true);
              setMenuOpen(true);
            }}
            className={cn(
              "relative flex flex-col items-center justify-center gap-[2px] min-w-[56px] py-1 overflow-hidden",
              "transition-all duration-[400ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
              "apple-press"
            )}
          >
            {menuActive && <div className="glass-lens absolute inset-x-1 inset-y-0" />}
            <div className="relative z-[1]">
              <LayoutGrid
                className={cn(
                  "transition-all duration-[400ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
                  menuActive ? "size-[24px] text-[var(--apple-blue)]" : "size-[22px] text-[var(--apple-secondary-label)]",
                  "[stroke-width:1.8]"
                )}
              />
              {menuBadge > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute -top-0.5 -right-1 size-[10px] rounded-full bg-[var(--apple-red)] shadow-[0_2px_8px_rgba(255,59,48,0.35)]"
                />
              )}
            </div>
            <span
              className={cn(
                "relative z-[1] text-[10px] font-medium transition-all duration-[400ms] ease-[cubic-bezier(0.25,1,0.5,1)]",
                menuActive ? "text-[var(--apple-label)]" : "text-[var(--apple-secondary-label)]"
              )}
            >
              메뉴
            </span>
          </button>
        </nav>
      </div>
    </>
  );
}
