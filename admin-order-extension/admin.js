// 업체 어드민(adminplus) 화면 왼쪽 아래 작은 패널.
// 윙발주에서 이 업체·사업자 앞으로 보낸 발주서가 오면:
// 주문입력 → 대량 주문입력(엑셀) → 공통 엑셀파일 → 파일 넣기 → '다음: 엑셀 내용 확인' 까지 누르고 멈춘다.
// 내용 확인·제품 매칭·주문 등록은 사람이 한다.
// 오더플로(app.orderflow.kr)에서는 발주서는 안 받고, 상품 화면 '옵션별 가격·재고'에서 옵션 골라 시트 복사만 한다.
(() => {
  if (window.__adminOrderPanel) return;
  window.__adminOrderPanel = true;

  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const host = location.host;
  const pickOnly = host === 'app.orderflow.kr';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad = (n) => String(n).padStart(2, '0');

  // ── 진단 로그 (패널의 '로그'를 누르면 다운로드 폴더에 어드민발주로그_*.json) ──
  const log = [];
  const L = (text) => {
    const d = new Date();
    log.push(`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${text}`);
  };
  const saveLog = () => chrome.runtime.sendMessage({ type: 'SAVE_LOG', log: log.slice(), page: location.href });

  // ── 패널 ──
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:2147483647;width:104px;background:#fff;color:#3f3f46;border:1px solid #e4e4e7;border-radius:10px;padding:6px;font:11px/1.35 -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.08);display:flex;flex-direction:column;gap:4px';
  box.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:4px">
      <span style="font-size:10px;font-weight:800;color:#2563eb;letter-spacing:-.2px">윙발주</span>
      <span data-k="log" title="진단 로그 받기" style="font-size:9px;color:#a1a1aa;cursor:pointer">로그</span>
    </div>
    <span data-k="label" title="눌러서 업체명·사업자명 바꾸기 (윙발주에 적힌 이름과 같아야 함)" style="font-size:10px;font-weight:700;color:#52525b;background:#f4f4f5;border-radius:5px;padding:2px 5px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
    <input data-k="company" placeholder="업체명" style="display:none;width:100%;box-sizing:border-box;background:#fafafa;color:#18181b;border:1px solid #e4e4e7;border-radius:5px;padding:3px 5px;font-size:10px;outline:none">
    <input data-k="business" placeholder="사업자명" style="display:none;width:100%;box-sizing:border-box;background:#fafafa;color:#18181b;border:1px solid #e4e4e7;border-radius:5px;padding:3px 5px;font-size:10px;outline:none">
    <button data-k="retry" title="마지막으로 받은 발주서를 다시 올리기" style="display:none;background:#fff;color:#2563eb;border:1px solid #93c5fd;border-radius:6px;padding:4px 0;font-size:10px;font-weight:800;cursor:pointer">다시 올리기</button>
    <button data-k="pickcopy" title="고른 옵션을 '상품명 [탭] 공급가' 줄로 복사 — 시트에서 견적 > 어드민 품목 넣기에 붙여넣기" style="display:none;background:#2563eb;color:#fff;border:0;border-radius:6px;padding:4px 0;font-size:10px;font-weight:800;cursor:pointer"></button>
    <span data-k="pickclear" style="display:none;font-size:9px;color:#a1a1aa;cursor:pointer;text-align:center">고른 것 비우기</span>
    <div data-k="msg" style="font-size:9px;color:#71717a;white-space:pre-wrap;word-break:break-all">기다리는 중</div>`;
  document.documentElement.appendChild(box);
  const $ = (k) => box.querySelector(`[data-k="${k}"]`);
  if (pickOnly) {
    box.style.display = 'none'; // 고를 옵션이 있는 화면에서만 보임
    box.firstElementChild.style.display = 'none';
  }
  const show = (text, color) => {
    $('msg').textContent = text;
    $('msg').style.color = color || '#71717a';
  };

  // 업체명·사업자명은 어드민 주소마다 저장. 업체명은 탭 제목 '마니팜 - 셀라 : ADMINPLUS' 에서 짐작하고,
  // 사업자명(윙발주의 안군농원·조에농원 등)은 어드민 로그인 이름과 달라서 처음 한 번 직접 적는다.
  const storeKey = `names:${host}`;
  let names = { company: '', business: '' };
  const guessNames = () => {
    const m = document.title.match(/^\s*(.+?)\s*-/);
    return { company: m ? m[1] : '', business: '' };
  };
  const showNames = () => {
    if (pickOnly) return;
    const ok = names.company && names.business;
    $('label').style.display = ok ? 'block' : 'none';
    $('label').textContent = ok ? `${names.company} · ${names.business}` : '';
    $('company').style.display = ok ? 'none' : 'block';
    $('business').style.display = ok ? 'none' : 'block';
    $('company').value = names.company;
    $('business').value = names.business;
  };
  const saveNames = () => {
    const company = $('company').value.trim();
    const business = $('business').value.trim();
    if (!company || !business) return;
    names = { company, business };
    chrome.storage.local.set({ [storeKey]: names });
    showNames();
  };
  ['company', 'business'].forEach((k) => {
    $(k).addEventListener('keydown', (e) => { if (e.key === 'Enter') saveNames(); });
    $(k).addEventListener('change', saveNames);
  });
  $('label').addEventListener('click', () => {
    $('label').style.display = 'none';
    $('company').style.display = 'block';
    $('business').style.display = 'block';
    $('company').focus();
  });
  $('log').addEventListener('click', saveLog);

  // ── 화면 찾기 도우미 ──
  const visible = (el) => !!(el && el.getClientRects().length);
  const text = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const waitFor = async (fn, ms, step = 250) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  };
  // 어드민은 버튼을 <button> 말고 <input type="submit" value="검색하기"> 로도 만든다(12/14)
  const btnText = (el) => (el.tagName === 'INPUT' ? (el.value || '').replace(/\s+/g, ' ').trim() : text(el));
  const findButton = (label) => [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a, [role="button"]')]
    .find((b) => visible(b) && !box.contains(b) && btnText(b) === label) || null;

  const toFile = (b64, name) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type: XLSX_MIME });
  };

  // ── 올리기 ──
  let busy = false;
  let lastItem = null;
  async function upload(item) {
    busy = true;
    lastItem = item;
    $('retry').style.display = 'none';
    L(`받음: ${item.fileName} (${item.rowCount}행)`);
    show(`${item.label} ${item.rowCount}행 받음\n올리는 중…`, '#2563eb');
    try {
      // 대량 주문입력(엑셀) 화면으로
      if (!location.hash.startsWith('#/excel')) {
        L(`화면 이동: ${location.hash} → #/excel`);
        location.hash = '#/excel';
      }
      const input = await waitFor(() => document.querySelector('input[type="file"][accept*="xls"]'), 15000);
      if (!input) throw new Error('엑셀 올리는 칸을 못 찾음');

      // 업로드 방식: 공통 엑셀파일
      const common = [...document.querySelectorAll('input[name="exeluploadtype"]')]
        .find((r) => text(r.closest('label') || r.parentElement).includes('공통 엑셀파일'));
      if (!common) throw new Error("'공통 엑셀파일' 선택칸을 못 찾음");
      if (!common.checked) {
        common.click();
        await sleep(300);
        L('공통 엑셀파일 선택');
      }

      // 개인정보 제3자 제공 동의는 직접 체크해야 한다
      const agree = [...document.querySelectorAll('input[type="checkbox"]')]
        .find((c) => text(c.closest('label') || c.parentElement).includes('동의'));
      if (agree && !agree.checked) throw new Error("'개인정보 제3자 제공 동의'를 체크한 뒤 '다시 올리기'를 눌러 주세요");

      // 파일 넣기
      const dt = new DataTransfer();
      dt.items.add(toFile(item.fileBase64, item.fileName));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      L('파일 넣음');
      const shown = await waitFor(() => document.body.innerText.includes(item.fileName), 5000);
      L(shown ? '화면에 파일 이름 보임' : '화면에 파일 이름 안 보임(계속 진행)');

      // 다음: 엑셀 내용 확인
      const next = await waitFor(() => {
        const b = findButton('다음: 엑셀 내용 확인');
        return b && !b.disabled ? b : null;
      }, 5000);
      if (!next) throw new Error("'다음: 엑셀 내용 확인' 버튼이 안 눌림");
      next.click();
      L('다음: 엑셀 내용 확인 누름');
      const moved = await waitFor(() => !findButton('다음: 엑셀 내용 확인'), 10000);
      if (!moved) throw new Error('내용 확인 화면으로 안 넘어감 — 화면의 안내를 확인해 주세요');
      L('내용 확인 화면');
      show(`${item.label} ${item.rowCount}행 올림\n내용 확인 후 직접 등록하세요`, '#16a34a');
    } catch (e) {
      L(`실패: ${e.message}`);
      show(`실패: ${e.message}`, '#dc2626');
      $('retry').style.display = 'block';
    } finally {
      busy = false;
    }
  }
  $('retry').addEventListener('click', () => { if (lastItem && !busy) upload(lastItem); });

  // ── 상품 상세보기 '구성상품'에서 옵션 골라 구글 시트용으로 복사 ──
  // 구성상품 표(th.col_name·th.col_price)의 각 줄 제품명 앞에 체크칸을 붙인다. 공급가 = 줄의 첫 td.col_price(￦9,000).
  // 오더플로는 옵션별 가격·재고 표의 td[data-label="옵션명"]·td[data-label="공급가"](5,025원).
  // 복사하면 고른 순서대로 "상품명\t공급가" 줄 → 시트의 견적 메뉴(시트스크립트.gs)가 고른 칸·세 칸 오른쪽에 2줄씩 넣는다.
  const picked = new Map(); // 상품명 → 공급가

  function showPicks() {
    const n = picked.size;
    $('pickcopy').style.display = n ? 'block' : 'none';
    $('pickclear').style.display = n ? 'block' : 'none';
    $('pickcopy').textContent = `시트 복사 ${n}개`;
  }

  function scanOptions() {
    let found = 0;
    for (const row of document.querySelectorAll('table tbody tr')) {
      const nameCell = row.querySelector('td.col_name, td[data-label="옵션명"]');
      const priceCell = row.querySelector('td.col_price, td[data-label="공급가"]');
      if (!nameCell || !priceCell) continue;
      const name = text(nameCell);
      const price = text(priceCell).replace(/[^\d]/g, '');
      if (!name || !price) continue;
      found++;
      let cb = row.querySelector('input[data-pick]');
      if (!cb) {
        cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.setAttribute('data-pick', '');
        cb.style.cssText = 'width:15px;height:15px;margin:0 8px 0 0;vertical-align:middle;cursor:pointer;accent-color:#2563eb';
        cb.addEventListener('click', (e) => e.stopPropagation());
        cb.addEventListener('change', () => {
          if (cb.checked) picked.set(cb.dataset.name, cb.dataset.price);
          else picked.delete(cb.dataset.name);
          row.style.background = cb.checked ? '#eff6ff' : '';
          showPicks();
        });
        // 제품명 글자가 든 가장 안쪽 칸(p) 앞에
        const inner = [...nameCell.querySelectorAll('*')].filter((el) => !el.children.length && text(el)).pop() || nameCell;
        inner.prepend(cb);
      }
      cb.dataset.name = name;
      cb.dataset.price = price;
      cb.checked = picked.has(name);
      row.style.background = cb.checked ? '#eff6ff' : '';
    }
    if (pickOnly) box.style.display = found || picked.size ? 'flex' : 'none';
  }
  let scanTimer = 0;
  new MutationObserver(() => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanOptions, 300);
  }).observe(document.body, { childList: true, subtree: true });

  async function copyText(s) {
    try {
      await navigator.clipboard.writeText(s);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = s;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
  }
  $('pickcopy').addEventListener('click', async () => {
    const lines = [...picked].map(([name, price]) => `${name}\t${price}`);
    await copyText(lines.join('\n'));
    L(`시트 복사 ${lines.length}개`);
    show(`${lines.length}개 복사함\n시트: 견적 > 어드민 품목 넣기`, '#16a34a');
  });
  $('pickclear').addEventListener('click', () => {
    picked.clear();
    scanOptions();
    showPicks();
  });

  // ── 윙발주에서 온 발주서 기다리기 ──
  async function poll() {
    if (busy || !names.company || !names.business) return;
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'TAKE', company: names.company, business: names.business });
    } catch (e) {
      // 확장 본체와 연결이 끊김(확장을 다시 불러옴 등). 예전엔 조용히 넘어가 '기다리는 중'만 보여 헷갈렸다.
      L(`확장 연결 끊김: ${e?.message || e}`);
      show('확장 연결 끊김\n이 탭 새로고침', '#dc2626');
      return;
    }
    if (!res) { L('확장 응답 없음'); show('확장 응답 없음\nchrome://extensions ↻ 뒤 새로고침', '#dc2626'); return; }
    if (res.error) { L(`목록 실패: ${res.error}`); show(`발주서 목록 실패\n${res.error}`, '#dc2626'); return; }
    if (!res.item && /실패|끊김|응답/.test($('msg').textContent)) show('기다리는 중');
    if (res.item) {
      await upload(res.item);
      // 같은 업체 앞으로 하나 더 와 있을 수 있다
      poll();
    }
  }
  // 발주서·송장 요청이 오면 확장 뒤편이 알려 준다 (계속 물어보지 않음)
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'OUTBOX_CHANGED') { poll(); checkInvoiceRequests(); }
  });
  // 이 탭으로 돌아올 때도 한 번 확인한다(알림을 놓쳤어도 탭을 보면 바로 가져감)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(); });

  // ── 윙발주 '송장 가져오기': 배송중 목록 엑셀을 받아 윙발주로 돌려준다 ──
  // 엑셀 파일은 admin-main.js(화면 쪽)가 어드민의 파일 주소를 가로채 읽어 넘겨준다.
  const doneKey = `invoiceDone:${host}`;
  let invoiceBusy = false;
  // 어드민 탭은 며칠씩 열려 있어 옛 날짜·옛 목록을 붙들고 있으므로, 요청마다 배송중 화면을 새로 열고 나서 받는다.
  // 새로 열리는 동안 요청을 이 탭에 적어 둔다.
  const PENDING = '__wingInvoicePending';
  const takePending = () => {
    try {
      const p = JSON.parse(sessionStorage.getItem(PENDING) || 'null');
      sessionStorage.removeItem(PENDING);
      return p && Date.now() - p.at < 60000 ? p : null;
    } catch { return null; }
  };
  const waitXlsx = (ms) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { window.removeEventListener('message', on); reject(new Error('엑셀 파일을 못 받음')); }, ms);
    function on(e) {
      if (e.source !== window || e.data?.source !== 'wing-admin-main') return;
      clearTimeout(t);
      window.removeEventListener('message', on);
      if (e.data.type === 'WING_XLSX') resolve(e.data);
      else reject(new Error(e.data.message || '엑셀 파일 받기 실패'));
    }
    window.addEventListener('message', on);
  });

  // 목록 맨 아래 건수 선택(20건 ▾)을 500건으로 — 기본 select 이든 직접 만든 드롭다운이든
  async function setPageSize500() {
    const sel = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => /^\s*500\s*건/.test(o.text)));
    if (sel) {
      const opt = [...sel.options].find((o) => /^\s*500\s*건/.test(o.text));
      sel.value = opt.value;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      L('건수: 500건 (select)');
      await sleep(500);
      return;
    }
    const leaf = (re) => [...document.querySelectorAll('button, div, span, li')]
      .filter((el) => visible(el) && !box.contains(el) && re.test(text(el)) && [...el.children].every((c) => !re.test(text(c))));
    const opener = leaf(/^\d+\s*건$/).pop();
    if (!opener) { L('건수 선택 못 찾음'); return; }
    if (/^500\s*건$/.test(text(opener))) return;
    opener.click();
    const opt = await waitFor(() => leaf(/^500\s*건$/)[0], 3000);
    if (!opt) { L('500건 항목 못 찾음'); return; }
    opt.click();
    L('건수: 500건');
    await sleep(800);
  }

  async function fetchShippingExcel() {
    // 주문리스트 - 배송중
    if (location.hash !== '#/order?status=5') {
      L(`화면 이동: ${location.hash} → 배송중`);
      location.hash = '#/order?status=5';
      await sleep(1500);
    }
    const allBtn = await waitFor(() => findButton('전체주문 엑셀다운로드'), 15000);
    if (!allBtn) throw new Error("'전체주문 엑셀다운로드' 버튼을 못 찾음");
    // 건수를 바꾸면 목록을 다시 불러오므로 기간을 고르기 전에 먼저 바꾼다(늦게 온 옛 목록이 덮지 않게)
    await setPageSize500();
    // 기본 기간에는 오늘 주문이 빠질 수 있어서 '오늘'로 바꿔 다시 검색.
    // 날짜 칸 글자를 직접 바꾸지는 않는다: 글자만 오늘이 되고 검색은 옛 기간으로 나가 어제 목록을 받던 것(12/11).
    const d = new Date();
    const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    // '오늘' 빠른 기간 버튼: 태그가 무엇이든(div·input 버튼 포함) '어제'·'지난일주일'과 같은 줄에 있는 '오늘'.
    // 예전엔 button·span 등만 찾아서 못 찾고, 어드민이 기억한 지난 기간(어제)으로 받아 오던 것(12/10).
    const ownText = (el) => (el.tagName === 'INPUT' ? el.value || '' : text(el)).replace(/\s+/g, '');
    const periodCands = [...document.querySelectorAll('body *')].filter((el) => {
      if (!visible(el) || box.contains(el) || ownText(el) !== '오늘') return false;
      if ([...el.children].some((c) => ownText(c) === '오늘')) return false; // 가장 안쪽 것만
      for (let p = el.parentElement, i = 0; p && i < 4; p = p.parentElement, i++) {
        const t = text(p);
        if (t.includes('어제') && t.includes('지난일주일')) return true;
      }
      return false;
    });
    // 안쪽 글자 칸보다 눌리는 요소(button·a·label 등)가 있으면 그걸 누름
    const leafToday = periodCands[0];
    const period = leafToday && (leafToday.closest('button, a, label, [role="button"], [role="tab"], li') || leafToday);
    const press = (el) => {
      const r = el.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      el.dispatchEvent(new PointerEvent('pointerdown', o));
      el.dispatchEvent(new MouseEvent('mousedown', o));
      el.dispatchEvent(new PointerEvent('pointerup', o));
      el.dispatchEvent(new MouseEvent('mouseup', o));
      el.click();
    };
    if (period) { press(period); await sleep(500); }
    const desc = (el) => el ? `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? ' .' + el.className.trim().split(/\s+/).join('.') : ''}>` : '없음';
    L(`오늘 버튼: ${desc(period)} (후보 ${periodCands.length}개)`);
    if (!period) throw new Error("'오늘' 기간 버튼을 못 찾음");
    const searchBtn = await waitFor(() => findButton('검색하기'), 3000);
    if (!searchBtn) {
      L(`검색 줄 구조: ${(document.querySelector('.ox-search-inline')?.parentElement || leafToday.closest('table, form'))?.outerHTML.slice(0, 3000) || '없음'}`);
      throw new Error("'검색하기' 버튼을 못 찾음");
    }

    // 기간 칸이 아니라 목록에 실제로 뜬 주문일시(2026-12-11 10:06)로 확인한다
    const listState = () => {
      const body = document.body.innerText;
      const list = body.slice(body.lastIndexOf('전체주문 엑셀다운로드'));
      const days = [...list.matchAll(/(\d{4}-\d{2}-\d{2})\s+\d{2}:\d{2}/g)].map((m) => m[1]);
      const m = list.match(/\d+\s*-\s*\d+\s*\/\s*([\d,]+)\s*건/);
      return { days, old: days.filter((x) => x !== today), count: m ? Number(m[1].replace(/,/g, '')) : days.length };
    };
    let st = null;
    for (let tryNo = 1; tryNo <= 3; tryNo++) {
      if (tryNo > 1) { press(period); await sleep(500); }
      searchBtn.click();
      await sleep(1500);
      // 같은 결과가 1초 넘게 이어지고 옛 날짜가 없으면 다 뜬 것
      let prev = '';
      let same = 0;
      const end = Date.now() + 6000;
      while (Date.now() < end) {
        st = listState();
        const key = `${st.count}|${st.days.join()}`;
        same = key === prev ? same + 1 : 0;
        prev = key;
        if (st.old.length === 0 && same >= (st.count ? 4 : 12)) break; // 빈 목록은 아직 안 뜬 걸 수 있어 더 기다림
        await sleep(300);
      }
      L(`검색 ${tryNo}번째: ${st.count}건, 주문일 ${[...new Set(st.days)].join(', ') || '없음'}`);
      if (st.old.length === 0) break;
    }
    if (st.old.length > 0) {
      L(`기간 줄 구조: ${(leafToday.parentElement?.parentElement?.outerHTML || '').slice(0, 1500)}`);
      throw new Error(`오늘로 검색해도 ${st.old[0]} 목록이 나옴`);
    }
    const count = st.count;
    if (!count) return { rowCount: 0 };
    L(`배송중 ${count}건`);

    window.postMessage({ source: 'wing-admin', type: 'WING_CAPTURE' }, location.origin);
    const got = waitXlsx(20000);
    allBtn.click();
    const dlBtn = await waitFor(() => findButton('엑셀다운로드'), 8000);
    if (!dlBtn) throw new Error("엑셀 항목 창의 '엑셀다운로드' 버튼을 못 찾음");
    dlBtn.click();
    const file = await got;
    // 항목 창이 남아 있으면 닫기
    // 안내 팝업·알림에도 닫기가 있어 엑셀 창 것을 먼저
    const modalClose = [...document.querySelectorAll('.pn-prt-modal-close')].find(visible);
    const close = modalClose || [...document.querySelectorAll('button')].find((b) => visible(b) && !box.contains(b) && /닫기|close/i.test(b.getAttribute('aria-label') || b.title || ''));
    if (findButton('엑셀다운로드') && close) close.click();
    L(`엑셀 받음: ${file.fileName}`);
    return { rowCount: count, fileName: file.fileName, fileBase64: file.fileBase64 };
  }

  async function checkInvoiceRequests() {
    if (invoiceBusy || busy || !names.company || !names.business) return;
    invoiceBusy = true;
    try {
      const pending = takePending();
      let ids;
      if (pending) {
        ids = pending.ids;
        log.unshift(...pending.log);
        L('화면 새로 열림');
      } else {
        const res = await chrome.runtime.sendMessage({ type: 'INVOICE_REQS' }).catch(() => null);
        if (!res || res.error) { if (res?.error) L(`송장 요청 목록 실패: ${res.error}`); return; }
        const done = (await chrome.storage.local.get(doneKey))[doneKey] || [];
        const todo = res.items.filter((r) => !done.includes(r.requestId));
        if (todo.length === 0) return;
        // 같이 온 요청은 한 번만 받아 다 같이 답한다
        ids = todo.map((r) => r.requestId);
        await chrome.storage.local.set({ [doneKey]: [...done, ...ids].slice(-50) });
        L(`송장 요청 받음 (${ids.length})`);
        sessionStorage.setItem(PENDING, JSON.stringify({ ids, at: Date.now(), log: log.slice(-30) }));
        location.hash = '#/order?status=5';
        location.reload();
        await sleep(15000); // 새로 열리면 여기서 끊긴다
        takePending();
        L('화면이 새로 안 열림 — 그대로 진행');
      }
      show('송장 가져오는 중…', '#2563eb');
      let out;
      try {
        out = await fetchShippingExcel();
        show(`송장 ${out.rowCount}건 보냄`, '#16a34a');
      } catch (e) {
        L(`송장 실패: ${e.message}`);
        show(`송장 실패: ${e.message}`, '#dc2626');
        out = { error: e.message };
        saveLog(); // 실패하면 로그를 저절로 남긴다
      }
      for (const requestId of ids) {
        const put = await chrome.runtime.sendMessage({ type: 'INVOICE_PUT', item: { requestId, company: names.company, business: names.business, ...out } }).catch((e) => ({ error: e.message }));
        if (put?.error) L(`송장 보내기 실패: ${put.error}`);
      }
    } finally {
      invoiceBusy = false;
    }
  }

  if (pickOnly) {
    show('옵션 골라 시트 복사');
    scanOptions();
    return;
  }
  chrome.storage.local.get(storeKey, (got) => {
    names = got[storeKey] || guessNames();
    if (names.company && names.business && !got[storeKey]) chrome.storage.local.set({ [storeKey]: names });
    showNames();
    L(`시작: ${host} ${names.company} · ${names.business}`);
    poll();
    checkInvoiceRequests();
  });
})();
