
import { useState, useCallback, useEffect } from 'react';
import { getAddressChanges, applyAddressChanges, markAddressChangesApplied } from '../services/addressChanges';
import { GoogleGenAI } from "@google/genai";
import type { ProcessingStatus, AnalysisResult, PricingConfig, CompanyConfig, ProductPricing, ExcludedOrder, ManualOrder, UnmatchedOrder, OrderFormFieldKey, VendorInvoiceFieldKey } from '../types';
import { BUSINESS_INFO, getBusinessInfo } from '../types';
import { findProductConfig } from '../pricing';

declare var XLSX: any;

// 모듈 수준 Gemini 캐시 — 동일 세션 내 재처리 시 동일 품목명 재질의 방지
const geminiProductCache: Map<string, [string, ProductPricing] | null> = new Map();
export function clearProductMatchCache() { geminiProductCache.clear(); }
// 마지막으로 매칭 처리한 마스터 파일의 식별자. 파일이 바뀌면(등록상품명 교체 등) 캐시를 비운다 —
// 안 비우면 이전 파일 때의 매칭 결과(특히 매칭 실패=null)가 재사용되어 무관한 발주서까지 오염된다.
let lastProcessedFileKey = '';
export function preSetProductMatchCache(cacheKey: string, value: [string, ProductPricing]): void { geminiProductCache.set(cacheKey, value); }

export interface OrderItem {
    registeredProductName: string; // 등록상품명 (원본 엑셀)
    registeredOptionName: string;  // 등록옵션명 (원본 엑셀)
    matchedProductKey: string;     // 매칭된 품목키 (summary 키와 동일)
    qty: number;
    recipientName: string;         // 수취인명 (누락 이름 계산용)
    orderNumber: string;           // 원본 주문번호 (autoConsolidate로 합산된 경우 콤마로 나열)
    bundleNumber: string;          // 묶음배송번호
    orderHour?: number;            // 고객 주문 시각(0~23시, 마스터 주문일 칸) — 매출현황 판매추이 시간대 보기용
}

export type ProcessedResult = {
    workbook: any;
    fileName: string;
    summary: AnalysisResult;
    depositSummary: string;
    depositSummaryExcel: string;
    dailySummaries: { date: string, content: string }[];
    rows: any[][];
    rowOrderNumbers?: string[]; // rows와 동일한 순서/길이의 원본 주문번호 목록 (저장용)
    rowBundleNumbers?: string[]; // rows와 동일한 순서/길이의 묶음배송번호 목록 (저장용)
    rowRecipientNames?: string[]; // rows와 동일한 순서/길이의 수취인 이름 목록 (저장용 — 업체 발주양식에 이름 칸이 없어도 검색되도록)
    rowPricing?: { supplyPrice: number; sellingPrice: number; margin: number }[]; // rows와 동일한 순서/길이의 공급가/판매가/마진 목록 (저장용)
    rowKeys?: string[]; // rows와 나란한 줄 이름표 — 미리보기 작업(수정·추가·삭제)을 다시 만든 발주서에 다시 적용할 때 줄을 찾는 데 씀
    registeredProductNames: Record<string, string>;
    orderItems: OrderItem[];
    includedOrderNumbers: string[];
    originalOrderCount?: number; // 합산 전 원본 주문 수 (autoConsolidate 사용 시)
    consolidationLog?: ConsolidationLogEntry[]; // 합산 변환 내역
    preConsolidationByGroup?: Record<string, number>; // 합산 전 groupName별 수량 (누락 비교용)
    manualOrderCounts?: Record<string, number>; // 수동발주 수량 (productKey별) — 마진 계산에서 제외용
    sampleOrderCounts?: Record<string, number>; // 샘플 수동발주 수량 (productKey별) — 매출현황 마진에서 뺌
    // CS 재배송으로 덧붙인 행을 csRecordId별로 기억해 둔다. 되돌리기 때 이 기록으로
    // 해당 행과 집계분만 정확히 걷어낸다 (이름 매칭 같은 역추적 없이).
    reshipEntries?: Record<string, { rows: any[][]; summaryKey: string; count: number; totalPrice: number }>;
};

export interface ConsolidationLogEntry {
    recipientName: string;
    recipientPhone: string;
    before: { displayName: string; qty: number }[]; // 변환 전
    after: { displayName: string; qty: number }[];   // 변환 후
}

export const getKeywordsForCompany = (companyName: string, pricingConfig?: PricingConfig): string[] => {
    // 하드코딩 폴백 (기존 사용자 localStorage에 keywords 없을 때)
    const hardcoded: Record<string, string[]> = {
        '제이제이': ['귤_제이', '은갈치', '순살 갈치', '한라봉_J'],
        '귤_제이': ['귤_제이', '은갈치', '순살 갈치', '한라봉_J'],
        '연두': ['총각김치', '포기김치', '배추김치'],
        '답도': ['한라봉', '답도', '한라봉_답도'],
        '한라봉_답도': ['한라봉', '답도', '한라봉_답도'],
        '웰그린': ['구좌 당근', '과일선물세트', '부사 사과', '부사사과'],
        '팜플로우': ['과일선물세트'],
    };

    // config에 keywords가 있으면 우선 사용, 없으면 하드코딩 폴백
    const configKeywords = pricingConfig?.[companyName]?.keywords;
    const base = configKeywords && configKeywords.length > 0
        ? configKeywords
        : (hardcoded[companyName] || companyName.split(',').map(s => s.trim()));
    const keywords = new Set<string>(base);

    // pricingConfig에서 사용자가 설정한 aliases(별칭)도 동적으로 추가
    if (pricingConfig?.[companyName]?.products) {
        for (const product of Object.values(pricingConfig[companyName].products)) {
            if (product.aliases) product.aliases.forEach(a => { if (a) keywords.add(a); });
        }
    }

    return Array.from(keywords);
};

/** 기본 매칭 열: K열(등록상품명) */
export const DEFAULT_GROUP_COL_IDX = 10;

/** 업체별 매칭 열 (업체/품목에서 지정, 없으면 K열) */
export const getGroupColIdx = (companyName: string, pricingConfig?: PricingConfig): number => {
    const c = pricingConfig?.[companyName]?.groupColIdx;
    return typeof c === 'number' && c >= 0 ? c : DEFAULT_GROUP_COL_IDX;
};

/** 열 번호 → 엑셀 열 문자 (0→A, 10→K, 26→AA) */
export const colIdxToLetter = (idx: number): string => {
    let s = '';
    let n = idx + 1;
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
};

/**
 * 매칭 열을 K열이 아닌 열로 지정한 업체 라우팅.
 * 그 열 값에 업체 등록상품명 키워드가 들어 있으면 그 업체 (가장 앞에서 찾은 키워드 우선).
 * K열 값이 K열 업체의 키워드와 완전일치하는 행은 기존대로 그 업체 몫이라 건드리지 않는다.
 * 반환 '' = 해당 없음 → 기존 K열 라우팅으로 진행
 */
export const matchCustomGroupColCompany = (row: any[], pricingConfig?: PricingConfig): string => {
    if (!row || !pricingConfig) return '';
    const norm = (v: any) => String(v ?? '').replace(/\s+/g, '').normalize('NFC');
    const names = Object.keys(pricingConfig);
    const customNames = names.filter(n => getGroupColIdx(n, pricingConfig) !== DEFAULT_GROUP_COL_IDX);
    if (customNames.length === 0) return '';
    const kVal = norm(row[DEFAULT_GROUP_COL_IDX]);
    if (kVal) {
        for (const n of names) {
            if (getGroupColIdx(n, pricingConfig) !== DEFAULT_GROUP_COL_IDX) continue;
            if (getKeywordsForCompany(n, pricingConfig).some(k => norm(k) === kVal)) return '';
        }
    }
    let best = '';
    let bestPos = Infinity;
    for (const n of customNames) {
        const val = norm(row[getGroupColIdx(n, pricingConfig)]);
        if (!val) continue;
        for (const k of getKeywordsForCompany(n, pricingConfig)) {
            const kn = norm(k);
            if (!kn) continue;
            const pos = val.indexOf(kn);
            if (pos !== -1 && pos < bestPos) { bestPos = pos; best = n; }
        }
    }
    return best;
};

class StatsManager {
    total: Record<string, { count: number, totalPrice: number }> = {};
    daily: Record<string, Record<string, { count: number, totalPrice: number }>> = {};
    senderName: string;
    constructor(senderName: string = '안군농원') { this.senderName = senderName; }

    add(displayName: string, count: number, price: number, dateStr: string | null) {
        if (!this.total[displayName]) this.total[displayName] = { count: 0, totalPrice: 0 };
        this.total[displayName].count += count;
        this.total[displayName].totalPrice += count * price;

        if (dateStr) {
            if (!this.daily[dateStr]) this.daily[dateStr] = {};
            if (!this.daily[dateStr][displayName]) this.daily[dateStr][displayName] = { count: 0, totalPrice: 0 };
            this.daily[dateStr][displayName].count += count;
            this.daily[dateStr][displayName].totalPrice += count * price;
        }
    }

    generateText(data: Record<string, { count: number, totalPrice: number }>, title: string, splitSections: boolean = false): string {
        // 총주문수는 품목(구매) 수량만 집계 — 택배(배송비) 라인은 실물 주문이 아니므로 제외
        const totalCount = Object.entries(data).filter(([name]) => !isParcelEntryName(name)).reduce((acc, [, curr]) => acc + curr.count, 0);
        const lines = [title, `총주문수\t${totalCount}개`, ''];

        if (!splitSections) {
            let grandTotal = 0;
            Object.entries(data)
                .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
                .forEach(([name, stat]) => {
                    lines.push(`${name}\t${stat.count}개\t${stat.totalPrice.toLocaleString()}원`);
                    grandTotal += stat.totalPrice;
                });
            lines.push('', `총 합계\t\t${grandTotal.toLocaleString()}원`, `(입금자 ${this.senderName})`);
            return lines.join('\n');
        }

        const { itemEntries, parcelEntries } = splitParcelEntries(data);
        let grandTotal = 0;
        if (itemEntries.length > 0) {
            lines.push('[품목구매]');
            let subtotal = 0;
            itemEntries.forEach(([name, stat]) => {
                lines.push(`${name}\t${stat.count}개\t${stat.totalPrice.toLocaleString()}원`);
                subtotal += stat.totalPrice;
            });
            lines.push(`품목 소계\t\t${subtotal.toLocaleString()}원`);
            grandTotal += subtotal;
        }
        const parcelLines = renderParcelKakaoLines(parcelEntries);
        if (parcelLines.length > 0) {
            lines.push('', '[택배]', ...parcelLines);
            grandTotal += parcelEntries.reduce((a, [, s]) => a + s.totalPrice, 0);
        }
        lines.push('', `총 합계\t\t${grandTotal.toLocaleString()}원`, `(입금자 ${this.senderName})`);
        return lines.join('\n');
    }

    generateExcelText(data: Record<string, { count: number, totalPrice: number }>, title: string, splitSections: boolean = false): string {
        if (!splitSections) {
            const entries = Object.entries(data).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
            const totalCount = entries.reduce((acc, [, s]) => acc + s.count, 0);
            const grandTotal = entries.reduce((acc, [, s]) => acc + s.totalPrice, 0);
            const lines: string[] = [];
            entries.forEach(([name, stat], idx) => {
                let col1 = idx === 0 ? title : idx === 1 ? `총 ${totalCount}개` : '';
                let line = `${col1}\t${name}\t${stat.count}개\t${stat.totalPrice.toLocaleString()}`;
                if (idx === entries.length - 1) line += `\t${grandTotal.toLocaleString()}`;
                lines.push(line);
            });
            return lines.join('\n');
        }

        const { itemEntries, parcelEntries } = splitParcelEntries(data);
        const allEntries = [...itemEntries, ...parcelEntries];
        // 총 N개는 품목(구매) 수량만 집계 — 택배(배송비) 라인은 실물 주문이 아니므로 제외
        const totalCount = itemEntries.reduce((acc, [, s]) => acc + s.count, 0);
        const grandTotal = allEntries.reduce((acc, [, s]) => acc + s.totalPrice, 0);
        const lines: string[] = [];
        let rowIdx = 0;
        const pushSection = (label: string, entries: [string, { count: number, totalPrice: number }][]) => {
            if (entries.length === 0) return;
            lines.push(`${rowIdx === 0 ? title : rowIdx === 1 ? `총 ${totalCount}개` : ''}\t${label}\t\t`);
            rowIdx++;
            entries.forEach(([name, stat]) => {
                let col1 = rowIdx === 0 ? title : rowIdx === 1 ? `총 ${totalCount}개` : '';
                lines.push(`${col1}\t${name}\t${stat.count}개\t${stat.totalPrice.toLocaleString()}`);
                rowIdx++;
            });
        };
        pushSection('[품목구매]', itemEntries);
        // [택배]: 품목별 반복 대신 배송비 단가별 압축
        const parcelGroups = groupParcelByRate(parcelEntries);
        if (parcelGroups.length > 0) {
            lines.push(`${rowIdx === 0 ? title : rowIdx === 1 ? `총 ${totalCount}개` : ''}\t[택배]\t\t`);
            rowIdx++;
            const parcelRows = parcelGroups.length === 1
                ? [`택배비\t${parcelGroups[0].count}건 × ${parcelGroups[0].rate.toLocaleString()}원\t${parcelGroups[0].totalPrice.toLocaleString()}`]
                : parcelGroups.map(g => `택배비 ${g.rate.toLocaleString()}원\t${g.count}건\t${g.totalPrice.toLocaleString()}`);
            parcelRows.forEach(r => {
                lines.push(`${rowIdx === 0 ? title : rowIdx === 1 ? `총 ${totalCount}개` : ''}\t${r}`);
                rowIdx++;
            });
        }
        if (lines.length > 0) lines[lines.length - 1] += `\t${grandTotal.toLocaleString()}`;
        return lines.join('\n');
    }
}

/** 이름이 " (택배)"로 끝나는 항목을 택배(배송비) 라인으로, 나머지를 품목구매 라인으로 분리 (정렬 포함) */
function splitParcelEntries(data: Record<string, { count: number, totalPrice: number }>): {
    itemEntries: [string, { count: number, totalPrice: number }][];
    parcelEntries: [string, { count: number, totalPrice: number }][];
} {
    const sorted = Object.entries(data).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    return {
        itemEntries: sorted.filter(([name]) => !isParcelEntryName(name)),
        parcelEntries: sorted.filter(([name]) => isParcelEntryName(name)),
    };
}

export const PARCEL_SUFFIX = ' (택배)';
export function isParcelEntryName(name: string): boolean {
    return name.endsWith(PARCEL_SUFFIX);
}

/** [택배] 섹션을 품목별 반복 대신 배송비 단가별로 묶어 압축.
 *  단가(= 합계/건수 반올림)가 같은 항목끼리 합산해 단가 오름차순으로 반환. */
export function groupParcelByRate(
    parcelEntries: [string, { count: number, totalPrice: number }][]
): { rate: number; count: number; totalPrice: number }[] {
    const byRate = new Map<number, { count: number; totalPrice: number }>();
    for (const [, stat] of parcelEntries) {
        if (stat.count <= 0) continue;
        const rate = Math.round(stat.totalPrice / stat.count);
        const g = byRate.get(rate) || { count: 0, totalPrice: 0 };
        g.count += stat.count;
        g.totalPrice += stat.totalPrice;
        byRate.set(rate, g);
    }
    return [...byRate.entries()]
        .map(([rate, g]) => ({ rate, count: g.count, totalPrice: g.totalPrice }))
        .sort((a, b) => a.rate - b.rate);
}

/** [택배] 섹션 본문 라인(카카오톡 텍스트용, 헤더 '[택배]' 제외). 단가 균일이면 1줄, 여러 단가면 단가별 줄 + 택배 소계. */
export function renderParcelKakaoLines(
    parcelEntries: [string, { count: number, totalPrice: number }][]
): string[] {
    const groups = groupParcelByRate(parcelEntries);
    if (groups.length === 0) return [];
    if (groups.length === 1) {
        const g = groups[0];
        return [`택배비\t${g.count.toLocaleString()}건 × ${g.rate.toLocaleString()}원\t${g.totalPrice.toLocaleString()}원`];
    }
    const lines = groups.map(g => `택배비 ${g.rate.toLocaleString()}원\t${g.count.toLocaleString()}건\t${g.totalPrice.toLocaleString()}원`);
    const subtotal = groups.reduce((a, g) => a + g.totalPrice, 0);
    lines.push(`택배 소계\t\t${subtotal.toLocaleString()}원`);
    return lines;
}

const findHeaderRowIndex = (aoa: any[][]): number => {
    for (let i = 0; i < Math.min(aoa.length, 20); i++) {
        const row = aoa[i];
        if (!row) continue;
        const rowStr = row.join(' ').toLowerCase();
        if (rowStr.includes('주문번호') || (rowStr.includes('수취인') && rowStr.includes('전화번호')) || rowStr.includes('상품명') || rowStr.includes('그룹')) return i;
    }
    return 0;
};

const parseDateFromRow = (row: any[], dateColIdx: number): string | null => {
    if (dateColIdx === -1) return null;
    const val = row[dateColIdx];
    if (!val) return null;
    const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
    try {
        if (typeof val === 'number') {
            const d = new Date((val - 25569) * 86400 * 1000);
            return `${d.getMonth() + 1}/${d.getDate()} (${weekdays[d.getDay()]})`;
        }
        const date = new Date(String(val).trim());
        if (!isNaN(date.getTime())) return `${date.getMonth() + 1}/${date.getDate()} (${weekdays[date.getDay()]})`;
    } catch (e) { }
    return null;
};

// 주문일 칸("2026-07-02 07:50:29" 또는 엑셀 날짜 숫자)에서 시(0~23)만 뽑음. 시각이 없으면 undefined
const parseHourFromRow = (row: any[], dateColIdx: number): number | undefined => {
    if (dateColIdx === -1) return undefined;
    const val = row[dateColIdx];
    if (val === null || val === undefined || val === '') return undefined;
    if (typeof val === 'number') {
        const frac = val % 1;
        if (frac === 0) return undefined;
        return Math.min(23, Math.floor(frac * 24 + 1e-6));
    }
    const m = String(val).match(/(\d{1,2}):\d{2}/);
    if (!m) return undefined;
    const h = parseInt(m[1]);
    return h >= 0 && h <= 23 ? h : undefined;
};

/** 같은 kg 후보가 여럿일 때(예: 3kg 소과(2S) / 3kg 로얄과(S~M)) 품목 이름의 낱말(2글자 이상)이
 *  주문 상품명·옵션에 몇 개 들어 있는지로 고른다. 1등이 하나면 그것만, 동점이면 그대로 돌려준다. */
const narrowByOptionWords = <T,>(cands: T[], getEntry: (c: T) => [string, ProductPricing], text: string): T[] => {
    if (cands.length <= 1) return cands;
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');
    const hay = norm(text);
    const score = (c: T) => {
        const [key, p] = getEntry(c);
        const words = new Set(`${p.displayName || ''} ${key}`.toLowerCase().split(/[^0-9a-z가-힣]+/).filter(w => w.length >= 2 && !/^\d+(\.\d+)?kg$/.test(w)));
        let n = 0;
        words.forEach(w => { if (hay.includes(w)) n++; });
        return n;
    };
    const scored = cands.map(c => ({ c, s: score(c) }));
    const max = Math.max(...scored.map(x => x.s));
    const top = scored.filter(x => x.s === max).map(x => x.c);
    return top.length < cands.length ? top : cands;
};

const findBestMatchForProduct = async (
    ai: GoogleGenAI | null,
    cache: Map<string, [string, ProductPricing] | null>,
    companyName: string,
    rawProductName: string,
    companyProducts: { [productKey: string]: ProductPricing },
    fallbackMatcher: (config: PricingConfig, companyName: string, productName: string) => [string, ProductPricing & { margin: number }] | null,
    pricingConfig: PricingConfig,
    groupColValue?: string,  // K열 등록상품명 (예: "대봉_실비김치")
    regOptionValue?: string  // 등록옵션명 (예: "2kg 1박스")
): Promise<[string, ProductPricing] | null> => {
    const cacheKey = `${companyName}::${rawProductName}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey)!;

    let availableEntries = Object.entries(companyProducts);
    if (availableEntries.length === 0) return null;

    if (companyName === '웰그린') {
        if (rawProductName.includes('A급')) {
            availableEntries = availableEntries.filter(([, p]) => p.displayName.includes('★A급'));
        } else {
            availableEntries = availableEntries.filter(([, p]) => !p.displayName.includes('★A급'));
        }
    }

    if (availableEntries.length === 1) return [availableEntries[0][0], availableEntries[0][1]];

    // -1. K열 기반 사전 매칭: 등록상품명에서 업체명을 제거한 품목 종류로 후보를 좁히고,
    //     옵션명의 kg로 정확한 사이즈 선택
    if (groupColValue) {
        // "대봉_실비김치" → 첫 "_" 이후가 품목 종류
        const underscoreIdx = groupColValue.indexOf('_');
        const productType = underscoreIdx !== -1
            ? groupColValue.slice(underscoreIdx + 1).trim()
            : groupColValue.trim();

        if (productType) {
            const lowerType = productType.toLowerCase();
            // siteProductName이 품목 종류와 일치하는 후보 필터 (siteProductName 없으면 displayName으로 폴백)
            const typeMatched = availableEntries.filter(([, p]) => {
                if (p.siteProductName) return lowerType.includes(p.siteProductName.toLowerCase());
                return (p.displayName || '').toLowerCase().includes(lowerType);
            });

            // rawProductName이 typeMatched 밖의 다른 품목 키워드를 직접 포함하면 K열 좁히기가 오도적 → fallthrough
            const lowerRawForGroupCheck = rawProductName.toLowerCase();
            const hasDirectOutsideMatch = availableEntries.some(([key, p]) => {
                if (typeMatched.some(([k]) => k === key)) return false;
                const names = [p.displayName, p.siteProductName, ...(p.aliases || [])].filter(Boolean) as string[];
                return names.some(n => lowerRawForGroupCheck.includes(n.toLowerCase()));
            });

            if (!hasDirectOutsideMatch) {
                if (typeMatched.length === 1) {
                    // 후보가 하나면 바로 확정
                    const result: [string, ProductPricing] = [typeMatched[0][0], typeMatched[0][1]];
                    cache.set(cacheKey, result);
                    return result;
                }

                if (typeMatched.length > 1) {
                    // 후보가 여럿이면 옵션명 + 품목 키로 kg 매칭
                    const optionText = `${regOptionValue || ''} ${rawProductName}`;
                    const kgInOption = (optionText.match(/(\d+(?:\.\d+)?)\s*kg/gi) || []).map((m: string) => m.replace(/\s/g, '').toLowerCase());

                    if (kgInOption.length > 0) {
                        const kgMatched = typeMatched.filter(([key, p]) => {
                            const kg = [...(p.displayName.match(/(\d+(?:\.\d+)?)\s*kg/gi) || []), ...(key.match(/(\d+(?:\.\d+)?)\s*kg/gi) || [])]
                                .map(m => m.replace(/\s/g, '').toLowerCase());
                            return kg.some(k => kgInOption.includes(k));
                        });
                        // 같은 kg가 여럿(소과/로얄과 등)이면 옵션 낱말로 고르고, 그래도 못 고르면 아무거나 찍지 않고 아래 매칭으로 넘긴다
                        const picked = narrowByOptionWords(kgMatched, e => e, optionText);
                        if (picked.length === 1) {
                            const result: [string, ProductPricing] = [picked[0][0], picked[0][1]];
                            cache.set(cacheKey, result);
                            return result;
                        }
                        if (picked.length > 1) availableEntries = picked;
                    }

                    // kg 매칭 실패 — typeMatched로 좁히지 않고 기존 매칭으로 fallthrough
                    // (typeMatched에 없는 키워드 미설정 품목이 정답일 수 있음)
                }
            }
            // hasDirectOutsideMatch: rawProductName이 K열 좁히기 결과 밖의 품목 키워드와 직접 일치 → K열 결과 무시하고 fallthrough
            // typeMatched가 0이면 기존 availableEntries 그대로 사용
        }
    }

    const lowerRaw = rawProductName.toLowerCase();

    // 0. 정확한 siteProductName 매칭 (가장 우선)
    // rawProductName에 siteProductName이 포함되어 있는지 확인
    const extractKg = (s: string) => (s.match(/(\d+(?:\.\d+)?)\s*kg/gi) || []).map(m => m.replace(/\s/g, '').toLowerCase());
    const kgInRaw = extractKg(rawProductName);
    let siteMatches: { entry: [string, ProductPricing]; len: number }[] = [];
    for (const entry of availableEntries) {
        const siteName = entry[1].siteProductName;
        if (siteName && lowerRaw.includes(siteName.toLowerCase())) {
            siteMatches.push({ entry, len: siteName.length });
        }
    }
    if (siteMatches.length > 0) {
        // 동점(같은 siteProductName 길이)이 여럿이면 displayName의 kg가 원본과 일치하는 것 우선
        if (kgInRaw.length > 0 && siteMatches.length > 1) {
            const maxLen = Math.max(...siteMatches.map((m: { entry: [string, ProductPricing]; len: number }) => m.len));
            const tied = siteMatches.filter(m => m.len === maxLen);
            if (tied.length > 1) {
                const kgFiltered = tied.filter(m => {
                    // displayName 또는 품목 키에서 kg 추출해서 원본 주문 kg와 비교
                    const kgInDisplay = extractKg(m.entry[1].displayName);
                    const kgInKey = extractKg(m.entry[0]);
                    return [...kgInDisplay, ...kgInKey].some(k => kgInRaw.includes(k));
                });
                if (kgFiltered.length > 0) siteMatches = kgFiltered;
            }
        }
        const best = siteMatches.reduce((a, b) => b.len > a.len ? b : a);
        const result: [string, ProductPricing] = [best.entry[0], best.entry[1]];
        cache.set(cacheKey, result);
        return result;
    }

    // aliases 매칭 (Legacy support)
    let bestAlias: { entry: [string, ProductPricing]; len: number } | null = null;
    for (const entry of availableEntries) {
        const aliases = entry[1].aliases;
        if (!aliases) continue;
        for (const alias of aliases) {
            if (alias && lowerRaw.includes(alias.toLowerCase())) {
                if (!bestAlias || alias.length > bestAlias.len) {
                    bestAlias = { entry, len: alias.length };
                }
            }
        }
    }
    if (bestAlias) {
        const result: [string, ProductPricing] = [bestAlias.entry[0], bestAlias.entry[1]];
        cache.set(cacheKey, result);
        return result;
    }

    // 정규화 매칭: 쉼표/마침표/공백/특수문자(★☆※) 차이를 무시하고 displayName으로 매칭
    const normalize = (s: string) => s.toLowerCase().replace(/[★☆※,.\s]/g, '');
    const normalizedRaw = normalize(rawProductName);

    /** 매칭된 후보들 중 동점이면 ① kg, ② siteProductName↔K열 순으로 타이브레이킹 */
    const pickBestWithKgTiebreak = (candidates: { entry: [string, ProductPricing]; len: number }[]): [string, ProductPricing] | null => {
        if (candidates.length === 0) return null;
        const maxLen = Math.max(...candidates.map(c => c.len));
        let tied = candidates.filter(c => c.len === maxLen);
        // ① kg 타이브레이킹
        if (tied.length > 1 && kgInRaw.length > 0) {
            const kgFiltered = tied.filter(c => {
                const kg = [...extractKg(c.entry[1].displayName), ...extractKg(c.entry[0])];
                return kg.some(k => kgInRaw.includes(k));
            });
            if (kgFiltered.length > 0) tied = kgFiltered;
        }
        // ② 여전히 동점이면 K열과 키워드가 명백히 불일치하는 후보를 제거
        //    (키워드가 없으면 제거하지 않음 — 키워드 미설정 품목은 불일치로 보지 않음)
        if (tied.length > 1 && groupColValue) {
            const lowerGroup = groupColValue.toLowerCase();
            const nonConflicting = tied.filter(c => {
                const sitePN = c.entry[1].siteProductName;
                if (!sitePN) return true; // 키워드 없으면 제거하지 않음
                return lowerGroup.includes(sitePN.toLowerCase()); // 키워드가 K열에 포함되면 유지
            });
            // 불일치 후보가 실제로 제거됐을 때만 적용
            if (nonConflicting.length > 0 && nonConflicting.length < tied.length) {
                tied = nonConflicting;
            }
        }
        // ③ 그래도 동점이면 옵션 낱말(소과/로얄과 등)로
        if (tied.length > 1) tied = narrowByOptionWords(tied, c => c.entry, `${regOptionValue || ''} ${rawProductName}`);
        return [tied[0].entry[0], tied[0].entry[1]];
    };

    const normMatches: { entry: [string, ProductPricing]; len: number }[] = [];
    for (const entry of availableEntries) {
        const normDisplay = normalize(entry[1].displayName);
        if (normDisplay && normalizedRaw.includes(normDisplay)) {
            normMatches.push({ entry, len: normDisplay.length });
        }
    }
    const normBest = pickBestWithKgTiebreak(normMatches);
    if (normBest) {
        cache.set(cacheKey, normBest);
        return normBest;
    }

    // 타플랫폼 옵션 형식 정리 후 재매칭 (예: "1박스:10kg/15000원/1개" → "10kg")
    const cleanedRaw = rawProductName
        .replace(/\d+박스[:\s]*/g, '')
        .replace(/\/?\d+원/g, '')
        .replace(/\/?\d+개/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (cleanedRaw !== rawProductName) {
        const normalizedCleaned = normalize(cleanedRaw);
        const cleanMatches: { entry: [string, ProductPricing]; len: number }[] = [];
        for (const entry of availableEntries) {
            const normDisplay = normalize(entry[1].displayName);
            if (normDisplay && normalizedCleaned.includes(normDisplay)) {
                cleanMatches.push({ entry, len: normDisplay.length });
            }
        }
        const cleanBest = pickBestWithKgTiebreak(cleanMatches);
        if (cleanBest) {
            cache.set(cacheKey, cleanBest);
            return cleanBest;
        }
    }

    if (ai) {
        const availableDisplayNames = availableEntries.map(([, product]) => product.displayName);
        const prompt = `주문서 상품명 '${rawProductName}'와 가장 일치하는 품목을 골라줘. 품목 리스트:\n${availableDisplayNames.join('\n')}\n정확한 이름만 답변해줘.`;
        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 8000);
            const response = await ai.models.generateContent({
                model: 'gemini-3-flash-preview',
                contents: prompt,
                config: { temperature: 0 }
            });
            clearTimeout(timeout);
            const matchedDisplayName = response.text?.trim();
            const matchedEntry = availableEntries.find(([, product]) => product.displayName === matchedDisplayName);
            if (matchedEntry) {
                const result: [string, ProductPricing] = [matchedEntry[0], matchedEntry[1]];
                cache.set(cacheKey, result);
                return result;
            }
        } catch (e) {
            console.warn(`[매칭][${companyName}] AI 매칭 실패 (타임아웃/에러): '${rawProductName}'`, e);
        }
    }

    const fallbackResult = fallbackMatcher(pricingConfig, companyName, rawProductName);
    if (!fallbackResult) {
        console.warn(`[매칭][${companyName}] ⚠️ 매칭 완전 실패 - 발주서 누락됨: '${rawProductName}'`);
    }
    cache.set(cacheKey, fallbackResult as [string, ProductPricing] | null);
    return fallbackResult as [string, ProductPricing] | null;
};

/** 품목 displayName에서 kg 수치를 파싱 (예: "귤 3kg" → 3, "한라봉 10kg" → 10) */
const parseKgFromName = (name: string): number | null => {
    const m = name.match(/(\d+)\s*kg/i);
    return m ? parseInt(m[1], 10) : null;
};

/** 품목 displayName에서 kg를 제거한 베이스 이름 (예: "귤 3kg" → "귤") */
const getProductBaseName = (name: string): string => {
    return name.replace(/\s*\d+\s*kg/i, '').trim();
};

interface IntermediateOrder {
    row: any[];
    productKey: string;
    config: ProductPricing;
    qty: number;
    dateStr: string | null;
    recipientName: string;
    recipientPhone: string;
    groupColValue: string;
    regOptionValue: string;
    orderNumber: string;
    bundleNumber: string;
    orderHour?: number;
}

/**
 * 같은 수취인의 소량 주문을 큰 단위로 변환
 * 예: 1kg x 4 (품목: 1kg, 2kg, 3kg) → 3kg x 1 + 1kg x 1
 */
const consolidateMatchedOrders = (
    orders: IntermediateOrder[],
    companyProducts: { [productKey: string]: ProductPricing }
): { orders: IntermediateOrder[]; log: ConsolidationLogEntry[] } => {
    // 1. kg 기반 품목 패밀리 빌드: familyKey → [{productKey, kg, config}] (kg 내림차순)
    // familyKey: displayName에서 kg를 뺀 이름. 단, 이름이 kg만인 경우(예: "3kg")엔 baseName이
    // 비어있으므로 siteProductName(품목키워드)으로 구분 — 같은 키워드를 가진 품목만 같은 패밀리로 묶음
    const families = new Map<string, { productKey: string; kg: number; config: ProductPricing }[]>();
    for (const [pk, p] of Object.entries(companyProducts)) {
        const kg = parseKgFromName(p.displayName);
        if (kg === null) continue;
        const nameBase = getProductBaseName(p.displayName);
        const base = nameBase || p.siteProductName || '__auto_kg__';
        if (!families.has(base)) families.set(base, []);
        families.get(base)!.push({ productKey: pk, kg, config: p });
    }
    for (const members of families.values()) {
        members.sort((a, b) => b.kg - a.kg); // 큰 것부터
    }

    // 2. 수취인 + 주문(묶음) 단위 그룹핑
    // 묶음배송번호가 있으면 우선, 없으면 주문번호로 구분 → 다른 주문끼리는 합산 안 함
    const orderGroupKey = (o: IntermediateOrder) => o.bundleNumber || o.orderNumber;
    const recipientKey = (o: IntermediateOrder) => `${o.recipientName}|||${o.recipientPhone}|||${orderGroupKey(o)}`;
    const groups = new Map<string, IntermediateOrder[]>();
    for (const o of orders) {
        const key = recipientKey(o);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(o);
    }

    const result: IntermediateOrder[] = [];
    const log: ConsolidationLogEntry[] = [];

    for (const groupOrders of groups.values()) {
        // 같은 수취인 내에서 product family별 그룹핑
        const familyGroups = new Map<string, { orders: IntermediateOrder[]; totalKg: number }>();

        for (const o of groupOrders) {
            const kg = parseKgFromName(o.config.displayName);
            if (kg === null) {
                result.push(o);
                continue;
            }
            const nameBase = getProductBaseName(o.config.displayName);
            const base = nameBase || o.config.siteProductName || '__auto_kg__';
            if (!families.has(base) || families.get(base)!.length <= 1) {
                result.push(o);
                continue;
            }
            if (!familyGroups.has(base)) familyGroups.set(base, { orders: [], totalKg: 0 });
            const fg = familyGroups.get(base)!;
            fg.orders.push(o);
            fg.totalKg += kg * o.qty;
        }

        // 각 패밀리에 대해 그리디 분해
        for (const [baseName, { orders: famOrders, totalKg }] of familyGroups.entries()) {
            const members = families.get(baseName)!;
            const template = famOrders[0];

            // before 기록
            const before = famOrders.map(o => ({ displayName: o.config.displayName, qty: o.qty }));
            const after: { displayName: string; qty: number }[] = [];

            // 그리디로 최소 박스 수 계산
            const greedyResult: { productKey: string; config: ProductPricing; qty: number }[] = [];
            let remaining = totalKg;
            for (const member of members) {
                if (remaining <= 0) break;
                const count = Math.floor(remaining / member.kg);
                if (count > 0) {
                    greedyResult.push({ productKey: member.productKey, config: member.config, qty: count });
                    remaining -= member.kg * count;
                }
            }
            if (remaining > 0) {
                const smallest = members[members.length - 1];
                greedyResult.push({ productKey: smallest.productKey, config: smallest.config, qty: 1 });
            }

            const originalBoxCount = famOrders.reduce((sum, o) => sum + o.qty, 0);
            const greedyBoxCount = greedyResult.reduce((sum, r) => sum + r.qty, 0);

            if (greedyBoxCount < originalBoxCount) {
                // 박스 수가 줄어드는 경우만 합산
                // 합산으로 여러 원본 주문이 하나의 행으로 뭉쳐지므로, 관련된 모든 원본 주문번호를 콤마로 나열해 보존
                const mergedOrderNumbers = Array.from(new Set(famOrders.map(o => o.orderNumber).filter(Boolean))).join(',');
                for (const r of greedyResult) {
                    result.push({ ...template, productKey: r.productKey, config: r.config, qty: r.qty, orderNumber: mergedOrderNumbers });
                    after.push({ displayName: r.config.displayName, qty: r.qty });
                }
            } else {
                // 박스 수가 같거나 늘어나면 원본 유지
                for (const o of famOrders) result.push(o);
                after.push(...famOrders.map(o => ({ displayName: o.config.displayName, qty: o.qty })));
            }

            // before와 after가 다를 때만 로그 기록
            const beforeStr = before.map(b => `${b.displayName}x${b.qty}`).sort().join(',');
            const afterStr = after.map(a => `${a.displayName}x${a.qty}`).sort().join(',');
            if (beforeStr !== afterStr) {
                log.push({
                    recipientName: template.recipientName,
                    recipientPhone: template.recipientPhone,
                    before,
                    after,
                });
            }
        }
    }

    return { orders: result, log };
};

const generateWorkbookForCompany = async (
    ai: GoogleGenAI | null,
    cache: Map<string, [string, ProductPricing] | null>,
    pricingConfig: PricingConfig,
    json: any[][],
    companyName: string,
    fakeOrderNumbers: Set<string>,
    excludedOrders: ExcludedOrder[],
    manualOrders: ManualOrder[] = [],
    unmatchedOrders: UnmatchedOrder[] = [],
    businessId?: string,
    workDate?: string,
    sentNumbers?: Map<string, string>,
    sentExcluded?: ExcludedOrder[]
): Promise<[string, ProcessedResult | null]> => {
    try {
        const companyConfig = pricingConfig[companyName];
        if (!companyConfig) return [companyName, null];
        // 구매수(W열) 2 이상을 1행에 수량으로 적을지 (행 합치기·주문번호 합치기). 발주서에 수량 칸이 없으면 수량이 사라지므로 나누기 유지
        const poHeaderForQty = getHeaderForCompany(companyName, companyConfig);
        const hasQtyCol = findQtyColIdx(poHeaderForQty, companyConfig.orderFormFieldMap) !== -1;
        const mergeQtyRows = hasQtyCol && companyName !== '고랭지김치' && (companyConfig.qtyRowMode === 'merge' || !!companyConfig.mergeSameOrder);

        const bizInfo = getBusinessInfo(businessId || '') || BUSINESS_INFO['안군농원'];
        const senderName = bizInfo.senderName;
        const senderPhone = bizInfo.phone;
        const senderAddress = bizInfo.address;
        const stats = new StatsManager(senderName);
        const summary: AnalysisResult = {};
        // 정산요약 내 날짜 표기는 작업날짜(workDate)를 우선 사용 — 지정 없으면 실제 오늘
        const today = workDate ? new Date(workDate + 'T00:00:00') : new Date();
        const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        const weekdays = ['일', '월', '화', '수', '목', '금', '토'];

        let headerRow: string[] = [];
        let outputRows: any[][] = [];
        // outputRows 각 행(참조)이 어느 원본 주문번호에서 나왔는지 추적 (발주서 물리 행 자체는 건드리지 않음)
        const rowOrderNumberMap = new Map<any[], string>();
        // outputRows 각 행(참조)의 묶음배송번호 추적 (저장용)
        const rowBundleNumberMap = new Map<any[], string>();
        // outputRows 각 행(참조)의 수취인 이름 추적 (저장용 — 발주서 물리 행은 건드리지 않음)
        const rowRecipientNameMap = new Map<any[], string>();
        // outputRows 각 행(참조)의 공급가/판매가/마진 추적 (품목/업체 설정값, 저장용)
        const rowPricingMap = new Map<any[], { supplyPrice: number; sellingPrice: number; margin: number }>();
        const registeredProductNames: Record<string, string> = {};
        const orderItems: OrderItem[] = [];
        const includedOrderNumbers: string[] = [];
        const manualOrderCounts: Record<string, number> = {};
        const sampleOrderCounts: Record<string, number> = {};
        let originalOrderCount = 0;
        let consolidationLog: ConsolidationLogEntry[] = [];
        let preConsolidationByGroup: Record<string, number> = {};

        if (json.length > 0) {
            const headers = json[0].map(h => String(h).trim());
            const dateHeaders = ['주문일시', '주문일', '결제일', '발주발송일', '접수일'];
            const dateColIdx = headers.findIndex(h => dateHeaders.some(dh => h.includes(dh)));

            // 집계·누락검사용 등록상품명은 항상 K열, 품목 매칭만 업체가 지정한 열 사용
            const groupColIdx = DEFAULT_GROUP_COL_IDX;
            const matchColIdx = getGroupColIdx(companyName, pricingConfig);
            const productColIdx = 11;
            // 수량 열 동적 탐색 (masterProductSummary와 동일 로직)
            let quantityColIdx = headers.findIndex(h => h.includes('수량'));
            if (quantityColIdx === -1) quantityColIdx = headers.findIndex(h => h.includes('구매수'));
            if (quantityColIdx === -1) quantityColIdx = 22; // 기본값: W열
            const sourceOrderNumberIdx = 2;
            let bundleNumberColIdx = headers.findIndex(h => h.includes('묶음배송번호') || h.includes('묶음배송'));
            if (bundleNumberColIdx === -1) bundleNumberColIdx = 1; // 날개샵 기본 B열
            const recipientNameCol = 26;
            const recipientPhoneCol = 27;
            let optionColIdx = headers.findIndex(h => h.includes('옵션정보'));
            if (optionColIdx === -1) {
                optionColIdx = headers.findIndex(h => h.includes('옵션') && !h.includes('관리코드') && !h.includes('번호'));
            }
            // 등록상품명/등록옵션명 컬럼 탐색 (원본 데이터 검증용)
            let regProductColIdx = headers.findIndex(h => h === '등록상품명');
            if (regProductColIdx === -1) regProductColIdx = headers.findIndex(h => h.includes('등록상품'));
            if (regProductColIdx === -1) regProductColIdx = productColIdx;
            let regOptionColIdx = headers.findIndex(h => h === '등록옵션명');
            if (regOptionColIdx === -1) regOptionColIdx = headers.findIndex(h => h.includes('등록옵션'));
            if (regOptionColIdx === -1) regOptionColIdx = optionColIdx;
            const hasYeolmuProducts = Object.values(companyConfig.products).some(p => p.displayName.startsWith('열무김치'));

            // Phase 1: 매칭 수집
            const matchedOrders: IntermediateOrder[] = [];
            for (let i = 1; i < json.length; i++) {
                const row = json[i];
                if (!row) continue;
                const orderNumber = String(row[sourceOrderNumberIdx] || '').trim();
                const recipientName = cleanRecipientName(String(row[recipientNameCol] || '').trim(), businessId);
                const productName = String(row[productColIdx] || '').trim();
                const phone = String(row[recipientPhoneCol] || '').trim();

                const qty = parseInt(String(row[quantityColIdx] || row[22]), 10);
                const validQty = (isNaN(qty) || qty < 1) ? 1 : qty;

                if (fakeOrderNumbers.has(orderNumber)) {
                    excludedOrders.push({ companyName, recipientName, productName, phone, orderNumber: `${orderNumber} (제외)`, qty: validQty });
                    continue;
                }

                // 전날 이전에 이미 발주한 주문(송장 아직 없음) — 다시 발주하지 않게 뺀다
                const sentTag = sentNumbers?.get(orderNumber);
                if (sentTag) {
                    sentExcluded?.push({ companyName, recipientName, productName, phone, orderNumber: `${orderNumber} (${sentTag})`, qty: validQty });
                    continue;
                }

                if (isNaN(qty) || qty < 1) {
                    unmatchedOrders.push({ companyName, recipientName, productName: `${productName} (수량 오류: ${row[quantityColIdx]})`, phone, orderNumber, qty: 1 });
                    continue;
                }

                let rawProductName = matchColIdx === groupColIdx || matchColIdx === productColIdx
                    ? `${row[groupColIdx] || ''} ${row[productColIdx] || ''}`.trim()
                    : `${row[matchColIdx] || ''} ${row[productColIdx] || ''}`.trim();
                if (optionColIdx !== -1 && row[optionColIdx]) {
                    rawProductName += ' ' + String(row[optionColIdx]).trim();
                }
                // 등록상품명 "열무김치" + 데이터 "연두김치": kg 무게 찾아서 "열무김치 Xkg"로 변환
                if (hasYeolmuProducts && (rawProductName.includes('연두김치') || productName === '연두김치' || /^\d+\s*kg$/i.test(productName))) {
                    const kgMatch = rawProductName.match(/(\d+)\s*kg/i);
                    if (kgMatch) {
                        rawProductName = `열무김치 ${kgMatch[1]}kg`;
                    } else {
                        for (let col = 12; col <= 21; col++) {
                            const m = String(row[col] || '').match(/(\d+)\s*kg/i);
                            if (m) { rawProductName = `열무김치 ${m[1]}kg`; break; }
                        }
                    }
                }
                const productConfigTuple = await findBestMatchForProduct(ai, cache, companyName, rawProductName, companyConfig.products, findProductConfig, pricingConfig, String(row[matchColIdx] || '').trim(), String(regOptionColIdx !== -1 ? row[regOptionColIdx] || '' : '').trim());

                if (productConfigTuple) {
                    const [productKey, config] = productConfigTuple;
                    const dateStr = parseDateFromRow(row, dateColIdx);
                    matchedOrders.push({
                        row, productKey, config, qty, dateStr, recipientName, recipientPhone: phone,
                        groupColValue: String(row[groupColIdx] || '').trim(),
                        regOptionValue: String(row[regOptionColIdx] || '').trim(),
                        orderNumber,
                        bundleNumber: String(row[bundleNumberColIdx] || '').trim(),
                        orderHour: parseHourFromRow(row, dateColIdx),
                    });
                    includedOrderNumbers.push(orderNumber);
                } else {
                    console.error(`[발주서][${companyName}] ❌ 품목 매칭 실패로 주문 누락! 수취인: ${recipientName}, 상품: ${rawProductName}, 주문번호: ${orderNumber}`);
                    unmatchedOrders.push({ companyName, recipientName, productName: rawProductName, phone, orderNumber, qty });
                }
            }

            // Phase 2: autoConsolidate가 켜져 있으면 합산 변환
            originalOrderCount = matchedOrders.reduce((sum, o) => sum + o.qty, 0);
            // 합산 전 groupName별 수량 캡처 (누락 비교 시 합산으로 인한 오탐 방지)
            matchedOrders.forEach(o => {
                preConsolidationByGroup[o.groupColValue] = (preConsolidationByGroup[o.groupColValue] || 0) + o.qty;
            });
            let finalOrders: IntermediateOrder[];
            if (companyConfig.autoConsolidate) {
                const consolidated = consolidateMatchedOrders(matchedOrders, companyConfig.products);
                finalOrders = consolidated.orders;
                consolidationLog = consolidated.log;
            } else {
                finalOrders = matchedOrders;
            }

            // 배송지정산분리: 품목구매(제품비)는 합산 "전" 원본 주문 단위 기준으로 별도 집계.
            // 합산 후 수량으로 집계하면 2kg+3kg가 5kg 1개로 뭉쳐져 실제 구매 내역(2kg/3kg)이 사라지기 때문.
            if (companyConfig.shippingSettlementSplit) {
                for (const o of matchedOrders) {
                    if (!summary[o.productKey]) summary[o.productKey] = { count: 0, totalPrice: 0 };
                    summary[o.productKey].count += o.qty;
                    summary[o.productKey].totalPrice += o.qty * o.config.supplyPrice;
                    const itemStatsName = o.config.orderFormName || o.config.displayName;
                    stats.add(itemStatsName, o.qty, o.config.supplyPrice, o.dateStr);
                }
            }

            // Phase 3: 출력 생성 (기존 로직과 동일)
            for (const order of finalOrders) {
                const { row, productKey, config, qty, dateStr } = order;
                const splitCount = config.orderSplitCount && config.orderSplitCount > 1 ? config.orderSplitCount : 1;
                const isQuantityMode = config.splitMode === 'quantity';
                const { rowCount: poRowQty, perRowQty: poPerRowQty } = calcPoRows(qty, splitCount, isQuantityMode, mergeQtyRows);
                const shipping = splitCount > 1 && config.shippingCost ? config.shippingCost : 0;

                if (companyConfig.shippingSettlementSplit) {
                    // 품목구매는 위에서 이미 집계했으므로, 여기서는 택배(배송비)만 "합산 후" 실제 발송 박스 수 기준으로 집계
                    const parcelKey = `${productKey}${PARCEL_SUFFIX}`;
                    if (!summary[parcelKey]) summary[parcelKey] = { count: 0, totalPrice: 0 };
                    summary[parcelKey].count += qty;
                    summary[parcelKey].totalPrice += qty * (config.shippingCost || 0);
                    const parcelStatsName = `${config.orderFormName || config.displayName}${PARCEL_SUFFIX}`;
                    stats.add(parcelStatsName, qty, config.shippingCost || 0, dateStr);
                } else {
                    if (!summary[productKey]) summary[productKey] = { count: 0, totalPrice: 0 };
                    summary[productKey].count += qty;
                    summary[productKey].totalPrice += qty * config.supplyPrice + shipping;

                    const statsName = config.orderFormName || config.displayName;
                    if (shipping > 0) {
                        stats.add(statsName, 1, config.supplyPrice + shipping, dateStr);
                        if (qty > 1) stats.add(statsName, qty - 1, config.supplyPrice, dateStr);
                    } else {
                        stats.add(statsName, qty, config.supplyPrice, dateStr);
                    }
                }

                if (!registeredProductNames[config.displayName]) {
                    registeredProductNames[config.displayName] = order.groupColValue;
                }
                const rowsBeforePush = outputRows.length;
                await pushToOutputRows(companyName, outputRows, row, config, poRowQty, pricingConfig, senderName, senderPhone, senderAddress, poPerRowQty, businessId);
                for (let i = rowsBeforePush; i < outputRows.length; i++) {
                    rowOrderNumberMap.set(outputRows[i], order.orderNumber);
                    rowBundleNumberMap.set(outputRows[i], order.bundleNumber || '');
                    rowRecipientNameMap.set(outputRows[i], order.recipientName || '');
                    rowPricingMap.set(outputRows[i], { supplyPrice: config.supplyPrice || 0, sellingPrice: config.sellingPrice || 0, margin: config.margin || 0 });
                }
                orderItems.push({
                    registeredProductName: order.groupColValue,
                    registeredOptionName: order.regOptionValue,
                    matchedProductKey: productKey,
                    qty,
                    recipientName: order.recipientName,
                    orderNumber: order.orderNumber,
                    bundleNumber: order.bundleNumber,
                    orderHour: order.orderHour ?? parseHourFromRow(row, dateColIdx),
                });
            }
        }

        for (const mo of manualOrders) {
            const productConfigTuple = await findBestMatchForProduct(ai, cache, companyName, mo.productName, companyConfig.products, findProductConfig, pricingConfig);
            // 매칭 실패 시에도 수동 주문은 반드시 포함 (원래 입력 품목명 사용)
            const [productKey, config] = productConfigTuple || [mo.productName, { displayName: mo.productName, supplyPrice: 0 } as ProductPricing];
            const moSplitCount = config.orderSplitCount && config.orderSplitCount > 1 ? config.orderSplitCount : 1;
            const moIsQuantityMode = config.splitMode === 'quantity';
            const { rowCount: moPoRowQty, perRowQty: moPerRowQty } = calcPoRows(mo.qty, moSplitCount, moIsQuantityMode, mergeQtyRows);
            const moShipping = moSplitCount > 1 && config.shippingCost ? config.shippingCost : 0;
            manualOrderCounts[productKey] = (manualOrderCounts[productKey] || 0) + mo.qty;
            if (mo.isSample) sampleOrderCounts[productKey] = (sampleOrderCounts[productKey] || 0) + mo.qty;
            const moStatsName = config.orderFormName || config.displayName;

            if (companyConfig.shippingSettlementSplit) {
                if (!summary[productKey]) summary[productKey] = { count: 0, totalPrice: 0 };
                summary[productKey].count += mo.qty;
                summary[productKey].totalPrice += mo.qty * config.supplyPrice;
                stats.add(moStatsName, mo.qty, config.supplyPrice, todayStr);

                const parcelKey = `${productKey}${PARCEL_SUFFIX}`;
                if (!summary[parcelKey]) summary[parcelKey] = { count: 0, totalPrice: 0 };
                summary[parcelKey].count += mo.qty;
                summary[parcelKey].totalPrice += mo.qty * (config.shippingCost || 0);
                stats.add(`${moStatsName}${PARCEL_SUFFIX}`, mo.qty, config.shippingCost || 0, todayStr);
            } else {
                if (!summary[productKey]) summary[productKey] = { count: 0, totalPrice: 0 };
                summary[productKey].count += mo.qty;
                summary[productKey].totalPrice += mo.qty * config.supplyPrice + moShipping;
                if (moShipping > 0) {
                    stats.add(moStatsName, 1, config.supplyPrice + moShipping, todayStr);
                    if (mo.qty > 1) stats.add(moStatsName, mo.qty - 1, config.supplyPrice, todayStr);
                } else {
                    stats.add(moStatsName, mo.qty, config.supplyPrice, todayStr);
                }
            }
            const moRowsBeforePush = outputRows.length;
            await pushManualToOutputRows(companyName, outputRows, mo, config, pricingConfig, senderName, senderPhone, senderAddress, moPoRowQty, moPerRowQty, businessId);
            for (let i = moRowsBeforePush; i < outputRows.length; i++) {
                rowOrderNumberMap.set(outputRows[i], mo.isSample ? '수동샘플' : '수동');
                rowBundleNumberMap.set(outputRows[i], '');
                rowRecipientNameMap.set(outputRows[i], mo.recipientName || '');
                rowPricingMap.set(outputRows[i], { supplyPrice: config.supplyPrice || 0, sellingPrice: config.sellingPrice || 0, margin: mo.isSample ? 0 : (config.margin || 0) });
            }
        }

        headerRow = getHeaderForCompany(companyName, companyConfig);

        if (outputRows.length === 0 && Object.keys(summary).length === 0) return [companyName, null];

        // 행 합치기 / 주문번호 합치기: 수량 칸은 택배사가 박스 수로 읽으므로 1로 두고, 구매 수량은 품목명에 "여성용 4개"처럼 적는다.
        // 주문번호 합치기면 같은 주문번호 행을 1행으로 묶어 "남성용 1개, 여성용 4개" (수동 주문은 묶지 않음)
        if (mergeQtyRows) {
            const prodCol = findProductNameColIdx(headerRow, companyConfig.orderFormFieldMap);
            const qtyCol = findQtyColIdx(headerRow, companyConfig.orderFormFieldMap);
            const groups = new Map<any[], any[][]>();
            const byOrder = new Map<string, any[]>();
            for (const r of outputRows) {
                const on = rowOrderNumberMap.get(r) || '';
                if (companyConfig.mergeSameOrder && on && on !== '수동' && on !== '수동샘플') {
                    const first = byOrder.get(on);
                    if (first) { groups.get(first)!.push(r); continue; }
                    byOrder.set(on, r);
                }
                groups.set(r, [r]);
            }
            outputRows = Array.from(groups.entries()).map(([r, g]) => {
                // 품목별 수량 합산 (등장 순서 유지)
                const byName = new Map<string, number>();
                for (const gr of g) {
                    const name = String(prodCol !== -1 ? gr[prodCol] ?? '' : '');
                    const q = Number(gr[qtyCol]) || 1;
                    byName.set(name, (byName.get(name) || 0) + q);
                }
                const total = Array.from(byName.values()).reduce((a, b) => a + b, 0);
                const out = [...r];
                // 품목명 칸이 없으면 수량을 적을 곳이 없으니 수량 칸에 합계 유지
                const boxQty = prodCol !== -1 ? 1 : total;
                if (prodCol !== -1) out[prodCol] = Array.from(byName.entries()).map(([n, q]) => `${n} ${q}개`).join(', ');
                out[qtyCol] = boxQty;
                // 연두 양식: 신청건수 칸도 수량과 같이
                if (['연두', '총각김치', '포기김치', '배추김치'].includes(companyName) && !companyConfig.orderFormHeaders?.length) out[12] = boxQty;
                rowOrderNumberMap.set(out, rowOrderNumberMap.get(r) || '');
                rowBundleNumberMap.set(out, rowBundleNumberMap.get(r) || '');
                rowRecipientNameMap.set(out, rowRecipientNameMap.get(r) || '');
                if (rowPricingMap.has(r)) rowPricingMap.set(out, rowPricingMap.get(r)!);
                return out;
            });
        }

        const sortColIdx = findProductNameColIdx(headerRow, companyConfig.orderFormFieldMap);
        if (sortColIdx !== -1) {
            outputRows.sort((a, b) => compareProductNameCells(a[sortColIdx], b[sortColIdx], companyName));
        }
        // rows(=outputRows)와 동일한 순서/길이로 정렬된 원본 주문번호 목록 (저장용, 발주서 물리 행에는 영향 없음)
        const rowOrderNumbers: string[] = outputRows.map(r => rowOrderNumberMap.get(r) || '');
        const rowBundleNumbers: string[] = outputRows.map(r => rowBundleNumberMap.get(r) || '');
        // 업체 발주양식에 수취인 이름 칸이 없거나 헤더명이 인식되지 않아도 이름으로 찾을 수 있게 별도 보관
        const rowRecipientNames: string[] = outputRows.map(r => rowRecipientNameMap.get(r) || '');
        // rows(=outputRows)와 동일한 순서/길이로 정렬된 공급가/판매가/마진 목록 (저장용, 발주서 물리 행에는 영향 없음)
        const rowPricing: { supplyPrice: number; sellingPrice: number; margin: number }[] = outputRows.map(r => rowPricingMap.get(r) || { supplyPrice: 0, sellingPrice: 0, margin: 0 });

        const ws = XLSX.utils.aoa_to_sheet([headerRow, ...outputRows]);
        ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: headerRow.length - 1, r: 0 } }) };
        ws['!cols'] = headerRow.map(() => ({ wch: 15 }));

        const newWb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(newWb, ws, `발주서`);
        const dateTitle = `${today.getMonth() + 1}/${today.getDate()} (${weekdays[today.getDay()]})`;
        const bizShort = getBusinessInfo(businessId || '')?.displayName || '';
        const summaryTitle = bizShort ? `${dateTitle} (${companyName}) ${bizShort}` : `${dateTitle} (${companyName})`;
        const splitSections = !!companyConfig.shippingSettlementSplit;
        const depositSummary = stats.generateText(stats.total, summaryTitle, splitSections);
        const depositSummaryExcel = stats.generateExcelText(stats.total, dateTitle, splitSections);
        const dailySummaries = Object.keys(stats.daily).sort().map(date => ({ date, content: stats.generateText(stats.daily[date], date, splitSections) }));
        return [companyName, { workbook: newWb, fileName: `${todayStr} ${bizShort ? bizShort + ' ' : ''}[발주서_${companyName}].xlsx`, summary, depositSummary, depositSummaryExcel, dailySummaries, rows: outputRows, rowOrderNumbers, rowBundleNumbers, rowRecipientNames, rowPricing, registeredProductNames, orderItems, includedOrderNumbers, preConsolidationByGroup, manualOrderCounts: Object.keys(manualOrderCounts).length > 0 ? manualOrderCounts : undefined, sampleOrderCounts: Object.keys(sampleOrderCounts).length > 0 ? sampleOrderCounts : undefined, ...(companyConfig.autoConsolidate ? { originalOrderCount, consolidationLog } : {}) }];
    } catch (error) {
        console.error("Error generating workbook:", error);
        return [companyName, null];
    }
};

/**
 * 발주서로 내보내기 직전, 품목명(상품명) 칸 기준 오름차순 정렬.
 * 업체가 품목별로 모아 보기 편하도록 합산/차수별 발주서 모두 같은 순서로 나가야 해서
 * 다운로드·메일 첨부 직전에 항상 이 함수를 거친다. 원본 배열은 건드리지 않는다
 * (allOrderRows와 rowOrderNumbers/rowPricing 등 행 병렬 배열의 순서가 어긋나면 안 되므로).
 * 품목명 칸을 못 찾는 양식이면 원래 순서 그대로 둔다.
 */
export function sortRowsByProductName(header: string[], rows: any[][], companyName?: string, fieldMap?: string[]): any[][] {
    const idx = findProductNameColIdx(header, fieldMap);
    if (idx === -1) return rows;
    // Array.sort는 안정 정렬이라 같은 품목끼리는 원래 순서(차수 순)가 유지된다
    return [...rows].sort((a, b) => compareProductNameCells(a[idx], b[idx], companyName));
}

/**
 * 발주서에서 품목명 칸 위치. 업체 설정의 필드 매핑을 먼저 보고,
 * 없으면 헤더 이름으로 추측 ('품명'처럼 inferFieldFromHeader가 모르는 헤더도 포함).
 */
export function findProductNameColIdx(header: string[], fieldMap?: string[]): number {
    if (fieldMap && fieldMap.length === header.length) {
        const mapped = fieldMap.indexOf('productName');
        if (mapped !== -1) return mapped;
    }
    const inferred = header.findIndex((h: string) => inferFieldFromHeader(String(h)) === 'productName');
    if (inferred !== -1) return inferred;
    return header.findIndex((h: string) => String(h).replace(/\s/g, '').includes('품명'));
}

/** 발주서 수량 칸 위치 (없으면 -1) */
export function findQtyColIdx(header: string[], fieldMap?: string[]): number {
    if (fieldMap && fieldMap.length === header.length) {
        const mapped = fieldMap.indexOf('qty');
        if (mapped !== -1) return mapped;
    }
    return header.findIndex((h: string) => inferFieldFromHeader(String(h)) === 'qty');
}

/**
 * 발주서 행 수 / 행당 수량.
 * 나누기(기본): 구매수 2 → 2행(각 1). 합치기: 1행(수량 2).
 * 품목 발주분할(orderSplitCount)은 그대로 — 행분할 품목은 분할 수만큼 행, 수량변환 품목은 수량에 곱함.
 */
function calcPoRows(qty: number, splitCount: number, isQuantityMode: boolean, mergeQtyRows: boolean): { rowCount: number; perRowQty: number } {
    if (mergeQtyRows) {
        return isQuantityMode ? { rowCount: 1, perRowQty: qty * splitCount } : { rowCount: splitCount, perRowQty: qty };
    }
    return isQuantityMode ? { rowCount: qty, perRowQty: splitCount } : { rowCount: qty * splitCount, perRowQty: 1 };
}

/** 키로수 작은 순으로 발주서를 정렬하는 업체 (그 외 업체는 품목명 가나다순) */
const KG_ASC_SORT_COMPANIES = ['서한'];

/** 발주서 품목명 칸 비교. 서한푸드는 kg 오름차순(kg 없는 품목은 뒤로), 같은 kg이면 품목명순 */
function compareProductNameCells(a: any, b: any, companyName?: string): number {
    const sa = String(a || ''), sb = String(b || '');
    if (companyName && KG_ASC_SORT_COMPANIES.some(k => companyName.includes(k))) {
        const kgOf = (s: string) => { const m = s.match(/(\d+(?:\.\d+)?)\s*(?:kg|키로|킬로|k\b)/i); return m ? parseFloat(m[1]) : Infinity; };
        const ka = kgOf(sa), kb = kgOf(sb);
        if (ka !== kb) return ka < kb ? -1 : 1;
    }
    return sa.localeCompare(sb, 'ko');
}

export function getHeaderForCompany(companyName: string, config: CompanyConfig): string[] {
    // 커스텀 헤더가 설정되어 있으면 하드코딩보다 우선 적용
    if (config.orderFormHeaders?.length) return config.orderFormHeaders;
    if (companyName === '팜플로우') return ['출고번호', '받으시는 분 이름', '받으시는 분 전화', '받는분 주소', '배송메세지', '품목명', '수량', '보내시는 분', '보내시는 분 전화', '보내시는분 주소', '메모1', '택배사', '송장번호'];
    if (companyName === '웰그린') return ['', '쇼핑몰주문번호', '쇼핑몰', '상품명', '옵션(품목명)', '수량', '배송메세지', '', '', '받는분성명', '주문자', '받는분연락처', '주문자연락처', '', '우편번호', '받는분주소(전체, 분할)', '', '판매처연락처', '판매처주소'];
    if (companyName === '답도' || companyName === '한라봉_답도') return ['주문번호', '기재안해도됨', '송하인', '송하인 연락처', '수취인', '수취인 연락처', '주소', '상품명', '수량', '배송 메세지', '송장번호'];
    if (companyName === '제이제이' || companyName === '귤_제이') return ['송하인', '송하인주소', '송하인연락처', '품목', '받는분성명', '받는분주소', '받는분연락처', '배송메시지', '주문번호', '택배사', '송장번호'];
    if (companyName === '신선마켓' || companyName === '귤_신선') return ['주문번호', '품목명', '수량', '받는사람', '전화번호', '', '', '우편번호', '주소', '배송메세지'];
    if (companyName === '고랭지김치') return ['주문번호', '보내는사람', '전화번호1', '전화번호2', '우편번호', '주소', '받는사람', '전화번호1', '전화번호2', '우편번호', '주소', '상품명1', '상품상세1', '수량(A타입)', '수량(B타입)', '배송메시지', '운임구분', '운임'];
    if (['연두', '총각김치', '포기김치', '배추김치'].includes(companyName)) return ['주문번호', '고객주문처명', '수취인명', '수취인 우편번호', '수취인 주소', '수취인 전화번호', '수취인 이동통신', '상품명', '상품모델', '배송메세지', '비고', '수량', '신청건수', '포장재', '부피단위'];
    return ['받는사람', '전화번호', '주소', '품목명', '수량', '배송메세지', '주문번호'];
}

/** 헤더명에서 필드 타입을 자동 추정 (전화번호/주소를 이름보다 먼저 체크) */
export function inferVendorInvoiceField(h: string): VendorInvoiceFieldKey {
    const lower = h.toLowerCase().replace(/\s+/g, '');
    if (lower.includes('주문번호') || lower.includes('관리번호') || lower.includes('오더번호') || lower.includes('오더넘버') || lower.includes('접수번호') || lower.includes('고객주문번호') || lower === 'id') return 'orderNumber';
    // 날짜열('자료등록일' 등)과 '이전운송장번호'/'원운송장번호'는 송장번호 아님 → empty로 둠
    const isDateOrPrevTracking = lower.includes('일자') || lower.includes('일시') || lower.includes('등록일') || lower.includes('출력일') || lower.includes('날짜') || lower.includes('이전운송장') || lower.includes('원운송장');
    if (!isDateOrPrevTracking && (lower.includes('송장') || lower.includes('운송장') || lower.includes('등기') || lower.includes('배송번호') || lower.includes('화물추적') || lower.includes('트래킹') || lower.includes('tracking') || lower.includes('invoice'))) return 'trackingNumber';
    // 받는분 (전화/연락처 포함 시 제외 - '수령인연락처1' 등이 recipientName으로 잘못 분류되는 것 방지)
    if ((lower.includes('받는') && lower.includes('분') && !lower.includes('전화') && !lower.includes('연락') && !lower.includes('주소')) || ((lower.includes('수취인') || lower.includes('수령인') || lower.includes('고객명') || lower.includes('수신자')) && !lower.includes('연락') && !lower.includes('전화'))) return 'recipientName';
    if (lower.includes('전화') || lower.includes('연락처') || lower.includes('핸드폰') || lower.includes('휴대폰') || lower.includes('hp') || lower.includes('phone') || lower.includes('mobile')) return 'recipientPhone';
    if (lower.includes('상품명') || lower.includes('품목명') || lower.includes('제품명') || lower.includes('품명')) return 'productName';
    return 'empty';
}

export function inferFieldFromHeader(h: string): OrderFormFieldKey {
    // 송하인 전화/주소는 recipientPhone/recipientAddress 규칙보다 먼저 처리
    if (h.includes('송하인전화') || h.includes('송하인연락') || h.includes('송하인 전화') || h.includes('송하인 연락')) return 'senderPhone';
    if (h.includes('송하인주소') || h.includes('송하인 주소')) return 'senderAddress';
    if (h.includes('받는분연락처') || h.includes('전화번호') || h.includes('핸드폰') || h.includes('휴대폰') || (h.includes('연락처') && !h.includes('발송인') && !h.includes('업체') && !h.includes('송하인'))) return 'recipientPhone';
    if (h.includes('우편번호')) return 'recipientZipcode';
    if (h.includes('받는분주소') || (h.includes('주소') && !h.includes('발송인') && !h.includes('업체') && !h.includes('송하인') && !h.includes('보내는'))) return 'recipientAddress';
    if (h.includes('받는분성명') || h.includes('받는사람') || h.includes('수취인') || h.includes('수령인')) return 'recipientName';
    if (h.includes('발송인전') || h.includes('발송인연락') || h.includes('업체전화') || h.includes('보내는사람전화')) return 'senderPhone';
    if (h.includes('발송인주소') || h.includes('업체주소') || h.includes('보내는사람주소')) return 'senderAddress';
    if (h.includes('발송인') || h.includes('송하인') || h.includes('업체명') || h.includes('보내는사람')) return 'senderName';
    if (h.includes('제품명') || h.includes('품목') || h.includes('상품명') || h.includes('품번') || h.includes('스토어상품')) return 'productName';
    if (h.includes('옵션')) return 'empty';
    if (h.includes('수량') || h.includes('주문수량')) return 'qty';
    if (h.includes('주문번호') || h.includes('주문정보')) return 'orderNumber';
    if (h.includes('배송메') || h.includes('배송시사항') || h.includes('배송요청') || h.includes('배송사항')) return 'deliveryMessage';
    if (h.includes('일자')) return 'empty';
    return 'empty';
}

function stripDigits(name: string): string { return name.replace(/\d/g, ''); }

/**
 * 수취인 이름 정리. 기본은 숫자 제거(윙이 동명이인에 "홍길동1" 등 붙이는 경우 대비)지만,
 * 조에농원은 이름에 숫자가 들어가도 그대로 둔다.
 */
function cleanRecipientName(name: string, businessId?: string): string {
    const s = String(name || '');
    if (businessId === '조에') return s;
    return stripDigits(s);
}

/** 일반 주문: 필드 키 → 값 변환 */
function resolveFieldValue(field: OrderFormFieldKey, row: any[], orderName: string, senderName: string, senderPhone: string, senderAddress: string, businessId?: string): any {
    switch (field) {
        case 'recipientName':    return cleanRecipientName(String(row[26] || ''), businessId);
        case 'recipientPhone':   return String(row[27] || '');
        case 'recipientZipcode': return String(row[28] || '');
        case 'recipientAddress': return String(row[29] || '');
        case 'deliveryMessage':  return String(row[30] || '');
        case 'productName':      return orderName;
        case 'qty':              return 1;
        case 'orderNumber':      return String(row[1] || '');
        case 'senderName':       return senderName;
        case 'senderPhone':      return senderPhone;
        case 'senderAddress':    return senderAddress;
        case 'empty': default:   return '';
    }
}

/** 수동 주문: 필드 키 → 값 변환 */
function resolveManualFieldValue(field: OrderFormFieldKey, mo: ManualOrder, orderName: string, senderName: string, senderPhone: string, senderAddress: string, businessId?: string): any {
    switch (field) {
        case 'recipientName':    return cleanRecipientName(mo.recipientName, businessId);
        case 'recipientPhone':   return mo.phone;
        case 'recipientZipcode': return '';
        case 'recipientAddress': return mo.address;
        case 'deliveryMessage':  return mo.memo || '';
        case 'productName':      return orderName;
        case 'qty':              return 1;
        case 'orderNumber':      return '수동';
        case 'senderName':       return senderName;
        case 'senderPhone':      return senderPhone;
        case 'senderAddress':    return senderAddress;
        case 'empty': default:   return '';
    }
}

async function pushToOutputRowsInner(companyName: string, outputRows: any[][], row: any[], config: ProductPricing, qty: number, pricingConfig: PricingConfig, senderName: string = '안군농원', senderPhone: string = '01042626343', senderAddress: string = '제주도', perRowQty: number = 1, businessId?: string) {
    const orderName = config.orderFormName || config.displayName;
    const rName = cleanRecipientName(String(row[26] || ''), businessId);
    // 고랭지김치는 A/B타입 로직이 있어 customHeaders 체크보다 먼저 처리
    if (companyName === '고랭지김치') {
        for (let j = 0; j < qty; j++) {
            const or = new Array(18).fill('');
            or[0] = String(row[1] || ''); // 묶음배송번호
            or[1] = '미래찬';
            or[2] = '070-5222-6543';
            or[3] = '070-5222-6543';
            or[4] = '25346';
            or[5] = '강원 평창군 방림면 평창대로84-15';
            or[6] = rName; // 받는사람
            or[7] = String(row[27] || ''); // 전화번호1
            or[8] = String(row[27] || ''); // 전화번호2
            or[9] = String(row[28] || ''); // 우편번호
            or[10] = String(row[29] || ''); // 주소
            or[11] = orderName; // 상품명1
            or[12] = orderName; // 상품상세1

            // 수량 분류 규칙 (A타입 / B타입)
            const prodName = config.displayName.toLowerCase();
            if (prodName.includes('7kg') || prodName.includes('10kg')) {
                or[14] = perRowQty; // 수량(B타입)
            } else {
                or[13] = perRowQty; // 수량(A타입)
            }

            or[15] = String(row[30] || ''); // 배송메시지
            outputRows.push(or);
        }
        return;
    }

    // 커스텀 헤더가 설정되어 있으면 하드코딩 분기를 건너뛰고 generic 경로 사용
    const customHeaders = pricingConfig[companyName]?.orderFormHeaders || [];
    if (customHeaders.length > 0) {
        const fieldMap = pricingConfig[companyName]?.orderFormFieldMap;
        const fixedValues = pricingConfig[companyName]?.orderFormFixedValues;
        for (let j = 0; j < qty; j++) {
            const or = new Array(customHeaders.length).fill('');
            customHeaders.forEach((h, idx) => {
                const fixed = fixedValues?.[String(idx)];
                if (fixed !== undefined && fixed !== '') {
                    or[idx] = fixed;
                    return;
                }
                const field = (fieldMap?.[idx] || inferFieldFromHeader(h)) as OrderFormFieldKey;
                or[idx] = resolveFieldValue(field, row, orderName, senderName, senderPhone, senderAddress, businessId);
                if (field === 'qty') or[idx] = perRowQty;
            });
            outputRows.push(or);
        }
    } else if (companyName === '팜플로우') {
        for (let j = 0; j < qty; j++) {
            const or = new Array(13).fill('');
            or[0] = String(row[1] || ''); or[1] = rName; or[2] = String(row[27] || ''); or[3] = String(row[29] || '');
            or[4] = String(row[30] || ''); or[5] = orderName; or[6] = perRowQty; or[7] = senderName; or[8] = senderPhone; or[9] = senderAddress;
            outputRows.push(or);
        }
    } else if (companyName === '웰그린') {
        for (let j = 0; j < qty; j++) {
            const or = new Array(19).fill('');
            or[1] = String(row[1] || ''); or[2] = '안군농원'; or[3] = String(row[11] || ''); or[4] = orderName; or[5] = perRowQty;
            or[6] = String(row[30] || ''); or[9] = rName; or[10] = rName; or[11] = String(row[27] || '');
            or[12] = String(row[27] || ''); or[14] = String(row[28] || ''); or[15] = String(row[29] || ''); or[17] = '01042626343';
            outputRows.push(or);
        }
    } else if (companyName === '답도' || companyName === '한라봉_답도') {
        for (let j = 0; j < qty; j++) {
            const or = new Array(11).fill('');
            or[0] = String(row[1] || ''); or[2] = '안군농원'; or[3] = '01042626343'; or[4] = rName; or[5] = String(row[27] || ''); or[6] = String(row[29] || ''); or[7] = orderName; or[8] = perRowQty; or[9] = String(row[30] || '');
            outputRows.push(or);
        }
    } else if (['연두', '총각김치', '포기김치', '배추김치'].includes(companyName)) {
        for (let j = 0; j < qty; j++) {
            const or = new Array(15).fill('');
            or[0] = String(row[1] || ''); // 묶음배송번호
            or[1] = '안군농원'; // 고객주문처명
            or[2] = rName; // 수취인명
            or[3] = String(row[28] || ''); // 우편번호
            or[4] = String(row[29] || ''); // 주소
            or[5] = String(row[27] || ''); // 전화번호
            or[6] = String(row[27] || ''); // 이동통신
            or[7] = orderName; // 상품명
            or[8] = orderName; // 상품모델
            or[9] = withYeonduNotice(String(row[30] || '')); // 배송메세지 (앞에 김치 취급주의)
            or[11] = perRowQty; // 수량
            or[12] = perRowQty; // 신청건수
            outputRows.push(or);
        }
    } else if (companyName === '제이제이' || companyName === '귤_제이') {
        for (let j = 0; j < qty; j++) {
            const or = new Array(11).fill('');
            or[0] = senderName;                // 송하인
            or[1] = senderAddress;             // 송하인주소
            or[2] = senderPhone;               // 송하인연락처
            or[3] = orderName;                 // 품목
            or[4] = rName;                       // 받는분성명
            or[5] = String(row[29] || '');      // 받는분주소
            or[6] = String(row[27] || '');      // 받는분연락처
            or[7] = String(row[30] || '');      // 배송메시지
            or[8] = String(row[1] || '');       // 묶음배송번호
            outputRows.push(or);
        }
    } else {
        for (let j = 0; j < qty; j++) {
            outputRows.push([rName, String(row[27] || ''), String(row[29] || ''), orderName, perRowQty, String(row[30] || ''), String(row[1] || '')]);
        }
    }
}

async function pushManualToOutputRowsInner(companyName: string, outputRows: any[][], mo: ManualOrder, config: ProductPricing, pricingConfig: PricingConfig, senderName: string = '안군농원', senderPhone: string = '01042626343', senderAddress: string = '제주도', overrideQty?: number, perRowQty: number = 1, businessId?: string) {
    const orderName = config.orderFormName || config.displayName;
    const rowQty = overrideQty ?? mo.qty;
    const rName = cleanRecipientName(mo.recipientName, businessId);
    // 고랭지김치는 A/B타입 로직이 있어 customHeaders 체크보다 먼저 처리
    if (companyName === '고랭지김치') {
        for (let j = 0; j < rowQty; j++) {
            const or = new Array(18).fill('');
            or[0] = '수동';
            or[1] = '미래찬';
            or[2] = '070-5222-6543';
            or[3] = '070-5222-6543';
            or[4] = '25346';
            or[5] = '강원 평창군 방림면 평창대로84-15';
            or[6] = rName;
            or[7] = mo.phone;
            or[8] = mo.phone;
            or[10] = mo.address;
            or[11] = orderName;
            or[12] = orderName;

            const prodName = config.displayName.toLowerCase();
            if (prodName.includes('7kg') || prodName.includes('10kg')) {
                or[14] = perRowQty; // 수량(B타입)
            } else {
                or[13] = perRowQty; // 수량(A타입)
            }
            or[15] = mo.memo || '';
            outputRows.push(or);
        }
        return;
    }
    // 커스텀 헤더가 설정되어 있으면 하드코딩 분기를 건너뛰고 generic 경로 사용
    const customHeaders = pricingConfig[companyName]?.orderFormHeaders || [];
    if (customHeaders.length > 0) {
        const fieldMap = pricingConfig[companyName]?.orderFormFieldMap;
        const fixedValues = pricingConfig[companyName]?.orderFormFixedValues;
        for (let j = 0; j < rowQty; j++) {
            const or = new Array(customHeaders.length).fill('');
            customHeaders.forEach((h, idx) => {
                const fixed = fixedValues?.[String(idx)];
                if (fixed !== undefined && fixed !== '') {
                    or[idx] = fixed;
                    return;
                }
                const field = (fieldMap?.[idx] || inferFieldFromHeader(h)) as OrderFormFieldKey;
                or[idx] = resolveManualFieldValue(field, mo, orderName, senderName, senderPhone, senderAddress, businessId);
                if (field === 'qty') or[idx] = perRowQty;
            });
            outputRows.push(or);
        }
    } else if (companyName === '팜플로우') {
        for (let j = 0; j < rowQty; j++) {
            const or = new Array(13).fill('');
            or[0] = '수동'; or[1] = rName; or[2] = mo.phone; or[3] = mo.address; or[4] = mo.memo || ''; or[5] = orderName; or[6] = perRowQty; or[7] = '안군농원'; or[8] = '01042626343'; or[9] = '제주도';
            outputRows.push(or);
        }
    } else if (companyName === '웰그린') {
        for (let j = 0; j < rowQty; j++) {
            const or = new Array(19).fill('');
            or[1] = '수동'; or[2] = '안군농원'; or[4] = orderName; or[5] = perRowQty; or[6] = mo.memo || ''; or[9] = rName; or[10] = rName; or[11] = mo.phone; or[12] = mo.phone; or[15] = mo.address; or[17] = '01042626343';
            outputRows.push(or);
        }
    } else if (companyName === '답도' || companyName === '한라봉_답도') {
        for (let j = 0; j < rowQty; j++) {
            const or = new Array(11).fill('');
            or[0] = '수동'; or[2] = '안군농원'; or[3] = '01042626343'; or[4] = rName; or[5] = mo.phone; or[6] = mo.address; or[7] = orderName; or[8] = perRowQty; or[9] = mo.memo || '';
            outputRows.push(or);
        }
    } else if (['연두', '총각김치', '포기김치', '배추김치'].includes(companyName)) {
        for (let j = 0; j < rowQty; j++) {
            const or = new Array(15).fill('');
            or[0] = '수동';
            or[1] = '안군농원';
            or[2] = rName;
            or[4] = mo.address;
            or[5] = mo.phone;
            or[6] = mo.phone;
            or[7] = orderName;
            or[8] = orderName;
            or[9] = withYeonduNotice(mo.memo || '');
            or[11] = perRowQty;
            or[12] = perRowQty;
            outputRows.push(or);
        }
    } else if (companyName === '제이제이' || companyName === '귤_제이') {
        for (let j = 0; j < rowQty; j++) {
            const or = new Array(11).fill('');
            or[0] = senderName;          // 송하인
            or[1] = senderAddress;       // 송하인주소
            or[2] = senderPhone;         // 송하인연락처
            or[3] = orderName;           // 품목
            or[4] = rName;               // 받는분성명
            or[5] = mo.address;          // 받는분주소
            or[6] = mo.phone;            // 받는분연락처
            or[7] = mo.memo || '';       // 배송메시지
            or[8] = '수동';              // 주문번호
            outputRows.push(or);
        }
    } else {
        for (let j = 0; j < rowQty; j++) {
            outputRows.push([rName, mo.phone, mo.address, orderName, perRowQty, mo.memo || '', '수동']);
        }
    }
}

/** 연두 발주서 배송메세지 맨 앞에 붙이는 문구 (원래 메세지가 있으면 그 앞에) */
const YEONDU_NOTICE = '김치입니다. 취급주의 부탁드립니다.';
function withYeonduNotice(msg: string): string {
    const m = (msg || '').trim();
    if (m.startsWith(YEONDU_NOTICE)) return m;
    return m ? `${YEONDU_NOTICE} ${m}` : YEONDU_NOTICE;
}

/** 업체에 배송메시지가 적혀 있으면, 방금 추가된 발주서 행들의 배송메시지 열을 그 문구로 덮어씀 (고정값 열은 건드리지 않음) */
function applyCompanyDeliveryMessage(companyName: string, outputRows: any[][], start: number, pricingConfig: PricingConfig) {
    const cfg = pricingConfig[companyName];
    const msg = (cfg?.deliveryMessage || '').trim();
    if (!cfg || !msg || outputRows.length <= start) return;
    const headers = getHeaderForCompany(companyName, cfg);
    const useMap = !!cfg.orderFormHeaders?.length;
    const cols: number[] = [];
    headers.forEach((h, idx) => {
        if (useMap) {
            const fixed = cfg.orderFormFixedValues?.[String(idx)];
            if (fixed !== undefined && fixed !== '') return;
        }
        const field = (useMap && cfg.orderFormFieldMap?.[idx]) || inferFieldFromHeader(String(h || '').replace(/\s+/g, ''));
        if (field === 'deliveryMessage') cols.push(idx);
    });
    for (let i = start; i < outputRows.length; i++) cols.forEach(c => { outputRows[i][c] = msg; });
}

async function pushToOutputRows(companyName: string, outputRows: any[][], row: any[], config: ProductPricing, qty: number, pricingConfig: PricingConfig, senderName: string = '안군농원', senderPhone: string = '01042626343', senderAddress: string = '제주도', perRowQty: number = 1, businessId?: string) {
    const start = outputRows.length;
    await pushToOutputRowsInner(companyName, outputRows, row, config, qty, pricingConfig, senderName, senderPhone, senderAddress, perRowQty, businessId);
    applyCompanyDeliveryMessage(companyName, outputRows, start, pricingConfig);
}

export async function pushManualToOutputRows(companyName: string, outputRows: any[][], mo: ManualOrder, config: ProductPricing, pricingConfig: PricingConfig, senderName: string = '안군농원', senderPhone: string = '01042626343', senderAddress: string = '제주도', overrideQty?: number, perRowQty: number = 1, businessId?: string) {
    const start = outputRows.length;
    await pushManualToOutputRowsInner(companyName, outputRows, mo, config, pricingConfig, senderName, senderPhone, senderAddress, overrideQty, perRowQty, businessId);
    applyCompanyDeliveryMessage(companyName, outputRows, start, pricingConfig);
}

export const useConsolidatedOrderConverter = (pricingConfig: PricingConfig, businessId?: string) => {
    const [status, setStatus] = useState<ProcessingStatus>('idle');
    const [error, setError] = useState<string | null>(null);
    const [results, setResults] = useState<Record<string, ProcessedResult> | null>(null);
    const [excludedOrders, setExcludedOrders] = useState<ExcludedOrder[]>([]);
    const [fileName, setFileName] = useState<string>('');

    // pricingConfig가 바뀌면 캐시 초기화 (구버전 품목키 캐싱 방지)
    useEffect(() => { geminiProductCache.clear(); }, [pricingConfig]);

    const processSingleCompanyFile = useCallback(async (file: File | null, targetCompanyName: string, fakeOrderNumbersInput: string, manualOrders: ManualOrder[] = [], workDate?: string, sentNumbers?: Map<string, string>) => {
        try {
            console.log(`[발주처리] ${targetCompanyName} 처리 시작`);
            const geminiKey = import.meta.env.VITE_GEMINI_API_KEY;
            const ai = geminiKey ? new GoogleGenAI({ apiKey: geminiKey }) : null;
            let json: any[][] = [];
            let headers: any[] = [];

            if (file) {
                const fileKey = `${file.name}::${file.size}::${(file as any).lastModified ?? ''}`;
                if (fileKey !== lastProcessedFileKey) {
                    geminiProductCache.clear();
                    lastProcessedFileKey = fileKey;
                }
                const data = await file.arrayBuffer();
                const wb = XLSX.read(data, { type: 'array' });
                const ws = wb.Sheets[wb.SheetNames[0]];
                const fullJson = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
                if (fullJson.length > 0) {
                    const headerRowIdx = findHeaderRowIndex(fullJson);
                    headers = fullJson[headerRowIdx];
                    const groupColIdx = 10;
                    // 모든 회사 키워드 맵 생성 (위치 우선순위 매칭용)
                    const allCompanyKeywords = new Map<string, string[]>();
                    Object.keys(pricingConfig || {}).forEach(name => allCompanyKeywords.set(name, getKeywordsForCompany(name, pricingConfig)));

                    json.push(headers);
                    for (let i = headerRowIdx + 1; i < fullJson.length; i++) {
                        const row = fullJson[i];
                        if (!row) continue;
                        const rawGroup = String(row[groupColIdx] || '').replace(/\s+/g, '').normalize('NFC');
                        // groupName이 없으면 productName(11열)으로 폴백
                        const groupVal = rawGroup || String(row[11] || '').replace(/\s+/g, '').normalize('NFC');
                        // K열이 있으면 등록상품명과 완전일치만 허용 (부분일치 금지)
                        // K열이 없으면 L열에서 부분일치 허용 (기존 동작)
                        let bestCompany = matchCustomGroupColCompany(row, pricingConfig);
                        let bestPos = Infinity;
                        if (bestCompany) {
                            // 매칭 열을 따로 지정한 업체로 이미 결정됨
                        } else if (rawGroup) {
                            for (const [name, keywords] of allCompanyKeywords.entries()) {
                                for (const k of keywords) {
                                    if (rawGroup === k.replace(/\s+/g, '').normalize('NFC')) {
                                        bestCompany = name;
                                        break;
                                    }
                                }
                                if (bestCompany) break;
                            }
                        } else {
                            for (const [name, keywords] of allCompanyKeywords.entries()) {
                                for (const k of keywords) {
                                    const pos = groupVal.indexOf(k.replace(/\s+/g, '').normalize('NFC'));
                                    if (pos !== -1 && pos < bestPos) {
                                        bestPos = pos;
                                        bestCompany = name;
                                    }
                                }
                            }
                        }
                        // K열이 비어있을 때만 전체 행 폴백 (토스 등 비표준 열 구조)
                        // K열에 값이 있는데 매칭 실패 → 폴백 금지 (수취인 주소 등에서 키워드 우연 매칭 방지)
                        if (!bestCompany && !rawGroup) {
                            const fullRowText = row.map((v: any) => String(v || '')).join(' ').replace(/\s+/g, '').normalize('NFC');
                            for (const [name, keywords] of allCompanyKeywords.entries()) {
                                for (const k of keywords) {
                                    const pos = fullRowText.indexOf(k.replace(/\s+/g, '').normalize('NFC'));
                                    if (pos !== -1 && pos < bestPos) {
                                        bestPos = pos;
                                        bestCompany = name;
                                    }
                                }
                            }
                        }
                        if (bestCompany === targetCompanyName) json.push(row);
                    }
                }
                console.log(`[발주처리] ${targetCompanyName} 라우팅 결과: ${json.length - 1}건 (헤더 제외)`);
                if (json.length > 1) console.log(`[발주처리] 첫 행 K="${json[1][10]}" L="${json[1][11]}"`);
            }

            const fakeOrderNumbers = new Set<string>();
            fakeOrderNumbersInput.split('\n').forEach(line => {
                const trimmed = line.trim();
                if (!trimmed) return;
                const matches = trimmed.match(/[A-Za-z0-9-]{5,}/g);
                if (matches) matches.forEach(m => fakeOrderNumbers.add(m.trim()));
            });

            const localExcluded: ExcludedOrder[] = [];
            const localUnmatched: UnmatchedOrder[] = [];
            const localSent: ExcludedOrder[] = [];
            // 주소변경 등록된 주문은 새 주소로 바꿔 넣는다 (주문번호 기준)
            const addrChanges = await getAddressChanges(businessId).catch(() => []);
            const addr = applyAddressChanges(json, addrChanges);
            json = addr.json;
            if (addr.applied.length) {
                console.log(`[발주처리] ${targetCompanyName} 주소변경 ${addr.applied.length}건 반영`);
                markAddressChangesApplied(addr.applied, targetCompanyName, workDate || new Date().toLocaleDateString('en-CA'));
            }
            const [, result] = await generateWorkbookForCompany(ai, geminiProductCache, pricingConfig, json, targetCompanyName, fakeOrderNumbers, localExcluded, manualOrders, localUnmatched, businessId, workDate, sentNumbers, localSent);

            return { result, excluded: localExcluded, unmatched: localUnmatched, sentExcluded: localSent };
        } catch (err) {
            console.error(err);
            return null;
        }
    }, [pricingConfig, businessId]);

    const reset = () => { setStatus('idle'); setError(null); setResults(null); setExcludedOrders([]); setFileName(''); };
    return { status, error, results, excludedOrders, processSingleCompanyFile, reset, fileName };
};
