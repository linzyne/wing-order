import { useState, useRef, useEffect, useCallback } from 'react';
import type { InvoiceResult } from '../components/ConsolidatedInvoicePanel';
import { fetchInvoiceMails, ackInvoiceMails, base64ToFile, getInvoiceMailToken, InvoiceMailError } from '../services/invoiceMailService';
import { extractTrackingNumbers, detectCourier } from '../utils/mailInvoiceText';

export type EmailInvoiceStatus = 'ok' | 'no-order' | 'no-match' | 'ambiguous';

/** 사업자(CompanySelector)가 등록하는 메일 송장 핸들러 */
export interface MailInvoiceHandlers {
  getVendorEmails?: () => string[];
  uploadVendorInvoiceFromEmail?: (sender: string, files: File[], replay?: boolean) => Promise<{ company: string; status: EmailInvoiceStatus }[]>;
  /** 엑셀 없이 본문에 송장번호만 온 메일 → 발주서에 송장번호를 채운 송장 파일을 만들어 그 업체 줄에 넣는다 */
  uploadVendorInvoiceFromText?: (sender: string, trackingNumbers: string[], courier: string) => Promise<{ company: string; status: EmailInvoiceStatus; files?: File[] }[]>;
}

export interface MailWatchLogEntry {
  id: number;
  time: string;
  status: 'success' | 'pending' | 'error';
  message: string;
}

const POLL_MS = 90_000;
const ENABLED_KEY = 'invoiceMailWatch';

const REASON: Record<Exclude<EmailInvoiceStatus, 'ok'>, string> = {
  'no-order': '오늘 발주 내역이 없음 (주문서 업로드 전이면 올린 뒤 자동 처리)',
  'no-match': '파일에 이 업체 발주 주문번호가 없음',
  'ambiguous': '본문 송장번호 개수가 발주 건수와 달라 어느 주문 것인지 알 수 없음 — 엑셀로 다시 받거나 직접 넣어 주세요',
};

const readEnabled = () => { try { return localStorage.getItem(ENABLED_KEY) === '1'; } catch { return false; } };
const writeEnabled = (on: boolean) => { try { localStorage.setItem(ENABLED_KEY, on ? '1' : '0'); } catch { /* noop */ } };

/**
 * 업체가 보낸 송장 메일을 주기적으로 가져와, 보낸 주소로 업체를 정해 그 업체 줄에만 송장 파일을 넣는다.
 * (품목/업체 탭에 저장된 업체 이메일 = 발주서 보내는 주소 = 송장 보내오는 주소)
 * 업체 줄이 받아들인 메일만 Gmail 라벨로 '처리됨' 표시하고, 못 받은 메일은 다음 확인 때 다시 시도한다.
 * 넣은 송장 파일은 메모리에만 있으므로, 새로고침하면(fedRef가 비면) 오늘 온 메일을 라벨과 상관없이 다시 넣는다.
 * 다시 넣는 메일(라벨 있음)은 쿠팡 자동 업로드를 하지 않는다 — 이미 올렸을 수 있어서.
 */
export const useMailInvoiceWatcher = (
  uploadFns: Record<string, MailInvoiceHandlers>,
  businesses: { id: string; displayName: string }[],
  onAccepted: (items: InvoiceResult[]) => void,
) => {
  const [enabled, setEnabledState] = useState(readEnabled);
  const [checking, setChecking] = useState(false);
  const [lastChecked, setLastChecked] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [log, setLog] = useState<MailWatchLogEntry[]>([]);

  const runningRef = useRef(false);
  const checkNowRef = useRef<() => void>(() => {});
  const fedRef = useRef<Set<number>>(new Set()); // 이 창(페이지)에서 업체 줄에 넣은 메일 uid
  const loggedPendingRef = useRef<Set<string>>(new Set());
  const logIdRef = useRef(0);
  const latest = useRef({ uploadFns, businesses, onAccepted });
  latest.current = { uploadFns, businesses, onAccepted };

  const now = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const addLog = useCallback((status: MailWatchLogEntry['status'], message: string) => {
    setLog(prev => [{ id: ++logIdRef.current, time: now(), status, message }, ...prev].slice(0, 30));
  }, []);

  const checkNow = useCallback(async () => {
    if (runningRef.current) return;
    if (!getInvoiceMailToken()) { setError('메일 가져오기 비밀번호를 입력하세요.'); return; }
    runningRef.current = true;
    setChecking(true);
    try {
      const { uploadFns, businesses, onAccepted } = latest.current;
      const senders: string[] = [...new Set<string>(businesses.flatMap(b => uploadFns[b.id]?.getVendorEmails?.() ?? []))];
      if (senders.length === 0) { setError('품목/업체 탭에 이메일이 등록된 업체가 없습니다.'); return; }

      const { messages, truncated } = await fetchInvoiceMails(senders, [...fedRef.current]);
      const done: number[] = [];
      const accepted: InvoiceResult[] = [];

      for (const m of messages) {
        let files = m.attachments.map(a => base64ToFile(a.contentBase64, a.filename));
        const results: { b: { id: string; displayName: string }; company: string; status: EmailInvoiceStatus; files: File[] }[] = [];

        if (files.length === 0) {
          // 엑셀 없이 본문에 송장번호만 적어 보낸 회신 (예: "송장번호 우체국 6892113442772")
          const numbers = extractTrackingNumbers(m.text || '');
          if (numbers.length === 0) {
            fedRef.current.add(m.uid);
            if (!m.done) {
              done.push(m.uid); // 송장이 없는 메일 — 다시 볼 필요 없음
              addLog('error', `${m.from}: 엑셀 첨부·본문 송장번호 없음${m.skipped.length ? ` (너무 큰 파일: ${m.skipped.join(', ')})` : ''} — 제외`);
            }
            continue;
          }
          const courier = detectCourier(m.text || '');
          for (const b of businesses) {
            const res = await uploadFns[b.id]?.uploadVendorInvoiceFromText?.(m.from, numbers, courier) ?? [];
            for (const r of res) results.push({ b, company: r.company, status: r.status, files: r.files || [] });
          }
          if (results.length === 0 && !businesses.some(b => uploadFns[b.id]?.uploadVendorInvoiceFromText)) {
            // 아직 핸들러가 등록 안 됨(앱 로딩 중) — 다음 확인 때 다시
            continue;
          }
          files = results.flatMap(r => r.files);
        } else {
          for (const b of businesses) {
            const res = await uploadFns[b.id]?.uploadVendorInvoiceFromEmail?.(m.from, files, !!m.done) ?? [];
            for (const r of res) results.push({ b, company: r.company, status: r.status, files });
          }
        }

        const oks: string[] = [];
        const reasons: string[] = [];
        for (const r of results) {
          if (r.status === 'ok') {
            oks.push(`${r.b.displayName} ${r.company}`);
            r.files.forEach(f => accepted.push({ fileName: `✉ ${f.name}`, businessId: r.b.id, displayName: `${r.b.displayName} · ${r.company}`, status: 'done' }));
          } else {
            reasons.push(`${r.b.displayName} ${r.company}: ${REASON[r.status]}`);
          }
        }

        const fileNames = m.attachments.length > 0
          ? files.map(f => f.name).join(', ')
          : `본문 송장번호 ${extractTrackingNumbers(m.text || '').join(', ')}`;
        if (oks.length > 0) {
          fedRef.current.add(m.uid);
          if (m.done) { addLog('success', `(새로고침 뒤 다시 넣음) ${oks.join(', ')} ← ${fileNames}`); continue; }
          done.push(m.uid);
          addLog('success', `${oks.join(', ')} ← ${fileNames}`);
          try {
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              new Notification('메일 송장 도착', { body: `${oks.join(', ')}\n${fileNames}` });
            }
          } catch { /* noop */ }
        } else {
          const key = `${m.uid}|${reasons.join('|')}`;
          if (!loggedPendingRef.current.has(key)) {
            loggedPendingRef.current.add(key);
            addLog('pending', `${m.from} (${fileNames}) 대기 — ${reasons.join(' / ') || '이 주소로 등록된 업체 없음'}`);
          }
        }
      }

      if (accepted.length > 0) onAccepted(accepted);
      if (done.length > 0) await ackInvoiceMails(done);
      setError('');
      setLastChecked(now());
      // 응답 한도로 잘렸으면(새로고침 뒤 오늘 메일 전부 다시 받을 때) 나머지를 바로 이어서
      if (truncated && messages.some(m => fedRef.current.has(m.uid))) window.setTimeout(() => checkNowRef.current(), 500);
    } catch (e: any) {
      setError(e instanceof InvoiceMailError ? e.message : (e?.message || '메일 확인 실패'));
      if (e instanceof InvoiceMailError && e.code === 'unauthorized') { setEnabledState(false); writeEnabled(false); }
    } finally {
      runningRef.current = false;
      setChecking(false);
    }
  }, [addLog]);
  checkNowRef.current = checkNow;

  const setEnabled = useCallback((on: boolean) => {
    setEnabledState(on);
    writeEnabled(on);
    if (on && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // 앱을 켠 직후엔 업체 발주 내역이 아직 안 불러와졌을 수 있어 조금 기다렸다가 첫 확인
    const first = window.setTimeout(checkNow, 5_000);
    const id = window.setInterval(checkNow, POLL_MS);
    return () => { clearTimeout(first); clearInterval(id); };
  }, [enabled, checkNow]);

  return { enabled, setEnabled, checking, lastChecked, error, log, checkNow };
};

export type MailInvoiceWatcher = ReturnType<typeof useMailInvoiceWatcher>;
