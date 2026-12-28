// 확장 뒤편: 윙발주(Firestore wingInbox)로 보내기, 파일 주소로 직접 받기, 진단 로그 저장
importScripts('config.js');

const pad = (n) => String(n).padStart(2, '0');

// "엑셀 다운"을 누른 뒤 크롬이 시작한 다운로드 주소 (hook이 못 잡았을 때 대신 받아 보기용)
let armedAt = 0;
let lastDownloadUrl = null;
let armedName = '';
// 이름을 바꿔 저장 중인 다운로드 — 잘 끝난 탭을 닫기 전에 이 저장이 끝나길 기다린다 (큰 파일은 탭이 닫히면 취소됨)
let armedDownloadId = null;
const onArmedStart = new Set();

// 보내는 엑셀이 다운로드 폴더에도 저장될 때 윙 원래 이름 대신 윙발주에 보낸 이름으로 저장
// (보내기가 실패해 직접 올려도 사업자·시간이 그대로 인식되게)
// 진단 로그 이름 — 이 확장이 이름 정하기에 끼어들면 download()에 준 이름이 무시돼 '다운로드 (n).json'이 되므로 여기서 다시 준다
let pendingLogName = '';
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (pendingLogName && item.byExtensionId === chrome.runtime.id && /^data:application\/json/.test(item.url || '')) {
    suggest({ filename: pendingLogName, conflictAction: 'uniquify' });
    pendingLogName = '';
    return;
  }
  if (armedName && Date.now() - armedAt < 2 * 60 * 1000 && /\.xlsx?$/i.test(item.filename || '')) {
    suggest({ filename: armedName, conflictAction: 'uniquify' });
    armedName = '';
    armedDownloadId = item.id;
    onArmedStart.forEach((fn) => fn(item.id));
    return;
  }
  suggest();
});
chrome.downloads.onCreated.addListener((item) => {
  if (Date.now() - armedAt > 2 * 60 * 1000) return;
  const url = item.finalUrl || item.url || '';
  if (/^https?:/i.test(url)) lastDownloadUrl = url;
});

// 다운로드 폴더 저장이 끝나거나(완료·중단) ms가 지나면 끝 — 저장할 게 없으면 바로 끝
const waitArmedDownload = (ms) => new Promise((resolve) => {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    chrome.downloads.onChanged.removeListener(onChanged);
    onArmedStart.delete(check);
    resolve();
  };
  const timer = setTimeout(finish, ms);
  const onChanged = (delta) => {
    if (delta.id === armedDownloadId && delta.state && delta.state.current !== 'in_progress') finish();
  };
  const check = (id) => chrome.downloads.search({ id }).then(([d]) => { if (!d || d.state !== 'in_progress') finish(); }, finish);
  chrome.downloads.onChanged.addListener(onChanged);
  if (armedDownloadId != null) check(armedDownloadId);
  else if (armedName && Date.now() - armedAt < 2 * 60 * 1000) onArmedStart.add(check);
  else finish();
});

const toBase64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

async function fetchFile(url) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const b = new Uint8Array(buf);
  if (b[0] !== 0x50 || b[1] !== 0x4b) throw new Error('엑셀 파일이 아니에요');
  return toBase64(buf);
}

async function sendInbox({ fileName, fileBase64, wingCount, businessName, source }) {
  // Firestore 문서 한 개는 1MB까지
  if (fileBase64.length > 1_000_000) throw new Error('파일이 너무 커요(1MB 넘음)');
  const { projectId, apiKey } = self.WING_FIREBASE;
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/wingInbox?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        fileName: { stringValue: fileName },
        fileBase64: { stringValue: fileBase64 },
        businessName: { stringValue: businessName },
        // 어느 탭에서 받은 파일인지 (상품준비중 = 그날 전체, 결제완료 = 새 주문만)
        source: { stringValue: source || '' },
        wingCount: wingCount == null ? { nullValue: null } : { integerValue: String(wingCount) },
        createdAt: { timestampValue: new Date().toISOString() },
      },
    }),
  });
  if (!res.ok) throw new Error(`Firestore ${res.status} ${(await res.text()).slice(0, 200)}`);
}

function saveLog(log, page, prefix) {
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const json = JSON.stringify({ version: chrome.runtime.getManifest().version, page, log }, null, 2);
  const dataUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(json);
  pendingLogName = `${prefix || '윙주문서로그'}_${stamp}.json`;
  chrome.downloads.download({ url: dataUrl, filename: pendingLogName, saveAs: false });
}

// ── 자동 새로고침 ──
// 확장 폴더의 파일이 바뀌면(코드 수정) 윙 화면을 열 때 스스로 다시 불러온다.
// 프로필마다 chrome://extensions 에서 ↻ 를 누르지 않아도 되게.
const FILES = ['manifest.json', 'background.js', 'hook.js', 'wing.js', 'config.js', 'offscreen.html', 'offscreen.js', 'listen-target.js', 'ads.js', 'login.js', 'lotte.js', 'lotte-hook.js', 'options.html', 'options.js'];
async function diskHash() {
  const texts = await Promise.all(FILES.map((f) => fetch(chrome.runtime.getURL(f), { cache: 'no-store' }).then((r) => r.text())));
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts.join('\n\u0000\n')));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// 설치·다시 불러오기 직후의 파일 상태를 기준으로 저장
chrome.runtime.onInstalled.addListener(() => {
  diskHash().then((loadedHash) => chrome.storage.local.set({ loadedHash })).catch(() => {});
});
async function checkUpdate() {
  const [{ loadedHash, reloadAt }, now] = await Promise.all([chrome.storage.local.get(['loadedHash', 'reloadAt']), diskHash()]);
  // 기준이 없거나 방금 다시 불러온 직후면(onInstalled 저장 전일 수 있음) 지금 상태를 기준으로 — 되풀이 새로고침 방지
  if (!loadedHash || Date.now() - (reloadAt || 0) < 15000) {
    await chrome.storage.local.set({ loadedHash: now });
    return false;
  }
  if (loadedHash === now) return false;
  await chrome.storage.local.set({ reloadAt: Date.now() });
  return true;
}

// ── 윙발주에서 온 받기 요청 (wingRequests) ──
// 윙발주의 "1차 받기 / 2차 받기"가 사업자별 요청 문서를 남기면, 그 사업자 프로필의 확장이
// 윙 주문배송관리 탭을 뒤에서 열어 받아 보내고 결과를 문서에 적는다. 프로필 창이 열려 있기만 하면 된다.
const MANAGE_URL = 'https://wing.coupang.com/tenants/sfl-portal/delivery/management';
// 'ads' 요청은 광고센터 대시보드를 열어 어제 광고비를 읽는다 (ads.js)
const ADS_URL = 'https://advertising.coupang.com/marketing/dashboard/sales';
const docsBase = () => `https://firestore.googleapis.com/v1/projects/${self.WING_FIREBASE.projectId}/databases/(default)/documents`;
const keyQ = () => `key=${self.WING_FIREBASE.apiKey}`;

// 윙발주 사업자명('주식회사 안군농원')과 확장에 적은 이름('안군농원')이 조금 달라도 같은 사업자로 본다
const normName = (s) => String(s || '').normalize('NFC').replace(/주식회사|\(주\)|㈜|\s/g, '').toLowerCase();
const sameBusiness = (a, b) => {
  const x = normName(a);
  const y = normName(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};

async function findRequests(businessName) {
  const res = await fetch(`${docsBase()}:runQuery?${keyQ()}`, {
    // 응답이 안 오면 polling이 계속 true로 남아 다음 요청까지 못 받으므로 끊는다
    signal: AbortSignal.timeout(20000),
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'wingRequests' }],
        where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
      },
    }),
  });
  if (!res.ok) throw new Error(`Firestore ${res.status}`);
  return (await res.json())
    .filter((r) => r.document && sameBusiness(r.document.fields?.businessName?.stringValue, businessName))
    .map((r) => r.document);
}

// 1MB 넘는 송장 파일은 윙발주가 wingRequests/{id}/parts 하위 문서로 나눠 담는다
async function readParts(name) {
  const res = await fetch(`https://firestore.googleapis.com/v1/${name}/parts?pageSize=100&${keyQ()}`);
  if (!res.ok) throw new Error(`Firestore ${res.status}`);
  return ((await res.json()).documents || [])
    .map((d) => ({ i: Number(d.fields?.i?.integerValue || 0), data: d.fields?.data?.stringValue || '' }))
    .sort((a, b) => a.i - b.i)
    .map((p) => p.data)
    .join('');
}

async function patchRequest(name, fields, updateTime) {
  if (!name) return false; // 확장이 스스로 연 일(키로별 집계)은 요청 문서가 없다
  const mask = Object.keys(fields).map((f) => `updateMask.fieldPaths=${f}`).join('&');
  const pre = updateTime ? `&currentDocument.updateTime=${encodeURIComponent(updateTime)}` : '';
  const body = {};
  for (const [k, v] of Object.entries(fields)) body[k] = { stringValue: String(v) };
  const res = await fetch(`https://firestore.googleapis.com/v1/${name}?${mask}${pre}&${keyQ()}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: body }),
  });
  return res.ok;
}

// 윙 상품준비중 건수 — 윙발주 발주서 화면에 '윙 N'으로 보인다 (사업자마다 문서 하나를 덮어씀)
async function saveReadyCount(businessName, count) {
  if (!businessName || count == null) return;
  const id = encodeURIComponent(normName(businessName));
  const res = await fetch(`${docsBase()}/wingCounts/${id}?${keyQ()}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        businessName: { stringValue: businessName },
        count: { integerValue: String(count) },
        at: { timestampValue: new Date().toISOString() },
      },
    }),
  }).catch((e) => ({ ok: false, statusText: e.message }));
  if (!res.ok) console.warn('[윙 건수 저장 실패]', res.status || res.statusText);
}

// 어제 광고비 — 윙발주 사업자 버튼의 '순' 마진에 쓴다 (사업자·날짜마다 문서 하나)
async function saveAdSpend({ businessName, date, spend, spendWithVat }) {
  if (!businessName || !date || spend == null) return;
  const id = encodeURIComponent(`${normName(businessName)}_${date}`);
  const res = await fetch(`${docsBase()}/adSpend/${id}?${keyQ()}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        businessName: { stringValue: businessName },
        date: { stringValue: date },
        spend: { integerValue: String(spend) },
        spendWithVat: { integerValue: String(spendWithVat) },
        at: { timestampValue: new Date().toISOString() },
      },
    }),
  }).catch((e) => ({ ok: false, statusText: e.message }));
  if (!res.ok) console.warn('[광고비 저장 실패]', res.status || res.statusText);
}

let polling = false;
async function pollRequests() {
  if (polling) return;
  polling = true;
  try {
    const { businessName } = await chrome.storage.local.get('businessName');
    if (!businessName) return;
    for (const doc of await findRequests(businessName)) {
      const f = doc.fields || {};
      if (f.status?.stringValue !== 'pending') continue;
      // 3분 넘게 묵은 요청은 버린다 (프로필을 늦게 열었을 때 예전 요청이 실행되지 않게)
      if (Date.now() - Date.parse(f.createdAt?.timestampValue || 0) > 3 * 60 * 1000) {
        await patchRequest(doc.name, { status: 'error', message: '요청이 오래돼서 건너뜀' }, doc.updateTime);
        continue;
      }
      const mode = f.mode?.stringValue;
      if (mode === 'lotte') {
        await startLotte(doc);
        continue;
      }
      // 같은 프로필 창이 둘이어도 한 번만 실행되도록 문서가 그대로일 때만 가져간다
      if (!(await patchRequest(doc.name, { status: 'running', message: '윙 여는 중' }, doc.updateTime))) continue;
      const tab = await chrome.tabs.create({ url: mode === 'ads' ? ADS_URL : MANAGE_URL, active: false });
      const { jobs = {} } = await chrome.storage.local.get('jobs');
      jobs[tab.id] = { mode: ['next', 'invoice', 'count', 'ads'].includes(mode) ? mode : 'first', reqName: doc.name, at: Date.now() };
      // 송장 올리기: 윙발주가 문서에 담아 보낸 송장 파일
      if (mode === 'invoice') {
        jobs[tab.id].fileName = f.fileName?.stringValue || '송장.xlsx';
        jobs[tab.id].fileBase64 = Number(f.partCount?.integerValue || 0) > 0
          ? await readParts(doc.name)
          : f.fileBase64?.stringValue || '';
      }
      await chrome.storage.local.set({ jobs });
    }
  } catch (err) {
    console.warn('[윙 요청 확인]', err);
  } finally {
    polling = false;
  }
}

// ── 매일 밤 11시 키로별 집계 → 맥 알림 (조에농원 프로필만) ──
// 결제완료 목록을 읽기만 한다. 11시에 맥이 자고 있었으면 깨어난 뒤 바로 세고, 센 시각을 알림에 적는다.
const KG = { business: '조에농원', product: '연두_포기김치', hour: 23 };
// 지금 기준으로 가장 최근에 지난 밤 11시
const lastKgTime = () => {
  const d = new Date();
  if (d.getHours() < KG.hour) d.setDate(d.getDate() - 1);
  d.setHours(KG.hour, 0, 0, 0);
  return d.getTime();
};
const notify = (title, message) => chrome.notifications.create(`kg-${Date.now()}`, {
  type: 'basic',
  iconUrl: chrome.runtime.getURL('kg-icon.png'),
  title,
  message,
  priority: 2,
}).catch((e) => saveLog([`알림 못 띄움: ${e.message}`, title, message], 'background', '윙키로집계로그'));
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

let kgBusy = false;
async function kgTick({ afterLogin = false } = {}) {
  if (kgBusy) return;
  kgBusy = true;
  try {
    const { businessName, kg = {} } = await chrome.storage.local.get(['businessName', 'kg']);
    if (!sameBusiness(businessName, KG.business)) return;
    const slot = lastKgTime();
    const same = kg.slot === slot;
    let tries = same ? kg.tries || 0 : 0;
    if (same && kg.status === 'done') return;
    if (same && kg.status === 'failed' && !(afterLogin && kg.login)) return;
    if (same && kg.status === 'running') {
      if (Date.now() - kg.at < 4 * 60 * 1000) return;
      if (kg.tabId) await chrome.tabs.remove(kg.tabId).catch(() => {});
      if (tries >= 2) {
        await kgFail('윙 화면이 안 열리거나 응답이 없어요');
        return;
      }
    }
    if (afterLogin) tries = 0;
    const tab = await chrome.tabs.create({ url: MANAGE_URL, active: false });
    const { jobs = {} } = await chrome.storage.local.get('jobs');
    jobs[tab.id] = { mode: 'kg', product: KG.product, at: Date.now() };
    await chrome.storage.local.set({ jobs, kg: { slot, status: 'running', at: Date.now(), tries: tries + 1, tabId: tab.id } });
  } catch (err) {
    console.warn('[키로별 집계]', err);
  } finally {
    kgBusy = false;
  }
}
async function kgFail(why, login = false) {
  const { kg = {} } = await chrome.storage.local.get('kg');
  await chrome.storage.local.set({ kg: { ...kg, status: 'failed', login } });
  notify('포기김치 못 셌어요', why);
}
async function kgDone({ cardCount, read, byKg }) {
  const { kg = {} } = await chrome.storage.local.get('kg');
  await chrome.storage.local.set({ kg: { ...kg, status: 'done' } });
  // 한 줄에 하나씩, 10kg · 3kg · 5kg 순(사용자가 보는 표와 같은 순서)
  const rows = Object.entries(byKg).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const total = rows.reduce((s, [k, n]) => s + (parseFloat(k) || 0) * n, 0);
  const short = cardCount != null && read < cardCount ? `\n⚠️ 결제완료 ${cardCount}건 중 ${read}건만 읽음` : '';
  notify(`포기김치 총 ${total}kg (${hhmm(new Date())})`, (rows.length ? rows.map(([k, n]) => `포기김치 ${k}  ${n}개`).join('\n') : '결제완료 주문 없음') + short);
}

// ── 롯데택배 예약 (wingRequests, mode 'lotte') ──
// 윙발주가 롯데 B-type 엑셀과 주문 목록(items: 롯데 주문번호 W…-n ↔ 쿠팡 주문번호)을 담아 보내면,
// 작은 창으로 ALPS를 열고 lotte.js(로켓 확장에서 가져옴)가 로그인 → 일괄주문접수 → 운송장출력 → 대조까지 한다.
// 운송장번호가 다 모이면 lotteWaybills/{batchId}에 적는다(윙발주가 구독해 그 주문들 송장에 넣음).
// 롯데 계정은 사업자 모두 같고, 로그인 정보는 프로필마다 확장 아이콘 › 설정에 저장한다.
const LOTTE_KEY = 'lottePending';
const LOTTE_START_URL = 'https://partner.alps.llogis.com/main/pages/sec/authentication';
const LOTTE_MAX_AGE_MS = 30 * 60 * 1000;

// 운송장 미리보기는 새 창(window.open)인데 확장이 누른 클릭이라 크롬 팝업 차단에 걸린다 — 롯데 사이트만 허용
async function allowLottePopups() {
  try {
    for (const pattern of ['https://*.llogis.com/*', 'http://*.llogis.com/*']) {
      await chrome.contentSettings.popups.set({ primaryPattern: pattern, setting: 'allow' });
    }
  } catch (err) {
    console.warn('[롯데] 팝업 허용 설정 실패', err);
  }
}

async function startLotte(doc) {
  const f = doc.fields || {};
  const { [LOTTE_KEY]: cur } = await chrome.storage.local.get(LOTTE_KEY);
  if (cur && !['waybills', 'error'].includes(cur.step) && Date.now() - (cur.savedAt || 0) < LOTTE_MAX_AGE_MS) {
    await patchRequest(doc.name, { status: 'error', message: '이 프로필에서 롯데 예약이 아직 진행 중이에요 — 롯데 창이 끝난 뒤 다시 눌러 주세요' }, doc.updateTime);
    return;
  }
  let items = [];
  try { items = JSON.parse(f.items?.stringValue || '[]'); } catch (e) { items = []; }
  const ordNos = items.map((it) => String(it.ordNo || '')).filter(Boolean);
  const fileBase64 = f.fileBase64?.stringValue || '';
  const batchId = f.batchId?.stringValue || '';
  if (!ordNos.length || !fileBase64 || !batchId) {
    await patchRequest(doc.name, { status: 'error', message: '예약할 주문이나 엑셀이 비어 있어요' }, doc.updateTime);
    return;
  }
  if (!(await patchRequest(doc.name, { status: 'running', message: '롯데 여는 중…' }, doc.updateTime))) return;
  await allowLottePopups();
  const win = await chrome.windows.create({ url: LOTTE_START_URL, type: 'popup', width: 1000, height: 680, focused: true });
  await chrome.storage.local.set({
    [LOTTE_KEY]: {
      file: { name: f.fileName?.stringValue || '롯데택배.xlsx', dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${fileBase64}` },
      ordNos,
      boxCount: ordNos.length,
      batchId,
      items,
      businessName: f.businessName?.stringValue || '',
      reqName: doc.name,
      savedAt: Date.now(),
      step: 'start',
      status: '',
      windowId: win.id,
    },
  });
}

// 예약은 올라갔는데 롯데 창을 닫아 운송장 출력이 안 끝난 건: 남은 기록으로 창을 다시 열어 운송장 출력부터 한다(다시 올리지 않음).
async function resumeLotte() {
  const { [LOTTE_KEY]: p } = await chrome.storage.local.get(LOTTE_KEY);
  if (!p || !p.batchId || !p.uploadedAt || p.step === 'waybills') return { ok: false, error: '이어서 할 롯데 예약이 없어요.' };
  const ordNos = Array.isArray(p.ordNos) ? p.ordNos : [];
  const kept = (p.collected || []).filter((c) => c && c.waybill && ordNos.includes(c.ordNo));
  const firstLeft = Math.max(1, ordNos.findIndex((o) => !kept.some((c) => c.ordNo === o)) + 1);
  if (p.windowId) await chrome.windows.remove(p.windowId).catch(() => {});
  await allowLottePopups();
  const win = await chrome.windows.create({ url: LOTTE_START_URL, type: 'popup', width: 1000, height: 680, focused: true });
  await chrome.storage.local.set({
    [LOTTE_KEY]: {
      ...p,
      step: 'uploaded', resumed: true, savedAt: Date.now(), windowId: win.id,
      status: '운송장 출력 이어서 하는 중…', diag: '',
      // 이미 받은 번호는 두고, 아직 못 받은 첫 박스부터 한다.
      boxIdx: firstLeft, collected: kept, printedAt: null, previewPrintedAt: null, searchedAt2: 0,
      reprintTries: 0, verifyIdx: 0, verifySearchedAt: 0, manualAt: 0,
    },
  });
  return { ok: true };
}

const localYMD = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// 받은 운송장번호를 lotteWaybills/{batchId}에 적는다 (윙발주 요청 문서는 1시간 뒤 지워지므로 따로 남김)
async function saveLotteWaybills(p) {
  const byOrd = new Map((p.waybills || []).map((w) => [String(w.ordNo), w]));
  const items = (p.items || []).map((it) => ({ ...it, waybill: (byOrd.get(String(it.ordNo)) || {}).waybill || '' }));
  const id = encodeURIComponent(p.batchId);
  const res = await fetch(`${docsBase()}/lotteWaybills/${id}?${keyQ()}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        businessName: { stringValue: p.businessName || '' },
        batchId: { stringValue: p.batchId },
        date: { stringValue: localYMD() },
        items: { stringValue: JSON.stringify(items) },
        at: { timestampValue: new Date().toISOString() },
      },
    }),
  });
  if (!res.ok) throw new Error(`Firestore ${res.status}`);
  return items.filter((it) => it.waybill).length;
}

// lotte.js가 단계를 바꿀 때마다 윙발주 요청 문서에 알리고, 끝나면 결과를 적고 창을 닫는다.
// 멈춘 단계(manual)는 사람이 롯데 창에서 이어 할 수 있어 running으로 둔다.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes[LOTTE_KEY]) return;
  const now = changes[LOTTE_KEY].newValue;
  const before = changes[LOTTE_KEY].oldValue;
  // 롯데 창의 [멈춤]은 기록을 지운다
  if (!now) {
    if (before && before.reqName && !['waybills', 'error'].includes(before.step)) {
      await patchRequest(before.reqName, { status: 'error', message: '롯데 창에서 멈췄어요' });
    }
    return;
  }
  if (!now.reqName || (before && before.step === now.step && before.status === now.status)) return;
  if (now.step === 'waybills' && (!before || before.step !== 'waybills')) {
    try {
      const n = await saveLotteWaybills(now);
      await patchRequest(now.reqName, { status: 'done', message: `운송장번호 ${n}건 받음` });
    } catch (err) {
      await patchRequest(now.reqName, { status: 'error', message: `운송장번호는 받았는데 윙발주에 못 적었어요: ${err.message}` });
      return;
    }
    if (now.windowId) setTimeout(() => chrome.windows.remove(now.windowId).catch(() => {}), 1500);
    return;
  }
  if (now.step === 'error') {
    await patchRequest(now.reqName, { status: 'error', message: now.status || '롯데에서 멈췄어요' });
    return;
  }
  if (now.status) await patchRequest(now.reqName, { message: now.status });
});

// 요청으로 연 탭이 윙 로그인 화면으로 넘어가면(로그인 풀림) 실패로 적고 탭은 남겨 둔다
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url || /^https:\/\/(wing|advertising)\.coupang\.com\//.test(info.url) || !/login|xauth/i.test(info.url)) return;
  const { jobs = {} } = await chrome.storage.local.get('jobs');
  const job = jobs[tabId];
  // 광고센터는 로그인 화면을 거쳐 저절로 돌아오기도 해서 ads.js가 기다렸다가 판단한다
  if (!job || job.mode === 'ads') return;
  delete jobs[tabId];
  await chrome.storage.local.set({ jobs });
  await patchRequest(job.reqName, { status: 'error', message: '윙 로그인이 풀렸어요 — 그 프로필에서 다시 로그인' });
  if (job.mode === 'kg') await kgFail('조에농원 윙 로그인이 풀렸어요. 로그인하면 바로 다시 세요.', true);
  chrome.tabs.update(tabId, { active: true }).catch(() => {});
});

// 요청이 생기면 offscreen 창(Firestore 구독)이 알려 준다 — 계속 물어보지 않는다.
// 창이 닫혀 있으면 다시 띄우기만 1분마다 확인한다(Firestore 읽기 없음).
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['WORKERS'],
    justification: '윙발주 요청이 생기면 바로 알기 위한 Firestore 구독',
  }).catch((e) => { if (!/single offscreen/i.test(e.message)) console.warn('[구독 창]', e); });
}
// 맥이 잠들었다 깨면 구독 연결이 오류 없이 죽은 채 남기도 한다(12/18 안군농원: 밤새 잠든 뒤 요청을 못 받음).
// 1분 알람 사이가 3분 넘게 벌어졌으면 잠들었던 것 — 구독 창을 새로 띄운다(새 구독이 대기 요청을 바로 알려 줌).
async function restartOffscreen(why) {
  console.warn('[구독 다시 띄움]', why);
  await chrome.offscreen.closeDocument().catch(() => {});
  await ensureOffscreen();
}
chrome.alarms.create('wingRequests', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'wingRequests') return;
  const { lastTick = 0 } = await chrome.storage.local.get('lastTick');
  const now = Date.now();
  await chrome.storage.local.set({ lastTick: now });
  kgTick();
  if (lastTick && now - lastTick > 3 * 60 * 1000) restartOffscreen(`알람 ${Math.round((now - lastTick) / 60000)}분 멈춤(잠자기)`);
  else ensureOffscreen();
});
chrome.runtime.onStartup.addListener(ensureOffscreen);
chrome.runtime.onInstalled.addListener(ensureOffscreen);
ensureOffscreen();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'FIRESTORE_CHANGED') {
    pollRequests();
    return false;
  }
  if (msg.type === 'FIRESTORE_FAILED') {
    // 구독이 끊겼다 — 창을 닫고 다시 띄운다
    console.warn('[구독 끊김]', msg.message);
    chrome.offscreen.closeDocument().catch(() => {}).finally(() => setTimeout(ensureOffscreen, 5000));
    return false;
  }
  // lotte.js: 확장이 연 롯데 창에서만 자동 진행하려고 자기 창 번호를 묻는다(미리보기 창이면 연 창도)
  if (msg.type === 'RESUME_LOTTE') {
    resumeLotte().then(sendResponse, (err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === 'MY_WINDOW') {
    (async () => {
      const tab = sender && sender.tab;
      let openerWindowId = null;
      try {
        if (tab && tab.openerTabId) openerWindowId = (await chrome.tabs.get(tab.openerTabId)).windowId || null;
      } catch (err) {}
      sendResponse({ windowId: (tab && tab.windowId) || null, tabId: (tab && tab.id) || null, openerWindowId });
    })();
    return true;
  }
  if (msg.type === 'FOCUS_MY_WINDOW') {
    const id = sender && sender.tab && sender.tab.windowId;
    if (id) chrome.windows.update(id, { focused: true }).catch(() => {});
    return false;
  }
  if (msg.type === 'AD_SPEND') {
    saveAdSpend(msg);
    return false;
  }
  if (msg.type === 'READY_COUNT') {
    saveReadyCount(msg.businessName, msg.count);
    return false;
  }
  if (msg.type === 'GET_JOB') {
    chrome.storage.local.get('jobs').then(({ jobs = {} }) => {
      const job = sender.tab && jobs[sender.tab.id];
      sendResponse(job && Date.now() - job.at < 10 * 60 * 1000 ? job : null);
    });
    return true;
  }
  if (msg.type === 'JOB_DONE') {
    chrome.storage.local.get('jobs').then(async ({ jobs = {} }) => {
      const tabId = sender.tab && sender.tab.id;
      const job = jobs[tabId];
      if (!job) return;
      delete jobs[tabId];
      await chrome.storage.local.set({ jobs });
      await patchRequest(job.reqName, { status: msg.ok ? 'done' : 'error', message: msg.message || '' });
      if (job.mode === 'kg') await (msg.ok ? kgDone(msg.kg) : kgFail(msg.message || '알 수 없는 오류'));
      // 잘 끝난 탭은 닫고, 실패한 탭은 화면을 볼 수 있게 남겨 둔다
      if (msg.ok) {
        await waitArmedDownload(2 * 60 * 1000);
        chrome.tabs.remove(tabId).catch(() => {});
      }
    });
    return false;
  }
  if (msg.type === 'JOB_STEP') {
    chrome.storage.local.get('jobs').then(({ jobs = {} }) => {
      const job = sender.tab && jobs[sender.tab.id];
      if (job) patchRequest(job.reqName, { message: msg.message });
    });
    return false;
  }
  if (msg.type === 'CHECK_UPDATE') {
    checkUpdate().then((changed) => {
      sendResponse({ reloading: changed });
      if (changed) setTimeout(() => chrome.runtime.reload(), 200);
      // 로그인이 풀려 못 센 날은, 다시 로그인해 윙 화면이 열리면 그때 센다
      else if (/^https:\/\/wing\.coupang\.com\//.test((sender.tab && sender.tab.url) || '')) kgTick({ afterLogin: true });
    }, () => sendResponse({ reloading: false }));
    return true;
  }
  if (msg.type === 'ARM') {
    armedAt = Date.now();
    lastDownloadUrl = null;
    armedName = msg.fileName || '';
    armedDownloadId = null;
    return false;
  }
  if (msg.type === 'LAST_DOWNLOAD_URL') {
    sendResponse(lastDownloadUrl);
    return false;
  }
  if (msg.type === 'SAVE_LOG') {
    saveLog(msg.log, msg.page, msg.prefix);
    return false;
  }
  if (msg.type === 'FETCH_FILE') {
    fetchFile(msg.url).then((base64) => sendResponse({ base64 }), (e) => sendResponse({ error: e.message }));
    return true;
  }
  if (msg.type === 'SEND_INBOX') {
    sendInbox(msg).then(() => sendResponse({ ok: true }), (e) => sendResponse({ error: e.message }));
    return true;
  }
  return false;
});
