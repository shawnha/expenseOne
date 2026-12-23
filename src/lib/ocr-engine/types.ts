/**
 * 증빙 OCR — 서버(/api/ocr)와 화면이 같이 쓰는 계약.
 * 결과는 저장하지 않는다. 화면이 빈 칸을 채우거나 경고를 띄우는 데만 쓴다.
 */

/** 문서 종류 (모델이 고르는 값) */
export const OCR_DOC_TYPES = [
  "카드전표/영수증",
  "견적서",
  "청구서/인보이스",
  "거래명세서",
  "통장사본",
  "사업자등록증",
  "신분증",
  "세금계산서",
  "기타",
] as const;
export type OcrDocType = (typeof OCR_DOC_TYPES)[number];

/** 이미지를 시계 방향으로 몇 도 돌려야 글자가 바로 서는지 */
export type OcrPurpose = "tax-invoice" | "settlement" | "utility-bill";

export type OcrRotation = 0 | 90 | 180 | 270;

export interface OcrFields {
  docType: OcrDocType;
  /** 돈을 받는 쪽 상호 (우리 회사 아님) */
  merchantName: string | null;
  /** 문서의 최종 합계. KRW는 원, 외화는 그 통화 단위(USD 22.5 → 22.5) */
  totalAmount: number | null;
  /** totalAmount가 부가세 포함 금액인지 — "no"면 VAT 별도 금액만 적힌 문서 */
  amountIncludesVat: "yes" | "no" | "unknown";
  /**
   * 공급가액·부가세가 따로 적혀 있으면 각각 (없으면 null). 모델 출력 이름은 supply_amount / vat_amount.
   * 화면은 이 둘로 입금요청 폼의 부가세 방식(별도/포함)을 맞춰 넣는다.
   */
  supplyAmount: number | null;
  vatAmount: number | null;
  /** ISO 통화 코드 (KRW, USD …) */
  currency: string | null;
  /** 문서의 대표 날짜 YYYY-MM-DD */
  date: string | null;
  bankName: string | null;
  accountHolder: string | null;
  /** 문서 표기 그대로 (하이픈 포함) */
  accountNumber: string | null;
  cardLast4: string | null;
  confidence: "high" | "medium" | "low";
  /** 특이사항 한 줄 (손글씨, 여러 금액 중 고른 근거 등) */
  note: string;
  /**
   * 브랜드 정산서 OCR(purpose=settlement)에서만. 정산서는 「정산 금액」과 실제 「지급 금액」이 다를 수 있어
   * (선급금 차감·세금계산서 금액 기준 지급 등) 지급 금액을 따로 읽는다. 계좌는 끝자리만 적힌 경우가 많다.
   */
  settlement?: {
    supplierName: string | null;
    /** 공급하는 자 사업자등록번호, 숫자 10자리로 정리. 못 읽으면 null */
    supplierBizNo: string | null;
    /** 실제로 이체할 금액(원). 없으면 null */
    payoutAmount: number | null;
    /** 정산 대상 월 YYYY-MM */
    settlementMonth: string | null;
    /** 계좌번호가 끝자리만 보이면 그 숫자 */
    accountTail: string | null;
  };
  /** 전기요금 고지서의 납부 정보. 계좌는 고지서에 실제로 적힌 은행·번호 조합만. */
  utilityBill?: {
    kind: "single" | "multiple" | "unclear";
    location: string | null;
    billingMonth: string | null;
    dueDate: string | null;
    accounts: { bankName: string; accountNumber: string; accountHolder: string | null }[];
  };
  /** 발행 요청용 OCR에서만 추출한 공급받는 자와 계산서 내용. */
  taxInvoice?: {
    buyerName: string | null;
    buyerBizNo: string | null;
    buyerCeo: string | null;
    buyerEmail: string | null;
    buyerAddress: string | null;
    items: string | null;
    supplyDate: string | null;
  };
}

export interface OcrResult {
  fields: OcrFields;
  /** 원본에서 바로 세우려고 돌린 각도 (PDF는 항상 0) */
  rotation: OcrRotation;
  /**
   * 서버가 이미지를 바꿨을 때만(회전했거나 HEIC를 JPEG로 바꿨을 때) 바뀐 JPEG를 base64로 돌려준다.
   * 화면은 이 이미지로 첨부 파일을 바꿔 끼운다 — 저장되는 사진도 바로 선다.
   */
  imageJpegBase64: string | null;
}

/** POST /api/ocr 응답 — 성공 { data: OcrResult }, 실패 { error: { code, message } } */
export type OcrResponse = { data: OcrResult };

/** 요청 본문 상한. Vercel 함수 요청 본문 한도(4.5MB)보다 여유 있게 */
export const OCR_MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/** OCR에 보낼 수 있는 형식 */
export const OCR_ACCEPTED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "application/pdf",
] as const;

/** 기능이 꺼져 있을 때(키 없음) 서버가 돌려주는 오류 코드 — 화면은 조용히 건너뛴다 */
export const OCR_DISABLED_CODE = "OCR_DISABLED";
