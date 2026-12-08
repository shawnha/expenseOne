import { billLine, type PurchaseBilling } from "../../lib/purchase-billing";
import type { VatMode } from "../../lib/utils/vat";

export interface PurchaseLine {
  pharmacyName: string;
  pharmacyBizNo: string;
  /** 사용자가 친 금액. vatMode에 따라 총액이거나 공급가액이다. */
  amount: string;
  vatMode: VatMode;
  purchaseItems: string;
}

export interface PurchaseFieldValues {
  isPurchase: boolean;
  lines: PurchaseLine[];
}

function digitsOnly(v: string) {
  return v.replace(/\D/g, "");
}

/** 제출 payload로 변환. 체크가 꺼져 있으면 줄은 보내지 않는다. */
export function toPurchasePayload(v: PurchaseFieldValues, billing: PurchaseBilling) {
  if (!v.isPurchase) return { isPurchase: false };
  return {
    isPurchase: true,
    purchaseLines: v.lines
      // 완전히 빈 줄은 무시한다 — 「약국 추가」를 눌렀다가 안 채운 경우.
      .filter((l) => l.pharmacyName.trim() || digitsOnly(l.amount))
      .map((l) => {
        // 화면과 저장이 같은 규칙을 쓰도록 billLine을 그대로 통과시킨다.
        const b = billLine(l, v.lines.length, billing);
        return {
          pharmacyName: l.pharmacyName.trim(),
          pharmacyBizNo: l.pharmacyBizNo.trim() || null,
          supplyAmount: b.supply,
          vatAmount: b.vat,
          purchaseItems: l.purchaseItems.trim() || null,
        };
      }),
  };
}
