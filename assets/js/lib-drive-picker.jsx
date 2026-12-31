/* ═══════════════════════════════════════════════════════════════
   Google Drive Picker + 로컬 파일 하이브리드 · 엑셀 파싱 유틸

   기능:
   - loadXlsxLib()        : SheetJS(xlsx.js) 동적 로드
   - loadGoogleApis()     : Google API + GIS 스크립트 로드
   - pickFromDrive()      : Google Drive Picker 팝업으로 xlsx 선택 → Blob 반환
   - pickFromLocal()      : 로컬 파일 선택 다이얼로그 → Blob 반환
   - parseInstallXlsx()   : 설치비 내역서 xlsx → 항목 배열
   - parseProductXlsx()   : 제품내역서 xlsx → 항목 배열 + 요약
   - hasDriveCredentials(): API Key + Client ID 저장 여부
═══════════════════════════════════════════════════════════════ */

// ─── 인증 정보 관리 (localStorage) ───
const GDRIVE_KEYS = {
  apiKey: 'hb.gdrive.apiKey',
  clientId: 'hb.gdrive.clientId',
};

const getGDriveApiKey = () => (localStorage.getItem(GDRIVE_KEYS.apiKey) || '').trim();
const getGDriveClientId = () => (localStorage.getItem(GDRIVE_KEYS.clientId) || '').trim();
const setGDriveApiKey = (v) => v ? localStorage.setItem(GDRIVE_KEYS.apiKey, v.trim()) : localStorage.removeItem(GDRIVE_KEYS.apiKey);
const setGDriveClientId = (v) => v ? localStorage.setItem(GDRIVE_KEYS.clientId, v.trim()) : localStorage.removeItem(GDRIVE_KEYS.clientId);
const hasDriveCredentials = () => !!(getGDriveApiKey() && getGDriveClientId());

// ─── 스크립트 동적 로드 헬퍼 ───
const _loadedScripts = {};
function loadScript(src) {
  if (_loadedScripts[src]) return _loadedScripts[src];
  _loadedScripts[src] = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('스크립트 로드 실패: ' + src));
    document.head.appendChild(s);
  });
  return _loadedScripts[src];
}

// ─── SheetJS(xlsx.js) 로드 (CDN 폴백 3중) ───
async function loadXlsxLib() {
  if (window.XLSX) return window.XLSX;
  const cdns = [
    'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
    'https://unpkg.com/xlsx@0.18.5/dist/xlsx.full.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  ];
  let lastErr;
  for (const url of cdns) {
    try {
      await loadScript(url);
      if (window.XLSX) return window.XLSX;
    } catch (e) { lastErr = e; }
  }
  throw new Error('엑셀 라이브러리(XLSX) 로드 실패. 인터넷 연결을 확인해주세요.' + (lastErr ? ' (' + lastErr.message + ')' : ''));
}

// ─── Google API + GIS 로드 ───
let _gapiInited = false;
let _gisInited = false;
let _tokenClient = null;
let _accessToken = null;
let _accessTokenExp = 0;

// 토큰을 브라우저에 보관(약 1시간) → 새로고침·다른 계약으로 이동해도 Google 로그인 창이 다시 뜨지 않음
const GDRIVE_TOKEN_KEY = 'hb.gdrive.token';
try {
  const saved = JSON.parse(localStorage.getItem(GDRIVE_TOKEN_KEY) || 'null');
  if (saved && saved.t && saved.exp > Date.now() + 60000) { _accessToken = saved.t; _accessTokenExp = saved.exp; }
} catch (e) { /* 무시 */ }
const hasDriveToken = () => !!_accessToken && _accessTokenExp > Date.now() + 60000;
const clearDriveToken = () => {
  _accessToken = null; _accessTokenExp = 0;
  try { localStorage.removeItem(GDRIVE_TOKEN_KEY); } catch (e) {}
};

async function loadGoogleApis() {
  if (!hasDriveCredentials()) {
    throw new Error('Google Drive 인증 정보가 설정되지 않았습니다. 설정 화면에서 API Key와 Client ID를 등록하세요.');
  }
  await Promise.all([
    loadScript('https://apis.google.com/js/api.js'),
    loadScript('https://accounts.google.com/gsi/client'),
  ]);
  // gapi 로드
  if (!_gapiInited) {
    await new Promise((resolve) => window.gapi.load('client:picker', resolve));
    await window.gapi.client.init({
      apiKey: getGDriveApiKey(),
      discoveryDocs: ['https://www.googleapis.com/discovery/v1/apis/drive/v3/rest'],
    });
    _gapiInited = true;
  }
  // GIS 토큰 클라이언트 초기화
  if (!_gisInited) {
    _tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: getGDriveClientId(),
      // drive: 폴더 생성/수정 (SiteFoldersCard 에서 필요)
      // 기존 drive.readonly 로도 xlsx 다운로드는 가능하지만 폴더 생성을 위해 확장
      scope: 'https://www.googleapis.com/auth/drive',
      callback: (resp) => _onTokenResponse(resp),
      // 팝업이 막히거나(popup_failed_to_open) 사용자가 닫으면(popup_closed) 여기로만 알려줌.
      // (예전에는 이걸 받지 않아 기다림이 끝나지 않았고 → 지출품의서 저장 등이 '저장 중'에서 멈춰 시트에 반영 안 됨)
      error_callback: (err) => _onTokenResponse({ error: (err && err.type) || 'popup_error', error_description: err && err.message }),
    });
    _gisInited = true;
  }
}

// ─── OAuth 액세스 토큰 획득 ───
// 토큰을 받으면 gapi.client 에도 자동으로 주입 → gapi.client.drive.files.list 등이
// 인증된 요청을 보낼 수 있게 된다 (이걸 안 하면 400 Bad Request 발생)
function _applyTokenToGapi(token) {
  try {
    if (token && window.gapi?.client?.setToken) {
      window.gapi.client.setToken({ access_token: token });
    }
  } catch (e) { /* gapi.client 아직 미로드 */ }
}

// 진행 중인 로그인 요청은 하나만 — 동시에 여러 곳(증빙 업로드·현장 폴더·PDF 저장 등)에서 불러도
// 같은 결과를 함께 받는다. (예전에는 나중 요청이 앞 요청의 콜백을 덮어써서 앞 작업이 끝없이 기다림)
let _pendingToken = null;   // { promise, resolve, reject, timer }
const TOKEN_WAIT_MS = 90 * 1000;   // 로그인 창에서 90초 동안 응답이 없으면 포기 (저장은 계속 진행)

// ─── 자동 로그인: 한 번 고른 Google 계정을 기억 ───
// 브라우저에 Google 계정이 여러 개면 매번 '계정을 선택하세요' 창이 떴음.
// 처음 고른 계정의 이메일을 앱 사용자별로 저장해 두고 다음부터 그 계정으로 바로 로그인(창이 잠깐 떴다 닫힘).
const GDRIVE_HINT_KEY = 'hb.gdrive.hint';
function _hintKey() {
  try { const u = typeof getAuthUser === 'function' ? getAuthUser() : null; return u && u.id ? GDRIVE_HINT_KEY + '.' + u.id : GDRIVE_HINT_KEY; }
  catch (e) { return GDRIVE_HINT_KEY; }
}
const getDriveLoginHint = () => { try { return localStorage.getItem(_hintKey()) || ''; } catch (e) { return ''; } };
const setDriveLoginHint = (email) => { try { email ? localStorage.setItem(_hintKey(), email) : localStorage.removeItem(_hintKey()); } catch (e) {} };

// 로그인된 계정 이메일 확인 (Drive 권한만으로 가능 — 추가 동의 없음)
async function _rememberDriveAccount(token) {
  try {
    const r = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) return;
    const j = await r.json();
    const email = j && j.user && j.user.emailAddress;
    if (email) setDriveLoginHint(email);
  } catch (e) { /* 무시 — 다음 로그인 때 계정 선택 창이 뜰 뿐 */ }
}

function _saveToken(resp) {
  _accessToken = resp.access_token;
  _accessTokenExp = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
  _tokenChecked = true;
  try { localStorage.setItem(GDRIVE_TOKEN_KEY, JSON.stringify({ t: _accessToken, exp: _accessTokenExp })); } catch (e) {}
  _applyTokenToGapi(resp.access_token);
  _rememberDriveAccount(resp.access_token);
  try { window.dispatchEvent(new CustomEvent('hb:drive-token', { detail: { exp: _accessTokenExp } })); } catch (e) {}
}

function _onTokenResponse(resp, late) {
  const p = _pendingToken;
  // 로그인 성공 응답은 기다리는 작업이 없어도 저장 (다음 작업에서 바로 사용)
  if (!p) { if (resp && !resp.error && resp.access_token) _saveToken(resp); return; }
  // 창이 닫혔다는 알림이 성공 응답보다 먼저 오는 경우가 있어 잠깐 더 기다림
  if (resp && resp.error === 'popup_closed' && !late) {
    setTimeout(() => { if (_pendingToken === p) _onTokenResponse(resp, true); }, 1500);
    return;
  }
  _pendingToken = null;
  clearTimeout(p.timer);
  if (!resp || resp.error) {
    // resp.error 는 문자열 OR 객체일 수 있음
    const code = typeof resp?.error === 'string' ? resp.error : (resp?.error?.type || JSON.stringify(resp?.error));
    const desc = resp?.error_description || resp?.error_uri || resp?.details || '';
    const HUMAN = {
      'popup_closed_by_user': 'Google 로그인 창을 닫았습니다. 다시 시도하세요.',
      'popup_closed': 'Google 로그인 창이 닫혀 Drive 작업을 건너뛰었습니다. 다시 시도하면 로그인 창이 열립니다.',
      'popup_failed_to_open': 'Google 로그인 창이 열리지 않았습니다 (팝업 차단). 주소창 오른쪽의 팝업 차단 아이콘에서 이 사이트를 허용해 주세요.',
      'timeout': 'Google 로그인 응답이 없어 Drive 작업을 건너뛰었습니다.',
      'access_denied': 'Google 계정 접근이 거부되었습니다. OAuth 동의 화면의 테스트 사용자 목록에 로그인한 계정을 추가하세요.',
      'invalid_client': 'OAuth Client ID가 잘못되었거나, 승인된 JavaScript 원본에 현재 주소가 등록되지 않았습니다.',
      'idpiframe_initialization_failed': 'OAuth 초기화 실패 — Cloud Console에서 승인된 JavaScript 원본에 현재 주소를 등록했는지 확인하세요.',
      'immediate_failed': '자동 로그인에 실패했습니다. 다시 시도해주세요.',
      'unauthorized_client': '이 앱이 승인되지 않았습니다. OAuth 클라이언트 설정을 확인하세요.',
      'unsupported_response_type': 'OAuth 응답 유형이 지원되지 않습니다.',
    };
    const humanMsg = HUMAN[code] || `Google 로그인 실패: ${code}`;
    console.error('[OAuth] Token request failed', resp);
    const err = new Error(desc && !HUMAN[code] ? `${humanMsg} · ${desc}` : humanMsg);
    err.code = code;
    return p.reject(err);
  }
  _saveToken(resp);
  p.resolve(resp.access_token);
}

// 브라우저에 보관했던 토큰은 이번 화면에서 처음 쓸 때 한 번 확인 (다른 계정으로 바꿨거나 취소된 토큰이면
// 401 로 업로드가 계속 실패하던 문제 → 버리고 새로 로그인)
let _tokenChecked = false;
async function _verifyStoredToken() {
  if (_tokenChecked || !_accessToken) return;
  _tokenChecked = true;
  try {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=' + encodeURIComponent(_accessToken));
    if (r.status === 400 || r.status === 401) clearDriveToken();
  } catch (e) { /* 네트워크 오류면 그대로 사용 */ }
}

// 로그인 창 열기 (있으면 재사용). 버튼을 누른 직후에 불러야 팝업이 막히지 않는다.
function _openTokenPopup() {
  if (_pendingToken) return _pendingToken.promise;
  if (!_tokenClient) return Promise.reject(new Error('Google API 가 아직 준비되지 않았습니다. 잠시 후 다시 시도하세요.'));
  const p = {};
  p.promise = new Promise((resolve, reject) => { p.resolve = resolve; p.reject = reject; });
  p.timer = setTimeout(() => _onTokenResponse({ error: 'timeout' }), TOKEN_WAIT_MS);
  _pendingToken = p;
  try {
    // prompt '' : 처음 한 번만 동의 화면, 이후에는 계정 확인만 (창이 잠깐 떴다 닫힘)
    // login_hint : 지난번에 고른 계정으로 바로 진행 (계정 선택 창 생략)
    const hint = getDriveLoginHint();
    _tokenClient.requestAccessToken(hint ? { prompt: '', login_hint: hint, hint } : { prompt: '' });
  } catch (e) {
    _onTokenResponse({ error: 'popup_failed_to_open', error_description: e.message });
  }
  return p.promise;
}

async function requestAccessToken() {
  if (!_tokenChecked && hasDriveToken()) await _verifyStoredToken();
  // 이미 토큰 있으면 재사용 (창 없음), 없으면 로그인 창
  if (hasDriveToken()) {
    _applyTokenToGapi(_accessToken);
    return _accessToken;
  }
  return _openTokenPopup();
}

// 버튼 클릭 직후(다른 await 전에) 부르면, 토큰이 없을 때 로그인 창을 바로 연다 — 팝업 차단을 피하고
// 저장 같은 작업이 시작되기 전에 로그인을 끝낼 수 있게. 토큰이 있거나 Drive 미설정이면 아무것도 안 함.
// 반환: 로그인 진행 Promise (필요 없으면 null). 실패해도 예외를 던지지 않음.
function startDriveLoginIfNeeded() {
  try {
    if (!hasDriveCredentials() || hasDriveToken()) return null;
    const pr = _tokenClient ? _openTokenPopup() : loadGoogleApis().then(_openTokenPopup);
    return pr.catch((e) => { console.warn('[Drive 로그인]', e); return null; });
  } catch (e) { return null; }
}

// Drive 요청이 401(토큰 만료·취소)이면 토큰을 버리고 한 번 다시 로그인해서 재시도
async function driveFetch(url, init) {
  const send = async () => {
    const token = await requestAccessToken();
    return fetch(url, { ...(init || {}), headers: { ...((init && init.headers) || {}), Authorization: 'Bearer ' + token } });
  };
  let res = await send();
  if (res.status === 401) { clearDriveToken(); res = await send(); }
  return res;
}

// ─── Drive Picker 열기 → 파일 선택 → Blob 다운로드 ───
// Google Picker DOM 을 찾아 z-index 를 최상위로 강제 (모달 backdrop · 리사이즈 가능한
// 모달의 transform 스태킹 컨텍스트 위). 최대 z-index 값(2147483647)을 써서 다른 어떤
// 요소보다도 반드시 위에 오도록 한다.
const PICKER_MAX_Z = 2147483647;
// 구글 피커가 창 위치를 window.screen(모니터 전체 해상도) 기준으로 계산하는 경우가 있어,
// 멀티 모니터·디스플레이 배율(125%/150% 등)이 섞인 환경에서는 다이얼로그가 실제 브라우저
// 뷰포트 밖으로 밀려나 보이는 문제가 있었다. z-index 강제와 같은 타이밍(뮤테이션 관찰)에
// 다이얼로그 위치도 함께 뷰포트 안으로 당겨온다.
function _forceZ(el) {
  try {
    const cls = String(el.className || (el.getAttribute && el.getAttribute('class')) || '');
    const isBg = /dialog-bg|picker-bg/i.test(cls);
    // 배경(반투명 딤드)은 다이얼로그보다 1 낮게 — 그래도 페이지의 다른 모든 요소보다는 위
    el.style.setProperty('z-index', isBg ? String(PICKER_MAX_Z - 1) : String(PICKER_MAX_Z), 'important');
    if (getComputedStyle(el).position === 'static') el.style.setProperty('position', 'fixed', 'important');

    if (isBg) {
      // 배경은 항상 브라우저 뷰포트 전체를 덮도록 강제 (잘못된 좌표로 계산되어도 무관하게)
      el.style.setProperty('position', 'fixed', 'important');
      el.style.setProperty('top', '0', 'important');
      el.style.setProperty('left', '0', 'important');
      el.style.setProperty('right', '0', 'important');
      el.style.setProperty('bottom', '0', 'important');
      el.style.setProperty('width', '100%', 'important');
      el.style.setProperty('height', '100%', 'important');
    } else if (/picker-dialog/i.test(cls) && !/content|buttons/i.test(cls)) {
      // 다이얼로그 본체: 계산된 위치가 실제 브라우저 창(뷰포트) 밖이면 안쪽으로 당겨온다
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const vw = window.innerWidth, vh = window.innerHeight;
        let left = rect.left, top = rect.top;
        if (rect.right > vw) left = Math.max(0, vw - rect.width);
        if (rect.bottom > vh) top = Math.max(0, vh - rect.height);
        if (left < 0) left = 0;
        if (top < 0) top = 0;
        if (Math.abs(left - rect.left) > 1 || Math.abs(top - rect.top) > 1) {
          el.style.setProperty('position', 'fixed', 'important');
          el.style.setProperty('left', Math.round(left) + 'px', 'important');
          el.style.setProperty('top', Math.round(top) + 'px', 'important');
          el.style.setProperty('margin', '0', 'important');
        }
      }
    }
  } catch (e) { /* ignore */ }
}
function forcePickerZIndex() {
  try {
    document.querySelectorAll(
      '.picker-dialog, .picker-dialog-bg, .picker-dialog-content, .picker-dialog-buttons, ' +
      '.picker, .picker-frame, .picker-tooltip, [class*="picker-dialog"], [class*="picker-frame"]'
    ).forEach(_forceZ);
  } catch (e) { /* ignore */ }
}
// setTimeout 몇 번만으로는 로딩이 느린 환경(네트워크 지연)에서 픽커가 늦게 그려지면
// z-index 적용 타이밍을 놓칠 수 있다. document.body 에 새로 삽입되는 노드를 감시해서
// 구글 피커가 실제로 DOM 에 나타나는 즉시(+ 잠깐의 지연 렌더링까지) z-index 를 강제한다.
function watchPickerZIndex() {
  forcePickerZIndex();
  let observer;
  try {
    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes && m.addedNodes.forEach((n) => {
          if (n.nodeType !== 1) return;
          const cls = String(n.className || '');
          if (/picker/i.test(cls)) _forceZ(n);
          if (n.querySelectorAll) n.querySelectorAll('[class*="picker"]').forEach(_forceZ);
        });
      }
      forcePickerZIndex();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  } catch (e) { /* ignore */ }
  // 안전망: 옵저버가 못 잡는 뒤늦은 스타일 변경 대비, 짧게 몇 번 더 강제
  const timers = [50, 150, 300, 600, 1000, 2000].map((ms) => setTimeout(forcePickerZIndex, ms));
  // 픽커가 열려있는 동안 창 크기를 바꾸거나(리사이즈) 다른 모니터로 옮기면
  // 다시 한 번 위치를 재계산해서 화면 밖으로 나가지 않도록 한다.
  const onResize = () => forcePickerZIndex();
  window.addEventListener('resize', onResize);
  return () => {
    try { observer && observer.disconnect(); } catch (e) {}
    timers.forEach(clearTimeout);
    window.removeEventListener('resize', onResize);
  };
}

// opts: { folderId?: string, title?: string } — folderId 가 있으면 Drive 전체가 아니라
// 그 폴더(보통 계약의 Drive 현장 폴더 하위 카테고리) 안에서만 파일을 고를 수 있도록 스코프한다.
// ─── 제품 내역 DC율 수식 (v3.78): 재료비 단가 = 출고가 × (1 − DC), 천 원 단위 올림 ───
// 원 단위 아래 계산 오차(530000.0000000001 → 531000)를 없앤 뒤 올림
window.productUnit = (listPrice, dcRate) =>
  Math.ceil(Math.round((Number(listPrice) || 0) * (1 - (Number(dcRate) || 0)) * 100) / 100000) * 1000;
// 단가와 출고가가 있으면 DC 는 두 값에 맞는 것을 씀 (저장된 DC 가 옛 값이면 무시)
window.dcOf = (r) => {
  const lp = Number(r?.listPrice) || 0, up = Number(r?.unitPrice) || 0, dc = Number(r?.dcRate) || 0;
  return lp > 0 && up > 0 && up !== window.productUnit(lp, dc) && Math.abs(lp * (1 - dc) - up) > 1 ? 1 - up / lp : dc;
};
// 출고가·DC·단가 중 하나를 고치면 나머지를 함께 계산
window.productPatch = (r, key, val) => {
  const p = { [key]: val };
  const lp = Number(key === 'listPrice' ? val : r.listPrice) || 0;
  const up = Number(key === 'unitPrice' ? val : r.unitPrice) || 0;
  const dc = key === 'dcRate' ? val : window.dcOf(r);
  if (lp > 0 && (key === 'dcRate' || (key === 'listPrice' && (dc || !up)))) { p.dcRate = dc; p.unitPrice = String(window.productUnit(lp, dc)); }
  else if (lp > 0 && up > 0) p.dcRate = 1 - up / lp;
  return p;
};
// 쉼표·% 를 붙여 보여 주는 숫자 칸. 칸을 벗어나거나 Enter 를 누를 때 계산 (입력 도중 값이 흔들리지 않게)
const NumInput = ({ value, onCommit, percent, ...rest }) => {
  const [typing, setTyping] = React.useState(null);
  const num = Number(value) || 0;
  const shown = percent
    ? (num ? Math.round(num * 1000) / 10 + '%' : '')
    : (value === '' || value == null ? '' : num.toLocaleString('ko-KR'));
  const commit = () => {
    if (typing === null) return;
    const n = Number(typing);
    onCommit(percent ? Math.min(100, n || 0) / 100 : (typing === '' ? '' : String(n || 0)));
    setTyping(null);
  };
  return <input {...rest} inputMode="decimal" value={typing ?? shown}
    onFocus={e => { setTyping(percent ? (num ? String(Math.round(num * 1000) / 10) : '') : String(value ?? '')); const el = e.target; setTimeout(() => el.select(), 0); }}
    onChange={e => setTyping(e.target.value.replace(/[^0-9.]/g, ''))}
    onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}/>;
};
window.NumInput = NumInput;

// 첨부해 둔 파일 이름으로 Drive 파일 찾기 (열람 링크가 저장되지 않은 예전 내역용)
// 계약의 해당 폴더에 있는 것 우선, 없으면 가장 최근에 수정한 것. 없으면 null
async function findDriveFileByName(filename, contract, categoryKey) {
  await loadGoogleApis();
  const names = [filename];
  // 구글 시트는 가져올 때 이름 뒤에 .xlsx 가 붙으므로 뺀 이름으로도 찾음
  if (/\.xlsx$/i.test(filename)) names.push(filename.replace(/\.xlsx$/i, ''));
  const quote = (v) => "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  const params = new URLSearchParams({
    q: `(${names.map(n => 'name = ' + quote(n)).join(' or ')}) and trashed = false`,
    orderBy: 'modifiedTime desc', pageSize: '20',
    fields: 'files(id,name,webViewLink,parents)',
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
  });
  const res = await driveFetch('https://www.googleapis.com/drive/v3/files?' + params);
  if (!res.ok) throw new Error('Drive 검색 실패 (' + res.status + ')');
  const files = (await res.json()).files || [];
  if (!files.length) return null;
  let folderId = null;
  if (files.length > 1) {
    try {
      const cat = SITE_CATEGORIES.find(c => c.key === categoryKey);
      const { category } = await resolveCategoryPath(contract, cat.name);
      folderId = category?.id || null;
    } catch (e) { /* 폴더를 못 찾으면 최근 파일 */ }
  }
  const hit = files.find(f => folderId && (f.parents || []).includes(folderId)) || files[0];
  return { url: hit.webViewLink || `https://drive.google.com/file/d/${hit.id}/view`, count: files.length, inFolder: !!folderId && (hit.parents || []).includes(folderId) };
}

async function pickFromDrive(opts) {
  const options = opts || {};
  await loadGoogleApis();
  let token = await requestAccessToken();

  // (v3.49) 계약 폴더 안에서 고를 때는 자체 선택창 — 새로고침 · 이름 바꾸기 · 삭제 · 올리기 가능
  // ([🌐 전체 Drive에서 찾기]를 누르면 아래 예전 구글 선택창을 Drive 전체로 연다)
  let fileId = null;
  if (options.folderId && typeof window.openDriveFolderPicker === 'function' && !options.googlePicker) {
    const r = await window.openDriveFolderPicker({ folderId: options.folderId, title: options.title, contractNo: options.contractNo });
    if (r && r.fallback === 'google') { options.folderId = null; token = await requestAccessToken(); }
    else fileId = r;
  }

  // Picker UI 표시
  if (!fileId) fileId = await new Promise((resolve, reject) => {
    // folderId 가 있으면 DocsView 로 해당 폴더 안에서만 탐색(스코프)하고,
    // 없으면 기존처럼 전체 Drive에서 스프레드시트 검색 뷰를 사용한다.
    const view = options.folderId
      ? new window.google.picker.DocsView(window.google.picker.ViewId.SPREADSHEETS)
          .setParent(options.folderId)
          .setIncludeFolders(false)
      : new window.google.picker.View(options.mimeTypes ? window.google.picker.ViewId.DOCS : window.google.picker.ViewId.SPREADSHEETS);
    if (options.mimeTypes) { view.setMimeTypes(options.mimeTypes); if (options.query) view.setQuery(options.query); }
    else view.setMimeTypes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/vnd.google-apps.spreadsheet');

    // 업로드 뷰도 같은 폴더로 스코프 — 이 폴더가 비어 있어도 피커 안에서 바로
    // "업로드" 탭으로 새 엑셀 파일을 끌어다 놓으면 정확히 이 폴더에 저장된다.
    const uploadView = new window.google.picker.DocsUploadView();
    if (options.folderId) uploadView.setParent(options.folderId);

    const picker = new window.google.picker.PickerBuilder()
      .enableFeature(window.google.picker.Feature.NAV_HIDDEN)
      .setAppId(getGDriveClientId().split('-')[0])
      .setOAuthToken(token)
      .addView(view)
      .addView(uploadView)
      .setDeveloperKey(getGDriveApiKey())
      .setTitle(options.title || '엑셀 파일 선택')
      .setCallback((data) => {
        if (data.action === window.google.picker.Action.PICKED) {
          const doc = data.docs[0];
          // doc.url: 구글 피커가 주는 "이 파일 열기" 링크(구글시트는 편집화면, 일반 파일은 보기화면).
          // 목록에서 파일을 더블클릭해도, 단일클릭 후 Select를 눌러도 동일하게 PICKED 로 들어오며
          // 피커 자체는(구글이 만든 프레임이라) 우리 쪽에서 "열기 전용" 버튼을 따로 넣을 수 없어서,
          // 대신 이 url 을 돌려줘서 호출부(모달)에서 "🔗 파일 열기" 버튼으로 새 탭에 띄울 수 있게 한다.
          resolve({ id: doc.id, name: doc.name, mimeType: doc.mimeType, url: doc.url || null });
        } else if (data.action === window.google.picker.Action.CANCEL) {
          reject(new Error('취소되었습니다'));
        }
      })
      .build();
    picker.setVisible(true);
    // z-index 강제 (모달 backdrop · 드래그 중인 모달의 transform 스태킹 위로)
    const stopWatch = watchPickerZIndex();
    const _resolve = resolve, _reject = reject;
    resolve = (v) => { stopWatch(); _resolve(v); };
    reject = (e) => { stopWatch(); _reject(e); };
  });

  // 파일 다운로드 (Drive API)
  let downloadUrl, filename;
  if (fileId.mimeType === 'application/vnd.google-apps.spreadsheet') {
    // Google Sheets → xlsx로 export
    downloadUrl = `https://www.googleapis.com/drive/v3/files/${fileId.id}/export?mimeType=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`;
    filename = fileId.name + '.xlsx';
  } else {
    // xlsx 파일 → 바로 다운로드
    downloadUrl = `https://www.googleapis.com/drive/v3/files/${fileId.id}?alt=media`;
    filename = fileId.name;
  }

  // 선택창에 오래 머물러 토큰이 만료됐어도 다시 로그인해서 받음
  const res = await driveFetch(downloadUrl);
  if (!res.ok) throw new Error('파일 다운로드 실패 (' + res.status + ')');
  const blob = await res.blob();
  return { blob, filename, mimeType: fileId.mimeType, url: fileId.url || `https://drive.google.com/file/d/${fileId.id}/view` };
}

// ─── 로컬 파일 선택 ───
function pickFromLocal() {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel';
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    document.body.appendChild(input);

    let handled = false;
    const cleanup = () => {
      if (input.parentNode) input.parentNode.removeChild(input);
      window.removeEventListener('focus', onFocus);
    };

    input.onchange = () => {
      handled = true;
      const f = input.files && input.files[0];
      cleanup();
      if (!f) return reject(new Error('파일이 선택되지 않았습니다'));
      resolve({ blob: f, filename: f.name });
    };
    input.oncancel = () => {
      handled = true;
      cleanup();
      reject(new Error('취소되었습니다'));
    };

    // Fallback: 창 포커스 복귀 후에도 change 이벤트 없으면 취소로 간주
    const onFocus = () => {
      setTimeout(() => {
        if (!handled) {
          cleanup();
          reject(new Error('취소되었습니다'));
        }
      }, 500);
    };
    window.addEventListener('focus', onFocus, { once: true });

    input.click();
  });
}

// ─── xlsx → 2D 배열 로드 ───
async function xlsxToSheets(blob) {
  const XLSX = await loadXlsxLib();
  const buf = await blob.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const sheets = {};
  for (const name of wb.SheetNames) {
    sheets[name] = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true });
  }
  return { sheets, sheetNames: wb.SheetNames, firstSheet: sheets[wb.SheetNames[0]] };
}

const num = (v) => {
  if (v === '' || v == null) return 0;
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(/[,\s원]/g, ''));
  return isNaN(n) ? 0 : n;
};

// ─── 합계·소계 행 판별 (v3.51) ───
// 엑셀 합계 행은 " 합  계 " 처럼 글자 사이에 띄어쓰기가 들어가는 경우가 많음
// → 공백을 모두 지우고 비교 (예전엔 '합계' 그대로만 찾아서 " 합  계 " 행이 품목으로 들어가 합계가 2배가 됨)
function isTotalRowName(name) {
  const n = String(name == null ? '' : name).replace(/\s+/g, '').toLowerCase();
  if (!n) return false;
  if (/^(계|합|총|누계|총액|부가세|부가가치세|vat|공급가|공급가액)$/.test(n)) return true;
  if (/합계|소계|총계/.test(n)) return true;
  return /^(sub)?total|^sum$|grandtotal/.test(n);
}

// 제품 품목 목록에서 합계 행을 빼고 요약(재료비·출고가 합계)을 다시 계산
// 바뀐 것이 없으면 null — 예전에 저장된 내역(합계 행 포함)을 열 때 화면에서 정리하는 용도
function cleanProductRows(items, summary) {
  if (!Array.isArray(items) || !items.some(it => it && isTotalRowName(it.name))) return null;
  const clean = items.filter(it => !(it && isTotalRowName(it.name)));
  if (!summary) return { items: clean, summary: null };
  const totalMaterial = clean.reduce((s, r) => s + (num(r.amount) || num(r.qty) * num(r.unitPrice)), 0);
  const totalList = clean.reduce((s, r) => s + num(r.qty) * num(r.listPrice), 0);
  const dcRate = clean.length ? clean.reduce((s, r) => s + num(r.dcRate), 0) / clean.length : 0;
  return { items: clean, summary: { ...summary, totalMaterial, totalList, dcRate,
    effectiveDc: totalList > 0 ? 1 - (totalMaterial / totalList) : 0 } };
}

// 표에서 줄을 고치거나 지우면 요약(재료비·출고가 합계·DC)도 표와 같게 다시 계산
// 바뀐 것이 없으면 null
function syncProductSummary(items, summary) {
  if (!summary || !Array.isArray(items) || !items.length) return null;
  const totalMaterial = items.reduce((s, r) => s + num(r.qty) * num(r.unitPrice), 0);
  const totalList = items.reduce((s, r) => s + num(r.qty) * num(r.listPrice), 0);
  if (totalMaterial === summary.totalMaterial && totalList === summary.totalList) return null;
  return { ...summary, totalMaterial, totalList,
    effectiveDc: totalList > 0 ? 1 - (totalMaterial / totalList) : 0 };
}

// ─── 설치비 내역서 파서 ───
// 컬럼: A품목 B규격 C수량 D단위 E단가 F금액 G비고
// 헤더 1행, 데이터 2행부터, "합계" 행은 자동 제외
function parseInstallXlsx(sheet2d) {
  const items = [];
  for (let i = 1; i < sheet2d.length; i++) {
    const row = sheet2d[i];
    if (!row) continue;
    const name = String(row[0] || '').trim();
    if (!name) continue;
    // "합계"·"합  계"·"소계" 행 제외
    if (isTotalRowName(name)) continue;
    // 수량 또는 단가가 없으면 스킵
    const qty = num(row[2]);
    const unitPrice = num(row[4]);
    if (qty === 0 && unitPrice === 0 && num(row[5]) === 0) continue;
    items.push({
      name,
      spec: String(row[1] || '').trim(),
      qty: String(qty || ''),
      unit: String(row[3] || '식').trim(),
      unitPrice: String(unitPrice || ''),
      note: String(row[6] || '').trim(),
    });
  }
  return items;
}

// ─── 제품내역서 파서 ───
// 지금 양식(v3.78): 번호 품명 모델 단위 수량 출고가 DC '재료비 단가' 재료비 — 제목 글자로 칸을 찾음
// 예전 양식: A품명 B모델 C단위 D수량 E단가(=재료비) F금액 G출고가 H DC, 헤더 1-2행
function findProductHeader(sheet2d) {
  for (let i = 0; i < Math.min(sheet2d.length, 10); i++) {
    const heads = Array.from(sheet2d[i] || [], v => String(v ?? '').replace(/\s+/g, ''));
    const at = (test) => heads.findIndex(test);
    const col = {
      name: at(h => h === '품명'), model: at(h => h === '모델'), unit: at(h => h === '단위'), qty: at(h => h === '수량'),
      list: at(h => h.startsWith('출고가')), dc: at(h => /^DC/i.test(h)),
      price: at(h => h === '재료비단가'), amount: at(h => h === '재료비'),
    };
    if (col.name >= 0 && col.price >= 0 && col.qty >= 0) return { row: i, col };
  }
  return null;
}

function parseProductXlsx(sheet2d) {
  const items = [];
  const head = findProductHeader(sheet2d);
  const col = head ? head.col : { name: 0, model: 1, unit: 2, qty: 3, price: 4, amount: 5, list: 6, dc: 7 };
  // 예전 양식은 헤더가 1행 or 2행일 수 있으니, 첫 숫자 행부터 시작 검색
  let startRow = head ? head.row + 1 : 2;
  for (let i = 0; !head && i < Math.min(sheet2d.length, 5); i++) {
    const row = sheet2d[i];
    if (row && row[0] && num(row[3]) > 0) { startRow = i; break; }
  }
  for (let i = startRow; i < sheet2d.length; i++) {
    const row = sheet2d[i];
    if (!row) continue;
    const name = String(row[col.name] || '').trim();
    if (!name) continue;
    if (isTotalRowName(name)) continue;   // " 합  계 " 등 공백이 들어간 합계 행 포함
    const qty = num(row[col.qty]);
    const listPrice = num(row[col.list]); // 출고가 (정가)
    const dcRate = num(row[col.dc]); // 0.47 등
    // 재료비 단가 (DC 반영된 실단가). 수식 결과가 저장되지 않은 파일이면 출고가로 계산
    const unitPrice = num(row[col.price]) || (head && listPrice ? window.productUnit(listPrice, dcRate) : 0);
    // 수량·단가 없이 금액만 있는 줄 = 합계/소계 줄 (이름이 달라도 제외)
    if (qty === 0 && unitPrice === 0) continue;
    const amount = num(row[col.amount]) || qty * unitPrice;
    if (qty === 0 && unitPrice === 0 && amount === 0) continue;
    items.push({
      name,
      model: String(row[col.model] || '').trim(),
      unit: String(row[col.unit] || '대').trim(),
      qty,
      unitPrice,        // 재료비 단가
      amount,           // 재료비 금액 = qty × unitPrice
      listPrice,        // 출고가 (정가) 단가
      listAmount: qty * listPrice, // 출고가 총액
      dcRate,           // 할인율 0~1
    });
  }
  // 요약 계산
  const totalMaterial = items.reduce((s, r) => s + r.amount, 0);      // 재료비 합계 (원가)
  const totalList = items.reduce((s, r) => s + r.listAmount, 0);      // 출고가 합계 (정가)
  const avgDc = items.length > 0
    ? items.reduce((s, r) => s + r.dcRate, 0) / items.length
    : 0;
  const effectiveDc = totalList > 0 ? 1 - (totalMaterial / totalList) : 0;
  return {
    items,
    summary: {
      totalMaterial,      // 재료비 합계 (장비대 A1로 사용)
      totalList,          // 출고가 합계
      dcRate: avgDc,      // 항목 DC율 평균
      effectiveDc,        // 실제 적용된 DC율 (총액 기준)
    },
  };
}

// ─── 도면용 Drive Picker: 모든 파일 타입 허용 → Drive 공유 링크 반환 ───
// (다운로드 없이 링크만 필요할 때 사용. 도면·사진·PDF 등)
async function pickDriveLink(opts) {
  const options = opts || {};
  await loadGoogleApis();
  const token = await requestAccessToken();

  return new Promise((resolve, reject) => {
    // 여러 뷰: 내 드라이브 + 최근 + 업로드
    const docsView = new window.google.picker.DocsView(window.google.picker.ViewId.DOCS)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(false);
    const uploadView = new window.google.picker.DocsUploadView();

    const builder = new window.google.picker.PickerBuilder()
      .enableFeature(window.google.picker.Feature.NAV_HIDDEN);
    if (options.multiple) builder.enableFeature(window.google.picker.Feature.MULTISELECT_ENABLED);
    const picker = builder
      .setAppId(getGDriveClientId().split('-')[0])
      .setOAuthToken(token)
      .addView(docsView)
      .addView(uploadView)
      .setDeveloperKey(getGDriveApiKey())
      .setTitle(options.title || '도면 파일 선택')
      .setCallback((data) => {
        if (data.action === window.google.picker.Action.PICKED) {
          // Drive 공유 링크 형식으로 반환 (multiple 이면 배열)
          const links = data.docs.map(doc => ({
            id: doc.id,
            name: doc.name,
            mimeType: doc.mimeType,
            url: doc.url || `https://drive.google.com/file/d/${doc.id}/view?usp=drivesdk`,
          }));
          resolve(options.multiple ? links : links[0]);
        } else if (data.action === window.google.picker.Action.CANCEL) {
          reject(new Error('취소되었습니다'));
        }
      })
      .build();
    picker.setVisible(true);
    // 픽커 DOM에 z-index 강제 부여 (CSS 로드 순서·지연 렌더링에 관계없이 최상위 보장)
    const stopWatch = watchPickerZIndex();
    const _resolve = resolve, _reject = reject;
    resolve = (v) => { stopWatch(); _resolve(v); };
    reject = (e) => { stopWatch(); _reject(e); };
  });
}

// ─── 전역 노출 ───
Object.assign(window, {
  // 인증 정보
  getGDriveApiKey, setGDriveApiKey,
  getGDriveClientId, setGDriveClientId,
  hasDriveCredentials,
  // Picker
  pickFromDrive, pickFromLocal, pickDriveLink,
  // 파싱
  xlsxToSheets, parseInstallXlsx, parseProductXlsx,
  isTotalRowName, cleanProductRows, syncProductSummary,
  loadXlsxLib,
  // ─── SiteFoldersCard 등에서 재사용할 저수준 헬퍼 ───
  loadGoogleApis,
  requestAccessToken,
  hasDriveToken,
  clearDriveToken,
  getDriveLoginHint,
  setDriveLoginHint,
  startDriveLoginIfNeeded,
  driveFetch,
  findDriveFileByName,
});
