
import { useState, useCallback } from 'react';
import type { ProcessingStatus, PricingConfig, PlatformConfigs } from '../types';
import { getBusinessInfo } from '../types';
import { getKeywordsForCompany } from './useConsolidatedOrderConverter';

declare var XLSX: any;

const GROUP_ID_COL_IDX = 10; // K열
const PRODUCT_COL_IDX = 11;  // L열

/** 발주서 생성 로직과 동일한 그룹 매칭: K열 → L열 → 전체 행 검색 */
const isRowMatchingCompany = (row: any[], keywords: string[]): boolean => {
    const groupVal = String(row[GROUP_ID_COL_IDX] || '').replace(/\s+/g, '').normalize('NFC');
    const productVal = groupVal || String(row[PRODUCT_COL_IDX] || '').replace(/\s+/g, '').normalize('NFC');
    if (productVal && keywords.some(k => productVal.includes(k.replace(/\s+/g, '').normalize('NFC')))) return true;
    // K열/L열에서 못 찾으면 전체 행에서 키워드 재탐색
    const fullRowText = row.map((v: any) => String(v || '')).join(' ').replace(/\s+/g, '').normalize('NFC');
    return keywords.some(k => fullRowText.includes(k.replace(/\s+/g, '').normalize('NFC')));
};

const normalizeValue = (val: any): string => val == null ? '' : String(val).replace(/\s+/g, '').trim().toUpperCase();

/** 전화번호(안심번호 050x-…, 휴대폰 01x-…)인지 — 0000-0000-0000 모양이어도 송장이 아니다 */
const isPhoneLikeValue = (val: any): boolean => {
    const d = String(val ?? '').replace(/[^0-9]/g, '');
    return /^050\d{8,9}$/.test(d) || /^01[016789]\d{7,8}$/.test(d);
};

/** 업체 송장 파일에서 송장번호가 적힌 수동발주 줄 키 (칸 하나가 '수동'·'수동샘플'이고 송장번호 모양 값이 있는 줄) */
const collectManualInvoiceKeys = (aoa: any[][], into: Set<string>) => {
    for (const row of aoa) {
        if (!Array.isArray(row)) continue;
        const cells = row.map(c => String(c ?? '').replace(/\s+/g, ''));
        if (!cells.some(c => c === '수동' || c === '수동샘플')) continue;
        const track = cells.map(c => c.replace(/-/g, '')).find(c => /^[1-9]\d{9,13}$/.test(c) && !isPhoneLikeValue(c));
        if (track) into.add(`${track}|${cells.join('|')}`);
    }
};

/** 운송장번호처럼 보이는 값인지 — 숫자 위주 9자리 이상이고 날짜·전화번호가 아님 */
const isTrackingLikeValue = (val: any): boolean => {
    if (val == null) return false;
    const s = String(val).trim();
    if (!s) return false;
    if (isPhoneLikeValue(s)) return false;
    if (/^\d{4}\s?[-.\/]\s?\d{1,2}\s?[-.\/]\s?\d{1,2}/.test(s)) return false; // 2026-07-03 ...
    const digitsOnly = s.replace(/[^0-9]/g, '');
    if (digitsOnly.length === 8 && /^20\d{6}$/.test(digitsOnly)) return false; // yyyymmdd
    if (digitsOnly.length < 9) return false;
    return digitsOnly.length / s.replace(/\s/g, '').length >= 0.8;
};

/** vendorAoa의 특정 열이 운송장번호 열로 적합한지 데이터 샘플로 검증 */
const columnLooksLikeTracking = (vendorAoa: any[][], colIdx: number, headerRowIdx: number): boolean => {
    if (colIdx < 0) return false;
    let nonEmpty = 0, trackingLike = 0;
    for (let ri = headerRowIdx + 1; ri < Math.min(vendorAoa.length, headerRowIdx + 25); ri++) {
        const row = vendorAoa[ri];
        if (!row) continue;
        const v = row[colIdx];
        if (v == null || String(v).trim() === '') continue;
        nonEmpty++;
        if (isTrackingLikeValue(v)) trackingLike++;
    }
    if (nonEmpty === 0) return false; // 빈 열(헤더만 남은 옛 송장열 등)은 송장열 아님
    if (nonEmpty < 3) return true; // 표본 부족 시 판단 보류 (기존 동작 유지)
    return trackingLike / nonEmpty >= 0.5;
};
const normalizeOrderNum = (val: any): string => {
    if (val == null) return '';
    let str = String(val).trim();
    if (str.endsWith('.0')) str = str.substring(0, str.length - 2);
    return str.replace(/[^A-Z0-9]/gi, '').toUpperCase();
};

/** 헤더명 자체가 "비워둠/미사용/빈칸" 같은 자리표시자인지 */
const isPlaceholderHeaderName = (name: string): boolean => {
    const n = String(name || '').replace(/\s+/g, '').toLowerCase();
    if (!n) return true;
    return ['비워둠', '비워둠(2)', '미사용', '사용안함', '빈칸', '없음', '해당없음', 'n/a', 'na', 'none', '-'].some(p => n.includes(p));
};

/**
 * 매칭 기준으로 지정된 헤더명 중 실제로 쓸 수 있는 것만 남긴다.
 * - fieldMap에서 'empty'(비워둠)로 매핑됐거나, 헤더명 자체가 "비워둠" 류인 열은 매칭에 쓰면 안 됨
 *   (예: "비워둠" 열에 택배사명 "우체국"이 들어있는 걸 매칭키로 잘못 체크한 경우 → 전부 미매칭)
 * - 최소 하나는 남겨야 함 (전부 걸러지면 원본 유지 → 아래에서 명확한 에러)
 * - fieldMap이 없어도 헤더명만으로 걸러낼 수 있게 함 (한나푸드처럼 필드맵 미저장 케이스 대비)
 */
const sanitizeMatchHeaders = (
    rawNames: string[],
    configHeaders: string[] | undefined,
    fieldMap: string[] | undefined,
): string[] => {
    const usable = rawNames.filter(name => {
        if (isPlaceholderHeaderName(name)) return false;
        if (configHeaders && fieldMap && fieldMap.length > 0) {
            const hi = configHeaders.indexOf(name);
            if (hi !== -1 && fieldMap[hi] === 'empty') return false;
        }
        return true;
    });
    return usable.length > 0 ? usable : rawNames;
};

const findColIdx = (row: any[], keywords: string[]): number => {
    if (!row) return -1;
    return row.findIndex(cell => {
        const val = String(cell || '').replace(/\s+/g, '').toLowerCase();
        return keywords.some(k => val.includes(k.toLowerCase()));
    });
};

/** 기록용 송장 줄 끝에 붙는 표시 — 업체 송장 파일엔 있는데 이번 주문서엔 없는 줄(수동발주·쿠팡 원본에 없는 건) */
export const EXTRA_INVOICE_MARK = '주문서에 없는 송장';
const isExtraInvoiceRow = (r: any) => Array.isArray(r) && r.length > 0 && r[r.length - 1] === EXTRA_INVOICE_MARK;

/** 송장 양식 헤더에서 운송장번호 칸 (병합 때와 같은 규칙) */
export const findInvoiceTrackIdx = (header?: any[]): number => {
    const i = findColIdx(header || [], ['운송장', '송장번호', '송장']);
    return i === -1 ? 4 : i;
};

/**
 * 한 업체의 여러 차수(세션) 기록용 송장 줄을 합친다.
 * 차수마다 같은 업체 송장 파일을 쓰므로 '주문서에 없는 송장' 줄이 차수마다 겹치거나, 다른 차수에선 주문서에 있어 정상 변환된 줄일 수 있다
 * → 정상 줄에 이미 있는 송장번호는 빼고, 같은 송장번호는 한 번만.
 */
export const combineInvoiceRows = (parts: { rows?: any[][]; header?: any[] }[]): any[][] => {
    const used = new Set<string>();
    const out: any[][] = [];
    for (const p of parts) for (const r of p.rows || []) {
        if (isExtraInvoiceRow(r)) continue;
        out.push(r);
        const t = normalizeValue(r?.[findInvoiceTrackIdx(p.header)]).replace(/-/g, '');
        if (t) used.add(t);
    }
    for (const p of parts) for (const r of p.rows || []) {
        if (!isExtraInvoiceRow(r)) continue;
        const t = normalizeValue(r[findInvoiceTrackIdx(p.header)]).replace(/-/g, '');
        if (!t || used.has(t)) continue;
        used.add(t);
        out.push(r);
    }
    return out;
};

const TRACK_HEADER_KW = ['송장', '운송장', '등기', '장번호', '화물추적', '트래킹', 'tracking', 'invoice'];
/** 헤더 이름 → 칸 종류 (업체 송장 파일 칸을 송장 양식 칸에 옮겨 담을 때) */
const invoiceFieldOf = (h: any): string => {
    const n = String(h ?? '').replace(/\s+/g, '').toLowerCase();
    if (!n) return '';
    if (/묶음배송|주문번호|주문정보|오더|접수번호|관리번호/.test(n)) return 'order';
    if (/택배사|배송사/.test(n)) return 'courier';
    if (TRACK_HEADER_KW.some(k => n.includes(k)) && !/이전|원운송|일자|일시|날짜/.test(n)) return 'track';
    if (/전화|연락|핸드폰|휴대|hp|phone/.test(n)) return 'phone';
    if (/우편/.test(n)) return 'zip';
    if (/주소/.test(n)) return 'addr';
    if (/받는|수취|수령|고객명|수신|이름|성명/.test(n)) return 'name';
    if (/수량/.test(n)) return 'qty';
    if (/메모|요청|메세지|메시지/.test(n)) return 'memo';
    if (/상품|품목|품명|제품|옵션/.test(n)) return 'product';
    return '';
};

/** 업체 송장 파일 한 줄에서 운송장번호 (송장 칸이 있으면 그 칸, 없으면 운송장 모양 칸) */
const pickRowTracking = (row: any[], vHeaders: any[], trackCol: number): string => {
    if (trackCol !== -1) {
        const v = row[trackCol];
        if (isTrackingLikeValue(v)) return normalizeValue(v).replace(/-/g, '');
    }
    for (let ci = 0; ci < row.length; ci++) {
        const f = invoiceFieldOf(vHeaders[ci]);
        if (f === 'phone' || f === 'order' || f === 'zip') continue;
        if (/상품|옵션|id|코드|바코드|사업자|등록/i.test(String(vHeaders[ci] ?? '').replace(/\s+/g, ''))) continue;
        const s = String(row[ci] ?? '').trim().replace(/-/g, '');
        if (/^[1-9]\d{9,13}$/.test(s) && !isPhoneLikeValue(s)) return s;
    }
    return '';
};

const getCourierName = (companyName: string, pricingConfig?: PricingConfig) => {
    // 설정에서 택배사명이 지정되어 있으면 사용
    if (pricingConfig?.[companyName]?.courierName) {
        return pricingConfig[companyName].courierName;
    }
    // 폴백: 기존 하드코딩 로직
    if (companyName === '신선마켓' || companyName === '귤_신선' || companyName === '고랭지김치') return '롯데택배';
    if (['홍게', '홍게2', '귤_초록', '꽃게', '답도', '한라봉_답도'].includes(companyName)) return 'CJ 대한통운';
    if (companyName === '제이제이' || companyName === '귤_제이') return '한진택배';
    if (companyName === '웰그린' || companyName === '팜플로우') return '롯데택배';
    return '우체국';
};

export interface FailureDetail {
    orderNum: string;
    recipient: string;
    reason: string;
}

export interface CompanyStat {
    mgmt: number;
    upload: number;
    /** 업체 송장 파일에서 송장번호가 들어온 수동발주 줄 수 (발주서 주문번호 칸 '수동'·'수동샘플') */
    manual?: number;
    /** 업체 송장 파일엔 있는데 주문서에 없어 기록용에만 남긴 줄 수 */
    extra?: number;
    failures: FailureDetail[];
}

export interface PlatformUploadResult {
    workbook: any;
    fileName: string;
    count: number;
}

export interface ProcessedResult {
    mgmtWorkbook: any;
    uploadWorkbook: any;
    mgmtFileName: string;
    uploadFileName: string;
    companyStats?: Record<string, CompanyStat>;
    header: any[]; // 원본 헤더 추가
    rows: any[][]; // 송장 시트 통합을 위한 로우 데이터 (기록용)
    uploadRows: any[][]; // 업로드용 병합을 위한 로우 데이터
    platformUploadWorkbooks?: Record<string, PlatformUploadResult>; // 플랫폼별 업로드 파일
}

/** 매칭 키용 정규화: 공백/특수문자 제거 후 대문자화 */
const normalizeMatchValue = (val: any): string => {
    if (val == null) return '';
    return String(val).replace(/[\s\-]/g, '').trim().toUpperCase();
};

/** vendorAoa + 특정 열 인덱스로 invoiceMap을 빌드하는 순수 함수 */
const buildMapFromColumns = (vendorAoa: any[][], vOrderIdx: number, vInvIdx: number): Map<string, string[]> => {
    const invoiceMap = new Map<string, string[]>();
    for (const row of vendorAoa) {
        if (!row || row.length <= Math.max(vOrderIdx, vInvIdx)) continue;
        const key = normalizeOrderNum(row[vOrderIdx]);
        const val = normalizeValue(row[vInvIdx]);
        if (key && val.length >= 5 && !isPhoneLikeValue(val)) {
            const existing = invoiceMap.get(key) || [];
            if (!existing.includes(val)) invoiceMap.set(key, [...existing, val]);
        }
    }
    return invoiceMap;
};

/**
 * 송장번호를 열 고정 없이 "0000-0000-0000" 형식 값으로 찾는 업체 (업체명 포함 매칭).
 * 서한푸드는 송장번호를 K열·L열 등 매번 다른 칸에 적어 보낸다 → 행마다 그 형식 값을 찾아 쓴다.
 */
const DASHED_TRACKING_COMPANIES = ['서한'];
const DASHED_TRACKING_RE = /^[1-9]\d{3}-?\d{4}-?\d{4}$/; // 0000-0000-0000 또는 000000000000. 0으로 시작하면 안심번호(0504-…) 등 전화번호

/**
 * 행마다 "0000-0000-0000" 형식 칸을 송장번호로 써서 invoiceMap을 빌드 (키 열·연락처 열 제외).
 * 헤더명(운송장번호/비워둠 등)은 보지 않는다 — 서한푸드는 헤더 없이 아무 칸에나 적어 보낸다.
 */
const buildMapFromDashedTracking = (vendorAoa: any[][], vKeyIndices: number[], vHeaders: any[], makeKey: (row: any[]) => string): Map<string, string[]> => {
    const invoiceMap = new Map<string, string[]>();
    const isPhoneCol = (ci: number) => /연락|전화|휴대|핸드폰|hp|phone/i.test(String(vHeaders[ci] || '').replace(/\s+/g, ''));
    // 하이픈 없는 12자리는 상품번호·옵션ID 같은 다른 번호 칸일 수 있어 그런 제목 칸은 뺀다
    const isIdCol = (ci: number) => /주문|상품|옵션|id|코드|바코드|사업자|등록/i.test(String(vHeaders[ci] || '').replace(/\s+/g, ''));
    for (const row of vendorAoa) {
        if (!row) continue;
        const key = makeKey(row);
        if (!key) continue;
        for (let ci = 0; ci < row.length; ci++) {
            if (vKeyIndices.includes(ci) || isPhoneCol(ci)) continue;
            const raw = String(row[ci] ?? '').trim();
            if (!DASHED_TRACKING_RE.test(raw) || isPhoneLikeValue(raw)) continue;
            if (!raw.includes('-') && isIdCol(ci)) continue;
            const val = normalizeValue(row[ci]);
            const existing = invoiceMap.get(key) || [];
            if (!existing.includes(val)) invoiceMap.set(key, [...existing, val]);
        }
    }
    return invoiceMap;
};

const buildMapFromDashedOrderCol = (vendorAoa: any[][], vOrderIdx: number, vHeaders: any[]) =>
    buildMapFromDashedTracking(vendorAoa, [vOrderIdx], vHeaders, row => normalizeOrderNum(row[vOrderIdx]));

/** vendorAoa + 여러 키 열 인덱스로 invoiceMap을 빌드 (복합 키 지원) */
const buildMapFromMultiColumns = (vendorAoa: any[][], vKeyIndices: number[], vInvIdx: number): Map<string, string[]> => {
    const invoiceMap = new Map<string, string[]>();
    for (const row of vendorAoa) {
        if (!row) continue;
        const keyParts = vKeyIndices.map(idx => normalizeMatchValue(row[idx]));
        if (keyParts.some(p => !p)) continue;
        const key = keyParts.join('|');
        const val = normalizeValue(row[vInvIdx]);
        if (key && val.length >= 5 && !isPhoneLikeValue(val)) {
            const existing = invoiceMap.get(key) || [];
            if (!existing.includes(val)) invoiceMap.set(key, [...existing, val]);
        }
    }
    return invoiceMap;
};

export const useInvoiceMerger = () => {
    const [status, setStatus] = useState<ProcessingStatus>('idle');
    const [error, setError] = useState<string | null>(null);
    const [results, setResults] = useState<ProcessedResult | null>(null);

    /** 업체 송장파일에서 헤더 행 인덱스를 찾는 헬퍼 */
    const findVendorHeaderIdx = (vendorAoa: any[][]): number => {
        for (let i = 0; i < Math.min(vendorAoa.length, 20); i++) {
            const rowStr = (vendorAoa[i] || []).join('');
            if (rowStr.includes('번호') || rowStr.includes('송장') || rowStr.includes('운송장') || rowStr.includes('접수') || rowStr.includes('받는') || rowStr.includes('수취')) return i;
        }
        return 0;
    };

    /** fieldMap에서 특정 필드 타입의 열 인덱스를 찾거나, 헤더에서 키워드로 자동 감지 */
    const findFieldIdx = (fieldMap: string[] | undefined, fieldKey: string, headers: any[], keywordSets: Record<string, string[]>): number => {
        if (fieldMap && fieldMap.length > 0) {
            const idx = fieldMap.indexOf(fieldKey);
            if (idx !== -1) return idx;
        }
        const keywords = keywordSets[fieldKey];
        if (keywords) return findColIdx(headers, keywords);
        return -1;
    };

    /**
     * 업체 송장파일을 파싱하여 매칭키→송장번호 맵 + 원본 데이터를 반환.
     * orderKeys가 주어지면 매칭 0건 시 다른 열로 자동 재시도 (주문번호 매칭 모드일 때만).
     */
    const buildInvoiceMap = async (
        vendorData: ArrayBuffer,
        companyName: string,
        pricingConfig?: PricingConfig,
        orderKeys?: Set<string> // 주문서의 매칭 키 집합 (자동 재탐색용)
    ) => {
        const vendorWorkbook = XLSX.read(vendorData, { type: 'array' });
        const vendorSheet = vendorWorkbook.Sheets[vendorWorkbook.SheetNames[0]];
        const vendorAoa: any[][] = XLSX.utils.sheet_to_json(vendorSheet, { header: 1 });
        if (!vendorAoa || vendorAoa.length === 0) return new Map<string, string[]>();

        let vInvIdx = -1;
        const vendorConfig = pricingConfig?.[companyName];
        const matchKeyRaw = vendorConfig?.vendorInvoiceMatchKey || '';
        const fieldMap = vendorConfig?.vendorInvoiceFieldMap;
        const configHeaders = vendorConfig?.vendorInvoiceHeaders;

        // matchKey 형식: 원본 헤더명을 '|'로 구분 (예: "수령인|수령인연락처1")
        // 비어있으면 기존 주문번호 매칭 모드
        const matchHeaderNames = sanitizeMatchHeaders(matchKeyRaw.split('|').filter(Boolean), configHeaders, fieldMap);
        // 주문번호 단일 매칭은 표준 경로 사용 (다른 업체와 동일한 normalizeOrderNum 적용)
        const isSingleOrderKey = matchHeaderNames.length === 1 && (() => {
            const l = matchHeaderNames[0].toLowerCase().replace(/\s+/g, '');
            return l.includes('주문') || l.includes('오더') || l.includes('접수') || l.includes('관리');
        })();
        const isHeaderBasedMatch = matchHeaderNames.length > 0 && !isSingleOrderKey && configHeaders && configHeaders.length > 0;

        // 송장번호 열 감지 (공통)
        if (fieldMap && fieldMap.length > 0) {
            vInvIdx = fieldMap.indexOf('trackingNumber');
        }

        if (isHeaderBasedMatch) {
            // --- 헤더명 기반 매칭 모드 ---
            // configHeaders에서 선택된 헤더명의 인덱스를 찾음
            const vHeaderIdx = findVendorHeaderIdx(vendorAoa);
            const vHeaders = vendorAoa[vHeaderIdx] || [];
            const nfc = (s: any) => String(s || '').replace(/\s+/g, '').normalize('NFC');
            // configHeaders 인덱스는 저장 당시 기준 — 실제 파일에서 같은 헤더명을 우선 사용(열 순서 변동 대응)
            const vKeyIndices = matchHeaderNames.map(name => {
                const inFile = vHeaders.findIndex((h: any) => nfc(h) === nfc(name));
                return inFile !== -1 ? inFile : configHeaders.indexOf(name);
            });
            if (vInvIdx !== -1) {
                const inFile = vHeaders.findIndex((h: any) => nfc(h) === nfc(configHeaders[vInvIdx]));
                if (inFile !== -1) vInvIdx = inFile;
            }
            // 지정 송장열 값이 운송장번호 형식 아니면(날짜열 등) 무효화 → 아래 재탐색
            if (vInvIdx !== -1 && !columnLooksLikeTracking(vendorAoa, vInvIdx, vHeaderIdx)) {
                console.log(`[송장] ⚠ 업체: ${companyName}, 지정 송장열(${vInvIdx}) 값이 운송장번호 형식 아님 → 재탐색`);
                vInvIdx = -1;
            }

            if (vInvIdx === -1) vInvIdx = findFieldIdx(fieldMap, 'trackingNumber', vHeaders, {
                trackingNumber: ['송장', '운송장', '등기', '장번호', '배송번호', '화물추적', '트래킹', 'tracking', 'invoice'],
            });
            if (vInvIdx !== -1) {
                const hn = String(vHeaders[vInvIdx] || '').replace(/\s+/g, '').toLowerCase();
                if (hn.includes('이전') || hn.includes('원운송') || hn.includes('일자') || hn.includes('일시') ||
                    !columnLooksLikeTracking(vendorAoa, vInvIdx, vHeaderIdx)) {
                    vInvIdx = -1;
                }
            }
            // 헤더에서 송장번호 못 찾으면 데이터에서 자동 감지
            if (vInvIdx === -1) {
                for (let ri = vHeaderIdx + 1; ri < Math.min(vendorAoa.length, vHeaderIdx + 5); ri++) {
                    const dataRow = vendorAoa[ri];
                    if (!dataRow) continue;
                    for (let ci = 0; ci < dataRow.length; ci++) {
                        if (vKeyIndices.includes(ci)) continue;
                        const cellVal = String(dataRow[ci] || '').replace(/\s/g, '');
                        if (/^\d{10,}$/.test(cellVal) && !isPhoneLikeValue(cellVal)) { vInvIdx = ci; break; }
                    }
                    if (vInvIdx !== -1) break;
                }
            }

            if (vKeyIndices.some(idx => idx === -1)) {
                console.log(`[송장] ⚠ 업체: ${companyName}, 매칭 헤더(${matchHeaderNames}) 중 일부를 찾지 못함: ${vKeyIndices}`);
            }

            // 서한푸드 등: 송장 칸이 매번 달라(헤더도 '비워둠') 행마다 "0000-0000-0000" 값을 찾는다
            if ((DASHED_TRACKING_COMPANIES.some(n => companyName.includes(n)) || vInvIdx === -1) && !vKeyIndices.includes(-1)) {
                const dashedMap = buildMapFromDashedTracking(vendorAoa, vKeyIndices, vHeaders, row => {
                    const parts = vKeyIndices.map(idx => normalizeMatchValue(row[idx]));
                    return parts.some(p => !p) ? '' : parts.join('|');
                });
                if (dashedMap.size > 0) {
                    console.log(`[송장] 업체: ${companyName}, 매칭 헤더: ${matchHeaderNames.join('+')}, 송장 0000-0000-0000 행별 감지, map크기=${dashedMap.size}`);
                    return dashedMap;
                }
            }

            const invoiceMap = buildMapFromMultiColumns(vendorAoa, vKeyIndices, vInvIdx);
            console.log(`[송장] 업체: ${companyName}, 매칭 헤더: ${matchHeaderNames.join('+')}, 키열: ${vKeyIndices}, 송장열: ${vInvIdx}, map크기=${invoiceMap.size}`);
            return invoiceMap;
        }

        // --- 기존 주문번호 매칭 모드 ---
        let vOrderIdx = -1;

        if (fieldMap && fieldMap.length > 0) {
            vOrderIdx = fieldMap.indexOf('orderNumber');
            if (vOrderIdx === -1) vOrderIdx = 0;
        } else if (companyName === '고랭지김치') { vOrderIdx = 9; vInvIdx = 6; }
        else if (['연두', '총각김치', '포기김치', '배추김치', '총각김치,포기김치'].includes(companyName)) { vOrderIdx = 9; vInvIdx = 4; }
        else if (companyName === '제이제이' || companyName === '귤_제이') { vOrderIdx = 8; vInvIdx = 10; }
        else if (companyName === '신선마켓' || companyName === '귤_신선') { vOrderIdx = 3; vInvIdx = 17; }
        else if (companyName === '귤_초록') { vOrderIdx = 15; vInvIdx = 6; }
        else if (companyName === '답도' || companyName === '한라봉_답도') { vOrderIdx = 0; vInvIdx = 10; }
        else {
            const vHeaderIdx = findVendorHeaderIdx(vendorAoa);
            const vHeaders = vendorAoa[vHeaderIdx] || [];
            vOrderIdx = findColIdx(vHeaders, ['주문번호', '관리번호', 'ID', '오더번호', '오더넘버', '접수번호', '고객주문번호']);
            if (vInvIdx === -1) vInvIdx = findColIdx(vHeaders, ['송장', '운송장', '등기', '장번호', '배송번호', '화물추적', '트래킹', 'tracking', 'invoice']);
            if (vOrderIdx === -1) vOrderIdx = 0;

            // 헤더에서 송장번호 컬럼을 못 찾으면 데이터에서 자동 감지 (10자리 이상 숫자)
            if (vInvIdx === -1) {
                for (let ri = vHeaderIdx + 1; ri < Math.min(vendorAoa.length, vHeaderIdx + 5); ri++) {
                    const dataRow = vendorAoa[ri];
                    if (!dataRow) continue;
                    for (let ci = 0; ci < dataRow.length; ci++) {
                        if (ci === vOrderIdx) continue;
                        const cellVal = String(dataRow[ci] || '').replace(/\s/g, '');
                        if (/^\d{10,}$/.test(cellVal) && !isPhoneLikeValue(cellVal)) { vInvIdx = ci; break; }
                    }
                    if (vInvIdx !== -1) break;
                }
            }
        }

        // fieldMap 인덱스는 저장 당시 헤더 기준 — 업체가 열 순서를 바꾸면 어긋난다(날짜열 오지정의 주된 원인).
        // 실제 파일 헤더에서 같은 헤더명을 찾아 인덱스 재정렬 + 지정 송장열 값 검증.
        {
            const vHeaderIdx = findVendorHeaderIdx(vendorAoa);
            const vHeaders = vendorAoa[vHeaderIdx] || [];
            const norm = (s: any) => String(s || '').replace(/\s+/g, '').normalize('NFC');
            const realign = (idx: number): number => {
                if (idx < 0 || !configHeaders || !configHeaders[idx]) return idx;
                const want = norm(configHeaders[idx]);
                if (!want) return idx;
                const found = vHeaders.findIndex((h: any) => norm(h) === want);
                return found !== -1 ? found : idx;
            };
            if (fieldMap && fieldMap.length > 0) {
                const rInv = realign(vInvIdx), rOrder = realign(vOrderIdx);
                if (rInv !== vInvIdx) { console.log(`[송장] ${companyName} 송장열 재정렬 ${vInvIdx}→${rInv}`); vInvIdx = rInv; }
                if (rOrder !== vOrderIdx) { console.log(`[송장] ${companyName} 주문열 재정렬 ${vOrderIdx}→${rOrder}`); vOrderIdx = rOrder; }
            }
            if (vInvIdx !== -1 && !columnLooksLikeTracking(vendorAoa, vInvIdx, vHeaderIdx)) {
                console.log(`[송장] ⚠ 업체: ${companyName}, 지정 송장열(${vInvIdx}) 값이 운송장번호 형식 아님(날짜 등) → 재탐색`);
                vInvIdx = -1;
            }
        }

        // 서한푸드 등: 송장번호 칸이 매번 달라 열을 고정하지 않고 행마다 "0000-0000-0000" 형식 값을 찾는다
        let buildMap = (orderIdx: number) => buildMapFromColumns(vendorAoa, orderIdx, vInvIdx);
        if (DASHED_TRACKING_COMPANIES.some(n => companyName.includes(n))) {
            const vHeaders = vendorAoa[findVendorHeaderIdx(vendorAoa)] || [];
            let dashedMap = buildMapFromDashedOrderCol(vendorAoa, vOrderIdx, vHeaders);
            if (dashedMap.size === 0) {
                // 지정 주문열이 비었으면 '주문번호' 헤더 열(서한푸드 N열)로 재시도
                const hdrOrder = findColIdx(vHeaders, ['주문번호', '묶음배송번호']);
                if (hdrOrder !== -1 && hdrOrder !== vOrderIdx) {
                    dashedMap = buildMapFromDashedOrderCol(vendorAoa, hdrOrder, vHeaders);
                    if (dashedMap.size > 0) vOrderIdx = hdrOrder;
                }
            }
            if (dashedMap.size > 0) {
                buildMap = (orderIdx: number) => buildMapFromDashedOrderCol(vendorAoa, orderIdx, vHeaders);
                vInvIdx = -2; // 열 고정 안 함 (아래 폴백 감지 건너뜀)
                console.log(`[송장] 업체: ${companyName}, 송장번호 0000-0000-0000 형식으로 행별 감지 (열 고정 안 함)`);
            }
        }

        // 송장번호 열을 아직 못 정했으면 (fieldMap에 trackingNumber가 없거나 하드코딩 열이 -1) 공통 폴백:
        // 헤더 키워드 → 데이터에서 10자리 이상 숫자 열 자동 감지
        // (업체가 송장번호 헤더를 "비워둠" 등으로 보내면 inferVendorInvoiceField가 태깅하지 못해 여기로 옴)
        if (vInvIdx === -1) {
            const vHeaderIdx = findVendorHeaderIdx(vendorAoa);
            const vHeaders = vendorAoa[vHeaderIdx] || [];
            // 키워드 매칭 후보 중 '이전운송장'/'원운송장'/날짜열은 제외하고 값이 실제 운송장번호인 열 선택
            const trackKw = ['송장', '운송장', '등기', '장번호', '배송번호', '화물추적', '트래킹', 'tracking', 'invoice'];
            let kwFallback = -1;
            for (let ci = 0; ci < vHeaders.length; ci++) {
                if (ci === vOrderIdx) continue;
                const hn = String(vHeaders[ci] || '').replace(/\s+/g, '').toLowerCase();
                if (!trackKw.some(k => hn.includes(k))) continue;
                if (hn.includes('이전') || hn.includes('원운송') || hn.includes('일자') || hn.includes('일시') || hn.includes('날짜')) continue;
                if (kwFallback === -1) kwFallback = ci;
                if (columnLooksLikeTracking(vendorAoa, ci, vHeaderIdx)) { vInvIdx = ci; break; }
            }
            if (vInvIdx === -1) vInvIdx = kwFallback;
            if (vInvIdx === -1 || !columnLooksLikeTracking(vendorAoa, vInvIdx, vHeaderIdx)) {
                vInvIdx = -1;
            }
            if (vInvIdx === -1) vInvIdx = findColIdx(vHeaders, trackKw);
            if (vInvIdx === -1) {
                for (let ri = vHeaderIdx + 1; ri < Math.min(vendorAoa.length, vHeaderIdx + 8); ri++) {
                    const dataRow = vendorAoa[ri];
                    if (!dataRow) continue;
                    for (let ci = 0; ci < dataRow.length; ci++) {
                        if (ci === vOrderIdx) continue;
                        const cellVal = String(dataRow[ci] || '').replace(/\s/g, '');
                        if (/^\d{10,}$/.test(cellVal) && !isPhoneLikeValue(cellVal)) { vInvIdx = ci; break; }
                    }
                    if (vInvIdx !== -1) break;
                }
            }
            if (vInvIdx !== -1) console.log(`[송장] 업체: ${companyName}, 송장열 폴백 감지 → ${vInvIdx}`);
            // 그래도 못 찾으면: 지정 칸이 비고 제목 없는 다른 칸에 "6016-3354-2050"처럼 적어 보낸 경우(나리찬 등)
            // → 서한푸드처럼 행마다 0000-0000-0000 형식 값을 찾는다
            if (vInvIdx === -1) {
                const dashedMap = buildMapFromDashedOrderCol(vendorAoa, vOrderIdx, vHeaders);
                if (dashedMap.size > 0) {
                    buildMap = (orderIdx: number) => buildMapFromDashedOrderCol(vendorAoa, orderIdx, vHeaders);
                    vInvIdx = -2;
                    console.log(`[송장] 업체: ${companyName}, 송장열 못 찾음 → 0000-0000-0000 형식으로 행별 감지`);
                }
            }
        }

        const invoiceMap = buildMap(vOrderIdx);
        console.log(`[송장] 업체: ${companyName}, 감지 열: 주문=${vOrderIdx}, 송장=${vInvIdx === -2 ? '행별' : vInvIdx}, map크기=${invoiceMap.size}`);

        // --- 2단계: 실제 주문번호와 매칭 테스트 → 0건이면 자동 재탐색 ---
        if (orderKeys && orderKeys.size > 0 && invoiceMap.size > 0) {
            let hitCount = 0;
            for (const num of orderKeys) {
                if (invoiceMap.has(num)) { hitCount++; if (hitCount >= 3) break; }
            }

            if (hitCount === 0) {
                console.log(`[송장] ⚠ 초기 감지 열(${vOrderIdx})로 매칭 0건 → 모든 열 자동 재탐색 시작`);
                // 업체 파일의 모든 열을 후보로 시도
                const maxCols = Math.max(...vendorAoa.slice(0, 5).map(r => r?.length || 0));
                let bestCol = vOrderIdx, bestHits = 0;

                for (let ci = 0; ci < maxCols; ci++) {
                    if (ci === vOrderIdx || ci === vInvIdx) continue;
                    // 이 열의 값들이 주문번호 집합과 겹치는지 빠르게 체크
                    let colHits = 0;
                    for (let ri = 1; ri < vendorAoa.length; ri++) {
                        const row = vendorAoa[ri];
                        if (!row) continue;
                        const key = normalizeOrderNum(row[ci]);
                        if (key && orderKeys.has(key)) { colHits++; if (colHits >= 5) break; }
                    }
                    if (colHits > bestHits) {
                        bestHits = colHits;
                        bestCol = ci;
                    }
                }

                if (bestHits > 0 && bestCol !== vOrderIdx) {
                    console.log(`[송장] ✓ 자동 재탐색 성공: 열 ${vOrderIdx} → 열 ${bestCol} (${bestHits}건 매칭)`);
                    const betterMap = buildMap(bestCol);
                    return betterMap;
                } else {
                    console.log(`[송장] ✗ 자동 재탐색 실패: 매칭되는 열을 찾지 못함`);
                }
            }
        }

        return invoiceMap;
    };

    const processFiles = useCallback(async (vendorFileOrFiles: File | File[], orderFile: File | File[], companyName: string, skipGroupCheck: boolean = true, pricingConfig?: PricingConfig, orderPlatformMap?: Map<string, string>, platformConfigs?: PlatformConfigs, businessId?: string) => {
        try {
            setStatus('processing'); setError(null);
            const vendorFiles = Array.isArray(vendorFileOrFiles) ? vendorFileOrFiles : [vendorFileOrFiles];
            const orderFiles = Array.isArray(orderFile) ? orderFile : [orderFile];
            const bizShort = getBusinessInfo(businessId ?? '')?.displayName || '';

            // 모든 주문서 파일 병합: 첫 파일 기준 헤더, 이후 파일은 데이터 행만 추가
            let orderAoa: any[][] = [];
            for (const file of orderFiles) {
                const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
                const aoa: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
                if (orderAoa.length === 0) {
                    orderAoa = aoa;
                } else {
                    // 이 파일의 헤더 행 감지 후 데이터 행만 추가
                    let subHeaderIdx = 0;
                    for (let i = 0; i < Math.min(aoa.length, 30); i++) {
                        const rowStr = (aoa[i] || []).join('');
                        if (rowStr.includes('주문번호') || rowStr.includes('주문정보') || rowStr.includes('받는분') || rowStr.includes('수취인')) { subHeaderIdx = i; break; }
                    }
                    // 칸 순서가 다른 파일이면 머리글 이름으로 첫 파일 칸에 맞춰 옮긴다. 못 맞추면 그 파일은 건너뜀
                    let firstHeaderIdx = 0;
                    for (let i = 0; i < Math.min(orderAoa.length, 30); i++) {
                        const rowStr = (orderAoa[i] || []).join('');
                        if (rowStr.includes('주문번호') || rowStr.includes('주문정보') || rowStr.includes('받는분') || rowStr.includes('수취인')) { firstHeaderIdx = i; break; }
                    }
                    const norm = (v: any) => String(v ?? '').replace(/\s+/g, '');
                    const firstHeader = (orderAoa[firstHeaderIdx] || []).map(norm);
                    const subHeader = (aoa[subHeaderIdx] || []).map(norm);
                    const sameHeader = firstHeader.length === subHeader.length && firstHeader.every((h, k) => h === subHeader[k]);
                    let colMap: number[] | null = null; // 첫 파일 칸 k ← 이 파일 칸 colMap[k]
                    if (!sameHeader) {
                        colMap = firstHeader.map(h => (h ? subHeader.indexOf(h) : -1));
                        if (!firstHeader.some(h => /주문번호|묶음배송/.test(h)) || colMap.filter(x => x !== -1).length < firstHeader.filter(Boolean).length * 0.8) {
                            console.warn(`[송장] 주문서 ${file.name} 칸이 첫 주문서와 달라 건너뜀`);
                            continue;
                        }
                    }
                    for (let i = subHeaderIdx + 1; i < aoa.length; i++) {
                        if (!aoa[i]?.some((c: any) => c != null && c !== '')) continue;
                        orderAoa.push(colMap ? colMap.map(j => (j === -1 ? '' : aoa[i][j])) : aoa[i]);
                    }
                }
            }

            let headerIdx = 0;
            for (let i = 0; i < Math.min(orderAoa.length, 30); i++) {
                const rowStr = (orderAoa[i] || []).join('');
                if (rowStr.includes('주문번호') || rowStr.includes('주문정보') || rowStr.includes('받는분') || rowStr.includes('수취인')) { headerIdx = i; break; }
            }

            // 주문서의 주문번호 열 감지: 항상 묶음배송번호(B열) 우선
            const orderHeader = orderAoa[headerIdx];
            let targetOrderIdx: number;
            targetOrderIdx = findColIdx(orderHeader, ['묶음배송번호', '묶음배송']);
            if (targetOrderIdx === -1) {
                targetOrderIdx = findColIdx(orderHeader, ['주문번호', '주문정보', '오더번호', '접수번호']);
            }
            if (targetOrderIdx === -1) {
                targetOrderIdx = 1; // 기본 B열 폴백
            }

            // 매칭 키 설정 확인
            const companyMatchKeyRaw = pricingConfig?.[companyName]?.vendorInvoiceMatchKey || '';
            const vendorConfigHeaders = pricingConfig?.[companyName]?.vendorInvoiceHeaders;
            const matchHeaderNames = sanitizeMatchHeaders(
                companyMatchKeyRaw.split('|').filter(Boolean),
                vendorConfigHeaders,
                pricingConfig?.[companyName]?.vendorInvoiceFieldMap,
            );
            // 주문번호 단일 매칭은 표준 경로 사용 (buildInvoiceMap과 동일 조건)
            const isSingleOrderKey = matchHeaderNames.length === 1 && (() => {
                const l = matchHeaderNames[0].toLowerCase().replace(/\s+/g, '');
                return l.includes('주문') || l.includes('오더') || l.includes('접수') || l.includes('관리');
            })();
            const isHeaderBasedMatch = matchHeaderNames.length > 0 && !isSingleOrderKey && vendorConfigHeaders && vendorConfigHeaders.length > 0;

            // 주문서 측 매칭 키 열 인덱스 감지
            // 업체 헤더명 → 주문서에서 같은/유사한 열을 찾는 키워드 맵
            const headerToKeywords: Record<string, string[]> = {};
            if (isHeaderBasedMatch) {
                for (const hName of matchHeaderNames) {
                    const lower = hName.toLowerCase().replace(/\s+/g, '');
                    if (lower.includes('주문') || lower.includes('오더') || lower.includes('접수') || lower.includes('관리')) {
                        // 주문번호 계열: 발주서가 주문번호(C열)로 생성되므로 주문번호 우선
                        headerToKeywords[hName] = ['주문번호', '주문정보', '오더번호', '접수번호', '관리번호', '묶음배송번호'];
                    // '받는분연락처'처럼 '받는'이 들어간 연락처 헤더가 있어 연락처 판정을 이름보다 먼저
                    } else if (lower.includes('전화') || lower.includes('연락') || lower.includes('핸드폰') || lower.includes('휴대') || lower.includes('hp')) {
                        headerToKeywords[hName] = ['전화', '연락처', '핸드폰', '휴대폰', 'HP', 'phone', 'mobile'];
                    } else if (lower.includes('수령') || lower.includes('수취') || lower.includes('받는') || lower.includes('고객명')) {
                        headerToKeywords[hName] = ['받는분', '수취인', '수령인', '고객명', '수신자'];
                    } else if (lower.includes('상품') || lower.includes('품목') || lower.includes('제품') || lower.includes('품명')) {
                        headerToKeywords[hName] = ['상품명', '품목명', '제품명', '품명'];
                    } else {
                        // 정확한 매칭 시도: 업체 헤더명 그 자체를 키워드로
                        headerToKeywords[hName] = [hName];
                    }
                }
            }

            const orderMatchIndices: number[] = isHeaderBasedMatch
                ? matchHeaderNames.map(hName => {
                    const kws = headerToKeywords[hName] || [hName];
                    // 연락처는 구매자전화번호보다 수취인전화번호 우선
                    if (kws.includes('연락처')) {
                        const recv = findColIdx(orderHeader, ['수취인전화', '수취인연락', '받는분전화', '받는분연락', '수령인전화', '수령인연락']);
                        if (recv !== -1) return recv;
                    }
                    return findColIdx(orderHeader, kws);
                })
                : [targetOrderIdx];

            // 주문서 측 매칭 키 후보 열 (묶음배송번호 우선이지만 업체가 주문번호로 회신하는 경우도 있음 — 제이제이 등)
            // → 아래에서 실제로 송장파일과 겹치는 열을 골라 targetOrderIdx를 교정한다.
            const orderKeyCandidateIdxs: number[] = [];
            if (!isHeaderBasedMatch) {
                if (targetOrderIdx !== -1) orderKeyCandidateIdxs.push(targetOrderIdx);
                for (const kws of [['묶음배송번호', '묶음배송'], ['주문번호', '주문정보', '오더번호', '접수번호'], ['고객주문번호']]) {
                    const ci = findColIdx(orderHeader, kws);
                    if (ci !== -1 && !orderKeyCandidateIdxs.includes(ci)) orderKeyCandidateIdxs.push(ci);
                }
            }

            /** 주문서 행에서 매칭 키를 생성 */
            const buildOrderMatchKey = (row: any[]): string => {
                if (!isHeaderBasedMatch) return normalizeOrderNum(row[targetOrderIdx]);
                return orderMatchIndices.map(idx => normalizeMatchValue(row[idx])).join('|');
            };

            // 주문서에서 매칭 키 추출: 그룹(품목 키워드) 필터 유무 두 버전
            // - orderKeysAll: 전체 주문서 (자동 재탐색 + 그룹체크 폴백 판정용)
            // - orderKeysGrouped: 이 품목 키워드에 해당하는 행만
            const targetKeywords = getKeywordsForCompany(companyName, pricingConfig);
            const orderKeysAll = new Set<string>();
            const orderKeysGrouped = new Set<string>();
            const rebuildOrderKeys = () => {
                orderKeysAll.clear(); orderKeysGrouped.clear();
                for (let i = headerIdx + 1; i < orderAoa.length; i++) {
                    const row = orderAoa[i]; if (!row) continue;
                    const key = buildOrderMatchKey(row);
                    if (!key) continue;
                    orderKeysAll.add(key);
                    if (skipGroupCheck || isRowMatchingCompany(row, targetKeywords)) orderKeysGrouped.add(key);
                }
            };
            rebuildOrderKeys();
            // 업체 파일 열 자동 재탐색용 키 집합은 후보 열 전체를 합쳐서 전달
            // (업체가 묶음배송번호/주문번호 중 무엇으로 회신했는지 모르므로)
            const orderKeys = new Set<string>(orderKeysAll);
            for (const ci of orderKeyCandidateIdxs) {
                if (ci === targetOrderIdx) continue;
                for (let i = headerIdx + 1; i < orderAoa.length; i++) {
                    const row = orderAoa[i]; if (!row) continue;
                    const k = normalizeOrderNum(row[ci]);
                    if (k) orderKeys.add(k);
                }
            }

            // 업체 파일(들) → invoiceMap 빌드 (여러 파일이면 합침)
            const invoiceMap = new Map<string, string[]>();
            const manualKeys = new Set<string>();
            // 기록용에 '주문서에 없는 송장'으로 남길 후보: 이번 주문서 주문이 하나라도 들어 있는(=이 업체 것이 맞는) 파일만
            const vendorAoas: { aoa: any[][]; partialMap: Map<string, string[]> }[] = [];
            for (const vf of vendorFiles) {
                const vendorBuffer = await vf.arrayBuffer();
                let vAoa: any[][] = [];
                try {
                    const vwb = XLSX.read(vendorBuffer, { type: 'array' });
                    vAoa = XLSX.utils.sheet_to_json(vwb.Sheets[vwb.SheetNames[0]], { header: 1 });
                    collectManualInvoiceKeys(vAoa, manualKeys);
                } catch { /* 수동 개수만 못 셈 */ }
                const partialMap = await buildInvoiceMap(vendorBuffer, companyName, pricingConfig, orderKeys);
                vendorAoas.push({ aoa: vAoa, partialMap });
                for (const [key, vals] of partialMap) {
                    const existing = invoiceMap.get(key) || [];
                    for (const v of vals) {
                        if (!existing.includes(v)) existing.push(v);
                    }
                    invoiceMap.set(key, existing);
                }
            }
            // 디버그: 매칭 진단 로그
            const sampleOrderKeys = [...orderKeys].slice(0, 3);
            const sampleMapKeys = [...invoiceMap.keys()].slice(0, 3);
            console.log(`[송장] processFiles - 업체: ${companyName}, 송장파일 ${vendorFiles.length}개, 주문서 행수: ${orderAoa.length}, 매칭기준: ${isHeaderBasedMatch ? matchHeaderNames.join('+') : '주문번호'}, 키수: ${orderKeys.size}, map크기=${invoiceMap.size}`);
            console.log(`[송장] 디버그 - targetOrderIdx: ${targetOrderIdx}, 주문서 헤더: [${orderHeader?.slice(0, 5).join(', ')}], 키워드: [${targetKeywords.join(', ')}]`);
            console.log(`[송장] 디버그 - 주문서 키 샘플: [${sampleOrderKeys.join(', ')}], 송장맵 키 샘플: [${sampleMapKeys.join(', ')}]`);
            if (orderKeys.size > 0 && invoiceMap.size > 0) {
                let debugHits = 0;
                for (const k of orderKeys) { if (invoiceMap.has(k)) { debugHits++; if (debugHits >= 5) break; } }
                console.log(`[송장] 디버그 - 키 교차 매칭: ${debugHits}건`);
            }

            // ── 주문서 매칭 열 자동 교정 ──
            // 매칭은 묶음배송번호(B열) 우선이지만, 업체가 주문번호(C열)로 회신하는 경우가 있다(제이제이 등).
            // 현재 열로 교차 매칭 0건이면 다른 후보 열로 바꿔 실제로 겹치는 열을 쓴다.
            // (서한푸드처럼 '주문번호' 헤더에 묶음배송번호가 들어오는 업체는 B열이 이미 맞아 교정 안 함)
            if (!isHeaderBasedMatch && invoiceMap.size > 0 && orderKeyCandidateIdxs.length > 1) {
                const hitsForCol = (colIdx: number): number => {
                    const seen = new Set<string>();
                    for (let i = headerIdx + 1; i < orderAoa.length; i++) {
                        const row = orderAoa[i]; if (!row) continue;
                        const k = normalizeOrderNum(row[colIdx]);
                        if (k && !seen.has(k) && invoiceMap.has(k)) seen.add(k);
                    }
                    return seen.size;
                };
                if (hitsForCol(targetOrderIdx) === 0) {
                    let bestIdx = -1, bestHits = 0;
                    for (const ci of orderKeyCandidateIdxs) {
                        if (ci === targetOrderIdx) continue;
                        const h = hitsForCol(ci);
                        if (h > bestHits) { bestHits = h; bestIdx = ci; }
                    }
                    if (bestIdx !== -1) {
                        console.log(`[송장] ⚠ 주문서 매칭열 ${targetOrderIdx}(${orderHeader?.[targetOrderIdx]})로 0건 → 열 ${bestIdx}(${orderHeader?.[bestIdx]})로 교정 (${bestHits}건 매칭)`);
                        targetOrderIdx = bestIdx;
                        rebuildOrderKeys();
                    }
                }
            }

            // 그룹체크 폴백: 품목 키워드로 골라낸 행으로는 매칭 0건인데
            // 송장파일 주문번호가 (그룹 무관) 주문서에 실제로 존재하면
            // → 이 품목의 키워드 설정이 누락/불일치한 것으로 보고 그룹체크 없이 매칭.
            // (송장파일은 이미 이 업체 전용이므로, 파일 주문번호가 주문서에 있으면 그 파일은 이 주문서 대응이 맞음.
            //  다른 품목 세션에 잘못 뿌려진 파일은 파일 주문번호가 그 주문서에 없어 hitAll=0 → 폴백 안 함)
            let effectiveSkipGroupCheck = skipGroupCheck;
            if (!skipGroupCheck && invoiceMap.size > 0) {
                let hitGrouped = 0, hitAll = 0;
                for (const k of orderKeysGrouped) if (invoiceMap.has(k)) hitGrouped++;
                for (const k of orderKeysAll) if (invoiceMap.has(k)) hitAll++;
                if (hitGrouped === 0 && hitAll > 0) {
                    effectiveSkipGroupCheck = true;
                    console.log(`[송장] ⚠ 품목 키워드로 주문서 행 선별 실패(매칭 0건) → 송장파일 주문번호 ${hitAll}건이 주문서에 존재하므로 그룹체크 없이 재매칭`);
                }
            }

            // 주문번호 합치기 업체: 같은 주문번호의 여러 묶음배송번호가 발주서 1행(첫 묶음배송번호)으로 나가므로
            // 업체 송장도 그 번호로만 온다 → 송장 없는 나머지 묶음배송번호에 같은 주문번호의 송장을 채움
            if (pricingConfig?.[companyName]?.mergeSameOrder && !isHeaderBasedMatch && invoiceMap.size > 0) {
                let orderNoIdx = (orderHeader || []).findIndex((h: any) => String(h || '').replace(/\s+/g, '') === '주문번호');
                if (orderNoIdx === -1) orderNoIdx = findColIdx(orderHeader, ['주문번호']);
                if (orderNoIdx !== -1 && orderNoIdx !== targetOrderIdx) {
                    const invByOrderNo = new Map<string, string[]>();
                    for (let i = headerIdx + 1; i < orderAoa.length; i++) {
                        const row = orderAoa[i]; if (!row) continue;
                        const on = normalizeOrderNum(row[orderNoIdx]);
                        const inv = invoiceMap.get(buildOrderMatchKey(row));
                        if (on && inv && inv.length > 0 && !invByOrderNo.has(on)) invByOrderNo.set(on, inv);
                    }
                    let filled = 0;
                    for (let i = headerIdx + 1; i < orderAoa.length; i++) {
                        const row = orderAoa[i]; if (!row) continue;
                        const key = buildOrderMatchKey(row);
                        if (!key || invoiceMap.has(key)) continue;
                        const inv = invByOrderNo.get(normalizeOrderNum(row[orderNoIdx]));
                        if (inv) { invoiceMap.set(key, [...inv]); filled++; }
                    }
                    if (filled > 0) console.log(`[송장] 주문번호 합치기: 같은 주문번호 송장으로 묶음배송번호 ${filled}건 채움`);
                }
            }

            // 송장 양식 헤더가 있으면 사용, 없으면 발주서 헤더 사용
            const companyConfig = pricingConfig?.[companyName];
            const useCustomInvoiceHeaders = companyConfig?.invoiceHeaders && companyConfig.invoiceHeaders.length > 0;
            const invoiceHeader = useCustomInvoiceHeaders ? companyConfig.invoiceHeaders! : orderHeader;

            // 헤더 매핑: 발주서 헤더 → 송장 헤더 인덱스 매핑 (먼저 빌드)
            const headerMapping: Record<number, number> = {};
            if (useCustomInvoiceHeaders) {
                for (let i = 0; i < orderHeader.length; i++) {
                    const orderColName = String(orderHeader[i] || '').toLowerCase().trim();
                    for (let j = 0; j < invoiceHeader.length; j++) {
                        const invColName = String(invoiceHeader[j] || '').toLowerCase().trim();
                        if (orderColName === invColName ||
                            (orderColName.includes('받는') && invColName.includes('받는')) ||
                            (orderColName.includes('전화') && invColName.includes('전화')) ||
                            (orderColName.includes('주소') && invColName.includes('주소')) ||
                            (orderColName.includes('상품') && invColName.includes('상품')) ||
                            (orderColName.includes('품목') && invColName.includes('품목')) ||
                            (orderColName.includes('수량') && invColName.includes('수량')) ||
                            (orderColName.includes('주문') && invColName.includes('주문')) ||
                            (orderColName.includes('배송') && invColName.includes('배송'))) {
                            headerMapping[i] = j;
                            break;
                        }
                    }
                }
            }

            let targetInvIdx = findColIdx(invoiceHeader, ['운송장', '송장번호', '송장']);
            if (targetInvIdx === -1) targetInvIdx = 4; // 기본 E열 폴백
            let targetCourierIdx = findColIdx(invoiceHeader, ['택배사', '배송사']);
            if (targetCourierIdx === -1) targetCourierIdx = 3; // 기본 D열 폴백
            let targetQtyIdx = findColIdx(orderHeader, ['수량']);

            // 키워드로 못 찾으면 매핑을 통해 역추적: invoiceHeader에서 해당 필드를 찾고, 매핑의 역으로 orderHeader 인덱스를 구함
            if (useCustomInvoiceHeaders && targetOrderIdx === -1) {
                const invOrderCol = findColIdx(invoiceHeader, ['주문번호', '주문정보', '오더번호']);
                if (invOrderCol !== -1) {
                    for (const [orderIdx, invIdx] of Object.entries(headerMapping)) {
                        if (invIdx === invOrderCol) { targetOrderIdx = Number(orderIdx); break; }
                    }
                }
            }
            if (useCustomInvoiceHeaders && targetInvIdx === -1) {
                const invTrackCol = findColIdx(invoiceHeader, ['운송장', '송장번호', '송장']);
                if (invTrackCol !== -1) targetInvIdx = invTrackCol;
            }

            if (!isHeaderBasedMatch && targetOrderIdx === -1) {
                throw new Error("주문서에서 '주문번호' 열을 찾을 수 없습니다.");
            }
            if (isHeaderBasedMatch && orderMatchIndices.some(idx => idx === -1)) {
                const missingHeaders = matchHeaderNames.filter((_, i) => orderMatchIndices[i] === -1);
                throw new Error(`주문서에서 매칭 기준에 해당하는 열을 찾을 수 없습니다: ${missingHeaders.join(', ')}`);
            }

            const mgmtRows: any[][] = [invoiceHeader];
            const uploadRows: any[][] = [invoiceHeader];
            let uploadCount = 0, mgmtCount = 0;
            const failures: FailureDetail[] = [];
            // 플랫폼별 업로드 데이터 (플랫폼명 → 데이터 행 배열)
            const platformUploadData: Record<string, any[][]> = {};
            const processedKeys = new Set<string>();

            for (let i = headerIdx + 1; i < orderAoa.length; i++) {
                const row = orderAoa[i]; if (!row) continue;

                if (!effectiveSkipGroupCheck) {
                    if (!isRowMatchingCompany(row, targetKeywords)) continue;
                }

                const orderNum = normalizeOrderNum(row[targetOrderIdx]);
                const matchKeyVal = buildOrderMatchKey(row);
                if (processedKeys.has(matchKeyVal)) continue;
                const invoices = invoiceMap.get(matchKeyVal);
                if (invoices && invoices.length > 0) {
                    processedKeys.add(matchKeyVal);
                    uploadCount++;
                    invoices.forEach(inv => {
                        mgmtCount++;
                        let newRow: any[];

                        // 커스텀 헤더 사용 시 데이터 재배치
                        if (useCustomInvoiceHeaders) {
                            newRow = new Array(invoiceHeader.length).fill('');
                            // 발주서 데이터를 송장 헤더에 매핑
                            for (let oldIdx = 0; oldIdx < row.length; oldIdx++) {
                                const newIdx = headerMapping[oldIdx];
                                if (newIdx !== undefined) {
                                    newRow[newIdx] = row[oldIdx];
                                }
                            }
                        } else {
                            newRow = [...row];
                        }

                        if (targetInvIdx !== -1) newRow[targetInvIdx] = inv;
                        if (targetCourierIdx !== -1) newRow[targetCourierIdx] = getCourierName(companyName, pricingConfig);
                        if (invoices.length > 1 && targetQtyIdx !== -1) newRow[targetQtyIdx] = 1;
                        mgmtRows.push(newRow);
                    });

                    // 플랫폼별 업로드 행 분기 (주문번호당 1행)
                    const rowPlatform = orderPlatformMap?.get(orderNum) || null;
                    if (rowPlatform && platformConfigs?.[rowPlatform]?.invoiceColumns) {
                        // 비-쿠팡 플랫폼: 해당 플랫폼 양식으로 업로드 행 생성
                        const invMapping = platformConfigs[rowPlatform].invoiceColumns!;
                        const maxCol = Math.max(invMapping.orderNumber, invMapping.trackingNumber, invMapping.courierName ?? 0) + 1;
                        const pRow = new Array(maxCol).fill('');
                        pRow[invMapping.orderNumber] = row[targetOrderIdx];
                        pRow[invMapping.trackingNumber] = invoices[0];
                        if (invMapping.courierName !== undefined) pRow[invMapping.courierName] = getCourierName(companyName, pricingConfig);
                        if (!platformUploadData[rowPlatform]) platformUploadData[rowPlatform] = [];
                        platformUploadData[rowPlatform].push(pRow);
                    } else {
                        // 쿠팡 (기본): 주문번호당 1행
                        let upRow: any[];
                        if (useCustomInvoiceHeaders) {
                            upRow = new Array(invoiceHeader.length).fill('');
                            for (let oldIdx = 0; oldIdx < row.length; oldIdx++) {
                                const newIdx = headerMapping[oldIdx];
                                if (newIdx !== undefined) {
                                    upRow[newIdx] = row[oldIdx];
                                }
                            }
                        } else {
                            upRow = [...row];
                        }

                        if (targetInvIdx !== -1) upRow[targetInvIdx] = invoices[0];
                        if (targetCourierIdx !== -1) upRow[targetCourierIdx] = getCourierName(companyName, pricingConfig);
                        uploadRows.push(upRow);
                    }
                } else {
                    // 그룹체크 폴백으로 전체 행을 도는 경우, 이 품목과 무관한 행까지 미매칭으로 잡히지 않도록
                    // 키워드로 이 품목에 해당하는 행만 실패로 기록
                    const belongsToCompany = !effectiveSkipGroupCheck || skipGroupCheck || isRowMatchingCompany(row, targetKeywords);
                    // 주문서 여러 개를 합치면 같은 주문이 두 번 나올 수 있어 한 번만 기록
                    if (belongsToCompany && !failures.some(f => f.orderNum === orderNum)) {
                        failures.push({ orderNum, recipient: String(row[26] || '알수없음'), reason: '송장 미매칭' });
                    }
                }
            }

            // ── 최종 구제 패스 ──
            // 여기까지 한 건도 못 만들었는데 송장파일의 주문번호가 "이번 주문서에 실제로 있으면",
            // 품목 키워드/그룹 필터에 걸려 빠진 것으로 보고 그 행들만 구제한다.
            // ⚠ 주문서에 없는 송장(업체가 누적 발송분 전체를 보내온 경우 등)은 절대 만들지 않는다.
            //    (예: 발주 2건인데 업체 파일 214행 → 214건이 통째로 변환되던 버그)
            if (uploadCount === 0 && invoiceMap.size > 0) {
                const orderRowByKey = new Map<string, any[]>();
                for (let i = headerIdx + 1; i < orderAoa.length; i++) {
                    const row = orderAoa[i]; if (!row) continue;
                    const k = buildOrderMatchKey(row);
                    if (k && !orderRowByKey.has(k)) orderRowByKey.set(k, row);
                }
                const courierName = getCourierName(companyName, pricingConfig);
                for (const [key, invs] of invoiceMap) {
                    if (!invs || invs.length === 0) continue;
                    const orderRow = orderRowByKey.get(key);
                    if (!orderRow) continue; // 이번 주문서에 없는 주문번호는 구제 대상 아님
                    const makeRow = (inv: string): any[] => {
                        let r: any[];
                        if (useCustomInvoiceHeaders) {
                            r = new Array(invoiceHeader.length).fill('');
                            for (let oi = 0; oi < orderRow.length; oi++) {
                                const ni = headerMapping[oi];
                                if (ni !== undefined) r[ni] = orderRow[oi];
                            }
                        } else {
                            r = [...orderRow];
                        }
                        if (targetInvIdx !== -1) r[targetInvIdx] = inv;
                        if (targetCourierIdx !== -1) r[targetCourierIdx] = courierName;
                        return r;
                    };
                    uploadCount++;
                    uploadRows.push(makeRow(invs[0]));
                    invs.forEach(inv => { mgmtCount++; mgmtRows.push(makeRow(inv)); });
                }
                console.log(uploadCount > 0
                    ? `[송장] 구제 패스로 ${uploadCount}건 생성 (품목 키워드 필터에서 빠졌던 주문)`
                    : `[송장] 구제 패스 대상 없음 — 송장파일 주문번호(${invoiceMap.size}건)가 이번 주문서에 하나도 없음`);
            }

            // ── 주문서에 없는 송장도 기록용에 남긴다 ──
            // 수동발주·쿠팡 원본에 없는 건도 업체가 보낸 송장 리스트 전부를 기록에 남긴다 (업로드용엔 안 넣음).
            // 줄 끝에 EXTRA_INVOICE_MARK를 붙여, 차수를 합칠 때 다른 차수에서 정상 변환된 줄과 겹치지 않게 한다.
            let extraCount = 0;
            {
                const usedTracks = new Set<string>();
                for (const r of mgmtRows.slice(1)) { const t = normalizeValue(r[targetInvIdx]).replace(/-/g, ''); if (t) usedTracks.add(t); }
                // 이번 주문서(다른 품목 포함)에 있는 주문의 송장은 그 주문 쪽에서 처리되니 빼고
                const sheetTracks = new Set<string>();
                for (const [k, vals] of invoiceMap) if (orderKeys.has(k) || orderKeysAll.has(k)) vals.forEach(v => sheetTracks.add(normalizeValue(v).replace(/-/g, '')));
                const courierName = getCourierName(companyName, pricingConfig);
                const invFieldIdx = new Map<string, number>();
                invoiceHeader.forEach((h: any, j: number) => { const f = invoiceFieldOf(h); if (f && !invFieldIdx.has(f)) invFieldIdx.set(f, j); });
                for (const { aoa, partialMap } of vendorAoas) {
                    let hits = 0;
                    for (const k of partialMap.keys()) if (orderKeys.has(k) || orderKeysAll.has(k)) { hits++; break; }
                    if (hits === 0 || aoa.length === 0) continue; // 이 업체 파일인지 모르는 파일은 남기지 않음
                    const vHeaderIdx = findVendorHeaderIdx(aoa);
                    const vHeaders = aoa[vHeaderIdx] || [];
                    let trackCol = -1;
                    for (let ci = 0; ci < vHeaders.length; ci++) {
                        if (invoiceFieldOf(vHeaders[ci]) === 'track' && columnLooksLikeTracking(aoa, ci, vHeaderIdx)) { trackCol = ci; break; }
                    }
                    // 송장 양식 칸 → 업체 파일 칸 (연락처가 여럿이면 받는 분 쪽)
                    const vFieldIdx = new Map<string, number>();
                    vHeaders.forEach((h: any, ci: number) => {
                        const f = invoiceFieldOf(h);
                        if (!f) return;
                        const prefer = /받는|수취|수령/.test(String(h ?? '').replace(/\s+/g, ''));
                        if (!vFieldIdx.has(f) || (prefer && f === 'phone')) vFieldIdx.set(f, ci);
                    });
                    for (let ri = vHeaderIdx + 1; ri < aoa.length; ri++) {
                        const vRow = aoa[ri];
                        if (!Array.isArray(vRow) || !vRow.some(c => c != null && String(c).trim() !== '')) continue;
                        const track = pickRowTracking(vRow, vHeaders, trackCol);
                        if (!track || usedTracks.has(track) || sheetTracks.has(track)) continue;
                        // 이번 주문서에 있는 주문번호가 적힌 줄이면 그 주문 쪽 일(품목 필터 등)이라 여기선 안 남김
                        if (!isHeaderBasedMatch && vRow.some(c => { const k = normalizeOrderNum(c); return k.length >= 8 && (orderKeys.has(k) || orderKeysAll.has(k)); })) continue;
                        usedTracks.add(track);
                        const r = new Array(Math.max(invoiceHeader.length, targetInvIdx + 1, targetCourierIdx + 1)).fill('');
                        for (const [f, j] of invFieldIdx) {
                            if (f === 'track' || f === 'courier') continue;
                            const ci = vFieldIdx.get(f);
                            if (ci !== undefined && vRow[ci] != null) r[j] = vRow[ci];
                        }
                        if (targetInvIdx !== -1) r[targetInvIdx] = track;
                        if (targetCourierIdx !== -1) r[targetCourierIdx] = courierName;
                        r.push(EXTRA_INVOICE_MARK);
                        mgmtRows.push(r);
                        extraCount++;
                    }
                }
                if (extraCount > 0) console.log(`[송장] ${companyName}: 주문서에 없는 송장 ${extraCount}건 기록용에 추가`);
            }

            // 플랫폼별 업로드 워크북 생성
            const platformUploadWorkbooks: Record<string, PlatformUploadResult> = {};
            const now = new Date();
            const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            for (const [platform, rows] of Object.entries(platformUploadData)) {
                const invMapping = platformConfigs![platform].invoiceColumns!;
                const invSampleHeaders = platformConfigs![platform].sampleHeaders;
                let pHeader: any[];
                if (invSampleHeaders && invSampleHeaders.length > 0) {
                    // 실제 송장 업로드 양식 헤더 사용
                    pHeader = [...invSampleHeaders];
                    // 데이터 행도 양식 길이에 맞춤
                    const fullRows = rows.map(r => {
                        const full = new Array(pHeader.length).fill('');
                        for (let c = 0; c < r.length && c < full.length; c++) full[c] = r[c];
                        return full;
                    });
                    rows.splice(0, rows.length, ...fullRows);
                } else {
                    const maxCol = Math.max(invMapping.orderNumber, invMapping.trackingNumber, invMapping.courierName ?? 0) + 1;
                    pHeader = new Array(maxCol).fill('');
                    pHeader[invMapping.orderNumber] = '주문번호';
                    pHeader[invMapping.trackingNumber] = '운송장번호';
                    if (invMapping.courierName !== undefined) pHeader[invMapping.courierName] = '택배사';
                }
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([pHeader, ...rows]), '업로드용');
                platformUploadWorkbooks[platform] = {
                    workbook: wb,
                    fileName: `${dateStr} [송장] ${bizShort ? bizShort + ' ' : ''}${companyName} ${platform}.xlsx`,
                    count: rows.length
                };
            }

            const mgmtWb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(mgmtWb, XLSX.utils.aoa_to_sheet(mgmtRows), "기록용");
            const uploadWb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(uploadWb, XLSX.utils.aoa_to_sheet(uploadRows), "업로드용");
            setResults({
                mgmtWorkbook: mgmtWb,
                uploadWorkbook: uploadWb,
                mgmtFileName: `${dateStr} [송장] ${bizShort ? bizShort + ' ' : ''}${companyName} 기록용.xlsx`,
                uploadFileName: `${dateStr} [송장] ${bizShort ? bizShort + ' ' : ''}${companyName}.xlsx`,
                companyStats: { [companyName]: { mgmt: mgmtCount, upload: uploadCount, failures, manual: manualKeys.size, extra: extraCount } },
                header: invoiceHeader,
                rows: mgmtRows.slice(1),
                uploadRows: uploadRows.slice(1),
                platformUploadWorkbooks: Object.keys(platformUploadWorkbooks).length > 0 ? platformUploadWorkbooks : undefined
            });
            setStatus('success');
        } catch (err: any) {
            console.error("Merge Error:", err);
            setError(err.message);
            setStatus('error');
        }
    }, []);

    const reset = () => { setStatus('idle'); setError(null); setResults(null); };
    return { status, error, processFiles, reset, results };
};
