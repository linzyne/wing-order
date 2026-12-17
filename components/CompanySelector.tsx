import type { LotteReservePick } from '../services/lotteReserve';

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import CompanyWorkstationRow from './CompanyWorkstationRow';
import FileUpload from './FileUpload';
import AutoWatcherPanel from './AutoWatcherPanel';
import BatchInvoicePanel from './BatchInvoicePanel';
import RegularCustomerPanel, { type ServiceOrderDraft } from './RegularCustomerPanel';
import ManualOrderLogModal from './ManualOrderLogModal';
import AddressChangePanel from './AddressChangePanel';
import { markAddressChangesApplied, type AddressChange } from '../services/addressChanges';
import type { PricingConfig, ManualOrder, ExcludedOrder, MarginRecord, SalesRecord, DailySales, ExpenseRecord, ReturnRecord, PlatformConfigs, PlatformConfig, CourierTemplate } from '../types';
import { getBusinessInfo, resolveSenderColumns, readCourierTrackingMap, getOrderMethod } from '../types';
import { BuildingStorefrontIcon, ArrowDownTrayIcon, ArrowUpTrayIcon, TrashIcon, PlusCircleIcon, BoltIcon, ClipboardDocumentCheckIcon, ArrowPathIcon, CheckIcon, PhoneIcon, DocumentCheckIcon, DocumentArrowUpIcon, ChartBarIcon, Cog6ToothIcon, HomeIcon, TruckIcon, PencilIcon, XMarkIcon } from './icons';
import { getKeywordsForCompany, matchCustomGroupColCompany, getHeaderForCompany, sortRowsByProductName, findProductNameColIdx, clearProductMatchCache, preSetProductMatchCache } from '../hooks/useConsolidatedOrderConverter';
import { useDailyWorkspace, useCourierTemplates, useDepositLedger, useCompanyDeposits } from '../hooks/useFirestore';
import { deleteField } from 'firebase/firestore';
import { subscribeManualOrders, saveManualOrders, logManualOrderChanges, logManualTransferChanges, upsertDailySales, loadCompanyOrder, saveCompanyOrder, loadDividerColors, saveDividerColors, loadQuickRecipients, saveQuickRecipients, clearSessionResults, loadSessionResults, saveSessionResult, deleteSessionResult, saveSessionTimeLabel, setDepositLedgerBalance, removeDepositLedgerBalance, WORKSPACE_ADJUSTMENT_EVENT, type QuickRecipientData, type SessionResultData } from '../services/firestoreService';
import { buildDepositInfo, balanceBeforeSettlement, hasDepositLedger } from '../services/depositUtils';
import { sendOrderEmail, renderMailTemplate, DEFAULT_ORDER_MAIL_SUBJECT, DEFAULT_ORDER_MAIL_BODY, ORDER_MAIL_NOTICE } from '../services/emailService';
import { splitEmails } from '../services/invoiceMailService';
import { sendAdminOutbox } from '../services/adminOutbox';
import { subscribeSentBatches, sentNumbersBefore, recordSentOrders, splitOrderNumbers, pruneShipped, orderRowsSig, prevMailSig, type SentBatch, type SentMethod } from '../services/sentOrders';
import { queueWorkbookDownload } from '../services/downloadQueue';
import type { EmailInvoiceStatus } from '../hooks/useMailInvoiceWatcher';
import { combineInvoiceRows } from '../hooks/useInvoiceMerger';
import { buildBodyInvoiceAoa } from '../utils/mailInvoiceText';
import {
    DndContext,
    closestCenter,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors,
    DragEndEvent,
} from '@dnd-kit/core';
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

declare var XLSX: any;

const DEFAULT_PREFERRED_ORDER = ['연두', '웰그린', '고랭지김치', '제이제이', '팜플로우', '꽃게', '신선마켓', '답도', '귤_초록', '홍게', '황금향', '귤', '홍게2'];


interface ManualTransfer {
    id: string; label: string; bankName: string; accountNumber: string; amount: number; isAdjustment?: boolean; companyName?: string;
}

const FAKE_INPUT_TTL = 48 * 60 * 60 * 1000;
function lsFakeKey(businessId?: string) { return `fakeOrderInput_${businessId || 'default'}`; }
function lsFakeTsKey(businessId?: string) { return `fakeOrderInputTs_${businessId || 'default'}`; }
function loadFakeInput(businessId?: string): string {
  try {
    const saved = localStorage.getItem(lsFakeKey(businessId));
    const ts = localStorage.getItem(lsFakeTsKey(businessId));
    if (saved && ts && Date.now() - Number(ts) < FAKE_INPUT_TTL) return saved;
  } catch {}
  return '';
}

interface SessionData {
    id: string;
    companyName: string;
    round: number;
}

interface CompanySelectorProps { pricingConfig: PricingConfig; onConfigChange: (newConfig: PricingConfig) => void; businessId?: string; businessDisplayName?: string; otherBusinesses?: { id: string; displayName: string }[]; platformConfigs?: PlatformConfigs; isActive?: boolean; isCurrent?: boolean; onSaved?: (date: string) => void; onStatusUpdate?: (status: { litCount: number; downloadAll: () => void }) => void; portalId?: string; onRegisterActions?: (actions: { downloadDepositList: () => void; downloadWorkLog: () => void; downloadDepositListWithExtra: (extraRows: { bankName: string; accountNumber: string; amount: string; label: string }[]) => void; getDepositBaseRows: () => any[][]; downloadDepositListDirect: (baseRows: any[][], extraRows: { bankName: string; accountNumber: string; amount: string; label: string }[]) => void; getDepositCompanies: () => string[] }) => void; onRegisterMasterUpload?: (handlers: { uploadMaster: (file: File) => Promise<void>; uploadBatch: (file: File) => Promise<void>; getNextRound: () => number; deleteBatchRound: (round: number) => boolean; clearMaster: () => void; getOrderState: () => { name: string; orderMethod?: string; rounds: { round: number; hasData: boolean; count: number; realShipCount?: number; timeLabel?: string }[] }[]; getCompanyInfos?: () => { name: string; orderMethod?: string; phone?: string }[]; downloadCompanyMerged: (companyName: string) => void; downloadCompanyRound: (companyName: string, round: number) => void; emailCompanyMerged: (companyName: string) => Promise<boolean>; emailCompanyRound: (companyName: string, round: number) => Promise<boolean>; kakaoCompanyMerged: (companyName: string) => void; kakaoCompanyRound: (companyName: string, round: number) => void; adminCompanyMerged: (companyName: string) => Promise<boolean>; adminCompanyRound: (companyName: string, round: number) => Promise<boolean>; lotteCompanyMerged?: (companyName: string) => Promise<boolean>; downloadAllCompanies: () => void; getCompanyClosed: (companyName: string) => boolean; getCompanyRecorded: (companyName: string) => boolean; toggleCompanyClosed: (companyName: string) => void; toggleCompanyRecord: (companyName: string) => Promise<void>; setWorkDate: (date: string) => void; getWorkDate: () => string; uploadVendorInvoice: (files: File[]) => void; findVendorInvoiceOwners?: (file: File) => Promise<string[]>; uploadVendorInvoiceFromEmail?: (sender: string, files: File[], replay?: boolean) => Promise<{ company: string; status: EmailInvoiceStatus }[]>; uploadVendorInvoiceFromText?: (sender: string, trackingNumbers: string[], courier: string) => Promise<{ company: string; status: EmailInvoiceStatus; files?: File[] }[]>; uploadVendorInvoiceFromAdmin?: (company: string, files: File[]) => Promise<{ company: string; status: EmailInvoiceStatus }[]>; getVendorEmails?: () => string[]; getInvoiceState: () => { name: string; uploadCount: number }[]; getInvoiceMatchState?: () => { name: string; orderCount: number; matchedCount: number; unmatchedCount: number; unmatchedOrders: { orderNum: string; recipient: string }[] }[]; downloadInvoice: (companyName: string) => void; downloadAllInvoices?: () => void; getInvoiceWorkbookFile?: () => File | null; getCompanyInvoiceWorkbookFile?: (companyName: string) => File; resetInvoiceMatching?: () => void; getLastSettlementSummaries: () => { companyName: string; kakaoText: string; excelText: string }[]; getTotalMargin?: () => number; getFakeCount?: () => number; addReshipOrder?: (companyName: string, mo: Omit<ManualOrder, 'id' | 'companyName'>) => Promise<boolean>; removeReshipOrder?: (companyName: string, csRecordId: string) => boolean; }) => void; onRegisterReset?: (fn: () => void) => void; onWorkstationReset?: () => void; globalFakeOrderInput?: string; realShipOrderNums?: string[]; onGlobalFakeMatch?: (matched: string[]) => void; globalUnsentOrderInput?: string; fakeOrderCourierRows?: any[][]; lotteCompanyByOrder?: Record<string, string>; isPricingConfigLoaded?: boolean; onExposeOrderRows?: (header: any[] | null, dataRows: any[][]) => void; onLotteReserve?: (picks: LotteReservePick[], companyName: string, onClaimed: (sent: string[]) => void) => Promise<boolean>; onHasWarnings?: (has: boolean, warningCompanies?: string[]) => void; externalRecordRefresh?: { date: string; n: number }; }

// 드래그 가능한 행 컴포넌트
import { DragHandleContext } from './DragHandleContext';

const SortableCompanyRow: React.FC<{
    id: string;
    groupBg?: string;
    children: React.ReactNode;
}> = ({ id, groupBg, children }) => {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id });

    const style = {
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        transition,
        opacity: isDragging ? 0.5 : 1,
        backgroundColor: groupBg || undefined,
    };

    return (
        <DragHandleContext.Provider value={{ attributes, listeners }}>
            <tbody ref={setNodeRef} style={style} className="border-b border-zinc-700/50">
                {children}
            </tbody>
        </DragHandleContext.Provider>
    );
};

// 구분선 ID 헬퍼
const isDivider = (id: string) => id.startsWith('__div:');
const parseDividerLabel = (id: string) => { const m = id.match(/^__div:(.*):(\d+)$/); return m ? m[1] : ''; };
const makeDividerId = (label: string) => `__div:${label}:${Date.now()}`;

// 그룹 색상 팔레트
const GROUP_COLORS: { key: string; swatch: string; bg: string; accent: string }[] = [
    { key: 'none',    swatch: '#3f3f46', bg: 'transparent',              accent: '#52525b' },
    { key: 'amber',   swatch: '#b45309', bg: 'rgba(120,53,15,0.28)',     accent: '#d97706' },
    { key: 'emerald', swatch: '#059669', bg: 'rgba(6,78,59,0.28)',       accent: '#10b981' },
    { key: 'sky',     swatch: '#0284c7', bg: 'rgba(12,74,110,0.28)',     accent: '#38bdf8' },
    { key: 'purple',  swatch: '#7c3aed', bg: 'rgba(59,7,100,0.28)',      accent: '#a78bfa' },
    { key: 'rose',    swatch: '#e11d48', bg: 'rgba(136,19,55,0.28)',     accent: '#fb7185' },
    { key: 'orange',  swatch: '#ea580c', bg: 'rgba(124,45,18,0.28)',     accent: '#fb923c' },
];
const getGroupColor = (key: string) => GROUP_COLORS.find(c => c.key === key) || GROUP_COLORS[0];

// 드래그 가능한 구분선 컴포넌트
const SortableDividerRow: React.FC<{
    id: string;
    label: string;
    colorKey: string;
    onLabelChange: (oldId: string, newLabel: string) => void;
    onColorChange: (id: string, colorKey: string) => void;
    onDelete: (id: string) => void;
    groupCompanies?: string[];
    closedCompanies?: Set<string>;
    onGroupClose?: (companies: string[]) => void;
    onGroupDownloadOrders?: (companies: string[]) => void;
}> = ({ id, label, colorKey, onLabelChange, onColorChange, onDelete, groupCompanies, closedCompanies, onGroupClose, onGroupDownloadOrders }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
    const [editing, setEditing] = React.useState(false);
    const [draft, setDraft] = React.useState(label);
    const [showPalette, setShowPalette] = React.useState(false);
    const color = getGroupColor(colorKey);

    const commit = () => {
        const trimmed = draft.trim() || '구분선';
        onLabelChange(id, trimmed);
        setEditing(false);
    };

    const hasGroup = groupCompanies && groupCompanies.length > 0;
    const allClosed = hasGroup && closedCompanies && groupCompanies.every(c => closedCompanies.has(c));

    return (
        <tbody ref={setNodeRef} style={{ transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined, transition, opacity: isDragging ? 0.5 : 1 }}>
            <tr style={{ backgroundColor: colorKey !== 'none' ? color.bg : undefined }}>
                <td colSpan={3} className="px-3 py-1.5">
                    <div className="flex items-center gap-2 group/divider">
                        <span {...attributes} {...listeners} className="text-zinc-600 hover:text-zinc-400 cursor-grab active:cursor-grabbing select-none text-base leading-none">⠿</span>
                        {/* 색상 선택 */}
                        <div className="relative">
                            <button onClick={() => setShowPalette(p => !p)} className="w-3.5 h-3.5 rounded-full border border-zinc-600 transition-all hover:scale-110 shrink-0" style={{ backgroundColor: color.swatch }} />
                            {showPalette && (
                                <div className="absolute left-0 top-5 z-50 flex gap-1.5 bg-zinc-900 border border-zinc-700 rounded-xl p-2 shadow-xl">
                                    {GROUP_COLORS.map(c => (
                                        <button
                                            key={c.key}
                                            onClick={() => { onColorChange(id, c.key); setShowPalette(false); }}
                                            className={`w-4 h-4 rounded-full border-2 transition-all hover:scale-110 ${colorKey === c.key ? 'border-white' : 'border-transparent'}`}
                                            style={{ backgroundColor: c.swatch }}
                                            title={c.key}
                                        />
                                    ))}
                                </div>
                            )}
                        </div>
                        <div className="flex-1 flex items-center gap-2">
                            <div className="flex-1 border-t border-dashed" style={{ borderColor: colorKey !== 'none' ? color.accent + '80' : '#3f3f4660' }} />
                            {editing ? (
                                <input
                                    autoFocus
                                    value={draft}
                                    onChange={e => setDraft(e.target.value)}
                                    onBlur={commit}
                                    onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false); }}
                                    className="text-sm font-black text-zinc-300 bg-zinc-800 border border-zinc-600 rounded px-2 py-0.5 w-36 focus:outline-none focus:border-rose-500/50"
                                />
                            ) : (
                                <button onClick={() => { setDraft(label); setEditing(true); }} className="text-sm font-black transition-colors px-1 whitespace-nowrap" style={{ color: colorKey !== 'none' ? color.accent : '#71717a' }}>
                                    {label || '구분선'}
                                </button>
                            )}
                            <div className="flex-1 border-t border-dashed" style={{ borderColor: colorKey !== 'none' ? color.accent + '80' : '#3f3f4660' }} />
                        </div>
                        {/* 그룹 액션 버튼 */}
                        {hasGroup && onGroupClose && (
                            <button
                                onClick={() => onGroupClose(groupCompanies)}
                                className={`text-[10px] font-black px-2 py-0.5 rounded transition-colors border ${allClosed ? 'text-indigo-400 border-indigo-700 hover:text-indigo-300 hover:border-indigo-500' : 'text-zinc-500 border-zinc-700 hover:text-rose-400 hover:border-rose-700'}`}
                                title={allClosed ? '그룹 마감 해제' : '그룹 전체 마감'}
                            >
                                {allClosed ? '마감해제' : '마감'}
                            </button>
                        )}
                        {hasGroup && onGroupDownloadOrders && (
                            <button
                                onClick={() => onGroupDownloadOrders(groupCompanies)}
                                className="text-[10px] font-black px-2 py-0.5 rounded transition-colors border text-zinc-500 border-zinc-700 hover:text-emerald-400 hover:border-emerald-700"
                                title="그룹 내 모든 업체 발주서 다운로드"
                            >
                                발주서다운
                            </button>
                        )}
                        <button onClick={() => onDelete(id)} className="text-zinc-700 hover:text-rose-500 transition-colors opacity-0 group-hover/divider:opacity-100">
                            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                        </button>
                    </div>
                </td>
            </tr>
        </tbody>
    );
};

// 열 인덱스를 알파벳으로 변환 (0→A, 1→B, ...)
const colIndexToLetter = (idx: number) => String.fromCharCode(65 + idx);

// Firestore에 이미 저장된 returnRecords와 아직 저장 안 된 로컬 returns를 id 기준으로 중복 없이 병합
// (로컬 returns가 저장 후에도 비워지지 않을 수 있어 같은 항목이 여러 번 합쳐지는 것을 방지)
const mergeReturnRecords = (existing: ReturnRecord[] = [], local: ReturnRecord[] = []): ReturnRecord[] => {
    const existingIds = new Set(existing.filter(r => r.id).map(r => r.id));
    const newOnes = local.filter(r => !r.id || !existingIds.has(r.id));
    return [...existing, ...newOnes];
};

// 가구매 입력에서 주문번호 + 한글 이름 추출 → 마스터 데이터로 이름→주문번호 해석
const resolveFakeOrderNumbers = (
    fakeInput: string,
    opts?: { normalize?: boolean }
): Set<string> => {
    const fakeNums = new Set<string>();

    fakeInput.split('\n').forEach(line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const alphaMatches = trimmed.match(/[A-Za-z0-9-]{5,}/g);
        if (alphaMatches) {
            alphaMatches.forEach(m => {
                const val = opts?.normalize ? m.trim().replace(/[^A-Z0-9]/gi, '').toUpperCase() : m.trim();
                fakeNums.add(val);
            });
        }
    });

    return fakeNums;
};

// 택배 양식 관리 컴포넌트
const COURIER_DATA_FIELDS = [
    { key: 'orderNumber', label: '주문번호' },
    { key: 'recipientName', label: '받는사람' },
    { key: 'recipientPhone', label: '전화번호' },
    { key: 'recipientAddress', label: '주소' },
    { key: 'trackingNumber', label: '운송장번호' },
] as const;

const SortableCourierItem: React.FC<{ id: string; children: React.ReactNode }> = ({ id, children }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
    return (
        <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }} className="relative group/courier">
            <span {...attributes} {...listeners} className="absolute left-1 top-1/2 -translate-y-1/2 z-10 text-zinc-700 hover:text-zinc-400 cursor-grab active:cursor-grabbing select-none text-sm leading-none px-0.5">⠿</span>
            <div className="pl-4">{children}</div>
        </div>
    );
};

const CourierTemplateManager: React.FC<{
    templates: CourierTemplate[];
    onSave: (templates: CourierTemplate[]) => void;
}> = ({ templates, onSave }) => {
    const [newName, setNewName] = useState('');
    const [newLabel, setNewLabel] = useState('');
    const [newUnitPrice, setNewUnitPrice] = useState('2270');
    const [newDepositBank, setNewDepositBank] = useState('');
    const [newDepositAccount, setNewDepositAccount] = useState('');
    const [newHeaders, setNewHeaders] = useState<string[]>([]);
    const [newMapping, setNewMapping] = useState<Record<string, number>>({});
    const [newFixedValues, setNewFixedValues] = useState<Record<number, string>>({});
    const [newSenderNameColumns, setNewSenderNameColumns] = useState<number[]>([]);
    const [newReturnHeaders, setNewReturnHeaders] = useState<string[]>([]);
    const [newReturnMapping, setNewReturnMapping] = useState<Record<string, number>>({});
    const [showAddForm, setShowAddForm] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const formRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (showAddForm) {
            setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
        }
    }, [showAddForm]);

    const resetForm = () => {
        setNewName('');
        setNewLabel('');
        setNewUnitPrice('2270');
        setNewDepositBank('');
        setNewDepositAccount('');
        setNewHeaders([]);
        setNewMapping({});
        setNewFixedValues({});
        setNewSenderNameColumns([]);
        setNewReturnHeaders([]);
        setNewReturnMapping({});
        setEditingId(null);
        setShowAddForm(false);
    };

    const handleEditTemplate = (tmpl: CourierTemplate) => {
        setEditingId(tmpl.id);
        setNewName(tmpl.name);
        setNewLabel(tmpl.label || '');
        setNewUnitPrice(String(tmpl.unitPrice));
        setNewDepositBank(tmpl.depositBankName || '');
        setNewDepositAccount(tmpl.depositAccountNumber || '');
        setNewHeaders(tmpl.headers);
        setNewMapping({ ...tmpl.mapping } as Record<string, number>);
        setNewFixedValues({ ...tmpl.fixedValues });
        setNewSenderNameColumns(tmpl.senderNameColumns && tmpl.senderNameColumns.length > 0
            ? tmpl.senderNameColumns
            : (tmpl.senderNameColumn !== undefined ? [tmpl.senderNameColumn] : []));
        setNewReturnHeaders(tmpl.returnHeaders || []);
        setNewReturnMapping(tmpl.returnMapping ? { ...tmpl.returnMapping } as Record<string, number> : {});
        setShowAddForm(true);
    };

    const handleTemplateFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        console.log('[택배양식] 파일 선택:', file?.name, file?.size);
        if (!file) return;
        const reader = new FileReader();
        reader.onerror = () => {
            console.error('[택배양식] FileReader 에러:', reader.error);
            alert('파일을 읽을 수 없습니다.');
        };
        reader.onload = (ev) => {
            try {
                if (typeof XLSX === 'undefined' || !XLSX?.read) {
                    alert('엑셀 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인하고 새로고침한 뒤 다시 시도해 주세요.');
                    return;
                }
                const data = new Uint8Array(ev.target?.result as ArrayBuffer);
                const wb = XLSX.read(data, { type: 'array' });
                const ws = wb.Sheets[wb.SheetNames[0]];
                const aoa: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1 });
                // 빈 행 건너뛰고 첫 번째 실제 헤더 행 찾기
                let headerRow: any[] | null = null;
                for (let i = 0; i < aoa.length; i++) {
                    const row = aoa[i];
                    if (row && row.length > 0 && row.some((cell: any) => cell !== null && cell !== undefined && String(cell).trim() !== '')) {
                        headerRow = row;
                        console.log('[택배양식] 헤더 행 발견: 행', i, row);
                        break;
                    }
                }
                if (headerRow) {
                    // 서식만 넓게 잡힌 엑셀(수천 열)을 그대로 렌더하면 화면이 멈추므로 상한을 둔다
                    const colCount = Math.min(headerRow.length, 200);
                    const headers = Array.from({ length: colCount }, (_, i) => String(headerRow![i] ?? ''));
                    console.log('[택배양식] 헤더 설정:', headers.length, '열');
                    setNewHeaders(headers);
                    setNewMapping({});
                    setNewFixedValues({});
                } else {
                    alert('파일에 헤더 데이터가 없습니다.');
                }
            } catch (err) {
                console.error('[택배양식] 파싱 에러:', err);
                alert('양식 파일을 읽을 수 없습니다: ' + (err as Error).message);
            }
        };
        reader.readAsArrayBuffer(file);
        e.target.value = '';
    };

    const handleReturnFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onerror = () => {
            console.error('[운송장양식] FileReader 에러:', reader.error);
            alert('파일을 읽을 수 없습니다.');
        };
        reader.onload = (ev) => {
            try {
                if (typeof XLSX === 'undefined' || !XLSX?.read) {
                    alert('엑셀 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인하고 새로고침한 뒤 다시 시도해 주세요.');
                    return;
                }
                const data = new Uint8Array(ev.target?.result as ArrayBuffer);
                const wb = XLSX.read(data, { type: 'array' });
                const ws = wb.Sheets[wb.SheetNames[0]];
                const aoa: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1 });
                // 빈 행 건너뛰고 첫 번째 실제 헤더 행 찾기
                let headerRow: any[] | null = null;
                for (let i = 0; i < aoa.length; i++) {
                    const row = aoa[i];
                    if (row && row.length > 0 && row.some((cell: any) => cell !== null && cell !== undefined && String(cell).trim() !== '')) {
                        headerRow = row;
                        break;
                    }
                }
                if (headerRow) {
                    const colCount = Math.min(headerRow.length, 200);
                    const headers = Array.from({ length: colCount }, (_, i) => String(headerRow![i] ?? ''));
                    setNewReturnHeaders(headers);
                    // 자동 감지: 주문번호/운송장번호 열 찾기
                    const autoMapping: Record<string, number> = {};
                    headers.forEach((h, idx) => {
                        const lower = h.toLowerCase().replace(/\s+/g, '');
                        if (!autoMapping.orderNumber && (lower.includes('주문번호') || lower.includes('관리번호') || lower.includes('오더번호') || lower === 'id')) {
                            autoMapping.orderNumber = idx;
                        }
                        if (!autoMapping.trackingNumber && (lower.includes('운송장') || lower.includes('송장번호') || lower.includes('등기') || lower.includes('tracking'))) {
                            autoMapping.trackingNumber = idx;
                        }
                    });
                    setNewReturnMapping(autoMapping);
                }
            } catch (err) {
                alert('운송장 파일을 읽을 수 없습니다.');
            }
        };
        reader.readAsArrayBuffer(file);
        e.target.value = '';
    };

    const handleSaveTemplate = () => {
        if (!newName.trim()) { alert('택배사 이름을 입력해주세요.'); return; }
        if (newHeaders.length === 0) { alert('양식 파일을 업로드해주세요.'); return; }
        const missingFields = COURIER_DATA_FIELDS.filter(f => newMapping[f.key] === undefined);
        if (missingFields.length > 0) { alert(`다음 열을 매핑해주세요: ${missingFields.map(f => f.label).join(', ')}`); return; }

        const template: CourierTemplate = {
            id: editingId || `tmpl_${Date.now()}`,
            name: newName.trim(),
            label: newLabel.trim() || undefined,
            headers: newHeaders,
            mapping: {
                orderNumber: newMapping.orderNumber,
                recipientName: newMapping.recipientName,
                recipientPhone: newMapping.recipientPhone,
                recipientAddress: newMapping.recipientAddress,
                trackingNumber: newMapping.trackingNumber,
            },
            fixedValues: newFixedValues,
            senderNameColumns: newSenderNameColumns.length > 0 ? newSenderNameColumns : undefined,
            unitPrice: Number(newUnitPrice) || 2270,
            depositBankName: newDepositBank.trim() || undefined,
            depositAccountNumber: newDepositAccount.trim() || undefined,
            returnHeaders: newReturnHeaders.length > 0 ? newReturnHeaders : undefined,
            returnMapping: (newReturnMapping.orderNumber !== undefined && newReturnMapping.trackingNumber !== undefined)
                ? { orderNumber: newReturnMapping.orderNumber, trackingNumber: newReturnMapping.trackingNumber }
                : undefined,
        };

        if (editingId) {
            onSave(templates.map((t: CourierTemplate) => t.id === editingId ? template : t));
        } else {
            onSave([...templates, template]);
        }
        resetForm();
    };

    const handleDeleteTemplate = (id: string) => {
        if (!confirm('이 양식을 삭제하시겠습니까?')) return;
        onSave(templates.filter((t: CourierTemplate) => t.id !== id));
    };

    // 매핑에 사용된 열 인덱스 Set (고정값 목록에서 제외하기 위해)
    const mappedIndices = new Set(Object.values(newMapping));
    resolveSenderColumns({ headers: newHeaders, senderNameColumns: newSenderNameColumns } as CourierTemplate).forEach(idx => mappedIndices.add(idx));

    return (
        <div className="mb-4 bg-zinc-900/50 p-4 rounded-xl border border-pink-500/20 animate-fade-in space-y-4">
            <h4 className="text-pink-500 font-black text-[10px] uppercase tracking-widest">택배 양식 관리</h4>

            {/* 기존 템플릿 목록 */}
            {templates.map((tmpl: CourierTemplate) => (
                <div key={tmpl.id} className="flex items-center justify-between bg-zinc-950/80 px-4 py-3 rounded-xl border border-zinc-800">
                    <div className="flex items-center gap-3">
                        <span className="text-sm font-black text-white">{tmpl.name}</span>
                        {tmpl.label && <span className="bg-pink-500/10 text-pink-400 text-[9px] px-2 py-0.5 rounded-full font-bold border border-pink-500/20">{tmpl.label}</span>}
                        <span className="text-[9px] text-zinc-500 font-mono">
                            {COURIER_DATA_FIELDS.map(f => `${f.label}:${colIndexToLetter(tmpl.mapping[f.key])}`).join('  ')}
                        </span>
                        {(() => {
                            const cols = resolveSenderColumns(tmpl);
                            if (cols.length === 0) return null;
                            return (
                                <span className="text-[9px] text-violet-400/80 font-mono">
                                    보내는사람:{cols.map(colIndexToLetter).join(',')}
                                </span>
                            );
                        })()}
                        {tmpl.returnMapping && (
                            <span className="text-[9px] text-emerald-500/70 font-mono">
                                운송장: 주문번호:{colIndexToLetter(tmpl.returnMapping.orderNumber)} 송장:{colIndexToLetter(tmpl.returnMapping.trackingNumber)}
                            </span>
                        )}
                        <span className="bg-zinc-800 text-zinc-400 text-[9px] px-2 py-0.5 rounded-full">{tmpl.unitPrice.toLocaleString()}원/건</span>
                        {(tmpl.depositBankName || tmpl.depositAccountNumber) && (
                            <span className="bg-zinc-800 text-cyan-400/80 text-[9px] px-2 py-0.5 rounded-full font-mono">{[tmpl.depositBankName, tmpl.depositAccountNumber].filter(Boolean).join(' ')}</span>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        <button onClick={() => handleEditTemplate(tmpl)} className="text-[9px] font-black text-zinc-500 hover:text-pink-400 transition-colors px-2 py-1 border border-zinc-800 hover:border-pink-500/40 rounded-lg">
                            수정
                        </button>
                        <button onClick={() => handleDeleteTemplate(tmpl.id)} className="text-zinc-700 hover:text-rose-500 transition-colors">
                            <TrashIcon className="w-3.5 h-3.5" />
                        </button>
                    </div>
                </div>
            ))}

            {/* 새 양식 추가 */}
            {!showAddForm ? (
                <button onClick={() => { setEditingId(null); setShowAddForm(true); }} className="w-full flex items-center justify-center gap-2 px-4 py-2.5 border border-dashed border-zinc-700 rounded-xl text-[10px] font-black text-zinc-500 hover:border-pink-500/40 hover:text-pink-400 transition-colors">
                    <PlusCircleIcon className="w-4 h-4" />
                    새 양식 추가
                </button>
            ) : (
                <div ref={formRef} className="bg-zinc-950/80 p-4 rounded-xl border border-zinc-800 space-y-3">
                    <div className="space-y-2">
                        <div>
                            <label className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mb-1 block">택배사 이름</label>
                            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="예: CJ대한통운" className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-pink-500/50" />
                        </div>
                        <div className="flex gap-3">
                            <div className="flex-1">
                                <label className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mb-1 block">명칭 (구분용)</label>
                                <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="예: 과일용, 3kg박스" className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-pink-500/50" />
                            </div>
                            <div className="w-32">
                                <label className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mb-1 block">건당 단가</label>
                                <input value={newUnitPrice} onChange={(e) => setNewUnitPrice(e.target.value)} placeholder="2270" className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-pink-500/50" />
                            </div>
                        </div>
                        <div className="flex gap-3">
                            <div className="w-32">
                                <label className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mb-1 block">입금 은행</label>
                                <input value={newDepositBank} onChange={(e) => setNewDepositBank(e.target.value)} placeholder="비우면 기본값" className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-pink-500/50" />
                            </div>
                            <div className="flex-1">
                                <label className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mb-1 block">입금 계좌번호</label>
                                <input value={newDepositAccount} onChange={(e) => setNewDepositAccount(e.target.value)} placeholder="비우면 가구매 택배 설정 계좌 사용" className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-pink-500/50" />
                            </div>
                        </div>
                        <p className="text-[8px] text-zinc-600 -mt-1">입금 은행/계좌는 이 택배대행사에 택배비를 입금할 계좌입니다. 비워두면 "가구매 택배 설정"의 계좌가 쓰입니다.</p>
                    </div>

                    <div>
                        <label className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mb-1 block">택배예약용 양식</label>
                        <label className={`flex items-center justify-center gap-2 cursor-pointer px-4 py-2.5 rounded-xl text-[10px] font-black border transition-all shadow-md ${newHeaders.length > 0 ? 'bg-amber-950/30 border-pink-500/30 text-pink-400' : 'bg-zinc-900/50 border-zinc-700 text-zinc-500 hover:border-pink-500/40 hover:text-pink-400'}`}>
                            {newHeaders.length > 0 ? <CheckIcon className="w-4 h-4" /> : <ArrowDownTrayIcon className="w-4 h-4" />}
                            <span>{newHeaders.length > 0 ? `${newHeaders.length}개 열 감지됨` : '엑셀 파일 선택'}</span>
                            <input type="file" className="sr-only" accept=".xlsx,.xls" onChange={handleTemplateFileUpload} />
                        </label>
                    </div>

                    {/* 열 매핑 */}
                    {newHeaders.length > 0 && (
                        <div className="space-y-2">
                            <label className="text-[9px] text-zinc-500 font-black uppercase tracking-widest block">열 매핑 (필수)</label>
                            <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
                                {COURIER_DATA_FIELDS.map(field => (
                                    <div key={field.key} className="flex flex-col gap-1">
                                        <span className="text-[9px] text-zinc-400 font-bold">{field.label}</span>
                                        <select
                                            value={newMapping[field.key] ?? ''}
                                            onChange={(e) => {
                                                if (e.target.value === '') {
                                                    setNewMapping(prev => { const n = { ...prev }; delete n[field.key]; return n; });
                                                } else {
                                                    setNewMapping(prev => ({ ...prev, [field.key]: Number(e.target.value) }));
                                                }
                                            }}
                                            className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-[10px] text-zinc-200 focus:outline-none focus:border-pink-500/50"
                                        >
                                            <option value="">선택...</option>
                                            {newHeaders.map((h, idx) => (
                                                <option key={idx} value={idx}>{colIndexToLetter(idx)}: {h || '(빈 열)'}</option>
                                            ))}
                                        </select>
                                    </div>
                                ))}
                            </div>

                            {/* 보내는사람 열 (사업자명 자동입력) */}
                            <div className="mt-2 pt-2 border-t border-zinc-800">
                                <label className="text-[9px] text-violet-400 font-black uppercase tracking-widest mb-1.5 block">보내는사람 열 (사업자명 자동입력, 복수 선택 가능)</label>
                                <div className="flex flex-wrap gap-1.5">
                                    {newHeaders.map((h, idx) => {
                                        const checked = newSenderNameColumns.includes(idx);
                                        return (
                                            <button
                                                type="button"
                                                key={idx}
                                                onClick={() => setNewSenderNameColumns(prev => checked ? prev.filter(i => i !== idx) : [...prev, idx])}
                                                className={`text-[10px] px-2 py-1 rounded-lg border transition-colors ${checked ? 'bg-violet-950/40 border-violet-500/50 text-violet-300' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:border-violet-500/40'}`}
                                            >
                                                {colIndexToLetter(idx)}: {h || '(빈 열)'}
                                            </button>
                                        );
                                    })}
                                </div>
                                <p className="text-[8px] text-zinc-600 mt-1">선택한 모든 열에 다운로드 시 각 사업자명이 자동 입력됩니다. (예: 보내는사람 + 보내는사람(지정) 둘 다 선택)</p>
                            </div>

                            {/* 고정값 설정 (매핑 안 된 열) */}
                            {newHeaders.filter((_, idx) => !mappedIndices.has(idx)).length > 0 && (
                                <div className="mt-3">
                                    <label className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mb-2 block">고정값 설정 (선택)</label>
                                    <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
                                        {newHeaders.map((h, idx) => {
                                            if (mappedIndices.has(idx)) return null;
                                            return (
                                                <div key={idx} className="flex flex-col gap-1">
                                                    <span className="text-[9px] text-zinc-500 font-mono">{colIndexToLetter(idx)}: {h || '(빈 열)'}</span>
                                                    <input
                                                        value={newFixedValues[idx] || ''}
                                                        onChange={(e) => setNewFixedValues(prev => {
                                                            const next = { ...prev };
                                                            if (e.target.value) next[idx] = e.target.value;
                                                            else delete next[idx];
                                                            return next;
                                                        })}
                                                        placeholder="비워두기"
                                                        className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-[10px] text-zinc-200 focus:outline-none focus:border-pink-500/50"
                                                    />
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* 운송장양식 (택배사에서 돌아오는 파일) */}
                    <div className="border-t border-zinc-800 pt-3 mt-3">
                        <div className="flex items-center gap-2 mb-2">
                            <label className="text-[9px] text-emerald-500 font-black uppercase tracking-widest">운송장양식</label>
                            <span className="text-[8px] text-zinc-600">(택배사에서 송장번호 채워서 보내주는 파일)</span>
                        </div>
                        <label className={`flex items-center justify-center gap-2 cursor-pointer px-4 py-2.5 rounded-xl text-[10px] font-black border transition-all shadow-md ${newReturnHeaders.length > 0 ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-400' : 'bg-zinc-900/50 border-zinc-700 text-zinc-500 hover:border-emerald-500/40 hover:text-emerald-400'}`}>
                            {newReturnHeaders.length > 0 ? <CheckIcon className="w-4 h-4" /> : <ArrowUpTrayIcon className="w-4 h-4" />}
                            <span>{newReturnHeaders.length > 0 ? `${newReturnHeaders.length}개 열 감지됨` : '운송장 완료 파일 선택'}</span>
                            <input type="file" className="sr-only" accept=".xlsx,.xls" onChange={handleReturnFileUpload} />
                        </label>
                        {newReturnHeaders.length > 0 && (
                            <div className="mt-2 grid grid-cols-2 gap-2">
                                <div className="flex flex-col gap-1">
                                    <span className="text-[9px] text-emerald-400/80 font-bold">주문번호 열</span>
                                    <select
                                        value={newReturnMapping.orderNumber ?? ''}
                                        onChange={(e) => {
                                            if (e.target.value === '') {
                                                setNewReturnMapping(prev => { const n = { ...prev }; delete n.orderNumber; return n; });
                                            } else {
                                                setNewReturnMapping(prev => ({ ...prev, orderNumber: Number(e.target.value) }));
                                            }
                                        }}
                                        className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-[10px] text-zinc-200 focus:outline-none focus:border-emerald-500/50"
                                    >
                                        <option value="">선택...</option>
                                        {newReturnHeaders.map((h, idx) => (
                                            <option key={idx} value={idx}>{colIndexToLetter(idx)}: {h || '(빈 열)'}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="flex flex-col gap-1">
                                    <span className="text-[9px] text-emerald-400/80 font-bold">운송장번호 열</span>
                                    <select
                                        value={newReturnMapping.trackingNumber ?? ''}
                                        onChange={(e) => {
                                            if (e.target.value === '') {
                                                setNewReturnMapping(prev => { const n = { ...prev }; delete n.trackingNumber; return n; });
                                            } else {
                                                setNewReturnMapping(prev => ({ ...prev, trackingNumber: Number(e.target.value) }));
                                            }
                                        }}
                                        className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-[10px] text-zinc-200 focus:outline-none focus:border-emerald-500/50"
                                    >
                                        <option value="">선택...</option>
                                        {newReturnHeaders.map((h, idx) => (
                                            <option key={idx} value={idx}>{colIndexToLetter(idx)}: {h || '(빈 열)'}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="flex gap-2 justify-end">
                        <button onClick={resetForm} className="px-4 py-2 rounded-xl text-[10px] font-black text-zinc-500 hover:text-white border border-zinc-800 transition-colors">
                            취소
                        </button>
                        <button onClick={handleSaveTemplate} className="px-4 py-2 rounded-xl text-[10px] font-black bg-pink-600 hover:bg-pink-500 text-white transition-colors shadow-lg">
                            {editingId ? '수정 저장' : '저장'}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

// a업체 raw 주문명 → a업체 displayName 동기 매칭 (AI 없음)
function matchProductSync(
    rawProductName: string,
    products: Record<string, import('../types').ProductPricing>,
    groupColValue?: string
): string | null {
    const entries = Object.entries(products);
    if (entries.length === 0) return null;
    if (entries.length === 1) return entries[0][1].displayName;
    // K열 기반 사전 필터
    if (groupColValue) {
        const uIdx = groupColValue.indexOf('_');
        const pType = (uIdx !== -1 ? groupColValue.slice(uIdx + 1) : groupColValue).trim().toLowerCase();
        if (pType) {
            const typeMatched = entries.filter(([, p]) => p.siteProductName
                ? pType.includes(p.siteProductName.toLowerCase())
                : (p.displayName || '').toLowerCase().includes(pType));
            if (typeMatched.length === 1) return typeMatched[0][1].displayName;
        }
    }
    const lowerRaw = rawProductName.toLowerCase();
    // siteProductName 매칭
    const siteMatches: { dn: string; len: number }[] = [];
    for (const [, p] of entries) {
        if (p.siteProductName && lowerRaw.includes(p.siteProductName.toLowerCase()))
            siteMatches.push({ dn: p.displayName, len: p.siteProductName.length });
    }
    if (siteMatches.length > 0) return siteMatches.reduce((a, b) => b.len > a.len ? b : a).dn;
    // aliases 매칭
    let bestAlias: { dn: string; len: number } | null = null;
    for (const [, p] of entries) {
        for (const alias of (p.aliases || [])) {
            if (alias && lowerRaw.includes(alias.toLowerCase()) && (!bestAlias || alias.length > bestAlias.len))
                bestAlias = { dn: p.displayName, len: alias.length };
        }
    }
    if (bestAlias) return bestAlias.dn;
    // normalize 매칭
    const norm = (s: string) => s.toLowerCase().replace(/[★☆※,.\s]/g, '');
    const normRaw = norm(rawProductName);
    const normMatches: { dn: string; len: number }[] = [];
    for (const [, p] of entries) {
        const nd = norm(p.displayName);
        if (nd && normRaw.includes(nd)) normMatches.push({ dn: p.displayName, len: nd.length });
    }
    if (normMatches.length > 0) return normMatches.reduce((a, b) => b.len > a.len ? b : a).dn;
    return null;
}

/**
 * 각 마스터 행이 어느 업체 발주서로 라우팅되는지 동기 시뮬레이션.
 * useConsolidatedOrderConverter.processSingleCompanyFile 의 업체 라우팅 로직(1230~1273행)과 동일하게 맞춘다.
 * 반환: rows[i] → 업체명 ('' = 어느 발주서에도 안 들어감)
 */
function simulateCompanyRouting(rows: any[][], cfg: import('../types').PricingConfig): string[] {
    const norm = (s: string) => s.replace(/\s+/g, '').normalize('NFC');
    const kwMap = new Map<string, string[]>();
    Object.keys(cfg).forEach(name => kwMap.set(name, getKeywordsForCompany(name, cfg).map(norm)));
    return rows.map(row => {
        if (!row) return '';
        const rawGroup = norm(String(row[10] || ''));
        const groupVal = rawGroup || norm(String(row[11] || ''));
        // 매칭 열을 따로 지정한 업체 먼저
        const custom = matchCustomGroupColCompany(row, cfg);
        if (custom) return custom;
        let best = '';
        let bestPos = Infinity;
        if (rawGroup) {
            // K열이 있으면 등록상품명과 완전일치만 허용
            for (const [name, kws] of kwMap.entries()) {
                if (kws.some(k => rawGroup === k)) { best = name; break; }
            }
        } else {
            for (const [name, kws] of kwMap.entries()) {
                for (const k of kws) {
                    const pos = groupVal.indexOf(k);
                    if (pos !== -1 && pos < bestPos) { bestPos = pos; best = name; }
                }
            }
        }
        // K열이 비어있을 때만 전체 행 폴백
        if (!best && !rawGroup) {
            const fullRowText = norm(row.map((v: any) => String(v || '')).join(' '));
            for (const [name, kws] of kwMap.entries()) {
                for (const k of kws) {
                    const pos = fullRowText.indexOf(k);
                    if (pos !== -1 && pos < bestPos) { bestPos = pos; best = name; }
                }
            }
        }
        return best;
    });
}

/**
 * 등록상품명 교체 전/후 라우팅을 비교해, 교체로 인해 "발주서에서 빠지거나 의도치 않게 다른 업체로 옮겨가는" 행을 찾는다.
 * beforeRows/afterRows 는 같은 순서·같은 길이여야 한다 (헤더 제외).
 */
function diffRoutingLoss(
    beforeRows: any[][],
    afterRows: any[][],
    cfg: import('../types').PricingConfig,
    replacedFromK: string,
    optionColIdx: number,
): string[] {
    const before = simulateCompanyRouting(beforeRows, cfg);
    const after = simulateCompanyRouting(afterRows, cfg);
    const matchesProduct = (row: any[], company: string): boolean => {
        if (!company) return false;
        const products = (cfg[company]?.products) || {};
        if (Object.keys(products).length === 0) return false;
        const k = String(row[10] || '').trim();
        const l = String(row[11] || '').trim();
        let rawPN = `${k} ${l}`.trim();
        if (optionColIdx !== -1 && row[optionColIdx]) rawPN += ' ' + String(row[optionColIdx]).trim();
        return matchProductSync(rawPN, products, k) !== null;
    };
    const out: string[] = [];
    for (let i = 0; i < before.length; i++) {
        const row = beforeRows[i];
        const rowAfter = afterRows[i];
        if (!row) continue;
        const kBefore = String(row[10] || '').trim();
        const rname = String(row[26] || '').trim() || '이름없음';
        const onum = String(row[2] || '').trim() || '주문번호없음';
        const okBefore = !!before[i] && matchesProduct(row, before[i]);
        const okAfter = !!after[i] && !!rowAfter && matchesProduct(rowAfter, after[i]);
        if (!okBefore) continue; // 원래부터 발주서에 못 들어가던 행은 이 교체의 책임이 아님
        if (!after[i]) {
            out.push(`${rname} / ${onum} / K="${kBefore}"  → ${before[i]} 발주서에서 빠짐 (라우팅 실패)`);
        } else if (!okAfter) {
            out.push(`${rname} / ${onum} / K="${kBefore}"  → ${after[i]} 로 갔지만 품목 매칭 실패로 누락`);
        } else if (before[i] !== after[i] && kBefore !== replacedFromK) {
            out.push(`${rname} / ${onum} / K="${kBefore}"  → ${before[i]}→${after[i]} 로 이동 (교체 대상 아님)`);
        }
    }
    return out;
}

/** 선택한 차수 행에서 kFrom(K열)과 일치하는 행들이 실제로 매칭되는 a업체 품목 displayName 목록 */
function matchedFromProductList(rows: any[][], kFrom: string, fromProducts: Record<string, import('../types').ProductPricing>, optionColIdx: number): string[] {
    const set = new Set<string>();
    for (const r of rows) {
        if (!r || String(r[10] || '').trim() !== kFrom) continue;
        const rowL = String(r[11] || '').trim();
        let rpn = `${kFrom} ${rowL}`.trim();
        if (optionColIdx !== -1 && r[optionColIdx]) rpn += ' ' + String(r[optionColIdx]).trim();
        const dn = matchProductSync(rpn, fromProducts, kFrom);
        if (dn) set.add(dn);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'ko'));
}

/**
 * a업체 품목 displayName 목록 → b업체 품목 displayName 자동 매핑.
 * 업체명 토큰을 제거한 "핵심어" + kg 수치로 최적 후보를 고른다. 확신 없으면 비워둔다(수동 선택).
 */
function autoMapProducts(
    fromList: string[],
    fromCompany: string,
    toCompany: string,
    cfg: import('../types').PricingConfig,
): Record<string, string> {
    const toProducts = cfg[toCompany]?.products || {};
    const coTokens = (name: string) => [name, ...getKeywordsForCompany(name, cfg)].filter(Boolean) as string[];
    const stripCo = (s: string, name: string) => {
        let out = s;
        for (const t of coTokens(name)) if (t) out = out.split(t).join(' ');
        return out;
    };
    const kgOf = (s: string) => { const m = String(s).match(/(\d+(?:\.\d+)?)\s*kg/i); return m ? m[1].replace(/\.0$/, '') : null; };
    const core = (s: string) => s.toLowerCase().replace(/(\d+(?:\.\d+)?)\s*kg/ig, '').replace(/[^가-힣a-z0-9]/g, '');
    const out: Record<string, string> = {};
    const toEntries = Object.values(toProducts);
    for (const fromDN of fromList) {
        const fCore = core(stripCo(fromDN, fromCompany));
        const fKg = kgOf(fromDN);
        let best: string | null = null;
        let bestScore = 0;
        for (const p of toEntries) {
            const tName = p.displayName || '';
            const tCore = core(stripCo(tName, toCompany));
            const tKg = kgOf(tName);
            if (fKg && tKg && fKg !== tKg) continue; // kg 불일치 후보 제외
            let score = 0;
            if (fCore && tCore) {
                if (fCore === tCore) score = 100;
                else if (fCore.includes(tCore) || tCore.includes(fCore)) score = 50 + Math.min(fCore.length, tCore.length);
                else { const setT = new Set(tCore); score = [...new Set(fCore)].filter(c => setT.has(c)).length; }
            }
            // siteProductName이 핵심어에 포함되면 가산
            if (p.siteProductName && fCore.includes(core(p.siteProductName))) score += 15;
            if (fKg && tKg && fKg === tKg) score += 20;
            if (toEntries.length === 1) score = Math.max(score, 10);
            if (score > bestScore) { bestScore = score; best = tName; }
        }
        if (best && bestScore >= 10) out[fromDN] = best;
    }
    return out;
}

// 가구매 명단 빈 상태 알림: 여러 사업자에 동시에 발주서가 생겨도 한 번만 띄우기 위한 공용 시각
let lastEmptyFakeAlertAt = 0;

const CompanySelector: React.FC<CompanySelectorProps> = ({ pricingConfig, onConfigChange, businessId, businessDisplayName, otherBusinesses = [], platformConfigs = {}, isActive = false, isCurrent = false, onSaved, onStatusUpdate, portalId, onRegisterActions, onRegisterMasterUpload, onRegisterReset, onWorkstationReset, globalFakeOrderInput, realShipOrderNums, onGlobalFakeMatch, globalUnsentOrderInput, fakeOrderCourierRows, lotteCompanyByOrder, isPricingConfigLoaded = true, onExposeOrderRows, onLotteReserve, onHasWarnings, externalRecordRefresh }) => {
    const businessPrefix = businessId ? (getBusinessInfo(businessId)?.displayName || businessId) : '';
    const { workspace, updateField, updateSessionField: updateWorkspaceSessionField, isReady } = useDailyWorkspace(businessId);
    const depositLedger = useDepositLedger(businessId);
    const { deposits: companyDeposits } = useCompanyDeposits(businessId);
    const [sessionResults, setSessionResults] = useState<Record<string, SessionResultData> | null>(null);

    useEffect(() => {
        setSessionResults(null);
        loadSessionResults(businessId).then(setSessionResults);
    }, [businessId]);

    const handleSaveSessionResult = useCallback(async (sessionId: string, data: SessionResultData) => {
        setSessionResults(prev => ({ ...(prev || {}), [sessionId]: data }));
        try {
            await saveSessionResult(sessionId, data, businessId);
        } catch (e: any) {
            console.error('[Firestore] 세션 결과 저장 실패:', e);
            const code = String(e?.code || e?.message || '');
            if (code.includes('invalid-argument') || code.includes('longer than') || code.includes('exceeds the maximum')) {
                alert('⚠️ 정산 데이터가 너무 커서 저장되지 않았습니다. 송장 파일을 나눠서 업로드해 주세요.\n(화면에 보이는 결과·다운로드는 정상이지만 다른 기기와 동기화되지 않습니다.)');
            } else {
                alert('⚠️ Firestore 저장 실패: 정산 데이터가 저장되지 않았습니다. 네트워크 상태를 확인하거나 잠시 후 다시 시도해 주세요.\n(' + code + ')');
            }
        }
    }, [businessId]);

    const handleDeleteSessionResult = useCallback(async (sessionId: string) => {
        setSessionResults(prev => {
            if (!prev) return prev;
            const { [sessionId]: _, ...rest } = prev;
            return rest;
        });
        await deleteSessionResult(sessionId, businessId);
    }, [businessId]);
    const { courierTemplates, saveTemplates: saveCourierTemplates, fakeCourierSettings, saveFakeCourierSettings } = useCourierTemplates();

    // 새로고침 시 워크스테이션 데이터 초기화 (마운트 = 새로고침에서만 발생, 사업자 전환 시에는 display:none으로 유지)
    // 다른 탭이 이미 세션 데이터를 보유 중일 수 있으므로, 기존 데이터가 없을 때만 초기화
    const [workstationsReady, setWorkstationsReady] = useState(false);
    useEffect(() => {
        if (!isReady || workstationsReady) return;
        const writes: Promise<void>[] = [];
        if (!workspace?.sessionWorkflows || Object.keys(workspace.sessionWorkflows).length === 0) {
            writes.push(updateField('sessionWorkflows', {}));
        }
        if (!workspace?.sessionAdjustments || Object.keys(workspace.sessionAdjustments).length === 0) {
            writes.push(updateField('sessionAdjustments', {}));
        }
        if (writes.length > 0) {
            Promise.all(writes).finally(() => setWorkstationsReady(true));
        } else {
            setWorkstationsReady(true);
        }
    }, [isReady, updateField]);

    // 새로고침 시 정산요약의 추가/차감 정리.
    // 2차 이상 세션 id에는 타임스탬프가 박혀 있어(`업체-batch-2-1757...`) 새로고침 후 같은 id의 행이
    // 다시 만들어지지 않는다. 그대로 두면 "1차에 붙은 건 남고 2차에 붙은 건 화면에서 사라지는"
    // 들쭉날쭉한 상태가 되고, 사라진 항목은 기록(매출 저장)에서도 조용히 빠진다. 그래서 규칙을 정리한다.
    //  - CS접수가 만든 것(cs-adj-*, cs-reship-*): 항상 지움. CS 기록은 그대로 남아 있어 되돌리기→재확정으로 복구된다.
    //  - 손으로 넣은 것(adj-*): 그 업체를 오늘 아직 기록하지 않았으면 남기고, 이미 기록했으면 지움.
    //    기록할 때 추가/차감 금액도 매출기록에 함께 저장되므로(handleSaveToSalesHistory), 기록 후에는 역할이 끝난 값이다.
    const adjClearedRef = useRef(false);
    const workspaceAdjRef = useRef(workspace?.sessionAdjustments);
    workspaceAdjRef.current = workspace?.sessionAdjustments;
    useEffect(() => {
        if (!isReady || adjClearedRef.current || !isPricingConfigLoaded) return;
        // 정리 대상은 "로드 직후 이미 문서에 남아 있던 값"뿐이다. 비어 있다고 그냥 return하면
        // 이 effect가 무장한 채로 남아, 나중에 CS접수가 새로 만든 cs-adj-*/cs-reship-*가
        // workspace에 반영되는 순간 그것을 잔재로 오인해 지워버린다(재배송 발주서생성 직후
        // 공급가차감이 사라지던 원인). 그래서 한 번 도달하면 비어 있어도 영구히 잠근다.
        adjClearedRef.current = true;
        const all = workspace?.sessionAdjustments;
        if (!all || Object.keys(all).length === 0) return;
        const isCsMade = (a: any) => typeof a?.id === 'string' && (a.id.startsWith('cs-adj-') || a.id.startsWith('cs-reship-'));
        // 세션 id는 항상 `업체명-...` 꼴이라 접두어로 주인을 찾는다(업체명에 '-'가 있을 수 있어 긴 이름부터).
        const names = Object.keys(pricingConfig).sort((a, b) => b.length - a.length);
        (async () => {
            const recorded = new Set<string>();
            try {
                const { loadDailySales } = await import('../services/firestoreService');
                const existing = await loadDailySales(new Date().toLocaleDateString('en-CA'), businessId);
                (existing?.records || []).forEach(r => { if (r.company) recorded.add(r.company); });
            } catch { /* 조회 실패 시엔 손으로 넣은 값을 남기는 쪽(보수적)으로 동작 */ }
            for (const [sid, snapshot] of Object.entries(all)) {
                if (!Array.isArray(snapshot) || snapshot.length === 0) continue;
                // 위 await 동안 이 세션에 새 항목이 붙었을 수 있으므로, 지울 때는 최신 배열을 기준으로 한다
                const latest = workspaceAdjRef.current?.[sid];
                const list = Array.isArray(latest) ? latest : snapshot;
                const snapshotIds = new Set(snapshot.map((a: any) => a?.id));
                const company = names.find(n => sid === n || sid.startsWith(`${n}-`));
                // 업체명을 못 알아내면(업체명 변경 등) 손으로 넣은 값은 함부로 지우지 않는다
                const dropManual = company ? recorded.has(company) : false;
                // 로드 시점에 있던 항목만 정리 대상 — 그 사이 새로 추가된 것은 무조건 남긴다
                const isStale = (a: any) => snapshotIds.has(a?.id);
                const kept = list.filter(a => !isStale(a) || (!isCsMade(a) && !dropManual));
                if (kept.length === list.length) continue;
                updateWorkspaceSessionField(`sessionAdjustments.${sid}`, kept.length > 0 ? kept : deleteField());
                // 발주행(CompanyWorkstationRow)은 자식이라 이 정리보다 먼저 workspace 값을 읽어간다.
                // 키를 지우면 그쪽 동기화 조건(키 존재)이 깨져 화면에만 옛 항목이 남으므로, 결과 배열을
                // 이벤트로 실어 보내 해당 세션 행이 강제로 맞추게 한다.
                window.dispatchEvent(new CustomEvent(WORKSPACE_ADJUSTMENT_EVENT, {
                    detail: { businessId, sessionId: sid, adjustments: kept },
                }));
            }
        })();
    }, [isReady, workspace, updateWorkspaceSessionField, businessId, pricingConfig, isPricingConfigLoaded]);

    const [companySessions, setCompanySessions] = useState<Record<string, SessionData[]>>(() => {
        const initial: Record<string, SessionData[]> = {};
        Object.keys(pricingConfig).forEach(name => {
            initial[name] = [{ id: `${name}-1`, companyName: name, round: 1 }];
        });
        return initial;
    });
    // 오늘 업체별 세션(차수) 목록을 workspace에 기록 — 다른 탭(매출현황 CS 등)에서
    // "그 업체의 오늘 마지막 차수 세션"을 찾아 sessionAdjustments에 반영할 때 참조하기 위함
    useEffect(() => {
        if (!isReady) return;
        const registry: Record<string, { id: string; round: number }[]> = {};
        Object.entries(companySessions).forEach(([name, sessions]) => {
            registry[name] = (sessions as SessionData[]).map(s => ({ id: s.id, round: s.round }));
        });
        updateField('companySessionRounds', registry);
    }, [companySessions, isReady, updateField]);

    // 세션(회사+차수)별 "행 추가" 함수 등록소 — 통합CS 패널의 재배송 발주 추가 요청을 특정 차수로 전달할 때 사용
    const appendRowFnsRef = useRef<Record<string, (mo: ManualOrder) => Promise<{ amount: number; label: string }>>>({});
    // 세션(회사+차수)별 "추가/차감 항목 추가" 함수 등록소 — CS 재배송 공급가차감은 항상 1차수 쪽에 넣어 눈에 잘 띄게 한다
    const addAdjustmentFnsRef = useRef<Record<string, (amount: number, label: string, csRecordId?: string) => void>>({});
    // 세션별 "재배송 행 제거" 함수 등록소 — CS를 대기로 되돌릴 때 그 CS로 붙은 행을 걷어낸다
    const removeReshipRowFnsRef = useRef<Record<string, (csRecordId: string) => boolean>>({});
    // 주소변경: 세션마다 '이미 만든 발주서 주소 고치기' 함수
    const patchAddressFnsRef = useRef<Record<string, (change: AddressChange) => number>>({});
    const generateManualFnsRef = useRef<Record<string, (orderId: string) => void>>({});

    const [workstationResetKey, setWorkstationResetKey] = useState(0);

    const [vendorFiles, setVendorFiles] = useState<Record<string, File[]>>({});
    const [totalsMap, setTotalsMap] = useState<Record<string, number>>({});
    const [excludedCountsMap, setExcludedCountsMap] = useState<Record<string, number>>({});
    const [allExcludedDetails, setAllExcludedDetails] = useState<Record<string, ExcludedOrder[]>>({});
    const [allOrderRows, setAllOrderRows] = useState<Record<string, any[][]>>({});
    const [allOrderItems, setAllOrderItems] = useState<Record<string, { registeredProductName: string; registeredOptionName: string; matchedProductKey: string; qty: number; recipientName: string; orderNumber: string; bundleNumber: string }[]>>({});
    // 세션(회사+차수)별 업로드 파일명에서 추출한 시간 라벨(예: "8시") — 공통 업로드 패널의 차수 배지에 표시.
    // Firestore(sessionResults[id].timeLabel)에도 함께 저장해 새로고침/다른 PC에서도 유지된다.
    const [sessionTimeLabels, setSessionTimeLabels] = useState<Record<string, string>>({});
    const [allInvoiceRows, setAllInvoiceRows] = useState<Record<string, any[][]>>({});
    const [allUploadInvoiceRows, setAllUploadInvoiceRows] = useState<Record<string, any[][]>>({});
    const [allHeaders, setAllHeaders] = useState<Record<string, any[]>>({});
    const [allSummaries, setAllSummaries] = useState<Record<string, string>>({});
    const [allItemSummaries, setAllItemSummaries] = useState<Record<string, Record<string, { count: number; totalPrice: number }>>>({});
    const [checkedCompanies, setCheckedCompanies] = useState<Set<string>>(new Set());
    const [workDate, setWorkDate] = useState<string>(new Date().toLocaleDateString('en-CA'));
    // 발주기록(이미 발주한 주문) — 마스터 누락 검사에서 빼려고 구독
    const [sentBatches, setSentBatches] = useState<SentBatch[]>([]);
    useEffect(() => subscribeSentBatches(setSentBatches), []);
    // 매출 기록 저장/조회에 실제로 쓰이는 날짜: 마스터 파일명에 날짜가 있으면 그걸 우선하고, 없으면 작업날짜(workDate)를 사용
    const resolveRecordDate = useCallback((baseDate: string, file: File | null): string => {
        if (!file) return baseDate;
        const fname = file.name;
        const fullMatch = fname.match(/(\d{4})-(\d{2})-(\d{2})/);
        if (fullMatch) return `${fullMatch[1]}-${fullMatch[2]}-${fullMatch[3]}`;
        const shortMatch = fname.match(/(\d{2})(\d{2})/);
        if (shortMatch) {
            const mm = parseInt(shortMatch[1]);
            const dd = parseInt(shortMatch[2]);
            if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
                return `${new Date(baseDate).getFullYear()}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
            }
        }
        return baseDate;
    }, []);
    // 업로드 파일명에서 시간 라벨 추출 (예: "2026-08-25 [원본 8시] 쿠팡.xlsx" → "8시")
    const extractTimeLabelFromFileName = (fname: string): string | undefined => {
        // macOS에서 넘어오는 파일명이 유니코드 분해형(NFD)일 수 있어("시"가 자모로 분리됨) 정규화 후 매칭
        const match = fname.normalize('NFC').match(/(\d{1,2}시(?:\s?\d{1,2}분)?)/);
        return match ? match[1].replace(/\s+/g, '') : undefined;
    };
    // 불 켜기/끄기: 세션별 미다운로드 추적
    const [orderLitSessions, setOrderLitSessions] = useState<Set<string>>(new Set());
    const [invoiceLitSessions, setInvoiceLitSessions] = useState<Set<string>>(new Set());
    const [batchInvoiceLit, setBatchInvoiceLit] = useState<Set<string>>(new Set()); // 업체명
    const [mergedDownloadedCompanies, setMergedDownloadedCompanies] = useState<Set<string>>(new Set());
    const [closedCompanies, setClosedCompanies] = useState<Set<string>>(new Set());
    const [recordedCompanies, setRecordedCompanies] = useState<Set<string>>(new Set());
    const [companyOverrides, setCompanyOverrides] = useState<Record<string, { deposit?: number; margin?: number }>>({});
    const [editingCell, setEditingCell] = useState<{ company: string; field: 'deposit' | 'margin' } | null>(null);
    const [editingValue, setEditingValue] = useState('');
    const [showDepositModal, setShowDepositModal] = useState(false);
    const [depositBaseRows, setDepositBaseRows] = useState<any[][]>([]);
    const [depositExtraRows, setDepositExtraRows] = useState<{ bankName: string; accountNumber: string; amount: string; label: string }[]>([]);

    // 워크스테이션 초기화 공통 로직
    // 추가/차감 내역(sessionAdjustments)은 수동발주/수동입금내역과 마찬가지로 워크스테이션 초기화 대상이 아니다.
    // 삭제는 오직 목록의 개별 삭제 버튼(removeAdj)으로만 가능하다.
    const doResetWorkstation = useCallback(() => {
        setSessionResults(null);
        Promise.all([
            clearSessionResults(businessId),
            updateField('sessionSummary', {}),
            updateField('sessionWorkflows', {}),
        ]);
        setTotalsMap({});
        setExcludedCountsMap({});
        setAllExcludedDetails({});
        setAllOrderRows({});
        setAllRowOrderNumbers({});
        setAllRowPricing({});
        setAllInvoiceRows({});
        setOrderLitSessions(new Set());
        setInvoiceLitSessions(new Set());
        setBatchInvoiceLit(new Set());
        setAllUploadInvoiceRows({});
        setAllHeaders({});
        setAllSummaries({});
        setAllItemSummaries({});
        setAllOrderItems({});
        setAllRegisteredNames({});
        setAllPreConsolidationByGroup({});
        setCompanyOverrides({});
        clearMasterRef.current();
        onWorkstationReset?.();
    }, [updateField, onWorkstationReset]);

    const onRegisterResetRef = useRef(onRegisterReset);
    onRegisterResetRef.current = onRegisterReset;
    const doResetWorkstationRef = useRef(doResetWorkstation);
    doResetWorkstationRef.current = doResetWorkstation;
    useEffect(() => {
        onRegisterResetRef.current?.(() => doResetWorkstationRef.current());
    // 마운트 시 1회만 실행 - ref로 최신 함수 유지
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 워크스테이션 수동 초기화 함수
    const handleResetWorkstations = useCallback(() => {
        if (!window.confirm('워크스테이션 데이터(처리결과/진행상황)를 초기화할까요?\n(추가/차감 내역은 삭제되지 않습니다)')) return;
        doResetWorkstation();
    }, [doResetWorkstation]);

    const [masterOrderFile, setMasterOrderFile] = useState<File | null>(null);
    const masterOrderFileRef = useRef<File | null>(null); // React 재렌더 전에도 getNextRound가 최신값 읽도록 동기 추적
    // 예수금(예치금): 업체별로 "오늘 정산 반영 직전"의 남은 잔액 계산 (정산요약 카드에 표시)
    const depositRecordDate = resolveRecordDate(workDate, masterOrderFile);
    const depositInfoByCompany = useMemo(() => {
        const out: Record<string, ReturnType<typeof buildDepositInfo>> = {};
        Object.keys(pricingConfig).forEach(company => {
            if (pricingConfig[company]?.depositDisabled) return; // 예치금 사용 안 함
            const list = companyDeposits[company] ?? pricingConfig[company]?.deposits;
            const info = buildDepositInfo(list, depositLedger, company, depositRecordDate);
            if (info) out[company] = info;
        });
        return out;
    }, [pricingConfig, companyDeposits, depositLedger, depositRecordDate]);
    const [masterOrderData, setMasterOrderData] = useState<any[][] | null>(null);
    // 1차 주문서(상품준비중 전체)에 없는 기록 주문 = 송장 붙음 → 발주기록에서 정리
    useEffect(() => {
        if (!businessId || !masterOrderData || masterOrderData.length < 2) return;
        const nums = new Set<string>();
        for (let i = 1; i < masterOrderData.length; i++) {
            const n = String(masterOrderData[i]?.[2] || '').trim();
            if (n) nums.add(n);
        }
        pruneShipped(businessId, workDate, nums);
    }, [businessId, masterOrderData, workDate]);
    const [fakeMasterOrderFile, setFakeMasterOrderFile] = useState<File | null>(null);
    const [fakeMasterOrderData, setFakeMasterOrderData] = useState<any[][] | null>(null);
    const [detectedCompanies, setDetectedCompanies] = useState<Set<string>>(new Set());
    const [batchFiles, setBatchFiles] = useState<Record<string, File>>({});
    const [batchExpectedCounts, setBatchExpectedCounts] = useState<Record<string, number>>({});
    const [batchMasterRows, setBatchMasterRows] = useState<Record<string, any[][]>>({});
    const [batchPlatforms, setBatchPlatforms] = useState<Record<string, string>>({}); // sessionId → 플랫폼명
    // React state 재렌더 대기 없이 즉시 갱신되는 배치 차수 카운터
    const nextBatchRoundRef = useRef(0);
    const batchFileInputRef = useRef<HTMLInputElement>(null);
    const fakeMasterFileInputRef = useRef<HTMLInputElement>(null);
    // 멀티 플랫폼: 업로드된 플랫폼 목록 + 건수
    const [uploadedPlatforms, setUploadedPlatforms] = useState<{ name: string; count: number }[]>([]);
    // 행별 출처 플랫폼 (인덱스 = masterOrderData 행 인덱스, 값 = 플랫폼 이름 또는 null=쿠팡)
    const [rowPlatformSources, setRowPlatformSources] = useState<(string | null)[]>([]);
    // 등록상품명 교체 (K열 + L열 품목명 매칭)
    const [kReplaceFrom, setKReplaceFrom] = useState('');
    const [kReplaceFromCompany, setKReplaceFromCompany] = useState(''); // kReplaceFrom이 속한 업체
    const [kReplaceTo, setKReplaceTo] = useState('');
    const [kReplaceToCompany, setKReplaceToCompany] = useState('');
    const [kReplaceProductMap, setKReplaceProductMap] = useState<Record<string, string>>({}); // a업체 displayName → b업체 displayName
    const [kReplaceHistory, setKReplaceHistory] = useState<{ from: string; to: string; productMap?: Record<string, string> }[]>([]);
    const [kReplaceRound, setKReplaceRound] = useState<number | null>(null); // null=1차수(마스터), n=n차 batch
    // 첫 등록상품명 교체 직전의 1차 마스터 스냅샷 — "원본으로 되돌리기"용.
    // 교체는 L열(상품명)을 파괴적으로 덮어쓰므로, 이 스냅샷 없이는 되돌릴 방법이 없다.
    const [kReplaceUndoSnapshot, setKReplaceUndoSnapshot] = useState<{
        file: File; data: any[][]; platformSources: (string | null)[]; platforms: { name: string; count: number }[];
    } | null>(null);

    // rowPlatformSources + masterOrderData → 주문번호→플랫폼 Map 생성
    const orderPlatformMap = useMemo(() => {
        const map = new Map<string, string>();
        if (!masterOrderData || rowPlatformSources.length === 0) return map;
        for (let i = 1; i < masterOrderData.length; i++) {
            const platform = rowPlatformSources[i];
            if (!platform) continue; // null = 쿠팡(기본) → Map에 안 넣음
            const orderNum = String(masterOrderData[i]?.[2] || '').trim();
            if (orderNum) map.set(orderNum.replace(/[^A-Z0-9]/gi, '').toUpperCase(), platform);
        }
        return map;
    }, [masterOrderData, rowPlatformSources]);

    const [isBulkMode, setIsBulkMode] = useState(false);
    const [bulkText, setBulkText] = useState('');

    const [manualOrders, setManualOrders] = useState<ManualOrder[]>([]);
    const [manualLogOpen, setManualLogOpen] = useState(false);
    const [selectedManualOrderIds, setSelectedManualOrderIds] = useState<Set<string>>(new Set());
    const lastWrittenManualOrdersRef = useRef('[]');

    // 빠른 수령자 Firestore 관리
    const [quickRecipients, setQuickRecipients] = useState<QuickRecipientData[]>([]);
    const [showAddRecipient, setShowAddRecipient] = useState(false);
    const [newRecipient, setNewRecipient] = useState({ name: '', phone: '', address: '' });
    useEffect(() => {
        loadQuickRecipients(businessId).then(setQuickRecipients);
    }, [businessId]);

    // 다른 사업자의 빠른 수령자 목록 가져오기
    const [showImportRecipient, setShowImportRecipient] = useState(false);
    const [importBusinessId, setImportBusinessId] = useState('');
    const [importRecipients, setImportRecipients] = useState<QuickRecipientData[]>([]);
    const [importSearch, setImportSearch] = useState('');
    useEffect(() => {
        if (!importBusinessId) { setImportRecipients([]); return; }
        loadQuickRecipients(importBusinessId).then(setImportRecipients);
    }, [importBusinessId]);
    const filteredImportRecipients = useMemo(() => {
        const q = importSearch.trim();
        if (!q) return importRecipients;
        return importRecipients.filter(p => p.name.includes(q) || p.phone.includes(q));
    }, [importRecipients, importSearch]);
    const handleAddToQuickRecipients = (p: QuickRecipientData) => {
        if (quickRecipients.some(r => r.name === p.name)) return;
        const updated = [...quickRecipients, p];
        setQuickRecipients(updated);
        saveQuickRecipients(updated, businessId);
    };

    // 업체 순서 관리
    const [companyOrder, setCompanyOrder] = useState<string[]>([]);
    const lastWrittenCompanyOrderRef = useRef('[]');
    const [firestoreOrderLoaded, setFirestoreOrderLoaded] = useState(false);

    // 구분선 색상
    const [dividerColors, setDividerColors] = useState<Record<string, string>>({});
    const lastWrittenDividerColorsRef = useRef('{}');

    // 업체 순서 Firestore 로드 (최초 1회)
    useEffect(() => {
        setFirestoreOrderLoaded(false);
        Promise.all([
            loadCompanyOrder(businessId),
            loadDividerColors(businessId),
        ]).then(([order, colors]) => {
            setFirestoreOrderLoaded(true);
            const str = JSON.stringify(order);
            if (str !== lastWrittenCompanyOrderRef.current) {
                setCompanyOrder(order);
                lastWrittenCompanyOrderRef.current = str;
            }
            setDividerColors(colors);
            lastWrittenDividerColorsRef.current = JSON.stringify(colors);
        });
    }, [businessId]);

    // 업체 순서 변경 → Firestore에 저장 (Firestore 로드 완료 후에만)
    useEffect(() => {
        if (!firestoreOrderLoaded) return;
        // pricingConfig 로딩 전에 실행되면 모든 업체가 "삭제됨"으로 오인식되어 순서가 리셋됨
        if (!isPricingConfigLoaded) return;
        const companies = Object.keys(pricingConfig);
        if (companyOrder.length === 0) {
            // Firestore에 저장된 순서가 없으면 기본 순서 생성
            if (companies.length === 0) return;
            const ordered = [...companies].sort((a, b) => {
                const indexA = DEFAULT_PREFERRED_ORDER.indexOf(a);
                const indexB = DEFAULT_PREFERRED_ORDER.indexOf(b);
                if (indexA !== -1 && indexB !== -1) return indexA - indexB;
                if (indexA !== -1) return -1;
                if (indexB !== -1) return 1;
                return a.localeCompare(b);
            });
            console.log(`[CompanyOrder:${businessId}] 기본 순서 생성:`, ordered.slice(0, 5));
            setCompanyOrder(ordered);
            lastWrittenCompanyOrderRef.current = JSON.stringify(ordered);
            saveCompanyOrder(ordered, businessId).catch(e => console.error('[Firestore] 업체 순서 저장 실패:', e));
            return;
        }
        // 새로 추가된 업체를 companyOrder에 자동 반영 (드래그 가능하도록, 구분선 항목 보존)
        const newCompanies = companies.filter(c => !companyOrder.includes(c));
        const removedCompanies = companyOrder.filter(c => !isDivider(c) && !companies.includes(c));
        if (newCompanies.length > 0 || removedCompanies.length > 0) {
            const updated = [
                ...companyOrder.filter(c => isDivider(c) || companies.includes(c)),
                ...newCompanies,
            ];
            console.log(`[CompanyOrder:${businessId}] 업체 추가/제거 동기화: new=${newCompanies} removed=${removedCompanies} → 결과:`, updated.slice(0, 5));
            setCompanyOrder(updated);
            lastWrittenCompanyOrderRef.current = JSON.stringify(updated);
            saveCompanyOrder(updated, businessId).catch(e => console.error('[Firestore] 업체 순서 저장 실패:', e));
            return;
        }
        const currentStr = JSON.stringify(companyOrder);
        if (currentStr === lastWrittenCompanyOrderRef.current) return;
        console.log(`[CompanyOrder:${businessId}] 드래그 순서 저장:`, companyOrder.slice(0, 5));
        lastWrittenCompanyOrderRef.current = currentStr;
        saveCompanyOrder(companyOrder, businessId).catch(e => console.error('[Firestore] 업체 순서 저장 실패:', e));
    }, [companyOrder, pricingConfig, businessId, firestoreOrderLoaded, isPricingConfigLoaded]);

    // pricingConfig에 새 업체 추가 시 companySessions에 자동 반영 (새로고침 없이 실시간 반영)
    useEffect(() => {
        const configCompanies = Object.keys(pricingConfig);
        const sessionCompanies = Object.keys(companySessions);
        const newCompanies = configCompanies.filter(c => !sessionCompanies.includes(c));
        if (newCompanies.length > 0) {
            setCompanySessions(prev => {
                const next = { ...prev };
                newCompanies.forEach(name => {
                    next[name] = [{ id: `${name}-1`, companyName: name, round: 1 }];
                });
                return next;
            });
        }
    }, [pricingConfig, companySessions]);

    // pricingConfig 변경 시 detectedCompanies 재계산 (마스터 파일이 이미 업로드된 상태에서 새 업체 키워드 반영)
    useEffect(() => {
        if (!masterOrderData || masterOrderData.length < 2) return;
        const groupColIdx = 10;
        const companiesInFile = new Set<string>();
        const companyKeywordsMap = new Map<string, string[]>();
        Object.keys(pricingConfig).forEach(name => companyKeywordsMap.set(name, getKeywordsForCompany(name, pricingConfig)));
        for (let i = 1; i < masterOrderData.length; i++) {
            const rawVal = String(masterOrderData[i]?.[groupColIdx] || '');
            const groupVal = rawVal.replace(/\s+/g, '').normalize('NFC');
            const customCompany = matchCustomGroupColCompany(masterOrderData[i], pricingConfig);
            if (customCompany) { companiesInFile.add(customCompany); continue; }
            if (!groupVal) continue;
            let bestCompany = '';
            let bestPos = Infinity;
            for (const [name, keywords] of companyKeywordsMap.entries()) {
                for (const k of keywords) {
                    const pos = groupVal.indexOf(k.replace(/\s+/g, '').normalize('NFC'));
                    if (pos !== -1 && pos < bestPos) {
                        bestPos = pos;
                        bestCompany = name;
                    }
                }
            }
            if (bestCompany) companiesInFile.add(bestCompany);
        }
        // 기존 detectedCompanies와 다를 때만 업데이트
        setDetectedCompanies(prev => {
            const prevArr = [...prev].sort().join(',');
            const newArr = [...companiesInFile].sort().join(',');
            return prevArr === newArr ? prev : companiesInFile;
        });
    }, [pricingConfig, masterOrderData]);

    // 기록된 업체를 Firestore에서 로드하여 recordedCompanies 초기화
    // 작업날짜(workDate)나 마스터 파일명에서 파싱된 날짜가 바뀌면 그 날짜 기준으로 다시 로드해야
    // 기록 버튼의 on/off 표시가 실제 저장 위치(recordDate)와 어긋나지 않는다.
    useEffect(() => {
        const recordDate = resolveRecordDate(workDate, masterOrderFile);
        let cancelled = false;
        import('../services/firestoreService').then(({ loadDailySales }) => {
            loadDailySales(recordDate, businessId).then(existing => {
                if (cancelled) return;
                // 매출현황(SalesTracker)은 records 필드만 읽으므로, 배지도 records 기준으로만 켠다.
                // (companyOrderRows/depositRecords만 있고 records가 없으면 매출현황엔 안 보이므로 배지도 꺼야 함)
                const companies = new Set<string>();
                if (existing) {
                    (existing.records || []).forEach(r => { if (r.company) companies.add(r.company); });
                }
                setRecordedCompanies(companies);
            }).catch(() => {});
        });
        return () => { cancelled = true; };
    // externalRecordRefresh: 매출현황 등 다른 화면에서 기록을 지우거나 저장했을 때도 재조회
    }, [businessId, workDate, masterOrderFile, resolveRecordDate, externalRecordRefresh?.n]);

    // 수동발주 실시간 구독 (다른 PC에서 추가/삭제해도 즉시 반영)
    const knownManualOrderIdsRef = useRef<Set<string>>(new Set());
    useEffect(() => {
        knownManualOrderIdsRef.current = new Set();
        const unsubscribe = subscribeManualOrders((orders) => {
            const str = JSON.stringify(orders);
            if (str === lastWrittenManualOrdersRef.current) return; // 자신이 방금 저장한 echo는 무시
            lastWrittenManualOrdersRef.current = str;
            const typedOrders = orders as ManualOrder[];
            setManualOrders(typedOrders);
            const newIds = new Set(typedOrders.map(o => o.id));
            const knownIds = knownManualOrderIdsRef.current;
            setSelectedManualOrderIds(prev => {
                const next = new Set<string>();
                newIds.forEach(id => { if (prev.has(id) || !knownIds.has(id)) next.add(id); });
                return next;
            });
            knownManualOrderIdsRef.current = newIds;
        }, businessId);
        return unsubscribe;
    }, [businessId]);

    // 수동발주 변경 → Firestore에 저장
    const isInitialManualOrdersLoad = useRef(true);
    /** 다음 저장 때 빠진 건에 적을 까닭 (비우면 '목록에서 빠짐') */
    const manualRemoveReasonRef = useRef('');
    useEffect(() => {
        if (isInitialManualOrdersLoad.current) { isInitialManualOrdersLoad.current = false; return; }
        const currentStr = JSON.stringify(manualOrders);
        if (currentStr === lastWrittenManualOrdersRef.current) return;
        let prevOrders: ManualOrder[] = [];
        try { prevOrders = JSON.parse(lastWrittenManualOrdersRef.current || '[]'); } catch { /* 처음 */ }
        lastWrittenManualOrdersRef.current = currentStr;
        // 건별 기록: 등록·수정·빠짐을 따로 남긴다(대기 목록은 통째로 덮어써서 빠진 기록이 안 남으니까)
        logManualOrderChanges(prevOrders, manualOrders, businessId, manualRemoveReasonRef.current);
        manualRemoveReasonRef.current = '';
        saveManualOrders(manualOrders, businessId).catch(e => console.error('[Firestore] 수동발주 저장 실패:', e));
    }, [manualOrders, businessId]);


    const [manualInput, setManualInput] = useState({
        companyName: '', recipientName: '', phone: '', address: '', memo: ''
    });
    const [manualSelectedProducts, setManualSelectedProducts] = useState<{ productKey: string, productName: string, qty: string }[]>([]);
    const [editingOrderId, setEditingOrderId] = useState<string | null>(null);


    const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(new Set());
    const [showSelectedSummaryModal, setShowSelectedSummaryModal] = useState(false);

    const [fakeOrderInput, setFakeOrderInput] = useState(() => loadFakeInput(businessId));
    const effectiveFakeInput = globalFakeOrderInput?.trim() ? globalFakeOrderInput : fakeOrderInput;
    // 실배(사업자_이름_주문번호_실배): 실제로 배송되는 가구매. 발주서·정산요약엔 그대로 두고, 매출현황 마진·마진시트·순마진에서만 뺀다.
    // 기록/다운로드 함수가 useCallback 안에 있어도 최신 명단을 보도록 ref로 읽는다.
    const realShipSetRef = useRef<Set<string>>(new Set());
    realShipSetRef.current = useMemo(
        () => new Set((realShipOrderNums || []).map(n => n.replace(/[^A-Z0-9]/gi, '').toUpperCase()).filter(Boolean)),
        [realShipOrderNums]
    );
    const isRealShipItem = (item: { orderNumber?: string; bundleNumber?: string }) => {
        const set = realShipSetRef.current;
        if (set.size === 0) return false;
        const norm = (v?: string) => String(v || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
        return set.has(norm(item.orderNumber)) || set.has(norm(item.bundleNumber));
    };
    const [unsentOrderInput, setUnsentOrderInput] = useState('');
    const effectiveUnsentInput = globalUnsentOrderInput?.trim() ? globalUnsentOrderInput : unsentOrderInput;
    // 단골 대신 보내기로 다른 사업자가 보낼 주문 — 미발송처럼 이 사업자 발주서에서 뺀다
    const [regularRedirectedInput, setRegularRedirectedInput] = useState('');
    const [showFakeDetail, setShowFakeDetail] = useState(false);
    const [showUnmatchedFakeAlert, setShowUnmatchedFakeAlert] = useState(false);
    const [showEmptyFakeAlert, setShowEmptyFakeAlert] = useState(false);
    const effectiveFakeInputRef = useRef(effectiveFakeInput);
    effectiveFakeInputRef.current = effectiveFakeInput;

    const [courierFiles, setCourierFiles] = useState<Record<string, File>>({});
    const [courierResults, setCourierResults] = useState<Record<string, { matched: number; total: number; notFound: string[] }>>({});
    const [courierMatchedRows, setCourierMatchedRows] = useState<Record<string, any[][]>>({});
    const [showTemplateManager, setShowTemplateManager] = useState(false);
    const [showFakeCourierSettings, setShowFakeCourierSettings] = useState(false);

    const [manualTransfers, setManualTransfers] = useState<ManualTransfer[]>([]);

    const [newTransfer, setNewTransfer] = useState({ label: '', bankName: '', accountNumber: '', amount: '' });

    // 드래그앤드롭 센서 설정
    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        })
    );

    // 업체 순서 정렬 함수
    const sortCompanies = useCallback((companies: string[]) => {
        if (companyOrder.length === 0) return companies;
        return companies.sort((a, b) => {
            const indexA = companyOrder.indexOf(a);
            const indexB = companyOrder.indexOf(b);
            if (indexA !== -1 && indexB !== -1) return indexA - indexB;
            if (indexA !== -1) return -1;
            if (indexB !== -1) return 1;
            return a.localeCompare(b);
        });
    }, [companyOrder]);

    // 드래그 종료 핸들러
    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;

        if (!over || active.id === over.id) return;

        setCompanyOrder((items) => {
            const oldIndex = items.indexOf(active.id as string);
            const newIndex = items.indexOf(over.id as string);

            return arrayMove(items, oldIndex, newIndex);
        });
    };

    // 구분선 추가/수정/삭제/색상
    const handleAddDivider = () => {
        setCompanyOrder(prev => [...prev, makeDividerId('구분선')]);
    };
    const handleChangeDividerLabel = (oldId: string, newLabel: string) => {
        const m = oldId.match(/^__div:(.*):(\d+)$/);
        if (!m) return;
        const newId = `__div:${newLabel}:${m[2]}`;
        setCompanyOrder(prev => prev.map(id => id === oldId ? newId : id));
        setDividerColors(prev => {
            if (!(oldId in prev)) return prev;
            const next = { ...prev, [newId]: prev[oldId] };
            delete next[oldId];
            return next;
        });
    };
    const handleDeleteDivider = (id: string) => {
        setCompanyOrder(prev => prev.filter(item => item !== id));
        setDividerColors(prev => { const next = { ...prev }; delete next[id]; return next; });
    };
    const handleChangeDividerColor = (id: string, colorKey: string) => {
        setDividerColors(prev => {
            const next = colorKey === 'none' ? { ...prev } : { ...prev, [id]: colorKey };
            if (colorKey === 'none') delete next[id];
            return next;
        });
    };

    // dividerColors 변경 → Firestore 저장
    useEffect(() => {
        if (!firestoreOrderLoaded) return;
        const currentStr = JSON.stringify(dividerColors);
        if (currentStr === lastWrittenDividerColorsRef.current) return;
        lastWrittenDividerColorsRef.current = currentStr;
        saveDividerColors(dividerColors, businessId).catch(e => console.error('[Firestore] dividerColors 저장 실패:', e));
    }, [dividerColors, businessId, firestoreOrderLoaded]);


    // 비용(지출내역) 관리
    const EXPENSE_CATEGORIES = ['임대료', '통신비', '소모품비', '물류비', '마케팅', '식비', '기타', '이자'];
    const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
    const [newExpense, setNewExpense] = useState({ category: '물류비', amount: '', description: '', bankName: '', accountNumber: '' });

    // 품목별관리
    const [returns, setReturns] = useState<ReturnRecord[]>([]);
    const [itemType, setItemType] = useState<'반품' | '광고비' | '슬롯'>('반품');
    const [returnCompany, setReturnCompany] = useState('');
    const [returnRegisteredName, setReturnRegisteredName] = useState('');
    const [returnProductKey, setReturnProductKey] = useState('');
    const [returnCount, setReturnCount] = useState('1');
    const [returnMemo, setReturnMemo] = useState('');
    const [returnBankName, setReturnBankName] = useState('');
    const [returnAccountNumber, setReturnAccountNumber] = useState('');
    const [returnOrderDate, setReturnOrderDate] = useState(() => new Date().toLocaleDateString('en-CA'));
    const returnRegisteredNames = useMemo(() => {
        if (!returnCompany || !pricingConfig[returnCompany]) return [];
        return (pricingConfig[returnCompany] as any).keywords || [];
    }, [returnCompany, pricingConfig]);
    const returnProducts = useMemo(() => {
        if (!returnCompany || !returnRegisteredName || !pricingConfig[returnCompany]) return [];
        return Object.entries((pricingConfig[returnCompany] as any).products || {}).map(([key, p]: [string, any]) => ({
            key, name: p.orderFormName || p.displayName, margin: p.margin || 0,
        }));
    }, [returnCompany, returnRegisteredName, pricingConfig]);
    const selectedReturnMargin = useMemo(() => {
        const p = returnProducts.find(p => p.key === returnProductKey);
        return p ? p.margin : 0;
    }, [returnProducts, returnProductKey]);
    const filteredReturns = useMemo(() => returns.filter(r => (r.type || '반품') === itemType), [returns, itemType]);
    const [returnDirectAmount, setReturnDirectAmount] = useState('');
    const [returnDirectName, setReturnDirectName] = useState('');
    useEffect(() => {
        setReturnRegisteredName('');
        setReturnProductKey('');
        setReturnDirectAmount('');
        setReturnDirectName('');
        setReturnMemo('');
        setReturnBankName('');
        setReturnAccountNumber('');
    }, [itemType]);

    // Firestore 동기화 - 값 비교로 에코 방지
    const lastWrittenFakeRef = useRef('');
    const lastWrittenUnsentRef = useRef('');
    const lastWrittenTransfersRef = useRef('[]');
    const lastWrittenExpensesRef = useRef('[]');
    // 저장 중 구독 업데이트 차단 (stale snapshot이 로컬 변경을 덮어쓰는 것 방지)
    const savingFieldsUntil = useRef<Record<string, number>>({});
    // isReady를 ref로 관리하여 save effect의 dependency에서 제외 (race condition 방지)
    const isReadyRef = useRef(false);
    useEffect(() => { isReadyRef.current = isReady; }, [isReady]);

    useEffect(() => {
        if (!workspace) return;
        const now = Date.now();
        if (workspace.fakeOrderInput !== undefined && workspace.fakeOrderInput !== lastWrittenFakeRef.current) {
            if (now >= (savingFieldsUntil.current['fakeOrderInput'] || 0)) {
                setFakeOrderInput(workspace.fakeOrderInput);
                lastWrittenFakeRef.current = workspace.fakeOrderInput;
            }
        }
        if (workspace.unsentOrderInput !== undefined && workspace.unsentOrderInput !== lastWrittenUnsentRef.current) {
            if (now >= (savingFieldsUntil.current['unsentOrderInput'] || 0)) {
                setUnsentOrderInput(workspace.unsentOrderInput);
                lastWrittenUnsentRef.current = workspace.unsentOrderInput;
            }
        }
        if (workspace.manualTransfers !== undefined) {
            if (now >= (savingFieldsUntil.current['manualTransfers'] || 0)) {
                const wsStr = JSON.stringify(workspace.manualTransfers);
                if (wsStr !== lastWrittenTransfersRef.current) {
                    setManualTransfers(workspace.manualTransfers);
                    lastWrittenTransfersRef.current = wsStr;
                }
            }
        }
        if (workspace.expenses !== undefined) {
            if (now >= (savingFieldsUntil.current['expenses'] || 0)) {
                const wsStr = JSON.stringify(workspace.expenses);
                if (wsStr !== lastWrittenExpensesRef.current) {
                    setExpenses(workspace.expenses);
                    lastWrittenExpensesRef.current = wsStr;
                }
            }
        }
    }, [workspace]);

    // fakeOrderInput 변경 → Firestore에 debounce로 저장
    const fakeOrderDebounceRef = useRef<ReturnType<typeof setTimeout>>();
    useEffect(() => {
        if (!isReadyRef.current) return;
        if (fakeOrderInput === lastWrittenFakeRef.current) return;
        if (fakeOrderDebounceRef.current) clearTimeout(fakeOrderDebounceRef.current);
        fakeOrderDebounceRef.current = setTimeout(() => {
            savingFieldsUntil.current['fakeOrderInput'] = Date.now() + 30000;
            lastWrittenFakeRef.current = fakeOrderInput;
            updateField('fakeOrderInput', fakeOrderInput)
                .then(() => { setTimeout(() => { savingFieldsUntil.current['fakeOrderInput'] = 0; }, 1500); })
                .catch(e => { savingFieldsUntil.current['fakeOrderInput'] = 0; console.error('[Firestore] fakeOrderInput 저장 실패:', e); });
        }, 300);
        return () => { if (fakeOrderDebounceRef.current) clearTimeout(fakeOrderDebounceRef.current); };
    }, [fakeOrderInput, updateField]);

    // fakeOrderInput 변경 → localStorage에 저장 (48시간 TTL)
    useEffect(() => {
        try {
            localStorage.setItem(lsFakeKey(businessId), fakeOrderInput);
            localStorage.setItem(lsFakeTsKey(businessId), String(Date.now()));
        } catch {}
    }, [fakeOrderInput, businessId]);

    // unsentOrderInput 변경 → Firestore에 debounce로 저장
    const unsentOrderDebounceRef = useRef<ReturnType<typeof setTimeout>>();
    useEffect(() => {
        if (!isReadyRef.current) return;
        if (unsentOrderInput === lastWrittenUnsentRef.current) return;
        if (unsentOrderDebounceRef.current) clearTimeout(unsentOrderDebounceRef.current);
        unsentOrderDebounceRef.current = setTimeout(() => {
            savingFieldsUntil.current['unsentOrderInput'] = Date.now() + 30000;
            lastWrittenUnsentRef.current = unsentOrderInput;
            updateField('unsentOrderInput', unsentOrderInput)
                .then(() => { setTimeout(() => { savingFieldsUntil.current['unsentOrderInput'] = 0; }, 1500); })
                .catch(e => { savingFieldsUntil.current['unsentOrderInput'] = 0; console.error('[Firestore] unsentOrderInput 저장 실패:', e); });
        }, 300);
        return () => { if (unsentOrderDebounceRef.current) clearTimeout(unsentOrderDebounceRef.current); };
    }, [unsentOrderInput, updateField]);

    // manualTransfers 변경 → Firestore에 저장
    /** 다음 저장 때 빠진 수동입금에 적을 까닭 (비우면 '목록에서 빠짐') */
    const transferRemoveReasonRef = useRef('');
    useEffect(() => {
        if (!isReadyRef.current) return;
        const currentStr = JSON.stringify(manualTransfers);
        if (currentStr === lastWrittenTransfersRef.current) return;
        savingFieldsUntil.current['manualTransfers'] = Date.now() + 30000;
        let prevTransfers: ManualTransfer[] = [];
        try { prevTransfers = JSON.parse(lastWrittenTransfersRef.current || '[]') || []; } catch { /* 처음 */ }
        lastWrittenTransfersRef.current = currentStr;
        // 건별 기록: 발주전확인이 소리 없이 빠진 수동입금을 찾을 수 있게
        logManualTransferChanges(prevTransfers, manualTransfers, businessId, transferRemoveReasonRef.current);
        transferRemoveReasonRef.current = '';
        updateField('manualTransfers', manualTransfers)
            .then(() => { setTimeout(() => { savingFieldsUntil.current['manualTransfers'] = 0; }, 1500); })
            .catch(e => { savingFieldsUntil.current['manualTransfers'] = 0; console.error('[Firestore] manualTransfers 저장 실패:', e); });
    }, [manualTransfers, updateField]);

    // expenses 변경 → Firestore에 저장
    useEffect(() => {
        if (!isReadyRef.current) return;
        const currentStr = JSON.stringify(expenses);
        if (currentStr === lastWrittenExpensesRef.current) return;
        savingFieldsUntil.current['expenses'] = Date.now() + 30000;
        lastWrittenExpensesRef.current = currentStr;
        updateField('expenses', expenses)
            .then(() => { setTimeout(() => { savingFieldsUntil.current['expenses'] = 0; }, 1500); })
            .catch(e => { savingFieldsUntil.current['expenses'] = 0; console.error('[Firestore] expenses 저장 실패:', e); });
    }, [expenses, updateField]);


    // 가구매 명단 분석 (입력된 번호/이름 vs 실제 발견된 번호)
    const fakeOrderAnalysis = useMemo(() => {
        const inputNumbers = new Set<string>();
        const nameMap: Record<string, string> = {}; // 주문번호 -> 이름
        const duplicates: { number: string; names: string[] }[] = [];
        const numberToNames = new Map<string, string[]>();
        let inputLineCount = 0;

        const lineData: { line: string; name: string; nums: string[] }[] = [];

        effectiveFakeInput.split('\n').forEach(line => {
            const trimmed = line.trim();
            if (!trimmed) return;
            inputLineCount++;
            const matches = trimmed.match(/[A-Za-z0-9-]{5,}/g);
            if (matches) {
                let namepart = trimmed;
                matches.forEach(m => { namepart = namepart.replace(m, ''); });
                const name = namepart.trim();
                const nums: string[] = [];
                matches.forEach(m => {
                    const num = m.trim();
                    inputNumbers.add(num);
                    nums.push(num);
                    if (name) {
                        nameMap[num] = name;
                        const existing = numberToNames.get(num) || [];
                        if (!existing.includes(name)) existing.push(name);
                        numberToNames.set(num, existing);
                    }
                });
                lineData.push({ line: trimmed, name, nums });
            } else {
                lineData.push({ line: trimmed, name: trimmed, nums: [] });
            }
        });

        for (const [num, names] of numberToNames.entries()) {
            if (names.length > 1) duplicates.push({ number: num, names });
        }

        // 제외된 주문 정보 수집
        const foundDetails: Record<string, ExcludedOrder> = {};
        (Object.values(allExcludedDetails).flat() as ExcludedOrder[]).forEach(ex => {
            const cleanNum = ex.orderNumber.replace(' (제외)', '').trim();
            foundDetails[cleanNum] = ex;
        });

        // 오늘 이 사업자 주문서 전체(1차 원본 + 추가 차수 + 가구매용 주문서)에서 주문번호 추출.
        // 예전엔 가구매용 주문서가 있으면 그것만, 없으면 1차 원본만 봐서 추가 차수에 든 주문이나
        // 차수를 다시 만든 뒤의 주문이 미매칭으로 떴다. 택배예약 파일과 같은 행을 본다.
        const masterOrderNumbers = new Set<string>();
        const addMasterRows = (rows: any[][]) => rows.forEach(row => {
            if (!row) return;
            const orderNum = String(row[2] || '').trim();
            if (orderNum) masterOrderNumbers.add(orderNum);
        });
        if (masterOrderData) addMasterRows(masterOrderData.slice(1));
        if (fakeMasterOrderData) addMasterRows(fakeMasterOrderData.slice(1));
        (Object.values(batchMasterRows) as any[][][]).forEach(addMasterRows);

        // 주문번호로만 매칭. 단, 같은 주문번호를 서로 다른 이름 2명이 주장하는 경우
        // (duplicates) 누가 진짜인지 이름으로 역추적할 수 없으므로 매칭 처리하지 않고
        // 미매칭으로 남겨 사람이 직접 확인하게 한다.
        const duplicateNumbers = new Set(duplicates.map(d => d.number));
        const matched = Array.from(inputNumbers).filter(num =>
            !duplicateNumbers.has(num) && (foundDetails[num] || masterOrderNumbers.has(num))
        );
        const missing = Array.from(inputNumbers).filter(num =>
            duplicateNumbers.has(num) || (!foundDetails[num] && !masterOrderNumbers.has(num))
        );

        // 주문번호 없이도 유효한 특수 키워드 (예: 실배 = 실물배송)
        const SPECIAL_MATCH_KEYWORDS = ['실배'];
        const isSpecialMatch = (line: string) => SPECIAL_MATCH_KEYWORDS.some(kw => line.includes(kw));

        // 매칭되지 않은 라인: 주문번호 없는 라인 + 주문번호가 있지만 미발견 라인 (특수 키워드 제외)
        const matchedSet = new Set(matched);
        const specialMatchLines = lineData.filter(ld => isSpecialMatch(ld.line));
        const unmatchedLines = lineData.filter(ld =>
            !isSpecialMatch(ld.line) &&
            (ld.nums.length === 0 || ld.nums.every(n => !matchedSet.has(n)))
        );

        // 실배 줄에 주문번호가 있으면(사업자_이름_주문번호_실배) 오늘 주문서(원본 + 추가 차수)에 그 번호가 있어야 매칭.
        // 예전엔 '실배'만 보고 무조건 매칭이라, 어제 끝난 주문을 명단에 남겨 두면 오늘도 매칭으로 떴다.
        const normNum = (v: any) => String(v ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
        const todayOrderNums = new Set<string>();
        const addRows = (rows: any[][]) => rows.forEach(r => {
            if (!r) return;
            [r[1], r[2]].forEach(v => { const n = normNum(v); if (n) todayOrderNums.add(n); });
        });
        if (masterOrderData) addRows(masterOrderData.slice(1));
        (Object.values(batchMasterRows) as any[][][]).forEach(addRows);
        const realShipMatched = (realShipOrderNums || []).filter(n => todayOrderNums.has(normNum(n)));
        const realShipMissing = (realShipOrderNums || []).filter(n => !todayOrderNums.has(normNum(n)));
        const specialMatchedCount = Math.max(0, specialMatchLines.length - realShipMissing.length);
        // 전체 가구매 명단 박스로 올려 보내는 매칭 번호 — 실배 번호도 오늘 주문서에 있을 때만 넣는다
        const matchedForGlobal = [...matched, ...realShipMatched];

        return { inputNumbers, inputLineCount, matched, missing, foundDetails, nameMap, duplicates, unmatchedLines, specialMatchLines, specialMatchedCount, realShipMissing, matchedForGlobal };
    }, [effectiveFakeInput, allExcludedDetails, fakeMasterOrderData, masterOrderData, batchMasterRows, realShipOrderNums]);

    // 미발송 명단 분석 (입력된 번호 vs 실제 발견된 번호)
    const unsentOrderAnalysis = useMemo(() => {
        if (!effectiveUnsentInput.trim()) return { inputLineCount: 0, matched: [] as string[], missing: [] as string[], nameMap: {} as Record<string, string> };
        const inputNumbers = new Set<string>();
        const nameMap: Record<string, string> = {};
        let inputLineCount = 0;
        effectiveUnsentInput.split('\n').forEach(line => {
            const trimmed = line.trim();
            if (!trimmed) return;
            inputLineCount++;
            const matches = trimmed.match(/[A-Za-z0-9-]{5,}/g);
            if (matches) {
                let namepart = trimmed;
                matches.forEach(m => { namepart = namepart.replace(m, ''); });
                const name = namepart.trim();
                matches.forEach(m => { inputNumbers.add(m.trim()); if (name) nameMap[m.trim()] = name; });
            }
        });
        const foundDetails: Record<string, ExcludedOrder> = {};
        (Object.values(allExcludedDetails).flat() as ExcludedOrder[]).forEach(ex => {
            const cleanNum = ex.orderNumber.replace(' (제외)', '').trim();
            foundDetails[cleanNum] = ex;
        });
        const effectiveMasterData = fakeMasterOrderData ?? masterOrderData;
        const masterOrderNumbers = new Set<string>();
        if (effectiveMasterData && effectiveMasterData.length > 1) {
            for (let i = 1; i < effectiveMasterData.length; i++) {
                const row = effectiveMasterData[i];
                if (!row) continue;
                const orderNum = String(row[2] || '').trim();
                if (orderNum) masterOrderNumbers.add(orderNum);
            }
        }
        const matched = Array.from(inputNumbers).filter(num => foundDetails[num] || masterOrderNumbers.has(num));
        const missing = Array.from(inputNumbers).filter(num => !foundDetails[num] && !masterOrderNumbers.has(num));
        return { inputLineCount, matched, missing, nameMap };
    }, [effectiveUnsentInput, allExcludedDetails, fakeMasterOrderData, masterOrderData]);

    // 전체 가구매 명단 박스에 매칭 결과 콜백
    useEffect(() => {
        if (onGlobalFakeMatch && globalFakeOrderInput) {
            onGlobalFakeMatch(fakeOrderAnalysis.matchedForGlobal);
        }
    }, [fakeOrderAnalysis.matchedForGlobal, onGlobalFakeMatch, globalFakeOrderInput]);

    // 오늘 주문서 전체 데이터 행 (원본 + 추가 차수) — 공통 택배 기능 / 단골 매칭용
    const allMasterDataRows = useMemo(() => {
        const dataRows: any[][] = masterOrderData ? [...masterOrderData.slice(1)] : [];
        (Object.values(batchMasterRows) as any[][][]).forEach(batchRows => { dataRows.push(...batchRows); });
        return dataRows;
    }, [masterOrderData, batchMasterRows]);

    // 공통 택배 기능용: 주문 행 데이터를 App.tsx로 전달.
    // 가구매용 주문서도 함께 — 안 넣으면 가구매 매칭은 되는데 전체 가구매 택배예약 파일에선 그 사업자 주문이 다 빠졌다.
    const exposedOrderRows = useMemo(
        () => fakeMasterOrderData ? [...allMasterDataRows, ...fakeMasterOrderData.slice(1)] : allMasterDataRows,
        [allMasterDataRows, fakeMasterOrderData]
    );
    useEffect(() => {
        if (!onExposeOrderRows) return;
        onExposeOrderRows(masterOrderData?.[0] ?? fakeMasterOrderData?.[0] ?? null, exposedOrderRows);
    }, [masterOrderData, fakeMasterOrderData, exposedOrderRows, onExposeOrderRows]);

    // 가구매 수량 미매칭 여부: 명단 주문번호 수 vs 실제 제외된 주문번호 수
    const fakeMismatch = useMemo(() => {
        const fakeCount = fakeOrderAnalysis.inputNumbers.size;
        if (fakeCount === 0) return false;
        const excludedFakeNums = new Set<string>();
        (Object.values(allExcludedDetails).flat() as ExcludedOrder[]).forEach(ex => {
            if (String(ex.orderNumber).includes('(제외)')) {
                excludedFakeNums.add(String(ex.orderNumber).replace(/\s*\(제외\)\s*/g, '').trim());
            }
        });
        return fakeCount !== excludedFakeNums.size;
    }, [fakeOrderAnalysis, allExcludedDetails]);

    // 마스터 주문서 품목별 건수 분석 (가구매 제외 / 가구매 분리)
    const masterProductSummary = useMemo(() => {
        if (!masterOrderData || masterOrderData.length < 2) return null;
        const fakeNums = resolveFakeOrderNumbers(effectiveFakeInput);
        // 전날 이전에 이미 발주한 주문 — 발주서에서 빠지므로 누락으로 세지 않는다
        const sentNums = businessId ? sentNumbersBefore(sentBatches, businessId, workDate) : new Map<string, string>();
        // 헤더에서 수량 열 동적 탐색 (W열 = index 22가 아닐 수 있음)
        const headers = masterOrderData[0] || [];
        let qtyColIdx = headers.findIndex((h: any) => h && String(h).includes('수량'));
        if (qtyColIdx === -1) qtyColIdx = headers.findIndex((h: any) => h && String(h).includes('구매수'));
        if (qtyColIdx === -1) qtyColIdx = 22; // 기본값: W열
        // 업체-키워드 맵 생성
        const companyKeywordsMap = new Map<string, string[]>();
        Object.keys(pricingConfig).forEach(name => companyKeywordsMap.set(name, getKeywordsForCompany(name, pricingConfig)));
        const productToCompany: Record<string, string> = {};
        const realOrders: Record<string, number> = {};
        const fakeOrders: Record<string, number> = {};
        const unclaimedOrders: { recipientName: string; productName: string; groupName: string; orderNumber: string; qty: number }[] = [];
        const sentOrders: Record<string, number> = {};
        const allOrderDetails: { recipientName: string; productName: string; groupName: string; orderNumber: string; qty: number; company: string; isFake: boolean; isSent?: boolean; platform: string }[] = [];
        const skippedOrders: { recipientName: string; productName: string; orderNumber: string; qty: number; reason: string }[] = [];
        let masterRawTotalQty = 0;
        let masterFileRowCount = 0; // 파일 내 비어있지 않은 데이터 행 수
        let nullRowCount = 0; // null/undefined 행 수
        console.log(`[마스터검증] 수량 열 인덱스: ${qtyColIdx} (헤더: "${headers[qtyColIdx]}")`);
        for (let i = 1; i < masterOrderData.length; i++) {
            const row = masterOrderData[i];
            if (!row) { nullRowCount++; continue; }
            // 완전히 빈 행 건너뛰기 (데이터 행으로 카운트하지 않음)
            const hasAnyData = row.some((cell: any) => cell !== undefined && cell !== null && String(cell).trim() !== '');
            if (!hasAnyData) continue;
            const orderNum = String(row[2] || '').trim();
            const rawGroupName = String(row[10] || '').trim();
            // 주문번호·등록상품명·상품명·수취인이 모두 비어있는 행은 주문이 아님
            // (사용자가 맨 아래에 넣은 =SUM(W2:W200) 합계 행 등) → 합계값이 수량으로 잡혀 '등록상품명 없음 N건 누락' 오탐
            if (!orderNum && !rawGroupName && !String(row[11] || '').trim() && !String(row[26] || '').trim()) continue;
            masterFileRowCount++;
            const rawQtyVal = row[qtyColIdx];
            const qty = parseInt(String(rawQtyVal != null ? rawQtyVal : '1'), 10) || 1;
            const recipientName = String(row[26] || '').trim();
            const productName = String(row[11] || '').trim();
            // groupName이 없으면 productName으로 폴백 (토스 등 그룹명 없는 플랫폼)
            const groupName = rawGroupName || productName;
            if (i <= 3) console.log(`[마스터검증] 행${i}: row길이=${row.length}, qtyCol[${qtyColIdx}]=${JSON.stringify(rawQtyVal)}, qty=${qty}, groupName="${groupName}"`);
            masterRawTotalQty += qty;
            if (!groupName) {
                skippedOrders.push({ recipientName, productName, orderNumber: orderNum, qty, reason: '등록상품명 없음' });
                continue;
            }
            // 매칭 열을 따로 지정한 업체는 행마다 판단 (등록상품명 캐시 안 씀)
            const customCompany = matchCustomGroupColCompany(row, pricingConfig);
            // 업체명 매핑
            if (!customCompany && !productToCompany[groupName]) {
                const groupNorm = groupName.replace(/\s+/g, '').normalize('NFC');
                let bestCompany = '';
                let bestPos = Infinity;
                for (const [name, keywords] of companyKeywordsMap.entries()) {
                    for (const k of keywords) {
                        const kNorm = k.replace(/\s+/g, '').normalize('NFC');
                        const pos = groupNorm.indexOf(kNorm);
                        if (pos !== -1 && pos < bestPos) {
                            bestPos = pos;
                            bestCompany = name;
                        }
                    }
                }
                // K열이 비어있을 때만 전체 행 폴백 (토스 등 비표준 열 구조)
                // K열에 값이 있는데 매칭 실패 → 폴백 금지 (수취인 주소 등에서 키워드 우연 매칭 방지)
                if (!bestCompany && !rawGroupName) {
                    const fullRowText = row.map((v: any) => String(v || '')).join(' ').replace(/\s+/g, '').normalize('NFC');
                    for (const [name, keywords] of companyKeywordsMap.entries()) {
                        for (const k of keywords) {
                            const kNorm = k.replace(/\s+/g, '').normalize('NFC');
                            const pos = fullRowText.indexOf(kNorm);
                            if (pos !== -1 && pos < bestPos) {
                                bestPos = pos;
                                bestCompany = name;
                            }
                        }
                    }
                }
                if (bestCompany) productToCompany[groupName] = bestCompany;
            } else if (customCompany && !productToCompany[groupName]) {
                // 누락 검사가 등록상품명(K열) → 업체로 찾으므로 매칭 열 업체도 기록
                productToCompany[groupName] = customCompany;
            }
            const isFake = fakeNums.has(orderNum);
            const isSent = !isFake && sentNums.has(orderNum);
            const company = customCompany || productToCompany[groupName] || '';
            const platform = rowPlatformSources[i] || '쿠팡';
            allOrderDetails.push({ recipientName, productName, groupName, orderNumber: orderNum, qty, company, isFake, isSent, platform });
            if (isSent) {
                sentOrders[groupName] = (sentOrders[groupName] || 0) + qty;
            } else if (isFake) {
                fakeOrders[groupName] = (fakeOrders[groupName] || 0) + qty;
            } else {
                realOrders[groupName] = (realOrders[groupName] || 0) + qty;
                if (!company) {
                    unclaimedOrders.push({ recipientName, productName, groupName, orderNumber: orderNum, qty });
                }
            }
        }
        const realTotal = Object.values(realOrders).reduce((a, b) => a + b, 0);
        const fakeTotal = Object.values(fakeOrders).reduce((a, b) => a + b, 0);
        const sentTotal = Object.values(sentOrders).reduce((a, b) => a + b, 0);
        // 업체별 마스터 주문 건수 (수량 기준)
        const companyOrderCounts: Record<string, number> = {};
        allOrderDetails.forEach(d => {
            if (d.company) {
                companyOrderCounts[d.company] = (companyOrderCounts[d.company] || 0) + d.qty;
            }
        });
        // K열 값이 어느 업체 키워드에도 직접 포함되지 않는 등록상품명
        // (full-row fallback으로만 라우팅됐거나 아예 미매칭 → 잘못된 발주서 생성 위험)
        const allSeenGroupNames = new Set<string>();
        allOrderDetails.forEach(d => { if (d.groupName) allSeenGroupNames.add(d.groupName); });
        unclaimedOrders.forEach(u => { if (u.groupName) allSeenGroupNames.add(u.groupName); });
        const unknownGroupNames: string[] = [];
        for (const gn of allSeenGroupNames) {
            if (!gn) continue;
            const gnNorm = gn.replace(/\s+/g, '').normalize('NFC');
            let directMatch = false;
            for (const [, keywords] of companyKeywordsMap.entries()) {
                for (const k of keywords) {
                    if (gnNorm.includes(k.replace(/\s+/g, '').normalize('NFC'))) {
                        directMatch = true;
                        break;
                    }
                }
                if (directMatch) break;
            }
            if (!directMatch) unknownGroupNames.push(gn);
        }
        console.log(`[마스터검증] XLSX행수: ${masterOrderData.length - 1}, 데이터행: ${masterFileRowCount}, null행: ${nullRowCount}, masterRawTotalQty: ${masterRawTotalQty}, realTotal: ${realTotal}, fakeTotal: ${fakeTotal}, 합계: ${realTotal + fakeTotal}, skipped: ${skippedOrders.length}, unclaimed: ${unclaimedOrders.length}, unknown: ${unknownGroupNames.length}`);
        console.log(`[마스터검증] companyOrderCounts:`, companyOrderCounts);
        if (unclaimedOrders.length > 0) console.log(`[마스터검증] unclaimedOrders:`, unclaimedOrders);
        if (unknownGroupNames.length > 0) console.log(`[마스터검증] unknownGroupNames:`, unknownGroupNames);
        if (skippedOrders.length > 0) console.log(`[마스터검증] skippedOrders:`, skippedOrders);
        return { realOrders, fakeOrders, sentOrders, realTotal, fakeTotal, sentTotal, productToCompany, unclaimedOrders, allOrderDetails, companyOrderCounts, skippedOrders, masterRawTotalQty, masterFileRowCount, unknownGroupNames };
    }, [masterOrderData, effectiveFakeInput, pricingConfig, rowPlatformSources, sentBatches, businessId, workDate]);

    // 2차+ 세션 주문 집계 (배치 업로드로 들어온 추가 차수 데이터)
    // 차수별로 분리: [2차, 3차, 4차, ...] — 데이터 없는 차수는 0으로 채움
    type RoundBucket = {
        realByCompany: Record<string, number>;
        fakeByCompany: Record<string, number>;
        realByGroup: Record<string, number>;
        fakeByGroup: Record<string, number>;
        realTotal: number;
        fakeTotal: number;
        platform: string;
    };
    const additionalRoundsSummary = useMemo(() => {
        const buckets: Record<number, RoundBucket> = {};
        const groupToCompany: Record<string, string> = {};
        const makeBucket = (): RoundBucket => ({
            realByCompany: {}, fakeByCompany: {}, realByGroup: {}, fakeByGroup: {}, realTotal: 0, fakeTotal: 0, platform: '쿠팡',
        });
        let maxRound = 1;
        let hasData = false;

        const fakeNums = new Set<string>();
        effectiveFakeInput.split('\n').forEach(line => {
            const matches = line.trim().match(/[A-Za-z0-9-]{5,}/g);
            if (matches) matches.forEach(m => fakeNums.add(m.trim()));
        });

        (Object.entries(companySessions) as [string, SessionData[]][]).forEach(([company, sessions]) => {
            sessions.forEach((session: SessionData) => {
                if (session.round <= 1) return;
                if (session.round > maxRound) maxRound = session.round;
                // 업로드 원본 행이 없으면 발주서 품목 기록(등록상품명·수량)으로 대신 센다.
                // 발주서 행(allOrderRows)은 업체 양식이라 K열이 주소 등 다른 칸일 수 있어 마지막 수단으로만 사용
                const items = allOrderItems[session.id];
                const rows = batchMasterRows[session.id]
                    || (items && items.length > 0 ? items.map(it => { const r: any[] = []; r[2] = it.orderNumber; r[10] = it.registeredProductName; r[22] = it.qty; return r; }) : null)
                    || allOrderRows[session.id];
                if (!rows || rows.length === 0) return;
                hasData = true;
                const b = buckets[session.round] || (buckets[session.round] = makeBucket());
                // 배치 세션의 플랫폼명 설정
                if (batchPlatforms[session.id]) b.platform = batchPlatforms[session.id];
                rows.forEach(row => {
                    const orderNum = String(row[2] || '').trim();
                    const rawGroup = String(row[10] || '').trim();
                    // groupName이 없으면 productName으로 폴백 (토스 등 그룹명 없는 플랫폼)
                    const groupName = rawGroup || String(row[11] || '').trim();
                    const qty = parseInt(String(row[22] || '1'), 10) || 1;
                    if (groupName) groupToCompany[groupName] = company;
                    const isFake = fakeNums.has(orderNum);
                    if (isFake) {
                        b.fakeTotal += qty;
                        b.fakeByCompany[company] = (b.fakeByCompany[company] || 0) + qty;
                        if (groupName) b.fakeByGroup[groupName] = (b.fakeByGroup[groupName] || 0) + qty;
                    } else {
                        b.realTotal += qty;
                        b.realByCompany[company] = (b.realByCompany[company] || 0) + qty;
                        if (groupName) b.realByGroup[groupName] = (b.realByGroup[groupName] || 0) + qty;
                    }
                });
            });
        });

        // 세션은 있지만 실제 데이터가 없는 경우에도 maxRound를 반영해 0건으로 표시
        let sessionMax = 1;
        (Object.values(companySessions) as SessionData[][]).forEach(sessions => {
            sessions.forEach(s => { if (s.round > sessionMax) sessionMax = s.round; });
        });
        if (sessionMax > maxRound) maxRound = sessionMax;
        if (maxRound < 2 && !hasData) return null;

        const rounds: RoundBucket[] = [];
        for (let r = 2; r <= maxRound; r++) {
            rounds.push(buckets[r] || makeBucket());
        }
        if (rounds.length === 0) return null;
        // 모든 차수가 완전히 0이면 숨김 (기존 동작 유지)
        const anyNonZero = rounds.some(b => b.realTotal > 0 || b.fakeTotal > 0);
        if (!anyNonZero) return null;

        const realTotal = rounds.reduce((s, b) => s + b.realTotal, 0);
        const fakeTotal = rounds.reduce((s, b) => s + b.fakeTotal, 0);
        return { rounds, groupToCompany, realTotal, fakeTotal };
    }, [companySessions, allOrderRows, allOrderItems, effectiveFakeInput, batchMasterRows, batchPlatforms]);

    // 오늘 사용한 택배대행 양식이 지정되어 있으면 그 양식의 이름·단가·계좌를 쓰고,
    // 아니면 "가구매 택배 설정"의 기본값을 그대로 사용한다. (입금목록 / 기본 물류비 계산용)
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

    // 전체 비용 목록: 수동 입력 + 자동 물류비(택배사별)
    const allExpenses = useMemo(() => {
        const autoExpenses: ExpenseRecord[] = [];
        const courierEntries = Object.entries(courierResults) as [string, { matched: number; total: number; notFound: string[] }][];
        const hasCourierResults = courierEntries.some(([_, r]) => r.matched > 0);

        if (hasCourierResults) {
            courierEntries.filter(([_, r]) => r.matched > 0).forEach(([templateId, r]) => {
                const tmpl = courierTemplates.find((t: CourierTemplate) => t.id === templateId);
                autoExpenses.push({
                    id: `auto-courier-${templateId}`,
                    category: '물류비',
                    amount: r.matched * (tmpl?.unitPrice || 2270),
                    description: `${tmpl?.name || '택배'} ${r.matched}건`,
                    isAuto: true,
                });
            });
        }
        // 운송장 매칭 전이라도 가구매 명단이 있으면 기본 물류비 자동 추가
        if (!hasCourierResults && fakeOrderAnalysis.inputNumbers.size > 0) {
            autoExpenses.push({
                id: 'auto-fake-default',
                category: '물류비',
                amount: fakeOrderAnalysis.inputNumbers.size * resolvedFakeCourier.unitPrice,
                description: `${resolvedFakeCourier.name} ${fakeOrderAnalysis.inputNumbers.size}건`,
                isAuto: true,
            });
        }
        return [...autoExpenses, ...expenses];
    }, [expenses, courierResults, courierTemplates, fakeOrderAnalysis.inputNumbers.size, resolvedFakeCourier]);

    // 플랫폼 자동 감지 (헤더 행 자동 탐색 + 이름 기반 열 리맵)
    const detectPlatform = (allRows: any[][]): { platform: PlatformConfig; name: string; score: number; columnRemap?: Record<number, number>; actualHeaderRowIdx: number; actualDataStartRow: number } | null => {
        const normalize = (s: any) => String(s || '').replace(/\s+/g, '').toLowerCase().normalize('NFC');
        let bestMatch: { platform: PlatformConfig; name: string; score: number; columnRemap?: Record<number, number>; actualHeaderRowIdx: number; actualDataStartRow: number } | null = null;

        for (const [platformName, pc] of Object.entries(platformConfigs) as [string, PlatformConfig][]) {
            if (!pc.sampleHeaders || pc.sampleHeaders.length === 0) continue;
            const sampleNormalized = pc.sampleHeaders.map(normalize);
            const nonEmptySamples = sampleNormalized.filter(h => h);
            if (nonEmptySamples.length === 0) continue;

            // 저장된 headerRowIndex 및 주변 행(±2)을 모두 시도하여 가장 잘 맞는 행 찾기
            const storedIdx = pc.headerRowIndex || 0;
            const candidateRows = new Set([storedIdx, storedIdx - 2, storedIdx - 1, storedIdx + 1, storedIdx + 2]);
            // 0~14행도 추가 후보로 검사 (안내문 줄 수 변동 대비)
            for (let r = 0; r < Math.min(allRows.length, 15); r++) candidateRows.add(r);

            for (const rowIdx of candidateRows) {
                if (rowIdx < 0 || rowIdx >= allRows.length) continue;
                const headerRow = allRows[rowIdx];
                if (!headerRow || headerRow.length < 3) continue;

                const uploadedHeaders = headerRow.map(normalize);

                // 1) 위치 기반 매칭 (기존)
                let positionalMatchCount = 0;
                for (let i = 0; i < Math.min(sampleNormalized.length, uploadedHeaders.length); i++) {
                    if (sampleNormalized[i] && sampleNormalized[i] === uploadedHeaders[i]) positionalMatchCount++;
                }
                const positionalScore = positionalMatchCount / nonEmptySamples.length;

                // 2) 이름 기반 매칭 — 헤더 이름으로 열을 찾아 리맵
                const columnRemap: Record<number, number> = {};
                const usedActualIndices = new Set<number>();
                let nameMatchCount = 0;
                for (let si = 0; si < sampleNormalized.length; si++) {
                    if (!sampleNormalized[si]) continue;
                    // 같은 위치에 있으면 우선 사용
                    if (si < uploadedHeaders.length && sampleNormalized[si] === uploadedHeaders[si] && !usedActualIndices.has(si)) {
                        columnRemap[si] = si;
                        usedActualIndices.add(si);
                        nameMatchCount++;
                        continue;
                    }
                    // 다른 위치에서 찾기
                    const actualIdx = uploadedHeaders.findIndex((h, idx) => h === sampleNormalized[si] && !usedActualIndices.has(idx));
                    if (actualIdx !== -1) {
                        columnRemap[si] = actualIdx;
                        usedActualIndices.add(actualIdx);
                        nameMatchCount++;
                    }
                }
                const nameScore = nameMatchCount / nonEmptySamples.length;

                const effectiveScore = Math.max(positionalScore, nameScore);
                const needsRemap = nameScore > positionalScore && Object.keys(columnRemap).some(k => columnRemap[Number(k)] !== Number(k));
                // 헤더 행이 저장된 것과 다르면 dataStartRow도 보정
                const headerOffset = rowIdx - storedIdx;
                const storedDataStart = pc.dataStartRow ?? (storedIdx + 1);
                const actualDataStart = storedDataStart + headerOffset;

                if (effectiveScore >= 0.6 && (!bestMatch || effectiveScore > bestMatch.score)) {
                    bestMatch = {
                        platform: pc,
                        name: platformName,
                        score: effectiveScore,
                        columnRemap: needsRemap ? columnRemap : undefined,
                        actualHeaderRowIdx: rowIdx,
                        actualDataStartRow: actualDataStart,
                    };
                }
            }
        }
        if (bestMatch) {
            const storedIdx = bestMatch.platform.headerRowIndex || 0;
            const rowShifted = bestMatch.actualHeaderRowIdx !== storedIdx;
            const colShifted = !!bestMatch.columnRemap;
            console.log(`[플랫폼 감지] ✅ "${bestMatch.name}" (${Math.round(bestMatch.score * 100)}%)${rowShifted ? ` — 헤더 행 변경: ${storedIdx}→${bestMatch.actualHeaderRowIdx}` : ''}${colShifted ? ' — 열 위치 변경, 리맵 적용' : ''}`);
            if (bestMatch.columnRemap) console.log(`[플랫폼 감지] columnRemap:`, bestMatch.columnRemap);
        } else {
            console.log(`[플랫폼 감지] ❌ 매칭되는 플랫폼 없음`);
        }
        return bestMatch;
    };

    // 플랫폼 데이터를 쿠팡 컬럼 위치로 정규화 (columnRemap: 열 위치 변경 시 리맵)
    const normalizePlatformRow = (row: any[], mapping: PlatformConfig['orderColumns'], columnRemap?: Record<number, number>): any[] => {
        // columnRemap이 있으면 config의 열 인덱스를 실제 파일의 열 인덱스로 변환
        const col = (configIdx: number | undefined | null): number | undefined | null => {
            if (configIdx == null) return configIdx;
            if (!columnRemap) return configIdx;
            return columnRemap[configIdx] ?? configIdx;
        };

        const normalized: any[] = new Array(31).fill('');
        normalized[2] = row[col(mapping.orderNumber)!] ?? '';

        const effectiveGroupName = col(mapping.groupName);
        if (effectiveGroupName != null) {
            normalized[10] = row[effectiveGroupName] ?? '';
        } else {
            // groupName 미매핑: 상품명~수량 사이의 미매핑 텍스트 열을 결합 (상품 관리 코드 등)
            const effectiveProductName = col(mapping.productName)!;
            const effectiveQuantity = col(mapping.quantity);
            const mappedIndices = new Set(
                [col(mapping.orderNumber), effectiveProductName, col(mapping.optionName), effectiveQuantity,
                 col(mapping.recipientName), col(mapping.recipientPhone), col(mapping.postalCode),
                 col(mapping.address), col(mapping.deliveryMessage), col(mapping.orderDate)]
                .filter(v => v != null) as number[]
            );
            const rangeStart = Math.max(0, effectiveProductName - 2);
            const rangeEnd = Math.min(row.length - 1, (effectiveQuantity ?? effectiveProductName) + 2);
            const extras: string[] = [];
            for (let c = rangeStart; c <= rangeEnd; c++) {
                if (mappedIndices.has(c)) continue;
                const val = String(row[c] || '').trim();
                if (val && isNaN(Number(val)) && val.length > 1 && val.length < 40) {
                    extras.push(val);
                }
            }
            normalized[10] = extras.join(' ');
        }

        const effectiveProdIdx = col(mapping.productName)!;
        const effectiveOptIdx = col(mapping.optionName);
        let productName = String(row[effectiveProdIdx] ?? '').trim();
        if (effectiveOptIdx != null && row[effectiveOptIdx]) {
            const optionName = String(row[effectiveOptIdx]).trim();
            if (optionName) productName = productName ? `${productName} ${optionName}` : optionName;
        }
        normalized[11] = productName;
        normalized[22] = row[col(mapping.quantity)!] ?? '';
        normalized[26] = row[col(mapping.recipientName)!] ?? '';
        normalized[27] = row[col(mapping.recipientPhone)!] ?? '';
        const effectivePostal = col(mapping.postalCode);
        normalized[28] = effectivePostal != null ? (row[effectivePostal] ?? '') : '';
        normalized[29] = row[col(mapping.address)!] ?? '';
        const effectiveMsg = col(mapping.deliveryMessage);
        normalized[30] = effectiveMsg != null ? (row[effectiveMsg] ?? '') : '';
        return normalized;
    };

    const handleMasterUpload = async (file: File) => {
        console.log('🚀 [파일 업로드] 시작:', file.name);
        console.log('🚀 [platformConfigs]:', platformConfigs);
        masterOrderFileRef.current = file; // 공통 패널의 getNextRound가 React 재렌더 전에도 올바른 값을 읽도록
        setMasterOrderFile(file);
        const masterTimeLabel = extractTimeLabelFromFileName(file.name);
        try {
            const data = await file.arrayBuffer();
            const wb = XLSX.read(data, { type: 'array' });
            const ws = wb.Sheets[wb.SheetNames[0]];
            let json = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null }) as any[][];
            if (!json || json.length < 2) return;

            // 플랫폼 감지 및 정규화
            const detectedPlatform = detectPlatform(json);
            let platformName: string | null = null;

            if (detectedPlatform) {
                platformName = detectedPlatform.name;
                const pc = detectedPlatform.platform;
                // 자동 감지된 헤더 행/데이터 시작 행 사용 (토스 등 양식 변경 대응)
                const dataStart = detectedPlatform.actualDataStartRow;

                // 쿠팡 형식 헤더 생성
                const coupangHeader = new Array(31).fill('');
                coupangHeader[2] = '주문번호';
                coupangHeader[10] = '그룹명';
                coupangHeader[11] = '상품명';
                coupangHeader[22] = '수량';
                coupangHeader[26] = '받는분';
                coupangHeader[27] = '전화번호';
                coupangHeader[28] = '우편번호';
                coupangHeader[29] = '주소';
                coupangHeader[30] = '배송메세지';

                const normalized = [coupangHeader];
                for (let i = dataStart; i < json.length; i++) {
                    const row = json[i];
                    if (!row || row.every((c: any) => !c)) continue;
                    normalized.push(normalizePlatformRow(row, pc.orderColumns, detectedPlatform.columnRemap));
                }

                json = normalized;
                setUploadedPlatforms([{ name: platformName, count: normalized.length - 1 }]);
                setRowPlatformSources([null, ...Array(normalized.length - 1).fill(platformName)]);

                // 정규화된 데이터를 파일로 저장
                const normalizedSheet = XLSX.utils.aoa_to_sheet(json);
                const normalizedWb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(normalizedWb, normalizedSheet, 'Sheet1');
                const normalizedBuffer = XLSX.write(normalizedWb, { bookType: 'xlsx', type: 'array' });
                const normalizedFile = new File([normalizedBuffer], file.name, {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                });
                masterOrderFileRef.current = normalizedFile;
                setMasterOrderFile(normalizedFile);

                console.log(`✅ [Platform] "${platformName}" 감지됨 (${Math.round(detectedPlatform.score * 100)}% 일치)${detectedPlatform.columnRemap ? ' [열 리맵]' : ''}, 헤더행=${detectedPlatform.actualHeaderRowIdx}, 데이터시작=${dataStart}: ${json.length - 1}건 정규화`);
            } else {
                setUploadedPlatforms([{ name: '쿠팡', count: json.length - 1 }]);
                setRowPlatformSources([]);
                const stdFile = new File([data], file.name, {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                });
                masterOrderFileRef.current = stdFile;
                setMasterOrderFile(stdFile);
            }

            const groupColIdx = 10;
            const productColIdx = 11;
            const companiesInFile = new Set<string>();
            const companyKeywordsMap = new Map<string, string[]>();
            Object.keys(pricingConfig).forEach(name => companyKeywordsMap.set(name, getKeywordsForCompany(name, pricingConfig)));
            for (let i = 1; i < json.length; i++) {
                const rawGroup = String(json[i][groupColIdx] || '');
                const groupVal = rawGroup.replace(/\s+/g, '').normalize('NFC');
                // groupName이 없으면 productName으로 폴백 (토스 등 그룹명 없는 플랫폼)
                const matchTarget = groupVal || String(json[i][productColIdx] || '').replace(/\s+/g, '').normalize('NFC');
                // 매칭 열을 따로 지정한 업체로 정해지면 bestPos=-1 이라 아래 K열 탐색이 덮어쓰지 않음
                let bestCompany = matchCustomGroupColCompany(json[i], pricingConfig);
                let bestPos = bestCompany ? -1 : Infinity;
                if (!bestCompany && !matchTarget) continue;
                for (const [name, keywords] of companyKeywordsMap.entries()) {
                    for (const k of keywords) {
                        const pos = matchTarget.indexOf(k.replace(/\s+/g, '').normalize('NFC'));
                        if (pos !== -1 && pos < bestPos) {
                            bestPos = pos;
                            bestCompany = name;
                        }
                    }
                }
                // K열이 비어있을 때만 전체 행 폴백 (토스 등 비표준 열 구조)
                if (!bestCompany && !groupVal) {
                    const fullRowText = json[i].map((v: any) => String(v || '')).join(' ').replace(/\s+/g, '').normalize('NFC');
                    for (const [name, keywords] of companyKeywordsMap.entries()) {
                        for (const k of keywords) {
                            const pos = fullRowText.indexOf(k.replace(/\s+/g, '').normalize('NFC'));
                            if (pos !== -1 && pos < bestPos) {
                                bestPos = pos;
                                bestCompany = name;
                            }
                        }
                    }
                }
                if (bestCompany) companiesInFile.add(bestCompany);
            }
            setDetectedCompanies(companiesInFile);
            if (masterTimeLabel) {
                const sessionIds = [...companiesInFile].map(c => `${c}-1`);
                setSessionTimeLabels(prev => {
                    const next = { ...prev };
                    sessionIds.forEach(id => { next[id] = masterTimeLabel; });
                    return next;
                });
                sessionIds.forEach(id => { saveSessionTimeLabel(id, masterTimeLabel, businessId).catch(() => {}); });
            }
            setMasterOrderData(json);
            setKReplaceFrom('');
            setKReplaceTo('');
            setKReplaceToCompany('');
            setKReplaceProductMap({});
            setKReplaceHistory([]);
            setKReplaceUndoSnapshot(null);
            clearProductMatchCache();

            // 기존 수동 입금내역이 있으면 포함 여부 확인
            if (manualTransfers.length > 0) {
                const transferList = manualTransfers.map(t => `  • ${t.label || '수동 입금'} - ${t.amount.toLocaleString()}원`).join('\n');
                const totalAmount = manualTransfers.reduce((sum, t) => sum + t.amount, 0);
                if (!confirm(`기존 수동 입금내역 ${manualTransfers.length}건 (총 ${totalAmount.toLocaleString()}원)이 있습니다.\n포함하시겠습니까?\n\n${transferList}\n\n[확인] 유지  |  [취소] 삭제`)) {
                    transferRemoveReasonRef.current = '주문서 올릴 때 삭제';
                    setManualTransfers([]);
                }
            }
        } catch (error) { console.error("Master upload analysis failed:", error); }
    };

    const clearMasterFile = () => {
        masterOrderFileRef.current = null;
        nextBatchRoundRef.current = 0;
        setMasterOrderFile(null);
        setMasterOrderData(null);
        setDetectedCompanies(new Set());
        setUploadedPlatforms([]);
        setRowPlatformSources([]);
        setKReplaceFrom('');
        setKReplaceFromCompany('');
        setKReplaceTo('');
        setKReplaceToCompany('');
        setKReplaceProductMap({});
        setKReplaceHistory([]);
        setKReplaceRound(null);
        setKReplaceUndoSnapshot(null);
        clearProductMatchCache();
        setBatchFiles({});
        setBatchExpectedCounts({});
        setBatchMasterRows({});
        setBatchPlatforms({});
        setFakeMasterOrderFile(null);
        setFakeMasterOrderData(null);
        const initial: Record<string, SessionData[]> = {};
        Object.keys(pricingConfig).forEach(name => {
            initial[name] = [{ id: `${name}-1`, companyName: name, round: 1 }];
        });
        setCompanySessions(initial);
        setSessionTimeLabels({});
        // 세션이 재생성되면서 이전 세션의 id(예: `${name}-1`)가 재사용되므로,
        // 그 id에 매달려 있던 발주/송장 데이터를 함께 비우지 않으면
        // 마스터 삭제 후에도 이전에 생성된 발주서가 그대로 남아 다운로드된다.
        setSessionResults(null);
        setTotalsMap({});
        setExcludedCountsMap({});
        setAllExcludedDetails({});
        setAllOrderRows({});
        setAllInvoiceRows({});
        setAllUploadInvoiceRows({});
        setAllHeaders({});
        setAllSummaries({});
        setAllItemSummaries({});
        setAllOrderItems({});
        setAllRegisteredNames({});
        setAllPreConsolidationByGroup({});
        setAllRowOrderNumbers({});
        setAllRowPricing({});
        setOrderLitSessions(new Set());
        setInvoiceLitSessions(new Set());
        setBatchInvoiceLit(new Set());
        setWorkstationResetKey(prev => prev + 1);
    };

    const applyKValueReplacement = () => {
        if (!kReplaceFrom || !kReplaceTo) return;
        const fromProducts = kReplaceFromCompany ? (pricingConfig as import('../types').PricingConfig)[kReplaceFromCompany]?.products || {} : {};
        const hasProductMap = Object.keys(kReplaceProductMap).length > 0;

        const applyRowReplacement = (rows: any[][], optionColIdx: number): any[][] =>
            rows.map(row => {
                const currentK = String(row[10] || '').trim();
                if (currentK !== kReplaceFrom) return row;
                const newRow = [...row];
                newRow[10] = kReplaceTo;
                if (hasProductMap) {
                    const rowL = String(row[11] || '').trim();
                    const optionVal = optionColIdx !== -1 ? String(row[optionColIdx] || '').trim() : '';
                    let rawPN = `${currentK} ${rowL}`.trim();
                    if (optionVal) rawPN += ' ' + optionVal;
                    const matchedFrom = matchProductSync(rawPN, fromProducts, currentK);
                    if (matchedFrom && kReplaceProductMap[matchedFrom]) {
                        newRow[11] = kReplaceProductMap[matchedFrom];
                    }
                }
                return newRow;
            });

        const isBatchRound = kReplaceRound !== null && kReplaceRound > 1;

        if (!isBatchRound) {
            // ── 1차수(마스터) 교체 ──────────────────────────────────────
            if (!masterOrderData || !masterOrderFile) return;
            const headers0 = ((masterOrderData[0] as any[]) || []).map((h: any) => String(h || '').trim());
            let optionColIdx = headers0.findIndex((h: string) => h.includes('옵션정보'));
            if (optionColIdx === -1) optionColIdx = headers0.findIndex((h: string) => h.includes('옵션') && !h.includes('관리코드') && !h.includes('번호'));

            const beforeRows = masterOrderData.slice(1);
            const afterRows = applyRowReplacement(beforeRows, optionColIdx);
            const updated = [masterOrderData[0], ...afterRows];
            const changedCount = afterRows.filter((r, i) => String(r[10] || '') !== String(beforeRows[i]?.[10] || '') || String(r[11] || '') !== String(beforeRows[i]?.[11] || '')).length;

            // ── 안전장치: 교체로 발주서에서 빠지거나 의도치 않게 다른 업체로 옮겨가는 행 경고 ──
            const losses = diffRoutingLoss(beforeRows, afterRows, pricingConfig as import('../types').PricingConfig, kReplaceFrom, optionColIdx);
            if (losses.length > 0) {
                const shown = losses.slice(0, 20).join('\n');
                const more = losses.length > 20 ? `\n… 외 ${losses.length - 20}건` : '';
                if (!confirm(`⚠️ 이 교체를 적용하면 아래 ${losses.length}건이 발주서에서 빠지거나 다른 업체로 옮겨집니다.\n(조정금·특수 행처럼 교체 대상이 아닌 행도 포함될 수 있습니다)\n\n${shown}${more}\n\n[확인] 그래도 교체  |  [취소] 중단`)) {
                    return;
                }
            }

            // 첫 교체 직전 원본 스냅샷 저장 (되돌리기용)
            if (!kReplaceUndoSnapshot) {
                setKReplaceUndoSnapshot({
                    file: masterOrderFile,
                    data: masterOrderData,
                    platformSources: rowPlatformSources,
                    platforms: uploadedPlatforms,
                });
            }

            // 마스터가 바뀌므로 품목 매칭 캐시를 비운다 — 안 비우면 이전 교체 때의
            // 잘못된/실패한 매칭 결과가 그대로 재사용되어 무관한 발주서까지 오염된다.
            clearProductMatchCache();

            setMasterOrderData(updated);
            if (changedCount > 0) {
                // 실제로 행이 변경된 경우에만 새 File 생성 (불필요한 1차수 재트리거 방지)
                const ws = XLSX.utils.aoa_to_sheet(updated);
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
                const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
                setMasterOrderFile(new File([buf], masterOrderFile.name, { type: masterOrderFile.type }));
                // detectedCompanies는 아래 masterOrderData 기반 useEffect(키워드 매칭 재계산)가
                // 자동으로 정확히 갱신한다. 여기서 직접 kReplaceFromCompany를 evict하면, 그 업체가
                // 다른 K값으로 여전히 매칭되는 행을 갖고 있어도 일시적으로 isDetected=false가 되어
                // CompanyWorkstationRow가 resetSyncedData()를 호출하며 lastProcessedMasterRef를
                // 이 masterFile로 찍어버린다. 그 직후 useEffect가 isDetected를 다시 true로 되돌려도
                // masterFile 참조가 이미 "처리 완료"로 기록되어 있어 실제 재처리(재매칭)가 영영 스킵되고,
                // 화면에는 교체 이전의 stale 발주/정산 데이터가 그대로 남는 버그가 있었다.
            }
        } else {
            // ── N차수(batch) 교체 ─────────────────────────────────────
            if (!kReplaceFromCompany || !kReplaceToCompany) return;
            const headers0 = masterOrderData ? ((masterOrderData[0] as any[]) || []).map((h: any) => String(h || '').trim()) : [];
            let optionColIdx = headers0.findIndex((h: string) => h.includes('옵션정보'));
            if (optionColIdx === -1) optionColIdx = headers0.findIndex((h: string) => h.includes('옵션') && !h.includes('관리코드') && !h.includes('번호'));

            const targetSessions = (companySessions[kReplaceFromCompany] || [])
                .filter(s => s.round === kReplaceRound && !!batchFiles[s.id]);
            if (targetSessions.length === 0) return;

            // ── 안전장치: 교체로 발주서에서 빠지거나 의도치 않게 다른 업체로 옮겨가는 행 경고 ──
            const batchLosses: string[] = [];
            for (const session of targetSessions) {
                const beforeRows = batchMasterRows[session.id] || [];
                const afterRows = applyRowReplacement(beforeRows, optionColIdx);
                batchLosses.push(...diffRoutingLoss(beforeRows, afterRows, pricingConfig as import('../types').PricingConfig, kReplaceFrom, optionColIdx));
            }
            if (batchLosses.length > 0) {
                const shown = batchLosses.slice(0, 20).join('\n');
                const more = batchLosses.length > 20 ? `\n… 외 ${batchLosses.length - 20}건` : '';
                if (!confirm(`⚠️ 이 교체를 적용하면 아래 ${batchLosses.length}건이 발주서에서 빠지거나 다른 업체로 옮겨집니다.\n(조정금·특수 행처럼 교체 대상이 아닌 행도 포함될 수 있습니다)\n\n${shown}${more}\n\n[확인] 그래도 교체  |  [취소] 중단`)) {
                    return;
                }
            }

            // 마스터가 바뀌므로 품목 매칭 캐시를 비운다 (1차 경로와 동일한 이유)
            clearProductMatchCache();

            const headers = masterOrderData?.[0] || [];
            const buildBatchFile = (rows: any[][], name: string): File => {
                const ws2 = XLSX.utils.aoa_to_sheet([headers, ...rows]);
                const wb2 = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb2, ws2, 'Sheet1');
                return new File([XLSX.write(wb2, { bookType: 'xlsx', type: 'array' })], name, {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                });
            };
            const kToNorm = kReplaceTo.replace(/\s+/g, '').normalize('NFC');

            // kReplaceToCompany가 이미 그 차수에 갖고 있는 배치 세션 (있으면 교체/삭제가 아니라 병합해야 함)
            const targetExistingByRound = new Map<number, SessionData>();
            (companySessions[kReplaceToCompany] || []).forEach(s => {
                if (batchFiles[s.id]) targetExistingByRound.set(s.round, s);
            });

            const newCompanySessions = { ...companySessions };
            const addedBatchFiles: Record<string, File> = {};
            const addedBatchMasterRows: Record<string, any[][]> = {};
            const addedBatchExpectedCounts: Record<string, number> = {};
            const addedBatchPlatforms: Record<string, string> = {};
            const removedIds = new Set<string>();          // from 세션에서 교체 대상만 있어 통째로 사라지는 세션
            const updatedFromRows = new Map<string, any[][]>(); // from 세션에 남는 행 (교체 대상 아닌 행)
            const mergeAppendRows = new Map<string, any[][]>(); // 기존 target 세션 id → 이어붙일 행
            const newTargetRowsByRound = new Map<number, any[][]>(); // target에 세션 없을 때 새로 만들 행
            const newTargetPlatformByRound = new Map<number, string>();
            const newSelectedIds = new Set(selectedSessionIds);
            const sessionIdMap: Record<string, string> = {}; // from 세션 id → 정산조정 이관 대상 id
            const dirtyIds = new Set<string>();             // 재처리가 필요한 살아있는 세션 (캐시만 비움, 문서는 유지)

            for (const session of targetSessions) {
                const replaced = applyRowReplacement(batchMasterRows[session.id] || [], optionColIdx);
                const moved = replaced.filter(r => String(r?.[10] || '').replace(/\s+/g, '').normalize('NFC') === kToNorm);
                const stay = replaced.filter(r => String(r?.[10] || '').replace(/\s+/g, '').normalize('NFC') !== kToNorm);
                if (moved.length === 0) continue; // 이 세션엔 교체 대상 행이 없음 → 손대지 않음

                const existingTarget = targetExistingByRound.get(session.round);
                if (existingTarget) {
                    // ★ 기존 target 세션에 "병합" — 조정금 등 원래 있던 행을 절대 밀어내지 않는다
                    mergeAppendRows.set(existingTarget.id, [...(mergeAppendRows.get(existingTarget.id) || []), ...moved]);
                    sessionIdMap[session.id] = existingTarget.id;
                    newSelectedIds.add(existingTarget.id);
                    dirtyIds.add(existingTarget.id);
                } else {
                    newTargetRowsByRound.set(session.round, [...(newTargetRowsByRound.get(session.round) || []), ...moved]);
                    if (!newTargetPlatformByRound.has(session.round)) newTargetPlatformByRound.set(session.round, batchPlatforms[session.id] || '쿠팡');
                }

                if (stay.length > 0) {
                    // from 세션은 유지하되, 교체 안 된 행만 남긴다
                    updatedFromRows.set(session.id, stay);
                    dirtyIds.add(session.id);
                    newSelectedIds.add(session.id);
                } else {
                    removedIds.add(session.id);
                    newSelectedIds.delete(session.id);
                }
            }

            if (removedIds.size === 0 && updatedFromRows.size === 0 && mergeAppendRows.size === 0 && newTargetRowsByRound.size === 0) {
                alert('이 차수에서 교체 대상 행을 찾지 못했습니다.');
                return;
            }

            // target에 세션이 없던 차수 → 새 세션 생성
            for (const [round, rows] of newTargetRowsByRound.entries()) {
                const newSessionId = `${kReplaceToCompany}-batch-${round}-${Date.now()}`;
                newCompanySessions[kReplaceToCompany] = [
                    ...(newCompanySessions[kReplaceToCompany] || []),
                    { id: newSessionId, companyName: kReplaceToCompany, round },
                ];
                addedBatchFiles[newSessionId] = buildBatchFile(rows, `k교체_${kReplaceToCompany}_${round}차.xlsx`);
                addedBatchMasterRows[newSessionId] = rows;
                addedBatchExpectedCounts[newSessionId] = rows.length;
                addedBatchPlatforms[newSessionId] = newTargetPlatformByRound.get(round) || '쿠팡';
                newSelectedIds.add(newSessionId);
                // 이 라운드의 from 세션들의 정산조정을 이 새 세션으로 이관
                targetSessions.filter(s => s.round === round && !sessionIdMap[s.id]).forEach(s => { sessionIdMap[s.id] = newSessionId; });
            }

            // from 세션 정리: 통째로 사라지는 것만 companySessions에서 제거
            newCompanySessions[kReplaceFromCompany] = (newCompanySessions[kReplaceFromCompany] || []).filter(s => !removedIds.has(s.id));
            if (newCompanySessions[kReplaceFromCompany].length === 0) delete newCompanySessions[kReplaceFromCompany];

            // 병합 대상별 최종 행 = 기존 target 세션 행 + 이번에 옮겨온 행 (조정금 등 기존 행 보존)
            const mergedTargetRows = new Map<string, any[][]>();
            mergeAppendRows.forEach((rows, id) => { mergedTargetRows.set(id, [...(batchMasterRows[id] || []), ...rows]); });

            setCompanySessions(newCompanySessions);
            setSelectedSessionIds(newSelectedIds);
            setBatchFiles(prev => {
                const n = { ...prev };
                removedIds.forEach(id => delete n[id]);
                updatedFromRows.forEach((rows, id) => { n[id] = buildBatchFile(rows, prev[id]?.name || `${kReplaceFromCompany}_잔여.xlsx`); });
                mergedTargetRows.forEach((rows, id) => { n[id] = buildBatchFile(rows, prev[id]?.name || `${kReplaceToCompany}_병합.xlsx`); });
                return { ...n, ...addedBatchFiles };
            });
            setBatchMasterRows(prev => {
                const n = { ...prev };
                removedIds.forEach(id => delete n[id]);
                updatedFromRows.forEach((rows, id) => { n[id] = rows; });
                mergedTargetRows.forEach((rows, id) => { n[id] = rows; });
                return { ...n, ...addedBatchMasterRows };
            });
            setBatchExpectedCounts(prev => {
                const n = { ...prev };
                removedIds.forEach(id => delete n[id]);
                updatedFromRows.forEach((rows, id) => { n[id] = rows.length; });
                mergedTargetRows.forEach((rows, id) => { n[id] = rows.length; });
                return { ...n, ...addedBatchExpectedCounts };
            });
            setBatchPlatforms(prev => { const n = { ...prev }; removedIds.forEach(id => delete n[id]); return { ...n, ...addedBatchPlatforms }; });

            // 사라지는 from 세션의 캐시/문서는 완전히 정리. 살아있는(dirty) 세션은 로컬 캐시만 비워
            // 새 배치파일 기준으로 재처리되게 하고, Firestore 문서는 재처리가 다시 채운다.
            const clearIds = new Set<string>([...removedIds, ...dirtyIds]);
            setAllItemSummaries(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setAllOrderRows(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setAllOrderItems(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setAllRegisteredNames(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setAllPreConsolidationByGroup(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setAllRowOrderNumbers(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setAllRowPricing(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setTotalsMap(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setExcludedCountsMap(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setAllExcludedDetails(prev => { const n = { ...prev }; clearIds.forEach(id => delete n[id]); return n; });
            setOrderLitSessions(prev => { const n = new Set(prev); clearIds.forEach(id => n.delete(id)); return n; });
            setInvoiceLitSessions(prev => { const n = new Set(prev); clearIds.forEach(id => n.delete(id)); return n; });
            removedIds.forEach(id => { handleDeleteSessionResult(id); });

            // 옛 from 세션 ID에 붙어있던 정산 조정·워크플로우·정산요약 수동수정 내역을 이관한다.
            // 병합 대상(기존 target 세션)은 자기 내역이 이미 있을 수 있으므로 덮어쓰지 않고 합친다.
            Object.entries(sessionIdMap).forEach(([oldId, newId]) => {
                if (oldId === newId) return;
                const oldAdj = (workspace as any)?.sessionAdjustments?.[oldId];
                if (Array.isArray(oldAdj) && oldAdj.length > 0) {
                    const existing = (workspace as any)?.sessionAdjustments?.[newId];
                    const mergedAdj = Array.isArray(existing) ? [...existing, ...oldAdj] : oldAdj;
                    updateWorkspaceSessionField(`sessionAdjustments.${newId}`, mergedAdj);
                    updateWorkspaceSessionField(`sessionAdjustments.${oldId}`, deleteField());
                }
                (['sessionWorkflows', 'summaryOverrides'] as const).forEach(key => {
                    const oldValue = (workspace as any)?.[key]?.[oldId];
                    if (oldValue === undefined) return;
                    const existing = (workspace as any)?.[key]?.[newId];
                    if (existing === undefined) updateWorkspaceSessionField(`${key}.${newId}`, oldValue);
                    updateWorkspaceSessionField(`${key}.${oldId}`, deleteField());
                });
            });
        }

        setKReplaceHistory(prev => [...prev, { from: kReplaceFrom, to: kReplaceTo, productMap: hasProductMap ? { ...kReplaceProductMap } : undefined, round: kReplaceRound ?? 1 } as any]);
        setKReplaceFrom('');
        setKReplaceFromCompany('');
        setKReplaceTo('');
        setKReplaceToCompany('');
        setKReplaceProductMap({});
    };

    // 등록상품명 교체를 모두 취소하고 첫 교체 직전(업로드 직후)의 1차 마스터로 되돌린다.
    // 교체는 L열(상품명)을 파괴적으로 덮어써서 "다시 원래대로 교체"로는 복구가 안 되므로,
    // 스냅샷을 그대로 복원하는 것이 유일하게 안전한 되돌리기다.
    const restoreOriginalMaster = () => {
        if (!kReplaceUndoSnapshot) return;
        if (!confirm('등록상품명 교체를 모두 취소하고 업로드 직후의 원본 1차 마스터로 되돌립니다.\n(이미 만든 N차 세션은 그대로 유지됩니다)\n\n계속할까요?')) return;
        const snap = kReplaceUndoSnapshot;
        clearProductMatchCache();
        masterOrderFileRef.current = snap.file;
        setMasterOrderFile(snap.file);
        setMasterOrderData(snap.data);
        setRowPlatformSources(snap.platformSources);
        setUploadedPlatforms(snap.platforms);
        setKReplaceHistory([]);
        setKReplaceFrom('');
        setKReplaceFromCompany('');
        setKReplaceTo('');
        setKReplaceToCompany('');
        setKReplaceProductMap({});
        setKReplaceUndoSnapshot(null);
    };

    const handleFakeMasterUpload = async (file: File) => {
        setFakeMasterOrderFile(file);
        setFakeMasterOrderData(null);
        try {
            const data = await file.arrayBuffer();
            const wb = XLSX.read(data, { type: 'array' });
            const ws = wb.Sheets[wb.SheetNames[0]];
            let json = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null }) as any[][];
            if (!json || json.length < 2) return;

            const detectedPlatform = detectPlatform(json);
            if (detectedPlatform) {
                const pc = detectedPlatform.platform;
                const dataStart = detectedPlatform.actualDataStartRow;
                const coupangHeader = new Array(31).fill('');
                coupangHeader[2] = '주문번호';
                coupangHeader[10] = '그룹명';
                coupangHeader[11] = '상품명';
                coupangHeader[22] = '수량';
                coupangHeader[26] = '받는분';
                coupangHeader[27] = '전화번호';
                coupangHeader[28] = '우편번호';
                coupangHeader[29] = '주소';
                coupangHeader[30] = '배송메세지';
                const normalized = [coupangHeader];
                for (let i = dataStart; i < json.length; i++) {
                    const row = json[i];
                    if (!row || row.every((c: any) => !c)) continue;
                    normalized.push(normalizePlatformRow(row, pc.orderColumns, detectedPlatform.columnRemap));
                }
                json = normalized;
                const normalizedSheet = XLSX.utils.aoa_to_sheet(json);
                const normalizedWb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(normalizedWb, normalizedSheet, 'Sheet1');
                const normalizedBuffer = XLSX.write(normalizedWb, { bookType: 'xlsx', type: 'array' });
                setFakeMasterOrderFile(new File([normalizedBuffer], file.name, {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                }));
            } else {
                setFakeMasterOrderFile(new File([data], file.name, {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                }));
            }
            setFakeMasterOrderData(json);
        } catch (error) { console.error("Fake master upload failed:", error); }
    };

    const handleBatchUpload = async (file: File) => {
        console.log('🚀 [배치 업로드] 시작:', file.name);
        try {
            const data = await file.arrayBuffer();
            const wb = XLSX.read(data, { type: 'array' });
            const ws = wb.Sheets[wb.SheetNames[0]];
            let json = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
            if (!json || json.length < 2) { throw new Error('유효한 주문서가 아닙니다.'); }

            // 플랫폼 감지 및 정규화 (마스터 업로드와 동일)
            const detectedPlatform = detectPlatform(json);
            if (detectedPlatform) {
                const platformName = detectedPlatform.name;
                const pc = detectedPlatform.platform;
                const dataStart = detectedPlatform.actualDataStartRow;

                // 쿠팡 형식 헤더 생성
                const coupangHeader = new Array(31).fill('');
                coupangHeader[2] = '주문번호';
                coupangHeader[10] = '그룹명';
                coupangHeader[11] = '상품명';
                coupangHeader[22] = '수량';
                coupangHeader[26] = '받는분';
                coupangHeader[27] = '전화번호';
                coupangHeader[28] = '우편번호';
                coupangHeader[29] = '주소';
                coupangHeader[30] = '배송메세지';

                const normalized = [coupangHeader];
                for (let i = dataStart; i < json.length; i++) {
                    const row = json[i];
                    if (!row || row.every((c: any) => !c)) continue;
                    normalized.push(normalizePlatformRow(row, pc.orderColumns, detectedPlatform.columnRemap));
                }

                json = normalized;
                console.log(`✅ [배치 정규화] "${platformName}" 감지됨 (${Math.round(detectedPlatform.score * 100)}% 일치)${detectedPlatform.columnRemap ? ' [열 리맵]' : ''}, 헤더행=${detectedPlatform.actualHeaderRowIdx}, 데이터시작=${dataStart}: ${json.length - 1}건 정규화`);
            }

            // 정규화된 데이터를 파일로 생성 (플랫폼 파일인 경우)
            let processedFile = file;
            if (detectedPlatform) {
                const normalizedSheet = XLSX.utils.aoa_to_sheet(json);
                const normalizedWb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(normalizedWb, normalizedSheet, 'Sheet1');
                const normalizedBuffer = XLSX.write(normalizedWb, { bookType: 'xlsx', type: 'array' });
                processedFile = new File([normalizedBuffer], file.name, {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                });
            }

            const groupColIdx = 10;
            const productColIdx = 11;
            const companyRowCounts: Record<string, number> = {};
            const companyKeywordsMap = new Map<string, string[]>();
            Object.keys(pricingConfig).forEach(name => companyKeywordsMap.set(name, getKeywordsForCompany(name, pricingConfig)));
            for (let i = 1; i < json.length; i++) {
                const rawGroup = String(json[i][groupColIdx] || '').replace(/\s+/g, '').normalize('NFC');
                // groupName이 없으면 productName으로 폴백 (토스 등 그룹명 없는 플랫폼)
                const groupVal = rawGroup || String(json[i][productColIdx] || '').replace(/\s+/g, '').normalize('NFC');
                // 매칭 열을 따로 지정한 업체로 정해지면 bestPos=-1 이라 아래 K열 탐색이 덮어쓰지 않음
                let bestCompany = matchCustomGroupColCompany(json[i], pricingConfig);
                let bestPos = bestCompany ? -1 : Infinity;
                if (!bestCompany && !groupVal) continue;
                for (const [name, keywords] of companyKeywordsMap.entries()) {
                    for (const k of keywords) {
                        const pos = groupVal.indexOf(k.replace(/\s+/g, '').normalize('NFC'));
                        if (pos !== -1 && pos < bestPos) {
                            bestPos = pos;
                            bestCompany = name;
                        }
                    }
                }
                // K열이 비어있을 때만 전체 행 폴백 (토스 등 비표준 열 구조)
                if (!bestCompany && !rawGroup) {
                    const fullRowText = json[i].map((v: any) => String(v || '')).join(' ').replace(/\s+/g, '').normalize('NFC');
                    for (const [name, keywords] of companyKeywordsMap.entries()) {
                        for (const k of keywords) {
                            const pos = fullRowText.indexOf(k.replace(/\s+/g, '').normalize('NFC'));
                            if (pos !== -1 && pos < bestPos) {
                                bestPos = pos;
                                bestCompany = name;
                            }
                        }
                    }
                }
                if (bestCompany) companyRowCounts[bestCompany] = (companyRowCounts[bestCompany] || 0) + 1;
            }
            const companiesInFile = new Set(Object.keys(companyRowCounts));
            if (companiesInFile.size === 0) { throw new Error('주문서에서 매칭되는 업체를 찾지 못했습니다. (키워드 확인 필요)'); }
            const nextRound = nextBatchRoundRef.current + 2;
            nextBatchRoundRef.current += 1;
            const batchTimeLabel = extractTimeLabelFromFileName(file.name);
            const newBatchFiles: Record<string, File> = {};
            const newExpectedCounts: Record<string, number> = {};
            const newBatchMasterRows: Record<string, any[][]> = {};
            // 이번 배치에서 추가할 세션 목록 (업체명 → 세션)
            const newSessionsByCompany: [string, SessionData][] = [];
            for (const companyName of companiesInFile) {
                if (closedCompanies.has(companyName)) continue;
                const newSessionId = `${companyName}-batch-${nextRound}-${Date.now()}`;
                const newSession: SessionData = { id: newSessionId, companyName, round: nextRound };
                newSessionsByCompany.push([companyName, newSession]);
                newBatchFiles[newSessionId] = processedFile;
                newExpectedCounts[newSessionId] = companyRowCounts[companyName] || 0;
                // 이 업체에 해당하는 마스터-포맷 행만 필터해서 저장
                const companyRows: any[][] = [];
                for (let i = 1; i < json.length; i++) {
                    const groupVal = String(json[i][groupColIdx] || '').replace(/\s+/g, '').normalize('NFC');
                    let bestCompany = matchCustomGroupColCompany(json[i], pricingConfig);
                    let bestPos = bestCompany ? -1 : Infinity;
                    if (!bestCompany && !groupVal) continue;
                    // 가장 앞 위치 매칭 업체가 이 업체와 같은지 확인
                    for (const [name, kws] of companyKeywordsMap.entries()) {
                        for (const k of kws) {
                            const pos = groupVal.indexOf(k.replace(/\s+/g, '').normalize('NFC'));
                            if (pos !== -1 && pos < bestPos) { bestPos = pos; bestCompany = name; }
                        }
                    }
                    if (bestCompany === companyName) companyRows.push(json[i]);
                }
                newBatchMasterRows[newSessionId] = companyRows;
            }
            if (batchTimeLabel) {
                setSessionTimeLabels(prev => {
                    const next = { ...prev };
                    newSessionsByCompany.forEach(([, session]) => { next[session.id] = batchTimeLabel; });
                    return next;
                });
                newSessionsByCompany.forEach(([, session]) => { saveSessionTimeLabel(session.id, batchTimeLabel, businessId).catch(() => {}); });
            }
            // functional update로 이전 배치 세션 덮어쓰기 방지
            setCompanySessions(prev => {
                const n = { ...prev };
                for (const [companyName, session] of newSessionsByCompany) {
                    n[companyName] = [...(n[companyName] || []), session];
                }
                return n;
            });
            setSelectedSessionIds(prev => {
                const next = new Set(prev);
                for (const [, session] of newSessionsByCompany) next.add(session.id);
                return next;
            });
            setBatchFiles(prev => ({ ...prev, ...newBatchFiles }));
            setBatchExpectedCounts(prev => ({ ...prev, ...newExpectedCounts }));
            setBatchMasterRows(prev => ({ ...prev, ...newBatchMasterRows }));
            // 배치 세션별 플랫폼명 저장
            const batchPlatformName = detectedPlatform ? detectedPlatform.name : '쿠팡';
            const newBatchPlatforms: Record<string, string> = {};
            for (const sessionId of Object.keys(newBatchFiles)) {
                newBatchPlatforms[sessionId] = batchPlatformName;
            }
            setBatchPlatforms(prev => ({ ...prev, ...newBatchPlatforms }));
        } catch (error) {
            console.error("Batch upload failed:", error);
            throw error;
        }
    };

    // 공통 업로드 핸들러 등록 — ref 선언 (current 할당은 아래 각 함수 선언 이후)
    const masterUploadRef = useRef<(file: File) => Promise<void>>(async () => {});
    const batchUploadRef = useRef<(file: File) => Promise<void>>(async () => {});
    const getNextRoundRef = useRef<() => number>(() => 1);
    const deleteBatchRoundRef = useRef<(round: number) => boolean>(() => false);
    const clearMasterRef = useRef<() => void>(() => {});
    const getOrderStateRef = useRef<() => { name: string; orderMethod?: string; deadline?: string; rounds: { round: number; hasData: boolean; count?: number; realShipCount?: number; timeLabel?: string }[] }[]>(() => []);
    const getCompanyInfosRef = useRef<() => { name: string; orderMethod?: string; phone?: string }[]>(() => []);
    const addReshipOrderRef = useRef<(companyName: string, mo: Omit<ManualOrder, 'id' | 'companyName'>) => Promise<boolean>>(async () => false);
    const removeReshipOrderRef = useRef<(companyName: string, csRecordId: string) => boolean>(() => false);
    const companyLastSettlementRef = useRef<Record<string, { kakaoText: string; excelText: string }>>({});
    const getLastSettlementSummariesRef = useRef<() => { companyName: string; kakaoText: string; excelText: string }[]>(() => []);
    const companyMarginRef = useRef<Record<string, number>>({});
    const getTotalMarginRef = useRef<() => number>(() => 0);
    const fakeCountRef = useRef(0);
    fakeCountRef.current = fakeOrderAnalysis.matched.length;
    const downloadCompanyMergedRef = useRef<(companyName: string) => void>(() => {});
    const downloadCompanyRoundRef = useRef<(companyName: string, round: number) => void>(() => {});
    const emailCompanyMergedRef = useRef<(companyName: string) => Promise<boolean>>(async () => false);
    const emailCompanyRoundRef = useRef<(companyName: string, round: number) => Promise<boolean>>(async () => false);
    const kakaoCompanyMergedRef = useRef<(companyName: string) => Promise<void>>(async () => {});
    const kakaoCompanyRoundRef = useRef<(companyName: string, round: number) => Promise<void>>(async () => {});
    const adminCompanyMergedRef = useRef<(companyName: string) => Promise<boolean>>(async () => false);
    const adminCompanyRoundRef = useRef<(companyName: string, round: number) => Promise<boolean>>(async () => false);
    const lotteCompanyMergedRef = useRef<(companyName: string) => Promise<boolean>>(async () => false);
    const getCompanyClosedRef = useRef<(companyName: string) => boolean>(() => false);
    const getCompanyRecordedRef = useRef<(companyName: string) => boolean>(() => false);
    const toggleCompanyClosedRef = useRef<(companyName: string) => void>(() => {});
    const toggleCompanyRecordRef = useRef<(companyName: string) => Promise<void>>(() => Promise.resolve());
    const downloadAllCompaniesRef = useRef<() => void>(() => {});
    const uploadVendorInvoiceRef = useRef((_files: File[]) => {});
    const findVendorInvoiceOwnersRef = useRef(async (_file: File): Promise<string[]> => []);
    const uploadVendorInvoiceFromEmailRef = useRef(async (_sender: string, _files: File[], _replay?: boolean) => [] as { company: string; status: EmailInvoiceStatus }[]);
    const uploadVendorInvoiceFromAdminRef = useRef(async (_company: string, _files: File[]) => [] as { company: string; status: EmailInvoiceStatus }[]);
    const uploadVendorInvoiceFromTextRef = useRef(async (_sender: string, _numbers: string[], _courier: string) => [] as { company: string; status: EmailInvoiceStatus; files?: File[] }[]);
    const getVendorEmailsRef = useRef(() => [] as string[]);
    // 메일로 받은 송장: 변환이 끝나면 쿠팡 자동 업로드 (업체 → 받은 시각). 변환 결과가 들어오면 잠깐 기다렸다가 App에 알림
    const emailAutoUploadPendingRef = useRef<Map<string, number>>(new Map());
    const emailAutoUploadTimersRef = useRef<Map<string, number>>(new Map());
    const emailAutoUploadBizRef = useRef(businessId);
    emailAutoUploadBizRef.current = businessId;
    const getInvoiceStateRef = useRef(() => [] as { name: string; uploadCount: number }[]);
    const getInvoiceMatchStateRef = useRef(() => [] as { name: string; orderCount: number; matchedCount: number; unmatchedCount: number; unmatchedOrders: { orderNum: string; recipient: string }[] }[]);
    const downloadAllInvoicesRef = useRef(() => {});
    const getInvoiceWorkbookFileRef = useRef<() => File | null>(() => null);
    const getCompanyInvoiceWorkbookFileRef = useRef<(companyName: string) => File>(() => { throw new Error('송장 데이터가 없습니다.'); });
    const resetInvoiceMatchingRef = useRef(() => {});
    // 배치 차수 카운터: React state 재렌더 대기 없이 즉시 갱신하는 ref
    masterUploadRef.current = handleMasterUpload;
    batchUploadRef.current = handleBatchUpload;
    getNextRoundRef.current = () => {
        if (!masterOrderFileRef.current) return 1;
        return nextBatchRoundRef.current + 2;
    };
    clearMasterRef.current = clearMasterFile;
    getOrderStateRef.current = () => {
        const orderedNames = companyOrder.filter(id => !isDivider(id) && id in companySessions);
        const unordered = Object.keys(companySessions).filter(n => !orderedNames.includes(n));
        return [...orderedNames, ...unordered]
            .map(companyName => ({
                name: companyName,
                orderMethod: getOrderMethod(pricingConfig[companyName]),
                deadline: pricingConfig[companyName]?.deadline,
                rounds: (companySessions[companyName] as SessionData[]).map(s => {
                    // 실배 줄 수 (합산 줄은 주문번호가 콤마로 이어져 있어 하나라도 실배면 1줄)
                    const realSet = realShipSetRef.current;
                    const rowNums = (allRowOrderNumbers[s.id]?.length ? allRowOrderNumbers[s.id] : sessionResults?.[s.id]?.rowOrderNumbers) || [];
                    const realShipCount = realSet.size === 0 ? 0 : rowNums.slice(0, allOrderRows[s.id]?.length || 0)
                        .filter((v: string) => splitOrderNumbers([v]).some(n => realSet.has(n.replace(/[^A-Z0-9]/gi, '').toUpperCase()))).length;
                    return {
                        round: s.round,
                        hasData: (allOrderRows[s.id]?.length || 0) > 0,
                        count: allOrderRows[s.id]?.length || 0,
                        realShipCount,
                        timeLabel: sessionTimeLabels[s.id] ?? sessionResults?.[s.id]?.timeLabel,
                    };
                }),
            }))
            .filter(c => c.rounds.some(r => r.hasData));
    };
    // 발주 유무와 상관없이 이 사업자에 등록된 업체 전부 — 주문서 패널의 거래 업체 등록·'오늘 발주 없음' 목록용
    getCompanyInfosRef.current = () => Object.keys(pricingConfig).map(name => ({
        name,
        orderMethod: getOrderMethod(pricingConfig[name]),
        phone: pricingConfig[name]?.phone,
    }));
    addReshipOrderRef.current = async (companyName, mo) => {
        const sessions = (companySessions[companyName] || []) as SessionData[];
        if (sessions.length === 0) return false;
        const withData = sessions.filter(s => (allOrderRows[s.id]?.length || 0) > 0);
        const target = withData.length > 0
            ? withData.reduce((a, b) => (b.round > a.round ? b : a))
            : sessions[0];
        const fn = appendRowFnsRef.current[target.id];
        if (!fn) return false;
        const { amount, label, csRecordId } = await fn({ id: `cs-${Date.now()}`, companyName, ...mo });
        // 공급가차감은 마지막 차수의 추가/차감 목록에 반영한다 (업체환불 차감과 동일한 위치 기준).
        // 정산요약(카카오/엑셀 텍스트)은 마지막 차수 카드에서 이전 차수분까지 누적 집계하므로 여기 반영하면 자동으로 합산된다.
        const lastRoundSession = sessions.reduce((a, b) => (b.round > a.round ? b : a));
        addAdjustmentFnsRef.current[lastRoundSession.id]?.(amount, label, csRecordId);
        return true;
    };
    // CS 되돌리기: 그 업체의 모든 차수에 물어보고, 기록을 가진 세션이 자기 행을 지운다.
    // 어느 차수에 붙었는지 추적할 필요 없이 기록이 있는 곳만 반응한다(없으면 아무 일도 안 일어남).
    removeReshipOrderRef.current = (companyName, csRecordId) => {
        const sessions = (companySessions[companyName] || []) as SessionData[];
        let removed = false;
        sessions.forEach(s => {
            if (removeReshipRowFnsRef.current[s.id]?.(csRecordId)) removed = true;
        });
        return removed;
    };
    getLastSettlementSummariesRef.current = () => {
        const orderedNames = companyOrder.filter(id => !isDivider(id) && id in companySessions);
        const unordered = Object.keys(companySessions).filter(n => !orderedNames.includes(n));
        return [...orderedNames, ...unordered]
            .filter(name => companyLastSettlementRef.current[name])
            .map(name => ({
                companyName: name,
                kakaoText: companyLastSettlementRef.current[name].kakaoText,
                excelText: companyLastSettlementRef.current[name].excelText,
            }));
    };
    getTotalMarginRef.current = () => {
        const activeNames = new Set(
            Object.keys(companySessions).filter(name =>
                (companySessions[name] as SessionData[]).some(s => (allOrderRows[s.id]?.length || 0) > 0)
            )
        );
        let sum = 0;
        for (const [name, margin] of Object.entries(companyMarginRef.current) as [string, number][]) {
            if (activeNames.has(name)) sum += margin;
        }
        // 실배 주문 마진은 진짜 마진이 아니므로 뺀다
        for (const name of activeNames) {
            const products = pricingConfig[name]?.products;
            if (!products) continue;
            for (const s of (companySessions[name] || []) as SessionData[]) {
                for (const item of allOrderItems[s.id] || []) {
                    if (isRealShipItem(item)) sum -= ((products[item.matchedProductKey] as any)?.margin || 0) * item.qty;
                }
            }
        }
        return sum;
    };
    // 발주서가 밖으로 나가면(다운로드·메일·어드민·카톡) 그 주문번호를 발주기록에 남긴다 → 다음 날 주문서에서 빠짐
    const recordSent = (companyName: string, sessionIds: string[], method: SentMethod, label: string, mailSig?: string) => {
        if (!businessId) return;
        const orderNumbers = splitOrderNumbers(sessionIds.flatMap(id =>
            (allRowOrderNumbers[id]?.length ? allRowOrderNumbers[id] : sessionResults?.[id]?.rowOrderNumbers) || []));
        recordSentOrders({
            businessId, businessName: businessPrefix, company: companyName, label, method,
            recordDate: workDate, orderNumbers, waitDays: pricingConfig[companyName]?.invoiceWaitDays || 2,
            ...(mailSig ? { mailSig } : {}),
        });
    };
    const sessionIdsWithRows = (companyName: string, round?: number) =>
        ((companySessions[companyName] || []) as SessionData[])
            .filter(s => (round === undefined || s.round === round) && (allOrderRows[s.id]?.length || 0) > 0)
            .map(s => s.id);
    downloadCompanyMergedRef.current = (companyName: string) => {
        handleDownloadMergedOrder(companyName);
    };
    downloadCompanyRoundRef.current = (companyName: string, round: number) => {
        const sessions = companySessions[companyName] || [];
        const session = (sessions as SessionData[]).find(s => s.round === round);
        if (!session) return;
        const rows = allOrderRows[session.id];
        if (!rows || rows.length === 0) { alert('해당 차수 발주 데이터가 없습니다.'); return; }
        const companyConfig = pricingConfig[companyName];
        if (!companyConfig) return;
        const header = getHeaderForCompany(companyName, companyConfig);
        const ws = XLSX.utils.aoa_to_sheet([header, ...sortRowsByProductName(header, rows, companyName, pricingConfig[companyName]?.orderFormFieldMap)]);
        ws['!cols'] = header.map(() => ({ wch: 15 }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '발주서');
        const dateStr = new Date().toLocaleDateString('en-CA');
        XLSX.writeFile(wb, `${dateStr} ${businessPrefix ? businessPrefix + ' ' : ''}[발주서_${companyName}] ${round}차.xlsx`);
        recordSent(companyName, [session.id], 'download', `${round}차`);
    };
    downloadAllCompaniesRef.current = () => {
        const allCompanies = Object.keys(companySessions).filter(name =>
            (companySessions[name] as SessionData[]).some(s => (allOrderRows[s.id]?.length || 0) > 0)
        );
        handleGroupDownloadOrders(allCompanies);
    };
    // 발주서 메일 전송 ─────────────────────────────────────────────
    // rows(데이터 행 배열) → xlsx base64 + 파일명. 다운로드 로직과 동일한 헤더/양식.
    const buildOrderWorkbook = (companyName: string, rows: any[][], label: string): { wb: any; filename: string } | null => {
        const companyConfig = pricingConfig[companyName];
        if (!companyConfig) return null;
        const header = getHeaderForCompany(companyName, companyConfig);
        const ws = XLSX.utils.aoa_to_sheet([header, ...sortRowsByProductName(header, rows, companyName, pricingConfig[companyName]?.orderFormFieldMap)]);
        ws['!cols'] = header.map(() => ({ wch: 15 }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '발주서');
        const dateStr = new Date().toLocaleDateString('en-CA');
        const filename = `${dateStr} ${businessPrefix ? businessPrefix + ' ' : ''}[발주서_${companyName}] ${label}.xlsx`;
        return { wb, filename };
    };
    const buildOrderXlsxBase64 = (companyName: string, rows: any[][], label: string): { base64: string; filename: string } | null => {
        const built = buildOrderWorkbook(companyName, rows, label);
        if (!built) return null;
        const base64: string = XLSX.write(built.wb, { bookType: 'xlsx', type: 'base64' });
        return { base64, filename: built.filename };
    };
    // 메일/카톡 공통 본문·제목 (업체 설정 템플릿 → 없으면 기본 양식)
    const renderOrderMessage = (companyName: string, rowCount: number, subjectLabel: string) => {
        const dateStr = new Date().toLocaleDateString('en-CA');
        // 정산요약은 마지막 차수 카드가 올려준 그날 그 업체 누적 텍스트(추가/차감·예치금 반영 후)를 그대로 쓴다.
        // 차수별이어도 첨부만 그 차수분이고 요약은 그날 합계 — 실제로 입금받는 금액이 그쪽이라서다.
        const 정산요약 = (companyLastSettlementRef.current[companyName]?.kakaoText || '').trim();
        const vars = { 업체: companyName, 사업자: businessPrefix || '', 날짜: dateStr, 차수: subjectLabel, 건수: rowCount, 정산요약 };
        const cfg = pricingConfig[companyName];
        return {
            subject: renderMailTemplate((cfg?.emailSubject || '').trim() || DEFAULT_ORDER_MAIL_SUBJECT, vars),
            text: `${renderMailTemplate((cfg?.emailBody || '').trim() || DEFAULT_ORDER_MAIL_BODY, vars)}\n\n${ORDER_MAIL_NOTICE}`,
        };
    };
    // 업체 이메일 확인 (없으면 입력받고, 원하면 업체 설정에 저장)
    const resolveCompanyEmail = (companyName: string): string | null => {
        const saved = (pricingConfig[companyName]?.email || '').trim();
        if (saved) return saved;
        const entered = window.prompt(`'${companyName}' 발주서를 보낼 이메일 주소를 입력하세요.\n(품목설정에 저장되어 있지 않습니다)`, '');
        const email = (entered || '').trim();
        if (!email) return null;
        if (window.confirm(`이 주소를 '${companyName}' 품목설정에 저장할까요?\n${email}`)) {
            const next: PricingConfig = JSON.parse(JSON.stringify(pricingConfig));
            if (next[companyName]) { next[companyName].email = email; onConfigChange(next); }
        }
        return email;
    };
    const emailInFlightRef = useRef<Set<string>>(new Set());
    const sendOrderMail = async (companyName: string, rows: any[][], label: string, subjectLabel: string, sessionIds: string[] = []): Promise<boolean> => {
        if (!rows || rows.length === 0) { alert('전송할 발주 데이터가 없습니다.'); return false; }
        const key = `${companyName}:${label}`;
        if (emailInFlightRef.current.has(key)) return false;
        const to = resolveCompanyEmail(companyName);
        if (!to) return false;
        const built = buildOrderXlsxBase64(companyName, rows, label);
        if (!built) { alert('발주서 양식 설정을 찾을 수 없습니다.'); return false; }
        const rendered = renderOrderMessage(companyName, rows.length, subjectLabel);
        // 같은 날 같은 차수를 메일로 보낸 적 있는데 발주서 내용이 바뀌었으면 제목 앞에 [재발송]
        const sig = orderRowsSig(rows);
        const prevSig = businessId ? prevMailSig(sentBatches, businessId, companyName, workDate, label) : undefined;
        const subject = prevSig && prevSig !== sig ? `[재발송] ${rendered.subject}` : rendered.subject;
        const { text } = rendered;
        emailInFlightRef.current.add(key);
        try {
            // 성공은 아이콘의 ✓로만 알린다 — 알림창이 뜨면 다음 아이콘이 안 눌려서
            await sendOrderEmail({ to, subject, text, filename: built.filename, contentBase64: built.base64 });
            recordSent(companyName, sessionIds, 'mail', label, sig);
            return true;
        } catch (e: any) {
            alert(`메일 전송 실패\n${e?.message || e}`);
            return false;
        } finally {
            emailInFlightRef.current.delete(key);
        }
    };
    // 어드민 전송: 업체 양식 발주서를 adminOutbox로 넘기면 업체 어드민 탭의 크롬 확장이 대량 주문입력(엑셀)에 올린다.
    const adminInFlightRef = useRef<Set<string>>(new Set());
    const sendOrderAdmin = async (companyName: string, rows: any[][], label: string, sessionIds: string[] = []): Promise<boolean> => {
        if (!rows || rows.length === 0) { alert('전송할 발주 데이터가 없습니다.'); return false; }
        const key = `${companyName}:${label}`;
        if (adminInFlightRef.current.has(key)) return false;
        const built = buildOrderXlsxBase64(companyName, rows, label);
        if (!built) { alert('발주서 양식 설정을 찾을 수 없습니다.'); return false; }
        const business = businessDisplayName || (businessId ? (getBusinessInfo(businessId)?.displayName || businessId) : '');
        adminInFlightRef.current.add(key);
        try {
            await sendAdminOutbox({ company: companyName, business, fileName: built.filename, fileBase64: built.base64, rowCount: rows.length, label });
            recordSent(companyName, sessionIds, 'admin', label);
            // 성공은 아이콘의 ✓로만 알린다 (어드민 탭이 '엑셀 내용 확인'까지 넘기면 주문 등록은 직접)
            return true;
        } catch (e: any) {
            alert(`어드민 전송 실패\n${e?.message || e}`);
            return false;
        } finally {
            adminInFlightRef.current.delete(key);
        }
    };
    adminCompanyRoundRef.current = async (companyName: string, round: number) => {
        const sessions = (companySessions[companyName] || []) as SessionData[];
        const session = sessions.find(s => s.round === round);
        const rows = session ? allOrderRows[session.id] : undefined;
        return sendOrderAdmin(companyName, rows || [], `${round}차`, session ? [session.id] : []);
    };
    adminCompanyMergedRef.current = async (companyName: string) => {
        const sessions = (companySessions[companyName] || []) as SessionData[];
        const mergedRows: any[][] = [];
        sessions.forEach(s => { if (allOrderRows[s.id]?.length) mergedRows.push(...allOrderRows[s.id]); });
        return sendOrderAdmin(companyName, mergedRows, '합산', sessionIdsWithRows(companyName));
    };
    // 카톡 전송: 웹에서는 특정 대화방을 지정할 수 없어 OS 공유창(→ 카카오톡 → 대화방 선택)으로 파일을 넘긴다.
    // 공유창은 파일만 확실히 전달되므로 정산 요약은 클립보드에 넣어 두고 붙여넣게 한다.
    // share()·clipboard 모두 클릭 제스처 안에서 호출돼야 해서 await 없이 바로 부른다.
    const shareOrderKakao = async (companyName: string, rows: any[][], label: string, subjectLabel: string, sessionIds: string[] = []) => {
        if (!rows || rows.length === 0) { alert('전송할 발주 데이터가 없습니다.'); return; }
        const built = buildOrderWorkbook(companyName, rows, label);
        if (!built) { alert('발주서 양식 설정을 찾을 수 없습니다.'); return; }
        // 카톡은 인사말 없이 정산 요약 블록만 복사한다.
        const summary = (companyLastSettlementRef.current[companyName]?.kakaoText || '').trim();
        const text = summary ? `=================\n[정산 요약]\n${summary}\n=================` : '';
        const buf: ArrayBuffer = XLSX.write(built.wb, { bookType: 'xlsx', type: 'array' });
        const file = new File([buf], built.filename, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const copied = !text ? Promise.resolve(false) : navigator.clipboard?.writeText(text).then(() => true, () => false) ?? Promise.resolve(false);
        let shareError = '';
        if (navigator.canShare?.({ files: [file] })) {
            try {
                await navigator.share({ files: [file] });
                recordSent(companyName, sessionIds, 'kakao', label);
                if (await copied) alert('정산 요약이 복사되어 있습니다.\n카톡 대화방에 붙여넣기(⌘V) 하세요.');
                return;
            } catch (e: any) {
                if (e?.name === 'AbortError') return;
                // 크롬은 엑셀 파일 공유를 막는다(NotAllowedError) → 아래 다운로드 방식으로 대체. 그 외 에러만 안내에 붙인다.
                if (e?.name !== 'NotAllowedError') shareError = `${e?.name || ''} ${e?.message || e}`.trim();
            }
        }
        // 공유창을 못 쓰는 경우: 파일 다운로드 + 본문 복사 후 안내
        XLSX.writeFile(built.wb, built.filename);
        recordSent(companyName, sessionIds, 'kakao', label);
        const ok = await copied;
        alert(`발주서를 다운로드했습니다.\n카톡 대화방에 파일을 끌어다 놓아 주세요.${ok ? '\n정산 요약은 복사되어 있어 붙여넣기(⌘V) 하면 됩니다.' : ''}${shareError ? `\n\n(공유 실패 원인: ${shareError})` : ''}`);
    };
    kakaoCompanyRoundRef.current = async (companyName: string, round: number) => {
        const sessions = (companySessions[companyName] || []) as SessionData[];
        const session = sessions.find(s => s.round === round);
        const rows = session ? allOrderRows[session.id] : undefined;
        await shareOrderKakao(companyName, rows || [], `${round}차`, `${round}차`, session ? [session.id] : []);
    };
    kakaoCompanyMergedRef.current = async (companyName: string) => {
        const sessions = (companySessions[companyName] || []) as SessionData[];
        const mergedRows: any[][] = [];
        sessions.forEach(s => { if (allOrderRows[s.id]?.length) mergedRows.push(...allOrderRows[s.id]); });
        await shareOrderKakao(companyName, mergedRows, '합산', '합산', sessionIdsWithRows(companyName));
    };
    emailCompanyRoundRef.current = async (companyName: string, round: number) => {
        const sessions = (companySessions[companyName] || []) as SessionData[];
        const session = sessions.find(s => s.round === round);
        const rows = session ? allOrderRows[session.id] : undefined;
        return sendOrderMail(companyName, rows || [], `${round}차`, `${round}차`, session ? [session.id] : []);
    };
    emailCompanyMergedRef.current = async (companyName: string) => {
        const sessions = (companySessions[companyName] || []) as SessionData[];
        const mergedRows: any[][] = [];
        sessions.forEach(s => { if (allOrderRows[s.id]?.length) mergedRows.push(...allOrderRows[s.id]); });
        return sendOrderMail(companyName, mergedRows, '합산', '합산', sessionIdsWithRows(companyName));
    };
    // 합산 발주서 롯데 예약: 그 업체 모든 차수의 줄을 한 줄 = 한 상자로(합산 줄은 주문번호 여럿) 발주서 미리보기 롯데 예약과 같은 흐름에 넘긴다.
    // 사업자 프로필의 윙 확장이 ALPS에 올리고 받아 온 송장번호는 통합송장의 사무실(롯데)에 들어간다.
    lotteCompanyMergedRef.current = async (companyName: string) => {
        if (!onLotteReserve) { alert('택배 양식에 롯데 양식이 없어요. 가구매 택배 설정에서 사무실(롯데) 양식을 먼저 등록해 주세요.'); return false; }
        const cfg = pricingConfig[companyName];
        const prodCol = cfg ? findProductNameColIdx(getHeaderForCompany(companyName, cfg), cfg.orderFormFieldMap) : -1;
        const picks: LotteReservePick[] = [];
        const seen = new Set<string>();
        for (const id of sessionIdsWithRows(companyName)) {
            const nums = (allRowOrderNumbers[id]?.length ? allRowOrderNumbers[id] : sessionResults?.[id]?.rowOrderNumbers) || [];
            (allOrderRows[id] || []).forEach((row: any[], ri: number) => {
                const orderNumbers = splitOrderNumbers([nums[ri]]);
                const key = orderNumbers.map(n => n.replace(/[^A-Z0-9]/gi, '').toUpperCase()).join(',');
                if (!key || seen.has(key)) return;
                seen.add(key);
                picks.push({ key, orderNumbers, productName: prodCol >= 0 ? String(row?.[prodCol] ?? '').trim() : '' });
            });
        }
        if (picks.length === 0) { alert('롯데 예약할 주문번호가 없어요.'); return false; }
        if (!confirm(`${companyName} 합산 ${picks.length}건을 사무실에서 롯데택배로 보내도록 예약할까요?\n(송장번호는 받아 오면 통합송장의 사무실(롯데)에 저절로 들어가요)`)) return false;
        return onLotteReserve(picks, companyName, () => {});
    };
    getCompanyClosedRef.current = (companyName: string) => closedCompanies.has(companyName);
    getCompanyRecordedRef.current = (companyName: string) => recordedCompanies.has(companyName);
    // deleteBatchRoundRef.current 는 handleDeleteBatchRound 선언 이후에 할당
    const onRegisterMasterUploadRef = useRef(onRegisterMasterUpload);
    onRegisterMasterUploadRef.current = onRegisterMasterUpload;
    const workDateRef = useRef(workDate);
    workDateRef.current = workDate;
    useEffect(() => {
        onRegisterMasterUploadRef.current?.({
            uploadMaster: (file) => masterUploadRef.current(file),
            uploadBatch: (file) => batchUploadRef.current(file),
            getNextRound: () => getNextRoundRef.current(),
            deleteBatchRound: (round) => deleteBatchRoundRef.current(round),
            clearMaster: () => clearMasterRef.current(),
            getOrderState: () => getOrderStateRef.current(),
            getCompanyInfos: () => getCompanyInfosRef.current(),
            downloadCompanyMerged: (companyName) => downloadCompanyMergedRef.current(companyName),
            downloadCompanyRound: (companyName, round) => downloadCompanyRoundRef.current(companyName, round),
            emailCompanyMerged: (companyName) => emailCompanyMergedRef.current(companyName),
            emailCompanyRound: (companyName, round) => emailCompanyRoundRef.current(companyName, round),
            kakaoCompanyMerged: (companyName) => kakaoCompanyMergedRef.current(companyName),
            kakaoCompanyRound: (companyName, round) => kakaoCompanyRoundRef.current(companyName, round),
            adminCompanyMerged: (companyName) => adminCompanyMergedRef.current(companyName),
            adminCompanyRound: (companyName, round) => adminCompanyRoundRef.current(companyName, round),
            lotteCompanyMerged: (companyName) => lotteCompanyMergedRef.current(companyName),
            downloadAllCompanies: () => downloadAllCompaniesRef.current(),
            getCompanyClosed: (companyName) => getCompanyClosedRef.current(companyName),
            getCompanyRecorded: (companyName) => getCompanyRecordedRef.current(companyName),
            toggleCompanyClosed: (companyName) => toggleCompanyClosedRef.current(companyName),
            toggleCompanyRecord: (companyName) => toggleCompanyRecordRef.current(companyName),
            setWorkDate: (date) => setWorkDate(date),
            getWorkDate: () => workDateRef.current,
            uploadVendorInvoice: (files) => uploadVendorInvoiceRef.current(files),
            findVendorInvoiceOwners: (file) => findVendorInvoiceOwnersRef.current(file),
            uploadVendorInvoiceFromEmail: (sender, files, replay) => uploadVendorInvoiceFromEmailRef.current(sender, files, replay),
            uploadVendorInvoiceFromAdmin: (company, files) => uploadVendorInvoiceFromAdminRef.current(company, files),
            uploadVendorInvoiceFromText: (sender, numbers, courier) => uploadVendorInvoiceFromTextRef.current(sender, numbers, courier),
            getVendorEmails: () => getVendorEmailsRef.current(),
            getInvoiceState: () => getInvoiceStateRef.current(),
            getInvoiceMatchState: () => getInvoiceMatchStateRef.current(),
            downloadInvoice: (companyName) => wsInvoiceDownloadRef.current(companyName),
            downloadAllInvoices: () => downloadAllInvoicesRef.current(),
            getInvoiceWorkbookFile: () => getInvoiceWorkbookFileRef.current(),
            getCompanyInvoiceWorkbookFile: (companyName) => getCompanyInvoiceWorkbookFileRef.current(companyName),
            resetInvoiceMatching: () => resetInvoiceMatchingRef.current(),
            getLastSettlementSummaries: () => getLastSettlementSummariesRef.current(),
            getTotalMargin: () => getTotalMarginRef.current(),
            // 가구매 명단 중 이 사업자 주문서에서 찾은 주문 수
            getFakeCount: () => fakeCountRef.current,
            addReshipOrder: (companyName, mo) => addReshipOrderRef.current(companyName, mo),
            removeReshipOrder: (companyName, csRecordId) => removeReshipOrderRef.current(companyName, csRecordId),
        });
    // 마운트 시 1회만 실행 - onRegisterMasterUpload dep 변경 시 재실행하면 루프 발생
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 범용 택배 양식 다운로드: 템플릿 매핑에 따라 주문 데이터 채워서 다운로드
    const handleCourierDownload = async (template: CourierTemplate) => {
        const activeCourierFile = fakeMasterOrderFile ?? masterOrderFile;
        if (!activeCourierFile) { alert('원본 주문서를 먼저 업로드해주세요.'); return; }

        try {
            // 1차 마스터 파일 읽기
            const masterData = await activeCourierFile.arrayBuffer();
            const masterWb = XLSX.read(masterData, { type: 'array' });
            const masterWs = masterWb.Sheets[masterWb.SheetNames[0]];
            const masterAoa: any[][] = XLSX.utils.sheet_to_json(masterWs, { header: 1 });

            const fakeOrderNums = resolveFakeOrderNumbers(effectiveFakeInput, { normalize: true });
            if (fakeOrderNums.size === 0) { alert('가구매 명단에 주문번호가 없습니다.'); return; }

            // 2차+ 배치 파일 행도 합치기
            const allRows: any[][] = [...masterAoa.slice(1)];
            (Object.values(batchMasterRows) as any[][][]).forEach(batchRows => {
                allRows.push(...batchRows);
            });

            const rows: any[][] = [[...template.headers]];
            const notFoundOrders: string[] = [];
            const seenOrderNums = new Set<string>();
            const { mapping, fixedValues } = template;

            for (const row of allRows) {
                if (!row) continue;
                const orderNum = String(row[2] || '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
                if (!fakeOrderNums.has(orderNum)) continue;
                if (seenOrderNums.has(orderNum)) continue;
                seenOrderNums.add(orderNum);

                const recipientName = String(row[26] || '').trim();
                const phone = String(row[27] || '').trim();
                const address = String(row[29] || '').trim();
                const originalOrderNum = String(row[2] || '').trim();

                if (!recipientName) { notFoundOrders.push(originalOrderNum); }

                const newRow = new Array(template.headers.length).fill('');
                newRow[mapping.orderNumber] = originalOrderNum;
                newRow[mapping.recipientName] = recipientName;
                newRow[mapping.recipientPhone] = phone;
                newRow[mapping.recipientAddress] = address;
                // 운송장번호 열은 비워둠 (택배사가 채움)
                // 고정값 채우기
                Object.entries(fixedValues).forEach(([colIdx, value]) => {
                    newRow[Number(colIdx)] = value;
                });
                // 보내는사람 열(들)에 현재 사업자명 자동 입력 (고정값 설정과 무관하게 항상 현재 사업자명으로 덮어씀)
                resolveSenderColumns(template).forEach(idx => { newRow[idx] = businessPrefix; });
                rows.push(newRow);
            }

            const matchedCount = rows.length - 1;
            if (matchedCount === 0) { alert('원본 주문서에서 가구매 명단과 매칭되는 주문을 찾지 못했습니다.'); return; }

            const ws = XLSX.utils.aoa_to_sheet(rows);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
            const fullTmplName = template.label ? `${template.name} (${template.label})` : template.name;
            const tmplSuffix = fullTmplName.includes('사무실') ? '사무실' : fullTmplName.includes('대행') ? '택배대행' : fullTmplName;
            XLSX.writeFile(wb, `${new Date().toLocaleDateString('en-CA')} ${businessPrefix} 가구매 ${tmplSuffix}.xlsx`);

            if (notFoundOrders.length > 0) {
                alert(`${template.name} ${matchedCount}건 다운로드 완료!\n\n배송정보 누락 ${notFoundOrders.length}건: ${notFoundOrders.join(', ')}`);
            }
        } catch (err: any) {
            console.error(`${template.name} 처리 오류:`, err);
            alert(`${template.name} 파일 생성 중 오류가 발생했습니다: ` + err.message);
        }
    };

    // 범용 운송장 파일 업로드: 템플릿 매핑에 따라 주문번호/운송장번호 매칭
    const handleCourierFileUpload = async (template: CourierTemplate, file: File) => {
        const activeCourierFile = fakeMasterOrderFile ?? masterOrderFile;
        if (!activeCourierFile) { alert('원본 주문서를 먼저 업로드해주세요.'); return; }
        setCourierFiles(prev => ({ ...prev, [template.id]: file }));
        setCourierResults(prev => { const n = { ...prev }; delete n[template.id]; return n; });
        setCourierMatchedRows(prev => { const n = { ...prev }; delete n[template.id]; return n; });
        try {
            // 운송장 파일 읽기: 양식 상관없이 제목줄·주문번호·송장번호 열을 찾음 (모든 시트)
            const fakeOrderNums = resolveFakeOrderNumbers(effectiveFakeInput, { normalize: true });
            if (fakeOrderNums.size === 0) { alert('가구매 명단에 주문번호가 없습니다.'); return; }
            const courierWb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
            const sheets = courierWb.SheetNames.map(n => XLSX.utils.sheet_to_json<any[]>(courierWb.Sheets[n], { header: 1 }));
            const trackingMap = readCourierTrackingMap(sheets, template, fakeOrderNums);
            console.log(`[가구매송장] trackingMap: ${trackingMap.size}건`);

            // 원본 주문서 + 2차+ 배치 행에서 매칭
            const masterData = await activeCourierFile.arrayBuffer();
            const masterWb = XLSX.read(masterData, { type: 'array' });
            const masterWs = masterWb.Sheets[masterWb.SheetNames[0]];
            const masterAoa: any[][] = XLSX.utils.sheet_to_json(masterWs, { header: 1 });

            console.log(`[가구매송장] 가구매 주문번호: ${fakeOrderNums.size}건`);

            const header = masterAoa[0] || [];
            const allRows: any[][] = [...masterAoa.slice(1)];
            (Object.values(batchMasterRows) as any[][][]).forEach(batchRows => {
                allRows.push(...batchRows);
            });

            // 플랫폼 감지 → invoiceColumns로 송장번호/택배사 열 위치 결정
            const masterPlatformName = uploadedPlatforms.length > 0 ? uploadedPlatforms[0].name : '';
            const masterPlatformConfig = masterPlatformName && platformConfigs?.[masterPlatformName] ? platformConfigs[masterPlatformName] : null;
            const invCols = masterPlatformConfig?.invoiceColumns;
            const outTrackingCol = invCols?.trackingNumber ?? 4;
            const outCourierCol = invCols?.courierName ?? 3;

            const matchedRows: any[][] = [header];
            const notFoundOrders: string[] = [];
            const seenOrderNums = new Set<string>();
            for (const row of allRows) {
                if (!row) continue;
                const orderNum = String(row[2] || '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
                if (!fakeOrderNums.has(orderNum)) continue;
                if (seenOrderNums.has(orderNum)) continue;
                seenOrderNums.add(orderNum);
                const tracking = trackingMap.get(orderNum);
                if (tracking) {
                    const newRow = [...row];
                    while (newRow.length <= Math.max(outTrackingCol, outCourierCol)) newRow.push('');
                    newRow[outCourierCol] = template.name;
                    newRow[outTrackingCol] = tracking;
                    matchedRows.push(newRow);
                } else {
                    notFoundOrders.push(String(row[2] || ''));
                }
            }

            const matchedCount = matchedRows.length - 1;
            setCourierResults(prev => ({ ...prev, [template.id]: { matched: matchedCount, total: fakeOrderNums.size, notFound: notFoundOrders } }));
            if (matchedCount > 0) setCourierMatchedRows(prev => ({ ...prev, [template.id]: matchedRows }));
        } catch (err: any) {
            console.error(`${template.name} 운송장 처리 오류:`, err);
            alert(`${template.name} 운송장 파일 처리 중 오류가 발생했습니다: ` + err.message);
        }
    };

    // 범용 운송장 매칭 결과 다운로드
    const handleCourierResultDownload = (templateId: string) => {
        const rows = courierMatchedRows[templateId];
        if (!rows) return;
        const tmpl = courierTemplates.find((t: CourierTemplate) => t.id === templateId);
        const fullTmplName = tmpl ? (tmpl.label ? `${tmpl.name} (${tmpl.label})` : tmpl.name) : '택배';
        const tmplSuffix = fullTmplName.includes('사무실') ? '사무실' : fullTmplName.includes('대행') ? '택배대행' : fullTmplName;
        const ws = XLSX.utils.aoa_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '주문서');
        XLSX.writeFile(wb, `${new Date().toLocaleDateString('en-CA')} ${businessPrefix} ${tmplSuffix} 운송장완료.xlsx`);
    };

    const handleCourierTemplateDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id) return;
        const oldIndex = courierTemplates.findIndex((t: CourierTemplate) => t.id === active.id);
        const newIndex = courierTemplates.findIndex((t: CourierTemplate) => t.id === over.id);
        if (oldIndex === -1 || newIndex === -1) return;
        saveCourierTemplates(arrayMove(courierTemplates, oldIndex, newIndex));
    };

    const handleAddManualOrder = (e: React.FormEvent) => {
        e.preventDefault();
        if (!manualInput.companyName || !manualInput.recipientName || manualSelectedProducts.length === 0) {
            alert('업체, 수령자 이름, 품목은 필수입니다.'); return;
        }
        if (editingOrderId) {
            const item = manualSelectedProducts[0];
            setManualOrders(prev => prev.map(o => o.id === editingOrderId ? {
                ...o, companyName: manualInput.companyName, recipientName: manualInput.recipientName,
                phone: manualInput.phone, address: manualInput.address, productName: item.productName,
                qty: parseInt(item.qty) || 1, memo: manualInput.memo
            } : o));
            setEditingOrderId(null);
        } else {
            const newOrders: ManualOrder[] = manualSelectedProducts.map((item, idx) => ({
                id: `mo-${Date.now()}-${idx}`, companyName: manualInput.companyName, recipientName: manualInput.recipientName,
                phone: manualInput.phone, address: manualInput.address, productName: item.productName, qty: parseInt(item.qty) || 1,
                memo: manualInput.memo
            }));
            setManualOrders(prev => [...prev, ...newOrders]);
            setSelectedManualOrderIds(prev => new Set([...prev, ...newOrders.map(o => o.id)]));
        }
        setManualInput(prev => ({ ...prev, recipientName: '', phone: '', address: '', memo: '' }));
        setManualSelectedProducts([]);
    };

    const handleAddServiceOrders = useCallback((drafts: ServiceOrderDraft[]) => {
        const stamp = Date.now();
        const newOrders: ManualOrder[] = drafts.map((d, idx) => ({ ...d, id: `mo-${stamp}-svc${idx}` }));
        setManualOrders(prev => [...prev, ...newOrders]);
        setSelectedManualOrderIds(prev => new Set([...prev, ...newOrders.map(o => o.id)]));
    }, []);

    const handleStartEditManualOrder = (o: ManualOrder) => {
        setEditingOrderId(o.id);
        const productKey = Object.entries(pricingConfig[o.companyName]?.products ?? {}).find(([, p]: [string, any]) => (p.orderFormName || p.displayName) === o.productName)?.[0] ?? '';
        setManualInput({ companyName: o.companyName, recipientName: o.recipientName, phone: o.phone, address: o.address, memo: o.memo ?? '' });
        setManualSelectedProducts([{ productKey, productName: o.productName, qty: String(o.qty) }]);
    };

    const handleCancelEditManualOrder = () => {
        setEditingOrderId(null);
        setManualInput({ companyName: '', recipientName: '', phone: '', address: '', memo: '' });
        setManualSelectedProducts([]);
    };

    const handleQuickSelect = (person: { name: string, phone: string, address: string }) => {
        setManualInput(prev => ({ ...prev, recipientName: person.name, phone: person.phone, address: person.address }));
    };

    // 주소변경을 이미 만든 오늘 발주서에 바로 반영: 모든 업체·차수 세션에 물어보고, 그 주문 줄이 있는 세션이 고친다
    const applyAddressToMadePOs = (change: AddressChange): { rows: number; companies: string[] } => {
        let rows = 0;
        const companies: string[] = [];
        Object.entries(companySessions).forEach(([name, sessions]) => {
            let n = 0;
            ((sessions || []) as SessionData[]).forEach(sess => { n += patchAddressFnsRef.current[sess.id]?.(change) || 0; });
            if (n > 0) { rows += n; companies.push(name); markAddressChangesApplied([change], name, workDate); }
        });
        return { rows, companies };
    };

    const handleRemoveRedirectedManualOrders = useCallback((ids: string[]) => {
        const drop = new Set(ids);
        manualRemoveReasonRef.current = '대신 보내기로 옮김';
        setManualOrders(prev => prev.filter(o => !drop.has(o.id)));
        setSelectedManualOrderIds(prev => new Set([...prev].filter(id => !drop.has(id))));
    }, []);

    const handleRemoveManualOrder = (id: string) => {
        manualRemoveReasonRef.current = '직접 지움';
        setManualOrders(prev => prev.filter(o => o.id !== id));
        setSelectedManualOrderIds(prev => { const next = new Set(prev); next.delete(id); return next; });
    };

    const handleToggleManualOrderSelection = (id: string) => {
        setSelectedManualOrderIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    // 비용관리/품목별관리에서 계좌 입력 시 입금목록에 자동 등록 (계좌번호 미입력 건은 추가하지 않음)
    const addAutoDepositTransfer = (bankName: string, accountNumber: string, amount: number, label: string): string | undefined => {
        const bank = bankName.trim();
        const account = accountNumber.trim();
        if (!account || amount <= 0) return undefined;
        const id = `auto-deposit-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
        setManualTransfers(prev => [...prev, { id, label, bankName: bank || '은행', accountNumber: account, amount }]);
        return id;
    };

    const handleAddExpense = () => {
        if (!newExpense.amount || parseInt(newExpense.amount) <= 0) return;
        const amount = parseInt(newExpense.amount);
        const depositTransferId = addAutoDepositTransfer(newExpense.bankName, newExpense.accountNumber, amount, newExpense.description || newExpense.category);
        setExpenses(prev => [...prev, {
            id: `exp-${Date.now()}`,
            category: newExpense.category,
            amount,
            description: newExpense.description,
            bankName: newExpense.bankName || undefined,
            accountNumber: newExpense.accountNumber || undefined,
            depositTransferId,
        }]);
        setNewExpense(prev => ({ ...prev, amount: '', description: '', bankName: '', accountNumber: '' }));
    };

    const handleAddReturnItem = () => {
        if (!returnCompany || !returnProductKey || !returnCount || parseInt(returnCount) <= 0) return;
        const p = returnProducts.find(p => p.key === returnProductKey);
        if (!p) return;
        const qty = parseInt(returnCount);
        const totalMargin = -(p.margin * qty);
        const depositTransferId = addAutoDepositTransfer(returnBankName, returnAccountNumber, -totalMargin, returnMemo || `${returnCompany} ${p.name} 반품`);
        setReturns(prev => [...prev, {
            id: `ret-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            company: returnCompany, productKey: returnProductKey, productName: p.name,
            registeredName: returnRegisteredName || undefined,
            count: qty, marginPerUnit: p.margin, totalMargin, memo: returnMemo || undefined,
            orderDate: returnOrderDate || undefined, type: '반품',
            bankName: returnBankName || undefined, accountNumber: returnAccountNumber || undefined, depositTransferId,
        }]);
        setReturnProductKey(''); setReturnCount('1'); setReturnMemo(''); setReturnBankName(''); setReturnAccountNumber('');
    };

    const handleAddDirectItem = () => {
        if (!returnCompany || !returnProductKey || !returnDirectAmount || parseInt(returnDirectAmount) <= 0) return;
        const p = returnProducts.find(p => p.key === returnProductKey);
        const amount = parseInt(returnDirectAmount);
        const depositTransferId = addAutoDepositTransfer(returnBankName, returnAccountNumber, amount, returnMemo || `${returnCompany} ${p?.name || itemType}`);
        setReturns(prev => [...prev, {
            id: `ret-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            company: returnCompany, productKey: returnProductKey, productName: p?.name || itemType,
            registeredName: returnRegisteredName || undefined,
            count: 1, marginPerUnit: amount, totalMargin: -amount,
            memo: returnMemo || undefined, orderDate: returnOrderDate || undefined, type: itemType,
            bankName: returnBankName || undefined, accountNumber: returnAccountNumber || undefined, depositTransferId,
        }]);
        setReturnProductKey(''); setReturnDirectAmount(''); setReturnMemo(''); setReturnBankName(''); setReturnAccountNumber('');
    };

    const handleAddManualTransfer = (e: React.FormEvent) => {
        e.preventDefault();
        if (!newTransfer.label || !newTransfer.amount) return;
        const transfer: ManualTransfer = {
            id: `manual-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            label: newTransfer.label, bankName: newTransfer.bankName || '은행', accountNumber: newTransfer.accountNumber || '계좌', amount: parseInt(newTransfer.amount) || 0
        };
        setManualTransfers(prev => [...prev, transfer]);
        setNewTransfer({ label: '', bankName: '', accountNumber: '', amount: '' });
    };

    const handleAddCompanyAdjustment = (companyName: string, amountStr: string) => {
        const parsedAmount = parseInt(amountStr);
        if (!amountStr || isNaN(parsedAmount) || parsedAmount <= 0) return;
        const config = pricingConfig[companyName];
        const transfer: ManualTransfer = {
            id: `adj-${companyName}-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            label: `${companyName}(수동)`, companyName: companyName, bankName: config?.bankName || '은행', accountNumber: config?.accountNumber || '계좌', amount: parsedAmount, isAdjustment: true
        };
        setManualTransfers(prev => [...prev, transfer]);
    };

    const handleDeleteManualTransfer = (id: string) => { transferRemoveReasonRef.current = '직접 지움'; setManualTransfers(prev => prev.filter(t => t.id !== id)); };

    const handleResetSessionData = (companyName: string, sessionId: string, round: number) => {
        if (!confirm(`${companyName} ${round}차의 정산 데이터를 초기화할까요?`)) return;
        const newId = `${companyName}-${round}-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;
        setTotalsMap(prev => { const next = { ...prev }; delete next[sessionId]; return next; });
        setExcludedCountsMap(prev => { const next = { ...prev }; delete next[sessionId]; return next; });
        setAllExcludedDetails(prev => { const next = { ...prev }; delete next[sessionId]; return next; });
        setAllOrderRows(prev => { const next = { ...prev }; delete next[sessionId]; return next; });
        setAllInvoiceRows(prev => { const next = { ...prev }; delete next[sessionId]; return next; });
        setAllUploadInvoiceRows(prev => { const next = { ...prev }; delete next[sessionId]; return next; });
        setAllHeaders(prev => { const next = { ...prev }; delete next[sessionId]; return next; });
        setAllSummaries(prev => { const next = { ...prev }; delete next[sessionId]; return next; });
        setCompanySessions(prev => ({ ...prev, [companyName]: prev[companyName].map(s => s.id === sessionId ? { ...s, id: newId } : s) }));
        setSelectedSessionIds(prev => { const next = new Set(prev); next.delete(sessionId); next.add(newId); return next; });
    };

    const handleToggleClosed = (companyName: string) => {
        setClosedCompanies(prev => {
            const next = new Set(prev);
            const isClosing = !next.has(companyName);
            if (next.has(companyName)) next.delete(companyName);
            else next.add(companyName);
            if (isClosing) {
                const sendNotif = (title: string, body: string) => {
                    if (Notification.permission === 'granted') {
                        new Notification(title, { body });
                    } else if (Notification.permission !== 'denied') {
                        Notification.requestPermission().then(p => {
                            if (p === 'granted') new Notification(title, { body });
                        });
                    }
                };
                sendNotif(`${companyName} 마감`, '마감 처리되었습니다.');
            }
            return next;
        });
    };

    const handleGroupClose = (companies: string[]) => {
        setClosedCompanies(prev => {
            const allClosed = companies.every(c => prev.has(c));
            const next = new Set(prev);
            if (allClosed) {
                companies.forEach(c => next.delete(c));
            } else {
                companies.forEach(c => next.add(c));
            }
            return next;
        });
    };

    const handleGroupDownloadOrders = (companies: string[]) => {
        let downloaded = 0;
        companies.forEach(companyName => {
            const sessions = companySessions[companyName] || [];
            const mergedRows: any[][] = [];
            sessions.forEach(s => {
                if (allOrderRows[s.id] && allOrderRows[s.id].length > 0) mergedRows.push(...allOrderRows[s.id]);
            });
            if (mergedRows.length === 0) return;
            const companyConfig = pricingConfig[companyName];
            if (!companyConfig) return;
            const header = getHeaderForCompany(companyName, companyConfig);
            const ws = XLSX.utils.aoa_to_sheet([header, ...sortRowsByProductName(header, mergedRows, companyName, pricingConfig[companyName]?.orderFormFieldMap)]);
            ws['!cols'] = header.map(() => ({ wch: 15 }));
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, '발주서');
            const dateStr = new Date().toLocaleDateString('en-CA');
            XLSX.writeFile(wb, `${dateStr} ${businessPrefix ? businessPrefix + ' ' : ''}[발주서_${companyName}] 합산.xlsx`);
            recordSent(companyName, sessionIdsWithRows(companyName), 'download', '합산');
            sessions.forEach(s => setOrderLitSessions(prev => { const n = new Set(prev); n.delete(s.id); return n; }));
            downloaded++;
        });
        if (downloaded === 0) alert('다운받을 발주 데이터가 없습니다.');
    };

    // 세션별 경고 집계(업체명 포함) → 부모에게 전달
    const [sessionWarningsMap, setSessionWarningsMap] = useState<Record<string, { company: string; hasWarning: boolean }>>({});
    const handleSessionWarningUpdate = useCallback((sessionId: string, hasWarning: boolean, companyName: string) => {
        setSessionWarningsMap(prev => {
            const existing = prev[sessionId];
            if (existing && existing.hasWarning === hasWarning && existing.company === companyName) return prev;
            return { ...prev, [sessionId]: { company: companyName, hasWarning } };
        });
    }, []);
    const onHasWarningsRef = useRef(onHasWarnings);
    onHasWarningsRef.current = onHasWarnings;
    useEffect(() => {
        const warningCompanies = new Set<string>();
        Object.values(sessionWarningsMap).forEach(({ company, hasWarning }) => {
            if (hasWarning) warningCompanies.add(company);
        });
        onHasWarningsRef.current?.(warningCompanies.size > 0, Array.from(warningCompanies));
    }, [sessionWarningsMap]);

    // 빠른 다운로드 바: 부모에게 미다운로드 업체 수와 다운로드 함수 전달
    const onStatusUpdateRef = useRef(onStatusUpdate);
    useEffect(() => { onStatusUpdateRef.current = onStatusUpdate; });
    const handleGroupDownloadOrdersRef = useRef(handleGroupDownloadOrders);
    useEffect(() => { handleGroupDownloadOrdersRef.current = handleGroupDownloadOrders; });
    const pricingConfigRef = useRef(pricingConfig);
    useEffect(() => { pricingConfigRef.current = pricingConfig; });

    useEffect(() => {
        const litCompanies = [...new Set(
            [...orderLitSessions].flatMap(sid => {
                for (const [name, sessions] of Object.entries(companySessions) as [string, SessionData[]][]) {
                    if (sessions.some((s: SessionData) => s.id === sid)) return [name];
                }
                return [];
            })
        )];
        onStatusUpdateRef.current?.({
            litCount: litCompanies.length,
            downloadAll: () => handleGroupDownloadOrdersRef.current(
                litCompanies.length > 0 ? litCompanies : Object.keys(pricingConfigRef.current)
            ),
        });
    }, [orderLitSessions, companySessions]);

    /** 주문번호 정규화 — useInvoiceMerger.normalizeOrderNum과 동일 규칙 (엑셀 "12345.0" 대응) */
    const normVendorKey = (v: any): string => {
        if (v == null) return '';
        let s = String(v).trim();
        if (s.endsWith('.0')) s = s.slice(0, -2);
        return s.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    };

    /** 업체 송장파일에서 주문번호로 보이는 값(8자리 이상)을 전부 뽑는다 — 열 위치를 몰라도 된다 */
    const extractVendorFileKeys = async (file: File): Promise<Set<string>> => {
        const keys = new Set<string>();
        try {
            if (typeof XLSX === 'undefined' || !XLSX?.read) return keys;
            const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
            const aoa: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
            for (const row of aoa) {
                if (!Array.isArray(row)) continue;
                for (const cell of row) { const k = normVendorKey(cell); if (k.length >= 8) keys.add(k); }
            }
        } catch { /* 파싱 실패 → 빈 집합 → 아래에서 예전 동작(전체 배포)으로 폴백 */ }
        return keys;
    };

    /** 이 업체에 실제로 발주한 주문번호(묶음배송번호 포함). 발주서 생성 시 세션별로 저장해 둔 값 */
    const getCompanyOrderedKeys = (companyName: string): Set<string> => {
        const keys = new Set<string>();
        for (const s of ((companySessions[companyName] || []) as SessionData[])) {
            const saved = sessionResults?.[s.id];
            const lists = [
                allRowOrderNumbers[s.id]?.length ? allRowOrderNumbers[s.id] : saved?.rowOrderNumbers,
                allRowBundleNumbers[s.id]?.length ? allRowBundleNumbers[s.id] : saved?.rowBundleNumbers,
            ];
            for (const list of lists) for (const v of (list || [])) { const k = normVendorKey(v); if (k) keys.add(k); }
        }
        return keys;
    };

    // 통합송장변환 패널이 올린 업체 송장파일을 "그 파일에 실제로 들어있는 업체"에게만 넘긴다.
    // 예전엔 모든 업체 줄에 같은 파일을 다 뿌렸다. 그러면 파일과 무관한 업체 줄에서 품목 키워드
    // 매칭이 0건이 되고, useInvoiceMerger의 그룹체크 폴백이 "키워드 설정이 잘못됐다"고 오판해
    // 키워드를 무시한 채 주문서 전체와 대조한다. 주문서(마스터)는 모든 업체가 공유하므로
    // 그 폴백의 가드("잘못 뿌려진 파일은 주문번호가 그 주문서에 없다")는 항상 뚫렸고,
    // 연두 송장 400건이 서한푸드 줄에서도 400건으로 똑같이 생성됐다(발주는 40건인데).
    // → 파일에 그 업체의 발주 주문번호가 하나라도 있어야 파일을 준다. 발주 40건이면 최대 40건.
    // 어느 업체와도 안 겹치는 파일은 판단 근거가 없으므로 예전처럼 전체에 뿌린다(기능 축소 방지).
    uploadVendorInvoiceRef.current = (files: File[]) => {
        const allCompanies = Object.keys(companySessions);
        void (async () => {
            const fileKeys = await Promise.all(files.map(extractVendorFileKeys));
            const ownedKeys = new Map<string, Set<string>>();
            for (const c of allCompanies) ownedKeys.set(c, getCompanyOrderedKeys(c));

            const owned: Record<string, File[]> = {};
            const orphans: File[] = [];
            const enriched = new Set<number>();
            // 주문번호 없는 파일(서한푸드 등) → 받는분 연락처로 맞는 업체를 찾아 주문번호 붙인 파일로
            for (let i = 0; i < files.length; i++) {
                if (fileKeys[i].size > 0 && allCompanies.some(c => { for (const k of ownedKeys.get(c) || []) if (fileKeys[i].has(k)) return true; return false; })) continue;
                for (const c of allCompanies) {
                    const fixed = await attachOrderNumbersByPhone(c, files[i]);
                    if (fixed) { (owned[c] = owned[c] || []).push(fixed); enriched.add(i); }
                }
            }
            files.forEach((f, i) => {
                if (enriched.has(i)) return;
                const owners = allCompanies.filter(c => {
                    const own = ownedKeys.get(c);
                    if (!own || own.size === 0) return false; // 발주 주문번호를 모르는 업체는 판단 보류
                    for (const k of own) if (fileKeys[i].has(k)) return true;
                    return false;
                });
                if (owners.length > 0) {
                    owners.forEach(c => { (owned[c] = owned[c] || []).push(f); });
                    console.log(`[송장] 파일 배정: ${f.name} → ${owners.join(', ')}`);
                } else {
                    orphans.push(f);
                }
            });

            // 다른 파일을 올리면 앞서 맞게 들어간 업체 송장이 사라지던 것(마니팜 변환됐다가 미매칭, 나리찬 왔다갔다):
            //  - 주인 못 찾은 파일을 전체 업체에 뿌리며 기존 파일을 덮어썼고, 같은 업체 새 파일도 앞 파일을 덮어썼다.
            //  → 주인 있는 파일은 앞 파일에 쌓고(같은 이름은 새 것으로 교체), 주인 못 찾은 파일은 아직 송장 없는 업체에만 준다.
            setVendorFiles(prev => {
                const next = { ...prev };
                Object.entries(owned).forEach(([c, fs]) => {
                    emailAutoUploadPendingRef.current.set(c, Date.now());
                    const names = new Set(fs.map(f => f.name));
                    next[c] = [...(next[c] || []).filter(f => !names.has(f.name)), ...fs];
                });
                if (orphans.length > 0) {
                    const empty = allCompanies.filter(c => !(next[c]?.length));
                    empty.forEach(c => { next[c] = orphans; emailAutoUploadPendingRef.current.set(c, Date.now()); });
                    console.log(`[송장] ⚠ 파일 주인 못 찾음: ${orphans.map(f => f.name).join(', ')} → 송장 없는 업체에만(${empty.join(', ') || '없음'})`);
                }
                return next;
            });
        })();
    };

    // 통합송장변환 패널: 파일명으로 사업자를 못 찾았을 때(예: 업체가 "조애농원"으로 오타 낸 파일명)
    // 파일 안의 주문번호로 이 사업자의 어느 업체 발주인지 찾는다. 겹치는 업체가 없으면 빈 배열.
    findVendorInvoiceOwnersRef.current = async (file: File) => {
        const keys = await extractVendorFileKeys(file);
        if (keys.size === 0) return [];
        return Object.keys(companySessions).filter(c => {
            for (const k of getCompanyOrderedKeys(c)) if (keys.has(k)) return true;
            return false;
        });
    };

    // 메일로 온 송장: 보낸 주소 =품목/업체 탭에 저장된 그 업체 이메일이므로 주문번호로 업체를 찾을 필요 없이
    // 그 업체 줄에만 넣는다. 같은 업체가 여러 사업자에 있으면 사업자마다 호출되므로, 파일에 이 사업자의
    // 발주 주문번호가 있는지만 확인해 남의 사업자 송장이 섞이지 않게 한다.
    // 하루에 여러 번(차수별) 오는 송장은 앞 파일을 지우지 않고 쌓아서 함께 병합한다.
    getVendorEmailsRef.current = () =>
        [...new Set(Object.keys(pricingConfig || {}).flatMap(c => splitEmails(pricingConfig[c]?.email)))];

    uploadVendorInvoiceFromEmailRef.current = async (sender: string, files: File[], replay = false) => {
        const from = sender.trim().toLowerCase();
        const companies = Object.keys(pricingConfig || {}).filter(c => splitEmails(pricingConfig[c]?.email).includes(from));
        if (companies.length === 0) return [];
        // 새로고침 뒤 다시 넣는 메일(replay)도 자동 업로드 대상 — 이미 올린 줄은 App에서 빼고 새 줄만 올림
        void replay;
        return acceptVendorInvoiceFiles(companies, files, `[메일송장] ${from}`);
    };

    // 메일 본문에 송장번호만 적어 보낸 회신(엑셀 없음): 그 업체에 오늘 보낸 합산 발주서에 송장번호를 채운
    // 송장 파일을 만들어 엑셀로 받은 것과 똑같이 그 업체 줄에 넣는다(양식 헤더 그대로라 매칭 키가 맞는다).
    // 어느 주문 송장인지 확실할 때만 넣는다 — 발주 1건(묶음 1개)에 송장번호 1개. 그 밖엔 'ambiguous'로 대기.
    uploadVendorInvoiceFromTextRef.current = async (sender: string, numbers: string[], courier: string) => {
        const from = sender.trim().toLowerCase();
        const companies = Object.keys(pricingConfig || {}).filter(c => splitEmails(pricingConfig[c]?.email).includes(from));
        const results: { company: string; status: EmailInvoiceStatus; files?: File[] }[] = [];
        for (const c of companies) {
            const ids = sessionIdsWithRows(c);
            const rows: any[][] = [];
            const keys = new Set<string>();
            for (const id of ids) {
                const nums = (allRowOrderNumbers[id]?.length ? allRowOrderNumbers[id] : sessionResults?.[id]?.rowOrderNumbers) || [];
                (allOrderRows[id] || []).forEach((row: any[], ri: number) => {
                    rows.push([...row]);
                    keys.add(splitOrderNumbers([nums[ri]]).map(n => normVendorKey(n)).filter(Boolean).sort().join(',') || `row${id}:${ri}`);
                });
            }
            if (rows.length === 0) { results.push({ company: c, status: 'no-order' }); continue; }
            if (keys.size !== 1 || numbers.length !== 1) {
                console.log(`[메일송장·본문] ${c}: 발주 ${keys.size}건 / 본문 송장번호 ${numbers.length}개 → 자동 매칭 안 함`);
                results.push({ company: c, status: 'ambiguous' });
                continue;
            }
            const cfg = pricingConfig[c];
            const aoa = buildBodyInvoiceAoa(getHeaderForCompany(c, cfg), rows, numbers[0], courier, cfg);
            const ws = XLSX.utils.aoa_to_sheet(aoa);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, '송장');
            const buf: ArrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
            const file = new File([buf], `${workDate || new Date().toLocaleDateString('en-CA')} ${c} 메일본문송장 ${numbers[0]}.xlsx`,
                { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const [res] = await acceptVendorInvoiceFiles([c], [file], `[메일송장·본문] ${from}`);
            results.push({ ...res, files: res?.status === 'ok' ? [file] : undefined });
        }
        return results;
    };

    // 업체 어드민(adminplus)에서 확장이 받아 온 송장: 업체명이 정해져 있으니 그 업체 줄에만 넣는다.
    uploadVendorInvoiceFromAdminRef.current = async (company: string, files: File[]) =>
        pricingConfig?.[company] ? acceptVendorInvoiceFiles([company], files, '[어드민송장]', { orderNumberOnly: true }) : [];

    // 주문번호 없이 온 업체 송장파일(서한푸드: 자기 장부를 날짜별 시트째 보냄, 주문번호 칸 없음)을
    // 받는분 연락처(안심번호)로 이 업체 발주 줄과 맞춰, 주문번호 칸을 붙인 파일로 바꾼다.
    // 연락처는 한 주문에만 나오는 것만 쓴다(송하인 연락처처럼 모든 줄에 같은 번호는 제외).
    // 시트가 여럿이면 맞는 줄이 가장 많은 시트 하나만 쓴다(옛 날짜 시트가 섞이지 않게). 하나도 안 맞으면 null.
    const attachOrderNumbersByPhone = async (c: string, file: File): Promise<File | null> => {
        if (typeof XLSX === 'undefined' || !XLSX?.read) return null;
        const phoneOf = (v: any) => { const d = String(v ?? '').replace(/\D/g, ''); return /^0\d{9,11}$/.test(d) ? d : ''; };
        const orders = new Map<string, Set<string>>(); // 연락처 → 주문번호들
        for (const id of sessionIdsWithRows(c)) {
            const nums = (allRowOrderNumbers[id]?.length ? allRowOrderNumbers[id] : sessionResults?.[id]?.rowOrderNumbers) || [];
            (allOrderRows[id] || []).forEach((row: any[], ri: number) => {
                const order = String(nums[ri] ?? '').trim();
                if (!order || !Array.isArray(row)) return;
                for (const cell of row) {
                    const p = phoneOf(cell);
                    if (!p) continue;
                    if (!orders.has(p)) orders.set(p, new Set());
                    orders.get(p)!.add(order);
                }
            });
        }
        const byPhoneAll = new Map<string, string>();
        for (const [p, set] of orders) if (set.size === 1) byPhoneAll.set(p, [...set][0]);
        if (byPhoneAll.size === 0) return null;
        try {
            const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
            let best: { aoa: any[][]; hits: number } | null = null;
            let byPhone = byPhoneAll;
            for (const name of wb.SheetNames) {
                const aoa: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
                // 파일에서 두 줄 이상에 나오는 번호(보내는 사람·주문자 번호)는 받는분 번호가 아니라서 뺀다.
                // 오늘 주문이 1건이면 우리 쪽에선 '한 주문에만' 나오는 번호라 걸러지지 않아, 파일 쪽에서도 본다.
                const rowCount = new Map<string, number>();
                for (const r of aoa) if (Array.isArray(r)) for (const p of new Set(r.map(phoneOf).filter(Boolean))) rowCount.set(p, (rowCount.get(p) || 0) + 1);
                const sheetPhones = new Map([...byPhoneAll].filter(([p]) => (rowCount.get(p) || 0) === 1));
                const hits = aoa.filter(r => Array.isArray(r) && r.some(cell => sheetPhones.has(phoneOf(cell)))).length;
                if (hits > 0 && (!best || hits > best.hits)) { best = { aoa, hits }; byPhone = sheetPhones; }
            }
            if (!best) return null;
            const header = getHeaderForCompany(c, pricingConfig[c]) || [];
            const ourOrderCol = header.findIndex((h: any) => /주문번호|묶음배송/.test(String(h ?? '').replace(/\s+/g, '')));
            const width = Math.max(...best.aoa.map(r => (Array.isArray(r) ? r.length : 0)));
            const col = Math.max(width, ourOrderCol);
            const headerRow = Math.max(0, best.aoa.findIndex(r => Array.isArray(r) && r.some(cell => /받는|수취|수령|송장/.test(String(cell ?? '')))));
            const out = best.aoa.map((r, ri) => {
                const row = Array.isArray(r) ? [...r] : [];
                while (row.length < col) row.push('');
                const hit = row.map(phoneOf).find(p => byPhone.has(p));
                row[col] = hit ? byPhone.get(hit) : (ri === headerRow ? '주문번호' : '');
                return row;
            });
            const nwb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(nwb, XLSX.utils.aoa_to_sheet(out), '송장');
            const buf: ArrayBuffer = XLSX.write(nwb, { bookType: 'xlsx', type: 'array' });
            console.log(`[송장] ${c}: 주문번호 없는 파일 ${file.name} → 연락처로 ${best.hits}줄 맞춰 주문번호 붙임`);
            return new File([buf], file.name.replace(/\.xlsx?$/i, '') + ' (주문번호).xlsx',
                { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        } catch { return null; }
    };

    // 메일·어드민 송장 공통: 파일에 이 사업자의 발주 주문번호가 있을 때만 그 업체 줄에 쌓는다(차수별 여러 파일 함께 병합).
    // orderNumberOnly: 어드민 엑셀처럼 거래처주문번호(=쿠팡 주문번호)가 늘 있는 파일은 연락처로 맞추지 않는다
    // (12/9 마니팜: 오늘 주문이 목록에 없자 모든 줄의 주문자연락처로 엉뚱한 송장이 붙음).
    const acceptVendorInvoiceFiles = async (companies: string[], files: File[], tag: string, opts: { orderNumberOnly?: boolean } = {}) => {
        const fileKeys = await Promise.all(files.map(extractVendorFileKeys));
        const results: { company: string; status: EmailInvoiceStatus }[] = [];
        const assigned: Record<string, File[]> = {};
        for (const c of companies) {
            if (!((companySessions[c] || []) as SessionData[]).length) { results.push({ company: c, status: 'no-order' }); continue; }
            const own = getCompanyOrderedKeys(c);
            let mine = own.size === 0 ? files : files.filter((_, i) => { for (const k of own) if (fileKeys[i].has(k)) return true; return false; });
            if (mine.length === 0 && !opts.orderNumberOnly) {
                // 주문번호 없는 파일 → 받는분 연락처로 맞춰 주문번호를 붙여 넣는다
                const fixed = (await Promise.all(files.map(f => attachOrderNumbersByPhone(c, f)))).filter((f): f is File => !!f);
                if (fixed.length > 0) mine = fixed;
            }
            if (mine.length === 0) { results.push({ company: c, status: 'no-match' }); continue; }
            assigned[c] = mine;
            results.push({ company: c, status: 'ok' });
            emailAutoUploadPendingRef.current.set(c, Date.now());
            console.log(`${tag} → ${c}: ${mine.map(f => f.name).join(', ')}`);
        }
        if (Object.keys(assigned).length > 0) {
            setVendorFiles(prev => {
                const next = { ...prev };
                Object.entries(assigned).forEach(([c, fs]) => {
                    const existing = next[c] || [];
                    const seen = new Set(existing.map(f => f.name + f.size));
                    next[c] = [...existing, ...fs.filter(f => !seen.has(f.name + f.size))];
                });
                return next;
            });
        }
        return results;
    };

    // 통합 송장 변환 패널의 "초기화" 버튼: 업로드된 업체송장/매칭 결과를 실제로 비움
    // (allUploadInvoiceRows/allHeaders만 지우면 sessionResults의 uploadInvoiceRows fallback 때문에
    //  배지 카운트가 부활하므로 Firestore에 저장된 값도 같이 비워야 함)
    resetInvoiceMatchingRef.current = () => {
        setVendorFiles({});
        setAllUploadInvoiceRows({});
        setAllHeaders({});
        // setState 업데이터 함수 안에서 다른 setState(handleSaveSessionResult)를 호출하면
        // React가 업데이터를 여러 번 호출할 수 있어(StrictMode 등) Firestore에 중복 저장되거나
        // 최종 state가 꼬일 수 있음 → 지울 대상만 먼저 순수하게 계산한 뒤, 저장은 별도로 수행
        setSessionResults(prev => {
            if (!prev) return prev;
            let changed = false;
            const next: Record<string, SessionResultData> = { ...prev };
            Object.keys(prev).forEach(sid => {
                const data: SessionResultData = prev[sid];
                const rows = typeof data.uploadInvoiceRows === 'string'
                    ? JSON.parse(data.uploadInvoiceRows)
                    : (data.uploadInvoiceRows || []);
                if (rows.length > 0) {
                    next[sid] = { ...data, uploadInvoiceRows: [] } as SessionResultData;
                    changed = true;
                }
            });
            if (!changed) return prev;
            Object.keys(next).forEach(sid => {
                if (next[sid] !== prev[sid]) saveSessionResult(sid, next[sid], businessId);
            });
            return next;
        });
    };

    // 같은 주문서 줄인지(택배사·송장 칸은 빼고 비교). 한 주문에 품목이 둘이면 주문번호가 같은 줄이 둘이라 주문번호로 거르면 한 줄만 남는다.
    const courierRowIdentity = (row: any[]) => JSON.stringify(row.map((v, i) => (i === 3 || i === 4 ? '' : v)));

    // 가구매 택배(App 레벨 통합 패널)에서 매칭된 운송장 행 중, 이미 다른 경로로 매칭된 주문번호(existingKeys)와 겹치지 않는 것만 반환
    const getExtraFakeCourierRowsByKeys = useCallback((existingKeys: Set<string>): any[][] => {
        if (!fakeOrderCourierRows || fakeOrderCourierRows.length === 0) return [];
        const seen = new Set<string>();
        const extras: any[][] = [];
        for (const row of fakeOrderCourierRows) {
            const key = String(row[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
            const id = courierRowIdentity(row);
            if (!key || existingKeys.has(key) || seen.has(id)) continue;
            seen.add(id);
            extras.push(row);
        }
        return extras;
    }, [fakeOrderCourierRows]);

    // 발주서(업체)에서 롯데 예약해 받아 온 송장 행 중 그 업체 것. 가구매가 아니라 업체 송장으로 친다.
    const getLotteCompanyRows = useCallback((companyName: string, existingKeys: Set<string> = new Set()): any[][] => {
        if (!fakeOrderCourierRows || !lotteCompanyByOrder) return [];
        const seen = new Set<string>();
        const out: any[][] = [];
        for (const row of fakeOrderCourierRows) {
            const key = String(row[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
            const id = courierRowIdentity(row);
            if (!key || lotteCompanyByOrder[key] !== companyName || existingKeys.has(key) || seen.has(id)) continue;
            seen.add(id);
            out.push(row);
        }
        return out;
    }, [fakeOrderCourierRows, lotteCompanyByOrder]);

    const getExtraFakeCourierRows = useCallback((existingRows: any[][]): any[][] => {
        const existingKeys = new Set(existingRows.map(r => String(r[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase()));
        return getExtraFakeCourierRowsByKeys(existingKeys);
    }, [getExtraFakeCourierRowsByKeys]);


    getInvoiceStateRef.current = () => {
        const result: { name: string; uploadCount: number }[] = [];
        (Object.entries(companySessions) as [string, SessionData[]][]).forEach(([name, sessions]) => {
            let count = 0;
            sessions.forEach(s => {
                const mem = allUploadInvoiceRows[s.id];
                if (mem && mem.length > 0) { count += mem.length; return; }
                const saved = sessionResults?.[s.id];
                if (saved) {
                    const rows = typeof saved.uploadInvoiceRows === 'string' ? JSON.parse(saved.uploadInvoiceRows) : (saved.uploadInvoiceRows || []);
                    count += rows.length;
                }
            });
            count += getLotteCompanyRows(name).length;
            if (count > 0) result.push({ name, uploadCount: count });
        });

        // 가구매 항목: 명단 주문번호와 매칭되는 upload invoice 행 수 (+ 가구매 택배로 매칭된 행 수, 중복 제외)
        if (effectiveFakeInput.trim()) {
            const fakeNums = resolveFakeOrderNumbers(effectiveFakeInput, { normalize: true });
            if (fakeNums.size > 0) {
                let fakeCount = 0;
                const countedKeys = new Set<string>();
                (Object.entries(companySessions) as [string, SessionData[]][]).forEach(([, sessions]) => {
                    sessions.forEach(s => {
                        const rows = allUploadInvoiceRows[s.id];
                        if (rows && rows.length > 0) {
                            rows.forEach(row => {
                                const num = String(row[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
                                if (fakeNums.has(num)) { fakeCount++; countedKeys.add(num); }
                            });
                            return;
                        }
                        const saved = sessionResults?.[s.id];
                        if (saved) {
                            const savedRows: any[][] = typeof saved.uploadInvoiceRows === 'string' ? JSON.parse(saved.uploadInvoiceRows) : (saved.uploadInvoiceRows || []);
                            savedRows.forEach(row => {
                                const num = String(row[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
                                if (fakeNums.has(num)) { fakeCount++; countedKeys.add(num); }
                            });
                        }
                    });
                });
                fakeCount += getExtraFakeCourierRowsByKeys(countedKeys).filter(r => fakeNums.has(String(r[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase())).length;
                if (fakeCount > 0) result.push({ name: '가구매', uploadCount: fakeCount });
            }
        }

        return result;
    };

    // 통합송장변환 패널: 업체별 발주 대비 송장 매칭/미매칭 현황.
    // 발주·매칭을 "주문 단위"(묶음배송번호 우선, 없으면 주문번호)로 통일해서 센다.
    //  - 예전엔 발주=발주서 행 수, 매칭=업로드송장 행 수라 자동합산/분할이 있으면 단위가 어긋나
    //    "발주 1건인데 매칭 31건" 같은 모순이 배지에 그대로 찍혔다.
    //  - 각 주문을 실제 업로드송장 행의 번호와 대조해 매칭/미매칭을 판정하므로 세 숫자가 항상 정합.
    getInvoiceMatchStateRef.current = () => {
        const orderedNames = companyOrder.filter(id => !isDivider(id) && id in companySessions);
        const unordered = Object.keys(companySessions).filter(n => !orderedNames.includes(n));
        const norm = (v: any) => String(v ?? '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
        const parseRows = (v: any): any[][] => {
            if (Array.isArray(v)) return v;
            if (typeof v === 'string') { try { return JSON.parse(v); } catch { return []; } }
            return [];
        };
        return [...orderedNames, ...unordered]
            .map(name => {
                const sessions = (companySessions[name] || []) as SessionData[];
                type OE = { bundle: string; order: string; recipient: string };
                let orderCount = 0, matchedCount = 0, fallbackUsed = false;
                const unmatchedOrders: { orderNum: string; recipient: string }[] = [];

                sessions.forEach(s => {
                    const saved = sessionResults?.[s.id];

                    // 이 세션의 주문 단위 목록 확보: 메모리 → 저장본 → 행-정렬 배열 zip
                    let entries: OE[] = [];
                    const items = (allOrderItems[s.id]?.length ? allOrderItems[s.id] : saved?.orderItems) || [];
                    if (items.length > 0) {
                        entries = items.map((it: any) => ({
                            bundle: norm(it.bundleNumber), order: norm(it.orderNumber), recipient: it.recipientName || '',
                        }));
                    } else {
                        const bundles = (allRowBundleNumbers[s.id]?.length ? allRowBundleNumbers[s.id] : saved?.rowBundleNumbers) || [];
                        const orders = (allRowOrderNumbers[s.id]?.length ? allRowOrderNumbers[s.id] : saved?.rowOrderNumbers) || [];
                        const names = (allRowRecipientNames[s.id]?.length ? allRowRecipientNames[s.id] : saved?.rowRecipientNames) || [];
                        const n = Math.max(bundles.length, orders.length);
                        for (let i = 0; i < n; i++) entries.push({ bundle: norm(bundles[i]), order: norm(orders[i]), recipient: names[i] || '' });
                    }
                    // 주문 단위 중복 제거 (묶음배송번호, 없으면 주문번호)
                    const seen = new Set<string>();
                    const uniq: OE[] = [];
                    for (const e of entries) {
                        const k = e.bundle || e.order;
                        if (!k || seen.has(k)) continue;
                        seen.add(k); uniq.push(e);
                    }

                    // 실제 매칭된 업로드송장 행에서 번호로 보이는 셀을 전부 후보 키로 (헤더 배치 무관)
                    const invRows = parseRows(allUploadInvoiceRows[s.id]?.length ? allUploadInvoiceRows[s.id] : saved?.uploadInvoiceRows);
                    const matchedKeys = new Set<string>();
                    for (const r of invRows) {
                        if (!Array.isArray(r)) continue;
                        for (const cell of r) { const v = norm(cell); if (v.length >= 8) matchedKeys.add(v); }
                    }

                    if (uniq.length > 0) {
                        orderCount += uniq.length;
                        for (const e of uniq) {
                            const hit = (e.bundle && matchedKeys.has(e.bundle)) || (e.order && matchedKeys.has(e.order));
                            if (hit) matchedCount++;
                            else unmatchedOrders.push({ orderNum: e.order || e.bundle, recipient: e.recipient });
                        }
                    } else {
                        // 주문 단위 목록을 못 구한 세션(옛 저장본 등) — 예전 근사 방식으로 폴백
                        fallbackUsed = true;
                        orderCount += saved?.orderCount || parseRows(allOrderRows[s.id]?.length ? allOrderRows[s.id] : saved?.orderRows).length;
                        matchedCount += invRows.length;
                        (allInvoiceFailures[s.id] || []).forEach(f => unmatchedOrders.push({ orderNum: f.orderNum, recipient: f.recipient }));
                    }
                });

                // 롯데 예약 송장: 발주서에 남은 주문이면 위에서 매칭으로, 발주서에서 빠진 주문이면 발주·매칭 둘 다 1건씩
                const lotteRows = getLotteCompanyRows(name);
                if (lotteRows.length > 0) {
                    const lotteKeys = new Set<string>(lotteRows.map(r => norm(r[2])));
                    const stillUnmatched = unmatchedOrders.filter(o => !lotteKeys.has(norm(o.orderNum)));
                    const nowMatched = unmatchedOrders.length - stillUnmatched.length;
                    unmatchedOrders.length = 0; unmatchedOrders.push(...stillUnmatched);
                    matchedCount += nowMatched;
                    const listed = new Set<string>();
                    sessions.forEach(s => {
                        const saved = sessionResults?.[s.id];
                        const items = (allOrderItems[s.id]?.length ? allOrderItems[s.id] : saved?.orderItems) || [];
                        items.forEach((it: any) => listed.add(norm(it.orderNumber)));
                        ((allRowOrderNumbers[s.id]?.length ? allRowOrderNumbers[s.id] : saved?.rowOrderNumbers) || [])
                            .forEach((v: any) => splitOrderNumbers([v]).forEach(n => listed.add(norm(n))));
                    });
                    const outside = [...lotteKeys].filter((k: string) => !listed.has(k)).length;
                    orderCount += outside; matchedCount += outside;
                }

                const dedupUnmatched = Array.from(
                    new Map(unmatchedOrders.map((o, i) => [o.orderNum || `__${o.recipient}_${i}`, o])).values()
                );
                if (matchedCount > orderCount) orderCount = matchedCount; // 폴백 단위 불일치 방어
                const unmatchedCount = fallbackUsed
                    ? Math.max(Math.max(0, orderCount - matchedCount), dedupUnmatched.length)
                    : Math.max(0, orderCount - matchedCount);
                const manualCount = sessions.reduce((n, s) => n + (allManualInvoiceCounts[s.id] || 0), 0);
                return { name, orderCount, matchedCount, unmatchedCount, unmatchedOrders: dedupUnmatched, manualCount };
            })
            .filter(c => c.orderCount > 0 || c.manualCount > 0);
    };

    // 항상 최신 state를 참조하는 ref 기반 다운로드 함수 (stale closure 방지)
    const wsInvoiceDownloadRef = useRef((_companyName: string) => {});
    // 업체 하나의 업로드용 송장 (가구매는 명단 주문번호와 맞는 행만). 없으면 이유 글자
    const buildCompanyInvoiceWorkbook = (companyName: string): { wb: any; fileName: string } | string => {
        // 가구매 전용 다운로드: 명단 주문번호와 매칭되는 행만 추출
        if (companyName === '가구매') {
            const fakeNums = resolveFakeOrderNumbers(effectiveFakeInput, { normalize: true });
            if (fakeNums.size === 0) return '가구매 명단이 비어있습니다.';
            const mergedRows: any[][] = [];
            let headerRow: any[] = [];
            (Object.entries(companySessions) as [string, SessionData[]][]).forEach(([, sessions]) => {
                (sessions as SessionData[]).forEach(s => {
                    let rows: any[][] = allUploadInvoiceRows[s.id] || [];
                    let hdr: any[] | undefined = allHeaders[s.id];
                    if (rows.length === 0 && sessionResults?.[s.id]) {
                        const saved = sessionResults[s.id];
                        rows = typeof saved.uploadInvoiceRows === 'string' ? JSON.parse(saved.uploadInvoiceRows) : (saved.uploadInvoiceRows || []);
                        hdr = saved.header;
                    }
                    if (rows.length > 0) {
                        if (!headerRow.length && hdr?.length) headerRow = hdr;
                        rows.forEach(row => {
                            const num = String(row[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
                            if (fakeNums.has(num)) mergedRows.push(row);
                        });
                    }
                });
            });
            mergedRows.push(...getExtraFakeCourierRows(mergedRows).filter(r => fakeNums.has(String(r[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase())));
            if (!mergedRows.length) return '가구매 매칭된 송장 데이터가 없습니다.';
            // 업체송장 세션이 하나도 없고 가구매 택배 행만 있는 경우 헤더가 비어 1행에 컬럼이 없는 파일이 됨 → 원본 주문서 헤더로 보강
            if (!headerRow.length) {
                const masterHeader = (fakeMasterOrderData ?? masterOrderData)?.[0];
                if (masterHeader?.length) headerRow = masterHeader as any[];
            }
            const wb = XLSX.utils.book_new();
            const aoa = headerRow.length ? [headerRow, ...mergedRows] : mergedRows;
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '업로드용');
            const dateStr = new Date().toLocaleDateString('en-CA');
            return { wb, fileName: `${dateStr}_${businessPrefix ? businessPrefix + '_' : ''}가구매[업로드용_송장].xlsx` };
        }

        const sessions = (companySessions[companyName] || []) as SessionData[];
        const mergedRows: any[][] = [];
        let headerRow: any[] = [];
        sessions.forEach(s => {
            // 인메모리(현재 세션) 우선
            let rows: any[][] = allUploadInvoiceRows[s.id] || [];
            let hdr: any[] | undefined = allHeaders[s.id];
            // Firestore 데이터 fallback (페이지 리로드 후 등)
            if (rows.length === 0 && sessionResults?.[s.id]) {
                const saved = sessionResults[s.id];
                rows = typeof saved.uploadInvoiceRows === 'string' ? JSON.parse(saved.uploadInvoiceRows) : (saved.uploadInvoiceRows || []);
                hdr = saved.header;
            }
            if (rows.length > 0) {
                if (!headerRow.length && hdr?.length) headerRow = hdr;
                mergedRows.push(...rows);
            }
        });
        // 발주서에서 롯데 예약한 주문의 롯데 송장 (업체 송장에 이미 있는 주문은 빼고)
        const lotteRows = getLotteCompanyRows(companyName, new Set(mergedRows.map(r => String(r[2] || '').replace(/[^A-Z0-9]/gi, '').toUpperCase())));
        if (lotteRows.length) {
            mergedRows.push(...lotteRows);
            if (!headerRow.length) {
                const masterHeader = (fakeMasterOrderData ?? masterOrderData)?.[0];
                if (masterHeader?.length) headerRow = masterHeader as any[];
            }
        }
        if (!mergedRows.length) return `${companyName} 송장 데이터가 없습니다.`;
        const wb = XLSX.utils.book_new();
        const aoa = headerRow.length ? [headerRow, ...mergedRows] : mergedRows;
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '업로드용');
        const dateStr = new Date().toLocaleDateString('en-CA');
        return { wb, fileName: `${dateStr} [송장] ${businessPrefix ? businessPrefix + ' ' : ''}${companyName} 업로드용.xlsx` };
    };

    wsInvoiceDownloadRef.current = (companyName: string) => {
        const result = buildCompanyInvoiceWorkbook(companyName);
        if (typeof result === 'string') { alert(result); return; }
        XLSX.writeFile(result.wb, result.fileName);
    };

    // 업체마다 송장이 오는 시간이 달라서, 그 업체 송장만 쿠팡에 올릴 때 쓰는 파일
    getCompanyInvoiceWorkbookFileRef.current = (companyName: string) => {
        const result = buildCompanyInvoiceWorkbook(companyName);
        if (typeof result === 'string') throw new Error(result);
        const binary: ArrayBuffer = XLSX.write(result.wb, { bookType: 'xlsx', type: 'array' });
        return new File([binary], result.fileName, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    };


    const buildInvoiceWorkbook = (): { wb: any; fileName: string } | null => {
        const mergedRows: any[][] = [];
        let headerRow: any[] = [];
        (Object.entries(companySessions) as [string, SessionData[]][]).forEach(([, sessions]) => {
            (sessions as SessionData[]).forEach(s => {
                let rows: any[][] = allUploadInvoiceRows[s.id] || [];
                let hdr: any[] | undefined = allHeaders[s.id];
                if (rows.length === 0 && sessionResults?.[s.id]) {
                    const saved = sessionResults[s.id];
                    rows = typeof saved.uploadInvoiceRows === 'string' ? JSON.parse(saved.uploadInvoiceRows) : (saved.uploadInvoiceRows || []);
                    hdr = saved.header;
                }
                if (rows.length > 0) {
                    if (!headerRow.length && hdr?.length) headerRow = hdr;
                    mergedRows.push(...rows);
                }
            });
        });
        mergedRows.push(...getExtraFakeCourierRows(mergedRows));
        if (mergedRows.length === 0) return null;
        // 업체송장 세션 없이 가구매 택배 행만 있는 경우 헤더가 비므로 원본 주문서 헤더로 보강
        if (!headerRow.length) {
            const masterHeader = (fakeMasterOrderData ?? masterOrderData)?.[0];
            if (masterHeader?.length) headerRow = masterHeader as any[];
        }
        const wb = XLSX.utils.book_new();
        const aoa = headerRow.length ? [headerRow, ...mergedRows] : mergedRows;
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '업로드용');
        const dateStr = new Date().toLocaleDateString('en-CA');
        const fileName = `${dateStr} [송장] ${businessPrefix ? businessPrefix + ' ' : ''}통합 업로드용.xlsx`;
        return { wb, fileName };
    };

    downloadAllInvoicesRef.current = () => {
        const result = buildInvoiceWorkbook();
        if (!result) { alert('다운로드할 송장 데이터가 없습니다.'); return; }
        XLSX.writeFile(result.wb, result.fileName);
    };

    getInvoiceWorkbookFileRef.current = () => {
        const result = buildInvoiceWorkbook();
        if (!result) return null;
        const binary: ArrayBuffer = XLSX.write(result.wb, { bookType: 'xlsx', type: 'array' });
        return new File([binary], result.fileName, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    };

    const handleAddSession = (companyName: string) => {
        if (closedCompanies.has(companyName)) return;
        const newSessionId = `${companyName}-${Date.now()}`;
        setCompanySessions(prev => {
            const current = prev[companyName] || [];
            const nextRound = current.length + 1;
            const newSession: SessionData = { id: newSessionId, companyName, round: nextRound };
            return { ...prev, [companyName]: [...current, newSession] };
        });
        setSelectedSessionIds(prev => { const next = new Set(prev); next.add(newSessionId); return next; });
    };

    const handleRemoveSession = (companyName: string, sessionId: string) => {
        if (!confirm('이 차수의 작업 줄을 삭제하시겠습니까?')) return;
        setCompanySessions(prev => ({ ...prev, [companyName]: prev[companyName].filter(s => s.id !== sessionId) }));
        setTotalsMap(prev => { const n = { ...prev }; delete n[sessionId]; return n; });
        setExcludedCountsMap(prev => { const n = { ...prev }; delete n[sessionId]; return n; });
        setAllExcludedDetails(prev => { const n = { ...prev }; delete n[sessionId]; return n; });
        setSelectedSessionIds(prev => { const next = new Set(prev); next.delete(sessionId); return next; });
    };

    const handleDeleteBatchRound = (round: number): boolean => {
        if (!confirm(`${round}차 주문서를 삭제하시겠습니까?\n워크스테이션의 ${round}차 발주서도 함께 사라집니다.`)) return false;
        const sessionIds = Object.keys(batchFiles).filter(id => id.match(new RegExp(`-batch-${round}-`)));
        setBatchFiles(prev => { const n = { ...prev }; sessionIds.forEach(id => delete n[id]); return n; });
        setBatchExpectedCounts(prev => { const n = { ...prev }; sessionIds.forEach(id => delete n[id]); return n; });
        setBatchMasterRows(prev => { const n = { ...prev }; sessionIds.forEach(id => delete n[id]); return n; });
        setBatchPlatforms(prev => { const n = { ...prev }; sessionIds.forEach(id => delete n[id]); return n; });
        setCompanySessions(prev => {
            const n = { ...prev };
            for (const company of Object.keys(n)) n[company] = n[company].filter(s => !sessionIds.includes(s.id));
            return n;
        });
        setTotalsMap(prev => { const n = { ...prev }; sessionIds.forEach(id => delete n[id]); return n; });
        setExcludedCountsMap(prev => { const n = { ...prev }; sessionIds.forEach(id => delete n[id]); return n; });
        setAllExcludedDetails(prev => { const n = { ...prev }; sessionIds.forEach(id => delete n[id]); return n; });
        setSelectedSessionIds(prev => { const next = new Set(prev); sessionIds.forEach(id => next.delete(id)); return next; });
        setSessionTimeLabels(prev => { const n = { ...prev }; sessionIds.forEach(id => delete n[id]); return n; });
        return true;
    };
    deleteBatchRoundRef.current = handleDeleteBatchRound;

    const handleVendorFileChange = (companyName: string, files: File[]) => {
        if (files.length > 0) emailAutoUploadPendingRef.current.set(companyName, Date.now());
        setVendorFiles(prev => {
            const newState = { ...prev };
            if (files.length > 0) newState[companyName] = files; else delete newState[companyName];
            return newState;
        });
    };

    const handleResultUpdate = useCallback((sessionId: string, totalPrice: number, excludedCount: number = 0, excludedDetails: ExcludedOrder[] = []) => {
        setTotalsMap(prev => ({ ...prev, [sessionId]: totalPrice }));
        setExcludedCountsMap(prev => ({ ...prev, [sessionId]: excludedCount }));
        setAllExcludedDetails(prev => ({ ...prev, [sessionId]: excludedDetails }));
    }, []);

    // Toast 알림 시스템
    type ToastItem = { id: number; companyName: string; orderCount: number; sessionId: string };
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    const toastIdRef = useRef(0);
    const prevOrderRowsRef = useRef<Record<string, number>>({});
    const toastSuppressUntilRef = useRef(Date.now() + 3000); // 초기 3초간 복원 토스트 억제

    const addToast = useCallback((companyName: string, orderCount: number, sessionId: string) => {
        const id = ++toastIdRef.current;
        setToasts(prev => [...prev, { id, companyName, orderCount, sessionId }]);
        setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 4000);
    }, []);

    const handleToastClick = useCallback((sessionId: string) => {
        const el = document.getElementById(`session-${sessionId}`);
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.classList.add('ring-2', 'ring-rose-500', 'ring-offset-2', 'ring-offset-zinc-950');
            setTimeout(() => el.classList.remove('ring-2', 'ring-rose-500', 'ring-offset-2', 'ring-offset-zinc-950'), 2000);
        }
        setToasts(prev => prev.filter(t => t.sessionId !== sessionId));
    }, []);

    const [allRegisteredNames, setAllRegisteredNames] = useState<Record<string, Record<string, string>>>({});
    // allOrderRows[sessionId]와 동일한 순서/길이로 정렬된 원본 주문번호 목록 (매출현황 저장용)
    const [allRowOrderNumbers, setAllRowOrderNumbers] = useState<Record<string, string[]>>({});
    // allOrderRows[sessionId]와 동일한 순서/길이로 정렬된 묶음배송번호 목록 (매출현황 저장용)
    const [allRowBundleNumbers, setAllRowBundleNumbers] = useState<Record<string, string[]>>({});
    // allOrderRows[sessionId]와 동일한 순서/길이로 정렬된 수취인 이름 목록 (매출현황 저장용 — 업체 발주양식에 이름 칸이 없어도 이름 검색 가능)
    const [allRowRecipientNames, setAllRowRecipientNames] = useState<Record<string, string[]>>({});
    // allOrderRows[sessionId]와 동일한 순서/길이로 정렬된 공급가/판매가/마진 목록 (매출현황 저장용)
    const [allRowPricing, setAllRowPricing] = useState<Record<string, { supplyPrice: number; sellingPrice: number; margin: number }[]>>({});
    // 세션별 샘플 수동발주 수량 (productKey별) — 매출현황 마진에서 뺌
    const [allSampleCounts, setAllSampleCounts] = useState<Record<string, Record<string, number>>>({});
    const [allPreConsolidationByGroup, setAllPreConsolidationByGroup] = useState<Record<string, Record<string, number>>>({});
    // 세션별 송장 미매칭 주문 목록 (통합송장변환 패널의 미변환 현황 집계용, 세션 메모리에만 존재)
    // 세션별 송장 들어온 수동발주 줄 수 (현황 창 '주문서 N · 수동 M')
    const [allManualInvoiceCounts, setAllManualInvoiceCounts] = useState<Record<string, number>>({});
    const [allInvoiceFailures, setAllInvoiceFailures] = useState<Record<string, { orderNum: string; recipient: string; reason: string }[]>>({});

    // 수동발주 취소/승인 상태 (업체별)
    const [manualOrdersRejectedCompanies, setManualOrdersRejectedCompanies] = useState<Set<string>>(new Set());
    const handleManualOrdersApproval = useCallback((companyName: string, approved: boolean) => {
        setManualOrdersRejectedCompanies(prev => {
            const next = new Set(prev);
            if (approved) next.delete(companyName);
            else next.add(companyName);
            return next;
        });
    }, []);

    const handleDataUpdate = useCallback((sessionId: string, orderRows: any[][], invoiceRows: any[][], uploadInvoiceRows: any[][], summaryExcel: string, header?: any[], registeredProductNames?: Record<string, string>, itemSummary?: Record<string, { count: number; totalPrice: number }>, orderItems?: { registeredProductName: string; registeredOptionName: string; matchedProductKey: string; qty: number; recipientName: string; orderNumber: string; bundleNumber: string }[], preConsolidationByGroup?: Record<string, number>, rowOrderNumbers?: string[], rowBundleNumbers?: string[], rowRecipientNames?: string[], rowPricing?: { supplyPrice: number; sellingPrice: number; margin: number }[], invoiceFailures?: { orderNum: string; recipient: string; reason: string }[], sampleOrderCounts?: Record<string, number>, manualInvoiceCount?: number) => {
        // 새 발주서 생성 감지 → 토스트 (초기 복원 시 억제)
        const prevCount = prevOrderRowsRef.current[sessionId] || 0;
        const newCount = orderRows.length;
        if (newCount > 0 && Date.now() > toastSuppressUntilRef.current) {
            const companyName = sessionId.replace(/-\d+$/, '');
            // 토스트·알림은 0→N 전환 시만
            if (prevCount === 0) {
                addToast(companyName, newCount, sessionId);
                const sendNotif = (title: string, body: string) => {
                    if (Notification.permission === 'granted') {
                        new Notification(title, { body });
                    } else if (Notification.permission !== 'denied') {
                        Notification.requestPermission().then(p => {
                            if (p === 'granted') new Notification(title, { body });
                        });
                    }
                };
                sendNotif(`${companyName} 발주서 생성`, `${newCount}건`);
                // 가구매 명단이 비어 있으면 알림 (붙여넣기 빠뜨림 방지)
                if (!effectiveFakeInputRef.current.trim() && Date.now() - lastEmptyFakeAlertAt > 10000) {
                    lastEmptyFakeAlertAt = Date.now();
                    setShowEmptyFakeAlert(true);
                }
            }
            // 발주서 불 켜기 (복원 억제 기간 이후 데이터가 있으면 항상 켬)
            setOrderLitSessions(prev => new Set([...prev, sessionId]));
        }
        // 발주서 rows 삭제 시 불 끄기
        if (newCount === 0) setOrderLitSessions(prev => { const s = new Set(prev); s.delete(sessionId); return s; });
        prevOrderRowsRef.current[sessionId] = newCount;

        setAllOrderRows(prev => ({ ...prev, [sessionId]: orderRows }));
        // header가 있으면 병합이 실행된 것 → 결과가 0건이어도 갱신
        // orderRows가 비어있으면 명시적 초기화(세션 삭제) → 항상 초기화
        // 그 외(발주서만 재업로드, mergeResults=null) → 기존 송장 데이터 유지
        if (header || uploadInvoiceRows.length > 0 || orderRows.length === 0) {
            setAllInvoiceRows(prev => ({ ...prev, [sessionId]: invoiceRows }));
            setAllUploadInvoiceRows(prev => ({ ...prev, [sessionId]: uploadInvoiceRows }));
            // 메일 송장 변환 완료 → 그 업체 송장 쿠팡 자동 업로드 (여러 차수가 연달아 변환되면 마지막 것 뒤에 한 번)
            if (header && uploadInvoiceRows.length > 0) {
                const company = sessionId.replace(/-\d+$/, '');
                const at = emailAutoUploadPendingRef.current.get(company);
                // 주문서가 늦게 준비돼 변환이 늦어져도 올린다(예전 10분 → 그날 안). 올리면 대기 표시를 지워 한 번만.
                if (at && Date.now() - at < 12 * 3600_000) {
                    const timers = emailAutoUploadTimersRef.current;
                    if (timers.has(company)) clearTimeout(timers.get(company));
                    timers.set(company, window.setTimeout(() => {
                        timers.delete(company);
                        emailAutoUploadPendingRef.current.delete(company);
                        window.dispatchEvent(new CustomEvent('email-invoice-converted', { detail: { businessId: emailAutoUploadBizRef.current, company } }));
                    }, 3000));
                }
            }
            if (header) {
                setAllHeaders(prev => ({ ...prev, [sessionId]: header }));
                // 송장 처리 완료 → 불 켜기 (복원 시 억제)
                if (Date.now() > toastSuppressUntilRef.current && invoiceRows.length > 0) {
                    setInvoiceLitSessions(prev => new Set([...prev, sessionId]));
                }
            }
            // 송장 rows 삭제 시 불 끄기
            if (orderRows.length === 0) setInvoiceLitSessions(prev => { const s = new Set(prev); s.delete(sessionId); return s; });
        }
        setAllSummaries(prev => ({ ...prev, [sessionId]: summaryExcel }));
        if (registeredProductNames) setAllRegisteredNames(prev => ({ ...prev, [sessionId]: registeredProductNames }));
        if (itemSummary) setAllItemSummaries(prev => ({ ...prev, [sessionId]: itemSummary }));
        else if (orderRows.length === 0) setAllItemSummaries(prev => ({ ...prev, [sessionId]: {} }));
        if (orderItems) setAllOrderItems(prev => ({ ...prev, [sessionId]: orderItems }));
        else if (orderRows.length === 0) setAllOrderItems(prev => ({ ...prev, [sessionId]: [] }));
        if (preConsolidationByGroup) setAllPreConsolidationByGroup(prev => ({ ...prev, [sessionId]: preConsolidationByGroup }));
        if (rowOrderNumbers) setAllRowOrderNumbers(prev => ({ ...prev, [sessionId]: rowOrderNumbers }));
        else if (orderRows.length === 0) setAllRowOrderNumbers(prev => ({ ...prev, [sessionId]: [] }));
        if (rowBundleNumbers) setAllRowBundleNumbers(prev => ({ ...prev, [sessionId]: rowBundleNumbers }));
        else if (orderRows.length === 0) setAllRowBundleNumbers(prev => ({ ...prev, [sessionId]: [] }));
        if (rowRecipientNames) setAllRowRecipientNames(prev => ({ ...prev, [sessionId]: rowRecipientNames }));
        else if (orderRows.length === 0) setAllRowRecipientNames(prev => ({ ...prev, [sessionId]: [] }));
        if (rowPricing) setAllRowPricing(prev => ({ ...prev, [sessionId]: rowPricing }));
        else if (orderRows.length === 0) setAllRowPricing(prev => ({ ...prev, [sessionId]: [] }));
        if (sampleOrderCounts) setAllSampleCounts(prev => ({ ...prev, [sessionId]: sampleOrderCounts }));
        else if (orderRows.length === 0) setAllSampleCounts(prev => ({ ...prev, [sessionId]: {} }));
        if (invoiceFailures) setAllInvoiceFailures(prev => ({ ...prev, [sessionId]: invoiceFailures }));
        else if (orderRows.length === 0) setAllInvoiceFailures(prev => ({ ...prev, [sessionId]: [] }));
        if (manualInvoiceCount !== undefined) setAllManualInvoiceCounts(prev => ({ ...prev, [sessionId]: manualInvoiceCount }));
        else if (orderRows.length === 0) setAllManualInvoiceCounts(prev => ({ ...prev, [sessionId]: 0 }));
    }, [addToast]);

    // 발주서 생성 후 가구매 명단에 새로 미매칭이 생기면 팝업 (초기 복원 시 억제, 동일한 미매칭 상태로는 재알림 안 함)
    const lastAlertedUnmatchedKeyRef = useRef('');
    useEffect(() => {
        if (Date.now() <= toastSuppressUntilRef.current) return;
        const key = fakeOrderAnalysis.unmatchedLines.map(ld => ld.line).sort().join('|');
        // 미매칭이 없으면 추적 초기화 (나중에 같은 조합이 다시 생겨도 재알림되도록)
        if (!key) { lastAlertedUnmatchedKeyRef.current = ''; return; }
        // 발주 데이터가 아직 없으면 대기 (키를 소비하지 않음 — 마스터 업로드 시 주문 데이터보다
        // 가구매 매칭 분석이 먼저 갱신되는 경우가 있어, 여기서 소비하면 정작 주문이 생겼을 때 못 뜸)
        const hasAnyOrders = (Object.values(allOrderRows) as any[][][]).some(rows => rows && rows.length > 0);
        if (!hasAnyOrders) return;
        if (key !== lastAlertedUnmatchedKeyRef.current) {
            // 줄이 줄기만 했으면(가구매 명단에서 고쳐 미매칭이 빠짐) 새로 알릴 게 없음 — 고칠 때마다 알림이 뜨던 것
            const prev = new Set(lastAlertedUnmatchedKeyRef.current.split('|'));
            const onlyShrank = !!lastAlertedUnmatchedKeyRef.current && key.split('|').every(l => prev.has(l));
            lastAlertedUnmatchedKeyRef.current = key;
            if (onlyShrank) return;
            setShowUnmatchedFakeAlert(true);
        }
    }, [fakeOrderAnalysis.unmatchedLines, allOrderRows]);

    const handleToggleSessionSelection = (sessionId: string) => {
        setSelectedSessionIds(prev => {
            const next = new Set(prev);
            if (next.has(sessionId)) next.delete(sessionId); else next.add(sessionId);
            return next;
        });
    };

    const handleSelectAllSessions = () => {
        const allActiveIds = (Object.values(companySessions).flat() as SessionData[]).map(s => s.id);
        if (selectedSessionIds.size === allActiveIds.length) setSelectedSessionIds(new Set());
        else setSelectedSessionIds(new Set(allActiveIds));
    };

    const handleDownloadMergedOrder = (companyName: string) => {
        const sessions = companySessions[companyName] || [];
        const mergedRows: any[][] = [];
        sessions.forEach(s => {
            if (allOrderRows[s.id] && allOrderRows[s.id].length > 0) mergedRows.push(...allOrderRows[s.id]);
        });
        if (mergedRows.length === 0) { alert('합산할 발주 데이터가 없습니다.'); return; }
        const companyConfig = pricingConfig[companyName];
        if (!companyConfig) return;
        const header = getHeaderForCompany(companyName, companyConfig);
        const ws = XLSX.utils.aoa_to_sheet([header, ...sortRowsByProductName(header, mergedRows, companyName, pricingConfig[companyName]?.orderFormFieldMap)]);
        ws['!cols'] = header.map(() => ({ wch: 15 }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '발주서');
        const dateStr = new Date().toLocaleDateString('en-CA');
        XLSX.writeFile(wb, `${dateStr} ${businessPrefix ? businessPrefix + ' ' : ''}[발주서_${companyName}] 합산.xlsx`);
        recordSent(companyName, sessionIdsWithRows(companyName), 'download', '합산');
        // 합산 발주서 다운로드 시 해당 업체 모든 세션 불 끄기
        sessions.forEach(s => setOrderLitSessions(prev => { const n = new Set(prev); n.delete(s.id); return n; }));
        setMergedDownloadedCompanies(prev => { const n = new Set(prev); n.add(companyName); return n; });
    };

    // 업체별 가구매 택배 매칭 행 필터링
    const getCourierRowsForCompany = (companyName: string): any[][] => {
        if (Object.keys(courierMatchedRows).length === 0) return [];
        const fakeOrderNums = new Set<string>();
        (Object.values(allExcludedDetails).flat() as ExcludedOrder[]).forEach(ex => {
            if (ex.companyName === companyName && String(ex.orderNumber || '').includes('(제외)')) {
                const cleanNum = String(ex.orderNumber).replace(/\s*\(제외\)\s*/, '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
                if (cleanNum) fakeOrderNums.add(cleanNum);
            }
        });
        if (fakeOrderNums.size === 0) return [];
        const filtered: any[][] = [];
        (Object.values(courierMatchedRows) as any[][][]).forEach(rows => {
            if (!rows || rows.length <= 1) return;
            for (let i = 1; i < rows.length; i++) {
                const orderNum = String(rows[i][2] || '').trim().replace(/[^A-Z0-9]/gi, '').toUpperCase();
                if (fakeOrderNums.has(orderNum)) filtered.push(rows[i]);
            }
        });
        return filtered;
    };

    const handleDownloadMergedInvoice = (companyName: string, type: 'mgmt' | 'upload') => {
        const sessions = companySessions[companyName] || [];
        const mergedRows: any[][] = [];
        let headerRow: any[] = [];
        sessions.forEach(s => {
            const rows = type === 'mgmt' ? allInvoiceRows[s.id] : allUploadInvoiceRows[s.id];
            if (rows && rows.length > 0) {
                if (headerRow.length === 0 && allHeaders[s.id]) headerRow = allHeaders[s.id];
                if (type !== 'mgmt') mergedRows.push(...rows);
            }
        });
        if (type === 'mgmt') mergedRows.push(...combineInvoiceRows(sessions.map(s => ({ rows: allInvoiceRows[s.id], header: allHeaders[s.id] }))));
        // 가구매 택배 병합
        const courierRows = getCourierRowsForCompany(companyName);
        if (courierRows.length > 0) mergedRows.push(...courierRows);
        if (mergedRows.length === 0) { alert('합산할 송장 데이터가 없습니다.'); return; }
        const wb = XLSX.utils.book_new();
        const aoa = headerRow.length > 0 ? [headerRow, ...mergedRows] : mergedRows;
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        XLSX.utils.book_append_sheet(wb, ws, type === 'mgmt' ? '기록용' : '업로드용');
        const dateStr = new Date().toLocaleDateString('en-CA');
        const label = type === 'mgmt' ? ' 기록용' : '';
        XLSX.writeFile(wb, `${dateStr} [송장] ${businessPrefix ? businessPrefix + ' ' : ''}${companyName} 합산${label}.xlsx`);
        // 합산 송장 다운로드 시 해당 업체 모든 세션 불 끄기
        sessions.forEach(s => setInvoiceLitSessions(prev => { const n = new Set(prev); n.delete(s.id); return n; }));
    };

    const handleDownloadMergedUploadInvoices = () => {
        if (selectedSessionIds.size === 0) { alert('병합할 업체를 선택해주세요.'); return; }
        const mergedRows: any[][] = [];
        let headerRow: any[] = [];
        const selectedCompanyNames: string[] = [];
        const sortedSessions = (Object.values(companySessions).flat() as SessionData[]).filter((s: SessionData) => selectedSessionIds.has(s.id));
        sortedSessions.forEach((s: SessionData) => {
            if (allUploadInvoiceRows[s.id] && allUploadInvoiceRows[s.id].length > 0) {
                if (headerRow.length === 0 && allHeaders[s.id]) headerRow = allHeaders[s.id];
                mergedRows.push(...allUploadInvoiceRows[s.id]);
                if (!selectedCompanyNames.includes(s.companyName)) selectedCompanyNames.push(s.companyName);
            }
        });
        // 가구매 송장(택배사별) 병합
        (Object.values(courierMatchedRows) as any[][][]).forEach(rows => {
            if (rows && rows.length > 1) {
                if (headerRow.length === 0) headerRow = rows[0];
                mergedRows.push(...rows.slice(1));
            }
        });
        if (mergedRows.length === 0) { alert('선택된 업체 중 매칭된 송장 데이터가 없습니다.'); return; }
        const wb = XLSX.utils.book_new();
        const aoa = headerRow.length > 0 ? [headerRow, ...mergedRows] : mergedRows;
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        XLSX.utils.book_append_sheet(wb, ws, "병합송장");
        const dateStr = new Date().toLocaleDateString('en-CA');
        const companiesStr = selectedCompanyNames.length > 3 ? `${selectedCompanyNames.slice(0, 3).join('_')} 외 ${selectedCompanyNames.length - 3}곳` : selectedCompanyNames.join('_');
        XLSX.writeFile(wb, `${dateStr} [송장] ${businessPrefix ? businessPrefix + ' ' : ''}${companiesStr} 병합.xlsx`);
    };

    const handleDownloadDepositList = () => {
        const depositRows: any[][] = [];
        const bizDisplayName = businessDisplayName || (businessId ? (getBusinessInfo(businessId)?.displayName || businessId) : '');
        const sortedCompanyNames = sortCompanies(Object.keys(pricingConfig));
        sortedCompanyNames.forEach(name => {
            const sessions = companySessions[name] || [];
            const config = pricingConfig[name];
            const sessionAmounts = sessions.map(s => ({ round: s.round, amount: totalsMap[s.id] || 0 })).filter(s => s.amount !== 0);
            if (sessionAmounts.length === 0) return;
            const companyTotal = sessionAmounts.reduce((sum, s) => sum + s.amount, 0);
            const label = name;
            depositRows.push([config?.bankName || '', config?.accountNumber || '', companyTotal, label, bizDisplayName]);
        });
        manualTransfers.forEach(t => { depositRows.push([t.bankName, t.accountNumber, t.amount, t.label || '', bizDisplayName ? `${bizDisplayName} 환불` : '']); });
        if (fakeOrderAnalysis.inputNumbers.size > 0) {
            const deliveryFee = fakeOrderAnalysis.inputNumbers.size * resolvedFakeCourier.unitPrice;
            depositRows.push([resolvedFakeCourier.bankName, resolvedFakeCourier.accountNumber, deliveryFee, `${resolvedFakeCourier.name}(${fakeOrderAnalysis.inputNumbers.size}건)`]);
        }
        setDepositBaseRows(depositRows);
        setDepositExtraRows([{ bankName: '', accountNumber: '', amount: '', label: '' }]);
        setShowDepositModal(true);
    };

    const handleDepositModalDownload = () => {
        const ROWS_PER_FILE = 15;
        const bizDisplayName = businessDisplayName || (businessId ? (getBusinessInfo(businessId)?.displayName || businessId) : '');
        const extraRows: any[][] = depositExtraRows
            .filter(r => r.bankName || r.accountNumber || r.amount)
            .map(r => [r.bankName, r.accountNumber, Number(r.amount) || 0, r.label, bizDisplayName ? `${bizDisplayName} 환불` : '']);
        const allRows = [...depositBaseRows, ...extraRows];
        if (allRows.length === 0) { alert('입금할 내역이 없습니다.'); return; }

        const dateStr = new Date().toLocaleDateString('en-CA');
        const chunks: any[][][] = [];
        for (let i = 0; i < allRows.length; i += ROWS_PER_FILE) {
            chunks.push(allRows.slice(i, i + ROWS_PER_FILE));
        }

        chunks.forEach((chunk, idx) => {
            const wb = XLSX.utils.book_new();
            const sheetRows = [...chunk];
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheetRows), "입금내역");
            const suffix = chunks.length > 1 ? ` ${idx + 1}` : '';
            queueWorkbookDownload(wb, `${dateStr} [입금] ${businessPrefix}${suffix}.xlsx`);
        });

        setShowDepositModal(false);
    };

    const getDepositBaseRows = (): any[][] => {
        const depositRows: any[][] = [];
        const bizDisplayName = businessDisplayName || (businessId ? (getBusinessInfo(businessId)?.displayName || businessId) : '');
        const sortedCompanyNames = sortCompanies(Object.keys(pricingConfig));
        sortedCompanyNames.forEach(name => {
            const sessions = companySessions[name] || [];
            const cfg = pricingConfig[name];
            const total = (sessions as any[]).reduce((sum: number, s: any) => sum + (totalsMap[s.id] || 0), 0);
            if (total === 0) return;
            depositRows.push([cfg?.bankName || '', cfg?.accountNumber || '', total, name, bizDisplayName]);
        });
        manualTransfers.forEach((t: any) => { depositRows.push([t.bankName, t.accountNumber, t.amount, t.label || '', bizDisplayName ? `${bizDisplayName} 환불` : '']); });
        if (fakeOrderAnalysis.inputNumbers.size > 0) {
            const deliveryFee = fakeOrderAnalysis.inputNumbers.size * resolvedFakeCourier.unitPrice;
            depositRows.push([resolvedFakeCourier.bankName, resolvedFakeCourier.accountNumber, deliveryFee, `${resolvedFakeCourier.name}(${fakeOrderAnalysis.inputNumbers.size}건)`]);
        }
        return depositRows;
    };

    const downloadDepositListDirect = (baseRows: any[][], injectedExtra: { bankName: string; accountNumber: string; amount: string; label: string }[]) => {
        const ROWS_PER_FILE = 15;
        const bizDisplayName = businessDisplayName || (businessId ? (getBusinessInfo(businessId)?.displayName || businessId) : '');
        const extraFormatted: any[][] = injectedExtra
            .filter(r => r.bankName || r.accountNumber || r.amount)
            .map(r => [r.bankName, r.accountNumber, Number(r.amount) || 0, r.label, bizDisplayName ? `${bizDisplayName} 환불` : '']);
        const allRows = [...baseRows, ...extraFormatted];
        if (allRows.length === 0) return;
        const dateStr = new Date().toLocaleDateString('en-CA');
        const chunks: any[][][] = [];
        for (let i = 0; i < allRows.length; i += ROWS_PER_FILE) chunks.push(allRows.slice(i, i + ROWS_PER_FILE));
        chunks.forEach((chunk, idx) => {
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(chunk), "입금내역");
            const suffix = chunks.length > 1 ? ` ${idx + 1}` : '';
            queueWorkbookDownload(wb, `${dateStr} [입금] ${businessPrefix}${suffix}.xlsx`);
        });
    };

    const handleDownloadDepositListWithExtra = (injectedExtra: { bankName: string; accountNumber: string; amount: string; label: string }[]) => {
        const ROWS_PER_FILE = 15;
        const bizDisplayName = businessDisplayName || (businessId ? (getBusinessInfo(businessId)?.displayName || businessId) : '');
        const baseRows: any[][] = [];
        const sortedCompanyNames = sortCompanies(Object.keys(pricingConfig));
        sortedCompanyNames.forEach(name => {
            const sessions = companySessions[name] || [];
            const cfg = pricingConfig[name];
            const sessionAmounts = sessions.map(s => ({ amount: totalsMap[s.id] || 0 })).filter(s => s.amount !== 0);
            if (sessionAmounts.length === 0) return;
            const companyTotal = sessionAmounts.reduce((sum, s) => sum + s.amount, 0);
            baseRows.push([cfg?.bankName || '', cfg?.accountNumber || '', companyTotal, name, bizDisplayName]);
        });
        manualTransfers.forEach(t => { baseRows.push([t.bankName, t.accountNumber, t.amount, t.label || '', bizDisplayName ? `${bizDisplayName} 환불` : '']); });
        if (fakeOrderAnalysis.inputNumbers.size > 0) {
            const deliveryFee = fakeOrderAnalysis.inputNumbers.size * resolvedFakeCourier.unitPrice;
            baseRows.push([resolvedFakeCourier.bankName, resolvedFakeCourier.accountNumber, deliveryFee, `${resolvedFakeCourier.name}(${fakeOrderAnalysis.inputNumbers.size}건)`]);
        }
        const extraFormatted: any[][] = injectedExtra
            .filter(r => r.bankName || r.accountNumber || r.amount)
            .map(r => [r.bankName, r.accountNumber, Number(r.amount) || 0, r.label, bizDisplayName ? `${bizDisplayName} 환불` : '']);
        const allRows = [...baseRows, ...extraFormatted];
        if (allRows.length === 0) return;
        const dateStr = new Date().toLocaleDateString('en-CA');
        const chunks: any[][][] = [];
        for (let i = 0; i < allRows.length; i += ROWS_PER_FILE) chunks.push(allRows.slice(i, i + ROWS_PER_FILE));
        chunks.forEach((chunk, idx) => {
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(chunk), "입금내역");
            const suffix = chunks.length > 1 ? ` ${idx + 1}` : '';
            queueWorkbookDownload(wb, `${dateStr} [입금] ${businessPrefix}${suffix}.xlsx`);
        });
    };

    const handleDownloadWorkLog = async () => {
        if (recordedCompanies.size === 0) {
            alert('기록된 업체가 없습니다.\n업체별 기록 버튼을 먼저 눌러주세요.');
            return;
        }
        const sortedCompanyNames = sortCompanies(Object.keys(pricingConfig)).filter(n => recordedCompanies.has(n));

        // 마진시트에서 매칭 실패할 품목 미리 감지 (단가관리에서 삭제/키변경된 경우)
        const missingMargin: { company: string; regName: string; productKey: string; count: number }[] = [];
        sortedCompanyNames.forEach(name => {
            const companyConfig = pricingConfig[name];
            if (!companyConfig) return;
            (companySessions[name] || []).forEach(s => {
                const items = allOrderItems[s.id];
                if (!items) return;
                const missingMap = new Map<string, number>();
                for (const item of items) {
                    if (companyConfig.products[item.matchedProductKey]) continue;
                    // _숫자 suffix 키는 분할 변형 — resolveProductDisplayName에서 처리되므로 경고 제외
                    if (/_\d+$/.test(item.matchedProductKey)) continue;
                    const key = `${item.registeredProductName}::${item.matchedProductKey}`;
                    missingMap.set(key, (missingMap.get(key) || 0) + item.qty);
                }
                missingMap.forEach((count, key) => {
                    const [regName, productKey] = key.split('::');
                    missingMargin.push({ company: name, regName, productKey, count });
                });
            });
        });

        if (missingMargin.length > 0) {
            const lines = missingMargin.map(m => `• [${m.company}] ${m.regName || '(등록상품명 없음)'} / ${m.productKey} ×${m.count}`).join('\n');
            const ok = window.confirm(`아래 품목은 단가관리에서 찾을 수 없어 마진시트에서 제외됩니다.\n(단가관리에서 삭제/변경되었을 수 있습니다)\n\n${lines}\n\n그대로 다운로드할까요?`);
            if (!ok) return;
        }

        const wb = XLSX.utils.book_new();
        const summarySheetData: any[][] = [];
        sortedCompanyNames.forEach(name => {
            const sessions = companySessions[name] || [];
            let hasAddedHeader = false;
            sessions.forEach(s => {
                const text = allSummaries[s.id];
                if (text && text.trim()) {
                    if (!hasAddedHeader) { summarySheetData.push([`[${name} 정산내역]`]); hasAddedHeader = true; }
                    text.split('\n').forEach(line => summarySheetData.push(line.split('\t')));
                    summarySheetData.push([]);
                }
            });
        });
        if (summarySheetData.length > 0) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summarySheetData), "요약시트");
        const depositRows: any[][] = [['업체명', '은행', '계좌번호', '금액', '비고']];
        let depTotal = 0;
        sortedCompanyNames.forEach(name => {
            const sessions = companySessions[name] || [];
            const config = pricingConfig[name];
            const sessionAmounts = sessions.map(s => ({ round: s.round, amount: totalsMap[s.id] || 0 })).filter(s => s.amount !== 0);
            if (sessionAmounts.length === 0) return;
            const companyTotal = sessionAmounts.reduce((sum, s) => sum + s.amount, 0);
            const roundDetail = sessionAmounts.length > 1
                ? sessionAmounts.map(s => `${s.round}차 ${s.amount.toLocaleString()}`).join(' / ')
                : '';
            depositRows.push([name, config?.bankName || '', config?.accountNumber || '', companyTotal, roundDetail]);
            depTotal += companyTotal;
        });
        manualTransfers.forEach(t => { depositRows.push([t.label || '', t.bankName, t.accountNumber, t.amount, '']); depTotal += t.amount; });
        if (fakeOrderAnalysis.inputNumbers.size > 0) {
            const deliveryFee = fakeOrderAnalysis.inputNumbers.size * resolvedFakeCourier.unitPrice;
            depositRows.push([`${resolvedFakeCourier.name}(${fakeOrderAnalysis.inputNumbers.size}건)`, resolvedFakeCourier.bankName, resolvedFakeCourier.accountNumber, deliveryFee, '']);
            depTotal += deliveryFee;
        }
        if (depositRows.length > 1) depositRows.push([], ['', '', '합계', depTotal, '']);
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(depositRows), "입금내역");
        const orderSheetData: any[][] = [];
        const invoiceSheetData: any[][] = [];
        sortedCompanyNames.forEach(name => {
            (companySessions[name] || []).forEach(s => {
                if (allOrderRows[s.id]) orderSheetData.push(...allOrderRows[s.id]);
            });
            invoiceSheetData.push(...combineInvoiceRows((companySessions[name] || []).map(s => ({ rows: allInvoiceRows[s.id], header: allHeaders[s.id] }))));
        });
        if (orderSheetData.length > 0) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(orderSheetData), "발주시트");
        if (invoiceSheetData.length > 0) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(invoiceSheetData), "송장시트");

        // 마진시트 생성: orderItems를 (회사, 등록상품명, productKey) 기준으로 집계
        const marginSheetData: any[][] = [['등록상품명', '품목명', '수량', '판매가', '공급가', '마진(개당)', '총마진']];
        type MarginGroup = { regName: string; productName: string; count: number; sellingPrice: number; supplyPrice: number; margin: number };
        const marginGroups: { company: string; key: string; data: MarginGroup }[] = [];
        const marginGroupIndex = new Map<string, number>();
        sortedCompanyNames.forEach(name => {
            const companyConfig = pricingConfig[name];
            if (!companyConfig) return;
            (companySessions[name] || []).forEach(s => {
                const items = allOrderItems[s.id];
                if (!items) return;
                for (const item of items) {
                    if (isRealShipItem(item)) continue; // 실배는 가구매라 마진시트에서 뺌
                    const product = companyConfig.products[item.matchedProductKey] as any;
                    if (!product) continue;
                    const regName = item.registeredProductName || name;
                    const productName = product.orderFormName || product.displayName;
                    const key = `${name}::${regName}::${item.matchedProductKey}`;
                    const existingIdx = marginGroupIndex.get(key);
                    if (existingIdx !== undefined) {
                        marginGroups[existingIdx].data.count += item.qty;
                    } else {
                        marginGroupIndex.set(key, marginGroups.length);
                        marginGroups.push({
                            company: name,
                            key,
                            data: {
                                regName,
                                productName,
                                count: item.qty,
                                sellingPrice: product.sellingPrice || 0,
                                supplyPrice: product.supplyPrice || 0,
                                margin: product.margin || 0,
                            },
                        });
                    }
                }
            });
        });

        for (const g of marginGroups) {
            const d = g.data;
            marginSheetData.push([d.regName, d.productName, d.count, d.sellingPrice, d.supplyPrice, d.margin, d.margin * d.count]);
        }

        const totalMargin = marginSheetData.length > 1
            ? marginSheetData.slice(1).reduce((sum: number, r: any[]) => sum + (r[6] || 0), 0)
            : 0;
        if (marginSheetData.length > 1) {
            marginSheetData.push([]);
            marginSheetData.push(['', '', '', '', '', '총 마진', totalMargin]);
        }

        if (marginSheetData.length > 1) {
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(marginSheetData), "마진시트");
        }

        // 비용시트 생성
        if (allExpenses.length > 0) {
            const expenseSheetData: any[][] = [['구분', '금액', '내역', '연동업체', '연동품목']];
            allExpenses.forEach(exp => {
                expenseSheetData.push([exp.category, exp.amount, exp.description, exp.company || '', exp.productName || '']);
            });
            const totalExpense = allExpenses.reduce((sum, e) => sum + e.amount, 0);
            expenseSheetData.push([]);
            expenseSheetData.push(['합계', totalExpense, '', '', '']);
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(expenseSheetData), "비용시트");
        }

        // 품목별비용 시트 생성 (CS접수로 자동 생성된 반품은 로컬 returns state를 거치지 않고
        // Firestore에 직접 저장되므로, 누락 방지를 위해 기존 저장분도 함께 불러와 병합)
        let allReturns = [...returns];
        try {
            const recordDate = resolveRecordDate(workDate, masterOrderFile);
            const { loadDailySales } = await import('../services/firestoreService');
            const existingDailySales = await loadDailySales(recordDate, businessId);
            if (existingDailySales?.returnRecords) {
                allReturns = mergeReturnRecords(existingDailySales.returnRecords, returns);
            }
        } catch {}

        if (allReturns.length > 0) {
            const returnSheetData: any[][] = [['구분', '날짜', '사유', '업체', '등록상품명', '품목명', '수량', '개당마진', '금액']];
            // CS환불 줄은 미션허브가 업무일지 날짜·등록상품명으로 맞춰 읽으므로 날짜는 업무일지 날짜로, 등록상품명은
            // 비어 있으면 그날 마진시트의 같은 업체·품목 등록상품명(없으면 업체명 — 마진시트와 같은 대체값)으로 채운다
            const csRegName = (r: ReturnRecord) => marginGroups.find(g => g.company === r.company && g.key.endsWith(`::${r.productKey}`))?.data.regName || r.company;
            allReturns.forEach(r => {
                const isCs = r.type === 'CS환불';
                returnSheetData.push([r.type || '반품', isCs ? workDate : (r.orderDate || ''), r.memo || '', r.company, r.registeredName || (isCs ? csRegName(r) : ''), r.productName, r.count, r.marginPerUnit, r.totalMargin]);
            });
            returnSheetData.push([]);
            returnSheetData.push(['', '', '', '', '', '', '', '총 금액', allReturns.reduce((s, r) => s + r.totalMargin, 0)]);
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(returnSheetData), "품목별비용");
        }

        queueWorkbookDownload(wb, `${workDate} [업무일지] ${businessPrefix}.xlsx`);
    };

    const depositListFnRef = useRef<() => void>(() => {});
    depositListFnRef.current = handleDownloadDepositList;
    const workLogFnRef = useRef<() => void>(() => {});
    workLogFnRef.current = handleDownloadWorkLog;
    const depositListWithExtraFnRef = useRef<(rows: { bankName: string; accountNumber: string; amount: string; label: string }[]) => void>(() => {});
    depositListWithExtraFnRef.current = handleDownloadDepositListWithExtra;
    const getDepositBaseRowsFnRef = useRef<() => any[][]>(() => []);
    getDepositBaseRowsFnRef.current = getDepositBaseRows;
    const downloadDepositListDirectFnRef = useRef<(baseRows: any[][], rows: { bankName: string; accountNumber: string; amount: string; label: string }[]) => void>(() => {});
    downloadDepositListDirectFnRef.current = downloadDepositListDirect;
    // 예수금(예치금)으로 정산되는 업체 목록 — 일괄 입금목록에서 빨간색 경고 표시용 (이중 지급 방지)
    const getDepositCompaniesFnRef = useRef<() => string[]>(() => []);
    getDepositCompaniesFnRef.current = () => Object.keys(depositInfoByCompany);
    const onRegisterActionsRef = useRef(onRegisterActions);
    onRegisterActionsRef.current = onRegisterActions;
    useEffect(() => {
        onRegisterActionsRef.current?.({
            downloadDepositList: () => depositListFnRef.current(),
            downloadWorkLog: () => workLogFnRef.current(),
            downloadDepositListWithExtra: (rows) => depositListWithExtraFnRef.current(rows),
            getDepositBaseRows: () => getDepositBaseRowsFnRef.current(),
            downloadDepositListDirect: (baseRows, rows) => downloadDepositListDirectFnRef.current(baseRows, rows),
            getDepositCompanies: () => getDepositCompaniesFnRef.current(),
        });
    // 마운트 시 1회만 실행 - onRegisterActions dep 변경 시 재실행하면 setActions 루프 발생
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleDownloadOrderSummary = (data: { company: string; orderCount: number; deposit: number; margin: number }[]) => {
        if (data.length === 0) return;
        const header = ['업체', '주문', '입금액', '마진'];
        const rows = data.map(r => [r.company, r.orderCount, r.deposit, r.margin]);
        const totalOrders = data.reduce((s, r) => s + r.orderCount, 0);
        const totalDeposit = data.reduce((s, r) => s + r.deposit, 0);
        const totalMargin = data.reduce((s, r) => s + r.margin, 0);
        rows.push(['합계', totalOrders, totalDeposit, totalMargin]);
        const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
        ws['!cols'] = [{ wch: 15 }, { wch: 8 }, { wch: 15 }, { wch: 15 }];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '업체별요약');
        const dateStr = new Date().toLocaleDateString('en-CA');
        XLSX.writeFile(wb, `${dateStr}_${businessPrefix}_업체별요약.xlsx`);
    };

    const handleCopyOrderSummary = (data: { company: string; orderCount: number; deposit: number; margin: number }[]) => {
        if (data.length === 0) return;
        const totalOrders = data.reduce((s, r) => s + r.orderCount, 0);
        const totalDeposit = data.reduce((s, r) => s + r.deposit, 0);
        const totalMargin = data.reduce((s, r) => s + r.margin, 0);
        const lines = [
            ['업체', '주문', '입금액', '마진'].join('\t'),
            ...data.map(r => [r.company, r.orderCount, r.deposit, r.margin].join('\t')),
            ['합계', totalOrders, totalDeposit, totalMargin].join('\t'),
        ];
        navigator.clipboard.writeText(lines.join('\n'));
    };

    const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'success' | 'error'>('idle');
    const [saveError, setSaveError] = useState<string>('');

    const handleSaveToSalesHistory = async (companyOverride?: Set<string>) => {
        const selectedCompanyNames = companyOverride ?? checkedCompanies;
        if (selectedCompanyNames.size === 0) { alert('기록할 업체를 선택해주세요.'); return; }
        // 마스터파일 이름에서 날짜 파싱 (예: "0309_주문목록.xlsx" → "2026-03-09")
        const recordDate = resolveRecordDate(workDate, masterOrderFile);
        const sortedCompanyNames = sortCompanies(Object.keys(pricingConfig));

        const isPartialSave = selectedCompanyNames.size < sortedCompanyNames.length;

        // 발주/송장 데이터 수집 (선택된 업체별 map)
        const newCompanyOrderRows: Record<string, any[][]> = {};
        const newCompanyInvoiceRows: Record<string, any[][]> = {};
        // newCompanyOrderRows[name]과 동일한 순서/길이로 정렬된 원본 주문번호 목록 (발주서 생성 로직은 그대로 두고 저장 시에만 함께 기록)
        const newCompanyOrderNumbers: Record<string, string[]> = {};
        // newCompanyOrderRows[name]과 동일한 순서/길이로 정렬된 묶음배송번호 목록
        const newCompanyBundleNumbers: Record<string, string[]> = {};
        // newCompanyOrderRows[name]과 동일한 순서/길이로 정렬된 수취인 이름 목록
        // (업체 발주양식에 이름 칸이 없거나 헤더명이 인식되지 않아도 CS 접수 검색에서 이름으로 찾을 수 있게)
        const newCompanyRecipientNames: Record<string, string[]> = {};
        // newCompanyOrderRows[name]과 동일한 순서/길이로 정렬된 공급가/판매가/마진 목록 (품목/업체 설정값, 저장 시에만 함께 기록)
        const newCompanyPricing: Record<string, { supplyPrice: number; sellingPrice: number; margin: number }[]> = {};
        sortedCompanyNames.forEach(name => {
            if (!selectedCompanyNames.has(name)) return;
            const orderRows: any[][] = [];
            const invoiceRows: any[][] = [];
            const orderNumbers: string[] = [];
            const bundleNumbers: string[] = [];
            const recipientNames: string[] = [];
            const pricing: { supplyPrice: number; sellingPrice: number; margin: number }[] = [];
            (companySessions[name] || []).forEach(s => {
                if (allOrderRows[s.id]) {
                    orderRows.push(...allOrderRows[s.id]);
                    const rowNums = allRowOrderNumbers[s.id] || [];
                    const rowBundles = allRowBundleNumbers[s.id] || [];
                    const rowNames = allRowRecipientNames[s.id] || [];
                    const rowPrices = allRowPricing[s.id] || [];
                    // 세션별 rowOrderNumbers/rowPricing 길이가 orderRows와 어긋나면(구버전 데이터 등) 빈 값으로 채워 정렬 유지
                    for (let i = 0; i < allOrderRows[s.id].length; i++) {
                        orderNumbers.push(rowNums[i] || '');
                        bundleNumbers.push(rowBundles[i] || '');
                        recipientNames.push(rowNames[i] || '');
                        pricing.push(rowPrices[i] || { supplyPrice: 0, sellingPrice: 0, margin: 0 });
                    }
                }
            });
            invoiceRows.push(...combineInvoiceRows((companySessions[name] || []).map(s => ({ rows: allInvoiceRows[s.id], header: allHeaders[s.id] }))));
            if (orderRows.length > 0) newCompanyOrderRows[name] = orderRows;
            if (invoiceRows.length > 0) newCompanyInvoiceRows[name] = invoiceRows;
            if (orderNumbers.some(n => n)) newCompanyOrderNumbers[name] = orderNumbers;
            if (bundleNumbers.some(n => n)) newCompanyBundleNumbers[name] = bundleNumbers;
            if (recipientNames.some(n => n)) newCompanyRecipientNames[name] = recipientNames;
            if (pricing.some(p => p.supplyPrice || p.sellingPrice || p.margin)) newCompanyPricing[name] = pricing;
        });

        // 입금 데이터 수집 (선택된 업체만, company 필드 포함)
        const depositRows: { bankName: string; accountNumber: string; amount: number; company?: string }[] = [];
        let depTotal = 0;
        sortedCompanyNames.forEach(name => {
            if (!selectedCompanyNames.has(name)) return;
            const sessions = companySessions[name] || [];
            const config = pricingConfig[name];
            sessions.forEach(s => {
                const amount = totalsMap[s.id] || 0;
                if (amount !== 0) {
                    depositRows.push({ bankName: config?.bankName || '', accountNumber: config?.accountNumber || '', amount, company: name });
                    depTotal += amount;
                }
            });
        });
        manualTransfers.forEach(t => {
            depositRows.push({ bankName: t.bankName, accountNumber: t.accountNumber, amount: t.amount });
            depTotal += t.amount;
        });
        if (fakeOrderAnalysis.inputNumbers.size > 0) {
            const deliveryFee = fakeOrderAnalysis.inputNumbers.size * resolvedFakeCourier.unitPrice;
            depositRows.push({ bankName: resolvedFakeCourier.bankName, accountNumber: resolvedFakeCourier.accountNumber, amount: deliveryFee });
            depTotal += deliveryFee;
        }

        // 가구매 명단과 매칭되어 제외된 주문 수집 (선택된 업체만) — 매출현황 "가구매" 탭 저장용
        const newFakeOrderRecords: ExcludedOrder[] = [];
        sortedCompanyNames.forEach(name => {
            if (!selectedCompanyNames.has(name)) return;
            (companySessions[name] || []).forEach(s => {
                const details = allExcludedDetails[s.id];
                if (details && details.length > 0) newFakeOrderRecords.push(...details);
            });
        });

        // 마진 데이터 수집 (선택된 업체만, company 필드 포함)
        const marginMap = new Map<string, MarginRecord>();
        sortedCompanyNames.forEach(name => {
            if (!selectedCompanyNames.has(name)) return;
            const companyConfig = pricingConfig[name];
            if (!companyConfig) return;
            (companySessions[name] || []).forEach(s => {
                const items = allOrderItems[s.id];
                if (!items) return;
                for (const item of items) {
                    const product = companyConfig.products[item.matchedProductKey] as any;
                    // 실배는 발주·정산은 그대로 나가지만 가구매라 마진에서 빼고 "가구매" 기록으로 남김
                    if (isRealShipItem(item)) {
                        newFakeOrderRecords.push({
                            companyName: name, recipientName: item.recipientName || '',
                            productName: product ? (product.orderFormName || product.displayName) : (item.registeredProductName || ''),
                            phone: '', orderNumber: item.orderNumber || item.bundleNumber || '', qty: item.qty, realShip: true,
                        });
                        continue;
                    }
                    if (!product) continue;
                    const regName = item.registeredProductName || name;
                    const productName = product.orderFormName || product.displayName;
                    const margin = product.margin || 0;
                    const key = `${name}::${regName}::${item.matchedProductKey}`;
                    const existing = marginMap.get(key);
                    if (existing) {
                        existing.count += item.qty;
                        existing.totalMargin += margin * item.qty;
                    } else {
                        marginMap.set(key, {
                            registeredName: regName, productName, count: item.qty,
                            sellingPrice: product.sellingPrice || 0,
                            supplyPrice: product.supplyPrice || 0,
                            marginPerUnit: margin, totalMargin: margin * item.qty,
                            company: name,
                        });
                    }
                }
            });
        });
        const marginRecords = Array.from(marginMap.values());

        // 시간대별 주문수량 (선택된 업체만): 업체 → 품목 → 0~23시 수량. 주문 시각을 모르는 품목(수동 추가 등)은 뺌
        const newHourlyOrderCounts: Record<string, Record<string, number[]>> = {};
        sortedCompanyNames.forEach(name => {
            if (!selectedCompanyNames.has(name)) return;
            const companyConfig = pricingConfig[name];
            if (!companyConfig) return;
            (companySessions[name] || []).forEach(s => {
                for (const item of (allOrderItems[s.id] || []) as { matchedProductKey: string; qty: number; orderHour?: number; orderNumber?: string; bundleNumber?: string }[]) {
                    if (typeof item.orderHour !== 'number') continue;
                    if (isRealShipItem(item)) continue;
                    const product = companyConfig.products[item.matchedProductKey] as any;
                    if (!product) continue;
                    const productName = product.orderFormName || product.displayName;
                    const byProduct = newHourlyOrderCounts[name] || (newHourlyOrderCounts[name] = {});
                    const hours = byProduct[productName] || (byProduct[productName] = new Array(24).fill(0));
                    hours[item.orderHour] += item.qty;
                }
            });
        });

        // summaryLines는 매출 records 생성 (선택된 업체만)
        const summaryLines: string[][] = [];
        sortedCompanyNames.forEach(name => {
            if (!selectedCompanyNames.has(name)) return;
            const sessions = companySessions[name] || [];
            let hasAdded = false;
            sessions.forEach(s => {
                const text = allSummaries[s.id];
                if (text && text.trim()) {
                    if (!hasAdded) { summaryLines.push([`[${name} 정산내역]`]); hasAdded = true; }
                    text.split('\n').forEach(line => summaryLines.push(line.split('\t')));
                    summaryLines.push([]);
                }
            });
        });

        // 합산 summaryLines에서 매출 records 생성 (같은 업체+상품은 합산)
        const recordMap = new Map<string, SalesRecord>();
        let recordCurrentCompany = '';
        for (const row of summaryLines) {
            const firstCell = String(row[0] || '').trim();
            const companyMatch = firstCell.match(/^\[(.+?)\s*정산내역\]$/);
            if (companyMatch) { recordCurrentCompany = companyMatch[1]; continue; }
            if (recordCurrentCompany && row.length >= 3) {
                const productName = String(row[1] || '').trim();
                const countMatch = String(row[2] || '').trim().match(/(\d+)개/);
                if (productName && countMatch) {
                    const count = parseInt(countMatch[1]);
                    const priceStr = String(row[3] || '').replace(/[,원\s]/g, '');
                    const totalPrice = parseInt(priceStr) || 0;
                    const companyConfig = pricingConfig[recordCurrentCompany];
                    let margin = 0;
                    if (companyConfig?.products) {
                        const productEntry = Object.values(companyConfig.products).find((p: any) => (p.orderFormName || p.displayName) === productName || p.displayName === productName);
                        if ((productEntry as any)?.margin) margin = (productEntry as any).margin;
                    }
                    const key = `${recordCurrentCompany}::${productName}`;
                    const existing = recordMap.get(key);
                    if (existing) {
                        existing.count += count;
                        existing.totalPrice += totalPrice;
                        existing.supplyPrice = existing.count > 0 ? Math.round(existing.totalPrice / existing.count) : 0;
                    } else {
                        const supplyPrice = count > 0 ? Math.round(totalPrice / count) : 0;
                        recordMap.set(key, { date: recordDate, company: recordCurrentCompany, product: productName, count, supplyPrice, totalPrice, margin });
                    }
                }
            }
        }
        // 샘플 수동발주: 매출(공급가)은 그대로 두고 그 수량만 마진 0인 '(샘플)' 기록으로 떼어낸다
        sortedCompanyNames.forEach(name => {
            if (!selectedCompanyNames.has(name)) return;
            const products = pricingConfig[name]?.products || {};
            const byName = new Map<string, number>();
            (companySessions[name] || []).forEach(s => {
                Object.entries(allSampleCounts[s.id] || {}).forEach(([key, qty]) => {
                    const p = products[key] as any;
                    const pName = p ? (p.orderFormName || p.displayName) : key;
                    byName.set(pName, (byName.get(pName) || 0) + (Number(qty) || 0));
                });
            });
            byName.forEach((qty, pName) => {
                const rec = recordMap.get(`${name}::${pName}`);
                if (!rec || qty <= 0) return;
                const moveQty = Math.min(qty, rec.count);
                const unit = rec.supplyPrice || 0;
                const movePrice = Math.min(rec.totalPrice, unit * moveQty);
                rec.count -= moveQty;
                rec.totalPrice -= movePrice;
                rec.supplyPrice = rec.count > 0 ? Math.round(rec.totalPrice / rec.count) : unit;
                if (rec.count <= 0) recordMap.delete(`${name}::${pName}`);
                recordMap.set(`${name}::${pName} (샘플)`, { date: recordDate, company: name, product: `${pName} (샘플)`, count: moveQty, supplyPrice: unit, totalPrice: movePrice, margin: 0 });
            });
        });
        const records = Array.from(recordMap.values());

        // 워크스테이션에서 수동으로 추가/차감한 금액도 매출 기록에 반영 (정산요약 총합계와 일치시키기 위함)
        sortedCompanyNames.forEach(name => {
            if (!selectedCompanyNames.has(name)) return;
            (companySessions[name] || []).forEach(s => {
                const adjustments = workspace?.sessionAdjustments?.[s.id];
                if (!adjustments || adjustments.length === 0) return;
                adjustments.forEach(adj => {
                    records.push({ date: recordDate, company: name, product: adj.label, count: 1, supplyPrice: adj.amount, totalPrice: adj.amount, isAdjustment: true });
                });
            });
        });

        // 매출현황(SalesTracker)은 records만 표시하므로, 품목 매칭 실패 등으로 records가
        // 하나도 안 만들어진 선택 업체는 "기록됨" 배지도 켜면 안 된다 (배지-실데이터 불일치 방지)
        const recordedCompanyNamesThisSave = new Set(records.map(r => r.company));
        const unrecordedSelectedCompanies = [...selectedCompanyNames].filter(n => !recordedCompanyNamesThisSave.has(n));

        // Firestore는 undefined를 저장할 수 없으므로 null로 치환
        const sanitizeRows = (rows: any[][]): any[][] =>
            rows.map(row => row.map(cell => cell === undefined ? null : cell));

        // 기존 Firestore 데이터 로드 (반품 병합 + 부분 저장 merge에 공통 사용)
        let existingDailySales: DailySales | undefined;
        let allReturns = [...returns];
        try {
            const { loadDailySales } = await import('../services/firestoreService');
            existingDailySales = await loadDailySales(recordDate, businessId);
            if (existingDailySales?.returnRecords) {
                allReturns = mergeReturnRecords(existingDailySales.returnRecords, returns);
            }
        } catch {}
        const returnTotal = allReturns.reduce((s, r) => s + r.totalMargin, 0);

        // 부분 저장: 선택된 업체 데이터만 교체하고 나머지 기존 데이터 유지
        let mergedRecords = records;
        let mergedMarginRecords = marginRecords;
        let mergedDepositRows = depositRows;
        if (isPartialSave && existingDailySales) {
            mergedRecords = [
                ...(existingDailySales.records || []).filter(r => !selectedCompanyNames.has(r.company)),
                ...records,
            ];
            mergedMarginRecords = [
                ...(existingDailySales.marginRecords || []).filter(r => !r.company || !selectedCompanyNames.has(r.company)),
                ...marginRecords,
            ];
            // depositRecords: company 필드가 있는 것만 유지 (없는 건 수동이체/가구매로 항상 현재값 사용)
            mergedDepositRows = [
                ...(existingDailySales.depositRecords || []).filter(d => d.company && !selectedCompanyNames.has(d.company)),
                ...depositRows,
            ];
        }
        let mergedFakeOrderRecords = newFakeOrderRecords;
        if (isPartialSave && existingDailySales) {
            mergedFakeOrderRecords = [
                ...(existingDailySales.fakeOrderRecords || []).filter(f => !selectedCompanyNames.has(f.companyName)),
                ...newFakeOrderRecords,
            ];
        }

        const totalAmount = mergedRecords.reduce((sum, r) => sum + r.totalPrice, 0);
        const marginTotal = mergedMarginRecords.reduce((sum, r) => sum + r.totalMargin, 0);
        const depositTotal = mergedDepositRows.reduce((sum, d) => sum + d.amount, 0);

        // 발주/송장: 업체별 map merge 후 flat 배열 도출
        const mergedCompanyOrderRows: Record<string, any[][]> = isPartialSave
            ? { ...(existingDailySales?.companyOrderRows || {}), ...newCompanyOrderRows }
            : newCompanyOrderRows;
        const mergedCompanyInvoiceRows: Record<string, any[][]> = isPartialSave
            ? { ...(existingDailySales?.companyInvoiceRows || {}), ...newCompanyInvoiceRows }
            : newCompanyInvoiceRows;
        const mergedCompanyOrderNumbers: Record<string, string[]> = isPartialSave
            ? { ...(existingDailySales?.companyOrderNumbers || {}), ...newCompanyOrderNumbers }
            : newCompanyOrderNumbers;
        const mergedCompanyBundleNumbers: Record<string, string[]> = isPartialSave
            ? { ...(existingDailySales?.companyBundleNumbers || {}), ...newCompanyBundleNumbers }
            : newCompanyBundleNumbers;
        const mergedCompanyRecipientNames: Record<string, string[]> = isPartialSave
            ? { ...(existingDailySales?.companyRecipientNames || {}), ...newCompanyRecipientNames }
            : newCompanyRecipientNames;
        const mergedCompanyPricing: Record<string, { supplyPrice: number; sellingPrice: number; margin: number }[]> = isPartialSave
            ? { ...(existingDailySales?.companyOrderPricing || {}), ...newCompanyPricing }
            : newCompanyPricing;
        // 정산요약(카톡 복사용 텍스트): 마지막 차수 카드가 올려준 그날 그 업체 누적 텍스트를 그대로 스냅샷으로 남긴다
        const newCompanySettlementTexts: Record<string, string> = {};
        selectedCompanyNames.forEach(name => {
            const text = (companyLastSettlementRef.current[name]?.kakaoText || '').trim();
            if (text) newCompanySettlementTexts[name] = text;
        });
        const mergedCompanySettlementTexts: Record<string, string> = isPartialSave
            ? {
                ...Object.fromEntries(Object.entries(existingDailySales?.companySettlementTexts || {}).filter(([k]) => !selectedCompanyNames.has(k))),
                ...newCompanySettlementTexts,
            }
            : newCompanySettlementTexts;
        const mergedHourlyOrderCounts: Record<string, Record<string, number[]>> = isPartialSave
            ? {
                ...Object.fromEntries(Object.entries(existingDailySales?.hourlyOrderCounts || {}).filter(([k]) => !selectedCompanyNames.has(k))),
                ...newHourlyOrderCounts,
            }
            : newHourlyOrderCounts;
        const flatOrderRows = Object.values(mergedCompanyOrderRows).flat();
        const flatInvoiceRows = Object.values(mergedCompanyInvoiceRows).flat();

        const dailySales: DailySales = {
            date: recordDate, records: mergedRecords, totalAmount, savedAt: new Date().toISOString(),
            companyOrderRows: Object.keys(mergedCompanyOrderRows).length > 0 ? mergedCompanyOrderRows : undefined,
            companyInvoiceRows: Object.keys(mergedCompanyInvoiceRows).length > 0 ? mergedCompanyInvoiceRows : undefined,
            companyOrderNumbers: Object.keys(mergedCompanyOrderNumbers).length > 0 ? mergedCompanyOrderNumbers : undefined,
            companyBundleNumbers: Object.keys(mergedCompanyBundleNumbers).length > 0 ? mergedCompanyBundleNumbers : undefined,
            companyRecipientNames: Object.keys(mergedCompanyRecipientNames).length > 0 ? mergedCompanyRecipientNames : undefined,
            companyOrderPricing: Object.keys(mergedCompanyPricing).length > 0 ? mergedCompanyPricing : undefined,
            depositRecords: mergedDepositRows.length > 0 ? mergedDepositRows : undefined,
            depositTotal: depositTotal > 0 ? depositTotal : undefined,
            marginRecords: mergedMarginRecords.length > 0 ? mergedMarginRecords : undefined,
            marginTotal: marginTotal > 0 ? marginTotal : undefined,
            expenseRecords: allExpenses.length > 0 ? allExpenses : undefined,
            returnRecords: allReturns.length > 0 ? allReturns : undefined,
            returnTotal: returnTotal !== 0 ? returnTotal : undefined,
            fakeOrderRecords: mergedFakeOrderRecords.length > 0 ? mergedFakeOrderRecords : undefined,
            companySettlementTexts: Object.keys(mergedCompanySettlementTexts).length > 0 ? mergedCompanySettlementTexts : undefined,
            hourlyOrderCounts: Object.keys(mergedHourlyOrderCounts).length > 0 ? mergedHourlyOrderCounts : undefined,
        };

        setSaveStatus('saving');
        try {
            await upsertDailySales(dailySales, businessId);

            // 예수금(예치금) 원장 갱신: 이 저장에 포함된 업체별로 그날 남은 잔액 스냅샷을 남긴다
            // 잔액 = (직전 스냅샷 + 그 이후 입금분) − 오늘 정산 총합계
            await Promise.all([...selectedCompanyNames].map(async (name) => {
                if (pricingConfig[name]?.depositDisabled) return; // 예치금 사용 안 함 → 원장 차감 안 함
                const depList = companyDeposits[name] ?? pricingConfig[name]?.deposits;
                if (!hasDepositLedger(depList, depositLedger[name])) return;
                const todayTotal = mergedRecords.filter(r => r.company === name).reduce((s, r) => s + r.totalPrice, 0);
                // 이 업체가 이번 저장에서 실제 정산도 없고 원장에 기존 스냅샷도 없으면(순수 입금만 있는 상태) 스냅샷을 만들지 않는다
                if (todayTotal === 0 && !recordedCompanyNamesThisSave.has(name) && depositLedger[name]?.[recordDate] === undefined && Object.keys(depositLedger[name] || {}).length === 0) return;
                const before = balanceBeforeSettlement(depList, depositLedger[name], recordDate);
                try {
                    await setDepositLedgerBalance(name, recordDate, before - todayTotal, businessId);
                } catch (e) { console.error('[예수금] 원장 갱신 실패:', name, e); }
            }));

            setSaveStatus('success');
            // 방금 저장된 로컬 슬롯/반품 항목은 Firestore에 반영됐으므로 비워서
            // 다음 저장 때 다시 합쳐져 중복 저장되는 것을 방지
            setReturns([]);
            setRecordedCompanies(prev => {
                const next = new Set(prev);
                recordedCompanyNamesThisSave.forEach(n => next.add(n));
                // 품목 매칭 실패 등으로 이번 저장에서 records가 안 만들어진 업체는 배지를 끈다
                unrecordedSelectedCompanies.forEach(n => next.delete(n));
                return next;
            });
            if (unrecordedSelectedCompanies.length > 0) {
                alert(`품목 매칭 실패 등으로 다음 업체는 매출 기록이 생성되지 않았습니다 (기록 배지도 꺼집니다):\n${unrecordedSelectedCompanies.join(', ')}\n\n품목/업체 설정에서 매칭 여부를 확인해주세요.`);
            }
            onSaved?.(recordDate);
            setTimeout(() => setSaveStatus('idle'), 2000);
        } catch (err: any) {
            console.error('매출 기록 저장 실패:', err);
            const rawMsg = err?.message || err?.code || '';
            let koreanMsg = '알 수 없는 오류가 발생했습니다.';
            if (rawMsg.includes('permission') || rawMsg.includes('PERMISSION_DENIED')) koreanMsg = 'Firestore 권한이 없습니다. 보안 규칙을 확인하세요.';
            else if (rawMsg.includes('not-found')) koreanMsg = 'Firestore 컬렉션을 찾을 수 없습니다.';
            else if (rawMsg.includes('unavailable') || rawMsg.includes('network')) koreanMsg = '네트워크 연결을 확인하세요.';
            else if (rawMsg.includes('undefined') || rawMsg.includes('unsupported field value')) koreanMsg = '저장 데이터에 잘못된 값이 포함되어 있습니다.';
            else if (rawMsg.includes('quota')) koreanMsg = 'Firestore 사용량 한도를 초과했습니다.';
            else if (rawMsg) koreanMsg = rawMsg;
            setSaveError(koreanMsg);
            setSaveStatus('error');
            setTimeout(() => setSaveStatus('idle'), 5000);
        }
    };

    const handleDeleteCompanyFromSalesHistory = async (companyName: string) => {
        const recordDate = resolveRecordDate(workDate, masterOrderFile);
        try {
            const { deleteCompanyFromDailySales } = await import('../services/firestoreService');
            await deleteCompanyFromDailySales(recordDate, companyName, businessId);
            // 예수금 원장에서도 그날 잔액 스냅샷 제거 (기록 취소 → 차감도 취소)
            if (depositLedger[companyName]?.[recordDate] !== undefined) {
                try { await removeDepositLedgerBalance(companyName, recordDate, businessId); } catch (e) { console.error('[예수금] 원장 삭제 실패:', e); }
            }
            setRecordedCompanies((prev: Set<string>) => { const next = new Set(prev); next.delete(companyName); return next; });
            onSaved?.(recordDate);
        } catch (err) {
            console.error('매출 기록 삭제 실패:', err);
        }
    };

    toggleCompanyClosedRef.current = handleToggleClosed;
    toggleCompanyRecordRef.current = (companyName: string) => {
        if (recordedCompanies.has(companyName)) {
            return handleDeleteCompanyFromSalesHistory(companyName);
        } else {
            return handleSaveToSalesHistory(new Set([companyName]));
        }
    };

    const grandTotal = (Object.values(totalsMap) as number[]).reduce((a: number, b: number) => a + b, 0) +
                       manualTransfers.reduce((a: number, b: ManualTransfer) => a + b.amount, 0);

    // 마스터 파일 vs 발주서 비교: 등록상품명별 수량 기준 누락 분석
    const missingOrderAnalysis = useMemo(() => {
        if (!masterProductSummary) return null;

        // 1. 처리 완료된 업체 + 세션ID 매핑
        const processedCompanies = new Set<string>();
        const companySessionIds: Record<string, string[]> = {};
        (Object.entries(companySessions) as [string, SessionData[]][]).forEach(([company, sessions]) => {
            companySessionIds[company] = [];
            sessions.forEach((s: SessionData) => {
                if (allOrderRows[s.id]?.length > 0 || allItemSummaries[s.id]) {
                    processedCompanies.add(company);
                    companySessionIds[company].push(s.id);
                }
            });
        });
        if (processedCompanies.size === 0) return null;

        // 2. 마스터 기준: 등록상품명(K열)별 실제 구매 수량(W열) 합산 (가구매 제외)
        //    realOrders는 이미 { groupName: qty } 형태로 가구매 제외된 수량
        const masterByGroup: Record<string, { qty: number; company: string }> = {};
        Object.entries(masterProductSummary.realOrders).forEach(([groupName, qty]) => {
            const company = masterProductSummary.productToCompany[groupName] || '';
            masterByGroup[groupName] = { qty: qty as number, company };
        });

        // 3. 발주서에서 처리된 등록상품명별 수량 합산 + 수취인 이름 추적
        //    preConsolidationByGroup 있으면 합산 전 수량 사용 (자동 합산으로 인한 오탐 방지)
        //    없으면 allRegisteredNames + allItemSummaries에서 계산
        const processedByGroup: Record<string, number> = {};
        // groupName → 처리된 수취인 이름 목록 (중복 허용, 동명이인 각각 카운트)
        const processedNamesByGroup: Record<string, string[]> = {};
        Object.entries(allRegisteredNames).forEach(([sessionId, regNames]: [string, Record<string, string>]) => {
            const preConsolidation = allPreConsolidationByGroup[sessionId];
            if (preConsolidation) {
                // 합산 전 groupName별 수량 직접 사용
                Object.entries(preConsolidation).forEach(([groupName, count]) => {
                    processedByGroup[groupName] = (processedByGroup[groupName] || 0) + (count as number);
                });
            } else {
                const itemSummary = allItemSummaries[sessionId];
                if (!itemSummary) return;
                Object.entries(regNames).forEach(([displayName, groupName]: [string, string]) => {
                    const count = itemSummary[displayName]?.count || 0;
                    processedByGroup[groupName] = (processedByGroup[groupName] || 0) + count;
                });
            }
        });
        // orderItems에서 수취인 이름을 groupName별로 수집
        (Object.values(allOrderItems) as { registeredProductName: string; recipientName: string }[][]).forEach(items => {
            items.forEach(item => {
                const groupName = item.registeredProductName;
                if (!processedNamesByGroup[groupName]) processedNamesByGroup[groupName] = [];
                if (item.recipientName) processedNamesByGroup[groupName].push(item.recipientName);
            });
        });

        /** 마스터 이름 목록에서 처리된 이름을 제거해 누락 이름만 반환 (동명이인 고려) */
        const computeMissingNames = (masterDetails: any[], groupName: string): string[] => {
            const processed = [...(processedNamesByGroup[groupName] || [])];
            const missing: string[] = [];
            for (const d of masterDetails) {
                const name = d.recipientName;
                if (!name) continue;
                const idx = processed.indexOf(name);
                if (idx !== -1) {
                    processed.splice(idx, 1); // 매칭된 이름 하나 소비
                } else {
                    missing.push(name);
                }
            }
            return missing;
        };

        // 4. 비교: 마스터 기준 - 발주서 처리 = 누락
        const missingGroups: { groupName: string; company: string; masterQty: number; processedQty: number; diffQty: number; reason: string; names: string[] }[] = [];

        Object.entries(masterByGroup).forEach(([groupName, { qty: masterQty, company }]) => {
            if (!company) {
                // 업체 미매칭: 마스터 전체가 누락
                const masterDetails = masterProductSummary.allOrderDetails
                    .filter((d: any) => d.groupName === groupName && !d.isFake && !d.isSent);
                const names = masterDetails.map((d: any) => d.recipientName).filter((n: string) => n);
                missingGroups.push({ groupName, company: '', masterQty, processedQty: 0, diffQty: masterQty, reason: '업체 미매칭 (키워드 없음)', names });
            } else if (!processedCompanies.has(company)) {
                // 업체가 아직 미처리 → 건너뜀
                return;
            } else {
                const processedQty = processedByGroup[groupName] || 0;
                if (processedQty < masterQty) {
                    const diffQty = masterQty - processedQty;
                    const masterDetails = masterProductSummary.allOrderDetails
                        .filter((d: any) => d.groupName === groupName && d.company === company && !d.isFake && !d.isSent);
                    const names = computeMissingNames(masterDetails, groupName);
                    missingGroups.push({
                        groupName, company, masterQty, processedQty, diffQty,
                        reason: processedQty === 0 ? `${company} 발주서에 없음` : `${company} 발주서 ${processedQty}건만 처리 (${diffQty}건 부족)`,
                        names,
                    });
                }
            }
        });

        // 등록상품명 없는 주문 (K열 비어있음)
        if (masterProductSummary.skippedOrders.length > 0) {
            const skippedQty = masterProductSummary.skippedOrders.reduce((s, o) => s + o.qty, 0);
            const skippedNames = masterProductSummary.skippedOrders.map((o: any) => o.recipientName).filter((n: string) => n);
            missingGroups.push({ groupName: '(등록상품명 없음)', company: '', masterQty: skippedQty, processedQty: 0, diffQty: skippedQty, reason: 'K열 비어있음', names: skippedNames });
        }

        // 업체별 누락 집계 (누락된 사람 이름 포함 - 이미 missingGroups.names가 진짜 누락 이름임)
        const missingByCompany: Record<string, { groupName: string; diffQty: number; names: string[] }[]> = {};
        missingGroups.forEach(m => {
            if (m.company) {
                if (!missingByCompany[m.company]) missingByCompany[m.company] = [];
                missingByCompany[m.company].push({ groupName: m.groupName, diffQty: m.diffQty, names: m.names });
            }
        });

        const totalMissingQty = missingGroups.reduce((sum, m) => sum + m.diffQty, 0);
        return { missingGroups, totalMissingQty, processedCompanies, missingByCompany };
    }, [masterProductSummary, companySessions, allOrderRows, allItemSummaries, allRegisteredNames, allOrderItems, allPreConsolidationByGroup]);

    const companySummaryData = useMemo(() => {
        const companies = sortCompanies(Object.keys(pricingConfig));
        return companies
            .map(c => {
                const sessions = companySessions[c] || [];
                const orderCount = sessions.reduce((sum, s) => sum + (allOrderRows[s.id]?.length || 0), 0);
                const calculatedDeposit = sessions.reduce((sum, s) => sum + (totalsMap[s.id] || 0), 0);
                const calculatedMargin = sessions.reduce((sum, s) => {
                    const items = allOrderItems[s.id] || [];
                    return sum + items.reduce((itemSum, item) => {
                        if (isRealShipItem(item)) return itemSum; // 실배는 마진에서 뺌
                        const product = (pricingConfig[c]?.products as any)?.[item.matchedProductKey];
                        return itemSum + ((product?.margin || 0) * item.qty);
                    }, 0);
                }, 0);
                const override = companyOverrides[c] || {};
                return {
                    company: c,
                    orderCount,
                    deposit: override.deposit !== undefined ? override.deposit : calculatedDeposit,
                    margin: override.margin !== undefined ? override.margin : calculatedMargin,
                    calculatedDeposit,
                    calculatedMargin,
                };
            })
            .filter(r => r.orderCount > 0);
    }, [pricingConfig, companySessions, allOrderRows, totalsMap, allOrderItems, companyOverrides, sortCompanies, realShipOrderNums]);

    const isAllSelected = selectedSessionIds.size > 0 && selectedSessionIds.size === (Object.values(companySessions).flat() as SessionData[]).length;

    return (
        <div className="space-y-6 animate-fade-in">
            {/* 입금목록 추가 입력 모달 */}
            {showDepositModal && createPortal(
                <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={e => { if (e.target === e.currentTarget) setShowDepositModal(false); }}>
                    <div className="bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl w-full max-w-2xl mx-4 flex flex-col max-h-[90vh]">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-800">
                            <div>
                                <h3 className="text-white font-black text-sm">입금목록 다운로드</h3>
                                <p className="text-zinc-500 text-[11px] mt-0.5">추가 행을 입력하고 다운로드하세요. 15행 초과 시 파일이 분할됩니다.</p>
                            </div>
                            <button onClick={() => setShowDepositModal(false)} className="text-zinc-500 hover:text-white transition-colors p-1">
                                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <div className="overflow-y-auto flex-1 px-6 py-4 space-y-4">
                            {/* 기존 행 (삭제 가능) */}
                            {depositBaseRows.length > 0 && (
                                <div>
                                    <p className="text-zinc-500 text-[11px] font-black uppercase tracking-widest mb-2">기존 입금 항목 ({depositBaseRows.length}건)</p>
                                    <div className="bg-zinc-950 rounded-xl border border-zinc-800 overflow-hidden">
                                        <table className="w-full text-xs">
                                            <thead>
                                                <tr className="text-zinc-600 text-[10px] font-black border-b border-zinc-800">
                                                    <th className="px-3 py-2 text-left">은행</th>
                                                    <th className="px-3 py-2 text-left">계좌번호</th>
                                                    <th className="px-3 py-2 text-right">금액</th>
                                                    <th className="px-3 py-2 text-left">비고</th>
                                                    <th className="px-3 py-2 w-6" />
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-zinc-900">
                                                {depositBaseRows.map((r, i) => {
                                                    const isDeposit = !!depositInfoByCompany[String(r[3] ?? '').trim()]?.hasLedger;
                                                    return (
                                                    <tr key={i} className={`group ${isDeposit ? 'text-rose-400 bg-rose-950/20' : 'text-zinc-400'}`} title={isDeposit ? '예치금으로 정산되는 업체 — 계좌이체로 또 보내면 이중 지급입니다' : undefined}>
                                                        <td className="px-3 py-1.5">{r[0]}</td>
                                                        <td className="px-3 py-1.5 font-mono">{r[1]}</td>
                                                        <td className={`px-3 py-1.5 text-right tabular-nums ${isDeposit ? 'text-rose-400' : 'text-emerald-400'}`}>{Number(r[2]).toLocaleString()}</td>
                                                        <td className={`px-3 py-1.5 ${isDeposit ? 'text-rose-400' : 'text-zinc-500'}`}>{r[3]}{isDeposit && <span className="ml-1.5 text-[9px] font-black px-1 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40">예치금</span>}</td>
                                                        <td className="px-3 py-1.5">
                                                            <button
                                                                onClick={() => setDepositBaseRows(prev => prev.filter((_, j) => j !== i))}
                                                                className="text-zinc-700 hover:text-rose-400 transition-colors opacity-0 group-hover:opacity-100"
                                                            >
                                                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                                            </button>
                                                        </td>
                                                    </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            )}
                            {/* 추가 행 입력 */}
                            <div>
                                <div className="flex items-center justify-between mb-2">
                                    <p className="text-zinc-500 text-[11px] font-black uppercase tracking-widest">추가 입력</p>
                                    <button
                                        onClick={() => setDepositExtraRows(prev => [...prev, { bankName: '', accountNumber: '', amount: '', label: '' }])}
                                        className="text-[11px] font-bold text-violet-400 hover:text-violet-300 transition-colors px-2 py-1 rounded-lg bg-violet-500/10 hover:bg-violet-500/20"
                                    >
                                        + 행 추가
                                    </button>
                                </div>
                                <div className="space-y-2">
                                    {depositExtraRows.map((row, idx) => (
                                        <div key={idx} className="flex gap-2 items-center">
                                            <input
                                                type="text"
                                                placeholder="은행"
                                                value={row.bankName}
                                                onChange={e => setDepositExtraRows(prev => prev.map((r, i) => i === idx ? { ...r, bankName: e.target.value } : r))}
                                                className="w-20 bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-white placeholder-zinc-600 focus:ring-1 focus:ring-violet-500/30 outline-none"
                                            />
                                            <input
                                                type="text"
                                                placeholder="계좌번호"
                                                value={row.accountNumber}
                                                onChange={e => setDepositExtraRows(prev => prev.map((r, i) => i === idx ? { ...r, accountNumber: e.target.value } : r))}
                                                className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-white font-mono placeholder-zinc-600 focus:ring-1 focus:ring-violet-500/30 outline-none"
                                            />
                                            <input
                                                type="number"
                                                placeholder="금액"
                                                value={row.amount}
                                                onChange={e => setDepositExtraRows(prev => prev.map((r, i) => i === idx ? { ...r, amount: e.target.value } : r))}
                                                className="w-28 bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-white placeholder-zinc-600 focus:ring-1 focus:ring-violet-500/30 outline-none"
                                            />
                                            <input
                                                type="text"
                                                placeholder="비고"
                                                value={row.label}
                                                onChange={e => setDepositExtraRows(prev => prev.map((r, i) => i === idx ? { ...r, label: e.target.value } : r))}
                                                className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-white placeholder-zinc-600 focus:ring-1 focus:ring-violet-500/30 outline-none"
                                            />
                                            <button
                                                onClick={() => setDepositExtraRows(prev => prev.filter((_, i) => i !== idx))}
                                                className="text-zinc-600 hover:text-rose-400 transition-colors p-1 flex-shrink-0"
                                            >
                                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                            </button>
                                        </div>
                                    ))}
                                </div>
                                {/* 벌크 붙여넣기 */}
                                <div className="mt-3">
                                    <p className="text-zinc-600 text-[10px] font-bold mb-1.5">엑셀에서 복사 후 여기에 붙여넣기 (열 순서: 은행 / 계좌번호 / 금액 / 비고)</p>
                                    <textarea
                                        rows={3}
                                        placeholder={"우리\t1002-123-456789\t500000\t업체명\n하나\t111-222-333333\t300000\t다른업체"}
                                        className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-300 font-mono placeholder-zinc-700 focus:ring-1 focus:ring-violet-500/30 outline-none resize-none"
                                        onPaste={e => {
                                            e.preventDefault();
                                            const text = e.clipboardData.getData('text');
                                            const newRows = text.trim().split('\n').flatMap(line => {
                                                const cols = line.split('\t');
                                                if (cols.length < 2) return [];
                                                return [{ bankName: cols[0]?.trim() || '', accountNumber: cols[1]?.trim() || '', amount: cols[2]?.trim() || '', label: cols[3]?.trim() || '' }];
                                            });
                                            if (newRows.length > 0) setDepositExtraRows(prev => [...prev.filter(r => r.bankName || r.accountNumber || r.amount), ...newRows]);
                                        }}
                                    />
                                </div>
                            </div>
                            {/* 총합 미리보기 */}
                            {(() => {
                                const extraValid = depositExtraRows.filter(r => r.bankName || r.accountNumber || r.amount);
                                const totalRows = depositBaseRows.length + extraValid.length;
                                const totalAmount = depositBaseRows.reduce((s, r) => s + (Number(r[2]) || 0), 0)
                                    + extraValid.reduce((s, r) => s + (Number(r.amount) || 0), 0);
                                const fileCount = Math.ceil(totalRows / 15) || 1;
                                return (
                                    <div className="bg-zinc-800/50 rounded-xl px-4 py-3 flex items-center justify-between">
                                        <div className="flex items-center gap-4 text-[11px]">
                                            <span className="text-zinc-500 font-bold">총 <span className="text-white">{totalRows}건</span></span>
                                            <span className="text-zinc-500 font-bold">합계 <span className="text-emerald-400 font-black">{totalAmount.toLocaleString()}원</span></span>
                                        </div>
                                        {fileCount > 1 && (
                                            <span className="text-amber-400 text-[11px] font-black">{fileCount}개 파일로 분할</span>
                                        )}
                                    </div>
                                );
                            })()}
                        </div>
                        <div className="px-6 py-4 border-t border-zinc-800 flex justify-end gap-2">
                            <button onClick={() => setShowDepositModal(false)} className="px-4 py-2 text-xs font-bold text-zinc-400 hover:text-white bg-zinc-800 hover:bg-zinc-700 rounded-xl transition-all">
                                취소
                            </button>
                            <button onClick={handleDepositModalDownload} className="flex items-center gap-2 px-5 py-2 text-xs font-black text-white bg-violet-600 hover:bg-violet-500 rounded-xl transition-all">
                                <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                                다운로드
                            </button>
                        </div>
                    </div>
                </div>
            , document.body)}

            {/* 사이드바 포탈: 수동 발주 + 발주서 업로드 + 가구매 명단 */}
            {isCurrent && document.getElementById(portalId || 'manual-order-portal') && createPortal(
                <>
                {/* 1) 수동 발주 추가 */}
                <details className="glass-light rounded-2xl mb-3 group/manual">
                    <summary className="flex items-center justify-between gap-2 p-3 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden hover:bg-zinc-800/20 rounded-2xl transition-colors duration-200">
                        <h3 className="text-zinc-400 font-black text-[12px] uppercase tracking-widest flex items-center gap-2">
                            <div className="bg-rose-500/10 p-1 rounded-lg"><PlusCircleIcon className="w-3.5 h-3.5 text-rose-400" /></div>
                            수동 발주 추가
                            {manualOrders.length > 0 && (
                                <span className="bg-rose-500 text-white text-[9px] px-1.5 py-0.5 rounded-full font-black">{manualOrders.filter(o => selectedManualOrderIds.has(o.id)).length}/{manualOrders.length}</span>
                            )}
                        </h3>
                        <span className="text-zinc-600 text-[10px] transition-transform group-open/manual:rotate-180">▼</span>
                    </summary>
                    <div className="px-4 pb-4">
                    <button type="button" onClick={() => setManualLogOpen(true)} className="mb-3 px-2.5 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 rounded-lg text-[10px] font-black text-zinc-300 transition-colors">📜 수동발주 기록 보기 (발주서 들어갔는지)</button>
                    {manualLogOpen && (
                        <ManualOrderLogModal businessId={businessId} businessName={businessDisplayName} currentOrders={manualOrders} onClose={() => setManualLogOpen(false)} />
                    )}
                    <div className="flex flex-wrap gap-1.5 mb-3">
                        <span className="text-zinc-600 text-[9px] font-black uppercase self-center mr-0.5">빠른 선택 :</span>
                        {quickRecipients.map(p => (
                            <div key={p.name} className="group relative flex items-center">
                                <button type="button" onClick={() => handleQuickSelect(p)} className="px-2.5 py-1 bg-zinc-800 hover:bg-rose-500 hover:text-white border border-zinc-700 rounded-full text-[10px] font-black text-zinc-400 transition-all shadow-sm">{p.name}</button>
                                <button type="button" onClick={() => { if (confirm(`'${p.name}' 수령자를 삭제할까요?`)) { const updated = quickRecipients.filter(r => r.name !== p.name); setQuickRecipients(updated); saveQuickRecipients(updated, businessId); } }} className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-zinc-700 hover:bg-red-500 text-zinc-400 hover:text-white rounded-full text-[8px] font-black flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all">×</button>
                            </div>
                        ))}
                        {!showAddRecipient ? (
                            <button type="button" onClick={() => setShowAddRecipient(true)} className="px-2 py-1 border border-dashed border-zinc-700 hover:border-rose-500 rounded-full text-[10px] font-black text-zinc-600 hover:text-rose-400 transition-all">+ 추가</button>
                        ) : (
                            <div className="flex flex-col gap-1.5 w-full bg-zinc-900 border border-zinc-700 rounded-xl px-2 py-1.5 mt-1">
                                <div className="flex gap-1.5">
                                    <input placeholder="이름" value={newRecipient.name} onChange={e => setNewRecipient(prev => ({...prev, name: e.target.value}))} className="flex-1 bg-transparent text-[10px] font-bold text-white outline-none placeholder:text-zinc-600" />
                                    <input placeholder="전화번호" value={newRecipient.phone} onChange={e => setNewRecipient(prev => ({...prev, phone: e.target.value}))} className="flex-1 bg-transparent text-[10px] font-bold text-white outline-none placeholder:text-zinc-600" />
                                </div>
                                <input placeholder="주소" value={newRecipient.address} onChange={e => setNewRecipient(prev => ({...prev, address: e.target.value}))} className="w-full bg-transparent text-[10px] font-bold text-white outline-none placeholder:text-zinc-600" />
                                <div className="flex gap-1.5 justify-end">
                                    <button type="button" onClick={() => { if (!newRecipient.name.trim()) return; const updated = [...quickRecipients, { name: newRecipient.name.trim(), phone: newRecipient.phone.trim(), address: newRecipient.address.trim() }]; setQuickRecipients(updated); saveQuickRecipients(updated, businessId); setNewRecipient({ name: '', phone: '', address: '' }); setShowAddRecipient(false); }} className="px-2 py-0.5 bg-rose-500 hover:bg-rose-600 text-white rounded-lg text-[9px] font-black transition-all">등록</button>
                                    <button type="button" onClick={() => { setShowAddRecipient(false); setNewRecipient({ name: '', phone: '', address: '' }); }} className="px-1.5 py-0.5 text-zinc-500 hover:text-zinc-300 text-[9px] font-black transition-all">취소</button>
                                </div>
                            </div>
                        )}
                        {otherBusinesses.length > 0 && (
                            <button type="button" onClick={() => setShowImportRecipient(v => !v)} className={`px-2 py-1 border border-dashed rounded-full text-[10px] font-black transition-all ${showImportRecipient ? 'border-rose-500 text-rose-400' : 'border-zinc-700 text-zinc-600 hover:border-rose-500 hover:text-rose-400'}`}>다른 사업자에서 가져오기</button>
                        )}
                    </div>
                    {showImportRecipient && (
                        <div className="flex flex-col gap-1.5 w-full bg-zinc-900 border border-zinc-700 rounded-xl px-2 py-1.5 mb-3">
                            <div className="flex gap-1.5">
                                <select value={importBusinessId} onChange={e => { setImportBusinessId(e.target.value); setImportSearch(''); }} className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-1.5 py-1 text-[10px] font-bold text-white outline-none">
                                    <option value="">사업자 선택</option>
                                    {otherBusinesses.map(b => <option key={b.id} value={b.id}>{b.displayName}</option>)}
                                </select>
                                {importBusinessId && (
                                    <input placeholder="이름/전화번호 검색" value={importSearch} onChange={e => setImportSearch(e.target.value)} className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-1.5 py-1 text-[10px] font-bold text-white outline-none placeholder:text-zinc-600" />
                                )}
                            </div>
                            {importBusinessId && (
                                filteredImportRecipients.length === 0 ? (
                                    <span className="text-[9px] text-zinc-600 px-1 py-1">등록된 수령자가 없습니다.</span>
                                ) : (
                                    <div className="flex flex-wrap gap-1.5">
                                        {filteredImportRecipients.map(p => (
                                            <div key={p.name} className="flex items-center gap-1 bg-zinc-950 border border-zinc-800 rounded-full pl-2.5 pr-1 py-1">
                                                <button type="button" onClick={() => handleQuickSelect(p)} className="text-[10px] font-black text-zinc-300 hover:text-rose-400 transition-all">{p.name}</button>
                                                <button type="button" title="내 빠른 선택에 추가" onClick={() => handleAddToQuickRecipients(p)} disabled={quickRecipients.some(r => r.name === p.name)} className="w-4 h-4 rounded-full text-[10px] font-black flex items-center justify-center transition-all disabled:text-zinc-700 disabled:cursor-default text-zinc-500 hover:text-white hover:bg-rose-500">+</button>
                                            </div>
                                        ))}
                                    </div>
                                )
                            )}
                        </div>
                    )}
                    <form onSubmit={handleAddManualOrder} className="flex flex-col gap-2">
                        <div className="grid grid-cols-2 gap-2">
                            <select value={manualInput.companyName} onChange={e => { setManualInput({...manualInput, companyName: e.target.value}); setManualSelectedProducts([]); }} className="bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-2 text-xs font-bold text-white focus:ring-1 focus:ring-rose-500/30 outline-none">
                                <option value="">업체 선택</option>
                                {Object.keys(pricingConfig).sort().map(name => <option key={name} value={name}>{name}</option>)}
                            </select>
                            <input placeholder="수령자" value={manualInput.recipientName} onChange={e => setManualInput({...manualInput, recipientName: e.target.value})} className="bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-2 text-xs font-bold text-white focus:ring-1 focus:ring-rose-500/30 outline-none" />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <input placeholder="전화번호" value={manualInput.phone} onChange={e => setManualInput({...manualInput, phone: e.target.value})} className="bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-2 text-xs font-bold text-white focus:ring-1 focus:ring-rose-500/30 outline-none" />
                            <input placeholder="주소" value={manualInput.address} onChange={e => setManualInput({...manualInput, address: e.target.value})} className="bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-2 text-xs font-bold text-white focus:ring-1 focus:ring-rose-500/30 outline-none" />
                        </div>
                        <select value="" onChange={e => {
                            const selectedKey = e.target.value;
                            if (!selectedKey) return;
                            const p = pricingConfig[manualInput.companyName]?.products?.[selectedKey] as any;
                            const resolvedName = p ? (p.orderFormName || p.displayName || selectedKey) : selectedKey;
                            if (editingOrderId) {
                                setManualSelectedProducts([{ productKey: selectedKey, productName: resolvedName, qty: '1' }]);
                            } else {
                                setManualSelectedProducts(prev => prev.some(pr => pr.productKey === selectedKey) ? prev : [...prev, { productKey: selectedKey, productName: resolvedName, qty: '1' }]);
                            }
                        }} className="bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-2 text-xs font-bold text-white focus:ring-1 focus:ring-rose-500/30 outline-none">
                            <option value="">+ 품목 추가 (여러 개 선택 가능)</option>
                            {manualInput.companyName && pricingConfig[manualInput.companyName]?.products &&
                                Object.entries(pricingConfig[manualInput.companyName].products).map(([key, p]: [string, any]) => (
                                    <option key={key} value={key}>{p.displayName || key}{p.orderFormName && p.orderFormName !== p.displayName ? ` → ${p.orderFormName}` : ''} ({(Number(p.supplyPrice) || 0).toLocaleString()}원)</option>
                                ))
                            }
                        </select>
                        {manualSelectedProducts.length > 0 && (
                            <div className="flex flex-col gap-1.5">
                                {manualSelectedProducts.map((item, idx) => (
                                    <div key={item.productKey} className="flex items-center gap-2 bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-1.5">
                                        <span className="flex-1 text-[10px] font-bold text-zinc-300 truncate">{item.productName}</span>
                                        <input type="number" placeholder="수량" value={item.qty} onChange={e => {
                                            const qty = e.target.value;
                                            setManualSelectedProducts(prev => prev.map((p, i) => i === idx ? { ...p, qty } : p));
                                        }} className="w-14 bg-zinc-950 border border-zinc-800 rounded-lg px-1.5 py-1 text-[10px] font-bold text-white outline-none" />
                                        <button type="button" onClick={() => setManualSelectedProducts(prev => prev.filter((_, i) => i !== idx))} className="text-zinc-700 hover:text-rose-500 transition-colors"><TrashIcon className="w-3 h-3" /></button>
                                    </div>
                                ))}
                            </div>
                        )}
                        <button type="submit" className={`rounded-xl text-xs font-black transition-all py-2 ${editingOrderId ? 'bg-amber-500 hover:bg-amber-400 text-white' : 'btn-accent'}`}>{editingOrderId ? '수정 완료' : `추가${manualSelectedProducts.length > 1 ? ` (${manualSelectedProducts.length}건)` : ''}`}</button>
                        <div className="flex gap-2 items-center">
                            <input placeholder="메모 (배송메세지로 입력됨)" value={manualInput.memo} onChange={e => setManualInput({...manualInput, memo: e.target.value})} className="flex-1 bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-2 text-xs font-bold text-white focus:ring-1 focus:ring-rose-500/30 outline-none" />
                            {editingOrderId && <button type="button" onClick={handleCancelEditManualOrder} className="px-2.5 py-2 text-[10px] font-black text-zinc-500 hover:text-zinc-300 transition-colors whitespace-nowrap">취소</button>}
                        </div>
                    </form>
                    {manualOrders.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                            {manualOrders.map(o => {
                                const isSelected = selectedManualOrderIds.has(o.id);
                                const isEditing = editingOrderId === o.id;
                                return (
                                <div key={o.id} className={`px-2.5 py-1 rounded-lg border flex items-center gap-1.5 group animate-pop-in cursor-pointer transition-all ${isEditing ? 'bg-amber-900/30 border-amber-600/50' : isSelected ? 'bg-zinc-900 border-zinc-800' : 'bg-zinc-950 border-zinc-900 opacity-40'}`} onClick={() => handleToggleManualOrderSelection(o.id)}>
                                    <input type="checkbox" checked={isSelected} onChange={() => handleToggleManualOrderSelection(o.id)} onClick={e => e.stopPropagation()} className="w-3 h-3 accent-rose-500 cursor-pointer" />
                                    {o.redirectFrom && <span className="text-[8px] font-black text-white bg-sky-600 px-1 rounded" title="단골 대신 보내기로 넘어온 주문">{o.redirectFrom}→</span>}
                                    <span className="text-[10px] font-black text-rose-500">{o.companyName}</span>
                                    <span className="text-[10px] font-bold text-zinc-300">{o.recipientName}</span>
                                    <span className="text-[9px] text-zinc-600 truncate max-w-[60px]">{o.productName}</span>
                                    <button title={o.isSample ? '샘플 — 매출현황 마진에서 뺌 (누르면 해제)' : '샘플로 표시 (매출현황 마진에서 뺌)'} onClick={(e) => {
                                        e.stopPropagation();
                                        setManualOrders(prev => prev.map(m => m.id === o.id ? { ...m, isSample: !m.isSample } : m));
                                    }} className={`text-[8px] font-black px-1 rounded transition-colors ${o.isSample ? 'bg-amber-500 text-black' : 'text-zinc-600 border border-zinc-700 hover:text-amber-400 hover:border-amber-500'}`}>샘플</button>
                                    <button title="발주서 생성" onClick={(e) => {
                                        e.stopPropagation();
                                        // 수동발주는 그 업체의 1차 세션에만 들어간다
                                        const firstSession = ((companySessions[o.companyName] || []) as SessionData[])[0];
                                        const fn = firstSession && generateManualFnsRef.current[firstSession.id];
                                        if (!fn) { alert(`[${o.companyName}] 업체 작업줄을 찾을 수 없습니다.`); return; }
                                        if (!selectedManualOrderIds.has(o.id)) handleToggleManualOrderSelection(o.id);
                                        fn(o.id);
                                        document.getElementById(`session-${businessId || ''}-${firstSession.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                    }} className="text-emerald-500 hover:text-emerald-300 transition-colors"><DocumentArrowUpIcon className="w-3 h-3" /></button>
                                    <button onClick={(e) => { e.stopPropagation(); handleStartEditManualOrder(o); }} className="text-amber-500 hover:text-amber-300 transition-colors"><PencilIcon className="w-3 h-3" /></button>
                                    <button onClick={(e) => { e.stopPropagation(); handleRemoveManualOrder(o.id); }} className="text-zinc-700 hover:text-rose-500 transition-colors"><TrashIcon className="w-3 h-3" /></button>
                                </div>
                                );
                            })}
                        </div>
                    )}
                    </div>
                </details>

                {/* 1-0) 주소 변경: 주문번호로 등록해 두면 발주서 만들 때 새 주소로 들어감 */}
                <AddressChangePanel businessId={businessId} masterRows={allMasterDataRows} onApplyToMade={applyAddressToMadePOs} />

                {/* 1-1) 단골 관리 + 오늘 단골 주문 알림 + 서비스 추가 */}
                <RegularCustomerPanel
                    businessId={businessId}
                    businessName={businessDisplayName}
                    orderRows={allMasterDataRows}
                    pricingConfig={pricingConfig}
                    manualOrders={manualOrders}
                    onAddOrders={handleAddServiceOrders}
                    onRedirectedOrdersChange={setRegularRedirectedInput}
                    onRemoveOrders={handleRemoveRedirectedManualOrders}
                />

                {/* 1-2) 수동 입금 추가 */}
                <details className="glass-light rounded-2xl mb-3 group/transfer">
                    <summary className="flex items-center justify-between gap-2 p-3 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden hover:bg-zinc-800/20 rounded-2xl transition-colors duration-200">
                        <h3 className="text-zinc-400 font-black text-[12px] uppercase tracking-widest flex items-center gap-2">
                            <div className="bg-indigo-500/10 p-1 rounded-lg"><ArrowDownTrayIcon className="w-3.5 h-3.5 text-indigo-400" /></div>
                            수동 입금 추가
                            {manualTransfers.length > 0 && (
                                <span className="bg-indigo-500 text-white text-[9px] px-1.5 py-0.5 rounded-full font-black">{manualTransfers.length}</span>
                            )}
                        </h3>
                        <span className="text-zinc-600 text-[10px] transition-transform group-open/transfer:rotate-180">▼</span>
                    </summary>
                    <div className="px-4 pb-4">
                        <div className="flex p-1 bg-zinc-950 rounded-lg border border-zinc-800 mb-3">
                            <button onClick={() => setIsBulkMode(false)} className={`flex-1 px-3 py-1.5 rounded-md text-[10px] font-black transition-all ${!isBulkMode ? 'bg-zinc-800 text-white' : 'text-zinc-600'}`}>수동 입력</button>
                            <button onClick={() => setIsBulkMode(true)} className={`flex-1 px-3 py-1.5 rounded-md text-[10px] font-black transition-all ${isBulkMode ? 'bg-indigo-600 text-white' : 'text-zinc-600'}`}>지능형 분석</button>
                        </div>
                        {!isBulkMode ? (
                            <form onSubmit={handleAddManualTransfer} className="grid grid-cols-2 gap-2 items-end">
                                <input type="text" placeholder="은행명" value={newTransfer.bankName} onChange={e => setNewTransfer({...newTransfer, bankName: e.target.value})} className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none" />
                                <input type="text" placeholder="계좌번호" value={newTransfer.accountNumber} onChange={e => setNewTransfer({...newTransfer, accountNumber: e.target.value})} className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-mono font-bold text-white focus:outline-none" />
                                <input type="number" placeholder="금액" value={newTransfer.amount} onChange={e => setNewTransfer({...newTransfer, amount: e.target.value})} className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-black text-rose-500 focus:outline-none" />
                                <input type="text" placeholder="입금자명" value={newTransfer.label} onChange={e => setNewTransfer({...newTransfer, label: e.target.value})} className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none" />
                                <button type="submit" className="col-span-2 bg-indigo-600 hover:bg-indigo-500 text-white font-black py-2 rounded-lg transition-all shadow-lg text-xs">추가</button>
                            </form>
                        ) : (
                            <div className="space-y-3">
                                <textarea placeholder={"한 줄에 하나씩, 순서/형식 자유\n예: 홍길동 국민 123-456-7890123 31000\n예: 50,000원 신한은행 김철수 110-123-456789"} value={bulkText} onChange={e => setBulkText(e.target.value)} className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-xs font-mono text-zinc-300 focus:outline-none h-24 resize-none" />
                                <div className="flex justify-end">
                                    <button onClick={() => {
                                        const BANK_ALIAS: Record<string, string> = { '카뱅': '카카오뱅크', '카카오': '카카오뱅크', '토스': '토스뱅크' };
                                        const BANKS = ['KB국민','국민','신한','우리','하나','NH농협','농협','IBK기업','기업','SC제일','씨티','카카오뱅크','카뱅','카카오','토스뱅크','토스','새마을','수협','부산','대구','경남','광주','전북','제주','KDB산업','산업','우체국','케이뱅크','K뱅크'];
                                        const lines = bulkText.split('\n');
                                        const newEntries: ManualTransfer[] = [];
                                        lines.forEach((line, idx) => {
                                            let r = line.trim();
                                            if (!r) return;
                                            let acct = '';
                                            const dashMatch = r.match(/\d+(-\d+)+/);
                                            if (dashMatch) { acct = dashMatch[0]; r = r.replace(dashMatch[0], ' '); }
                                            let bank = '';
                                            for (const b of BANKS) {
                                                const m = r.match(new RegExp(b + '(은행)?'));
                                                if (m) { bank = BANK_ALIAS[b] || m[0]; r = r.replace(m[0], ' '); break; }
                                            }
                                            let amt = 0;
                                            const commaMatch = r.match(/(\d{1,3}(,\d{3})+)\s*원?/);
                                            if (commaMatch) { amt = parseInt(commaMatch[1].replace(/,/g, '')); r = r.replace(commaMatch[0], ' '); }
                                            else { const wonMatch = r.match(/(\d+)\s*원/); if (wonMatch) { amt = parseInt(wonMatch[1]); r = r.replace(wonMatch[0], ' '); } }
                                            const tokens = r.trim().split(/\s+/).filter(Boolean);
                                            const leftover: string[] = [];
                                            for (const t of tokens) {
                                                const clean = t.replace(/[,원]/g, '');
                                                if (/^\d+$/.test(clean)) {
                                                    if (!acct && clean.length >= 8) acct = clean;
                                                    else if (!amt && parseInt(clean) > 0) amt = parseInt(clean);
                                                    else leftover.push(t);
                                                } else leftover.push(t);
                                            }
                                            const label = leftover.join(' ').trim();
                                            if (amt > 0 || label) newEntries.push({ id: `bulk-${Date.now()}-${idx}`, label: label || '', bankName: bank, accountNumber: acct, amount: amt });
                                        });
                                        setManualTransfers(prev => [...prev, ...newEntries]); setBulkText(''); setIsBulkMode(false);
                                    }} className="bg-indigo-600 hover:bg-indigo-500 text-white font-black py-2.5 px-6 rounded-xl transition-all shadow-xl flex items-center gap-2 text-xs">
                                        <BoltIcon className="w-4 h-4" /><span>분석 및 추가</span>
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </details>

                {/* 워크스테이션 초기화 */}
                <div className="flex justify-end mb-2">
                    <button onClick={handleResetWorkstations} className="flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-black text-zinc-500 hover:text-rose-400 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-rose-500/30 rounded-lg transition-all" title="워크스테이션 초기화">
                        <ArrowPathIcon className="w-3.5 h-3.5" />
                        <span>워크스테이션 초기화</span>
                    </button>
                </div>

                {/* 2) 발주서 엑셀 파일 업로드 */}
                <div className="mb-3 flex flex-col gap-2">
                    <label
                        htmlFor={`file-upload-sidebar-${businessId}`}
                        className="flex items-center gap-2 px-3 py-2.5 rounded-2xl bg-zinc-800 border border-zinc-700/40 hover:border-zinc-600 cursor-pointer transition-all duration-200"
                        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer.files?.[0]; if (f) handleMasterUpload(f); }}
                        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    >
                        <div className="bg-pink-500/10 p-1 rounded-lg shrink-0"><DocumentArrowUpIcon className="w-3.5 h-3.5 text-pink-400" /></div>
                        <span className="text-[12px] font-black text-zinc-400">발주서 엑셀 업로드</span>
                        <input id={`file-upload-sidebar-${businessId}`} type="file" className="sr-only" accept=".xlsx,.xls" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleMasterUpload(f); }} />
                    </label>
                    {masterOrderFile && (
                        <div className="bg-zinc-950 p-3 rounded-2xl border border-zinc-800 shadow-inner flex flex-col gap-2 animate-pop-in">
                            <div className="flex justify-between items-center">
                                <h4 className="text-zinc-500 font-black text-[10px] uppercase tracking-widest">Master File</h4>
                                <button onClick={clearMasterFile} className="text-zinc-600 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg p-1 transition-all" title="업로드 취소 및 초기화"><XMarkIcon className="w-3.5 h-3.5" /></button>
                            </div>
                            <div className="text-white font-black text-xs truncate">{masterOrderFile.name}</div>
                            <div className="flex items-center gap-2">
                                <span className="bg-rose-500 text-white px-2 py-0.5 rounded-full text-[9px] font-black">{detectedCompanies.size}개 업체 탐지</span>
                            </div>
                            {masterProductSummary && (() => {
                                const totalMaster = masterProductSummary.masterRawTotalQty;
                                const totalRecognized = masterProductSummary.realTotal + masterProductSummary.fakeTotal + masterProductSummary.sentTotal;
                                const diff = totalMaster - totalRecognized;
                                const hasUnclaimed = masterProductSummary.unclaimedOrders.length > 0;
                                const hasUnknown = masterProductSummary.unknownGroupNames.length > 0;
                                const isOk = diff === 0 && !hasUnclaimed && !hasUnknown;
                                return (
                                <>
                                <div className={`rounded-lg px-2 py-1.5 text-[10px] font-black ${
                                    isOk ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-400'
                                        : 'bg-red-600/20 border-2 border-red-500/60 text-red-400'
                                }`}>
                                    <div className="flex items-center gap-1 flex-wrap">
                                        <span>{isOk ? '✓' : '⚠'}</span>
                                        <span className="text-sky-400">마스터 {totalMaster}건</span>
                                        <span className="text-zinc-600">=</span>
                                        <span className="text-emerald-400">실제 {masterProductSummary.realTotal}</span>
                                        <span className="text-zinc-600">+</span>
                                        <span className="text-pink-400">가구매 {masterProductSummary.fakeTotal}</span>
                                        {masterProductSummary.sentTotal > 0 && <>
                                            <span className="text-zinc-600">+</span>
                                            <span className="text-amber-400" title="전날 이전에 이미 발주해서 이번 발주서에서 뺀 주문 (송장 아직 없음)">이미발주 {masterProductSummary.sentTotal}</span>
                                        </>}
                                        {diff > 0 && <span className="text-red-400 ml-1">({diff}건 누락)</span>}
                                    </div>
                                    {diff > 0 && masterProductSummary.skippedOrders.length > 0 && (
                                        <div className="text-red-300 mt-0.5 pl-3">
                                            등록상품명 없음 {masterProductSummary.skippedOrders.length}건
                                        </div>
                                    )}
                                    {hasUnclaimed && (
                                        <div className="text-amber-300 mt-0.5 pl-3">
                                            업체 미매칭: {masterProductSummary.unclaimedOrders.map(u => u.groupName).filter((v, i, a) => a.indexOf(v) === i).join(', ')}
                                        </div>
                                    )}
                                </div>
                                {hasUnknown && (
                                    <div className="mt-1.5 rounded-lg px-2 py-2 bg-orange-500/15 border-2 border-orange-500/70 text-orange-300 text-[10px] font-black">
                                        <div className="flex items-center gap-1 mb-1">
                                            <span className="text-orange-400 text-[12px]">⚠</span>
                                            <span className="text-orange-300 uppercase tracking-wide">미인식 등록상품명 — 발주서 오매칭 위험</span>
                                        </div>
                                        <div className="text-orange-200/80 text-[9px] mb-1 leading-relaxed">
                                            아래 등록상품명이 어느 업체 키워드에도 없습니다. 잘못된 업체·품목으로 발주서가 생성될 수 있습니다.
                                        </div>
                                        <div className="flex flex-col gap-0.5">
                                            {masterProductSummary.unknownGroupNames.map(gn => (
                                                <span key={gn} className="px-1.5 py-0.5 bg-orange-500/20 rounded text-orange-200 text-[9px] font-mono break-all">{gn}</span>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                </>
                                );
                            })()}
                        </div>
                    )}
                    {masterOrderFile && masterOrderData && (() => {
                        // 차수별 K값 소스 계산
                        const batchRounds = [...new Set(
                            (Object.values(companySessions).flat() as SessionData[])
                                .filter(s => !!batchFiles[s.id])
                                .map(s => s.round)
                        )].sort((a, b) => a - b);
                        const availableRounds = batchRounds.length > 0 ? [1, ...batchRounds] : [];
                        const activeRound = kReplaceRound ?? 1;
                        const roundRows: any[][] = activeRound === 1
                            ? masterOrderData.slice(1)
                            : (Object.values(companySessions).flat() as SessionData[])
                                .filter(s => s.round === activeRound && !!batchFiles[s.id])
                                .flatMap(s => batchMasterRows[s.id] || []);
                        const uniqueKValues = ([...new Set(
                            roundRows.map((r: any[]) => String(r[10] || '').trim()).filter((v: string) => v.length > 0)
                        )] as string[]).sort((a, b) => a.localeCompare(b, 'ko'));
                        const allVendorKeywords = (Object.entries(pricingConfig) as [string, import('../types').CompanyConfig][]).flatMap(([company, cfg]) =>
                            (cfg.keywords || []).map((kw: string) => ({ kw, company }))
                        ).sort((a, b) => a.kw.localeCompare(b.kw, 'ko'));
                        return (
                        <div className="bg-zinc-950 p-3 rounded-2xl border border-zinc-800 shadow-inner flex flex-col gap-2">
                            <div className="flex items-center gap-2">
                                <div className="bg-amber-500/10 p-1 rounded-lg shrink-0">
                                    <svg className="w-3.5 h-3.5 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5" /></svg>
                                </div>
                                <h4 className="text-zinc-400 font-black text-[10px] uppercase tracking-widest">등록상품명 교체</h4>
                            </div>
                            <div className="flex flex-col gap-1.5">
                                {/* 차수 선택 (배치 세션이 있을 때만 표시) */}
                                {availableRounds.length > 1 && (
                                    <div className="flex gap-1">
                                        {availableRounds.map(r => (
                                            <button
                                                key={r}
                                                onClick={() => {
                                                    setKReplaceRound(r === 1 ? null : r);
                                                    setKReplaceFrom(''); setKReplaceTo('');
                                                    setKReplaceFromCompany(''); setKReplaceToCompany('');
                                                    setKReplaceProductMap({});
                                                }}
                                                className={`px-2 py-0.5 text-[10px] font-black rounded-md border transition-all ${activeRound === r ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-zinc-900 text-zinc-500 border-zinc-700 hover:text-zinc-300'}`}
                                            >{r}차</button>
                                        ))}
                                    </div>
                                )}
                                {/* K열 교체 */}
                                <select
                                    value={kReplaceFrom}
                                    onChange={e => {
                                        const val = e.target.value;
                                        setKReplaceFrom(val);
                                        setKReplaceProductMap({});
                                        // K값 → 업체 역추적
                                        const normVal = val.replace(/\s+/g, '').normalize('NFC');
                                        let bestComp = ''; let bestPos = Infinity;
                                        for (const [cName] of (Object.entries(pricingConfig) as [string, import('../types').CompanyConfig][])) {
                                            for (const kw of getKeywordsForCompany(cName, pricingConfig)) {
                                                const pos = normVal.indexOf(kw.replace(/\s+/g, '').normalize('NFC'));
                                                if (pos !== -1 && pos < bestPos) { bestPos = pos; bestComp = cName; }
                                            }
                                        }
                                        setKReplaceFromCompany(bestComp);
                                    }}
                                    className="w-full bg-zinc-900 border border-zinc-700 text-zinc-200 text-[11px] font-bold rounded-lg px-2 py-1.5 focus:outline-none focus:border-amber-500/50"
                                >
                                    <option value="">현재 K열 값 선택...</option>
                                    {uniqueKValues.map(v => (
                                        <option key={v} value={v}>{v}</option>
                                    ))}
                                </select>
                                <select
                                    value={kReplaceTo ? `${kReplaceToCompany}::${kReplaceTo}` : ''}
                                    onChange={e => {
                                        if (!e.target.value) { setKReplaceTo(''); setKReplaceToCompany(''); return; }
                                        const idx = e.target.value.indexOf('::');
                                        const company = e.target.value.slice(0, idx);
                                        const kw = e.target.value.slice(idx + 2);
                                        setKReplaceTo(kw);
                                        setKReplaceToCompany(company);
                                        // 품목 매핑 자동 채우기 (수동으로 하나씩 고르는 수고 제거 — 확신 없는 항목만 비워둠)
                                        if (kReplaceFrom && kReplaceFromCompany) {
                                            const fromProducts = (pricingConfig as import('../types').PricingConfig)[kReplaceFromCompany]?.products || {};
                                            const hdrs = ((masterOrderData?.[0] as any[]) || []).map((h: any) => String(h || '').trim());
                                            let oi = hdrs.findIndex((h: string) => h.includes('옵션정보'));
                                            if (oi === -1) oi = hdrs.findIndex((h: string) => h.includes('옵션') && !h.includes('관리코드') && !h.includes('번호'));
                                            const fromList = matchedFromProductList(roundRows, kReplaceFrom, fromProducts, oi);
                                            setKReplaceProductMap(autoMapProducts(fromList, kReplaceFromCompany, company, pricingConfig as import('../types').PricingConfig));
                                        } else {
                                            setKReplaceProductMap({});
                                        }
                                    }}
                                    className="w-full bg-zinc-900 border border-zinc-700 text-zinc-200 text-[11px] font-bold rounded-lg px-2 py-1.5 focus:outline-none focus:border-amber-500/50"
                                >
                                    <option value="">교체할 등록상품명 선택...</option>
                                    {allVendorKeywords.map(({ kw, company }) => (
                                        <option key={`${company}::${kw}`} value={`${company}::${kw}`}>{kw} ({company})</option>
                                    ))}
                                </select>
                                {/* 품목 매핑: a업체 품목명 → b업체 품목명 */}
                                {kReplaceFrom && kReplaceFromCompany && (() => {
                                    const fromProducts = (pricingConfig as import('../types').PricingConfig)[kReplaceFromCompany]?.products || {};
                                    const hdrs = ((masterOrderData![0] as any[]) || []).map((h: any) => String(h || '').trim());
                                    let optIdx = hdrs.findIndex((h: string) => h.includes('옵션정보'));
                                    if (optIdx === -1) optIdx = hdrs.findIndex((h: string) => h.includes('옵션') && !h.includes('관리코드') && !h.includes('번호'));
                                    // 선택된 차수 데이터에서 실제로 매칭되는 a업체 품목 추출
                                    const matchedFromSet = new Set<string>();
                                    roundRows.forEach((r: any[]) => {
                                        if (String(r[10] || '').trim() !== kReplaceFrom) return;
                                        const rowL = String(r[11] || '').trim();
                                        const optVal = optIdx !== -1 ? String(r[optIdx] || '').trim() : '';
                                        let rpn = `${kReplaceFrom} ${rowL}`.trim();
                                        if (optVal) rpn += ' ' + optVal;
                                        const dn = matchProductSync(rpn, fromProducts, kReplaceFrom);
                                        if (dn) matchedFromSet.add(dn);
                                    });
                                    const fromList = [...matchedFromSet].sort((a, b) => a.localeCompare(b, 'ko'));
                                    const targetProducts = kReplaceToCompany
                                        ? Object.values((pricingConfig[kReplaceToCompany] as import('../types').CompanyConfig | undefined)?.products || {}).map(p => p.displayName).sort((a, b) => a.localeCompare(b, 'ko'))
                                        : [];
                                    if (fromList.length === 0) return null;
                                    return (
                                        <>
                                            <div className="h-px bg-zinc-800 my-0.5" />
                                            <div className="flex items-center justify-between gap-1">
                                                <span className="text-[9px] font-black text-zinc-600 uppercase tracking-wide">품목 매핑 ({kReplaceFromCompany} → {kReplaceToCompany || '?'})</span>
                                                {kReplaceToCompany && (
                                                    <button
                                                        onClick={() => setKReplaceProductMap(autoMapProducts(fromList, kReplaceFromCompany, kReplaceToCompany, pricingConfig as import('../types').PricingConfig))}
                                                        className="shrink-0 text-[9px] font-black text-amber-400 hover:text-amber-300 px-1.5 py-0.5 rounded border border-amber-500/30 hover:border-amber-400/50 transition-all"
                                                        title="이름·kg 기준으로 자동 채우기 (확신 없는 항목은 비워둠)"
                                                    >✨ 자동 매칭</button>
                                                )}
                                            </div>
                                            {fromList.map(fromDN => (
                                                <div key={fromDN} className="flex flex-col gap-0.5">
                                                    <span className="text-[10px] text-zinc-500 truncate">{fromDN}</span>
                                                    <select
                                                        value={kReplaceProductMap[fromDN] || ''}
                                                        onChange={e => setKReplaceProductMap(prev => {
                                                            const next = { ...prev };
                                                            if (e.target.value) next[fromDN] = e.target.value;
                                                            else delete next[fromDN];
                                                            return next;
                                                        })}
                                                        disabled={!kReplaceToCompany}
                                                        className={`w-full bg-zinc-900 border text-zinc-300 text-[11px] font-bold rounded-lg px-2 py-1.5 focus:outline-none focus:border-amber-500/50 disabled:opacity-40 ${kReplaceProductMap[fromDN] ? 'border-zinc-700' : 'border-rose-500/50'}`}
                                                    >
                                                        <option value="">{kReplaceToCompany ? '→ 새 업체 품목명 선택' : '(K열 대상 먼저 선택)'}</option>
                                                        {targetProducts.map(v => (
                                                            <option key={v} value={v}>{v}</option>
                                                        ))}
                                                    </select>
                                                </div>
                                            ))}
                                        </>
                                    );
                                })()}
                                <button
                                    onClick={applyKValueReplacement}
                                    disabled={!kReplaceFrom || !kReplaceTo || kReplaceFrom === kReplaceTo}
                                    className="w-full py-1.5 text-[11px] font-black rounded-lg bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 border border-amber-500/30 hover:border-amber-400/50 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                    교체 적용
                                </button>
                                {kReplaceUndoSnapshot && (
                                    <button
                                        onClick={restoreOriginalMaster}
                                        className="w-full py-1.5 text-[11px] font-black rounded-lg bg-zinc-800 text-zinc-300 hover:bg-zinc-700 border border-zinc-600 hover:border-zinc-500 transition-all"
                                    >
                                        ↩ 원본 마스터로 되돌리기
                                    </button>
                                )}
                            </div>
                            {kReplaceHistory.length > 0 && (
                                <div className="flex flex-col gap-1 mt-0.5">
                                    {kReplaceHistory.map((h, i) => (
                                        <div key={i} className="flex flex-col gap-0.5 text-[10px]">
                                            <div className="flex items-center gap-1">
                                                <span className="text-zinc-500 truncate max-w-[80px]">{h.from}</span>
                                                <span className="text-amber-600 shrink-0">→</span>
                                                <span className="text-amber-300 truncate max-w-[80px]">{h.to}</span>
                                            </div>
                                            {h.productMap && Object.entries(h.productMap).map(([lFrom, lTo]) => (
                                                <div key={lFrom} className="flex items-center gap-1 pl-2">
                                                    <span className="text-zinc-600 truncate max-w-[70px]">{lFrom}</span>
                                                    <span className="text-zinc-700 shrink-0">→</span>
                                                    <span className="text-zinc-400 truncate max-w-[70px]">{lTo}</span>
                                                </div>
                                            ))}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                        );
                    })()}
                    {masterOrderFile && (
                        <div className="bg-zinc-950 rounded-2xl border border-dashed border-zinc-700 hover:border-rose-500/50 transition-all overflow-hidden">
                            {(() => {
                                const roundMap = new Map<number, string>();
                                (Object.entries(batchFiles) as [string, File][]).forEach(([sessionId, file]) => {
                                    const match = sessionId.match(/-batch-(\d+)-/);
                                    if (match) {
                                        const round = parseInt(match[1]);
                                        if (!roundMap.has(round)) roundMap.set(round, file.name);
                                    }
                                });
                                const rounds = Array.from(roundMap.entries()).sort((a, b) => a[0] - b[0]);
                                return rounds.length > 0 ? (
                                    <div className="px-2 pt-1.5 pb-0.5 flex flex-col gap-0.5">
                                        {rounds.map(([round, fileName]) => (
                                            <div key={round} className="flex items-center gap-1.5 group/round">
                                                <span className="text-rose-400 font-black text-[9px] shrink-0">{round}차</span>
                                                <span className="text-zinc-500 text-[9px] truncate flex-1">{fileName}</span>
                                                <button onClick={() => handleDeleteBatchRound(round)} className="shrink-0 opacity-0 group-hover/round:opacity-100 text-zinc-600 hover:text-red-400 transition-all text-[9px] leading-none px-0.5" title={`${round}차 삭제`}>✕</button>
                                            </div>
                                        ))}
                                    </div>
                                ) : null;
                            })()}
                            <input ref={batchFileInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) { handleBatchUpload(f).catch(err => alert(err?.message || '배치 업로드 오류')); e.target.value = ''; } }} />
                            <button onClick={() => batchFileInputRef.current?.click()} className="w-full flex items-center justify-center gap-2 py-1.5 text-[10px] font-black text-zinc-500 hover:text-rose-400 transition-colors">
                                <PlusCircleIcon className="w-3.5 h-3.5" />
                                <span>{(() => { let max = 0; (Object.values(companySessions) as SessionData[][]).forEach(ss => ss.forEach(s => { if (s.round > max) max = s.round; })); return `${max + 1}차 주문서 일괄 업로드`; })()}</span>
                            </button>
                        </div>
                    )}
                </div>

                {/* 3) 가구매 명단 설정 */}
                <div className="glass-light p-4 rounded-2xl mb-3">
                    <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                            <div className="bg-violet-500/10 p-1.5 rounded-lg shrink-0"><BoltIcon className="w-3.5 h-3.5 text-violet-400" /></div>
                            <h3 className="text-zinc-200 font-black text-[12px] tracking-widest flex items-center gap-1.5 whitespace-nowrap">
                                가구매 명단 설정
                                {globalFakeOrderInput?.trim() && (
                                    <span className="text-[9px] bg-violet-900/40 text-violet-400 border border-violet-500/30 px-1.5 py-0.5 rounded-full font-black">전역</span>
                                )}
                            </h3>
                        </div>
                        <div className="flex gap-1 shrink-0">
                            <input ref={fakeMasterFileInputRef} type="file" className="hidden" accept=".xlsx,.xls" onChange={(e) => { const f = e.target.files?.[0]; if (f) { handleFakeMasterUpload(f); e.target.value = ''; } }} />
                            <button onClick={() => fakeMasterFileInputRef.current?.click()} className={`p-1 transition-colors relative ${fakeMasterOrderFile ? 'text-violet-400' : 'text-zinc-600 hover:text-white'}`} title={fakeMasterOrderFile ? `가구매용 주문서: ${fakeMasterOrderFile.name}` : '가구매용 주문서 업로드'}>
                                <DocumentArrowUpIcon className="w-3.5 h-3.5" />
                                {fakeMasterOrderFile && <span className="absolute top-0 right-0 w-1.5 h-1.5 bg-violet-400 rounded-full" />}
                            </button>
                            <button onClick={() => setShowFakeCourierSettings(!showFakeCourierSettings)} className={`p-1 transition-colors ${showFakeCourierSettings ? 'text-cyan-500' : 'text-zinc-600 hover:text-white'}`} title="가구매 택배 설정">
                                <Cog6ToothIcon className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => setShowTemplateManager(!showTemplateManager)} className={`p-1 transition-colors ${showTemplateManager ? 'text-pink-500' : 'text-zinc-600 hover:text-white'}`} title="택배 양식 관리">
                                <BoltIcon className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => setShowFakeDetail(!showFakeDetail)} className={`p-1 transition-colors ${showFakeDetail ? 'text-rose-500' : 'text-zinc-600 hover:text-white'}`} title="상세 누락 내역">
                                <DocumentCheckIcon className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    </div>
                    {fakeOrderAnalysis.inputLineCount > 0 && (
                        <div className="flex gap-1 flex-wrap mb-3 whitespace-nowrap">
                            <span className="bg-zinc-800 text-zinc-400 text-[11px] px-2 py-0.5 rounded-full animate-pop-in border border-zinc-700 font-black">
                                총 {fakeOrderAnalysis.inputLineCount}명
                            </span>
                            {(fakeOrderAnalysis.matched.length + fakeOrderAnalysis.specialMatchedCount) > 0 && (
                                <span className="bg-emerald-500 text-white text-[11px] px-2 py-0.5 rounded-full animate-pop-in font-black">
                                    매칭 {fakeOrderAnalysis.matched.length + fakeOrderAnalysis.specialMatchedCount}
                                </span>
                            )}
                            {(fakeOrderAnalysis.unmatchedLines.length + fakeOrderAnalysis.realShipMissing.length) > 0 && (
                                <span className="bg-rose-500 text-white text-[11px] px-2 py-0.5 rounded-full animate-pop-in font-black">
                                    미매칭 {fakeOrderAnalysis.unmatchedLines.length + fakeOrderAnalysis.realShipMissing.length}
                                </span>
                            )}
                            {fakeOrderAnalysis.duplicates.length > 0 && (
                                <span className="bg-pink-500 text-black text-[11px] px-2 py-0.5 rounded-full animate-pop-in font-black" title="같은 주문번호를 서로 다른 이름이 적음 — 누가 맞는지 몰라 매칭하지 않음">
                                    중복번호 {fakeOrderAnalysis.duplicates.length}
                                </span>
                            )}
                        </div>
                    )}

                    {fakeOrderAnalysis.duplicates.length > 0 && (
                        <div className="mb-3 bg-pink-950/30 border border-pink-500/30 rounded-xl px-3 py-2">
                            <p className="text-[10px] text-pink-400 font-black mb-1">중복번호: 같은 주문번호를 다른 이름이 적었어요. 누가 맞는지 몰라 매칭 안 함 — 명단을 고쳐주세요.</p>
                            {fakeOrderAnalysis.duplicates.map(dup => (
                                <div key={dup.number} className="flex items-center gap-2 flex-wrap">
                                    <span className="text-[11px] font-black text-pink-300">{dup.names.join(', ')}</span>
                                    <span className="text-[10px] font-mono text-pink-500/80">{dup.number}</span>
                                </div>
                            ))}
                        </div>
                    )}

                    {showFakeDetail && fakeOrderAnalysis.inputLineCount > 0 && (
                        <div className="mb-3 bg-zinc-950/80 p-3 rounded-xl border border-zinc-800 animate-fade-in max-h-[250px] overflow-auto custom-scrollbar">
                            <div className="space-y-3">
                                {fakeOrderAnalysis.duplicates.length > 0 && (
                                    <div>
                                        <h4 className="text-pink-500 font-black text-sm mb-2 tracking-widest flex items-center gap-1.5">
                                            <span className="w-2 h-2 bg-pink-500 rounded-full animate-pulse" />
                                            중복 번호 ({fakeOrderAnalysis.duplicates.length}건)
                                        </h4>
                                        <div className="space-y-1">
                                            {fakeOrderAnalysis.duplicates.map(dup => (
                                                <div key={dup.number} className="flex items-center gap-2 bg-amber-950/30 border border-pink-500/20 px-2.5 py-1.5 rounded-lg flex-wrap">
                                                    <span className="text-[11px] font-black text-pink-400">{dup.names.join(', ')}</span>
                                                    <span className="text-[10px] font-mono text-pink-500/70">{dup.number}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {fakeOrderAnalysis.missing.length > 0 && (
                                    <div>
                                        <h4 className="text-rose-500 font-black text-sm mb-2 tracking-widest flex items-center gap-1.5">
                                            <span className="w-2 h-2 bg-rose-500 rounded-full animate-pulse" />
                                            미발견 ({fakeOrderAnalysis.missing.length}건)
                                        </h4>
                                        <div className="space-y-1">
                                            {fakeOrderAnalysis.missing.map(num => {
                                                const name = fakeOrderAnalysis.nameMap[num];
                                                return (
                                                    <div key={num} className="flex items-center gap-2 bg-rose-950/30 border border-rose-500/20 px-2.5 py-1.5 rounded-lg">
                                                        {name && <span className="text-[11px] font-black text-white">{name}</span>}
                                                        <span className="text-[10px] font-mono text-rose-400">{num}</span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                                {fakeOrderAnalysis.realShipMissing.length > 0 && (
                                    <div>
                                        <h4 className="text-rose-500 font-black text-sm mb-2 tracking-widest flex items-center gap-1.5">
                                            <span className="w-2 h-2 bg-rose-500 rounded-full animate-pulse" />
                                            실배 — 오늘 주문서에 없음 ({fakeOrderAnalysis.realShipMissing.length}건)
                                        </h4>
                                        <div className="space-y-1">
                                            {fakeOrderAnalysis.realShipMissing.map(num => (
                                                <div key={num} className="flex items-center gap-2 bg-rose-950/30 border border-rose-500/20 px-2.5 py-1.5 rounded-lg">
                                                    <span className="text-[10px] font-mono text-rose-400">{num}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {fakeOrderAnalysis.specialMatchedCount > 0 && (
                                    <div>
                                        <h4 className="text-emerald-400 font-black text-sm mb-2 tracking-widest flex items-center gap-1.5">
                                            <span className="w-2 h-2 bg-emerald-400 rounded-full" />
                                            실배 등 매칭 ({fakeOrderAnalysis.specialMatchedCount}건)
                                        </h4>
                                        <div className="space-y-1">
                                            {fakeOrderAnalysis.specialMatchLines.map((ld, idx) => (
                                                <div key={idx} className="flex items-center gap-2 bg-emerald-950/30 border border-emerald-500/20 px-2.5 py-1.5 rounded-lg">
                                                    <span className="text-[11px] font-black text-emerald-300">{ld.line}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                <div>
                                    <h4 className="text-emerald-500 font-black text-sm mb-2 tracking-widest flex items-center gap-1.5">
                                        <span className="w-2 h-2 bg-emerald-500 rounded-full" />
                                        매칭 ({fakeOrderAnalysis.matched.length}건)
                                    </h4>
                                    <div className="space-y-1">
                                        {fakeOrderAnalysis.matched.map(num => {
                                            const detail = fakeOrderAnalysis.foundDetails[num];
                                            const name = detail?.recipientName || fakeOrderAnalysis.nameMap[num] || '';
                                            const company = detail?.companyName || '';
                                            return (
                                                <div key={num} className="flex items-center justify-between bg-zinc-900/50 px-2.5 py-1.5 rounded-lg border border-zinc-800/50">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="text-[11px] font-black text-white">{name}</span>
                                                        <span className="text-[9px] font-mono text-zinc-500">{num}</span>
                                                    </div>
                                                    {company && <span className="text-[9px] bg-zinc-800 text-emerald-500 px-1.5 py-0.5 rounded-full font-black border border-emerald-500/20">{company}</span>}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {showTemplateManager && (
                        <CourierTemplateManager
                            templates={courierTemplates}
                            onSave={saveCourierTemplates}
                        />
                    )}

                    {showFakeCourierSettings && (
                        <div className="mb-3 bg-zinc-900/50 p-3 rounded-xl border border-cyan-500/20 animate-fade-in">
                            <h4 className="text-cyan-500 font-black text-[9px] uppercase tracking-widest mb-2">가구매 택배 설정</h4>
                            <div className="grid grid-cols-2 gap-2">
                                <div>
                                    <label className="text-[8px] text-zinc-500 font-black uppercase tracking-widest mb-0.5 block">택배사명</label>
                                    <input type="text" value={fakeCourierSettings.name} onChange={(e) => {
                                        saveFakeCourierSettings({ ...fakeCourierSettings, name: e.target.value });
                                    }} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-cyan-500/50" />
                                </div>
                                <div>
                                    <label className="text-[8px] text-zinc-500 font-black uppercase tracking-widest mb-0.5 block">건당 단가</label>
                                    <input type="number" value={fakeCourierSettings.unitPrice} onChange={(e) => {
                                        const v = Number(e.target.value) || 0;
                                        saveFakeCourierSettings({ ...fakeCourierSettings, unitPrice: v });
                                    }} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-cyan-500/50" />
                                </div>
                                <div>
                                    <label className="text-[8px] text-zinc-500 font-black uppercase tracking-widest mb-0.5 block">은행명</label>
                                    <input type="text" value={fakeCourierSettings.bankName} onChange={(e) => {
                                        saveFakeCourierSettings({ ...fakeCourierSettings, bankName: e.target.value });
                                    }} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-cyan-500/50" />
                                </div>
                                <div>
                                    <label className="text-[8px] text-zinc-500 font-black uppercase tracking-widest mb-0.5 block">계좌번호</label>
                                    <input type="text" value={fakeCourierSettings.accountNumber} onChange={(e) => {
                                        saveFakeCourierSettings({ ...fakeCourierSettings, accountNumber: e.target.value });
                                    }} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-cyan-500/50" />
                                </div>
                            </div>
                        </div>
                    )}

                    {courierTemplates.length > 0 && (
                        <div className={`mb-3 p-3 rounded-xl border animate-fade-in ${fakeCourierSettings.activeTemplateId ? 'bg-cyan-950/30 border-cyan-500/40' : 'bg-zinc-900/50 border-zinc-800'}`}>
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

                    <div className="flex flex-col gap-3">
                        <div className="flex flex-col gap-1">
                            <span className="text-[9px] text-violet-400 font-black uppercase tracking-widest">가구매 명단</span>
                            <textarea
                                value={effectiveFakeInput}
                                onChange={(e: any) => { if (!globalFakeOrderInput?.trim()) setFakeOrderInput(e.target.value); }}
                                readOnly={!!globalFakeOrderInput?.trim()}
                                placeholder="예: 홍길동 20231010-00001"
                                className={`w-full min-h-[80px] bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-[10px] font-mono text-zinc-300 focus:outline-none focus:border-rose-500/50 resize-none custom-scrollbar ${globalFakeOrderInput?.trim() ? 'opacity-70 cursor-default' : ''}`}
                            />
                            {fakeOrderAnalysis.unmatchedLines.length > 0 && (
                                <div className="mt-1.5 bg-rose-950/30 border border-rose-500/20 rounded-xl px-3 py-2 space-y-0.5">
                                    <p className="text-[9px] text-rose-400 font-black uppercase tracking-widest mb-1">미매칭 명단</p>
                                    {fakeOrderAnalysis.unmatchedLines.map((ld, idx) => (
                                        <div key={idx} className="flex items-center gap-2">
                                            <span className="text-[10px] font-mono text-rose-300">{ld.line}</span>
                                            {ld.nums.length === 0 && <span className="text-[8px] text-rose-500/70 font-black">주문번호 없음</span>}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                        <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[9px] text-amber-400 font-black uppercase tracking-widest">미발송 명단</span>
                                {unsentOrderAnalysis.inputLineCount > 0 && (
                                    <>
                                        {unsentOrderAnalysis.matched.length > 0 && (
                                            <span className="bg-emerald-500 text-white text-[8px] px-1.5 py-0.5 rounded-full font-black animate-pop-in">
                                                매칭 {unsentOrderAnalysis.matched.length}
                                            </span>
                                        )}
                                        {unsentOrderAnalysis.missing.length > 0 && (
                                            <span className="bg-rose-500 text-white text-[8px] px-1.5 py-0.5 rounded-full font-black animate-pop-in">
                                                미발견 {unsentOrderAnalysis.missing.length}
                                            </span>
                                        )}
                                    </>
                                )}
                            </div>
                            <textarea
                                value={effectiveUnsentInput}
                                onChange={(e: any) => { if (!globalUnsentOrderInput?.trim()) setUnsentOrderInput(e.target.value); }}
                                readOnly={!!globalUnsentOrderInput?.trim()}
                                placeholder="예: 홍길동 20231010-00001"
                                className={`w-full min-h-[80px] bg-zinc-950 border border-amber-900/30 rounded-xl px-3 py-2 text-[10px] font-mono text-zinc-300 focus:outline-none focus:border-amber-500/50 resize-none custom-scrollbar ${globalUnsentOrderInput?.trim() ? 'opacity-70 cursor-default' : ''}`}
                            />
                        </div>
                        <div className="space-y-2">
                            {courierTemplates.length === 0 && (
                                <div className="text-center py-2 text-zinc-600 text-[9px] font-black border border-dashed border-zinc-800 rounded-xl cursor-pointer hover:border-pink-500/30 hover:text-pink-500 transition-colors" onClick={() => setShowTemplateManager(true)}>
                                    택배 양식을 먼저 추가해주세요
                                </div>
                            )}
                            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleCourierTemplateDragEnd}>
                                <SortableContext items={courierTemplates.map((t: CourierTemplate) => t.id)} strategy={verticalListSortingStrategy}>
                                    <div className="space-y-2">
                                    {courierTemplates.map((tmpl: CourierTemplate) => {
                                        const file = courierFiles[tmpl.id];
                                        const result = courierResults[tmpl.id];
                                        const matched = courierMatchedRows[tmpl.id];
                                        const fullName = tmpl.label ? `${tmpl.name} (${tmpl.label})` : tmpl.name;
                                        const isOffice = fullName.includes('사무실');
                                        const isAgent = fullName.includes('대행');
                                        const cs = isOffice
                                            ? { border: 'border-pink-500/30', bg: 'bg-amber-950/30', text: 'text-pink-400', hoverBg: 'hover:bg-amber-900/40', hoverBorder: 'hover:border-pink-500/50', activeBg: 'bg-amber-950/30 border-pink-500/30 text-pink-400', inactiveBorder: 'hover:border-pink-500/40 hover:text-pink-400' }
                                            : isAgent
                                            ? { border: 'border-cyan-500/30', bg: 'bg-cyan-950/30', text: 'text-cyan-400', hoverBg: 'hover:bg-cyan-900/40', hoverBorder: 'hover:border-cyan-500/50', activeBg: 'bg-cyan-950/30 border-cyan-500/30 text-cyan-400', inactiveBorder: 'hover:border-cyan-500/40 hover:text-cyan-400' }
                                            : { border: 'border-indigo-500/30', bg: 'bg-indigo-950/30', text: 'text-indigo-400', hoverBg: 'hover:bg-indigo-900/40', hoverBorder: 'hover:border-indigo-500/50', activeBg: 'bg-indigo-950/30 border-indigo-500/30 text-indigo-400', inactiveBorder: 'hover:border-indigo-500/40 hover:text-indigo-400' };
                                        return (
                                            <SortableCourierItem key={tmpl.id} id={tmpl.id}>
                                                <div className={`space-y-1.5 p-2 rounded-xl border ${cs.border} bg-zinc-950/40`}>
                                                    <button
                                                        onClick={() => handleCourierDownload(tmpl)}
                                                        disabled={!(fakeMasterOrderFile || masterOrderFile) || fakeOrderAnalysis.inputNumbers.size === 0}
                                                        className={`w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-[9px] font-black border transition-all shadow-md disabled:opacity-30 disabled:cursor-not-allowed ${cs.bg} ${cs.border} ${cs.text} ${cs.hoverBg} ${cs.hoverBorder}`}
                                                    >
                                                        <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                                                        <span className="flex items-center gap-1">{isOffice ? <HomeIcon className="w-3 h-3" /> : isAgent ? <TruckIcon className="w-3 h-3" /> : null}{fullName} ({fakeOrderAnalysis.inputNumbers.size}건)</span>
                                                    </button>
                                                    <div className="flex items-center gap-1.5">
                                                        <label className={`flex-1 min-w-0 flex items-center justify-center gap-1.5 cursor-pointer px-3 py-2 rounded-xl text-[9px] font-black border transition-all shadow-md overflow-hidden ${file ? cs.activeBg : `bg-zinc-900/50 border-zinc-700 text-zinc-500 ${cs.inactiveBorder}`}`}>
                                                            <ArrowUpTrayIcon className="w-3.5 h-3.5 shrink-0" />
                                                            <span className="truncate">{file ? file.name : (<span className="flex items-center gap-1">{isOffice ? <HomeIcon className="w-3 h-3" /> : isAgent ? <TruckIcon className="w-3 h-3" /> : null}{fullName} 운송장 업로드</span>)}</span>
                                                            <input type="file" className="sr-only" accept=".xlsx,.xls" onChange={(e: any) => { const f = e.target.files?.[0]; if (f) handleCourierFileUpload(tmpl, f); e.target.value = ''; }} />
                                                        </label>
                                                        {file && (
                                                            <button onClick={() => {
                                                                setCourierFiles(prev => { const n = { ...prev }; delete n[tmpl.id]; return n; });
                                                                setCourierResults(prev => { const n = { ...prev }; delete n[tmpl.id]; return n; });
                                                                setCourierMatchedRows(prev => { const n = { ...prev }; delete n[tmpl.id]; return n; });
                                                            }} className="p-1.5 bg-zinc-900 rounded-xl text-zinc-700 hover:text-rose-500 border border-zinc-800 transition-colors">
                                                                <ArrowPathIcon className="w-3 h-3" />
                                                            </button>
                                                        )}
                                                    </div>
                                                    {result && (
                                                        <div className="bg-zinc-950/80 p-2 rounded-xl border border-zinc-800 animate-fade-in space-y-1.5">
                                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                                <span className="bg-emerald-500 text-white text-[8px] px-1.5 py-0.5 rounded-full font-black">매칭 {result.matched}건</span>
                                                                <span className="text-zinc-500 text-[8px] font-black">/ 가구매 {result.total}건</span>
                                                                {result.notFound.length > 0 && (
                                                                    <span className="bg-rose-500 text-white text-[8px] px-1.5 py-0.5 rounded-full font-black">미매칭 {result.notFound.length}건</span>
                                                                )}
                                                            </div>
                                                            {result.notFound.length > 0 && (
                                                                <div className="flex flex-wrap gap-1">
                                                                    {result.notFound.map((num: string) => (
                                                                        <span key={num} className="bg-rose-950/40 text-rose-400 border border-rose-500/20 px-1 py-0.5 rounded text-[8px] font-mono">{num}</span>
                                                                    ))}
                                                                </div>
                                                            )}
                                                            {matched && (
                                                                <button onClick={() => handleCourierResultDownload(tmpl.id)} className="w-full flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-[9px] font-black transition-colors shadow-lg">
                                                                    <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                                                                    운송장완료 다운로드 ({result.matched}건)
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            </SortableCourierItem>
                                        );
                                    })}
                                    </div>
                                </SortableContext>
                            </DndContext>
                        </div>
                    </div>
                </div>

                {/* 4) 비용 관리 */}
                <div className="glass-light p-4 rounded-2xl mb-3">
                    <div className="flex items-center gap-3 mb-4">
                        <div className="bg-orange-500/10 p-2 rounded-lg"><ChartBarIcon className="w-4 h-4 text-orange-500" /></div>
                        <h3 className="text-zinc-200 font-black text-[12px] uppercase tracking-widest flex items-center gap-2">
                            비용 관리
                            {allExpenses.length > 0 && (
                                <span className="bg-orange-500 text-white text-[9px] px-2 py-0.5 rounded-full animate-pop-in">
                                    {allExpenses.length}건 · {allExpenses.reduce((s, e) => s + e.amount, 0).toLocaleString()}원
                                </span>
                            )}
                        </h3>
                    </div>
                    <div className="flex items-center gap-2 mb-2">
                        <select
                            value={newExpense.category}
                            onChange={(e) => setNewExpense(prev => ({ ...prev, category: e.target.value }))}
                            className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-orange-500/50"
                        >
                            {EXPENSE_CATEGORIES.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                        </select>
                        <input
                            type="text"
                            value={newExpense.amount}
                            onChange={(e) => {
                                const v = e.target.value.replace(/[^0-9]/g, '');
                                setNewExpense(prev => ({ ...prev, amount: v }));
                            }}
                            placeholder="금액"
                            className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-orange-500/50 text-right"
                        />
                    </div>
                    <div className="flex items-center gap-2 mb-2">
                        <input
                            type="text"
                            value={newExpense.bankName}
                            onChange={(e) => setNewExpense(prev => ({ ...prev, bankName: e.target.value }))}
                            placeholder="은행명 (선택)"
                            className="w-28 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-orange-500/50 shrink-0"
                        />
                        <input
                            type="text"
                            value={newExpense.accountNumber}
                            onChange={(e) => setNewExpense(prev => ({ ...prev, accountNumber: e.target.value }))}
                            placeholder="계좌번호 (입력 시 입금목록 자동추가)"
                            className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-orange-500/50"
                        />
                    </div>
                    <div className="flex items-center gap-2 mb-3">
                        <input
                            type="text"
                            value={newExpense.description}
                            onChange={(e) => setNewExpense(prev => ({ ...prev, description: e.target.value }))}
                            placeholder="지출내역"
                            className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] text-zinc-300 focus:outline-none focus:border-orange-500/50"
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') handleAddExpense();
                            }}
                        />
                        <button
                            onClick={handleAddExpense}
                            className="bg-orange-600 hover:bg-orange-500 text-white font-black py-2.5 px-4 rounded-xl transition-all shadow-md text-[10px] flex items-center gap-1.5"
                        >
                            <PlusCircleIcon className="w-3.5 h-3.5" />추가
                        </button>
                    </div>
                    {allExpenses.length > 0 && (
                        <div className="space-y-1.5">
                            {allExpenses.map((exp) => (
                                <div key={exp.id} className={`flex items-center justify-between px-3 py-2 rounded-xl border ${exp.isAuto ? 'bg-teal-950/20 border-teal-500/20' : 'bg-zinc-950/50 border-zinc-800/50'}`}>
                                    <div className="flex items-center gap-2 flex-1 min-w-0">
                                        <span className={`text-[9px] font-black px-2 py-0.5 rounded-full shrink-0 ${exp.isAuto ? 'bg-teal-500/20 text-teal-400 border border-teal-500/30' : 'bg-orange-500/20 text-orange-400 border border-orange-500/30'}`}>
                                            {exp.category}
                                        </span>
                                        {exp.company && (
                                            <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full bg-pink-500/15 text-pink-400 border border-pink-500/25 shrink-0">
                                                {exp.company} · {exp.productName || exp.productKey}
                                            </span>
                                        )}
                                        <span className="text-[10px] text-zinc-400 truncate">{exp.description}</span>
                                        {exp.isAuto && <span className="text-[9px] text-teal-600 font-bold shrink-0">자동</span>}
                                        {exp.depositTransferId && <span className="text-[9px] text-indigo-400 font-bold shrink-0">입금목록✓</span>}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className="text-[10px] font-mono font-bold text-zinc-300">{exp.amount.toLocaleString()}원</span>
                                        {!exp.isAuto && (
                                            <button onClick={() => {
                                                setExpenses(prev => prev.filter(e => e.id !== exp.id));
                                                if (exp.depositTransferId) { transferRemoveReasonRef.current = '직접 지움'; setManualTransfers(prev => prev.filter(t => t.id !== exp.depositTransferId)); }
                                            }} className="text-zinc-700 hover:text-rose-500 transition-colors">
                                                <TrashIcon className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                            <div className="flex justify-end pt-2 pr-2">
                                <span className="text-[10px] font-black text-orange-400">
                                    총 비용: {allExpenses.reduce((s, e) => s + e.amount, 0).toLocaleString()}원
                                </span>
                            </div>
                        </div>
                    )}
                </div>

                {/* 5) 품목별관리 */}
                <div className="glass-light p-4 rounded-2xl mb-3">
                    <div className="flex items-center gap-3 mb-4 flex-wrap">
                        <div className="bg-violet-500/10 p-2 rounded-lg"><ArrowPathIcon className="w-4 h-4 text-violet-400" /></div>
                        <h3 className="text-zinc-200 font-black text-[12px] uppercase tracking-widest flex items-center gap-2">
                            품목별관리
                            {returns.length > 0 && (
                                <span className="bg-violet-500 text-white text-[9px] px-2 py-0.5 rounded-full animate-pop-in">
                                    {returns.length}건 · {returns.reduce((s, r) => s + r.totalMargin, 0).toLocaleString()}원
                                </span>
                            )}
                        </h3>
                        <select
                            value={itemType}
                            onChange={(e) => setItemType(e.target.value as '반품' | '광고비' | '슬롯')}
                            className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-1.5 text-[11px] font-bold text-violet-300 focus:outline-none focus:border-violet-500/50"
                        >
                            <option value="반품">반품</option>
                            <option value="광고비">광고비</option>
                            <option value="슬롯">슬롯</option>
                        </select>
                    </div>
                    <div className="flex items-center gap-2 mb-3">
                        <input
                            type="date"
                            value={returnOrderDate}
                            onChange={(e) => setReturnOrderDate(e.target.value)}
                            className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-violet-500/50 shrink-0"
                        />
                    </div>
                    {itemType === '반품' ? (
                        <>
                            <div className="flex flex-wrap gap-2 mb-3">
                                <select
                                    value={returnCompany}
                                    onChange={(e) => { setReturnCompany(e.target.value); setReturnRegisteredName(''); setReturnProductKey(''); }}
                                    className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-violet-500/50"
                                >
                                    <option value="">업체 선택</option>
                                    {Object.keys(pricingConfig).sort().map(name => <option key={name} value={name}>{name}</option>)}
                                </select>
                                <select
                                    value={returnRegisteredName}
                                    onChange={(e) => { setReturnRegisteredName(e.target.value); setReturnProductKey(''); }}
                                    disabled={!returnCompany}
                                    className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-violet-500/50 disabled:opacity-40"
                                >
                                    <option value="">등록상품명 선택</option>
                                    {returnRegisteredNames.map((name: string) => <option key={name} value={name}>{name}</option>)}
                                </select>
                                <select
                                    value={returnProductKey}
                                    onChange={(e) => setReturnProductKey(e.target.value)}
                                    disabled={!returnRegisteredName}
                                    className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-violet-500/50 disabled:opacity-40"
                                >
                                    <option value="">품목 선택</option>
                                    {returnProducts.map(p => <option key={p.key} value={p.key}>{p.name} ({p.margin.toLocaleString()}원)</option>)}
                                </select>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mb-3">
                                <input
                                    type="text"
                                    value={returnCount}
                                    onChange={(e) => setReturnCount(e.target.value.replace(/[^0-9]/g, ''))}
                                    placeholder="수량"
                                    className="w-16 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-violet-500/50 text-right shrink-0"
                                />
                                <input
                                    type="text"
                                    value={returnMemo}
                                    onChange={(e) => setReturnMemo(e.target.value)}
                                    placeholder="반품 사유 (선택)"
                                    className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] text-zinc-300 focus:outline-none focus:border-violet-500/50"
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleAddReturnItem();
                                    }}
                                />
                                <button
                                    onClick={handleAddReturnItem}
                                    disabled={!returnCompany || !returnProductKey || !returnCount || parseInt(returnCount) <= 0}
                                    className="bg-violet-600 hover:bg-violet-500 text-white font-black py-2.5 px-4 rounded-xl transition-all shadow-md text-[10px] flex items-center gap-1.5 disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                    <PlusCircleIcon className="w-3.5 h-3.5" />추가
                                </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mb-3">
                                <input
                                    type="text"
                                    value={returnBankName}
                                    onChange={(e) => setReturnBankName(e.target.value)}
                                    placeholder="은행명 (선택)"
                                    className="w-28 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-violet-500/50 shrink-0"
                                />
                                <input
                                    type="text"
                                    value={returnAccountNumber}
                                    onChange={(e) => setReturnAccountNumber(e.target.value)}
                                    placeholder="계좌번호 (입력 시 입금목록 자동추가)"
                                    className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-violet-500/50"
                                />
                            </div>
                            {returnProductKey && parseInt(returnCount) > 0 && (
                                <div className="mb-3 text-right">
                                    <span className="text-[10px] font-black text-violet-400">
                                        반품 마진: -{(selectedReturnMargin * (parseInt(returnCount) || 0)).toLocaleString()}원
                                    </span>
                                </div>
                            )}
                        </>
                    ) : (
                        <>
                            <div className="flex flex-wrap gap-2 mb-3">
                                <select
                                    value={returnCompany}
                                    onChange={(e) => { setReturnCompany(e.target.value); setReturnRegisteredName(''); setReturnProductKey(''); }}
                                    className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-violet-500/50"
                                >
                                    <option value="">업체 선택</option>
                                    {Object.keys(pricingConfig).sort().map(name => <option key={name} value={name}>{name}</option>)}
                                </select>
                                <select
                                    value={returnRegisteredName}
                                    onChange={(e) => { setReturnRegisteredName(e.target.value); setReturnProductKey(''); }}
                                    disabled={!returnCompany}
                                    className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-violet-500/50 disabled:opacity-40"
                                >
                                    <option value="">등록상품명 선택</option>
                                    {returnRegisteredNames.map((name: string) => <option key={name} value={name}>{name}</option>)}
                                </select>
                                <select
                                    value={returnProductKey}
                                    onChange={(e) => setReturnProductKey(e.target.value)}
                                    disabled={!returnRegisteredName}
                                    className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-violet-500/50 disabled:opacity-40"
                                >
                                    <option value="">품목 선택</option>
                                    {returnProducts.map(p => <option key={p.key} value={p.key}>{p.name}</option>)}
                                </select>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mb-3">
                                <input
                                    type="text"
                                    value={returnDirectAmount}
                                    onChange={(e) => setReturnDirectAmount(e.target.value.replace(/[^0-9]/g, ''))}
                                    placeholder="금액"
                                    className="w-28 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-violet-500/50 text-right shrink-0"
                                />
                                <input
                                    type="text"
                                    value={returnMemo}
                                    onChange={(e) => setReturnMemo(e.target.value)}
                                    placeholder="메모 (선택)"
                                    className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] text-zinc-300 focus:outline-none focus:border-violet-500/50"
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleAddDirectItem();
                                    }}
                                />
                                <button
                                    onClick={handleAddDirectItem}
                                    disabled={!returnCompany || !returnProductKey || !returnDirectAmount || parseInt(returnDirectAmount) <= 0}
                                    className="bg-violet-600 hover:bg-violet-500 text-white font-black py-2.5 px-4 rounded-xl transition-all shadow-md text-[10px] flex items-center gap-1.5 disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                    <PlusCircleIcon className="w-3.5 h-3.5" />추가
                                </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mb-3">
                                <input
                                    type="text"
                                    value={returnBankName}
                                    onChange={(e) => setReturnBankName(e.target.value)}
                                    placeholder="은행명 (선택)"
                                    className="w-28 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-bold text-zinc-300 focus:outline-none focus:border-violet-500/50 shrink-0"
                                />
                                <input
                                    type="text"
                                    value={returnAccountNumber}
                                    onChange={(e) => setReturnAccountNumber(e.target.value)}
                                    placeholder="계좌번호 (입력 시 입금목록 자동추가)"
                                    className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-violet-500/50"
                                />
                            </div>
                            {returnProductKey && returnDirectAmount && parseInt(returnDirectAmount) > 0 && (
                                <div className="mb-3 text-right">
                                    <span className="text-[10px] font-black text-violet-400">
                                        {itemType} 금액: -{parseInt(returnDirectAmount).toLocaleString()}원
                                    </span>
                                </div>
                            )}
                        </>
                    )}
                    {filteredReturns.length > 0 && (
                        <div className="space-y-1.5">
                            {filteredReturns.map((ret) => {
                                const originalIndex = returns.indexOf(ret);
                                return (
                                    <div key={originalIndex} className="flex items-center justify-between px-3 py-2 rounded-xl border bg-zinc-950/50 border-zinc-800/50">
                                        <div className="flex items-center gap-2">
                                            {ret.orderDate && <span className="text-[9px] font-mono text-zinc-500">{ret.orderDate}</span>}
                                            <span className="text-[9px] font-black px-2 py-0.5 rounded-full bg-violet-500/20 text-violet-400 border border-violet-500/30">
                                                {ret.company}
                                            </span>
                                            <span className="text-[10px] text-zinc-400">{ret.productName}</span>
                                            {(ret.type || '반품') === '반품' && <span className="text-[10px] text-zinc-500">{ret.count}개</span>}
                                            {ret.memo && <span className="text-[10px] text-zinc-600">{ret.memo}</span>}
                                            {ret.depositTransferId && <span className="text-[9px] text-indigo-400 font-bold shrink-0">입금목록✓</span>}
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <span className="text-[10px] font-mono font-bold text-violet-400">{ret.totalMargin.toLocaleString()}원</span>
                                            <button onClick={() => {
                                                setReturns(prev => prev.filter((_, idx) => idx !== originalIndex));
                                                if (ret.depositTransferId) { transferRemoveReasonRef.current = '직접 지움'; setManualTransfers(prev => prev.filter(t => t.id !== ret.depositTransferId)); }
                                            }} className="text-zinc-700 hover:text-violet-400 transition-colors">
                                                <TrashIcon className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                            <div className="flex justify-end pt-2 pr-2">
                                <span className="text-[10px] font-black text-violet-400">
                                    총 {itemType}: {filteredReturns.reduce((s, r) => s + r.totalMargin, 0).toLocaleString()}원
                                </span>
                            </div>
                        </div>
                    )}
                </div>
                </>,
                document.getElementById(portalId || 'manual-order-portal')!
            )}

            <div className="sticky top-0 z-30 rounded-2xl px-4 py-2.5 shadow-2xl backdrop-blur-2xl bg-zinc-950/70 border border-zinc-800/40">
                <div className="flex flex-wrap items-center gap-2">
                    <button onClick={handleDownloadDepositList} className="group flex items-center gap-2 bg-zinc-800/60 text-zinc-400 hover:text-white px-4 py-2 rounded-full text-[11px] font-bold tracking-wide transition-all duration-200 border border-zinc-700/30 hover:border-zinc-600 hover:bg-zinc-700/60 active:scale-95">
                        <ArrowDownTrayIcon className="w-3.5 h-3.5" /><span>입금목록</span>
                    </button>
                    <button onClick={handleDownloadWorkLog} className="group flex items-center gap-2 bg-zinc-800/60 text-zinc-400 hover:text-white px-4 py-2 rounded-full text-[11px] font-bold tracking-wide transition-all duration-200 border border-zinc-700/30 hover:border-zinc-600 hover:bg-zinc-700/60 active:scale-95">
                        <ClipboardDocumentCheckIcon className="w-3.5 h-3.5" /><span>업무일지</span>
                    </button>
                    <div className="flex items-center gap-1.5 ml-auto">
                        <span className="text-zinc-600 text-[10px] font-bold tracking-wide">작업날짜</span>
                        <input
                            type="date"
                            value={workDate}
                            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setWorkDate(e.target.value)}
                            className="bg-zinc-900 text-zinc-300 border border-zinc-700 rounded-lg px-2 py-1 text-[11px] font-bold focus:outline-none focus:border-indigo-500 transition-colors"
                        />
                    </div>
                </div>
            </div>

            <div className="flex flex-col lg:flex-row gap-6">
            <section className="flex-1 glass rounded-[1.8rem] p-6 shadow-xl hide-if-empty">
                <div className="flex flex-col gap-4">
                        {missingOrderAnalysis && missingOrderAnalysis.missingGroups.length > 0 && (
                            <div className="bg-red-500/10 border-2 border-red-500/50 rounded-xl px-4 py-3 animate-fade-in">
                                <div className="text-red-400 text-[12px] font-black flex items-center gap-1 mb-2">
                                    <span>⚠</span> 발주서 누락 {missingOrderAnalysis.totalMissingQty}건 (마스터 기준)
                                </div>
                                <div className="space-y-1 max-h-[250px] overflow-auto custom-scrollbar">
                                    {missingOrderAnalysis.missingGroups.map((m, idx) => (
                                        <div key={idx} className="bg-red-500/5 rounded px-2 py-1">
                                            <div className="flex items-center gap-2 text-[10px] font-mono">
                                                <span className="text-red-400 font-black shrink-0 min-w-[80px]">{m.groupName}</span>
                                                <span className="text-white font-black shrink-0">마스터 {m.masterQty}건</span>
                                                <span className="text-zinc-600 shrink-0">→</span>
                                                <span className="text-zinc-400 shrink-0">발주서 {m.processedQty}건</span>
                                                <span className="text-red-400 font-black shrink-0">= {m.diffQty}건 누락</span>
                                                {m.company && <span className="text-zinc-500 text-[9px] shrink-0 ml-auto">[{m.company}]</span>}
                                                {!m.company && <span className="text-red-300/60 text-[9px] shrink-0 ml-auto">{m.reason}</span>}
                                            </div>
                                            {m.names && m.names.length > 0 && (
                                                <div className="flex flex-wrap gap-1 mt-1">
                                                    {m.names.map((n, ni) => <span key={ni} className="text-[8px] text-red-300/70 bg-red-500/10 px-1.5 py-0.5 rounded">{n}</span>)}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                        <div className="flex flex-wrap gap-2 mt-1 min-h-[36px]">
                            {sortCompanies(Object.keys(pricingConfig)).map(name => {
                                const sessions = companySessions[name] || [];
                                const sessionAmounts = sessions.map(s => ({ round: s.round, amount: totalsMap[s.id] || 0 })).filter(s => s.amount !== 0);
                                if (sessionAmounts.length === 0) return null;
                                const companyTotal = sessionAmounts.reduce((sum, s) => sum + s.amount, 0);
                                return (
                                    <div key={name} className="bg-zinc-950/50 px-3 py-1.5 rounded-lg border border-zinc-800 flex items-center gap-2 group/item hover:border-rose-500/30 transition-all shadow-sm">
                                        <span className="text-[10px] font-black text-zinc-500">{name}</span>
                                        {sessionAmounts.length > 1 && sessionAmounts.map(s => (
                                            <span key={s.round} className="text-[9px] font-bold text-zinc-600">{s.round}차 {s.amount.toLocaleString()}</span>
                                        ))}
                                        <span className="text-[11px] font-black text-white">{sessionAmounts.length > 1 ? '합계 ' : ''}{companyTotal.toLocaleString()}원</span>
                                    </div>
                                );
                            })}
                            {manualTransfers.map(t => (
                                <div key={t.id} className={`${t.isAdjustment ? 'bg-rose-950/30 border-rose-500/30' : 'bg-indigo-950/30 border-indigo-500/30'} px-3 py-1.5 rounded-lg border flex items-center gap-2 group/item hover:border-rose-500/30 transition-all shadow-sm`}>
                                    <span className={`text-[10px] font-black ${t.isAdjustment ? 'text-rose-400' : 'text-indigo-400'}`}>{t.label}</span>
                                    <span className="text-[11px] font-black text-white">{t.amount.toLocaleString()}원</span>
                                    <button onClick={() => handleDeleteManualTransfer(t.id)} className="text-zinc-600 hover:text-rose-500 transition-all p-0.5"><TrashIcon className="w-3 h-3" /></button>
                                </div>
                            ))}
                        </div>
                    </div>
            </section>

            </div>

            <div className="flex gap-3 items-start">
            <section className="glass rounded-[1.8rem] overflow-hidden shadow-xl flex-1 min-w-0">
                <div className="p-6 border-b border-zinc-900 bg-zinc-900/40 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <div className="bg-zinc-800 p-2 rounded-xl border border-zinc-700"><BuildingStorefrontIcon className="w-5 h-5 text-rose-500" /></div>
                        <h2 className="text-xl font-black text-white tracking-tight uppercase">Workstation</h2>
                        <button onClick={handleAddDivider} title="구분선 추가" className="flex items-center gap-1 text-[10px] font-black text-zinc-500 hover:text-zinc-300 border border-dashed border-zinc-700 hover:border-zinc-500 rounded-lg px-2 py-1 transition-colors">
                            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m-8-8h16" /></svg>
                            구분선
                        </button>
                    </div>
                    {(() => {
                        const totalOrders: number = Object.values(allOrderRows).reduce<number>((sum, rows) => sum + (rows as any[][]).length, 0);
                        const totalAmount: number = Object.values(totalsMap).reduce<number>((sum, v) => sum + (v as number), 0);
                        return totalOrders > 0 ? (
                            <div className="flex items-center gap-3 text-xs font-black">
                                <span className="bg-rose-500/10 text-rose-400 px-3 py-1.5 rounded-full">{totalOrders}건</span>
                                <span className="bg-zinc-800 text-zinc-400 px-3 py-1.5 rounded-full">{totalAmount.toLocaleString()}원</span>
                            </div>
                        ) : null;
                    })()}
                </div>
                {masterOrderFile && masterProductSummary && (
                    <div className="bg-zinc-950 p-4 rounded-2xl border border-zinc-800 shadow-inner animate-pop-in">
                        {(() => {
                            const add = additionalRoundsSummary;
                            const has2 = !!add && add.rounds.length > 0;
                            const rounds = add?.rounds || [];
                            // 1차 플랫폼 약어
                            const masterPlatform = uploadedPlatforms.length > 0 ? uploadedPlatforms[0].name : '쿠팡';
                            const roundPlatforms = [masterPlatform, ...rounds.map(r => r.platform || '쿠팡')];
                            // 플랫폼 약어 매핑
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
                            const platformColor = (p: string) => {
                                const n = p.replace(/\s/g, '');
                                if (n === '쿠팡') return 'text-rose-400';
                                if (n.startsWith('토스') || n === 'toss') return 'text-blue-400';
                                if (n.startsWith('지마켓') || n === 'gmarket') return 'text-green-400';
                                return 'text-purple-400';
                            };
                            const fmtTotal = (base: number, extras: number[]) =>
                                has2 ? `${platformAbbr(roundPlatforms[0])}${base}건${extras.map((e, i) => `+${platformAbbr(roundPlatforms[i + 1])}${e}건`).join('')}` : `${platformAbbr(roundPlatforms[0])}${base}건`;
                            const renderExtras = (extras: number[]) => extras.map((e, i) => (
                                <span key={i} className={e > 0 ? 'text-cyan-400' : 'text-zinc-700'}>+<span className={e > 0 ? platformColor(roundPlatforms[i + 1]) : 'text-zinc-700'}>{platformAbbr(roundPlatforms[i + 1])}</span>{e}건</span>
                            ));
                            const fmtCountFromExtras = (base: number, extras: number[]) => {
                                const baseColor = base > 0 ? platformColor(roundPlatforms[0]) : 'text-zinc-700';
                                if (!has2) return <span className="font-black ml-1"><span className={baseColor}>{platformAbbr(roundPlatforms[0])}</span>{base}건</span>;
                                return <span className="font-black ml-1"><span className={baseColor}>{platformAbbr(roundPlatforms[0])}</span>{base}건{renderExtras(extras)}</span>;
                            };
                            const realExtrasFor = (name: string) => rounds.map(r => r.realByGroup[name] || 0);
                            const fakeExtrasFor = (name: string) => rounds.map(r => r.fakeByGroup[name] || 0);
                            const masterExtrasFor = (name: string) => rounds.map(r => (r.realByGroup[name] || 0) + (r.fakeByGroup[name] || 0));
                            const realTotalExtras = rounds.map(r => r.realTotal);
                            const fakeTotalExtras = rounds.map(r => r.fakeTotal);
                            const masterTotalExtras = rounds.map(r => r.realTotal + r.fakeTotal);
                            // 2차+에만 존재하는 품목 수집
                            const extraOnlyGroups = new Set<string>();
                            if (has2) {
                                rounds.forEach(r => {
                                    Object.keys(r.realByGroup).forEach(g => {
                                        if (!masterProductSummary.realOrders[g] && !masterProductSummary.fakeOrders[g]) extraOnlyGroups.add(g);
                                    });
                                    Object.keys(r.fakeByGroup).forEach(g => {
                                        if (!masterProductSummary.realOrders[g] && !masterProductSummary.fakeOrders[g]) extraOnlyGroups.add(g);
                                    });
                                });
                            }
                            const extraGroupCompany = (g: string) => add?.groupToCompany?.[g] || masterProductSummary.productToCompany[g] || '기타';
                            return (
                            <div className="flex gap-6 items-start">
                                <div className="flex-1 min-w-0">
                                    <div className="text-xs font-black text-sky-400 uppercase tracking-widest mb-1">마스터 구매수량 ({fmtTotal(masterProductSummary.masterRawTotalQty, masterTotalExtras)})</div>
                                    <div>
                                        {(() => {
                                            const qtyByProduct: Record<string, number> = {};
                                            masterProductSummary.allOrderDetails.forEach((d: any) => {
                                                if (d.groupName) qtyByProduct[d.groupName] = (qtyByProduct[d.groupName] || 0) + d.qty;
                                            });
                                            const grouped: Record<string, [string, number][]> = {};
                                            Object.entries(qtyByProduct).forEach(([name, qty]) => {
                                                const company = masterProductSummary.productToCompany[name] || '기타';
                                                if (!grouped[company]) grouped[company] = [];
                                                grouped[company].push([name, qty]);
                                            });
                                            // 2차+에만 있는 품목 추가
                                            extraOnlyGroups.forEach(g => {
                                                const company = extraGroupCompany(g);
                                                if (!grouped[company]) grouped[company] = [];
                                                grouped[company].push([g, 0]);
                                            });
                                            const masterFmtCount = (base: number, groupName: string) => fmtCountFromExtras(base, masterExtrasFor(groupName));
                                            return Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([company, items]) => (
                                                <div key={company}>
                                                    <div className="text-[11px] text-zinc-500 font-black mt-1">{company}</div>
                                                    {items.sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([name, qty]) => (
                                                        <div key={name} className="flex text-sm gap-1 pl-2 items-baseline">
                                                            <span className="text-zinc-400">{name}</span>
                                                            <span className="text-sky-300">{masterFmtCount(qty, name)}</span>
                                                                                                                </div>
                                                    ))}
                                                </div>
                                            ));
                                        })()}
                                    </div>
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="text-xs font-black text-emerald-400 uppercase tracking-widest mb-1">실제 구매 ({fmtTotal(masterProductSummary.realTotal, realTotalExtras)})</div>
                                    <div>
                                        {(() => {
                                            const grouped: Record<string, [string, number][]> = {};
                                            Object.entries(masterProductSummary.realOrders).forEach(([name, count]) => {
                                                const company = masterProductSummary.productToCompany[name] || '기타';
                                                if (!grouped[company]) grouped[company] = [];
                                                grouped[company].push([name, count as number]);
                                            });
                                            // 2차+에만 있는 품목 추가 (1차 실제구매 0건)
                                            extraOnlyGroups.forEach(g => {
                                                const company = extraGroupCompany(g);
                                                if (!grouped[company]) grouped[company] = [];
                                                grouped[company].push([g, 0]);
                                            });
                                            return Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([company, items]) => (
                                                <div key={company}>
                                                    <div className="text-[11px] text-zinc-500 font-black mt-1">{company}</div>
                                                    {items.sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([name, count]) => (
                                                        <div key={name} className="flex text-sm gap-1 pl-2 items-baseline">
                                                            <span className="text-zinc-400">{name}</span>
                                                            <span className="text-white font-black">{fmtCountFromExtras(count, realExtrasFor(name))}</span>
                                                                                                                </div>
                                                    ))}
                                                </div>
                                            ));
                                        })()}
                                    </div>
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="text-xs font-black text-pink-400 uppercase tracking-widest mb-1">가구매 ({fmtTotal(masterProductSummary.fakeTotal, fakeTotalExtras)})</div>
                                    <div>
                                        {(() => {
                                            const grouped: Record<string, [string, number][]> = {};
                                            Object.entries(masterProductSummary.realOrders).forEach(([name]) => {
                                                const company = masterProductSummary.productToCompany[name] || '기타';
                                                if (!grouped[company]) grouped[company] = [];
                                                const fakeCount = (masterProductSummary.fakeOrders[name] as number) || 0;
                                                grouped[company].push([name, fakeCount]);
                                            });
                                            Object.entries(masterProductSummary.fakeOrders).forEach(([name, cnt]) => {
                                                if (!masterProductSummary.realOrders[name]) {
                                                    const company = masterProductSummary.productToCompany[name] || '기타';
                                                    if (!grouped[company]) grouped[company] = [];
                                                    grouped[company].push([name, cnt as number]);
                                                }
                                            });
                                            // 2차+에만 있는 품목 추가 (1차 가구매 0건)
                                            extraOnlyGroups.forEach(g => {
                                                const company = extraGroupCompany(g);
                                                if (!grouped[company]) grouped[company] = [];
                                                // 실제구매에서 이미 추가한 경우 중복 방지
                                                if (!grouped[company].some(([n]) => n === g)) {
                                                    grouped[company].push([g, 0]);
                                                }
                                            });
                                            return Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([company, items]) => (
                                                <div key={company}>
                                                    <div className="text-[11px] text-zinc-500 font-black mt-1">{company}</div>
                                                    {items.sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([name, count]) => (
                                                        <div key={name} className="flex text-sm gap-1 pl-2 items-baseline">
                                                            <span className="text-zinc-400">{name}</span>
                                                            <span className={`font-black ${count > 0 ? 'text-pink-400' : 'text-zinc-700'}`}>{fmtCountFromExtras(count, fakeExtrasFor(name))}</span>
                                                                                                                </div>
                                                    ))}
                                                </div>
                                            ));
                                        })()}
                                    </div>
                                </div>
                            </div>
                            );
                        })()}
                        {masterProductSummary.allOrderDetails.length > 0 && (
                            <details className="mt-3">
                                <summary className="text-[10px] font-black text-zinc-600 cursor-pointer hover:text-zinc-400 transition-colors select-none">
                                    ▶ 주문 상세 펼치기 ({masterProductSummary.masterRawTotalQty}건{masterProductSummary.masterRawTotalQty !== masterProductSummary.realTotal + masterProductSummary.fakeTotal + masterProductSummary.sentTotal ? ` / 인식 ${masterProductSummary.realTotal + masterProductSummary.fakeTotal + masterProductSummary.sentTotal}건` : ''})
                                </summary>
                                <div className="mt-1 max-h-[300px] overflow-auto custom-scrollbar space-y-2 bg-zinc-950/50 rounded-lg p-2 border border-zinc-800/50">
                                    {(() => {
                                        const details = masterProductSummary.allOrderDetails;
                                        const grouped: Record<string, typeof details> = {};
                                        details.forEach(d => {
                                            const key = d.company || '미매칭';
                                            if (!grouped[key]) grouped[key] = [];
                                            grouped[key].push(d);
                                        });
                                        return Object.entries(grouped)
                                            .sort(([a], [b]) => a === '미매칭' ? 1 : b === '미매칭' ? -1 : b.localeCompare(a))
                                            .map(([company, orders]) => {
                                            const realCount = orders.filter(o => !o.isFake && !o.isSent).reduce((s, o) => s + o.qty, 0);
                                            const fakeCount = orders.filter(o => o.isFake).reduce((s, o) => s + o.qty, 0);
                                            return (
                                                <div key={company}>
                                                    <div className="text-[11px] font-black text-zinc-300 flex items-center gap-2">
                                                        <span className={company === '미매칭' ? 'text-red-400' : ''}>{company}</span>
                                                        <span className="text-zinc-600">{realCount}건{fakeCount > 0 ? ` + 가구매 ${fakeCount}건` : ''}</span>
                                                    </div>
                                                    <div className="space-y-0.5 mt-0.5">
                                                        {orders.map((o, idx) => (
                                                            <div key={idx} className={`text-[10px] font-mono pl-3 flex gap-2 ${o.isSent ? 'text-amber-500/70 line-through' : o.isFake ? 'text-pink-500/70 line-through' : company === '미매칭' ? 'text-red-300/80' : 'text-zinc-400'}`}>
                                                                <span className="min-w-[50px]">{o.recipientName}</span>
                                                                <span className="text-zinc-600">{o.groupName}</span>
                                                                <span className="truncate">{o.productName}</span>
                                                                {o.qty > 1 && <span className="text-white font-bold">x{o.qty}</span>}
                                                                {o.isFake && <span className="text-pink-500/50 text-[8px]">가구매</span>}
                                                                {o.isSent && <span className="text-amber-500/60 text-[8px]">이미발주</span>}
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            );
                                        });
                                    })()}
                                </div>
                            </details>
                        )}
                    </div>
                )}

                <AutoWatcherPanel
                    masterOrderFile={masterOrderFile}
                    pricingConfig={pricingConfig}
                    businessId={businessId}
                    activeCompanies={
                        Object.entries(companySessions)
                            .filter(([, sessions]) => (sessions as SessionData[]).some(s => (allOrderRows[s.id] || []).length > 0))
                            .map(([company]) => company)
                    }
                />
                <BatchInvoicePanel
                    masterOrderFile={masterOrderFile}
                    pricingConfig={pricingConfig}
                    businessId={businessId}
                    activeCompanies={
                        Object.entries(companySessions)
                            .filter(([, sessions]) => (sessions as SessionData[]).some(s => (allOrderRows[s.id] || []).length > 0))
                            .map(([company]) => company)
                    }
                    allOrderFiles={Object.values(batchFiles)}
                    onInvoiceReady={(company) => setBatchInvoiceLit(prev => new Set([...prev, company]))}
                    onInvoiceDownloaded={(company) => setBatchInvoiceLit(prev => { const s = new Set(prev); s.delete(company); return s; })}
                />
                <div className="overflow-x-auto">
                    <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragEnd={handleDragEnd}
                    >
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="sticky top-0 z-10 bg-zinc-950 text-zinc-500 text-[10px] font-black uppercase tracking-[0.15em]">
                                    <th className="px-6 py-2 w-[35%] whitespace-nowrap">
                                        <div className="flex items-center gap-3">
                                            <button onClick={handleSelectAllSessions} className={`w-5 h-5 rounded-md border flex items-center justify-center transition-all ${isAllSelected ? 'bg-rose-500 border-rose-400 text-white' : 'bg-zinc-900 border-zinc-700 text-transparent hover:border-rose-500/50'}`} title="전체 선택"><CheckIcon className="w-3 h-3" /></button>
                                            <span>업체 정보</span>
                                        </div>
                                    </th>
                                    <th className="px-6 py-2 w-[30%] text-center whitespace-nowrap">
                                        발주서
                                        {(() => {
                                            const total: number = Object.values(allOrderRows).reduce<number>((s, r) => s + (r as any[][]).length, 0);
                                            return total > 0 ? <span className="ml-2 text-white font-black text-xl normal-case tracking-normal">{total}건</span> : null;
                                        })()}
                                    </th>
                                    <th className="px-6 py-2 w-[35%] text-center whitespace-nowrap">송장 매칭</th>
                                </tr>
                            </thead>
                            <SortableContext
                                items={companyOrder.filter(id => isDivider(id) || !!pricingConfig[id])}
                                strategy={verticalListSortingStrategy}
                            >
                                {(() => {
                                    const orderedItems = companyOrder.filter(id => isDivider(id) || !!pricingConfig[id]);
                                    // 업체별 그룹 배경색 사전 계산 + 구분선별 그룹 업체 목록 계산
                                    const companyGroupBg: Record<string, string> = {};
                                    const dividerGroupCompanies: Record<string, string[]> = {};
                                    let curColorKey = 'none';
                                    let currentDividerId: string | null = null;
                                    for (const id of orderedItems) {
                                        if (isDivider(id)) {
                                            curColorKey = dividerColors[id] || 'none';
                                            currentDividerId = id;
                                            dividerGroupCompanies[id] = [];
                                        } else {
                                            if (curColorKey !== 'none') companyGroupBg[id] = getGroupColor(curColorKey).bg;
                                            if (currentDividerId) dividerGroupCompanies[currentDividerId].push(id);
                                        }
                                    }
                                    return orderedItems.map(id => {
                                    if (isDivider(id)) {
                                        return (
                                            <SortableDividerRow
                                                key={id}
                                                id={id}
                                                label={parseDividerLabel(id)}
                                                colorKey={dividerColors[id] || 'none'}
                                                onLabelChange={handleChangeDividerLabel}
                                                onColorChange={handleChangeDividerColor}
                                                onDelete={handleDeleteDivider}
                                                groupCompanies={dividerGroupCompanies[id] || []}
                                                closedCompanies={closedCompanies}
                                                onGroupClose={handleGroupClose}
                                                onGroupDownloadOrders={handleGroupDownloadOrders}
                                            />
                                        );
                                    }
                                    const company = id;
                                    return (
                                    <SortableCompanyRow key={company} id={company} groupBg={companyGroupBg[company]}>
                                        {(() => {
                                        // 업체의 라운드별 수량+플랫폼 계산
                                        const sessions = companySessions[company] || [];
                                        const masterPlatformName = uploadedPlatforms.length > 0 ? uploadedPlatforms[0].name : '쿠팡';
                                        const roundOrderCountsForCompany = sessions.map(s => {
                                            const count = allOrderRows[s.id]?.length
                                                || (allItemSummaries[s.id] ? Object.values(allItemSummaries[s.id]).reduce((a: number, b: any) => a + b.count, 0) : 0);
                                            const platform = s.round <= 1 ? masterPlatformName : (batchPlatforms[s.id] || '쿠팡');
                                            return { round: s.round, count, platform };
                                        });
                                        const companyTotal = roundOrderCountsForCompany.reduce((s, r) => s + r.count, 0);
                                        // 업체별 입금·공급가·마진 계산 (첫 세션 렌더 시 1회)
                                        const companyCalcDeposit = sessions.reduce((sum, s) => sum + (totalsMap[s.id] || 0), 0);
                                        const companyCalcMargin = sessions.reduce((sum, s) => {
                                            const items = allOrderItems[s.id] || [];
                                            return sum + items.reduce((acc, item) => {
                                                if (isRealShipItem(item)) return acc; // 실배는 가구매라 마진에서 뺌(기록과 같은 기준)
                                                const product = (pricingConfig[company]?.products as any)?.[item.matchedProductKey];
                                                return acc + ((product?.margin || 0) * item.qty);
                                            }, 0);
                                        }, 0);
                                        const companyOverride = companyOverrides[company] || {};
                                        const companyDeposit = companyOverride.deposit !== undefined ? companyOverride.deposit : companyCalcDeposit;
                                        const companyMargin = companyOverride.margin !== undefined ? companyOverride.margin : companyCalcMargin;
                                        const showStats = companyCalcDeposit > 0 || companyCalcMargin > 0;
                                        const companyHasOrders = sessions.some(s =>
                                            (allOrderRows[s.id]?.length || 0) > 0 ||
                                            (sessionResults?.[s.id]?.orderCount || 0) > 0
                                        );

                                        return sessions.map((session, sIdx) => {
                                        const prevItems = sessions
                                            .slice(0, sIdx)
                                            .map(ps => ({ round: ps.round, summary: allItemSummaries[ps.id] || {} }))
                                            .filter(item => Object.keys(item.summary).length > 0);
                                        const prevSessionIds = sessions.slice(0, sIdx).map(ps => ps.id);
                                        const sessionPlatform = session.round <= 1 ? masterPlatformName : (batchPlatforms[session.id] || '쿠팡');
                                        const isChecked = checkedCompanies.has(company);
                                        const isEditingDeposit = editingCell?.company === company && editingCell?.field === 'deposit';
                                        const isEditingMargin = editingCell?.company === company && editingCell?.field === 'margin';
                                        return workstationsReady ? (
                                            <React.Fragment key={`${session.id}-${workstationResetKey}`}>
                                                <CompanyWorkstationRow
                                                    onLotteReserve={onLotteReserve}
                                                    realShipSet={realShipSetRef.current}
                                                    sessionId={session.id} companyName={company} roundNumber={session.round} isFirstSession={sIdx === 0} isLastSession={sIdx === (companySessions[company] || []).length - 1} pricingConfig={pricingConfig}
                                                    companySummaryBar={sIdx === 0 && showStats ? (
                                                        <div className={`flex items-center gap-3 flex-wrap ${closedCompanies.has(company) ? 'opacity-30 pointer-events-none' : ''}`}>
                                                            <input
                                                                type="checkbox"
                                                                checked={isChecked}
                                                                onChange={() => setCheckedCompanies(prev => {
                                                                    const next = new Set(prev);
                                                                    if (next.has(company)) next.delete(company); else next.add(company);
                                                                    return next;
                                                                })}
                                                                className="w-3.5 h-3.5 accent-indigo-500 cursor-pointer shrink-0"
                                                            />
                                                            <div className="flex items-center gap-1.5">
                                                                <span className={`text-[9px] font-black uppercase tracking-wider ${isChecked ? 'text-indigo-400/50' : 'text-zinc-600'}`}>입금</span>
                                                                {isEditingDeposit ? (
                                                                    <input type="number" value={editingValue} onChange={e => setEditingValue(e.target.value)}
                                                                        onBlur={() => { const v = parseInt(editingValue); setCompanyOverrides(prev => ({ ...prev, [company]: { ...prev[company], deposit: isNaN(v) ? companyCalcDeposit : v } })); setEditingCell(null); }}
                                                                        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditingCell(null); }}
                                                                        className="w-28 text-[11px] font-black text-white bg-zinc-800 border border-rose-500/50 rounded px-2 py-0.5 focus:outline-none" autoFocus />
                                                                ) : (
                                                                    <button onClick={() => { setEditingCell({ company, field: 'deposit' }); setEditingValue(String(companyDeposit)); }} title="클릭하여 수정"
                                                                        className={`text-[12px] font-black transition-colors hover:text-rose-400 ${isChecked ? 'text-indigo-300/60' : 'text-white'} ${companyOverride.deposit !== undefined ? 'underline decoration-dotted decoration-rose-400/60' : ''}`}>
                                                                        {companyDeposit.toLocaleString()}원
                                                                    </button>
                                                                )}
                                                            </div>
                                                            <span className="text-zinc-700 text-[10px]">·</span>
                                                            <div className="flex items-center gap-1.5">
                                                                <span className={`text-[9px] font-black uppercase tracking-wider ${isChecked ? 'text-indigo-400/50' : 'text-zinc-600'}`}>마진</span>
                                                                {isEditingMargin ? (
                                                                    <input type="number" value={editingValue} onChange={e => setEditingValue(e.target.value)}
                                                                        onBlur={() => { const v = parseInt(editingValue); setCompanyOverrides(prev => ({ ...prev, [company]: { ...prev[company], margin: isNaN(v) ? companyCalcMargin : v } })); setEditingCell(null); }}
                                                                        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditingCell(null); }}
                                                                        className="w-24 text-[11px] font-black text-emerald-400 bg-zinc-800 border border-emerald-500/50 rounded px-2 py-0.5 focus:outline-none" autoFocus />
                                                                ) : (
                                                                    <button onClick={() => { setEditingCell({ company, field: 'margin' }); setEditingValue(String(companyMargin)); }} title="클릭하여 수정"
                                                                        className={`text-[12px] font-black transition-colors ${isChecked ? 'text-indigo-300/60 hover:text-indigo-200' : companyMargin > 0 ? 'text-emerald-400 hover:text-emerald-300' : 'text-zinc-600 hover:text-zinc-400'} ${companyOverride.margin !== undefined ? 'underline decoration-dotted decoration-emerald-400/60' : ''}`}>
                                                                        {companyMargin > 0 ? `+${companyMargin.toLocaleString()}원` : '—'}
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                    ) : undefined}
                                                    vendorFiles={vendorFiles[company] || []} masterFile={masterOrderFile} batchFile={batchFiles[session.id] || null} isDetected={detectedCompanies.has(company)} fakeOrderNumbers={[effectiveFakeInput, effectiveUnsentInput, regularRedirectedInput].filter(s => s.trim()).join('\n')}
                                                    manualOrders={sIdx === 0 ? manualOrders.filter(o => o.companyName === company) : []} isSelected={selectedSessionIds.has(session.id)} onSelectToggle={handleToggleSessionSelection}
                                                    onVendorFileChange={(files) => handleVendorFileChange(company, files)} onResultUpdate={handleResultUpdate} onDataUpdate={handleDataUpdate}
                                                    onAddSession={() => handleAddSession(company)} onRemoveSession={() => handleRemoveSession(company, session.id)} onAddAdjustment={handleAddCompanyAdjustment}
                                                    isClosed={closedCompanies.has(company)} onToggleClosed={() => handleToggleClosed(company)}
                                                    isActive={companyHasOrders}
                                                    onDownloadMergedOrder={(companySessions[company] || []).length > 1 ? () => handleDownloadMergedOrder(company) : undefined}
                                                    getMergedOrderRows={(companySessions[company] || []).length > 1 ? () => ((companySessions[company] || []) as SessionData[]).flatMap(s => (allOrderRows[s.id] || []).map(row => ({ round: s.round, row }))) : undefined}
                                                    onDownloadMergedInvoice={(companySessions[company] || []).length > 1 ? (type: 'mgmt' | 'upload') => handleDownloadMergedInvoice(company, type) : undefined}
                                                    previousRoundItems={prevItems}
                                                    previousSessionIds={prevSessionIds}
                                                    manualOrdersRejected={manualOrdersRejectedCompanies.has(company)}
                                                    onManualOrdersApproval={handleManualOrdersApproval}
                                                    businessId={businessId}
                                                    onConfigChange={onConfigChange}
                                                    masterExpectedCount={sIdx === 0
                                                        ? (masterProductSummary?.companyOrderCounts?.[company] || 0)
                                                        : (batchExpectedCounts[session.id] || 0)
                                                    }
                                                    missingItems={sIdx === 0 ? (missingOrderAnalysis?.missingByCompany?.[company] || []) : []}
                                                    fakeCourierRows={getCourierRowsForCompany(company)}
                                                    orderPlatformMap={orderPlatformMap}
                                                    platformConfigs={platformConfigs}
                                                    roundPlatform={sessionPlatform}
                                                    companyTotalOrders={companyTotal}
                                                    roundOrderCounts={roundOrderCountsForCompany}
                                                    fakeMismatch={fakeMismatch}
                                                    companyChecked={isChecked}
                                                    isRecorded={recordedCompanies.has(company)}
                                                    onRecord={sIdx === 0 ? () => { if (recordedCompanies.has(company)) { handleDeleteCompanyFromSalesHistory(company); } else { handleSaveToSalesHistory(new Set([company])); } } : undefined}
                                                    workDate={workDate}
                                                    depositInfo={depositInfoByCompany[company] || null}
                                                    workspace={workspace}
                                                    updateField={updateField}
                                                    updateSessionField={updateWorkspaceSessionField}
                                                    sessionResults={sessionResults}
                                                    onSaveSessionResult={handleSaveSessionResult}
                                                    onDeleteSessionResult={handleDeleteSessionResult}
                                                    pendingOrderLight={sIdx === 0 && orderLitSessions.has(session.id)}
                                                    pendingInvoiceLight={sIdx === 0 && (invoiceLitSessions.has(session.id) || batchInvoiceLit.has(company))}
                                                    onOrderDownloaded={() => { setOrderLitSessions(prev => { const s = new Set(prev); s.delete(session.id); return s; }); recordSent(company, [session.id], 'download', `${session.round}차`); }}
                                                    onInvoiceDownloaded={() => { setInvoiceLitSessions(prev => { const s = new Set(prev); s.delete(session.id); return s; }); setBatchInvoiceLit(prev => { const s = new Set(prev); s.delete(company); return s; }); }}
                                                    mergedDownloaded={mergedDownloadedCompanies.has(company)}
                                                    onWarningUpdate={(sessionId, hasWarning) => handleSessionWarningUpdate(sessionId, hasWarning, company)}
                                                    onEffectiveTextChange={sIdx === (companySessions[company] || []).length - 1 ? (kakaoText, excelText) => { companyLastSettlementRef.current[company] = { kakaoText, excelText }; } : undefined}
                                                    onMarginChange={sIdx === (companySessions[company] || []).length - 1 ? (margin) => { companyMarginRef.current[company] = margin; } : undefined}
                                                    registerAppendRow={(fn) => { appendRowFnsRef.current[session.id] = fn; }}
                                                    registerAddAdjustment={(fn) => { addAdjustmentFnsRef.current[session.id] = fn; }}
                                                    registerRemoveReshipRow={(fn) => { removeReshipRowFnsRef.current[session.id] = fn; }}
                                                    registerPatchAddress={(fn) => { patchAddressFnsRef.current[session.id] = fn; }}
                                                    registerGenerateManual={(fn) => { generateManualFnsRef.current[session.id] = fn; }}
                                                />
                                            </React.Fragment>
                                        ) : null;
                                    });
                                    })()}
                                </SortableCompanyRow>
                                    );
                                });
                                })()}
                            </SortableContext>
                        </table>
                    </DndContext>
                </div>
            </section>

            {/* 완료 업체 세로 사이드바 */}
            {(() => {
                const allCompanies = sortCompanies(Object.keys(pricingConfig));
                const completed = allCompanies.filter(c => {
                    const sessions = companySessions[c] || [];
                    return sessions.some(s => (allOrderRows[s.id]?.length || 0) > 0);
                });
                const pending = allCompanies.filter(c => !completed.includes(c));
                if (completed.length === 0) return null;
                return (
                    <div className="sticky top-4 flex flex-col items-start gap-0.5 max-w-[5rem] shrink-0 pt-1">
                        <span className="text-[8px] font-black text-zinc-600 uppercase tracking-widest mb-1 px-1">{completed.length}/{allCompanies.length}</span>
                        {completed.map(c => {
                            const firstSession = (companySessions[c] || []).find(s => (allOrderRows[s.id]?.length || 0) > 0);
                            return (
                                <button key={c} onClick={() => firstSession && handleToastClick(firstSession.id)}
                                    className="text-left text-[10px] font-black text-emerald-400 hover:text-white px-2 py-1 rounded-lg bg-emerald-950/20 hover:bg-emerald-950/50 border border-emerald-900/40 hover:border-emerald-500/30 transition-all truncate">
                                    {c}
                                </button>
                            );
                        })}
                        {pending.length > 0 && <div className="h-px bg-zinc-800/50 my-1" />}
                        {pending.map(c => {
                            const firstSession = (companySessions[c] || [])[0];
                            return (
                                <button key={c} onClick={() => firstSession && handleToastClick(firstSession.id)}
                                    className="text-left text-[10px] font-bold text-zinc-700 hover:text-zinc-500 px-2 py-1 rounded-lg hover:bg-zinc-800/30 transition-all truncate">
                                    {c}
                                </button>
                            );
                        })}
                    </div>
                );
            })()}
            </div>

            {/* 발주서 생성 후 가구매 명단 미매칭 알림 */}
            {showUnmatchedFakeAlert && fakeOrderAnalysis.unmatchedLines.length > 0 && createPortal(
                <div
                    style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.75)' }}
                    onClick={() => setShowUnmatchedFakeAlert(false)}
                >
                    <div
                        style={{ background: '#1c1c1e', borderRadius: '16px', padding: '28px 28px 20px', maxWidth: '440px', width: '90%', maxHeight: '70vh', display: 'flex', flexDirection: 'column', border: '2px solid rgba(244,63,94,0.5)', boxShadow: '0 25px 60px rgba(0,0,0,0.6)' }}
                        onClick={e => e.stopPropagation()}
                    >
                        <div style={{ color: '#fb7185', fontWeight: 900, fontSize: '11px', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '6px', opacity: 0.8 }}>
                            가구매 명단 미매칭 {fakeOrderAnalysis.unmatchedLines.length}건
                        </div>
                        <p style={{ color: '#fecdd3', fontSize: '13px', fontWeight: 600, margin: '0 0 14px' }}>
                            발주서가 생성됐지만 가구매 명단에 매칭되지 않은 항목이 있습니다. 확인해주세요.
                        </p>
                        <div style={{ overflowY: 'auto', background: 'rgba(244,63,94,0.08)', border: '1px solid rgba(244,63,94,0.2)', borderRadius: '10px', padding: '10px 12px', marginBottom: '18px' }}>
                            {fakeOrderAnalysis.unmatchedLines.map((ld, idx) => (
                                <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', fontFamily: 'monospace', color: '#fda4af', padding: '2px 0' }}>
                                    <span>{ld.line}</span>
                                    {ld.nums.length === 0 && <span style={{ fontSize: '9px', color: 'rgba(253,164,175,0.7)', fontWeight: 900 }}>주문번호 없음</span>}
                                </div>
                            ))}
                        </div>
                        <button
                            onClick={() => setShowUnmatchedFakeAlert(false)}
                            style={{ flex: 1, background: 'rgba(244,63,94,0.2)', color: '#fb7185', fontWeight: 900, fontSize: '12px', padding: '10px', borderRadius: '10px', border: '1px solid rgba(244,63,94,0.4)', cursor: 'pointer' }}
                        >
                            확인
                        </button>
                    </div>
                </div>,
                document.body
            )}

            {/* 발주서 생성 시 가구매 명단이 비어 있으면 알림 */}
            {showEmptyFakeAlert && createPortal(
                <div
                    style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.75)' }}
                    onClick={() => setShowEmptyFakeAlert(false)}
                >
                    <div
                        style={{ background: '#1c1c1e', borderRadius: '16px', padding: '28px 28px 20px', maxWidth: '400px', width: '90%', display: 'flex', flexDirection: 'column', border: '2px solid rgba(244,63,94,0.5)', boxShadow: '0 25px 60px rgba(0,0,0,0.6)' }}
                        onClick={e => e.stopPropagation()}
                    >
                        <div style={{ color: '#fb7185', fontWeight: 900, fontSize: '11px', letterSpacing: '0.08em', marginBottom: '6px', opacity: 0.8 }}>
                            가구매 명단 비어 있음
                        </div>
                        <p style={{ color: '#fecdd3', fontSize: '13px', fontWeight: 600, margin: '0 0 18px' }}>
                            발주서가 생성됐는데 가구매 명단이 비어 있습니다. 가구매 명단을 넣었는지 확인해주세요.
                        </p>
                        <button
                            onClick={() => setShowEmptyFakeAlert(false)}
                            style={{ background: 'rgba(244,63,94,0.2)', color: '#fb7185', fontWeight: 900, fontSize: '12px', padding: '10px', borderRadius: '10px', border: '1px solid rgba(244,63,94,0.4)', cursor: 'pointer' }}
                        >
                            확인
                        </button>
                    </div>
                </div>,
                document.body
            )}

            {/* 선택 발주건 정산요약 모달 */}
            {showSelectedSummaryModal && (() => {
                // 선택된 세션들의 정산 합산
                const allSessions = Object.values(companySessions).flat() as SessionData[];
                const selectedSessions = allSessions.filter(s => selectedSessionIds.has(s.id));

                // 업체별로 그룹화하면서 품목 합산
                const byCompany: Record<string, { round: number; items: Record<string, { count: number; totalPrice: number }> }[]> = {};
                selectedSessions.forEach(s => {
                    const summary = allItemSummaries[s.id];
                    if (!byCompany[s.companyName]) byCompany[s.companyName] = [];
                    byCompany[s.companyName].push({ round: s.round, items: summary || {} });
                });

                // 업체별 합산
                const companyMerged: Record<string, { sessions: { round: number; total: number }[]; items: Record<string, { count: number; totalPrice: number }>; total: number }> = {};
                Object.entries(byCompany).forEach(([company, rounds]) => {
                    const merged: Record<string, { count: number; totalPrice: number }> = {};
                    rounds.forEach(r => {
                        Object.entries(r.items).forEach(([key, val]) => {
                            if (!merged[key]) merged[key] = { count: 0, totalPrice: 0 };
                            merged[key].count += val.count;
                            merged[key].totalPrice += val.totalPrice;
                        });
                    });
                    const total = Object.values(merged).reduce((s, v) => s + v.totalPrice, 0);
                    const sessionTotals = rounds.map(r => ({
                        round: r.round,
                        total: Object.values(r.items).reduce((s, v) => s + v.totalPrice, 0),
                    }));
                    companyMerged[company] = { sessions: sessionTotals, items: merged, total };
                });

                const grandTotal = Object.values(companyMerged).reduce((s, c) => s + c.total, 0);
                const sortedCompanies = Object.entries(companyMerged).sort(([, a], [, b]) => b.total - a.total);

                const selectedRoundLabels = selectedSessions.map(s => `${s.companyName} ${s.round}차`).join(', ');

                return createPortal(
                    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={() => setShowSelectedSummaryModal(false)}>
                        <div className="relative bg-zinc-900 border border-zinc-700 rounded-[2rem] shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col animate-fade-in" onClick={e => e.stopPropagation()}>
                            {/* 헤더 */}
                            <div className="px-6 py-5 border-b border-zinc-800 flex items-center justify-between shrink-0">
                                <div>
                                    <div className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-1">선택 발주건 정산요약</div>
                                    <div className="flex items-baseline gap-2">
                                        <span className="text-3xl font-black text-white">{grandTotal.toLocaleString()}</span>
                                        <span className="text-lg font-black text-rose-500">원</span>
                                    </div>
                                    <div className="text-[10px] text-zinc-500 mt-1 font-bold">{selectedSessionIds.size}개 세션 선택됨</div>
                                </div>
                                <button onClick={() => setShowSelectedSummaryModal(false)} className="text-zinc-600 hover:text-white transition-colors text-2xl font-bold w-9 h-9 flex items-center justify-center rounded-xl hover:bg-zinc-800">×</button>
                            </div>

                            {/* 내용 */}
                            <div className="overflow-y-auto custom-scrollbar flex-1 px-4 py-4 space-y-3">
                                {sortedCompanies.length === 0 ? (
                                    <p className="text-zinc-600 text-sm text-center py-8 font-bold">정산 데이터가 없습니다.<br/><span className="text-zinc-700 text-xs">발주서를 먼저 처리해주세요.</span></p>
                                ) : sortedCompanies.map(([company, data]) => (
                                    <div key={company} className="bg-zinc-800/50 rounded-2xl border border-zinc-700/50 overflow-hidden">
                                        {/* 업체 헤더 */}
                                        <div className="px-4 py-3 flex items-center justify-between border-b border-zinc-700/50 bg-zinc-800/30">
                                            <div className="flex items-center gap-2">
                                                <span className="text-rose-400 font-black text-sm">[{company}]</span>
                                                <div className="flex gap-1">
                                                    {data.sessions.map(s => (
                                                        <span key={s.round} className="text-[9px] bg-zinc-700 text-zinc-400 px-1.5 py-0.5 rounded-full font-bold border border-zinc-600">
                                                            {s.round}차 {s.total.toLocaleString()}원
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                            <span className="text-white font-black text-sm">{data.total.toLocaleString()}원</span>
                                        </div>
                                        {/* 품목 테이블 */}
                                        {Object.keys(data.items).length > 0 ? (
                                            <table className="w-full text-left">
                                                <tbody className="divide-y divide-zinc-800/50">
                                                    {Object.entries(data.items)
                                                        .sort(([, a], [, b]) => b.totalPrice - a.totalPrice)
                                                        .map(([key, val]) => (
                                                        <tr key={key} className="text-xs hover:bg-zinc-700/20 transition-colors">
                                                            <td className="py-2 pl-4 pr-2 font-bold text-zinc-300">{key}</td>
                                                            <td className="py-2 pr-3 text-right text-zinc-400 font-bold">{val.count}개</td>
                                                            <td className="py-2 pr-4 text-right text-white font-black">{val.totalPrice.toLocaleString()}원</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        ) : (
                                            <p className="text-zinc-600 text-[11px] text-center py-3 font-bold">품목 데이터 없음</p>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>,
                    document.body
                );
            })()}

            {/* 토스트 알림 */}
            {toasts.length > 0 && (
                <div className="fixed bottom-6 right-6 z-50 flex flex-col gap-2">
                    {toasts.map(toast => (
                        <button key={toast.id} onClick={() => handleToastClick(toast.sessionId)}
                            className="flex items-center gap-3 px-4 py-3 bg-zinc-900 border border-emerald-500/30 rounded-xl shadow-2xl shadow-emerald-500/10 animate-slide-up cursor-pointer hover:border-emerald-500/60 transition-all group">
                            <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                            <div className="text-left">
                                <div className="text-[11px] font-black text-white">{toast.companyName}</div>
                                <div className="text-[10px] text-emerald-400 font-bold">발주서 {toast.orderCount}건 생성</div>
                            </div>
                            <span className="text-[9px] text-zinc-600 group-hover:text-zinc-400 ml-2">클릭하여 이동</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
};

export default CompanySelector;
