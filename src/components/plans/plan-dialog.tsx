"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { CalendarIcon, Plus, Repeat } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { CompanyPillGroup } from "@/components/companies/company-pill-group";
import { PLAN_AMOUNT_MAX } from "@/lib/validations/plan";
import type { OcrFields, OcrResult } from "@/lib/ocr/types";
import type { FileWithPreview } from "@/lib/validations/expense-form";
import { PLAN_EVIDENCE_PICK_MAX, planPrefillFromOcr, uploadPlanEvidence } from "@/lib/plans/evidence-ui";
import {
  MONTH_PART_LABEL,
  MONTH_PARTS,
  isMonthPart,
  monthPartOfDay,
  normalizePlannedDate,
  type DatePrecision,
  type MonthPart,
} from "@/lib/plans/diff";
import { nextRunAfter } from "@/lib/recurring-schedule";
import type { BrandOption, CompanyOption, ProjectSummary } from "@/services/plan.service";
import { fromISODate, jsonBody, planFetch, toISODate } from "./plan-client";
import { PlanEvidencePicker } from "./plan-evidence-picker";
import { useSubmitLock } from "./use-submit-lock";

// ---------------------------------------------------------------------------
// 계획 추가·수정 다이얼로그. 취소(=status CANCELLED)도 여기서 한다 — 계획을 지우는 길은 없다.
// 카드 메뉴의 '삭제'도 이 취소 흐름이다(initialMode="cancel" 로 확인 화면부터 연다).
//
// 선택지(법인·프로젝트·분류)는 **열릴 때 직접 받아 온다.** 보드가 가진 목록은 화면 필터가
// 걸린 범위라서, 다이얼로그에서 다른 법인을 고르는 순간 그 법인의 프로젝트·분류가 비어 보인다.
//
// "분류" = plan_brands. 표·API 이름은 brand 그대로 두고 화면 말만 바꿨다(제품 개발·마케팅 같은 하위 카테고리).
// ---------------------------------------------------------------------------

/** 분류 미지정(공통). Select 는 빈 문자열을 값으로 쓸 수 없어 따로 표식을 둔다. */
const BRAND_NONE = "__none__";

export interface PlanEditTarget {
  id: string;
  version: number;
  companyId: string;
  companyName: string;
  projectId: string;
  brandId: string | null;
  /** 저장된 분류 이름. 비활성 분류는 목록에 없으므로 이 값으로 표시한다. */
  brandName: string | null;
  title: string;
  amount: number;
  plannedDate: string;
  datePrecision: DatePrecision;
  vendorName: string | null;
  description: string | null;
  status: string;
}

/** 반복 개월 수 범위("N개월 동안"). */
const REPEAT_MONTHS_MIN = 2;
const REPEAT_MONTHS_MAX = 36;

/** 월 단위 정밀도일 때 반복 기준일(구간 끝날). 말일은 31 → 짧은 달은 서버가 말일로 당긴다. */
const MONTH_PART_DAY: Record<MonthPart, number> = {
  MONTH_EARLY: 10,
  MONTH_MID: 20,
  MONTH: 31,
};

/** 월 구간 버튼 아래 작은 글씨. */
const MONTH_PART_RANGE: Record<MonthPart, string> = {
  MONTH_EARLY: "1~10일",
  MONTH_MID: "11~20일",
  MONTH: "21일~말일",
};

interface PlanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 주면 수정 모드. 법인은 바꿀 수 없다(서버가 company_id 를 받지 않는다). */
  plan?: PlanEditTarget | null;
  /** 추가 모드에서 처음 고를 법인. 보드 필터가 걸려 있으면 그 법인. */
  defaultCompanyId?: string;
  /** 추가 모드에서 처음 고를 프로젝트(서랍의 '계획 추가'). defaultCompanyId 와 같은 법인이어야 한다. */
  defaultProjectId?: string;
  /** 수정 모드에서 취소 확인 화면부터 열기(카드 메뉴의 '삭제'). */
  initialMode?: "edit" | "cancel";
  /** 저장·취소 뒤. 기본은 화면 새로고침. */
  onSaved?: () => void;
}

interface Options {
  companies: CompanyOption[];
  projects: ProjectSummary[];
  brands: BrandOption[];
  isExecutive: boolean;
}

function formatAmountInput(digits: string): string {
  if (digits === "") return "";
  return Number(digits).toLocaleString("ko-KR");
}

export function PlanDialog({
  open,
  onOpenChange,
  plan = null,
  defaultCompanyId,
  defaultProjectId,
  initialMode = "edit",
  onSaved,
}: PlanDialogProps) {
  const router = useRouter();

  const [options, setOptions] = useState<Options | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [saving, setSaving] = useState(false);
  // 같은 틱의 두 번째 클릭을 막는다(QA D-04). saving 은 화면용, 이 잠금이 실제 문지기다.
  const withLock = useSubmitLock();

  // 처음 값은 **prop 에서 바로** 읽는다. 이 다이얼로그는 열릴 때 마운트되므로(PlanCreateButton·상세 화면)
  // 열 때마다 새 인스턴스다 — 지난 입력을 지우는 effect 가 필요 없고, 남은 값으로 엉뚱한 계획을
  // 저장하는 사고도 구조적으로 막힌다.
  const [companyId, setCompanyId] = useState(plan?.companyId ?? defaultCompanyId ?? "");
  const [projectId, setProjectId] = useState(plan?.projectId ?? defaultProjectId ?? "");
  const [brandId, setBrandId] = useState<string>(plan?.brandId ?? BRAND_NONE);
  const [title, setTitle] = useState(plan?.title ?? "");
  const [amountText, setAmountText] = useState(plan ? plan.amount.toLocaleString("ko-KR") : "");
  const [date, setDate] = useState<Date | undefined>(
    plan ? fromISODate(plan.plannedDate) : undefined,
  );
  const [precision, setPrecision] = useState<DatePrecision>(plan?.datePrecision ?? "DAY");
  const [vendorName, setVendorName] = useState(plan?.vendorName ?? "");
  const [description, setDescription] = useState(plan?.description ?? "");
  const [dateOpen, setDateOpen] = useState(false);

  // 매달 반복(새로 만들기 전용)
  const [repeat, setRepeat] = useState(false);
  const [repeatEnds, setRepeatEnds] = useState<"NONE" | "MONTHS">("NONE");
  const [repeatMonthsText, setRepeatMonthsText] = useState("12");
  const [requestMode, setRequestMode] = useState<"REMIND" | "NONE">("REMIND");

  const [newBrand, setNewBrand] = useState<string | null>(null);
  const [addingBrand, setAddingBrand] = useState(false);
  const [cancelMode, setCancelMode] = useState(plan !== null && initialMode === "cancel");
  /** 카드 메뉴의 '삭제'로 들어왔으면 그 말을 그대로 쓴다 — 실제로 하는 일(취소 상태)은 같다. */
  const deleteWording = initialMode === "cancel";
  const [cancelReason, setCancelReason] = useState("");

  // 서류(새로 만들 때만). 읽은 값은 **빈 칸이거나 서류가 직접 넣은 값일 때만** 칸에 넣는다 — 사람이 친 값은 덮지 않는다.
  const [evidenceFiles, setEvidenceFiles] = useState<FileWithPreview[]>([]);
  const [fillNote, setFillNote] = useState<string | null>(null);
  const evidenceFilesRef = useRef<FileWithPreview[]>([]);
  const ocrFieldsRef = useRef<Map<string, OcrFields>>(new Map());
  const autoRef = useRef<{ amount: string | null; vendor: string | null; date: string | null }>({ amount: null, vendor: null, date: null });
  const fieldsRef = useRef({ amountText, vendorName, date });
  useEffect(() => {
    fieldsRef.current = { amountText, vendorName, date };
  });

  // 선택지(법인·프로젝트·분류)는 마운트될 때 한 번.
  useEffect(() => {
    let alive = true;
    void Promise.all([
      planFetch<{ projects: ProjectSummary[]; companies: CompanyOption[]; isExecutive: boolean }>(
        "/api/plans/projects",
      ),
      planFetch<{ brands: BrandOption[] }>("/api/plans/brands"),
    ]).then(([projectsRes, brandsRes]) => {
      if (!alive) return;
      setLoadingOptions(false);
      if (!projectsRes.ok) {
        toast.error(projectsRes.message);
        return;
      }
      setOptions({
        companies: projectsRes.data.companies,
        projects: projectsRes.data.projects,
        brands: brandsRes.ok ? brandsRes.data.brands : [],
        isExecutive: projectsRes.data.isExecutive,
      });
    });
    return () => {
      alive = false;
    };
  }, []);

  /**
   * 참여 중인 프로젝트가 모두 한 법인이면 그 법인이 기본값이다. 첫 출시 대상은 KRW 3법인이라
   * "법인이 하나뿐"인 경우는 없고, 법인 필터는 대표에게만 보여 defaultCompanyId 도 대개 비어 있다 —
   * 그대로 두면 일반 참여자는 **늘 미선택으로 열려** 프로젝트·분류 칸이 비활성으로 죽어 보인다.
   */
  const soleProjectCompanyId = useMemo(() => {
    const ids = new Set((options?.projects ?? []).map((p) => p.companyId));
    return ids.size === 1 ? [...ids][0] : "";
  }, [options]);

  // 상태를 따로 맞추지 않고 **읽는 자리에서 정한다** — 상태를 고치는 effect 를 하나 더 두면
  // 열릴 때마다 렌더가 한 번 더 돌고, 사용자가 고른 값을 덮어쓸 위험이 생긴다.
  // 프로젝트만 받았을 때(헤더의 '계획 추가' + projectId 필터)는 그 프로젝트의 법인을 역추적한다(QA D2-04).
  const defaultProjectCompanyId = useMemo(
    () => (defaultProjectId ? (options?.projects.find((p) => p.id === defaultProjectId)?.companyId ?? "") : ""),
    [options, defaultProjectId],
  );

  const activeCompanyId =
    companyId ||
    defaultProjectCompanyId ||
    (options?.companies.length === 1 ? options.companies[0].id : "") ||
    soleProjectCompanyId;

  const projectsInCompany = useMemo(
    () => (options?.projects ?? []).filter((p) => p.companyId === activeCompanyId),
    [options, activeCompanyId],
  );
  const brandsInCompany = useMemo(
    () => (options?.brands ?? []).filter((b) => b.companyId === activeCompanyId),
    [options, activeCompanyId],
  );

  const handleCompanyChange = useCallback((next: string) => {
    setCompanyId(next);
    // 프로젝트·분류는 법인에 매인다. 남겨 두면 법인이 어긋난 채로 저장 버튼이 눌린다.
    setProjectId("");
    setBrandId(BRAND_NONE);
    setNewBrand(null);
  }, []);

  const amount = Number(amountText.replace(/[^\d]/g, "") || "0");

  /** 붙어 있는 서류에서 읽은 값을 빈 칸에만 넣는다. */
  const applyEvidencePrefill = useCallback(() => {
    const list = evidenceFilesRef.current
      .map((f) => ocrFieldsRef.current.get(f.id))
      .filter((x): x is OcrFields => !!x);
    const prefill = planPrefillFromOcr(list);
    const cur = fieldsRef.current;
    const auto = autoRef.current;
    const filled: string[] = [];
    if (prefill.amount != null) {
      const text = prefill.amount.toLocaleString("ko-KR");
      if (cur.amountText === "" || cur.amountText === auto.amount) {
        auto.amount = text;
        setAmountText(text);
        filled.push("금액");
      }
    }
    if (prefill.vendorName && (cur.vendorName === "" || cur.vendorName === auto.vendor)) {
      auto.vendor = prefill.vendorName.slice(0, 200);
      setVendorName(auto.vendor);
      filled.push("거래처");
    }
    if (prefill.date && (!cur.date || (auto.date && toISODate(cur.date) === auto.date))) {
      auto.date = prefill.date;
      setDate(fromISODate(prefill.date));
      filled.push("예정일");
    }
    if (filled.length > 0) {
      const docs = prefill.amountCount > 1 && filled.includes("금액") ? ` (서류 ${prefill.amountCount}장 합계)` : "";
      setFillNote(`서류에서 ${filled.join("·")}을 채웠어요${docs} · 맞는지 확인해주세요`);
    }
  }, []);

  const handleEvidenceFiles = useCallback((next: FileWithPreview[]) => {
    evidenceFilesRef.current = next;
    setEvidenceFiles(next);
    // 빠진 서류의 읽은 값은 버린다
    for (const id of [...ocrFieldsRef.current.keys()]) {
      if (!next.some((f) => f.id === id)) ocrFieldsRef.current.delete(id);
    }
  }, []);

  const handleEvidenceRead = useCallback(
    (fileId: string, result: OcrResult) => {
      if (!evidenceFilesRef.current.some((f) => f.id === fileId)) return;
      ocrFieldsRef.current.set(fileId, result.fields);
      applyEvidencePrefill();
    },
    [applyEvidencePrefill],
  );

  /**
   * 분류 트리거 라벨. 목록에서 못 찾았는데 brandId 가 남아 있으면 **'공통'이라고 적으면 안 된다** —
   * 화면은 비워졌다고 말하고 저장은 그 분류를 그대로 유지해 상세와 어긋난다(비활성 분류).
   */
  const projectLabel = projectsInCompany.find((p) => p.id === projectId)?.name;

  const brandLabel =
    brandsInCompany.find((b) => b.id === brandId)?.name ??
    (brandId !== BRAND_NONE && plan?.brandName ? `${plan.brandName} (비활성)` : "공통");

  const handleAddBrand = useCallback(
    () =>
      withLock(async () => {
        const name = (newBrand ?? "").trim();
        if (!name || !activeCompanyId) return;
        setAddingBrand(true);
        const res = await planFetch<{ brand: BrandOption }>(
          "/api/plans/brands",
          jsonBody({ companyId: activeCompanyId, name }),
        );
        setAddingBrand(false);
        if (!res.ok) {
          toast.error(res.message);
          return;
        }
        const brand = res.data.brand;
        setOptions((prev) => (prev ? { ...prev, brands: [...prev.brands, brand] } : prev));
        setBrandId(brand.id);
        setNewBrand(null);
        toast.success(`'${brand.name}' 분류를 추가했습니다.`);
      }),
    [withLock, newBrand, activeCompanyId],
  );

  const finish = useCallback(
    (message: string) => {
      toast.success(message);
      onOpenChange(false);
      if (onSaved) onSaved();
      else router.refresh();
    },
    [onOpenChange, onSaved, router],
  );

  const handleSubmit = useCallback(
    () =>
      withLock(async () => {
        if (!activeCompanyId) return toast.error("법인을 선택해주세요.");
        if (!projectId) return toast.error("프로젝트를 선택해주세요.");
        if (!title.trim()) return toast.error("제목을 입력해주세요.");
        if (amount <= 0) return toast.error("금액을 입력해주세요.");
        if (amount > PLAN_AMOUNT_MAX) return toast.error("금액이 너무 큽니다.");
        if (!date) return toast.error("예정일을 선택해주세요.");

        const shared = {
          projectId,
          title: title.trim(),
          amount,
          plannedDate: toISODate(date),
          datePrecision: precision,
          brandId: brandId === BRAND_NONE ? null : brandId,
          vendorName: vendorName.trim() || null,
          description: description.trim() || null,
        };

        if (!plan && repeat) {
          const startsOn = normalizePlannedDate(shared.plannedDate, precision);
          if (!startsOn) return toast.error("예정일을 확인해주세요.");
          const dayOfMonth = isMonthPart(precision) ? MONTH_PART_DAY[precision] : date.getDate();
          let endsOn: string | null = null;
          if (repeatEnds === "MONTHS") {
            const n = Number(repeatMonthsText);
            if (!Number.isInteger(n) || n < REPEAT_MONTHS_MIN || n > REPEAT_MONTHS_MAX) {
              return toast.error(`개월 수는 ${REPEAT_MONTHS_MIN}~${REPEAT_MONTHS_MAX} 사이로 적어주세요.`);
            }
            let cur = startsOn;
            for (let i = 0; i < n - 1; i++) {
              cur = nextRunAfter({ frequency: "MONTHLY", intervalCount: 1, dayOfMonth }, cur);
            }
            endsOn = cur;
          }

          setSaving(true);
          const rres = await planFetch<{
            planSync?: { created?: number; skipped?: string; error?: string } | null;
          }>("/api/recurring-expenses", {
            ...jsonBody({
              title: shared.title,
              amount,
              currency: "KRW",
              companyId: activeCompanyId,
              planProjectId: projectId,
              planBrandId: shared.brandId,
              planDatePrecision: precision,
              frequency: "MONTHLY",
              dayOfMonth,
              startsOn,
              endsOn,
              requestMode,
              ...(shared.vendorName ? { accountHolder: shared.vendorName } : {}),
              ...(shared.description ? { description: shared.description } : {}),
            }),
          });
          setSaving(false);
          if (!rres.ok) {
            toast.error(rres.message);
            return;
          }
          const sync = rres.data?.planSync;
          if (sync && "error" in sync && sync.error) {
            toast.warning(sync.error);
          } else if (sync && "skipped" in sync && sync.skipped) {
            toast.warning(sync.skipped);
          }
          finish(`매달 반복으로 ${sync?.created ?? 0}건 깔았어요`);
          return;
        }

        setSaving(true);
        const res = plan
          ? await planFetch<{ id: string; version: number }>(`/api/plans/items/${plan.id}`, {
              ...jsonBody({ version: plan.version, ...shared }),
              method: "PATCH",
            })
          : await planFetch<{ id: string }>(
              "/api/plans/items",
              jsonBody({ companyId: activeCompanyId, ...shared }),
            );
        setSaving(false);

        if (!res.ok) {
          toast.error(res.message);
          // 낙관적 잠금에 걸렸으면 화면의 version 이 이미 옛것이다. 다시 읽어 와야 다음 시도가 통한다.
          if (res.code === "CONFLICT") router.refresh();
          return;
        }
        // 서버는 바뀐 칸이 없으면 version 을 올리지 않는다(no-op). "수정했습니다" 라고 하지 않는다(QA D2-09).
        if (plan && "version" in res.data && res.data.version === plan.version) {
          toast.info("바뀐 내용이 없습니다.");
          onOpenChange(false);
          return;
        }
        // 계획은 이미 만들어졌다. 서류가 못 올라가도 계획은 그대로 두고 상세에서 다시 올리게 안내한다.
        if (!plan && evidenceFiles.length > 0 && "id" in res.data) {
          setSaving(true);
          const up = await uploadPlanEvidence(
            res.data.id,
            evidenceFiles.map((f) => ({ file: f.file, documentType: f.documentType })),
          );
          setSaving(false);
          if (!up.ok) {
            toast.warning(
              `계획은 추가했어요. 서류는 ${up.uploaded > 0 ? `${up.uploaded}개만 올라가고 나머지는 ` : ""}올리지 못했어요${up.message ? ` (${up.message})` : ""}. 계획 상세에서 서류를 다시 추가해주세요.`,
            );
          }
        }
        finish(plan ? "계획을 수정했습니다." : "계획을 추가했습니다.");
      }),
    [
      withLock, activeCompanyId, projectId, title, amount, date, precision, brandId, vendorName,
      description, plan, router, finish, onOpenChange, repeat, repeatEnds, repeatMonthsText, requestMode,
      evidenceFiles,
    ],
  );

  const handleCancelPlan = useCallback(
    () =>
      withLock(async () => {
        if (!plan) return;
        setSaving(true);
        const res = await planFetch<{ id: string; version: number }>(
          `/api/plans/items/${plan.id}/cancel`,
          jsonBody({ version: plan.version, reason: cancelReason.trim() || null }),
        );
        setSaving(false);
        if (!res.ok) {
          toast.error(res.message);
          if (res.code === "CONFLICT") router.refresh();
          return;
        }
        finish(deleteWording ? "계획을 삭제했습니다(취소 상태로 보관)." : "계획을 취소했습니다.");
      }),
    [withLock, plan, cancelReason, router, finish, deleteWording],
  );

  const monthMode = isMonthPart(precision);
  const dateLabel = !date
    ? monthMode
      ? "달 선택"
      : "날짜 선택"
    : monthMode
      ? `${date.getMonth() + 1}월 ${MONTH_PART_LABEL[precision]}`
      : format(date, "yyyy.MM.dd", { locale: ko });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-lg max-h-[86dvh] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle className="text-headline text-[var(--apple-label)]">
            {cancelMode ? (deleteWording ? "계획 삭제" : "계획 취소") : plan ? "계획 수정" : "계획 추가"}
          </DialogTitle>
        </DialogHeader>

        {cancelMode ? (
          <div className="space-y-3">
            <p className="text-footnote text-[var(--apple-secondary-label)] break-keep">
              {deleteWording ? "삭제한" : "취소한"} 계획은 보드와 합계에서 빠지지만 완전히 지워지지는 않습니다(상태:
              취소됨). 필터의 &lsquo;취소 포함&rsquo;을 켜면 다시 볼 수 있고, 사유와 이력도 그대로 남습니다.
              되살리려면 새 계획을 만들어야 합니다.
            </p>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="plan-cancel-reason" className="text-footnote text-[var(--apple-secondary-label)]">
                사유 <span className="font-normal">(선택)</span>
              </Label>
              <Textarea
                id="plan-cancel-reason"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                maxLength={1000}
                placeholder="왜 취소하는지 적어 두면 이력에 남습니다"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* 법인 */}
            <div className="flex flex-col gap-1.5">
              <Label className="text-footnote text-[var(--apple-secondary-label)]">법인</Label>
              {plan ? (
                <p className="text-subheadline text-[var(--apple-label)]">{plan.companyName}</p>
              ) : loadingOptions || !options ? (
                <div className="h-9 w-48 rounded-full bg-[var(--apple-tertiary-system-fill)] animate-pulse" />
              ) : (
                <CompanyPillGroup
                  options={options.companies.map((c) => ({ key: c.id, label: c.name }))}
                  value={activeCompanyId}
                  onChange={handleCompanyChange}
                  ariaLabel="법인 선택"
                />
              )}
            </div>

            {/* 프로젝트 */}
            <div className="flex flex-col gap-1.5">
              <Label className="text-footnote text-[var(--apple-secondary-label)]">프로젝트</Label>
              <Select
                value={projectId || null}
                onValueChange={(v) => setProjectId(v ? String(v) : "")}
                disabled={!activeCompanyId || projectsInCompany.length === 0}
              >
                <SelectTrigger
                  className="w-full data-[size=default]:h-11"
                  // aria-label 은 접근 가능한 이름을 통째로 덮어쓴다. 현재 선택을 라벨에 함께 넣지 않으면
                  // 스크린 리더가 무엇이 골라져 있는지 읽지 못한다(company-pill-group.tsx 와 같은 이유).
                  aria-label={`프로젝트 선택: ${projectLabel ?? "미선택"}`}
                >
                  <SelectValue placeholder="프로젝트 선택">{projectLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {projectsInCompany.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {activeCompanyId && !loadingOptions && projectsInCompany.length === 0 && (
                <p className="text-caption1 text-[var(--apple-secondary-label)]">
                  이 법인에 참여 중인 프로젝트가 없습니다. 먼저 프로젝트를 만들어주세요.
                </p>
              )}
            </div>

            {/* 분류 */}
            <div className="flex flex-col gap-1.5">
              <Label className="text-footnote text-[var(--apple-secondary-label)]">
                분류 <span className="font-normal">(선택)</span>
              </Label>
              <Select value={brandId} onValueChange={(v) => v && setBrandId(String(v))} disabled={!activeCompanyId}>
                <SelectTrigger className="w-full data-[size=default]:h-11" aria-label={`분류 선택: ${brandLabel}`}>
                  <SelectValue placeholder="공통">{brandLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={BRAND_NONE}>공통</SelectItem>
                  {brandsInCompany.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {/* 인라인 분류 추가 — 대표만 */}
              {options?.isExecutive && activeCompanyId && (
                newBrand === null ? (
                  <button
                    type="button"
                    onClick={() => setNewBrand("")}
                    className="self-start inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-caption1 text-[var(--apple-blue)] hover:bg-[var(--apple-blue)]/10 transition-colors"
                  >
                    <Plus className="size-3" aria-hidden="true" />
                    새 분류
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <Input
                      className="h-11"
                      value={newBrand}
                      onChange={(e) => setNewBrand(e.target.value)}
                      maxLength={100}
                      placeholder="새 분류 이름 (예: 제품 개발, 마케팅)"
                      aria-label="새 분류 이름"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleAddBrand();
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleAddBrand()}
                      disabled={addingBrand || !newBrand.trim()}
                    >
                      {addingBrand ? "추가 중" : "추가"}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setNewBrand(null)}>
                      취소
                    </Button>
                  </div>
                )
              )}
            </div>

            {/* 서류 — 새로 만들 때만. 반복 계획은 회차마다 따로 만들어져 여기서는 올리지 않는다 */}
            {!plan && !repeat && (
              <div className="flex flex-col gap-1.5">
                <Label className="text-footnote text-[var(--apple-secondary-label)]">
                  서류 <span className="font-normal">(선택)</span>
                </Label>
                <p className="text-caption1 text-[var(--apple-secondary-label)] break-keep">
                  견적서·계약서가 있으면 미리 올려 두세요. 금액·거래처·날짜를 읽어서 빈 칸에 채워 드려요.
                </p>
                <PlanEvidencePicker
                  files={evidenceFiles}
                  onFilesChange={handleEvidenceFiles}
                  maxFiles={PLAN_EVIDENCE_PICK_MAX}
                  onDocumentRead={handleEvidenceRead}
                  disabled={saving}
                />
                {fillNote && (
                  <p role="status" className="text-caption1 text-[var(--apple-blue)] break-keep">
                    {fillNote}
                  </p>
                )}
              </div>
            )}

            {/* 제목 */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="plan-title" className="text-footnote text-[var(--apple-secondary-label)]">
                제목
              </Label>
              <Input
                id="plan-title"
                className="h-11"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                placeholder="예) 9월 인플루언서 캠페인"
              />
            </div>

            {/* 금액 */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="plan-amount" className="text-footnote text-[var(--apple-secondary-label)]">
                금액
              </Label>
              <div className="relative">
                <Input
                  id="plan-amount"
                  value={amountText}
                  inputMode="numeric"
                  placeholder="0"
                  className="h-11 pr-10 tabular-nums"
                  onChange={(e) =>
                    setAmountText(formatAmountInput(e.target.value.replace(/[^\d]/g, "").slice(0, 10)))
                  }
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-[var(--apple-secondary-label)]">
                  원
                </span>
              </div>
            </div>

            {/* 예정일 + 월 단위 토글 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-footnote text-[var(--apple-secondary-label)]">예정일</Label>
                <div
                  className="inline-flex rounded-full border border-[var(--glass-border)] bg-[var(--apple-system-grouped-background)] p-1"
                  role="radiogroup"
                  aria-label="날짜 단위"
                >
                  {(["DAY", "MONTH"] as const).map((unit) => {
                    const active = unit === "DAY" ? !monthMode : monthMode;
                    return (
                      <button
                        key={unit}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => {
                          if (unit === "DAY") setPrecision("DAY");
                          // 월 단위로 바꿀 때는 고른 날이 속한 구간(초·중순·말)에서 시작한다.
                          else if (!monthMode) setPrecision(date ? monthPartOfDay(date.getDate()) : "MONTH");
                        }}
                        className={cn(
                          // 44px 터치 타깃(DESIGN.md, QA D-08). 컨테이너 p-1 을 더하면 필 높이 52px.
                          "min-h-11 rounded-full px-4 text-caption1 font-medium transition-all duration-200",
                          active
                            ? "bg-[var(--apple-blue)] text-white shadow-[0_1px_4px_rgba(0,122,255,0.25)]"
                            : "text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)]",
                        )}
                      >
                        {unit === "DAY" ? "일 단위" : "월 단위"}
                      </button>
                    );
                  })}
                </div>
              </div>
              <Popover open={dateOpen} onOpenChange={setDateOpen}>
                <PopoverTrigger
                  className={cn(
                    "flex h-11 w-full items-center justify-start gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] px-3 text-sm transition-colors hover:bg-[rgba(0,0,0,0.03)] dark:hover:bg-[rgba(255,255,255,0.05)]",
                    !date && "text-[var(--apple-secondary-label)]",
                  )}
                  aria-label={`예정일: ${dateLabel}`}
                >
                  <CalendarIcon className="size-4 text-[var(--apple-secondary-label)]" aria-hidden="true" />
                  <span className="tabular-nums">{dateLabel}</span>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={date}
                    onSelect={(d) => {
                      setDate(d ?? undefined);
                      setDateOpen(false);
                    }}
                    locale={ko}
                  />
                </PopoverContent>
              </Popover>
              {monthMode && (
                <>
                  <div
                    className="grid grid-cols-3 rounded-full border border-[var(--glass-border)] bg-[var(--apple-system-grouped-background)] p-1"
                    role="radiogroup"
                    aria-label="월 구간"
                  >
                    {MONTH_PARTS.map((part) => (
                      <button
                        key={part}
                        type="button"
                        role="radio"
                        aria-checked={precision === part}
                        onClick={() => setPrecision(part)}
                        className={cn(
                          "flex min-h-11 flex-col items-center justify-center rounded-full px-2 leading-tight transition-all duration-200",
                          precision === part
                            ? "bg-[var(--apple-blue)] text-white shadow-[0_1px_4px_rgba(0,122,255,0.25)]"
                            : "text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)]",
                        )}
                      >
                        <span className="text-caption1 font-medium">{MONTH_PART_LABEL[part]}</span>
                        <span className={cn("text-caption2", precision === part ? "text-white/80" : "")}>
                          {MONTH_PART_RANGE[part]}
                        </span>
                      </button>
                    ))}
                  </div>
                  <p className="text-caption1 text-[var(--apple-secondary-label)]">
                    달력에서는 달만 고르면 됩니다. 저장하면 구간의 끝날(10일·20일·말일)로 잡히고, 화면에는 &lsquo;10월 초&rsquo;처럼 보입니다.
                  </p>
                </>
              )}
            </div>

            {/* 거래처 */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="plan-vendor" className="text-footnote text-[var(--apple-secondary-label)]">
                거래처 <span className="font-normal">(선택)</span>
              </Label>
              <Input
                id="plan-vendor"
                className="h-11"
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                maxLength={200}
                placeholder="예) 한아원 스튜디오"
              />
            </div>

            {/* 매달 반복 — 새로 만들 때만 */}
            {!plan && (
              <div className="flex flex-col gap-3 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] p-3">
                <button
                  type="button"
                  role="switch"
                  aria-checked={repeat}
                  onClick={() => setRepeat((v) => !v)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 text-left"
                >
                  <span className="inline-flex items-center gap-2 text-subheadline text-[var(--apple-label)]">
                    <Repeat className="size-4 text-[var(--apple-secondary-label)]" aria-hidden="true" />
                    매달 반복
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "relative h-7 w-12 shrink-0 rounded-full transition-colors",
                      repeat ? "bg-[var(--apple-blue)]" : "bg-[var(--apple-tertiary-system-fill)]",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-0.5 size-6 rounded-full bg-white shadow transition-all",
                        repeat ? "left-[22px]" : "left-0.5",
                      )}
                    />
                  </span>
                </button>
                {repeat && (
                  <div className="space-y-3">
                    <div className="flex flex-col gap-1.5">
                      <Label className="text-footnote text-[var(--apple-secondary-label)]">끝</Label>
                      <div
                        className="grid grid-cols-2 rounded-full border border-[var(--glass-border)] bg-[var(--apple-system-grouped-background)] p-1"
                        role="radiogroup"
                        aria-label="반복 끝"
                      >
                        {(
                          [
                            ["NONE", "끝 없음"],
                            ["MONTHS", "N개월 동안"],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            role="radio"
                            aria-checked={repeatEnds === key}
                            onClick={() => setRepeatEnds(key)}
                            className={cn(
                              "min-h-11 rounded-full px-3 text-caption1 font-medium transition-all duration-200",
                              repeatEnds === key
                                ? "bg-[var(--apple-blue)] text-white shadow-[0_1px_4px_rgba(0,122,255,0.25)]"
                                : "text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)]",
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {repeatEnds === "MONTHS" && (
                        <div className="relative">
                          <Input
                            value={repeatMonthsText}
                            inputMode="numeric"
                            aria-label="반복 개월 수"
                            className="h-11 pr-16 tabular-nums"
                            onChange={(e) => setRepeatMonthsText(e.target.value.replace(/[^\d]/g, "").slice(0, 2))}
                          />
                          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-[var(--apple-secondary-label)]">
                            개월 동안
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label className="text-footnote text-[var(--apple-secondary-label)]">입금요청</Label>
                      <div className="flex flex-col gap-2" role="radiogroup" aria-label="입금요청 방식">
                        {(
                          [
                            ["REMIND", "날짜가 되면 입금요청 올리라고 알림 받기"],
                            ["NONE", "입금요청 없이 계획에만"],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            role="radio"
                            aria-checked={requestMode === key}
                            onClick={() => setRequestMode(key)}
                            className={cn(
                              "min-h-11 rounded-xl border px-3 py-2 text-left text-caption1 transition-colors break-keep",
                              requestMode === key
                                ? "border-[var(--apple-blue)] bg-[var(--apple-blue)]/10 text-[var(--apple-label)]"
                                : "border-[var(--glass-border)] text-[var(--apple-secondary-label)]",
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <p className="text-caption1 text-[var(--apple-secondary-label)] break-keep">
                      고른 예정일부터 3달 뒤까지 회차마다 미리 깔리고, 매일 아침 다음 달이 이어서 깔려요.
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* 설명 */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="plan-desc" className="text-footnote text-[var(--apple-secondary-label)]">
                설명 <span className="font-normal">(선택)</span>
              </Label>
              <Textarea
                id="plan-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={4000}
                placeholder="무엇에 쓰는 돈인지 적어 두세요"
              />
            </div>
          </div>
        )}

        <DialogFooter className="sm:justify-between">
          {/* 취소(계획 폐기)는 수정 모드에서만, 예정 상태일 때만 */}
          {plan && !cancelMode && plan.status === "PLANNED" ? (
            <Button
              type="button"
              variant="destructive"
              size="lg"
              onClick={() => setCancelMode(true)}
              disabled={saving}
            >
              계획 취소
            </Button>
          ) : (
            <span className="hidden sm:block" />
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={() => (cancelMode ? setCancelMode(false) : onOpenChange(false))}
              disabled={saving}
            >
              {cancelMode ? "돌아가기" : "닫기"}
            </Button>
            <Button
              type="button"
              size="lg"
              variant={cancelMode ? "destructive" : "default"}
              onClick={() => void (cancelMode ? handleCancelPlan() : handleSubmit())}
              disabled={saving || (!cancelMode && (loadingOptions || !options))}
            >
              {saving ? "저장 중..." : cancelMode ? (deleteWording ? "삭제하기" : "계획 취소하기") : plan ? "저장" : "추가"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// 버튼 + 다이얼로그를 한 덩어리로. 서버 컴포넌트(보드·빈 상태)에서 바로 쓴다.
// ---------------------------------------------------------------------------

export function PlanCreateButton({
  label = "계획 추가",
  defaultCompanyId,
  defaultProjectId,
  variant = "default",
  size = "lg",
  openOnMount = false,
}: {
  label?: string;
  defaultCompanyId?: string;
  defaultProjectId?: string;
  variant?: "default" | "outline";
  size?: "lg" | "sm";
  /** /plans?new=1 로 들어왔을 때 — 처음 한 번 열고 주소에서 new 를 지운다(새로고침해도 다시 열리지 않게). */
  openOnMount?: boolean;
}) {
  const [open, setOpen] = useState(openOnMount);
  useEffect(() => {
    if (!openOnMount) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("new");
    const qs = params.toString();
    // 쿼리만 지운다 — router.replace 는 서버 컴포넌트를 다시 불러온다.
    window.history.replaceState(null, "", qs ? `/plans?${qs}` : "/plans");
    // 마운트 때 한 번만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant}
        className={size === "sm" ? "min-h-11" : undefined}
        onClick={() => setOpen(true)}
      >
        <Plus className="size-4" aria-hidden="true" />
        {label}
      </Button>
      {open && (
        <PlanDialog
          open
          onOpenChange={setOpen}
          defaultCompanyId={defaultCompanyId}
          defaultProjectId={defaultProjectId}
        />
      )}
    </>
  );
}
