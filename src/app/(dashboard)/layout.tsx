import { redirect, unstable_rethrow } from "next/navigation";
import { getAuthUser, getCachedClient, getCachedCurrentUser } from "@/lib/supabase/cached";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { BottomTabBar } from "@/components/layout/bottom-tab-bar";
import { PullToRefresh } from "@/components/layout/pull-to-refresh";
import { SplashDismiss } from "@/components/layout/splash-dismiss";
import { PushPrompt } from "@/components/layout/push-prompt";
import { WelcomeTourGate } from "@/components/layout/welcome-tour-gate";
import { Toaster } from "@/components/ui/sonner";
import { SwUpdatePrompt } from "@/components/layout/sw-update-prompt";
import { StuckLoaderNotice } from "@/components/layout/stuck-loader-notice";
import { BuildUpdateToast } from "@/components/layout/build-update-toast";
import { CompanySelectModal } from "@/components/layout/company-select-modal";
import { ParallaxOrbs } from "@/components/layout/parallax-orbs";
import { hasInvoiceCheckInvite } from "@/services/invoice-check.service";
import type { User } from "@/types";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // DEV ONLY: Bypass auth for frontend preview
  if (process.env.BYPASS_AUTH === 'true' && process.env.NODE_ENV === 'development') {
    const mockUser: User = {
      id: "dev-user-id",
      email: "dev@company.com",
      name: "개발자",
      role: "ADMIN",
      department: "개발팀",
      profileImageUrl: null,
      cardLastFour: null,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    return (
      <>
        <SplashDismiss />
        <PullToRefresh />
        <PushPrompt />
        <BuildUpdateToast />
        <Toaster position="top-center" richColors />
        <div className="flex h-dvh overflow-hidden">
          <Sidebar user={mockUser} />
          <div className="flex flex-1 flex-col overflow-hidden">
            <Header user={mockUser} unreadCount={3} />
            <main className="relative flex-1 overflow-y-auto overflow-x-hidden p-4 pb-[calc(1rem+66px+env(safe-area-inset-bottom,0px))] lg:p-6 lg:pb-6" style={{ viewTransitionName: "main-content" }}>
              {/* Ambient gradient orbs for glass depth */}
              <ParallaxOrbs />
              <div className="relative z-[1]">
                {children}
              </div>
            </main>
          </div>
        </div>
        <BottomTabBar userId="dev-user-id" isAdmin={mockUser.role === "ADMIN"} unreadCount={3} />
      </>
    );
  }

  let supabase;
  try {
    supabase = await getCachedClient();
  } catch (e) {
    // Next 내부 신호(redirect·notFound·동적 렌더 전환)는 삼키지 않는다.
    // 없으면 프리렌더 중 DYNAMIC_SERVER_USAGE가 여기서 잡혀 "로그인으로 보내기"로
    // 처리된다 — 빌드 로그의 'Failed to create Supabase client' 16줄이 그 흔적이다.
    unstable_rethrow(e);
    console.error("Failed to create Supabase client:", e);
    redirect("/login");
  }

  // Get authenticated user (cached — shared with child pages)
  const authUser = await getAuthUser();

  if (!authUser) {
    redirect("/login");
  }

  // Fetch profile (cached — shared with child pages) and notification count in parallel.
  // Hard 6s timeout guards against pooler stalls; if either query hangs, we
  // render the layout with a degraded fallback rather than blocking the
  // whole tree on a single slow query.
  //
  // 쿼리가 **거부**(풀러 인증 오류 28P01·연결 끊김 등)돼도 같은 폴백을 쓴다.
  // 이 레이아웃의 오류는 같은 폴더 error.tsx가 아니라 루트 error.tsx(사이드바
  // 없는 전체 오류)로 올라간다 — 레이아웃 조회 하나가 전 화면을 죽이지 않게 한다.
  // 단, Next 내부 신호(redirect·notFound·동적 렌더 전환)는 삼키지 않고 다시 던진다.
  const LAYOUT_TIMEOUT_MS = 6000;
  const layoutTimer = <T,>(p: PromiseLike<T>, fb: T, tag: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<T>((resolve) => {
      timer = setTimeout(() => {
        console.error(`[DashboardLayout] ${tag} query timeout, falling back`);
        resolve(fb);
      }, LAYOUT_TIMEOUT_MS);
    });
    const guarded = Promise.resolve(p)
      .catch((e: unknown) => {
        unstable_rethrow(e);
        console.error(`[DashboardLayout] ${tag} query failed, falling back:`, e);
        return fb;
      })
      // 쿼리가 먼저 끝나면 타이머를 지워 뒤늦은 "timeout" 오탐 로그를 막는다.
      .finally(() => clearTimeout(timer));
    return Promise.race([guarded, timeout]);
  };

  const [cachedUser, notifResult, invited] = await Promise.all([
    layoutTimer(getCachedCurrentUser(), null, "profile"),
    layoutTimer(
      supabase
        .from("notifications")
        .select("*", { count: "exact", head: true })
        .eq("recipient_id", authUser.id)
        .eq("is_read", false)
        .then((r) => ({ count: r.count })),
      { count: 0 } as { count: number | null },
      "unread-count",
    ),
    // 계산서 대조 초대 — 관리자는 원래 메뉴에 있어 아래에서 무시한다. 멈추거나 실패하면 메뉴만 빠진다.
    layoutTimer(hasInvoiceCheckInvite(authUser.id), false, "invoice-check-invite"),
  ]);

  const { count: unreadCount } = notifResult;

  const invoiceCheck = cachedUser != null && cachedUser.role !== "ADMIN" && invited;

  // Redirect to onboarding if profile is incomplete
  if (cachedUser && !cachedUser.onboardingCompleted) {
    redirect("/onboarding");
  }

  // Map cached profile to User type, fallback to auth metadata if no profile
  const user: User = cachedUser
    ? {
        id: cachedUser.id,
        email: cachedUser.email,
        name: cachedUser.name,
        role: cachedUser.role,
        department: cachedUser.department,
        profileImageUrl: cachedUser.profileImageUrl,
        cardLastFour: null,
        isActive: cachedUser.isActive,
        createdAt: String(cachedUser.createdAt),
        updatedAt: String(cachedUser.updatedAt),
      }
    : {
        id: authUser.id,
        email: authUser.email ?? "",
        name:
          authUser.user_metadata?.full_name ??
          authUser.email?.split("@")[0] ??
          "사용자",
        role: "MEMBER",
        department: null,
        profileImageUrl: authUser.user_metadata?.avatar_url ?? null,
        cardLastFour: null,
        isActive: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

  // Show company selection modal for existing users without a company
  const showCompanyModal = cachedUser != null && cachedUser.companyId == null;

  return (
    <>
      <SplashDismiss />
      <PullToRefresh />
      <PushPrompt />
      <WelcomeTourGate role={cachedUser?.role ?? "MEMBER"} enabled={cachedUser != null && !showCompanyModal} />
      <SwUpdatePrompt />
      <BuildUpdateToast />
      <StuckLoaderNotice />
      <Toaster position="top-center" richColors />
      {showCompanyModal && <CompanySelectModal />}
      <div className="flex h-dvh overflow-hidden">
        {/* Desktop Sidebar */}
        <Sidebar user={user} invoiceCheck={invoiceCheck} />

        {/* Main area */}
        <div className="flex flex-1 flex-col overflow-hidden">
          <Header user={user} unreadCount={unreadCount ?? 0} />

          <main className="relative flex-1 overflow-y-auto overflow-x-hidden p-4 pb-[calc(1rem+66px+env(safe-area-inset-bottom,0px))] lg:p-6 lg:pb-6" style={{ viewTransitionName: "main-content" }}>
            {/* Ambient gradient orbs for glass depth */}
            <ParallaxOrbs />
            <div className="relative z-[1]">
              {children}
            </div>
          </main>
        </div>
      </div>
      <BottomTabBar
        userId={user.id}
        isAdmin={user.role === "ADMIN"}
        unreadCount={unreadCount ?? 0}
        invoiceCheck={invoiceCheck}
      />
    </>
  );
}
