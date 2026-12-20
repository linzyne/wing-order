// 윙 판매자 로그인 화면(xauth)에 이 크롬 프로필에 저장한 아이디·비밀번호를 채워 둔다.
// 윙이 칸에 autocomplete="off"를 걸어 크롬 비밀번호 저장만으로는 저절로 안 채워진다.
// 로그인 버튼은 누르지 않는다(틀린 비밀번호로 되풀이해 계정이 잠기지 않게).
(() => {
  const KEY = 'wingCredentials';

  const setValue = (el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const fill = (c) => {
    const id = document.querySelector('#kc-form-login input[name="username"]');
    const pw = document.querySelector('#kc-form-login input[name="password"]');
    if (!c || !c.id || !c.pw || !id || !pw) return;
    // 다른 아이디를 직접 넣었거나 이미 입력 중이면 건드리지 않는다
    if ((id.value && id.value !== c.id) || pw.value) return;
    if (!id.value) setValue(id, c.id);
    setValue(pw, c.pw);
  };

  chrome.storage.local.get(KEY, (r) => fill(r && r[KEY]));
  // 로그인 화면을 띄워 둔 채 확장 아이콘에서 저장하면 바로 채운다
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch[KEY]) fill(ch[KEY].newValue);
  });
})();
