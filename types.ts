
export type HardcodedBusinessId = '안군농원' | '조에';
export type BusinessId = HardcodedBusinessId | (string & {});

export interface BusinessInfo {
  displayName: string;
  shortName: string;
  senderName: string;
  phone: string;
  address: string;
  themeColor?: string;
  buttonColor?: string;
  bank?: string; // 'woori' | 'hana'
}

export const BUSINESS_INFO: Record<HardcodedBusinessId, BusinessInfo> = {
  '안군농원': {
    displayName: '안군농원',
    shortName: '안군',
    senderName: '안군농원',
    phone: '01042626343',
    address: '제주도',
  },
  '조에': {
    displayName: '조에농원',
    shortName: '조에',
    senderName: '조에농원',
    phone: '010944963434',
    address: '',
  },
};

// ===== 동적 사업자 런타임 레지스트리 =====
// useBusinessList hook이 Firestore에서 로드한 동적 사업자를 여기에 등록
const _dynamicBusinessRegistry: Record<string, BusinessInfo> = {};

export function registerDynamicBusiness(id: string, info: BusinessInfo): void {
  _dynamicBusinessRegistry[id] = info;
}

export function unregisterDynamicBusiness(id: string): void {
  delete _dynamicBusinessRegistry[id];
}

/** 지금 앱에 올라와 있는 사업자 id 전부 (하드코딩 + 동적) */
export function getRegisteredBusinessIds(): string[] {
  return [...new Set([...Object.keys(BUSINESS_INFO), ...Object.keys(_dynamicBusinessRegistry)])];
}

/** 하드코딩 + 동적 사업자 통합 조회. 못 찾으면 undefined */
export function getBusinessInfo(id: string): BusinessInfo | undefined {
  return (BUSINESS_INFO as Record<string, BusinessInfo>)[id] || _dynamicBusinessRegistry[id];
}

export interface ProductPricing {
  supplyPrice: number;
  displayName: string; // 업체 품목명 (매칭용)
  orderFormName?: string; // 발주서생성용 품목명 (비어있으면 displayName 사용)
  siteProductName?: string; // 사이트용 (매칭용) - 구 aliases 대체
  sellingPrice?: number; // 판매가
  margin?: number; // 마진
  shippingCost?: number; // 배송비 (1회, 선택)
  orderSplitCount?: number; // 발주 분할 수 (예: 5 → 1kg x 5행 생성)
  splitMode?: 'row' | 'quantity'; // 분할 방식: row=행 분할(기본), quantity=수량 변환(1행 유지, 수량 증가)
  aliases?: string[]; // 하위 호환성 위해 유지 (삭제 예정이지만 에러 방지)
}

export const ORDER_FORM_FIELD_TYPES = [
  { key: 'recipientName',    label: '받는사람이름' },
  { key: 'recipientPhone',   label: '받는사람전화번호' },
  { key: 'recipientZipcode', label: '우편번호' },
  { key: 'recipientAddress', label: '받는사람주소' },
  { key: 'deliveryMessage',  label: '배송메시지' },
  { key: 'productName',      label: '상품명' },
  { key: 'qty',              label: '수량' },
  { key: 'orderNumber',      label: '주문번호' },
  { key: 'senderName',       label: '보내는사람이름' },
  { key: 'senderPhone',      label: '보내는사람전화번호' },
  { key: 'senderAddress',    label: '보내는사람주소' },
  { key: 'empty',            label: '비워둠' },
] as const;

export type OrderFormFieldKey = typeof ORDER_FORM_FIELD_TYPES[number]['key'];

export const VENDOR_INVOICE_FIELD_TYPES = [
  { key: 'orderNumber',    label: '주문번호' },
  { key: 'trackingNumber', label: '송장번호' },
  { key: 'recipientName',  label: '받는분' },
  { key: 'recipientPhone', label: '연락처' },
  { key: 'productName',    label: '상품명' },
  { key: 'empty',          label: '비워둠' },
] as const;

export type VendorInvoiceFieldKey = typeof VENDOR_INVOICE_FIELD_TYPES[number]['key'];

/** 업체 예수금(예치금/선수금) 입금 내역 1건. amount는 충전(+) 또는 수동조정(±). */
export interface CompanyDeposit {
  id: string;
  date: string;     // 입금일 YYYY-MM-DD (이 날짜부터 정산액이 차감됨)
  amount: number;   // 입금액(원). 음수면 차감 조정
  memo?: string;
}

export type OrderMethod = 'email' | 'admin' | 'kakao';
export const ORDER_METHODS: { key: OrderMethod; label: string }[] = [
  { key: 'email', label: '이메일' },
  { key: 'admin', label: '어드민' },
  { key: 'kakao', label: '카톡' },
];
/** 업체 발주방식 — 직접 정한 값, 없으면 이메일 주소가 있으면 email */
export function getOrderMethod(config?: CompanyConfig): OrderMethod | undefined {
  if (!config) return undefined;
  return config.orderMethod ?? (config.email?.trim() ? 'email' : undefined);
}

export interface CompanyConfig {
  phone?: string;
  email?: string;        // 발주서 전송용 수신 이메일 (여러 개면 콤마로 구분)
  emailSubject?: string; // 발주서 메일 제목 (비우면 기본 제목). {업체}{날짜}{차수}{건수}{사업자} 치환
  emailBody?: string;    // 발주서 메일 본문 (비우면 기본 문구). {업체}{날짜}{차수}{건수}{사업자} 치환
  orderMethod?: OrderMethod; // 발주방식 — 주문서 패널에서 업체를 이 기준으로 묶어 보여줌 (비우면 이메일 있으면 email)
  invoiceWaitDays?: number; // 발주 후 영업일로 이만큼 지나도 송장이 없으면 주문서 패널에 빨간색 (비우면 2일)
  deliveryMessage?: string; // 발주서 배송메시지 — 적으면 발주서 생성 시 배송메시지 열을 고객 메시지 대신 이 문구로 채움
  courierName?: string;  // 택배사명 (예: 우체국, CJ 대한통운, 롯데택배)
  deposits?: CompanyDeposit[]; // 예수금(예치금) 입금 내역 — 정산 총합계가 여기서 차감됨
  depositDisabled?: boolean; // 예치금 사용 안 함 — 정산요약 '남은 예치금'·원장 차감·입금목록 경고 모두 끔 (과거 기록은 보존)
  bankName?: string;
  accountNumber?: string;
  orderFormHeaders?: string[]; // 발주서 헤더
  orderFormFieldMap?: string[]; // 발주서 필드 매핑 (orderFormHeaders와 1:1 대응)
  orderFormFixedValues?: Record<string, string>; // 발주서 고정값 (열 인덱스 → 고정 텍스트). 값이 있으면 필드 매핑 대신 이 값이 출력됨.
  orderFormFilename?: string; // 발주서 양식 파일명
  invoiceHeaders?: string[]; // 송장 헤더
  invoiceFilename?: string; // 송장 양식 파일명
  vendorInvoiceHeaders?: string[]; // 업체 송장파일 헤더 (입력 양식)
  vendorInvoiceFieldMap?: string[]; // 업체 송장파일 필드 매핑 (주문번호/송장번호 위치)
  vendorInvoiceMatchKey?: string; // 업체 송장 매칭 키 (기본: 'orderNumber')
  deadline?: string; // 마감 시간 (예: "09:00")
  groupColIdx?: number; // 매칭 열 (마스터발주서 열 번호, 0부터. 비우면 10=K열 등록상품명)
  qtyRowMode?: 'split' | 'merge'; // 구매수(W열) 처리: split=수량만큼 행 나누기(기본), merge=1행에 수량 표기
  mergeSameOrder?: boolean; // 주문번호 합치기: 같은 주문번호 행을 1행으로 (켜면 qtyRowMode는 무시하고 수량 합산)
  autoConsolidate?: boolean; // 주문 자동 합산 (같은 수취인의 소량 주문을 큰 단위로 변환)
  shippingSettlementSplit?: boolean; // 배송지정산분리 (정산요약을 품목구매/택배로 분리 표시, 자동합산 시 택배 수량은 합산 후 박스 수 기준)
  keywords?: string[]; // 매칭 키워드 (엑셀 그룹컬럼 매칭용)
  memo?: string; // 업체 영구 메모 (발주서 다운로드 시 팝업으로 표시)
  products: {
    [productKey: string]: ProductPricing;
  };
}

export type PricingConfig = Record<string, CompanyConfig>;

export type AnalysisResult = {
  [productKey: string]: {
    count: number;
    totalPrice: number;
  };
};

export interface ExcludedOrder {
  companyName: string;
  recipientName: string;
  productName: string;
  phone: string;
  orderNumber: string;
  qty?: number;
  groupName?: string;
  realShip?: boolean; // 실배: 발주서에서 안 빠지고 실제 배송되는 가구매 (마진에서만 뺌)
}

export interface UnmatchedOrder {
  companyName: string;
  recipientName: string;
  productName: string;
  phone: string;
  orderNumber: string;
  qty?: number;
}

export interface ManualOrder {
  id: string;
  companyName: string;
  recipientName: string;
  phone: string;
  address: string;
  productName: string;
  qty: number;
  memo?: string;
  productKey?: string; // 이미 매칭된 품목 키가 있으면 이름 재매칭 없이 바로 사용 (예: CS 재배송 발주 추가)
  csRecordId?: string; // 통합CS접수에서 재배송 발주로 추가된 경우, 원본 CS 기록 id (발주서 초기화 시 CS를 대기로 되돌리기 위한 역추적용)
  regularCustomerId?: string; // 단골 서비스로 추가된 경우, 해당 단골 id (알림창에 '서비스 추가됨' 표시용)
  redirectKey?: string; // 단골 대신 보내기로 다른 사업자에서 넘어온 주문 (보낸사업자|주문번호)
  redirectFrom?: string; // 넘겨 준 사업자 표시명
  isSample?: boolean; // 샘플: 발주는 나가지만 매출현황 마진에서 뺀다
}

export type ProcessingStatus = 'idle' | 'processing' | 'success' | 'error';

export interface SalesRecord {
  date: string; // YYYY-MM-DD
  company: string;
  product: string;
  count: number;
  supplyPrice: number;
  totalPrice: number;
  margin?: number;
  isAdjustment?: boolean; // 정산요약 추가/차감(sessionAdjustments)에서 생성된 항목 — 판매추이엔 숨기고 반품 탭에만 노출
}

export interface DepositRecord {
  bankName: string;
  accountNumber: string;
  amount: number;
  label?: string;
  company?: string;
}

export interface MarginRecord {
  registeredName: string; // 등록상품명
  productName: string;    // 품목명
  count: number;          // 수량
  sellingPrice: number;   // 판매가
  supplyPrice: number;    // 공급가
  marginPerUnit: number;  // 마진(개당)
  totalMargin: number;    // 총마진
  company?: string;       // 업체명 (부분 저장 merge용)
}

export interface ReturnRecord {
  id?: string;            // 고유 id (저장 시 중복 병합 방지용, 없으면 레거시 데이터)
  company: string;       // 업체명
  productKey: string;    // 품목 키
  productName: string;   // 품목명
  registeredName?: string; // 등록상품명
  count: number;         // 반품 수량
  marginPerUnit: number; // 개당 마진
  totalMargin: number;   // 총 반품 마진 (음수)
  memo?: string;         // 반품 사유
  orderDate?: string;    // 주문 날짜 (YYYY-MM-DD)
  type?: '반품' | '광고비' | '슬롯' | 'CS환불'; // 품목별관리 구분 (없으면 반품)
  csRecordId?: string;   // 연결된 CsRecord.id (CS환불 - 수정/삭제 시 반품기록 재계산용)
  bankName?: string;      // 계좌이체용 은행명 (입력 시 입금목록에 자동 반영)
  accountNumber?: string; // 계좌이체용 계좌번호 (입력 시 입금목록에 자동 반영)
  depositTransferId?: string; // 연동된 manualTransfer id (삭제 시 입금목록도 함께 제거)
}

export interface CsRecord {
  id: string;
  orderNumber: string;
  recipientName: string;
  company: string;
  productKey?: string;
  productName?: string;
  reason: string;        // 접수사유 (업체전송 시 사용)
  deductionReason?: string; // 차감사유 (업체 정산 추가/차감 라벨에 "이름 차감사유"로 사용)
  vendorMethod: string;  // 업체방법
  customerMethod: '재배송' | '환불'; // 고객방법
  deduction: 'full' | 'none'; // 마진 차감 (전액차감/차감없음)
  supplyPrice?: number;   // 전액차감 시 정산요약에 반영된 공급가
  marginPerUnit?: number; // 전액차감 시 판매현황에 반영된 마진
  refundMethod?: '계좌환불' | '전산환불'; // 환불 시 처리 방법
  refundBankName?: string;      // 계좌환불 은행명
  refundAccountNumber?: string; // 계좌환불 계좌번호
  refundHolder?: string;        // 계좌환불 예금주
  refundAmount?: number;        // 계좌환불 금액
  /** @deprecated 구버전 단일 상태 필드 (구 데이터 호환용). vendorStatus/customerStatus 사용 */
  status?: '접수' | '완료';
  vendorStatus?: '접수' | '완료';   // 업체 처리 상태
  customerStatus?: '접수' | '완료'; // 고객 처리 상태
  createdAt: string;      // ISO timestamp (접수 시각)
  completedAt?: string;   // ISO timestamp (업체+고객 모두 완료된 시각, 구버전 호환용)
  vendorCompletedAt?: string;   // ISO timestamp (업체 완료 처리 시각)
  customerCompletedAt?: string; // ISO timestamp (고객 완료 처리 시각)
  orderRowSnapshot?: any[];       // 접수 시점 원본 발주 행 스냅샷 (상세보기용, 재검색 방지)
  orderRowHeaders?: string[];     // 접수 시점 헤더 스냅샷
  poAdded?: boolean;              // 고객 재배송용 발주 행을 오늘 발주서에 추가했는지 여부 (중복 추가 방지)
  returnDate?: string;            // 반품기록(CS환불)이 들어간 날 — 확정한 날. 없으면 접수일 문서에 있음(구버전)
  pending?: boolean;              // 사전입력만 해두고 아직 확정 접수 전인 대기 상태 (반품기록/정산조정/계좌이체 등 실제 효과는 확정 시점에만 실행됨)
}

// 구버전 데이터는 status 필드만 있으므로, vendorStatus/customerStatus가 없으면 status로 대체한다.
export function getCsVendorStatus(r: CsRecord): '접수' | '완료' {
  return r.vendorStatus ?? r.status ?? '접수';
}
export function getCsCustomerStatus(r: CsRecord): '접수' | '완료' {
  return r.customerStatus ?? r.status ?? '접수';
}
export function isCsFullyCompleted(r: CsRecord): boolean {
  return getCsVendorStatus(r) === '완료' && getCsCustomerStatus(r) === '완료';
}

export interface ExpenseRecord {
  id: string;
  category: string;    // 임대료, 통신비, 소모품비, 물류비, 마케팅, 식비, 기타, 이자
  amount: number;      // 지출 금액
  description: string; // 지출 내역
  isAuto?: boolean;    // 자동 생성 여부
  company?: string;    // 연동 업체명 (마진시트 H/I열에 입력)
  productKey?: string; // 연동 품목 키
  productName?: string; // 연동 품목명
  bankName?: string;      // 계좌이체용 은행명 (입력 시 입금목록에 자동 반영)
  accountNumber?: string; // 계좌이체용 계좌번호 (입력 시 입금목록에 자동 반영)
  depositTransferId?: string; // 연동된 manualTransfer id (삭제 시 입금목록도 함께 제거)
}

export interface CourierTemplate {
  id: string;
  name: string;           // 택배사 이름 (e.g. '롯데택배', 'CJ대한통운')
  label?: string;         // 사용자 지정 명칭 (e.g. '과일용', '채소용') — 택배 양식 구분용
  headers: string[];      // 업로드된 양식의 헤더 row
  mapping: {
    orderNumber: number;      // 주문번호 열 index
    recipientName: number;    // 받는사람 열 index
    recipientPhone: number;   // 전화번호 열 index
    recipientAddress: number; // 주소 열 index
    trackingNumber: number;   // 운송장번호 열 index
  };
  fixedValues: Record<number, string>; // 열 index → 고정값 (보내는사람, 상품명 등)
  senderNameColumn?: number; // (legacy) 보내는사람 열 index — 구버전 데이터 호환용, 신규 저장 시 senderNameColumns 사용
  senderNameColumns?: number[]; // 보내는사람 열 index 목록 (다운로드 시 사업자명 자동 입력, 복수 열 선택 가능 — 예: 보내는사람 + 보내는사람(지정))
  unitPrice: number;      // 건당 단가 (물류비 계산용)
  depositBankName?: string;      // 택배대행비 입금 계좌 은행 (입금목록용, 미입력 시 가구매 택배 설정 기본값)
  depositAccountNumber?: string; // 택배대행비 입금 계좌번호 (입금목록용, 미입력 시 가구매 택배 설정 기본값)
  returnHeaders?: string[];   // 운송장 완료 파일(택배사→우리) 헤더
  returnMapping?: {
    orderNumber: number;      // 운송장 완료 파일의 주문번호 열 index
    trackingNumber: number;   // 운송장 완료 파일의 운송장번호 열 index
  };
}

// 보내는사람 열 index 목록을 계산한다.
// 택배 양식(courierTemplates)은 모든 사업자가 공유하는 단일 설정이라, 양식 수정 화면에서
// "고정값"란에 사업자명을 직접 입력해버리면 그 값이 전역에 저장되어 다른 사업자 다운로드에도
// 그대로 노출되는 사고가 났다. 그래서 헤더 텍스트로 보내는사람 열을 코드에서 직접 판별해
// 수동 설정(senderNameColumns) 여부와 무관하게 항상 해당 사업자명으로 덮어쓴다.
const SENDER_NAME_HEADER_PATTERNS = ['보내는사람', '보내는분', '보내는이', '발송인', '송하인', '보내는곳', '업체명'];
const SENDER_NAME_HEADER_EXCLUDE = ['전화', '연락처', '핸드폰', '휴대폰', '주소', '우편번호', '팩스'];

export function resolveSenderColumns(template: CourierTemplate): number[] {
  const manual = template.senderNameColumns && template.senderNameColumns.length > 0
    ? template.senderNameColumns
    : (template.senderNameColumn !== undefined ? [template.senderNameColumn] : []);
  const autoDetected = template.headers.reduce<number[]>((acc, h, idx) => {
    const header = String(h || '');
    if (SENDER_NAME_HEADER_EXCLUDE.some(ex => header.includes(ex))) return acc;
    if (SENDER_NAME_HEADER_PATTERNS.some(p => header.includes(p))) acc.push(idx);
    return acc;
  }, []);
  return Array.from(new Set([...manual, ...autoDetected]));
}

// 가구매 운송장 파일을 양식 상관없이 읽어 주문번호→송장번호 맵을 만든다.
// 체험단 참여내역처럼 제목줄이 중간에 있거나, 택배사마다 열 이름·위치가 달라도 되게:
//  1) 모든 시트에서 '송장/운송장'이 들어간 줄을 제목줄로 찾고
//  2) 주문번호 열은 가구매 명단 주문번호가 가장 많이 들어 있는 열(없으면 제목 이름 → 저장된 열 위치)
//  3) 송장번호 열은 제목 이름 중 값이 실제 송장번호처럼 생긴 열(없으면 값 모양으로 찾기 → 저장된 열 위치)
const normalizeCourierOrderNum = (v: any): string => {
  let s = String(v ?? '').trim();
  if (s.endsWith('.0')) s = s.slice(0, -2);
  return s.replace(/[^A-Z0-9]/gi, '').toUpperCase();
};
const isCourierTrackingValue = (v: any): boolean => {
  const s = String(v ?? '').trim();
  if (!s) return false;
  if (/^\d{4}\s?[-.\/]\s?\d{1,2}\s?[-.\/]\s?\d{1,2}/.test(s)) return false; // 날짜
  const digits = s.replace(/[^0-9]/g, '');
  if (/^01[016789]\d{7,8}$/.test(digits)) return false; // 휴대폰번호
  if (digits.length < 9 || digits.length > 15) return false;
  return digits.length / s.replace(/\s/g, '').length >= 0.8;
};
const TRACKING_HEADER = /운송장|송장|등기번호|화물추적|tracking|invoice/i;
const TRACKING_HEADER_EXCLUDE = /^(원|이전)|일자|일시|날짜|출력|택배사|상태|비용|요금/;
const ORDER_HEADER = /주문번호|주문no|오더번호|order/i;

export function readCourierTrackingMap(sheets: any[][][], template: CourierTemplate, knownOrders?: Set<string>): Map<string, string> {
  const result = new Map<string, string>();
  for (const aoa of sheets) {
    if (!aoa || aoa.length === 0) continue;
    const norm = (row: any[] | undefined) => (row || []).map(h => String(h ?? '').replace(/\s/g, ''));
    // 제목줄: 송장 제목이 있는 줄 중 주문번호 제목도 있는 줄 우선
    let headerIdx = -1;
    for (let i = 0; i < Math.min(aoa.length, 60); i++) {
      const cells = norm(aoa[i]);
      if (!cells.some(h => TRACKING_HEADER.test(h) && !TRACKING_HEADER_EXCLUDE.test(h))) continue;
      if (headerIdx < 0) headerIdx = i;
      if (cells.some(h => ORDER_HEADER.test(h))) { headerIdx = i; break; }
    }
    const headers = headerIdx >= 0 ? norm(aoa[headerIdx]) : [];
    const dataRows = aoa.slice(headerIdx + 1).filter(r => Array.isArray(r) && r.some(v => v != null && String(v).trim() !== ''));
    if (dataRows.length === 0) continue;
    const width = Math.max(headers.length, ...dataRows.map(r => r.length));
    const countCol = (c: number, test: (v: any) => boolean) => dataRows.reduce((n, r) => n + (test(r[c]) ? 1 : 0), 0);

    // 주문번호 열
    let orderCol = -1;
    if (knownOrders && knownOrders.size > 0) {
      let best = 0;
      for (let c = 0; c < width; c++) {
        const hits = countCol(c, v => knownOrders.has(normalizeCourierOrderNum(v)));
        if (hits > best) { best = hits; orderCol = c; }
      }
    }
    if (orderCol < 0) {
      const cand = headers.map((h, i) => ({ h, i })).filter(({ h }) => ORDER_HEADER.test(h) && !h.includes('원주문'));
      orderCol = (cand.find(({ h }) => h === '주문번호') ?? cand[0])?.i ?? -1;
    }
    if (orderCol < 0) { const rm = template.returnMapping; orderCol = Number(rm ? rm.orderNumber : template.mapping.orderNumber); }

    // 송장번호 열: 제목이 맞고 값이 송장번호처럼 생긴 열 → 값 모양만으로 → 저장된 열
    const looksTracking = (c: number) => {
      const filled = countCol(c, v => String(v ?? '').trim() !== '');
      return filled > 0 && countCol(c, isCourierTrackingValue) / filled >= 0.5;
    };
    let trackingCol = headers.findIndex((h, i) => i !== orderCol && TRACKING_HEADER.test(h) && !TRACKING_HEADER_EXCLUDE.test(h) && looksTracking(i));
    if (trackingCol < 0) {
      let best = 0;
      for (let c = 0; c < width; c++) {
        if (c === orderCol) continue;
        const hits = countCol(c, isCourierTrackingValue);
        if (hits > best) { best = hits; trackingCol = c; }
      }
    }
    if (trackingCol < 0) { const rm = template.returnMapping; trackingCol = Number(rm ? rm.trackingNumber : template.mapping.trackingNumber); }

    let n = 0;
    for (const row of dataRows) {
      const orderNum = normalizeCourierOrderNum(row[orderCol]);
      const trackingNum = String(row[trackingCol] ?? '').trim();
      if (orderNum && trackingNum.length >= 5 && orderNum !== normalizeCourierOrderNum(trackingNum)) { result.set(orderNum, trackingNum); n++; }
    }
    console.log(`[가구매송장] 제목줄 ${headerIdx + 1}행, 주문번호열 ${orderCol}, 송장번호열 ${trackingCol}, ${n}건`);
  }
  return result;
}

// ===== 멀티 플랫폼 설정 =====

export interface PlatformColumnMapping {
  orderNumber: number;        // 주문번호
  groupName?: number;         // 그룹명/업체구분 (없을 수 있음)
  productName: number;        // 상품명
  optionName?: number;        // 옵션명
  quantity: number;           // 수량
  recipientName: number;      // 수취인명
  recipientPhone: number;     // 수취인 전화번호
  postalCode?: number;        // 우편번호
  address: number;            // 수취인 주소
  deliveryMessage?: number;   // 배송메세지
  orderDate?: number;         // 주문일시
}

export interface PlatformInvoiceMapping {
  orderNumber: number;        // 주문번호 열
  trackingNumber: number;     // 운송장번호 열
  courierName?: number;       // 택배사 열
}

export interface PlatformConfig {
  name: string;                          // 플랫폼 이름
  orderColumns: PlatformColumnMapping;   // 주문 파일 입력 매핑
  invoiceColumns?: PlatformInvoiceMapping; // 송장 업로드 출력 매핑
  detectHeaders: string[];               // 자동 감지용 고유 헤더 키워드
  sampleHeaders?: string[];              // 샘플 파일에서 추출한 헤더 (참고용)
  headerRowIndex: number;                // 헤더 행 번호 (기본 0)
  dataStartRow: number;                  // 데이터 시작 행 (기본 1)
}

export type PlatformConfigs = Record<string, PlatformConfig>;

export interface DailySales {
  date: string;
  records: SalesRecord[];
  totalAmount: number;
  savedAt: string; // ISO timestamp
  orderRows?: any[][];
  orderHeaders?: string[];
  invoiceRows?: any[][];
  invoiceHeaders?: string[];
  companyOrderRows?: Record<string, any[][]>;   // 업체별 발주 행 (merge/삭제용)
  companyInvoiceRows?: Record<string, any[][]>; // 업체별 송장 행 (merge/삭제용)
  companyOrderNumbers?: Record<string, string[]>; // 업체별 companyOrderRows와 동일한 순서/길이의 원본 주문번호 목록
  companyBundleNumbers?: Record<string, string[]>; // 업체별 companyOrderRows와 동일한 순서/길이의 묶음배송번호 목록
  companyRecipientNames?: Record<string, string[]>; // 업체별 companyOrderRows와 동일한 순서/길이의 수취인 이름 목록 (발주양식에 이름 칸이 없어도 이름 검색 가능하도록)
  companyOrderPricing?: Record<string, { supplyPrice: number; sellingPrice: number; margin: number }[]>; // 업체별 companyOrderRows와 동일한 순서/길이의 공급가/판매가/마진 목록
  depositRecords?: DepositRecord[];
  depositTotal?: number;
  marginRecords?: MarginRecord[];
  marginTotal?: number;
  returnRecords?: ReturnRecord[];
  returnTotal?: number;
  expenseRecords?: ExpenseRecord[];
  csRecords?: CsRecord[];
  fakeOrderRecords?: ExcludedOrder[]; // 가구매 명단과 매칭되어 발주서에서 제외된 주문 (매출현황 "가구매" 탭 표시용)
  hourlyOrderCounts?: Record<string, Record<string, number[]>>; // 업체 → 품목(발주서생성용 이름) → 고객 주문 시각(0~23시)별 수량 24칸. 마스터 주문일 칸 기준, 판매추이 시간대 보기용
  companySettlementTexts?: Record<string, string>; // 업체별 그날 정산요약(카톡 복사용 텍스트, 추가/차감·예치금 반영 후) — 기록 시점 스냅샷
}

// ===== Todo List =====
export const DAYS_OF_WEEK = ['월', '화', '수', '목', '금', '토', '일'] as const;
export type DayOfWeek = typeof DAYS_OF_WEEK[number];

export interface TodoItem {
  id: string;
  text: string;
  completed: boolean;
  createdAt: number;
  day?: DayOfWeek;
}
