
import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { PricingConfig, CompanyConfig, CompanyDeposit, ProductPricing, PlatformConfigs, PlatformConfig, PlatformColumnMapping, PlatformInvoiceMapping } from '../types';
import type { OrderMethod } from '../types';
import { ORDER_FORM_FIELD_TYPES, VENDOR_INVOICE_FIELD_TYPES, ORDER_METHODS, getOrderMethod } from '../types';
import { inferFieldFromHeader, inferVendorInvoiceField, DEFAULT_GROUP_COL_IDX, colIdxToLetter } from '../hooks/useConsolidatedOrderConverter';
import { useCompanyDeposits } from '../hooks/useFirestore';
import { DEFAULT_ORDER_MAIL_SUBJECT, DEFAULT_ORDER_MAIL_BODY } from '../services/emailService';
import {
    TrashIcon, PlusCircleIcon, DocumentArrowUpIcon, BuildingStorefrontIcon,
    PhoneIcon, ArrowsPointingOutIcon, ArrowsPointingInIcon,
    ChevronDownIcon, ChevronUpIcon, ClipboardDocumentCheckIcon
} from './icons';

declare var XLSX: any;

// 중복 헤더명에 접미사를 붙여 유일하게 만든다.
// (같은 이름 열이 여러 개면 React key가 충돌해 리렌더 시 화면이 통째로 날아가고,
//  송장 매칭키는 헤더명으로 저장되므로 중복 시 어느 열인지 구분도 불가능하다.)
const dedupeHeaders = (headers: string[]): string[] => {
    const seen: Record<string, number> = {};
    return headers.map(h => {
        seen[h] = (seen[h] || 0) + 1;
        return seen[h] > 1 ? `${h} (${seen[h]})` : h;
    });
};

// 헤더 열 상한. 서식만 넓게 잡힌 엑셀(수천 열)을 그대로 렌더하면 화면이 멈춘다.
const MAX_FORM_COLUMNS = 200;

// 엑셀 ArrayBuffer에서 헤더 행을 안전하게 추출한다.
// - XLSX 전역이 없으면(CDN 로드 실패) 명확한 에러를 던진다
// - keywords 중 하나가 들어있는 첫 행을 헤더로, 없으면 가장 값이 많은 행을 헤더로
// - 빈 열 제거 → 중복 접미사 → 열 개수 상한
const extractHeaderRow = (data: Uint8Array, keywords: string[]): string[] => {
    if (typeof XLSX === 'undefined' || !XLSX?.read) throw new Error('XLSX_NOT_LOADED');
    const wb = XLSX.read(data, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const aoa: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1 });
    if (!aoa.length) return [];
    let headerRowIdx = -1;
    for (let ri = 0; ri < Math.min(aoa.length, 20); ri++) {
        const rowStr = (aoa[ri] || []).join('');
        if (keywords.some(k => rowStr.includes(k))) { headerRowIdx = ri; break; }
    }
    if (headerRowIdx === -1) {
        let maxCols = 0;
        for (let ri = 0; ri < Math.min(aoa.length, 20); ri++) {
            const nonEmpty = (aoa[ri] || []).filter((c: any) => c != null && String(c).trim() !== '').length;
            if (nonEmpty > maxCols) { maxCols = nonEmpty; headerRowIdx = ri; }
        }
        if (headerRowIdx === -1) headerRowIdx = 0;
    }
    const raw = (aoa[headerRowIdx] || []).map((h: any) => String(h || '').trim()).filter(Boolean);
    return dedupeHeaders(raw.slice(0, MAX_FORM_COLUMNS));
};

// 양식 업로드 실패 시 사용자에게 보여줄 메시지
const formUploadErrorMessage = (err: unknown, what: string): string =>
    (err as Error)?.message === 'XLSX_NOT_LOADED'
        ? '엑셀 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인하고 새로고침한 뒤 다시 시도해 주세요.'
        : `${what} 파일을 읽지 못했습니다. 파일이 손상되지 않았는지 확인해 주세요.`;

// undefined 값 제거 (Firestore는 undefined를 지원하지 않음)
const stripUndefined = <T extends Record<string, any>>(obj: T): T => {
    return Object.fromEntries(
        Object.entries(obj).filter(([_, v]) => v !== undefined)
    ) as T;
};

// 표 붙여넣기 파싱 유틸리티
// 노란 셀: 총합계 → supplyPrice, 판매가 → sellingPrice
// 빈 품명 행(소계 등)은 자동 스킵
const parsePastedTable = (text: string): { products: ProductPricing[]; error?: string } => {
    const lines = text.trim().split(/\r?\n/);
    if (!lines.length) return { products: [], error: '내용이 없습니다' };

    const rows = lines.map(line => line.split('\t').map(c => c.trim()));

    const parseNum = (s: string) => Number((s || '').replace(/[,\s]/g, '')) || 0;
    const hasPercent = (s: string) => (s || '').includes('%');

    let nameIdx = 0, supplyIdx = -1, sellingIdx = -1, marginIdx = -1;
    let dataStartRow = 0;

    const firstRow = rows[0];
    const normalized = firstRow.map(c => c.replace(/[\s\n\r]/g, ''));
    const looksLikeHeader = normalized.some(c => /품명|총합계|판매가|공급가|원가율/.test(c));

    if (looksLikeHeader) {
        normalized.forEach((cell, idx) => {
            if (/^(품명|상품명|품목명|품목)$/.test(cell) && nameIdx === 0) nameIdx = idx;
            if (/총합계/.test(cell) && supplyIdx === -1) supplyIdx = idx;
            if (/판매가/.test(cell) && sellingIdx === -1) sellingIdx = idx;
            if (/개당판매이익|개당이익|판매이익/.test(cell) && marginIdx === -1) marginIdx = idx;
        });
        if (supplyIdx === -1) normalized.forEach((cell, idx) => { if (/공급가/.test(cell) && supplyIdx === -1) supplyIdx = idx; });
        if (supplyIdx === -1) supplyIdx = 3;
        if (sellingIdx === -1) sellingIdx = 4;
        dataStartRow = 1;
    } else {
        nameIdx = 0;
        // 첫 번째 % 컬럼 기준으로 총합계(바로 2칸 앞) / 판매가(바로 1칸 앞) 감지
        const percentColIdx = firstRow.findIndex((c, i) => i > 0 && hasPercent(c));
        if (percentColIdx >= 3) {
            supplyIdx = percentColIdx - 2; // 총합계
            sellingIdx = percentColIdx - 1; // 판매가
            // 마진: % 컬럼 이후 마지막 비어있지 않은 비-% 컬럼 (마이너스 마진도 인정)
            for (let i = firstRow.length - 1; i > percentColIdx; i--) {
                const cell = firstRow[i] || '';
                if (cell !== '' && !hasPercent(cell) && parseNum(cell) !== 0) { marginIdx = i; break; }
            }
        } else {
            supplyIdx = 1; sellingIdx = 2;
        }
    }

    // 헤더 다중줄 셀 등으로 marginIdx 미감지 시 첫 데이터 행 기준 보완
    if (marginIdx === -1 && dataStartRow < rows.length) {
        const dataRow = rows[dataStartRow];
        const afterSell = sellingIdx >= 0 ? sellingIdx : 0;
        for (let i = dataRow.length - 1; i > afterSell; i--) {
            const cell = dataRow[i] || '';
            if (cell !== '' && !hasPercent(cell) && parseNum(cell) !== 0) { marginIdx = i; break; }
        }
    }

    const products: ProductPricing[] = [];

    for (let i = dataStartRow; i < rows.length; i++) {
        const row = rows[i];
        if (!row || row.length === 0) continue;
        const name = row[nameIdx] || '';
        if (!name) continue; // 빈 품명 행 스킵 (소계 행 등)

        const supplyPrice = parseNum(row[supplyIdx] || '');
        const sellingPrice = parseNum(row[sellingIdx] || '');
        if (!supplyPrice && !sellingPrice) continue;

        let margin: number | undefined;
        if (marginIdx >= 0) {
            const raw = row[marginIdx] || '';
            if (raw && !hasPercent(raw)) { const m = parseNum(raw); if (m) margin = Math.floor(m / 100) * 100; }
        }

        const product: ProductPricing = { displayName: name, supplyPrice };
        if (sellingPrice) product.sellingPrice = sellingPrice;
        if (margin !== undefined) product.margin = margin;
        products.push(product);
    }

    if (!products.length) return { products: [], error: '추출된 품목이 없습니다. 스프레드시트에서 직접 복사한 표를 붙여넣어 주세요.' };
    return { products };
};

// Updated DialogType to include 'message' in 'productEditor' variant
type DialogType =
    | { type: 'alert'; message: string; onConfirm: () => void }
    | { type: 'confirm'; message: string; onConfirm: () => void; onCancel: () => void }
    | { type: 'prompt'; message: string; placeholder?: string; onConfirm: (value: string) => void; onCancel: () => void }
    | { type: 'productEditor'; message: string; companyName: string; productKey: string; product: ProductPricing; onConfirm: (originalProductKey: string, newProduct: ProductPricing) => void; onCancel: () => void }
    | null;

const EditableTextArea: React.FC<{
    value: string;
    onSave: (value: string) => void;
    placeholder?: string;
    rows?: number;
}> = ({ value, onSave, placeholder, rows = 6 }) => {
    const [currentValue, setCurrentValue] = useState(value);
    useEffect(() => { setCurrentValue(value); }, [value]);
    return (
        <textarea
            value={currentValue}
            rows={rows}
            onChange={(e) => setCurrentValue(e.target.value)}
            onBlur={() => { if (currentValue !== value) onSave(currentValue); }}
            placeholder={placeholder}
            className="w-full bg-transparent text-sm font-medium text-zinc-300 placeholder-zinc-700 focus:outline-none resize-y leading-relaxed"
        />
    );
};

// 발주서 메일 제목/본문 설정. 평소엔 접어두고 필요할 때만 편다.
const MailTemplateSection: React.FC<{
    subject: string;
    body: string;
    onUpdateSubject: (v: string) => void;
    onUpdateBody: (v: string) => void;
}> = ({ subject, body, onUpdateSubject, onUpdateBody }) => {
    const [isOpen, setIsOpen] = useState(false);
    const hasCustom = !!(subject.trim() || body.trim());
    return (
        <div className="bg-zinc-950 rounded-xl border border-zinc-800 shadow-inner overflow-hidden">
            <button
                type="button"
                onClick={() => setIsOpen(v => !v)}
                className="w-full flex items-center gap-3 px-4 py-2 text-left hover:bg-zinc-900/50 transition-colors"
            >
                <span className="text-sm shrink-0">📝</span>
                <span className="text-[12px] font-black text-zinc-500 uppercase tracking-wide">발주서 메일 제목 · 본문</span>
                <span className={`text-[10px] font-bold ${hasCustom ? 'text-teal-500' : 'text-zinc-700'}`}>
                    {hasCustom ? '직접 작성함' : '기본 문구 사용 중'}
                </span>
                <ChevronDownIcon className={`w-4 h-4 ml-auto shrink-0 text-zinc-700 transition-transform duration-300 ${isOpen ? 'rotate-180' : 'rotate-0'}`} />
            </button>
            {isOpen && (
                <div className="px-4 pb-3 pt-0 space-y-2 animate-fade-in">
                    <p className="text-[10px] text-zinc-700">
                        비워두면 기본 문구로 발송 · 치환: {'{업체}'} {'{사업자}'} {'{날짜}'} {'{차수}'} {'{건수}'} {'{정산요약}'}
                    </p>
                    <p className="text-[10px] text-zinc-700">
                        {'{정산요약}'} 은 그날 그 업체 정산요약(카톡 복사용 텍스트)이 통째로 들어갑니다. 요약이 없으면 그 줄은 사라집니다.
                    </p>
                    <input
                        type="text"
                        defaultValue={subject}
                        onBlur={(e) => { if (e.target.value !== subject) onUpdateSubject(e.target.value); }}
                        placeholder={DEFAULT_ORDER_MAIL_SUBJECT}
                        className="w-full bg-zinc-900/60 rounded-lg px-3 py-2 text-sm font-bold text-zinc-300 placeholder-zinc-700 focus:outline-none border border-zinc-800"
                    />
                    <EditableTextArea
                        value={body}
                        onSave={onUpdateBody}
                        placeholder={DEFAULT_ORDER_MAIL_BODY}
                    />
                </div>
            )}
        </div>
    );
};

const EditableField: React.FC<{
    value: string;
    onSave: (value: string) => void;
    placeholder?: string;
    className?: string;
}> = ({ value, onSave, placeholder, className }) => {
    const [isEditing, setIsEditing] = useState(false);
    const [currentValue, setCurrentValue] = useState(value);

    useEffect(() => {
        setCurrentValue(value);
    }, [value]);

    const handleBlur = () => {
        setIsEditing(false);
        if (currentValue !== value) {
            onSave(currentValue);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            handleBlur();
        } else if (e.key === 'Escape') {
            setCurrentValue(value);
            setIsEditing(false);
        }
    };

    if (isEditing) {
        return (
            <input
                autoFocus
                type="text"
                value={currentValue}
                onChange={(e) => setCurrentValue(e.target.value)}
                onBlur={handleBlur}
                onKeyDown={handleKeyDown}
                placeholder={placeholder}
                className={className}
            />
        );
    }

    return (
        <div onClick={() => setIsEditing(true)} className={`${className} cursor-pointer min-h-[1em]`}>
            {value || <span className="text-zinc-700 italic">{placeholder || '입력...'}</span>}
        </div>
    );
};

const Dialog: React.FC<{ dialog: DialogType; setDialog: (d: DialogType) => void }> = ({ dialog, setDialog }) => {
    const [promptValue, setPromptValue] = useState('');

    useEffect(() => {
        if (dialog?.type === 'prompt') {
            setPromptValue('');
        }
    }, [dialog]);

    if (!dialog) return null;

    const handleConfirm = () => {
        if (dialog.type === 'prompt') {
            dialog.onConfirm(promptValue);
        } else if (dialog.type === 'productEditor') {
            dialog.onConfirm(dialog.productKey, dialog.product);
        } else {
            dialog.onConfirm();
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[85vh]">
                <div className="px-6 pt-5 pb-1">
                {/* Fix: TypeScript error where message was missing on productEditor type variant */}
                <p className="text-base font-black text-white text-center">{dialog.message}</p>
                </div>

                {dialog.type === 'prompt' && (
                    <input
                        autoFocus
                        type="text"
                        className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-white mx-6 mb-4 focus:ring-2 focus:ring-rose-500/20 outline-none text-base"
                        placeholder={dialog.placeholder}
                        value={promptValue}
                        onChange={(e) => setPromptValue(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handleConfirm()}
                    />
                )}

                {dialog.type === 'productEditor' && (
                    <div className="space-y-3 px-6 py-3 overflow-y-auto flex-1 text-left">
                        <div>
                            <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">품목 명칭</label>
                            <input
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm"
                                value={dialog.product.displayName}
                                onChange={(e) => setDialog({ ...dialog, product: { ...dialog.product, displayName: e.target.value } })}
                            />
                        </div>
                        <div>
                            <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">발주서생성용 품목명</label>
                            <input
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm"
                                placeholder={dialog.product.displayName || '비워두면 품목 명칭 사용'}
                                value={dialog.product.orderFormName || ''}
                                onChange={(e) => setDialog({ ...dialog, product: { ...dialog.product, orderFormName: e.target.value || undefined } })}
                            />
                        </div>

                        <div className="grid grid-cols-3 gap-3">
                            <div>
                                <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">공급가</label>
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm text-right"
                                    value={dialog.product.supplyPrice}
                                    onChange={(e) => setDialog({ ...dialog, product: { ...dialog.product, supplyPrice: Number(e.target.value) || 0 } })}
                                    onPaste={(e) => {
                                        const text = e.clipboardData.getData('text');
                                        const parts = text.trim().split(/\t+/);
                                        if (parts.length >= 3) {
                                            const nums = parts.map(s => Number(s.replace(/,/g, ''))).filter(n => !isNaN(n));
                                            if (nums.length >= 3) {
                                                e.preventDefault();
                                                setDialog({ ...dialog, product: { ...dialog.product, supplyPrice: nums[0], sellingPrice: nums[1], margin: nums[2] } });
                                            }
                                        }
                                    }}
                                />
                            </div>
                            <div>
                                <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">판매가</label>
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm text-right"
                                    value={dialog.product.sellingPrice || 0}
                                    onChange={(e) => setDialog({ ...dialog, product: { ...dialog.product, sellingPrice: Number(e.target.value) || 0 } })}
                                    onPaste={(e) => {
                                        const text = e.clipboardData.getData('text');
                                        const parts = text.trim().split(/\t+/);
                                        if (parts.length >= 3) {
                                            const nums = parts.map(s => Number(s.replace(/,/g, ''))).filter(n => !isNaN(n));
                                            if (nums.length >= 3) {
                                                e.preventDefault();
                                                setDialog({ ...dialog, product: { ...dialog.product, supplyPrice: nums[0], sellingPrice: nums[1], margin: nums[2] } });
                                            }
                                        }
                                    }}
                                />
                            </div>
                            <div>
                                <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">마진</label>
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm text-right"
                                    value={dialog.product.margin || 0}
                                    onChange={(e) => setDialog({ ...dialog, product: { ...dialog.product, margin: Number(e.target.value) || 0 } })}
                                    onPaste={(e) => {
                                        const text = e.clipboardData.getData('text');
                                        const parts = text.trim().split(/\t+/);
                                        if (parts.length >= 3) {
                                            const nums = parts.map(s => Number(s.replace(/,/g, ''))).filter(n => !isNaN(n));
                                            if (nums.length >= 3) {
                                                e.preventDefault();
                                                setDialog({ ...dialog, product: { ...dialog.product, supplyPrice: nums[0], sellingPrice: nums[1], margin: nums[2] } });
                                            }
                                        }
                                    }}
                                />
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">배송비</label>
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm text-right"
                                    placeholder="0"
                                    value={dialog.product.shippingCost || ''}
                                    onChange={(e) => setDialog({ ...dialog, product: { ...dialog.product, shippingCost: Number(e.target.value.replace(/,/g, '')) || 0 } })}
                                />
                            </div>
                            <div>
                                <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">수량 변환</label>
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm text-right"
                                    placeholder="미설정시 1"
                                    value={dialog.product.orderSplitCount || ''}
                                    onChange={(e) => setDialog({ ...dialog, product: { ...dialog.product, orderSplitCount: Number(e.target.value) || 0, splitMode: 'quantity' } })}
                                />
                            </div>
                            <p className="col-span-2 text-[11px] text-zinc-500 -mt-1">
                                업체에 1kg밖에 없을 때 사용 · 내 품목 2kg → 1kg x 수량2로 변환
                            </p>
                        </div>
                        <div>
                            <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">품목 키워드 <span className="text-zinc-600 normal-case">(K열 그룹아이디 매칭)</span></label>
                            <input
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm"
                                placeholder="예: 열무김치"
                                value={dialog.product.siteProductName || ''}
                                onChange={(e) => setDialog({ ...dialog, product: { ...dialog.product, siteProductName: e.target.value || undefined } })}
                            />
                            <p className="text-[10px] text-zinc-600 mt-1">K열에 이 키워드가 포함되면 최우선 매칭</p>
                        </div>
                        <div>
                            <label className="text-[11px] font-black text-zinc-500 uppercase mb-1 block">매칭 키워드 (별칭)</label>
                            <textarea
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2.5 text-white focus:ring-2 focus:ring-rose-500/20 outline-none text-sm resize-none"
                                rows={2}
                                placeholder="쉼표로 구분하여 입력 (예: 부사사과 2kg, 부사 사과 2kg내외)"
                                value={(dialog.product.aliases || []).join(', ')}
                                onChange={(e) => {
                                    const aliases = e.target.value.split(',').map(s => s.trim()).filter(Boolean);
                                    setDialog({ ...dialog, product: { ...dialog.product, aliases: aliases.length > 0 ? aliases : [] } });
                                }}
                            />
                        </div>
                    </div>
                )}

                <div className="flex gap-3 px-6 pb-5 pt-3 shrink-0">
                    {(dialog.type === 'confirm' || dialog.type === 'prompt' || dialog.type === 'productEditor') && (
                        <button
                            onClick={() => dialog.onCancel()}
                            className="flex-1 px-4 py-3 bg-zinc-800 text-zinc-400 font-black rounded-xl hover:bg-zinc-700 transition-all text-sm"
                        >
                            취소
                        </button>
                    )}
                    <button
                        onClick={handleConfirm}
                        className="flex-1 px-4 py-3 bg-rose-500 text-white font-black rounded-xl hover:bg-rose-600 shadow-lg shadow-rose-900/20 transition-all text-sm"
                    >
                        확인
                    </button>
                </div>
            </div>
        </div >
    );
};

// ===== 플랫폼 매핑 필드 정의 =====
const REQUIRED_MAPPING_FIELDS: { key: keyof PlatformColumnMapping; label: string }[] = [
    { key: 'orderNumber', label: '주문번호' },
    { key: 'productName', label: '상품명' },
    { key: 'quantity', label: '수량' },
    { key: 'recipientName', label: '수취인명' },
    { key: 'recipientPhone', label: '수취인 전화번호' },
    { key: 'address', label: '수취인 주소' },
];
const OPTIONAL_MAPPING_FIELDS: { key: keyof PlatformColumnMapping; label: string }[] = [
    { key: 'groupName', label: '업체구분 (그룹명)' },
    { key: 'optionName', label: '옵션명' },
    { key: 'postalCode', label: '우편번호' },
    { key: 'deliveryMessage', label: '배송메세지' },
    { key: 'orderDate', label: '주문일시' },
];
const INVOICE_MAPPING_FIELDS: { key: keyof PlatformInvoiceMapping; label: string; required: boolean }[] = [
    { key: 'orderNumber', label: '주문번호 열', required: true },
    { key: 'trackingNumber', label: '운송장번호 열', required: true },
    { key: 'courierName', label: '택배사 열', required: false },
];

const colIndexToLabel = (idx: number): string => {
    let label = '';
    let n = idx;
    while (n >= 0) {
        label = String.fromCharCode(65 + (n % 26)) + label;
        n = Math.floor(n / 26) - 1;
    }
    return label;
};

// ===== 플랫폼 설정 다이얼로그 =====
const PlatformConfigDialog: React.FC<{
    initial: PlatformConfig | null;
    onSave: (config: PlatformConfig) => void;
    onCancel: () => void;
}> = ({ initial, onSave, onCancel }) => {
    const [name, setName] = useState(initial?.name || '');
    const [sampleHeaders, setSampleHeaders] = useState<string[]>(initial?.sampleHeaders || []);
    const [headerRowIndex, setHeaderRowIndex] = useState(initial?.headerRowIndex ?? 0);
    const [dataStartRow, setDataStartRow] = useState(initial?.dataStartRow ?? 1);
    const [orderColumns, setOrderColumns] = useState<Partial<PlatformColumnMapping>>(initial?.orderColumns || {});
    const [invoiceColumns, setInvoiceColumns] = useState<Partial<PlatformInvoiceMapping>>(initial?.invoiceColumns || {});
    const [detectHeaders, setDetectHeaders] = useState<string>(initial?.detectHeaders?.join(', ') || '');
    const [showInvoice, setShowInvoice] = useState(!!initial?.invoiceColumns);
    const [parsedRows, setParsedRows] = useState<any[][] | null>(null);

    // headerRowIndex 변경 시 해당 행에서 헤더 재추출
    useEffect(() => {
        if (parsedRows && parsedRows.length > headerRowIndex) {
            const headers = parsedRows[headerRowIndex].map((h: any) => String(h || ''));
            setSampleHeaders(headers);
        }
    }, [headerRowIndex, parsedRows]);

    const handleSampleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            try {
                const data = new Uint8Array(evt.target?.result as ArrayBuffer);
                const wb = XLSX.read(data, { type: 'array' });
                const ws = wb.Sheets[wb.SheetNames[0]];
                const json = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
                setParsedRows(json);
                if (json.length > headerRowIndex) {
                    const headers = json[headerRowIndex].map((h: any) => String(h || ''));
                    setSampleHeaders(headers);
                    // 자동감지 헤더: 첫 3개 비어있지 않은 헤더
                    if (!detectHeaders) {
                        const autoDetect = headers.filter(Boolean).slice(0, 3).join(', ');
                        setDetectHeaders(autoDetect);
                    }
                }
            } catch (err) {
                console.error('샘플 파일 파싱 실패:', err);
            }
        };
        reader.readAsArrayBuffer(file);
        e.target.value = '';
    };

    const handleSave = () => {
        if (!name.trim()) return;
        const requiredKeys: (keyof PlatformColumnMapping)[] = ['orderNumber', 'productName', 'quantity', 'recipientName', 'recipientPhone', 'address'];
        const missing = requiredKeys.filter(k => orderColumns[k] === undefined);
        if (missing.length > 0) return;

        const config: PlatformConfig = {
            name: name.trim(),
            orderColumns: orderColumns as PlatformColumnMapping,
            invoiceColumns: showInvoice && invoiceColumns.orderNumber !== undefined && invoiceColumns.trackingNumber !== undefined
                ? invoiceColumns as PlatformInvoiceMapping
                : undefined,
            detectHeaders: detectHeaders.split(',').map(s => s.trim()).filter(Boolean),
            sampleHeaders,
            headerRowIndex,
            dataStartRow,
        };
        onSave(config);
    };

    const headerOptions = sampleHeaders.map((h, i) => ({ index: i, label: `${colIndexToLabel(i)}열: ${h}` }));

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
            <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-8 w-full max-w-2xl shadow-2xl max-h-[90vh] overflow-y-auto">
                <p className="text-xl font-black text-white mb-6 text-center">
                    {initial ? '플랫폼 설정 편집' : '새 플랫폼 추가'}
                </p>

                {/* 플랫폼 이름 */}
                <div className="mb-5">
                    <label className="text-[12px] font-black text-zinc-500 uppercase mb-2 block">플랫폼 이름</label>
                    <input
                        autoFocus
                        className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-5 py-3 text-white focus:ring-2 focus:ring-rose-500/20 outline-none"
                        placeholder="예: 지마켓"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                    />
                </div>

                {/* 샘플 파일 업로드 */}
                <div className="mb-5">
                    <label className="text-[12px] font-black text-zinc-500 uppercase mb-2 block">샘플 파일 업로드</label>
                    <label className="flex items-center gap-3 bg-zinc-950 border border-dashed border-zinc-700 rounded-xl px-5 py-4 cursor-pointer hover:border-rose-500/50 transition-all">
                        <DocumentArrowUpIcon className="w-5 h-5 text-zinc-600" />
                        <span className="text-sm text-zinc-500">
                            {sampleHeaders.length > 0 ? `헤더 ${sampleHeaders.length}개 감지됨` : '엑셀 파일을 선택하세요'}
                        </span>
                        <input type="file" className="hidden" accept=".xlsx,.xls" onChange={handleSampleUpload} />
                    </label>
                </div>

                {/* 헤더 행 설정 */}
                <div className="grid grid-cols-2 gap-4 mb-5">
                    <div>
                        <label className="text-[12px] font-black text-zinc-500 uppercase mb-2 block">헤더 행 번호 (0부터)</label>
                        <input type="number" min={0} className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-white outline-none text-sm"
                            value={headerRowIndex}
                            onChange={(e) => setHeaderRowIndex(Number(e.target.value))}
                        />
                    </div>
                    <div>
                        <label className="text-[12px] font-black text-zinc-500 uppercase mb-2 block">데이터 시작 행</label>
                        <input type="number" min={0} className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-white outline-none text-sm"
                            value={dataStartRow}
                            onChange={(e) => setDataStartRow(Number(e.target.value))}
                        />
                    </div>
                </div>

                {/* 컬럼 매핑 - 필수 */}
                {sampleHeaders.length > 0 && (
                    <>
                        <div className="mb-5">
                            <label className="text-[12px] font-black text-rose-500 uppercase mb-3 block">필수 컬럼 매핑</label>
                            <div className="space-y-2">
                                {REQUIRED_MAPPING_FIELDS.map(field => (
                                    <div key={field.key} className="flex items-center gap-3">
                                        <span className="text-sm font-bold text-zinc-400 w-36 shrink-0">{field.label}</span>
                                        <select
                                            className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-white outline-none"
                                            value={orderColumns[field.key] ?? ''}
                                            onChange={(e) => setOrderColumns(prev => ({
                                                ...prev,
                                                [field.key]: e.target.value === '' ? undefined : Number(e.target.value)
                                            }))}
                                        >
                                            <option value="">-- 선택 --</option>
                                            {headerOptions.map(opt => (
                                                <option key={opt.index} value={opt.index}>{opt.label}</option>
                                            ))}
                                        </select>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* 컬럼 매핑 - 선택 */}
                        <div className="mb-5">
                            <label className="text-[12px] font-black text-zinc-500 uppercase mb-3 block">선택 컬럼 매핑</label>
                            <div className="space-y-2">
                                {OPTIONAL_MAPPING_FIELDS.map(field => (
                                    <div key={field.key} className="flex items-center gap-3">
                                        <span className="text-sm font-bold text-zinc-500 w-36 shrink-0">{field.label}</span>
                                        <select
                                            className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-white outline-none"
                                            value={orderColumns[field.key] ?? ''}
                                            onChange={(e) => setOrderColumns(prev => ({
                                                ...prev,
                                                [field.key]: e.target.value === '' ? undefined : Number(e.target.value)
                                            }))}
                                        >
                                            <option value="">-- 없음 --</option>
                                            {headerOptions.map(opt => (
                                                <option key={opt.index} value={opt.index}>{opt.label}</option>
                                            ))}
                                        </select>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* 송장 업로드 매핑 */}
                        <div className="mb-5">
                            <label className="flex items-center gap-3 cursor-pointer mb-3">
                                <input type="checkbox" checked={showInvoice} onChange={(e) => setShowInvoice(e.target.checked)}
                                    className="w-4 h-4 rounded border-zinc-700 bg-zinc-950 text-rose-500 focus:ring-rose-500/20" />
                                <span className="text-[12px] font-black text-zinc-500 uppercase">송장 업로드 양식 설정</span>
                            </label>
                            {showInvoice && (
                                <div className="space-y-2 pl-7">
                                    <p className="text-[11px] text-zinc-600">주문서와 동일한 양식에서 송장 관련 열을 선택하세요</p>
                                    {INVOICE_MAPPING_FIELDS.map(field => (
                                        <div key={field.key} className="flex items-center gap-3">
                                            <span className={`text-sm font-bold w-36 shrink-0 ${field.required ? 'text-zinc-400' : 'text-zinc-500'}`}>{field.label}</span>
                                            <select
                                                className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-white outline-none"
                                                value={invoiceColumns[field.key] ?? ''}
                                                onChange={(e) => setInvoiceColumns(prev => ({
                                                    ...prev,
                                                    [field.key]: e.target.value === '' ? undefined : Number(e.target.value)
                                                }))}
                                            >
                                                <option value="">{field.required ? '-- 선택 --' : '-- 없음 --'}</option>
                                                {headerOptions.map(opt => (
                                                    <option key={opt.index} value={opt.index}>{opt.label}</option>
                                                ))}
                                            </select>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* 자동감지 헤더 */}
                        <div className="mb-6">
                            <label className="text-[12px] font-black text-zinc-500 uppercase mb-2 block">자동감지 헤더 키워드</label>
                            <input
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-5 py-3 text-white outline-none text-sm"
                                placeholder="쉼표로 구분 (예: 발주번호, 지마켓주문번호)"
                                value={detectHeaders}
                                onChange={(e) => setDetectHeaders(e.target.value)}
                            />
                            <p className="text-[10px] text-zinc-600 mt-1">파일 업로드 시 이 키워드가 헤더에 있으면 자동으로 이 플랫폼으로 감지됩니다</p>
                        </div>
                    </>
                )}

                {/* 버튼 */}
                <div className="flex gap-4">
                    <button onClick={onCancel}
                        className="flex-1 px-6 py-4 bg-zinc-800 text-zinc-400 font-black rounded-xl hover:bg-zinc-700 transition-all">
                        취소
                    </button>
                    <button onClick={handleSave}
                        disabled={!name.trim() || sampleHeaders.length === 0}
                        className="flex-1 px-6 py-4 bg-rose-500 text-white font-black rounded-xl hover:bg-rose-600 shadow-lg shadow-rose-900/20 transition-all disabled:opacity-30 disabled:cursor-not-allowed">
                        저장
                    </button>
                </div>
            </div>
        </div>
    );
};

// ===== 공급업체 라이브러리 피커 =====
const SupplierPickerDialog: React.FC<{
    suppliers: PricingConfig;
    onSelect: (name: string, config: CompanyConfig) => void;
    onCancel: () => void;
}> = ({ suppliers, onSelect, onCancel }) => {
    const entries = (Object.entries(suppliers) as [string, CompanyConfig][]).sort(([a], [b]) => a.localeCompare(b, 'ko'));
    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl w-full max-w-md shadow-2xl flex flex-col max-h-[70vh]">
                <div className="px-6 pt-5 pb-3 flex items-center justify-between shrink-0">
                    <p className="text-base font-black text-white">라이브러리에서 불러오기</p>
                    <button onClick={onCancel} className="text-zinc-600 hover:text-zinc-400 transition-colors text-xl font-bold">✕</button>
                </div>
                <p className="px-6 pb-3 text-[11px] text-zinc-500 shrink-0">선택하면 현재 사업자에 복사됩니다. 이후 변경은 독립적으로 적용됩니다.</p>
                <div className="overflow-y-auto flex-1 px-4 pb-4 space-y-2">
                    {entries.length === 0 ? (
                        <p className="text-center text-zinc-600 text-sm py-8">라이브러리에 등록된 공급업체가 없습니다</p>
                    ) : entries.map(([name, cfg]) => (
                        <button
                            key={name}
                            onClick={() => onSelect(name, cfg)}
                            className="w-full text-left bg-zinc-950 border border-zinc-800 hover:border-rose-500/40 hover:bg-zinc-900 rounded-xl px-5 py-4 transition-all group"
                        >
                            <div className="flex items-center justify-between">
                                <span className="font-black text-white group-hover:text-rose-400 transition-colors">{name}</span>
                                <span className="text-[11px] text-zinc-600 font-bold">품목 {Object.keys(cfg.products).length}개</span>
                            </div>
                            {(cfg.phone || cfg.bankName) && (
                                <p className="text-[11px] text-zinc-600 mt-1">
                                    {[cfg.phone, cfg.bankName, cfg.accountNumber].filter(Boolean).join(' · ')}
                                </p>
                            )}
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
};

interface PricingEditorProps {
    config: PricingConfig;
    onConfigChange: (newConfig: PricingConfig) => void;
    businessId?: string;
    platformConfigs?: PlatformConfigs;
    onPlatformConfigsChange?: (configs: PlatformConfigs) => void;
    sharedSuppliers?: PricingConfig;
    isLibraryMode?: boolean;
    onSendToLibrary?: (companyName: string, companyConfig: CompanyConfig) => void;
}

const PricingEditor: React.FC<PricingEditorProps> = ({ config, onConfigChange, businessId, platformConfigs = {}, onPlatformConfigsChange, sharedSuppliers, isLibraryMode, onSendToLibrary }) => {
    // 예수금(예치금) 입금내역 — pricingConfig와 분리된 전용 문서에 저장 (덮어쓰기 사고 방지)
    const { deposits: companyDepositsMap, saveDeposits: saveCompanyDeposits } = useCompanyDeposits(businessId);
    const [dialog, setDialog] = useState<DialogType>(null);
    const [expandedCompanies, setExpandedCompanies] = useState<Record<string, boolean>>(() => {
        return Object.keys(config).reduce((acc, key) => ({ ...acc, [key]: true }), {});
    });
    const [platformDialog, setPlatformDialog] = useState<{ editing: string | null } | null>(null);
    const [isPlatformExpanded, setIsPlatformExpanded] = useState(true);
    const [showSupplierPicker, setShowSupplierPicker] = useState(false);

    // 항상 최신 config를 참조하기 위한 ref (렌더 시점에 동기적으로 갱신)
    const configRef = useRef(config);
    configRef.current = config;

    // 이 인스턴스 내부에서만 카드 검색 (다른 PricingEditor 인스턴스와 id 충돌 방지)
    const editorRef = useRef<HTMLDivElement>(null);
    const scrollToCard = useCallback((name: string, delay = 0) => {
        const run = () => editorRef.current?.querySelector<HTMLElement>(`[id="company-card-${name}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        delay > 0 ? setTimeout(run, delay) : run();
    }, []);

    const handleUpdate = useCallback((newConfig: PricingConfig) => onConfigChange(newConfig), [onConfigChange]);

    const handleAddCompany = () => {
        setDialog({
            type: 'prompt',
            message: '새로운 그룹 이름을 지어주세요 🌸',
            placeholder: '예: 고랭지김치',
            onConfirm: (companyName) => {
                if (!companyName) return;
                const cur = configRef.current;
                if (cur[companyName]) {
                    setDialog({ type: 'alert', message: '이미 있는 이름이에요! ✨', onConfirm: () => setDialog(null) });
                    return;
                }
                const newConfig = JSON.parse(JSON.stringify(cur));
                newConfig[companyName] = { phone: '', bankName: '', accountNumber: '', products: { '기본 품목': { displayName: '기본 품목', supplyPrice: 0 } } };
                onConfigChange(newConfig);
                setDialog(null);
            },
            onCancel: () => setDialog(null),
        });
    };

    const handleImportFromLibrary = (name: string, supplierConfig: CompanyConfig) => {
        const cur = configRef.current;
        let finalName = name;
        if (cur[finalName]) {
            let idx = 2;
            while (cur[`${name}_${idx}`]) idx++;
            finalName = `${name}_${idx}`;
        }
        const newConfig = JSON.parse(JSON.stringify(cur));
        const imported = JSON.parse(JSON.stringify(supplierConfig));
        delete imported.deposits; // 예수금은 사업자별 재무기록 — 라이브러리로 옮기지 않음
        newConfig[finalName] = imported;
        onConfigChange(newConfig);
        setExpandedCompanies(prev => ({ ...prev, [finalName]: true }));
        setShowSupplierPicker(false);
        scrollToCard(finalName, 100);
    };

    const handleSendToLibrary = (companyName: string) => {
        const cfg = configRef.current[companyName];
        if (!cfg || !onSendToLibrary) return;
        const alreadyInLibrary = !!sharedSuppliers?.[companyName];
        setDialog({
            type: 'confirm',
            message: alreadyInLibrary
                ? `'${companyName}'가 이미 라이브러리에 있어요. 최신 정보로 덮어쓸까요? 📤`
                : `'${companyName}'를 라이브러리로 보낼까요? 다른 사업자에서도 불러와 쓸 수 있어요 📤`,
            onConfirm: () => {
                const toSend = JSON.parse(JSON.stringify(cfg));
                delete toSend.deposits; // 예수금은 사업자별 재무기록 — 라이브러리에 담지 않음
                onSendToLibrary(companyName, toSend);
                setDialog({ type: 'alert', message: `'${companyName}'를 라이브러리로 보냈어요! ✨`, onConfirm: () => setDialog(null) });
            },
            onCancel: () => setDialog(null),
        });
    };

    const handleDeleteCompany = (companyName: string) => {
        setDialog({
            type: 'confirm',
            message: `정말로 '${companyName}' 그룹을 삭제할까요? 🥺`,
            onConfirm: () => {
                const newConfig = JSON.parse(JSON.stringify(configRef.current));
                delete newConfig[companyName];
                onConfigChange(newConfig);
                setDialog(null);
            },
            onCancel: () => setDialog(null),
        });
    };

    const handleUpdateCompanyName = (oldName: string, newName: string) => {
        if (oldName === newName) return;
        const cur = configRef.current;
        if (cur[newName]) {
            setDialog({ type: 'alert', message: '이미 있는 이름이에요! 🥺', onConfirm: () => setDialog(null) });
            return;
        }
        const newConfig = JSON.parse(JSON.stringify(cur));
        newConfig[newName] = newConfig[oldName];
        delete newConfig[oldName];
        handleUpdate(newConfig);
    };

    const handleUpdatePhone = (companyName: string, phone: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].phone = phone;
        handleUpdate(newConfig);
    };

    const handleUpdateEmail = (companyName: string, email: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].email = email.trim();
        handleUpdate(newConfig);
    };

    const handleUpdateOrderMethod = (companyName: string, method: OrderMethod | '') => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        if (method) newConfig[companyName].orderMethod = method;
        else delete newConfig[companyName].orderMethod;
        handleUpdate(newConfig);
    };

    const handleUpdateInvoiceWaitDays = (companyName: string, days: number) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        if (days > 0 && days !== 2) newConfig[companyName].invoiceWaitDays = days;
        else delete newConfig[companyName].invoiceWaitDays;
        handleUpdate(newConfig);
    };

    const handleUpdateEmailSubject = (companyName: string, subject: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].emailSubject = subject;
        handleUpdate(newConfig);
    };

    const handleUpdateEmailBody = (companyName: string, body: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].emailBody = body;
        handleUpdate(newConfig);
    };

    const handleUpdateBank = (companyName: string, bank: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].bankName = bank;
        handleUpdate(newConfig);
    };

    const handleUpdateAccount = (companyName: string, account: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].accountNumber = account;
        handleUpdate(newConfig);
    };

    const handleUpdateDeliveryMessage = (companyName: string, msg: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        const v = msg.trim();
        if (v) newConfig[companyName].deliveryMessage = v;
        else delete newConfig[companyName].deliveryMessage;
        handleUpdate(newConfig);
    };

    const handleUpdateCourier = (companyName: string, courier: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].courierName = courier;
        handleUpdate(newConfig);
    };

    const handleUpdateAutoConsolidate = (companyName: string, enabled: boolean) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].autoConsolidate = enabled || undefined;
        handleUpdate(newConfig);
    };

    const handleUpdateOrderOptions = (companyName: string, patch: Pick<CompanyConfig, 'groupColIdx' | 'qtyRowMode' | 'mergeSameOrder'>) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        for (const [k, v] of Object.entries(patch)) {
            if (v === undefined) delete newConfig[companyName][k];
            else newConfig[companyName][k] = v;
        }
        handleUpdate(newConfig);
    };

    const handleUpdateDepositDisabled = (companyName: string, disabled: boolean) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].depositDisabled = disabled || undefined;
        handleUpdate(newConfig);
    };

    const handleUpdateShippingSettlementSplit = (companyName: string, enabled: boolean) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].shippingSettlementSplit = enabled || undefined;
        handleUpdate(newConfig);
    };

    const handleUpdateDeadline = (companyName: string, deadline: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].deadline = deadline || undefined;
        handleUpdate(newConfig);
    };

    const handleUpdateKeywords = (companyName: string, keywords: string[]) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].keywords = keywords.length > 0 ? keywords : undefined;
        handleUpdate(newConfig);
    };

    // 예수금 입금내역은 pricingConfig가 아니라 전용 문서(companyDeposits)에 저장한다
    const handleUpdateDeposits = (companyName: string, deposits: CompanyDeposit[]) => {
        saveCompanyDeposits(companyName, deposits);
    };

    const handleUpdateOrderFormHeaders = (companyName: string, headers: string[], fieldMap?: string[]) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].orderFormHeaders = headers.length > 0 ? headers : undefined;
        if (headers.length === 0) {
            newConfig[companyName].orderFormFieldMap = undefined;
        } else if (fieldMap) {
            newConfig[companyName].orderFormFieldMap = fieldMap;
        }
        handleUpdate(newConfig);
    };

    const handleUpdateOrderFormFieldMap = (companyName: string, fieldMap: string[]) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].orderFormFieldMap = fieldMap.length > 0 ? fieldMap : undefined;
        handleUpdate(newConfig);
    };

    const handleUpdateOrderFormFixedValue = (companyName: string, idx: number, value: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        const current: Record<string, string> = { ...(newConfig[companyName].orderFormFixedValues || {}) };
        if (value === '') {
            delete current[String(idx)];
        } else {
            current[String(idx)] = value;
        }
        newConfig[companyName].orderFormFixedValues = Object.keys(current).length > 0 ? current : undefined;
        handleUpdate(newConfig);
    };

    const handleUpdateVendorInvoiceHeaders = (companyName: string, headers: string[], fieldMap?: string[]) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].vendorInvoiceHeaders = headers.length > 0 ? headers : undefined;
        if (headers.length === 0) {
            newConfig[companyName].vendorInvoiceFieldMap = undefined;
        } else if (fieldMap) {
            newConfig[companyName].vendorInvoiceFieldMap = fieldMap;
        }
        handleUpdate(newConfig);
    };

    const handleUpdateVendorInvoiceFieldMap = (companyName: string, fieldMap: string[]) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].vendorInvoiceFieldMap = fieldMap.length > 0 ? fieldMap : undefined;
        handleUpdate(newConfig);
    };

    const handleUpdateVendorInvoiceMatchKey = (companyName: string, matchKey: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newConfig[companyName].vendorInvoiceMatchKey = matchKey === 'orderNumber' ? undefined : matchKey;
        handleUpdate(newConfig);
    };

    const handleBulkAddProducts = (companyName: string, newProducts: ProductPricing[]) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        newProducts.forEach(product => {
            const productKey = product.displayName;
            // 이미 같은 키가 있으면 덮어쓰지 않고 건너뜀 (기존 데이터 보호)
            if (newConfig[companyName].products[productKey]) return;
            newConfig[companyName].products[productKey] = stripUndefined(product);
        });
        onConfigChange(newConfig);
    };

    const handleAddProduct = (companyName: string) => {
        setDialog({
            type: 'prompt',
            message: `'${companyName}'에 추가할 품목 이름을 지어주세요! ✨`,
            placeholder: '예: 배추김치 5kg',
            onConfirm: (displayName) => {
                if (!displayName) return;
                const newConfig = JSON.parse(JSON.stringify(configRef.current));
                const productKey = displayName;
                if (newConfig[companyName].products[productKey]) {
                    setDialog({ type: 'alert', message: `'${displayName}' 키가 이미 존재해요. 다른 이름을 사용해주세요.`, onConfirm: () => setDialog(null) });
                    return;
                }
                newConfig[companyName].products[productKey] = { displayName, supplyPrice: 0 };
                onConfigChange(newConfig);
                setDialog(null);
            },
            onCancel: () => setDialog(null),
        });
    };

    const handleDeleteProduct = (companyName: string, productKey: string) => {
        setDialog({
            type: 'confirm',
            message: `'${productKey}' 품목을 삭제할까요? 🧺`,
            onConfirm: () => {
                const newConfig = JSON.parse(JSON.stringify(configRef.current));
                delete newConfig[companyName].products[productKey];
                onConfigChange(newConfig);
                setDialog(null);
            },
            onCancel: () => setDialog(null),
        });
    };

    const handleBulkDeleteProducts = (companyName: string, productKeys: string[]) => {
        setDialog({
            type: 'confirm',
            message: `선택한 ${productKeys.length}개 품목을 삭제할까요?`,
            onConfirm: () => {
                const newConfig = JSON.parse(JSON.stringify(configRef.current));
                productKeys.forEach(key => { delete newConfig[companyName].products[key]; });
                onConfigChange(newConfig);
                setDialog(null);
            },
            onCancel: () => setDialog(null),
        });
    };

    const handleBulkUpdateKeyword = (companyName: string, productKeys: string[], keyword: string) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        productKeys.forEach(key => {
            if (!newConfig[companyName].products[key]) return;
            if (keyword) newConfig[companyName].products[key].siteProductName = keyword;
            else delete newConfig[companyName].products[key].siteProductName;
        });
        handleUpdate(newConfig);
    };

    const handleUpdateProduct = (companyName: string, productKey: string, newProduct: ProductPricing) => {
        const newConfig = JSON.parse(JSON.stringify(configRef.current));
        const cleanProduct = stripUndefined(newProduct);
        console.log('[품목 저장] splitMode:', cleanProduct.splitMode, '| orderSplitCount:', cleanProduct.orderSplitCount);
        const newProductKey = cleanProduct.displayName;
        if (productKey === newProductKey || productKey.startsWith(newProductKey + '_')) {
            // 키가 같거나 기존 번호 붙은 키면 그대로 유지
            newConfig[companyName].products[productKey] = cleanProduct;
        } else {
            delete newConfig[companyName].products[productKey];
            let finalKey = newProductKey;
            if (newConfig[companyName].products[finalKey]) {
                let idx = 2;
                while (newConfig[companyName].products[`${newProductKey}_${idx}`]) idx++;
                finalKey = `${newProductKey}_${idx}`;
            }
            newConfig[companyName].products[finalKey] = cleanProduct;
        }
        handleUpdate(newConfig);
        setDialog(null);
    };

    const toggleCompany = (companyName: string) => setExpandedCompanies(prev => ({ ...prev, [companyName]: !prev[companyName] }));
    const expandAll = () => setExpandedCompanies(Object.keys(config).reduce((acc, key) => ({ ...acc, [key]: true }), {}));
    const collapseAll = () => setExpandedCompanies(Object.keys(config).reduce((acc, key) => ({ ...acc, [key]: false }), {}));

    const handleSavePlatform = (platformConfig: PlatformConfig) => {
        const newConfigs = { ...platformConfigs, [platformConfig.name]: platformConfig };
        // 편집 시 이름이 바뀌었으면 이전 키 삭제
        if (platformDialog?.editing && platformDialog.editing !== platformConfig.name) {
            delete newConfigs[platformDialog.editing];
        }
        onPlatformConfigsChange?.(newConfigs);
        setPlatformDialog(null);
    };

    const handleDeletePlatform = (platformName: string) => {
        setDialog({
            type: 'confirm',
            message: `'${platformName}' 플랫폼 설정을 삭제할까요?`,
            onConfirm: () => {
                const newConfigs = { ...platformConfigs };
                delete newConfigs[platformName];
                onPlatformConfigsChange?.(newConfigs);
                setDialog(null);
            },
            onCancel: () => setDialog(null),
        });
    };

    return (
        <div ref={editorRef} className="space-y-8 pb-16">
            {/* ===== 플랫폼 관리 섹션 (라이브러리 모드에서는 숨김) ===== */}
            {!isLibraryMode && <div className="bg-zinc-900 rounded-[2.5rem] shadow-2xl border border-zinc-800 overflow-hidden">
                <div
                    className="flex justify-between items-center p-6 cursor-pointer hover:bg-zinc-800/40 transition-all"
                    onClick={() => setIsPlatformExpanded(!isPlatformExpanded)}
                >
                    <h3 className="font-black text-xl text-indigo-400 flex items-center gap-4">
                        <span className="bg-zinc-950 p-3 rounded-full shadow-inner border border-zinc-800 text-base">🌐</span>
                        플랫폼 관리
                        <span className="text-sm text-zinc-600 font-bold">{Object.keys(platformConfigs).length}개</span>
                    </h3>
                    <div className="flex items-center gap-3">
                        <button
                            onClick={(e) => { e.stopPropagation(); setPlatformDialog({ editing: null }); }}
                            className="flex items-center gap-2 bg-indigo-500 text-white font-black py-2 px-5 rounded-xl hover:bg-indigo-600 transition-all shadow-lg text-sm"
                        >
                            <PlusCircleIcon className="w-4 h-4" />
                            <span>플랫폼 추가</span>
                        </button>
                        {isPlatformExpanded ? <ChevronUpIcon className="w-6 h-6 text-zinc-600" /> : <ChevronDownIcon className="w-6 h-6 text-zinc-600" />}
                    </div>
                </div>
                {isPlatformExpanded && Object.keys(platformConfigs).length > 0 && (
                    <div className="px-8 pb-8 space-y-3 animate-fade-in">
                        {(Object.entries(platformConfigs) as [string, PlatformConfig][]).map(([key, pc]) => (
                            <div key={key} className="flex items-center justify-between bg-zinc-950 px-5 py-4 rounded-xl border border-zinc-800">
                                <div className="flex items-center gap-4">
                                    <span className="text-base font-black text-white">{pc.name}</span>
                                    <span className="text-[10px] text-zinc-600 font-bold">
                                        헤더: {pc.sampleHeaders?.slice(0, 4).join(', ')}{(pc.sampleHeaders?.length || 0) > 4 ? '...' : ''}
                                    </span>
                                    {pc.invoiceColumns && (
                                        <span className="text-[10px] text-indigo-400 font-bold bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/20">송장 설정됨</span>
                                    )}
                                </div>
                                <div className="flex items-center gap-3">
                                    <button
                                        onClick={() => setPlatformDialog({ editing: key })}
                                        className="text-indigo-400 hover:text-indigo-300 font-black text-[11px] underline underline-offset-2"
                                    >
                                        편집
                                    </button>
                                    <button
                                        onClick={() => handleDeletePlatform(key)}
                                        className="text-zinc-700 hover:text-red-500 transition-colors"
                                    >
                                        <TrashIcon className="w-4 h-4" />
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
                {isPlatformExpanded && Object.keys(platformConfigs).length === 0 && (
                    <div className="px-8 pb-8 animate-fade-in">
                        <div className="text-center py-8 bg-zinc-950 border border-dashed border-zinc-800 rounded-2xl">
                            <p className="text-sm font-bold text-zinc-600">등록된 플랫폼이 없습니다</p>
                            <p className="text-[11px] text-zinc-700 mt-1">쿠팡 외 플랫폼(지마켓, 스마트스토어, 톡딜 등)을 추가해보세요</p>
                        </div>
                    </div>
                )}
            </div>}

            <div className="bg-zinc-900/50 px-4 py-3 rounded-2xl flex flex-wrap items-center justify-between gap-3 border border-zinc-800 shadow-2xl backdrop-blur-sm">
                <div className="flex gap-2">
                    <button onClick={expandAll} className="p-2.5 bg-zinc-800 hover:bg-zinc-700 rounded-xl text-zinc-500 transition-all border border-zinc-700"><ArrowsPointingOutIcon className="w-4 h-4" /></button>
                    <button onClick={collapseAll} className="p-2.5 bg-zinc-800 hover:bg-zinc-700 rounded-xl text-zinc-500 transition-all border border-zinc-700"><ArrowsPointingInIcon className="w-4 h-4" /></button>
                </div>
                <div className="flex items-center gap-2">
                    {!isLibraryMode && sharedSuppliers && Object.keys(sharedSuppliers).length > 0 && (
                        <button
                            onClick={() => setShowSupplierPicker(true)}
                            className="flex items-center gap-2 bg-indigo-500/80 text-white font-black py-2 px-4 rounded-xl hover:bg-indigo-500 transition-all text-xs"
                        >
                            <span>📥</span><span>라이브러리에서 불러오기</span>
                        </button>
                    )}
                    <button onClick={handleAddCompany} className="flex items-center gap-2 bg-zinc-700 text-white font-black py-2 px-5 rounded-xl hover:bg-zinc-600 transition-all text-xs">
                        <PlusCircleIcon className="w-4 h-4" /><span>새 그룹</span>
                    </button>
                </div>
            </div>

            <div className="flex flex-col gap-3">
                <div className="flex items-center gap-4 px-2 text-sm font-black text-zinc-500">
                    <span>그룹 <span className="text-rose-500">{Object.keys(config).length}</span>개</span>
                    <span className="text-zinc-800">|</span>
                    <span>품목 <span className="text-rose-500">{Object.values(config).reduce((sum: number, c: CompanyConfig) => sum + Object.keys(c.products).length, 0)}</span>건</span>
                </div>
                {Object.keys(config).length > 0 && (
                    <div className="flex flex-wrap gap-1.5 px-2">
                        {Object.keys(config).sort((a, b) => a.localeCompare(b, 'ko')).map(name => (
                            <button
                                key={name}
                                onClick={() => {
                                    if (expandedCompanies[name] === false) {
                                        setExpandedCompanies(prev => ({ ...prev, [name]: true }));
                                        scrollToCard(name, 50);
                                    } else {
                                        scrollToCard(name);
                                    }
                                }}
                                className="px-3 py-1 text-[11px] font-black rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-rose-400 hover:border-rose-500/30 transition-all"
                            >
                                {name}
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {Object.keys(config).length === 0 ? (
                <div className="text-center py-24 bg-zinc-900/20 border-2 border-dashed border-zinc-800 rounded-[3rem]">
                    <div className="bg-zinc-800 w-24 h-24 rounded-full flex items-center justify-center mx-auto mb-8 shadow-inner border border-zinc-700">
                        <BuildingStorefrontIcon className="w-12 h-12 text-zinc-700" />
                    </div>
                    <p className="text-2xl font-black text-zinc-600">등록된 그룹 업체가 없습니다 🥺</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 gap-8">
                    {Object.entries(config).sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([companyName, companyConfig]) => (
                        <CompanyCard
                            key={companyName}
                            companyName={companyName}
                            companyConfig={companyConfig}
                            isExpanded={expandedCompanies[companyName] ?? true}
                            onToggle={() => toggleCompany(companyName)}
                            onDeleteCompany={() => handleDeleteCompany(companyName)}
                            onSendToLibrary={onSendToLibrary ? () => handleSendToLibrary(companyName) : undefined}
                            onUpdateCompanyName={(newName) => handleUpdateCompanyName(companyName, newName)}
                            onUpdatePhone={(phone) => handleUpdatePhone(companyName, phone)}
                            onUpdateEmail={(email) => handleUpdateEmail(companyName, email)}
                            onUpdateOrderMethod={(method) => handleUpdateOrderMethod(companyName, method)}
                            onUpdateInvoiceWaitDays={(days) => handleUpdateInvoiceWaitDays(companyName, days)}
                            onUpdateEmailSubject={(subject) => handleUpdateEmailSubject(companyName, subject)}
                            onUpdateEmailBody={(body) => handleUpdateEmailBody(companyName, body)}
                            onUpdateBank={(bank) => handleUpdateBank(companyName, bank)}
                            onUpdateAccount={(account) => handleUpdateAccount(companyName, account)}
                            onUpdateCourier={(courier) => handleUpdateCourier(companyName, courier)}
                            onUpdateDeliveryMessage={(msg) => handleUpdateDeliveryMessage(companyName, msg)}
                            onUpdateDeadline={(deadline) => handleUpdateDeadline(companyName, deadline)}
                            onUpdateAutoConsolidate={(enabled) => handleUpdateAutoConsolidate(companyName, enabled)}
                            onUpdateShippingSettlementSplit={(enabled) => handleUpdateShippingSettlementSplit(companyName, enabled)}
                            onUpdateOrderOptions={(patch) => handleUpdateOrderOptions(companyName, patch)}
                            onUpdateKeywords={(keywords) => handleUpdateKeywords(companyName, keywords)}
                            deposits={companyDepositsMap[companyName] ?? (companyConfig as CompanyConfig)?.deposits ?? []}
                            showDeposits={!isLibraryMode}
                            onUpdateDeposits={(deposits) => handleUpdateDeposits(companyName, deposits)}
                            onUpdateDepositDisabled={(disabled) => handleUpdateDepositDisabled(companyName, disabled)}
                            onUpdateOrderFormHeaders={(headers, fieldMap) => handleUpdateOrderFormHeaders(companyName, headers, fieldMap)}
                            onUpdateOrderFormFieldMap={(fieldMap) => handleUpdateOrderFormFieldMap(companyName, fieldMap)}
                            onUpdateOrderFormFixedValue={(idx, value) => handleUpdateOrderFormFixedValue(companyName, idx, value)}
                            onUpdateVendorInvoiceHeaders={(headers, fieldMap) => handleUpdateVendorInvoiceHeaders(companyName, headers, fieldMap)}
                            onUpdateVendorInvoiceFieldMap={(fieldMap) => handleUpdateVendorInvoiceFieldMap(companyName, fieldMap)}
                            onUpdateVendorInvoiceMatchKey={(matchKey) => handleUpdateVendorInvoiceMatchKey(companyName, matchKey)}
                            onAddProduct={() => handleAddProduct(companyName)}
                            onBulkAddProducts={(products) => handleBulkAddProducts(companyName, products)}
                            onDeleteProduct={(productKey) => handleDeleteProduct(companyName, productKey)}
                            onBulkDeleteProducts={(productKeys) => handleBulkDeleteProducts(companyName, productKeys)}
                            onOpenProductEditor={(productKey, product) => setDialog({
                                type: 'productEditor',
                                message: '품목 정보 수정 ✍️',
                                companyName,
                                productKey,
                                product: { ...product },
                                onConfirm: (originalProductKey, newProduct) => {
                                    handleUpdateProduct(companyName, originalProductKey, newProduct);
                                },
                                onCancel: () => setDialog(null)
                            })}
                            onBulkUpdateKeyword={(productKeys, keyword) => handleBulkUpdateKeyword(companyName, productKeys, keyword)}
                            onUpdateProduct={(productKey, product) => handleUpdateProduct(companyName, productKey, product)}
                        />
                    ))}
                </div>
            )}

            {dialog && <Dialog dialog={dialog} setDialog={setDialog} />}
            {!isLibraryMode && platformDialog && (
                <PlatformConfigDialog
                    initial={platformDialog.editing ? platformConfigs[platformDialog.editing] : null}
                    onSave={handleSavePlatform}
                    onCancel={() => setPlatformDialog(null)}
                />
            )}
            {showSupplierPicker && sharedSuppliers && (
                <SupplierPickerDialog
                    suppliers={sharedSuppliers}
                    onSelect={handleImportFromLibrary}
                    onCancel={() => setShowSupplierPicker(false)}
                />
            )}

            {/* 맨 위로 가기 버튼 */}
            <button
                onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                className="fixed bottom-8 right-8 p-4 bg-rose-500 hover:bg-rose-600 text-white rounded-full shadow-2xl transition-all hover:scale-110 z-50 border-2 border-rose-400/30"
                aria-label="맨 위로"
            >
                <ChevronUpIcon className="w-6 h-6" />
            </button>
        </div>
    );
};

// 업체 예수금(예치금) 입금 내역 편집 — 여기 입력한 날짜부터 정산 총합계가 잔액에서 차감된다
const DepositSection: React.FC<{ deposits: CompanyDeposit[]; onChange: (d: CompanyDeposit[]) => void; disabled: boolean; onToggleDisabled: (disabled: boolean) => void }> = ({ deposits, onChange, disabled, onToggleDisabled }) => {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<{ date: string; amount: string; memo: string }>({
        date: new Date().toLocaleDateString('en-CA'), amount: '', memo: '',
    });
    const sorted = [...deposits].sort((a, b) => a.date.localeCompare(b.date));
    const total = deposits.reduce((s, d) => s + (Number(d.amount) || 0), 0);

    const addRow = () => {
        const amount = parseInt(draft.amount, 10);
        if (!draft.date || isNaN(amount) || amount === 0) return;
        onChange([...deposits, { id: `dep-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, date: draft.date, amount, memo: draft.memo.trim() || undefined }]);
        setDraft(d => ({ ...d, amount: '', memo: '' }));
    };
    const removeRow = (id: string) => onChange(deposits.filter(d => d.id !== id));
    const patchRow = (id: string, patch: Partial<CompanyDeposit>) =>
        onChange(deposits.map(d => d.id === id ? { ...d, ...patch } : d));

    return (
        <div className="bg-zinc-950 rounded-xl border border-zinc-800 shadow-inner overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-3 cursor-pointer hover:bg-zinc-900/40 transition-all" onClick={() => setOpen(o => !o)}>
                <div className="flex items-center gap-3">
                    <span className="text-lg">💰</span>
                    <span className="text-[12px] font-black text-zinc-400 uppercase tracking-wide">예수금 (예치금)</span>
                    <span className="text-[10px] text-zinc-600">{disabled ? '사용 안 함 — 정산요약에 표시·차감하지 않음' : '입금일부터 정산 총합계가 잔액에서 차감'}</span>
                </div>
                <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] font-black text-zinc-400 cursor-pointer select-none" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" checked={disabled} onChange={e => onToggleDisabled(e.target.checked)} className="accent-rose-500" />
                        사용 안 함
                    </label>
                    {!disabled && deposits.length > 0 && <span className="text-[11px] font-black text-emerald-400 tabular-nums">총 {total.toLocaleString()}원 · {deposits.length}건</span>}
                    <ChevronDownIcon className={`w-4 h-4 text-zinc-600 transition-transform ${open ? 'rotate-180' : ''}`} />
                </div>
            </div>
            {open && (
                <div className="px-5 pb-4 pt-1 space-y-2 animate-fade-in">
                    {sorted.map(d => (
                        <div key={d.id} className="flex items-center gap-2">
                            <input type="date" value={d.date} onChange={e => patchRow(d.id, { date: e.target.value })}
                                className="bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[12px] font-bold text-zinc-300 focus:outline-none focus:border-zinc-600" />
                            <input type="number" value={d.amount} onChange={e => patchRow(d.id, { amount: parseInt(e.target.value, 10) || 0 })}
                                className="w-28 bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[12px] font-bold text-emerald-400 text-right tabular-nums focus:outline-none focus:border-zinc-600" />
                            <span className="text-[11px] text-zinc-600">원</span>
                            <input type="text" value={d.memo || ''} onChange={e => patchRow(d.id, { memo: e.target.value || undefined })} placeholder="메모"
                                className="flex-1 min-w-0 bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[12px] font-bold text-zinc-400 focus:outline-none focus:border-zinc-600" />
                            <button onClick={() => removeRow(d.id)} className="p-1 text-zinc-700 hover:text-rose-500 transition-colors shrink-0"><TrashIcon className="w-4 h-4" /></button>
                        </div>
                    ))}
                    <div className="flex items-center gap-2 pt-2 border-t border-zinc-800/60">
                        <input type="date" value={draft.date} onChange={e => setDraft(d => ({ ...d, date: e.target.value }))}
                            className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-[12px] font-bold text-zinc-300 focus:outline-none focus:border-rose-500/50" />
                        <input type="number" value={draft.amount} onChange={e => setDraft(d => ({ ...d, amount: e.target.value }))} placeholder="입금액"
                            onKeyDown={e => { if (e.key === 'Enter') addRow(); }}
                            className="w-28 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-[12px] font-bold text-emerald-400 text-right tabular-nums focus:outline-none focus:border-rose-500/50" />
                        <span className="text-[11px] text-zinc-600">원</span>
                        <input type="text" value={draft.memo} onChange={e => setDraft(d => ({ ...d, memo: e.target.value }))} placeholder="메모 (선택)"
                            onKeyDown={e => { if (e.key === 'Enter') addRow(); }}
                            className="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-[12px] font-bold text-zinc-400 focus:outline-none focus:border-rose-500/50" />
                        <button onClick={addRow} className="p-1 text-emerald-500 hover:text-emerald-400 transition-colors shrink-0"><PlusCircleIcon className="w-5 h-5" /></button>
                    </div>
                    <p className="text-[10px] text-zinc-600 leading-relaxed">
                        마이너스 금액을 넣으면 차감 조정이 됩니다. 잔액은 정산요약을 "기록"할 때마다 갱신되고, 매출현황 &gt; 업체별정산에서 날짜별로 확인·수정할 수 있습니다.
                    </p>
                </div>
            )}
        </div>
    );
};

const CompanyCard: React.FC<{
    companyName: string;
    companyConfig: CompanyConfig;
    isExpanded: boolean;
    onToggle: () => void;
    onDeleteCompany: () => void;
    onSendToLibrary?: () => void;
    onUpdateCompanyName: (newName: string) => void;
    onUpdatePhone: (phone: string) => void;
    onUpdateEmail: (email: string) => void;
    onUpdateOrderMethod: (method: OrderMethod | '') => void;
    onUpdateInvoiceWaitDays: (days: number) => void;
    onUpdateEmailSubject: (subject: string) => void;
    onUpdateEmailBody: (body: string) => void;
    onUpdateBank: (bank: string) => void;
    onUpdateAccount: (account: string) => void;
    onUpdateCourier: (courier: string) => void;
    onUpdateDeliveryMessage: (msg: string) => void;
    onUpdateDeadline: (deadline: string) => void;
    onUpdateAutoConsolidate: (enabled: boolean) => void;
    onUpdateShippingSettlementSplit: (enabled: boolean) => void;
    onUpdateOrderOptions: (patch: Pick<CompanyConfig, 'groupColIdx' | 'qtyRowMode' | 'mergeSameOrder'>) => void;
    onUpdateKeywords: (keywords: string[]) => void;
    deposits: CompanyDeposit[];
    showDeposits: boolean;
    onUpdateDeposits: (deposits: CompanyDeposit[]) => void;
    onUpdateDepositDisabled: (disabled: boolean) => void;
    onUpdateOrderFormHeaders: (headers: string[], fieldMap?: string[]) => void;
    onUpdateOrderFormFieldMap: (fieldMap: string[]) => void;
    onUpdateOrderFormFixedValue: (idx: number, value: string) => void;
    onUpdateVendorInvoiceHeaders: (headers: string[], fieldMap?: string[]) => void;
    onUpdateVendorInvoiceFieldMap: (fieldMap: string[]) => void;
    onUpdateVendorInvoiceMatchKey: (matchKey: string) => void;
    onAddProduct: () => void;
    onBulkAddProducts: (products: ProductPricing[]) => void;
    onDeleteProduct: (productKey: string) => void;
    onBulkDeleteProducts: (productKeys: string[]) => void;
    onOpenProductEditor: (productKey: string, product: ProductPricing) => void;
    onBulkUpdateKeyword: (productKeys: string[], keyword: string) => void;
    onUpdateProduct: (productKey: string, product: ProductPricing) => void;
}> = React.memo(({ companyName, companyConfig, isExpanded, onToggle, ...props }) => {
    const [orderFormOpen, setOrderFormOpen] = useState(false);
    const [invoiceFormOpen, setInvoiceFormOpen] = useState(false);
    return (
        <div id={`company-card-${companyName}`} className="bg-zinc-900 rounded-[2.5rem] shadow-2xl border border-zinc-800 overflow-hidden group scroll-mt-4">
            <div className="flex items-center p-8 cursor-pointer hover:bg-zinc-800/40 transition-all" onClick={onToggle}>
                <div className="flex-grow flex items-center gap-6">
                    <div className="bg-zinc-950 p-4 rounded-2xl shadow-inner border border-zinc-800 group-hover:scale-110 transition-transform">
                        <BuildingStorefrontIcon className="w-8 h-8 text-rose-500" />
                    </div>
                    <div className="flex flex-col">
                        <EditableField
                            value={companyName}
                            onSave={props.onUpdateCompanyName}
                            className="text-2xl font-black text-white bg-transparent border-none focus:ring-2 focus:ring-rose-500/20 rounded-lg px-2"
                        />
                        <span className="text-zinc-500 font-black text-[10px] px-2 tracking-tight uppercase">Settings</span>
                    </div>
                </div>
                <div className="flex items-center gap-5">
                    {props.onSendToLibrary && (
                        <button
                            onClick={(e) => { e.stopPropagation(); props.onSendToLibrary!(); }}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-[11px] font-black border border-indigo-500/30 text-indigo-400 hover:bg-indigo-500/10 hover:border-indigo-500/50 transition-all"
                            title="라이브러리로 보내기"
                        >
                            <span>📤</span><span>라이브러리로 보내기</span>
                        </button>
                    )}
                    <button onClick={(e) => { e.stopPropagation(); props.onDeleteCompany(); }} className="p-3 text-zinc-700 hover:text-red-500 hover:bg-zinc-800 rounded-full transition-all"><TrashIcon className="w-6 h-6" /></button>
                    <div className={`p-1.5 text-zinc-700 transition-transform duration-500 ${isExpanded ? 'rotate-180' : 'rotate-0'}`}><ChevronDownIcon className="w-8 h-8" /></div>
                </div>
            </div>
            {isExpanded && (
                <div className="px-6 pb-4 pt-0 space-y-2 animate-fade-in bg-gradient-to-b from-transparent to-rose-950/5">
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
                        <div className="flex items-center gap-3 bg-zinc-950 px-4 py-3 rounded-xl border border-zinc-800 shadow-inner">
                            <PhoneIcon className="w-4 h-4 text-zinc-600 shrink-0" />
                            <EditableField
                                value={companyConfig.phone || ''}
                                onSave={props.onUpdatePhone}
                                placeholder="연락처"
                                className="text-sm font-bold text-zinc-400 focus:outline-none w-full"
                            />
                        </div>
                        <div className="flex items-center gap-3 bg-zinc-950 px-4 py-3 rounded-xl border border-zinc-800 shadow-inner">
                            <span className="text-sm shrink-0">✉️</span>
                            <EditableField
                                value={companyConfig.email || ''}
                                onSave={props.onUpdateEmail}
                                placeholder="발주서 메일주소"
                                className="text-sm font-bold text-zinc-400 focus:outline-none w-full"
                            />
                        </div>
                        <div className="flex items-center gap-3 bg-zinc-950 px-4 py-3 rounded-xl border border-zinc-800 shadow-inner" title="발주방식 — 주문서 패널에서 업체를 이 기준으로 묶어 보여줍니다">
                            <span className="text-sm shrink-0">📮</span>
                            <select
                                value={getOrderMethod(companyConfig) ?? ''}
                                onChange={(e) => props.onUpdateOrderMethod(e.target.value as OrderMethod | '')}
                                className="bg-transparent text-sm font-bold text-zinc-400 focus:outline-none w-full"
                            >
                                {/* 정한 값이 없고 이메일도 없을 때만 보이는 자리 표시 (고를 수는 없음) */}
                                {!getOrderMethod(companyConfig) && <option value="" disabled>발주방식 미지정</option>}
                                {ORDER_METHODS.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
                            </select>
                        </div>
                        <div className="flex items-center gap-3 bg-zinc-950 px-4 py-3 rounded-xl border border-zinc-800 shadow-inner" title="발주하고 영업일로 이만큼 지나도 송장이 없으면 주문서 패널 맨 위에 빨간색으로 알려 줍니다 (주말·공휴일 뺌)">
                            <span className="text-sm shrink-0">🚚</span>
                            <span className="text-sm font-bold text-zinc-500 shrink-0">송장 기다림</span>
                            <select
                                value={companyConfig.invoiceWaitDays ?? 2}
                                onChange={(e) => props.onUpdateInvoiceWaitDays(Number(e.target.value))}
                                className="bg-transparent text-sm font-bold text-zinc-400 focus:outline-none w-full"
                            >
                                {[1, 2, 3, 4, 5, 7].map(d => <option key={d} value={d}>영업일 {d}일</option>)}
                            </select>
                        </div>
                        <div className="flex items-center gap-3 bg-zinc-950 px-4 py-3 rounded-xl border border-zinc-800 shadow-inner">
                            <span className="text-sm shrink-0">🏦</span>
                            <EditableField
                                value={companyConfig.bankName || ''}
                                onSave={props.onUpdateBank}
                                placeholder="은행명"
                                className="text-sm font-bold text-zinc-400 focus:outline-none w-full"
                            />
                        </div>
                        <div className="flex items-center gap-3 bg-zinc-950 px-4 py-3 rounded-xl border border-zinc-800 shadow-inner">
                            <span className="text-sm shrink-0">💳</span>
                            <EditableField
                                value={companyConfig.accountNumber || ''}
                                onSave={props.onUpdateAccount}
                                placeholder="계좌번호"
                                className="text-sm font-bold text-zinc-400 focus:outline-none w-full"
                            />
                        </div>
                        <div className="flex items-center gap-3 bg-zinc-950 px-4 py-3 rounded-xl border border-rose-500/30 shadow-inner">
                            <span className="text-sm shrink-0">⏰</span>
                            <EditableField
                                value={companyConfig.deadline || ''}
                                onSave={props.onUpdateDeadline}
                                placeholder="마감 (예: 09:00)"
                                className="text-sm font-bold text-rose-400 focus:outline-none w-full"
                            />
                        </div>
                    </div>
                    <MailTemplateSection
                        subject={companyConfig.emailSubject || ''}
                        body={companyConfig.emailBody || ''}
                        onUpdateSubject={props.onUpdateEmailSubject}
                        onUpdateBody={props.onUpdateEmailBody}
                    />
                    <div className="flex items-center gap-4 bg-zinc-950 px-4 py-2 rounded-xl border border-zinc-800 shadow-inner">
                        <span className="text-lg">📦</span>
                        <EditableField
                            value={companyConfig.courierName || ''}
                            onSave={props.onUpdateCourier}
                            placeholder="택배사명 (예: 롯데택배, CJ대한통운, 우체국)"
                            className="text-sm font-bold text-zinc-400 focus:outline-none"
                        />
                    </div>
                    <div className="flex items-center gap-4 bg-zinc-950 px-4 py-2 rounded-xl border border-zinc-800 shadow-inner" title="적어 두면 발주서 만들 때 배송메시지 열이 고객 메시지 대신 이 문구로 채워집니다 (비우면 고객 메시지 그대로)">
                        <span className="text-lg">💬</span>
                        <EditableField
                            value={companyConfig.deliveryMessage || ''}
                            onSave={props.onUpdateDeliveryMessage}
                            placeholder="배송메시지 (적으면 발주서에 이 문구로, 비우면 고객 메시지 그대로)"
                            className="text-sm font-bold text-zinc-400 focus:outline-none w-full"
                        />
                    </div>
                    <div className="flex items-center gap-4 bg-zinc-950 px-4 py-2 rounded-xl border border-zinc-800 shadow-inner">
                        <label className="flex items-center gap-3 cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={companyConfig.autoConsolidate ?? false}
                                onChange={(e) => props.onUpdateAutoConsolidate(e.target.checked)}
                                className="w-4 h-4 rounded border-zinc-700 bg-zinc-950 text-rose-500 focus:ring-rose-500/20"
                            />
                            <span className="text-sm font-bold text-zinc-400">주문 자동 합산</span>
                        </label>
                        <p className="text-[13px] text-zinc-400 leading-relaxed">
                            고객이 같은 단위를 여러개 샀을 경우 하나로 합산해서 묶음배송
                            · ex) 1kg 4개 구매 → 4kg 1개로 합산
                        </p>
                    </div>
                    <div className="flex items-center gap-4 bg-zinc-950 px-4 py-2 rounded-xl border border-zinc-800 shadow-inner">
                        <label className="flex items-center gap-3 cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={companyConfig.shippingSettlementSplit ?? false}
                                onChange={(e) => props.onUpdateShippingSettlementSplit(e.target.checked)}
                                className="w-4 h-4 rounded border-zinc-700 bg-zinc-950 text-rose-500 focus:ring-rose-500/20"
                            />
                            <span className="text-sm font-bold text-zinc-400">배송지정산분리</span>
                        </label>
                        <p className="text-[13px] text-zinc-400 leading-relaxed">
                            정산요약을 품목구매(공급가)와 택배(배송비)로 나눠서 표시
                            · 택배 수량은 자동합산 이후 실제 발송 박스 수 기준
                        </p>
                    </div>
                    <div className="bg-zinc-950 px-4 py-3 rounded-xl border border-zinc-800 shadow-inner flex flex-col gap-2.5 max-w-md">
                        <span className="text-[12px] font-black text-zinc-500 uppercase tracking-wide">발주서 생성 방식</span>
                        <label className="flex items-center gap-3 text-sm font-bold text-zinc-400">
                            <span className="w-24 shrink-0">매칭 열</span>
                            <select
                                value={companyConfig.groupColIdx ?? DEFAULT_GROUP_COL_IDX}
                                onChange={(e) => {
                                    const v = Number(e.target.value);
                                    props.onUpdateOrderOptions({ groupColIdx: v === DEFAULT_GROUP_COL_IDX ? undefined : v });
                                }}
                                className="bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-white text-sm"
                            >
                                {Array.from({ length: 52 }, (_, i) => (
                                    <option key={i} value={i}>{colIdxToLetter(i)}열{i === DEFAULT_GROUP_COL_IDX ? ' (등록상품명·기본)' : ''}</option>
                                ))}
                            </select>
                        </label>
                        <p className="text-[11px] text-zinc-500 -mt-1.5 pl-[108px]">
                            마스터발주서의 이 열에 아래 등록상품명이 들어 있으면 이 업체 주문. K열이 아니면 '포함'으로 찾음
                        </p>
                        <div className="flex items-start gap-3 text-sm font-bold text-zinc-400">
                            <span className="w-24 shrink-0 pt-0.5">구매수 2개 이상</span>
                            <div className={`flex flex-col gap-1 ${companyConfig.mergeSameOrder ? 'opacity-40' : ''}`}>
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                        type="radio"
                                        disabled={!!companyConfig.mergeSameOrder}
                                        checked={(companyConfig.qtyRowMode ?? 'split') === 'split'}
                                        onChange={() => props.onUpdateOrderOptions({ qtyRowMode: undefined })}
                                    />
                                    행 나누기 <span className="text-[11px] text-zinc-500 font-normal">2개 → 2행(각 1개)</span>
                                </label>
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                        type="radio"
                                        disabled={!!companyConfig.mergeSameOrder}
                                        checked={companyConfig.qtyRowMode === 'merge'}
                                        onChange={() => props.onUpdateOrderOptions({ qtyRowMode: 'merge' })}
                                    />
                                    행 합치기 <span className="text-[11px] text-zinc-500 font-normal">2개 → 1행, 품목명 '여성용 2개', 수량 1</span>
                                </label>
                            </div>
                        </div>
                        <label className="flex items-start gap-3 text-sm font-bold text-zinc-400 cursor-pointer">
                            <span className="w-24 shrink-0">주문번호 합치기</span>
                            <input
                                type="checkbox"
                                checked={!!companyConfig.mergeSameOrder}
                                onChange={(e) => props.onUpdateOrderOptions({ mergeSameOrder: e.target.checked || undefined })}
                                className="w-4 h-4 mt-0.5 rounded border-zinc-700 bg-zinc-950 text-rose-500"
                            />
                            <span className="text-[11px] text-zinc-500 font-normal leading-relaxed">
                                같은 주문번호는 1행으로 · 품목명에 "남성용 1개, 여성용 4개"처럼 적고 수량은 1 · 켜면 위 행 나누기/합치기는 무시
                            </span>
                        </label>
                        <p className="text-[11px] text-zinc-600">합치기의 수량 칸 1 = 박스 수 · 발주서에 수량 칸이 없는 양식은 합치기를 켜도 행 나누기로 만듦</p>
                    </div>
                    <div className="bg-zinc-950 px-4 py-2 rounded-xl border border-zinc-800 shadow-inner">
                        <div className="flex items-center gap-3">
                            <span className="text-[12px] font-black text-zinc-500 uppercase tracking-wide">등록상품명</span>
                            <span className="text-[10px] text-zinc-700">(엑셀 그룹컬럼 매칭용, 쉼표로 구분)</span>
                        </div>
                        <EditableField
                            value={(companyConfig.keywords || []).join(', ')}
                            onSave={(val) => {
                                const keywords = val.split(',').map(s => s.trim()).filter(Boolean);
                                props.onUpdateKeywords(keywords);
                            }}
                            placeholder="예: 총각김치, 포기김치, 배추김치"
                            className="text-sm font-bold text-zinc-400 focus:outline-none w-full"
                        />
                    </div>
                    {props.showDeposits && <DepositSection deposits={props.deposits} onChange={props.onUpdateDeposits} disabled={!!companyConfig.depositDisabled} onToggleDisabled={props.onUpdateDepositDisabled} />}
                    <div className="bg-zinc-950 rounded-xl border border-zinc-800 shadow-inner overflow-hidden">
                        <div className="flex items-center gap-3 px-5 py-3 cursor-pointer hover:bg-zinc-900/40 transition-all" onClick={() => setOrderFormOpen(o => !o)}>
                            <span className="text-lg">📋</span>
                            <span className="text-[12px] font-black text-zinc-500 uppercase tracking-wide">발주서 양식</span>
                            <div className="ml-auto flex items-center gap-2" onClick={e => e.stopPropagation()}>
                                {companyConfig.orderFormHeaders && companyConfig.orderFormHeaders.length > 0 && (
                                    <button
                                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-black border border-zinc-700 text-zinc-500 hover:border-red-500/40 hover:text-red-400 transition-all"
                                        onClick={() => {
                                            props.onUpdateOrderFormHeaders([], []);
                                        }}
                                    >
                                        <TrashIcon className="w-3 h-3" />
                                        <span>초기화</span>
                                    </button>
                                )}
                                <label className="flex items-center gap-1.5 cursor-pointer px-3 py-1.5 rounded-lg text-[10px] font-black border border-zinc-700 text-zinc-500 hover:border-amber-500/40 hover:text-amber-400 transition-all">
                                    <DocumentArrowUpIcon className="w-3.5 h-3.5" />
                                    <span>파일에서 읽기</span>
                                    <input type="file" className="sr-only" accept=".xlsx,.xls" onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        if (!file) return;
                                        const reader = new FileReader();
                                        reader.onload = (ev) => {
                                            try {
                                                const data = new Uint8Array(ev.target?.result as ArrayBuffer);
                                                const headers = extractHeaderRow(data, ['받는사람', '수취인', '수령인', '품목', '상품', '주소', '수량', '전화', '연락처', '주문', '번호']);
                                                if (headers.length > 0) {
                                                    props.onUpdateOrderFormHeaders(headers, headers.map(h => inferFieldFromHeader(h)));
                                                } else {
                                                    alert('엑셀에서 헤더 행을 찾지 못했습니다. 첫 행에 열 제목이 있는 파일인지 확인해 주세요.');
                                                }
                                            } catch (err) {
                                                console.error('[발주서양식 업로드 오류]', err);
                                                alert(formUploadErrorMessage(err, '발주서 양식'));
                                            }
                                        };
                                        reader.onerror = () => { console.error('[발주서양식] FileReader 오류', reader.error); alert('파일을 읽을 수 없습니다.'); };
                                        reader.readAsArrayBuffer(file);
                                        e.target.value = '';
                                    }} />
                                </label>
                            </div>
                            {orderFormOpen ? <ChevronUpIcon className="w-4 h-4 text-zinc-600 shrink-0" /> : <ChevronDownIcon className="w-4 h-4 text-zinc-600 shrink-0" />}
                        </div>
                        {orderFormOpen && (
                            <div className="px-5 pb-4 border-t border-zinc-800/60">
                                {companyConfig.orderFormHeaders && companyConfig.orderFormHeaders.length > 0 ? (
                                    <div className="space-y-1.5 mt-3">
                                        {companyConfig.orderFormHeaders.map((header, idx) => {
                                            const currentField = companyConfig.orderFormFieldMap?.[idx] || inferFieldFromHeader(header);
                                            const fixedValue = companyConfig.orderFormFixedValues?.[String(idx)] || '';
                                            const hasFixed = fixedValue !== '';
                                            return (
                                                <div key={idx} className="flex items-center gap-2">
                                                    <span className="text-[10px] font-bold text-zinc-600 w-5 text-right shrink-0">{idx + 1}</span>
                                                    <select
                                                        className={`w-32 shrink-0 bg-zinc-900 border rounded-lg px-2 py-1.5 text-[11px] outline-none focus:border-amber-500/40 transition-colors ${hasFixed ? 'border-zinc-800 text-zinc-600 line-through' : 'border-zinc-700 text-white'}`}
                                                        value={currentField}
                                                        disabled={hasFixed}
                                                        title={hasFixed ? '고정값이 설정되어 있어 필드 매핑이 무시됩니다' : ''}
                                                        onChange={(e) => {
                                                            const newFieldMap = [...(companyConfig.orderFormFieldMap || companyConfig.orderFormHeaders!.map(h => inferFieldFromHeader(h)))];
                                                            newFieldMap[idx] = e.target.value;
                                                            const selectedType = ORDER_FORM_FIELD_TYPES.find(ft => ft.key === e.target.value);
                                                            const oldType = ORDER_FORM_FIELD_TYPES.find(ft => ft.key === currentField);
                                                            if (selectedType && oldType && header === oldType.label) {
                                                                const newHeaders = [...companyConfig.orderFormHeaders!];
                                                                newHeaders[idx] = selectedType.label;
                                                                props.onUpdateOrderFormHeaders(newHeaders, newFieldMap);
                                                            } else {
                                                                props.onUpdateOrderFormFieldMap(newFieldMap);
                                                            }
                                                        }}
                                                    >
                                                        {ORDER_FORM_FIELD_TYPES.map(ft => (
                                                            <option key={ft.key} value={ft.key}>{ft.label}</option>
                                                        ))}
                                                    </select>
                                                    <span className="text-zinc-600 text-[10px]">&rarr;</span>
                                                    <input
                                                        type="text"
                                                        className="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-[11px] text-zinc-300 outline-none focus:border-amber-500/40 transition-colors"
                                                        value={header}
                                                        placeholder="헤더명"
                                                        onChange={(e) => {
                                                            const newHeaders = [...companyConfig.orderFormHeaders!];
                                                            newHeaders[idx] = e.target.value;
                                                            props.onUpdateOrderFormHeaders(newHeaders);
                                                        }}
                                                    />
                                                    <input
                                                        type="text"
                                                        className={`w-28 shrink-0 bg-zinc-900 border rounded-lg px-2 py-1.5 text-[11px] outline-none transition-colors ${hasFixed ? 'border-amber-500/60 text-amber-300 focus:border-amber-400' : 'border-zinc-800 text-zinc-400 focus:border-amber-500/40'}`}
                                                        value={fixedValue}
                                                        placeholder="고정값"
                                                        title="값을 입력하면 필드 매핑을 무시하고 이 값이 항상 출력됩니다"
                                                        onChange={(e) => props.onUpdateOrderFormFixedValue(idx, e.target.value)}
                                                    />
                                                    <button
                                                        className="p-1 text-zinc-600 hover:text-red-400 transition-colors shrink-0"
                                                        onClick={() => {
                                                            const newHeaders = companyConfig.orderFormHeaders!.filter((_, i) => i !== idx);
                                                            const newFieldMap = (companyConfig.orderFormFieldMap || companyConfig.orderFormHeaders!.map(h => inferFieldFromHeader(h))).filter((_, i) => i !== idx);
                                                            props.onUpdateOrderFormHeaders(newHeaders, newFieldMap);
                                                        }}
                                                    >
                                                        <TrashIcon className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <p className="text-[11px] text-zinc-600 py-2 mt-3">기본 양식 사용 중. 파일 업로드 또는 아래 버튼으로 열을 추가하세요.</p>
                                )}
                                <button
                                    className="mt-2 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-black border border-dashed border-zinc-700 text-zinc-500 hover:border-amber-500/40 hover:text-amber-400 transition-all w-full justify-center"
                                    onClick={() => {
                                        const defaultField = 'empty';
                                        const defaultLabel = ORDER_FORM_FIELD_TYPES.find(ft => ft.key === defaultField)!.label;
                                        const newHeaders = [...(companyConfig.orderFormHeaders || []), defaultLabel];
                                        const newFieldMap = [...(companyConfig.orderFormFieldMap || (companyConfig.orderFormHeaders || []).map(h => inferFieldFromHeader(h))), defaultField];
                                        props.onUpdateOrderFormHeaders(newHeaders, newFieldMap);
                                    }}
                                >
                                    <PlusCircleIcon className="w-3.5 h-3.5" />
                                    <span>열 추가</span>
                                </button>
                            </div>
                        )}
                    </div>
                    <div className="bg-zinc-950 rounded-xl border border-zinc-800 shadow-inner overflow-hidden">
                        <div className="flex items-center gap-3 px-5 py-3 cursor-pointer hover:bg-zinc-900/40 transition-all" onClick={() => setInvoiceFormOpen(o => !o)}>
                            <span className="text-lg">📄</span>
                            <span className="text-[12px] font-black text-zinc-500 uppercase tracking-wide">송장파일 양식</span>
                            <div className="ml-auto flex items-center gap-2" onClick={e => e.stopPropagation()}>
                                <label className="flex items-center gap-1.5 cursor-pointer px-3 py-1.5 rounded-lg text-[10px] font-black border border-zinc-700 text-zinc-500 hover:border-amber-500/40 hover:text-amber-400 transition-all">
                                    <DocumentArrowUpIcon className="w-3.5 h-3.5" />
                                    <span>양식 파일에서 읽기</span>
                                    <input type="file" className="sr-only" accept=".xlsx,.xls" onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        if (!file) return;
                                        const reader = new FileReader();
                                        reader.onload = (ev) => {
                                            try {
                                                const data = new Uint8Array(ev.target?.result as ArrayBuffer);
                                                const headers = extractHeaderRow(data, ['번호', '송장', '운송장', '접수', '주문']);
                                                if (headers.length > 0) {
                                                    props.onUpdateVendorInvoiceHeaders(headers, headers.map(h => inferVendorInvoiceField(h)));
                                                } else {
                                                    alert('엑셀에서 헤더 행을 찾지 못했습니다. 첫 행에 열 제목이 있는 파일인지 확인해 주세요.');
                                                }
                                            } catch (err) {
                                                console.error('[송장양식 업로드 오류]', err);
                                                alert(formUploadErrorMessage(err, '송장 양식'));
                                            }
                                        };
                                        reader.onerror = () => { console.error('[송장양식] FileReader 오류', reader.error); alert('파일을 읽을 수 없습니다.'); };
                                        reader.readAsArrayBuffer(file);
                                        e.target.value = '';
                                    }} />
                                </label>
                            </div>
                            {invoiceFormOpen ? <ChevronUpIcon className="w-4 h-4 text-zinc-600 shrink-0" /> : <ChevronDownIcon className="w-4 h-4 text-zinc-600 shrink-0" />}
                        </div>
                        {invoiceFormOpen && (
                            <div className="px-5 pb-4 border-t border-zinc-800/60">
                                <div className="mt-3">
                                    <EditableField
                                        value={(companyConfig.vendorInvoiceHeaders || []).join(', ')}
                                        onSave={(val) => {
                                            const headers = val.split(/[,\t]+/).map(s => s.trim()).filter(Boolean);
                                            const existingMap = companyConfig.vendorInvoiceFieldMap || [];
                                            const fieldMap = headers.length > 0 ? headers.map((h, i) => existingMap[i] || inferVendorInvoiceField(h)) : undefined;
                                            props.onUpdateVendorInvoiceHeaders(headers, fieldMap);
                                        }}
                                        placeholder="업체에서 보내주는 송장파일의 헤더 (비워두면 자동 감지)"
                                        className="text-sm font-bold text-zinc-400 focus:outline-none w-full"
                                    />
                                    <p className="text-[10px] text-zinc-600 mt-1">업체 송장파일의 컬럼 양식. 비워두면 자동 감지. 양식 파일 업로드 또는 쉼표로 구분하여 입력</p>
                                </div>
                                {companyConfig.vendorInvoiceHeaders && companyConfig.vendorInvoiceHeaders.length > 0 && (
                                    <div className="mt-3 space-y-1">
                                        <span className="text-[11px] font-black text-amber-500/80 uppercase">필드 매핑</span>
                                        {companyConfig.vendorInvoiceHeaders.map((header, idx) => {
                                            const currentField = companyConfig.vendorInvoiceFieldMap?.[idx] || inferVendorInvoiceField(header);
                                            return (
                                                <div key={idx} className="flex items-center gap-2">
                                                    <span className="text-[11px] font-bold text-zinc-500 w-36 truncate shrink-0" title={header}>{header}</span>
                                                    <span className="text-zinc-600 text-[10px]">&rarr;</span>
                                                    <select
                                                        className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-[11px] text-white outline-none focus:border-amber-500/40 transition-colors"
                                                        value={currentField}
                                                        onChange={(e) => {
                                                            const newMap = [...(companyConfig.vendorInvoiceFieldMap || companyConfig.vendorInvoiceHeaders!.map(h => inferVendorInvoiceField(h)))];
                                                            newMap[idx] = e.target.value;
                                                            props.onUpdateVendorInvoiceFieldMap(newMap);
                                                        }}
                                                    >
                                                        {VENDOR_INVOICE_FIELD_TYPES.map(ft => (
                                                            <option key={ft.key} value={ft.key}>{ft.label}</option>
                                                        ))}
                                                    </select>
                                                </div>
                                            );
                                        })}
                                        {(() => {
                                            const headers = companyConfig.vendorInvoiceHeaders!;
                                            const fieldMap = companyConfig.vendorInvoiceFieldMap || headers.map(h => inferVendorInvoiceField(h));
                                            // 이미 저장된 설정에 중복 헤더가 있어도 key 충돌로 화면이 날아가지 않도록 중복 제거
                                            // 송장번호 열과 '비워둠'(empty)으로 매핑된 열은 매칭 기준 후보에서 제외
                                            // ('비워둠' 열에 택배사명 등이 들어있어 매칭키로 잘못 체크하면 변환이 0건 남)
                                            const candidateHeaders = [...new Set(headers.filter((_, i) => fieldMap[i] !== 'trackingNumber' && fieldMap[i] !== 'empty'))];
                                            if (candidateHeaders.length === 0) return null;
                                            const currentMatchHeaders = (companyConfig.vendorInvoiceMatchKey || '').split('|').filter(Boolean);
                                            return (
                                                <div className="mt-3">
                                                    <span className="text-[11px] font-black text-amber-500/80 uppercase">매칭 기준</span>
                                                    <p className="text-[10px] text-zinc-600 mb-1">업체 송장파일의 어떤 열로 주문서와 매칭할지 선택 (복수 선택 가능)</p>
                                                    <div className="flex flex-wrap gap-1.5 mt-1">
                                                        {candidateHeaders.map((header, ci) => {
                                                            const isChecked = currentMatchHeaders.includes(header);
                                                            return (
                                                                <label key={`${header}__${ci}`} className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer border transition-all ${isChecked ? 'border-amber-500/60 bg-amber-500/10 text-amber-400' : 'border-zinc-700 text-zinc-500 hover:border-zinc-600'}`}>
                                                                    <input type="checkbox" className="sr-only" checked={isChecked} onChange={() => {
                                                                        const newKeys = isChecked ? currentMatchHeaders.filter(k => k !== header) : [...currentMatchHeaders, header];
                                                                        props.onUpdateVendorInvoiceMatchKey(newKeys.length > 0 ? newKeys.join('|') : '');
                                                                    }} />
                                                                    <span className={`w-3 h-3 rounded border flex items-center justify-center ${isChecked ? 'border-amber-500 bg-amber-500' : 'border-zinc-600'}`}>
                                                                        {isChecked && <span className="text-black text-[8px] font-black">✓</span>}
                                                                    </span>
                                                                    {header}
                                                                </label>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            );
                                        })()}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                    <ProductTable products={companyConfig.products} onAddProduct={props.onAddProduct} onBulkAddProducts={props.onBulkAddProducts} onDeleteProduct={props.onDeleteProduct} onBulkDeleteProducts={props.onBulkDeleteProducts} onOpenProductEditor={props.onOpenProductEditor} onBulkUpdateKeyword={props.onBulkUpdateKeyword} onUpdateProduct={props.onUpdateProduct} />
                </div>
            )}
        </div>
    );
});

const ProductRow: React.FC<{
    productKey: string;
    product: ProductPricing;
    isSelected: boolean;
    onToggleSelect: (e: React.MouseEvent) => void;
    onUpdate: (key: string, updated: ProductPricing) => void;
    onDelete: () => void;
    onOpenEditor: () => void;
}> = React.memo(({ productKey, product, isSelected, onToggleSelect, onUpdate, onDelete, onOpenEditor }) => {
    const [editField, setEditField] = useState<string | null>(null);
    const [editVal, setEditVal] = useState('');
    const [expanded, setExpanded] = useState(false);

    const startEdit = (field: string, raw: string, e: React.MouseEvent) => {
        e.stopPropagation();
        setEditField(field);
        setEditVal(raw);
    };

    const commit = (field: string) => {
        const updated = { ...product };
        switch (field) {
            case 'displayName': updated.displayName = editVal.trim() || updated.displayName; break;
            case 'supplyPrice': updated.supplyPrice = Number(editVal.replace(/[,\s]/g, '')) || 0; break;
            case 'sellingPrice': { const v = Number(editVal.replace(/[,\s]/g, '')); updated.sellingPrice = v || undefined; break; }
            case 'margin': { const v = Number(editVal.replace(/[,\s]/g, '')); updated.margin = v || undefined; break; }
            case 'orderFormName': updated.orderFormName = editVal.trim() || undefined; break;
            case 'siteProductName': updated.siteProductName = editVal.trim() || undefined; break;
            case 'shippingCost': { const v = Number(editVal.replace(/[,\s]/g, '')); updated.shippingCost = v || undefined; break; }
            case 'orderSplitCount': { const v = Number(editVal); updated.orderSplitCount = v > 1 ? v : undefined; break; }
            case 'aliases': { const a = editVal.split(',').map(s => s.trim()).filter(Boolean); updated.aliases = a.length > 0 ? a : undefined; break; }
        }
        setEditField(null);
        onUpdate(productKey, updated);
    };

    const inputClass = 'w-full bg-zinc-800 border border-indigo-500/50 rounded px-2 py-0.5 text-[12px] text-white outline-none focus:border-indigo-400';

    const numCell = (field: string, value: number | undefined, textClass: string) => {
        if (editField === field) {
            return (
                <input autoFocus type="text" inputMode="numeric" value={editVal}
                    onChange={e => setEditVal(e.target.value)}
                    onBlur={() => commit(field)}
                    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditField(null); }}
                    className={`${inputClass} text-right font-black`}
                    onClick={e => e.stopPropagation()}
                />
            );
        }
        return (
            <span onClick={(e) => startEdit(field, value !== undefined ? String(value) : '', e)}
                className={`cursor-text hover:opacity-70 transition-opacity ${textClass} ${!value ? 'text-zinc-600' : ''}`}>
                {value ? value.toLocaleString() : '—'}
            </span>
        );
    };

    const margin = product.margin || 0;

    const extraFields = [
        { field: 'orderFormName', label: '발주서용 품목명', value: product.orderFormName || '' },
        { field: 'siteProductName', label: '품목 키워드', value: product.siteProductName || '' },
        { field: 'shippingCost', label: '배송비', value: product.shippingCost ? String(product.shippingCost) : '' },
        { field: 'orderSplitCount', label: '수량 변환', value: product.orderSplitCount ? String(product.orderSplitCount) : '' },
    ];

    return (
        <>
            <tr className="hover:bg-zinc-900/40 transition-colors group">
                <td className="pl-3 pr-1 py-1.5" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" className="accent-indigo-500 cursor-pointer"
                        checked={isSelected}
                        onChange={(e) => onToggleSelect(e as unknown as React.MouseEvent)}
                    />
                </td>
                <td className="px-2 py-1.5">
                    <div className="cursor-pointer" onClick={(e) => { e.stopPropagation(); onOpenEditor(); }}>
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-black text-zinc-100 text-[13px] hover:opacity-70 transition-opacity">{product.displayName}</span>
                            {product.orderFormName && <span className="text-[9px] text-amber-500 font-bold bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">{product.orderFormName}</span>}
                            {product.orderSplitCount && product.orderSplitCount > 1 && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border text-violet-400 bg-violet-500/10 border-violet-500/20">x{product.orderSplitCount}</span>}
                            {product.shippingCost && product.shippingCost > 0 && <span className="text-[9px] text-teal-400 font-bold bg-teal-500/10 px-1.5 py-0.5 rounded border border-teal-500/20">+{product.shippingCost.toLocaleString()}</span>}
                            {product.siteProductName && <span className="text-[9px] text-emerald-500 font-bold bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20">🔑 {product.siteProductName}</span>}
                        </div>
                        {product.aliases && product.aliases.length > 0 && <div className="text-[10px] text-zinc-600 truncate max-w-xs mt-0.5">{product.aliases.join(', ')}</div>}
                    </div>
                </td>
                <td className="px-2 py-1.5 text-right font-black text-rose-400 text-[11px] whitespace-nowrap">
                    {numCell('supplyPrice', product.supplyPrice, 'font-black text-rose-400 text-[11px]')}
                </td>
                <td className="px-2 py-1.5 text-right font-bold text-zinc-400 text-[11px] whitespace-nowrap">
                    {numCell('sellingPrice', product.sellingPrice, 'font-bold text-zinc-400 text-[11px]')}
                </td>
                <td className={`px-2 py-1.5 text-right font-black text-[11px] whitespace-nowrap`}>
                    {numCell('margin', product.margin, `font-black text-[11px] ${margin > 0 ? 'text-sky-400' : margin < 0 ? 'text-red-400' : 'text-zinc-600'}`)}
                </td>
                <td className="px-2 py-1.5 text-center">
                    <div className="flex items-center justify-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button onClick={(e) => { e.stopPropagation(); setExpanded(p => !p); }}
                            className={`transition-colors ${expanded ? 'text-indigo-400' : 'text-zinc-600 hover:text-zinc-300'}`}
                            title="추가 설정">
                            <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); onDelete(); }} className="text-zinc-700 hover:text-red-500 transition-colors">
                            <TrashIcon className="w-3.5 h-3.5" />
                        </button>
                    </div>
                </td>
            </tr>
            {expanded && (
                <tr className="bg-zinc-900/30">
                    <td colSpan={6} className="px-3 pb-3 pt-1.5">
                        <div className="grid grid-cols-4 gap-x-4 pl-7">
                            {extraFields.map(({ field, label, value }) => (
                                <div key={field}>
                                    <label className="text-[9px] font-black text-zinc-600 uppercase tracking-wider block mb-0.5">{label}</label>
                                    {editField === field ? (
                                        <input autoFocus type="text" value={editVal}
                                            onChange={e => setEditVal(e.target.value)}
                                            onBlur={() => commit(field)}
                                            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditField(null); }}
                                            className="w-full bg-zinc-900 border border-indigo-500/40 rounded px-2 py-1 text-xs text-white outline-none focus:border-indigo-400/60"
                                        />
                                    ) : (
                                        <div onClick={(e) => startEdit(field, value, e)}
                                            className="text-xs text-zinc-400 cursor-text hover:text-zinc-200 min-h-[1.5rem] flex items-center transition-colors">
                                            {value || <span className="text-zinc-700 italic">비어있음 — 클릭하여 입력</span>}
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </td>
                </tr>
            )}
        </>
    );
});

const ProductTable: React.FC<{
    products: { [key: string]: ProductPricing };
    onAddProduct: () => void;
    onBulkAddProducts: (products: ProductPricing[]) => void;
    onDeleteProduct: (productKey: string) => void;
    onBulkDeleteProducts: (productKeys: string[]) => void;
    onOpenProductEditor: (productKey: string, product: ProductPricing) => void;
    onBulkUpdateKeyword: (productKeys: string[], keyword: string) => void;
    onUpdateProduct: (productKey: string, product: ProductPricing) => void;
}> = React.memo(({ products, onAddProduct, onBulkAddProducts, onDeleteProduct, onBulkDeleteProducts, onOpenProductEditor, onBulkUpdateKeyword, onUpdateProduct }) => {
    const [showPaste, setShowPaste] = useState(false);
    const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
    const [bulkKeyword, setBulkKeyword] = useState('');
    const [pasteText, setPasteText] = useState('');
    const [preview, setPreview] = useState<ProductPricing[] | null>(null);
    const [parseError, setParseError] = useState('');

    const handlePasteChange = (text: string) => {
        setPasteText(text);
        if (!text.trim()) { setPreview(null); setParseError(''); return; }
        const { products: parsed, error } = parsePastedTable(text);
        if (error || !parsed.length) { setParseError(error || '추출된 품목이 없습니다'); setPreview(null); }
        else { setPreview(parsed); setParseError(''); }
    };

    const handleConfirm = () => {
        if (preview?.length) {
            onBulkAddProducts(preview);
            setShowPaste(false); setPasteText(''); setPreview(null); setParseError('');
        }
    };

    const handleCancel = () => { setShowPaste(false); setPasteText(''); setPreview(null); setParseError(''); };

    return (
        <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
            <table className="w-full text-sm text-left table-fixed">
                <thead className="bg-zinc-900/50 text-zinc-600 font-black uppercase tracking-widest text-[11px]">
                    <tr>
                        <th className="pl-3 pr-1 py-2 w-8" onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox"
                                className="accent-indigo-500 cursor-pointer"
                                checked={Object.keys(products).length > 0 && Object.keys(products).every(k => selectedKeys.has(k))}
                                onChange={(e) => setSelectedKeys(e.target.checked ? new Set(Object.keys(products)) : new Set())}
                            />
                        </th>
                        <th className="px-2 py-2 w-[45%]">품목</th>
                        <th className="px-2 py-2 text-right w-[13%] whitespace-nowrap">공급가</th>
                        <th className="px-2 py-2 text-right w-[13%] whitespace-nowrap">판매가</th>
                        <th className="px-2 py-2 text-right w-[13%] whitespace-nowrap">마진</th>
                        <th className="px-2 py-2 text-center w-[9%]"></th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900/60">
                    {Object.keys(products).sort((a, b) => (products[a].orderFormName || products[a].displayName).localeCompare(products[b].orderFormName || products[b].displayName, 'ko')).map((productKey) => (
                        <ProductRow
                            key={productKey}
                            productKey={productKey}
                            product={products[productKey]}
                            isSelected={selectedKeys.has(productKey)}
                            onToggleSelect={() => {
                                const next = new Set(selectedKeys);
                                if (next.has(productKey)) next.delete(productKey); else next.add(productKey);
                                setSelectedKeys(next);
                            }}
                            onUpdate={onUpdateProduct}
                            onDelete={() => onDeleteProduct(productKey)}
                            onOpenEditor={() => onOpenProductEditor(productKey, products[productKey])}
                        />
                    ))}
                    {selectedKeys.size > 0 && (
                        <tr>
                            <td colSpan={6} className="p-0">
                                <div className="flex items-center gap-2 px-3 py-2 bg-indigo-950/40 border-t border-indigo-500/20">
                                    <span className="text-[11px] font-black text-indigo-400 shrink-0">{selectedKeys.size}개 선택</span>
                                    <input
                                        type="text"
                                        value={bulkKeyword}
                                        onChange={(e) => setBulkKeyword(e.target.value)}
                                        onKeyDown={(e) => { if (e.key === 'Enter' && bulkKeyword.trim()) { onBulkUpdateKeyword([...selectedKeys], bulkKeyword.trim()); setSelectedKeys(new Set()); setBulkKeyword(''); } }}
                                        placeholder="품목 키워드 입력 (K열 매칭)"
                                        className="flex-1 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500/60 min-w-0"
                                    />
                                    <button
                                        onClick={() => { onBulkUpdateKeyword([...selectedKeys], bulkKeyword.trim()); setSelectedKeys(new Set()); setBulkKeyword(''); }}
                                        disabled={!bulkKeyword.trim()}
                                        className="px-3 py-1.5 bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-black rounded-lg disabled:opacity-30 transition-all shrink-0"
                                    >적용</button>
                                    <button
                                        onClick={() => { setSelectedKeys(new Set()); setBulkKeyword(''); }}
                                        className="px-3 py-1.5 bg-zinc-800 text-zinc-400 text-xs font-black rounded-lg hover:bg-zinc-700 transition-all shrink-0"
                                    >취소</button>
                                    <button
                                        onClick={() => { onBulkDeleteProducts([...selectedKeys]); setSelectedKeys(new Set()); setBulkKeyword(''); }}
                                        className="px-3 py-1.5 bg-rose-500/20 hover:bg-rose-500/40 text-rose-400 text-xs font-black rounded-lg transition-all shrink-0"
                                    >삭제</button>
                                </div>
                            </td>
                        </tr>
                    )}
                    <tr>
                        <td colSpan={6} className="p-0">
                            <div className="flex divide-x divide-zinc-900/60 border-t border-zinc-900/60">
                                <button onClick={onAddProduct} className="flex-1 flex items-center justify-center gap-2 text-zinc-500 hover:text-rose-400 bg-zinc-900/20 hover:bg-zinc-900/50 transition-all font-black py-2.5 text-sm">
                                    <PlusCircleIcon className="w-5 h-5" />
                                    <span>새 품목 추가</span>
                                </button>
                                <button
                                    onClick={() => { setShowPaste(p => !p); if (showPaste) handleCancel(); }}
                                    className={`flex-1 flex items-center justify-center gap-2 bg-zinc-900/20 hover:bg-zinc-900/50 transition-all font-black py-2.5 text-sm ${showPaste ? 'text-indigo-400' : 'text-zinc-500 hover:text-indigo-400'}`}
                                >
                                    <ClipboardDocumentCheckIcon className="w-5 h-5" />
                                    <span>표 붙여넣기</span>
                                </button>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>

            {showPaste && (
                <div className="border-t border-zinc-800 p-4 space-y-3 animate-fade-in">
                    <p className="text-[11px] text-zinc-500 font-bold">
                        스프레드시트에서 표를 복사하여 붙여넣으세요 · <span className="text-indigo-400">품명 / 총합계 / 판매가</span> 열 자동 인식
                    </p>
                    <textarea
                        autoFocus
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3 py-2.5 text-xs text-zinc-300 focus:outline-none focus:border-indigo-500/40 resize-none font-mono"
                        rows={4}
                        placeholder="스프레드시트(엑셀/구글시트)에서 복사 후 Ctrl+V / Cmd+V"
                        value={pasteText}
                        onChange={(e) => handlePasteChange(e.target.value)}
                    />
                    {parseError && <p className="text-[11px] text-red-400">{parseError}</p>}
                    {preview && preview.length > 0 && (
                        <div className="space-y-1.5">
                            <p className="text-[11px] font-black text-indigo-400">{preview.length}개 품목 감지됨</p>
                            <div className="rounded-xl overflow-hidden border border-zinc-800">
                                <table className="w-full text-xs">
                                    <thead>
                                        <tr className="bg-zinc-900 text-zinc-600 font-black uppercase text-[10px]">
                                            <th className="px-3 py-1.5 text-left">품명</th>
                                            <th className="px-3 py-1.5 text-right">공급가</th>
                                            <th className="px-3 py-1.5 text-right">판매가</th>
                                            <th className="px-3 py-1.5 text-right">마진</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-zinc-900">
                                        {preview.map((p, i) => (
                                            <tr key={i} className="bg-zinc-950">
                                                <td className="px-3 py-1.5 font-bold text-zinc-200">{p.displayName}</td>
                                                <td className="px-3 py-1.5 text-right text-rose-400 font-bold">{p.supplyPrice.toLocaleString()}</td>
                                                <td className="px-3 py-1.5 text-right text-zinc-400">{(p.sellingPrice || 0).toLocaleString()}</td>
                                                <td className="px-3 py-1.5 text-right text-sky-400">{(p.margin || 0).toLocaleString()}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                    <div className="flex gap-2">
                        <button onClick={handleCancel} className="flex-1 py-2 text-[12px] font-black text-zinc-500 bg-zinc-900 hover:bg-zinc-800 rounded-xl transition-all">
                            취소
                        </button>
                        <button
                            onClick={handleConfirm}
                            disabled={!preview || !preview.length}
                            className="flex-1 py-2 text-[12px] font-black text-white bg-indigo-500 hover:bg-indigo-600 rounded-xl transition-all disabled:opacity-30 disabled:cursor-not-allowed"
                        >
                            {preview?.length ? `${preview.length}개 품목 추가` : '붙여넣기 대기 중'}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
});

export default PricingEditor;
