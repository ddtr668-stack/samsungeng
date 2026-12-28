/* ═══════════════════════════════════════════════════════════════
   Google Apps Script Web App API 클라이언트
   - localStorage에 저장된 API URL로 fetch
   - 미설정/실패 시 정적 JSON으로 fallback (오프라인 프리뷰용)
═══════════════════════════════════════════════════════════════ */

const API_URL_KEY = 'hb.apiUrl';
// 시범 연결(Supabase)의 저장 데이터·로그인은 지금 사이트 것과 섞이지 않도록 따로 보관
const DB_SUFFIX = usesSupabase() ? '.sb' : '';
const API_CACHE_KEY = 'hb.dataCache' + DB_SUFFIX;
const API_CACHE_TS_KEY = 'hb.dataCacheTs' + DB_SUFFIX;
const SHEET_URL_KEY = 'hb.sheetUrl';
const SHEET_NAME_KEY = 'hb.sheetName';

// 기본값 (기존 하드코딩 값 - 사용자가 재설정하면 덮어씀)
const DEFAULT_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1rUq7yu0pHrp-rln4JjGIslIib_d033ZuzwLD6odtORs/edit';
const DEFAULT_SHEET_NAME = '계약관리_v1.3';

// ─── API URL 관리 ───
// 모든 브라우저 공통 URL 은 assets/config.js 의 apiUrl, 이 브라우저에서만 바꾸려면 설정 화면에서 저장
const getConfigApiUrl = () => ((window.APP_CONFIG && window.APP_CONFIG.apiUrl) || '').trim();
const getApiUrl = () => (localStorage.getItem(API_URL_KEY) || getConfigApiUrl()).trim();
// config.js 의 주소가 바뀌면(재배포 등) 브라우저에 남아 있던 예전 주소는 버리고 새 주소를 따름
(() => {
  try {
    const cfg = getConfigApiUrl();
    if (cfg && localStorage.getItem('hb.apiUrlConfigSeen') !== cfg) {
      localStorage.removeItem(API_URL_KEY);
      localStorage.setItem('hb.apiUrlConfigSeen', cfg);
    }
  } catch (e) { /* 저장소 접근 불가 시 무시 */ }
})();
const setApiUrl = (url) => {
  const trimmed = (url || '').trim();
  if (trimmed) localStorage.setItem(API_URL_KEY, trimmed);
  else localStorage.removeItem(API_URL_KEY);
};
const hasApiUrl = () => usesSupabase() || !!getApiUrl();
// 화면 표시용 짧은 주소: …/s/AKfycbz0Lw…71MQ/exec → 'AKfycbz0Lw…ld71MQ'
const shortApiUrl = (u) => { const m = String(u || '').match(/\/s\/([^/]+)\/exec/); return m ? (m[1].slice(0, 10) + '…' + m[1].slice(-6)) : String(u || ''); };

// ─── 스프레드시트 정보 관리 (표시·바로가기용) ───
const getSheetUrl = () => (localStorage.getItem(SHEET_URL_KEY) || DEFAULT_SHEET_URL).trim();
const setSheetUrl = (url) => {
  const trimmed = (url || '').trim();
  if (trimmed) localStorage.setItem(SHEET_URL_KEY, trimmed);
  else localStorage.removeItem(SHEET_URL_KEY);
};
const getSheetName = () => (localStorage.getItem(SHEET_NAME_KEY) || DEFAULT_SHEET_NAME).trim();
const setSheetName = (name) => {
  const trimmed = (name || '').trim();
  if (trimmed) localStorage.setItem(SHEET_NAME_KEY, trimmed);
  else localStorage.removeItem(SHEET_NAME_KEY);
};

// ─── 로그인 토큰 ───
const AUTH_TOKEN_KEY = 'hb.authToken' + DB_SUFFIX;
const AUTH_USER_KEY = 'hb.authUser' + DB_SUFFIX;
// 로그인 토큰은 이 탭에서만 유지(sessionStorage) → 브라우저를 새로 열면 로그인 화면부터. 새로고침은 로그인 유지.
try { localStorage.removeItem(AUTH_TOKEN_KEY); } catch (e) { /* 예전에 남아 있던 토큰 삭제 */ }
const getAuthToken = () => { try { return sessionStorage.getItem(AUTH_TOKEN_KEY) || ''; } catch { return ''; } };
const getAuthUser = () => { try { return JSON.parse(localStorage.getItem(AUTH_USER_KEY)) || null; } catch { return null; } };
const setAuth = (token, user) => {
  if (token) sessionStorage.setItem(AUTH_TOKEN_KEY, token); else sessionStorage.removeItem(AUTH_TOKEN_KEY);
  if (user) localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user)); else localStorage.removeItem(AUTH_USER_KEY);
};
const isLoggedIn = () => !!getAuthToken();
// 권한 확인 (화면 표시용 · 실제 권한 검사는 Apps Script 에서)
const isAdmin = () => (getAuthUser() || {}).role === 'admin';
const canEdit = () => { const r = (getAuthUser() || {}).role; return r === 'admin' || r === 'editor'; };
// 전체 계약을 보는 사용자 (관리자 · 조회 · '본인 담당만'이 꺼진 편집) → 담당자별 보기 사용 가능
const seesAllContracts = () => { const u = getAuthUser() || {}; return u.role === 'admin' || !(u.role === 'editor' && u.ownOnly); };

// ─── 공용 설정 (서버에 저장 → 어느 브라우저에서 로그인해도 동일) ───
const SYNCED_SETTINGS = {
  sheetUrl: SHEET_URL_KEY,
  sheetName: SHEET_NAME_KEY,
  driveApiKey: 'hb.gdrive.apiKey',
  driveClientId: 'hb.gdrive.clientId',
};
// 관리자가 [삭제]로 지운 값 표시 (빈 값과 구분 → 모든 브라우저에서 지움)
const SETTING_CLEARED = '__cleared__';
// 서버 → 브라우저: 서버에 값이 있으면 그 값으로, [삭제]된 값이면 지움.
// 서버가 비어 있는데 이 브라우저에 저장된 값이 있으면 지우지 않고 서버를 다시 채움 (마지막 저장값 유지)
function applyServerSettings(settings) {
  if (!settings) return;
  const heal = [];
  Object.entries(SYNCED_SETTINGS).forEach(([field, key]) => {
    const v = String(settings[field] || '').trim();
    if (v === SETTING_CLEARED) { localStorage.removeItem(key); return; }
    if (v) { localStorage.setItem(key, v); return; }
    if (localStorage.getItem(key)) heal.push(field);
  });
  if (heal.length && isLoggedIn()) pushAppSettings(heal).catch(() => {});
}
// 브라우저 → 서버: 지정한 항목만 보냄 (다른 항목을 빈 값으로 덮어쓰지 않도록)
async function pushAppSettings(fields) {
  const list = fields && fields.length ? fields : Object.keys(SYNCED_SETTINGS);
  const settings = {};
  list.forEach(field => { settings[field] = localStorage.getItem(SYNCED_SETTINGS[field]) || SETTING_CLEARED; });
  return apiFetch('saveAppSettings', { method:'POST', body:{ settings } });
}

// ─── Supabase 로 보내기 (오류·로그인 만료 처리는 아래 apiFetch 와 같게) ───
async function apiFetchSupabase(route, opts) {
  const token = getAuthToken();
  const ctrl = opts.timeoutMs && typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeoutMs) : null;
  try {
    const data = await supabaseRequest(route, opts, ctrl ? ctrl.signal : undefined);
    if (!data || data.ok === false) {
      const err = new Error((data && data.error) || '알 수 없는 오류');
      err.code = data && data.code;
      throw err;
    }
    return data;
  } catch (e) {
    if (ctrl && ctrl.signal.aborted) {
      const err = new Error(`서버 응답이 ${Math.round(opts.timeoutMs / 1000)}초 넘게 없습니다.`);
      err.code = 'TIMEOUT';
      throw err;
    }
    if (e.code === 'AUTH_REQUIRED' && token && token === getAuthToken()) {
      setAuth(null, null);
      window.dispatchEvent(new Event('hb:auth-required'));
    }
    throw e;
  } finally { if (timer) clearTimeout(timer); }
}

// ─── 저수준 fetch ───
async function apiFetch(route, opts = {}) {
  if (usesSupabase()) return apiFetchSupabase(route, opts);
  const url = getApiUrl();
  if (!url) throw new Error('API URL이 설정되지 않았습니다. 설정 화면에서 GAS 웹앱 URL을 등록해주세요.');

  const method = opts.method || 'GET';
  const body = opts.body;

  // GAS 웹앱은 CORS preflight 회피를 위해 application/x-www-form-urlencoded 또는 text/plain을 선호
  // 또한 fetch에서 mode: 'no-cors'는 응답을 읽지 못하니 정상 CORS로 요청
  const qs = new URLSearchParams({ route });
  const token = getAuthToken();
  if (token) qs.set('token', token);
  if (opts.params) Object.entries(opts.params).forEach(([k,v]) => qs.set(k, v));

  let fetchUrl = url + (url.includes('?') ? '&' : '?') + qs.toString();
  const fetchOpts = { method, redirect: 'follow' };
  if (opts.keepalive) fetchOpts.keepalive = true;

  if (method === 'POST') {
    // GAS webapp: text/plain 본문 사용 시 preflight 없이 통과
    fetchOpts.body = JSON.stringify(body || {});
    fetchOpts.headers = { 'Content-Type': 'text/plain;charset=utf-8' };
  }

  // 응답 대기 시간 제한 (opts.timeoutMs) — 서버가 답을 안 주면 버튼이 '처리 중'에 영원히 멈추던 문제 (v3.52)
  let timer = null, ctrl = null;
  if (opts.timeoutMs && typeof AbortController === 'function') {
    ctrl = new AbortController();
    fetchOpts.signal = ctrl.signal;
    timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  }
  let res, text;
  try {
    res = await fetch(fetchUrl, fetchOpts);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    text = await res.text();
  } catch (e) {
    if (ctrl && ctrl.signal.aborted) {
      const err = new Error(`서버 응답이 ${Math.round(opts.timeoutMs / 1000)}초 넘게 없습니다.`);
      err.code = 'TIMEOUT';
      throw err;
    }
    throw e;
  } finally { if (timer) clearTimeout(timer); }
  let data;
  try { data = JSON.parse(text); }
  catch (e) { throw new Error('응답이 JSON이 아닙니다. GAS 웹앱이 로그인 페이지로 리다이렉트됐거나 접근 권한이 없습니다.\n원문: ' + text.substring(0,200)); }
  if (data.ok === false) {
    // 이미 로그아웃한 예전 요청의 응답이 새 로그인을 풀지 않도록 토큰이 같을 때만
    if (data.code === 'AUTH_REQUIRED' && token === getAuthToken()) {
      setAuth(null, null);
      window.dispatchEvent(new Event('hb:auth-required'));
    }
    const err = new Error(data.error || '알 수 없는 오류');
    err.code = data.code;
    throw err;
  }
  return data;
}

// ─── 저장 결과를 화면에 바로 반영 ───
// 서버가 돌려준 계약 한 건을 app.jsx 가 받아 data.contracts 의 그 계약만 교체한다.
// (담당자 등 서버 응답에 없는 값은 기존 값 유지)
function emitContractUpdated(no, contract, checkDates) {
  if (!contract && !checkDates) return;
  if (contract && contract.checks) normalizeContractStatus(contract);
  try {
    window.dispatchEvent(new CustomEvent('hb:contract-updated', { detail: { no: Number(no), contract: contract || null, checkDates: checkDates || null } }));
  } catch (e) { /* 이벤트 실패는 무시 — 뒤에서 전체 새로고침이 따라옴 */ }
}

// ─── 고수준 API ───
const api = {
  ping: () => apiFetch('ping'),
  // ─── 로그인 · 공용 설정 ───
  async login(id, password) {
    const r = await apiFetch('login', { method:'POST', body:{ id, password } });
    setAuth(r.token, r.user);
    // 다른 사용자의 저장 데이터는 화면에 보이지 않도록 지움
    const prev = cache.get();
    if (prev && !(prev.user && r.user && prev.user.id === r.user.id)) cache.clear();
    // 새로 로그인했으니 '마지막 사용 시각'을 지금으로 (예전 값 때문에 곧바로 자동 로그아웃되는 것 방지)
    try { localStorage.setItem('hb.lastActivity', String(Date.now())); } catch {}
    applyServerSettings(r.settings);
    return r;
  },
  async logout() {
    const token = getAuthToken();
    setAuth(null, null);
    cache.clear();
    try { localStorage.removeItem('hb.lastActivity'); } catch {}
    // 서버 세션 삭제는 뒤에서 — 화면은 기다리지 않고 바로 로그인 창으로 (창을 닫아도 요청은 전송)
    if (token) apiFetch('logout', { params:{ token }, keepalive:true }).catch(() => {});
  },
  async changePassword(currentPassword, newPassword) {
    const r = await apiFetch('changePassword', { method:'POST', body:{ currentPassword, newPassword } });
    setAuth(r.token, getAuthUser());
    return r;
  },
  signup: (form) => apiFetch('signup', { method:'POST', body: form }),
  me: () => apiFetch('me'),
  listUsers: () => apiFetch('users'),
  addUser: (user) => apiFetch('addUser', { method:'POST', body: user }),   // Supabase 에서만
  updateUser: (id, patch) => apiFetch('updateUser', { method:'POST', body:{ id, patch } }),
  deleteUser: (id) => apiFetch('deleteUser', { method:'POST', body:{ id } }),
  async setManager(no, manager) {
    const r = await apiFetch('setManager', { method:'POST', body:{ no, manager } });
    if (r.manager) emitContractUpdated(no, { manager: r.manager, managerNo: r.managerNo, managerCode: r.managerCode });
    return r;
  },
  getAppSettings: () => apiFetch('appSettings'),
  saveAppSettings: pushAppSettings,
  bootstrap: () => apiFetch('bootstrap'),
  listContracts: () => apiFetch('contracts'),
  getContract: (no) => apiFetch('contract', { params: { no } }),
  // checkDates: 공사 진행 단계별 날짜 { 배관:'2026-09-25', ... } (선택)
  // 저장이 끝나면 서버가 돌려준 계약 행을 화면 데이터에 바로 반영 (전체 다시 불러오기를 기다리지 않음)
  async updateContract(no, patch, checkDates) {
    const r = await apiFetch('update', { method:'POST', body: checkDates ? { no, patch, checkDates } : { no, patch } });
    emitContractUpdated(no, r.contract, r.checkDates);
    return r;
  },
  createContract: (contract) => apiFetch('create', { method:'POST', body:{ contract } }),
  // ─── 계약 취소 · 취소 해제 (v3.50) — 행을 지우지 않고 진행상태만 '취소' ───
  // 취소: { reason, date:'yyyy-MM-dd' } · 해제는 관리자만
  async cancelContract(no, { reason, date } = {}) {
    const r = await apiFetch('cancelContract', { method:'POST', body:{ no, cancel:true, reason, date }, timeoutMs: 60000 });
    emitContractUpdated(no, r.contract);
    return r;
  },
  async restoreContract(no) {
    const r = await apiFetch('cancelContract', { method:'POST', body:{ no, cancel:false }, timeoutMs: 60000 });
    emitContractUpdated(no, r.contract);
    return r;
  },
  listClients: () => apiFetch('clients'),
  expenseHistory: () => apiFetch('expenseHistory'),
  generateExpensePdf: (row, payload) => apiFetch('expensePdf', { method:'POST', body:{ row, payload } }),
  // 새 출력 양식 그대로 PDF — 브라우저가 만든 Google 문서용 HTML 을 서버가 A4 PDF 로 변환 (v3.18)
  generateExpensePdfFromHtml: (payload) => apiFetch('expensePdfHtml', { method:'POST', body: payload }),
  // ─── 수금 누적 관리 ───
  listPayments: (contractNo) => apiFetch('payments', { params: { contractNo } }),
  // 수금 저장 후 서버가 돌려준 계약(수금액·잔금)을 화면에 바로 반영
  async createPayment(payload) { const r = await apiFetch('createPayment', { method:'POST', body: payload }); if (r.contract) emitContractUpdated(r.contract.no, r.contract); return r; },
  async updatePayment(payload) { const r = await apiFetch('updatePayment', { method:'POST', body: payload }); if (r.contract) emitContractUpdated(r.contract.no, r.contract); return r; },
  async deletePayment(no) { const r = await apiFetch('deletePayment', { method:'POST', body: { no } }); if (r.contract) emitContractUpdated(r.contract.no, r.contract); return r; },
  // ─── 지출품의서 확장 ───
  expenseByContract: (contractNo) => apiFetch('expenseByContract', { params: { contractNo } }),
  async saveExpense(payload) {
    const r = await apiFetch('saveExpense', { method:'POST', body: payload });
    if (r.contract) emitContractUpdated(payload.contractNo, r.contract);
    return r;
  },
  // 저장된 지출품의서 회차(설치비 기성) 삭제(취소 처리) — payload: { contractNo, no }
  cancelExpenseRound: (payload) => apiFetch('cancelExpenseRound', { method:'POST', body: payload }),
  // 지난 회차 금액·지급일 정정 (관리자) — 기성정정이력 시트에 사유와 함께 기록
  // payload: { contractNo, category, kind:'doc'|'manual', no?, roundNo, beforeAmount, beforeDate, amount, docDate, reason }
  correctExpenseRound: (payload) => apiFetch('correctExpenseRound', { method:'POST', body: payload }),
  // 계약별 내역서(제품·설치·기타·수수료) — kind: 'product' | 'install' | 'etc' | 'commission'
  getContractItems: (contractNo) => apiFetch('contractItems', { params: { contractNo } }),
  saveContractItems: (contractNo, kind, items) => apiFetch('saveContractItems', { method:'POST', body: { contractNo, kind, items } }),
  // 도급업체 신규 등록/정보 수정 저장 (도급업체 등록 시트 + 거래처관리 시트에 함께 반영)
  notePhotos: (contractNo) => apiFetch('notePhotos', { params: { contractNo } }),   // Supabase 에서만
  addNotePhoto: (contractNo, path) => apiFetch('addNotePhoto', { method:'POST', body: { contractNo, path } }),
  deleteNotePhoto: (contractNo, path) => apiFetch('deleteNotePhoto', { method:'POST', body: { contractNo, path } }),
  saveSubcontractor: (payload) => apiFetch('saveSubcontractor', { method:'POST', body: payload }),
  // 거래처 정보 수정/신규 등록 저장 (거래처관리 시트에만 반영)
  saveClient: (payload) => apiFetch('saveClient', { method:'POST', body: payload }),
  // ─── 변경 이력 (상단바 🔔) ───
  changeLog: () => apiFetch('changeLog'),
  // ─── 자동 백업(30일 보관) ───
  getBackupSettings: () => apiFetch('backupSettings'),
  saveBackupSettings: (payload) => apiFetch('saveBackupSettings', { method:'POST', body: payload }),
  listBackups: () => apiFetch('backupList'),
  runBackupNow: () => apiFetch('runBackupNow', { method:'POST', body:{} }),
  sheetBackup: () => apiFetch('sheetBackup'),               // 구글 시트 백업 상태 (Supabase 에서만)
  connectSheetBackup: () => apiFetch('sheetBackupConnect', { method:'POST', body:{} }),
  restoreBackup: (payload) => apiFetch('restoreBackup', { method:'POST', body: payload }),
};

// ─── 캐시 관리 ───
const cache = {
  set(data) {
    try {
      localStorage.setItem(API_CACHE_KEY, JSON.stringify(data));
      localStorage.setItem(API_CACHE_TS_KEY, String(Date.now()));
    } catch (e) { /* quota exceeded 무시 */ }
  },
  get() {
    try {
      const raw = localStorage.getItem(API_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },
  ts() {
    const t = localStorage.getItem(API_CACHE_TS_KEY);
    return t ? Number(t) : 0;
  },
  clear() {
    localStorage.removeItem(API_CACHE_KEY);
    localStorage.removeItem(API_CACHE_TS_KEY);
  }
};

// ─── 초기 데이터 로더 ───
// 우선순위: (1) API 시도 → (2) 캐시 → (3) 정적 JSON
// 진행상태 = 공사 진행 체크로 자동 (서버 DashboardApi.gs deriveStatus_ 와 같은 규칙)
//   5개 모두 → 완료 · 1~4개 → 진행중 · 0개 → 시트에 적힌 값(없으면 미진행)
// 서버가 예전 버전이어도 화면은 같은 기준으로 보이도록 브라우저에서도 한 번 더 맞춤
function normalizeContractStatus(c) {
  if (!c || !c.checks) return c;
  const done = ['배관','실내기','실외기','시운전','인수인계'].filter(k => c.checks[k]).length;
  const manual = String(c.status || '').replace(/\s+/g, '');
  c.progress = done / 5;
  // '취소'는 [계약 취소] 로만 들어가는 값 — 체크와 상관없이 유지 (v3.50)
  if (manual === '취소') { c.status = '취소'; return c; }
  c.status = done >= 5 ? '완료' : done > 0 ? '진행중'
    : (['완료','진행중','미진행'].includes(manual) ? manual : '미진행');
  return c;
}

function ensureIds(data) {
  if (data && Array.isArray(data.contracts)) {
    data.contracts.forEach((c, i) => { if (c.id == null) c.id = i + 1; normalizeContractStatus(c); });
    recountStatus(data);
  }
  return data;
}

// 대시보드 '계약 진행 현황' 숫자를 계약 목록의 진행상태로 다시 셈 (서버 요약 대신)
function recountStatus(data) {
  if (!data || !data.summary || !Array.isArray(data.contracts)) return data;
  const sc = { 완료:0, 진행중:0, 미진행:0 };
  data.contracts.forEach(c => { sc[c.status] = (sc[c.status] || 0) + 1; });
  data.summary = { ...data.summary, statusCounts: sc };
  return data;
}

async function loadInitialData() {
  const errors = [];

  // 로그인 전에는 데이터를 불러오지 않음 (서버 주소가 없으면 로그인 화면에서 입력)
  if (!hasApiUrl() || !isLoggedIn()) return { data: null, source: null, needLogin: true, errors };

  if (hasApiUrl()) {
    try {
      const [boot, st] = await Promise.all([api.bootstrap(), api.getAppSettings().catch(() => null)]);
      if (st) applyServerSettings(st.settings);
      const data = ensureIds(boot);
      if (boot.user) setAuth(getAuthToken(), boot.user);
      const enriched = { ...data, _source: 'api', _fetchedAt: Date.now() };
      cache.set(enriched);
      return { data: enriched, source: 'api' };
    } catch (e) {
      if (e.code === 'AUTH_REQUIRED') return { data: null, source: null, needLogin: true, errors };
      errors.push('API 오류: ' + e.message);
    }
  }

  // 캐시가 있으면 사용
  const cached = ensureIds(cache.get());
  if (cached) {
    return { data: { ...cached, _source: 'cache', _cacheTs: cache.ts() }, source: 'cache', errors };
  }

  // 마지막 fallback: 정적 JSON (브라우저 캐시 회피)
  try {
    const res = await fetch('assets/data/app-data.json?v=' + Date.now(), { cache: 'no-cache' });
    if (!res.ok) throw new Error('static JSON 로드 실패');
    const data = await res.json();
    // 안전장치: contracts에 id가 없으면 index로 부여
    if (Array.isArray(data.contracts)) {
      data.contracts.forEach((c, i) => { if (c.id == null) c.id = i + 1; });
    }
    return { data: { ...data, _source: 'static' }, source: 'static', errors };
  } catch (e) {
    errors.push('정적 데이터 로드 실패: ' + e.message);
    // 정적 JSON 없이 배포된 경우(공개 저장소): 빈 데이터로 앱을 띄우고 설정 화면으로 안내
    const empty = {
      meta: {}, summary: { totalAmount: 0, paidAmount: 0, balance: 0, profit: 0, statusCounts: {} },
      contracts: [], clients: [], clientStats: [], categoryStats: [],
      monthlyStats: [], topBalance: [], expenseHistory: [],
    };
    return { data: { ...empty, _source: 'empty' }, source: 'empty', errors };
  }
}

// ─── 데이터 refresh ───
async function refreshData() {
  if (!hasApiUrl()) throw new Error('API URL이 설정되지 않았습니다.');
  const token = getAuthToken();
  const data = ensureIds(await api.bootstrap());
  // 불러오는 사이 로그아웃·재로그인했으면 이 결과는 버림
  if (token !== getAuthToken()) throw new Error('로그인 상태가 바뀌었습니다.');
  if (data.user) setAuth(token, data.user);
  const enriched = { ...data, _source: 'api', _fetchedAt: Date.now() };
  cache.set(enriched);
  return enriched;
}

// Global
Object.assign(window, {
  apiClient: api,
  normalizeContractStatus, recountStatus,
  loadInitialData,
  cachedData: () => {
    const c = isLoggedIn() ? ensureIds(cache.get()) : null;
    const me = getAuthUser();
    return c && me && c.user && c.user.id === me.id ? { ...c, _source: 'cache', _cacheTs: cache.ts(), _updating: true } : null;
  },
  refreshData,
  getApiUrl,
  getConfigApiUrl, shortApiUrl,
  setApiUrl,
  getAuthToken,
  getAuthUser,
  isLoggedIn,
  isAdmin,
  canEdit,
  seesAllContracts,
  pushAppSettings,
  hasApiUrl,
  getSheetUrl,
  setSheetUrl,
  getSheetName,
  setSheetName,
  apiCache: cache,
});
