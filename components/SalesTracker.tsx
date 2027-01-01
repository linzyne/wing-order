import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { useSalesTracker, importMultipleWorkLogs } from '../hooks/useSalesTracker';
import { usePricingConfig, useDepositLedger, useSettlementMap } from '../hooks/useFirestore';
import CsEntryModal, { type CsDraft, resolveOrderRowFields, refineOrderRowFieldsByValue, normalizeForSearch, buildCsDraft, buildCsDraftFromRecord, deleteCsRecord } from './CsEntryModal';
import { CS_SAVED_EVENT, setDepositLedgerBalance, subscribeDeliveryOrderMap, mergeDeliveryOrderMap, clearDeliveryOrderMap, upsertDailySales, type DeliveryOrderMap } from '../services/firestoreService';
import QuarterlyOrderAmount from './QuarterlyOrderAmount';
import { TrashIcon, ArrowDownTrayIcon, ChevronDownIcon, ChevronUpIcon, UploadIcon } from './icons';
import type { DepositRecord, MarginRecord, ExpenseRecord, SalesRecord, CompanyConfig, ReturnRecord, CsRecord, ExcludedOrder } from '../types';
import { getBusinessInfo, getCsVendorStatus, getCsCustomerStatus, isCsFullyCompleted } from '../types';

declare var XLSX: any;

type ViewMode = 'settlement' | 'orders' | 'invoices' | 'margin' | 'returns' | 'cs' | 'trend' | 'fake';
type DateMode = 'month' | 'range';

// 연도 선택 목록의 시작 연도. 월 데이터는 고를 때 불러오므로, 불러온 데이터만으로 목록을 만들면 해가 바뀔 때 작년이 사라진다.
const FIRST_SALES_YEAR = 2025;

// 판매추이 그래프용 8색 카테고리 팔레트 (다크모드 고정 순서, CVD 검증됨)
const TREND_PALETTE = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'];
const TREND_OTHER_COLOR = '#898781';

type TrendSeries = { key: string; label: string; color: string; values: number[] };

// 가구매(자가구매) 비용 = 기본비 1,000원 + 배송비 2,300원(고정) + 판매수수료(판매가의 12%)
// 공급사 발주가 없어 매출은 없고 비용만 발생 → 마진은 항상 역마진(음수).
const FAKE_PURCHASE_BASE_FEE = 1000;
const FAKE_PURCHASE_SHIPPING_FEE = 2300;
const SALES_COMMISSION_RATE = 0.12;

/** 가구매 1건의 역마진(음수). 판매가를 못 찾으면 undefined */
const fakePurchaseMargin = (sellingPrice: number | undefined, qty: number): number | undefined => {
  if (typeof sellingPrice !== 'number' || sellingPrice <= 0) return undefined;
  const commission = Math.round(sellingPrice * qty * SALES_COMMISSION_RATE);
  return -(FAKE_PURCHASE_BASE_FEE + FAKE_PURCHASE_SHIPPING_FEE + commission);
};

/** 주문번호/묶음배송번호 등 숫자 식별자를 매칭용 문자열로 정규화 (지수표기 복원 + 숫자만) */
const normNum = (v: any): string => {
  if (v == null) return '';
  let s = String(v).trim();
  if (/e\+?\d+$/i.test(s)) { const n = Number(s); if (Number.isFinite(n)) s = n.toFixed(0); }
  s = s.replace(/\.\d+$/, ''); // 엑셀이 숫자로 저장해 생긴 소수부 제거
  return s.replace(/[^0-9]/g, '');
};

/** 한 발주 행의 묶음배송번호/주문번호를 확정한다.
 *  저장값(2026-09-02 이후 발주서) 우선 → 물리 행 파싱값 → 배달완료 매핑표 조회 순.
 *  발주내역 표와 날짜별 정산 요약이 같은 결과를 쓰도록 공용으로 뺐다. */
const resolveOrderIds = (
  item: { row?: any[]; orderNumber?: string; bundleNumber?: string; fake?: boolean },
  rowParsed: string,
  deliveryOrderMap: Record<string, string>,
): { bundleNo: string; orderNo: string; orderNoFromMap: boolean } => {
  let bundleNo = normNum(item.bundleNumber) || (rowParsed.length >= 15 ? rowParsed : '');
  let orderNo = normNum(item.orderNumber) || (rowParsed && rowParsed.length < 15 ? rowParsed : '');
  // 묶음배송번호를 아직 모르면 행 전체 셀에서 매핑표에 있는 값 탐색 (주문번호 열이 파싱 안 되는 업체)
  if (!bundleNo && !item.fake && Array.isArray(item.row)) {
    for (const c of item.row) { const n = normNum(c); if (n && deliveryOrderMap[n]) { bundleNo = n; break; } }
  }
  // 주문번호를 아직 모르면 묶음배송번호로 매핑표 조회
  let orderNoFromMap = false;
  if (!orderNo && bundleNo && deliveryOrderMap[bundleNo]) { orderNo = deliveryOrderMap[bundleNo]; orderNoFromMap = true; }
  return { bundleNo, orderNo, orderNoFromMap };
};

const EMPTY_PRICING_CONFIG = {};
/** 행 필드 해석(업체별 헤더 추측 + 값 기반 보정)은 비싸서, 검색어를 칠 때마다 날짜별 정산 요약을
 *  다시 계산해도 같은 행은 한 번만 해석하도록 캐시한다. (품목 설정이 바뀌면 자동으로 새 캐시) */
const orderRowFieldsCache = new WeakMap<object, WeakMap<object, ReturnType<typeof resolveOrderRowFields>>>();
const resolveOrderRowFieldsCached = (item: any, pricingConfig: any): ReturnType<typeof resolveOrderRowFields> => {
  if (item.fields) return item.fields;
  const cfg: object = pricingConfig || EMPTY_PRICING_CONFIG;
  let per = orderRowFieldsCache.get(cfg);
  if (!per) { per = new WeakMap(); orderRowFieldsCache.set(cfg, per); }
  const hit = per.get(item);
  if (hit) return hit;
  const f = refineOrderRowFieldsByValue(
    resolveOrderRowFields(item.company, item.row, pricingConfig), item.row, pricingConfig?.[item.company], item.company,
  );
  per.set(item, f);
  return f;
};

/** 정산완료 대조용 주문번호 키. 저장된 원본 주문번호 우선(autoConsolidate 합산주문은 콤마 다중) */
const settleKeysOf = (orderNumber: string | undefined, resolvedOrderNo: string): string[] =>
  orderNumber
    ? String(orderNumber).split(/[,\s]+/).map(normNum).filter(Boolean)
    : (resolvedOrderNo ? [resolvedOrderNo] : []);

/** 업체 설정에서 발주서명 또는 표시명이 일치하는 품목을 찾는다 */
const findProductByName = (config: CompanyConfig | undefined, productName: string): any =>
  Object.values(config?.products || {}).find(
    (p: any) => p.orderFormName === productName || p.displayName === productName
  );

// 깔끔한 축 눈금 최댓값 계산 (1/2/5 * 10^n 단위로 반올림)
const niceMax = (max: number): number => {
  if (max <= 0) return 1;
  const exp = Math.floor(Math.log10(max));
  const base = Math.pow(10, exp);
  const frac = max / base;
  const niceFrac = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return niceFrac * base;
};

const addDays = (d: string, n: number): string => {
  const dt = new Date(`${d}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
};

// 주말 몰림 완화(그래프 전용): 토/일에는 발주서를 만들지 않아 그 며칠치가 다음 영업일(월요일,
// 늦으면 화요일)에 한꺼번에 찍힌다. 토요일부터 화요일까지 훑어 값이 0이다가 처음 값이 잡히는
// 날을 찾으면, 그 값을 토요일부터 그 날까지 균등 분배해서 보여준다. 실제로 주말에 데이터가
// 있으면 건드리지 않는다. 원본 데이터/테이블은 그대로 유지.
const splitWeekendBacklog = (dates: string[], series: TrendSeries[]): { dates: string[]; series: TrendSeries[] } => {
  if (dates.length === 0) return { dates, series };
  const dateIdx = new Map(dates.map((d, i) => [d, i]));
  const minDate = dates[0];
  const maxDate = dates[dates.length - 1];

  const saturdays: string[] = [];
  for (let d = minDate; d <= maxDate; d = addDays(d, 1)) {
    if (new Date(`${d}T00:00:00Z`).getUTCDay() === 6) saturdays.push(d);
  }
  if (saturdays.length === 0) return { dates, series };

  const overridesBySeries = new Map<string, Map<string, number>>();
  const extraDates = new Set<string>();

  series.forEach(s => {
    const valAt = (d: string): number => {
      const idx = dateIdx.get(d);
      return idx !== undefined ? (s.values[idx] || 0) : 0;
    };
    const overrides = new Map<string, number>();
    saturdays.forEach(sat => {
      const candidates = [sat, addDays(sat, 1), addDays(sat, 2), addDays(sat, 3)]; // 토, 일, 월, 화
      const absorbIdx = candidates.findIndex(d => valAt(d) !== 0);
      if (absorbIdx <= 0) return; // 토요일 자체에 값이 있거나(분할 불필요), 화요일까지도 전부 0(모를 일)
      const runDates = candidates.slice(0, absorbIdx + 1);
      const share = Math.round((valAt(candidates[absorbIdx]) / runDates.length) * 10) / 10;
      runDates.forEach(d => {
        overrides.set(d, share);
        if (!dateIdx.has(d)) extraDates.add(d);
      });
    });
    if (overrides.size > 0) overridesBySeries.set(s.key, overrides);
  });

  if (overridesBySeries.size === 0) return { dates, series };

  const newDates = Array.from(new Set([...dates, ...extraDates])).sort();
  const newSeries = series.map(s => {
    const overrides = overridesBySeries.get(s.key);
    return {
      ...s,
      values: newDates.map(d => {
        if (overrides?.has(d)) return overrides.get(d)!;
        const idx = dateIdx.get(d);
        return idx !== undefined ? s.values[idx] : 0;
      }),
    };
  });

  return { dates: newDates, series: newSeries };
};

const TrendLineChart: React.FC<{
  series: TrendSeries[];
  dates: string[];
  hiddenKeys: Set<string>;
  onToggleKey: (key: string) => void;
  formatVal: (v: number) => string;
}> = ({ series: rawSeries, dates: rawDates, hiddenKeys, onToggleKey, formatVal }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const { dates, series } = useMemo(() => splitWeekendBacklog(rawDates, rawSeries), [rawDates, rawSeries]);

  const visibleSeries = series.filter(s => !hiddenKeys.has(s.key));

  const PAD_L = 52, PAD_R = 16, PAD_T = 16, PAD_B = 28;
  const H = 300;
  const stepW = 44;
  const W = Math.max(560, dates.length * stepW) ;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const maxVal = niceMax(Math.max(1, ...visibleSeries.flatMap(s => s.values)));
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(maxVal * f));

  const xAt = (i: number) => dates.length <= 1 ? PAD_L + plotW / 2 : PAD_L + (plotW * i) / (dates.length - 1);
  const yAt = (v: number) => PAD_T + plotH - (plotH * v) / maxVal;

  // 날짜 라벨은 겹치지 않도록 일정 간격으로만 표시
  const labelEvery = Math.max(1, Math.ceil((dates.length * 30) / plotW));

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || dates.length === 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const ratio = dates.length <= 1 ? 0 : (relX - PAD_L) / plotW;
    const idx = Math.round(ratio * (dates.length - 1));
    setHoverIdx(Math.min(dates.length - 1, Math.max(0, idx)));
  };

  if (dates.length === 0 || series.length === 0) {
    return <p className="text-zinc-600 text-sm py-8 text-center">데이터 없음</p>;
  }

  const hovered = hoverIdx !== null;
  const tooltipItems = hovered
    ? visibleSeries.map(s => ({ ...s, value: s.values[hoverIdx!] })).sort((a, b) => b.value - a.value)
    : [];
  // 툴팁이 오른쪽 경계를 넘어가지 않도록 위치 보정
  const tooltipLeftPct = hoverIdx !== null ? Math.min(78, Math.max(2, (xAt(hoverIdx) / W) * 100)) : 0;

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto relative">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          width={W}
          className="block"
          onMouseMove={handleMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* 그리드라인 + Y축 눈금 */}
          {yTicks.map((t, i) => (
            <g key={i}>
              <line x1={PAD_L} x2={W - PAD_R} y1={yAt(t)} y2={yAt(t)} stroke="#2c2c2a" strokeWidth={1} />
              <text x={PAD_L - 8} y={yAt(t)} textAnchor="end" dominantBaseline="middle" fontSize={10} fill="#898781">
                {t.toLocaleString()}
              </text>
            </g>
          ))}
          {/* X축 베이스라인 */}
          <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + plotH} y2={PAD_T + plotH} stroke="#383835" strokeWidth={1} />
          {/* X축 날짜 라벨 (주말은 빨간색) */}
          {dates.map((d, i) => {
            if (i % labelEvery !== 0) return null;
            const dow = new Date(d).getUTCDay();
            const isWeekend = dow === 0 || dow === 6;
            return (
              <text key={d} x={xAt(i)} y={H - 8} textAnchor="middle" fontSize={10} fill={isWeekend ? '#fb7185' : '#898781'}>
                {parseInt(d.slice(8))}
              </text>
            );
          })}
          {/* 호버 크로스헤어 */}
          {hoverIdx !== null && (
            <line x1={xAt(hoverIdx)} x2={xAt(hoverIdx)} y1={PAD_T} y2={PAD_T + plotH} stroke="#52514e" strokeWidth={1} strokeDasharray="3,3" />
          )}
          {/* 라인 */}
          {visibleSeries.map(s => (
            <path
              key={s.key}
              d={s.values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i)},${yAt(v)}`).join(' ')}
              fill="none"
              stroke={s.color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {/* 호버 위치 점 (surface 링 포함) */}
          {hoverIdx !== null && visibleSeries.map(s => (
            <circle key={s.key} cx={xAt(hoverIdx)} cy={yAt(s.values[hoverIdx!])} r={4} fill={s.color} stroke="#09090b" strokeWidth={2} />
          ))}
        </svg>

        {/* 툴팁 */}
        {hoverIdx !== null && tooltipItems.length > 0 && (
          <div
            className="absolute top-2 bg-zinc-900 border border-zinc-700 rounded-lg shadow-xl px-3 py-2 text-xs pointer-events-none z-20 min-w-[140px]"
            style={{ left: `${tooltipLeftPct}%` }}
          >
            <div className="text-zinc-400 font-bold mb-1.5 border-b border-zinc-700 pb-1">{dates[hoverIdx]}</div>
            <div className="space-y-1">
              {tooltipItems.map(item => (
                <div key={item.key} className="flex items-center gap-2 justify-between">
                  <span className="flex items-center gap-1.5 text-zinc-300 truncate max-w-[140px]">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                    {item.label}
                  </span>
                  <span className="text-zinc-100 font-semibold tabular-nums">{formatVal(item.value) || '0'}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 범례 (클릭하여 표시/숨김 토글) */}
      <div className="flex flex-wrap gap-2">
        {series.map(s => {
          const isHidden = hiddenKeys.has(s.key);
          return (
            <button
              key={s.key}
              onClick={() => onToggleKey(s.key)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${isHidden ? 'bg-zinc-900 text-zinc-600' : 'bg-zinc-800 text-zinc-300'}`}
            >
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: isHidden ? '#52514e' : s.color }} />
              <span className={isHidden ? 'line-through' : ''}>{s.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

const SalesTracker: React.FC<{ isActive?: boolean; businessId?: string; refreshTrigger?: { date: string; n: number }; onCompanyRecordChanged?: (date: string) => void }> = ({ isActive, businessId, refreshTrigger, onCompanyRecordChanged }) => {
  const businessPrefix = businessId ? (getBusinessInfo(businessId)?.shortName || businessId) : '';
  const { salesHistory, load, loadMonth, refresh, refreshDate, remove } = useSalesTracker(businessId);
  const { config: pricingConfig } = usePricingConfig(businessId);
  const depositLedger = useDepositLedger(businessId);
  const settlementMap = useSettlementMap(!!isActive); // 쿠팡 정산완료 매핑 (전역) — 매출현황 탭 볼 때만 구독
  // 인라인 수정 시 onSnapshot 반영 전까지 쓸 낙관적 오버라이드 { "업체 날짜": 잔액 }
  const [depositEdits, setDepositEdits] = useState<Record<string, number>>({});
  const [editingDepositKey, setEditingDepositKey] = useState<string | null>(null);
  const [editingDepositValue, setEditingDepositValue] = useState<string>('');

  const getDepositBalance = useCallback((company: string, date: string): number | undefined => {
    const k = `${company} ${date}`;
    if (depositEdits[k] !== undefined) return depositEdits[k];
    return depositLedger[company]?.[date];
  }, [depositEdits, depositLedger]);

  const saveDepositBalance = useCallback(async (company: string, date: string, value: number) => {
    const k = `${company} ${date}`;
    setDepositEdits(prev => ({ ...prev, [k]: value }));
    try {
      await setDepositLedgerBalance(company, date, value, businessId);
    } catch (e) {
      console.error('[예수금] 잔액 수정 실패:', e);
    }
  }, [businessId]);

  // 탭 최초 활성화 시 현재 월 로드
  useEffect(() => {
    if (isActive) load();
  }, [isActive, load]);

  // 기록 저장/삭제 후 해당 날짜 1건만 갱신
  useEffect(() => {
    if (refreshTrigger) refreshDate(refreshTrigger.date);
  }, [refreshTrigger?.n]);

  // 통합CS현황 등 다른 화면에서 이 사업자의 CS를 접수했을 때도 반영되도록 갱신
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.businessId === businessId && detail?.date) refreshDate(detail.date);
    };
    window.addEventListener(CS_SAVED_EVENT, handler);
    return () => window.removeEventListener(CS_SAVED_EVENT, handler);
  }, [businessId, refreshDate]);

  // 배달완료 → 주문번호 매핑 (쿠팡 정산 대조 1단계): 발주내역 예전 기록의 묶음배송번호로 실제 주문번호를 채운다
  const [deliveryOrderMap, setDeliveryOrderMap] = useState<DeliveryOrderMap>({});
  useEffect(() => {
    if (!isActive) return; // 매출현황 탭 볼 때만 구독 (사업자마다 SalesTracker가 항상 마운트됨)
    return subscribeDeliveryOrderMap(setDeliveryOrderMap, businessId);
  }, [isActive, businessId]);
  const [deliveryUploadStatus, setDeliveryUploadStatus] = useState<string | null>(null);
  const [isUploadingDelivery, setIsUploadingDelivery] = useState(false);
  const deliveryFileRef = useRef<HTMLInputElement>(null);

  const [viewMode, setViewMode] = useState<ViewMode>('settlement');
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set());
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 발주/송장 검색
  const [orderSearch, setOrderSearch] = useState('');
  const [invoiceSearch, setInvoiceSearch] = useState('');

  // CS 접수
  const [csDraft, setCsDraft] = useState<CsDraft | null>(null);
  const [editingCs, setEditingCs] = useState<{ date: string; record: CsRecord } | null>(null);
  const [deletingCsKey, setDeletingCsKey] = useState<string | null>(null);

  // 판매추이
  const [trendDays, setTrendDays] = useState(14);
  const [trendMetric, setTrendMetric] = useState<'count' | 'totalPrice' | 'margin'>('count');
  const [trendCompany, setTrendCompany] = useState<string>('');
  const [trendViewType, setTrendViewType] = useState<'table' | 'graph' | 'hourly'>('table');
  const [trendHourProduct, setTrendHourProduct] = useState<string>(''); // 시간대 보기 품목 ('' = 전체)
  const [trendHiddenKeys, setTrendHiddenKeys] = useState<Set<string>>(new Set());

  // 업체별정산 선택 업체
  const [settlementCompany, setSettlementCompany] = useState<string>('');

  const now = new Date();
  const [selectedYear, setSelectedYear] = useState(now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth() + 1);

  // 날짜 범위 모드
  const [dateMode, setDateMode] = useState<DateMode>('month');
  const [showQuarterly, setShowQuarterly] = useState(false); // 사업자별 분기 발주금액 표
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const [rangeStart, setRangeStart] = useState(todayStr.slice(0, 8) + '01');
  const [rangeEnd, setRangeEnd] = useState(todayStr);

  const selectedYearMonth = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;

  // 월 이동 시 해당 월 데이터 로드 (캐시 있으면 스킵)
  useEffect(() => {
    loadMonth(selectedYearMonth);
  }, [selectedYearMonth, loadMonth]);

  // 기간 조회 시 기간에 걸친 월을 모두 로드 (연도를 타이핑하는 중의 0002년 같은 값은 무시)
  useEffect(() => {
    if (dateMode !== 'range' || rangeStart < `${FIRST_SALES_YEAR}-01-01` || !rangeEnd) return;
    const end = rangeEnd < todayStr ? rangeEnd.slice(0, 7) : todayStr.slice(0, 7);
    let ym = rangeStart.slice(0, 7);
    while (ym <= end) {
      loadMonth(ym);
      const [y, m] = ym.split('-').map(Number);
      ym = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
  }, [dateMode, rangeStart, rangeEnd, todayStr, loadMonth]);


  const availableYears = useMemo(() => {
    const years = new Set<number>();
    salesHistory.forEach(d => years.add(parseInt(d.date.slice(0, 4))));
    for (let y = FIRST_SALES_YEAR; y <= now.getFullYear(); y++) years.add(y);
    return Array.from(years).sort((a, b) => b - a);
  }, [salesHistory]);

  const availableMonthsForYear = useMemo(() => {
    const months = new Set<number>();
    salesHistory.forEach(d => {
      if (d.date.startsWith(String(selectedYear))) {
        months.add(parseInt(d.date.slice(5, 7)));
      }
    });
    // 아직 안 불러온 지난 달도 고를 수 있게 밝게 표시 (흐린 건 오지 않은 달만)
    const lastMonth = selectedYear < now.getFullYear() ? 12 : now.getMonth() + 1;
    for (let m = 1; m <= lastMonth; m++) months.add(m);
    return Array.from(months).sort((a, b) => a - b);
  }, [salesHistory, selectedYear]);

  const filteredHistory = useMemo(() => {
    if (dateMode === 'range') {
      return salesHistory.filter(d => d.date >= rangeStart && d.date <= rangeEnd);
    }
    return salesHistory.filter(d => d.date.startsWith(selectedYearMonth));
  }, [salesHistory, dateMode, selectedYearMonth, rangeStart, rangeEnd]);

  const allRecords = useMemo(() => filteredHistory.flatMap(d => d.records), [filteredHistory]);

  // 발주 데이터 합산 (companyOrderRows 우선, 없으면 flat orderRows 폴백)
  // 업체명을 행별로 같이 들고 있어야 CS 접수 시 그 업체의 헤더 구조/등록상품을 조회할 수 있음
  const allOrderRows = useMemo(() => {
    type OrderRowItem = {
      company: string;
      row: any[];
      orderNumber: string;
      bundleNumber?: string; // 저장된 묶음배송번호 (2026-09-02 이후 발주서)
      storedRecipientName?: string; // 저장된 수취인 이름 (2026-09-03 이후 발주서) — 발주양식에 이름 칸이 없어도 보존됨
      fake?: boolean; // 가구매 명단 매칭으로 발주서에서 제외된 주문 (공급사 발주 X, 기록용)
      fields?: ReturnType<typeof resolveOrderRowFields>;
    };
    const rows: { date: string; data: OrderRowItem[] }[] = [];
    filteredHistory.forEach(d => {
      let data: OrderRowItem[];
      if (d.companyOrderRows) {
        data = [];
        Object.entries(d.companyOrderRows).forEach(([company, companyRows]) => {
          // companyOrderNumbers[company]는 companyOrderRows[company]와 동일한 순서/길이의 원본 주문번호 목록
          const nums = d.companyOrderNumbers?.[company] || [];
          const bnums = d.companyBundleNumbers?.[company] || [];
          const rnames = d.companyRecipientNames?.[company] || [];
          (companyRows as any[][]).forEach((row, i) => data.push({ company, row, orderNumber: nums[i] || '', bundleNumber: bnums[i] || '', storedRecipientName: rnames[i] || '' }));
        });
      } else {
        data = (d.orderRows || []).map(row => ({ company: '', row, orderNumber: '' }));
      }
      // 가구매 건도 발주내역에 함께 표시 (원본 행이 없으므로 저장된 필드로 직접 구성)
      (d.fakeOrderRecords || []).forEach(f => data.push({
        company: f.companyName || '',
        row: [],
        orderNumber: f.orderNumber || '',
        fake: true,
        fields: {
          orderNumber: f.orderNumber || '',
          recipientName: f.recipientName || '',
          productName: f.productName || '',
          qty: f.qty || 1,
          deliveryMessage: '',
          recipientPhone: f.phone || '',
          recipientAddress: '',
          recipientZipcode: '',
        },
      }));
      if (data.length > 0) rows.push({ date: d.date, data });
    });
    return rows;
  }, [filteredHistory]);

  // 송장 데이터 합산 (companyInvoiceRows 우선, 없으면 flat invoiceRows 폴백)
  const allInvoiceRows = useMemo(() => {
    const rows: { date: string; data: any[][] }[] = [];
    filteredHistory.forEach(d => {
      const data = d.companyInvoiceRows
        ? Object.values(d.companyInvoiceRows).flat()
        : d.invoiceRows || [];
      if (data.length > 0) rows.push({ date: d.date, data });
    });
    return rows;
  }, [filteredHistory]);

  // 발주 검색 필터링 (이름, 주문번호 등 행 내 아무 셀이나 일치하면 검색됨)
  const filteredOrderRows = useMemo(() => {
    // 한글 NFD/NFC 혼용과 공백 차이로 이름 검색이 헛돌지 않도록 양쪽 다 정규화해서 비교
    const q = normalizeForSearch(orderSearch);
    if (!q) return allOrderRows;
    const hit = (v: any) => v != null && normalizeForSearch(v).includes(q);
    return allOrderRows
      .map(({ date, data }) => ({
        date,
        data: data.filter(({ row, orderNumber, storedRecipientName, fields }) =>
          hit(orderNumber) ||
          hit(storedRecipientName) ||
          (orderNumber && hit(deliveryOrderMap[normNum(orderNumber)])) ||
          row.some((cell: any) => hit(cell)) ||
          row.some((cell: any) => hit(deliveryOrderMap[normNum(cell)])) ||
          (fields && Object.values(fields).some(v => hit(v)))),
      }))
      .filter(({ data }) => data.length > 0);
  }, [allOrderRows, orderSearch, deliveryOrderMap]);

  // 날짜별 정산 대조 요약 (총건수 / 정산완료 / 미정산 / 순이익) — 발주내역 날짜 헤더에 표기.
  // 표 안의 정산금액 칸과 같은 규칙: 가구매 제외, 같은 주문번호는 1건.
  // 정산금액은 주문 전체 기준이므로 순이익도 그 주문에 속한 모든 행의 공급가를 더해서 뺀다.
  const settlementSummaryByDate = useMemo(() => {
    type DateSettlement = { total: number; settled: number; unsettled: number; netProfit?: number; supplyByKey: Record<string, number> };
    const out: Record<string, DateSettlement> = {};
    if (Object.keys(settlementMap).length === 0) return out;
    filteredOrderRows.forEach(({ date, data }) => {
      const seen = new Set<string>();
      const amountByKey: Record<string, number> = {};
      const supplyByKey: Record<string, number> = {};
      let settled = 0;
      let unsettled = 0;
      data.forEach(item => {
        if (item.fake) return; // 가구매는 쿠팡 정산 대상이 아님
        // 저장된 원본 주문번호가 있으면 행 필드 해석 없이 바로 조회 (예전 기록만 무거운 경로)
        const f = item.orderNumber ? null : resolveOrderRowFieldsCached(item, pricingConfig);
        const keys = item.orderNumber
          ? settleKeysOf(item.orderNumber, '')
          : settleKeysOf('', resolveOrderIds(item, normNum(f!.orderNumber), deliveryOrderMap).orderNo);
        const key = keys.join(',');
        let amount: number | undefined;
        for (const k of keys) { const v = settlementMap[k]; if (v != null) amount = (amount || 0) + v; }
        // 공급가는 같은 주문의 모든 행을 더한다 (한 주문에 품목이 여러 개면 행이 나뉘어 있음)
        if (key) {
          const fields = f ?? resolveOrderRowFieldsCached(item, pricingConfig);
          const p = findProductByName(pricingConfig?.[item.company], fields.productName);
          if (typeof p?.supplyPrice === 'number') supplyByKey[key] = (supplyByKey[key] || 0) + p.supplyPrice * fields.qty;
          if (seen.has(key)) return; // 표에서 "↑ 합산"으로 표기되는 행
          seen.add(key);
        }
        if (amount != null) { settled++; if (key) amountByKey[key] = amount; }
        else unsettled++;
      });
      // 순이익 = Σ정산금액 − Σ공급가 (공급가를 못 찾은 주문은 빼고 계산)
      let net = 0;
      let netKnown = false;
      Object.entries(amountByKey).forEach(([key, amt]) => {
        const sup = supplyByKey[key];
        if (typeof sup === 'number') { net += amt - sup; netKnown = true; }
      });
      out[date] = { total: settled + unsettled, settled, unsettled, netProfit: netKnown ? net : undefined, supplyByKey };
    });
    return out;
  }, [filteredOrderRows, settlementMap, deliveryOrderMap, pricingConfig]);

  // 발주내역 목록 맨 위에 띄우는 기간 합계 (날짜별 요약을 그대로 더한다)
  const orderPeriodTotals = useMemo(() => {
    let rows = 0, total = 0, settled = 0, unsettled = 0, net = 0;
    let netKnown = false;
    filteredOrderRows.forEach(({ date, data }) => {
      rows += data.length;
      const sum = settlementSummaryByDate[date];
      if (!sum) return;
      total += sum.total;
      settled += sum.settled;
      unsettled += sum.unsettled;
      if (typeof sum.netProfit === 'number') { net += sum.netProfit; netKnown = true; }
    });
    return { rows, total, settled, unsettled, netProfit: netKnown ? net : undefined };
  }, [filteredOrderRows, settlementSummaryByDate]);

  // 송장 검색 필터링
  const filteredInvoiceRows = useMemo(() => {
    const q = invoiceSearch.trim().toLowerCase();
    if (!q) return allInvoiceRows;
    return allInvoiceRows
      .map(({ date, data }) => ({
        date,
        data: data.filter(row => row.some((cell: any) => cell != null && String(cell).toLowerCase().includes(q))),
      }))
      .filter(({ data }) => data.length > 0);
  }, [allInvoiceRows, invoiceSearch]);

  // 입금 데이터 합산
  const allDepositData = useMemo(() => {
    const records: (DepositRecord & { date: string })[] = [];
    let total = 0;
    filteredHistory.forEach(d => {
      if (d.depositRecords) {
        d.depositRecords.forEach(r => records.push({ ...r, date: d.date }));
      }
      if (d.depositTotal) total += d.depositTotal;
    });
    if (total === 0) total = records.reduce((s, r) => s + r.amount, 0);
    return { records, total };
  }, [filteredHistory]);

  // 마진 데이터 합산
  const allMarginData = useMemo(() => {
    const records: (MarginRecord & { date: string })[] = [];
    let total = 0;
    filteredHistory.forEach(d => {
      if (d.marginRecords) {
        d.marginRecords.forEach(r => records.push({ ...r, date: d.date }));
      }
      if (d.marginTotal) total += d.marginTotal;
    });
    if (total === 0) total = records.reduce((s, r) => s + r.totalMargin, 0);
    return { records, total };
  }, [filteredHistory]);

  // 정산요약 추가/차감(sessionAdjustments)에서 생성된 항목인지 판별.
  // isAdjustment 플래그가 없는 과거 저장분은 margin 필드가 아예 없다는 점으로 구분한다
  // (실제 판매 레코드는 항상 margin을 0 이상의 값으로 채워 저장하기 때문).
  const isAdjustmentRecord = (r: SalesRecord) => r.isAdjustment === true || r.margin === undefined;

  // 반품 데이터 합산 (정산요약 추가/차감 항목도 여기에만 노출 — 판매추이에서는 제외)
  const allReturnData = useMemo(() => {
    const records: (ReturnRecord & { date: string; isAdjustment?: boolean })[] = [];
    filteredHistory.forEach(d => {
      if (d.returnRecords) {
        d.returnRecords.forEach(r => records.push({ ...r, date: d.date }));
      }
      d.records.forEach(r => {
        if (!isAdjustmentRecord(r)) return;
        records.push({
          date: d.date,
          company: r.company,
          productKey: '',
          productName: '',
          count: r.count,
          marginPerUnit: r.supplyPrice,
          totalMargin: r.totalPrice,
          memo: r.product,
          isAdjustment: true,
        });
      });
    });
    const total = records.reduce((s, r) => s + r.totalMargin, 0);
    return { records, total };
  }, [filteredHistory]);

  // 가구매 명단과 매칭되어 제외된 주문 합산 (기간 필터 기준 — 가구매 탭 목록용)
  // _idx: 삭제 시 원본 DailySales.fakeOrderRecords 배열에서의 위치 (spread로 참조가 바뀌어 indexOf를 못 쓰므로 별도 보관)
  const allFakeOrderData = useMemo(() => {
    const records: (ExcludedOrder & { date: string; _idx: number })[] = [];
    filteredHistory.forEach(d => {
      (d.fakeOrderRecords || []).forEach((r, idx) => records.push({ ...r, date: d.date, _idx: idx }));
    });
    return records;
  }, [filteredHistory]);

  // CS 데이터 합산 (기간 필터 기준 — CS 탭 목록용)
  const allCsData = useMemo(() => {
    const records: (CsRecord & { date: string })[] = [];
    filteredHistory.forEach(d => {
      (d.csRecords || []).forEach(r => records.push({ ...r, date: d.date }));
    });
    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [filteredHistory]);

  // 주문번호 → 미완료 CS 매핑 (발주내역 뱃지용, 기간 필터와 무관하게 전체 이력 대상)
  const openCsByOrderNumber = useMemo(() => {
    const map = new Map<string, CsRecord>();
    salesHistory.forEach(d => {
      (d.csRecords || []).forEach(r => {
        if (!isCsFullyCompleted(r)) map.set(r.orderNumber, r);
      });
    });
    return map;
  }, [salesHistory]);

  const handleDeleteReturn = async (date: string, index: number) => {
    const existing = salesHistory.find(d => d.date === date);
    if (!existing || !existing.returnRecords) return;
    const updatedReturns = existing.returnRecords.filter((_, i) => i !== index);
    const updatedReturnTotal = updatedReturns.reduce((s, r) => s + r.totalMargin, 0);
    const { upsertDailySales } = await import('../services/firestoreService');
    await upsertDailySales({ ...existing, returnRecords: updatedReturns.length > 0 ? updatedReturns : undefined, returnTotal: updatedReturnTotal || undefined }, businessId);
    await refreshDate(date);
  };

  const handleDeleteFakeOrder = async (date: string, index: number) => {
    const existing = salesHistory.find(d => d.date === date);
    if (!existing || !existing.fakeOrderRecords) return;
    const updated = existing.fakeOrderRecords.filter((_, i) => i !== index);
    const { upsertDailySales } = await import('../services/firestoreService');
    await upsertDailySales({ ...existing, fakeOrderRecords: updated.length > 0 ? updated : undefined }, businessId);
    await refreshDate(date);
  };

  const handleDeleteCompanyDate = async (date: string, companyName: string) => {
    if (!window.confirm(`${formatDate(date)} ${companyName} 기록을 삭제하시겠습니까?`)) return;
    const { deleteCompanyFromDailySales } = await import('../services/firestoreService');
    await deleteCompanyFromDailySales(date, companyName, businessId);
    await refreshDate(date);
    onCompanyRecordChanged?.(date);
  };

  const openCsDetail = (company: string, row: any[], orderNumberOverride?: string) => {
    const draft = buildCsDraft(company, row, pricingConfig);
    setCsDraft(orderNumberOverride ? { ...draft, orderNumber: orderNumberOverride } : draft);
  };

  const handleCsSaved = () => {
    if (editingCs) { refreshDate(editingCs.date); return; }
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    refreshDate(todayStr);
  };

  const handleToggleCsSide = async (date: string, id: string, side: 'vendor' | 'customer') => {
    const existing = salesHistory.find(d => d.date === date);
    if (!existing?.csRecords) return;
    const now = new Date().toISOString();
    const updated = existing.csRecords.map(r => {
      if (r.id !== id) return r;
      const isVendor = side === 'vendor';
      const currentStatus = isVendor ? getCsVendorStatus(r) : getCsCustomerStatus(r);
      const nextStatus = currentStatus === '접수' ? '완료' as const : '접수' as const;
      return {
        ...r,
        vendorStatus: isVendor ? nextStatus : getCsVendorStatus(r),
        customerStatus: isVendor ? getCsCustomerStatus(r) : nextStatus,
        vendorCompletedAt: isVendor ? (nextStatus === '완료' ? now : undefined) : r.vendorCompletedAt,
        customerCompletedAt: isVendor ? r.customerCompletedAt : (nextStatus === '완료' ? now : undefined),
      };
    });
    const { upsertDailySales } = await import('../services/firestoreService');
    await upsertDailySales({ ...existing, csRecords: updated }, businessId);
    window.dispatchEvent(new CustomEvent(CS_SAVED_EVENT, { detail: { businessId, date } }));
    await refreshDate(date);
  };

  const handleEditCs = (record: CsRecord & { date: string }) => {
    setEditingCs({ date: record.date, record });
    setCsDraft(buildCsDraftFromRecord(record));
  };

  const handleDeleteCs = async (record: CsRecord & { date: string }) => {
    if (!window.confirm(`${record.recipientName || '이름없음'} · ${record.orderNumber || '주문번호없음'} CS 접수를 삭제하시겠습니까?`)) return;
    setDeletingCsKey(record.id);
    try {
      await deleteCsRecord(businessId, record.date, record);
      await refreshDate(record.date);
    } finally {
      setDeletingCsKey(null);
    }
  };

  const closeCsModal = () => {
    setCsDraft(null);
    setEditingCs(null);
  };

  // 월별분석: 선택 연도의 전체 월별 품목별 마진 + 비용 데이터
  const monthlyAnalysisData = useMemo(() => {
    const yearStr = String(selectedYear);
    const yearHistory = salesHistory.filter(d => d.date.startsWith(yearStr));

    // 품목별 월별 마진
    const productMonthMargin = new Map<string, Map<number, number>>();
    // 월별 비용
    const monthExpenses = new Map<number, { total: number; byCategory: Map<string, number> }>();

    yearHistory.forEach(d => {
      const month = parseInt(d.date.slice(5, 7));

      // 마진 데이터 (registeredName 기준 — productName은 "2kg" 등 단위만 있을 수 있음)
      if (d.marginRecords) {
        d.marginRecords.forEach(r => {
          const label = r.registeredName || r.productName;
          if (!productMonthMargin.has(label)) {
            productMonthMargin.set(label, new Map());
          }
          const pm = productMonthMargin.get(label)!;
          pm.set(month, (pm.get(month) || 0) + r.totalMargin);
        });
      }

      // 비용 데이터
      if (d.expenseRecords) {
        if (!monthExpenses.has(month)) {
          monthExpenses.set(month, { total: 0, byCategory: new Map() });
        }
        const me = monthExpenses.get(month)!;
        d.expenseRecords.forEach(r => {
          me.total += r.amount;
          me.byCategory.set(r.category, (me.byCategory.get(r.category) || 0) + r.amount);
        });
      }
    });

    // 데이터가 있는 월 목록
    const activeMonths = new Set<number>();
    yearHistory.forEach(d => activeMonths.add(parseInt(d.date.slice(5, 7))));
    const months = Array.from(activeMonths).sort((a, b) => a - b);

    // 품목 목록 (연간 마진 총합 내림차순)
    const products = Array.from(productMonthMargin.entries())
      .map(([name, pm]) => ({ name, annualTotal: Array.from(pm.values()).reduce((s, v) => s + v, 0) }))
      .sort((a, b) => b.annualTotal - a.annualTotal);

    // 비용 카테고리 목록
    const expenseCategories = new Set<string>();
    monthExpenses.forEach(me => me.byCategory.forEach((_, cat) => expenseCategories.add(cat)));

    return { productMonthMargin, monthExpenses, months, products, expenseCategories: Array.from(expenseCategories) };
  }, [salesHistory, selectedYear]);

  const productSummary = useMemo(() => {
    const map = new Map<string, { count: number; totalPrice: number; margin: number }>();
    allRecords.forEach(r => {
      const existing = map.get(r.product) || { count: 0, totalPrice: 0, margin: 0 };
      existing.count += r.count;
      existing.totalPrice += r.totalPrice;
      existing.margin += (r.margin || 0) * r.count;
      map.set(r.product, existing);
    });
    return Array.from(map.entries()).sort(([, a], [, b]) => b.totalPrice - a.totalPrice);
  }, [allRecords]);

  const companySummary = useMemo(() => {
    const map = new Map<string, { count: number; totalPrice: number; margin: number }>();
    allRecords.forEach(r => {
      const existing = map.get(r.company) || { count: 0, totalPrice: 0, margin: 0 };
      existing.count += r.count;
      existing.totalPrice += r.totalPrice;
      existing.margin += (r.margin || 0) * r.count;
      map.set(r.company, existing);
    });
    return Array.from(map.entries()).sort(([, a], [, b]) => b.totalPrice - a.totalPrice);
  }, [allRecords]);

  const monthTotal = filteredHistory.reduce((sum, d) => sum + d.totalAmount, 0);
  const monthTotalCount = allRecords.reduce((sum, r) => sum + r.count, 0);
  const monthTotalMargin = allRecords.reduce((sum, r) => sum + (r.margin || 0) * r.count, 0);

  // 계좌번호 → 업체명 매핑
  const accountToCompanyMap = useMemo(() => {
    const map = new Map<string, string>();
    if (pricingConfig) {
      Object.entries(pricingConfig).forEach(([companyName, config]: [string, CompanyConfig]) => {
        if (config.accountNumber) {
          map.set(config.accountNumber, companyName);
        }
      });
    }
    return map;
  }, [pricingConfig]);

  // 판매추이 - 발주서생성용 품목명 조회
  const getOrderFormName = (company: string, rawName: string): string => {
    if (!pricingConfig?.[company]?.products) return rawName;
    const entry = (Object.values(pricingConfig[company].products) as import('../types').ProductPricing[]).find(
      p => p.displayName === rawName || p.orderFormName === rawName
    );
    return entry?.orderFormName || rawName;
  };

  const trendDates = useMemo(() => {
    return Array.from(new Set(filteredHistory.map(d => d.date))).sort();
  }, [filteredHistory]);

  const trendCompanies = useMemo(() => {
    const set = new Set<string>();
    salesHistory.forEach(d => d.records.forEach(r => set.add(r.company)));
    return Array.from(set).sort();
  }, [salesHistory]);

  const trendActiveCompany = trendCompany || trendCompanies[0] || '';

  const trendData = useMemo(() => {
    const map = new Map<string, Map<string, number>>();
    filteredHistory.forEach(d => {
      d.records.forEach(r => {
        if (isAdjustmentRecord(r)) return; // 정산요약 추가/차감 항목은 반품 탭에서만 표시
        if (r.company !== trendActiveCompany) return;
        const name = getOrderFormName(r.company, r.product);
        if (!map.has(name)) map.set(name, new Map());
        const dateMap = map.get(name)!;
        const prev = dateMap.get(d.date) || 0;
        const val = trendMetric === 'count' ? r.count
          : trendMetric === 'totalPrice' ? r.totalPrice
          : (r.margin || 0) * r.count;
        dateMap.set(d.date, prev + val);
      });
    });
    return map;
  }, [filteredHistory, trendActiveCompany, trendMetric, pricingConfig]);

  const trendDataByCompany = useMemo<Map<string, Map<string, Map<string, number>>>>(() => {
    const companyMap = new Map<string, Map<string, Map<string, number>>>();
    filteredHistory.forEach(d => {
      d.records.forEach(r => {
        if (isAdjustmentRecord(r)) return; // 정산요약 추가/차감 항목은 반품 탭에서만 표시
        const name = getOrderFormName(r.company, r.product);
        if (!companyMap.has(r.company)) companyMap.set(r.company, new Map());
        const productMap = companyMap.get(r.company)!;
        if (!productMap.has(name)) productMap.set(name, new Map());
        const dateMap = productMap.get(name)!;
        const prev = dateMap.get(d.date) || 0;
        const val = trendMetric === 'count' ? r.count
          : trendMetric === 'totalPrice' ? r.totalPrice
          : (r.margin || 0) * r.count;
        dateMap.set(d.date, prev + val);
      });
    });
    return companyMap;
  }, [filteredHistory, trendMetric, pricingConfig]);

  // 판매추이 - 시간대별 주문수량 (기록할 때 저장한 hourlyOrderCounts, 선택 업체·기간 합산)
  const trendHourly = useMemo(() => {
    const byProduct = new Map<string, number[]>();
    let daysWithData = 0;
    filteredHistory.forEach(d => {
      const companyHours = d.hourlyOrderCounts?.[trendActiveCompany];
      if (!companyHours) return;
      daysWithData++;
      Object.entries(companyHours).forEach(([product, hours]) => {
        const name = getOrderFormName(trendActiveCompany, product);
        const acc = byProduct.get(name) || new Array(24).fill(0);
        (hours as number[]).forEach((q, h) => { acc[h] += q || 0; });
        byProduct.set(name, acc);
      });
    });
    return { byProduct, daysWithData };
  }, [filteredHistory, trendActiveCompany, pricingConfig]);

  const groupByCompany = (records: SalesRecord[]) => {
    const map = new Map<string, SalesRecord[]>();
    records.forEach(r => {
      const list = map.get(r.company) || [];
      list.push(r);
      map.set(r.company, list);
    });
    return Array.from(map.entries()).sort(([, a], [, b]) => {
      const totalA = a.reduce((s, r) => s + r.totalPrice, 0);
      const totalB = b.reduce((s, r) => s + r.totalPrice, 0);
      return totalB - totalA;
    });
  };

  const toggleDate = (date: string) => {
    setExpandedDates(prev => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date); else next.add(date);
      return next;
    });
  };

  const handleImportFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsImporting(true);
    setImportStatus(null);
    try {
      const fileArray = Array.from(files).filter(f => f.name.endsWith('.xlsx') || f.name.endsWith('.xls'));
      if (fileArray.length === 0) {
        setImportStatus('엑셀 파일(.xlsx)만 업로드 가능합니다.');
        setIsImporting(false);
        return;
      }
      const result = await importMultipleWorkLogs(fileArray, businessId);
      if (result.totalImported > 0) {
        setImportStatus(`${result.dates.length}일치 데이터 (${result.totalImported}건) 가져오기 완료!`);
        if (result.dates.length > 0) {
          const firstDate = result.dates[0];
          setSelectedYear(parseInt(firstDate.slice(0, 4)));
          setSelectedMonth(parseInt(firstDate.slice(5, 7)));
        }
      } else {
        setImportStatus('파싱할 수 있는 매출 데이터를 찾지 못했습니다.');
      }
      refresh();
    } catch (err) {
      setImportStatus('파일 처리 중 오류가 발생했습니다.');
      console.error(err);
    }
    setIsImporting(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    handleImportFiles(e.dataTransfer.files);
  };

  // 배달완료 pairs({묶음배송번호→주문번호})로, 화면에 로드된 매출현황 레코드에 번호를 영구 저장(backfill).
  // 전역 매핑표(deliveryOrderMap 샤드)는 새로고침으로 날아갈 수 있으므로, 발주내역 표시가 매핑표에
  // 의존하지 않도록 각 날짜 문서의 companyBundleNumbers/companyOrderNumbers 자체를 채워 upsert한다.
  const backfillDeliveryToRecords = async (pairs: DeliveryOrderMap): Promise<{ days: number; filled: number }> => {
    const map: DeliveryOrderMap = { ...deliveryOrderMap, ...pairs }; // 묶음배송번호 → 주문번호
    const changedDates: string[] = [];
    let filled = 0;
    for (const d of salesHistory) {
      if (!d.companyOrderRows) continue;
      const nextBundles: Record<string, string[]> = { ...(d.companyBundleNumbers || {}) };
      const nextOrders: Record<string, string[]> = { ...(d.companyOrderNumbers || {}) };
      let changed = false;
      for (const [company, companyRows] of Object.entries(d.companyOrderRows)) {
        const rowArr = companyRows as any[][];
        const bArr = (nextBundles[company] || []).slice();
        const oArr = (nextOrders[company] || []).slice();
        while (bArr.length < rowArr.length) bArr.push('');
        while (oArr.length < rowArr.length) oArr.push('');
        for (let i = 0; i < rowArr.length; i++) {
          // 이 행의 묶음배송번호: 이미 저장돼 있으면 그대로, 아니면 물리 행 셀에서 매핑표에 있는 값 탐색
          let bundle = normNum(bArr[i]);
          if (!bundle && Array.isArray(rowArr[i])) {
            for (const c of rowArr[i]) { const n = normNum(c); if (n && map[n]) { bundle = n; break; } }
          }
          if (!bundle) continue;
          const order = map[bundle];
          const wasEmpty = !normNum(bArr[i]) && !normNum(oArr[i]);
          if (bArr[i] !== bundle) { bArr[i] = bundle; changed = true; }
          if (order && !normNum(oArr[i])) { oArr[i] = order; changed = true; }
          if (wasEmpty && (normNum(bArr[i]) || normNum(oArr[i]))) filled++;
        }
        nextBundles[company] = bArr;
        nextOrders[company] = oArr;
      }
      if (changed) {
        changedDates.push(d.date);
        await upsertDailySales(
          { ...d, companyBundleNumbers: nextBundles, companyOrderNumbers: nextOrders, savedAt: new Date().toISOString() },
          businessId,
        );
      }
    }
    for (const date of changedDates) await refreshDate(date);
    return { days: changedDates.length, filled };
  };

  // 쿠팡 배달완료 파일(Delivery 시트: B열 묶음배송번호, C열 주문번호) 업로드 → 매핑 누적 저장
  const handleDeliveryFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsUploadingDelivery(true);
    setDeliveryUploadStatus(null);
    try {
      const arr = Array.from(files).filter(f => /\.xlsx?$/i.test(f.name));
      if (arr.length === 0) {
        setDeliveryUploadStatus('엑셀 파일(.xlsx)만 업로드할 수 있습니다.');
        setIsUploadingDelivery(false);
        return;
      }
      const pairs: DeliveryOrderMap = {};
      let scanned = 0;
      for (const file of arr) {
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const sheetName = wb.SheetNames.find((n: string) => n.toLowerCase().includes('delivery')) || wb.SheetNames[0];
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1 }) as any[][];
        if (rows.length < 2) continue;
        const header = (rows[0] || []).map((h: any) => String(h ?? '').trim());
        let bundleIdx = header.findIndex((h: string) => h.includes('묶음배송'));
        let orderIdx = header.findIndex((h: string) => h === '주문번호' || (h.includes('주문번호') && !h.includes('분리')));
        if (bundleIdx === -1) bundleIdx = 1; // B열
        if (orderIdx === -1) orderIdx = 2;   // C열
        for (let i = 1; i < rows.length; i++) {
          const b = normNum(rows[i]?.[bundleIdx]);
          const o = normNum(rows[i]?.[orderIdx]);
          if (b && o) { pairs[b] = o; scanned++; }
        }
      }
      if (scanned === 0) {
        setDeliveryUploadStatus('묶음배송번호·주문번호를 찾지 못했습니다. (B열=묶음배송번호, C열=주문번호 확인)');
        setIsUploadingDelivery(false);
        if (deliveryFileRef.current) deliveryFileRef.current.value = '';
        return;
      }
      const uniq = new Set(Object.keys(pairs)).size;
      // 1) 화면에 로드된 발주내역 레코드에 묶음배송번호/주문번호를 영구 저장 (전역 매핑표가 날아가도 유지)
      let bf = { days: 0, filled: 0 };
      try {
        bf = await backfillDeliveryToRecords(pairs);
      } catch (e) {
        console.error('[배달완료 backfill]', e);
      }
      // 2) 전역 매핑표도 갱신 (검색·다른 화면·화면에 없는 기간용) — 실패해도 1)로 표시는 유지되므로 best-effort
      mergeDeliveryOrderMap(pairs, businessId).catch(e => console.error('[배달완료 매핑 저장]', e));
      setDeliveryUploadStatus(
        `${uniq.toLocaleString()}건 읽음 · 발주내역 ${bf.days}일 ${bf.filled.toLocaleString()}건에 번호 저장`
        + (bf.days === 0 ? ' — 해당 기간 발주내역을 화면에 펼쳐 놓고 다시 올려주세요' : ''));
    } catch (e) {
      console.error('[배달완료 업로드]', e);
      setDeliveryUploadStatus('파일 처리 중 오류가 발생했습니다.');
    }
    setIsUploadingDelivery(false);
    if (deliveryFileRef.current) deliveryFileRef.current.value = '';
  };

  const handleClearDeliveryMap = async () => {
    if (!window.confirm('저장된 배달완료 매핑을 모두 삭제할까요? (발주내역의 예전 기록은 다시 묶음배송번호로 표시됩니다)')) return;
    try {
      await clearDeliveryOrderMap(businessId);
      setDeliveryUploadStatus('매핑을 초기화했습니다.');
    } catch (e) {
      console.error('[배달완료 매핑 초기화]', e);
    }
  };

  const handleExportExcel = () => {
    if (filteredHistory.length === 0) return;
    const wb = XLSX.utils.book_new();

    // 1. 날짜별 시트
    const dateRows: any[][] = [['날짜', '업체', '품목', '수량', '공급가', '합계', '마진']];
    filteredHistory.forEach(d => {
      d.records.forEach(r => {
        dateRows.push([d.date, r.company, r.product, r.count, r.supplyPrice, r.totalPrice, (r.margin || 0) * r.count]);
      });
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(dateRows), '날짜별');

    // 2. 품목별 시트 (마진 제거)
    const productRows: any[][] = [['품목', '총수량', '총합계']];
    productSummary.forEach(([name, data]) => productRows.push([name, data.count, data.totalPrice]));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(productRows), '품목별');

    // 3. 업체별 시트 (마진 제거)
    const companyRows: any[][] = [['업체', '총수량', '총합계']];
    companySummary.forEach(([name, data]) => companyRows.push([name, data.count, data.totalPrice]));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(companyRows), '업체별');

    // 4. 발주 시트 — 업체마다 원본 열 구조가 달라 그대로 이어붙이면 열이 어긋나므로
    //    업체별 헤더/필드맵으로 공통 열(통합 표준 양식)에 정규화해서 저장한다.
    if (allOrderRows.length > 0) {
      const orderSheetRows: any[][] = [['날짜', '구분', '업체', '주문번호', '수취인', '품목', '수량', '공급가', '마진', '판매가', '배송메시지', '우편번호', '주소', '연락처']];
      allOrderRows.forEach(({ date, data }) => {
        data.forEach(({ company, row, orderNumber, storedRecipientName, fake, fields: fakeFields }) => {
          const resolved = fakeFields ?? refineOrderRowFieldsByValue(
            resolveOrderRowFields(company, row, pricingConfig), row, pricingConfig?.[company], company,
          );
          // 저장된 수취인 이름이 있으면 헤더 추측보다 우선 (발주양식에 이름 칸이 없어도 정확)
          const f = storedRecipientName ? { ...resolved, recipientName: storedRecipientName } : resolved;
          const p = findProductByName(pricingConfig?.[company], f.productName);
          const supply = !fake && typeof p?.supplyPrice === 'number' ? p.supplyPrice * f.qty : undefined;
          const selling = typeof p?.sellingPrice === 'number' ? p.sellingPrice * f.qty : undefined;
          const margin = fake
            ? fakePurchaseMargin(p?.sellingPrice, f.qty)
            : (typeof p?.margin === 'number' ? p.margin * f.qty : undefined);
          orderSheetRows.push([
            date,
            fake ? '가구매' : '발주',
            company,
            orderNumber || f.orderNumber,
            f.recipientName,
            f.productName,
            f.qty,
            supply ?? '',
            margin ?? '',
            selling ?? '',
            f.deliveryMessage,
            f.recipientZipcode,
            f.recipientAddress,
            f.recipientPhone,
          ]);
        });
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(orderSheetRows), '발주');
    }

    // 5. 송장 시트 (복구)
    if (allInvoiceRows.length > 0) {
      const invoiceSheetRows: any[][] = [];
      allInvoiceRows.forEach(({ data }) => {
        data.forEach(row => invoiceSheetRows.push(row));
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(invoiceSheetRows), '송장');
    }

    // 6. 입금 시트 (복구)
    if (allDepositData.records.length > 0) {
      // 헤더: 은행, 계좌, 금액, 비고, 날짜
      const depositSheetRows: any[][] = [['은행', '계좌번호', '금액', '비고', '날짜']];
      allDepositData.records.forEach(r => {
        depositSheetRows.push([r.bankName, r.accountNumber, r.amount, r.label, r.date]);
      });
      // 합계 행 추가
      depositSheetRows.push(['', '합계', allDepositData.total, '', '']);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(depositSheetRows), '입금');
    }

    // 7. 마진 시트 (신규 추가)
    const marginRows: any[][] = [['품목', '총수량', '총합계', '총마진']];
    productSummary.forEach(([name, data]) => marginRows.push([name, data.count, data.totalPrice, data.margin]));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(marginRows), '마진');

    // 8. 반품 시트 (마진시트와 동일 양식, -금액)
    if (allReturnData.records.length > 0) {
      const returnRows: any[][] = [['업체', '품목', '수량', '개당마진', '반품마진']];
      allReturnData.records.forEach(r => {
        returnRows.push([r.company, r.productName, r.count, r.marginPerUnit, r.totalMargin]);
      });
      returnRows.push([]);
      returnRows.push(['', '', '', '총 반품 마진', allReturnData.total]);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(returnRows), '반품');
    }

    const label = dateMode === 'range' ? `${rangeStart}~${rangeEnd}` : selectedYearMonth;
    XLSX.writeFile(wb, `${label}_${businessPrefix}_매출현황.xlsx`);
  };

  const formatDate = (dateStr: string) => {
    const d = new Date(dateStr);
    const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
    return `${d.getMonth() + 1}/${d.getDate()} (${weekdays[d.getDay()]})`;
  };

  const periodLabel = dateMode === 'range'
    ? `${rangeStart} ~ ${rangeEnd}`
    : `${selectedYear}년 ${selectedMonth}월`;

  const renderSummaryTable = (
    data: [string, { count: number; totalPrice: number; margin: number }][],
    labelHeader: string,
    isCompany: boolean
  ) => (
    <div className="p-6">
      <table className="w-full text-left">
        <thead>
          <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest border-b border-zinc-800">
            <th className="pb-3 pr-4">{labelHeader}</th>
            <th className="pb-3 pr-4 text-right">총수량</th>
            <th className="pb-3 pr-4 text-right">총매출</th>
            {monthTotalMargin > 0 && <th className="pb-3 text-right">마진</th>}
            <th className="pb-3 text-right">비중</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-900/50">
          {data.map(([name, d]) => (
            <tr key={name} className="text-xs hover:bg-zinc-900/30 transition-colors">
              <td className={`py-3 pr-4 font-bold ${isCompany ? 'text-violet-400' : 'text-zinc-200'}`}>{name}</td>
              <td className="py-3 pr-4 text-right text-zinc-400 font-bold">{d.count}개</td>
              <td className="py-3 pr-4 text-right text-white font-black">{d.totalPrice.toLocaleString()}원</td>
              {monthTotalMargin > 0 && (
                <td className="py-3 text-right text-emerald-500 font-bold">
                  {d.margin > 0 ? `${d.margin.toLocaleString()}원` : '-'}
                </td>
              )}
              <td className="py-3 text-right">
                <div className="flex items-center justify-end gap-2">
                  <div className="w-16 h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                    <div className="h-full bg-violet-500 rounded-full" style={{ width: `${monthTotal > 0 ? (d.totalPrice / monthTotal) * 100 : 0}%` }} />
                  </div>
                  <span className="text-zinc-500 font-mono text-[10px] w-10 text-right">
                    {monthTotal > 0 ? ((d.totalPrice / monthTotal) * 100).toFixed(1) : 0}%
                  </span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-zinc-700 text-sm">
            <td className="pt-3 font-black text-zinc-400">합계</td>
            <td className="pt-3 text-right font-black text-zinc-400">{monthTotalCount}개</td>
            <td className="pt-3 text-right font-black text-violet-500">{monthTotal.toLocaleString()}원</td>
            {monthTotalMargin > 0 && <td className="pt-3 text-right font-black text-emerald-500">{monthTotalMargin.toLocaleString()}원</td>}
            <td className="pt-3 text-right font-mono text-zinc-500 text-[10px]">100%</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );

  /** 발주내역 렌더링 */
  const renderOrdersView = () => {
    const isSearching = orderSearch.trim().length > 0;
    const totalMatchRows = filteredOrderRows.reduce((s, { data }) => s + data.length, 0);

    return (
      <div className="divide-y divide-zinc-900">
        {/* 검색 입력 */}
        <div className="px-6 py-4">
          <div className="relative">
            <input
              type="text"
              value={orderSearch}
              onChange={e => setOrderSearch(e.target.value)}
              placeholder="이름, 주문번호로 검색..."
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2.5 pl-10 text-sm text-white placeholder-zinc-600 focus:ring-1 focus:ring-blue-500/30 focus:border-blue-500/30 outline-none transition-all"
            />
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-600" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
            {isSearching && (
              <button onClick={() => setOrderSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-600 hover:text-zinc-400 transition-colors">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            )}
          </div>
          {isSearching && (
            <p className="text-[11px] text-zinc-500 mt-2 font-bold">
              검색결과: <span className="text-blue-400">{totalMatchRows}건</span> 일치
            </p>
          )}

          {/* 배달완료 파일 업로드 → 예전 기록(묶음배송번호만 있음)에 실제 주문번호 채우기 */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              onClick={() => deliveryFileRef.current?.click()}
              disabled={isUploadingDelivery}
              className="px-3 py-1.5 rounded-lg bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 text-[11px] font-black border border-blue-500/20 transition-colors disabled:opacity-50"
            >
              {isUploadingDelivery ? '읽는 중…' : '📦 배달완료 파일 업로드 (주문번호 채우기)'}
            </button>
            <input
              ref={deliveryFileRef}
              type="file"
              accept=".xlsx,.xls"
              multiple
              className="hidden"
              onChange={e => handleDeliveryFiles(e.target.files)}
            />
            {Object.keys(deliveryOrderMap).length > 0 && (
              <>
                <span className="text-[11px] text-zinc-500 font-bold">
                  매핑 <span className="text-zinc-300">{Object.keys(deliveryOrderMap).length.toLocaleString()}건</span> 저장됨
                </span>
                <button
                  onClick={handleClearDeliveryMap}
                  className="text-[10px] text-zinc-600 hover:text-rose-400 font-bold transition-colors"
                >
                  초기화
                </button>
              </>
            )}
            {Object.keys(settlementMap).length > 0 && (
              <span className="text-[11px] text-zinc-500 font-bold" title="일괄 입금목록 모달의 '정산내역 업로드'로 저장된 쿠팡 정산완료 주문 수">
                정산 <span className="text-emerald-400">{Object.keys(settlementMap).length.toLocaleString()}건</span> 저장됨
              </span>
            )}
          </div>
          {deliveryUploadStatus && (
            <p className="text-[11px] text-blue-400 mt-1.5 font-bold">{deliveryUploadStatus}</p>
          )}
        </div>

        {filteredOrderRows.length > 0 && (
          <div className="px-6 py-3 border-b border-zinc-800 bg-zinc-950/50 flex flex-wrap items-center gap-x-7 gap-y-2">
            <span className="text-[11px] font-black text-zinc-600 uppercase tracking-widest">{periodLabel} 합계</span>
            {orderPeriodTotals.total > 0 ? (
              <>
                <span className="text-sm font-black" title="정산 대상 주문 수 (가구매 제외, 같은 주문번호는 1건)">
                  <span className="text-zinc-500 text-xs mr-1.5">주문건수</span>
                  <span className="text-white">{orderPeriodTotals.total.toLocaleString()}건</span>
                </span>
                <span className="text-sm font-black" title="정산완료 파일에서 금액을 찾은 주문">
                  <span className="text-zinc-500 text-xs mr-1.5">정산완료</span>
                  <span className="text-emerald-400">{orderPeriodTotals.settled.toLocaleString()}건</span>
                </span>
                <span className="text-sm font-black" title="정산완료 파일에 아직 없는 주문">
                  <span className="text-zinc-500 text-xs mr-1.5">미정산</span>
                  <span className="text-rose-400">{orderPeriodTotals.unsettled.toLocaleString()}건</span>
                </span>
                {typeof orderPeriodTotals.netProfit === 'number' && (
                  <span className="text-sm font-black" title="정산완료된 주문의 정산금액 합계 − 공급가 합계">
                    <span className="text-zinc-500 text-xs mr-1.5">순이익</span>
                    <span className={orderPeriodTotals.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {orderPeriodTotals.netProfit.toLocaleString()}원
                    </span>
                  </span>
                )}
              </>
            ) : (
              <span className="text-sm font-black">
                <span className="text-zinc-500 text-xs mr-1.5">발주</span>
                <span className="text-white">{orderPeriodTotals.rows.toLocaleString()}행</span>
                <span className="text-zinc-600 text-[11px] ml-3 font-bold">정산내역을 업로드하면 정산완료/미정산/순이익이 함께 표시됩니다</span>
              </span>
            )}
          </div>
        )}

        {allOrderRows.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-zinc-600 font-bold text-sm">해당 기간의 발주 데이터가 없습니다.</p>
          </div>
        ) : filteredOrderRows.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-zinc-600 font-bold text-sm">"{orderSearch}" 에 대한 검색결과가 없습니다.</p>
          </div>
        ) : (
          filteredOrderRows.map(({ date, data }) => (
            <div key={`order-${date}`}>
              <button
                onClick={() => toggleDate(`order-${date}`)}
                className="w-full px-6 py-4 flex items-center justify-between hover:bg-zinc-900/50 transition-all"
              >
                <div className="flex items-center gap-4">
                  <span className="text-white font-black text-sm">{formatDate(date)}</span>
                  <span className="text-sm bg-blue-500/10 text-blue-400 px-3 py-1 rounded-full font-black border border-blue-500/20">
                    {data.length}행
                  </span>
                  {settlementSummaryByDate[date] && settlementSummaryByDate[date].total > 0 && (
                    <span
                      className="text-sm bg-zinc-800/60 px-3 py-1 rounded-full font-black border border-zinc-700/60"
                      title="정산완료 대조 — 총건수 / 정산완료 / 미정산 (가구매 제외, 같은 주문번호는 1건). 순이익 = 정산금액 − 공급가"
                    >
                      <span className="text-zinc-500">정산완료 </span>
                      <span className="text-zinc-300">{settlementSummaryByDate[date].total}</span>
                      <span className="text-zinc-600 mx-0.5">/</span>
                      <span className="text-emerald-400">{settlementSummaryByDate[date].settled}</span>
                      <span className="text-zinc-600 mx-0.5">/</span>
                      <span className="text-rose-400">{settlementSummaryByDate[date].unsettled}</span>
                      {typeof settlementSummaryByDate[date].netProfit === 'number' && (
                        <>
                          <span className="text-zinc-700 mx-1.5">·</span>
                          <span className="text-zinc-500">순이익 </span>
                          <span className={settlementSummaryByDate[date].netProfit! >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                            {settlementSummaryByDate[date].netProfit!.toLocaleString()}원
                          </span>
                        </>
                      )}
                    </span>
                  )}
                </div>
                {(expandedDates.has(`order-${date}`) || isSearching) ? <ChevronUpIcon className="w-4 h-4 text-zinc-600" /> : <ChevronDownIcon className="w-4 h-4 text-zinc-600" />}
              </button>
              {(expandedDates.has(`order-${date}`) || isSearching) && (
                <div className="px-6 pb-4 animate-fade-in overflow-x-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest border-b border-zinc-800">
                        <th className="pb-2 pr-3 whitespace-nowrap">업체</th>
                        <th className="pb-2 pr-3 whitespace-nowrap">묶음배송/주문번호</th>
                        <th className="pb-2 pr-3 whitespace-nowrap">수취인</th>
                        <th className="pb-2 pr-3 whitespace-nowrap">품목</th>
                        <th className="pb-2 pr-3 whitespace-nowrap">수량</th>
                        <th className="pb-2 pr-3 whitespace-nowrap text-right">공급가</th>
                        <th className="pb-2 pr-3 whitespace-nowrap text-right">마진</th>
                        <th className="pb-2 pr-3 whitespace-nowrap text-right">판매가</th>
                        <th className="pb-2 pr-3 whitespace-nowrap text-right">정산금액</th>
                        <th className="pb-2 pr-3 whitespace-nowrap text-right">순이익</th>
                        <th className="pb-2 pr-3 whitespace-nowrap">배송메시지</th>
                        <th className="pb-2 pr-3 whitespace-nowrap">우편번호</th>
                        <th className="pb-2 pr-3 whitespace-nowrap">주소</th>
                        <th className="pb-2 pr-3 whitespace-nowrap">연락처</th>
                        <th className="pb-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-900/50">
                      {(() => {
                      const settleShownFor = new Set<string>(); // 같은 주문번호가 여러 행이면 첫 행에만 정산금액 표기 (합계 중복 방지)
                      return data.map(({ company, row, orderNumber, bundleNumber, storedRecipientName, fake, fields: fakeFields }, i) => {
                        const resolvedFields = fakeFields ?? refineOrderRowFieldsByValue(
                          resolveOrderRowFields(company, row, pricingConfig),
                          row,
                          pricingConfig?.[company],
                          company,
                        );
                        // 저장된 수취인 이름이 있으면 헤더 추측보다 우선 (발주양식에 이름 칸이 없어도 정확)
                        const fields = storedRecipientName ? { ...resolvedFields, recipientName: storedRecipientName } : resolvedFields;
                        // 모든 행에 묶음배송번호 + 주문번호를 함께 표시한다.
                        //  - 물리 행에서 파싱한 값(대개 묶음배송번호, 15자리) / companyOrderNumbers(원본 주문번호)
                        //  - 부족한 쪽은 배달완료 매핑표로 채운다
                        const hasDeliveryMap = Object.keys(deliveryOrderMap).length > 0;
                        const rowParsed = normNum(fields.orderNumber);
                        const { bundleNo, orderNo, orderNoFromMap } = resolveOrderIds({ row, orderNumber, bundleNumber, fake }, rowParsed, deliveryOrderMap);
                        // 배달완료 파일을 올린 뒤에도 주문번호를 못 채운 예전 기록에만 표시
                        const orderNumberUnresolved = hasDeliveryMap && !fake && !orderNo && !!bundleNo;
                        const openCs = (orderNo && openCsByOrderNumber.get(orderNo))
                          || (orderNumber && openCsByOrderNumber.get(orderNumber))
                          || (fields.orderNumber ? openCsByOrderNumber.get(fields.orderNumber) : undefined);
                        const cell = (v: any) => (v != null && String(v).trim() !== '')
                          ? <span className="text-zinc-300 font-mono">{String(v)}</span>
                          : <span className="text-zinc-700">—</span>;
                        const money = (v: number | undefined, cls: string) => typeof v === 'number'
                          ? <span className={`font-mono ${cls}`}>{v.toLocaleString()}원</span>
                          : <span className="text-zinc-700">—</span>;
                        // 업체+품목을 품목/업체 설정에서 찾아 공급가·판매가·마진 표기 (수량 반영)
                        const matchedProduct = findProductByName(pricingConfig?.[company], fields.productName);
                        // 가구매는 공급사 발주가 없어 공급가 없음
                        const rowSupply = !fake && typeof matchedProduct?.supplyPrice === 'number' ? matchedProduct.supplyPrice * fields.qty : undefined;
                        const rowSelling = typeof matchedProduct?.sellingPrice === 'number' ? matchedProduct.sellingPrice * fields.qty : undefined;
                        const rowMargin = fake
                          ? fakePurchaseMargin(matchedProduct?.sellingPrice, fields.qty) // 가구매: 역마진
                          : orderNumber === '수동샘플' ? 0 // 샘플: 마진 없음
                          : (typeof matchedProduct?.margin === 'number' ? matchedProduct.margin * fields.qty : undefined); // 발주: 수량 × 개당마진
                        // 쿠팡 정산완료 대조: 주문번호로 정산금액 조회. autoConsolidate 합산 주문은 콤마로 여러 개 → 각각 조회 후 합산.
                        // 같은 주문번호가 여러 행이면 첫 행에만 표기(합계 중복 방지)
                        const settleKeys = settleKeysOf(orderNumber, orderNo);
                        let settledAmount: number | undefined;
                        for (const k of settleKeys) { const v = settlementMap[k]; if (v != null) settledAmount = (settledAmount || 0) + v; }
                        const settleDedupKey = settleKeys.join(',');
                        const settleAlreadyShown = !!settleDedupKey && settleShownFor.has(settleDedupKey);
                        if (settleDedupKey && settledAmount != null) settleShownFor.add(settleDedupKey);
                        const showSettle = settledAmount != null && !settleAlreadyShown;
                        // 순이익 = 정산금액 − 공급가 (정산금액은 쿠팡 수수료 뗀 실지급액).
                        // 정산금액이 주문 전체 기준이라, 한 주문이 여러 행이면 그 행들의 공급가를 다 더해서 뺀다.
                        const orderSupply = settleDedupKey ? settlementSummaryByDate[date]?.supplyByKey[settleDedupKey] : undefined;
                        const netSupply = typeof orderSupply === 'number' ? orderSupply : rowSupply;
                        const netProfit = showSettle && typeof netSupply === 'number' ? settledAmount - netSupply : undefined;
                        const hasSettlementMap = Object.keys(settlementMap).length > 0;
                        return (
                          <tr key={i} className={`text-xs ${fake ? 'bg-sky-500/[0.04]' : ''}`}>
                            <td className="py-1.5 pr-3 font-black whitespace-nowrap">
                              {fake && (
                                <span className="mr-2 text-[10px] bg-sky-500/10 text-sky-400 px-2 py-0.5 rounded-full font-black border border-sky-500/20">
                                  가구매
                                </span>
                              )}
                              <span className="text-violet-400">{company || <span className="text-zinc-700">—</span>}</span>
                            </td>
                            <td className="py-1.5 pr-3 whitespace-nowrap font-mono">
                              <div className="font-black text-emerald-400" title="묶음배송번호">
                                {bundleNo || <span className="text-zinc-700">—</span>}
                                {orderNumberUnresolved && (
                                  <span className="ml-2 text-[9px] bg-zinc-700/40 text-zinc-400 px-1.5 py-0.5 rounded font-black border border-zinc-600/40" title="배달완료 파일에 이 묶음배송번호가 없어 주문번호를 채우지 못함">
                                    주문번호 미확인
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] font-bold mt-0.5">
                                {orderNo
                                  ? <span className="text-sky-400/90" title={orderNoFromMap ? '배달완료 파일에서 찾은 주문번호' : '주문번호'}>주문번호 {orderNo}</span>
                                  : <span className="text-zinc-700">주문번호 —</span>}
                              </div>
                            </td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">{cell(fields.recipientName)}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">{cell(fields.productName)}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">{cell(fields.qty)}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap text-right">{money(rowSupply, 'text-zinc-300')}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap text-right">
                              {rowMargin != null && rowMargin !== 0
                                ? <span className="font-mono text-zinc-300">{rowMargin.toLocaleString()}원</span>
                                : <span className="text-zinc-700">—</span>}
                            </td>
                            <td className="py-1.5 pr-3 whitespace-nowrap text-right">{money(rowSelling, 'text-zinc-300')}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap text-right">
                              {showSettle ? (
                                <span className="font-mono text-sky-300" title="쿠팡 정산완료 파일의 정산금액 (주문번호 합계)">
                                  {settledAmount.toLocaleString()}원
                                  <span className="ml-1.5 text-[9px] bg-sky-500/15 text-sky-300 px-1 py-0.5 rounded font-black border border-sky-500/25">정산완료</span>
                                </span>
                              ) : settleAlreadyShown ? (
                                <span className="text-zinc-700 text-[10px]" title="같은 주문번호 상단 행에 정산금액 표시">↑ 합산</span>
                              ) : fake ? (
                                <span className="text-zinc-700">—</span>
                              ) : hasSettlementMap ? (
                                <span className="text-[10px] text-amber-500/80 font-bold" title="정산완료 파일에 이 주문번호가 없음">미정산</span>
                              ) : (
                                <span className="text-zinc-700">—</span>
                              )}
                            </td>
                            <td className="py-1.5 pr-3 whitespace-nowrap text-right">
                              {typeof netProfit === 'number'
                                ? <span className={`font-mono ${netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{netProfit.toLocaleString()}원</span>
                                : <span className="text-zinc-700">—</span>}
                            </td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">{cell(fields.deliveryMessage)}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">{cell(fields.recipientZipcode)}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">{cell(fields.recipientAddress)}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">{cell(fields.recipientPhone)}</td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">
                              {fake ? (
                                <span className="text-[10px] text-zinc-600 font-bold">공급사 발주 제외</span>
                              ) : (
                                <>
                                  {openCs && (
                                    <span className="mr-2 text-[10px] bg-amber-500/10 text-amber-400 px-2 py-1 rounded-full font-black border border-amber-500/20">
                                      CS 처리중
                                    </span>
                                  )}
                                  <button
                                    onClick={() => openCsDetail(company, row, orderNumber)}
                                    className="px-2 py-1 rounded-lg bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 text-[10px] font-black border border-rose-500/20 transition-colors"
                                  >
                                    CS 접수
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      });
                      })()}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    );
  };

  /** 송장내역 렌더링 */
  const renderInvoicesView = () => {
    const isSearching = invoiceSearch.trim().length > 0;
    const totalMatchRows = filteredInvoiceRows.reduce((s, { data }) => s + data.length, 0);

    return (
      <div className="divide-y divide-zinc-900">
        {/* 검색 입력 */}
        <div className="px-6 py-4">
          <div className="relative">
            <input
              type="text"
              value={invoiceSearch}
              onChange={e => setInvoiceSearch(e.target.value)}
              placeholder="이름, 주문번호로 검색..."
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2.5 pl-10 text-sm text-white placeholder-zinc-600 focus:ring-1 focus:ring-amber-500/30 focus:border-amber-500/30 outline-none transition-all"
            />
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-600" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
            {isSearching && (
              <button onClick={() => setInvoiceSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-600 hover:text-zinc-400 transition-colors">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            )}
          </div>
          {isSearching && (
            <p className="text-[11px] text-zinc-500 mt-2 font-bold">
              검색결과: <span className="text-amber-400">{totalMatchRows}건</span> 일치
            </p>
          )}
        </div>

        {allInvoiceRows.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-zinc-600 font-bold text-sm">해당 기간의 송장 데이터가 없습니다.</p>
          </div>
        ) : filteredInvoiceRows.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-zinc-600 font-bold text-sm">"{invoiceSearch}" 에 대한 검색결과가 없습니다.</p>
          </div>
        ) : (
          filteredInvoiceRows.map(({ date, data }) => (
            <div key={`inv-${date}`}>
              <button
                onClick={() => toggleDate(`inv-${date}`)}
                className="w-full px-6 py-4 flex items-center justify-between hover:bg-zinc-900/50 transition-all"
              >
                <div className="flex items-center gap-4">
                  <span className="text-white font-black text-sm">{formatDate(date)}</span>
                  <span className="text-[10px] bg-amber-500/10 text-amber-400 px-2.5 py-1 rounded-full font-black border border-amber-500/20">
                    {data.length}행
                  </span>
                </div>
                {(expandedDates.has(`inv-${date}`) || isSearching) ? <ChevronUpIcon className="w-4 h-4 text-zinc-600" /> : <ChevronDownIcon className="w-4 h-4 text-zinc-600" />}
              </button>
              {(expandedDates.has(`inv-${date}`) || isSearching) && (
                <div className="px-6 pb-4 animate-fade-in overflow-x-auto">
                  <table className="w-full text-left">
                    <tbody className="divide-y divide-zinc-900/50">
                      {data.map((row, i) => (
                        <tr key={i} className="text-xs">
                          {row.map((cell: any, j: number) => (
                            <td key={j} className="py-1.5 pr-3 text-zinc-300 font-mono whitespace-nowrap">
                              {cell != null ? String(cell) : ''}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    );
  };

  /** 입금내역 렌더링 */
  const renderDepositsView = () => {
    const { records, total } = allDepositData;
    if (records.length === 0) {
      return (
        <div className="p-12 text-center">
          <p className="text-zinc-600 font-bold text-sm">해당 기간의 입금 데이터가 없습니다.</p>
        </div>
      );
    }

    // 날짜별로 그룹핑
    const byDate = new Map<string, (DepositRecord & { date: string })[]>();
    records.forEach(r => {
      const list = byDate.get(r.date) || [];
      list.push(r);
      byDate.set(r.date, list);
    });

    return (
      <div className="divide-y divide-zinc-900">
        <div className="px-6 py-4 flex items-center justify-between bg-zinc-900/30">
          <span className="text-zinc-400 font-black text-xs">기간 총 입금액</span>
          <span className="text-emerald-400 font-black text-lg">{total.toLocaleString()}원</span>
        </div>
        {Array.from(byDate.entries()).map(([date, recs]) => {
          const dayTotal = recs.reduce((s, r) => s + r.amount, 0);
          return (
            <div key={`dep-${date}`}>
              <button
                onClick={() => toggleDate(`dep-${date}`)}
                className="w-full px-6 py-4 flex items-center justify-between hover:bg-zinc-900/50 transition-all"
              >
                <div className="flex items-center gap-4">
                  <span className="text-white font-black text-sm">{formatDate(date)}</span>
                  <span className="text-[10px] bg-emerald-500/10 text-emerald-400 px-2.5 py-1 rounded-full font-black border border-emerald-500/20">
                    {recs.length}건
                  </span>
                </div>
                <div className="flex items-center gap-4">
                  <span className="text-emerald-400 font-black text-sm">{dayTotal.toLocaleString()}원</span>
                  {expandedDates.has(`dep-${date}`) ? <ChevronUpIcon className="w-4 h-4 text-zinc-600" /> : <ChevronDownIcon className="w-4 h-4 text-zinc-600" />}
                </div>
              </button>
              {expandedDates.has(`dep-${date}`) && (
                <div className="px-6 pb-4 animate-fade-in">
                  <table className="w-full text-left">
                    <thead>
                      <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest">
                        <th className="pb-2 pr-4">은행</th>
                        <th className="pb-2 pr-4">계좌번호</th>
                        <th className="pb-2 pr-4">업체명</th>
                        <th className="pb-2 pr-4 text-right">금액</th>
                        <th className="pb-2">비고</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-900/50">
                      {recs.map((r, i) => (
                        <tr key={i} className="text-xs">
                          <td className="py-2 pr-4 font-bold text-zinc-300">{r.bankName}</td>
                          <td className="py-2 pr-4 text-zinc-400 font-mono">{r.accountNumber}</td>
                          <td className="py-2 pr-4 text-violet-400 font-bold">{accountToCompanyMap.get(r.accountNumber) || ''}</td>
                          <td className="py-2 pr-4 text-right text-emerald-400 font-black">{r.amount.toLocaleString()}원</td>
                          <td className="py-2 text-zinc-500">{r.label || ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  /** 마진시트 렌더링 */
  const renderMarginView = () => {
    const { records, total } = allMarginData;
    if (records.length === 0) {
      return (
        <div className="p-12 text-center">
          <p className="text-zinc-600 font-bold text-sm">해당 기간의 마진 데이터가 없습니다.</p>
        </div>
      );
    }

    // 날짜 × 등록상품명 → { 총마진, 총수량 } (마진 없거나 등록상품명 없는 항목 제외)
    const dateProductData = new Map<string, Map<string, { margin: number; count: number }>>();
    records.forEach(r => {
      if (!r.registeredName || r.totalMargin <= 0) return;
      if (!dateProductData.has(r.date)) dateProductData.set(r.date, new Map());
      const m = dateProductData.get(r.date)!;
      const prev = m.get(r.registeredName) || { margin: 0, count: 0 };
      m.set(r.registeredName, { margin: prev.margin + r.totalMargin, count: prev.count + r.count });
    });

    const allDates = Array.from(dateProductData.keys()).sort();
    const DAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'];
    const fmtDate = (s: string) => {
      const d = new Date(s);
      return `${parseInt(s.slice(5, 7))}/${parseInt(s.slice(8))} (${DAY_LABELS[d.getDay()]})`;
    };

    const handleCopyMargin = () => {
      const lines: string[] = [];
      lines.push(`📊 ${periodLabel} 마진 현황`);
      lines.push(`총 마진: ${total.toLocaleString()}원`);
      if (allReturnData.total < 0) lines.push(`반품: ${allReturnData.total.toLocaleString()}원`);
      if (allReturnData.total < 0) {
        lines.push(`순수익: ${(total + allReturnData.total).toLocaleString()}원`);
      }
      lines.push('');
      allDates.forEach(date => {
        const dayMap = dateProductData.get(date)!;
        const dayTotal = Array.from(dayMap.values()).reduce((s, v) => s + v.margin, 0);
        const rows = Array.from(dayMap.entries()).sort(([a], [b]) => a.localeCompare(b, 'ko'));
        lines.push(`${fmtDate(date)}  ${dayTotal.toLocaleString()}원`);
        rows.forEach(([name, { margin, count }]) => {
          lines.push(`  · ${name} x${count}  ${margin.toLocaleString()}`);
        });
      });
      navigator.clipboard.writeText(lines.join('\n'));
    };

    return (
      <div>
        {/* 요약 헤더 */}
        <div className="px-6 py-2.5 flex items-center gap-6 bg-zinc-900/30 flex-wrap">
          <span className="text-zinc-400 font-black text-xs">기간 총 마진 <span className="text-emerald-400 text-sm ml-1">{total.toLocaleString()}원</span></span>
          {allReturnData.total < 0 && (
            <span className="text-zinc-400 font-black text-xs">반품 <span className="text-violet-400 text-sm ml-1">{allReturnData.total.toLocaleString()}원</span></span>
          )}
          {allReturnData.total < 0 && (
            <span className="text-zinc-400 font-black text-xs">순수익 <span className={`text-sm ml-1 font-black ${total + allReturnData.total >= 0 ? 'text-emerald-400' : 'text-violet-400'}`}>
              {(total + allReturnData.total).toLocaleString()}원
            </span></span>
          )}
          <button onClick={handleCopyMargin}
            className="ml-auto px-3 py-1.5 text-xs font-bold rounded-lg bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200 transition-all">
            복사
          </button>
        </div>

        {/* 날짜별 카드 그리드 — 카드를 넓혀 상품명이 잘리지 않게, 색·굵기는 최소로 */}
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {allDates.map(date => {
            const dayMap = dateProductData.get(date)!;
            const dayTotal = Array.from(dayMap.values()).reduce((s, v) => s + v.margin, 0);
            const rows = Array.from(dayMap.entries()).sort(([a], [b]) => a.localeCompare(b, 'ko'));
            return (
              <div key={date} className="bg-zinc-900/40 rounded-xl border border-zinc-800/70 overflow-hidden">
                {/* 카드 헤더 — 날짜는 차분하게, 강조색은 그날 합계 하나만 */}
                <div className="px-3.5 py-2.5 flex items-baseline justify-between gap-2 border-b border-zinc-800/50">
                  <span className="text-zinc-300 font-semibold text-[12.5px]">{fmtDate(date)}</span>
                  <span className="text-emerald-400/90 font-semibold text-[13px] tabular-nums">
                    {dayTotal.toLocaleString()}<span className="text-emerald-500/50 text-[11px] ml-0.5">원</span>
                  </span>
                </div>
                {/* 등록상품명별 마진 — 3열 고정 폭으로 숫자 세로 정렬 */}
                <div className="p-1.5">
                  {rows.map(([registeredName, { margin, count }]) => (
                    <div
                      key={registeredName}
                      title={registeredName}
                      className="grid grid-cols-[minmax(0,1fr)_2.5rem_4.5rem] items-center gap-1 px-2 py-[5px] rounded-md hover:bg-zinc-800/40 transition-colors"
                    >
                      <span className="text-zinc-300 text-[12px] truncate">{registeredName}</span>
                      <span className="text-zinc-600 text-[11px] tabular-nums text-right">×{count}</span>
                      <span className="text-zinc-200 text-[12px] tabular-nums text-right">{margin.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  /** 반품시트 렌더링 */
  const renderReturnView = () => {
    const { records, total } = allReturnData;

    // 날짜별로 그룹핑
    const byDate = new Map<string, (ReturnRecord & { date: string; isAdjustment?: boolean })[]>();
    records.forEach(r => {
      const list = byDate.get(r.date) || [];
      list.push(r);
      byDate.set(r.date, list);
    });

    // 사유별 반품 합산
    const reasonReturnMap = new Map<string, { count: number; totalMargin: number; marginPerUnit: number; company: string }>();
    records.forEach(r => {
      const key = `${r.company}::${r.memo || ''}`;
      const existing = reasonReturnMap.get(key) || { count: 0, totalMargin: 0, marginPerUnit: r.marginPerUnit, company: r.company };
      existing.count += r.count;
      existing.totalMargin += r.totalMargin;
      reasonReturnMap.set(key, existing);
    });
    const reasonReturnSummary = Array.from(reasonReturnMap.entries()).sort(([, a], [, b]) => a.totalMargin - b.totalMargin);

    return (
      <div className="divide-y divide-zinc-900">
        {/* 총 반품 마진 */}
        {records.length > 0 && (
          <div className="px-6 py-4 flex items-center justify-between bg-zinc-900/30">
            <span className="text-zinc-400 font-black text-xs">기간 총 반품 마진</span>
            <span className="text-violet-400 font-black text-lg">{total.toLocaleString()}원</span>
          </div>
        )}

        {/* 사유별 반품 요약 테이블 */}
        {reasonReturnSummary.length > 0 && (
          <div className="p-6">
            <h4 className="text-zinc-500 font-black text-[10px] uppercase tracking-widest mb-3">사유별 반품 요약</h4>
            <table className="w-full text-left">
              <thead>
                <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest border-b border-zinc-800">
                  <th className="pb-3 pr-4">업체</th>
                  <th className="pb-3 pr-4">사유</th>
                  <th className="pb-3 pr-4 text-right">수량</th>
                  <th className="pb-3 pr-4 text-right">개당 마진</th>
                  <th className="pb-3 text-right">반품 마진</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900/50">
                {reasonReturnSummary.map(([key, d]) => {
                  const reason = key.split('::')[1];
                  return (
                    <tr key={key} className="text-xs hover:bg-zinc-900/30 transition-colors">
                      <td className="py-3 pr-4 font-bold text-violet-400">{d.company}</td>
                      <td className="py-3 pr-4 font-bold text-zinc-200">{reason}</td>
                      <td className="py-3 pr-4 text-right text-zinc-400 font-bold">{d.count}개</td>
                      <td className="py-3 pr-4 text-right text-zinc-400 font-mono">{d.marginPerUnit.toLocaleString()}원</td>
                      <td className="py-3 text-right text-violet-400 font-black">{d.totalMargin.toLocaleString()}원</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-zinc-700 text-sm">
                  <td className="pt-3 font-black text-zinc-400" colSpan={2}>합계</td>
                  <td className="pt-3 text-right font-black text-zinc-400">{records.reduce((s, r) => s + r.count, 0)}개</td>
                  <td className="pt-3"></td>
                  <td className="pt-3 text-right font-black text-violet-500">{total.toLocaleString()}원</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* 날짜별 상세 */}
        {Array.from(byDate.entries()).map(([date, recs]) => {
          const dayTotal = recs.reduce((s, r) => s + r.totalMargin, 0);
          return (
            <div key={`return-${date}`}>
              <button
                onClick={() => toggleDate(`return-${date}`)}
                className="w-full px-6 py-4 flex items-center justify-between hover:bg-zinc-900/50 transition-all"
              >
                <div className="flex items-center gap-4">
                  <span className="text-white font-black text-sm">{formatDate(date)}</span>
                  <span className="text-[10px] bg-violet-500/10 text-violet-400 px-2.5 py-1 rounded-full font-black border border-violet-500/20">
                    {recs.length}건 반품
                  </span>
                </div>
                <div className="flex items-center gap-4">
                  <span className="text-violet-400 font-black text-sm">{dayTotal.toLocaleString()}원</span>
                  {expandedDates.has(`return-${date}`) ? <ChevronUpIcon className="w-4 h-4 text-zinc-600" /> : <ChevronDownIcon className="w-4 h-4 text-zinc-600" />}
                </div>
              </button>
              {expandedDates.has(`return-${date}`) && (
                <div className="px-6 pb-4 animate-fade-in">
                  <table className="w-full text-left">
                    <thead>
                      <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest">
                        <th className="pb-2 pr-4">업체</th>
                        <th className="pb-2 pr-4">품목</th>
                        <th className="pb-2 pr-4">사유</th>
                        <th className="pb-2 pr-4 text-right">수량</th>
                        <th className="pb-2 pr-4 text-right">개당 마진</th>
                        <th className="pb-2 pr-4 text-right">반품 마진</th>
                        <th className="pb-2 text-right">삭제</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-900/50">
                      {recs.map((r, i) => (
                        <tr key={i} className="text-xs">
                          <td className="py-2 pr-4 font-bold text-violet-400">{r.company}</td>
                          <td className="py-2 pr-4 font-bold text-zinc-300">{r.productName}</td>
                          <td className="py-2 pr-4 text-zinc-500">{r.memo || ''}</td>
                          <td className="py-2 pr-4 text-right text-zinc-400 font-bold">{r.count}개</td>
                          <td className="py-2 pr-4 text-right text-zinc-400 font-mono">{r.marginPerUnit.toLocaleString()}원</td>
                          <td className="py-2 pr-4 text-right text-violet-400 font-black">{r.totalMargin.toLocaleString()}원</td>
                          <td className="py-2 text-right">
                            {!r.isAdjustment && (
                              <button
                                onClick={() => handleDeleteReturn(date, i)}
                                className="text-zinc-700 hover:text-violet-400 p-1 transition-colors"
                              >
                                <TrashIcon className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}

        {records.length === 0 && (
          <div className="p-12 text-center">
            <p className="text-zinc-600 font-bold text-sm">해당 기간의 반품 데이터가 없습니다.</p>
            <p className="text-zinc-700 text-xs mt-2">발주서/송장 관리 탭의 반품 관리에서 반품을 등록하세요.</p>
          </div>
        )}
      </div>
    );
  };

  /** 가구매 렌더링 */
  const renderFakeOrderView = () => {
    const records = allFakeOrderData;

    // 날짜별로 그룹핑
    const byDate = new Map<string, (ExcludedOrder & { date: string; _idx: number })[]>();
    records.forEach(r => {
      const list = byDate.get(r.date) || [];
      list.push(r);
      byDate.set(r.date, list);
    });

    // 업체별 요약 (역마진 = 가구매 비용 합계)
    const marginOf = (r: ExcludedOrder) =>
      fakePurchaseMargin(findProductByName(pricingConfig?.[r.companyName], r.productName)?.sellingPrice, r.qty || 1) || 0;
    const companyMap = new Map<string, { count: number; qty: number; margin: number }>();
    records.forEach(r => {
      const existing = companyMap.get(r.companyName) || { count: 0, qty: 0, margin: 0 };
      existing.count += 1;
      existing.qty += r.qty || 1;
      existing.margin += marginOf(r);
      companyMap.set(r.companyName, existing);
    });
    const companySummary = Array.from(companyMap.entries()).sort(([, a], [, b]) => b.qty - a.qty);
    const totalQty = records.reduce((s, r) => s + (r.qty || 1), 0);
    const totalMargin = records.reduce((s, r) => s + marginOf(r), 0);

    const cleanOrderNumber = (n: string) => String(n || '').replace(/\s*\(제외\)\s*/, '').trim();

    return (
      <div className="divide-y divide-zinc-900">
        {/* 총 가구매 건수 */}
        {records.length > 0 && (
          <div className="px-6 py-4 flex items-center justify-between bg-zinc-900/30">
            <span className="text-zinc-400 font-black text-xs">기간 총 가구매 제외</span>
            <span className="flex items-baseline gap-3">
              <span className="text-pink-400 font-black text-lg">{records.length}건 / {totalQty}개</span>
              {totalMargin < 0 && <span className="text-rose-500 font-black text-sm">{totalMargin.toLocaleString()}원</span>}
            </span>
          </div>
        )}

        {/* 업체별 요약 테이블 */}
        {companySummary.length > 0 && (
          <div className="p-6">
            <h4 className="text-zinc-500 font-black text-[10px] uppercase tracking-widest mb-3">업체별 가구매 요약</h4>
            <table className="w-full text-left">
              <thead>
                <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest border-b border-zinc-800">
                  <th className="pb-3 pr-4">업체</th>
                  <th className="pb-3 pr-4 text-right">건수</th>
                  <th className="pb-3 pr-4 text-right">수량</th>
                  <th className="pb-3 text-right">역마진</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900/50">
                {companySummary.map(([company, d]) => (
                  <tr key={company} className="text-xs hover:bg-zinc-900/30 transition-colors">
                    <td className="py-3 pr-4 font-bold text-pink-400">{company}</td>
                    <td className="py-3 pr-4 text-right text-zinc-400 font-bold">{d.count}건</td>
                    <td className="py-3 pr-4 text-right text-zinc-400 font-bold">{d.qty}개</td>
                    <td className="py-3 text-right font-bold text-rose-500">{d.margin < 0 ? `${d.margin.toLocaleString()}원` : '-'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-zinc-700 text-sm">
                  <td className="pt-3 font-black text-zinc-400">합계</td>
                  <td className="pt-3 text-right font-black text-zinc-400">{records.length}건</td>
                  <td className="pt-3 text-right font-black text-pink-500">{totalQty}개</td>
                  <td className="pt-3 text-right font-black text-rose-500">{totalMargin < 0 ? `${totalMargin.toLocaleString()}원` : '-'}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* 날짜별 상세 */}
        {Array.from(byDate.entries()).map(([date, recs]) => (
          <div key={`fake-${date}`}>
            <button
              onClick={() => toggleDate(`fake-${date}`)}
              className="w-full px-6 py-4 flex items-center justify-between hover:bg-zinc-900/50 transition-all"
            >
              <div className="flex items-center gap-4">
                <span className="text-white font-black text-sm">{formatDate(date)}</span>
                <span className="text-[10px] bg-pink-500/10 text-pink-400 px-2.5 py-1 rounded-full font-black border border-pink-500/20">
                  {recs.length}건 가구매
                </span>
              </div>
              {expandedDates.has(`fake-${date}`) ? <ChevronUpIcon className="w-4 h-4 text-zinc-600" /> : <ChevronDownIcon className="w-4 h-4 text-zinc-600" />}
            </button>
            {expandedDates.has(`fake-${date}`) && (
              <div className="px-6 pb-4 animate-fade-in">
                <table className="w-full text-left">
                  <thead>
                    <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest">
                      <th className="pb-2 pr-4">업체</th>
                      <th className="pb-2 pr-4">수취인</th>
                      <th className="pb-2 pr-4">품목</th>
                      <th className="pb-2 pr-4">주문번호</th>
                      <th className="pb-2 pr-4 text-right">수량</th>
                      <th className="pb-2 pr-4 text-right">역마진</th>
                      <th className="pb-2 text-right">삭제</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900/50">
                    {recs.map((r, i) => {
                      const m = marginOf(r);
                      return (
                      <tr key={i} className="text-xs">
                        <td className="py-2 pr-4 font-bold text-pink-400">{r.companyName}</td>
                        <td className="py-2 pr-4 font-bold text-zinc-300">{r.recipientName}</td>
                        <td className="py-2 pr-4 text-zinc-400">{r.productName}</td>
                        <td className="py-2 pr-4 text-zinc-500 font-mono">{cleanOrderNumber(r.orderNumber)}</td>
                        <td className="py-2 pr-4 text-right text-zinc-400 font-bold">{r.qty || 1}개</td>
                        <td className="py-2 pr-4 text-right font-bold text-rose-500">{m < 0 ? `${m.toLocaleString()}원` : '-'}</td>
                        <td className="py-2 text-right">
                          <button
                            onClick={() => handleDeleteFakeOrder(date, r._idx)}
                            className="text-zinc-700 hover:text-pink-400 p-1 transition-colors"
                          >
                            <TrashIcon className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))}

        {records.length === 0 && (
          <div className="p-12 text-center">
            <p className="text-zinc-600 font-bold text-sm">해당 기간의 가구매 데이터가 없습니다.</p>
            <p className="text-zinc-700 text-xs mt-2">발주처리 시 가구매 명단과 매칭되어 제외된 주문이 기록 저장 시 여기 표시됩니다.</p>
          </div>
        )}
      </div>
    );
  };

  /** CS 렌더링 */
  const renderCsView = () => {
    const records = allCsData;
    const openCount = records.filter(r => !isCsFullyCompleted(r)).length;

    return (
      <div className="divide-y divide-zinc-900">
        {records.length > 0 && (
          <div className="px-6 py-4 flex items-center justify-between bg-zinc-900/30">
            <span className="text-zinc-400 font-black text-xs">기간 내 CS</span>
            <span className="text-amber-400 font-black text-lg">
              {openCount}건 진행중 <span className="text-zinc-500 text-xs font-bold">/ 총 {records.length}건</span>
            </span>
          </div>
        )}

        {records.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-zinc-600 font-bold text-sm">해당 기간의 CS 데이터가 없습니다.</p>
            <p className="text-zinc-700 text-xs mt-2">발주내역 탭에서 주문을 검색해 CS를 접수하세요.</p>
          </div>
        ) : (
          <div className="p-6 overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest border-b border-zinc-800">
                  <th className="pb-3 pr-4">접수일</th>
                  <th className="pb-3 pr-4">업체</th>
                  <th className="pb-3 pr-4">주문번호</th>
                  <th className="pb-3 pr-4">이름</th>
                  <th className="pb-3 pr-4">사유</th>
                  <th className="pb-3 pr-4">업체방법</th>
                  <th className="pb-3 pr-4">고객방법</th>
                  <th className="pb-3 pr-4 text-right">차감</th>
                  <th className="pb-3 pr-4 text-right">상태</th>
                  <th className="pb-3 text-right">관리</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900/50">
                {records.map(r => (
                  <tr key={r.id} className="text-xs hover:bg-zinc-900/30 transition-colors">
                    <td className="py-3 pr-4 text-zinc-500 font-bold whitespace-nowrap">{formatDate(r.date)}</td>
                    <td className="py-3 pr-4 font-bold text-violet-400 whitespace-nowrap">{r.company}</td>
                    <td className="py-3 pr-4 text-zinc-300 font-mono whitespace-nowrap">{r.orderNumber}</td>
                    <td className="py-3 pr-4 text-zinc-300 font-bold whitespace-nowrap">{r.recipientName}</td>
                    <td className="py-3 pr-4 text-zinc-400">{r.reason}</td>
                    <td className="py-3 pr-4 text-zinc-400 whitespace-nowrap">{r.vendorMethod || '-'}</td>
                    <td className="py-3 pr-4 text-zinc-400 whitespace-nowrap">{r.customerMethod}</td>
                    <td className="py-3 pr-4 text-right whitespace-nowrap">
                      {r.deduction === 'full'
                        ? <span className="text-rose-400 font-black">-{(r.marginPerUnit || 0).toLocaleString()}원</span>
                        : <span className="text-zinc-600">없음</span>}
                    </td>
                    <td className="py-3 pr-4 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        {isCsFullyCompleted(r) && (
                          <span className="px-2 py-1 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                            완료
                          </span>
                        )}
                        {(['vendor', 'customer'] as const).map(side => {
                          const label = side === 'vendor' ? '업체' : '고객';
                          const status = side === 'vendor' ? getCsVendorStatus(r) : getCsCustomerStatus(r);
                          const isDone = status === '완료';
                          return (
                            <button
                              key={side}
                              onClick={() => handleToggleCsSide(r.date, r.id, side)}
                              className={`px-2.5 py-1 rounded-full text-[10px] font-black border transition-colors ${
                                isDone
                                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20'
                                  : 'bg-amber-500/10 text-amber-400 border-amber-500/20 hover:bg-amber-500/20'
                              }`}
                            >
                              {label} {isDone ? '처리완료' : '접수중'}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                    <td className="py-3 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => handleEditCs(r)}
                          className="px-2.5 py-1 rounded-full text-[10px] font-black bg-zinc-700/40 text-zinc-300 border border-zinc-600/40 hover:bg-zinc-700/60 transition-colors"
                        >
                          수정
                        </button>
                        <button
                          onClick={() => handleDeleteCs(r)}
                          disabled={deletingCsKey === r.id}
                          className="px-2.5 py-1 rounded-full text-[10px] font-black bg-rose-500/10 text-rose-400 border border-rose-500/20 hover:bg-rose-500/20 disabled:opacity-50 transition-colors"
                        >
                          {deletingCsKey === r.id ? '삭제 중...' : '삭제'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  /** 업체별정산 렌더링 */
  const renderSettlementView = () => {
    if (filteredHistory.length === 0) {
      return (
        <div className="p-12 text-center">
          <p className="text-zinc-600 font-bold text-sm">해당 기간의 정산 데이터가 없습니다.</p>
        </div>
      );
    }

    // 이 기간에 등장한 업체 목록
    const companies = Array.from(
      new Set(filteredHistory.flatMap(d => d.records.map(r => r.company)))
    ).sort();
    const activeCompany = settlementCompany && companies.includes(settlementCompany)
      ? settlementCompany
      : companies[0] || '';

    // 선택 업체의 날짜별 데이터
    const daysForCompany = filteredHistory
      .map(day => ({
        date: day.date,
        records: day.records.filter(r => r.company === activeCompany),
        summaryText: day.companySettlementTexts?.[activeCompany] || '',
      }))
      .filter(d => d.records.length > 0)
      .sort((a, b) => b.date.localeCompare(a.date)); // 최신 날짜가 위로

    const periodTotal = daysForCompany.reduce(
      (s, d) => s + d.records.reduce((ss, r) => ss + r.totalPrice, 0), 0
    );
    const periodCount = daysForCompany.reduce(
      (s, d) => s + d.records.reduce((ss, r) => ss + r.count, 0), 0
    );

    const handleCopySettlement = () => {
      const lines: string[] = ['날짜\t품목\t수량\t단가\t합계\t일별합계\t남은예치금'];
      daysForCompany.forEach(({ date, records }) => {
        const dayTotal = records.reduce((s, r) => s + r.totalPrice, 0);
        const bal = getDepositBalance(activeCompany, date);
        records.forEach((r, i) => {
          lines.push([i === 0 ? date : '', r.product, r.count, r.supplyPrice, r.totalPrice, i === 0 ? dayTotal : '', i === 0 && bal !== undefined ? bal : ''].join('\t'));
        });
      });
      lines.push(['합계', '', periodCount, '', periodTotal, '', ''].join('\t'));
      navigator.clipboard.writeText(lines.join('\n'));
    };

    return (
      <div className="space-y-3">
        {/* 업체 탭 + 복사 버튼 */}
        <div className="flex flex-wrap gap-1.5 items-center">
          {companies.map(c => (
            <button key={c} onClick={() => setSettlementCompany(c)}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${activeCompany === c ? 'bg-zinc-100 text-zinc-900' : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'}`}>
              {c}
            </button>
          ))}
          <button onClick={handleCopySettlement}
            className="ml-auto px-3 py-1.5 text-xs font-bold rounded-lg bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200 transition-all">
            복사
          </button>
        </div>

        {/* 엑셀형 테이블 */}
        <div className="overflow-x-auto rounded-xl border border-zinc-700">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-zinc-800 text-zinc-400">
                <th className="py-1.5 px-3 text-left font-semibold border-b border-r border-zinc-700 w-24">날짜</th>
                <th className="py-1.5 px-3 text-left font-semibold border-b border-r border-zinc-700">품목</th>
                <th className="py-1.5 px-3 text-right font-semibold border-b border-r border-zinc-700 w-14">수량</th>
                <th className="py-1.5 px-3 text-right font-semibold border-b border-r border-zinc-700 w-24">단가</th>
                <th className="py-1.5 px-3 text-right font-semibold border-b border-r border-zinc-700 w-24">합계</th>
                <th className="py-1.5 px-3 text-right font-semibold border-b border-r border-zinc-700 w-24">일별합계</th>
                <th className="py-1.5 px-3 text-right font-semibold border-b border-zinc-700 w-28">남은 예치금</th>
              </tr>
            </thead>
            <tbody>
              {daysForCompany.map(({ date, records }, dayIdx) => {
                const isEven = dayIdx % 2 === 0;
                const rowBg = isEven ? 'bg-zinc-900' : 'bg-zinc-900/40';
                const dayTotal = records.reduce((s, r) => s + r.totalPrice, 0);
                return records.map((r, i) => (
                  <tr key={`${date}-${i}`} className={`${rowBg} hover:brightness-125 transition-all ${i === 0 && dayIdx !== 0 ? 'border-t-2 border-zinc-600' : 'border-t border-zinc-800/60'}`}>
                    {i === 0 ? (
                      <td rowSpan={records.length} className="py-1.5 px-3 font-bold text-zinc-200 border-r border-zinc-700 align-middle whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{formatDate(date)}</span>
                          <button
                            onClick={() => handleDeleteCompanyDate(date, activeCompany)}
                            title={`${formatDate(date)} ${activeCompany} 기록 삭제`}
                            className="text-zinc-700 hover:text-rose-400 p-0.5 transition-colors shrink-0"
                          >
                            <TrashIcon className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    ) : null}
                    <td className="py-1 px-3 text-zinc-300 border-r border-zinc-800">{r.product}</td>
                    <td className="py-1 px-3 text-right text-zinc-400 border-r border-zinc-800 tabular-nums">{r.count}</td>
                    <td className="py-1 px-3 text-right text-zinc-500 border-r border-zinc-800 tabular-nums">{r.supplyPrice.toLocaleString()}</td>
                    <td className="py-1 px-3 text-right text-zinc-200 font-semibold tabular-nums border-r border-zinc-800">{r.totalPrice.toLocaleString()}</td>
                    {i === 0 ? (
                      <td rowSpan={records.length} className="py-1.5 px-3 text-right text-rose-400 font-bold align-middle tabular-nums">
                        {dayTotal.toLocaleString()}
                      </td>
                    ) : null}
                    {i === 0 ? (() => {
                      const key = `${activeCompany} ${date}`;
                      const bal = getDepositBalance(activeCompany, date);
                      const isEditing = editingDepositKey === key;
                      return (
                        <td rowSpan={records.length} className="py-1.5 px-3 text-right align-middle tabular-nums">
                          {isEditing ? (
                            <input
                              type="number"
                              autoFocus
                              value={editingDepositValue}
                              onChange={e => setEditingDepositValue(e.target.value)}
                              onBlur={() => {
                                const v = parseInt(editingDepositValue, 10);
                                if (!isNaN(v)) saveDepositBalance(activeCompany, date, v);
                                setEditingDepositKey(null);
                              }}
                              onKeyDown={e => {
                                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                                if (e.key === 'Escape') setEditingDepositKey(null);
                              }}
                              className="w-24 bg-zinc-800 border border-emerald-500/50 rounded px-2 py-0.5 text-right text-emerald-300 font-bold tabular-nums focus:outline-none"
                            />
                          ) : (
                            <button
                              onClick={() => { setEditingDepositKey(key); setEditingDepositValue(String(bal ?? '')); }}
                              title="클릭하여 잔액 수정"
                              className={`font-bold transition-colors hover:text-emerald-300 ${bal === undefined ? 'text-zinc-700' : bal < 0 ? 'text-rose-400' : 'text-emerald-400'}`}
                            >
                              {bal === undefined ? '—' : `${bal.toLocaleString()}원`}
                            </button>
                          )}
                        </td>
                      );
                    })() : null}
                  </tr>
                ));
              })}
              {/* 합계 행 */}
              <tr className="bg-zinc-800 border-t-2 border-zinc-600">
                <td colSpan={2} className="py-1.5 px-3 text-zinc-300 font-bold border-r border-zinc-700">합계</td>
                <td className="py-1.5 px-3 text-right text-zinc-200 font-bold border-r border-zinc-700 tabular-nums">{periodCount}</td>
                <td className="py-1.5 px-3 border-r border-zinc-700" />
                <td className="py-1.5 px-3 text-right text-white font-black tabular-nums border-r border-zinc-700">{periodTotal.toLocaleString()}</td>
                <td className="py-1.5 px-3 text-right text-white font-black tabular-nums border-r border-zinc-700">{periodTotal.toLocaleString()}</td>
                {(() => {
                  const latest = daysForCompany.map(d => getDepositBalance(activeCompany, d.date)).find(v => v !== undefined);
                  return (
                    <td className="py-1.5 px-3 text-right font-black tabular-nums">
                      {latest === undefined ? '' : <span className={latest < 0 ? 'text-rose-400' : 'text-emerald-400'}>{latest.toLocaleString()}원</span>}
                    </td>
                  );
                })()}
              </tr>
            </tbody>
          </table>
        </div>

        {/* 기록 시점의 정산요약 원문 (카톡 복사용 텍스트) */}
        {daysForCompany.some(d => d.summaryText) && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold text-zinc-500 px-1">기록된 정산요약</div>
            {daysForCompany.filter(d => d.summaryText).map(({ date, summaryText }) => (
              <details key={date} className="rounded-xl border border-zinc-800 bg-zinc-900/60 group">
                <summary className="flex items-center gap-2 px-3 py-2 cursor-pointer select-none text-xs font-bold text-zinc-300 hover:text-white">
                  <span>{formatDate(date)}</span>
                  <span className="text-zinc-600 font-normal truncate">{(summaryText.split('\n').find(l => /총\s*합계/.test(l)) || '').replace(/\s+/g, ' ').trim()}</span>
                  <button
                    onClick={e => { e.preventDefault(); navigator.clipboard.writeText(summaryText); }}
                    className="ml-auto px-2 py-0.5 text-[11px] font-bold rounded-md bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200 transition-all"
                  >
                    복사
                  </button>
                </summary>
                <pre className="px-3 pb-3 text-xs text-zinc-300 whitespace-pre-wrap font-sans leading-relaxed">{summaryText}</pre>
              </details>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderTrendView = () => {
    const formatVal = (v: number) => {
      if (v === 0) return '';
      return trendMetric === 'count' ? `${v}` : `${v.toLocaleString()}`;
    };

    // 단위(숫자+단위)를 제거해 기본 품목명 추출
    const getBaseName = (name: string): string => {
      const match = name.match(/^(.+?)\s+\d+(?:kg|g|L|ml|개|팩|봉|박스|묶음|세트|인분)\s*$/i);
      return match ? match[1].trim() : name;
    };

    // 품목명에서 kg 단위 추출 (g → kg 변환 포함)
    const getWeightKg = (name: string): number | null => {
      const kg = name.match(/(\d+(?:\.\d+)?)\s*kg\s*$/i);
      if (kg) return parseFloat(kg[1]);
      const g = name.match(/(\d+(?:\.\d+)?)\s*g\s*$/i);
      if (g) return parseFloat(g[1]) / 1000;
      return null;
    };

    const formatKg = (kg: number): string => {
      const rounded = Math.round(kg * 10) / 10;
      return Number.isInteger(rounded) ? `${rounded}kg` : `${rounded}kg`;
    };

    const productRows = Array.from(trendData.entries())
      .map(([name, dateMap]) => ({ name, dateMap }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));

    // 기본 품목명으로 그룹핑 (순서 유지)
    const groups: { base: string; rows: typeof productRows }[] = [];
    productRows.forEach(row => {
      const base = getBaseName(row.name);
      const last = groups[groups.length - 1];
      if (last && last.base === base) {
        last.rows.push(row);
      } else {
        groups.push({ base, rows: [row] });
      }
    });

    const totalByDate = new Map<string, number>();
    const kgByDate = new Map<string, number>();
    // 품목(base)별 날짜별 무게(kg) 소계
    const kgByGroupDate = new Map<string, Map<string, number>>();
    groups.forEach(({ base, rows }) => {
      const dateKgMap = new Map<string, number>();
      trendDates.forEach(date => {
        let kg = 0;
        rows.forEach(({ name, dateMap }) => {
          const w = getWeightKg(name);
          if (w !== null) kg += (dateMap.get(date) || 0) * w;
        });
        dateKgMap.set(date, kg);
      });
      kgByGroupDate.set(base, dateKgMap);
    });
    trendDates.forEach(date => {
      let totalKg = 0;
      productRows.forEach(({ name, dateMap }) => {
        const w = getWeightKg(name);
        if (w !== null) totalKg += (dateMap.get(date) || 0) * w;
      });
      kgByDate.set(date, totalKg);
    });
    trendDates.forEach(date => {
      totalByDate.set(date, productRows.reduce((s, { dateMap }) => s + (dateMap.get(date) || 0), 0));
    });

    // 그래프용 시리즈: 품목(base) 합계 상위 8개 + 나머지는 "기타"로 묶음
    const groupValueAtDate = (rows: typeof productRows, date: string) =>
      rows.reduce((s, r) => s + (r.dateMap.get(date) || 0), 0);
    const groupTotal = (rows: typeof productRows) =>
      trendDates.reduce((s, d) => s + groupValueAtDate(rows, d), 0);
    const sortedGroups = [...groups].sort((a, b) => groupTotal(b.rows) - groupTotal(a.rows));
    const TOP_N = 8;
    const topGroups = sortedGroups.slice(0, TOP_N);
    const otherGroups = sortedGroups.slice(TOP_N);
    const graphSeries: TrendSeries[] = topGroups.map((g, i) => ({
      key: g.base,
      label: g.base,
      color: TREND_PALETTE[i % TREND_PALETTE.length],
      values: trendDates.map(date => groupValueAtDate(g.rows, date)),
    }));
    if (otherGroups.length > 0) {
      graphSeries.push({
        key: '__other__',
        label: `기타 (${otherGroups.length}개)`,
        color: TREND_OTHER_COLOR,
        values: trendDates.map(date => otherGroups.reduce((s, g) => s + groupValueAtDate(g.rows, date), 0)),
      });
    }

    const toggleTrendKey = (key: string) => {
      setTrendHiddenKeys(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
      });
    };

    const renderHourlyView = () => {
      const { byProduct, daysWithData } = trendHourly;
      const productNames = (Array.from(byProduct.keys()) as string[]).sort((a, b) => a.localeCompare(b, 'ko'));
      const activeProduct = trendHourProduct && byProduct.has(trendHourProduct) ? trendHourProduct : '';
      const hours = activeProduct
        ? byProduct.get(activeProduct)!
        : productNames.reduce((acc, n) => { byProduct.get(n)!.forEach((q, h) => { acc[h] += q; }); return acc; }, new Array(24).fill(0) as number[]);
      const total = hours.reduce((s, q) => s + q, 0);
      if (total === 0) {
        return (
          <p className="text-zinc-600 text-sm py-8 text-center">
            이 기간엔 주문 시각 기록이 없어요. 마스터 발주서로 만든 뒤 기록하면 그날부터 쌓여요.
          </p>
        );
      }
      const max = Math.max(...hours, 1);
      const peak = hours.indexOf(Math.max(...hours));
      return (
        <div className="space-y-3 max-w-md">
          <div className="flex flex-col gap-1">
            <select value={activeProduct} onChange={e => setTrendHourProduct(e.target.value)}
              className="bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-zinc-200 w-fit">
              <option value="">전체 품목</option>
              {productNames.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
            <p className="text-xs text-zinc-500">
              {daysWithData}일치 · 총 {total.toLocaleString()}개 · 가장 많은 때 <span className="text-violet-300 font-bold">{peak}시</span> ({hours[peak].toLocaleString()}개)
            </p>
          </div>
          <div className="space-y-0.5">
            {hours.map((q, h) => (
              <div key={h} className="flex items-center gap-2 text-xs">
                <span className="w-9 text-right text-zinc-500 tabular-nums">{h}시</span>
                <div className="flex-1 h-4 bg-zinc-900 rounded">
                  {q > 0 && <div className={`h-4 rounded ${h === peak ? 'bg-violet-400' : 'bg-violet-500/60'}`} style={{ width: `${(q / max) * 100}%` }} />}
                </div>
                <span className="w-20 text-right text-zinc-300 tabular-nums">
                  {q > 0 ? <>{q.toLocaleString()}<span className="text-zinc-600 ml-1">{Math.round((q / total) * 100)}%</span></> : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      );
    };

    return (
      <div className="space-y-4">
        {/* 컨트롤 */}
        <div className="flex flex-wrap items-center gap-3">
          {trendViewType !== 'hourly' && <div className="flex gap-1 bg-zinc-900 rounded-xl p-1 w-fit">
            {([['count', '수량'], ['totalPrice', '매출'], ['margin', '마진']] as const).map(([key, label]) => (
              <button key={key} onClick={() => setTrendMetric(key as typeof trendMetric)}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${trendMetric === key ? 'bg-violet-500 text-white' : 'text-zinc-500 hover:text-white'}`}>
                {label}
              </button>
            ))}
          </div>}
          <div className="flex gap-1 bg-zinc-900 rounded-xl p-1 w-fit">
            {([['table', '테이블'], ['graph', '그래프'], ['hourly', '시간대']] as const).map(([key, label]) => (
              <button key={key} onClick={() => setTrendViewType(key as typeof trendViewType)}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${trendViewType === key ? 'bg-violet-500 text-white' : 'text-zinc-500 hover:text-white'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* 업체 탭 */}
        <div className="flex flex-wrap gap-2">
          {trendCompanies.map(c => (
            <button key={c} onClick={() => setTrendCompany(c)}
              className={`px-4 py-2 text-xs font-bold rounded-xl transition-all ${trendActiveCompany === c ? 'bg-violet-500 text-white shadow-lg shadow-violet-900/20' : 'bg-zinc-800 text-zinc-400 hover:text-white'}`}>
              {c}
            </button>
          ))}
        </div>

        {trendViewType === 'hourly' ? renderHourlyView() : trendViewType === 'graph' ? (
          <TrendLineChart
            series={graphSeries}
            dates={trendDates}
            hiddenKeys={trendHiddenKeys}
            onToggleKey={toggleTrendKey}
            formatVal={formatVal}
          />
        ) : productRows.length === 0 ? (
          <p className="text-zinc-600 text-sm py-8 text-center">데이터 없음</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="text-sm border-collapse">
              <thead>
                <tr className="text-zinc-500 text-xs border-b-2 border-zinc-700">
                  <th className="text-left py-2 px-3 font-bold whitespace-nowrap sticky left-0 bg-zinc-950 z-10 border-r border-zinc-700">품목명</th>
                  {trendDates.map(date => (
                    <th key={date} className="py-2 px-2 font-bold text-center whitespace-nowrap min-w-[36px]">
                      {parseInt(date.slice(8))}
                    </th>
                  ))}
                  <th className="py-2 px-3 font-bold text-center whitespace-nowrap min-w-[48px] border-l border-zinc-700 text-violet-400">합계</th>
                </tr>
              </thead>
              <tbody>
                {groups.map(({ base, rows }) => (
                  <React.Fragment key={base}>
                    {rows.map(({ name, dateMap }) => {
                      const rowTotal = trendDates.reduce((s, d) => s + (dateMap.get(d) || 0), 0);
                      return (
                        <tr key={name} className="border-b border-zinc-800/40 hover:bg-zinc-800/20">
                          <td className="py-1.5 px-3 text-zinc-300 whitespace-nowrap sticky left-0 bg-zinc-950 border-r border-zinc-800">{name}</td>
                          {trendDates.map(date => (
                            <td key={date} className="py-1.5 px-2 text-center text-zinc-400 tabular-nums">
                              {formatVal(dateMap.get(date) || 0)}
                            </td>
                          ))}
                          <td className="py-1.5 px-3 text-center text-zinc-300 tabular-nums border-l border-zinc-700 font-semibold">
                            {formatVal(rowTotal)}
                          </td>
                        </tr>
                      );
                    })}
                    {rows.length > 1 && (
                      <tr className="border-t border-zinc-700 border-b-2 border-b-zinc-700">
                        <td className="py-1.5 px-3 font-bold text-zinc-400 whitespace-nowrap sticky left-0 bg-zinc-900 border-r border-zinc-700 text-xs">{base} 합계</td>
                        {trendDates.map(date => {
                          const sub = rows.reduce((s, { dateMap }) => s + (dateMap.get(date) || 0), 0);
                          const subKg = kgByGroupDate.get(base)?.get(date) || 0;
                          return (
                            <td key={date} className="py-1.5 px-2 text-center font-bold text-zinc-300 tabular-nums bg-zinc-900 text-xs">
                              {formatVal(sub)}
                              {trendMetric === 'count' && sub > 0 && subKg > 0 && (
                                <span className="text-zinc-500 font-medium text-[9px] ml-0.5">({formatKg(subKg)})</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="py-1.5 px-3 text-center font-bold text-zinc-300 tabular-nums bg-zinc-900 text-xs border-l border-zinc-700">
                          {formatVal(trendDates.reduce((s, date) => s + rows.reduce((ss, { dateMap }) => ss + (dateMap.get(date) || 0), 0), 0))}
                          {trendMetric === 'count' && (() => {
                            const groupTotalKg = trendDates.reduce((s, date) => s + (kgByGroupDate.get(base)?.get(date) || 0), 0);
                            return groupTotalKg > 0 ? <span className="text-zinc-500 font-medium text-[9px] ml-0.5">({formatKg(groupTotalKg)})</span> : null;
                          })()}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
                <tr className="border-t-2 border-zinc-600">
                  <td className="py-2 px-3 font-black text-zinc-100 whitespace-nowrap sticky left-0 bg-zinc-900 border-r border-zinc-700">총계</td>
                  {trendDates.map(date => {
                    const total = totalByDate.get(date) || 0;
                    const kg = kgByDate.get(date) || 0;
                    return (
                      <td key={date} className="py-2 px-2 text-center font-black text-zinc-100 tabular-nums bg-zinc-900 whitespace-nowrap">
                        {formatVal(total)}
                        {trendMetric === 'count' && total > 0 && kg > 0 && (
                          <span className="text-zinc-500 font-medium text-[10px] ml-0.5">({formatKg(kg)})</span>
                        )}
                      </td>
                    );
                  })}
                  <td className="py-2 px-3 text-center font-black text-violet-300 tabular-nums bg-zinc-900 border-l border-zinc-700 whitespace-nowrap">
                    {formatVal(trendDates.reduce((s, date) => s + (totalByDate.get(date) || 0), 0))}
                    {trendMetric === 'count' && (() => {
                      const totalKg = trendDates.reduce((s, date) => s + (kgByDate.get(date) || 0), 0);
                      return totalKg > 0 ? <span className="text-zinc-500 font-medium text-[10px] ml-0.5">({formatKg(totalKg)})</span> : null;
                    })()}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  const renderMonthlyAnalysisView = () => {
    const { productMonthMargin, monthExpenses, months, products, expenseCategories } = monthlyAnalysisData;
    if (months.length === 0) {
      return (
        <div className="p-12 text-center">
          <p className="text-zinc-600 font-bold text-sm">{selectedYear}년 마진 데이터가 없습니다.</p>
        </div>
      );
    }

    // 히트맵 색상 계산 (양수: 에메랄드, 음수: 로즈)
    const getHeatColor = (value: number, max: number) => {
      if (value === 0 || max === 0) return '';
      const intensity = Math.min(Math.abs(value) / max, 1);
      if (value > 0) return `rgba(16, 185, 129, ${0.08 + intensity * 0.35})`;
      return `rgba(244, 63, 94, ${0.08 + intensity * 0.35})`;
    };

    // 테이블1: 품목별 순이익의 최대값
    const allMarginValues = products.flatMap(p =>
      months.map(m => productMonthMargin.get(p.name)?.get(m) || 0)
    );
    const maxMargin = Math.max(...allMarginValues.map(Math.abs), 1);

    // 월별 마진 합계
    const monthMarginTotals = months.map(m =>
      products.reduce((sum, p) => sum + (productMonthMargin.get(p.name)?.get(m) || 0), 0)
    );
    const annualMarginTotal = monthMarginTotals.reduce((s, v) => s + v, 0);

    // 테이블2: 월별 비용 합계
    const monthExpenseTotals = months.map(m => monthExpenses.get(m)?.total || 0);
    const annualExpenseTotal = monthExpenseTotals.reduce((s, v) => s + v, 0);

    // 월별 실질 순수익
    const monthNetTotals = months.map((m, i) => monthMarginTotals[i] - monthExpenseTotals[i]);
    const annualNetTotal = annualMarginTotal - annualExpenseTotal;
    const maxNet = Math.max(...monthNetTotals.map(Math.abs), 1);

    return (
      <div className="divide-y divide-zinc-900">
        {/* 테이블 1: 품목별 순이익 히트맵 */}
        <div className="p-6">
          <div className="flex items-center gap-3 mb-4">
            <span className="text-emerald-400 text-lg">📊</span>
            <h3 className="text-white font-black text-sm uppercase tracking-widest">{selectedYear}년 품목별 순이익</h3>
            <span className="text-[10px] bg-emerald-500/10 text-emerald-400 px-2.5 py-1 rounded-full font-black border border-emerald-500/20">
              연간 {annualMarginTotal.toLocaleString()}원
            </span>
          </div>
          <div className="overflow-x-auto custom-scrollbar">
            <table className="w-full text-left min-w-[600px]">
              <thead>
                <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest border-b border-zinc-800">
                  <th className="pb-2 pr-3 sticky left-0 bg-zinc-900/90 backdrop-blur-sm z-10">품목</th>
                  {months.map(m => (
                    <th key={m} className="pb-2 px-2 text-right whitespace-nowrap">{m}월</th>
                  ))}
                  <th className="pb-2 pl-3 text-right border-l border-zinc-800">연간합계</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900/30">
                {products.map(p => (
                  <tr key={p.name} className="text-xs group">
                    <td className="py-2.5 pr-3 font-bold text-zinc-300 sticky left-0 bg-zinc-900/90 backdrop-blur-sm z-10 group-hover:text-white transition-colors">{p.name}</td>
                    {months.map(m => {
                      const val = productMonthMargin.get(p.name)?.get(m) || 0;
                      return (
                        <td key={m} className="py-2.5 px-2 text-right font-mono tabular-nums" style={{ background: getHeatColor(val, maxMargin) }}>
                          <span className={val > 0 ? 'text-emerald-400 font-bold' : val < 0 ? 'text-violet-400 font-bold' : 'text-zinc-700'}>
                            {val === 0 ? '-' : val.toLocaleString()}
                          </span>
                        </td>
                      );
                    })}
                    <td className={`py-2.5 pl-3 text-right font-black border-l border-zinc-800 ${p.annualTotal > 0 ? 'text-emerald-400' : p.annualTotal < 0 ? 'text-violet-400' : 'text-zinc-600'}`}>
                      {p.annualTotal.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-zinc-700 text-xs font-black">
                  <td className="py-3 pr-3 text-zinc-400 sticky left-0 bg-zinc-900/90 backdrop-blur-sm z-10">월합계</td>
                  {monthMarginTotals.map((total, i) => (
                    <td key={months[i]} className={`py-3 px-2 text-right ${total > 0 ? 'text-emerald-400' : total < 0 ? 'text-violet-400' : 'text-zinc-600'}`}>
                      {total.toLocaleString()}
                    </td>
                  ))}
                  <td className={`py-3 pl-3 text-right border-l border-zinc-800 text-base ${annualMarginTotal > 0 ? 'text-emerald-400' : 'text-violet-400'}`}>
                    {annualMarginTotal.toLocaleString()}원
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        {/* 테이블 2: 실질 순수익 (마진 - 비용) */}
        <div className="p-6">
          <div className="flex items-center gap-3 mb-4">
            <span className="text-violet-400 text-lg">💰</span>
            <h3 className="text-white font-black text-sm uppercase tracking-widest">{selectedYear}년 실질 순수익</h3>
            <span className={`text-[10px] px-2.5 py-1 rounded-full font-black border ${annualNetTotal >= 0 ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-violet-500/10 text-violet-400 border-violet-500/20'}`}>
              연간 {annualNetTotal.toLocaleString()}원
            </span>
          </div>
          <div className="overflow-x-auto custom-scrollbar">
            <table className="w-full text-left min-w-[600px]">
              <thead>
                <tr className="text-zinc-600 text-[10px] font-black uppercase tracking-widest border-b border-zinc-800">
                  <th className="pb-2 pr-3 sticky left-0 bg-zinc-900/90 backdrop-blur-sm z-10">항목</th>
                  {months.map(m => (
                    <th key={m} className="pb-2 px-2 text-right whitespace-nowrap">{m}월</th>
                  ))}
                  <th className="pb-2 pl-3 text-right border-l border-zinc-800">연간합계</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900/30">
                {/* 품목별 마진 합계 */}
                <tr className="text-xs">
                  <td className="py-2.5 pr-3 font-bold text-emerald-400 sticky left-0 bg-zinc-900/90 backdrop-blur-sm z-10">품목 마진 합계</td>
                  {monthMarginTotals.map((v, i) => (
                    <td key={months[i]} className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-400 font-bold">
                      {v === 0 ? '-' : v.toLocaleString()}
                    </td>
                  ))}
                  <td className="py-2.5 pl-3 text-right font-black text-emerald-400 border-l border-zinc-800">{annualMarginTotal.toLocaleString()}</td>
                </tr>
                {/* 비용 카테고리별 */}
                {expenseCategories.map(cat => (
                  <tr key={cat} className="text-xs group">
                    <td className="py-2.5 pr-3 font-bold text-violet-400/70 sticky left-0 bg-zinc-900/90 backdrop-blur-sm z-10 group-hover:text-violet-400 transition-colors">- {cat}</td>
                    {months.map(m => {
                      const val = monthExpenses.get(m)?.byCategory.get(cat) || 0;
                      return (
                        <td key={m} className="py-2.5 px-2 text-right font-mono tabular-nums text-violet-400/70">
                          {val === 0 ? '-' : `-${val.toLocaleString()}`}
                        </td>
                      );
                    })}
                    <td className="py-2.5 pl-3 text-right font-bold text-violet-400/70 border-l border-zinc-800">
                      -{months.reduce((s, m) => s + (monthExpenses.get(m)?.byCategory.get(cat) || 0), 0).toLocaleString()}
                    </td>
                  </tr>
                ))}
                {/* 비용 소계 */}
                <tr className="text-xs border-t border-zinc-800">
                  <td className="py-2.5 pr-3 font-bold text-violet-400 sticky left-0 bg-zinc-900/90 backdrop-blur-sm z-10">비용 합계</td>
                  {monthExpenseTotals.map((v, i) => (
                    <td key={months[i]} className="py-2.5 px-2 text-right font-mono tabular-nums text-violet-400 font-bold">
                      {v === 0 ? '-' : `-${v.toLocaleString()}`}
                    </td>
                  ))}
                  <td className="py-2.5 pl-3 text-right font-black text-violet-400 border-l border-zinc-800">-{annualExpenseTotal.toLocaleString()}</td>
                </tr>
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-zinc-700 text-xs font-black">
                  <td className="py-3 pr-3 text-white sticky left-0 bg-zinc-900/90 backdrop-blur-sm z-10">실질 순수익</td>
                  {monthNetTotals.map((v, i) => (
                    <td key={months[i]} className="py-3 px-2 text-right" style={{ background: getHeatColor(v, maxNet) }}>
                      <span className={v > 0 ? 'text-emerald-400' : v < 0 ? 'text-violet-400' : 'text-zinc-600'}>
                        {v.toLocaleString()}
                      </span>
                    </td>
                  ))}
                  <td className={`py-3 pl-3 text-right text-base border-l border-zinc-800 ${annualNetTotal >= 0 ? 'text-emerald-400' : 'text-violet-400'}`}>
                    {annualNetTotal.toLocaleString()}원
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>
    );
  };

  const tabs: [ViewMode, string][] = [
    ['settlement', '업체별정산'],
    ['trend', '판매추이'],
    ['orders', '발주내역'],
    ['invoices', '송장내역'],
    ['margin', '합계표(마진)'],
    ['returns', '반품'],
    ['fake', '가구매'],
    ['cs', 'CS'],
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      {/* 업무일지 업로드 영역 */}
      <section
        className="bg-zinc-900/60 rounded-[2.5rem] p-6 border border-zinc-800 shadow-2xl backdrop-blur-md"
        onDragOver={e => e.preventDefault()}
        onDrop={handleDrop}
      >
        <div className="flex flex-col md:flex-row items-center gap-4">
          <div className="flex-1 w-full">
            <div
              className="border-2 border-dashed border-zinc-700 hover:border-violet-500/50 rounded-2xl p-6 text-center cursor-pointer transition-all"
              onClick={() => fileInputRef.current?.click()}
            >
              <UploadIcon className="w-8 h-8 text-zinc-600 mx-auto mb-2" />
              <p className="text-zinc-400 font-bold text-sm">업무일지 엑셀 파일 업로드</p>
              <p className="text-zinc-600 text-[10px] mt-1">여러 파일을 한번에 드래그하거나 선택할 수 있습니다 (.xlsx)</p>
              <p className="text-zinc-700 text-[10px] mt-0.5">파일명에서 날짜를 자동 인식합니다 (예: 2026-02-10_업무일지.xlsx)</p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls"
              multiple
              className="hidden"
              onChange={e => handleImportFiles(e.target.files)}
            />
          </div>
          {importStatus && (
            <div className={`px-4 py-2 rounded-xl text-xs font-bold animate-pop-in ${importStatus.includes('완료') ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'bg-violet-500/10 text-violet-400 border border-violet-500/20'
              }`}>
              {importStatus}
            </div>
          )}
          {isImporting && (
            <div className="px-4 py-2 rounded-xl text-xs font-bold bg-zinc-800 text-zinc-400 border border-zinc-700 animate-pulse">
              처리 중...
            </div>
          )}
        </div>
      </section>

      {/* 헤더 + 날짜 선택 */}
      <section className="bg-zinc-900/60 rounded-[2.5rem] p-6 border border-zinc-800 shadow-2xl backdrop-blur-md">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="bg-violet-500/10 p-4 rounded-[1.5rem] border border-violet-500/20 shadow-inner">
                <span className="text-3xl">📊</span>
              </div>
              <div>
                <h2 className="text-zinc-500 font-black text-[10px] uppercase tracking-[0.2em] mb-0.5">
                  {periodLabel} 매출현황
                </h2>
                <div className="flex items-baseline gap-2">
                  <span className="text-[11px] text-emerald-500 font-black self-center">총 마진</span>
                  <span className="text-4xl font-black text-white">{allMarginData.total.toLocaleString()}</span>
                  <span className="text-xl font-black text-violet-500">원</span>
                </div>
                <div className="flex gap-3 mt-1">
                  <span className="text-[11px] text-zinc-500 font-bold">총 {monthTotalCount}건</span>
                  <span className="text-[11px] text-zinc-400 font-bold">발주금액 {monthTotal.toLocaleString()}원</span>
                  <button
                    onClick={() => setShowQuarterly(v => !v)}
                    className={`text-[11px] font-black underline underline-offset-2 ${showQuarterly ? 'text-violet-400' : 'text-zinc-400 hover:text-white'}`}
                  >
                    분기별 {showQuarterly ? '접기' : '보기'}
                  </button>
                  {allReturnData.total < 0 && (
                    <span className="text-[11px] text-violet-400 font-bold">반품 {allReturnData.total.toLocaleString()}원</span>
                  )}
                  {allMarginData.total > 0 && allReturnData.total < 0 && (
                    <span className={`text-[11px] font-black ${allMarginData.total + allReturnData.total >= 0 ? 'text-emerald-400' : 'text-violet-400'}`}>
                      순수익 {(allMarginData.total + allReturnData.total).toLocaleString()}원
                    </span>
                  )}
                  <span className="text-[11px] text-zinc-600 font-bold">{filteredHistory.length}일 기록</span>
                  {allDepositData.total > 0 && (
                    <span className="text-[11px] text-emerald-400 font-bold">입금 {allDepositData.total.toLocaleString()}원</span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {/* 월별 / 기간 토글 */}
              <div className="flex p-1 bg-zinc-950 rounded-xl border border-zinc-800">
                <button
                  onClick={() => setDateMode('month')}
                  className={`px-3 py-1.5 text-[11px] font-black rounded-lg transition-all ${dateMode === 'month' ? 'bg-violet-500 text-white' : 'text-zinc-500 hover:text-white'
                    }`}
                >
                  월별
                </button>
                <button
                  onClick={() => setDateMode('range')}
                  className={`px-3 py-1.5 text-[11px] font-black rounded-lg transition-all ${dateMode === 'range' ? 'bg-violet-500 text-white' : 'text-zinc-500 hover:text-white'
                    }`}
                >
                  기간
                </button>
              </div>
              <button
                onClick={handleExportExcel}
                disabled={filteredHistory.length === 0}
                className="flex items-center gap-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white px-4 py-2.5 rounded-xl font-black text-xs transition-all border border-zinc-700 disabled:opacity-30"
              >
                <ArrowDownTrayIcon className="w-4 h-4" />
                <span>엑셀</span>
              </button>
            </div>
          </div>

          {showQuarterly && isActive && (
            <QuarterlyOrderAmount
              year={dateMode === 'range' ? parseInt(rangeEnd.slice(0, 4)) || selectedYear : selectedYear}
              businessId={businessId}
              refreshKey={refreshTrigger?.n}
            />
          )}

          {/* 날짜 선택 영역 */}
          {dateMode === 'month' ? (
            <div className="flex items-center gap-3 flex-wrap">
              <select
                value={selectedYear}
                onChange={e => {
                  const yr = parseInt(e.target.value);
                  setSelectedYear(yr);
                  setSelectedMonth(yr < now.getFullYear() ? 12 : now.getMonth() + 1);
                }}
                className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-sm font-black text-white focus:ring-1 focus:ring-violet-500/30 outline-none"
              >
                {availableYears.map(y => (
                  <option key={y} value={y}>{y}년</option>
                ))}
              </select>
              <div className="flex flex-wrap gap-1">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(m => {
                  const hasData = availableMonthsForYear.includes(m);
                  const isSelected = m === selectedMonth;
                  return (
                    <button
                      key={m}
                      onClick={() => setSelectedMonth(m)}
                      className={`w-9 h-9 rounded-lg text-[11px] font-black transition-all ${isSelected
                          ? 'bg-violet-500 text-white shadow-lg shadow-violet-900/30'
                          : hasData
                            ? 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700 border border-zinc-700'
                            : 'bg-zinc-900/50 text-zinc-700 border border-zinc-800/50'
                        }`}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={rangeStart}
                  onChange={e => setRangeStart(e.target.value)}
                  className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-sm font-black text-white focus:ring-1 focus:ring-violet-500/30 outline-none"
                />
                <span className="text-zinc-500 font-black text-sm">~</span>
                <input
                  type="date"
                  value={rangeEnd}
                  onChange={e => setRangeEnd(e.target.value)}
                  className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-sm font-black text-white focus:ring-1 focus:ring-violet-500/30 outline-none"
                />
              </div>
              {/* 빠른 선택 버튼 */}
              <div className="flex gap-1">
                {[
                  { label: '최근 7일', days: 7 },
                  { label: '최근 30일', days: 30 },
                  { label: '최근 90일', days: 90 },
                ].map(({ label, days }) => (
                  <button
                    key={days}
                    onClick={() => {
                      const end = new Date();
                      const start = new Date();
                      start.setDate(start.getDate() - days + 1);
                      setRangeStart(start.toLocaleDateString('en-CA'));
                      setRangeEnd(end.toLocaleDateString('en-CA'));
                    }}
                    className="px-3 py-2 text-[11px] font-black bg-zinc-800 text-zinc-400 hover:text-white hover:bg-zinc-700 rounded-lg border border-zinc-700 transition-all"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 뷰 모드 탭 */}
      <div className="flex justify-center">
        <nav className="flex p-1.5 bg-zinc-900 rounded-2xl border border-zinc-800 shadow-xl flex-wrap gap-0.5">
          {tabs.map(([mode, label]) => (
            <button
              key={mode}
              onClick={() => setViewMode(mode)}
              className={`px-4 py-2.5 text-xs font-black rounded-xl transition-all ${viewMode === mode ? 'bg-violet-500 text-white shadow-lg shadow-violet-900/20' : 'text-zinc-500 hover:text-white'
                }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </div>

      {filteredHistory.length === 0 ? (
        <div className="bg-zinc-900/40 rounded-[2.5rem] p-12 border border-zinc-800 text-center">
          <p className="text-zinc-600 font-bold text-sm">{periodLabel} 매출 데이터가 없습니다.</p>
          <p className="text-zinc-700 text-xs mt-2">위에서 업무일지 엑셀 파일을 업로드하거나, 발주서/송장 관리 탭에서 기록 버튼을 눌러 기록하세요.</p>
        </div>
      ) : (
        <section className="bg-zinc-900/40 rounded-[2.5rem] border border-zinc-800 shadow-2xl overflow-hidden">
          {viewMode === 'settlement' && renderSettlementView()}
          {viewMode === 'orders' && renderOrdersView()}
          {viewMode === 'invoices' && renderInvoicesView()}
          {viewMode === 'margin' && renderMarginView()}
          {viewMode === 'returns' && renderReturnView()}
          {viewMode === 'fake' && renderFakeOrderView()}
          {viewMode === 'cs' && renderCsView()}
          {viewMode === 'trend' && renderTrendView()}
        </section>
      )}

      {csDraft && (
        <CsEntryModal
          businessId={businessId}
          pricingConfig={pricingConfig}
          draft={csDraft}
          onChange={setCsDraft}
          onClose={closeCsModal}
          onSaved={handleCsSaved}
          editing={editingCs || undefined}
        />
      )}
    </div>
  );
};

export default SalesTracker;
