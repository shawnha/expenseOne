"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface CloseRemainingButtonProps {
  expenseId: string;
  remainingAmount: number;
  /** 은행에서 잔금 출금을 찾았으면 그 날(YYYY-MM-DD) */
  bankDate?: string | null;
  className?: string;
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/**
 * 관리자: 잔금을 「이미 나감」으로 닫는다. 작성자 후지급 요청을 기다리지 않는다.
 * 잔금을 다른 입금요청으로 따로 냈거나 은행에서 나간 게 보일 때. 알림은 보내지 않는다.
 */
export function CloseRemainingButton({ expenseId, remainingAmount, bankDate, className }: CloseRemainingButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/expenses/${expenseId}/close-remaining`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message || "잔금을 닫지 못했어요.");
      }
      toast.success("잔금을 지급 완료로 표시했어요.");
      setOpen(false);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "잔금을 닫지 못했어요.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => setOpen(true)}
        disabled={loading}
        className={cn("rounded-full text-sm font-medium", className)}
      >
        잔금 지급 완료로 표시
      </Button>
      <Dialog open={open} onOpenChange={(v) => !loading && setOpen(v)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>잔금 {remainingAmount.toLocaleString("ko-KR")}원을 지급 완료로 표시할까요?</DialogTitle>
            <DialogDescription className="break-keep">
              {bankDate
                ? `은행 기록에 ${md(bankDate)} 잔금 출금이 있어요. `
                : "은행 기록에서 잔금 출금을 찾지 못했어요. 다른 입금요청으로 따로 냈다면 표시해도 돼요. "}
              작성자의 후지급 요청 없이 닫고, 알림·Slack 은 보내지 않아요. 돈을 보내는 버튼이 아니에요.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={loading} className="rounded-full">
              취소
            </Button>
            <Button type="button" onClick={submit} disabled={loading} className="rounded-full">
              {loading && <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />}
              지급 완료로 표시
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
