
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
declare var XLSX: any;
import BusinessColumn from './components/BusinessColumn';
import AddBusinessModal from './components/AddBusinessModal';
import CoupangDownloader from './components/CoupangDownloader';
import PricingEditor from './components/PricingEditor';
import SharedMasterUpload, { type UploadResult } from './components/SharedMasterUpload';
import ConsolidatedInvoicePanel, { type InvoiceResult, type CourierItem } from './components/ConsolidatedInvoicePanel';
import { useMailInvoiceWatcher, type EmailInvoiceStatus } from './hooks/useMailInvoiceWatcher';
import { useAdminInvoiceFetcher } from './hooks/useAdminInvoiceFetcher';
import ConsolidatedCsPanel from './components/ConsolidatedCsPanel';
import ManualOrderHubPanel from './components/ManualOrderHubPanel';
import OrdererSearchPanel from './components/OrdererSearchPanel';
import { normalizeForSearch } from './components/CsEntryModal';
import RegisteredProductCounter from './components/RegisteredProductCounter';
import { ChartBarIcon, PlusCircleIcon, PencilIcon, ArrowPathIcon, ArrowDownTrayIcon, ArrowUpTrayIcon, TruckIcon, HomeIcon, TrashIcon, EllipsisHorizontalIcon, DocumentArrowUpIcon, UserGroupIcon, PhoneIcon, BanknotesIcon, ClipboardDocumentListIcon, MegaphoneIcon, MagnifyingGlassIcon, CalculatorIcon, BuildingStorefrontIcon } from './components/icons';
import { useSharedSuppliers, useCourierTemplates, useUrgentNotice, useCompanyMemos } from './hooks/useFirestore';
import { mergeSettlementMap, loadSettlementUploads, undoSettlementUpload, subscribeMissionHubFeed, fetchMissionHubFeedFromServer, type MissionHubFeed, requestMissionClear, subscribeMissionClearRequest, type MissionClearRequest, requestMissionOrderFix, subscribeMissionOrderFix, type MissionOrderFixRequest, requestMissionMemoAction, subscribeMissionMemoRequest, subscribePendingMissionMemoRequests, type PendingMissionMemoRequest, type MissionMemoAction, type SettlementUploadRecord } from './services/firestoreService';
import { useBusinessList } from './hooks/useBusinessList';
import { subscribeWingInbox } from './services/wingInbox';
import { requestLotteReserve, subscribeLotteWaybills, claimLotteAutoUpload, finishLotteAutoUpload, lotteTrackingMap, findLotteTemplate, localYMD, type LotteBatch, type LotteOrder, type LotteReservePick } from './services/lotteReserve';
import { SentOrderToast } from './components/SentOrdersBar';
import WorkTimeline, { resetWorkTimeline } from './components/WorkTimeline';
import ScheduleCalendar from './components/ScheduleCalendar';
import { migrateLocalStorageToFirestore } from './services/migration';
import type { CourierTemplate, CompanyConfig, ManualOrder } from './types';
import { resolveSenderColumns, readCourierTrackingMap } from './types';

// 400레벨 원색을 약간 어둡게 (투명도 레이어 대신 직접 혼합한 값)
function dimThemeColor(color: string): string {
  if (!color || color === '#09090b') return color;
  // hex를 rgb로 파싱 후 70%로 어둡게
  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5, 7), 16);
  const factor = 0.62;
  const dr = Math.round(r * factor);
  const dg = Math.round(g * factor);
  const db = Math.round(b * factor);
  return `#${dr.toString(16).padStart(2, '0')}${dg.toString(16).padStart(2, '0')}${db.toString(16).padStart(2, '0')}`;
}

const FAKE_ORDER_KEY = 'globalFakeOrderInput';
const FAKE_ORDER_TS_KEY = 'globalFakeOrderInputTs';
const FAKE_TTL = 48 * 60 * 60 * 1000;

function loadPersistedFakeOrder(): string {
  try {
    const saved = localStorage.getItem(FAKE_ORDER_KEY);
    const ts = localStorage.getItem(FAKE_ORDER_TS_KEY);
    if (saved && ts && Date.now() - Number(ts) < FAKE_TTL) return saved;
  } catch {}
  return '';
}

// 일괄 입금목록 하단 직접 입력: 만료 없이 "초기화" 누르기 전까지 유지 (모달을 닫거나 다른 패널로 이동해도 보존)
const BULK_DEPOSIT_PASTE_KEY = 'bulkDepositPasteText';
const readLs = (key: string) => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } };
const writeLs = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch {} };
// 빈 줄·앞뒤 공백 무시하고 같은 내용인지
const sameLines = (a: string, b: string) => {
  const norm = (t: string) => t.split('\n').map(l => l.trim()).filter(Boolean).join('\n');
  return norm(a) === norm(b);
};
const MISSION_CLEAR_REQ_KEY = 'missionClearRequestId';
// 가져오기로 받은 가구매 항목 id — 미션클리어 때 화면에 있는 명단만 예약완료하려고 같이 보관
const MISSION_FAKE_ITEMS_KEY = 'missionHubImportedFakeItems';
function loadPersistedBulkDepositPaste(): string {
  try {
    return localStorage.getItem(BULK_DEPOSIT_PASTE_KEY) || '';
  } catch {
    return '';
  }
}

// 긴급공지: 만료 없이 수동 삭제 전까지 유지 (가구매 명단과 달리 TTL 없음).
// 발주서 생성(마스터/N차 업로드) 시마다 팝업으로 띄워 깜빡하기 쉬운 주소변경 등을 상기시킴.
// Firestore(config/urgentNotice)에 동기화되어 여러 컴퓨터에서 동일하게 보임 (useUrgentNotice 훅).

// "사업자_이름_주문번호" 또는 이름 없이 "사업자_주문번호" 형식 파싱 (이름에 _가 있어도 마지막 _로 분리)
const SPECIAL_MATCH_KEYWORDS = ['실배'];
const isSpecialMatchOrderNum = (orderNum: string) => SPECIAL_MATCH_KEYWORDS.some(kw => orderNum.includes(kw));
// 택배로 보낼 가구매 줄 수 — 실배(사업자_이름_주문번호_실배)는 진짜로 배송되는 거라 택배 양식에 안 들어가니 뺀다
const courierFakeLineCount = (text: string | undefined) =>
  String(text || '').split('\n').filter(l => l.trim() && !isSpecialMatchOrderNum(l.trim().slice(l.trim().lastIndexOf('_') + 1))).length;

function parseGlobalFakeLine(line: string, businesses: { id: string; displayName: string }[]) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const firstUnderscore = trimmed.indexOf('_');
  if (firstUnderscore === -1) return null;
  const businessName = trimmed.slice(0, firstUnderscore);
  const rest = trimmed.slice(firstUnderscore + 1);
  if (!rest) return null;
  const lastUnderscore = rest.lastIndexOf('_');
  // 밑줄이 하나뿐이면(이름 없이 사업자_주문번호) rest 전체가 주문번호
  let name = lastUnderscore === -1 ? '' : rest.slice(0, lastUnderscore);
  const orderNum = lastUnderscore === -1 ? rest : rest.slice(lastUnderscore + 1);
  if (!orderNum) return null;
  // 사업자_이름_주문번호_실배: 실제로 배송되는 가구매 — 발주서·정산요약엔 남기고 매출현황 마진에서만 뺀다.
  // orderNum은 '실배' 그대로 둬서 기존 실배 처리(자동 매칭, 발주서에서 안 뺌)를 그대로 타고, 주문번호는 realShipOrderNum으로 따로 넘긴다.
  let realShipOrderNum = '';
  if (isSpecialMatchOrderNum(orderNum)) {
    const i = name.lastIndexOf('_');
    const maybeNum = i === -1 ? name : name.slice(i + 1);
    if (/^[A-Za-z0-9-]{5,}$/.test(maybeNum)) {
      realShipOrderNum = maybeNum;
      name = i === -1 ? '' : name.slice(0, i);
    }
  }
  const business = businesses.find(b => b.displayName === businessName || b.id === businessName);
  return { businessName, name, orderNum, realShipOrderNum, businessId: business?.id ?? null };
}

const App: React.FC = () => {
  const [showAddModal, setShowAddModal] = useState(false);
  const [showCoupang, setShowCoupang] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [showInvoice, setShowInvoice] = useState(false);
  const [showStatus, setShowStatus] = useState(false);
  const [showGlobalFake, setShowGlobalFake] = useState(false);
  const [showSupplierLibrary, setShowSupplierLibrary] = useState(false);
  const [showCs, setShowCs] = useState(false);
  const [showManualHub, setShowManualHub] = useState(false);
  const [showOrdererSearch, setShowOrdererSearch] = useState(false);
  const [showRegCounter, setShowRegCounter] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false); // 달력은 상단 버튼으로만 (마감 전 업무 화면 가리지 않게)
  const [globalFakeOrderInput, setGlobalFakeOrderInput] = useState(() => loadPersistedFakeOrder());
  const [isEditingGlobalFake, setIsEditingGlobalFake] = useState(false);
  const [globalUnsentOrderInput, setGlobalUnsentOrderInput] = useState('');
  const [isEditingGlobalUnsent, setIsEditingGlobalUnsent] = useState(false);
  const [matchedFakeNums, setMatchedFakeNums] = useState<Record<string, string[]>>({});
  const [showUrgentNotice, setShowUrgentNotice] = useState(false);
  const { notice: globalUrgentNotice, updateNotice: setGlobalUrgentNotice } = useUrgentNotice();
  // 업체별 메모 한 줄 (config/companyMemos) — 직접 지우기 전까지 유지
  const { memos: companyMemos, updateMemo: updateCompanyMemo, removeMemo: removeCompanyMemo } = useCompanyMemos();
  const globalFakeOrderInputRef = useRef('');
  useEffect(() => { globalFakeOrderInputRef.current = globalFakeOrderInput; }, [globalFakeOrderInput]);
  useEffect(() => {
    try {
      localStorage.setItem(FAKE_ORDER_KEY, globalFakeOrderInput);
      localStorage.setItem(FAKE_ORDER_TS_KEY, String(Date.now()));
    } catch {}
  }, [globalFakeOrderInput]);
  const [uploadResults, setUploadResults] = useState<UploadResult[]>([]);
  const [invoiceResults, setInvoiceResults] = useState<InvoiceResult[]>([]);
  const [businessWarnings, setBusinessWarnings] = useState<Record<string, boolean>>({});
  const [businessWarningCompanies, setBusinessWarningCompanies] = useState<Record<string, string[]>>({});
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const [activePanelIndex, setActivePanelIndex] = useState(0);
  const [refreshKeys, setRefreshKeys] = useState<Record<string, number>>({});
  const [editingBusiness, setEditingBusiness] = useState<ReturnType<typeof useBusinessList>['businesses'][0] | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const uploadFnsRef = useRef<Record<string, { uploadMaster: (f: File) => Promise<void>; uploadBatch: (f: File) => Promise<void>; getNextRound: () => number; deleteBatchRound: (round: number) => boolean; clearMaster: () => void; getOrderState: () => { name: string; rounds: { round: number; hasData: boolean }[] }[]; getCompanyInfos?: () => { name: string; orderMethod?: string; phone?: string }[]; downloadCompanyMerged: (companyName: string) => void; downloadCompanyRound: (companyName: string, round: number) => void; emailCompanyMerged?: (companyName: string) => Promise<boolean> | void; emailCompanyRound?: (companyName: string, round: number) => Promise<boolean> | void; kakaoCompanyMerged?: (companyName: string) => void; kakaoCompanyRound?: (companyName: string, round: number) => void; adminCompanyMerged?: (companyName: string) => Promise<boolean> | void; adminCompanyRound?: (companyName: string, round: number) => Promise<boolean> | void; lotteCompanyMerged?: (companyName: string) => Promise<boolean>; downloadAllCompanies?: () => void; uploadVendorInvoice?: (files: File[]) => void; findVendorInvoiceOwners?: (file: File) => Promise<string[]>; uploadVendorInvoiceFromEmail?: (sender: string, files: File[], replay?: boolean) => Promise<{ company: string; status: EmailInvoiceStatus }[]>; uploadVendorInvoiceFromText?: (sender: string, trackingNumbers: string[], courier: string) => Promise<{ company: string; status: EmailInvoiceStatus; files?: File[] }[]>; uploadVendorInvoiceFromAdmin?: (company: string, files: File[]) => Promise<{ company: string; status: EmailInvoiceStatus }[]>; getVendorEmails?: () => string[]; getInvoiceState?: () => { name: string; uploadCount: number }[]; getInvoiceMatchState?: () => { name: string; orderCount: number; matchedCount: number; unmatchedCount: number; unmatchedOrders: { orderNum: string; recipient: string }[] }[]; downloadInvoice?: (companyName: string) => void; downloadAllInvoices?: () => void; getInvoiceWorkbookFile?: () => File | null; getCompanyInvoiceWorkbookFile?: (companyName: string) => File; resetInvoiceMatching?: () => void; getTotalMargin?: () => number; getFakeCount?: () => number; addReshipOrder?: (companyName: string, mo: Omit<ManualOrder, 'id' | 'companyName'>) => Promise<boolean>; removeReshipOrder?: (companyName: string, csRecordId: string) => boolean; }>>({});
  const directCoupangUploadRef = useRef<((businessId: string, file: File, onStep?: (step: string) => void) => Promise<string>) | null>(null);
  const resetFnsRef = useRef<Record<string, () => void>>({});
  type DepositExtraRow = { bankName: string; accountNumber: string; amount: string; label: string };
  const downloadActionsRef = useRef<Record<string, { downloadDepositList: () => void; downloadWorkLog: () => void; downloadDepositListWithExtra: (extraRows: DepositExtraRow[]) => void; getDepositBaseRows: () => any[][]; downloadDepositListDirect: (baseRows: any[][], extraRows: DepositExtraRow[]) => void; getDepositCompanies?: () => string[] }>>({});

  const handleRegisterMasterUpload = useCallback((businessId: string, handlers: { uploadMaster: (f: File) => Promise<void>; uploadBatch: (f: File) => Promise<void>; getNextRound: () => number; deleteBatchRound: (round: number) => boolean; clearMaster: () => void; getOrderState: () => { name: string; rounds: { round: number; hasData: boolean }[] }[]; getCompanyInfos?: () => { name: string; orderMethod?: string; phone?: string }[]; downloadCompanyMerged: (companyName: string) => void; downloadCompanyRound: (companyName: string, round: number) => void; lotteCompanyMerged?: (companyName: string) => Promise<boolean>; downloadAllCompanies?: () => void; uploadVendorInvoice?: (files: File[]) => void; findVendorInvoiceOwners?: (file: File) => Promise<string[]>; uploadVendorInvoiceFromEmail?: (sender: string, files: File[], replay?: boolean) => Promise<{ company: string; status: EmailInvoiceStatus }[]>; uploadVendorInvoiceFromText?: (sender: string, trackingNumbers: string[], courier: string) => Promise<{ company: string; status: EmailInvoiceStatus; files?: File[] }[]>; uploadVendorInvoiceFromAdmin?: (company: string, files: File[]) => Promise<{ company: string; status: EmailInvoiceStatus }[]>; getVendorEmails?: () => string[]; getInvoiceState?: () => { name: string; uploadCount: number }[]; getInvoiceMatchState?: () => { name: string; orderCount: number; matchedCount: number; unmatchedCount: number; unmatchedOrders: { orderNum: string; recipient: string }[] }[]; downloadInvoice?: (companyName: string) => void; downloadAllInvoices?: () => void; getInvoiceWorkbookFile?: () => File | null; getCompanyInvoiceWorkbookFile?: (companyName: string) => File; resetInvoiceMatching?: () => void; getTotalMargin?: () => number; getFakeCount?: () => number; addReshipOrder?: (companyName: string, mo: Omit<ManualOrder, 'id' | 'companyName'>) => Promise<boolean>; removeReshipOrder?: (companyName: string, csRecordId: string) => boolean; }) => {
    uploadFnsRef.current[businessId] = handlers;
  }, []);

  const handleRegisterReset = useCallback((businessId: string, fn: () => void) => {
    resetFnsRef.current[businessId] = fn;
  }, []);


  const handleRegisterDownloadActions = useCallback((businessId: string, actions: { downloadDepositList: () => void; downloadWorkLog: () => void; downloadDepositListWithExtra: (extraRows: DepositExtraRow[]) => void; getDepositBaseRows: () => any[][]; downloadDepositListDirect: (baseRows: any[][], extraRows: DepositExtraRow[]) => void; getDepositCompanies?: () => string[] }) => {
    downloadActionsRef.current[businessId] = actions;
  }, []);

  const handleBulkWorkLog = useCallback(() => {
    const actions = Object.values(downloadActionsRef.current) as { downloadWorkLog: () => void }[];
    if (actions.length === 0) { alert('다운로드 가능한 사업자 데이터가 없습니다.'); return; }
    actions.forEach(a => a.downloadWorkLog());
  }, []);

  const [showBulkDepositModal, setShowBulkDepositModal] = useState(false);
  const [isUploadingSettlement, setIsUploadingSettlement] = useState(false);
  const [settlementUploadStatus, setSettlementUploadStatus] = useState<string | null>(null);
  const settlementFileRef = useRef<HTMLInputElement>(null);
  // 정산내역 업로드 기록 (최근 5회, 최신순) — 파일 목록 + ✕로 그 업로드분만 삭제
  const [settlementUploads, setSettlementUploads] = useState<SettlementUploadRecord[]>([]);
  const [undoingSettlementId, setUndoingSettlementId] = useState<string | null>(null);
  const refreshLastSettlementUpload = useCallback(async () => {
    setSettlementUploads(await loadSettlementUploads());
  }, []);

  // 쿠팡 정산완료 파일(Order Detail Report: A열 주문번호, R열 정산금액) 업로드 → 전역 정산금액 매핑 누적 저장
  const handleSettlementUpload = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsUploadingSettlement(true);
    setSettlementUploadStatus(null);
    const digits = (v: any): string => {
      if (v == null) return '';
      let s = String(v).trim();
      if (/e\+?\d+$/i.test(s)) { const n = Number(s); if (Number.isFinite(n)) s = n.toFixed(0); }
      return s.replace(/\.\d+$/, '').replace(/[^0-9]/g, '');
    };
    try {
      // 같은 파일을 두 번 고르면(이름+크기 동일) 한 번만 읽는다
      const seenFiles = new Set<string>();
      const arr = Array.from(files).filter(f => {
        if (!/\.xlsx?$/i.test(f.name)) return false;
        const key = `${f.name}:${f.size}`;
        if (seenFiles.has(key)) return false;
        seenFiles.add(key);
        return true;
      });
      if (arr.length === 0) { setSettlementUploadStatus('엑셀 파일(.xlsx)만 업로드할 수 있습니다.'); setIsUploadingSettlement(false); return; }
      const sums: Record<string, number> = {};
      let lineCount = 0;
      for (const file of arr) {
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const sheetName = wb.SheetNames.find((n: string) => n.toLowerCase().includes('order detail')) || wb.SheetNames[0];
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1 }) as any[][];
        if (rows.length < 2) continue;
        const header = (rows[0] || []).map((h: any) => String(h ?? '').trim());
        let ordIdx = header.findIndex((h: string) => h === '주문번호' || h.includes('주문번호'));
        let amtIdx = header.findIndex((h: string) => h === '정산금액');
        if (ordIdx === -1) ordIdx = 0;  // A열
        if (amtIdx === -1) amtIdx = 17;  // R열
        // 한 파일 안에서 같은 주문번호가 여러 줄(상품 + 기본배송료 + 추가배송료)이면 합산.
        // 단, 파일끼리는 합산하지 않고 덮어쓴다 — 같은 파일/기간을 두 번 올렸을 때 금액이 배로 뛰지 않도록.
        const fileSums: Record<string, number> = {};
        for (let i = 1; i < rows.length; i++) {
          const ord = digits(rows[i]?.[ordIdx]);
          if (!ord) continue;
          const amt = Number(String(rows[i]?.[amtIdx] ?? '').replace(/[^0-9.-]/g, '')) || 0;
          fileSums[ord] = (fileSums[ord] || 0) + amt;
          lineCount++;
        }
        Object.assign(sums, fileSums);
      }
      const orderCount = Object.keys(sums).length;
      if (orderCount === 0) { setSettlementUploadStatus('주문번호·정산금액을 찾지 못했습니다. (A열=주문번호, R열=정산금액 확인)'); setIsUploadingSettlement(false); if (settlementFileRef.current) settlementFileRef.current.value = ''; return; }
      const merge = mergeSettlementMap(sums, arr.map(f => f.name));
      merge.then(refreshLastSettlementUpload).catch(() => {});
      const result = await Promise.race([
        merge,
        new Promise<{ changed: number } | null>(res => setTimeout(() => res(null), 8000)),
      ]);
      setSettlementUploadStatus(!result
        ? `주문 ${orderCount.toLocaleString()}건 반영됨 (서버 동기화는 백그라운드 진행 중)`
        : result.changed === 0
          ? `주문 ${orderCount.toLocaleString()}건 — 이미 반영된 내용이라 바뀐 게 없습니다 (중복 업로드)`
          : `주문 ${orderCount.toLocaleString()}건 (${lineCount.toLocaleString()}줄 합산) · 새로 추가/변경 ${result.changed.toLocaleString()}건`);
    } catch (e) {
      console.error('[정산완료 업로드]', e);
      setSettlementUploadStatus('파일 처리 중 오류가 발생했습니다.');
    }
    setIsUploadingSettlement(false);
    if (settlementFileRef.current) settlementFileRef.current.value = '';
  }, [refreshLastSettlementUpload]);

  // 정산내역 업로드 1건 삭제 — 그 업로드로 바뀐 주문만 이전 상태로 복원(원래 없던 건 삭제).
  // 최신 업로드가 아니어도 안전하다 (같은 주문을 나중 업로드가 또 건드렸으면 그쪽 값을 유지)
  const handleSettlementUndo = useCallback(async (rec: SettlementUploadRecord) => {
    if (undoingSettlementId) return;
    const when = new Date(rec.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const files = rec.fileNames?.length ? `\n파일: ${rec.fileNames.join(', ')}` : '';
    if (!window.confirm(`${when}에 올린 정산내역 ${rec.orderCount.toLocaleString()}건을 삭제합니다.${files}\n\n그 업로드로 바뀐 주문만 이전 상태로 돌아갑니다. 계속할까요?`)) return;
    setUndoingSettlementId(rec.id);
    setSettlementUploadStatus(null);
    try {
      const { restored, rechained } = await undoSettlementUpload(rec.id);
      setSettlementUploadStatus(
        `삭제 완료 — 주문 ${restored.toLocaleString()}건을 이전 상태로 복원했습니다.`
        + (rechained > 0 ? ` (${rechained.toLocaleString()}건은 이후 업로드에서 다시 올라와 그 값을 유지)` : ''),
      );
      await refreshLastSettlementUpload();
    } catch (e) {
      console.error('[정산완료 삭제]', e);
      setSettlementUploadStatus('삭제 중 오류가 발생했습니다.');
    }
    setUndoingSettlementId(null);
  }, [undoingSettlementId, refreshLastSettlementUpload]);
  const [bulkPasteText, setBulkPasteText] = useState(() => loadPersistedBulkDepositPaste());
  const [bulkBaseRowsMap, setBulkBaseRowsMap] = useState<Record<string, any[][]>>({});
  // 붙여넣기로 매칭된 "직접 입력" 행 — 텍스트에서 파싱해 seed하되, 셀 클릭으로 개별 편집 가능
  const [bulkExtraRowsMap, setBulkExtraRowsMap] = useState<Record<string, DepositExtraRow[]>>({});
  const [bulkPasteSummary, setBulkPasteSummary] = useState<{ counts: { name: string; count: number }[]; unmatched: number; total: number } | null>(null);

  useEffect(() => {
    if (!showBulkDepositModal) { setBulkPasteSummary(null); return; }
    setSettlementUploadStatus(null);
    refreshLastSettlementUpload();
  }, [showBulkDepositModal, refreshLastSettlementUpload]);

  // 일괄 입금목록 직접 입력 내용을 localStorage에 유지 ("초기화" 누르기 전까지)
  useEffect(() => {
    try {
      if (bulkPasteText.trim()) localStorage.setItem(BULK_DEPOSIT_PASTE_KEY, bulkPasteText);
      else localStorage.removeItem(BULK_DEPOSIT_PASTE_KEY);
    } catch {}
  }, [bulkPasteText]);

  useEffect(() => {
    const handler = () => setQuotaExceeded(true);
    window.addEventListener('firestore-quota-exceeded', handler);
    return () => window.removeEventListener('firestore-quota-exceeded', handler);
  }, []);

  useEffect(() => {
    migrateLocalStorageToFirestore().then((migrated) => {
      if (migrated) console.log('[App] localStorage → Firestore 마이그레이션 완료');
    });
  }, []);

  const { businesses: allBusinesses, isLoading: businessListLoading, addBusiness, removeBusiness, updateBusiness, reorderBusinesses } = useBusinessList();

  const parseBulkDepositLines = useCallback((text: string) => {
    const lines = text.trim().split('\n').filter(l => l.trim());
    const grouped: Record<string, DepositExtraRow[]> = {};
    const unmatched: string[] = [];
    lines.forEach(line => {
      const cols = line.split('\t');
      if (cols.length < 3) { unmatched.push(line); return; }
      const bankName = cols[0]?.trim() || '';
      const accountNumber = cols[1]?.trim() || '';
      const amount = cols[2]?.trim() || '';
      const label = cols[3]?.trim() || '';
      const bizRaw = (cols[4]?.trim() || '').replace(/\s*환불$/, '').trim();
      const matched = allBusinesses.find(b => b.displayName === bizRaw || b.id === bizRaw || b.displayName.includes(bizRaw) || (bizRaw.length > 1 && bizRaw.includes(b.displayName)));
      if (matched) {
        if (!grouped[matched.id]) grouped[matched.id] = [];
        grouped[matched.id].push({ bankName, accountNumber, amount, label });
      } else {
        unmatched.push(line);
      }
    });
    return { grouped, unmatched };
  }, [allBusinesses]);
  // id/displayName만 필요한 하위 패널에 매 렌더마다 새 배열을 넘기면 그걸 의존성으로 쓰는
  // useCallback/useEffect가 계속 재실행되므로(예: 통합송장변환 패널의 배지 새로고침) 메모이즈
  const businessIdNamePairs = useMemo(
    () => allBusinesses.map(b => ({ id: b.id, displayName: b.displayName, themeColor: b.themeColor })),
    [allBusinesses]
  );

  const openBulkDepositModal = useCallback(() => {
    const loaded: Record<string, any[][]> = {};
    allBusinesses.forEach(b => {
      const rows = downloadActionsRef.current[b.id]?.getDepositBaseRows?.() ?? [];
      if (rows.length > 0) loaded[b.id] = rows;
    });
    setBulkBaseRowsMap(loaded);
    // 직접 입력한 내용은 "초기화" 누르기 전까지 유지 (모달을 닫았다 다시 열어도 보존)
    // 저장된 붙여넣기 텍스트에서 편집용 행을 seed
    setBulkExtraRowsMap(parseBulkDepositLines(bulkPasteText).grouped);
    setShowBulkDepositModal(true);
  }, [allBusinesses, bulkPasteText, parseBulkDepositLines]);
  // 미션허브 연동 (가구매 = 윙업무 예약대기, 입금목록 = 윙업무 입금전)
  // 가구매 명단은 '가져오기' 누를 때만 미션허브 내용으로 바꿈 (작업 중에 줄이 바뀌거나 섞이지 않게),
  // 입금목록은 항상 미션허브와 똑같이 맞춤
  const [missionFeed, setMissionFeed] = useState<MissionHubFeed | null>(null);
  useEffect(() => subscribeMissionHubFeed(setMissionFeed), []);
  // 사파리 등은 안 보는 탭을 멈춰두므로, 탭으로 돌아오는 순간 서버에서 바로 다시 받아옴 (받는 동안 "확인 중" 표시)
  const [missionFeedChecking, setMissionFeedChecking] = useState(false);
  useEffect(() => {
    let running = false;
    const refresh = async () => {
      if (document.visibilityState !== 'visible' || running) return;
      running = true;
      setMissionFeedChecking(true);
      try {
        const feed = await fetchMissionHubFeedFromServer();
        if (feed) setMissionFeed(feed);
      } catch (e) {
        console.error('[미션허브 연동] 서버에서 다시 받기 실패:', e);
      } finally {
        running = false;
        setMissionFeedChecking(false);
      }
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, []);
  const [importedFakeItems, setImportedFakeItems] = useState<MissionHubFeed['fakeItems']>(() => { try { return JSON.parse(readLs(MISSION_FAKE_ITEMS_KEY) || '[]'); } catch { return []; } });
  useEffect(() => { writeLs(MISSION_FAKE_ITEMS_KEY, JSON.stringify(importedFakeItems)); }, [importedFakeItems]);
  const [missionFakeImporting, setMissionFakeImporting] = useState(false);
  const handleImportMissionFake = async () => {
    if (missionFakeImporting) return;
    setMissionFakeImporting(true);
    try {
      // 누른 순간의 미션허브 내용을 서버에서 바로 받음
      const feed = await fetchMissionHubFeedFromServer();
      if (!feed) { alert('미션허브 연동 내용이 없습니다. 미션허브를 열어주세요.'); return; }
      setMissionFeed(feed);
      setGlobalFakeOrderInput(feed.fakeLines);
      setImportedFakeItems(feed.fakeItems);
      setMatchedFakeNums({});
      setIsEditingGlobalFake(false);
    } catch (e) {
      alert('미션허브 가구매 명단 가져오기 실패: ' + e);
    } finally {
      setMissionFakeImporting(false);
    }
  };
  // 가져온 뒤 미션허브 쪽 명단이 바뀌었으면 알려만 줌
  const missionFakeChanged = !!missionFeed && !sameLines(globalFakeOrderInput, missionFeed.fakeLines);
  useEffect(() => {
    if (!missionFeed) return;
    if (sameLines(bulkPasteText, missionFeed.depositText)) return;
    setBulkPasteText(missionFeed.depositText);
    setBulkExtraRowsMap(parseBulkDepositLines(missionFeed.depositText).grouped);
    setBulkPasteSummary(null);
  }, [missionFeed, bulkPasteText, parseBulkDepositLines]);
  const [feedNow, setFeedNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setFeedNow(Date.now()), 60 * 1000); return () => clearInterval(t); }, []);
  // 미션허브가 열려 있으면 5분마다 확인 시각을 올리므로, 10분 넘게 소식이 없으면 연동이 멈춘 것
  const missionFeedStale = missionFeedChecking || !missionFeed || feedNow - missionFeed.checkedAt > 10 * 60 * 1000;
  const missionFeedStatus = missionFeedChecking
    ? '미션허브 최신 내용 확인 중…'
    : !missionFeed
    ? '미션허브 연동 내용 없음 — 미션허브를 열어주세요'
    : missionFeedStale
      ? `미션허브 연동 멈춤 (${new Date(missionFeed.checkedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 내용) — 미션허브를 열어주세요`
      : `미션허브 연동 중 · ${new Date(missionFeed.checkedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 확인`;
  // 미션허브 메모: '확인완료' 누르면 미션허브에 확인완료로 뜨고 메모 칸이 잠김, '삭제'는 미션허브 메모를 지움.
  // 확인완료 안 한 메모가 있으면 가구매 버튼에 N
  // 미션허브가 아직 처리 안 한 요청도 바로 반영해서 보여줌(미션허브가 닫혀 있으면 열릴 때 처리됨)
  const [pendingMemoReqs, setPendingMemoReqs] = useState<PendingMissionMemoRequest[]>([]);
  useEffect(() => subscribePendingMissionMemoRequests(setPendingMemoReqs), []);
  // 누른 순간(요청 저장 전)에도 바로 바뀌게 { bizId: 동작 }
  const [memoActionLocal, setMemoActionLocal] = useState<Record<string, { action: MissionMemoAction; memo: string; at: number }>>({});
  const memoActionFor = (bizId: string, memo: string): { action: MissionMemoAction; at: number } | null => {
    const local = memoActionLocal[bizId];
    if (local && local.memo === memo) return local;
    const req = pendingMemoReqs.filter(r => r.bizId === bizId && r.memo === memo).sort((a, b) => b.clickedAt - a.clickedAt)[0];
    return req ? { action: req.action, at: req.clickedAt } : null;
  };
  const missionMemos = (missionFeed?.memos ?? []).flatMap(m => {
    const act = memoActionFor(m.bizId, m.memo);
    if (act?.action === 'delete') return [];
    if (act?.action === 'confirm' && !m.confirmedAt) return [{ ...m, confirmedAt: act.at }];
    return [m];
  });
  const unseenMissionMemos = missionMemos.filter(m => !m.confirmedAt);
  const sendMissionMemoAction = async (bizId: string, bizName: string, memo: string, action: MissionMemoAction) => {
    if (action === 'delete' && !window.confirm(`${bizName} 메모를 미션허브에서 삭제할까요?`)) return;
    setMemoActionLocal(prev => ({ ...prev, [bizId]: { action, memo, at: Date.now() } }));
    const undo = () => setMemoActionLocal(prev => { const next = { ...prev }; delete next[bizId]; return next; });
    try {
      const id = await requestMissionMemoAction(bizId, memo, action);
      const unsub = subscribeMissionMemoRequest(id, req => {
        if (!req || req.status === 'pending') return;
        unsub();
        undo();
        if (req.status === 'error') alert(`${bizName} 메모 ${action === 'confirm' ? '확인완료' : '삭제'} 실패: ${req.error || ''}`);
      });
    } catch (e) {
      undo();
      alert(`${bizName} 메모 요청 실패: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // 미션클리어: 지금 연동된 가구매 → 예약완료, 입금목록 → 입금완료 (처리는 미션허브가 함, 시각은 누른 순간)
  const [missionClearReqId, setMissionClearReqId] = useState(() => readLs(MISSION_CLEAR_REQ_KEY));
  const [missionClearReq, setMissionClearReq] = useState<MissionClearRequest | null>(null);
  const [missionClearSending, setMissionClearSending] = useState(false);
  useEffect(() => {
    if (!missionClearReqId) { setMissionClearReq(null); return; }
    return subscribeMissionClearRequest(missionClearReqId, setMissionClearReq);
  }, [missionClearReqId]);
  const missionClearPending = missionClearSending || missionClearReq?.status === 'pending';
  const handleMissionClear = async () => {
    if (!missionFeed || missionClearPending) return;
    const fakeCount = importedFakeItems.length, depositCount = missionFeed.depositItems.length;
    if (fakeCount + depositCount === 0) { alert('미션허브에서 연동된 항목이 없습니다.'); return; }
    if (!window.confirm(`미션클리어\n\n가구매 ${fakeCount}건 → 예약완료\n입금 ${depositCount}건 → 입금완료\n\n처리할까요?`)) return;
    setMissionClearSending(true);
    try {
      const id = await requestMissionClear(importedFakeItems, missionFeed.depositItems, Date.now());
      writeLs(MISSION_CLEAR_REQ_KEY, id);
      setMissionClearReqId(id);
    } catch (e) {
      alert('미션클리어 요청 실패: ' + e);
    } finally {
      setMissionClearSending(false);
    }
  };
  const missionClearStatus = !missionClearReq ? ''
    : missionClearReq.status === 'pending' ? (missionFeedStale ? '미션클리어 대기 중 — 미션허브를 열면 처리돼요' : '미션클리어 처리 중…')
    : missionClearReq.status === 'error' ? `미션클리어 실패: ${missionClearReq.error || ''}`
    : `미션클리어 완료 (${new Date(missionClearReq.clickedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}) · 예약완료 ${missionClearReq.reservedCount ?? 0}건 · 입금완료 ${missionClearReq.depositedCount ?? 0}건${missionClearReq.skippedCount ? ` · 이미 처리돼 건너뜀 ${missionClearReq.skippedCount}건` : ''}`;
  const sharedSuppliers = useSharedSuppliers();
  const { courierTemplates, fakeCourierSettings, saveFakeCourierSettings } = useCourierTemplates();

  // 오늘 사용한 택배대행 양식이 지정되어 있으면 그 양식의 이름·단가·계좌를, 아니면 기본값을 사용
  const resolvedFakeCourier = useMemo(() => {
    const tmpl = fakeCourierSettings.activeTemplateId
      ? courierTemplates.find((t: CourierTemplate) => t.id === fakeCourierSettings.activeTemplateId)
      : undefined;
    if (!tmpl) return { ...fakeCourierSettings };
    return {
      name: tmpl.name,
      unitPrice: tmpl.unitPrice || fakeCourierSettings.unitPrice,
      bankName: tmpl.depositBankName || fakeCourierSettings.bankName,
      accountNumber: tmpl.depositAccountNumber || fakeCourierSettings.accountNumber,
    };
  }, [fakeCourierSettings, courierTemplates]);

  const handleSendCompanyToLibrary = useCallback((companyName: string, companyConfig: CompanyConfig) => {
    sharedSuppliers.saveConfig({ ...sharedSuppliers.config, [companyName]: companyConfig });
  }, [sharedSuppliers]);

  // 공통 택배: 각 사업자의 주문 행 데이터를 ref에 수집 (상태 불필요, 버튼 클릭 시점에 읽음)
  const globalMasterRowsRef = useRef<Record<string, { header: any[]; dataRows: any[][] }>>({} as Record<string, { header: any[]; dataRows: any[][] }>);
  const globalCourierFilesRef = useRef<Record<string, File[]>>({});
  const [globalCourierFiles, setGlobalCourierFiles] = useState<Record<string, File[]>>({});
  const [globalCourierResults, setGlobalCourierResults] = useState<Record<string, { matched: number; total: number; notFound: string[]; bizIds: string[] }>>({});
  const [globalCourierMatchedRows, setGlobalCourierMatchedRows] = useState<Record<string, any[][]>>({});
  // 템플릿별 → 사업자별로 나눈 매칭 행 (헤더 없이 데이터 행만) — 사업자별 "합산 다운로드"에 병합하기 위함
  const [globalCourierRowsByBiz, setGlobalCourierRowsByBiz] = useState<Record<string, Record<string, any[][]>>>({});
  // 사업자ID → 모든 가구매 택배 템플릿에서 매칭된 행 전체 (합산 다운로드 병합용)
  const courierRowsByBusiness = useMemo(() => {
    const result: Record<string, any[][]> = {};
    for (const byBiz of Object.values(globalCourierRowsByBiz)) {
      for (const [bizId, rows] of Object.entries(byBiz)) {
        result[bizId] = [...(result[bizId] || []), ...rows];
      }
    }
    return result;
  }, [globalCourierRowsByBiz]);

  // 주문서가 바뀌면 롯데 운송장 매칭을 다시 센다(운송장번호가 주문서보다 먼저 와 있을 수 있음)
  const [orderRowsTick, setOrderRowsTick] = useState(0);
  const handleExposeOrderRows = useCallback((businessId: string, header: any[] | null, dataRows: any[][]) => {
    // 사업자 화면은 렌더마다 이걸 부르므로 행이 실제로 바뀐 때만 다시 센다 (안 그러면 렌더가 끝없이 돈다)
    const changed = globalMasterRowsRef.current[businessId]?.dataRows !== dataRows;
    globalMasterRowsRef.current[businessId] = { header: header ?? [], dataRows };
    if (changed) setOrderRowsTick(n => n + 1);
  }, []);

  // 롯데 예약: 사업자 프로필의 윙 확장이 ALPS에 예약하고 받아 온 운송장번호(오늘 것)를 구독해
  // '사무실(롯데)' 택배 양식의 운송장 매칭에 합친다 — 가구매 주문 + 발주서 미리보기에서 고른 주문.
  const lotteTemplate = useMemo(() => findLotteTemplate(courierTemplates), [courierTemplates]);
  const lotteTemplateIdRef = useRef<string | null>(null);
  lotteTemplateIdRef.current = lotteTemplate?.id ?? null;
  const [lotteBatches, setLotteBatches] = useState<LotteBatch[]>([]);
  // 구독 날짜: 앱을 켜 둔 채 날짜가 바뀌면 어제 날짜로 계속 구독해 오늘 운송장이 안 들어왔다(11/20 가구매 25건 매칭 0).
  // 자정에 한 번, 그리고 창으로 돌아올 때 날짜를 다시 본다. 어제 것부터 받는다.
  const [lotteToday, setLotteToday] = useState(() => localYMD());
  useEffect(() => {
    const sync = () => setLotteToday(prev => (prev === localYMD() ? prev : localYMD()));
    const now = new Date();
    const toMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5).getTime() - now.getTime();
    const timer = setTimeout(sync, toMidnight);
    const onVis = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVis); };
  }, [lotteToday]);
  useEffect(() => {
    const [y, m, d] = lotteToday.split('-').map(Number);
    return subscribeLotteWaybills(localYMD(new Date(y, m - 1, d - 1)), setLotteBatches);
  }, [lotteToday]);
  const lotteMapRef = useRef<Map<string, string>>(new Map());
  // 발주서(업체)에서 롯데 예약한 주문: 쿠팡 주문번호(정규화) → 업체명. 업체 송장 줄·업로드 파일에 롯데 송장을 넣는 데 씀
  const lotteCompanyByOrder = useMemo(() => {
    const m: Record<string, string> = {};
    const norm = (s: string) => String(s || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    for (const b of lotteBatches) for (const it of b.items) {
      if (it.source !== 'order' || !it.companyName) continue;
      [it.orderNumber, ...(it.orderNumbers || [])].forEach(n => { const k = norm(n); if (k) m[k] = it.companyName!; });
    }
    return m;
  }, [lotteBatches]);
  // 예약 중인 주문번호 — 같은 주문을 두 번 예약하지 않게
  const lotteInFlightRef = useRef<Set<string>>(new Set());
  const [lotteStatus, setLotteStatus] = useState<Record<string, { state: 'running' | 'done' | 'error'; message: string }>>({});

  const handleGlobalCourierDownload = useCallback(async (template: CourierTemplate) => {
    const bizEntries = Object.entries(globalMasterRowsRef.current as Record<string, { header: any[]; dataRows: any[][] }>);
    if (bizEntries.every(([, b]) => b.dataRows.length === 0)) { alert('각 사업자 탭에 주문서를 먼저 업로드해주세요.'); return; }

    const fakeOrderNums = new Set<string>();
    globalFakeOrderInputRef.current.split('\n').forEach(line => {
      const parts = line.trim().split('_');
      if (parts.length >= 3) {
        const orderNum = parts[parts.length - 1].replace(/[^A-Z0-9]/gi, '').toUpperCase();
        if (orderNum) fakeOrderNums.add(orderNum);
      }
    });
    if (fakeOrderNums.size === 0) { alert('가구매 명단에 주문번호가 없습니다.'); return; }

    const rows: any[][] = [[...template.headers]];
    const notFoundOrders: string[] = [];
    const seenOrderNums = new Set<string>();
    const matchedBizIds = new Set<string>();
    const { mapping, fixedValues } = template;

    for (const [bizId, { dataRows }] of bizEntries) {
      const bizDisplayName = allBusinesses.find(b => b.id === bizId)?.displayName || bizId;
      for (const row of dataRows) {
        if (!row) continue;
        const orderNum = String(row[2] || '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
        if (!fakeOrderNums.has(orderNum)) continue;
        if (seenOrderNums.has(orderNum)) continue;
        seenOrderNums.add(orderNum);
        matchedBizIds.add(bizId);

        const recipientName = String(row[26] || '').trim();
        const phone = String(row[27] || '').trim();
        const address = String(row[29] || '').trim();
        const originalOrderNum = String(row[2] || '').trim();
        if (!recipientName) notFoundOrders.push(originalOrderNum);

        const newRow = new Array(template.headers.length).fill('');
        newRow[mapping.orderNumber] = originalOrderNum;
        newRow[mapping.recipientName] = recipientName;
        newRow[mapping.recipientPhone] = phone;
        newRow[mapping.recipientAddress] = address;
        Object.entries(fixedValues).forEach(([colIdx, value]) => { newRow[Number(colIdx)] = value; });
        // 보내는사람 열(들)에 해당 사업자명 자동 입력 (고정값 설정과 무관하게 항상 해당 사업자명으로 덮어씀)
        resolveSenderColumns(template).forEach(idx => { newRow[idx] = bizDisplayName; });
        rows.push(newRow);
      }
    }

    const matchedCount = rows.length - 1;
    if (matchedCount === 0) { alert('주문서에서 가구매 명단과 매칭되는 주문을 찾지 못했습니다.'); return; }

    const senderName = [...matchedBizIds]
      .map(id => allBusinesses.find(b => b.id === id)?.displayName || id)
      .join('+') || '공통';

    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const fullTmplName = template.label ? `${template.name} (${template.label})` : template.name;
    const tmplSuffix = fullTmplName.includes('사무실') ? '사무실' : fullTmplName.includes('대행') ? '택배대행' : fullTmplName;
    XLSX.writeFile(wb, `${new Date().toLocaleDateString('en-CA')} ${senderName} 가구매 ${tmplSuffix}.xlsx`);
    if (notFoundOrders.length > 0) alert(`${template.name} ${matchedCount}건 다운로드!\n배송정보 누락 ${notFoundOrders.length}건: ${notFoundOrders.join(', ')}`);
  }, [allBusinesses]);

  const handleGlobalCourierDownloadForBusiness = useCallback(async (template: CourierTemplate, businessId: string) => {
    const bizData = (globalMasterRowsRef.current as Record<string, { header: any[]; dataRows: any[][] }>)[businessId];
    if (!bizData || bizData.dataRows.length === 0) { alert('해당 사업자의 주문서가 없습니다.'); return; }

    const bizDisplayName = allBusinesses.find(b => b.id === businessId)?.displayName || businessId;

    const fakeOrderNums = new Set<string>();
    globalFakeOrderInputRef.current.split('\n').forEach(line => {
      const parsed = parseGlobalFakeLine(line, allBusinesses);
      if (parsed?.businessId === businessId) {
        const orderNum = parsed.orderNum.replace(/[^A-Z0-9]/gi, '').toUpperCase();
        if (orderNum) fakeOrderNums.add(orderNum);
      }
    });
    if (fakeOrderNums.size === 0) { alert(`${bizDisplayName}의 가구매 명단에 주문번호가 없습니다.`); return; }

    const rows: any[][] = [[...template.headers]];
    const notFoundOrders: string[] = [];
    const seenOrderNums = new Set<string>();
    const { mapping, fixedValues } = template;

    for (const row of bizData.dataRows) {
      if (!row) continue;
      const orderNum = String(row[2] || '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
      if (!fakeOrderNums.has(orderNum)) continue;
      if (seenOrderNums.has(orderNum)) continue;
      seenOrderNums.add(orderNum);

      const recipientName = String(row[26] || '').trim();
      const phone = String(row[27] || '').trim();
      const address = String(row[29] || '').trim();
      const originalOrderNum = String(row[2] || '').trim();
      if (!recipientName) notFoundOrders.push(originalOrderNum);

      const newRow = new Array(template.headers.length).fill('');
      newRow[mapping.orderNumber] = originalOrderNum;
      newRow[mapping.recipientName] = recipientName;
      newRow[mapping.recipientPhone] = phone;
      newRow[mapping.recipientAddress] = address;
      Object.entries(fixedValues).forEach(([colIdx, value]) => { newRow[Number(colIdx)] = value; });
      resolveSenderColumns(template).forEach(idx => { newRow[idx] = bizDisplayName; });
      rows.push(newRow);
    }

    const matchedCount = rows.length - 1;
    if (matchedCount === 0) { alert(`${bizDisplayName}: 가구매 명단과 매칭되는 주문을 찾지 못했습니다.`); return; }

    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const fullTmplName = template.label ? `${template.name} (${template.label})` : template.name;
    const tmplSuffix = fullTmplName.includes('사무실') ? '사무실' : fullTmplName.includes('대행') ? '택배대행' : fullTmplName;
    XLSX.writeFile(wb, `${new Date().toLocaleDateString('en-CA')} ${bizDisplayName} 가구매 ${tmplSuffix}.xlsx`);
    if (notFoundOrders.length > 0) alert(`${template.name} ${matchedCount}건 다운로드!\n배송정보 누락 ${notFoundOrders.length}건: ${notFoundOrders.join(', ')}`);
  }, [allBusinesses]);

  // silent: 롯데 운송장 구독으로 저절로 다시 셀 때 — 주문서가 아직 없어도 알림창을 띄우지 않는다
  const processGlobalCourierFiles = useCallback(async (template: CourierTemplate, files: File[], silent = false) => {
    const allBusiness = globalMasterRowsRef.current as Record<string, { header: any[]; dataRows: any[][] }>;
    const bizEntries = Object.entries(allBusiness);
    const allDataRows = bizEntries.flatMap(([, b]) => b.dataRows);
    if (allDataRows.length === 0) { if (!silent) alert('각 사업자 탭에 주문서를 먼저 업로드해주세요.'); return; }

    setGlobalCourierResults(prev => { const n = { ...prev }; delete n[template.id]; return n; });
    setGlobalCourierMatchedRows(prev => { const n = { ...prev }; delete n[template.id]; return n; });
    setGlobalCourierRowsByBiz(prev => { const n = { ...prev }; delete n[template.id]; return n; });

    // 사무실 롯데 양식이면 확장이 받아 온 롯데 운송장번호도 쓴다 (발주서에서 고른 주문은 가구매 명단에 없어도 넣음)
    const lotteMap = template.id === lotteTemplateIdRef.current ? lotteMapRef.current : new Map<string, string>();
    if (files.length === 0 && lotteMap.size === 0) return;

    try {
      const fakeOrderNums = new Set<string>();
      globalFakeOrderInputRef.current.split('\n').forEach(line => {
        const parts = line.trim().split('_');
        if (parts.length >= 3) {
          const orderNum = parts[parts.length - 1].replace(/[^A-Z0-9]/gi, '').toUpperCase();
          if (orderNum) fakeOrderNums.add(orderNum);
        }
      });
      if (fakeOrderNums.size === 0 && lotteMap.size === 0) { alert('가구매 명단에 주문번호가 없습니다.'); return; }

      const trackingMap = new Map<string, string>();
      for (const file of files) {
        const courierWb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const sheets = courierWb.SheetNames.map(n => XLSX.utils.sheet_to_json<any[]>(courierWb.Sheets[n], { header: 1 }));
        readCourierTrackingMap(sheets, template, fakeOrderNums).forEach((v, k) => trackingMap.set(k, v));
      }

      const header = bizEntries.find(([, b]) => b.header.length > 0)?.[1].header ?? [];
      const matchedRows: any[][] = [header];
      const rowsByBiz: Record<string, any[][]> = {};
      const notFoundOrders: string[] = [];
      // 한 주문에 품목이 둘이면 주문서에 같은 주문번호 줄이 둘 — 줄마다 송장을 넣어야 쿠팡에 다 올라간다.
      // 그래서 같은 줄(내용까지 같음)만 건너뛰고, 건수는 주문번호로 센다.
      const seenRows = new Set<string>();
      const seenOrderNums = new Set<string>();
      const matchedOrderNums = new Set<string>();
      const matchedBizIds = new Set<string>();
      let lotteOnly = 0; // 가구매 명단엔 없고 롯데 예약만 한 주문(발주서에서 고른 것)

      for (const [bizId, { dataRows }] of bizEntries) {
        for (const row of dataRows) {
          if (!row) continue;
          const orderNum = String(row[2] || '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
          const isFake = fakeOrderNums.has(orderNum);
          if (!isFake && !lotteMap.has(orderNum)) continue;
          const rowKey = JSON.stringify(row);
          if (seenRows.has(rowKey)) continue;
          seenRows.add(rowKey);
          const firstOfOrder = !seenOrderNums.has(orderNum);
          seenOrderNums.add(orderNum);
          matchedBizIds.add(bizId);
          if (!isFake && firstOfOrder) lotteOnly++;
          const tracking = trackingMap.get(orderNum) || lotteMap.get(orderNum);
          if (tracking) {
            const newRow = [...row];
            while (newRow.length <= 4) newRow.push('');
            newRow[3] = template.name;
            newRow[4] = tracking;
            matchedRows.push(newRow);
            matchedOrderNums.add(orderNum);
            (rowsByBiz[bizId] || (rowsByBiz[bizId] = [])).push(newRow);
          } else if (firstOfOrder) {
            notFoundOrders.push(String(row[2] || ''));
          }
        }
      }

      const matchedCount = matchedOrderNums.size;
      setGlobalCourierResults(prev => ({ ...prev, [template.id]: { matched: matchedCount, total: fakeOrderNums.size + lotteOnly, notFound: notFoundOrders, bizIds: [...matchedBizIds] } }));
      if (matchedCount > 0) {
        setGlobalCourierMatchedRows(prev => ({ ...prev, [template.id]: matchedRows }));
        setGlobalCourierRowsByBiz(prev => ({ ...prev, [template.id]: rowsByBiz }));
      }
    } catch (err: any) {
      alert(`${template.name} 운송장 처리 중 오류: ` + err.message);
    }
  }, []);

  const handleGlobalCourierFilesAdd = useCallback(async (template: CourierTemplate, newFiles: File[]) => {
    const current = globalCourierFilesRef.current[template.id] || [];
    const updated = [...current, ...newFiles];
    globalCourierFilesRef.current = { ...globalCourierFilesRef.current, [template.id]: updated };
    setGlobalCourierFiles(prev => ({ ...prev, [template.id]: updated }));
    await processGlobalCourierFiles(template, updated);
  }, [processGlobalCourierFiles]);

  const handleGlobalCourierFileRemove = useCallback(async (template: CourierTemplate, index: number) => {
    const current = globalCourierFilesRef.current[template.id] || [];
    const updated = current.filter((_, i) => i !== index);
    globalCourierFilesRef.current = { ...globalCourierFilesRef.current, [template.id]: updated };
    setGlobalCourierFiles(prev => ({ ...prev, [template.id]: updated }));
    await processGlobalCourierFiles(template, updated);
  }, [processGlobalCourierFiles]);

  // 롯데 운송장번호가 오거나 주문서가 바뀌면 사무실 롯데 양식 매칭을 다시 센다
  useEffect(() => {
    lotteMapRef.current = lotteTrackingMap(lotteBatches);
    if (!lotteTemplate) return;
    const files = globalCourierFilesRef.current[lotteTemplate.id] || [];
    if (lotteMapRef.current.size === 0 && files.length === 0) return;
    processGlobalCourierFiles(lotteTemplate, files, true);
  }, [lotteBatches, lotteTemplate, orderRowsTick, globalFakeOrderInput, processGlobalCourierFiles]);

  // 그 사업자 프로필의 윙 확장에 롯데 예약을 맡긴다. 이미 예약했거나 예약 중인 주문은 빼고 보낸다.
  // onClaimed: 확장이 요청을 가져갔을 때(발주서 미리보기는 이때 그 줄들을 발주서에서 뺀다)
  const runLotteReserve = useCallback(async (businessId: string, orders: LotteOrder[], onClaimed?: (sent: string[]) => void): Promise<boolean> => {
    const bizName = allBusinesses.find(b => b.id === businessId)?.displayName || businessId;
    if (!lotteTemplate) { alert('택배 양식에 롯데 양식이 없어요. 가구매 택배 설정에서 사무실(롯데) 양식을 먼저 등록해 주세요.'); return false; }
    const norm = (s: string) => String(s || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const numsOf = (o: LotteOrder) => (o.orderNumbers?.length ? o.orderNumbers : [o.orderNumber]).map(norm);
    const fresh = orders.filter(o => numsOf(o).every(k => !lotteMapRef.current.has(k) && !lotteInFlightRef.current.has(k)));
    const skipped = orders.length - fresh.length;
    if (fresh.length === 0) { alert(`${bizName}: 고른 주문은 모두 이미 롯데 예약했어요.`); return false; }
    const missing = fresh.filter(o => !o.recipientName || !o.address);
    if (missing.length > 0) { alert(`${bizName}: 받는사람·주소가 없는 주문이 있어 예약하지 않았어요.\n${missing.map(o => o.orderNumber).join(', ')}`); return false; }
    const keys = fresh.flatMap(numsOf);
    keys.forEach(k => lotteInFlightRef.current.add(k));
    const setStatus = (state: 'running' | 'done' | 'error', message: string) => setLotteStatus(prev => ({ ...prev, [businessId]: { state, message } }));
    setStatus('running', `${fresh.length}건 요청 보냄…${skipped ? ` (이미 예약한 ${skipped}건 뺌)` : ''}`);
    try {
      const msg = await requestLotteReserve(bizName, lotteTemplate, fresh, m => setStatus('running', m), () => onClaimed?.(fresh.map(o => o.orderNumber)));
      setStatus('done', `✅ ${msg || '예약 완료'}`);
      return true;
    } catch (err: any) {
      setStatus('error', `⛔ ${err?.message || err}`);
      alert(`${bizName} 롯데 예약: ${err?.message || err}`);
      return false;
    } finally {
      keys.forEach(k => lotteInFlightRef.current.delete(k));
    }
  }, [allBusinesses, lotteTemplate]);

  // 주문서(원본·2차) 행에서 주문번호로 받는사람·연락처·주소를 찾는다
  const lotteOrdersFromRows = useCallback((businessId: string, pick: (orderNum: string) => boolean, source: 'fake' | 'order', companyName?: string): LotteOrder[] => {
    const dataRows = (globalMasterRowsRef.current as Record<string, { header: any[]; dataRows: any[][] }>)[businessId]?.dataRows || [];
    const out: LotteOrder[] = [];
    const seen = new Set<string>();
    for (const row of dataRows) {
      if (!row) continue;
      const key = String(row[2] || '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
      if (!key || seen.has(key) || !pick(key)) continue;
      seen.add(key);
      out.push({
        orderNumber: String(row[2] || '').trim(),
        recipientName: String(row[26] || '').trim(),
        phone: String(row[27] || '').trim(),
        address: String(row[29] || '').trim(),
        source,
        ...(companyName ? { companyName } : {}),
      });
    }
    return out;
  }, []);

  // 가구매: 그 사업자 명단에 있고 주문서에서 찾은 주문
  const fakeLotteOrders = useCallback((businessId: string): LotteOrder[] => {
    const fakeNums = new Set<string>();
    globalFakeOrderInputRef.current.split('\n').forEach(line => {
      const parsed = parseGlobalFakeLine(line, allBusinesses);
      if (parsed?.businessId === businessId) {
        const n = parsed.orderNum.replace(/[^A-Z0-9]/gi, '').toUpperCase();
        if (n) fakeNums.add(n);
      }
    });
    return lotteOrdersFromRows(businessId, k => fakeNums.has(k), 'fake');
  }, [allBusinesses, lotteOrdersFromRows]);

  // 가구매: 그 사업자 명단의 주문을 롯데 예약
  const handleLotteReserveFake = useCallback(async (businessId: string): Promise<boolean> => {
    const orders = fakeLotteOrders(businessId);
    if (orders.length === 0) { alert('주문서에서 이 사업자의 가구매 주문을 찾지 못했어요.'); return false; }
    return runLotteReserve(businessId, orders);
  }, [fakeLotteOrders, runLotteReserve]);

  // 전체 롯데 예약: 가구매가 있는 사업자를 한 곳씩 차례로 (롯데 계정이 하나라 동시에 로그인하면 서로 튕길 수 있음).
  // 이미 다 예약한 사업자는 건너뛰고, 한 곳이 멈추면 거기서 선다 — 다시 누르면 남은 것만 한다.
  const [lotteAllBusy, setLotteAllBusy] = useState(false);
  const handleLotteReserveAll = useCallback(async () => {
    const norm = (s: string) => String(s || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const targets = allBusinesses
      .map(b => ({ b, fresh: fakeLotteOrders(b.id).filter(o => !lotteMapRef.current.has(norm(o.orderNumber))) }))
      .filter(t => t.fresh.length > 0);
    if (targets.length === 0) { alert('롯데 예약할 가구매 주문이 없어요 (모두 이미 예약했거나 주문서에서 못 찾음).'); return; }
    if (!confirm(`${targets.map(t => `${t.b.displayName} ${t.fresh.length}건`).join(', ')}\n차례로 롯데 예약할까요? 사업자 크롬들은 열어 두세요.`)) return;
    setLotteAllBusy(true);
    try {
      for (const { b, fresh } of targets) {
        if (!(await runLotteReserve(b.id, fresh))) break;
      }
    } finally {
      setLotteAllBusy(false);
    }
  }, [allBusinesses, fakeLotteOrders, runLotteReserve]);

  // 발주서 미리보기에서 고른 주문을 롯데 예약 (확장이 가져가면 onClaimed로 그 줄들을 발주서에서 뺀다)
  // 합산 줄은 주문번호가 여럿이라 한 상자로 묶고, 품목명은 미리보기 줄 그대로 롯데 상품명 칸에 넣는다.
  const handleLotteReserveOrders = useCallback(async (businessId: string, picks: LotteReservePick[], companyName: string, onClaimed: (sent: string[]) => void) => {
    const norm = (n: string) => String(n).replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const want = new Set(picks.flatMap(p => p.orderNumbers.map(norm)).filter(Boolean));
    const found = new Map<string, LotteOrder>(lotteOrdersFromRows(businessId, k => want.has(k), 'order', companyName).map(o => [norm(o.orderNumber), o] as [string, LotteOrder]));
    const orders: LotteOrder[] = [];
    let missing = 0;
    for (const p of picks) {
      const o = p.orderNumbers.map(n => found.get(norm(n))).find((x): x is LotteOrder => !!x);
      if (!o) { missing++; continue; }
      orders.push({ ...o, orderNumbers: p.orderNumbers, ...(p.productName ? { productName: p.productName } : {}) });
    }
    if (missing > 0) { alert(`주문서에서 ${missing}건의 받는사람 정보를 못 찾았어요. 주문서를 확인해 주세요.`); return false; }
    return runLotteReserve(businessId, orders, onClaimed);
  }, [lotteOrdersFromRows, runLotteReserve]);

  // 통합 송장 변환 패널 "초기화": 화면 목록뿐 아니라 실제 매칭 데이터(업체송장/가구매 택배)까지 전부 비움
  // 업체 송장 메일 자동 가져오기 → 통합 송장 변환 목록에 바로 추가
  const handleMailInvoicesAccepted = useCallback((items: InvoiceResult[]) => {
    setInvoiceResults(prev => [...prev, ...items]);
  }, []);
  const mailWatcher = useMailInvoiceWatcher(uploadFnsRef.current, businessIdNamePairs, handleMailInvoicesAccepted);
  const adminInvoiceFetcher = useAdminInvoiceFetcher(uploadFnsRef.current, businessIdNamePairs, handleMailInvoicesAccepted);

  // 쿠팡에 송장 올린 업체 (키: 사업자id::업체명) — 통합 송장 변환 패널에서 업체 이름 앞에 ✓. 오늘 날짜 것만 이 기기에 기억
  const uploadedKey = `coupangInvoiceUploaded_${new Date().toLocaleDateString('en-CA')}`;
  const [coupangUploaded, setCoupangUploaded] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem(uploadedKey) || '{}'); } catch { return {}; }
  });
  // 송장 자동 업로드로 오늘 올린 주문번호+운송장 (키: 사업자id::업체명) — 새로고침해도 다시 안 올림
  const invoiceAutoDoneKey = `invoiceAutoUploaded_${new Date().toLocaleDateString('en-CA')}`;
  // 업체 하나의 송장만 쿠팡에 올리기 — 송장 창과 현황 창이 같이 쓴다
  const uploadCompanyInvoiceToCoupang = useCallback(async (businessId: string, companyName: string, onStep?: (step: string) => void) => {
    const file = uploadFnsRef.current[businessId]?.getCompanyInvoiceWorkbookFile?.(companyName);
    if (!file) throw new Error('송장 데이터가 없습니다. 먼저 송장 파일을 업로드해주세요.');
    if (!directCoupangUploadRef.current) throw new Error('쿠팡 업로더가 초기화되지 않았습니다. 페이지를 새로고침 후 다시 시도해주세요.');
    const msg = await directCoupangUploadRef.current(businessId, file, onStep);
    // 손으로 올린 것도 기록 — 자동 업로드가 같은 송장을 다시 안 올리게
    try {
      const norm = (v: any) => String(v || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const rows: any[][] = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' });
      const key = `${businessId}::${companyName}`;
      const cur = JSON.parse(localStorage.getItem(invoiceAutoDoneKey) || '{}') || {};
      cur[key] = [...new Set([...(cur[key] || []), ...rows.slice(1).filter(r => norm(r[2]) && norm(r[4])).map(r => `${norm(r[2])}:${norm(r[4])}`)])];
      localStorage.setItem(invoiceAutoDoneKey, JSON.stringify(cur));
    } catch { /* noop */ }
    return msg;
  }, [invoiceAutoDoneKey]);
  const markCoupangUploaded = useCallback((keys: string[]) => {
    const t = new Date();
    const time = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    setCoupangUploaded(prev => {
      const next = { ...prev };
      keys.forEach(k => { next[k] = time; });
      try { localStorage.setItem(uploadedKey, JSON.stringify(next)); } catch { /* noop */ }
      return next;
    });
  }, [uploadedKey]);
  // 메일 송장 변환 끝난 업체 → 쿠팡 자동 업로드 진행 상황 (키: 사업자id::업체명)
  const [autoCoupangProgress, setAutoCoupangProgress] = useState<Record<string, { text: string; tone: 'run' | 'ok' | 'err' }>>({});
  const autoUploadQueueRef = useRef<Record<string, Promise<void>>>({});
  useEffect(() => {
    const onConverted = (e: Event) => {
      const { businessId, company } = (e as CustomEvent<{ businessId: string; company: string }>).detail || {} as any;
      if (!businessId || !company) return;
      const key = `${businessId}::${company}`;
      const setP = (text: string, tone: 'run' | 'ok' | 'err') => setAutoCoupangProgress(prev => ({ ...prev, [key]: { text, tone } }));
      setP('메일 송장 변환 완료 — 쿠팡 자동 업로드 대기', 'run');
      // 같은 사업자(같은 크롬 프로필)는 한 번에 하나씩
      const prevRun = autoUploadQueueRef.current[businessId] ?? Promise.resolve();
      autoUploadQueueRef.current[businessId] = prevRun.then(async () => {
        try {
          const full = uploadFnsRef.current[businessId]?.getCompanyInvoiceWorkbookFile?.(company);
          if (!full) throw new Error('송장 데이터가 없습니다.');
          if (!directCoupangUploadRef.current) throw new Error('쿠팡 업로더가 초기화되지 않았습니다. 새로고침 후 쿠팡 ↑ 눌러주세요.');
          // 오늘 이미 올린 주문번호+운송장은 빼고 새 줄만 (차수 추가·새로고침 뒤 다시 변환돼도 중복 업로드 안 함)
          const norm = (v: any) => String(v || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
          const pairOf = (r: any[]) => `${norm(r[2])}:${norm(r[4])}`;
          const book = XLSX.read(await full.arrayBuffer(), { type: 'array' });
          const sheetName = book.SheetNames[0];
          const aoa: any[][] = XLSX.utils.sheet_to_json(book.Sheets[sheetName], { header: 1, defval: '' });
          const [hdr = [], ...rows] = aoa;
          let doneMap: Record<string, string[]> = {};
          try { doneMap = JSON.parse(localStorage.getItem(invoiceAutoDoneKey) || '{}') || {}; } catch { /* noop */ }
          const done = new Set(doneMap[key] || []);
          const fresh = rows.filter(r => norm(r[2]) && norm(r[4]) && !done.has(pairOf(r)));
          if (fresh.length === 0) { setP('새 송장 없음 — 이미 쿠팡에 올린 송장', 'ok'); markCoupangUploaded([key]); return; }
          const ws = XLSX.utils.aoa_to_sheet([hdr, ...fresh]);
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, ws, sheetName || '주문서');
          const bin: ArrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
          const file = new File([bin], full.name, { type: full.type });
          const orderCount = new Set(fresh.map(r => norm(r[2]))).size;
          const msg = await directCoupangUploadRef.current(businessId, file, step => setP(`자동 업로드: ${step}`, 'run'));
          try {
            const cur = JSON.parse(localStorage.getItem(invoiceAutoDoneKey) || '{}') || {};
            cur[key] = [...new Set([...(cur[key] || []), ...fresh.map(pairOf)])];
            localStorage.setItem(invoiceAutoDoneKey, JSON.stringify(cur));
          } catch { /* noop */ }
          setP(`자동 업로드 완료 ${orderCount}건${msg ? ` · ${msg}` : ''}`, 'ok');
          markCoupangUploaded([key]);
        } catch (err: any) {
          setP(`자동 업로드 실패: ${err?.message ?? err} — 쿠팡 ↑ 눌러 다시`, 'err');
        }
      });
    };
    window.addEventListener('email-invoice-converted', onConverted);
    return () => window.removeEventListener('email-invoice-converted', onConverted);
  }, [markCoupangUploaded, invoiceAutoDoneKey]);

  // 가구매 롯데 예약 운송장이 들어오면(lotteWaybills 구독) 그 사업자 윙에 가구매 주문 송장을 바로 올린다.
  // 발주서에서 고른 롯데 주문(source 'order')은 업체 송장에 합쳐 따로 올라가므로 여기선 가구매만.
  // 주문서가 이 PC에 없으면 잡지 않고 넘김(주문서가 있는 PC가 올림). 여러 PC는 lotteAutoUploads 트랜잭션으로 한 곳만.
  const [lotteAutoStatus, setLotteAutoStatus] = useState<Record<string, { state: 'running' | 'done' | 'error'; message: string }>>({});
  const lotteAutoTabIdRef = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const lotteAutoTriedRef = useRef<Record<string, number>>({}); // batchId → 이 탭에서 시도한 운송장 수
  useEffect(() => {
    if (!lotteTemplate) return;
    // 이 기능을 넣기 전 배치(이미 손으로 올렸을 수 있음)는 건드리지 않는다
    const SINCE = new Date('2026-11-27T12:00:00+09:00').getTime();
    const norm = (s: string) => String(s || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    for (const batch of lotteBatches) {
      if (batch.at < SINCE) continue;
      const fake = batch.items.filter(it => it.source === 'fake' && it.waybill);
      if (fake.length === 0) continue;
      if ((lotteAutoTriedRef.current[batch.batchId] ?? 0) >= fake.length) continue;
      const biz = allBusinesses.find(b => b.displayName === batch.businessName);
      if (!biz || !directCoupangUploadRef.current) continue;
      const waybillOf = new Map<string, string>();
      fake.forEach(it => [it.orderNumber, ...(it.orderNumbers || [])].forEach(n => waybillOf.set(norm(n), it.waybill!)));
      const { header = [], dataRows = [] } = (globalMasterRowsRef.current as Record<string, { header: any[]; dataRows: any[][] }>)[biz.id] || {};
      // 한 주문에 품목이 둘이면 줄도 둘 — 줄마다 송장을 넣는다 (같은 내용 줄만 건너뜀)
      const rows: any[][] = [];
      const seen = new Set<string>();
      const found = new Set<string>();
      for (const row of dataRows) {
        if (!row) continue;
        const k = norm(row[2]);
        const wb = waybillOf.get(k);
        if (!wb) continue;
        const rk = JSON.stringify(row);
        if (seen.has(rk)) continue;
        seen.add(rk);
        const r = [...row];
        while (r.length <= 4) r.push('');
        r[3] = lotteTemplate.name;
        r[4] = wb;
        rows.push(r);
        found.add(k);
      }
      if (rows.length === 0) continue; // 주문서가 아직 없음 — 주문서가 올라오면(orderRowsTick) 다시 봄
      lotteAutoTriedRef.current[batch.batchId] = fake.length;
      const missing = fake.filter(it => !found.has(norm(it.orderNumber))).map(it => it.orderNumber);
      const setS = (state: 'running' | 'done' | 'error', message: string) => setLotteAutoStatus(prev => ({ ...prev, [biz.id]: { state, message } }));
      const prevRun = autoUploadQueueRef.current[biz.id] ?? Promise.resolve();
      autoUploadQueueRef.current[biz.id] = prevRun.then(async () => {
        if (!(await claimLotteAutoUpload(batch.batchId, fake.length, lotteAutoTabIdRef.current))) return; // 다른 PC가 올림
        setS('running', `쿠팡 자동 업로드 ${found.size}건 준비…`);
        try {
          const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, ws, '주문서');
          const bin: ArrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
          const file = new File([bin], `${localYMD()} ${biz.displayName} 가구매 롯데 ${batch.batchId} 운송장완료.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
          if (!directCoupangUploadRef.current) throw new Error('쿠팡 업로더가 초기화되지 않았어요 — 새로고침 후 쿠팡 ↑');
          const msg = await directCoupangUploadRef.current(biz.id, file, step => setS('running', `쿠팡 자동 업로드: ${step}`));
          const text = `✅ 가구매 롯데 ${found.size}건 쿠팡 자동 업로드${msg ? ` · ${msg}` : ''}${missing.length ? ` (주문서에 없음 ${missing.length}건: ${missing.join(', ')})` : ''}`;
          setS('done', text);
          finishLotteAutoUpload(batch.batchId, 'done', text);
        } catch (err: any) {
          const text = `⛔ 쿠팡 자동 업로드 실패: ${err?.message ?? err} — 송장 변환 창에서 쿠팡 ↑`;
          setS('error', text);
          finishLotteAutoUpload(batch.batchId, 'error', text);
        }
      });
    }
  }, [lotteBatches, lotteTemplate, orderRowsTick, allBusinesses]);

  // 가구매 택배 운송장 파일로 송장이 변환되면(globalCourierRowsByBiz) 그 사업자 윙에 바로 올린다.
  // 롯데 양식 행은 위 롯데 자동 업로드(가구매)·업체 송장(발주서 롯데)이 맡으니 뺀다.
  // 이미 올린 주문번호+운송장은 오늘 날짜로 기억해 다시 안 올림(새로고침해도). 새로 생긴 줄만 올린다.
  const fakeAutoDoneKey = `fakeCourierAutoUploaded_${localYMD()}`;
  const fakeAutoDoneRef = useRef<Record<string, string[]>>({});
  const fakeAutoTriedRef = useRef<Set<string>>(new Set()); // 이 탭에서 시도한 것(실패해도 반복 안 함 — 쿠팡 ↑로 다시)
  useEffect(() => {
    try { fakeAutoDoneRef.current = JSON.parse(localStorage.getItem(fakeAutoDoneKey) || '{}') || {}; } catch { fakeAutoDoneRef.current = {}; }
  }, [fakeAutoDoneKey]);
  useEffect(() => {
    const lotteId = lotteTemplate?.id;
    const norm = (s: any) => String(s || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const rowsByBiz: Record<string, any[][]> = {};
    for (const [tmplId, byBiz] of Object.entries(globalCourierRowsByBiz)) {
      if (tmplId === lotteId) continue;
      for (const [bizId, rows] of Object.entries(byBiz)) (rowsByBiz[bizId] ||= []).push(...rows);
    }
    for (const [bizId, rows] of Object.entries(rowsByBiz)) {
      const done = new Set(fakeAutoDoneRef.current[bizId] || []);
      const pairOf = (r: any[]) => `${norm(r[2])}:${norm(r[4])}`;
      const fresh = rows.filter(r => norm(r[4]) && !done.has(pairOf(r)) && !fakeAutoTriedRef.current.has(`${bizId}|${pairOf(r)}`));
      if (fresh.length === 0) continue;
      const pairs = [...new Set(fresh.map(pairOf))];
      pairs.forEach(p => fakeAutoTriedRef.current.add(`${bizId}|${p}`));
      const biz = allBusinesses.find(b => b.id === bizId);
      const key = `${bizId}::가구매`;
      const setP = (text: string, tone: 'run' | 'ok' | 'err') => setAutoCoupangProgress(prev => ({ ...prev, [key]: { text, tone } }));
      const orderCount = new Set(fresh.map(r => norm(r[2]))).size;
      setP(`가구매 송장 변환 완료 — 쿠팡 자동 업로드 대기 (${orderCount}건)`, 'run');
      const prevRun = autoUploadQueueRef.current[bizId] ?? Promise.resolve();
      autoUploadQueueRef.current[bizId] = prevRun.then(async () => {
        try {
          if (!directCoupangUploadRef.current) throw new Error('쿠팡 업로더가 초기화되지 않았어요 — 새로고침 후 쿠팡 ↑');
          const header = (globalMasterRowsRef.current as Record<string, { header: any[] }>)[bizId]?.header || [];
          const ws = XLSX.utils.aoa_to_sheet(header.length ? [header, ...fresh] : fresh);
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, ws, '주문서');
          const bin: ArrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
          const file = new File([bin], `${localYMD()} ${biz?.displayName || bizId} 가구매 운송장완료.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
          const msg = await directCoupangUploadRef.current(bizId, file, step => setP(`자동 업로드: ${step}`, 'run'));
          const cur = new Set(fakeAutoDoneRef.current[bizId] || []);
          pairs.forEach(p => cur.add(p));
          fakeAutoDoneRef.current = { ...fakeAutoDoneRef.current, [bizId]: [...cur] };
          try { localStorage.setItem(fakeAutoDoneKey, JSON.stringify(fakeAutoDoneRef.current)); } catch { /* noop */ }
          setP(`자동 업로드 완료 ${orderCount}건${msg ? ` · ${msg}` : ''}`, 'ok');
          markCoupangUploaded([key]);
        } catch (err: any) {
          setP(`자동 업로드 실패: ${err?.message ?? err} — 쿠팡 ↑ 눌러 다시`, 'err');
        }
      });
    }
  }, [globalCourierRowsByBiz, lotteTemplate, allBusinesses, fakeAutoDoneKey, markCoupangUploaded]);

  const handleResetInvoicePanel = useCallback(() => {
    setInvoiceResults([]);
    setAutoCoupangProgress({});
    setCoupangUploaded({});
    try { localStorage.removeItem(uploadedKey); } catch { /* noop */ }
    allBusinesses.forEach(b => uploadFnsRef.current[b.id]?.resetInvoiceMatching?.());
    globalCourierFilesRef.current = {};
    setGlobalCourierFiles({});
    setGlobalCourierResults({});
    setGlobalCourierMatchedRows({});
    setGlobalCourierRowsByBiz({});
  }, [allBusinesses, uploadedKey]);

  const handleGlobalCourierResultDownload = useCallback((templateId: string) => {
    const rows = globalCourierMatchedRows[templateId];
    if (!rows) return;
    const tmpl = courierTemplates.find(t => t.id === templateId);
    const fullTmplName = tmpl ? (tmpl.label ? `${tmpl.name} (${tmpl.label})` : tmpl.name) : '택배';
    const tmplSuffix = fullTmplName.includes('사무실') ? '사무실' : fullTmplName.includes('대행') ? '택배대행' : fullTmplName;
    const bizIds = globalCourierResults[templateId]?.bizIds ?? [];
    const senderName = bizIds.map(id => allBusinesses.find(b => b.id === id)?.displayName || id).join('+') || '공통';
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '주문서');
    XLSX.writeFile(wb, `${new Date().toLocaleDateString('en-CA')} ${senderName} ${tmplSuffix} 운송장완료.xlsx`);
  }, [globalCourierMatchedRows, globalCourierResults, courierTemplates, allBusinesses]);

  const handleCourierDirectCoupangUpload = useCallback(async (templateId: string, businessId: string, onStep?: (step: string) => void) => {
    const rows = globalCourierMatchedRows[templateId];
    if (!rows) throw new Error('운송장 매칭 데이터가 없습니다. 먼저 운송장을 업로드해주세요.');
    if (!directCoupangUploadRef.current) throw new Error('쿠팡 업로더가 초기화되지 않았습니다. 페이지를 새로고침 후 다시 시도해주세요.');
    const tmpl = courierTemplates.find(t => t.id === templateId);
    const fullTmplName2 = tmpl ? (tmpl.label ? `${tmpl.name} (${tmpl.label})` : tmpl.name) : '택배';
    const tmplSuffix2 = fullTmplName2.includes('사무실') ? '사무실' : fullTmplName2.includes('대행') ? '택배대행' : fullTmplName2;
    const bizIds = globalCourierResults[templateId]?.bizIds ?? [];
    const senderName = bizIds.map(id => allBusinesses.find(b => b.id === id)?.displayName || id).join('+') || '공통';
    const fileName = `${new Date().toLocaleDateString('en-CA')} ${senderName} ${tmplSuffix2} 운송장완료.xlsx`;
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '주문서');
    const binary: ArrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const file = new File([binary], fileName, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    return directCoupangUploadRef.current(businessId, file, onStep);
  }, [globalCourierMatchedRows, globalCourierResults, courierTemplates, allBusinesses]);

  const courierItemsForPanel = useMemo<CourierItem[]>(() =>
    courierTemplates.map(t => ({
      id: t.id,
      name: t.name,
      label: t.label,
      files: globalCourierFiles[t.id] || [],
      result: globalCourierResults[t.id],
      hasMatchedRows: !!globalCourierMatchedRows[t.id],
    })),
    [courierTemplates, globalCourierFiles, globalCourierResults, globalCourierMatchedRows]
  );

  const handleCourierFilesAddForPanel = useCallback((templateId: string, files: File[]) => {
    const tmpl = courierTemplates.find(t => t.id === templateId);
    if (tmpl) handleGlobalCourierFilesAdd(tmpl, files);
  }, [courierTemplates, handleGlobalCourierFilesAdd]);

  const handleCourierFileRemoveForPanel = useCallback((templateId: string, index: number) => {
    const tmpl = courierTemplates.find(t => t.id === templateId);
    if (tmpl) handleGlobalCourierFileRemove(tmpl, index);
  }, [courierTemplates, handleGlobalCourierFileRemove]);

  const scrollToPanel = useCallback((index: number) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    container.scrollTo({ left: index * window.innerWidth, behavior: 'instant' });
    setActivePanelIndex(index);
  }, []);

  // 보고 있던 사업자 기억 — 탭 순서가 바뀌어도(드래그·다른 창 추가) 같은 사업자 패널에 머무르게
  const activeBizIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    activeBizIdRef.current = allBusinesses[activePanelIndex]?.id;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePanelIndex]);
  useLayoutEffect(() => {
    const id = activeBizIdRef.current;
    if (!id) { activeBizIdRef.current = allBusinesses[activePanelIndex]?.id; return; }
    const idx = allBusinesses.findIndex(b => b.id === id);
    if (idx >= 0 && idx !== activePanelIndex) scrollToPanel(idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allBusinesses]);

  // 사업자 탭 드래그로 순서 바꾸기
  const [dragBizId, setDragBizId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; side: 'before' | 'after' } | null>(null);
  const handleBizDrop = useCallback(() => {
    if (!dragBizId || !dropTarget || dragBizId === dropTarget.id) return;
    const ids = allBusinesses.map(b => b.id).filter(id => id !== dragBizId);
    const at = ids.indexOf(dropTarget.id);
    if (at < 0) return;
    ids.splice(dropTarget.side === 'before' ? at : at + 1, 0, dragBizId);
    if (ids.join('\u0000') === allBusinesses.map(b => b.id).join('\u0000')) return;
    reorderBusinesses(ids);
  }, [dragBizId, dropTarget, allBusinesses, reorderBusinesses]);

  // 스크롤 감지 — businessListLoading 이후 컨테이너가 DOM에 생긴 뒤에 바인딩
  useEffect(() => {
    if (businessListLoading) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const handleScroll = () => {
      const index = Math.round(container.scrollLeft / window.innerWidth);
      setActivePanelIndex(index);
    };
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [businessListLoading]);

  // 상단 메뉴의 드롭다운 패널들 — 버튼 위치와 상관없이 헤더 오른쪽 아래 한 자리에서 열리므로,
  // 반드시 한 번에 하나만 열려야 한다 (setter를 한곳에 모아 토글/전체닫기를 공통 처리).
  const panelSetters = useMemo(() => ({
    upload: setShowUpload,
    invoice: setShowInvoice,
    status: setShowStatus,
    fake: setShowGlobalFake,
    cs: setShowCs,
    manual: setShowManualHub,
    orderer: setShowOrdererSearch,
    regCounter: setShowRegCounter,
    coupang: setShowCoupang,
    notice: setShowUrgentNotice,
    library: setShowSupplierLibrary,
  }), []);
  type PanelKey = keyof typeof panelSetters;

  const closeAllPanels = useCallback(() => {
    (Object.keys(panelSetters) as PanelKey[]).forEach(k => panelSetters[k](false));
    setShowMoreMenu(false);
  }, [panelSetters]);

  // 크롬 확장이 윙에서 받아 보낸 주문서 → 주문서 업로드 패널을 열고 그대로 올린다
  const [incomingWingFiles, setIncomingWingFiles] = useState<{ file: File; note?: UploadResult['note']; source?: string }[]>([]);
  const [statusIncomingFiles, setStatusIncomingFiles] = useState<{ file: File; note?: UploadResult['note']; source?: string }[]>([]);
  const showStatusRef = useRef(false);
  showStatusRef.current = showStatus;
  useEffect(() => subscribeWingInbox(({ file, wingCount, fileCount, source }) => {
    const note = wingCount == null || fileCount < 0
      ? { text: `확장으로 받음 · 파일 주문 ${Math.max(fileCount, 0)}건`, warn: false }
      : wingCount === fileCount
        ? { text: `윙 ${wingCount}건 = 파일 ${fileCount}건 ✓`, warn: false }
        : { text: `⚠ 윙 ${wingCount}건 ≠ 파일 ${fileCount}건 — 윙 화면 확인`, warn: true };
    // 현황 창이 열려 있으면 거기서 올리고(창 유지), 아니면 지금처럼 주문서 창을 열어 올린다
    if (showStatusRef.current) {
      setStatusIncomingFiles(prev => [...prev, { file, note, source }]);
    } else {
      setIncomingWingFiles(prev => [...prev, { file, note, source }]);
      (Object.keys(panelSetters) as PanelKey[]).forEach(k => panelSetters[k](k === 'upload'));
    }
    // 결과 목록 글씨는 작아서 놓치기 쉬우니 건수가 다르면 알림창으로 한 번 더 알린다
    if (note.warn) setTimeout(() => alert(`${file.name}\n\n윙 상품준비중 ${wingCount}건인데 받은 파일은 주문 ${fileCount}건이에요.\n윙 화면을 확인해 주세요.`), 300);
  }), [panelSetters]);

  // 메뉴 항목 클릭: 누른 패널만 토글하고 나머지는 모두 닫는다 ("더보기"도 함께 닫힘)
  const togglePanel = useCallback((key: PanelKey) => {
    (Object.keys(panelSetters) as PanelKey[]).forEach(k => {
      panelSetters[k](k === key ? (v: boolean) => !v : false);
    });
    setShowMoreMenu(false);
  }, [panelSetters]);

  // 드롭다운 외부 클릭 감지 — overlay 대신 document mousedown으로 처리 (overlay는 스크롤을 막으므로)
  useEffect(() => {
    if (!showCoupang && !showUpload && !showInvoice && !showStatus && !showGlobalFake && !showSupplierLibrary && !showCs && !showUrgentNotice && !showOrdererSearch && !showRegCounter && !showMoreMenu) return;
    // body에 바로 붙는 알림창(portal — 예: 사업자별 '가구매 명단 미매칭' 알림)을 누른 건 바깥 클릭이 아님 — 그걸로 열린 창이 닫히던 것
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && !document.getElementById('root')?.contains(t)) return;
      closeAllPanels();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showCoupang, showUpload, showInvoice, showStatus, showGlobalFake, showSupplierLibrary, showCs, showUrgentNotice, showOrdererSearch, showRegCounter, showMoreMenu, closeAllPanels]);

  const handleDeleteBusiness = async (businessId: string) => {
    const label = allBusinesses.find(b => b.id === businessId)?.displayName;
    if (!window.confirm(`"${label}" 사업자를 삭제하시겠습니까?\n(Firestore 데이터는 보존됩니다)`)) return;
    await removeBusiness(businessId);
  };

  // 전역 가구매 명단 → 사업자별 "이름 주문번호" 문자열로 분배
  const perBusinessFakeInput = useMemo(() => {
    const result: Record<string, string> = {};
    globalFakeOrderInput.split('\n').forEach(line => {
      const parsed = parseGlobalFakeLine(line, allBusinesses);
      if (!parsed?.businessId || !parsed.orderNum) return;
      const entry = parsed.name ? `${parsed.name} ${parsed.orderNum}` : parsed.orderNum;
      result[parsed.businessId] = result[parsed.businessId]
        ? `${result[parsed.businessId]}\n${entry}`
        : entry;
    });
    return result;
  }, [globalFakeOrderInput, allBusinesses]);

  // 사업자별 실배(실제 배송되는 가구매) 주문번호 — 매출현황 마진에서 뺄 주문
  const perBusinessRealShipNums = useMemo(() => {
    const result: Record<string, string[]> = {};
    globalFakeOrderInput.split('\n').forEach(line => {
      const parsed = parseGlobalFakeLine(line, allBusinesses);
      if (!parsed?.businessId || !parsed.realShipOrderNum) return;
      (result[parsed.businessId] ||= []).push(parsed.realShipOrderNum);
    });
    return result;
  }, [globalFakeOrderInput, allBusinesses]);

  // 전역 미발송 명단 → 사업자별 "이름 주문번호" 문자열로 분배
  const perBusinessUnsentInput = useMemo(() => {
    const result: Record<string, string> = {};
    globalUnsentOrderInput.split('\n').forEach(line => {
      const parsed = parseGlobalFakeLine(line, allBusinesses);
      if (!parsed?.businessId || !parsed.orderNum) return;
      const entry = parsed.name ? `${parsed.name} ${parsed.orderNum}` : parsed.orderNum;
      result[parsed.businessId] = result[parsed.businessId]
        ? `${result[parsed.businessId]}\n${entry}`
        : entry;
    });
    return result;
  }, [globalUnsentOrderInput, allBusinesses]);

  // 모든 사업자에서 올라온 매칭된 주문번호 합집합
  const allMatchedFakeNums = useMemo(() => {
    const all = new Set<string>();
    (Object.values(matchedFakeNums) as string[][]).forEach(nums => nums.forEach(n => all.add(n)));
    return all;
  }, [matchedFakeNums]);

  // 사업자별 특수 키워드(실배 등) 자동 매칭 건수
  const perBusinessSpecialMatchCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    globalFakeOrderInput.split('\n').forEach(line => {
      const parsed = parseGlobalFakeLine(line, allBusinesses);
      if (!parsed?.businessId || !parsed.orderNum) return;
      // 주문번호 있는 실배는 여기서 세지 않음 — 오늘 주문서에 있을 때만 사업자 칸이 매칭 번호로 올려 보낸다
      if (isSpecialMatchOrderNum(parsed.orderNum) && !parsed.realShipOrderNum) {
        counts[parsed.businessId] = (counts[parsed.businessId] || 0) + 1;
      }
    });
    return counts;
  }, [globalFakeOrderInput, allBusinesses]);

  // 사업자별 가구매 매칭/미발견 통계
  // 주의: total/matched 모두 "고유 주문번호 수(+특수키워드 줄 수)" 기준으로 맞춰야 함.
  // total을 줄 수(중복 포함)로 세면 중복 주문번호가 있을 때 실제로는 없는 미매칭이 배지에 표시됨.
  const perBusinessFakeStats = useMemo(() => {
    const stats: Record<string, { total: number; matched: number }> = {};
    allBusinesses.forEach(b => {
      const input = perBusinessFakeInput[b.id] || '';
      if (!input.trim()) return;
      const regularNums = new Set<string>();
      input.trim().split('\n').forEach(line => {
        const matches = line.match(/[A-Za-z0-9-]{5,}/g);
        if (matches) matches.forEach(m => { if (!isSpecialMatchOrderNum(m)) regularNums.add(m.trim()); });
      });
      const specialCount = perBusinessSpecialMatchCounts[b.id] ?? 0;
      const total = regularNums.size + specialCount + new Set(perBusinessRealShipNums[b.id] || []).size;
      const matched = (matchedFakeNums[b.id]?.length ?? 0) + specialCount;
      if (total > 0) stats[b.id] = { total, matched };
    });
    return stats;
  }, [perBusinessFakeInput, matchedFakeNums, perBusinessSpecialMatchCounts, perBusinessRealShipNums, allBusinesses]);

  // 특정 업체 기준으로 주문번호가 매칭됐는지 (업체 간 주문번호 우연 충돌로 오매칭되는 것 방지)
  const isOrderMatchedForBusiness = useCallback((businessId: string | null, orderNum: string) => {
    if (!businessId) return allMatchedFakeNums.has(orderNum);
    return (matchedFakeNums[businessId] || []).includes(orderNum);
  }, [matchedFakeNums, allMatchedFakeNums]);

  // 전체 가구매 명단 중 미매칭 줄 (버튼 라벨/배지/명단 리스트가 모두 이 배열 하나만 참조하도록 통일)
  const globalFakeUnmatchedLines = useMemo(() => {
    const lines = globalFakeOrderInput.trim() ? globalFakeOrderInput.trim().split('\n').filter(Boolean) : [];
    return lines.filter(line => {
      const parsed = parseGlobalFakeLine(line, allBusinesses);
      if (!parsed?.orderNum) return true;
      if (isSpecialMatchOrderNum(parsed.orderNum)) {
        return parsed.realShipOrderNum ? !isOrderMatchedForBusiness(parsed.businessId, parsed.realShipOrderNum) : false;
      }
      return !isOrderMatchedForBusiness(parsed.businessId, parsed.orderNum);
    });
  }, [globalFakeOrderInput, allBusinesses, isOrderMatchedForBusiness]);

  // 같은 사업자에서 같은 주문번호를 서로 다른 이름이 적은 줄 (사업자 칸에서 매칭 안 하고 중복번호로 경고하는 것과 같은 기준)
  const globalFakeDuplicates = useMemo(() => {
    const byKey = new Map<string, { businessName: string; orderNum: string; names: string[] }>();
    globalFakeOrderInput.split('\n').forEach(line => {
      const parsed = parseGlobalFakeLine(line, allBusinesses);
      if (!parsed?.businessId || !parsed.orderNum || !parsed.name) return;
      // 실배 줄은 orderNum이 '실배'라 다 같은 번호로 보임 — 진짜 주문번호(realShipOrderNum)로 비교하고, 번호 없으면 안 봄
      const orderNum = isSpecialMatchOrderNum(parsed.orderNum) ? parsed.realShipOrderNum : parsed.orderNum;
      if (!orderNum) return;
      const key = `${parsed.businessId}|${orderNum}`;
      const entry = byKey.get(key) || { businessName: parsed.businessName, orderNum, names: [] };
      if (!entry.names.includes(parsed.name)) entry.names.push(parsed.name);
      byKey.set(key, entry);
    });
    return Array.from(byKey.values()).filter(d => d.names.length > 1);
  }, [globalFakeOrderInput, allBusinesses]);

  const globalFakeLineStats = useMemo(() => {
    const total = globalFakeOrderInput.trim() ? globalFakeOrderInput.trim().split('\n').filter(Boolean).length : 0;
    return { total, matched: total - globalFakeUnmatchedLines.length };
  }, [globalFakeOrderInput, globalFakeUnmatchedLines]);

  // 미매칭 줄마다 오늘 윙 주문서에서 맞을 법한 주문 — 같은 사업자, 명단에 아직 없는 주문번호 중
  // 이름(구매자·수취인)이 같은 것 우선, 이름이 달라도 번호가 1~2자리만 다르면 후보
  const globalFakeCandidates = useMemo(() => {
    const result: Record<string, { orderNum: string; buyer: string; recipient: string; nameMatch: boolean; dist: number }[]> = {};
    if (globalFakeUnmatchedLines.length === 0) return result;
    const normName = (v: any) => normalizeForSearch(v).replace(/\s/g, '');
    const normNum = (v: any) => String(v ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const editDist = (a: string, b: string) => {
      let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
      for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
      }
      return prev[b.length];
    };
    // 사업자별 명단에 이미 적힌 번호 (다른 사람 주문을 후보로 내지 않게)
    const claimed: Record<string, Set<string>> = {};
    globalFakeOrderInput.split('\n').forEach(l => {
      const p = parseGlobalFakeLine(l, allBusinesses);
      if (!p?.businessId) return;
      (claimed[p.businessId] ||= new Set()).add(normNum(p.realShipOrderNum || p.orderNum));
    });
    globalFakeUnmatchedLines.forEach(line => {
      const p = parseGlobalFakeLine(line, allBusinesses);
      if (!p?.businessId) return;
      const oldNum = normNum(p.realShipOrderNum || (isSpecialMatchOrderNum(p.orderNum) ? '' : p.orderNum));
      const name = normName(p.name);
      if (!oldNum && !name) return;
      const src = globalMasterRowsRef.current[p.businessId];
      if (!src?.dataRows.length) return;
      // 윙 주문서 칸: 헤더로 찾고 없으면 기본 위치 (주문번호 2, 구매자 24, 수취인이름 26)
      const col = (label: string, fallback: number) => { const i = src.header.findIndex(h => String(h ?? '').replace(/\s/g, '') === label); return i >= 0 ? i : fallback; };
      const cOrder = col('주문번호', 2), cBuyer = col('구매자', 24), cRecipient = col('수취인이름', 26);
      const seen = new Set<string>();
      const cands: typeof result[string] = [];
      src.dataRows.forEach(row => {
        const num = normNum(row?.[cOrder]);
        if (!num || seen.has(num) || claimed[p.businessId!]?.has(num)) return;
        seen.add(num);
        const buyer = String(row[cBuyer] ?? '').trim(), recipient = String(row[cRecipient] ?? '').trim();
        const nameMatch = !!name && (normName(buyer) === name || normName(recipient) === name);
        const dist = oldNum ? editDist(oldNum, num) : 99;
        if (nameMatch || dist <= 2) cands.push({ orderNum: String(row[cOrder]).trim(), buyer, recipient, nameMatch, dist });
      });
      cands.sort((a, b) => Number(b.nameMatch) - Number(a.nameMatch) || a.dist - b.dist);
      if (cands.length) result[line] = cands.slice(0, 3);
    });
    return result;
  }, [globalFakeUnmatchedLines, globalFakeOrderInput, allBusinesses, orderRowsTick]);

  // 후보로 고치기: 명단 줄의 번호를 바꾸고, 미션허브 항목이면 미션허브 주문번호도 고쳐 달라고 요청
  const [orderFixReqs, setOrderFixReqs] = useState<{ reqId: string; label: string }[]>([]);
  const [orderFixStates, setOrderFixStates] = useState<Record<string, MissionOrderFixRequest | null>>({});
  useEffect(() => {
    const unsubs = orderFixReqs.map(r => subscribeMissionOrderFix(r.reqId, req => setOrderFixStates(prev => ({ ...prev, [r.reqId]: req }))));
    return () => unsubs.forEach(u => u());
  }, [orderFixReqs]);
  // quiet: 한꺼번에 고칠 때 — 알림창 대신 실패 문구를 돌려줌
  const fixGlobalFakeOrderNum = async (line: string, newNum: string, quiet = false): Promise<string | null> => {
    const p = parseGlobalFakeLine(line, allBusinesses);
    if (!p) return `${line} — 줄을 못 읽음`;
    const oldNum = p.realShipOrderNum || p.orderNum;
    const target = line.trim();
    const cut = target.lastIndexOf(oldNum);
    if (cut < 0) return `${line} — 번호를 못 찾음`;
    const newLine = target.slice(0, cut) + newNum + target.slice(cut + oldNum.length);
    // 미션허브 명단은 줄과 항목 순서가 같음 — 지금 미션허브 내용에서 이 줄의 항목을 찾음
    const feedLines = missionFeed ? missionFeed.fakeLines.split('\n').map(l => l.trim()) : [];
    const idx = feedLines.indexOf(target);
    const item = idx >= 0 ? missionFeed?.fakeItems[idx] : undefined;
    setGlobalFakeOrderInput(prev => prev.split('\n').map(l => l.trim() === target ? newLine : l).join('\n'));
    if (!item) {
      const msg = `${p.businessName} ${p.name} — 명단 줄만 고침, 미션허브에서 줄을 못 찾아 직접 고쳐야 함`;
      if (!quiet) alert('명단 줄만 고쳤어요. 미션허브에서 이 줄을 못 찾아 미션허브 주문번호는 그대로예요 — 미션허브에서 직접 고쳐주세요.');
      return msg;
    }
    try {
      const reqId = await requestMissionOrderFix(item, oldNum, newNum);
      setOrderFixReqs(prev => [...prev, { reqId, label: `${p.businessName} ${p.name} ${oldNum} → ${newNum}` }]);
      return null;
    } catch (e) {
      if (!quiet) alert('미션허브 주문번호 고침 요청 실패 (명단 줄은 고쳐짐): ' + e);
      return `${p.businessName} ${p.name} — 미션허브 고침 요청 실패(명단 줄은 고쳐짐): ${e}`;
    }
  };

  // 후보가 하나뿐인 미매칭 줄을 전부 그 후보로 고침
  const [bulkFixing, setBulkFixing] = useState(false);
  const fixAllGlobalFakeOrderNums = async (pairs: { line: string; num: string }[]) => {
    if (!pairs.length || bulkFixing) return;
    setBulkFixing(true);
    const errs: string[] = [];
    for (const { line, num } of pairs) {
      const err = await fixGlobalFakeOrderNum(line, num, true);
      if (err) errs.push(err);
    }
    setBulkFixing(false);
    if (errs.length) alert(`${pairs.length}건 중 ${errs.length}건 확인 필요:\n\n${errs.join('\n')}`);
  };

  const handleGlobalFakeMatch = useCallback((businessId: string, matched: string[]) => {
    setMatchedFakeNums(prev => {
      const prev_ = prev[businessId];
      if (prev_ && prev_.length === matched.length && prev_.every((v, i) => v === matched[i])) return prev;
      return { ...prev, [businessId]: matched };
    });
  }, []);

  return (
    // fixed inset-0: 사파리에서 100vh(h-screen)가 보이는 창보다 커서 문서가 밀리고, scrollIntoView가 문서까지 내려 상단 메뉴가 가려지던 것 — 창에 딱 맞춰 문서가 넘칠 일이 없게
    // overflow-clip: overflow-hidden은 화면엔 안 보여도 scrollIntoView·focus로 스크롤돼 루트가 통째로 밀려 상단 메뉴가 가려졌다(11/26) — clip은 코드로도 스크롤 불가. 혹시 밀리면 onScroll에서 바로 되돌림
    <div className="fixed inset-0 overflow-clip flex flex-col bg-zinc-950" onScroll={e => { const el = e.currentTarget; if (e.target === el && (el.scrollTop || el.scrollLeft)) { el.scrollTop = 0; el.scrollLeft = 0; } }}>
      <SentOrderToast />
      {showCalendar && <ScheduleCalendar onClose={() => setShowCalendar(false)} />}

      {/* 하루 업무 타임라인 — 끝낸 단계 체크 (날짜별, PC 간 공유) */}
      <WorkTimeline />

      {/* 상단 네비게이션 — 항상 한 줄 (줄바꿈 금지).
          relative: 아래 드롭다운 패널 전부가 이 헤더를 기준으로 "오른쪽 아래 같은 자리"에서 열린다. */}
      <div className="flex-shrink-0 relative z-50 bg-zinc-950/90 backdrop-blur-xl border-b border-zinc-800/40 px-4 py-2 flex items-center gap-2">

        {/* 로고 + 워크스테이션 제어 — 아이콘만 두면 눈에 안 띄어 놓치므로 라벨을 같이 둔다 */}
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <ChartBarIcon className="w-5 h-5 text-zinc-400" />
          <span className="text-sm font-black text-white mr-0.5">윙</span>
          <button
            onClick={() => setShowCalendar(true)}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-gradient-to-r from-violet-600 to-fuchsia-600 hover:brightness-110 active:scale-95 transition-all duration-150"
            title="달력 — 날짜별 일정"
          >
            <span className="text-[10px] font-black text-white">📅 달력</span>
          </button>
          <button
            onClick={() => {
              const currentBusiness = allBusinesses[activePanelIndex];
              if (!currentBusiness) return;
              resetFnsRef.current[currentBusiness.id]?.();
              setUploadResults(prev => prev.filter(r => r.businessId !== currentBusiness.id));
            }}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-700 hover:bg-zinc-600 active:bg-zinc-800 active:scale-95 transition-all duration-150"
            title="새로고침 — 지금 보고 있는 사업자의 워크스테이션만 새로 불러옵니다"
          >
            <ArrowPathIcon className="w-3.5 h-3.5 text-white" />
            <span className="text-[10px] font-black text-white">새로고침</span>
          </button>
          <button
            onClick={() => {
              if (!window.confirm('모든 사업자의 워크스테이션과 오늘 타임라인을 초기화하시겠습니까?')) return;
              allBusinesses.forEach(b => resetFnsRef.current[b.id]?.());
              setUploadResults([]);
              resetWorkTimeline();
            }}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-800 hover:bg-rose-900/60 active:bg-rose-900 active:scale-95 transition-all duration-150"
            title="초기화 — 모든 사업자의 워크스테이션과 오늘 타임라인 체크를 비웁니다"
          >
            <TrashIcon className="w-3.5 h-3.5 text-zinc-300" />
            <span className="text-[10px] font-black text-zinc-300">초기화</span>
          </button>
        </div>

        <div className="w-px h-5 bg-zinc-800 flex-shrink-0" />

        {/* 사업자 네비 칩 — 많아지면 줄바꿈 대신 가로 스크롤 */}
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto custom-scrollbar">
          {allBusinesses.map((b, i) => (
            <div
              key={b.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', b.id);
                setDragBizId(b.id);
              }}
              onDragOver={(e) => {
                if (!dragBizId) return; // 파일 등 바깥 드래그는 무시
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const r = e.currentTarget.getBoundingClientRect();
                const side = e.clientX < r.left + r.width / 2 ? 'before' : 'after';
                if (dropTarget?.id !== b.id || dropTarget.side !== side) setDropTarget({ id: b.id, side });
              }}
              onDrop={(e) => { if (!dragBizId) return; e.preventDefault(); handleBizDrop(); setDragBizId(null); setDropTarget(null); }}
              onDragEnd={() => { setDragBizId(null); setDropTarget(null); }}
              title="끌어서 순서 바꾸기"
              className={`flex items-center gap-1 flex-shrink-0 rounded-full cursor-grab active:cursor-grabbing transition-opacity ${dragBizId === b.id ? 'opacity-40' : ''}`}
              style={dragBizId && dropTarget?.id === b.id && dragBizId !== b.id
                ? { boxShadow: dropTarget.side === 'before' ? '-3px 0 0 0 #a1a1aa' : '3px 0 0 0 #a1a1aa' }
                : undefined}
            >
              <button
                onClick={() => scrollToPanel(i)}
                className={`px-3 py-1 rounded-full text-[11px] font-black whitespace-nowrap transition-all duration-200 ${
                  activePanelIndex === i
                    ? 'text-white'
                    : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
                }`}
                style={activePanelIndex === i ? { backgroundColor: b.buttonColor } : undefined}
              >
                {b.displayName}
              </button>
              {!['안군농원', '조에'].includes(b.id) && (
                <button
                  onClick={() => handleDeleteBusiness(b.id)}
                  className="w-5 h-5 flex items-center justify-center bg-zinc-800 hover:bg-red-500 rounded-full text-zinc-400 hover:text-white transition-colors text-[10px] font-black"
                  title="사업자 삭제"
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <button
            onClick={() => setShowAddModal(true)}
            className="flex-shrink-0 text-zinc-600 hover:text-zinc-400 transition-colors ml-0.5"
            title="사업자 추가"
          >
            <PlusCircleIcon className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-w-[12px]" />

        {/* 자주 쓰는 도구는 바깥에, 가끔 쓰는 건 "더보기"로. 글자만으로 헷갈리지 않게 전부 컬러 아이콘 + 짧은 라벨.
            순서: | 긴급공지 가구매 | 주문서 송장 입금 | 검색 CS | 더보기 — 주문서·송장은 제일 많이 쓰므로 색을 채워 눈에 띄게.
            onMouseDown 차단: 버튼 누름이 document 핸들러(전체 닫기)까지 가면 토글로 닫히지 않는다. */}
        <div className="flex items-center gap-1 flex-shrink-0" onMouseDown={(e) => e.stopPropagation()}>
          {/* 긴급공지: 내용이 있으면 발주서 생성 때마다 팝업으로 리마인드되므로 상태가 한눈에 보여야 한다 */}
          <button
            onClick={() => togglePanel('notice')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 ${
              showUrgentNotice
                ? 'bg-zinc-700 text-white border-zinc-600'
                : globalUrgentNotice.trim()
                ? 'text-amber-400 border-amber-500/50 hover:border-amber-400 hover:bg-amber-900/30'
                : 'text-zinc-500 hover:text-white border-zinc-700/50 hover:border-zinc-600 hover:bg-zinc-800'
            }`}
          >
            <MegaphoneIcon className="w-3.5 h-3.5 text-amber-400" />
            <span>긴급공지</span>
            {globalUrgentNotice.trim() && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />}
          </button>

          <button
            onClick={() => togglePanel('fake')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 ${
              showGlobalFake
                ? 'bg-zinc-700 text-white border-zinc-600'
                : globalFakeOrderInput.trim()
                ? 'text-violet-400 border-violet-500/50 hover:border-violet-400 hover:bg-violet-900/30'
                : 'text-zinc-500 hover:text-white border-zinc-700/50 hover:border-zinc-600 hover:bg-zinc-800'
            }`}
          >
            <UserGroupIcon className="w-3.5 h-3.5 text-violet-400" />
            {unseenMissionMemos.length > 0 && <span className="px-1 rounded bg-amber-400 text-zinc-900 text-[9px] font-black">N</span>}
            <span>가구매{globalFakeOrderInput.trim() ? ` (${globalFakeLineStats.total}${globalFakeLineStats.matched > 0 ? `/${globalFakeLineStats.matched}` : ''})` : ''}</span>
            {globalFakeDuplicates.length > 0 && <span className="px-1 rounded bg-pink-500 text-black text-[9px] font-black">중복 {globalFakeDuplicates.length}</span>}
          </button>

          <button
            onClick={() => togglePanel('manual')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 ${showManualHub ? 'bg-zinc-700 text-white border-zinc-600' : 'text-zinc-500 hover:text-white border-zinc-700/50 hover:border-zinc-600 hover:bg-zinc-800'}`}
            title="전체 사업자 수동발주 추가·대기 목록"
          >
            <PlusCircleIcon className="w-3.5 h-3.5 text-rose-400" />
            <span>수동발주</span>
          </button>

          <div className="w-px h-5 bg-zinc-800 mx-0.5" />

          <button
            onClick={() => togglePanel('upload')}
            className={`px-3 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 text-white ${showUpload ? 'bg-sky-500 border-sky-300 ring-2 ring-sky-400/40' : 'bg-sky-600 border-sky-500 hover:bg-sky-500 shadow-sm shadow-sky-900/50'}`}
          >
            <DocumentArrowUpIcon className="w-3.5 h-3.5 text-sky-100" />
            <span>주문서</span>
          </button>

          <button
            onClick={() => togglePanel('invoice')}
            className={`px-3 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 text-white ${showInvoice ? 'bg-orange-500 border-orange-300 ring-2 ring-orange-400/40' : 'bg-orange-600 border-orange-500 hover:bg-orange-500 shadow-sm shadow-orange-900/50'}`}
          >
            <TruckIcon className="w-3.5 h-3.5 text-orange-100" />
            <span>송장</span>
            {mailWatcher.enabled && <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse" title="메일 송장 자동 가져오기 켜짐" />}
          </button>

          <button
            onClick={() => { closeAllPanels(); openBulkDepositModal(); }}
            className="px-2.5 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 text-emerald-400 border-emerald-500/50 hover:bg-emerald-900/30 hover:border-emerald-400"
            title="일괄 입금목록"
          >
            <BanknotesIcon className="w-3.5 h-3.5 text-emerald-400" />
            <span>입금</span>
            {!!missionFeed?.depositItems.length && <span className="px-1 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px]" title="미션허브 입금전 건수">{missionFeed.depositItems.length}</span>}
          </button>

          <div className="w-px h-5 bg-zinc-800 mx-0.5" />

          <button
            onClick={() => togglePanel('orderer')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 ${showOrdererSearch ? 'bg-zinc-700 text-white border-zinc-600' : 'text-zinc-500 hover:text-white border-zinc-700/50 hover:border-zinc-600 hover:bg-zinc-800'}`}
            title="주문자 검색"
          >
            <MagnifyingGlassIcon className="w-3.5 h-3.5 text-cyan-400" />
            <span>검색</span>
          </button>

          <button
            onClick={() => togglePanel('cs')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 ${showCs ? 'bg-zinc-700 text-white border-zinc-600' : 'text-zinc-500 hover:text-white border-zinc-700/50 hover:border-zinc-600 hover:bg-zinc-800'}`}
            title="통합 CS 현황"
          >
            <PhoneIcon className="w-3.5 h-3.5 text-rose-400" />
            <span>CS</span>
          </button>

          <div className="w-px h-5 bg-zinc-800 mx-0.5" />

          {/* 더보기 — 가끔 쓰는 메뉴는 여기에 모아둠 */}
          <div className="relative" onMouseDown={(e) => e.stopPropagation()}>
            <button
              onClick={() => { const next = !showMoreMenu; closeAllPanels(); setShowMoreMenu(next); }}
              className={`px-2.5 py-1 rounded-full text-[11px] font-black transition-all duration-200 border active:scale-95 whitespace-nowrap flex items-center gap-1 ${showMoreMenu ? 'bg-zinc-700 text-white border-zinc-600' : 'text-zinc-500 hover:text-white border-zinc-700/50 hover:border-zinc-600 hover:bg-zinc-800'}`}
              title="수량 집계 · 쿠팡 주문 · 일괄 업무일지 · 업체 라이브러리"
            >
              <EllipsisHorizontalIcon className="w-4 h-4 text-zinc-300" />
              <span>더보기</span>
            </button>
            {showMoreMenu && (
              <div className="absolute right-0 top-full mt-2 z-50 w-[190px] bg-zinc-900 border border-zinc-700/50 rounded-2xl shadow-2xl p-1.5">
                <p className="px-2.5 pt-1 pb-1 text-[8px] font-black uppercase tracking-widest text-zinc-600">조회</p>
                <button onClick={() => togglePanel('regCounter')} className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-black text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors">
                  <CalculatorIcon className="w-3.5 h-3.5 text-indigo-400" />
                  <span>수량 집계</span>
                </button>

                <p className="px-2.5 pt-2 pb-1 text-[8px] font-black uppercase tracking-widest text-zinc-600">작업</p>
                <button onClick={() => togglePanel('coupang')} className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-black text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors">
                  <ArrowDownTrayIcon className="w-3.5 h-3.5 text-red-400" />
                  <span>쿠팡 주문</span>
                </button>
                <button onClick={() => { closeAllPanels(); handleBulkWorkLog(); }} className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-black text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors">
                  <ClipboardDocumentListIcon className="w-3.5 h-3.5 text-fuchsia-400" />
                  <span>일괄 업무일지</span>
                </button>

                <p className="px-2.5 pt-2 pb-1 text-[8px] font-black uppercase tracking-widest text-zinc-600">설정</p>
                <button onClick={() => togglePanel('library')} className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-black text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors">
                  <BuildingStorefrontIcon className="w-3.5 h-3.5 text-teal-400" />
                  <span>업체 라이브러리</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ── 드롭다운 패널 모음 ──
            버튼 위치와 상관없이 전부 헤더 오른쪽 아래 같은 자리에서 열린다 (한 번에 하나만).
            어느 창이 열렸는지 헷갈리지 않게 바탕·테두리를 그 메뉴 아이콘 색으로 옅게 깐다(menu-panel: index.css에서 글씨 키우고 진하게). */}
        <div className="contents" onMouseDown={(e) => e.stopPropagation()}>
        {/* 주문서 업로드 */}
        {showUpload && (
          <div className="absolute right-4 top-full mt-2 z-50 w-[380px] menu-panel bg-sky-950 border-2 border-sky-800 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto">
            <SharedMasterUpload
              businesses={businessIdNamePairs}
              uploadFns={uploadFnsRef.current}
              onClose={() => setShowUpload(false)}
              results={uploadResults}
              onResultsChange={setUploadResults}
              warningBusinessIds={new Set(Object.keys(businessWarnings).filter(id => businessWarnings[id]))}
              warningCompanyIds={new Set(Object.entries(businessWarningCompanies).flatMap(([bizId, companies]) => (companies as string[]).map(c => `${bizId}_${c}`)))}
              urgentNotice={globalUrgentNotice}
              companyMemos={companyMemos}
              onCompanyMemoChange={updateCompanyMemo}
              onCompanyMemoDelete={removeCompanyMemo}
              incomingFiles={incomingWingFiles}
              onIncomingTaken={taken => setIncomingWingFiles(prev => prev.filter(x => !taken.includes(x)))}
            />
          </div>
        )}

        {/* 통합 송장 변환 */}
        <div className={`absolute right-4 top-full mt-2 z-50 w-[420px] menu-panel bg-orange-950 border-2 border-orange-800 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto ${showInvoice ? '' : 'hidden'}`}>
          <ConsolidatedInvoicePanel
            businesses={businessIdNamePairs}
            uploadFns={uploadFnsRef.current}
            onClose={() => setShowInvoice(false)}
            results={invoiceResults}
            onResultsChange={setInvoiceResults}
            onReset={handleResetInvoicePanel}
            mailWatcher={mailWatcher}
            coupangUploaded={coupangUploaded}
            onCoupangUploaded={markCoupangUploaded}
            autoCoupangProgress={autoCoupangProgress}
            onAutoCoupangProgressClear={k => setAutoCoupangProgress(prev => { const n = { ...prev }; delete n[k]; return n; })}
            adminInvoiceFetcher={adminInvoiceFetcher}
            couriers={courierItemsForPanel}
            hasFakeOrders={globalFakeOrderInput.trim().length > 0 || lotteBatches.length > 0}
            onCourierFilesAdd={handleCourierFilesAddForPanel}
            onCourierFileRemove={handleCourierFileRemoveForPanel}
            onCourierResultDownload={handleGlobalCourierResultDownload}
            onCourierDirectCoupangUpload={handleCourierDirectCoupangUpload}
            onDirectCoupangUpload={async (businessId, onStep) => {
              const file = uploadFnsRef.current[businessId]?.getInvoiceWorkbookFile?.();
              if (!file) throw new Error('송장 데이터가 없습니다. 먼저 송장 파일을 업로드해주세요.');
              if (!directCoupangUploadRef.current) throw new Error('쿠팡 업로더가 초기화되지 않았습니다. 페이지를 새로고침 후 다시 시도해주세요.');
              return directCoupangUploadRef.current(businessId, file, onStep);
            }}
            onDirectCoupangUploadCompany={uploadCompanyInvoiceToCoupang}
          />
        </div>

        {/* 전체 가구매 명단 */}
        {showGlobalFake && (
          <div className="absolute right-4 top-full mt-2 z-50 w-[380px] menu-panel bg-violet-950 border-2 border-violet-800 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto">
            <div className="p-4">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-zinc-200 font-black text-[11px] uppercase tracking-widest">가구매 명단</h3>
                <div className="flex items-center gap-2">
                  <button onClick={handleImportMissionFake} disabled={missionFakeImporting} className="px-2 py-0.5 rounded-md bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-[10px] text-white font-black transition-colors">{missionFakeImporting ? '가져오는 중…' : '가져오기'}</button>
                  {globalFakeOrderInput.trim() && !isEditingGlobalFake && (
                    <button onClick={() => setIsEditingGlobalFake(true)} className="text-[10px] text-zinc-500 hover:text-white font-black transition-colors">편집</button>
                  )}
                  {globalFakeOrderInput.trim() && (
                    <button onClick={() => { setGlobalFakeOrderInput(''); setImportedFakeItems([]); setMatchedFakeNums({}); }} className="text-[10px] text-zinc-500 hover:text-rose-400 font-black transition-colors">초기화</button>
                  )}
                </div>
              </div>
              <p className="text-zinc-600 text-[10px] mb-1 font-mono">형식: 사업자_이름_주문번호 (이름 생략 시 사업자_주문번호)</p>
              <p className={`text-[10px] mb-2 font-bold ${missionFeedStale ? 'text-amber-400' : 'text-emerald-500'}`}>{missionFeedStatus}</p>
              {missionFakeChanged && <p className="text-[10px] mb-2 font-bold text-sky-400">미션허브 명단이 바뀜 — 반영하려면 가져오기</p>}
              {missionMemos.length > 0 && (
                <div className="mb-2 space-y-1.5">
                  {missionMemos.map(m => {
                    return (
                      <div key={m.bizId} className={`rounded-lg border px-2.5 py-1.5 ${m.confirmedAt ? 'border-zinc-700 bg-zinc-900/40 opacity-60' : 'border-amber-500/30 bg-amber-950/30'}`}>
                        <div className="flex items-center gap-1.5 mb-0.5">
                          <span className={`text-[10px] font-black ${m.confirmedAt ? 'text-zinc-400' : 'text-amber-300'}`}>{m.bizName} 메모</span>
                          {m.confirmedAt
                            ? <span className="text-[9px] font-bold text-emerald-400">✓ 확인완료</span>
                            : <span className="px-1 rounded bg-amber-400 text-zinc-900 text-[8px] font-black">N</span>}
                          <div className="ml-auto flex gap-1">
                            {!m.confirmedAt && (
                              <button onClick={() => sendMissionMemoAction(m.bizId, m.bizName, m.memo, 'confirm')} className="px-1.5 py-0.5 rounded border border-amber-500/50 text-[9px] font-bold text-amber-300 hover:bg-amber-900/40">확인완료</button>
                            )}
                            <button onClick={() => sendMissionMemoAction(m.bizId, m.bizName, m.memo, 'delete')} className="px-1.5 py-0.5 rounded border border-red-500/40 text-[9px] font-bold text-red-300 hover:bg-red-900/40">삭제</button>
                          </div>
                        </div>
                        <p className={`text-[11px] whitespace-pre-wrap break-words ${m.confirmedAt ? 'text-zinc-500' : 'text-zinc-200'}`}>{m.memo}</p>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 편집 모드 또는 비어있을 때: textarea */}
              {(isEditingGlobalFake || !globalFakeOrderInput.trim()) ? (
                <textarea
                  autoFocus={isEditingGlobalFake}
                  value={globalFakeOrderInput}
                  onChange={(e) => setGlobalFakeOrderInput(e.target.value)}
                  onBlur={() => setIsEditingGlobalFake(false)}
                  placeholder={'안군농원_홍길동_11100198137997\n조에_김철수_11100198138001'}
                  className="w-full h-[200px] bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-[10px] font-mono text-zinc-300 focus:outline-none focus:border-violet-500/50 resize-none custom-scrollbar"
                />
              ) : (
                /* 보기 모드: 줄별 컬러 표시 */
                <div
                  onClick={() => setIsEditingGlobalFake(true)}
                  className="cursor-text w-full h-[200px] bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 overflow-y-auto custom-scrollbar"
                >
                  {globalFakeOrderInput.split('\n').map((line, i) => {
                    const parsed = parseGlobalFakeLine(line, allBusinesses);
                    const isMatched = !parsed?.orderNum ? false
                      : isSpecialMatchOrderNum(parsed.orderNum)
                        ? (parsed.realShipOrderNum ? isOrderMatchedForBusiness(parsed.businessId, parsed.realShipOrderNum) : true)
                        : isOrderMatchedForBusiness(parsed.businessId, parsed.orderNum);
                    const isValid = !!parsed?.businessId;
                    const isEmpty = !line.trim();
                    return (
                      <div
                        key={i}
                        className={`text-[10px] font-mono leading-[1.6] ${
                          isEmpty ? '' :
                          isMatched ? 'text-emerald-400' :
                          isValid ? 'text-zinc-400' :
                          'text-rose-400'
                        }`}
                      >
                        {line || ' '}
                      </div>
                    );
                  })}
                </div>
              )}

              {globalFakeOrderInput.trim() && (() => {
                const unmatchedLines = globalFakeUnmatchedLines;
                const total = globalFakeLineStats.total;
                const matchedCount = globalFakeLineStats.matched;
                const unmatchedCount = unmatchedLines.length;
                return (
                  <div className="mt-2 space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] text-zinc-500 font-black">
                        총 {total}명
                      </span>
                      {matchedCount > 0 && (
                        <span className="text-[10px] text-emerald-400 font-black">매칭 {matchedCount}</span>
                      )}
                      {unmatchedCount > 0 && (
                        <span className="text-[10px] text-rose-400 font-black">미매칭 {unmatchedCount}</span>
                      )}
                      {globalFakeDuplicates.length > 0 && (
                        <span className="text-[10px] text-pink-400 font-black">중복번호 {globalFakeDuplicates.length}</span>
                      )}
                    </div>
                    {globalFakeDuplicates.length > 0 && (
                      <div className="bg-pink-950/30 border border-pink-500/30 rounded-xl px-3 py-2 space-y-0.5">
                        <p className="text-[9px] text-pink-400 font-black mb-1">중복번호: 같은 주문번호를 다른 이름이 적었어요. 누가 맞는지 몰라 매칭 안 함 — 명단을 고쳐주세요.</p>
                        {globalFakeDuplicates.map(d => (
                          <div key={`${d.businessName}|${d.orderNum}`} className="text-[10px] font-mono text-pink-300">
                            {d.businessName} · <span className="font-black">{d.names.join(', ')}</span> · {d.orderNum}
                          </div>
                        ))}
                      </div>
                    )}
                    {allBusinesses
                      .filter(b => perBusinessFakeStats[b.id])
                      .map(b => {
                        const s = perBusinessFakeStats[b.id];
                        const missing = s.total - s.matched;
                        return (
                          <div key={b.id} className="flex items-center gap-1.5 flex-wrap pl-1 border-l-2 border-zinc-800">
                            <span className="text-[9px] text-zinc-500 font-black">{b.displayName}</span>
                            <span className="text-[9px] text-zinc-700 font-black">{s.total}명</span>
                            {s.matched > 0 && (
                              <span className="bg-emerald-500 text-white text-[8px] px-1.5 py-0.5 rounded-full font-black">매칭 {s.matched}</span>
                            )}
                            {missing > 0 && (
                              <span className="bg-rose-500 text-white text-[8px] px-1.5 py-0.5 rounded-full font-black">미매칭 {missing}</span>
                            )}
                          </div>
                        );
                      })
                    }
                    {unmatchedLines.length > 0 && (
                      <div className="mt-1 bg-rose-950/30 border border-rose-500/20 rounded-xl px-3 py-2 space-y-0.5">
                        {(() => {
                          const pairs = unmatchedLines
                            .map(line => ({ line, cands: globalFakeCandidates[line] || [] }))
                            .filter(x => x.cands.length === 1)
                            .map(x => ({ line: x.line, num: x.cands[0].orderNum }));
                          return (
                            <div className="flex items-center mb-1">
                              <p className="text-[9px] text-rose-400 font-black uppercase tracking-widest">미매칭 명단</p>
                              {pairs.length > 0 && (
                                <button
                                  onClick={() => fixAllGlobalFakeOrderNums(pairs)}
                                  disabled={bulkFixing}
                                  title="후보가 하나뿐인 줄을 전부 그 후보로 고침"
                                  className="ml-auto shrink-0 text-[9px] font-black px-1.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white"
                                >{bulkFixing ? '고치는 중…' : `추천 ${pairs.length}건 모두 수정`}</button>
                              )}
                            </div>
                          );
                        })()}
                        {unmatchedLines.map((line, i) => {
                          const cands = globalFakeCandidates[line] || [];
                          if (cands.length === 0) return <div key={i} className="text-[10px] font-mono text-rose-300">{line}</div>;
                          // 후보 번호가 줄의 주문번호 바로 밑에 오게: 앞부분(사업자_이름_)과 번호를 두 칸으로 나눔
                          const p = parseGlobalFakeLine(line, allBusinesses);
                          const num = p ? (p.realShipOrderNum || p.orderNum) : '';
                          const t = line.trim();
                          const cut = num ? t.lastIndexOf(num) : -1;
                          const head = cut >= 0 ? t.slice(0, cut) : t;
                          const tail = cut >= 0 ? t.slice(cut) : '';
                          return (
                          <div key={i} className="grid grid-cols-[auto_1fr] items-center">
                            <div className="text-[10px] font-mono text-rose-300">{head}</div>
                            <div className="text-[10px] font-mono text-rose-300">{tail}</div>
                            {cands.map(c => (
                              <React.Fragment key={c.orderNum}>
                              <span className="text-[10px] text-zinc-500 text-right pr-1.5 py-0.5">후보</span>
                              <div className="flex items-center gap-1.5 py-0.5 min-w-0">
                                <span className="text-[10px] font-mono text-emerald-300">{c.orderNum}</span>
                                <span className="text-[10px] text-zinc-400 truncate">{c.buyer === c.recipient || !c.recipient ? c.buyer : `구매자 ${c.buyer} · 수취인 ${c.recipient}`}</span>
                                <button
                                  onClick={() => fixGlobalFakeOrderNum(line, c.orderNum)}
                                  className="ml-auto shrink-0 text-[9px] font-black px-1.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                                >이걸로 수정</button>
                              </div>
                              </React.Fragment>
                            ))}
                          </div>
                          );
                        })}
                      </div>
                    )}
                    {orderFixReqs.length > 0 && (
                      <div className="mt-1 px-1 space-y-0.5">
                        {orderFixReqs.map(r => {
                          const st = orderFixStates[r.reqId];
                          const msg = !st || st.status === 'pending'
                            ? (missionFeedStale ? '대기 중 — 미션허브를 열면 고쳐져요' : '미션허브 고치는 중…')
                            : st.status === 'done' ? '미션허브 고침' : `미션허브 못 고침: ${st.error || ''}`;
                          return (
                            <div key={r.reqId} className={`text-[10px] ${st?.status === 'error' ? 'text-rose-400' : st?.status === 'done' ? 'text-emerald-400' : 'text-sky-400'}`}>
                              {r.label} · {msg}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 오늘 사용한 택배대행 */}
              {courierTemplates.length > 0 && (
                <div className={`mt-4 p-3 rounded-xl border ${fakeCourierSettings.activeTemplateId ? 'bg-cyan-950/30 border-cyan-500/40' : 'bg-zinc-900/50 border-zinc-800'}`}>
                  <label className="text-[9px] text-cyan-400 font-black uppercase tracking-widest mb-1 block">오늘 사용한 택배대행</label>
                  <select
                    value={fakeCourierSettings.activeTemplateId || ''}
                    onChange={(e) => saveFakeCourierSettings({ ...fakeCourierSettings, activeTemplateId: e.target.value || undefined })}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-cyan-500/50"
                  >
                    <option value="">기본값 (가구매 택배 설정)</option>
                    {courierTemplates.map((t: CourierTemplate) => (
                      <option key={t.id} value={t.id}>{t.name}{t.label ? ` (${t.label})` : ''} — {t.unitPrice.toLocaleString()}원/건</option>
                    ))}
                  </select>
                  <p className="text-[9px] text-zinc-500 mt-1.5">
                    입금목록 택배대행 줄: <span className="text-cyan-300 font-bold">{resolvedFakeCourier.name}</span>
                    {' · '}<span className="text-emerald-400 font-bold">{resolvedFakeCourier.unitPrice.toLocaleString()}원/건</span>
                    {' · '}{resolvedFakeCourier.bankName} {resolvedFakeCourier.accountNumber}
                  </p>
                </div>
              )}

              {/* 미발송 명단 */}
              <div className="mt-4 border-t border-zinc-800 pt-4">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-amber-400 font-black text-[11px] uppercase tracking-widest">미발송 명단</h3>
                  <div className="flex items-center gap-2">
                    {globalUnsentOrderInput.trim() && !isEditingGlobalUnsent && (
                      <button onClick={() => setIsEditingGlobalUnsent(true)} className="text-[10px] text-zinc-500 hover:text-white font-black transition-colors">편집</button>
                    )}
                    {globalUnsentOrderInput.trim() && (
                      <button onClick={() => setGlobalUnsentOrderInput('')} className="text-[10px] text-zinc-500 hover:text-rose-400 font-black transition-colors">초기화</button>
                    )}
                  </div>
                </div>
                <p className="text-zinc-600 text-[10px] mb-2 font-mono">형식: 사업자_이름_주문번호 (이름 생략 시 사업자_주문번호)</p>

                {(isEditingGlobalUnsent || !globalUnsentOrderInput.trim()) ? (
                  <textarea
                    autoFocus={isEditingGlobalUnsent}
                    value={globalUnsentOrderInput}
                    onChange={(e) => setGlobalUnsentOrderInput(e.target.value)}
                    onBlur={() => setIsEditingGlobalUnsent(false)}
                    placeholder={'안군농원_홍길동_11100198137997\n조에_김철수_11100198138001'}
                    className="w-full h-[80px] bg-zinc-950 border border-amber-900/30 rounded-xl px-3 py-2 text-[10px] font-mono text-zinc-300 focus:outline-none focus:border-amber-500/50 resize-none custom-scrollbar"
                  />
                ) : (
                  <div
                    onClick={() => setIsEditingGlobalUnsent(true)}
                    className="cursor-text w-full h-[80px] bg-zinc-950 border border-amber-900/30 rounded-xl px-3 py-2 overflow-y-auto custom-scrollbar"
                  >
                    {globalUnsentOrderInput.split('\n').map((line, i) => {
                      const parsed = parseGlobalFakeLine(line, allBusinesses);
                      const isValid = !!parsed?.businessId;
                      const isEmpty = !line.trim();
                      return (
                        <div
                          key={i}
                          className={`text-[10px] font-mono leading-[1.6] ${
                            isEmpty ? '' : isValid ? 'text-amber-400/80' : 'text-zinc-600'
                          }`}
                        >
                          {line || ' '}
                        </div>
                      );
                    })}
                  </div>
                )}

                {globalUnsentOrderInput.trim() && (
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[10px] text-zinc-500 font-black">
                      총 {globalUnsentOrderInput.trim().split('\n').filter(Boolean).length}명
                    </span>
                  </div>
                )}
              </div>

              {/* 공통 택배 예약 / 송장 입력 */}
              {courierTemplates.length > 0 && globalFakeOrderInput.trim() && (
                <div className="mt-4 border-t border-zinc-800 pt-4">
                  <h3 className="text-violet-400 font-black text-[11px] uppercase tracking-widest mb-3">택배</h3>
                  <div className="space-y-2">
                    {courierTemplates.map((tmpl: CourierTemplate) => {
                      const files = globalCourierFiles[tmpl.id] || [];
                      const result = globalCourierResults[tmpl.id];
                      const matched = globalCourierMatchedRows[tmpl.id];
                      const fullName = tmpl.label ? `${tmpl.name} (${tmpl.label})` : tmpl.name;
                      const isOffice = fullName.includes('사무실');
                      const isAgent = fullName.includes('대행');
                      const cs = isOffice
                        ? { border: 'border-pink-500/30', bg: 'bg-amber-950/30', text: 'text-pink-400', hoverBg: 'hover:bg-amber-900/40', hoverBorder: 'hover:border-pink-500/50', activeBg: 'bg-amber-950/30 border-pink-500/30 text-pink-400', inactiveBorder: 'hover:border-pink-500/40 hover:text-pink-400' }
                        : isAgent
                        ? { border: 'border-cyan-500/30', bg: 'bg-cyan-950/30', text: 'text-cyan-400', hoverBg: 'hover:bg-cyan-900/40', hoverBorder: 'hover:border-cyan-500/50', activeBg: 'bg-cyan-950/30 border-cyan-500/30 text-cyan-400', inactiveBorder: 'hover:border-cyan-500/40 hover:text-cyan-400' }
                        : { border: 'border-indigo-500/30', bg: 'bg-indigo-950/30', text: 'text-indigo-400', hoverBg: 'hover:bg-indigo-900/40', hoverBorder: 'hover:border-indigo-500/50', activeBg: 'bg-indigo-950/30 border-indigo-500/30 text-indigo-400', inactiveBorder: 'hover:border-indigo-500/40 hover:text-indigo-400' };
                      const totalFake = courierFakeLineCount(globalFakeOrderInput);
                      return (
                        <div key={tmpl.id} className={`space-y-1.5 p-2 rounded-xl border ${cs.border} bg-zinc-950/40`}>
                          <button
                            onClick={() => handleGlobalCourierDownload(tmpl)}
                            className={`w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-[9px] font-black border transition-all shadow-md ${cs.bg} ${cs.border} ${cs.text} ${cs.hoverBg} ${cs.hoverBorder}`}
                          >
                            <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                            <span className="flex items-center gap-1">
                              {isOffice ? <HomeIcon className="w-3 h-3" /> : isAgent ? <TruckIcon className="w-3 h-3" /> : null}
                              {fullName} ({totalFake}건)
                            </span>
                          </button>
                          {/* 사업자별 분할 다운로드 */}
                          {allBusinesses.length > 1 && (
                            <div className="flex gap-1">
                              {allBusinesses.map(b => {
                                const count = courierFakeLineCount(perBusinessFakeInput[b.id]);
                                if (count === 0) return null;
                                return (
                                  <button
                                    key={b.id}
                                    onClick={() => handleGlobalCourierDownloadForBusiness(tmpl, b.id)}
                                    className={`flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[8px] font-black border transition-all bg-zinc-900/60 ${cs.border} ${cs.text} hover:opacity-80`}
                                  >
                                    <ArrowDownTrayIcon className="w-2.5 h-2.5 shrink-0" />
                                    {b.displayName} ({count}건)
                                  </button>
                                );
                              })}
                            </div>
                          )}
                          {/* 롯데 예약: 그 사업자 프로필의 윙 확장이 ALPS에 올리고 운송장번호까지 받아 와 아래 매칭에 넣는다 */}
                          {tmpl.id === lotteTemplate?.id && (
                            <div className="flex flex-col gap-1">
                              <button
                                onClick={handleLotteReserveAll}
                                disabled={lotteAllBusy || Object.values(lotteStatus).some(s => (s as { state: string }).state === 'running')}
                                title="가구매가 있는 사업자를 한 곳씩 차례로 롯데 예약해요 (이미 예약한 주문은 빼고, 한 곳이 멈추면 거기서 섬)"
                                className={`flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-[9px] font-black border transition-all ${lotteAllBusy ? 'bg-zinc-900 border-zinc-700 text-zinc-500 cursor-wait' : 'bg-orange-700 border-orange-500 text-white hover:bg-orange-600'}`}
                              >
                                <TruckIcon className="w-3 h-3 shrink-0" />
                                {lotteAllBusy ? '전체 롯데 예약 중… (차례로)' : '전체 롯데 예약'}
                              </button>
                              {allBusinesses.map(b => {
                                const count = courierFakeLineCount(perBusinessFakeInput[b.id]);
                                const st = lotteStatus[b.id];
                                if (count === 0 && !st && !lotteAutoStatus[b.id]) return null;
                                return (
                                  <div key={b.id} className="flex flex-col gap-0.5">
                                    {count > 0 && (
                                      <button
                                        onClick={() => handleLotteReserveFake(b.id)}
                                        disabled={st?.state === 'running'}
                                        title="그 사업자 크롬 프로필의 윙 확장이 롯데택배에 예약하고 운송장번호를 받아 와요 (이미 예약한 주문은 빼고)"
                                        className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[8px] font-black border transition-all ${st?.state === 'running' ? 'bg-zinc-900 border-zinc-700 text-zinc-500 cursor-wait' : 'bg-orange-600 border-orange-500 text-white hover:bg-orange-500'}`}
                                      >
                                        <TruckIcon className="w-2.5 h-2.5 shrink-0" />
                                        {b.displayName} 롯데 예약 ({count}건)
                                      </button>
                                    )}
                                    {st && (
                                      <span className={`text-[8px] font-bold break-all ${st.state === 'error' ? 'text-rose-400' : st.state === 'done' ? 'text-emerald-400' : 'text-zinc-400'}`}>
                                        {b.displayName}: {st.message}
                                      </span>
                                    )}
                                    {lotteAutoStatus[b.id] && (
                                      <span className={`text-[8px] font-bold break-all ${lotteAutoStatus[b.id].state === 'error' ? 'text-rose-400' : lotteAutoStatus[b.id].state === 'done' ? 'text-emerald-400' : 'text-sky-300'}`}>
                                        {b.displayName}: {lotteAutoStatus[b.id].message}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          {/* 업로드된 파일 목록 */}
                          {files.length > 0 && (
                            <div className="flex flex-col gap-1">
                              {files.map((f, idx) => (
                                <div key={idx} className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border ${cs.border} bg-zinc-900/60`}>
                                  <span className={`text-[9px] font-black truncate flex-1 ${cs.text}`}>{f.name}</span>
                                  <button
                                    onClick={() => handleGlobalCourierFileRemove(tmpl, idx)}
                                    className="shrink-0 text-zinc-600 hover:text-rose-400 transition-colors text-[10px] leading-none px-0.5"
                                  >✕</button>
                                </div>
                              ))}
                            </div>
                          )}
                          {/* 파일 추가 버튼 */}
                          <label className={`flex items-center justify-center gap-1.5 cursor-pointer px-3 py-2 rounded-xl text-[9px] font-black border transition-all shadow-md ${files.length > 0 ? `bg-zinc-900/50 border-zinc-700 text-zinc-500 ${cs.inactiveBorder}` : `bg-zinc-900/50 border-zinc-700 text-zinc-500 ${cs.inactiveBorder}`}`}>
                            <ArrowUpTrayIcon className="w-3.5 h-3.5 shrink-0" />
                            <span>{files.length > 0 ? '파일 추가' : <span className="flex items-center gap-1">{isOffice ? <HomeIcon className="w-3 h-3" /> : isAgent ? <TruckIcon className="w-3 h-3" /> : null}{fullName} 운송장 업로드</span>}</span>
                            <input
                              type="file"
                              className="sr-only"
                              accept=".xlsx,.xls"
                              multiple
                              onChange={(e) => {
                                const fs = Array.from(e.target.files || []);
                                if (fs.length > 0) handleGlobalCourierFilesAdd(tmpl, fs);
                                e.currentTarget.value = '';
                              }}
                            />
                          </label>
                          {result && (
                            <div className="bg-zinc-950/80 p-2 rounded-xl border border-zinc-800 space-y-1.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="bg-emerald-500 text-white text-[8px] px-1.5 py-0.5 rounded-full font-black">매칭 {result.matched}건</span>
                                <span className="text-zinc-500 text-[8px] font-black">/ 가구매 {result.total}건</span>
                                {result.notFound.length > 0 && <span className="bg-rose-500 text-white text-[8px] px-1.5 py-0.5 rounded-full font-black">미매칭 {result.notFound.length}건</span>}
                              </div>
                              {result.notFound.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {result.notFound.map((num: string) => (
                                    <span key={num} className="bg-rose-950/40 text-rose-400 border border-rose-500/20 px-1 py-0.5 rounded text-[8px] font-mono">{num}</span>
                                  ))}
                                </div>
                              )}
                              {matched && (
                                <button onClick={() => handleGlobalCourierResultDownload(tmpl.id)} className="w-full flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-[9px] font-black transition-colors shadow-lg">
                                  <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                                  운송장완료 다운로드 ({result.matched}건)
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 통합 CS 현황 (전체 사업자, 접수중인 건만) */}
        <div className={`absolute right-4 top-full mt-2 z-50 w-[420px] menu-panel bg-rose-950 border-2 border-rose-800 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto ${showCs ? '' : 'hidden'}`}>
          {showCs && (
            <ConsolidatedCsPanel
              businesses={businessIdNamePairs}
              onClose={() => setShowCs(false)}
              onCreatePurchaseOrder={async (businessId, company, mo) => (await uploadFnsRef.current[businessId]?.addReshipOrder?.(company, mo)) ?? false}
              onRemovePurchaseOrder={(businessId, company, csRecordId) => uploadFnsRef.current[businessId]?.removeReshipOrder?.(company, csRecordId) ?? false}
            />
          )}
        </div>

        {/* 통합 수동발주 (전체 사업자) */}
        <div className={`absolute right-4 top-full mt-2 z-50 w-[440px] menu-panel bg-zinc-950 border-2 border-zinc-700 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto ${showManualHub ? '' : 'hidden'}`}>
          {showManualHub && (
            <ManualOrderHubPanel businesses={businessIdNamePairs} active={showManualHub} onClose={() => setShowManualHub(false)} />
          )}
        </div>

        {/* 주문자 검색 (전체 사업자 발주내역에서 이름으로 조회) */}
        <div className={`absolute right-4 top-full mt-2 z-50 w-[420px] menu-panel bg-cyan-950 border-2 border-cyan-800 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto ${showOrdererSearch ? '' : 'hidden'}`}>
          <OrdererSearchPanel
            businesses={businessIdNamePairs}
            active={showOrdererSearch}
            onClose={() => setShowOrdererSearch(false)}
          />
        </div>

        {/* 등록상품명 수량 집계 */}
        <RegisteredProductCounter
          active={showRegCounter}
          onClose={() => setShowRegCounter(false)}
        />

        {/* 쿠팡 주문 */}
        <div className={`absolute right-4 top-full mt-2 z-50 w-[480px] menu-panel bg-red-950 border-2 border-red-800 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto ${showCoupang ? '' : 'hidden'}`}>
          <CoupangDownloader
            businesses={businessIdNamePairs}
            onRegisterDirectUpload={(fn) => { directCoupangUploadRef.current = fn; }}
          />
        </div>

        {/* 긴급공지 */}
        {showUrgentNotice && (
          <div className="absolute right-4 top-full mt-2 z-50 w-[380px] menu-panel bg-amber-950 border-2 border-amber-800 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto">
            <div className="p-4">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-zinc-200 font-black text-[11px] uppercase tracking-widest">긴급공지</h3>
                {globalUrgentNotice.trim() && (
                  <button onClick={() => setGlobalUrgentNotice('')} className="text-[10px] text-zinc-500 hover:text-rose-400 font-black transition-colors">초기화</button>
                )}
              </div>
              <p className="text-zinc-600 text-[10px] mb-2 font-mono">내용을 적어두면, 마스터/N차 주문서를 업로드해 발주서를 생성할 때마다 팝업으로 안내됩니다 (예: 주소 변경 건).</p>
              <textarea
                value={globalUrgentNotice}
                onChange={(e) => setGlobalUrgentNotice(e.target.value)}
                placeholder={'예: 712805816516609 홍길동 주소가 경북 구미시로 변경됨 — 미리보기에서 수동으로 고칠 것'}
                className="w-full h-[160px] bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-[10px] font-mono text-zinc-300 focus:outline-none focus:border-amber-500/50 resize-none custom-scrollbar"
              />
            </div>
          </div>
        )}

        {/* 공급업체 라이브러리 (전체 사업자 공유) */}
        <div className={`absolute right-4 top-full mt-2 z-50 w-[480px] menu-panel bg-teal-950 border-2 border-teal-800 rounded-2xl shadow-2xl max-h-[calc(100vh-70px)] overflow-y-auto ${showSupplierLibrary ? '' : 'hidden'}`}>
          <PricingEditor
            config={sharedSuppliers.config}
            onConfigChange={sharedSuppliers.saveConfig}
            isLibraryMode
          />
        </div>
        </div>
      </div>

      {/* 가로 스크롤 패널 — flex-1로 나머지 높이 채움 */}
      {businessListLoading ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="flex flex-col items-center gap-4">
            <div className="w-8 h-8 border-[3px] border-rose-500 border-t-transparent rounded-full animate-spin" />
            <p className="text-zinc-500 font-bold text-sm">데이터 로딩 중...</p>
          </div>
        </div>
      ) : (
        <div
          ref={scrollContainerRef}
          className="flex flex-1 overflow-x-auto overflow-y-hidden"
          style={{ scrollSnapType: 'x mandatory', overscrollBehaviorX: 'contain' }}
        >
          {allBusinesses.map((b, i) => (
            <BusinessColumn
              key={b.id}
              businessId={b.id}
              displayName={b.displayName}
              portalId={`manual-order-portal-${b.id}`}
              themeColor={dimThemeColor(b.themeColor)}
              bank={b.bank}
              sharedSuppliers={sharedSuppliers.config}
              otherBusinesses={allBusinesses.filter(o => o.id !== b.id).map(o => ({ id: o.id, displayName: o.displayName }))}
              onSendToLibrary={handleSendCompanyToLibrary}
              initiallyMounted={true}
              onRegisterMasterUpload={handleRegisterMasterUpload}
              onRegisterReset={handleRegisterReset}
              onRegisterDownloadActions={handleRegisterDownloadActions}
              onWorkstationReset={() => {
                setUploadResults(prev => prev.filter(r => r.businessId !== b.id));
              }}
              refreshKey={refreshKeys[b.id] ?? 0}
              globalFakeOrderInput={perBusinessFakeInput[b.id] || ''}
              realShipOrderNums={perBusinessRealShipNums[b.id]}
              onGlobalFakeMatch={(matched) => handleGlobalFakeMatch(b.id, matched)}
              globalUnsentOrderInput={perBusinessUnsentInput[b.id] || ''}
              fakeOrderCourierRows={courierRowsByBusiness[b.id] || []}
              lotteCompanyByOrder={lotteCompanyByOrder}
              onEdit={b.isDynamic ? () => setEditingBusiness(b) : undefined}
              onExposeOrderRows={(header, dataRows) => handleExposeOrderRows(b.id, header, dataRows)}
              onLotteReserve={lotteTemplate ? (picks, companyName, onClaimed) => handleLotteReserveOrders(b.id, picks, companyName, onClaimed) : undefined}
              onHasWarnings={(has, companies) => {
                setBusinessWarnings(prev => prev[b.id] === has ? prev : { ...prev, [b.id]: has });
                setBusinessWarningCompanies(prev => {
                  const next = companies || [];
                  const cur = prev[b.id] || [];
                  if (cur.length === next.length && cur.every((c, i) => c === next[i])) return prev;
                  return { ...prev, [b.id]: next };
                });
              }}
            />
          ))}
        </div>
      )}

      {/* 일괄 입금목록 모달 */}
      {showBulkDepositModal && (() => {
        const { unmatched } = parseBulkDepositLines(bulkPasteText);
        const grouped = bulkExtraRowsMap;
        // 기존 행이 있거나 붙여넣기 매칭된 사업자 모두 표시
        const allRelevantIds = [...new Set([
          ...Object.keys(bulkBaseRowsMap).filter(id => (bulkBaseRowsMap[id]?.length ?? 0) > 0),
          ...Object.keys(grouped).filter(id => (grouped[id]?.length ?? 0) > 0),
        ])];
        const handleDownload = () => {
          if (allRelevantIds.length === 0) { alert('다운로드할 내역이 없습니다.'); return; }
          allRelevantIds.forEach(id => {
            const base = bulkBaseRowsMap[id] ?? [];
            const extra = grouped[id] ?? [];
            if (base.length > 0 || extra.length > 0) {
              downloadActionsRef.current[id]?.downloadDepositListDirect(base, extra);
            }
          });
          setShowBulkDepositModal(false);
        };
        // 셀 클릭 편집 — 발주서 자동생성(base) 행
        const updateBaseCell = (id: string, rowIdx: number, colIdx: number, raw: string) => {
          setBulkBaseRowsMap(prev => {
            const rows = (prev[id] ?? []).map(r => [...r]);
            if (!rows[rowIdx]) return prev;
            rows[rowIdx][colIdx] = colIdx === 2 ? (Number(raw.replace(/[,\s원]/g, '')) || 0) : raw;
            return { ...prev, [id]: rows };
          });
        };
        // 셀 클릭 편집 — 직접 입력(extra) 행
        const updateExtraCell = (id: string, rowIdx: number, key: keyof DepositExtraRow, value: string) => {
          setBulkExtraRowsMap(prev => {
            const rows = (prev[id] ?? []).map(r => ({ ...r }));
            if (!rows[rowIdx]) return prev;
            rows[rowIdx][key] = value;
            return { ...prev, [id]: rows };
          });
        };
        const cellInput = "w-full bg-transparent outline-none rounded px-1 -mx-1 py-0.5 focus:bg-zinc-900 focus:ring-1 focus:ring-emerald-500/40 transition-colors";
        return (
          <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={e => { if (e.target === e.currentTarget) setShowBulkDepositModal(false); }}>
            <div className="bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl w-full max-w-2xl mx-4 flex flex-col max-h-[90vh]">
              <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-800">
                <div>
                  <h3 className="text-white font-black text-sm">일괄 입금목록{missionFeed && <span className="ml-1.5 text-emerald-400 text-xs">미션허브 입금전 {missionFeed.depositItems.length}건</span>}</h3>
                  <p className="text-zinc-500 text-[11px] mt-0.5">붙여넣기 — 열 순서: 은행 / 계좌번호 / 금액 / 이름 / 사업자명 환불 · 표의 셀을 클릭해 직접 수정</p>
                </div>
                <button onClick={() => setShowBulkDepositModal(false)} className="text-zinc-500 hover:text-white transition-colors p-1">
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
              <div className="overflow-y-auto flex-1 px-6 py-4 space-y-4">
                {/* 사업자별 기존 입금 항목 + 붙여넣기 매칭 행 */}
                {allRelevantIds.map(id => {
                  const biz = allBusinesses.find(b => b.id === id);
                  const baseRows = bulkBaseRowsMap[id] ?? [];
                  const extraRows = grouped[id] ?? [];
                  const depositCompanies = new Set(downloadActionsRef.current[id]?.getDepositCompanies?.() ?? []);
                  const totalCount = baseRows.length + extraRows.length;
                  const totalAmount =
                    baseRows.reduce((s, r) => s + (Number(r[2]) || 0), 0) +
                    extraRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
                  return (
                    <div key={id} className="bg-zinc-950 rounded-xl border border-zinc-800 overflow-hidden">
                      <div className="px-4 py-2 border-b border-zinc-800 flex items-center justify-between">
                        <p className="text-[11px] font-black text-white">{biz?.displayName || id}</p>
                        <span className="text-zinc-500 text-[10px] font-bold">
                          {totalCount}건 · <span className="text-emerald-400 tabular-nums">{totalAmount.toLocaleString()}원</span>
                        </span>
                      </div>
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-zinc-600 text-[10px] font-black border-b border-zinc-800">
                            <th className="px-3 py-1.5 text-left">은행</th>
                            <th className="px-3 py-1.5 text-left">계좌번호</th>
                            <th className="px-3 py-1.5 text-right">금액</th>
                            <th className="px-3 py-1.5 text-left">비고</th>
                            <th className="px-3 py-1.5 w-6" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-900">
                          {baseRows.map((r, i) => {
                            const isDeposit = depositCompanies.has(String(r[3] ?? '').trim());
                            return (
                            <tr key={`base-${i}`} className={`group ${isDeposit ? 'text-rose-400 bg-rose-950/20' : 'text-zinc-400'}`} title={isDeposit ? '예치금으로 정산되는 업체 — 계좌이체로 또 보내면 이중 지급입니다' : undefined}>
                              <td className="px-3 py-1.5"><input className={cellInput} value={r[0] ?? ''} onChange={e => updateBaseCell(id, i, 0, e.target.value)} /></td>
                              <td className="px-3 py-1.5 font-mono"><input className={cellInput} value={r[1] ?? ''} onChange={e => updateBaseCell(id, i, 1, e.target.value)} /></td>
                              <td className={`px-3 py-1.5 text-right tabular-nums ${isDeposit ? 'text-rose-400' : 'text-emerald-400'}`}><input className={`${cellInput} text-right`} inputMode="numeric" value={r[2] ?? ''} onChange={e => updateBaseCell(id, i, 2, e.target.value)} /></td>
                              <td className={`px-3 py-1.5 ${isDeposit ? 'text-rose-400' : 'text-zinc-500'}`}>
                                <div className="flex items-center gap-1.5">
                                  <input className={cellInput} value={r[3] ?? ''} onChange={e => updateBaseCell(id, i, 3, e.target.value)} />
                                  {isDeposit && <span className="shrink-0 text-[9px] font-black px-1 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40">예치금</span>}
                                </div>
                              </td>
                              <td className="px-3 py-1.5">
                                <button
                                  onClick={() => setBulkBaseRowsMap(prev => ({ ...prev, [id]: (prev[id] ?? []).filter((_, j) => j !== i) }))}
                                  className="text-zinc-700 hover:text-rose-400 transition-colors opacity-0 group-hover:opacity-100"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                </button>
                              </td>
                            </tr>
                            );
                          })}
                          {extraRows.map((r, i) => (
                            <tr key={`extra-${i}`} className="text-zinc-500 bg-emerald-950/20 group">
                              <td className="px-3 py-1.5"><input className={cellInput} value={r.bankName} onChange={e => updateExtraCell(id, i, 'bankName', e.target.value)} /></td>
                              <td className="px-3 py-1.5 font-mono"><input className={cellInput} value={r.accountNumber} onChange={e => updateExtraCell(id, i, 'accountNumber', e.target.value)} /></td>
                              <td className="px-3 py-1.5 text-right tabular-nums text-emerald-400"><input className={`${cellInput} text-right`} value={r.amount} onChange={e => updateExtraCell(id, i, 'amount', e.target.value)} /></td>
                              <td className="px-3 py-1.5 text-zinc-600"><input className={cellInput} value={r.label} onChange={e => updateExtraCell(id, i, 'label', e.target.value)} /></td>
                              <td className="px-3 py-1.5">
                                <button
                                  onClick={() => setBulkExtraRowsMap(prev => ({ ...prev, [id]: (prev[id] ?? []).filter((_, j) => j !== i) }))}
                                  className="text-zinc-700 hover:text-rose-400 transition-colors opacity-0 group-hover:opacity-100"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })}
                {/* 붙여넣기 영역 */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <div>
                      <p className="text-zinc-600 text-[10px] font-bold">엑셀에서 복사 후 붙여넣기 (열 순서: 은행 / 계좌번호 / 금액 / 이름 / 사업자명 환불)</p>
                      <p className={`text-[10px] font-bold ${missionFeedStale ? 'text-amber-400' : 'text-emerald-500'}`}>{missionFeedStatus}</p>
                    </div>
                    {bulkPasteText.trim() && (
                      <button
                        onClick={() => { if (window.confirm('직접 입력한 내용을 모두 지울까요?')) { setBulkPasteText(''); setBulkExtraRowsMap({}); } }}
                        className="flex-shrink-0 ml-2 px-2 py-0.5 text-[10px] font-bold text-rose-400 hover:text-rose-300 bg-rose-950/40 hover:bg-rose-950/70 border border-rose-500/30 rounded-lg transition-all"
                      >
                        초기화
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={4}
                    value={bulkPasteText}
                    onChange={e => {
                      const v = e.target.value;
                      setBulkPasteText(v);
                      setBulkExtraRowsMap(parseBulkDepositLines(v).grouped);
                    }}
                    onPaste={e => {
                      const el = e.currentTarget;
                      setTimeout(() => {
                        const { grouped: pastedGrouped, unmatched: pastedUnmatched } = parseBulkDepositLines(el.value);
                        const counts = Object.entries(pastedGrouped).map(([id, rows]: [string, DepositExtraRow[]]) => ({
                          name: allBusinesses.find(b => b.id === id)?.displayName || id,
                          count: rows.length,
                        }));
                        const total = counts.reduce((sum, c) => sum + c.count, 0) + pastedUnmatched.length;
                        setBulkPasteSummary({ counts, unmatched: pastedUnmatched.length, total });
                      }, 0);
                    }}
                    placeholder={"기업\t490-048665-01-021\t17400\t장혜옥\t안군농원 환불\n기업\t490-048665-01-021\t12000\t홍길동\t조에 환불"}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-xs text-zinc-300 font-mono placeholder-zinc-700 focus:ring-1 focus:ring-emerald-500/30 outline-none resize-none"
                  />
                </div>
                {unmatched.length > 0 && (
                  <div className="bg-zinc-950 rounded-xl border border-rose-500/30 px-4 py-2.5">
                    <p className="text-[11px] font-black text-rose-400 mb-1.5">미매칭 {unmatched.length}건</p>
                    {unmatched.map((l, i) => <p key={i} className="text-[11px] text-zinc-500 font-mono truncate">{l}</p>)}
                  </div>
                )}
                {settlementUploads.length > 0 && (
                  <div className="bg-zinc-950 rounded-xl border border-zinc-800 px-4 py-2.5">
                    <p className="text-[11px] font-black text-zinc-500 mb-1.5">정산내역 업로드 기록</p>
                    <div className="space-y-1">
                      {settlementUploads.map(rec => (
                        <div key={rec.id} className="flex items-center gap-2 bg-zinc-900/60 rounded-lg px-2.5 py-1">
                          <div className="flex-1 min-w-0">
                            <div className="text-[10px] text-zinc-300 font-bold truncate">
                              {rec.fileNames?.length ? rec.fileNames.join(', ') : '정산완료 파일'}
                            </div>
                            <div className="text-[9px] text-zinc-500">
                              {new Date(rec.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                              {' · '}
                              <span className="text-emerald-500">{rec.orderCount.toLocaleString()}건</span>
                            </div>
                          </div>
                          <button
                            onClick={() => handleSettlementUndo(rec)}
                            disabled={!!undoingSettlementId}
                            className="shrink-0 text-zinc-600 hover:text-red-400 transition-colors text-[10px] leading-none px-0.5 disabled:opacity-40"
                            title="이 업로드 삭제 — 이 파일로 바뀐 주문만 이전 상태로 되돌립니다"
                          >{undoingSettlementId === rec.id ? '…' : '✕'}</button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {settlementUploadStatus && (
                  <p className="text-[11px] text-blue-400 font-bold">{settlementUploadStatus}</p>
                )}
              </div>
              <div className="px-6 py-4 border-t border-zinc-800 flex items-center justify-between gap-2">
                <button
                  onClick={() => {
                    const hasExtra = !!bulkPasteText.trim() || Object.values(bulkExtraRowsMap).some((rows: DepositExtraRow[]) => (rows?.length ?? 0) > 0);
                    if (!hasExtra) { alert('직접 붙여넣은 내역이 없습니다. (발주서 자동 생성분은 초기화 대상이 아닙니다)'); return; }
                    if (window.confirm('직접 붙여넣은 입금 내역을 모두 삭제할까요?\n발주서에서 자동 생성된 내역은 그대로 유지됩니다.')) {
                      setBulkPasteText('');
                      setBulkExtraRowsMap({});
                      setBulkPasteSummary(null);
                    }
                  }}
                  className="px-4 py-2 text-xs font-bold text-rose-400 hover:text-rose-300 bg-rose-950/40 hover:bg-rose-950/70 border border-rose-500/30 rounded-xl transition-all"
                >
                  초기화
                </button>
                <div className="flex justify-end gap-2">
                  <button onClick={() => setShowBulkDepositModal(false)} className="px-4 py-2 text-xs font-bold text-zinc-400 hover:text-white bg-zinc-800 hover:bg-zinc-700 rounded-xl transition-all">취소</button>
                  <input ref={settlementFileRef} type="file" accept=".xlsx,.xls" multiple className="hidden" onChange={e => handleSettlementUpload(e.target.files)} />
                  <button
                    onClick={() => settlementFileRef.current?.click()}
                    disabled={isUploadingSettlement}
                    className="flex items-center gap-2 px-5 py-2 text-xs font-black text-blue-300 bg-blue-900/30 hover:bg-blue-900/50 border border-blue-500/50 rounded-xl transition-all disabled:opacity-50"
                    title="쿠팡 정산완료 파일(Order Detail Report) 업로드 — 발주내역에 정산금액·순이익 표시"
                  >
                    <ArrowUpTrayIcon className="w-3.5 h-3.5" />
                    {isUploadingSettlement ? '읽는 중…' : '정산내역 업로드'}
                  </button>
                  <button onClick={handleBulkWorkLog} className="flex items-center gap-2 px-5 py-2 text-xs font-black text-violet-300 bg-violet-900/30 hover:bg-violet-900/50 border border-violet-500/50 rounded-xl transition-all">
                    <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                    업무일지다운
                  </button>
                  <button onClick={handleDownload} disabled={allRelevantIds.length === 0} className="flex items-center gap-2 px-5 py-2 text-xs font-black text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl transition-all">
                    <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                    {allRelevantIds.length > 0 ? `${allRelevantIds.length}개 사업자 다운로드` : '다운로드'}
                  </button>
                  <button
                    onClick={handleMissionClear}
                    disabled={!missionFeed || missionFeedChecking || missionClearPending || (importedFakeItems.length + missionFeed.depositItems.length === 0)}
                    className="flex items-center gap-2 px-5 py-2 text-xs font-black text-white bg-pink-600 hover:bg-pink-500 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl transition-all"
                    title="미션허브 윙업무: 예약완료 미처리 → 예약완료, 전체 입금전 → 입금완료"
                  >
                    {missionClearPending ? '처리 중…' : `미션클리어${missionFeed ? ` (${importedFakeItems.length}/${missionFeed.depositItems.length})` : ''}`}
                  </button>
                </div>
              </div>
              {missionClearStatus && (
                <p className={`px-6 pb-3 -mt-2 text-right text-[11px] font-bold ${missionClearReq?.status === 'error' ? 'text-rose-400' : missionClearReq?.status === 'pending' ? 'text-amber-400' : 'text-emerald-400'}`}>{missionClearStatus}</p>
              )}
            </div>
          </div>
        );
      })()}

      {/* 일괄 입금목록 붙여넣기 자동배치 결과 팝업 */}
      {bulkPasteSummary && (
        <div className="fixed inset-0 z-[220] flex items-center justify-center bg-black/40" onClick={() => setBulkPasteSummary(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl w-full max-w-xs mx-4 p-5" onClick={e => e.stopPropagation()}>
            <h4 className="text-white font-black text-sm mb-3">자동 배치 결과</h4>
            <div className="space-y-1.5 mb-3">
              {bulkPasteSummary.counts.map(c => (
                <div key={c.name} className="flex items-center justify-between text-xs">
                  <span className="text-zinc-400">{c.name}</span>
                  <span className="text-emerald-400 font-bold tabular-nums">{c.count}건</span>
                </div>
              ))}
              {bulkPasteSummary.unmatched > 0 && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-rose-400">미매칭</span>
                  <span className="text-rose-400 font-bold tabular-nums">{bulkPasteSummary.unmatched}건</span>
                </div>
              )}
              {bulkPasteSummary.counts.length === 0 && bulkPasteSummary.unmatched === 0 && (
                <p className="text-zinc-600 text-xs">배치된 항목이 없습니다.</p>
              )}
            </div>
            <div className="pt-2 border-t border-zinc-800 flex items-center justify-between">
              <span className="text-zinc-500 text-[11px] font-bold">전체</span>
              <span className="text-white font-black text-sm">{bulkPasteSummary.total}건</span>
            </div>
            <button onClick={() => setBulkPasteSummary(null)} className="mt-4 w-full px-4 py-2 text-xs font-bold text-zinc-300 bg-zinc-800 hover:bg-zinc-700 rounded-xl transition-all">확인</button>
          </div>
        </div>
      )}

      {/* 사업자 추가/편집 모달 */}
      <AddBusinessModal
        key={editingBusiness?.id ?? (showAddModal ? 'add' : '')}
        isOpen={showAddModal || !!editingBusiness}
        onClose={() => { setShowAddModal(false); setEditingBusiness(null); }}
        onAdd={addBusiness}
        onEdit={async (id, updates) => { await updateBusiness(id, updates); setEditingBusiness(null); }}
        existingIds={allBusinesses.map(b => b.id)}
        editingBusiness={editingBusiness ?? undefined}
      />

      {quotaExceeded && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
          <div className="bg-zinc-900 border border-red-500/60 rounded-2xl p-8 max-w-sm w-full mx-4 shadow-2xl text-center">
            <div className="text-4xl mb-4">🚫</div>
            <h2 className="text-red-400 font-black text-lg mb-2">Firestore 일일 한도 초과</h2>
            <p className="text-zinc-300 text-sm leading-relaxed mb-1">오늘 사용 가능한 Firestore 읽기/쓰기 횟수를 모두 소진했어요. 저장된 데이터는 안전하며, 한도가 풀리면 그대로 다시 보입니다.</p>
            <p className="text-zinc-500 text-xs leading-relaxed mb-1">무료(Spark) 요금제 한도는 <span className="text-zinc-300">한국시간 오후 4~5시</span>(태평양 자정)에 자동 초기화됩니다. 그때까지 재시도는 5분 간격으로 늦춰집니다.</p>
            <p className="text-zinc-500 text-xs leading-relaxed mb-6">계속 반복되면 Firebase 콘솔에서 <span className="text-zinc-300">Blaze 요금제</span>로 올리면 한도 벽이 사라집니다(사용량 적으면 월 몇백 원).</p>
            <button onClick={() => setQuotaExceeded(false)} className="px-6 py-2 bg-zinc-700 hover:bg-zinc-600 rounded-xl text-zinc-200 text-sm font-bold transition-colors">닫기</button>
          </div>
        </div>
      )}

    </div>
  );
};

export default App;
