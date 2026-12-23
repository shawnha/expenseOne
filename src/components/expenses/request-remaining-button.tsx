"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface RequestRemainingButtonProps {
  expenseId: string;
  className?: string;
  delegated?: boolean;
}

export function RequestRemainingButton({ expenseId, className, delegated = false }: RequestRemainingButtonProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);

  const handleClick = async () => {
    if (isLoading) return;

    setIsLoading(true);
    try {
      const response = await fetch(`/api/expenses/${expenseId}/request-remaining`, {
        method: "POST",
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => null);
        throw new Error(errorData?.error?.message || "후지급 요청에 실패했습니다.");
      }

      toast.success("후지급 요청이 완료되었습니다.");
      router.refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "후지급 요청에 실패했습니다."
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Button
      onClick={handleClick}
      disabled={isLoading}
      className={cn("rounded-full bg-[var(--apple-blue)] hover:bg-[color-mix(in_srgb,var(--apple-blue)_85%,black)] text-white text-sm font-medium", className)}
    >
      {isLoading ? (
        <>
          <Loader2 className="size-4 animate-spin" />
          요청 중...
        </>
      ) : (
        delegated ? "후지급 요청 대행" : "후지급 요청"
      )}
    </Button>
  );
}
