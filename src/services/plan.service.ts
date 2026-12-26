import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { withPlanTx, type PlanTx } from "@/lib/db/plans-client";
import {
  costPlans,
  planBrands,
  planChangeLog,
  planCommentReads,
  planComments,
  planProjectMembers,
  planProjects,
  planSeen,
  planSeenAll,
} from "@/lib/db/schema-plans";
import { users } from "@/lib/db/schema";
import { describeSchedule, type Schedule } from "@/lib/recurring-schedule";
import { dbErrorCode, PlanError, mapDbError } from "@/lib/plans/errors";
import { num, rowsOf } from "@/lib/plans/rows";
import { containsPattern } from "@/lib/plans/search";
import { AUTO_PAID_REASON, AUTO_UNPAID_REASON, lastPaidMarkWasAuto, shouldAutoMarkPaid } from "@/lib/plans/paid";
import {
  SEEN_BASELINE,
  summarizeChanges,
  type ChangeEntry,
  type ChangeKind,
  type ChangeMark,
} from "@/lib/plans/changes";
import {
  rankSuggestions,
  SUGGEST_AMOUNT_MAX_RATIO,
  SUGGEST_AMOUNT_MIN_RATIO,
  SUGGEST_DATE_WINDOW_DAYS,
} from "@/lib/plans/suggest";
import { dispatchPlanPush, type PlanPushEvent, type PlanPushKind } from "@/lib/plans/notify";
import {
  canEditComment,
  canLinkAllCompanyRequests,
  canRemoveMember,
  isPlannableCompany,
  loadAccess,
  projectReadScopeSql,
  projectScopeSql,
  requireExecutive,
  requirePlanAccess,
  requireProjectAccess,
  type PlanAccess,
} from "@/lib/plans/permissions";
import {
  computeLinkDiff,
  currentMonthKST,
  groupByMonth,
  monthRange,
  normalizePlannedDate,
  plannedDateLabel,
  toDatePrecision,
  type DatePrecision,
  type LinkForDiff,
} from "@/lib/plans/diff";
import type {
  BoardQueryInput,
  CancelPlanInput,
  CommentBodyInput,
  CreateBrandInput,
  CreatePlanInput,
  CreateProjectInput,
  MovePlansInput,
  UpdatePlanInput,
} from "@/lib/validations/plan";

// ---------------------------------------------------------------------------
// 비용계획 서비스 (SCHEMA.md 4·5절)
//
// 규칙:
//   - DB 는 plans-client 의 withPlanTx 로만. 조회는 readOnly 트랜잭션, 쓰기는 한 트랜잭션에
//     [권한] → [변경] → [plan_change_log INSERT] (5절 2).
//   - cost_plans UPDATE 는 항상 `version = version + 1 … WHERE version = $expected`, 0행이면 409.
//     예외 하나: "ERP 반영함" 표시(setPlanErpApplied)는 장부 표시라 version 을 건드리지 않는다.
//   - 권한 근거는 대표 행 또는 참여자 행뿐. created_by_id·users.role 은 근거가 아니다(3절).
//   - 응답에 users.name 말고 다른 사람 정보는 넣지 않는다(5절 9).
//   - expenses·users 는 **읽기만** 한다. 이 파일에 UPDATE/DELETE/INSERT 대상이 되는 기존 표는 없다(P7·P18).
//   - 알림 종(notifications)·Slack 은 부르지 않는다. 푸시만 커밋 뒤 dispatchPlanPush 로(notify.ts).
// ---------------------------------------------------------------------------

export interface PlanActorInput {
  id: string;
  role: "MEMBER" | "ADMIN";
  /** 푸시 문구에 쓴다("○○ 님이 …"). 없으면 "동료". requirePlanActor 는 항상 채운다. */
  name?: string;
}

const actorAccess = (actor: PlanActorInput) => ({ userId: actor.id, role: actor.role });

// --- 공통 헬퍼 ------------------------------------------------------------------

type LogEntityType = "project" | "member" | "plan" | "link" | "comment" | "brand";
type LogAction = "CREATE" | "UPDATE" | "DELETE" | "LINK" | "UNLINK" | "ADD" | "REMOVE";

interface LogEntry {
  companyId: string;
  projectId?: string | null;
  planId?: string | null;
  entityType: LogEntityType;
  entityId: string;
  action: LogAction;
  actorId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
}

/**
 * 이력은 추가만 한다(UPDATE·DELETE 없음). companyId 는 항상 계획·사업의 법인이어야 한다 —
 * 다르면 복합 FK 가 거부한다(V-SECURITY-3, T21).
 */
export async function logChange(tx: PlanTx, entry: LogEntry): Promise<void> {
  await tx.insert(planChangeLog).values({
    companyId: entry.companyId,
    projectId: entry.projectId ?? null,
    planId: entry.planId ?? null,
    entityType: entry.entityType,
    entityId: entry.entityId,
    action: entry.action,
    actorId: entry.actorId,
    beforeData: entry.before ?? null,
    afterData: entry.after ?? null,
    reason: entry.reason ?? null,
  });
}

/**
 * unique 위반(23505)만 뜻이 통하는 문장으로 바꾼다. 나머지는 기존 매핑 그대로.
 * 드리즐이 감싼 오류라 최상위 code 가 아니라 cause 체인에서 찾는다(QA D-01).
 */
function asConflict(err: unknown, message: string): unknown {
  if (dbErrorCode(err) === "23505") return new PlanError("CONFLICT", message);
  return mapDbError(err);
}

/**
 * 취소·마감된 계획은 상세가 잠긴다(canEdit=false). 수정·취소는 각자 검사하고, 연결·해제·메모 쓰기는
 * 이 한 줄로 같은 규칙을 탄다(QA D-07). 읽기(상세·메모 목록·읽음 표시)는 막지 않는다.
 */
function requirePlannedForWrite(status: string): void {
  if (status !== "PLANNED") {
    throw new PlanError("CONFLICT", "취소되었거나 마감된 계획은 바꿀 수 없습니다.");
  }
}

export interface CompanyOption {
  id: string;
  name: string;
  slug: string;
}

/** 첫 출시 범위: 활성 + KRW 법인만(Q9). HOI(USD)는 목록에 나오지 않는다. */
async function loadPlannableCompanies(tx: PlanTx): Promise<CompanyOption[]> {
  const rows = rowsOf<{ id: string; name: string; slug: string }>(
    await tx.execute(sql`SELECT c.id, c.name, c.slug
        FROM expenseone.companies c
       WHERE c.is_active = true AND c.currency = 'KRW'
       ORDER BY c.sort_order, c.name`),
  );
  return rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug }));
}

async function assertPlannableCompany(tx: PlanTx, companyId: string): Promise<void> {
  // 범위 판정은 SQL 이 아니라 isPlannableCompany 가 한다 — 규칙이 한 군데(단위 테스트가 덮는 자리)에만 있게.
  const row = rowsOf<{ currency: string; is_active: boolean }>(
    await tx.execute(sql`SELECT c.currency, c.is_active
        FROM expenseone.companies c
       WHERE c.id = ${companyId}::uuid`),
  )[0];
  if (!row || !isPlannableCompany({ currency: row.currency, isActive: row.is_active })) {
    throw new PlanError("VALIDATION_ERROR", "비용계획을 쓸 수 없는 법인입니다.");
  }
}

/** 브랜드는 같은 법인의 활성 브랜드만 고를 수 있다(복합 FK 는 법인만 강제, 활성 여부는 서버가). */
async function assertBrandInCompany(tx: PlanTx, brandId: string, companyId: string): Promise<void> {
  const rows = rowsOf<{ ok: boolean }>(
    await tx.execute(sql`SELECT EXISTS (
        SELECT 1 FROM expenseone.plan_brands b
         WHERE b.id = ${brandId}::uuid AND b.company_id = ${companyId}::uuid AND b.is_active = true) AS ok`),
  );
  if (rows[0]?.ok !== true) {
    throw new PlanError("VALIDATION_ERROR", "그 법인의 분류가 아닙니다.");
  }
}

// --- 직원 목록 -------------------------------------------------------------------

export interface UserOption {
  id: string;
  name: string;
}

/** 참여자 추가 다이얼로그용. **id 와 이름만** 준다(이메일·부서·카드 끝자리 금지, 5절 9). */
export async function listPlanUsers(actor: PlanActorInput): Promise<UserOption[]> {
  return withPlanTx(async (tx) => {
    await loadAccess(tx, actorAccess(actor));
    const rows = rowsOf<{ id: string; name: string }>(
      await tx.execute(sql`SELECT u.id, u.name FROM expenseone.users u
                            WHERE u.is_active = true ORDER BY u.name`),
    );
    return rows.map((r) => ({ id: r.id, name: r.name }));
  }, { readOnly: true });
}

// --- 프로젝트 --------------------------------------------------------------------

export interface ProjectSummary {
  id: string;
  companyId: string;
  companyName: string;
  companySlug: string;
  name: string;
  description: string | null;
  createdAt: string;
  /** 만든 사람(표시·삭제 버튼 노출용). 접근 판정에는 쓰지 않는다. */
  createdById: string | null;
  members: UserOption[];
  canManageMembers: boolean;
}

export interface ProjectListResult {
  projects: ProjectSummary[];
  companies: CompanyOption[];
  isExecutive: boolean;
  /** 화면이 "내가 만든 프로젝트"를 알아보는 데 쓴다(삭제 버튼 노출). */
  viewerId: string;
}

async function loadProjectsInScope(
  tx: PlanTx,
  access: PlanAccess,
  companyId?: string,
  includeReadOnly = false,
): Promise<ProjectSummary[]> {
  const companyFilter = companyId ? sql` AND j.company_id = ${companyId}::uuid` : sql``;
  const editable = projectScopeSql(access, sql`j.id`);
  const visible = includeReadOnly ? projectReadScopeSql(access, sql`j.id`) : editable;
  const rows = rowsOf<{
    id: string;
    company_id: string;
    company_name: string;
    company_slug: string;
    name: string;
    description: string | null;
    created_at: Date;
    created_by_id: string | null;
    can_manage: boolean;
  }>(
    await tx.execute(sql`SELECT j.id, j.company_id, c.name AS company_name, c.slug AS company_slug,
                                j.name, j.description, j.created_at, j.created_by_id,
                                ${includeReadOnly ? editable : sql`TRUE`} AS can_manage
        FROM expenseone.plan_projects j
        JOIN expenseone.companies c ON c.id = j.company_id
       WHERE j.deleted_at IS NULL AND c.is_active = true AND c.currency = 'KRW'
         AND ${visible}${companyFilter}
       ORDER BY c.sort_order, j.name`),
  );
  if (rows.length === 0) return [];

  // 참여자는 드리즐 빌더로 — sql 템플릿에 배열을 넣으면 `($1, $2)`(행 생성자)로 펼쳐져
  // `= ANY(...)` 가 42846 으로 죽는다(운영 DB 에서 확인). inArray 는 `IN ($1, $2)` 를 만든다.
  const ids = rows.map((r) => r.id);
  const memberRows = await tx
    .select({
      projectId: planProjectMembers.projectId,
      userId: planProjectMembers.userId,
      name: users.name,
    })
    .from(planProjectMembers)
    .innerJoin(users, eq(users.id, planProjectMembers.userId))
    .where(inArray(planProjectMembers.projectId, ids))
    .orderBy(users.name);
  const byProject = new Map<string, UserOption[]>();
  for (const m of memberRows) {
    const list = byProject.get(m.projectId) ?? [];
    list.push({ id: m.userId, name: m.name });
    byProject.set(m.projectId, list);
  }

  return rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    companyName: r.company_name,
    companySlug: r.company_slug,
    name: r.name,
    description: r.description,
    createdAt: new Date(r.created_at).toISOString(),
    createdById: r.created_by_id,
    members: byProject.get(r.id) ?? [],
    canManageMembers: r.can_manage,
  }));
}

export async function listProjects(actor: PlanActorInput, companyId?: string, includeReadOnly = false): Promise<ProjectListResult> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const projects = await loadProjectsInScope(tx, access, companyId, includeReadOnly);
    const companies = await loadPlannableCompanies(tx);
    return { projects, companies, isExecutive: access.isExecutive, viewerId: actor.id };
  }, { readOnly: true });
}

/**
 * 사업 만들기: 진입한 누구나, 활성 KRW 법인에. **같은 트랜잭션에서 본인을 참여자로 INSERT** 한다 —
 * 이 행이 유일한 권한 근거라서 빠지면 만든 사람도 자기 사업을 못 본다(SCHEMA.md 3절).
 */
export async function createProject(actor: PlanActorInput, input: CreateProjectInput): Promise<ProjectSummary> {
  const push: { ev: PlanPushEvent | null } = { ev: null };
  const result = await withPlanTx(async (tx) => {
    await assertPlannableCompany(tx, input.companyId);
    let projectId: string;
    try {
      const [created] = await tx
        .insert(planProjects)
        .values({
          companyId: input.companyId,
          name: input.name,
          description: input.description,
          createdById: actor.id,
        })
        .returning({ id: planProjects.id });
      projectId = created.id;
    } catch (err) {
      throw asConflict(err, "같은 이름의 프로젝트가 이미 있습니다.");
    }

    await tx.insert(planProjectMembers).values({
      projectId,
      userId: actor.id,
      addedById: actor.id,
    });
    await logChange(tx, {
      companyId: input.companyId,
      projectId,
      entityType: "project",
      entityId: projectId,
      action: "CREATE",
      actorId: actor.id,
      after: { name: input.name, description: input.description, companyId: input.companyId },
    });
    await logChange(tx, {
      companyId: input.companyId,
      projectId,
      entityType: "member",
      entityId: actor.id,
      action: "ADD",
      actorId: actor.id,
      after: { userId: actor.id, source: "creator" },
    });

    // 만들 때 고른 참여자 — 같은 트랜잭션에서 넣는다. 만든 사람·중복은 걸러내고,
    // 비활성·없는 사용자는 통째로 거부한다(반쯤 만들어진 프로젝트를 남기지 않는다).
    const extraIds = Array.from(new Set(input.memberIds)).filter((id) => id !== actor.id);
    if (extraIds.length > 0) {
      const found = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.isActive, true), inArray(users.id, extraIds)));
      if (found.length !== extraIds.length) {
        throw new PlanError("VALIDATION_ERROR", "참여자 목록에 찾을 수 없는 직원이 있습니다.");
      }
      await tx.insert(planProjectMembers).values(
        extraIds.map((userId) => ({ projectId, userId, addedById: actor.id })),
      );
      for (const userId of extraIds) {
        await logChange(tx, {
          companyId: input.companyId,
          projectId,
          entityType: "member",
          entityId: userId,
          action: "ADD",
          actorId: actor.id,
          after: { userId, source: "create" },
        });
      }
    }

    // 방금 넣은 참여자 행이 같은 트랜잭션에서 보이므로 대표가 아니어도 자기 사업이 잡힌다.
    const access: PlanAccess = { userId: actor.id, role: actor.role, isExecutive: false };
    const summary = (await loadProjectsInScope(tx, access, input.companyId)).find((p) => p.id === projectId);
    if (!summary) throw new PlanError("INTERNAL_ERROR", "프로젝트를 만들지 못했습니다.");
    if (extraIds.length > 0) {
      push.ev = await pushEventFor(tx, "member_added", actor, projectId, undefined, extraIds);
    }
    return summary;
  });
  await dispatchPlanPush(push.ev);
  return result;
}

// --- 참여자 ----------------------------------------------------------------------

export async function addProjectMember(
  actor: PlanActorInput,
  projectId: string,
  userId: string,
): Promise<UserOption[]> {
  const push: { ev: PlanPushEvent | null } = { ev: null };
  const result = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const project = await requireProjectAccess(tx, access, projectId);

    const target = rowsOf<{ id: string; name: string }>(
      await tx.execute(sql`SELECT u.id, u.name FROM expenseone.users u
                            WHERE u.id = ${userId}::uuid AND u.is_active = true`),
    )[0];
    if (!target) throw new PlanError("VALIDATION_ERROR", "직원을 찾을 수 없습니다.");

    const inserted = await tx
      .insert(planProjectMembers)
      .values({ projectId, userId, addedById: actor.id })
      .onConflictDoNothing()
      .returning({ userId: planProjectMembers.userId });
    if (inserted.length === 0) {
      throw new PlanError("CONFLICT", "이미 참여 중인 직원입니다.");
    }

    await logChange(tx, {
      companyId: project.companyId,
      projectId,
      entityType: "member",
      entityId: userId,
      action: "ADD",
      actorId: actor.id,
      after: { userId },
    });
    push.ev = await pushEventFor(tx, "member_added", actor, projectId, undefined, [userId]);
    return loadProjectMembers(tx, projectId);
  });
  await dispatchPlanPush(push.ev);
  return result;
}

/** 마지막 참여자는 제거할 수 없다(409) — 아무도 들어갈 수 없는 사업이 생기는 것을 막는다(5절 4-1). */
export async function removeProjectMember(
  actor: PlanActorInput,
  projectId: string,
  userId: string,
): Promise<UserOption[]> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const project = await requireProjectAccess(tx, access, projectId);

    // 동시에 두 사람이 제거하면 둘 다 "2명 남음"을 보고 둘 다 지울 수 있다.
    // 사업 행을 먼저 잠가 같은 사업의 참여자 변경을 한 줄로 세운다. (집계에는 FOR UPDATE 를 못 쓴다)
    await tx.execute(sql`SELECT 1 FROM expenseone.plan_projects j
                          WHERE j.id = ${projectId}::uuid FOR UPDATE`);
    // 참여자 수와 **대상이 참여자인지**를 한 번에 읽는다. 순서가 중요하다 — 참여자가 1명뿐인 사업에서
    // 남을 지우려 하면 "마지막 참여자라 못 지운다"가 아니라 404 가 맞다.
    const row = rowsOf<{ n: number; is_member: boolean }>(
      await tx.execute(sql`SELECT count(*)::int AS n,
                                  coalesce(bool_or(m.user_id = ${userId}::uuid), false) AS is_member
                             FROM expenseone.plan_project_members m
                            WHERE m.project_id = ${projectId}::uuid`),
    )[0];
    if (row?.is_member !== true) throw new PlanError("NOT_FOUND", "참여자를 찾을 수 없습니다.");
    if (!canRemoveMember(num(row.n))) {
      throw new PlanError("CONFLICT", "마지막 참여자는 제거할 수 없습니다.");
    }

    await tx.execute(sql`DELETE FROM expenseone.plan_project_members m
                          WHERE m.project_id = ${projectId}::uuid AND m.user_id = ${userId}::uuid`);

    await logChange(tx, {
      companyId: project.companyId,
      projectId,
      entityType: "member",
      entityId: userId,
      action: "REMOVE",
      actorId: actor.id,
      before: { userId },
    });
    return loadProjectMembers(tx, projectId);
  });
}

/**
 * 프로젝트 삭제(소프트). 참여자이면서 **만든 사람**이거나 대표만 지울 수 있다 — 참여자 전원이
 * 지울 수 있게 두면 한 사람의 실수로 다른 사람들의 계획이 통째로 사라진다.
 * (여기서 created_by_id 는 접근 판정이 아니라 "누가 지울 수 있나"의 추가 제한이다.
 *  접근 자체는 requireProjectAccess 가 참여자 행으로 먼저 판정한다.)
 * 계획 행은 지우지 않는다 — 프로젝트가 deleted_at 이면 보드·상세·연결 후보에서 전부 빠진다.
 * 되살리기는 대표가 DB 에서(deleted_at NULL) — 첫 출시엔 화면 없음.
 */
export async function deleteProject(
  actor: PlanActorInput,
  projectId: string,
): Promise<{ id: string; planCount: number }> {
  const push: { ev: PlanPushEvent | null } = { ev: null };
  const result = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const project = await requireProjectAccess(tx, access, projectId);

    const meta = rowsOf<{ created_by_id: string | null; plan_count: number }>(
      await tx.execute(sql`SELECT j.created_by_id,
                                  (SELECT count(*)::int FROM expenseone.cost_plans p
                                    WHERE p.project_id = j.id AND p.deleted_at IS NULL) AS plan_count
                             FROM expenseone.plan_projects j
                            WHERE j.id = ${projectId}::uuid AND j.deleted_at IS NULL
                              FOR UPDATE`),
    )[0];
    if (!meta) throw new PlanError("NOT_FOUND", "프로젝트를 찾을 수 없습니다.");
    if (!access.isExecutive && meta.created_by_id !== actor.id) {
      throw new PlanError("FORBIDDEN", "프로젝트는 만든 사람이나 대표만 삭제할 수 있습니다.");
    }

    // 알림 수신자는 지우기 전에 읽는다(참여자 행은 남지만 커밋 뒤에는 접근이 끊긴다).
    push.ev = await pushEventFor(tx, "project_deleted", actor, projectId);

    await tx.execute(sql`UPDATE expenseone.plan_projects
                            SET deleted_at = now(), deleted_by_id = ${actor.id}::uuid,
                                is_active = false, updated_at = now()
                          WHERE id = ${projectId}::uuid`);

    await logChange(tx, {
      companyId: project.companyId,
      projectId,
      entityType: "project",
      entityId: projectId,
      action: "DELETE",
      actorId: actor.id,
      before: { name: project.name, planCount: num(meta.plan_count) },
    });
    return { id: projectId, planCount: num(meta.plan_count) };
  });
  await dispatchPlanPush(push.ev);
  return result;
}

async function loadProjectMembers(tx: PlanTx, projectId: string): Promise<UserOption[]> {
  const rows = rowsOf<{ id: string; name: string }>(
    await tx.execute(sql`SELECT u.id, u.name
        FROM expenseone.plan_project_members m
        JOIN expenseone.users u ON u.id = m.user_id
       WHERE m.project_id = ${projectId}::uuid ORDER BY u.name`),
  );
  return rows.map((r) => ({ id: r.id, name: r.name }));
}


// --- 푸시 알림 재료 ------------------------------------------------------------------
// 커밋 뒤에 보낼 푸시의 재료를 트랜잭션 안에서 모아 둔다(참여자 목록은 커밋 시점 기준).
// 보내는 일 자체는 dispatchPlanPush 가 트랜잭션 밖에서 한다 — 실패해도 저장에는 영향 없음.

async function pushEventFor(
  tx: PlanTx,
  kind: PlanPushKind,
  actor: PlanActorInput,
  projectId: string,
  plan?: { id: string; title: string },
  candidateIds?: string[],
): Promise<PlanPushEvent> {
  const project = rowsOf<{ name: string }>(
    await tx.execute(sql`SELECT j.name FROM expenseone.plan_projects j WHERE j.id = ${projectId}::uuid`),
  )[0];
  const members =
    candidateIds ??
    rowsOf<{ user_id: string }>(
      await tx.execute(
        sql`SELECT m.user_id FROM expenseone.plan_project_members m WHERE m.project_id = ${projectId}::uuid`,
      ),
    ).map((r) => r.user_id);
  return {
    kind,
    actorId: actor.id,
    actorName: actor.name ?? "동료",
    projectName: project?.name ?? "비용계획",
    planId: plan?.id,
    planTitle: plan?.title,
    candidateIds: members,
  };
}

// --- 브랜드 ----------------------------------------------------------------------

export interface BrandOption {
  id: string;
  companyId: string;
  name: string;
  categoryCode: string | null;
  isActive: boolean;
}

async function loadBrands(tx: PlanTx, companyId?: string, includeInactive = false): Promise<BrandOption[]> {
  const companyFilter = companyId ? sql` AND b.company_id = ${companyId}::uuid` : sql``;
  const activeFilter = includeInactive ? sql`` : sql` AND b.is_active = true`;
  const rows = rowsOf<{
    id: string;
    company_id: string;
    name: string;
    category_code: string | null;
    is_active: boolean;
  }>(
    await tx.execute(sql`SELECT b.id, b.company_id, b.name, b.category_code, b.is_active
        FROM expenseone.plan_brands b
        JOIN expenseone.companies c ON c.id = b.company_id
       WHERE c.is_active = true AND c.currency = 'KRW'${companyFilter}${activeFilter}
       ORDER BY c.sort_order, b.sort_order, b.name`),
  );
  return rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    name: r.name,
    categoryCode: r.category_code,
    isActive: r.is_active,
  }));
}

export async function listBrands(
  actor: PlanActorInput,
  companyId?: string,
  includeInactive = false,
): Promise<BrandOption[]> {
  return withPlanTx(async (tx) => {
    await loadAccess(tx, actorAccess(actor));
    return loadBrands(tx, companyId, includeInactive);
  }, { readOnly: true });
}

/** 브랜드 등록은 대표만(SCHEMA.md 3절). 첫 출시엔 관리 화면 없이 계획 다이얼로그의 인라인 추가만 쓴다. */
export async function createBrand(actor: PlanActorInput, input: CreateBrandInput): Promise<BrandOption> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    requireExecutive(access);
    await assertPlannableCompany(tx, input.companyId);

    let brandId: string;
    try {
      const [created] = await tx
        .insert(planBrands)
        .values({
          companyId: input.companyId,
          name: input.name,
          categoryCode: input.categoryCode,
          createdById: actor.id,
        })
        .returning({ id: planBrands.id });
      brandId = created.id;
    } catch (err) {
      throw asConflict(err, "같은 이름의 분류가 이미 있습니다.");
    }

    await logChange(tx, {
      companyId: input.companyId,
      entityType: "brand",
      entityId: brandId,
      action: "CREATE",
      actorId: actor.id,
      after: { name: input.name, categoryCode: input.categoryCode },
    });

    const brand = (await loadBrands(tx, input.companyId, true)).find((b) => b.id === brandId);
    if (!brand) throw new PlanError("INTERNAL_ERROR", "분류를 만들지 못했습니다.");
    return brand;
  });
}

// --- 계획 항목 -------------------------------------------------------------------

export interface PlanCard {
  id: string;
  companyId: string;
  companyName: string;
  companySlug: string;
  projectId: string;
  projectName: string;
  brandId: string | null;
  brandName: string | null;
  title: string;
  amount: number;
  plannedDate: string;
  datePrecision: DatePrecision;
  plannedDateLabel: string;
  status: string;
  version: number;
  vendorName: string | null;
  /** 보드에서 바로 수정 다이얼로그를 열 때 필요하다(상세를 다시 읽지 않는다). */
  description: string | null;
  ownerId: string | null;
  ownerName: string | null;
  linkCount: number;
  requestedSum: number;
  diff: number;
  unreadComments: number;
  /** 대표가 "ERP 반영함" 으로 표시했나(0023). 카드 배지·빠른 메뉴용 — 누가·언제는 상세에서. */
  erpApplied: boolean;
  /** 돈이 나갔다고 표시했나(0025). 표시된 카드는 한 줄로 접히고 그 달 맨 아래로 간다. */
  paid: boolean;
  /** 내가 마지막으로 본 뒤 **다른 사람이** 추가·수정·취소했으면 그 요약(0027). 없으면 null. */
  change: ChangeMark | null;
  /** 반복 지급이 깐 계획이면 그 반복 id(0029). 카드에 '반복' 표시, 상세에서 반복 설정으로 가는 길. */
  recurringId: string | null;
  canManage: boolean;
}

// --- "지난번 본 뒤 바뀐 것" (drizzle/0027, lib/plans/changes.ts) ------------------------------
//
// 계획 P 의 기준 시각 = 가장 늦은 것:
//   ① 「모두 확인함」 시각(없으면 SEEN_BASELINE)  ② P 상세를 연 시각  ③ 내가 P 에 마지막으로 뭔가 한 시각
// ③ 덕분에 남이 바꾼 계획을 내가 곧바로 고쳤다면(=이미 봤다) 다시 표시하지 않는다.
// 그 뒤 **다른 사람이** 남긴 plan·link 이력만 센다(메모는 카드의 '새 메모'가 따로 센다).

function seenThresholdSql(userId: string, planIdColumn: SQL): SQL {
  return sql`GREATEST(
      coalesce((SELECT sa.seen_at FROM expenseone.plan_seen_all sa WHERE sa.user_id = ${userId}::uuid),
               ${SEEN_BASELINE}::timestamptz),
      coalesce((SELECT s.seen_at FROM expenseone.plan_seen s
                 WHERE s.user_id = ${userId}::uuid AND s.plan_id = ${planIdColumn}), '-infinity'::timestamptz),
      coalesce((SELECT max(m.created_at) FROM expenseone.plan_change_log m
                 WHERE m.plan_id = ${planIdColumn} AND m.actor_id = ${userId}::uuid), '-infinity'::timestamptz))`;
}

/** 계획 하나의 안 본 이력을 JSON 배열로(없으면 NULL). LATERAL 안에서 쓴다. */
function unseenChangesSql(userId: string, planIdColumn: SQL): SQL {
  return sql`(SELECT json_agg(json_build_object(
                'entityType', g.entity_type, 'action', g.action, 'before', g.before_data, 'after', g.after_data,
                'reason', g.reason, 'actorName', ua.name, 'at', g.created_at) ORDER BY g.created_at)
         FROM expenseone.plan_change_log g
         LEFT JOIN expenseone.users ua ON ua.id = g.actor_id
        WHERE g.plan_id = ${planIdColumn} AND g.entity_type IN ('plan', 'link')
          AND g.actor_id IS DISTINCT FROM ${userId}::uuid
          AND g.created_at > ${seenThresholdSql(userId, planIdColumn)})`;
}

/** DB 의 json 배열 → ChangeEntry[]. 시각은 ISO(UTC)로 맞춘다 — 문자열 비교로 순서를 가린다. */
function parseChangeEntries(raw: unknown): ChangeEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return {
      entityType: String(o.entityType ?? ""),
      action: String(o.action ?? ""),
      before: o.before ?? null,
      after: o.after ?? null,
      reason: typeof o.reason === "string" ? o.reason : null,
      actorName: typeof o.actorName === "string" ? o.actorName : null,
      at: new Date(String(o.at)).toISOString(),
    };
  });
}

const PLAN_SEARCH_PAGE_SIZE = 50;

interface CardFilters {
  range?: { fromDate: string; toDate: string };
  search?: string;
  searchPage?: number;
  companyId?: string;
  projectId?: string;
  brandId?: string;
  /** 분류 이름으로(법인 무관). lower(btrim()) 으로 비교 — 유일 인덱스와 같은 식. */
  brandName?: string;
  status: "PLANNED" | "ALL";
}

/**
 * (b) 목록/보드 한 문장. 연결 합계(스냅샷 고정)와 읽지 않은 메모 수를 LATERAL 로 같이 가져온다.
 * 보드와 목록은 조회 범위를 쓴다. 수정 여부는 별도로 내려준다.
 */
async function loadPlanCards(tx: PlanTx, access: PlanAccess, f: CardFilters): Promise<PlanCard[]> {
  const pattern = f.search ? containsPattern(f.search) : null;
  const dateFilter = f.range
    ? sql` AND p.planned_date >= ${f.range.fromDate}::date AND p.planned_date < ${f.range.toDate}::date`
    : sql``;
  const searchFilter = pattern ? sql` AND (
    p.title ILIKE ${pattern} OR p.vendor_name ILIKE ${pattern} OR p.description ILIKE ${pattern}
    OR j.name ILIKE ${pattern} OR b.name ILIKE ${pattern} OR u.name ILIKE ${pattern} OR c.name ILIKE ${pattern}
  )` : sql``;
  const orderAndPage = pattern
    ? sql`ORDER BY p.planned_date DESC, p.id LIMIT ${PLAN_SEARCH_PAGE_SIZE + 1} OFFSET ${((f.searchPage ?? 1) - 1) * PLAN_SEARCH_PAGE_SIZE}`
    : sql`ORDER BY (p.paid_at IS NOT NULL), p.planned_date, p.created_at`;
  const statusFilter = f.status === "ALL" ? sql`` : sql` AND p.status = 'PLANNED'`;
  const companyFilter = f.companyId ? sql` AND p.company_id = ${f.companyId}::uuid` : sql``;
  const projectFilter = f.projectId ? sql` AND p.project_id = ${f.projectId}::uuid` : sql``;
  const brandFilter =
    f.brandId === undefined
      ? sql``
      : f.brandId === "none"
        ? sql` AND p.brand_id IS NULL`
        : sql` AND p.brand_id = ${f.brandId}::uuid`;
  const brandNameFilter = f.brandName
    ? sql` AND lower(btrim(b.name)) = lower(btrim(${f.brandName}))`
    : sql``;

  const rows = rowsOf<{
    id: string;
    company_id: string;
    company_name: string;
    company_slug: string;
    project_id: string;
    project_name: string;
    brand_id: string | null;
    brand_name: string | null;
    title: string;
    amount: number;
    planned_date: string;
    date_precision: string;
    status: string;
    version: number;
    vendor_name: string | null;
    description: string | null;
    created_by_id: string | null;
    owner_name: string | null;
    link_count: number;
    requested_sum: string | number;
    diff: string | number;
    unread: number;
    erp_applied: boolean;
    paid: boolean;
    changes: unknown;
    recurring_id: string | null;
    can_manage: boolean;
  }>(
    await tx.execute(sql`SELECT p.id, p.company_id, c.name AS company_name, c.slug AS company_slug,
                                p.project_id, j.name AS project_name,
                                p.brand_id, b.name AS brand_name,
                                p.title, p.amount, p.planned_date::text AS planned_date,
                                p.date_precision, p.status, p.version, p.vendor_name, p.description,
                                p.created_by_id, u.name AS owner_name,
                                coalesce(l.link_count, 0)::int AS link_count,
                                coalesce(l.requested_sum, 0)::bigint AS requested_sum,
                                (p.amount - coalesce(l.requested_sum, 0))::bigint AS diff,
                                coalesce(n.unread, 0)::int AS unread,
                                p.erp_applied_at IS NOT NULL AS erp_applied,
                                p.paid_at IS NOT NULL AS paid,
                                ch.changes,
                                ro.recurring_expense_id AS recurring_id,
                                ${projectScopeSql(access, sql`p.project_id`)} AS can_manage
        FROM expenseone.cost_plans p
        JOIN expenseone.companies c ON c.id = p.company_id
        JOIN expenseone.plan_projects j ON j.id = p.project_id
        LEFT JOIN expenseone.plan_brands b ON b.id = p.brand_id
        LEFT JOIN expenseone.users u ON u.id = p.created_by_id
        LEFT JOIN expenseone.recurring_occurrences ro ON ro.plan_id = p.id
        LEFT JOIN LATERAL (
          SELECT sum(x.snapshot_amount) AS requested_sum, count(*) AS link_count
            FROM expenseone.plan_expense_links x
           WHERE x.plan_id = p.id AND x.unlinked_at IS NULL
        ) l ON true
        LEFT JOIN LATERAL (
          SELECT count(*) AS unread
            FROM expenseone.plan_comments cm
            LEFT JOIN expenseone.plan_comment_reads r
                   ON r.plan_id = cm.plan_id AND r.user_id = ${access.userId}::uuid
           WHERE cm.plan_id = p.id AND cm.deleted_at IS NULL
             AND cm.author_id IS DISTINCT FROM ${access.userId}::uuid
             AND cm.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz)
        ) n ON true
        LEFT JOIN LATERAL (SELECT ${unseenChangesSql(access.userId, sql`p.id`)} AS changes) ch ON true
       WHERE p.deleted_at IS NULL AND j.deleted_at IS NULL
         AND ${projectReadScopeSql(access, sql`p.project_id`)}${dateFilter}${statusFilter}${companyFilter}${projectFilter}${brandFilter}${brandNameFilter}${searchFilter}
       ${orderAndPage}`),
  );

  return rows.map((r) => {
    const precision = toDatePrecision(r.date_precision);
    return {
      id: r.id,
      companyId: r.company_id,
      companyName: r.company_name,
      companySlug: r.company_slug,
      projectId: r.project_id,
      projectName: r.project_name,
      brandId: r.brand_id,
      brandName: r.brand_name,
      title: r.title,
      amount: num(r.amount),
      plannedDate: r.planned_date,
      datePrecision: precision,
      plannedDateLabel: plannedDateLabel(r.planned_date, precision),
      status: r.status,
      version: num(r.version),
      vendorName: r.vendor_name,
      description: r.description,
      ownerId: r.created_by_id,
      ownerName: r.owner_name,
      linkCount: num(r.link_count),
      requestedSum: num(r.requested_sum),
      diff: num(r.diff),
      unreadComments: num(r.unread),
      erpApplied: r.erp_applied === true,
      paid: r.paid === true,
      change: summarizeChanges(parseChangeEntries(r.changes)),
      recurringId: r.recurring_id,
      canManage: r.can_manage,
    };
  });
}

export interface BoardMonth {
  month: string;
  total: number;
  count: number;
  /** total 에서 지급 완료(0025)를 뺀 값 = 아직 나갈 돈. */
  unpaidTotal: number;
  /** 지급 완료로 표시된 항목 수. */
  paidCount: number;
  items: PlanCard[];
}

export interface BoardProject {
  id: string;
  name: string;
  companyId: string;
  companyName: string;
  companySlug: string;
  memberCount: number;
  canManageMembers: boolean;
  /** 이 사람이 지울 수 있나(만든 사람 또는 대표). 화면의 삭제 메뉴 노출용 — 서버 DELETE 가 최종 판정. */
  canDelete: boolean;
}

export interface BoardResult {
  from: string;
  monthCount: number;
  months: BoardMonth[];
  searchResults?: { items: PlanCard[]; page: number; hasMore: boolean };
  isExecutive: boolean;
  companies: CompanyOption[];
  projects: BoardProject[];
  brands: BrandOption[];
  /** 지난번 본 뒤 다른 사람이 바꾼 계획(보이는 달과 무관하게 전부). 검색 화면에서는 생략한다. */
  changes: UnseenPlanSummary;
}

export interface UnseenPlanItem {
  planId: string;
  title: string;
  projectName: string;
  plannedDateLabel: string;
  status: string;
  mark: ChangeMark;
}

export interface UnseenPlanSummary {
  total: number;
  counts: Record<ChangeKind, number>;
  /** 최근 바뀐 것부터, 최대 50. */
  items: UnseenPlanItem[];
}

const UNSEEN_LIST_LIMIT = 50;

/** 조회 가능한 계획 중 안 본 변경이 있는 것. 취소된 계획도 포함 — 취소도 소식이다. */
async function loadUnseenSummary(tx: PlanTx, access: PlanAccess): Promise<UnseenPlanSummary> {
  const rows = rowsOf<{
    id: string;
    title: string;
    status: string;
    planned_date: string;
    date_precision: string;
    project_name: string;
    changes: unknown;
  }>(
    await tx.execute(sql`SELECT p.id, p.title, p.status, p.planned_date::text AS planned_date, p.date_precision,
                                j.name AS project_name, ch.changes
        FROM expenseone.cost_plans p
        JOIN expenseone.plan_projects j ON j.id = p.project_id AND j.deleted_at IS NULL
        CROSS JOIN LATERAL (SELECT ${unseenChangesSql(access.userId, sql`p.id`)} AS changes) ch
       WHERE p.deleted_at IS NULL AND ch.changes IS NOT NULL
         AND ${projectReadScopeSql(access, sql`p.project_id`)}`),
  );
  const items: UnseenPlanItem[] = [];
  const counts: Record<ChangeKind, number> = { NEW: 0, UPDATED: 0, CANCELLED: 0 };
  for (const r of rows) {
    const mark = summarizeChanges(parseChangeEntries(r.changes));
    if (!mark) continue;
    counts[mark.kind] += 1;
    items.push({
      planId: r.id,
      title: r.title,
      projectName: r.project_name,
      plannedDateLabel: plannedDateLabel(r.planned_date, toDatePrecision(r.date_precision)),
      status: r.status,
      mark,
    });
  }
  items.sort((a, b) => (a.mark.at < b.mark.at ? 1 : a.mark.at > b.mark.at ? -1 : 0));
  return { total: items.length, counts, items: items.slice(0, UNSEEN_LIST_LIMIT) };
}

/** 월별 보드. 달 묶기·합계는 순수 함수(diff.ts)로 — 취소·마감은 합계에서 빠진다. */
export async function getBoard(actor: PlanActorInput, query: BoardQueryInput): Promise<BoardResult> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const from = query.from ?? currentMonthKST();
    const range = monthRange(from, query.months);
    const items = await loadPlanCards(tx, access, {
      range: query.search ? undefined : range,
      search: query.search,
      searchPage: query.searchPage,
      companyId: query.companyId,
      projectId: query.projectId,
      brandId: query.brandId,
      brandName: query.brandName,
      status: query.status,
    });
    const projects = await loadProjectsInScope(tx, access, query.companyId, true);
    const companies = await loadPlannableCompanies(tx);
    const brands = await loadBrands(tx, query.companyId);

    return {
      from,
      monthCount: range.keys.length,
      months: groupByMonth(query.search ? [] : items, range.keys),
      searchResults: query.search ? {
        items: items.slice(0, PLAN_SEARCH_PAGE_SIZE),
        page: query.searchPage ?? 1,
        hasMore: items.length > PLAN_SEARCH_PAGE_SIZE,
      } : undefined,
      isExecutive: access.isExecutive,
      companies,
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        companyId: p.companyId,
        companyName: p.companyName,
        companySlug: p.companySlug,
        memberCount: p.members.length,
        canManageMembers: p.canManageMembers,
        canDelete: p.canManageMembers && (access.isExecutive || p.createdById === actor.id),
      })),
      brands,
      changes: query.search
        ? { total: 0, counts: { NEW: 0, UPDATED: 0, CANCELLED: 0 }, items: [] }
        : await loadUnseenSummary(tx, access),
    };
  }, { readOnly: true });
}

/** 평평한 목록(같은 필터). 보드와 달리 달로 묶지 않는다. */
export async function listPlanItems(actor: PlanActorInput, query: BoardQueryInput): Promise<{ items: PlanCard[]; hasMore?: boolean }> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const from = query.from ?? currentMonthKST();
    const range = monthRange(from, query.months);
    const items = await loadPlanCards(tx, access, {
      range: query.search ? undefined : range,
      search: query.search,
      searchPage: query.searchPage,
      companyId: query.companyId,
      projectId: query.projectId,
      brandId: query.brandId,
      brandName: query.brandName,
      status: query.status,
    });
    return query.search
      ? { items: items.slice(0, PLAN_SEARCH_PAGE_SIZE), hasMore: items.length > PLAN_SEARCH_PAGE_SIZE }
      : { items };
  }, { readOnly: true });
}

interface PlanFieldRow {
  companyId: string;
  projectId: string;
  brandId: string | null;
  title: string;
  amount: number;
  plannedDate: string;
  datePrecision: DatePrecision;
  vendorName: string | null;
  description: string | null;
  status: string;
  version: number;
}

async function loadPlanFields(tx: PlanTx, planId: string): Promise<PlanFieldRow> {
  const row = rowsOf<{
    company_id: string;
    project_id: string;
    brand_id: string | null;
    title: string;
    amount: number;
    planned_date: string;
    date_precision: string;
    vendor_name: string | null;
    description: string | null;
    status: string;
    version: number;
  }>(
    await tx.execute(sql`SELECT p.company_id, p.project_id, p.brand_id, p.title, p.amount,
                                p.planned_date::text AS planned_date, p.date_precision,
                                p.vendor_name, p.description, p.status, p.version
        FROM expenseone.cost_plans p WHERE p.id = ${planId}::uuid`),
  )[0];
  if (!row) throw new PlanError("NOT_FOUND", "계획을 찾을 수 없습니다.");
  return {
    companyId: row.company_id,
    projectId: row.project_id,
    brandId: row.brand_id,
    title: row.title,
    amount: num(row.amount),
    plannedDate: row.planned_date,
    datePrecision: toDatePrecision(row.date_precision),
    vendorName: row.vendor_name,
    description: row.description,
    status: row.status,
    version: num(row.version),
  };
}

export async function createPlan(actor: PlanActorInput, input: CreatePlanInput): Promise<{ id: string }> {
  const push: { ev: PlanPushEvent | null } = { ev: null };
  const result = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const project = await requireProjectAccess(tx, access, input.projectId);
    if (project.companyId !== input.companyId) {
      throw new PlanError("VALIDATION_ERROR", "프로젝트의 법인과 다릅니다.");
    }
    await assertPlannableCompany(tx, input.companyId);
    if (input.brandId) await assertBrandInCompany(tx, input.brandId, input.companyId);

    // 월 단위면 구간 끝날(10일·20일·말일)로 맞춰 저장한다. 안 맞추면 CHECK cost_plans_month_end 가 INSERT 를 거부한다(5절 5).
    const plannedDate = normalizePlannedDate(input.plannedDate, input.datePrecision);
    if (!plannedDate) throw new PlanError("VALIDATION_ERROR", "날짜가 올바르지 않습니다.");

    const [created] = await tx
      .insert(costPlans)
      .values({
        companyId: input.companyId,
        projectId: input.projectId,
        brandId: input.brandId,
        title: input.title,
        amount: input.amount,
        plannedDate,
        datePrecision: input.datePrecision,
        vendorName: input.vendorName,
        description: input.description,
        createdById: actor.id,
        updatedById: actor.id,
      })
      .returning({ id: costPlans.id });

    await logChange(tx, {
      companyId: input.companyId,
      projectId: input.projectId,
      planId: created.id,
      entityType: "plan",
      entityId: created.id,
      action: "CREATE",
      actorId: actor.id,
      after: {
        title: input.title,
        amount: input.amount,
        plannedDate,
        datePrecision: input.datePrecision,
        projectId: input.projectId,
        brandId: input.brandId,
        vendorName: input.vendorName,
      },
    });
    push.ev = await pushEventFor(tx, "plan_created", actor, input.projectId, { id: created.id, title: input.title });
    return { id: created.id };
  });
  await dispatchPlanPush(push.ev);
  return result;
}

/**
 * 수정: 낙관적 잠금. (c) 로 행을 잠그고 version 이 같을 때만 쓴다. 0행이면 409(T15).
 * company_id·created_by_id 는 바꾸지 않는다. 사업 이동은 같은 법인 안에서만.
 */
async function updatePlanInTx(
  tx: PlanTx,
  access: PlanAccess,
  actor: PlanActorInput,
  planId: string,
  input: Partial<UpdatePlanInput> & Pick<UpdatePlanInput, "version">,
): Promise<{ result: { id: string; version: number }; event: PlanPushEvent | null }> {
  await requirePlanAccess(tx, access, planId, { forUpdate: true });
  const current = await loadPlanFields(tx, planId);
  if (current.status !== "PLANNED") {
    throw new PlanError("CONFLICT", "취소되었거나 마감된 계획은 수정할 수 없습니다.");
  }
  if (current.version !== input.version) {
    throw new PlanError("CONFLICT", "다른 사람이 먼저 수정했습니다. 새로고침 후 다시 시도해주세요.");
  }

  const assignments: SQL[] = [];
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};

  if (input.projectId !== undefined && input.projectId !== current.projectId) {
    const target = await requireProjectAccess(tx, access, input.projectId);
    if (target.companyId !== current.companyId) {
      throw new PlanError("VALIDATION_ERROR", "같은 법인의 프로젝트로만 옮길 수 있습니다.");
    }
    assignments.push(sql`project_id = ${input.projectId}::uuid`);
    before.projectId = current.projectId;
    after.projectId = input.projectId;
  }
  if (input.brandId !== undefined && input.brandId !== current.brandId) {
    if (input.brandId) await assertBrandInCompany(tx, input.brandId, current.companyId);
    assignments.push(sql`brand_id = ${input.brandId}::uuid`);
    before.brandId = current.brandId;
    after.brandId = input.brandId;
  }
  if (input.title !== undefined && input.title !== current.title) {
    assignments.push(sql`title = ${input.title}`);
    before.title = current.title;
    after.title = input.title;
  }
  if (input.amount !== undefined && input.amount !== current.amount) {
    assignments.push(sql`amount = ${input.amount}`);
    before.amount = current.amount;
    after.amount = input.amount;
  }
  if (input.vendorName !== undefined && input.vendorName !== current.vendorName) {
    assignments.push(sql`vendor_name = ${input.vendorName}`);
    before.vendorName = current.vendorName;
    after.vendorName = input.vendorName;
  }
  if (input.description !== undefined && input.description !== current.description) {
    assignments.push(sql`description = ${input.description}`);
    before.description = current.description;
    after.description = input.description;
  }
  if (input.plannedDate !== undefined || input.datePrecision !== undefined) {
    const precision = input.datePrecision ?? current.datePrecision;
    const normalized = normalizePlannedDate(input.plannedDate ?? current.plannedDate, precision);
    if (!normalized) throw new PlanError("VALIDATION_ERROR", "날짜가 올바르지 않습니다.");
    if (normalized !== current.plannedDate) {
      assignments.push(sql`planned_date = ${normalized}::date`);
      before.plannedDate = current.plannedDate;
      after.plannedDate = normalized;
    }
    if (precision !== current.datePrecision) {
      assignments.push(sql`date_precision = ${precision}`);
      before.datePrecision = current.datePrecision;
      after.datePrecision = precision;
    }
  }

  // 값이 하나도 안 바뀌면 아무것도 하지 않는다(QA D-10) — version 이 오르고 빈 이력·푸시가 남는 것을 막는다.
  if (assignments.length === 0) return { result: { id: planId, version: current.version }, event: null };

  const version = await bumpPlanVersion(tx, planId, input.version, actor.id, assignments);
  await logChange(tx, {
    companyId: current.companyId,
    projectId: (after.projectId as string | undefined) ?? current.projectId,
    planId,
    entityType: "plan",
    entityId: planId,
    action: "UPDATE",
    actorId: actor.id,
    before,
    after: { ...after, version },
  });
  const event = await pushEventFor(tx, "plan_updated", actor, current.projectId, { id: planId, title: input.title ?? current.title });
  return { result: { id: planId, version }, event };
}

export async function updatePlan(actor: PlanActorInput, planId: string, input: UpdatePlanInput) {
  const outcome = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    return updatePlanInTx(tx, access, actor, planId, input);
  });
  await dispatchPlanPush(outcome.event);
  return outcome.result;
}

export async function movePlans(actor: PlanActorInput, input: MovePlansInput) {
  const outcomes = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const results = [];
    // 동일 카드 묶음을 동시에 옮겨도 같은 순서로 잠근다.
    for (const { id, ...move } of [...input.moves].sort((left, right) => left.id.localeCompare(right.id))) {
      results.push(await updatePlanInTx(tx, access, actor, id, move));
    }
    return results;
  });
  await Promise.all(outcomes.map(({ event }) => dispatchPlanPush(event)));
  return { items: outcomes.map(({ result }) => result) };
}

/** 취소: 하드 삭제는 없다. status 만 CANCELLED 로 바꾸고 사유를 이력에 남긴다. */
export async function cancelPlan(
  actor: PlanActorInput,
  planId: string,
  input: CancelPlanInput,
): Promise<{ id: string; version: number }> {
  const push: { ev: PlanPushEvent | null } = { ev: null };
  const result = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    await requirePlanAccess(tx, access, planId, { forUpdate: true });
    const current = await loadPlanFields(tx, planId);
    if (current.status === "CANCELLED") throw new PlanError("CONFLICT", "이미 취소된 계획입니다.");
    if (current.status !== "PLANNED") throw new PlanError("CONFLICT", "마감된 계획은 취소할 수 없습니다.");
    if (current.version !== input.version) {
      throw new PlanError("CONFLICT", "다른 사람이 먼저 수정했습니다. 새로고침 후 다시 시도해주세요.");
    }

    const version = await bumpPlanVersion(tx, planId, input.version, actor.id, [sql`status = 'CANCELLED'`]);
    await logChange(tx, {
      companyId: current.companyId,
      projectId: current.projectId,
      planId,
      entityType: "plan",
      entityId: planId,
      action: "UPDATE",
      actorId: actor.id,
      before: { status: current.status },
      after: { status: "CANCELLED", version },
      reason: input.reason,
    });
    push.ev = await pushEventFor(tx, "plan_cancelled", actor, current.projectId, { id: planId, title: current.title });
    return { id: planId, version };
  });
  await dispatchPlanPush(push.ev);
  return result;
}

/** 5절 2 의 UPDATE 한 문장. 바꿀 칸이 없어도 version·updated_* 는 올린다. 0행 = 그 사이 누가 고쳤다 → 409. */
async function bumpPlanVersion(
  tx: PlanTx,
  planId: string,
  expectedVersion: number,
  actorId: string,
  assignments: SQL[],
): Promise<number> {
  const sets = sql.join(
    [
      ...assignments,
      sql`version = version + 1`,
      sql`updated_by_id = ${actorId}::uuid`,
      sql`updated_at = now()`,
    ],
    sql`, `,
  );
  const rows = rowsOf<{ version: number }>(
    await tx.execute(sql`UPDATE expenseone.cost_plans SET ${sets}
                          WHERE id = ${planId}::uuid AND version = ${expectedVersion}
                      RETURNING version`),
  );
  const row = rows[0];
  if (!row) {
    throw new PlanError("CONFLICT", "다른 사람이 먼저 수정했습니다. 새로고침 후 다시 시도해주세요.");
  }
  return num(row.version);
}

export interface PlanErpState {
  id: string;
  erpAppliedAt: string | null;
  erpAppliedByName: string | null;
}

async function loadErpState(tx: PlanTx, planId: string): Promise<PlanErpState> {
  const row = rowsOf<{ erp_applied_at: Date | null; erp_applied_by_name: string | null }>(
    await tx.execute(sql`SELECT p.erp_applied_at, x.name AS erp_applied_by_name
        FROM expenseone.cost_plans p
        LEFT JOIN expenseone.users x ON x.id = p.erp_applied_by_id
       WHERE p.id = ${planId}::uuid`),
  )[0];
  if (!row) throw new PlanError("NOT_FOUND", "계획을 찾을 수 없습니다.");
  return { id: planId, erpAppliedAt: iso(row.erp_applied_at), erpAppliedByName: row.erp_applied_by_name };
}

/**
 * "ERP 반영함" 표시 켜고 끄기(0023) — **대표만**, 예정(PLANNED) 계획만.
 * 장부 표시라 version 을 올리지 않는다: 누가 수정 다이얼로그를 열어 둔 채여도 이 표시 때문에 그 저장이
 * 409 가 나면 안 된다. updated_at·updated_by_id 는 짝으로 바꾼다(상세의 '마지막 수정'이 시각과 사람을
 * 같이 보여 준다). 푸시는 보내지 않는다. 이미 그 상태면 아무것도 하지 않는다(이력·시각 그대로).
 */
export async function setPlanErpApplied(
  actor: PlanActorInput,
  planId: string,
  applied: boolean,
): Promise<PlanErpState> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    requireExecutive(access);
    const plan = await requirePlanAccess(tx, access, planId, { forUpdate: true });
    requirePlannedForWrite(plan.status);

    const current = await loadErpState(tx, planId);
    if ((current.erpAppliedAt !== null) === applied) return current;

    await tx.execute(sql`UPDATE expenseone.cost_plans
                            SET erp_applied_at = ${applied ? sql`now()` : sql`NULL`},
                                erp_applied_by_id = ${applied ? sql`${actor.id}::uuid` : sql`NULL`},
                                updated_by_id = ${actor.id}::uuid,
                                updated_at = now()
                          WHERE id = ${planId}::uuid`);
    await logChange(tx, {
      companyId: plan.companyId,
      projectId: plan.projectId,
      planId,
      entityType: "plan",
      entityId: planId,
      action: "UPDATE",
      actorId: actor.id,
      before: { erpApplied: !applied },
      after: { erpApplied: applied },
      reason: "ERP 반영 표시",
    });
    return loadErpState(tx, planId);
  });
}

export interface PlanPaidState {
  id: string;
  paidAt: string | null;
  paidByName: string | null;
}

async function loadPaidState(tx: PlanTx, planId: string): Promise<PlanPaidState> {
  const row = rowsOf<{ paid_at: Date | null; paid_by_name: string | null }>(
    await tx.execute(sql`SELECT p.paid_at, x.name AS paid_by_name
        FROM expenseone.cost_plans p
        LEFT JOIN expenseone.users x ON x.id = p.paid_by_id
       WHERE p.id = ${planId}::uuid`),
  )[0];
  if (!row) throw new PlanError("NOT_FOUND", "계획을 찾을 수 없습니다.");
  return { id: planId, paidAt: iso(row.paid_at), paidByName: row.paid_by_name };
}

/**
 * "지급 완료" 표시 켜고 끄기(0025) — **참여자 누구나**(ERP 표시와 달리 대표 전용이 아니다), 예정(PLANNED) 계획만.
 * version 을 올리지 않는다(0023 과 같은 이유): 누가 수정 다이얼로그를 열어 둔 채여도 이 표시 때문에
 * 그 저장이 409 가 나면 안 된다. 푸시는 보내지 않는다 — 돈이 나간 뒤의 정리 표시라 알릴 일이 아니다.
 * 이미 그 상태면 아무것도 하지 않는다(이력·시각 그대로).
 */
export async function setPlanPaid(
  actor: PlanActorInput,
  planId: string,
  paid: boolean,
): Promise<PlanPaidState> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const plan = await requirePlanAccess(tx, access, planId, { forUpdate: true });
    requirePlannedForWrite(plan.status);

    const current = await loadPaidState(tx, planId);
    if ((current.paidAt !== null) === paid) return current;

    await tx.execute(sql`UPDATE expenseone.cost_plans
                            SET paid_at = ${paid ? sql`now()` : sql`NULL`},
                                paid_by_id = ${paid ? sql`${actor.id}::uuid` : sql`NULL`},
                                updated_by_id = ${actor.id}::uuid,
                                updated_at = now()
                          WHERE id = ${planId}::uuid`);
    await logChange(tx, {
      companyId: plan.companyId,
      projectId: plan.projectId,
      planId,
      entityType: "plan",
      entityId: planId,
      action: "UPDATE",
      actorId: actor.id,
      before: { paid: !paid },
      after: { paid },
      reason: "지급 완료 표시",
    });
    return loadPaidState(tx, planId);
  });
}

/**
 * 입금요청 승인·후지급 승인·승인 취소 뒤 계획의 「지급 완료」를 맞춘다(시스템 동작, 사람 권한 검사 없음).
 *
 * - "approved": 이 비용이 걸린 계획에서 걸린 비용이 전부 다 나갔으면(shouldAutoMarkPaid) 지급 완료를 찍는다.
 *   이미 찍혀 있으면 그대로 둔다. 표시한 사람 = 승인한 관리자.
 * - "unapproved": 그 계획의 가장 최근 지급 표시가 **자동**으로 찍힌 것일 때만 지운다 — 사람이 직접 찍은 표시는 둔다.
 *
 * setPlanPaid 를 부르지 않는 이유: 승인한 관리자가 그 계획 참여자가 아닐 수 있다(requirePlanAccess 에 걸린다).
 * 같은 규칙은 지킨다 — 예정(PLANNED)·안 지운 계획만, version 안 올림, 푸시 없음, 이력 남김.
 * 호출부(승인 경로)는 이 함수가 실패해도 승인을 되돌리지 않는다.
 */
export async function syncPlanPaidForExpense(
  expenseId: string,
  actorId: string,
  event: "approved" | "unapproved",
): Promise<"marked" | "unmarked" | "unchanged"> {
  return withPlanTx(async (tx) => {
    const link = rowsOf<{ plan_id: string }>(
      await tx.execute(sql`SELECT plan_id FROM expenseone.plan_expense_links
                            WHERE expense_id = ${expenseId}::uuid AND unlinked_at IS NULL
                            LIMIT 1`),
    )[0];
    if (!link) return "unchanged";

    const plan = rowsOf<{ id: string; company_id: string; project_id: string | null; paid_at: Date | null }>(
      await tx.execute(sql`SELECT id, company_id, project_id, paid_at FROM expenseone.cost_plans
                            WHERE id = ${link.plan_id}::uuid AND status = 'PLANNED' AND deleted_at IS NULL
                            FOR UPDATE`),
    )[0];
    if (!plan) return "unchanged";

    if (event === "approved") {
      if (plan.paid_at !== null) return "unchanged";
      const linked = rowsOf<{
        status: string;
        is_pre_paid: boolean;
        pre_paid_percentage: number | null;
        remaining_payment_approved: boolean;
      }>(
        await tx.execute(sql`SELECT e.status, e.is_pre_paid, e.pre_paid_percentage, e.remaining_payment_approved
                               FROM expenseone.plan_expense_links x
                               JOIN expenseone.expenses e ON e.id = x.expense_id
                              WHERE x.plan_id = ${plan.id}::uuid AND x.unlinked_at IS NULL`),
      );
      const ok = shouldAutoMarkPaid(
        linked.map((l) => ({
          status: l.status,
          isPrePaid: l.is_pre_paid === true,
          prePaidPercentage: l.pre_paid_percentage == null ? null : num(l.pre_paid_percentage),
          remainingPaymentApproved: l.remaining_payment_approved === true,
        })),
      );
      if (!ok) return "unchanged";
      await tx.execute(sql`UPDATE expenseone.cost_plans
                              SET paid_at = now(), paid_by_id = ${actorId}::uuid,
                                  updated_by_id = ${actorId}::uuid, updated_at = now()
                            WHERE id = ${plan.id}::uuid`);
      await logChange(tx, {
        companyId: plan.company_id,
        projectId: plan.project_id,
        planId: plan.id,
        entityType: "plan",
        entityId: plan.id,
        action: "UPDATE",
        actorId,
        before: { paid: false },
        after: { paid: true, auto: true, expenseId },
        reason: AUTO_PAID_REASON,
      });
      return "marked";
    }

    if (plan.paid_at === null) return "unchanged";
    const last = rowsOf<{ after_data: unknown }>(
      await tx.execute(sql`SELECT after_data FROM expenseone.plan_change_log
                            WHERE plan_id = ${plan.id}::uuid AND entity_type = 'plan'
                              AND after_data ? 'paid'
                            ORDER BY created_at DESC LIMIT 1`),
    )[0];
    if (!lastPaidMarkWasAuto(last?.after_data)) return "unchanged";
    await tx.execute(sql`UPDATE expenseone.cost_plans
                            SET paid_at = NULL, paid_by_id = NULL,
                                updated_by_id = ${actorId}::uuid, updated_at = now()
                          WHERE id = ${plan.id}::uuid`);
    await logChange(tx, {
      companyId: plan.company_id,
      projectId: plan.project_id,
      planId: plan.id,
      entityType: "plan",
      entityId: plan.id,
      action: "UPDATE",
      actorId,
      before: { paid: true },
      after: { paid: false, auto: true, expenseId },
      reason: AUTO_UNPAID_REASON,
    });
    return "unmarked";
  });
}

// --- 계획 상세 -------------------------------------------------------------------

export interface PlanLinkRow extends LinkForDiff {
  /** 지금 비용 유형(삭제됐으면 null) — 법카는 상태 대신 「법카」로 보여 준다. */
  expenseType: string | null;
  /** 지금 거래일 — 법카는 등록 시각 대신 사용일로 보여 준다(삭제됐으면 null). */
  transactionDate: string | null;
  snapshotTitle: string;
  snapshotDueDate: string | null;
  snapshotSubmittedAt: string;
  createdAt: string;
  /** 요청이 삭제됨 → "삭제된 요청" */
  deleted: boolean;
  /** 연결 뒤 요청 금액이 바뀜 → "제출 후 수정됨" */
  modifiedAfterLink: boolean;
  amountDrift: number | null;
}

export interface PlanCommentRow {
  id: string;
  authorId: string | null;
  authorName: string | null;
  body: string;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  /** 이 요청자가 고치거나 지울 수 있는가(작성자 본인 + 삭제되지 않음). */
  canEdit: boolean;
}

export interface PlanChangeRow {
  id: string;
  entityType: string;
  action: string;
  actorId: string | null;
  actorName: string | null;
  reason: string | null;
  createdAt: string;
  before: unknown;
  after: unknown;
  /** 내가 마지막으로 본 뒤 다른 사람이 남긴 이력인가(0027). */
  isNew: boolean;
}

/** 상세 위쪽 "지난번 보신 뒤 바뀐 내용". 이력 10줄 제한과 무관하게 안 본 것 전부. */
export interface PlanUnseenChanges {
  entries: ChangeEntry[];
  /** 이력 속 분류·프로젝트 id → 이름(이전 → 이후를 이름으로 적기 위해). */
  names: Record<string, string>;
}

export interface PlanDetail {
  plan: {
    id: string;
    companyId: string;
    companyName: string;
    companySlug: string;
    projectId: string;
    projectName: string;
    brandId: string | null;
    brandName: string | null;
    title: string;
    amount: number;
    plannedDate: string;
    datePrecision: DatePrecision;
    plannedDateLabel: string;
    vendorName: string | null;
    description: string | null;
    status: string;
    version: number;
    ownerId: string | null;
    ownerName: string | null;
    updatedByName: string | null;
    createdAt: string;
    updatedAt: string;
    /** "ERP 반영함" 표시 시각(0023). NULL = 미반영. */
    erpAppliedAt: string | null;
    /** 표시한 대표 이름. 사용자가 물리 삭제되면 NULL(시각은 남는다). */
    erpAppliedByName: string | null;
    /** "지급 완료" 표시 시각(0025). NULL = 아직 안 나감. */
    paidAt: string | null;
    /** 표시한 사람 이름. 사용자가 물리 삭제되면 NULL(시각은 남는다). */
    paidByName: string | null;
    /** 반복 지급이 깐 계획이면 그 반복(0029). 등록자·관리자에겐 반복 설정으로 가는 길을 보여 준다. */
    recurring: { id: string; scheduleLabel: string; ownerId: string } | null;
  };
  summary: { requestedSum: number; linkCount: number; diff: number };
  links: PlanLinkRow[];
  comments: PlanCommentRow[];
  changeLog: PlanChangeRow[];
  /** 안 본 변경이 없으면 null. 화면은 이걸 보여 준 뒤 본 기록(POST …/seen)을 남긴다. */
  unseen: PlanUnseenChanges | null;
  canEdit: boolean;
  isExecutive: boolean;
}

const iso = (v: Date | string | null): string | null => (v == null ? null : new Date(v).toISOString());

/** 이력 before/after 에 나오는 분류·프로젝트 id 의 이름. 지워진 분류·프로젝트도 이름은 남아 있다. */
async function loadChangeNames(tx: PlanTx, entries: ChangeEntry[]): Promise<Record<string, string>> {
  const ids = new Set<string>();
  const uuid = /^[0-9a-f-]{36}$/i;
  for (const e of entries) {
    for (const side of [e.before, e.after]) {
      const o = (side ?? {}) as Record<string, unknown>;
      for (const key of ["brandId", "projectId"]) {
        const v = o[key];
        if (typeof v === "string" && uuid.test(v)) ids.add(v);
      }
    }
  }
  if (ids.size === 0) return {};
  const list = [...ids];
  const rows = rowsOf<{ id: string; name: string }>(
    await tx.execute(sql`SELECT id, name FROM expenseone.plan_brands WHERE id IN (${sql.join(list.map((i) => sql`${i}::uuid`), sql`, `)})
                         UNION ALL
                         SELECT id, name FROM expenseone.plan_projects WHERE id IN (${sql.join(list.map((i) => sql`${i}::uuid`), sql`, `)})`),
  );
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

async function loadLinks(tx: PlanTx, planId: string, planAmount: number) {
  const rows = rowsOf<{
    id: string;
    expense_id: string | null;
    snapshot_amount: number;
    snapshot_title: string;
    snapshot_due_date: string | null;
    snapshot_submitted_at: Date;
    created_at: Date;
    current_status: string | null;
    current_amount: number | null;
    expense_type: string | null;
    transaction_date: string | null;
  }>(
    await tx.execute(sql`SELECT x.id, x.expense_id, x.snapshot_amount, x.snapshot_title,
                                x.snapshot_due_date::text AS snapshot_due_date,
                                x.snapshot_submitted_at, x.created_at,
                                e.status::text AS current_status, e.amount AS current_amount,
                                e.type::text AS expense_type, e.transaction_date::text AS transaction_date
        FROM expenseone.plan_expense_links x
        LEFT JOIN expenseone.expenses e ON e.id = x.expense_id
       WHERE x.plan_id = ${planId}::uuid AND x.unlinked_at IS NULL
       ORDER BY x.created_at`),
  );
  const base = rows.map((r) => ({
    id: r.id,
    expenseId: r.expense_id,
    snapshotAmount: num(r.snapshot_amount),
    currentAmount: r.current_amount == null ? null : num(r.current_amount),
    currentStatus: r.current_status,
    expenseType: r.expense_type,
    transactionDate: r.transaction_date,
    snapshotTitle: r.snapshot_title,
    snapshotDueDate: r.snapshot_due_date,
    snapshotSubmittedAt: iso(r.snapshot_submitted_at) ?? "",
    createdAt: iso(r.created_at) ?? "",
  }));
  // 차이는 항상 순수 함수로 — 계획 금액 − 활성 스냅샷 합계. 요청이 나중에 바뀌어도 합계는 그대로(결정 1-2).
  const diff = computeLinkDiff(planAmount, base);
  const links: PlanLinkRow[] = diff.links.map((row) => ({
    ...row.link,
    deleted: row.deleted,
    modifiedAfterLink: row.modifiedAfterLink,
    amountDrift: row.amountDrift,
  }));
  return {
    links,
    summary: { requestedSum: diff.requestedSum, linkCount: diff.linkCount, diff: diff.diff },
  };
}

async function loadComments(tx: PlanTx, planId: string, userId: string): Promise<PlanCommentRow[]> {
  const rows = rowsOf<{
    id: string;
    author_id: string | null;
    author_name: string | null;
    body: string;
    created_at: Date;
    edited_at: Date | null;
    deleted_at: Date | null;
  }>(
    await tx.execute(sql`SELECT c.id, c.author_id, u.name AS author_name, c.body,
                                c.created_at, c.edited_at, c.deleted_at
        FROM expenseone.plan_comments c
        LEFT JOIN expenseone.users u ON u.id = c.author_id
       WHERE c.plan_id = ${planId}::uuid
       ORDER BY c.created_at, c.id`),
  );
  return rows.map((r) => ({
    id: r.id,
    authorId: r.author_id,
    authorName: r.author_name,
    body: r.body,
    createdAt: iso(r.created_at) ?? "",
    editedAt: iso(r.edited_at),
    deletedAt: iso(r.deleted_at),
    canEdit: canEditComment({ authorId: r.author_id, deletedAt: r.deleted_at }, userId),
  }));
}

export async function getPlanDetail(actor: PlanActorInput, planId: string): Promise<PlanDetail> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const planAccess = await requirePlanAccess(tx, access, planId, { includeReadOnly: true });

    const row = rowsOf<{
      id: string;
      company_id: string;
      company_name: string;
      company_slug: string;
      project_id: string;
      project_name: string;
      brand_id: string | null;
      brand_name: string | null;
      title: string;
      amount: number;
      planned_date: string;
      date_precision: string;
      vendor_name: string | null;
      description: string | null;
      status: string;
      version: number;
      created_by_id: string | null;
      owner_name: string | null;
      updated_by_name: string | null;
      created_at: Date;
      updated_at: Date;
      erp_applied_at: Date | null;
      erp_applied_by_name: string | null;
      paid_at: Date | null;
      paid_by_name: string | null;
      recurring_id: string | null;
      r_frequency: string | null;
      r_interval_count: number | null;
      r_day_of_month: number | null;
      r_month_of_year: number | null;
      r_weekday: number | null;
      r_owner_id: string | null;
    }>(
      await tx.execute(sql`SELECT p.id, p.company_id, c.name AS company_name, c.slug AS company_slug,
                                  p.project_id, j.name AS project_name, p.brand_id, b.name AS brand_name,
                                  p.title, p.amount, p.planned_date::text AS planned_date, p.date_precision,
                                  p.vendor_name, p.description, p.status, p.version,
                                  p.created_by_id, u.name AS owner_name, w.name AS updated_by_name,
                                  p.created_at, p.updated_at,
                                  p.erp_applied_at, x.name AS erp_applied_by_name,
                                  p.paid_at, pb.name AS paid_by_name,
                                  r.id AS recurring_id, r.frequency AS r_frequency, r.interval_count AS r_interval_count,
                                  r.day_of_month AS r_day_of_month, r.month_of_year AS r_month_of_year,
                                  r.weekday AS r_weekday, r.submitted_by_id AS r_owner_id
          FROM expenseone.cost_plans p
          JOIN expenseone.companies c ON c.id = p.company_id
          JOIN expenseone.plan_projects j ON j.id = p.project_id
          LEFT JOIN expenseone.plan_brands b ON b.id = p.brand_id
          LEFT JOIN expenseone.users u ON u.id = p.created_by_id
          LEFT JOIN expenseone.users w ON w.id = p.updated_by_id
          LEFT JOIN expenseone.users x ON x.id = p.erp_applied_by_id
          LEFT JOIN expenseone.users pb ON pb.id = p.paid_by_id
          LEFT JOIN expenseone.recurring_occurrences ro ON ro.plan_id = p.id
          LEFT JOIN expenseone.recurring_expenses r ON r.id = ro.recurring_expense_id
         WHERE p.id = ${planId}::uuid AND j.deleted_at IS NULL`),
    )[0];
    if (!row) throw new PlanError("NOT_FOUND", "계획을 찾을 수 없습니다.");

    const precision = toDatePrecision(row.date_precision);
    const amount = num(row.amount);
    const { links, summary } = await loadLinks(tx, planId, amount);
    const comments = await loadComments(tx, planId, access.userId);

    // 안 본 변경(0027): 기준 시각은 보드와 같은 식. 이력 줄마다 "새" 표시, 위쪽 요약은 전부.
    const seen = rowsOf<{ threshold: Date; changes: unknown }>(
      await tx.execute(sql`SELECT ${seenThresholdSql(access.userId, sql`${planId}::uuid`)} AS threshold,
                                  ${unseenChangesSql(access.userId, sql`${planId}::uuid`)} AS changes`),
    )[0];
    const seenThreshold = seen?.threshold ? new Date(seen.threshold).getTime() : Number.POSITIVE_INFINITY;
    const unseenEntries = parseChangeEntries(seen?.changes);
    const unseen: PlanUnseenChanges | null =
      unseenEntries.length > 0 ? { entries: unseenEntries, names: await loadChangeNames(tx, unseenEntries) } : null;

    const historyRows = rowsOf<{
      id: string;
      entity_type: string;
      action: string;
      actor_id: string | null;
      actor_name: string | null;
      reason: string | null;
      created_at: Date;
      before_data: unknown;
      after_data: unknown;
    }>(
      await tx.execute(sql`SELECT g.id, g.entity_type, g.action, g.actor_id, a.name AS actor_name,
                                  g.reason, g.created_at, g.before_data, g.after_data
          FROM expenseone.plan_change_log g
          LEFT JOIN expenseone.users a ON a.id = g.actor_id
         WHERE g.plan_id = ${planId}::uuid
           -- 메모 이벤트는 스레드가 이미 보여 준다. 여기 섞이면 LIMIT 10 을 메모가 밀어내
           -- '계획 등록·수정' 이 사라진다(QA D-11).
           AND g.entity_type IN ('plan', 'link')
         ORDER BY g.created_at DESC, g.id DESC
         LIMIT 10`),
    );

    return {
      plan: {
        id: row.id,
        companyId: row.company_id,
        companyName: row.company_name,
        companySlug: row.company_slug,
        projectId: row.project_id,
        projectName: row.project_name,
        brandId: row.brand_id,
        brandName: row.brand_name,
        title: row.title,
        amount,
        plannedDate: row.planned_date,
        datePrecision: precision,
        plannedDateLabel: plannedDateLabel(row.planned_date, precision),
        vendorName: row.vendor_name,
        description: row.description,
        status: row.status,
        version: num(row.version),
        ownerId: row.created_by_id,
        ownerName: row.owner_name,
        updatedByName: row.updated_by_name,
        createdAt: iso(row.created_at) ?? "",
        updatedAt: iso(row.updated_at) ?? "",
        erpAppliedAt: iso(row.erp_applied_at),
        erpAppliedByName: row.erp_applied_by_name,
        paidAt: iso(row.paid_at),
        paidByName: row.paid_by_name,
        recurring:
          row.recurring_id && row.r_frequency && row.r_owner_id
            ? {
                id: row.recurring_id,
                ownerId: row.r_owner_id,
                scheduleLabel: describeSchedule({
                  frequency: row.r_frequency as Schedule["frequency"],
                  intervalCount: num(row.r_interval_count ?? 1),
                  dayOfMonth: row.r_day_of_month,
                  monthOfYear: row.r_month_of_year,
                  weekday: row.r_weekday,
                }),
              }
            : null,
      },
      summary,
      links,
      comments,
      changeLog: historyRows.map((g) => ({
        id: g.id,
        entityType: g.entity_type,
        action: g.action,
        actorId: g.actor_id,
        actorName: g.actor_name,
        reason: g.reason,
        createdAt: iso(g.created_at) ?? "",
        // 메모 이력의 before/after 에는 **원문이 들어 있다**(5절 6). 그대로 내보내면 지우거나 고친 메모의
        // 원래 글이 같은 계획을 볼 수 있는 모든 사람에게 다시 나가 soft delete 가 무의미해진다.
        // 화면(logLine)은 메모 이력에서 라벨과 시각만 쓰므로 통째로 가린다.
        before: g.entity_type === "comment" ? null : g.before_data,
        after: g.entity_type === "comment" ? null : g.after_data,
        isNew: g.actor_id !== access.userId && new Date(g.created_at).getTime() > seenThreshold,
      })),
      unseen,
      canEdit: planAccess.canManage && row.status === "PLANNED",
      isExecutive: access.isExecutive,
    };
  }, { readOnly: true });
}

// --- 메모 ------------------------------------------------------------------------

export async function listComments(actor: PlanActorInput, planId: string): Promise<PlanCommentRow[]> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    await requirePlanAccess(tx, access, planId, { includeReadOnly: true });
    return loadComments(tx, planId, access.userId);
  }, { readOnly: true });
}

export async function createComment(
  actor: PlanActorInput,
  planId: string,
  input: CommentBodyInput,
): Promise<PlanCommentRow[]> {
  const push: { ev: PlanPushEvent | null } = { ev: null };
  const result = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const plan = await requirePlanAccess(tx, access, planId);
    requirePlannedForWrite(plan.status);

    const [created] = await tx
      .insert(planComments)
      .values({ planId, companyId: plan.companyId, authorId: actor.id, body: input.body })
      .returning({ id: planComments.id });

    await logChange(tx, {
      companyId: plan.companyId,
      projectId: plan.projectId,
      planId,
      entityType: "comment",
      entityId: created.id,
      action: "CREATE",
      actorId: actor.id,
      after: { length: input.body.length },
    });
    {
      const fields = await loadPlanFields(tx, planId);
      push.ev = await pushEventFor(tx, "comment_added", actor, plan.projectId, { id: planId, title: fields.title });
    }
    return loadComments(tx, planId, access.userId);
  });
  await dispatchPlanPush(push.ev);
  return result;
}

/** 본인 메모만. 원문은 이력의 before_data 에 남는다(5절 6). */
export async function updateComment(
  actor: PlanActorInput,
  planId: string,
  commentId: string,
  input: CommentBodyInput,
): Promise<PlanCommentRow[]> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const plan = await requirePlanAccess(tx, access, planId);
    requirePlannedForWrite(plan.status);
    const current = await requireOwnComment(tx, planId, commentId, actor.id);

    await tx.execute(sql`UPDATE expenseone.plan_comments
                            SET body = ${input.body}, edited_at = now()
                          WHERE id = ${commentId}::uuid`);
    await logChange(tx, {
      companyId: plan.companyId,
      projectId: plan.projectId,
      planId,
      entityType: "comment",
      entityId: commentId,
      action: "UPDATE",
      actorId: actor.id,
      before: { body: current.body },
      after: { body: input.body },
    });
    return loadComments(tx, planId, access.userId);
  });
}

/** 삭제 = deleted_at + deleted_by_id + body ''(5절 6). 행은 남는다. */
export async function deleteComment(
  actor: PlanActorInput,
  planId: string,
  commentId: string,
): Promise<PlanCommentRow[]> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const plan = await requirePlanAccess(tx, access, planId);
    requirePlannedForWrite(plan.status);
    const current = await requireOwnComment(tx, planId, commentId, actor.id);

    await tx.execute(sql`UPDATE expenseone.plan_comments
                            SET body = '', deleted_at = now(), deleted_by_id = ${actor.id}::uuid
                          WHERE id = ${commentId}::uuid`);
    await logChange(tx, {
      companyId: plan.companyId,
      projectId: plan.projectId,
      planId,
      entityType: "comment",
      entityId: commentId,
      action: "DELETE",
      actorId: actor.id,
      before: { body: current.body },
    });
    return loadComments(tx, planId, access.userId);
  });
}

async function requireOwnComment(
  tx: PlanTx,
  planId: string,
  commentId: string,
  userId: string,
): Promise<{ body: string }> {
  const row = rowsOf<{ author_id: string | null; body: string; deleted_at: Date | null }>(
    await tx.execute(sql`SELECT c.author_id, c.body, c.deleted_at
        FROM expenseone.plan_comments c
       WHERE c.id = ${commentId}::uuid AND c.plan_id = ${planId}::uuid
         FOR UPDATE`),
  )[0];
  if (!row) throw new PlanError("NOT_FOUND", "메모를 찾을 수 없습니다.");
  if (!canEditComment({ authorId: row.author_id, deletedAt: row.deleted_at }, userId)) {
    throw new PlanError("FORBIDDEN", "본인이 쓴 메모만 수정하거나 지울 수 있습니다.");
  }
  return { body: row.body };
}

/** 상세를 열었다 = 그 계획의 변경을 봤다. 이력에는 남기지 않는다(보는 기록이지 변경이 아니다). */
export async function markPlanSeen(actor: PlanActorInput, planId: string): Promise<{ seenAt: string }> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    await requirePlanAccess(tx, access, planId, { includeReadOnly: true });
    const [row] = await tx
      .insert(planSeen)
      .values({ userId: actor.id, planId })
      .onConflictDoUpdate({ target: [planSeen.userId, planSeen.planId], set: { seenAt: sql`now()` } })
      .returning({ seenAt: planSeen.seenAt });
    return { seenAt: iso(row.seenAt) ?? "" };
  });
}

/** 보드의 「모두 확인함」. 지금까지의 변경 표시를 전부 지운다(계획별 기록은 그대로 둬도 된다 — 더 늦은 쪽이 이긴다). */
export async function markAllPlansSeen(actor: PlanActorInput): Promise<{ seenAt: string }> {
  return withPlanTx(async (tx) => {
    const [row] = await tx
      .insert(planSeenAll)
      .values({ userId: actor.id })
      .onConflictDoUpdate({ target: planSeenAll.userId, set: { seenAt: sql`now()` } })
      .returning({ seenAt: planSeenAll.seenAt });
    return { seenAt: iso(row.seenAt) ?? "" };
  });
}

/**
 * 사이드 메뉴 숫자: 나에게 새 소식이 있는 계획 수 = 안 본 변경(추가·수정·취소·연결)이 있거나 안 읽은 메모가 있는 것.
 * 모든 화면에서 불리므로 가볍게 — EXISTS 두 개, 계획 수백 건 규모.
 */
export async function countPlanAttention(actor: PlanActorInput): Promise<number> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const uid = access.userId;
    const rows = rowsOf<{ n: number }>(
      await tx.execute(sql`SELECT count(*)::int AS n
          FROM expenseone.cost_plans p
          JOIN expenseone.plan_projects j ON j.id = p.project_id AND j.deleted_at IS NULL
         WHERE p.deleted_at IS NULL
           AND ${projectReadScopeSql(access, sql`p.project_id`)}
           AND (EXISTS (SELECT 1 FROM expenseone.plan_change_log g
                         WHERE g.plan_id = p.id AND g.entity_type IN ('plan', 'link')
                           AND g.actor_id IS DISTINCT FROM ${uid}::uuid
                           AND g.created_at > ${seenThresholdSql(uid, sql`p.id`)})
                OR EXISTS (SELECT 1 FROM expenseone.plan_comments cm
                             LEFT JOIN expenseone.plan_comment_reads r
                                    ON r.plan_id = cm.plan_id AND r.user_id = ${uid}::uuid
                            WHERE cm.plan_id = p.id AND cm.deleted_at IS NULL
                              AND cm.author_id IS DISTINCT FROM ${uid}::uuid
                              AND cm.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz)))`),
    );
    return num(rows[0]?.n ?? 0);
  }, { readOnly: true });
}

/** 스레드를 열 때 읽음 위치를 올린다. 이력에는 남기지 않는다(감사 대상이 아니다). */
export async function markCommentsRead(actor: PlanActorInput, planId: string): Promise<{ readAt: string }> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    await requirePlanAccess(tx, access, planId, { includeReadOnly: true });
    const [row] = await tx
      .insert(planCommentReads)
      .values({ planId, userId: actor.id })
      .onConflictDoUpdate({
        target: [planCommentReads.planId, planCommentReads.userId],
        set: { lastReadAt: sql`now()` },
      })
      .returning({ lastReadAt: planCommentReads.lastReadAt });
    return { readAt: iso(row.lastReadAt) ?? "" };
  });
}

// --- 비용 연결(입금요청·법카) ------------------------------------------------------

/** 계획에 이을 수 있는 비용 유형. 법카는 2026-10-22 추가 — 카드로 쓴 계획도 실제 쓴 돈과 맞춰 본다. */
export type LinkableExpenseType = "DEPOSIT_REQUEST" | "CORPORATE_CARD";
const LINKABLE_TYPES_SQL = sql`e.type IN ('DEPOSIT_REQUEST', 'CORPORATE_CARD')`;
/** 한 번에 이을 수 있는 최대 건수 = 연결 창 후보 수. zod(validations/plan.ts)와 화면도 같은 값(50). */
export const MAX_LINK_BATCH = 50;

export interface LinkCandidate {
  id: string;
  type: LinkableExpenseType;
  title: string;
  amount: number;
  dueDate: string | null;
  /** 거래일(법카는 사용일). 화면에서 법카 날짜로 보여 준다. */
  transactionDate: string;
  status: string;
  submitterName: string | null;
  createdAt: string;
}

/**
 * (f) 연결 후보. 같은 법인의 KRW 입금요청·법카 중 반려·취소가 아니고 **아직 연결되지 않은** 것만.
 * MEMBER 는 본인이 제출한 비용만 본다 — 이건 권한 근거가 아니라 **연결 범위**다(5절 7).
 * 법카가 입금요청보다 훨씬 많아(60일 약 5배) kind 로 한쪽만 볼 수 있게 한다.
 */
export async function listLinkCandidates(
  actor: PlanActorInput,
  planId: string,
  q?: string,
  kind?: "deposit" | "card",
): Promise<{ candidates: LinkCandidate[]; hasMore: boolean }> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const plan = await requirePlanAccess(tx, access, planId);
    const canLinkAll = canLinkAllCompanyRequests(access);
    const pattern = q ? containsPattern(q) : null;
    // 자동 등록 법카는 제목이 가맹점명이라, 직접 고친 제목과 가맹점명 둘 다에서 찾는다.
    const search = pattern ? sql` AND (e.title ILIKE ${pattern} OR e.merchant_name ILIKE ${pattern})` : sql``;

    const typeFilter =
      kind === "deposit"
        ? sql`e.type = 'DEPOSIT_REQUEST'`
        : kind === "card"
          ? sql`e.type = 'CORPORATE_CARD'`
          : LINKABLE_TYPES_SQL;

    const rows = rowsOf<{
      id: string;
      type: LinkableExpenseType;
      title: string;
      amount: number;
      due_date: string | null;
      transaction_date: string;
      status: string;
      submitter_name: string | null;
      created_at: Date;
    }>(
      await tx.execute(sql`SELECT e.id, e.type::text AS type, e.title, e.amount, e.due_date::text AS due_date,
                                  e.transaction_date::text AS transaction_date,
                                  e.status::text AS status, u.name AS submitter_name, e.created_at
          FROM expenseone.expenses e
          LEFT JOIN expenseone.users u ON u.id = e.submitted_by_id
         WHERE ${typeFilter} AND e.status NOT IN ('REJECTED', 'CANCELLED')
           AND e.currency = 'KRW' AND e.company_id = ${plan.companyId}::uuid
           AND (${canLinkAll}::boolean OR e.submitted_by_id = ${access.userId}::uuid)
           AND NOT EXISTS (SELECT 1 FROM expenseone.plan_expense_links x
                            WHERE x.expense_id = e.id AND x.unlinked_at IS NULL)${search}
         ORDER BY (e.type = 'DEPOSIT_REQUEST') DESC,
                  CASE WHEN e.type = 'CORPORATE_CARD' THEN e.transaction_date END DESC NULLS LAST,
                  e.created_at DESC, e.id
         LIMIT ${MAX_LINK_BATCH + 1}`),
    );
    // 입금요청을 먼저(건수가 적고 원래 연결 대상), 법카는 사용일 최신순. 한 건 더 읽어 잘렸는지 알린다.
    const candidates = rows.slice(0, MAX_LINK_BATCH).map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      amount: num(r.amount),
      dueDate: r.due_date,
      transactionDate: r.transaction_date,
      status: r.status,
      submitterName: r.submitter_name,
      createdAt: iso(r.created_at) ?? "",
    }));
    return { candidates, hasMore: rows.length > MAX_LINK_BATCH };
  }, { readOnly: true });
}

export interface LinkSuggestion extends LinkCandidate {
  /** 요청의 기준 날짜 — 기일 → 거래일 → 제출일(KST) 순으로 있는 것. "YYYY-MM-DD" */
  refDate: string;
  score: number;
  /** 예정일과의 차이(일). 요청이 더 늦으면 양수. 날짜를 못 읽으면 null. */
  dateDiffDays: number | null;
  reasons: Array<"date" | "amount" | "title">;
}

/**
 * 자동 연결 **제안** — 잇지는 않는다(클릭이 있어야 (g) 가 돈다). 후보 범위는 (f) 와 같고
 * (같은 법인·KRW·반려·취소 아님·아직 어느 계획에도 이어지지 않음·MEMBER 는 본인 제출분),
 * 날짜가 ±45일 안이거나 금액이 0.8~1.25배인 것만 넓게 골라 온 뒤 순수 함수로 점수를 매겨 5건.
 * 취소·마감된 계획엔 제안하지 않는다(연결 자체가 409).
 * 제안은 **입금요청만** — 법카는 건수가 많고 소액이라 날짜만 맞는 카드가 제안을 덮는다. 법카는 연결 창에서 고른다.
 */
export async function listLinkSuggestions(actor: PlanActorInput, planId: string): Promise<LinkSuggestion[]> {
  return withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const plan = await requirePlanAccess(tx, access, planId);
    if (plan.status !== "PLANNED") return [];
    const fields = await loadPlanFields(tx, planId);
    const canLinkAll = canLinkAllCompanyRequests(access);

    const rows = rowsOf<{
      id: string;
      title: string;
      amount: number;
      due_date: string | null;
      transaction_date: string;
      ref_date: string;
      status: string;
      submitter_name: string | null;
      created_at: Date;
    }>(
      await tx.execute(sql`SELECT e.id, e.title, e.amount, e.due_date::text AS due_date,
                                  e.transaction_date::text AS transaction_date,
                                  coalesce(e.due_date, e.transaction_date,
                                           (e.created_at AT TIME ZONE 'Asia/Seoul')::date)::text AS ref_date,
                                  e.status::text AS status, u.name AS submitter_name, e.created_at
          FROM expenseone.expenses e
          LEFT JOIN expenseone.users u ON u.id = e.submitted_by_id
         WHERE e.type = 'DEPOSIT_REQUEST' AND e.status NOT IN ('REJECTED', 'CANCELLED')
           AND e.currency = 'KRW' AND e.company_id = ${plan.companyId}::uuid
           AND (${canLinkAll}::boolean OR e.submitted_by_id = ${access.userId}::uuid)
           AND NOT EXISTS (SELECT 1 FROM expenseone.plan_expense_links x
                            WHERE x.expense_id = e.id AND x.unlinked_at IS NULL)
           AND (abs(coalesce(e.due_date, e.transaction_date, (e.created_at AT TIME ZONE 'Asia/Seoul')::date)
                    - ${fields.plannedDate}::date) <= ${SUGGEST_DATE_WINDOW_DAYS}::int
                OR (e.amount >= ${fields.amount}::numeric * ${SUGGEST_AMOUNT_MIN_RATIO}::numeric
                    AND e.amount <= ${fields.amount}::numeric * ${SUGGEST_AMOUNT_MAX_RATIO}::numeric))
         ORDER BY e.created_at DESC
         LIMIT 200`),
    );

    const ranked = rankSuggestions(
      { amount: fields.amount, plannedDate: fields.plannedDate, title: fields.title },
      rows.map((r) => ({
        id: r.id,
        amount: num(r.amount),
        date: r.ref_date,
        title: r.title,
        row: r,
      })),
    );
    return ranked.map(({ candidate, score, dateDiffDays, reasons }) => ({
      id: candidate.id,
      type: "DEPOSIT_REQUEST" as const,
      title: candidate.title,
      amount: candidate.amount,
      dueDate: candidate.row.due_date,
      transactionDate: candidate.row.transaction_date,
      status: candidate.row.status,
      submitterName: candidate.row.submitter_name,
      createdAt: iso(candidate.row.created_at) ?? "",
      refDate: candidate.date,
      score,
      dateDiffDays: Number.isNaN(dateDiffDays) ? null : dateDiffDays,
      reasons,
    }));
  }, { readOnly: true });
}

/**
 * (g) 연결 만들기 — 한 문장. 스냅샷 값은 **이 SELECT 에서만** 온다(클라이언트가 보내는 건 expense_id 뿐).
 * 여러 건을 한 트랜잭션으로 잇는다(법카 여러 장을 한 계획에). 자격이 없거나 이미 이어진 건은 건너뛰고
 * skipped 로 센다 — 동시에 다른 사람이 이은 건은 부분 UNIQUE 에서 DO NOTHING 으로 빠진다.
 * 알림은 묶어서 한 번만 보낸다(카드 11장이면 11번 울리지 않게).
 */
export async function linkExpenses(
  actor: PlanActorInput,
  planId: string,
  expenseIds: string[],
): Promise<{ linkIds: string[]; skipped: number }> {
  const ids = [...new Set(expenseIds)];
  if (ids.length === 0 || ids.length > MAX_LINK_BATCH) {
    throw new PlanError("VALIDATION_ERROR", `한 번에 1~${MAX_LINK_BATCH}건까지 연결할 수 있습니다.`);
  }
  const push: { ev: PlanPushEvent | null } = { ev: null };
  const result = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const plan = await requirePlanAccess(tx, access, planId);
    requirePlannedForWrite(plan.status);
    const canLinkAll = canLinkAllCompanyRequests(access);

    let rows: Array<{ id: string; expense_id: string; snapshot_amount: number; snapshot_title: string }>;
    try {
      rows = rowsOf<{ id: string; expense_id: string; snapshot_amount: number; snapshot_title: string }>(
        await tx.execute(sql`INSERT INTO expenseone.plan_expense_links
            (plan_id, company_id, expense_id, snapshot_amount, snapshot_currency, snapshot_amount_original,
             snapshot_title, snapshot_due_date, snapshot_company_id, snapshot_submitted_at, linked_by_id)
          SELECT p.id, p.company_id, e.id, e.amount, e.currency, e.amount_original,
                 e.title, e.due_date, e.company_id, e.created_at, ${actor.id}::uuid
            FROM expenseone.cost_plans p
            JOIN expenseone.expenses e ON e.company_id = p.company_id
           WHERE p.id = ${planId}::uuid
             AND e.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
             AND ${LINKABLE_TYPES_SQL} AND e.status NOT IN ('REJECTED', 'CANCELLED')
             AND e.currency = 'KRW'
             AND (${canLinkAll}::boolean OR e.submitted_by_id = ${access.userId}::uuid)
           ORDER BY e.created_at, e.id
          ON CONFLICT (expense_id) WHERE expense_id IS NOT NULL AND unlinked_at IS NULL DO NOTHING
          RETURNING id, expense_id, snapshot_amount, snapshot_title`),
      );
    } catch (err) {
      throw asConflict(err, "이미 계획에 연결된 비용입니다.");
    }
    if (rows.length === 0) {
      // 한 건도 못 이었다 — 이유를 하나로 말해 준다(이미 이어짐이 하나라도 있으면 409, 아니면 404).
      // 범위(같은 법인·본인 것) 밖 건은 세지 않는다 — 남의 비용이 어딘가에 이어졌는지 409/404 로 새지 않게(예전 단건과 같다).
      const taken = rowsOf<{ n: number }>(
        await tx.execute(sql`SELECT count(*)::int AS n FROM expenseone.plan_expense_links x
                              JOIN expenseone.expenses e ON e.id = x.expense_id
                             WHERE x.unlinked_at IS NULL
                               AND x.expense_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
                               AND e.company_id = ${plan.companyId}::uuid AND ${LINKABLE_TYPES_SQL}
                               AND (${canLinkAll}::boolean OR e.submitted_by_id = ${access.userId}::uuid)`),
      )[0];
      if ((taken?.n ?? 0) > 0) throw new PlanError("CONFLICT", "이미 계획에 연결된 비용입니다.");
      throw new PlanError("NOT_FOUND", "연결할 수 있는 비용이 아닙니다.");
    }

    for (const created of rows) {
      await logChange(tx, {
        companyId: plan.companyId,
        projectId: plan.projectId,
        planId,
        entityType: "link",
        entityId: created.id,
        action: "LINK",
        actorId: actor.id,
        after: {
          expenseId: created.expense_id,
          snapshotAmount: num(created.snapshot_amount),
          snapshotTitle: created.snapshot_title,
        },
      });
    }
    {
      const fields = await loadPlanFields(tx, planId);
      push.ev = await pushEventFor(tx, "link_added", actor, plan.projectId, { id: planId, title: fields.title });
      push.ev.count = rows.length;
    }
    return { linkIds: rows.map((r) => r.id), skipped: ids.length - rows.length };
  });
  await dispatchPlanPush(push.ev);
  return result;
}

/** 한 건 잇기(기존 API·연결 제안). 못 이으면 404/409 를 그대로 던진다. */
export async function linkExpense(
  actor: PlanActorInput,
  planId: string,
  expenseId: string,
): Promise<{ linkId: string }> {
  const { linkIds } = await linkExpenses(actor, planId, [expenseId]);
  return { linkId: linkIds[0] };
}

/** 해제는 소프트(unlinked_at + unlinked_by_id). 스냅샷 행은 남는다. */
export async function unlinkExpense(
  actor: PlanActorInput,
  planId: string,
  linkId: string,
): Promise<{ linkId: string }> {
  const push: { ev: PlanPushEvent | null } = { ev: null };
  const result = await withPlanTx(async (tx) => {
    const access = await loadAccess(tx, actorAccess(actor));
    const plan = await requirePlanAccess(tx, access, planId);
    // 연결과 같은 규칙(QA D-07): 취소·마감된 계획은 잠긴다. 스냅샷 합계가 뒤에서 바뀌면 안 된다.
    requirePlannedForWrite(plan.status);

    const row = rowsOf<{ id: string; expense_id: string | null; snapshot_amount: number }>(
      await tx.execute(sql`UPDATE expenseone.plan_expense_links x
                              SET unlinked_at = now(), unlinked_by_id = ${actor.id}::uuid
                            WHERE x.id = ${linkId}::uuid AND x.plan_id = ${planId}::uuid
                              AND x.unlinked_at IS NULL
                        RETURNING x.id, x.expense_id, x.snapshot_amount`),
    )[0];
    if (!row) throw new PlanError("NOT_FOUND", "연결을 찾을 수 없습니다.");

    await logChange(tx, {
      companyId: plan.companyId,
      projectId: plan.projectId,
      planId,
      entityType: "link",
      entityId: row.id,
      action: "UNLINK",
      actorId: actor.id,
      before: { expenseId: row.expense_id, snapshotAmount: num(row.snapshot_amount) },
    });
    {
      const fields = await loadPlanFields(tx, planId);
      push.ev = await pushEventFor(tx, "link_removed", actor, plan.projectId, { id: planId, title: fields.title });
    }
    return { linkId: row.id };
  });
  await dispatchPlanPush(push.ev);
  return result;
}
