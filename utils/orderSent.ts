// 발주서 메일/어드민/롯데 전송 완료 표시 (작업날짜별 localStorage)
// 주문서 창과 업체 현황판이 같은 기록을 쓰므로, 쓸 때는 저장된 값에 합치고(서로 지우지 않게) 바뀌었다고 알린다.
// 읽는 쪽은 알림을 구독해 바로 다시 그린다 — 열 때만 읽으면 하나씩 이어 보내는 전체 전송의 뒤쪽 업체가 빠진다.
const EVENT = 'wing-order-sent';

export const sentKey = (workDate: string) => `wing_order_sent_${workDate}`;

export const readSent = (workDate: string): Set<string> => {
  try {
    const v = JSON.parse(localStorage.getItem(sentKey(workDate)) || '[]');
    return new Set(Array.isArray(v) ? v : []);
  } catch { return new Set(); }
};

export const addSent = (workDate: string, keys: string[]) => {
  const set = readSent(workDate);
  keys.forEach(k => set.add(k));
  try { localStorage.setItem(sentKey(workDate), JSON.stringify([...set])); } catch { /* 저장 실패는 무시 */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { workDate } }));
};

// 같은 창(커스텀 이벤트)과 다른 탭(storage 이벤트) 둘 다 받는다
export const onSentChange = (cb: () => void) => {
  const onStorage = (e: StorageEvent) => { if (e.key?.startsWith('wing_order_sent_')) cb(); };
  window.addEventListener(EVENT, cb);
  window.addEventListener('storage', onStorage);
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener('storage', onStorage); };
};
