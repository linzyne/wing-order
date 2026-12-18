import type { LotteReservePick } from '../services/lotteReserve';

import React, { useState, useEffect, useRef, useContext } from 'react';
import { createPortal } from 'react-dom';
import { useInvoiceMerger, type PlatformUploadResult } from '../hooks/useInvoiceMerger';
import { getSentBatches, sentNumbersBefore, subscribeSentBatches } from '../services/sentOrders';
import { saveSessionSourceFile, loadSessionSourceFile, deleteSessionSourceFile } from '../utils/sessionSourceFiles';
import { inferFieldFromHeader } from '../hooks/useConsolidatedOrderConverter';
import type { AddressChange } from '../services/addressChanges';
import { useConsolidatedOrderConverter, ProcessedResult, getKeywordsForCompany, getHeaderForCompany, sortRowsByProductName, findProductNameColIdx, findQtyColIdx, pushManualToOutputRows, isParcelEntryName, groupParcelByRate, renderParcelKakaoLines, PARCEL_SUFFIX } from '../hooks/useConsolidatedOrderConverter';
import {
    ArrowDownTrayIcon, CheckIcon, UploadIcon, BoltIcon,
    ChevronDownIcon, ChevronUpIcon, ArrowPathIcon, DocumentArrowUpIcon,
    PlusCircleIcon, TrashIcon, EyeIcon
} from './icons';
import type { PricingConfig, ExcludedOrder, ManualOrder, UnmatchedOrder, PlatformConfigs, ProductPricing } from '../types';
import type { CompanyDepositInfo } from '../services/depositUtils';
import { DragHandleContext } from './DragHandleContext';
import { getBusinessInfo } from '../types';
import { deleteField } from 'firebase/firestore';
import type { SessionResultData, DailyWorkspaceData, PreviewEdit } from '../services/firestoreService';
import { WORKSPACE_ADJUSTMENT_EVENT } from '../services/firestoreService';

declare var XLSX: any;

/**
 * rows에서 targets에 해당하는 행을 값이 완전히 같은 것만 골라 하나씩 제거한다.
 * 하나라도 못 찾으면 null을 돌려 호출부가 아무것도 건드리지 않게 한다 (부분 삭제 방지).
 */
function removeRowsByValue(rows: any[][], targets: any[][]): any[][] | null {
    const remaining = targets.map(t => JSON.stringify(t));
    const kept: any[][] = [];
    for (const row of rows) {
        const i = remaining.indexOf(JSON.stringify(row));
        if (i >= 0) { remaining.splice(i, 1); continue; }
        kept.push(row);
    }
    return remaining.length === 0 ? kept : null;
}

/** navigator.clipboard 실패(비보안 컨텍스트 - LAN IP로 접속 등, 권한 거부 등) 시 execCommand로 폴백 */
async function copyToClipboard(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // 폴백으로 이어짐
    }
    try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textarea);
        return ok;
    } catch {
        return false;
    }
}

const platformAbbr = (p: string) => {
    const n = p.replace(/\s/g, '');
    if (n === '쿠팡') return 'C';
    if (n.startsWith('토스') || n === 'toss') return 'T';
    if (n.startsWith('지마켓') || n === 'gmarket') return 'G';
    if (n.startsWith('옥션') || n === 'auction') return 'A';
    if (n.startsWith('네이버') || n === 'naver') return 'N';
    if (n.startsWith('11번가') || n === '11st') return '11';
    if (n.startsWith('위메프') || n === 'wemakeprice') return 'W';
    if (n.startsWith('인터파크') || n === 'interpark') return 'I';
    return p.charAt(0).toUpperCase();
};
const platformColorClass = (p: string) => {
    const n = p.replace(/\s/g, '');
    if (n === '쿠팡') return 'text-rose-400';
    if (n.startsWith('토스') || n === 'toss') return 'text-blue-400';
    if (n.startsWith('지마켓') || n === 'gmarket') return 'text-green-400';
    return 'text-purple-400';
};

interface WorkflowStatus {
    order: boolean;
    deposit: boolean;
    invoice: boolean;
}

interface SessionAdjustment {
    id: string;
    amount: number;
    label: string;
}

interface CompanyWorkstationRowProps {
    sessionId: string;
    companyName: string;
    roundNumber: number;
    isFirstSession: boolean;
    isLastSession: boolean;
    pricingConfig: PricingConfig;
    companySummaryBar?: React.ReactNode;
    vendorFiles: File[];
    masterFile: File | null;
    batchFile?: File | null;
    isDetected: boolean;
    fakeOrderNumbers: string;
    manualOrders?: ManualOrder[];
    isSelected?: boolean;
    onSelectToggle?: (sessionId: string) => void;
    onVendorFileChange: (files: File[]) => void;
    onResultUpdate: (sessionId: string, totalPrice: number, excludedCount?: number, excludedDetails?: ExcludedOrder[]) => void;
    onDataUpdate: (sessionId: string, orderRows: any[][], invoiceRows: any[][], uploadInvoiceRows: any[][], summaryExcel: string, header?: any[], registeredProductNames?: Record<string, string>, itemSummary?: Record<string, { count: number; totalPrice: number }>, orderItems?: { registeredProductName: string; registeredOptionName: string; matchedProductKey: string; qty: number; recipientName: string; orderNumber: string; bundleNumber: string }[], preConsolidationByGroup?: Record<string, number>, rowOrderNumbers?: string[], rowBundleNumbers?: string[], rowRecipientNames?: string[], rowPricing?: { supplyPrice: number; sellingPrice: number; margin: number }[], invoiceFailures?: { orderNum: string; recipient: string; reason: string }[], sampleOrderCounts?: Record<string, number>, manualInvoiceCount?: number) => void;
    onAddSession: () => void;
    onRemoveSession: () => void;
    onAddAdjustment: (companyName: string, amount: string) => void;
    isClosed?: boolean;
    onToggleClosed?: () => void;
    isActive?: boolean;
    onDownloadMergedOrder?: () => void;
    /** 합산 발주서 미리보기용: 그 업체 모든 차수 발주서 줄 (차수 표시용 round 포함) */
    getMergedOrderRows?: () => { round: number; row: any[] }[];
    onDownloadMergedInvoice?: (type: 'mgmt' | 'upload') => void;
    previousRoundItems?: { round: number; summary: Record<string, { count: number; totalPrice: number }> }[];
    previousSessionIds?: string[];
    manualOrdersRejected?: boolean; // deprecated: 체크박스 선택으로 대체
    onManualOrdersApproval?: (companyName: string, approved: boolean) => void; // deprecated
    businessId?: string;
    onConfigChange: (newConfig: PricingConfig) => void;
    masterExpectedCount?: number;
    missingItems?: { groupName: string; diffQty: number; names?: string[] }[];
    orderPlatformMap?: Map<string, string>;
    platformConfigs?: PlatformConfigs;
    fakeCourierRows?: any[][];
    roundPlatform?: string;          // 이 세션의 플랫폼명
    companyTotalOrders?: number;     // 업체 전체 합계 (1차+2차+...)
    roundOrderCounts?: { round: number; count: number; platform: string }[]; // 라운드별 수량+플랫폼
    fakeMismatch?: boolean;
    companyChecked?: boolean;
    isRecorded?: boolean;
    onRecord?: () => void;
    workDate?: string;
    depositInfo?: CompanyDepositInfo | null; // 예수금(예치금) — 이 업체 잔액 정보 (없으면 표시 안 함)
    workspace: DailyWorkspaceData | null;
    updateField: (field: string, value: any) => Promise<void>;
    updateSessionField: (dotPath: string, value: any) => Promise<void>;
    sessionResults: Record<string, SessionResultData> | null;
    onSaveSessionResult: (sessionId: string, data: SessionResultData) => void;
    onDeleteSessionResult: (sessionId: string) => void;
    pendingOrderLight?: boolean;
    pendingInvoiceLight?: boolean;
    onOrderDownloaded?: () => void;
    onInvoiceDownloaded?: () => void;
    mergedDownloaded?: boolean;
    onWarningUpdate?: (sessionId: string, hasWarning: boolean) => void;
    onEffectiveTextChange?: (kakaoText: string, excelText: string) => void;
    onMarginChange?: (margin: number) => void;
    registerAppendRow?: (fn: (mo: ManualOrder) => Promise<{ amount: number; label: string }>) => void;
    registerAddAdjustment?: (fn: (amount: number, label: string, csRecordId?: string) => void) => void;
    /** CS 되돌리기 시 그 CS로 덧붙인 재배송 행을 이 세션에서 제거 (기록이 있을 때만 true) */
    registerRemoveReshipRow?: (fn: (csRecordId: string) => boolean) => void;
    /** 주소변경: 이미 만든 이 세션 발주서에서 그 주문 줄의 주소를 바로 고치는 함수를 등록 (고친 줄 수를 돌려줌) */
    registerPatchAddress?: (fn: (change: AddressChange) => number) => void;
    registerGenerateManual?: (fn: (orderId: string) => void) => void; // 수동발주 칩의 '발주서 생성' 아이콘
    /** 발주서 미리보기에서 고른 주문을 롯데 예약 (확장이 가져가면 onClaimed로 그 줄들을 발주서에서 뺀다) */
    onLotteReserve?: (picks: LotteReservePick[], companyName: string, onClaimed: (sent: string[]) => void) => Promise<boolean>;
    /** 실배(실제 배송되는 가구매) 주문번호 — 영숫자만 대문자로. 미리보기에서 그 줄에 '실' 배지·색 표시 */
    realShipSet?: Set<string>;
}

const CompanyWorkstationRow: React.FC<CompanyWorkstationRowProps> = ({
    sessionId, companyName, roundNumber, isFirstSession, isLastSession, pricingConfig, vendorFiles, masterFile, batchFile, isDetected, fakeOrderNumbers, manualOrders = [], realShipSet,
    isSelected, onSelectToggle, onVendorFileChange, onResultUpdate, onDataUpdate, onAddSession, onRemoveSession, onAddAdjustment, onDownloadMergedOrder, getMergedOrderRows, onDownloadMergedInvoice,
    companySummaryBar,
    previousRoundItems = [],
    previousSessionIds = [],
    manualOrdersRejected = false, onManualOrdersApproval,
    businessId, onConfigChange, masterExpectedCount = 0,
    missingItems = [],
    orderPlatformMap, platformConfigs,
    fakeCourierRows,
    roundPlatform = '쿠팡', companyTotalOrders = 0, roundOrderCounts = [],
    fakeMismatch = false,
    companyChecked = false,
    isRecorded = false,
    isClosed = false, onToggleClosed, isActive = true,
    onRecord,
    workDate,
    depositInfo,
    workspace, updateField, updateSessionField, sessionResults, onSaveSessionResult, onDeleteSessionResult,
    pendingOrderLight = false, pendingInvoiceLight = false,
    onOrderDownloaded, onInvoiceDownloaded,
    mergedDownloaded = false,
    onWarningUpdate,
    onEffectiveTextChange,
    onMarginChange,
    registerAppendRow,
    registerAddAdjustment,
    registerRemoveReshipRow,
    registerPatchAddress,
    registerGenerateManual,
    onLotteReserve,
}) => {
    const dragHandle = useContext(DragHandleContext);
    // 발주서 미리보기 롯데 예약: 체크한 주문번호, 진행 중 여부·안내, 확장이 가져갔을 때 그 줄들을 빼는 함수(미리보기 렌더에서 채움)
    const [lottePicked, setLottePicked] = useState<Set<string>>(new Set());
    const [lotteBusy, setLotteBusy] = useState(false);
    const [lotteMsg, setLotteMsg] = useState('');
    const lotteRemoveRef = useRef<((sent: string[]) => void) | null>(null);
    const [showSummary, setShowSummary] = useState(false);
    const [showExcluded, setShowExcluded] = useState(false);
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const [copiedExcelId, setCopiedExcelId] = useState<string | null>(null);
    const [localResult, setLocalResult] = useState<ProcessedResult | null>(null);
    const [excludedList, setExcludedList] = useState<ExcludedOrder[]>([]);
    // 이미 발주한(전날 이전 기록) 주문이라 뺀 것 — 가구매 제외와 섞지 않는다
    const [sentExcludedList, setSentExcludedList] = useState<ExcludedOrder[]>([]);
    const [unmatchedList, setUnmatchedList] = useState<UnmatchedOrder[]>([]);
    const [isLocalProcessing, setIsLocalProcessing] = useState(false);
    const [localFile, setLocalFile] = useState<File | null>(null);
    const [isAddingKeyword, setIsAddingKeyword] = useState(false);
    const [newKeyword, setNewKeyword] = useState('');
    const newKeywordRef = useRef('');
    const pricingConfigRef = useRef(pricingConfig);
    pricingConfigRef.current = pricingConfig;

    // 수동 차감/추가 내역 상태
    const [adjAmount, setAdjAmount] = useState('');
    const [adjLabel, setAdjLabel] = useState('');
    const [sessionAdjustments, setSessionAdjustments] = useState<SessionAdjustment[]>([]);

    const [summaryOverride, setSummaryOverride] = useState<Record<string, { count: number; totalPrice: number }> | null>(null);
    const previewEditStartRef = useRef<{ ri: number; row: any[] } | null>(null);
    const [isEditingSummary, setIsEditingSummary] = useState(false);
    const [editValues, setEditValues] = useState<Record<string, { count: string; totalPrice: string }>>({});

    const [workflow, setWorkflow] = useState<WorkflowStatus>({ order: false, deposit: false, invoice: false });
    const [showPrevRoundItems, setShowPrevRoundItems] = useState(false);
    const [sessionMemo, setSessionMemo] = useState('');
    const [showConsolidationLog, setShowConsolidationLog] = useState(false);
    const [showSizeMismatch, setShowSizeMismatch] = useState(false);
    const [showOrderPreview, setShowOrderPreview] = useState(false);
    const [mergedPreviewRows, setMergedPreviewRows] = useState<{ round: number; row: any[] }[] | null>(null);
    const [orderDownloaded, setOrderDownloaded] = useState(false);
    const [mergedOrderDownloaded, setMergedOrderDownloaded] = useState(false);

    useEffect(() => { setOrderDownloaded(false); setMergedOrderDownloaded(false); }, [localResult]);

    // 사이즈 불일치 감지: 매칭된 품목 키의 kg와 원본 옵션명의 kg가 다른 항목
    const sizeMismatchItems = (() => {
        const items = localResult?.orderItems || [];
        const extractSizes = (s: string) => {
            const matches = s.match(/(\d+(?:\.\d+)?)\s*kg/gi) || [];
            return matches.map(m => m.replace(/\s/g, '').toLowerCase());
        };
        return items.filter(item => {
            const matchedSizes = extractSizes(item.matchedProductKey);
            const rawSizes = extractSizes(`${item.registeredProductName} ${item.registeredOptionName}`);
            return matchedSizes.length > 0 && rawSizes.length > 0 && !rawSizes.some(rs => matchedSizes.includes(rs));
        });
    })();

    // 새 결과 생성 시 패널 접기 + 푸시 알림
    const prevResultRef = useRef<ProcessedResult | null>(null);
    useEffect(() => {
        if (!localResult || localResult === prevResultRef.current) return;
        prevResultRef.current = localResult;
        setShowConsolidationLog(false);
        setShowSizeMismatch(false);
        const consolidationCount = (localResult as any).consolidationLog?.length || 0;
        const mismatchCount = sizeMismatchItems.length;
        if (consolidationCount === 0 && mismatchCount === 0) return;
        const sendNotif = (title: string, body: string) => {
            if (Notification.permission === 'granted') {
                new Notification(title, { body });
            } else if (Notification.permission !== 'denied') {
                Notification.requestPermission().then(p => {
                    if (p === 'granted') new Notification(title, { body });
                });
            }
        };
        if (consolidationCount > 0) sendNotif(`자동 합산 ${consolidationCount}건 변환`, `${companyName} 발주서 확인`);
        if (mismatchCount > 0) sendNotif(`사이즈 불일치 ${mismatchCount}건`, `${companyName} 발주서 확인 필요`);
    }, [localResult]);

    // 저장된 summary의 totalPrice는 발주서를 만들 때의 공급가로 굳어 있어, 그 뒤 품목/업체 탭에서
    // 단가를 고쳐도 정산요약이 옛 단가로 나오던 것 — 지금 품목 설정 단가 × 개수로 다시 셈.
    // 분할+택배비가 주문마다 얹히는 품목(배송지정산분리 아님)은 몇 주문에 붙었는지 몰라 그대로 둔다.
    // 바뀐 게 없으면 같은 객체를 돌려준다(원래 정산 텍스트를 그대로 쓰기 위해).
    const repriceSummary = <T extends Record<string, { count: number; totalPrice: number }>>(summary: T): T => {
        const companyCfg = pricingConfig[companyName];
        const products = companyCfg?.products || {};
        let changed = false;
        const out: Record<string, { count: number; totalPrice: number }> = {};
        for (const [key, stat] of Object.entries(summary) as [string, { count: number; totalPrice: number }][]) {
            const isParcel = isParcelEntryName(key);
            const p = products[isParcel ? key.slice(0, -PARCEL_SUFFIX.length) : key];
            let unit = 0;
            if (p) {
                if (isParcel) unit = p.shippingCost || 0;
                else if (companyCfg?.shippingSettlementSplit || !((p.orderSplitCount || 1) > 1 && p.shippingCost)) unit = p.supplyPrice || 0;
            }
            const totalPrice = unit > 0 ? stat.count * unit : stat.totalPrice;
            if (totalPrice !== stat.totalPrice) changed = true;
            out[key] = { ...stat, totalPrice };
        }
        return (changed ? out : summary) as T;
    };

    // 가구매 주문번호가 발주서에 포함된 경우 경고
    // 합산 헬퍼: previousRoundItems + 현재 세션 summary를 합산
    const _mergeSummaries = () => {
        const merged: Record<string, { count: number; totalPrice: number }> = {};
        for (const item of previousRoundItems) {
            for (const [key, stat] of Object.entries(repriceSummary(item.summary)) as [string, { count: number; totalPrice: number }][]) {
                if (!merged[key]) merged[key] = { count: 0, totalPrice: 0 };
                merged[key].count += stat.count;
                merged[key].totalPrice += stat.totalPrice;
            }
        }
        const storedSessionSummary = localResult?.summary
            || ((!localResult && !isLocalProcessing) ? sessionResults?.[sessionId]?.itemSummary : undefined);
        let sessionSummary: Record<string, { count: number; totalPrice: number }> | null = summaryOverride
            || (storedSessionSummary ? repriceSummary(storedSessionSummary) : null);
        // 이전 차수가 있을 때, sessionSummary 수량이 실제 발주 수량(orderItems)보다 많으면
        // 누적 데이터가 잘못 저장된 것으로 판단 → orderItems에서 역산한 값 사용
        if (previousRoundItems.length > 0 && !localResult) {
            const savedItems = sessionResults?.[sessionId]?.orderItems || [];
            if (savedItems.length > 0) {
                const products = pricingConfig[companyName]?.products || {};
                const recomputed: Record<string, { count: number; totalPrice: number }> = {};
                for (const item of savedItems) {
                    const key = item.matchedProductKey;
                    if (!recomputed[key]) recomputed[key] = { count: 0, totalPrice: 0 };
                    recomputed[key].count += item.qty;
                    recomputed[key].totalPrice += item.qty * ((products[key] as any)?.supplyPrice || 0);
                }
                const recomputedTotal = Object.values(recomputed).reduce((a, b) => a + b.count, 0);
                const currentTotal = (Object.values(sessionSummary || {}) as { count: number; totalPrice: number }[]).reduce((a, b) => a + b.count, 0);
                if (currentTotal > recomputedTotal && Object.keys(recomputed).length > 0) {
                    sessionSummary = recomputed;
                }
            }
        }
        if (sessionSummary) {
            for (const [key, stat] of Object.entries(sessionSummary) as [string, { count: number; totalPrice: number }][]) {
                if (!merged[key]) merged[key] = { count: 0, totalPrice: 0 };
                merged[key].count += stat.count;
                merged[key].totalPrice += stat.totalPrice;
            }
        }
        return { merged, sessionSummary };
    };

    // 전체 차수 합산 (useMemo 제거 - 캐싱 문제 원천 차단)
    const { merged: combinedSummary, sessionSummary: currentSessionSummary } = _mergeSummaries();

    // 저장된 summary key를 현재 품목 설정의 orderFormName || displayName으로 변환
    const resolveProductDisplayName = (key: string): string => {
        const product = pricingConfig[companyName]?.products?.[key];
        const name = product?.orderFormName || product?.displayName;

        // name이 있고 "_숫자" suffix가 없으면 바로 사용
        if (name && !/_\d+$/.test(name)) return name;

        // displayName 자체가 "_숫자"로 끝나거나 product가 없는 경우:
        // suffix 제거 후 기본 키로 재탐색 (예: "포기김치 3kg_2" → "포기김치 3kg")
        const baseKey = key.replace(/_\d+$/, '');
        if (baseKey !== key) {
            const baseProduct = pricingConfig[companyName]?.products?.[baseKey];
            const baseName = baseProduct?.orderFormName || baseProduct?.displayName;
            if (baseName) return baseName;
        }

        return name || key;
    };

    // 같은 displayName으로 resolve되는 key들을 합산 (Firestore에 중복 키가 있는 경우 방지)
    const mergeByDisplayName = (summary: Record<string, { count: number; totalPrice: number }>): [string, { count: number; totalPrice: number }][] => {
        const merged = new Map<string, { count: number; totalPrice: number }>();
        for (const [key, stat] of Object.entries(summary) as [string, { count: number; totalPrice: number }][]) {
            const displayName = resolveProductDisplayName(key);
            const existing = merged.get(displayName);
            if (existing) {
                existing.count += stat.count;
                existing.totalPrice += stat.totalPrice;
            } else {
                merged.set(displayName, { count: stat.count, totalPrice: stat.totalPrice });
            }
        }
        return [...merged.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    };

    // 품목/택배 라인 분리 (배송지정산분리 켜진 업체는 mergedEntries에 "(택배)" suffix 항목이 섞여 있음)
    const splitMergedByParcel = (entries: [string, { count: number; totalPrice: number }][]) => ({
        itemEntries: entries.filter(([name]) => !isParcelEntryName(name)),
        parcelEntries: entries.filter(([name]) => isParcelEntryName(name)),
    });

    // 정산요약(카카오톡용 텍스트) 본문 라인 생성: 택배 라인이 있으면 [품목구매]/[택배] 섹션으로 분리
    const renderSummaryLines = (entries: [string, { count: number; totalPrice: number }][]): string[] => {
        const { itemEntries, parcelEntries } = splitMergedByParcel(entries);
        if (parcelEntries.length === 0) {
            return itemEntries.map(([name, stat]) => `${name}\t${stat.count}개\t${stat.totalPrice.toLocaleString()}원`);
        }
        const lines: string[] = [];
        if (itemEntries.length > 0) {
            lines.push('[품목구매]');
            let subtotal = 0;
            itemEntries.forEach(([name, stat]) => { lines.push(`${name}\t${stat.count}개\t${stat.totalPrice.toLocaleString()}원`); subtotal += stat.totalPrice; });
            lines.push(`품목 소계\t\t${subtotal.toLocaleString()}원`);
        }
        const parcelLines = renderParcelKakaoLines(parcelEntries);
        if (parcelLines.length > 0) lines.push('', '[택배]', ...parcelLines);
        return lines;
    };

    // 정산요약(엑셀용) 라인 생성: idx 0/1행에 타이틀/총건수를 얹는 기존 레이아웃을 유지하면서, 택배 라인이 있으면 섹션으로 분리
    const renderSummaryExcelLines = (entries: [string, { count: number; totalPrice: number }][], titleCol1: string, totalCount: number): string[] => {
        const { itemEntries, parcelEntries } = splitMergedByParcel(entries);
        if (parcelEntries.length === 0) {
            return entries.map(([name, stat], idx) => {
                const col1 = idx === 0 ? titleCol1 : idx === 1 ? `총 ${totalCount}개` : '';
                return `${col1}\t${name}\t${stat.count}개\t${stat.totalPrice.toLocaleString()}`;
            });
        }
        const lines: string[] = [];
        let rowIdx = 0;
        const pushSection = (label: string, secEntries: [string, { count: number; totalPrice: number }][]) => {
            if (secEntries.length === 0) return;
            const headerCol1 = rowIdx === 0 ? titleCol1 : rowIdx === 1 ? `총 ${totalCount}개` : '';
            lines.push(`${headerCol1}\t${label}\t\t`);
            rowIdx++;
            secEntries.forEach(([name, stat]) => {
                const col1 = rowIdx === 0 ? titleCol1 : rowIdx === 1 ? `총 ${totalCount}개` : '';
                lines.push(`${col1}\t${name}\t${stat.count}개\t${stat.totalPrice.toLocaleString()}`);
                rowIdx++;
            });
        };
        pushSection('[품목구매]', itemEntries);
        // [택배]: 품목별 반복 대신 배송비 단가별 압축
        const parcelGroups = groupParcelByRate(parcelEntries);
        if (parcelGroups.length > 0) {
            lines.push(`${rowIdx === 0 ? titleCol1 : rowIdx === 1 ? `총 ${totalCount}개` : ''}\t[택배]\t\t`);
            rowIdx++;
            const parcelRows = parcelGroups.length === 1
                ? [`택배비\t${parcelGroups[0].count}건 × ${parcelGroups[0].rate.toLocaleString()}원\t${parcelGroups[0].totalPrice.toLocaleString()}`]
                : parcelGroups.map(g => `택배비 ${g.rate.toLocaleString()}원\t${g.count}건\t${g.totalPrice.toLocaleString()}`);
            parcelRows.forEach(r => {
                lines.push(`${rowIdx === 0 ? titleCol1 : rowIdx === 1 ? `총 ${totalCount}개` : ''}\t${r}`);
                rowIdx++;
            });
        }
        return lines;
    };

    // depositSummaryExcel 텍스트를 파싱해 itemSummary(productKey→{count,totalPrice}) 재구성
    // stale Firestore itemSummary 대신 항상 최신 표시 텍스트 기반으로 복원하기 위한 역변환
    const parseSummaryFromExcelText = (excelText: string): Record<string, { count: number; totalPrice: number }> => {
        const result: Record<string, { count: number; totalPrice: number }> = {};
        if (!excelText) return result;
        const companyProducts = pricingConfig[companyName]?.products || {};
        for (const line of excelText.split('\n')) {
            const parts = line.split('\t');
            const displayName = parts[1]?.trim();
            // 압축된 택배비 라인 복원: "택배비\tN건 × 단가원\t금액" 또는 "택배비 단가원\tN건\t금액"
            if (displayName?.startsWith('택배비')) {
                const amount = parseInt(parts[3]?.replace(/,/g, '') || '0') || 0;
                if (!amount) continue;
                const qtyCol = parts[2]?.trim() || '';
                const cntMatch = qtyCol.match(/^([\d,]+)\s*건/);
                const pCount = cntMatch ? parseInt(cntMatch[1].replace(/,/g, '')) : 0;
                const rateMatch = displayName.match(/([\d,]+)\s*원/) || qtyCol.match(/×\s*([\d,]+)\s*원/);
                const rate = rateMatch ? parseInt(rateMatch[1].replace(/,/g, '')) : (pCount ? Math.round(amount / pCount) : amount);
                result[`택배비 ${rate}원 (택배)`] = { count: pCount, totalPrice: amount };
                continue;
            }
            const countMatch = parts[2]?.trim().match(/^(\d+)개$/);
            if (!displayName || !countMatch) continue;
            const count = parseInt(countMatch[1]);
            if (!count) continue;
            const totalPrice = parseInt(parts[3]?.replace(/,/g, '') || '0') || 0;
            // displayName(orderFormName||displayName||key) → productKey 역추적
            const entry = Object.entries(companyProducts).find(
                ([k, p]: [string, any]) => (p.orderFormName || p.displayName || k) === displayName
            );
            result[entry?.[0] || displayName] = { count, totalPrice };
        }
        return result;
    };

    // 합산 정산 텍스트
    const combinedDepositText = (() => {
        if (Object.keys(combinedSummary).length === 0) return '';
        const today = workDate ? new Date(workDate + 'T00:00:00') : new Date();
        const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
        const dateTitle = `${today.getMonth() + 1}/${today.getDate()} (${weekdays[today.getDay()]})`;
        const mergedEntries = mergeByDisplayName(combinedSummary as Record<string, { count: number; totalPrice: number }>);
        // 총주문수는 품목(구매) 수량만 집계 — 택배(배송비) 라인 제외
        const totalCount = splitMergedByParcel(mergedEntries).itemEntries.reduce((a, [, b]) => a + b.count, 0);
        const grandTotal = mergedEntries.reduce((a, [, b]) => a + b.totalPrice, 0);

        const lines: string[] = [];
        const bizShort = getBusinessInfo(businessId ?? '')?.shortName || '';
        lines.push(`${dateTitle} (${companyName})${bizShort ? ' ' + bizShort : ''} - 1~${roundNumber}차 합산`);
        lines.push(`총주문수\t${totalCount}개`);
        lines.push('');
        lines.push(...renderSummaryLines(mergedEntries));

        // 현재 차수 추가분 표시
        if (currentSessionSummary && Object.keys(currentSessionSummary).length > 0) {
            const addedItems = mergeByDisplayName(currentSessionSummary as Record<string, { count: number; totalPrice: number }>)
                .map(([displayName, stat]) => `${displayName} ${stat.count}개 ${stat.totalPrice.toLocaleString()}원`)
                .join(', ');
            lines.push('');
            lines.push(`(${roundNumber}차 추가 : ${addedItems})`);
        }

        lines.push('');
        lines.push(`총 합계\t\t${grandTotal.toLocaleString()}원`);
        lines.push(`(입금자 ${getBusinessInfo(businessId ?? '')?.senderName || '안군농원'})`);
        return lines.join('\n');
    })();

    // 최종 차수 정산 요약용 누적 텍스트
    const cumulativeDepositText = (() => {
        if (!isLastSession || previousRoundItems.length === 0 || Object.keys(combinedSummary).length === 0) return null;
        const today = workDate ? new Date(workDate + 'T00:00:00') : new Date();
        const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
        const dateTitle = `${today.getMonth() + 1}/${today.getDate()} (${weekdays[today.getDay()]})`;
        const mergedEntries = mergeByDisplayName(combinedSummary as Record<string, { count: number; totalPrice: number }>);
        // 총주문수는 품목(구매) 수량만 집계 — 택배(배송비) 라인 제외
        const totalCount = splitMergedByParcel(mergedEntries).itemEntries.reduce((a, [, b]) => a + b.count, 0);
        const grandTotal = mergedEntries.reduce((a, [, b]) => a + b.totalPrice, 0);
        const lines: string[] = [];
        const bizShort2 = getBusinessInfo(businessId ?? '')?.shortName || '';
        lines.push(`${dateTitle} (${companyName})${bizShort2 ? ' ' + bizShort2 : ''}`);
        lines.push(`총주문수\t${totalCount}개`);
        lines.push('');
        lines.push(...renderSummaryLines(mergedEntries));
        lines.push('');
        lines.push(`총 합계\t\t${grandTotal.toLocaleString()}원`);
        lines.push(`(입금자 ${getBusinessInfo(businessId ?? '')?.senderName || '안군농원'})`);
        return lines.join('\n');
    })();

    const cumulativeDepositExcelText = (() => {
        if (!isLastSession || previousRoundItems.length === 0 || Object.keys(combinedSummary).length === 0) return null;
        const today = workDate ? new Date(workDate + 'T00:00:00') : new Date();
        const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
        const dateTitle = `${today.getMonth() + 1}/${today.getDate()} (${weekdays[today.getDay()]})`;
        const mergedEntries = mergeByDisplayName(combinedSummary as Record<string, { count: number; totalPrice: number }>);
        // 총 N개는 품목(구매) 수량만 집계 — 택배(배송비) 라인 제외
        const totalCount = splitMergedByParcel(mergedEntries).itemEntries.reduce((acc, [, s]) => acc + s.count, 0);
        const grandTotal = mergedEntries.reduce((acc, [, s]) => acc + s.totalPrice, 0);
        const lines = renderSummaryExcelLines(mergedEntries, dateTitle, totalCount);
        if (lines.length > 0) lines[lines.length - 1] += `\t${grandTotal.toLocaleString()}`;
        return lines.join('\n');
    })();

    const buildDepositTextFromSummary = (summary: Record<string, { count: number; totalPrice: number }>, originalText: string | null | undefined): string => {
        const senderName = getBusinessInfo(businessId ?? '')?.senderName || '안군농원';
        const firstLine = originalText?.split('\n')[0] || '';
        const mergedEntries = mergeByDisplayName(summary);
        // 총주문수는 품목(구매) 수량만 집계 — 택배(배송비) 라인 제외
        const totalCount = splitMergedByParcel(mergedEntries).itemEntries.reduce((a, [, b]) => a + b.count, 0);
        const grandTotal = mergedEntries.reduce((a, [, b]) => a + b.totalPrice, 0);
        const lines = [firstLine, `총주문수\t${totalCount}개`, ''];
        lines.push(...renderSummaryLines(mergedEntries));
        lines.push('', `총 합계\t\t${grandTotal.toLocaleString()}원`, `(입금자 ${senderName})`);
        return lines.join('\n');
    };

    const buildDepositExcelFromSummary = (summary: Record<string, { count: number; totalPrice: number }>, originalExcel: string | null | undefined): string => {
        const mergedEntries = mergeByDisplayName(summary);
        // 총 N개는 품목(구매) 수량만 집계 — 택배(배송비) 라인 제외
        const totalCount = splitMergedByParcel(mergedEntries).itemEntries.reduce((a, [, s]) => a + s.count, 0);
        const grandTotal = mergedEntries.reduce((a, [, s]) => a + s.totalPrice, 0);
        const firstLineTitle = originalExcel?.split('\t')[0] || '';
        const lines = renderSummaryExcelLines(mergedEntries, firstLineTitle, totalCount);
        if (lines.length > 0) lines[lines.length - 1] += `\t${grandTotal.toLocaleString()}`;
        return lines.join('\n');
    };

    const [copiedCombinedId, setCopiedCombinedId] = useState<string | null>(null);
    const handleCopyCombined = async () => {
        let finalText = combinedDepositText;
        if (allSessionAdjustments.length > 0) {
            const adjText = allSessionAdjustments.map(a => `${a.label}\t${a.amount.toLocaleString()}원`).join('\n');
            const orderTotal = Object.values(combinedSummary as Record<string, { count: number; totalPrice: number }>).reduce((a, b) => a + b.totalPrice, 0);
            const adjTotal = allSessionAdjustments.reduce((a, b) => a + b.amount, 0);
            finalText = finalText
                .replace('총 합계', `[추가/차감 내역]\n${adjText}\n\n총 합계`)
                .replace(/(총 합계\s+)([\d,]+)(원)/, (_match, p1, _p2, p3) => `${p1}${(orderTotal + adjTotal).toLocaleString()}${p3}`);
        }
        const textToCopy = injectDeposit(finalText);
        const ok = await copyToClipboard(textToCopy);
        if (ok) {
            setCopiedCombinedId(sessionId);
            setTimeout(() => setCopiedCombinedId(null), 2000);
        } else {
            alert(`클립보드 복사에 실패했습니다. 아래 내용을 직접 복사해주세요:\n\n${textToCopy}`);
        }
    };

    const lastProcessedMasterRef = useRef<File | null>(null);
    const lastProcessedBatchRef = useRef<File | null>(null);
    const lastFakeOrdersRef = useRef<string>('');
    const lastManualOrdersRef = useRef<string>('');
    const lastGoodMergeRef = useRef<{ rows: any[][], uploadRows: any[][], header: any[] } | null>(null);
    // localResult가 null인 게 "아직 처리 전"인지 "처리했더니 매칭 0건"인지 구분하기 위한 플래그.
    // 이게 없으면 K열 교체 등으로 실제 재처리 결과가 0건이 되어도 그 순간 syncedData(Firestore
    // 구식 캐시)로 폴백해버려서, 교체 이전의 stale 발주/정산 데이터가 다시 화면에 살아난다.
    const hasCompletedLocalProcessingRef = useRef(false);

    // 리셋 직후 Firestore 구독 업데이트 전까지 syncedData 억제
    const suppressSyncRef = useRef(false);
    if (suppressSyncRef.current && !sessionResults?.[sessionId]) {
        suppressSyncRef.current = false;
    }

    // Synced data (디바이스 2 - 로컬 처리 없을 때만, 그리고 이 기기에서 로컬 처리를 완료한 적이 없을 때만)
    const syncedData = (!localResult && !hasCompletedLocalProcessingRef.current && !isLocalProcessing && !suppressSyncRef.current) ? sessionResults?.[sessionId] : undefined;

    // 가구매 주문번호가 발주서에 포함된 경우 경고
    const fakeOrderWarnings = (() => {
        const fakeNums = new Set<string>();
        fakeOrderNumbers.split('\n').forEach(line => {
            const trimmed = line.trim();
            if (!trimmed) return;
            const matches = trimmed.match(/[A-Za-z0-9-]{5,}/g);
            if (matches) matches.forEach(m => fakeNums.add(m.trim()));
        });
        if (fakeNums.size === 0) return [];
        const included = localResult?.includedOrderNumbers
            || syncedData?.includedOrderNumbers
            || [];
        return included.filter(n => fakeNums.has(n));
    })();

    const hasWarning = (() => {
        if (fakeOrderWarnings.length > 0) return true;
        if (unmatchedList.length > 0) return true;
        if (sizeMismatchItems.length > 0) return true;
        if (missingItems.length > 0) return true;
        if (masterExpectedCount > 0) {
            const processedCount = (localResult as any)?.originalOrderCount
                || Object.values(localResult?.summary || {}).reduce((a: number, b: any) => a + b.count, 0) as number
                || (syncedData?.orderCount ?? 0);
            const exQty = [...excludedList, ...sentExcludedList].reduce((s: number, e: any) => s + (e.qty || 1), 0);
            const unQty = unmatchedList.reduce((s: number, u: any) => s + (u.qty || 1), 0);
            if (masterExpectedCount > processedCount + exQty + unQty) return true;
        }
        return false;
    })();

    const onWarningUpdateRef = useRef(onWarningUpdate);
    onWarningUpdateRef.current = onWarningUpdate;
    useEffect(() => {
        onWarningUpdateRef.current?.(sessionId, hasWarning);
    }, [sessionId, hasWarning]);

    // 누적 표시 시 이전 세션 포함 전체 조정 내역 (반품/차감이 1차에 있어도 2차+ 정산요약에 반영)
    const isCumulativeView = cumulativeDepositText !== null;
    const allSessionAdjustments: typeof sessionAdjustments = isCumulativeView && previousSessionIds.length > 0
        ? [...previousSessionIds.flatMap(id => workspace?.sessionAdjustments?.[id] || []), ...sessionAdjustments]
        : sessionAdjustments;

    // 이 차수 하나의 정산 기준 summary: 손으로 고친 값 > 지금 단가로 다시 센 처리 결과
    const storedSummary = (localResult?.summary || syncedData?.itemSummary || null) as Record<string, { count: number; totalPrice: number }> | null;
    const repricedSummary = storedSummary ? repriceSummary(storedSummary) : null;
    const isRepriced = !!storedSummary && repricedSummary !== storedSummary;
    const effectiveSessionSummary: Record<string, { count: number; totalPrice: number }> = summaryOverride || repricedSummary || {};

    // ===== 예수금(예치금) 남은 잔액 =====
    // 마지막 차수 카드에서만 표시 (그날 그 업체 정산 총합계 = 이 카드의 총 합계와 일치).
    // 이미 오늘 "기록"했으면 원장에 확정된 잔액을, 아니면 (직전 잔액 − 현재 총 합계)를 미리보기로 보여준다.
    const depositRemaining: number | null = (() => {
        if (!depositInfo?.hasLedger || !isLastSession) return null;
        if (depositInfo.recordedToday) return depositInfo.recordedBalance;
        const base = isCumulativeView
            ? Object.values(combinedSummary as Record<string, { count: number; totalPrice: number }>).reduce((a, b) => a + b.totalPrice, 0)
            : Object.values(effectiveSessionSummary).reduce((a, b) => a + b.totalPrice, 0);
        const adj = allSessionAdjustments.reduce((a, b) => a + b.amount, 0);
        return depositInfo.balanceBeforeToday - (base + adj);
    })();
    const injectDeposit = (text: string): string => {
        if (depositRemaining === null || !text) return text;
        const line = `남은 예치금\t\t${depositRemaining.toLocaleString()}원`;
        if (/총 합계\s+[\d,-]+\s*원/.test(text)) return text.replace(/(총 합계\s+[\d,-]+\s*원)/, `$1\n${line}`);
        return `${text}\n${line}`;
    };

    // override 적용된 최종 정산 텍스트 (카톡용/엑셀용)
    const effectiveDisplayText = (() => {
        if (cumulativeDepositText !== null) return cumulativeDepositText;
        if (summaryOverride) {
            const origText = localResult?.depositSummary || syncedData?.depositSummary;
            return buildDepositTextFromSummary(summaryOverride, origText);
        }
        const base = localResult?.depositSummary || syncedData?.depositSummary || '';
        if (isRepriced) return buildDepositTextFromSummary(repricedSummary!, base);
        // 발주서 없이 추가/차감 내역만 있는 세션도 정산 요약을 표시할 수 있어야 하므로,
        // "총 합계" 앵커가 있는 빈 템플릿을 만들어 아래 조정 내역 합산 로직이 동작하게 한다.
        if (!base && sessionAdjustments.length > 0) return buildDepositTextFromSummary({}, null);
        return base;
    })();
    const effectiveDisplayExcelText = (() => {
        if (cumulativeDepositExcelText !== null) return cumulativeDepositExcelText;
        if (summaryOverride) {
            const origExcel = localResult?.depositSummaryExcel || syncedData?.depositSummaryExcel;
            return buildDepositExcelFromSummary(summaryOverride, origExcel);
        }
        const baseExcel = localResult?.depositSummaryExcel || syncedData?.depositSummaryExcel || '';
        if (isRepriced) return buildDepositExcelFromSummary(repricedSummary!, baseExcel);
        return baseExcel;
    })();

    const onEffectiveTextChangeRef = useRef(onEffectiveTextChange);
    onEffectiveTextChangeRef.current = onEffectiveTextChange;
    useEffect(() => {
        if (!effectiveDisplayText) {
            // 이 세션이 마지막 차수인데 표시할 정산 데이터가 없다면(다른 차수가 다른 업체로
            // 옮겨지고 이 업체엔 아무것도 안 남은 경우 등) 캐시를 비워야 한다. 그냥 return하면
            // 예전 차수가 남겨둔 stale 텍스트가 통합주문서업로드 팝업에 계속 남는다.
            onEffectiveTextChangeRef.current?.('', '');
            return;
        }
        const baseTotal = isCumulativeView
            ? Object.values(combinedSummary as Record<string, { count: number; totalPrice: number }>).reduce((a, b) => a + b.totalPrice, 0)
            : Object.values(effectiveSessionSummary).reduce((a, b) => a + b.totalPrice, 0);
        const adjTotal = allSessionAdjustments.reduce((a, b) => a + b.amount, 0);
        let kakaoText = effectiveDisplayText;
        if (allSessionAdjustments.length > 0) {
            const adjRows = allSessionAdjustments.map(a => `${a.label}\t${a.amount.toLocaleString()}원`).join('\n');
            kakaoText = effectiveDisplayText
                .replace('총 합계', `[추가/차감 내역]\n${adjRows}\n\n총 합계`)
                .replace(/(총 합계\s+)([\d,]+)(원)/, (_m, p1, _p2, p3) => `${p1}${(baseTotal + adjTotal).toLocaleString()}${p3}`);
        }
        onEffectiveTextChangeRef.current?.(injectDeposit(kakaoText), injectDeposit(effectiveDisplayExcelText));
    // isLastSession을 deps에 넣어야 한다: 다른 차수가 삭제/이동되어 이 세션이 "마지막 차수"로
    // 바뀌어도 effectiveDisplayText 문자열 자체는 그대로일 수 있어(=deps 미변경) effect가
    // 재실행되지 않고, 통합주문서업로드 캐시(companyLastSettlementRef)가 사라진 옛 차수의
    // 정산요약을 계속 들고 있는 버그가 있었다.
    }, [effectiveDisplayText, effectiveDisplayExcelText, allSessionAdjustments, isLastSession, depositRemaining]);

    // 이 업체의 총 마진 — '원본 품목 검증' 패널의 '총 마진'과 동일 공식.
    // 통합주문서업로드에서 전체 마진을 합산 표기하기 위해 마지막 차수에서 위로 보고한다.
    const companyMarginTotal = (() => {
        const summary = isCumulativeView
            ? combinedSummary
            : (summaryOverride || localResult?.summary || syncedData?.itemSummary || {});
        let sum = 0;
        for (const key of Object.keys(summary).filter(k => !isParcelEntryName(k))) {
            const expectedCount = (summary as Record<string, { count: number }>)[key]?.count || 0;
            const productConfig = pricingConfig[companyName]?.products?.[key];
            const unitMargin = (productConfig as any)?.margin || 0;
            const manualCount = localResult?.manualOrderCounts?.[key] || 0;
            sum += unitMargin * (expectedCount - manualCount);
        }
        return sum;
    })();
    const onMarginChangeRef = useRef(onMarginChange);
    onMarginChangeRef.current = onMarginChange;
    useEffect(() => {
        if (!isLastSession) return;
        onMarginChangeRef.current?.(companyMarginTotal);
    }, [companyMarginTotal, isLastSession]);

    const { status: mergeStatus, error: mergeError, processFiles, reset: resetMerge, results: mergeResults } = useInvoiceMerger();
    // 발주서엔 있는데 송장 변환(업로드 파일)에서 빠진 주문 — 업체 송장이 왔는데도 빠지면 주문서가 옛것일 수 있음
    const missingFromInvoice = React.useMemo(() => {
        if (!mergeResults || !localResult) return [] as { num: string; name: string }[];
        const nums = localResult.rowBundleNumbers?.length ? localResult.rowBundleNumbers : (localResult.rowOrderNumbers || []);
        const names = localResult.rowRecipientNames || [];
        const clean = (v: any) => String(v ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
        const done = new Set<string>();
        [...(mergeResults.rows || []), ...(mergeResults.uploadRows || [])].forEach(r => (r || []).forEach((c: any) => { const k = clean(c); if (k.length >= 8) done.add(k); }));
        // 주문서에는 있는데 업체가 아직 송장을 안 준 건(송장 미매칭)은 따로 나오니 빼고, 주문서에서 아예 빠진 것만
        (mergeResults.companyStats?.[companyName]?.failures || []).forEach(f => done.add(clean(f.orderNum)));
        const out: { num: string; name: string }[] = [];
        const seen = new Set<string>();
        nums.forEach((n, i) => {
            const k = clean(n);
            if (k.length < 8 || seen.has(k) || done.has(k)) return;
            seen.add(k);
            out.push({ num: String(n), name: String(names[i] || '') });
        });
        return out;
    }, [mergeResults, localResult, companyName]);

    const { processSingleCompanyFile } = useConsolidatedOrderConverter(pricingConfig, businessId);

    // Firestore 동기화 - 값 비교로 에코 방지
    const lastFirestoreWorkflowRef = useRef('');
    const lastFirestoreAdjRef = useRef('');
    const lastFirestoreOverrideRef = useRef('');
    // 이 세션에서 로컬로 추가/차감을 한 번이라도 편집했으면, 그 이후로는 workspace(외부) 스냅샷이
    // 우리 로컬 편집보다 먼저 도착한 오래된 값으로 되돌려쓰지 않도록 외부 동기화를 멈춘다.
    // (수동 추가, CS 재배송 발주 추가 등 로컬 저장 경로가 항상 최신 소스이므로 외부 로드는 더 이상 필요 없음)
    const hasLocalAdjEditRef = useRef(false);

    useEffect(() => {
        if (!workspace) return;
        if (workspace.sessionWorkflows?.[sessionId]) {
            const wsStr = JSON.stringify(workspace.sessionWorkflows[sessionId]);
            if (wsStr !== lastFirestoreWorkflowRef.current) {
                setWorkflow(workspace.sessionWorkflows[sessionId]);
                lastFirestoreWorkflowRef.current = wsStr;
            }
        }
        if (!hasLocalAdjEditRef.current && workspace.sessionAdjustments?.[sessionId]) {
            const wsStr = JSON.stringify(workspace.sessionAdjustments[sessionId]);
            if (wsStr !== lastFirestoreAdjRef.current) {
                setSessionAdjustments(workspace.sessionAdjustments[sessionId]);
                lastFirestoreAdjRef.current = wsStr;
            }
        }
        if (workspace.summaryOverrides?.[sessionId]) {
            const overrideStr = JSON.stringify(workspace.summaryOverrides[sessionId]);
            if (overrideStr !== lastFirestoreOverrideRef.current) {
                setSummaryOverride(workspace.summaryOverrides[sessionId]);
                lastFirestoreOverrideRef.current = overrideStr;
            }
        }
    }, [workspace, sessionId]);

    // pricingConfig에서 메모 초기화 (한 번만, isFirstSession만)
    const memoInitializedRef = useRef(false);
    useEffect(() => {
        if (!isFirstSession || memoInitializedRef.current) return;
        memoInitializedRef.current = true;
        const saved = pricingConfig[companyName]?.memo;
        if (saved !== undefined) {
            setSessionMemo(saved);
        }
    }, [pricingConfig, companyName, isFirstSession]);

    // 통합CS접수에서 확정/되돌리기/삭제로 이 세션의 추가/차감(cs-adj-*, cs-reship-*)이 바뀌었을 때.
    // 위 workspace 동기화는 hasLocalAdjEditRef가 서면 더 이상 외부 값을 반영하지 않기 때문에,
    // 그대로 두면 (1) 화면에 안 나타나고 (2) 이 행의 다음 로컬 편집이 오래된 배열로 그 쓰기를 덮어쓴다.
    // CS 쪽에서 쓴 결과 배열을 이벤트로 직접 받아, 추가 읽기 없이 이 세션 값만 강제로 맞춘다.
    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent).detail || {};
            if (detail.sessionId !== sessionId) return;
            if ((detail.businessId || undefined) !== (businessId || undefined)) return;
            const next = Array.isArray(detail.adjustments) ? detail.adjustments : null;
            if (!next) return;
            const nextStr = JSON.stringify(next);
            if (nextStr === lastFirestoreAdjRef.current) return;
            lastFirestoreAdjRef.current = nextStr; // 저장 effect가 그대로 되쓰지 않도록 먼저 갱신
            setSessionAdjustments(next);
        };
        window.addEventListener(WORKSPACE_ADJUSTMENT_EVENT, handler);
        return () => window.removeEventListener(WORKSPACE_ADJUSTMENT_EVENT, handler);
    }, [sessionId, businessId]);

    // workflow 변경 → Firestore에 저장
    const isInitialWorkflowLoad = useRef(true);
    useEffect(() => {
        if (isInitialWorkflowLoad.current) { isInitialWorkflowLoad.current = false; return; }
        const currentStr = JSON.stringify(workflow);
        if (currentStr === lastFirestoreWorkflowRef.current) return;
        lastFirestoreWorkflowRef.current = currentStr;
        updateSessionField(`sessionWorkflows.${sessionId}`, workflow);
    }, [workflow, sessionId, updateSessionField]);

    // sessionAdjustments 변경 → Firestore에 저장
    const isInitialAdjLoad = useRef(true);
    useEffect(() => {
        if (isInitialAdjLoad.current) { isInitialAdjLoad.current = false; return; }
        const currentStr = JSON.stringify(sessionAdjustments);
        if (currentStr === lastFirestoreAdjRef.current) return;
        // 이 지점에 도달했다는 건 workspace 로드 에코가 아니라 진짜 로컬 편집이라는 뜻
        hasLocalAdjEditRef.current = true;
        lastFirestoreAdjRef.current = currentStr;
        updateSessionField(`sessionAdjustments.${sessionId}`, sessionAdjustments);
    }, [sessionAdjustments, sessionId, updateSessionField]);

    // sessionMemo 변경 → pricingConfig에 디바운스 저장 (영구 유지, 삭제 전까지 유지)
    const memoDebounceRef = useRef<ReturnType<typeof setTimeout>>();
    useEffect(() => {
        if (!isFirstSession || !memoInitializedRef.current) return;
        if (memoDebounceRef.current) clearTimeout(memoDebounceRef.current);
        memoDebounceRef.current = setTimeout(() => {
            const cfg = pricingConfigRef.current;
            if (!cfg[companyName]) return;
            const saved = cfg[companyName].memo || '';
            if (sessionMemo.trim() === saved.trim()) return;
            const newConfig = JSON.parse(JSON.stringify(cfg));
            if (sessionMemo.trim()) {
                newConfig[companyName].memo = sessionMemo;
            } else {
                delete newConfig[companyName].memo;
            }
            onConfigChange(newConfig);
        }, 1000);
        return () => { if (memoDebounceRef.current) clearTimeout(memoDebounceRef.current); };
    }, [sessionMemo, companyName, isFirstSession]);

    // summaryOverride 변경 → Firestore에 저장
    const isInitialOverrideLoad = useRef(true);
    useEffect(() => {
        if (isInitialOverrideLoad.current) { isInitialOverrideLoad.current = false; return; }
        const currentStr = summaryOverride ? JSON.stringify(summaryOverride) : '';
        if (currentStr === lastFirestoreOverrideRef.current) return;
        lastFirestoreOverrideRef.current = currentStr;
        if (summaryOverride) {
            updateSessionField(`summaryOverrides.${sessionId}`, summaryOverride);
        } else {
            updateSessionField(`summaryOverrides.${sessionId}`, deleteField());
        }
    }, [summaryOverride, sessionId, updateSessionField]);

    useEffect(() => {
        const manualOrdersStr = JSON.stringify(manualOrders);
        // 원본 주문서에 이 업체 주문이 없어도 수동발주가 등록돼 있으면 발주서를 생성한다
        const hasFileChanged = isFirstSession && masterFile && (isDetected || manualOrders.length > 0) && masterFile !== lastProcessedMasterRef.current;
        const hasBatchFileChanged = batchFile && batchFile !== lastProcessedBatchRef.current;
        const hasFakeOrdersChanged = fakeOrderNumbers !== lastFakeOrdersRef.current;
        const hasManualOrdersChanged = isFirstSession && manualOrdersStr !== lastManualOrdersRef.current;
        // 마스터 파일이 바뀌었는데 이 업체가 더 이상 감지되지 않으면 이전 세션 자동 초기화
        const hasFileChangedButEvicted = isFirstSession && masterFile && !isDetected
            && lastProcessedMasterRef.current !== null && masterFile !== lastProcessedMasterRef.current;
        if (companyName === '초록') {
            console.log(`[DEBUG-초록] effect: isFirstSession=${isFirstSession} masterFile=${!!masterFile} isDetected=${isDetected} sameFile=${masterFile === lastProcessedMasterRef.current} hasFileChanged=${hasFileChanged} isProcessing=${isProcessingRef.current} pendingReprocess=${!!pendingReprocessFileRef.current}`);
        }

        if (hasBatchFileChanged && batchFile) {
            // N차 일괄 업로드: 가구매 제외 포함하여 처리
            lastProcessedBatchRef.current = batchFile;
            lastFakeOrdersRef.current = fakeOrderNumbers;
            handleLocalFileChange(batchFile);
        } else if (hasFileChanged) {
            if (masterFile) {
                lastFakeOrdersRef.current = fakeOrderNumbers;
                lastManualOrdersRef.current = manualOrdersStr;

                if (!isProcessingRef.current) {
                    // ref는 실제 처리가 시작될 때만 업데이트 (처리 중 파일 교체 시 재트리거 허용)
                    lastProcessedMasterRef.current = masterFile;
                    // 수동발주가 있고 아직 선택 안 했으면 모달로 선택 후 처리, 아니면 바로 처리
                    if (isFirstSession && manualOrders.length > 0 && confirmedManualOrderIdsRef.current === null) {
                        pendingFileRef.current = masterFile;
                        setModalSelectedIds(new Set(manualOrders.map(o => o.id)));
                        setShowManualOrderModal(true);
                    } else {
                        handleLocalFileChange(masterFile, pickManualOrders(manualOrders));
                    }
                } else {
                    // 처리 중 파일 교체 → 완료 후 handleLocalFileChange에서 직접 재실행
                    pendingReprocessFileRef.current = masterFile;
                }
            }
        } else if (hasFakeOrdersChanged && (lastProcessedMasterRef.current || lastProcessedBatchRef.current)) {
            // 가구매 변경: 이미 파일 처리가 된 이후에만 재처리 (1차/N차 모두)
            lastFakeOrdersRef.current = fakeOrderNumbers;
            lastManualOrdersRef.current = manualOrdersStr;
            const fileToReprocess = lastProcessedMasterRef.current || lastProcessedBatchRef.current;
            handleLocalFileChange(fileToReprocess);
        } else if (hasManualOrdersChanged) {
            // 수동주문 변경: 이미 팝업으로 확인했거나, 발주서를 만든 뒤 새로 들어온 건이 있으면 재처리
            const prevManualStr = lastManualOrdersRef.current;
            lastFakeOrdersRef.current = fakeOrderNumbers;
            lastManualOrdersRef.current = manualOrdersStr;
            // 단골 대신 보내기로 넘어온 주문은 확인 없이도 반영 (원래 주문 대신 나가는 것이라 빠지면 안 됨)
            const hasRedirected = manualOrders.some(o => o.redirectKey) || lastManualOrdersRef.current.includes('"redirectKey"');
            // 발주서를 이미 만든 뒤 새로 들어온 수동발주(통합 창·다른 PC)는 팝업 없이 바로 넣는다.
            // 만들 때 수동발주가 없어 팝업을 안 거쳤으면(확인 목록 null) 예전엔 새 건이 무시됐다.
            const madeAlready = !!(lastProcessedMasterRef.current || manualOnlyProcessedRef.current);
            let addedNew = false;
            if (madeAlready) {
                let prevIds = new Set<string>();
                try { prevIds = new Set((JSON.parse(prevManualStr || '[]') as ManualOrder[]).map(o => o.id)); } catch { /* 처음 */ }
                const fresh = manualOrders.filter(o => !prevIds.has(o.id));
                if (fresh.length > 0) {
                    const ids = new Set(confirmedManualOrderIdsRef.current || []);
                    fresh.forEach(o => ids.add(o.id));
                    confirmedManualOrderIdsRef.current = ids;
                    addedNew = true;
                }
            }
            if ((confirmedManualOrderIdsRef.current !== null || hasRedirected || addedNew) && madeAlready) {
                handleLocalFileChange(lastProcessedMasterRef.current);
            }
        } else if (hasFileChangedButEvicted) {
            // K열 교체 등으로 이 업체가 마스터에서 제거됨 → 이전 세션 자동 초기화
            lastProcessedMasterRef.current = masterFile;
            resetSyncedData();
        } else {
            // Firestore 초기 로드 등 - ref만 업데이트 (재처리 안함)
            lastFakeOrdersRef.current = fakeOrderNumbers;
            lastManualOrdersRef.current = manualOrdersStr;
        }
    }, [masterFile, batchFile, isDetected, isFirstSession, isLastSession, fakeOrderNumbers, manualOrders, isLocalProcessing]);

    useEffect(() => {
        if (!localResult) {
            // 발주서(주문 데이터)가 없어도 수동으로 입력한 추가/차감 내역은 입금목록에 반영되어야 한다.
            const adjTotalOnly = sessionAdjustments.reduce((a, b) => a + b.amount, 0);
            // 모든 주문이 가구매(제외)인 경우: localResult는 null이지만 excludedList는 있음
            if (excludedList.length > 0) {
                onResultUpdate(sessionId, adjTotalOnly, excludedList.length, excludedList);
                // 가구매 명단 추가로 이 차수가 전부 제외된 경우: 부모의 발주 행도 비워야
                // 통합주문서 합산/차수 다운로드에 예전 행이 남지 않는다.
                if (hasCompletedLocalProcessingRef.current) onDataUpdate(sessionId, [], [], [], '', undefined, undefined, undefined);
            } else if (hasCompletedLocalProcessingRef.current) {
                // 이 기기에서 재처리를 완료했는데 매칭 0건 → 부모(allOrderRows 등)에도 반드시
                // 반영해야 한다. 안 그러면 K열 교체로 실제로는 0건이 됐는데도 부모가 들고 있던
                // 예전 발주 데이터(불 켜짐/건수)가 그대로 남는다.
                onResultUpdate(sessionId, adjTotalOnly, 0, []);
                onDataUpdate(sessionId, [], [], [], '', undefined, undefined, undefined);
            } else if (adjTotalOnly !== 0) {
                onResultUpdate(sessionId, adjTotalOnly, 0, []);
            }
            return;
        }
        const repriced = repriceSummary(localResult.summary);
        const effectiveSummary = summaryOverride || repriced;
        const orderTotal = Object.values(effectiveSummary).reduce((a: number, b: any) => a + (b.totalPrice || 0), 0);
        const adjTotal = sessionAdjustments.reduce((a, b) => a + b.amount, 0);
        onResultUpdate(sessionId, orderTotal + adjTotal, excludedList.length, excludedList);
        const effectiveExcel = (summaryOverride || repriced !== localResult.summary) ? buildDepositExcelFromSummary(effectiveSummary, localResult.depositSummaryExcel) : localResult.depositSummaryExcel || '';
        // 정산내역 텍스트를 역파싱해 itemSummary 도출 (공통 업로드 경로의 매칭 오류 방지)
        const parsedFromExcel = parseSummaryFromExcelText(effectiveExcel);
        const itemSummaryForUpdate = Object.keys(parsedFromExcel).length > 0 ? parsedFromExcel : effectiveSummary;
        const baseFailures = mergeResults?.companyStats?.[companyName]?.failures;
        const extraFailures = missingFromInvoice.filter(m => !baseFailures?.some(f => f.orderNum.replace(/\D/g, '') === m.num.replace(/\D/g, ''))).map(m => ({ orderNum: m.num, recipient: m.name || '알수없음', reason: '발주서엔 있는데 송장 변환 주문서에 없음' }));
        const failuresForUpdate = mergeResults ? [...(baseFailures || []), ...extraFailures] : undefined;
        onDataUpdate(sessionId, localResult.rows || [], mergeResults?.rows || [], mergeResults?.uploadRows || [], effectiveExcel, mergeResults?.header, localResult.registeredProductNames, itemSummaryForUpdate, localResult.orderItems, localResult.preConsolidationByGroup, localResult.rowOrderNumbers, localResult.rowBundleNumbers, localResult.rowRecipientNames, localResult.rowPricing, failuresForUpdate, localResult.sampleOrderCounts || {}, mergeResults?.companyStats?.[companyName]?.manual);
    }, [localResult, mergeResults, excludedList, sessionId, onResultUpdate, onDataUpdate, sessionAdjustments, summaryOverride, pricingConfig, missingFromInvoice]);

    // Firestore에 처리 결과 저장 (크로스 디바이스 동기화)
    const saveResultDebounceRef = useRef<ReturnType<typeof setTimeout>>();
    const lastSavedResultRef = useRef('');
    useEffect(() => {
        if (!localResult) return;
        if (saveResultDebounceRef.current) clearTimeout(saveResultDebounceRef.current);
        saveResultDebounceRef.current = setTimeout(() => {
            const repriced = repriceSummary(localResult.summary);
            const effectiveSummary = summaryOverride || repriced;
            const rebuild = !!summaryOverride || repriced !== localResult.summary;
            const orderTotal = Object.values(effectiveSummary).reduce((a: number, b: any) => a + (b.totalPrice || 0), 0);
            const adjTotal = sessionAdjustments.reduce((a, b) => a + b.amount, 0);
            const effectiveDepositText = rebuild ? buildDepositTextFromSummary(effectiveSummary, localResult.depositSummary) : localResult.depositSummary || '';
            const effectiveDepositExcel = rebuild ? buildDepositExcelFromSummary(effectiveSummary, localResult.depositSummaryExcel) : localResult.depositSummaryExcel || '';
            // mergeResults가 null이면(리셋/처리중) 마지막으로 저장된 병합 데이터 사용
            if (mergeResults) lastGoodMergeRef.current = { rows: mergeResults.rows || [], uploadRows: mergeResults.uploadRows || [], header: mergeResults.header || [] };
            const effectiveMerge = mergeResults ? lastGoodMergeRef.current! : (lastGoodMergeRef.current || { rows: [], uploadRows: [], header: [] });
            const resultData: SessionResultData = {
                orderRows: JSON.stringify(localResult.rows || []) as any,
                invoiceRows: JSON.stringify(effectiveMerge.rows) as any,
                uploadInvoiceRows: JSON.stringify(effectiveMerge.uploadRows) as any,
                header: effectiveMerge.header,
                summaryExcel: effectiveDepositExcel,
                depositSummary: effectiveDepositText,
                depositSummaryExcel: effectiveDepositExcel,
                totalPrice: orderTotal + adjTotal,
                excludedCount: excludedList.length,
                excludedDetails: excludedList,
                orderCount: (Object.values(effectiveSummary) as any[]).reduce((a: number, b: any) => a + (b.count || 0), 0),
                itemSummary: (() => { const p = parseSummaryFromExcelText(effectiveDepositExcel); return Object.keys(p).length > 0 ? p : effectiveSummary; })() as any,
                registeredProductNames: localResult.registeredProductNames || {},
                orderItems: localResult.orderItems || [],
                includedOrderNumbers: localResult.includedOrderNumbers || [],
                rowOrderNumbers: localResult.rowOrderNumbers || [],
                rowBundleNumbers: localResult.rowBundleNumbers || [],
                rowRecipientNames: localResult.rowRecipientNames || [],
                rowPricing: localResult.rowPricing || [],
                sampleOrderCounts: localResult.sampleOrderCounts || {},
                unmatchedOrders: unmatchedList.length > 0 ? unmatchedList : [],
                reshipEntries: JSON.stringify(localResult.reshipEntries || {}),
            };
            const resultStr = JSON.stringify(resultData);
            if (resultStr === lastSavedResultRef.current) return;
            lastSavedResultRef.current = resultStr;
            onSaveSessionResult(sessionId, resultData);
            updateField('sessionSummary', { ...(workspace?.sessionSummary || {}), [sessionId]: { orderCount: resultData.orderCount } });
        }, 500);
        return () => { if (saveResultDebounceRef.current) clearTimeout(saveResultDebounceRef.current); };
    }, [localResult, mergeResults, excludedList, unmatchedList, sessionAdjustments, summaryOverride, sessionId, pricingConfig]);

    // Synced data → parent 콜백 (디바이스 2: Firestore에서 로드)
    const lastSyncedCallbackRef = useRef('');
    // localResult 처리 후 이 ref에 itemSummary를 보관 → 리셋 후 Firestore가 덮어쓰지 않도록
    const localResultItemSummaryRef = useRef<Record<string, { count: number; totalPrice: number }> | null>(null);
    useEffect(() => {
        if (localResult) {
            // localResult 처리 완료 시 itemSummary 보관 (리셋 후 Firestore 덮어쓰기 방지용)
            const effectiveSummary = summaryOverride || localResult.summary;
            if (effectiveSummary && Object.keys(effectiveSummary).length > 0) {
                localResultItemSummaryRef.current = effectiveSummary;
            }
            return;
        }
        if (!syncedData) return;
        const key = `${syncedData.totalPrice}-${syncedData.orderCount}-${syncedData.excludedCount}-${syncedData.summaryExcel?.slice(0, 80) || ''}`;
        if (key === lastSyncedCallbackRef.current) return;
        lastSyncedCallbackRef.current = key;
        onResultUpdate(sessionId, syncedData.totalPrice, syncedData.excludedCount, syncedData.excludedDetails);
        const parseRows = (v: any) => typeof v === 'string' ? JSON.parse(v) : (v || []);
        const syncedUploadRows = parseRows(syncedData.uploadInvoiceRows);
        const syncedInvoiceRows = parseRows(syncedData.invoiceRows);
        const syncedHeader = syncedData.header?.length > 0 ? syncedData.header : [];
        // Firestore에서 유효한 병합 데이터가 있으면 ref 복원 (page-refresh 후 재저장 시 덮어쓰기 방지)
        if (syncedUploadRows.length > 0 || syncedInvoiceRows.length > 0) {
            lastGoodMergeRef.current = { rows: syncedInvoiceRows, uploadRows: syncedUploadRows, header: syncedHeader };
        }
        // localResult 처리 결과 → 없으면 depositSummaryExcel 파싱 → 그것도 없으면 Firestore itemSummary
        // (Firestore itemSummary는 품목 추가 전 저장된 스테일 데이터일 수 있음)
        const effectiveItemSummary = (() => {
            if (localResultItemSummaryRef.current) return localResultItemSummaryRef.current;
            const parsed = parseSummaryFromExcelText(syncedData.depositSummaryExcel || syncedData.summaryExcel || '');
            if (Object.keys(parsed).length > 0) return parsed;
            return syncedData.itemSummary;
        })();
        onDataUpdate(sessionId, parseRows(syncedData.orderRows), syncedInvoiceRows, syncedUploadRows, syncedData.summaryExcel, syncedHeader.length > 0 ? syncedHeader : undefined, syncedData.registeredProductNames, effectiveItemSummary, syncedData.orderItems, syncedData.preConsolidationByGroup, syncedData.rowOrderNumbers, syncedData.rowBundleNumbers, syncedData.rowRecipientNames, syncedData.rowPricing, undefined, syncedData.sampleOrderCounts || {});
        if (syncedData.unmatchedOrders) setUnmatchedList(syncedData.unmatchedOrders);
    }, [workspace, localResult, sessionId]);

    // 새로고침 뒤(이 화면에서 발주서를 만든 적 없음 → localResult 없음)에 변환된 송장 결과를 업체 현황에 올리고 저장한다.
    // 위의 onDataUpdate·저장 effect는 localResult가 없으면 바로 끝나서, 보관 주문서로 변환해 놓고도 결과를 버렸다
    // → 메일은 '처리됨'인데 현황은 미변환, 쿠팡 자동 업로드도 안 됨(12/17 연두, 12/18 연두·서한푸드·여수참맛·아르뫼).
    const reportedMergeRef = useRef<typeof mergeResults>(null);
    useEffect(() => {
        if (!mergeResults) { reportedMergeRef.current = null; return; }
        if (localResult || !syncedData || reportedMergeRef.current === mergeResults) return;
        reportedMergeRef.current = mergeResults;
        const parse = (v: any): any[][] => typeof v === 'string' ? JSON.parse(v || '[]') : (v || []);
        const header = mergeResults.header || [];
        // 새로고침 전에 넣어 둔 다른 송장 파일의 결과는 저장본에만 있다 → 이번 변환에 없는 주문의 줄은 남긴다
        const sameHeader = JSON.stringify(syncedData.header || []) === JSON.stringify(header);
        const orderKey = (r: any[]) => String(r?.[2] ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
        const keepSaved = (fresh: any[][], saved: any[][]) => {
            if (!sameHeader) return fresh;
            const keys = new Set(fresh.map(orderKey));
            return [...fresh, ...saved.filter(r => orderKey(r) && !keys.has(orderKey(r)))];
        };
        const rows = keepSaved(mergeResults.rows || [], parse(syncedData.invoiceRows));
        const uploadRows = keepSaved(mergeResults.uploadRows || [], parse(syncedData.uploadInvoiceRows));
        const stat = mergeResults.companyStats?.[companyName];
        console.log(`[송장] ${companyName} ${roundNumber}차 변환 결과 반영: 업로드용 ${uploadRows.length}줄`);
        if (uploadRows.length === 0 && rows.length === 0) return;
        lastGoodMergeRef.current = { rows, uploadRows, header };
        onDataUpdate(sessionId, parse(syncedData.orderRows), rows, uploadRows, syncedData.summaryExcel, header, syncedData.registeredProductNames, syncedData.itemSummary, syncedData.orderItems, syncedData.preConsolidationByGroup, syncedData.rowOrderNumbers, syncedData.rowBundleNumbers, syncedData.rowRecipientNames, syncedData.rowPricing, stat?.failures, syncedData.sampleOrderCounts || {}, stat?.manual);
        onSaveSessionResult(sessionId, { ...syncedData, invoiceRows: JSON.stringify(rows) as any, uploadInvoiceRows: JSON.stringify(uploadRows) as any, header });
    }, [mergeResults, localResult, syncedData, sessionId, companyName, roundNumber, onDataUpdate, onSaveSessionResult]);

    // 송장 merge 자동 트리거 — "송장 파일이 있는데 변환 결과가 없으면 변환한다" (상태 기준).
    // 예전엔 파일이 들어온 순간 한 번만 돌아서, 그때 주문서가 없었거나(처리 중·새로고침) 변환 결과가
    // 나중에 지워지면(발주서 다시 만들기 등) 송장이 줄에 있는데도 변환이 영영 안 됐다(12/3, 12/17 연두 메일 송장).
    // 같은 파일로 실패(error)한 건 다시 돌리지 않는다 — 파일이나 주문서가 바뀌면 다시.
    const vendorFilesKeyRef = useRef(''); // 지금 변환 중이거나 변환한 송장 파일 키
    const latestVendorFilesRef = useRef(vendorFiles);
    latestVendorFilesRef.current = vendorFiles;
    useEffect(() => {
        const newKey = vendorFiles.map(f => f.name + f.size).join('|');
        if (!newKey) { vendorFilesKeyRef.current = ''; return; }
        if (mergeStatus === 'processing' || isLocalProcessing) return; // 끝나면 다시 들어옴
        const sameFiles = newKey === vendorFilesKeyRef.current;
        if (sameFiles && (mergeResults || mergeStatus === 'error')) return; // 이미 변환됨 / 이 파일로 실패
        const activeFile = localFile || batchFile || masterFile;
        if (activeFile) {
            vendorFilesKeyRef.current = newKey;
            console.log(`[송장] ${companyName} ${roundNumber}차 자동 변환${sameFiles ? ' (결과가 없어 다시)' : ''}: ${vendorFiles.map(f => f.name).join(', ')}`);
            handleRunMerge();
            return;
        }
        // 새로고침하면 화면의 주문서 파일이 사라진다 → 발주서 만들 때 보관해 둔 주문서(IndexedDB)로 변환
        vendorFilesKeyRef.current = newKey;
        const files = vendorFiles;
        loadSessionSourceFile(sessionId).then(src => {
            if (vendorFilesKeyRef.current !== newKey) return;
            if (!src) { vendorFilesKeyRef.current = ''; console.log(`[송장] ${companyName} ${roundNumber}차: 주문서가 없어 변환 대기`); return; }
            console.log(`[송장] ${companyName} ${roundNumber}차 자동 변환(보관 주문서): ${files.map(f => f.name).join(', ')}`);
            processFiles(files, src, companyName, false, pricingConfig, orderPlatformMap, platformConfigs, businessId);
        });
    }, [vendorFiles, localFile, batchFile, masterFile, mergeStatus, mergeResults, isLocalProcessing, localResult]);

    const handleCopy = async (id: string, baseText: string, type: 'kakao' | 'excel' = 'kakao') => {
        let finalText = baseText;
        if (allSessionAdjustments.length > 0) {
            if (type === 'kakao') {
                const adjText = allSessionAdjustments.map(a => `${a.label}\t${a.amount.toLocaleString()}원`).join('\n');
                const orderTotal = isCumulativeView
                    ? Object.values(combinedSummary as Record<string, { count: number; totalPrice: number }>).reduce((a, b) => a + b.totalPrice, 0)
                    : (localResult ? Object.values(localResult.summary).reduce((a: number, b: any) => a + (b.totalPrice || 0), 0)
                       : Object.values((syncedData?.itemSummary || {}) as Record<string, { count: number; totalPrice: number }>).reduce((a, b) => a + b.totalPrice, 0));
                const adjTotal = allSessionAdjustments.reduce((a, b) => a + b.amount, 0);
                finalText = baseText.replace('총 합계', `[추가/차감 내역]\n${adjText}\n\n총 합계`)
                                  .replace(/(총 합계\s+)([\d,]+)(원)/, (match, p1, p2, p3) => {
                                      return `${p1}${(orderTotal + adjTotal).toLocaleString()}${p3}`;
                                  });
            } else {
                // 엑셀용은 기본 텍스트 유지 (필요시 확장 가능)
            }
        }

        const textToCopy = injectDeposit(finalText);
        const ok = await copyToClipboard(textToCopy);
        if (ok) {
            if (type === 'kakao') { setCopiedId(id); setTimeout(() => setCopiedId(null), 2000); }
            else { setCopiedExcelId(id); setTimeout(() => setCopiedExcelId(null), 2000); }
        } else {
            alert(`클립보드 복사에 실패했습니다. 아래 내용을 직접 복사해주세요:\n\n${textToCopy}`);
        }
    };

    const isProcessingRef = useRef(false);
    const pendingReprocessFileRef = useRef<File | null>(null); // 처리 중 파일 교체 시 완료 후 재처리할 파일
    const latestMasterFileRef = useRef<File | null>(masterFile); // 항상 최신 masterFile 참조
    latestMasterFileRef.current = masterFile;
    // 수동발주 선택 모달 상태
    const [showManualOrderModal, setShowManualOrderModal] = useState(false);
    const [modalSelectedIds, setModalSelectedIds] = useState<Set<string>>(new Set());
    const pendingFileRef = useRef<File | null>(null);
    const confirmedManualOrderIdsRef = useRef<Set<string> | null>(null); // null = 아직 확인 안 함
    /** 발주서에 넣을 수동발주: 확인창에서 고른 것 + 단골 대신 보내기로 넘어온 것(항상) */
    const pickManualOrders = (list: ManualOrder[]) => list.filter(o =>
        !!o.redirectKey || (confirmedManualOrderIdsRef.current !== null && confirmedManualOrderIdsRef.current.has(o.id)));
    const manualOnlyProcessedRef = useRef(false); // 원본 주문서 없이 수동발주만으로 생성한 경우

    // 원본 주문서 없이 수동발주만으로 발주서 생성
    const handleGenerateManualOnly = () => {
        manualOnlyProcessedRef.current = true;
        pendingFileRef.current = null;
        setModalSelectedIds(new Set(manualOrders.map(o => o.id)));
        setShowManualOrderModal(true);
    };

    const handleManualOrderModalConfirm = () => {
        confirmedManualOrderIdsRef.current = new Set(modalSelectedIds);
        setShowManualOrderModal(false);
        const selectedOrders = manualOrders.filter(o => modalSelectedIds.has(o.id));
        handleLocalFileChange(pendingFileRef.current, selectedOrders);
    };

    const handleManualOrderModalCancel = () => {
        confirmedManualOrderIdsRef.current = new Set(); // 전부 제외
        setShowManualOrderModal(false);
        handleLocalFileChange(pendingFileRef.current, []);
    };

    const handleLocalFileChange = async (file: File | null, overrideManualOrders?: ManualOrder[], overrideFakeOrders?: string) => {
        if (isProcessingRef.current) return;
        isProcessingRef.current = true;
        // 처리 시작 시점에 수동주문 ref 갱신 (race condition 방지)
        lastManualOrdersRef.current = JSON.stringify(manualOrders);
        if (file && file !== masterFile) setLocalFile(file);
        setIsLocalProcessing(true);
        // overrideManualOrders가 주어지면 사용, 아니면 확인된 선택 기준으로 필터
        const ordersToInclude = overrideManualOrders !== undefined
            ? overrideManualOrders
            : pickManualOrders(manualOrders);
        try {
            const effectiveFakeOrders = overrideFakeOrders !== undefined ? overrideFakeOrders : fakeOrderNumbers;
            const sentNumbers = businessId && workDate ? sentNumbersBefore(await getSentBatches(), businessId, workDate) : undefined;
            const processResponse = await processSingleCompanyFile(file, companyName, effectiveFakeOrders, ordersToInclude, workDate, sentNumbers);
            // 이 발주서를 만든 주문서를 세션에 보관 — 나중에 송장 변환이 옛 공통 주문서로 돌아 새 주문이 빠지지 않게
            if (processResponse?.result && file) saveSessionSourceFile(sessionId, file);
            if (processResponse) {
                setLocalResult(reapplyPreviewWork(processResponse.result));
                setExcludedList(processResponse.excluded);
                setSentExcludedList(processResponse.sentExcluded || []);
                setUnmatchedList(processResponse.unmatched || []);
                if (!processResponse.result) {
                    // 실제 재매칭 결과 매칭 0건 → 구식 Firestore 세션 데이터가 남아있으면
                    // syncedData 폴백으로 되살아나지 않도록 함께 정리한다.
                    onDeleteSessionResult(sessionId);
                    const currentSummary = { ...(workspace?.sessionSummary || {}) };
                    if (currentSummary[sessionId]) {
                        delete currentSummary[sessionId];
                        updateField('sessionSummary', currentSummary);
                    }
                }
            } else {
                setLocalResult(null);
                setUnmatchedList([]);
            }
            hasCompletedLocalProcessingRef.current = true;
        } catch (error) {
            console.error(`[${companyName}] 처리 오류:`, error);
            setLocalResult(null);
        }
        setIsLocalProcessing(false);
        isProcessingRef.current = false;
        // 처리 중 파일이 교체됐으면 최신 파일로 즉시 재처리
        const pendingFile = pendingReprocessFileRef.current;
        if (pendingFile && pendingFile !== file) {
            pendingReprocessFileRef.current = null;
            lastProcessedMasterRef.current = pendingFile;
            handleLocalFileChange(pendingFile, []);
            return;
        }
        pendingReprocessFileRef.current = null;
        // 송장 파일이 있으면 merge 결과 보존 (resetMerge가 results를 null로 밀어버림 방지)
        // 처리 시작 때의 vendorFiles(옛 값)가 아니라 지금 값으로 본다 — 처리 중에 메일 송장이 들어오면
        // 옛 값(빈 목록)으로 방금 만든 변환 결과를 지웠다.
        if (latestVendorFilesRef.current.length === 0) {
            resetMerge();
        }
    };

    // 발주기록을 취소하면 뺐던 주문이 다시 들어오게 지금 파일로 다시 처리
    const reprocessRef = useRef<() => void>(() => {});
    reprocessRef.current = () => {
        const activeFile = localFile || batchFile || masterFile;
        if (activeFile) handleLocalFileChange(activeFile);
    };
    useEffect(() => {
        if (!businessId || !workDate || sentExcludedList.length === 0) return;
        return subscribeSentBatches(all => {
            const map = sentNumbersBefore(all, businessId, workDate);
            if (sentExcludedList.some(e => !map.has(e.orderNumber.split(' ')[0]))) reprocessRef.current();
        });
    }, [sentExcludedList, businessId, workDate]);

    const handleRunMerge = async () => {
        // batchFile: localFile이 아직 null일 때(첫 렌더 타이밍) masterFile 대신 batchFile 사용
        const activeFile = localFile || batchFile || masterFile;
        if (activeFile && vendorFiles.length > 0) {
            // 발주서를 만든 주문서도 같이 넣는다. 업체 줄에 넣은 주문서는 줄이 다시 그려지면 사라져
            // 옛 공통 주문서로만 변환하면 그 뒤 들어온 주문 송장이 업로드 파일에서 빠졌다.
            const sourceFile = await loadSessionSourceFile(sessionId);
            const orderFiles = sourceFile && sourceFile !== activeFile ? [activeFile, sourceFile] : activeFile;
            processFiles(vendorFiles, orderFiles, companyName, false, pricingConfig, orderPlatformMap, platformConfigs, businessId);
        }
    };

    // 발주서(로컬 처리 결과)를 초기화하면 재배송으로 추가됐던 행/차감도 함께 사라지는데,
    // 통합CS접수 쪽 "발주서생성됨" 상태는 그대로 남아 실제로는 없는 발주가 있는 것처럼 보이는
    // 불일치가 생긴다. 이 세션에 재배송(cs-reship-*)으로 반영된 차감을 지우면서, 그 원본 CS
    // 기록도 함께 대기 상태로 되돌린다.
    const revertReshipCsRecordsForReset = () => {
        const reshipIds = sessionAdjustments
            .filter(a => a.id.startsWith('cs-reship-'))
            .map(a => a.id.slice('cs-reship-'.length));
        if (reshipIds.length === 0) return;
        setSessionAdjustments(prev => prev.filter(a => !a.id.startsWith('cs-reship-')));
        (async () => {
            const { updateCsItemsById } = await import('../services/firestoreService');
            await updateCsItemsById(businessId, reshipIds, r => ({ ...r, pending: true, poAdded: false })).catch(() => {});
        })();
    };

    const resetLocalFile = () => {
        revertReshipCsRecordsForReset();
        manualOnlyProcessedRef.current = false;
        deleteSessionSourceFile(sessionId);
        setLocalFile(null);
        setLocalResult(null);
        setExcludedList([]);
        setSentExcludedList([]);
        setUnmatchedList([]);
        resetMerge();
        onResultUpdate(sessionId, 0, 0, []);
        onDataUpdate(sessionId, [], [], [], '', undefined, undefined, undefined);
        // Firestore 구독 업데이트 전까지 syncedData 억제
        suppressSyncRef.current = true;
        // Firestore 세션 결과도 함께 제거
        onDeleteSessionResult(sessionId);
        // 미리보기에서 지운 줄 기록도 비움 (새 주문서로 다시 시작)
        previewRemovedRef.current = [];
        if (workspace?.previewRemovedRows?.[sessionId]) updateSessionField(`previewRemovedRows.${sessionId}`, deleteField());
        previewEditsRef.current = [];
        if (workspace?.previewEdits?.[sessionId]) updateSessionField(`previewEdits.${sessionId}`, deleteField());
        const currentSummary = { ...(workspace?.sessionSummary || {}) };
        if (currentSummary[sessionId]) {
            delete currentSummary[sessionId];
            updateField('sessionSummary', currentSummary);
        }
    };

    const resetSyncedData = () => {
        revertReshipCsRecordsForReset();
        // 미리보기에서 지운 줄 기록도 비움 (새 주문서로 다시 시작)
        previewRemovedRef.current = [];
        if (workspace?.previewRemovedRows?.[sessionId]) updateSessionField(`previewRemovedRows.${sessionId}`, deleteField());
        previewEditsRef.current = [];
        if (workspace?.previewEdits?.[sessionId]) updateSessionField(`previewEdits.${sessionId}`, deleteField());
        suppressSyncRef.current = true;
        onDeleteSessionResult(sessionId);
        const currentSummary = { ...(workspace?.sessionSummary || {}) };
        delete currentSummary[sessionId];
        updateField('sessionSummary', currentSummary);
        // localResult/excludedList를 비우지 않으면, 부모의 allOrderRows는 비워져서 "불"은 꺼지지만
        // 이 카드 자체(발주 건수·키워드·정산요약 등)는 여전히 예전 localResult 기준으로 렌더링되어
        // 교체 이전 데이터가 화면에 그대로 남는다.
        setLocalResult(null);
        setExcludedList([]);
        setSentExcludedList([]);
        setUnmatchedList([]);
        onResultUpdate(sessionId, 0, 0, []);
        onDataUpdate(sessionId, [], [], [], '', undefined, undefined, undefined);
    };

    // CS 재배송 등 외부(통합CS 패널)에서 이 세션의 발주서에 행을 하나 추가 요청할 때 사용.
    // 매 렌더마다 최신 클로저를 ref에 담아두고, 부모에는 처음 한 번만 안정적인 래퍼를 등록한다.
    // 공급가차감 내역은 이 함수가 아니라 마지막 차수 쪽에서 registerAddAdjustment로 등록한 함수가 처리한다
    // (정산요약은 마지막 차수 카드에서 누적 집계됨) — 그래서 금액/라벨만 리턴한다.
    const appendReshipRowFn = async (mo: ManualOrder): Promise<{ amount: number; label: string; csRecordId?: string }> => {
        const companyConfig = pricingConfig[companyName] || {} as any;
        const products = companyConfig.products || {};
        let productKey = mo.productKey;
        let productConfig = productKey ? products[productKey] : undefined;
        if (!productConfig) {
            const matched = Object.entries(products).find(
                ([, p]: [string, any]) => p.orderFormName === mo.productName || p.displayName === mo.productName
            );
            productKey = matched?.[0];
            productConfig = matched?.[1] as any;
        }
        const config: ProductPricing = productConfig || ({ displayName: mo.productName, supplyPrice: 0 } as ProductPricing);
        const splitCount = config.orderSplitCount && config.orderSplitCount > 1 ? config.orderSplitCount : 1;
        const isQuantityMode = config.splitMode === 'quantity';
        const poRowQty = isQuantityMode ? mo.qty : mo.qty * splitCount;
        const perRowQty = isQuantityMode ? splitCount : 1;
        const shipping = splitCount > 1 && config.shippingCost ? config.shippingCost : 0;
        const summaryKey = productKey || mo.productName;

        const newRows: any[][] = [];
        await pushManualToOutputRows(companyName, newRows, mo, config, pricingConfig, undefined, undefined, undefined, poRowQty, perRowQty, businessId);

        const reshipTotalPrice = mo.qty * config.supplyPrice + shipping;
        // 되돌리기 때 이 행들만 정확히 걷어낼 수 있도록 csRecordId별로 남겨둔다 (없으면 기록만 생략).
        const reshipEntry = mo.csRecordId
            ? { [mo.csRecordId]: { rows: newRows, summaryKey, count: mo.qty, totalPrice: reshipTotalPrice } }
            : {};

        setLocalResult(prev => {
            if (prev) {
                const summary = { ...prev.summary };
                const existing = summary[summaryKey] || { count: 0, totalPrice: 0 };
                summary[summaryKey] = { count: existing.count + mo.qty, totalPrice: existing.totalPrice + mo.qty * config.supplyPrice + shipping };
                // depositSummary/depositSummaryExcel은 파일 업로드 시 굳어진 텍스트라, 재배송으로 늘어난
                // 총주문수·품목별 개수를 반영하려면 매번 다시 생성해야 한다 (안 그러면 정산요약 텍스트가
                // 실제 발주 건수보다 적게 보임 — 금액 합계는 추가/차감으로 상쇄되어 우연히 맞아 보였을 뿐).
                return {
                    ...prev,
                    rows: [...prev.rows, ...newRows],
                    summary,
                    depositSummary: buildDepositTextFromSummary(summary, prev.depositSummary),
                    depositSummaryExcel: buildDepositExcelFromSummary(summary, prev.depositSummaryExcel),
                    reshipEntries: { ...(prev.reshipEntries || {}), ...reshipEntry },
                };
            }
            // 아직 이 세션에 처리된 발주 파일이 없는 경우 (예: 오늘 1차수가 비어있음) — 최소한의 결과를 새로 만든다.
            const headers = getHeaderForCompany(companyName, companyConfig);
            const ws = XLSX.utils.aoa_to_sheet([headers, ...newRows]);
            ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: Math.max(headers.length - 1, 0), r: 0 } }) };
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, '발주서');
            const bizShort = getBusinessInfo(businessId || '')?.displayName || '';
            const todayStr = workDate || new Date().toLocaleDateString('en-CA');
            return {
                workbook: wb,
                fileName: `${todayStr} ${bizShort ? bizShort + ' ' : ''}[발주서_${companyName}].xlsx`,
                summary: { [summaryKey]: { count: mo.qty, totalPrice: mo.qty * config.supplyPrice + shipping } },
                depositSummary: '',
                depositSummaryExcel: '',
                dailySummaries: [],
                rows: newRows,
                registeredProductNames: {},
                orderItems: [],
                includedOrderNumbers: [],
                reshipEntries: reshipEntry,
            } as ProcessedResult;
        });
        hasCompletedLocalProcessingRef.current = true;
        // 재배송은 고객에게 다시 받는 돈 없이 공급가만 추가로 나가므로, 공급가차감 금액/라벨만 돌려준다.
        // csRecordId를 함께 돌려줘야 발주서 초기화 시 이 차감/CS 기록을 역추적해서 되돌릴 수 있다.
        return { amount: -(mo.qty * config.supplyPrice + shipping), label: `${mo.recipientName}재배송`, csRecordId: mo.csRecordId };
    };
    const appendReshipRowRef = useRef(appendReshipRowFn);
    appendReshipRowRef.current = appendReshipRowFn;
    useEffect(() => {
        registerAppendRow?.((mo: ManualOrder) => appendReshipRowRef.current(mo));
    // 마운트 시 1회만 등록 - registerAppendRow는 부모 렌더마다 새로 생성되므로 deps에 넣으면 안 됨
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /**
     * CS를 대기로 되돌릴 때, 그 CS로 덧붙였던 재배송 행/집계를 이 세션에서 정확히 걷어낸다.
     * 기록(reshipEntries)에 있는 건만 지운다 — 이름·품목 역추적으로 짐작해서 지우는 일은 없다.
     * 이 세션에 그 기록이 없으면 아무것도 건드리지 않고 false를 돌려준다.
     */
    const removeReshipRowFn = (csRecordId: string): boolean => {
        // (A) 이 기기에서 처리한 결과가 살아있는 경우 — localResult에서 제거하면 저장 effect가 반영한다
        const localEntry = localResult?.reshipEntries?.[csRecordId];
        if (localResult && localEntry) {
            const remaining = new Set(localEntry.rows);
            const rows = localResult.rows.filter(r => {
                if (!remaining.has(r)) return true;
                remaining.delete(r); // 같은 참조는 한 번만 제거
                return false;
            });
            // 참조가 안 맞으면(직렬화 후 복원 등) 값으로 한 번 더 시도
            const rowsFinal = rows.length === localResult.rows.length - localEntry.rows.length
                ? rows
                : removeRowsByValue(localResult.rows, localEntry.rows);
            if (rowsFinal === null) return false;
            const summary = { ...localResult.summary };
            const cur = summary[localEntry.summaryKey];
            if (cur) {
                const nextCount = cur.count - localEntry.count;
                const nextPrice = cur.totalPrice - localEntry.totalPrice;
                if (nextCount > 0) summary[localEntry.summaryKey] = { count: nextCount, totalPrice: nextPrice };
                else delete summary[localEntry.summaryKey];
            }
            const nextEntries = { ...(localResult.reshipEntries || {}) };
            delete nextEntries[csRecordId];
            // 줄 이름표도 남은 줄 것만 (미리보기 작업이 엉뚱한 줄을 가리키지 않게)
            let keysFinal: string[] | undefined;
            if (localResult.rowKeys && localResult.rowKeys.length === localResult.rows.length) {
                keysFinal = [];
                let j = 0;
                for (const r of rowsFinal) {
                    while (j < localResult.rows.length && localResult.rows[j] !== r) j++;
                    if (j >= localResult.rows.length) { keysFinal = undefined; break; }
                    keysFinal.push(localResult.rowKeys[j++]);
                }
            }
            setLocalResult({
                ...localResult,
                rows: rowsFinal,
                rowKeys: keysFinal,
                summary,
                depositSummary: buildDepositTextFromSummary(summary, localResult.depositSummary),
                depositSummaryExcel: buildDepositExcelFromSummary(summary, localResult.depositSummaryExcel),
                reshipEntries: nextEntries,
            });
            return true;
        }

        // (B) 새로고침 후처럼 localResult가 없고 Firestore 동기화 결과만 있는 경우.
        //     localResult를 새로 만들면 그 세션의 발주 데이터가 통째로 날아가므로(기존 append 경로의
        //     빈 결과 생성 분기) 건드리지 않고, 저장된 세션 결과만 정확히 고쳐 쓴다.
        const synced = sessionResults?.[sessionId];
        if (!synced) return false;
        let syncedEntries: Record<string, { rows: any[][]; summaryKey: string; count: number; totalPrice: number }> = {};
        try { syncedEntries = synced.reshipEntries ? JSON.parse(synced.reshipEntries) : {}; } catch { return false; }
        const entry = syncedEntries[csRecordId];
        if (!entry) return false;
        const syncedRows: any[][] = typeof synced.orderRows === 'string' ? JSON.parse(synced.orderRows as any) : (synced.orderRows || []);
        const rowsFinal = removeRowsByValue(syncedRows, entry.rows);
        if (rowsFinal === null) return false;
        const itemSummary = { ...(synced.itemSummary || {}) };
        const cur = itemSummary[entry.summaryKey];
        if (cur) {
            const nextCount = cur.count - entry.count;
            const nextPrice = cur.totalPrice - entry.totalPrice;
            if (nextCount > 0) itemSummary[entry.summaryKey] = { count: nextCount, totalPrice: nextPrice };
            else delete itemSummary[entry.summaryKey];
        }
        const nextEntries = { ...syncedEntries };
        delete nextEntries[csRecordId];
        const nextDepositExcel = buildDepositExcelFromSummary(itemSummary as any, synced.depositSummaryExcel || synced.summaryExcel || '');
        onSaveSessionResult(sessionId, {
            ...synced,
            orderRows: JSON.stringify(rowsFinal) as any,
            itemSummary: itemSummary as any,
            depositSummary: buildDepositTextFromSummary(itemSummary as any, synced.depositSummary || ''),
            depositSummaryExcel: nextDepositExcel,
            summaryExcel: nextDepositExcel,
            // 발주 합계에서 빠지는 금액과 함께 취소되는 cs-reship 차감액이 서로 상쇄되므로 totalPrice는 그대로 둔다
            orderCount: Math.max(0, (synced.orderCount || 0) - entry.count),
            reshipEntries: JSON.stringify(nextEntries),
        });
        return true;
    };
    const removeReshipRowRef = useRef(removeReshipRowFn);
    removeReshipRowRef.current = removeReshipRowFn;
    /**
     * 주소변경: 이미 만든 발주서에서 그 주문번호 줄의 받는분 주소(·우편번호·전화)를 새 값으로 바꾼다.
     * 칸은 업체 발주서 양식 제목으로 찾는다. 주소 칸이 둘 이상이면(보내는 쪽 주소가 같이 있는 양식) 보내는 사람 주소가 아닌 마지막 칸.
     */
    const patchAddressFn = (change: AddressChange): number => {
        const companyConfig = pricingConfig[companyName] || {} as any;
        const header = getHeaderForCompany(companyName, companyConfig);
        const fieldMap = companyConfig.orderFormFieldMap || {};
        const idxOf = (field: string) => header.map((h: string, i: number) => ((fieldMap[i] || inferFieldFromHeader(String(h || ''))) === field ? i : -1)).filter((i: number) => i >= 0);
        const addrIdx = idxOf('recipientAddress');
        const zipIdx = idxOf('recipientZipcode');
        const phoneIdx = idxOf('recipientPhone');
        if (addrIdx.length === 0) return 0;
        // 같은 종류 칸이 여럿이면 '받는분/수취인'이 붙고 '기타'가 아닌 칸 (없으면 마지막 칸)
        const pickRecipientCol = (cols: number[]) => {
            const h = (i: number) => String(header[i] || '').replace(/\s+/g, '');
            return cols.find(i => /받는|수취/.test(h(i)) && !/기타|보내는|송하인/.test(h(i)))
                ?? cols.filter(i => !/기타|보내는|송하인/.test(h(i))).slice(-1)[0]
                ?? cols[cols.length - 1];
        };
        const senderAddr = String(getBusinessInfo(businessId || '')?.address || '').replace(/\s+/g, '');
        const target = String(change.orderNumber).replace(/\s+/g, '');
        const isTarget = (on: unknown) => String(on ?? '').split(/[,\s]+/).some(n => n.replace(/\s+/g, '') === target);
        const patchRows = (rows: any[][], ons: string[]): { rows: any[][]; n: number } => {
            let n = 0;
            const out = rows.map((row, i) => {
                if (!Array.isArray(row) || !isTarget(ons[i])) return row;
                const r = [...row];
                const cands = addrIdx.filter((ci: number) => String(r[ci] ?? '').replace(/\s+/g, '') !== senderAddr || !senderAddr);
                const ai = (cands.length ? cands : addrIdx)[(cands.length ? cands : addrIdx).length - 1];
                r[ai] = change.newAddress;
                if (change.newZipcode && zipIdx.length) r[pickRecipientCol(zipIdx)] = change.newZipcode;
                if (change.newPhone && phoneIdx.length) r[pickRecipientCol(phoneIdx)] = change.newPhone;
                n++;
                return r;
            });
            return { rows: out, n };
        };
        // (A) 이 기기에서 처리한 결과가 있으면 그걸 고친다 (저장 effect가 서버에 반영)
        if (localResult?.rows?.length) {
            const { rows, n } = patchRows(localResult.rows, localResult.rowOrderNumbers || []);
            if (n > 0) {
                setLocalResult({ ...localResult, rows });
                hasCompletedLocalProcessingRef.current = true;
            }
            return n;
        }
        // (B) 새로고침 뒤처럼 서버에 저장된 결과만 있으면 그걸 고쳐 쓴다
        const synced = sessionResults?.[sessionId];
        if (!synced) return 0;
        const syncedRows: any[][] = typeof synced.orderRows === 'string' ? JSON.parse(synced.orderRows as any) : (synced.orderRows || []);
        const ons: string[] = typeof synced.rowOrderNumbers === 'string' ? JSON.parse(synced.rowOrderNumbers as any) : (synced.rowOrderNumbers || []);
        const { rows, n } = patchRows(syncedRows, ons);
        if (n > 0) onSaveSessionResult(sessionId, { ...synced, orderRows: JSON.stringify(rows) as any });
        return n;
    };
    const patchAddressRef = useRef(patchAddressFn);
    patchAddressRef.current = patchAddressFn;
    useEffect(() => {
        registerPatchAddress?.((change: AddressChange) => patchAddressRef.current(change));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        registerRemoveReshipRow?.((csRecordId: string) => removeReshipRowRef.current(csRecordId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 수동발주 칩의 아이콘 클릭: 그 수동발주를 포함해(이미 포함된 수동발주는 유지) 팝업 없이 바로 발주서 생성.
    // 원본 주문서가 있으면 그 주문서 + 수동발주, 없으면 수동발주만으로 만든다.
    const generateManualFn = (orderId: string) => {
        const ids = new Set(confirmedManualOrderIdsRef.current || []);
        ids.add(orderId);
        confirmedManualOrderIdsRef.current = ids;
        const file = localFile || lastProcessedMasterRef.current || masterFile || null;
        if (file && file === masterFile) lastProcessedMasterRef.current = masterFile;
        if (!file) manualOnlyProcessedRef.current = true;
        handleLocalFileChange(file, manualOrders.filter(o => ids.has(o.id)));
    };
    const generateManualRef = useRef(generateManualFn);
    generateManualRef.current = generateManualFn;
    useEffect(() => {
        registerGenerateManual?.((orderId: string) => generateManualRef.current(orderId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // CS 재배송 공급가차감을 이 세션(마지막 차수)의 추가/차감 목록에 추가할 때 사용.
    // id에 csRecordId를 심어두면(cs-reship-{csRecordId}) 발주서 초기화 시 원본 CS 기록을 역추적해 되돌릴 수 있다.
    const addAdjustmentFn = (amount: number, label: string, csRecordId?: string) => {
        setSessionAdjustments(prev => [...prev, { id: csRecordId ? `cs-reship-${csRecordId}` : `adj-cs-${Date.now()}`, amount, label }]);
    };
    const addAdjustmentRef = useRef(addAdjustmentFn);
    addAdjustmentRef.current = addAdjustmentFn;
    useEffect(() => {
        registerAddAdjustment?.((amount: number, label: string, csRecordId?: string) => addAdjustmentRef.current(amount, label, csRecordId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 미리보기 줄 고치기·빼기에 쓰는 셈 (미리보기와, 다시 만든 발주서에 지웠던 줄을 다시 뺄 때 같이 씀)
    const buildRowOps = () => {
        const previewHeaders = getHeaderForCompany(companyName, pricingConfig[companyName] || {} as any);
        const companyCfg = pricingConfig[companyName];
        const prodCol = findProductNameColIdx(previewHeaders, companyCfg?.orderFormFieldMap);
        const qtyCol = findQtyColIdx(previewHeaders, companyCfg?.orderFormFieldMap);
        const rowProductCounts = (row: any[] | undefined): Record<string, number> | null => {
            const text = String(row?.[prodCol] ?? '').trim();
            if (!text) return {};
            const products = companyCfg?.products || {};
            const find = (name: string) => (Object.entries(products) as [string, ProductPricing][]).find(([, p]) => (p.orderFormName || p.displayName) === name || p.displayName === name);
            const parts = text.split(/\s*,\s*/);
            const out: Record<string, number> = {};
            for (const part of parts) {
                let hit = find(part);
                let qty = 0;
                if (hit) qty = parts.length === 1 ? (parseInt(String(row?.[qtyCol] ?? ''), 10) || 1) : 1;
                else {
                    // 행 합치기 발주서는 "3kg 4개"처럼 이름 뒤에 개수가 붙는다
                    const m = part.match(/^(.*\S)\s*(\d+)\s*개$/);
                    if (m) { hit = find(m[1]); qty = parseInt(m[2], 10); }
                }
                if (!hit || ((hit[1].orderSplitCount || 1) > 1)) return null;
                out[hit[0]] = (out[hit[0]] || 0) + qty;
            }
            return out;
        };
        // 행 하나가 oldRow → newRow로 바뀐 만큼 정산요약을 옮긴 결과 (셀 수 없으면 그대로)
        const withRowDelta = (prev: ProcessedResult, oldRow: any[] | undefined, newRow: any[] | undefined): ProcessedResult => {
                if (prodCol === -1) return prev;
                const before = rowProductCounts(oldRow);
                const after = rowProductCounts(newRow);
                if (!before || !after) return prev;
                const products = companyCfg?.products || {};
                const split = !!companyCfg?.shippingSettlementSplit;
                const deltas: Record<string, number> = {};
                for (const [k, q] of Object.entries(before)) deltas[k] = (deltas[k] || 0) - q;
                for (const [k, q] of Object.entries(after)) deltas[k] = (deltas[k] || 0) + q;
                if (Object.values(deltas).every(d => d === 0)) return prev;
                const summary = { ...prev.summary };
                const bump = (key: string, d: number, unit: number) => {
                    const cur = summary[key] || { count: 0, totalPrice: 0 };
                    const count = cur.count + d;
                    if (count > 0) summary[key] = { count, totalPrice: cur.totalPrice + d * unit };
                    else delete summary[key];
                };
                for (const [k, d] of Object.entries(deltas)) {
                    if (d === 0) continue;
                    bump(k, d, products[k]?.supplyPrice || 0);
                    if (split) bump(`${k}${PARCEL_SUFFIX}`, d, products[k]?.shippingCost || 0);
                }
                return {
                    ...prev,
                    summary,
                    depositSummary: buildDepositTextFromSummary(summary, prev.depositSummary),
                    depositSummaryExcel: buildDepositExcelFromSummary(summary, prev.depositSummaryExcel),
                };
        };
        // 행을 빼면 행과 나란한 목록(주문번호·묶음번호·받는사람·가격)도 같이 빼야 줄이 안 어긋난다
        const dropRows = (prev: ProcessedResult, drop: (idx: number) => boolean): ProcessedResult => {
            const keep = <T,>(arr?: T[]) => arr ? arr.filter((_, idx) => !drop(idx)) : arr;
            return {
                ...prev,
                rows: prev.rows.filter((_, idx) => !drop(idx)),
                rowOrderNumbers: keep(prev.rowOrderNumbers),
                rowBundleNumbers: keep(prev.rowBundleNumbers),
                rowRecipientNames: keep(prev.rowRecipientNames),
                rowPricing: keep(prev.rowPricing),
                rowKeys: keep(prev.rowKeys),
            };
        };
        return { previewHeaders, companyCfg, prodCol, qtyCol, withRowDelta, dropRows };
    };
    const normRowOrd = (s: any) => String(s ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const rowSig = (row: any[] | undefined) => (row || []).map(c => String(c ?? '').trim()).join('\u0001');
    /** 저장된 '미리보기에서 지운 줄'을 새로 만든 발주서에서 다시 뺀다 — 같은 내용 줄 먼저, 없으면 같은 주문번호 줄 하나 */
    const applyPreviewRemovals = (res: ProcessedResult | null, removed: { ord: string; sig: string }[] | undefined): ProcessedResult | null => {
        if (!res || !removed?.length) return res;
        const { withRowDelta, dropRows } = buildRowOps();
        const gone = new Set<number>();
        for (const r of removed) {
            let idx = res.rows.findIndex((row, i) => !gone.has(i) && rowSig(row) === r.sig);
            if (idx === -1 && r.ord) idx = res.rows.findIndex((_, i) => !gone.has(i) && normRowOrd(res.rowOrderNumbers?.[i]) === r.ord);
            if (idx !== -1) gone.add(idx);
        }
        if (gone.size === 0) return res;
        let next = res;
        res.rows.forEach((row, i) => { if (gone.has(i)) next = withRowDelta(next, row, undefined); });
        return dropRows(next, i => gone.has(i));
    };
    const previewRemovedRef = useRef<{ ord: string; sig: string }[]>([]);
    if (workspace) previewRemovedRef.current = workspace.previewRemovedRows?.[sessionId] || [];
    /** 줄 이름표: 주문번호(없으면 줄 내용) + 같은 것 중 몇 번째 — 원본에서 다시 만들어도 같은 줄이 같은 이름표를 받는다 */
    const withRowKeys = (res: ProcessedResult): ProcessedResult => {
        if (res.rowKeys && res.rowKeys.length === res.rows.length) return res;
        const seen: Record<string, number> = {};
        // 뒤에 줄만 덧붙은 경우(CS 재배송 등)는 있던 이름표를 그대로 두고 새 줄 것만 붙인다
        const keep = res.rowKeys && res.rowKeys.length < res.rows.length ? res.rowKeys : [];
        for (const k of keep) { const b = k.replace(/#\d+$/, ''); seen[b] = Math.max(seen[b] || 0, parseInt(k.slice(b.length + 1), 10) || 0); }
        const rowKeys = res.rows.map((row, i) => {
            if (i < keep.length) return keep[i];
            const ord = normRowOrd(res.rowOrderNumbers?.[i]);
            const base = ord ? `o:${ord}` : `s:${rowSig(row)}`;
            seen[base] = (seen[base] || 0) + 1;
            return `${base}#${seen[base]}`;
        });
        return { ...res, rowKeys };
    };
    /** 미리보기 작업 하나를 발주서에 적용 (정산요약도 같이) — 줄을 못 찾으면 건너뜀 */
    const applyPreviewEdit = (res: ProcessedResult, e: PreviewEdit, ops: ReturnType<typeof buildRowOps>): ProcessedResult => {
        const cur = withRowKeys(res);
        const idx = cur.rowKeys!.indexOf(e.k);
        if (e.t === 'add') {
            if (idx !== -1) return cur;
            return { ...cur, rows: [...cur.rows, new Array(ops.previewHeaders.length).fill('')], rowKeys: [...cur.rowKeys!, e.k] };
        }
        if (idx === -1) return cur;
        const oldRow = cur.rows[idx];
        if (e.t === 'del') return ops.dropRows(ops.withRowDelta(cur, oldRow, undefined), i => i === idx);
        const newRow = oldRow.map((c, ci) => ci === e.ci ? e.v : c);
        while (newRow.length <= e.ci) newRow.push(newRow.length === e.ci ? e.v : '');
        return ops.withRowDelta({ ...cur, rows: cur.rows.map((r, i) => i === idx ? newRow : r) }, oldRow, newRow);
    };
    const previewEditsRef = useRef<PreviewEdit[]>([]);
    const [, setPreviewEditsVer] = useState(0);
    const [showPreviewEdits, setShowPreviewEdits] = useState(true);
    // 저장은 바로 화면 workspace에도 반영되므로 workspace가 기준 (다른 PC에서 되돌린 것도 따라옴)
    if (workspace) previewEditsRef.current = workspace.previewEdits?.[sessionId] || [];
    /** 새로 만든 발주서에 저장된 미리보기 작업을 순서대로 다시 적용 */
    const reapplyPreviewWork = (res: ProcessedResult | null): ProcessedResult | null => {
        if (!res) return res;
        let cur: ProcessedResult = withRowKeys(applyPreviewRemovals(withRowKeys(res), previewRemovedRef.current)!);
        const edits = previewEditsRef.current;
        if (!edits.length) return cur;
        const ops = buildRowOps();
        for (const e of edits) cur = applyPreviewEdit(cur, e, ops);
        return cur;
    };
    /** 미리보기 작업을 기록(저장)하고 화면 발주서에도 적용 */
    const savePreviewEdits = (all: PreviewEdit[]) => {
        previewEditsRef.current = all;
        updateSessionField(`previewEdits.${sessionId}`, all.length ? all : deleteField());
        setPreviewEditsVer(v => v + 1);
    };
    /** 줄을 사람이 알아볼 이름: 받는분 → 주문번호 → 앞쪽 칸 */
    const describeRow = (res: ProcessedResult, idx: number): string => {
        const nm = String(res.rowRecipientNames?.[idx] ?? '').trim();
        const ord = String(res.rowOrderNumbers?.[idx] ?? '').trim();
        if (nm) return ord ? `${nm} (${ord})` : nm;
        if (ord) return ord;
        return (res.rows[idx] || []).map(c => String(c ?? '').trim()).filter(Boolean).slice(0, 3).join(' · ') || `${idx + 1}번 줄`;
    };
    /** 되돌리기: 칸 수정은 그 칸 기록을 다 지우고 처음 값으로, 추가는 그 줄과 그 줄 수정을 다 지움, 삭제는 지운 줄을 제자리에 다시 넣음 */
    const undoPreviewCell = (k: string, ci: number) => {
        const all = previewEditsRef.current;
        const mine = all.filter(e => e.t === 'set' && e.k === k && e.ci === ci) as Extract<PreviewEdit, { t: 'set' }>[];
        if (!mine.length) return;
        savePreviewEdits(all.filter(e => !mine.includes(e as any)));
        const ops = buildRowOps();
        setLocalResult(prev => prev ? applyPreviewEdit(withRowKeys(prev), { t: 'set', k, ci, v: mine[0].old ?? '' }, ops) : prev);
    };
    const undoPreviewAdd = (k: string) => {
        savePreviewEdits(previewEditsRef.current.filter(e => e.k !== k));
        const ops = buildRowOps();
        setLocalResult(prev => prev ? applyPreviewEdit(withRowKeys(prev), { t: 'del', k }, ops) : prev);
    };
    const undoPreviewDel = (e: Extract<PreviewEdit, { t: 'del' }>) => {
        savePreviewEdits(previewEditsRef.current.filter(x => x !== e));
        if (!e.row) return; // 줄 내용을 기억 못 한 옛 기록 — 다음에 발주서를 다시 만들 때 돌아옴
        const ops = buildRowOps();
        setLocalResult(prev => {
            if (!prev) return prev;
            const cur = withRowKeys(prev);
            if (cur.rowKeys!.includes(e.k)) return cur;
            const pos = Math.min(Math.max(e.pos ?? cur.rows.length, 0), cur.rows.length);
            const ins = <T,>(arr: T[] | undefined, v: T) => arr ? [...arr.slice(0, pos), v, ...arr.slice(pos)] : arr;
            const next: ProcessedResult = {
                ...cur,
                rows: ins(cur.rows, e.row as any[])!,
                rowKeys: ins(cur.rowKeys, e.k),
                rowOrderNumbers: ins(cur.rowOrderNumbers, e.ord ?? ''),
                rowBundleNumbers: ins(cur.rowBundleNumbers, e.bundle ?? ''),
                rowRecipientNames: ins(cur.rowRecipientNames, e.recipient ?? ''),
                rowPricing: ins(cur.rowPricing, (e.pricing || { supplyPrice: 0, sellingPrice: 0, margin: 0 })),
            };
            return ops.withRowDelta(next, undefined, e.row);
        });
    };
    const recordPreviewEdits = (list: PreviewEdit[], applyNow = true) => {
        if (!list.length) return;
        const at = Date.now();
        // 삭제는 되돌릴 수 있게 지우기 전 줄을 통째로 기억
        const cur = localResult ? withRowKeys(localResult) : null;
        list = list.map(e => {
            const idx = cur ? cur.rowKeys!.indexOf(e.k) : -1;
            if (e.t === 'del' && cur && idx !== -1) {
                return { ...e, at, name: describeRow(cur, idx), pos: idx, row: (cur.rows[idx] || []).map(c => String(c ?? '')),
                    ord: String(cur.rowOrderNumbers?.[idx] ?? ''), bundle: String(cur.rowBundleNumbers?.[idx] ?? ''),
                    recipient: String(cur.rowRecipientNames?.[idx] ?? ''), pricing: cur.rowPricing?.[idx] || null };
            }
            if (e.t === 'set' && cur && idx !== -1) {
                return { ...e, at, name: e.name ?? describeRow(cur, idx), old: e.old ?? String(cur.rows[idx]?.[e.ci] ?? '') };
            }
            return { ...e, at };
        });
        savePreviewEdits([...previewEditsRef.current, ...list]);
        if (applyNow) {
            const ops = buildRowOps();
            setLocalResult(prev => prev ? list.reduce((r, e) => applyPreviewEdit(r, e, ops), withRowKeys(prev)) : prev);
        }
    };

    const handleDownloadOrder = () => {
        if (localResult) {
            // 미리보기에서 수정한 내용을 반영해 워크북을 새로 생성 (원본 워크북은 수정 전 상태로 고정되어 있음)
            const headers = getHeaderForCompany(companyName, pricingConfig[companyName] || {} as any);
            const ws = XLSX.utils.aoa_to_sheet([headers, ...sortRowsByProductName(headers, localResult.rows, companyName, pricingConfig[companyName]?.orderFormFieldMap)]);
            ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: Math.max(headers.length - 1, 0), r: 0 } }) };
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, '발주서');
            XLSX.writeFile(wb, localResult.fileName);
            onOrderDownloaded?.();
            setOrderDownloaded(true);
        }
    };
    const handleDownloadInvoice = (type: 'mgmt' | 'upload') => {
        if (!mergeResults) return;
        if (fakeCourierRows && fakeCourierRows.length > 0) {
            const rows = type === 'mgmt' ? [...(mergeResults.rows || [])] : [...(mergeResults.uploadRows || [])];
            rows.push(...fakeCourierRows);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([mergeResults.header, ...rows]), type === 'mgmt' ? '기록용' : '업로드용');
            XLSX.writeFile(wb, type === 'mgmt' ? mergeResults.mgmtFileName : mergeResults.uploadFileName);
        } else {
            if (type === 'mgmt') XLSX.writeFile(mergeResults.mgmtWorkbook, mergeResults.mgmtFileName);
            else XLSX.writeFile(mergeResults.uploadWorkbook, mergeResults.uploadFileName);
        }
        onInvoiceDownloaded?.();
    };
    const handleDownloadPlatformInvoice = (platformName: string) => {
        const pResult = mergeResults?.platformUploadWorkbooks?.[platformName];
        if (pResult) XLSX.writeFile(pResult.workbook, pResult.fileName);
    };
    const handleDownloadAllPlatformInvoices = () => {
        if (!mergeResults?.platformUploadWorkbooks) return;
        // 쿠팡(기본) 업로드용도 함께 다운로드
        handleDownloadInvoice('upload');
        // 각 플랫폼별 파일 순차 다운로드 (브라우저 차단 방지용 딜레이)
        const entries = Object.entries(mergeResults.platformUploadWorkbooks) as [string, PlatformUploadResult][];
        entries.forEach(([, pResult], idx) => {
            setTimeout(() => XLSX.writeFile(pResult.workbook, pResult.fileName), (idx + 1) * 300);
        });
    };
    const [showPlatformDropdown, setShowPlatformDropdown] = useState(false);
    const platformDropdownRef = useRef<HTMLDivElement>(null);

    // 발주서 다운로드 전 메모 팝업
    const [pendingDownloadAction, setPendingDownloadAction] = useState<(() => void) | null>(null);

    const triggerDownloadWithMemoCheck = (action: () => void) => {
        if (sessionMemo.trim()) {
            setPendingDownloadAction(() => action);
        } else {
            action();
        }
    };
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (platformDropdownRef.current && !platformDropdownRef.current.contains(e.target as Node)) {
                setShowPlatformDropdown(false);
            }
        };
        if (showPlatformDropdown) document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [showPlatformDropdown]);

    const handleAddAdj = () => {
        const amount = parseInt(adjAmount);
        if (isNaN(amount)) return;
        const newAdj: SessionAdjustment = {
            id: `adj-${Date.now()}`,
            amount,
            label: adjLabel || (amount < 0 ? '반품/차감' : '수동 추가')
        };
        setSessionAdjustments(prev => [...prev, newAdj]);
        setAdjAmount('');
        setAdjLabel('');
    };

    const toggleStep = (step: keyof WorkflowStatus) => {
        setWorkflow(prev => ({ ...prev, [step]: !prev[step] }));
    };

    const handleAddKeyword = () => {
        const kw = newKeywordRef.current.trim();
        newKeywordRef.current = '';
        setNewKeyword('');
        setIsAddingKeyword(false);
        if (!kw) return;
        const cfg = pricingConfigRef.current;
        if (!cfg[companyName]) return;
        const newConfig = JSON.parse(JSON.stringify(cfg));
        if (!newConfig[companyName].keywords) newConfig[companyName].keywords = [];
        if (!newConfig[companyName].keywords.includes(kw)) {
            newConfig[companyName].keywords.push(kw);
            onConfigChange(newConfig);
        }
    };

    const handleDeleteKeyword = (kw: string) => {
        const cfg = pricingConfigRef.current;
        if (!cfg[companyName]) return;
        const newConfig = JSON.parse(JSON.stringify(cfg));
        const current = newConfig[companyName].keywords || [];
        newConfig[companyName].keywords = current.filter((k: string) => k !== kw);
        onConfigChange(newConfig);
    };

    const currentStat = mergeResults?.companyStats?.[companyName];
    const keywords = getKeywordsForCompany(companyName, pricingConfig);
    const deadline = pricingConfig[companyName]?.deadline;
    const isAllDone = workflow.order && workflow.deposit && workflow.invoice;

    return (
        <>
            <tr id={`session-${businessId || ''}-${sessionId}`} className={`transition-all duration-500 border-none ${isActive ? (isAllDone ? 'bg-emerald-950/20' : (workflow.order || workflow.deposit || workflow.invoice) ? 'bg-zinc-900/40' : 'bg-transparent hover:bg-zinc-800/10') : 'opacity-60'}`}>
                <td className={`px-6 min-w-[360px] ${isFirstSession ? 'py-2' : 'py-0.5'}`}>
                    <div className="flex flex-col gap-2">
                        {isFirstSession ? (
                            <>
                                {companySummaryBar}
                                <div className="flex items-center gap-2 flex-wrap">
                                    <div
                                        className={`font-black text-xl tracking-tighter whitespace-nowrap transition-colors cursor-grab active:cursor-grabbing select-none ${isClosed ? 'opacity-30' : ''} ${companyChecked ? 'text-indigo-300/60' : isAllDone ? 'text-emerald-400' : 'text-white'}`}
                                        {...dragHandle.attributes}
                                        {...dragHandle.listeners}
                                    >
                                        {companyName}
                                    </div>
                                    {pendingOrderLight && (
                                        <span title="발주서 미다운로드" className="w-2 h-2 rounded-full bg-amber-400 animate-pulse shadow-[0_0_6px_3px_rgba(251,191,36,0.5)] shrink-0" />
                                    )}
                                    {pendingInvoiceLight && (
                                        <span title="송장 미다운로드" className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_6px_3px_rgba(52,211,153,0.5)] shrink-0" />
                                    )}
                                    <button
                                        onClick={onToggleClosed}
                                        title={isClosed ? '마감 해제' : '마감 처리'}
                                        className={`shrink-0 px-1.5 py-0.5 rounded text-[9px] font-black tracking-tight border transition-all ${
                                            isClosed
                                                ? 'bg-amber-500/20 text-amber-400 border-amber-500/40'
                                                : 'bg-transparent text-zinc-700 border-zinc-800 hover:text-zinc-500 hover:border-zinc-600'
                                        }`}
                                    >
                                        마감
                                    </button>
                                    {onRecord && (
                                        <button
                                            onClick={onRecord}
                                            title={isRecorded ? '기록 해제' : `${companyName} 기록하기`}
                                            className={`shrink-0 px-1.5 py-0.5 rounded text-[9px] font-black tracking-tight border transition-all ${
                                                isRecorded
                                                    ? 'bg-amber-500/20 text-amber-400 border-amber-500/40'
                                                    : 'bg-transparent text-zinc-600 border-zinc-700 hover:text-zinc-500 hover:border-zinc-600'
                                            }`}
                                        >
                                            기록
                                        </button>
                                    )}
                                    <div className={`flex items-center gap-2 flex-wrap ${isClosed ? 'opacity-30' : ''}`}>
                                        <div className="flex items-center bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 gap-0.5">
                                            {(['order', 'deposit', 'invoice'] as const).map((step) => (
                                                <button
                                                    key={step}
                                                    onClick={() => toggleStep(step)}
                                                    className={`px-1.5 py-0.5 rounded text-[9px] font-black transition-all ${
                                                        workflow[step]
                                                            ? (step === 'order' ? 'bg-pink-500' : step === 'deposit' ? 'bg-emerald-500' : 'bg-indigo-500') + ' text-white shadow-md'
                                                            : 'text-zinc-600 hover:text-zinc-400'
                                                    }`}
                                                >
                                                    {step === 'order' ? '발주' : step === 'deposit' ? '입금' : '송장'}
                                                </button>
                                            ))}
                                        </div>

                                        {deadline && (
                                            <div className="bg-pink-500/10 text-pink-500 px-2 py-0.5 rounded-lg border border-pink-500/30 flex items-center gap-1 shrink-0">
                                                <span className="text-[9px] font-black uppercase opacity-70 tracking-tight">마감</span>
                                                <span className="text-[11px] font-black">{deadline}</span>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                <div className={`flex flex-col gap-1.5 ${isClosed ? 'opacity-30 pointer-events-none' : ''}`}>
                                    <div className="flex items-center gap-2">
                                        <div className="flex items-center gap-1.5 bg-zinc-950/50 px-2 py-1 rounded-lg border border-zinc-800 shrink-0">
                                            <input 
                                                type="text" 
                                                placeholder="사유(반품 등)" 
                                                value={adjLabel}
                                                onChange={e => setAdjLabel(e.target.value)}
                                                className="w-20 bg-transparent border-none text-[10px] font-bold text-zinc-400 placeholder:text-zinc-700 focus:ring-0 p-0"
                                            />
                                            <input 
                                                type="number" 
                                                placeholder="금액(- 가능)" 
                                                value={adjAmount} 
                                                onChange={e => setAdjAmount(e.target.value)} 
                                                onKeyDown={e => e.key === 'Enter' && handleAddAdj()} 
                                                className="w-20 bg-transparent border-none text-[10px] font-black text-pink-400 placeholder:text-zinc-700 focus:ring-0 p-0 text-right"
                                            />
                                            <button onClick={handleAddAdj} className="text-pink-500 hover:text-white hover:bg-pink-500 rounded p-0.5 transition-all">
                                                <PlusCircleIcon className="w-3 h-3" />
                                            </button>
                                        </div>
                                        {!isClosed && (
                                            <button onClick={onAddSession} className="p-1 bg-zinc-800 text-zinc-500 rounded-lg hover:bg-pink-500 hover:text-white transition-all border border-zinc-700">
                                                <PlusCircleIcon className="w-4 h-4" />
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className={`flex flex-wrap gap-1 items-center mb-3 ${isClosed ? 'opacity-30 pointer-events-none' : ''}`}>
                                    {keywords.map(kw => (
                                        <span key={kw} className="text-[9px] bg-zinc-900/80 text-zinc-500 px-1.5 py-0.5 rounded border border-zinc-800 font-bold tracking-tight group/kw flex items-center gap-1">
                                            {kw}
                                            <button onClick={() => handleDeleteKeyword(kw)} className="text-zinc-700 hover:text-rose-500 hidden group-hover/kw:inline transition-colors"><TrashIcon className="w-2.5 h-2.5" /></button>
                                        </span>
                                    ))}
                                    {isAddingKeyword ? (
                                        <input
                                            autoFocus
                                            type="text"
                                            value={newKeyword}
                                            onChange={e => { setNewKeyword(e.target.value); newKeywordRef.current = e.target.value; }}
                                            onKeyDown={e => { if (e.key === 'Enter') handleAddKeyword(); if (e.key === 'Escape') { newKeywordRef.current = ''; setIsAddingKeyword(false); setNewKeyword(''); } }}
                                            onBlur={() => handleAddKeyword()}
                                            placeholder="키워드 입력"
                                            className="text-[9px] bg-zinc-950 text-zinc-300 px-1.5 py-0.5 rounded border border-zinc-700 font-bold w-20 outline-none focus:border-pink-500/50"
                                        />
                                    ) : (
                                        <button onClick={() => setIsAddingKeyword(true)} className="text-[9px] bg-zinc-900/50 text-zinc-600 hover:text-pink-400 px-1.5 py-0.5 rounded border border-dashed border-zinc-800 hover:border-pink-500/30 font-bold transition-colors">+</button>
                                    )}
                                </div>
                            </>
                        ) : (
                            <div className={`pl-4 border-l-2 border-zinc-800 py-0.5 ${isClosed ? 'opacity-30 pointer-events-none' : ''}`}>
                                <div className="flex items-center gap-2">
                                    <span className="text-zinc-700 text-[12px] font-black">ㄴ</span>
                                    <div className="bg-indigo-500/10 text-indigo-400 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest border border-indigo-500/20 whitespace-nowrap">
                                        {roundNumber}차 추가 발주
                                    </div>
                                    {previousRoundItems.length > 0 && (
                                        <button
                                            onClick={() => setShowPrevRoundItems(!showPrevRoundItems)}
                                            className="text-zinc-600 hover:text-indigo-400 text-[9px] font-black flex items-center gap-0.5 transition-colors"
                                        >
                                            {showPrevRoundItems ? <ChevronUpIcon className="w-3 h-3" /> : <ChevronDownIcon className="w-3 h-3" />}
                                            합산 / 추가 내역
                                        </button>
                                    )}
                                    <button onClick={onRemoveSession} className="text-zinc-800 hover:text-red-500 transition-colors p-1">
                                        <TrashIcon className="w-4 h-4" />
                                    </button>
                                </div>
                                {showPrevRoundItems && previousRoundItems.length > 0 && combinedDepositText && (
                                    <div className="mt-1.5 animate-fade-in">
                                        <div className="bg-zinc-950/50 px-2.5 py-1.5 rounded-lg border border-emerald-500/20 relative">
                                            <div className="flex justify-between items-center mb-1">
                                                <div className="text-emerald-400 text-[9px] font-black">1~{roundNumber}차 합산 정산</div>
                                                <button onClick={handleCopyCombined} className={`text-[9px] font-black px-2 py-0.5 rounded border transition-all ${copiedCombinedId ? 'bg-emerald-500 text-white border-emerald-400' : 'bg-zinc-800 text-pink-400 border-zinc-700 hover:text-white'}`}>{copiedCombinedId ? '복사됨!' : '카톡용'}</button>
                                            </div>
                                            <pre className="text-[10px] font-mono text-zinc-300 whitespace-pre-wrap leading-tight">{(() => {
                                                let text = combinedDepositText;
                                                if (allSessionAdjustments.length > 0) {
                                                    const adjRows = allSessionAdjustments.map(a => `${a.label}\t${a.amount.toLocaleString()}원`).join('\n');
                                                    const orderTotal = Object.values(combinedSummary as Record<string, { count: number; totalPrice: number }>).reduce((a, b) => a + b.totalPrice, 0);
                                                    const adjTotal = allSessionAdjustments.reduce((a, b) => a + b.amount, 0);
                                                    text = text.replace('총 합계', `[추가/차감 내역]\n${adjRows}\n\n총 합계`)
                                                               .replace(/(총 합계\s+)([\d,]+)(원)/, (_match, p1, _p2, p3) => `${p1}${(orderTotal + adjTotal).toLocaleString()}${p3}`);
                                                }
                                                return injectDeposit(text);
                                            })()}</pre>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </td>

                <td className={`px-6 text-center ${isFirstSession ? 'py-2' : 'py-0.5'}`}>
                    <div className={`flex flex-col items-center ${isFirstSession ? 'gap-2' : 'gap-1'} ${isClosed ? 'opacity-30 pointer-events-none' : ''}`}>
                        {localResult ? (
                            <div className="flex flex-col items-center gap-1 animate-fade-in w-full">
                                {isFirstSession && (
                                    <textarea
                                        value={sessionMemo}
                                        onChange={e => setSessionMemo(e.target.value)}
                                        placeholder="메모"
                                        rows={2}
                                        className="w-full text-sm bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-amber-300 placeholder-zinc-700 resize-none focus:outline-none focus:border-zinc-600 leading-tight font-medium"
                                    />
                                )}
                                {isFirstSession && (
                                    <div className="flex items-center justify-center gap-4">
                                        <div className={`font-black text-xl ${(orderDownloaded || mergedOrderDownloaded) ? 'text-zinc-700' : 'text-pink-400'}`}>{companyTotalOrders || Object.entries(localResult.summary).reduce((a:any, [k, b]:any) => isParcelEntryName(k) ? a : a + b.count, 0)}<span className="text-[11px] font-bold ml-0.5">행</span></div>
                                        <div className="h-6 w-px bg-zinc-800" />
                                        {/* 차수가 하나뿐이면 합산 = 1차라 1차 발주서 미리보기를 연다 */}
                                        <button onClick={() => (onDownloadMergedOrder && getMergedOrderRows) ? setMergedPreviewRows(getMergedOrderRows()) : setShowOrderPreview(true)} className="p-1 text-zinc-500 hover:text-cyan-400 transition-colors" title="합산 발주서 미리보기 (모든 차수)"><EyeIcon className="w-3.5 h-3.5" /></button>
                                        {onDownloadMergedOrder ? (
                                            <button onClick={() => triggerDownloadWithMemoCheck(() => { onDownloadMergedOrder(); setMergedOrderDownloaded(true); })} className={`px-2 py-0.5 rounded font-black text-[9px] flex items-center border transition-all ${mergedOrderDownloaded ? 'bg-zinc-800 text-zinc-600 border-transparent' : 'bg-cyan-900/50 text-cyan-300 hover:bg-cyan-800/70 hover:text-cyan-100 border-cyan-700/50 shadow-md'}`}><ArrowDownTrayIcon className="w-3 h-3" /></button>
                                        ) : (
                                            <button onClick={() => triggerDownloadWithMemoCheck(handleDownloadOrder)} className={`px-2 py-0.5 rounded font-black text-[9px] flex items-center border transition-all ${orderDownloaded ? 'bg-zinc-800 text-zinc-600 border-transparent' : 'bg-violet-900/40 text-violet-300 hover:bg-violet-800/60 hover:text-violet-100 border-violet-700/40 shadow-md'}`}><ArrowDownTrayIcon className="w-3 h-3" /></button>
                                        )}
                                    </div>
                                )}
                                {isFirstSession ? (
                                    <div className="flex items-center justify-center gap-4">
                                        <div className={`font-black text-base ${(orderDownloaded || mergedOrderDownloaded) ? 'text-zinc-700' : 'text-indigo-400'}`}>{Object.entries(localResult.summary).reduce((a:any, [k, b]:any) => isParcelEntryName(k) ? a : a + b.count, 0)}<span className="text-[11px] font-bold ml-0.5">개</span></div>
                                        <div className="h-6 w-px bg-zinc-800" />
                                        <button onClick={() => setShowOrderPreview(true)} className="p-1 text-zinc-500 hover:text-indigo-400 transition-colors" title="발주서 미리보기"><EyeIcon className="w-3.5 h-3.5" /></button>
                                        <button onClick={() => triggerDownloadWithMemoCheck(handleDownloadOrder)} className={`px-2 py-0.5 rounded font-black text-[9px] flex items-center border transition-all ${(orderDownloaded || mergedOrderDownloaded) ? 'bg-zinc-800 text-zinc-600 border-transparent' : 'bg-violet-900/40 text-violet-300 hover:bg-violet-800/60 hover:text-violet-100 border-violet-700/40 shadow-md'}`}><ArrowDownTrayIcon className="w-3 h-3" /></button>
                                    </div>
                                ) : (
                                    <div className="flex items-center gap-2 w-full">
                                        {(localResult as any).consolidationLog?.length > 0 && (
                                            <button onClick={() => setShowConsolidationLog(v => !v)} className="text-blue-400 text-[9px] font-black hover:text-blue-300 whitespace-nowrap">자{(localResult as any).consolidationLog.length}</button>
                                        )}
                                        {sizeMismatchItems.length > 0 && (
                                            <button onClick={() => setShowSizeMismatch(v => !v)} className="text-red-400 text-[9px] font-black hover:text-red-300 whitespace-nowrap">발{sizeMismatchItems.length}</button>
                                        )}
                                        <button onClick={() => setShowSummary(!showSummary)} className="text-zinc-600 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">{showSummary ? <ChevronUpIcon className="w-3 h-3"/> : <ChevronDownIcon className="w-3 h-3"/>}정산</button>
                                        {excludedList.length > 0 && (
                                            <button onClick={() => setShowExcluded(!showExcluded)} className="text-pink-500 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">
                                                제외({excludedList.length})
                                            </button>
                                        )}
                                        {sentExcludedList.length > 0 && (
                                            <span title={`이미 발주해서 뺀 주문\n${sentExcludedList.map(e => `${e.recipientName} ${e.orderNumber}`).join('\n')}`} className="text-amber-400 text-[9px] font-black whitespace-nowrap cursor-help">이미발주({sentExcludedList.length})</span>
                                        )}
                                        <div className="ml-auto flex items-center gap-2">
                                            <button onClick={resetLocalFile} className="p-1 bg-zinc-900 rounded text-zinc-700 hover:text-pink-500 border border-zinc-800 transition-colors"><ArrowPathIcon className="w-3 h-3" /></button>
                                            <div className="h-5 w-px bg-zinc-700" />
                                            <div className={`font-black text-base ${(orderDownloaded || mergedDownloaded) ? 'text-zinc-700' : 'text-indigo-400'}`}>+{Object.entries(localResult.summary).reduce((a:any, [k, b]:any) => isParcelEntryName(k) ? a : a + b.count, 0)}<span className="text-[11px] font-bold ml-0.5">개</span></div>
                                            <div className="h-6 w-px bg-zinc-800" />
                                            <button onClick={() => setShowOrderPreview(true)} className="p-1 text-zinc-500 hover:text-indigo-400 transition-colors" title="발주서 미리보기"><EyeIcon className="w-3.5 h-3.5" /></button>
                                            <button onClick={() => triggerDownloadWithMemoCheck(handleDownloadOrder)} className={`px-2 py-0.5 rounded font-black text-[9px] flex items-center border transition-all ${(orderDownloaded || mergedDownloaded) ? 'bg-zinc-800 text-zinc-600 border-transparent' : roundNumber === 1 ? 'bg-violet-900/40 text-violet-300 hover:bg-violet-800/60 hover:text-violet-100 border-violet-700/40 shadow-md' : roundNumber === 2 ? 'bg-sky-900/40 text-sky-300 hover:bg-sky-800/60 hover:text-sky-100 border-sky-700/40 shadow-md' : roundNumber === 3 ? 'bg-emerald-900/40 text-emerald-300 hover:bg-emerald-800/60 hover:text-emerald-100 border-emerald-700/40 shadow-md' : roundNumber === 4 ? 'bg-amber-900/40 text-amber-300 hover:bg-amber-800/60 hover:text-amber-100 border-amber-700/40 shadow-md' : 'bg-rose-900/40 text-rose-300 hover:bg-rose-800/60 hover:text-rose-100 border-rose-700/40 shadow-md'}`}><ArrowDownTrayIcon className="w-3 h-3" /></button>
                                        </div>
                                    </div>
                                )}
                                {showConsolidationLog && (localResult as any).consolidationLog?.length > 0 && (
                                    <div className="bg-blue-500/10 border border-blue-500/40 rounded-lg px-2.5 py-1.5 w-full animate-fade-in">
                                        <div className="space-y-0.5">
                                            {(localResult as any).consolidationLog.map((entry: any, idx: number) => (
                                                <div key={idx} className="text-[9px] text-blue-300/80 font-mono truncate">
                                                    {entry.recipientName}: {entry.before.map((b: any) => `${b.displayName} x${b.qty}`).join(' + ')} → {entry.after.map((a: any) => `${a.displayName} x${a.qty}`).join(' + ')}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {fakeOrderWarnings.length > 0 && (
                                    <div className="bg-yellow-500/10 border border-yellow-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                        <div className="text-yellow-400 text-[10px] font-black flex items-center gap-1">
                                            <span>⚠</span> 가구매 주문번호 {fakeOrderWarnings.length}건이 발주서에 포함됨
                                        </div>
                                        <div className="mt-1 space-y-0.5">
                                            {fakeOrderWarnings.map((n, idx) => (
                                                <div key={idx} className="text-[9px] text-yellow-300/80 font-mono truncate">{n}</div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {unmatchedList.length > 0 && (
                                    <div className="bg-pink-500/10 border border-pink-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                        <div className="text-pink-400 text-[10px] font-black flex items-center gap-1">
                                            <span>⚠</span> 매칭 실패 {unmatchedList.length}건 누락
                                        </div>
                                        <div className="mt-1 space-y-0.5">
                                            {unmatchedList.map((u, idx) => (
                                                <div key={idx} className="text-[9px] text-amber-300/80 font-mono truncate">
                                                    {u.recipientName} - {u.productName}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {showSizeMismatch && sizeMismatchItems.length > 0 && (
                                    <div className="bg-red-500/10 border border-red-500/40 rounded-lg px-2.5 py-1.5 w-full animate-fade-in">
                                        <div className="space-y-0.5">
                                            {sizeMismatchItems.map((item, idx) => (
                                                <div key={idx} className="text-[9px] text-red-300/80 font-mono truncate">
                                                    {item.recipientName}: {item.registeredProductName} {item.registeredOptionName} → {item.matchedProductKey}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {(() => {
                                    const processedCount = (localResult as any).originalOrderCount
                                        || Object.entries(localResult.summary).reduce((a:any, [k, b]:any) => isParcelEntryName(k) ? a : a + b.count, 0) as number;
                                    const excludedQtyTotal = [...excludedList, ...sentExcludedList].reduce((sum: number, e: any) => sum + (e.qty || 1), 0);
                                    const unmatchedQtyTotal = unmatchedList.reduce((sum: number, u: any) => sum + (u.qty || 1), 0);
                                    const workstationTotal = processedCount + excludedQtyTotal + unmatchedQtyTotal;
                                    if (masterExpectedCount > 0 && masterExpectedCount > workstationTotal) {
                                        const diff = masterExpectedCount - workstationTotal;
                                        return (
                                            <div className="bg-red-500/10 border border-red-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                                <div className="text-red-400 text-[10px] font-black flex items-center gap-1">
                                                    <span>⚠</span> 마스터 {masterExpectedCount}건 중 {diff}건 누락
                                                </div>
                                                <div className="text-[9px] text-red-300/70 mt-0.5">
                                                    키워드 매칭을 확인하세요 (처리: {workstationTotal}건)
                                                </div>
                                            </div>
                                        );
                                    }
                                    return null;
                                })()}
                                {missingItems.length > 0 && (
                                    <div className="bg-orange-500/10 border border-orange-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                        <div className="text-orange-400 text-[10px] font-black flex items-center gap-1">
                                            <span>⚠</span> 누락 항목 {missingItems.reduce((s, m) => s + m.diffQty, 0)}건
                                        </div>
                                        <div className="mt-1 space-y-0.5">
                                            {missingItems.map((m, idx) => (
                                                <div key={idx} className="text-[9px] text-orange-300/80 font-mono">
                                                    <div className="truncate">{m.groupName}: {m.diffQty}건 부족</div>
                                                    {m.names && m.names.length > 0 && (
                                                        <div className="text-[8px] text-orange-200/60 mt-0.5 flex flex-wrap gap-x-1">
                                                            {m.names.map((n, ni) => <span key={ni} className="bg-orange-500/10 px-1 rounded">{n}</span>)}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {isFirstSession && (
                                    <div className="flex items-center gap-2">
                                        {(localResult as any).consolidationLog?.length > 0 && (
                                            <button onClick={() => setShowConsolidationLog(v => !v)} className="text-blue-400 text-[9px] font-black hover:text-blue-300 whitespace-nowrap">자{(localResult as any).consolidationLog.length}</button>
                                        )}
                                        {sizeMismatchItems.length > 0 && (
                                            <button onClick={() => setShowSizeMismatch(v => !v)} className="text-red-400 text-[9px] font-black hover:text-red-300 whitespace-nowrap">발{sizeMismatchItems.length}</button>
                                        )}
                                        <button onClick={() => setShowSummary(!showSummary)} className="text-zinc-600 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">{showSummary ? <ChevronUpIcon className="w-3 h-3"/> : <ChevronDownIcon className="w-3 h-3"/>}정산</button>
                                        {excludedList.length > 0 && (
                                            <button onClick={() => setShowExcluded(!showExcluded)} className="text-pink-500 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">
                                                제외({excludedList.length})
                                            </button>
                                        )}
                                        {sentExcludedList.length > 0 && (
                                            <span title={`이미 발주해서 뺀 주문\n${sentExcludedList.map(e => `${e.recipientName} ${e.orderNumber}`).join('\n')}`} className="text-amber-400 text-[9px] font-black whitespace-nowrap cursor-help">이미발주({sentExcludedList.length})</span>
                                        )}
                                        <button onClick={resetLocalFile} className="p-1 bg-zinc-900 rounded text-zinc-700 hover:text-pink-500 border border-zinc-800 transition-colors"><ArrowPathIcon className="w-3 h-3" /></button>
                                    </div>
                                )}
                            </div>
                        ) : isLocalProcessing ? (
                            <div className="flex flex-col items-center gap-1 text-indigo-400 font-black animate-pulse"><div className="w-4 h-4 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" /><span className="text-[9px] uppercase tracking-widest">Analysing...</span></div>
                        ) : syncedData ? (
                            <div className="flex flex-col items-center gap-1 animate-fade-in w-full">
                                {isFirstSession && (
                                    <textarea
                                        value={sessionMemo}
                                        onChange={e => setSessionMemo(e.target.value)}
                                        placeholder="메모"
                                        rows={2}
                                        className="w-full text-sm bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-amber-300 placeholder-zinc-700 resize-none focus:outline-none focus:border-zinc-600 leading-tight font-medium"
                                    />
                                )}
                                {isFirstSession ? (
                                    <div className="flex items-center justify-center gap-4">
                                        <div className="text-center">
                                            {roundOrderCounts.length > 1 ? (
                                                <>
                                                    <div className="text-pink-400 font-black text-xl">{companyTotalOrders}<span className="text-[11px] font-bold ml-0.5">행</span></div>
                                                    <div className="flex items-center justify-center gap-1.5 mt-0.5">
                                                        {roundOrderCounts.map((r, i) => (
                                                            <span key={i} className={`text-[10px] font-black ${platformColorClass(r.platform)}`}>
                                                                {platformAbbr(r.platform)}{r.count}
                                                            </span>
                                                        ))}
                                                    </div>
                                                </>
                                            ) : (
                                                <div className="font-black text-pink-400 text-xl">{syncedData.orderCount}<span className="text-[11px] font-bold ml-0.5">개</span></div>
                                            )}
                                        </div>
                                        <div className="h-6 w-px bg-zinc-800" />
                                        <span className="text-zinc-600 text-[9px] font-black">(복원됨)</span>
                                    </div>
                                ) : (
                                    <div className="flex items-center gap-2 w-full">
                                        <button onClick={() => setShowSummary(!showSummary)} className="text-zinc-600 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">{showSummary ? <ChevronUpIcon className="w-3 h-3"/> : <ChevronDownIcon className="w-3 h-3"/>}정산</button>
                                        {(syncedData.excludedDetails?.length || 0) > 0 && (
                                            <button onClick={() => setShowExcluded(!showExcluded)} className="text-pink-500 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">
                                                제외({syncedData.excludedDetails.length})
                                            </button>
                                        )}
                                        <div className="ml-auto flex items-center gap-2">
                                            <button onClick={resetSyncedData} className="p-1 bg-zinc-900 rounded text-zinc-700 hover:text-pink-500 border border-zinc-800 transition-colors"><ArrowPathIcon className="w-3 h-3" /></button>
                                            <div className="h-5 w-px bg-zinc-700" />
                                            <div className="font-black text-indigo-400 text-base">+{syncedData.orderCount}<span className="text-[11px] font-bold ml-0.5">개</span></div>
                                            <div className="h-6 w-px bg-zinc-800" />
                                            <span className="text-zinc-600 text-[9px] font-black">(복원됨)</span>
                                        </div>
                                    </div>
                                )}
                                {fakeOrderWarnings.length > 0 && (
                                    <div className="bg-yellow-500/10 border border-yellow-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                        <div className="text-yellow-400 text-[10px] font-black flex items-center gap-1">
                                            <span>⚠</span> 가구매 주문번호 {fakeOrderWarnings.length}건이 발주서에 포함됨
                                        </div>
                                        <div className="mt-1 space-y-0.5">
                                            {fakeOrderWarnings.map((n, idx) => (
                                                <div key={idx} className="text-[9px] text-yellow-300/80 font-mono truncate">{n}</div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {unmatchedList.length > 0 && (
                                    <div className="bg-pink-500/10 border border-pink-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                        <div className="text-pink-400 text-[10px] font-black flex items-center gap-1">
                                            <span>⚠</span> 매칭 실패 {unmatchedList.length}건 누락
                                        </div>
                                    </div>
                                )}
                                {(() => {
                                    const syncedProcessed = syncedData.originalOrderCount
                                        || (syncedData.itemSummary
                                            ? Object.entries(syncedData.itemSummary).filter(([k]) => !isParcelEntryName(k)).reduce((a: number, [, b]: [string, any]) => a + (b.count || 0), 0)
                                            : syncedData.orderCount || 0);
                                    const excludedQtyTotal = (syncedData.excludedDetails || excludedList).reduce((sum: number, e: any) => sum + (e.qty || 1), 0);
                                    const unmatchedQtyTotal = unmatchedList.reduce((sum: number, u: any) => sum + (u.qty || 1), 0);
                                    const workstationTotal = syncedProcessed + excludedQtyTotal + unmatchedQtyTotal;
                                    if (masterExpectedCount > 0 && masterExpectedCount > workstationTotal) {
                                        const diff = masterExpectedCount - workstationTotal;
                                        return (
                                            <div className="bg-red-500/10 border border-red-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                                <div className="text-red-400 text-[10px] font-black flex items-center gap-1">
                                                    <span>⚠</span> 마스터 {masterExpectedCount}건 중 {diff}건 누락
                                                </div>
                                                <div className="text-[9px] text-red-300/70 mt-0.5">
                                                    키워드 매칭을 확인하세요 (처리: {workstationTotal}건)
                                                </div>
                                            </div>
                                        );
                                    }
                                    return null;
                                })()}
                                {missingItems.length > 0 && (
                                    <div className="bg-orange-500/10 border border-orange-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                        <div className="text-orange-400 text-[10px] font-black flex items-center gap-1">
                                            <span>⚠</span> 누락 항목 {missingItems.reduce((s, m) => s + m.diffQty, 0)}건
                                        </div>
                                        <div className="mt-1 space-y-0.5">
                                            {missingItems.map((m, idx) => (
                                                <div key={idx} className="text-[9px] text-orange-300/80 font-mono">
                                                    <div className="truncate">{m.groupName}: {m.diffQty}건 부족</div>
                                                    {m.names && m.names.length > 0 && (
                                                        <div className="text-[8px] text-orange-200/60 mt-0.5 flex flex-wrap gap-x-1">
                                                            {m.names.map((n, ni) => <span key={ni} className="bg-orange-500/10 px-1 rounded">{n}</span>)}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {isFirstSession && (
                                    <div className="flex items-center gap-2">
                                        <button onClick={() => setShowSummary(!showSummary)} className="text-zinc-600 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">{showSummary ? <ChevronUpIcon className="w-3 h-3"/> : <ChevronDownIcon className="w-3 h-3"/>}정산</button>
                                        {(syncedData.excludedDetails?.length || 0) > 0 && (
                                            <button onClick={() => setShowExcluded(!showExcluded)} className="text-pink-500 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">
                                                제외({syncedData.excludedDetails.length})
                                            </button>
                                        )}
                                        <button onClick={resetSyncedData} className="p-1 bg-zinc-900 rounded text-zinc-700 hover:text-pink-500 border border-zinc-800 transition-colors"><ArrowPathIcon className="w-3 h-3" /></button>
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="flex flex-col items-center gap-2 w-full">
                                {isFirstSession && (
                                    <textarea
                                        value={sessionMemo}
                                        onChange={e => setSessionMemo(e.target.value)}
                                        placeholder="메모"
                                        rows={2}
                                        className="w-full text-sm bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-amber-300 placeholder-zinc-700 resize-none focus:outline-none focus:border-zinc-600 leading-tight font-medium"
                                    />
                                )}
                                {excludedList.length > 0 ? (
                                    <div className="flex flex-col items-center gap-2 animate-fade-in w-full">
                                        <div className="text-zinc-500 font-black text-[10px]">{(() => {
                                            const fakeCount = excludedList.filter((e: any) => String(e.orderNumber || '').includes('(제외)')).length;
                                            const parts: string[] = [];
                                            if (fakeCount > 0) parts.push(`가구매 제외 ${fakeCount}건`);
                                            if (parts.length === 0) parts.push(`제외 ${excludedList.length}건`);
                                            return `모두 ${parts.join(' / ')}`;
                                        })()}</div>
                                        <div className="flex items-center gap-2">
                                            <button onClick={() => setShowExcluded(!showExcluded)} className="text-pink-500 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">
                                                제외({excludedList.length})
                                            </button>
                                            <button onClick={resetLocalFile} className="p-1 bg-zinc-900 rounded text-zinc-700 hover:text-pink-500 border border-zinc-800 transition-colors"><ArrowPathIcon className="w-3 h-3" /></button>
                                        </div>
                                    </div>
                                ) : (
                                    <label className="flex items-center gap-2 cursor-pointer px-4 py-1.5 rounded-lg text-[10px] font-black border border-zinc-800 bg-zinc-900/30 text-zinc-500 hover:border-indigo-500/40 hover:text-indigo-400 transition-all shadow-inner whitespace-nowrap">
                                        <DocumentArrowUpIcon className="w-4 h-4 text-zinc-700" />
                                        <span>발주서 업로드</span>
                                        <input type="file" className="sr-only" accept=".xlsx,.xls" onChange={(e) => {
                                            const f = e.target.files?.[0];
                                            if (!f) return;
                                            if (isFirstSession && manualOrders.length > 0) {
                                                pendingFileRef.current = f;
                                                lastProcessedMasterRef.current = f;
                                                setModalSelectedIds(new Set(manualOrders.map(o => o.id)));
                                                setShowManualOrderModal(true);
                                            } else {
                                                handleLocalFileChange(f, []);
                                            }
                                        }} />
                                    </label>
                                )}
                                {excludedList.length === 0 && isFirstSession && manualOrders.length > 0 && !masterFile && (
                                    <button onClick={handleGenerateManualOnly} className="px-3 py-1 rounded-lg text-[10px] font-black border border-rose-500/40 bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 transition-all whitespace-nowrap">
                                        수동발주로 생성 ({manualOrders.length})
                                    </button>
                                )}
                                {sessionAdjustments.length > 0 && (
                                    <button onClick={() => setShowSummary(!showSummary)} className="text-zinc-600 hover:text-pink-400 text-[9px] font-black uppercase flex items-center gap-1 whitespace-nowrap">{showSummary ? <ChevronUpIcon className="w-3 h-3"/> : <ChevronDownIcon className="w-3 h-3"/>}정산</button>
                                )}
                                {(() => {
                                    const exQty = excludedList.reduce((sum: number, e: any) => sum + (e.qty || 1), 0);
                                    const unQty = unmatchedList.reduce((sum: number, u: any) => sum + (u.qty || 1), 0);
                                    const totalProcessed = exQty + unQty;
                                    if (masterExpectedCount > 0 && masterExpectedCount > totalProcessed) {
                                        return (
                                            <div className="bg-red-500/10 border border-red-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                                <div className="text-red-400 text-[10px] font-black flex items-center gap-1">
                                                    <span>⚠</span> 마스터 {masterExpectedCount}건 중 {masterExpectedCount - totalProcessed}건 누락
                                                </div>
                                                <div className="text-[9px] text-red-300/70 mt-0.5">
                                                    키워드 매칭을 확인하세요 (처리: {totalProcessed}건)
                                                </div>
                                            </div>
                                        );
                                    }
                                    return null;
                                })()}
                                {missingItems.length > 0 && (
                                    <div className="bg-orange-500/10 border border-orange-500/40 rounded-lg px-3 py-1.5 w-full animate-fade-in">
                                        <div className="text-orange-400 text-[10px] font-black flex items-center gap-1">
                                            <span>⚠</span> 누락 항목 {missingItems.reduce((s, m) => s + m.diffQty, 0)}건
                                        </div>
                                        <div className="mt-1 space-y-0.5">
                                            {missingItems.map((m, idx) => (
                                                <div key={idx} className="text-[9px] text-orange-300/80 font-mono">
                                                    <div className="truncate">{m.groupName}: {m.diffQty}건 부족</div>
                                                    {m.names && m.names.length > 0 && (
                                                        <div className="text-[8px] text-orange-200/60 mt-0.5 flex flex-wrap gap-x-1">
                                                            {m.names.map((n, ni) => <span key={ni} className="bg-orange-500/10 px-1 rounded">{n}</span>)}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </td>

                <td className={`px-3 ${isFirstSession ? 'py-2' : 'py-0.5'}`}>
                    <div className={`flex flex-col items-center ${isFirstSession ? 'gap-2' : 'gap-1'} ${isClosed ? 'opacity-30 pointer-events-none' : ''}`}>
                        {!mergeResults ? (
                            <div className="flex flex-col items-center gap-2">
                                <label className={`flex items-center cursor-pointer px-2 py-1 rounded-lg text-[9px] font-black border transition-all shadow-md ${mergeStatus === 'error' ? 'bg-rose-950/20 border-rose-500/30 text-rose-400' : vendorFiles.length > 0 ? 'bg-emerald-950/20 border-emerald-500/30 text-emerald-400' : 'bg-zinc-800/40 border-zinc-700 text-zinc-500 hover:border-zinc-500 hover:text-zinc-300'}`}>
                                    <UploadIcon className="w-3 h-3" />
                                    <input type="file" className="sr-only" accept=".xlsx,.xls" multiple onChange={(e) => { const files = e.target.files; if (files && files.length > 0) { resetMerge(); vendorFilesKeyRef.current = ''; onVendorFileChange(Array.from(files)); } e.target.value = ''; }} />
                                </label>
                                {mergeStatus === 'error' && mergeError && (
                                    <div className="text-rose-400 text-[9px] font-bold text-center max-w-[200px] leading-tight">{mergeError}</div>
                                )}
                                {vendorFiles.length > 0 && mergeStatus === 'idle' && !(localFile || batchFile || masterFile) && (
                                    <div className="text-pink-400 text-[9px] font-bold text-center max-w-[200px] leading-tight">발주서를 먼저 업로드해주세요</div>
                                )}
                            </div>
                        ) : (
                            <div className="flex items-center gap-1.5 animate-fade-in flex-nowrap">
                                <div className="relative shrink-0" ref={platformDropdownRef}>
                                    <button onClick={() => setShowPlatformDropdown(!showPlatformDropdown)}
                                        className="bg-zinc-700 text-white px-2 py-0.5 rounded font-black text-[9px] hover:bg-zinc-600 shadow-md flex items-center gap-1 whitespace-nowrap">
                                        <ArrowDownTrayIcon className="w-3 h-3" />
                                        <span>{currentStat?.mgmt || 0}건</span>
                                        <ChevronDownIcon className={`w-3 h-3 transition-transform ${showPlatformDropdown ? 'rotate-180' : ''}`} />
                                    </button>
                                    {showPlatformDropdown && (
                                        <div className="absolute top-full right-0 mt-1 bg-zinc-900 border border-zinc-700 rounded-lg shadow-xl z-50 min-w-[140px] py-1 animate-fade-in">
                                            <button onClick={() => { handleDownloadInvoice('mgmt'); setShowPlatformDropdown(false); }}
                                                className="w-full px-3 py-1.5 text-left text-[9px] font-black text-emerald-400 hover:bg-emerald-500/20 flex items-center gap-1.5 transition-colors">
                                                <ArrowDownTrayIcon className="w-3 h-3" /> 기록용
                                            </button>
                                            <button onClick={() => { handleDownloadInvoice('upload'); setShowPlatformDropdown(false); }}
                                                className="w-full px-3 py-1.5 text-left text-[9px] font-black text-rose-400 hover:bg-rose-500/20 flex items-center gap-1.5 transition-colors">
                                                <ArrowDownTrayIcon className="w-3 h-3" /> 업로드용
                                            </button>
                                            {mergeResults?.platformUploadWorkbooks && Object.keys(mergeResults.platformUploadWorkbooks).length > 0 && (
                                                <>
                                                    <div className="border-t border-zinc-800 my-0.5" />
                                                    <button onClick={() => { handleDownloadAllPlatformInvoices(); setShowPlatformDropdown(false); }}
                                                        className="w-full px-3 py-1.5 text-left text-[9px] font-black text-violet-400 hover:bg-violet-500/20 flex items-center gap-1.5 transition-colors">
                                                        <ArrowDownTrayIcon className="w-3 h-3" /> 통합 다운로드
                                                    </button>
                                                    {(Object.entries(mergeResults.platformUploadWorkbooks) as [string, PlatformUploadResult][]).map(([pName, pResult]) => (
                                                        <button key={pName} onClick={() => { handleDownloadPlatformInvoice(pName); setShowPlatformDropdown(false); }}
                                                            className="w-full px-3 py-1.5 text-left text-[9px] font-black text-violet-400 hover:bg-violet-500/20 flex items-center gap-1.5 transition-colors">
                                                            <ArrowDownTrayIcon className="w-3 h-3" /> {pName} {pResult.count}건
                                                        </button>
                                                    ))}
                                                </>
                                            )}
                                            {onDownloadMergedInvoice && isFirstSession && (
                                                <>
                                                    <div className="border-t border-zinc-800 my-0.5" />
                                                    <button onClick={() => { onDownloadMergedInvoice('mgmt'); setShowPlatformDropdown(false); }}
                                                        className="w-full px-3 py-1.5 text-left text-[9px] font-black text-indigo-400 hover:bg-indigo-500/20 flex items-center gap-1.5 transition-colors">
                                                        <ArrowDownTrayIcon className="w-3 h-3" /> 합산 기록용
                                                    </button>
                                                    <button onClick={() => { onDownloadMergedInvoice('upload'); setShowPlatformDropdown(false); }}
                                                        className="w-full px-3 py-1.5 text-left text-[9px] font-black text-indigo-400 hover:bg-indigo-500/20 flex items-center gap-1.5 transition-colors">
                                                        <ArrowDownTrayIcon className="w-3 h-3" /> 합산 업로드용
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                    )}
                                </div>
                                <button onClick={() => { onVendorFileChange([]); resetMerge(); }} className="p-1 bg-zinc-900 rounded text-zinc-700 hover:text-pink-500 border border-zinc-800 transition-colors shadow-sm shrink-0"><ArrowPathIcon className="w-3 h-3" /></button>
                            </div>
                        )}
                    </div>
                </td>
            </tr>

            {missingFromInvoice.length > 0 && vendorFiles.length > 0 && (
                <tr className="bg-red-950/30 border-none">
                    <td colSpan={3} className="px-6 py-2 text-[10px] font-black text-red-400">
                        ⚠ 발주서엔 있는데 송장 변환 주문서에 없는 주문 {missingFromInvoice.length}건: {missingFromInvoice.map(m => `${m.name || '?'}(${m.num})`).join(', ')}
                        <div className="text-red-300/70 font-bold mt-0.5">업로드 파일에 안 들어갑니다 — 이 줄에 발주서 만든 주문서를 다시 넣고 변환하세요.</div>
                    </td>
                </tr>
            )}

            {showExcluded && (excludedList.length > 0 || (syncedData?.excludedDetails?.length || 0) > 0) && (
                <tr className="bg-rose-950/10 border-none animate-fade-in">
                    <td colSpan={3} className="px-6 py-4">
                        <div className="bg-zinc-900/80 p-4 rounded-xl border border-rose-900/30 shadow-xl">
                            <h5 className="text-rose-500 font-black text-[10px] uppercase tracking-widest mb-3">제외된 주문</h5>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                {(excludedList.length > 0 ? excludedList : syncedData?.excludedDetails || []).map((f: any, idx: number) => (
                                    <div key={idx} className="bg-zinc-950/80 p-2.5 rounded-lg border border-rose-900/20 flex flex-col gap-1">
                                        <div className="flex justify-between items-center">
                                            <span className="text-zinc-200 font-bold text-[12px]">{f.recipientName}</span>
                                            <span className="text-[8px] px-1.5 py-0.5 rounded font-black bg-rose-500/20 text-rose-400">EXCLUDED</span>
                                        </div>
                                        <div className="text-zinc-500 text-[10px] font-mono truncate">{f.productName}{f.qty > 1 ? ` ×${f.qty}` : ''}</div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </td>
                </tr>
            )}

            {showSummary && (localResult || syncedData || sessionAdjustments.length > 0) && (
                <tr className="bg-zinc-950/40 border-none animate-fade-in">
                    <td colSpan={3} className="px-6 py-4">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="bg-zinc-900/60 p-4 rounded-xl border border-zinc-800 shadow-xl relative">
                                <div className="flex justify-between items-center mb-3">
                                    <div className="flex items-center gap-2">
                                        <h5 className="text-zinc-500 font-black text-[10px] uppercase tracking-widest">정산 요약</h5>
                                        {summaryOverride && !isEditingSummary && (
                                            <span className="text-[9px] text-amber-400 font-bold border border-amber-700 rounded px-1">수정됨</span>
                                        )}
                                    </div>
                                    <div className="flex gap-1.5">
                                        {!isEditingSummary && (
                                            <>
                                                <button onClick={() => handleCopy(sessionId, effectiveDisplayText, 'kakao')} className={`text-[9px] font-black px-2 py-1 rounded border transition-all ${copiedId === sessionId ? 'bg-emerald-500 text-white border-emerald-400' : 'bg-zinc-800 text-pink-400 border-zinc-700 hover:text-white'}`}>{copiedId === sessionId ? '복사됨!' : '카톡용'}</button>
                                                <button onClick={() => handleCopy(sessionId, effectiveDisplayExcelText, 'excel')} className={`text-[9px] font-black px-2 py-1 rounded border transition-all ${copiedExcelId === sessionId ? 'bg-emerald-500 text-white border-emerald-400' : 'bg-zinc-800 text-indigo-400 border-zinc-700 hover:text-white'}`}>{copiedExcelId === sessionId ? '복사됨!' : '엑셀용'}</button>
                                                <button
                                                    onClick={() => {
                                                        // summaryOverride > localResult.summary > 발주 품목 역산 > Firestore itemSummary
                                                        // effectiveDisplayExcelText는 마지막 차수에서 누적텍스트일 수 있으므로 사용 금지
                                                        const currentSummary = summaryOverride || (localResult?.summary && repriceSummary(localResult.summary)) || (() => {
                                                            const savedItems = syncedData?.orderItems || [];
                                                            if (savedItems.length > 0) {
                                                                const products = pricingConfig[companyName]?.products || {};
                                                                const result: Record<string, { count: number; totalPrice: number }> = {};
                                                                for (const item of savedItems) {
                                                                    const key = item.matchedProductKey;
                                                                    if (!result[key]) result[key] = { count: 0, totalPrice: 0 };
                                                                    result[key].count += item.qty;
                                                                    result[key].totalPrice += item.qty * ((products[key] as any)?.supplyPrice || 0);
                                                                }
                                                                if (Object.keys(result).length > 0) return result;
                                                            }
                                                            return syncedData?.itemSummary || {};
                                                        })();
                                                        const vals: Record<string, { count: string; totalPrice: string }> = {};
                                                        Object.entries(currentSummary).forEach(([key, stat]: [string, any]) => {
                                                            vals[key] = { count: String(stat.count), totalPrice: String(stat.totalPrice) };
                                                        });
                                                        setEditValues(vals);
                                                        setIsEditingSummary(true);
                                                    }}
                                                    className="text-[9px] font-black px-2 py-1 rounded border transition-all bg-zinc-800 text-zinc-400 border-zinc-700 hover:text-white"
                                                >수정</button>
                                                {summaryOverride && (
                                                    <button
                                                        onClick={() => setSummaryOverride(null)}
                                                        className="text-[9px] font-black px-2 py-1 rounded border transition-all bg-zinc-800 text-zinc-500 border-zinc-700 hover:text-red-400"
                                                    >초기화</button>
                                                )}
                                            </>
                                        )}
                                    </div>
                                </div>
                                {sessionAdjustments.length > 0 && (
                                    <div className="mb-3 flex flex-wrap gap-1">
                                        {sessionAdjustments.map(adj => (
                                            <div key={adj.id} className="bg-zinc-950/50 px-2 py-0.5 rounded border border-zinc-800 flex items-center gap-1.5 group">
                                                <span className="text-[9px] font-bold text-zinc-500">{adj.label}</span>
                                                <span className={`text-[9px] font-black ${adj.amount < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>{adj.amount.toLocaleString()}원</span>
                                                <button onClick={() => setSessionAdjustments(prev => prev.filter(a => a.id !== adj.id))} className="text-zinc-700 hover:text-rose-500"><TrashIcon className="w-2.5 h-2.5" /></button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                                {isEditingSummary ? (
                                    <div className="bg-zinc-950/50 p-3 rounded-lg border border-zinc-800/50">
                                        <div className="space-y-1.5 mb-3">
                                            {(Object.entries(editValues) as [string, { count: string; totalPrice: string }][]).map(([key, val]) => (
                                                <div key={key} className="flex items-center gap-2">
                                                    <span className="text-zinc-300 font-mono text-[12px] min-w-0 shrink-0 max-w-[160px] truncate" title={key}>{resolveProductDisplayName(key)}</span>
                                                    <div className="flex items-center gap-1">
                                                        <input
                                                            type="number"
                                                            value={val.count}
                                                            onChange={e => setEditValues(prev => ({ ...prev, [key]: { ...prev[key], count: e.target.value } }))}
                                                            className="w-14 bg-zinc-900 border border-zinc-700 rounded px-2 py-0.5 text-zinc-200 text-[11px] font-mono text-right focus:outline-none focus:border-zinc-500"
                                                        />
                                                        <span className="text-zinc-500 text-[10px]">개</span>
                                                    </div>
                                                    <div className="flex items-center gap-1">
                                                        <input
                                                            type="number"
                                                            value={val.totalPrice}
                                                            onChange={e => setEditValues(prev => ({ ...prev, [key]: { ...prev[key], totalPrice: e.target.value } }))}
                                                            className="w-28 bg-zinc-900 border border-zinc-700 rounded px-2 py-0.5 text-zinc-200 text-[11px] font-mono text-right focus:outline-none focus:border-zinc-500"
                                                        />
                                                        <span className="text-zinc-500 text-[10px]">원</span>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                        <div className="flex items-center justify-between pt-2 border-t border-zinc-800">
                                            <span className="text-zinc-400 font-mono text-[11px]">
                                                총 {(Object.values(editValues) as { count: string; totalPrice: string }[]).reduce((a, v) => a + (parseInt(v.count) || 0), 0)}개 &nbsp;
                                                {(Object.values(editValues) as { count: string; totalPrice: string }[]).reduce((a, v) => a + (parseInt(v.totalPrice) || 0), 0).toLocaleString()}원
                                            </span>
                                            <div className="flex gap-1.5">
                                                <button
                                                    onClick={() => {
                                                        const newOverride: Record<string, { count: number; totalPrice: number }> = {};
                                                        (Object.entries(editValues) as [string, { count: string; totalPrice: string }][]).forEach(([key, val]) => {
                                                            const count = parseInt(val.count, 10) || 0;
                                                            const totalPrice = parseInt(val.totalPrice, 10) || 0;
                                                            if (count > 0) newOverride[key] = { count, totalPrice };
                                                        });
                                                        setSummaryOverride(Object.keys(newOverride).length > 0 ? newOverride : null);
                                                        setIsEditingSummary(false);
                                                    }}
                                                    className="text-[9px] font-black px-2 py-1 rounded border bg-emerald-900 text-emerald-300 border-emerald-700 hover:bg-emerald-800"
                                                >저장</button>
                                                <button
                                                    onClick={() => setIsEditingSummary(false)}
                                                    className="text-[9px] font-black px-2 py-1 rounded border bg-zinc-800 text-zinc-400 border-zinc-700 hover:text-white"
                                                >취소</button>
                                            </div>
                                        </div>
                                    </div>
                                ) : (
                                    <pre className="text-[12px] font-mono text-zinc-200 whitespace-pre-wrap leading-tight bg-zinc-950/50 p-4 rounded-lg border border-zinc-800/50 max-h-[300px] overflow-auto custom-scrollbar">
                                        {(() => {
                                            const baseTotal = isCumulativeView
                                                ? Object.values(combinedSummary as Record<string, { count: number; totalPrice: number }>).reduce((a, b) => a + b.totalPrice, 0)
                                                : Object.values((summaryOverride || (localResult?.summary) || (syncedData?.itemSummary) || {}) as Record<string, { count: number; totalPrice: number }>).reduce((a, b) => a + b.totalPrice, 0);
                                            const adjTotal = allSessionAdjustments.reduce((a, b) => a + b.amount, 0);
                                            let text = effectiveDisplayText;
                                            if (allSessionAdjustments.length > 0) {
                                                const adjRows = allSessionAdjustments.map(a => `${a.label}\t${a.amount.toLocaleString()}원`).join('\n');
                                                text = text.replace('총 합계', `[추가/차감 내역]\n${adjRows}\n\n총 합계`)
                                                           .replace(/(총 합계\s+)([\d,]+)(원)/, (match, p1, _p2, p3) => {
                                                               return `${p1}${(baseTotal + adjTotal).toLocaleString()}${p3}`;
                                                           });
                                            }
                                            return injectDeposit(text);
                                        })()}
                                    </pre>
                                )}
                            </div>
                            <div className="bg-zinc-900/60 p-4 rounded-xl border border-zinc-800 shadow-xl">
                                <h5 className="text-zinc-500 font-black text-[10px] uppercase tracking-widest mb-3">원본 품목 검증 <span className="text-zinc-600">({(cumulativeDepositText !== null ? (Object.entries(combinedSummary) as [string, { count: number }][]).filter(([k]) => !isParcelEntryName(k)).reduce((a, [, b]) => a + b.count, 0) : (localResult?.orderItems || syncedData?.orderItems || []).length)}건)</span></h5>
                                <div className="bg-zinc-950/50 p-4 rounded-lg border border-zinc-800/50 max-h-[300px] overflow-auto custom-scrollbar">
                                    {(() => {
                                        const isCumulative = cumulativeDepositText !== null;
                                        const items = localResult?.orderItems || syncedData?.orderItems || [];
                                        const summary = isCumulative ? combinedSummary : (summaryOverride || localResult?.summary || syncedData?.itemSummary || {});
                                        const extractSizes = (s: string) => {
                                            const matches = s.match(/(\d+(?:\.\d+)?)\s*kg/gi) || [];
                                            return matches.map(m => m.replace(/\s/g, '').toLowerCase());
                                        };
                                        // matchedProductKey별로 원본 옵션 그룹핑
                                        const grouped: Record<string, Record<string, number>> = {};
                                        items.forEach(item => {
                                            const mk = item.matchedProductKey || 'unknown';
                                            if (!grouped[mk]) grouped[mk] = {};
                                            const rawKey = `${item.registeredProductName} ${item.registeredOptionName}`.trim();
                                            grouped[mk][rawKey] = (grouped[mk][rawKey] || 0) + item.qty;
                                        });
                                        // 실배(실제 배송되는 가구매) 개수 — 품목별로 세서 마진에서 뺀 값으로 보여줌(기록·순마진과 같은 기준).
                                        // 누적 보기면 앞 차수 주문까지 같이 셈
                                        const realShipByKey: Record<string, number> = {};
                                        if (realShipSet?.size) {
                                            const normOrd = (v: any) => String(v ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
                                            const scanItems = isCumulative
                                                ? [...previousSessionIds.flatMap(id => sessionResults?.[id]?.orderItems || []), ...items]
                                                : items;
                                            scanItems.forEach(item => {
                                                if (!realShipSet.has(normOrd(item.orderNumber)) && !realShipSet.has(normOrd(item.bundleNumber))) return;
                                                const mk = item.matchedProductKey || 'unknown';
                                                realShipByKey[mk] = (realShipByKey[mk] || 0) + item.qty;
                                            });
                                        }
                                        // 택배(배송비) 라인은 원본 주문(orderItems)과 1:1 대조 대상이 아니므로 검증 목록에서 제외
                                        const summaryKeys = Object.keys(summary).filter(k => !isParcelEntryName(k));
                                        let totalItems = 0;
                                        let grandTotalMargin = 0;
                                        let grandRealShip = 0;
                                        return (
                                            <div className="space-y-2">
                                                {summaryKeys.map((key, idx) => {
                                                    const expectedCount = summary[key]?.count || 0;
                                                    const rawEntries = grouped[key] || {};
                                                    const matchedSizes = extractSizes(key);
                                                    const entryList = Object.entries(rawEntries);
                                                    const actualTotal = entryList.reduce((a, [, c]) => a + c, 0);
                                                    totalItems += isCumulative ? expectedCount : actualTotal;
                                                    const productConfig = pricingConfig[companyName]?.products?.[key];
                                                    const unitSupply = summary[key]?.totalPrice ? Math.round(summary[key].totalPrice / summary[key].count) : 0;
                                                    const unitMargin = (productConfig as any)?.margin || 0;
                                                    const manualCount = localResult?.manualOrderCounts?.[key] || 0;
                                                    const realShipCount = Math.min(realShipByKey[key] || 0, Math.max(0, expectedCount - manualCount));
                                                    const marginCount = expectedCount - manualCount - realShipCount;
                                                    const totalMargin = unitMargin * marginCount;
                                                    grandTotalMargin += totalMargin;
                                                    grandRealShip += realShipCount;
                                                    return (
                                                        <div key={idx}>
                                                            <div className="flex justify-between text-[12px] font-mono text-zinc-200 font-bold gap-2">
                                                                <span className="shrink-0">{resolveProductDisplayName(key)}{unitSupply ? ` (${unitSupply.toLocaleString()})` : ''}</span>
                                                                <div className="flex items-center gap-2 shrink-0">
                                                                    {realShipCount > 0 && (
                                                                        <span className="text-violet-400 text-[10px] font-black" title="실배: 실제로 배송되는 가구매 — 마진에서 뺌">실배 {realShipCount}</span>
                                                                    )}
                                                                    {unitMargin > 0 && marginCount > 0 && (
                                                                        <span className="text-emerald-400 text-[10px] font-black">+{unitMargin.toLocaleString()} × {marginCount} = {totalMargin.toLocaleString()}</span>
                                                                    )}
                                                                    {unitMargin < 0 && marginCount > 0 && (
                                                                        <span className="text-red-400 text-[10px] font-black">{unitMargin.toLocaleString()} × {marginCount}</span>
                                                                    )}
                                                                    <span>{expectedCount}개</span>
                                                                </div>
                                                            </div>
                                                            {entryList.map(([rawName, cnt], j) => {
                                                                const rawSizes = extractSizes(rawName);
                                                                const isBad = matchedSizes.length > 0 && rawSizes.length > 0 && !rawSizes.some(rs => matchedSizes.includes(rs));
                                                                return (
                                                                    <div key={j} className={`flex justify-between text-[11px] font-mono pl-3 ${isBad ? 'text-red-400 font-bold' : 'text-zinc-500'}`}>
                                                                        <span>{isBad ? '! ' : '  '}{rawName}</span>
                                                                        <span>{cnt}개</span>
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    );
                                                })}
                                                <div className="border-t border-zinc-800 pt-2 mt-2 space-y-1">
                                                    <div className="flex justify-between text-[12px] font-mono text-zinc-200 font-bold">
                                                        <span>총 주문수</span>
                                                        <span>{totalItems}개</span>
                                                    </div>
                                                    {(grandTotalMargin !== 0 || grandRealShip > 0) && (
                                                        <div className="flex justify-between text-[12px] font-mono font-bold">
                                                            <span className="text-emerald-400">총 마진{grandRealShip > 0 && <span className="text-violet-400 text-[10px] ml-1">(실배 {grandRealShip}개 뺌)</span>}</span>
                                                            <span className={grandTotalMargin > 0 ? 'text-emerald-400' : 'text-red-400'}>{grandTotalMargin > 0 ? '+' : ''}{grandTotalMargin.toLocaleString()}원</span>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                </div>
                            </div>
                        </div>
                    </td>
                </tr>
            )}

            {/* 합산 발주서 미리보기 모달 (보기 전용 — 고치기는 각 차수 미리보기에서) */}
            {mergedPreviewRows && createPortal(
                <div
                    style={{ position:'fixed', top:0, left:0, right:0, bottom:0, zIndex:99999, display:'flex', alignItems:'center', justifyContent:'center', backgroundColor:'rgba(0,0,0,0.75)' }}
                    onClick={() => setMergedPreviewRows(null)}
                >
                    <div
                        style={{ background:'#18181b', borderRadius:'16px', padding:'20px', width:'92vw', maxWidth:'1200px', maxHeight:'85vh', display:'flex', flexDirection:'column', border:'1px solid #3f3f46', boxShadow:'0 25px 60px rgba(0,0,0,0.6)' }}
                        onClick={e => e.stopPropagation()}
                    >
                        {(() => {
                            const headers = getHeaderForCompany(companyName, pricingConfig[companyName] || {} as any);
                            const prodCol = findProductNameColIdx(headers, pricingConfig[companyName]?.orderFormFieldMap);
                            // 다운로드와 같은 순서(품목명 정렬)로 보여준다. 차수는 줄 객체로 따라가게 정렬 후 다시 찾는다.
                            const sortedRows = sortRowsByProductName(headers, mergedPreviewRows.map(m => m.row), companyName, pricingConfig[companyName]?.orderFormFieldMap);
                            const roundOf = new Map<any[], number>(mergedPreviewRows.map(m => [m.row, m.round] as [any[], number]));
                            const roundColor = (r: number) => r === 1 ? '#a78bfa' : r === 2 ? '#7dd3fc' : r === 3 ? '#6ee7b7' : r === 4 ? '#fcd34d' : '#fda4af';
                            const rounds: number[] = Array.from(new Set<number>(mergedPreviewRows.map(m => m.round))).sort((a, b) => a - b);
                            return (
                                <>
                                    <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:'12px', flexShrink:0 }}>
                                        <div>
                                            <div style={{ color:'#fff', fontWeight:800, fontSize:'14px' }}>{companyName} 합산 발주서 미리보기</div>
                                            <div style={{ color:'#71717a', fontSize:'11px', marginTop:'2px' }}>
                                                {rounds.map(r => `${r}차 ${mergedPreviewRows.filter(m => m.round === r).length}`).join(' + ')} = {sortedRows.length}건 · 수정은 각 차수 미리보기에서
                                            </div>
                                        </div>
                                        <div style={{ display:'flex', gap:'8px', alignItems:'center' }}>
                                            {onDownloadMergedOrder && (
                                                <button onClick={() => triggerDownloadWithMemoCheck(() => { onDownloadMergedOrder(); setMergedOrderDownloaded(true); })} style={{ background:'#0891b2', color:'#fff', fontWeight:700, fontSize:'11px', padding:'6px 14px', borderRadius:'8px', border:'none', cursor:'pointer' }}>
                                                    합산 다운로드
                                                </button>
                                            )}
                                            <button onClick={() => setMergedPreviewRows(null)} style={{ background:'#27272a', color:'#a1a1aa', fontWeight:700, fontSize:'11px', padding:'6px 14px', borderRadius:'8px', border:'1px solid #3f3f46', cursor:'pointer' }}>
                                                닫기
                                            </button>
                                        </div>
                                    </div>
                                    <div style={{ overflowX:'auto', overflowY:'auto', flex:1, borderRadius:'8px', border:'1px solid #27272a' }}>
                                        {sortedRows.length === 0 ? (
                                            <div style={{ padding:'24px', color:'#71717a', fontSize:'12px', textAlign:'center' }}>합산할 발주 데이터가 없습니다.</div>
                                        ) : (
                                        <table style={{ borderCollapse:'collapse', fontSize:'11px', whiteSpace:'nowrap', width:'100%' }}>
                                            <thead>
                                                <tr style={{ background:'#27272a', position:'sticky', top:0 }}>
                                                    <th style={{ padding:'6px 10px', color:'#71717a', fontWeight:700, borderRight:'1px solid #3f3f46', textAlign:'center', minWidth:'32px' }}>#</th>
                                                    <th style={{ padding:'6px 10px', color:'#71717a', fontWeight:700, borderRight:'1px solid #3f3f46', textAlign:'center' }}>차수</th>
                                                    {headers.map((h, i) => (
                                                        <th key={i} style={{ padding:'6px 10px', color:'#a1a1aa', fontWeight:700, borderRight:'1px solid #3f3f46', textAlign:'left', minWidth: i === prodCol ? '280px' : undefined }}>{h}</th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {sortedRows.map((row, ri) => {
                                                    const r: number | undefined = roundOf.get(row);
                                                    return (
                                                        <tr key={ri} style={{ borderBottom:'1px solid #27272a', background: ri % 2 === 0 ? 'transparent' : 'rgba(39,39,42,0.4)' }}>
                                                            <td style={{ padding:'5px 10px', color:'#52525b', textAlign:'center', borderRight:'1px solid #27272a' }}>{ri + 1}</td>
                                                            <td style={{ padding:'5px 10px', color: r ? roundColor(r) : '#52525b', fontWeight:800, textAlign:'center', borderRight:'1px solid #27272a' }}>{r ? `${r}차` : ''}</td>
                                                            {headers.map((_, ci) => (
                                                                <td key={ci} style={{ padding:'5px 10px', color:'#e4e4e7', borderRight:'1px solid #27272a', maxWidth: ci === prodCol ? undefined : '220px', overflow:'hidden', textOverflow:'ellipsis' }}>{row?.[ci] ?? ''}</td>
                                                            ))}
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                        )}
                                    </div>
                                </>
                            );
                        })()}
                    </div>
                </div>,
                document.body
            )}

            {/* 발주서 미리보기 모달 */}
            {showOrderPreview && localResult && createPortal(
                <div
                    style={{ position:'fixed', top:0, left:0, right:0, bottom:0, zIndex:99999, display:'flex', alignItems:'center', justifyContent:'center', backgroundColor:'rgba(0,0,0,0.75)' }}
                    onClick={() => setShowOrderPreview(false)}
                >
                    <div
                        style={{ background:'#18181b', borderRadius:'16px', padding:'20px', width:'92vw', maxWidth:'1200px', maxHeight:'85vh', display:'flex', flexDirection:'column', border:'1px solid #3f3f46', boxShadow:'0 25px 60px rgba(0,0,0,0.6)' }}
                        onClick={e => e.stopPropagation()}
                    >
                        {(() => {
                            const previewHeaders = getHeaderForCompany(companyName, pricingConfig[companyName] || {} as any);
                            const updateOrderCell = (ri: number, ci: number, value: string) => {
                                setLocalResult(prev => {
                                    if (!prev) return prev;
                                    const newRows = prev.rows.map((row, idx) => idx === ri ? row.map((cell, cidx) => cidx === ci ? value : cell) : row);
                                    return { ...prev, rows: newRows };
                                });
                            };
                            // 미리보기 작업은 모두 기록 — 수동발주·가구매 변경 등으로 발주서를 원본에서 다시 만들어도 그대로 다시 적용
                            const keyOf = (ri: number) => withRowKeys(localResult).rowKeys![ri];
                            const addOrderRow = () => {
                                recordPreviewEdits([{ t: 'add', k: `a:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }]);
                            };
                            // 미리보기에서 품목명/수량을 고치거나 행을 지우면 그 행 몫만큼 정산요약도 옮긴다.
                            // 품목명이 등록 품목과 정확히 같을 때만 셈 — 모르는 이름이나 분할 품목(행 수 ≠ 주문 수)이 끼면 손대지 않는다.
                            const { companyCfg, prodCol, qtyCol, withRowDelta, dropRows } = buildRowOps();
                            const applyRowSummaryDelta = (oldRow: any[] | undefined, newRow: any[] | undefined) => {
                                setLocalResult(prev => prev ? withRowDelta(prev, oldRow, newRow) : prev);
                            };
                            const normOrd = (s: any) => String(s ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
                            // [빼기]: 체크한 주문의 줄을 모두 발주서에서 빼고 정산요약도 그만큼 줄인다 (롯데 예약만으로는 안 뺌)
                            lotteRemoveRef.current = (sent: string[]) => {
                                const want = new Set(sent.map(normOrd));
                                const cur = withRowKeys(localResult);
                                const ons = cur.rowOrderNumbers || [];
                                recordPreviewEdits(cur.rowKeys!.filter((_, idx) => want.has(normOrd(ons[idx]))).map(k => ({ t: 'del' as const, k })));
                            };
                            const lotteOrderOf = (ri: number) => normOrd(localResult.rowOrderNumbers?.[ri]);
                            const canLotte = !!onLotteReserve && (localResult.rowOrderNumbers?.length ?? 0) > 0;
                            // 실배 줄: 합산 줄은 주문번호가 콤마로 이어져 있어 하나라도 실배면 표시
                            const isRealShipRow = (ri: number) => !!realShipSet?.size &&
                                String(localResult.rowOrderNumbers?.[ri] ?? '').split(/[,\s]+/).some(n => realShipSet.has(normOrd(n)));
                            const toggleLotte = (ri: number) => {
                                const key = lotteOrderOf(ri);
                                if (!key) return;
                                setLottePicked(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
                            };
                            const handleLotteReserve = async () => {
                                if (!onLotteReserve || lottePicked.size === 0) return;
                                const rowsOrd = localResult.rowOrderNumbers || [];
                                const nums = [...lottePicked];
                                const picks = nums.map(key => {
                                    const ri = rowsOrd.findIndex(n => normOrd(n) === key);
                                    return {
                                        key,
                                        orderNumbers: String(rowsOrd[ri] ?? key).split(/[,\s]+/).filter(Boolean),
                                        productName: ri >= 0 && prodCol >= 0 ? String(localResult.rows[ri]?.[prodCol] ?? '').trim() : '',
                                    };
                                });
                                if (!confirm(`${nums.length}건을 사무실에서 롯데택배로 보내도록 예약할까요?\n(발주서에서는 빼지 않아요 — 빼려면 [빼기]를 눌러 주세요. 송장번호는 받아 오면 통합송장의 사무실(롯데)에 저절로 들어가요)`)) return;
                                setLotteBusy(true);
                                setLotteMsg('롯데 예약 요청 중… (그 사업자 크롬 프로필이 열려 있어야 해요)');
                                const ok = await onLotteReserve(picks, companyName, sent => setLotteMsg(`롯데 예약 진행 중 (${sent.length}건)…`));
                                setLotteBusy(false);
                                // 체크는 남겨 둔다 — 바로 [빼기]를 누를 수 있게
                                setLotteMsg(ok ? '✅ 롯데 예약 완료 — 송장번호는 통합송장의 사무실(롯데)에 들어갔어요. 발주서에서 빼려면 [빼기]' : '⛔ 롯데 예약이 안 됐어요 (알림창 내용 확인)');
                            };
                            const handleLotteDrop = () => {
                                const n = lottePicked.size;
                                if (n === 0) return;
                                if (!confirm(`체크한 ${n}건을 이 발주서에서 뺄까요? (정산요약도 그만큼 줄어요)`)) return;
                                lotteRemoveRef.current?.([...lottePicked]);
                                setLottePicked(new Set());
                                setLotteMsg(`체크한 ${n}건을 발주서에서 뺐어요`);
                            };
                            // 타자 칠 때마다 셈하면 "3kg"→"kg"→"1kg" 중간 상태에서 어긋나므로, 칸에 들어갈 때 행을 기억해 두고 나올 때 한 번 셈한다.
                            // 칸에서 나올 때 바뀐 칸을 기록하고 정산요약도 한 번에 옮긴다
                            const startCellEdit = (ri: number, _ci: number) => {
                                previewEditStartRef.current = { ri, row: [...(localResult.rows[ri] || [])] };
                            };
                            const finishCellEdit = (ri: number) => {
                                const start = previewEditStartRef.current;
                                previewEditStartRef.current = null;
                                if (!start || start.ri !== ri) return;
                                const now = localResult.rows[ri] || [];
                                const k = keyOf(ri);
                                const changed: PreviewEdit[] = [];
                                for (let ci = 0; ci < Math.max(now.length, start.row.length); ci++) {
                                    if (String(now[ci] ?? '') !== String(start.row[ci] ?? '')) changed.push({ t: 'set', k, ci, v: String(now[ci] ?? ''), old: String(start.row[ci] ?? '') });
                                }
                                if (!changed.length) return;
                                recordPreviewEdits(changed, false);
                                applyRowSummaryDelta(start.row, now);
                            };
                            // 품목명 칸 ▾: 등록 품목 목록에서 골라 바꾸고 정산요약도 바로 옮긴다
                            const productOptions = [...new Set((Object.values(companyCfg?.products || {}) as ProductPricing[])
                                .map(p => (p.orderFormName || p.displayName || '').trim()).filter(Boolean))]
                                .sort((x, y) => x.localeCompare(y, 'ko'));
                            const pickProduct = (ri: number, name: string) => {
                                if (!name) return;
                                recordPreviewEdits([{ t: 'set', k: keyOf(ri), ci: prodCol, v: name }]);
                            };
                            const removeOrderRow = (ri: number) => {
                                // (11/26 신선담다 허하은: 지운 줄이 발주서 재생성으로 되살아나 발주됨)
                                recordPreviewEdits([{ t: 'del', k: keyOf(ri) }]);
                            };
                            return (
                                <>
                                    <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:'12px', flexShrink:0 }}>
                                        <div>
                                            <div style={{ color:'#fff', fontWeight:800, fontSize:'14px' }}>{companyName} 발주서 미리보기</div>
                                            <div style={{ color:'#71717a', fontSize:'11px', marginTop:'2px' }}>{localResult.fileName} · {localResult.rows.length}건 · 셀을 클릭해 직접 수정할 수 있습니다</div>
                                            {lotteMsg && <div style={{ color: lotteMsg.startsWith('⛔') ? '#f87171' : lotteMsg.startsWith('✅') ? '#34d399' : '#fb923c', fontSize:'11px', marginTop:'2px', fontWeight:700 }}>{lotteMsg}</div>}
                                        </div>
                                        <div style={{ display:'flex', gap:'8px', alignItems:'center' }}>
                                            {canLotte && (
                                                <button
                                                    onClick={handleLotteReserve}
                                                    disabled={lotteBusy || lottePicked.size === 0}
                                                    title="체크한 주문을 사무실에서 롯데택배로 보내요: 그 사업자 프로필의 윙 확장이 롯데에 예약하고 송장번호를 받아 와요"
                                                    style={{ background: lotteBusy || lottePicked.size === 0 ? '#3f3f46' : '#ea580c', color: lotteBusy || lottePicked.size === 0 ? '#a1a1aa' : '#fff', fontWeight:700, fontSize:'11px', padding:'6px 14px', borderRadius:'8px', border:'none', cursor: lotteBusy ? 'wait' : lottePicked.size === 0 ? 'not-allowed' : 'pointer' }}
                                                >
                                                    {lotteBusy ? '롯데 예약 중…' : `🚚 롯데 예약 (${lottePicked.size})`}
                                                </button>
                                            )}
                                            {canLotte && (
                                                <button
                                                    onClick={handleLotteDrop}
                                                    disabled={lottePicked.size === 0}
                                                    title="체크한 주문을 이 발주서에서 빼요 (정산요약도 그만큼 줄어요)"
                                                    style={{ background:'#27272a', color: lottePicked.size === 0 ? '#52525b' : '#fb923c', fontWeight:700, fontSize:'11px', padding:'6px 14px', borderRadius:'8px', border:`1px solid ${lottePicked.size === 0 ? '#3f3f46' : '#ea580c'}`, cursor: lottePicked.size === 0 ? 'not-allowed' : 'pointer' }}
                                                >
                                                    빼기 ({lottePicked.size})
                                                </button>
                                            )}
                                            <button onClick={addOrderRow} style={{ background:'#16a34a', color:'#fff', fontWeight:700, fontSize:'11px', padding:'6px 14px', borderRadius:'8px', border:'none', cursor:'pointer', display:'flex', alignItems:'center', gap:'4px' }}>
                                                <PlusCircleIcon className="w-3.5 h-3.5" /> 행 추가
                                            </button>
                                            <button onClick={handleDownloadOrder} style={{ background:'#6366f1', color:'#fff', fontWeight:700, fontSize:'11px', padding:'6px 14px', borderRadius:'8px', border:'none', cursor:'pointer' }}>
                                                다운로드
                                            </button>
                                            <button onClick={() => setShowOrderPreview(false)} style={{ background:'#27272a', color:'#a1a1aa', fontWeight:700, fontSize:'11px', padding:'6px 14px', borderRadius:'8px', border:'1px solid #3f3f46', cursor:'pointer' }}>
                                                닫기
                                            </button>
                                        </div>
                                    </div>
                                    {(() => {
                                        // 미리보기 작업 내역: 칸 수정은 칸별로 묶고(처음 값 → 지금 값), 추가한 줄은 그 줄 하나로
                                        const edits = previewEditsRef.current;
                                        if (!edits.length) return null;
                                        const added = new Set(edits.filter(e => e.t === 'add').map(e => e.k));
                                        const cur = withRowKeys(localResult);
                                        type Item = { key: string; at: number; text: string; undo: () => void };
                                        const items: Item[] = [];
                                        const cellSeen = new Map<string, Item>();
                                        for (const e of edits) {
                                            if (e.t === 'add') {
                                                const idx = cur.rowKeys!.indexOf(e.k);
                                                const content = idx === -1 ? '(지운 줄)' : (cur.rows[idx] || []).map(c => String(c ?? '').trim()).filter(Boolean).slice(0, 4).join(' · ') || '(빈 줄)';
                                                items.push({ key: `a${e.k}`, at: e.at || 0, text: `➕ 줄 추가: ${content}`, undo: () => undoPreviewAdd(e.k) });
                                            } else if (e.t === 'del') {
                                                if (added.has(e.k)) continue;
                                                items.push({ key: `d${e.k}${e.at}`, at: e.at || 0, text: `🗑 삭제: ${e.name || e.k}`, undo: () => undoPreviewDel(e) });
                                            } else {
                                                if (added.has(e.k)) continue;
                                                const ck = `${e.k}|${e.ci}`;
                                                const prevItem = cellSeen.get(ck);
                                                const label = previewHeaders[e.ci] || `${e.ci + 1}번째 칸`;
                                                const first = edits.find(x => x.t === 'set' && x.k === e.k && x.ci === e.ci) as Extract<PreviewEdit, { t: 'set' }>;
                                                const text = `✏️ ${e.name || first.name || e.k} · ${label}: ${first.old || '(빈칸)'} → ${e.v || '(빈칸)'}`;
                                                if (prevItem) { prevItem.text = text; prevItem.at = e.at || prevItem.at; continue; }
                                                const it: Item = { key: `s${ck}`, at: e.at || 0, text, undo: () => undoPreviewCell(e.k, e.ci) };
                                                cellSeen.set(ck, it);
                                                items.push(it);
                                            }
                                        }
                                        const hhmm = (t: number) => t ? new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
                                        return (
                                            <div style={{ marginBottom:'10px', border:'1px solid #3f3f46', borderRadius:'8px', background:'#0f0f12', flexShrink:0, maxWidth:'720px' }}>
                                                <button onClick={() => setShowPreviewEdits(v => !v)} style={{ width:'100%', textAlign:'left', background:'transparent', border:'none', color:'#fbbf24', fontWeight:800, fontSize:'11px', padding:'6px 10px', cursor:'pointer' }}>
                                                    {showPreviewEdits ? '▾' : '▸'} 미리보기에서 고친 것 {items.length}건 — 발주서가 다시 만들어져도 그대로 남아요
                                                </button>
                                                {showPreviewEdits && (
                                                    <div style={{ maxHeight:'150px', overflowY:'auto', padding:'0 10px 8px' }}>
                                                        {items.map(it => (
                                                            <div key={it.key} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'3px 0', borderTop:'1px solid #1f1f23' }}>
                                                                <button onClick={() => { if (confirm(`이 작업을 원래대로 돌릴까요?\n\n${it.text}`)) it.undo(); }} style={{ flexShrink:0, background:'#27272a', color:'#e4e4e7', fontWeight:700, fontSize:'10px', padding:'2px 8px', borderRadius:'6px', border:'1px solid #52525b', cursor:'pointer' }}>원래대로</button>
                                                                <span style={{ color:'#52525b', fontSize:'10px', flexShrink:0 }}>{hhmm(it.at)}</span>
                                                                <span style={{ color:'#d4d4d8', fontSize:'11px', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }} title={it.text}>{it.text}</span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })()}
                                    <div style={{ overflowX:'auto', overflowY:'auto', flex:1, borderRadius:'8px', border:'1px solid #27272a' }}>
                                        <table style={{ borderCollapse:'collapse', fontSize:'11px', whiteSpace:'nowrap', width:'100%' }}>
                                            <thead>
                                                <tr style={{ background:'#27272a', position:'sticky', top:0 }}>
                                                    {canLotte && <th title="롯데 예약할 주문 체크 (같은 주문의 줄은 함께)" style={{ padding:'6px 8px', color:'#fb923c', fontWeight:700, borderRight:'1px solid #3f3f46', textAlign:'center' }}>롯데</th>}
                                                    <th style={{ padding:'6px 10px', color:'#71717a', fontWeight:700, borderRight:'1px solid #3f3f46', textAlign:'center', minWidth:'32px' }}>#</th>
                                                    {previewHeaders.map((h, i) => (
                                                        <th key={i} style={{ padding:'6px 10px', color:'#a1a1aa', fontWeight:700, borderRight:'1px solid #3f3f46', textAlign:'left', minWidth: i === prodCol ? '280px' : undefined }}>{h}</th>
                                                    ))}
                                                    <th style={{ padding:'6px 10px', color:'#71717a', fontWeight:700, textAlign:'center', minWidth:'32px' }}></th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {localResult.rows.map((row, ri) => (
                                                    <tr key={ri} style={{ borderBottom:'1px solid #27272a', background: lottePicked.has(lotteOrderOf(ri)) ? 'rgba(234,88,12,0.15)' : isRealShipRow(ri) ? 'rgba(168,85,247,0.18)' : ri % 2 === 0 ? 'transparent' : 'rgba(39,39,42,0.4)' }}>
                                                        {canLotte && (
                                                            <td style={{ padding:'5px 8px', textAlign:'center', borderRight:'1px solid #27272a' }}>
                                                                {lotteOrderOf(ri) && (
                                                                    <input type="checkbox" checked={lottePicked.has(lotteOrderOf(ri))} disabled={lotteBusy} onChange={() => toggleLotte(ri)} style={{ accentColor:'#ea580c', cursor:'pointer' }} />
                                                                )}
                                                            </td>
                                                        )}
                                                        <td style={{ padding:'5px 10px', color:'#52525b', textAlign:'center', borderRight:'1px solid #27272a' }}>
                                                            {ri + 1}
                                                            {isRealShipRow(ri) && <span title="실배: 실제로 배송되는 가구매" style={{ marginLeft:'4px', background:'#a855f7', color:'#fff', fontWeight:900, fontSize:'9px', padding:'1px 4px', borderRadius:'4px' }}>실</span>}
                                                        </td>
                                                        {previewHeaders.map((_, ci) => (
                                                            <td key={ci} style={{ padding:0, borderRight:'1px solid #27272a', maxWidth: ci === prodCol ? undefined : '220px', minWidth: ci === prodCol ? '280px' : undefined }}>
                                                                <div style={{ display:'flex', alignItems:'stretch', minWidth: ci === prodCol ? '280px' : undefined }}>
                                                                <input
                                                                    value={row[ci] ?? ''}
                                                                    onChange={e => updateOrderCell(ri, ci, e.target.value)}
                                                                    onFocus={() => startCellEdit(ri, ci)}
                                                                    onBlur={() => finishCellEdit(ri)}
                                                                    style={{ flex:1, minWidth:0, width:'100%', boxSizing:'border-box', background:'transparent', border:'none', outline:'none', color:'#e4e4e7', padding:'5px 10px', fontSize:'11px', fontFamily:'inherit' }}
                                                                />
                                                                {ci === prodCol && productOptions.length > 0 && (
                                                                    <select
                                                                        value=""
                                                                        onChange={e => pickProduct(ri, e.target.value)}
                                                                        title="등록 품목에서 골라 바꾸기"
                                                                        style={{ flexShrink:0, width:'28px', background:'#27272a', border:'none', borderLeft:'1px solid #3f3f46', color:'#a1a1aa', fontSize:'11px', cursor:'pointer', padding:0 }}
                                                                    >
                                                                        <option value="" disabled>등록 품목에서 고르기</option>
                                                                        {productOptions.map(name => <option key={name} value={name}>{name}</option>)}
                                                                    </select>
                                                                )}
                                                                </div>
                                                            </td>
                                                        ))}
                                                        <td style={{ padding:'5px 6px', textAlign:'center' }}>
                                                            <button onClick={() => removeOrderRow(ri)} title="행 삭제" style={{ background:'transparent', border:'none', cursor:'pointer', color:'#ef4444', display:'inline-flex', alignItems:'center' }}>
                                                                <TrashIcon className="w-3.5 h-3.5" />
                                                            </button>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </>
                            );
                        })()}
                    </div>
                </div>,
                document.body
            )}

            {/* 업체 영구 메모 팝업 (발주서 다운로드 전 확인) */}
            {pendingDownloadAction && createPortal(
                <div
                    style={{ position:'fixed', top:0, left:0, right:0, bottom:0, zIndex:99999, display:'flex', alignItems:'center', justifyContent:'center', backgroundColor:'rgba(0,0,0,0.75)' }}
                    onClick={() => setPendingDownloadAction(null)}
                >
                    <div
                        style={{ background:'#1c1c1e', borderRadius:'16px', padding:'28px 28px 20px', maxWidth:'420px', width:'90%', border:'2px solid rgba(251,146,60,0.5)', boxShadow:'0 25px 60px rgba(0,0,0,0.6)' }}
                        onClick={e => e.stopPropagation()}
                    >
                        <div style={{ color:'#fb923c', fontWeight:900, fontSize:'11px', letterSpacing:'0.08em', textTransform:'uppercase', marginBottom:'6px', opacity:0.7 }}>
                            [{companyName}] 업체 메모
                        </div>
                        <pre style={{ color:'#fed7aa', fontSize:'14px', fontWeight:600, whiteSpace:'pre-wrap', lineHeight:1.6, margin:'0 0 20px', fontFamily:'inherit' }}>
                            {sessionMemo}
                        </pre>
                        <div style={{ display:'flex', gap:'10px' }}>
                            <button
                                onClick={() => { const action = pendingDownloadAction; setPendingDownloadAction(null); action(); }}
                                style={{ flex:1, background:'rgba(251,146,60,0.2)', color:'#fb923c', fontWeight:900, fontSize:'12px', padding:'10px', borderRadius:'10px', border:'1px solid rgba(251,146,60,0.4)', cursor:'pointer' }}
                            >
                                확인 후 다운로드
                            </button>
                            <button
                                onClick={() => setPendingDownloadAction(null)}
                                style={{ padding:'10px 18px', color:'#71717a', fontSize:'12px', fontWeight:700, background:'transparent', border:'none', cursor:'pointer' }}
                            >
                                취소
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* 수동발주 선택 모달 */}
            {showManualOrderModal && createPortal(
                <div
                    style={{ position:'fixed', top:0, left:0, right:0, bottom:0, zIndex:99999, display:'flex', alignItems:'center', justifyContent:'center', backgroundColor:'rgba(0,0,0,0.7)' }}
                    onClick={handleManualOrderModalCancel}
                >
                    <div
                        style={{ background:'#27272a', borderRadius:'16px', padding:'24px', maxWidth:'400px', width:'90%', border:'2px solid #f43f5e', boxShadow:'0 25px 50px rgba(0,0,0,0.5)' }}
                        onClick={e => e.stopPropagation()}
                    >
                        <div style={{ color:'#fff', fontWeight:700, fontSize:'14px', marginBottom:'4px' }}>[{companyName}] 수동발주 포함</div>
                        <div style={{ color:'#a1a1aa', fontSize:'11px', marginBottom:'16px' }}>발주서에 포함할 수동발주를 선택하세요</div>
                        <div style={{ maxHeight:'240px', overflowY:'auto', marginBottom:'16px', display:'flex', flexDirection:'column', gap:'6px' }}>
                            {manualOrders.map(o => (
                                <label
                                    key={o.id}
                                    style={{ display:'flex', alignItems:'center', gap:'10px', padding:'10px 12px', borderRadius:'12px', cursor:'pointer', border: modalSelectedIds.has(o.id) ? '1px solid rgba(244,63,94,0.4)' : '1px solid #3f3f46', background: modalSelectedIds.has(o.id) ? 'rgba(244,63,94,0.1)' : 'rgba(63,63,70,0.3)', opacity: modalSelectedIds.has(o.id) ? 1 : 0.6 }}
                                >
                                    <input type="checkbox" checked={modalSelectedIds.has(o.id)} onChange={() => setModalSelectedIds(prev => { const next = new Set(prev); if (next.has(o.id)) next.delete(o.id); else next.add(o.id); return next; })} style={{ width:'16px', height:'16px', accentColor:'#f43f5e', cursor:'pointer', flexShrink:0 }} />
                                    <div style={{ display:'flex', flexDirection:'column', minWidth:0 }}>
                                        <span style={{ fontSize:'12px', fontWeight:700, color:'#fff' }}>{o.recipientName}</span>
                                        <span style={{ fontSize:'10px', color:'#a1a1aa' }}>{o.productName} x{o.qty}</span>
                                    </div>
                                </label>
                            ))}
                        </div>
                        <div style={{ display:'flex', gap:'8px' }}>
                            <button onClick={handleManualOrderModalConfirm} style={{ flex:1, background:'#f43f5e', color:'#fff', fontWeight:700, fontSize:'12px', padding:'10px', borderRadius:'12px', border:'none', cursor:'pointer' }}>
                                {modalSelectedIds.size}건 포함
                            </button>
                            <button onClick={handleManualOrderModalCancel} style={{ padding:'10px 16px', color:'#a1a1aa', fontSize:'12px', fontWeight:700, background:'transparent', border:'none', cursor:'pointer' }}>
                                제외
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </>
    );
};

export default CompanyWorkstationRow;
