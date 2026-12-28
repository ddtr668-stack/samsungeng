/* ═══════════════════════════════════════════════════════════════
   Supabase 연결 (시범) — api-client.jsx 의 apiFetch 가 이쪽으로 갈라짐
   - 기본은 지금처럼 구글 시트. 주소 끝에 ?db=supabase 를 붙여 연 탭에서만 Supabase
   - ?db=sheet 로 열면 원래대로
═══════════════════════════════════════════════════════════════ */
const SB_CONF = (window.APP_CONFIG && window.APP_CONFIG.supabase) || {};
const SB_MODE = (() => {
  let v = (window.APP_CONFIG && window.APP_CONFIG.backend) || 'sheet';
  try {
    const q = new URLSearchParams(window.location.search).get('db');
    if (q === 'supabase' || q === 'sheet') sessionStorage.setItem('hb.db', q);
    v = sessionStorage.getItem('hb.db') || v;
  } catch (e) { /* 저장소 접근 불가 시 기본값 */ }
  return v === 'supabase' && !!SB_CONF.url;
})();
const usesSupabase = () => SB_MODE;

const SB_SESSION_KEY = 'hb.sb.session';
const sbSession = {
  get() { try { return JSON.parse(sessionStorage.getItem(SB_SESSION_KEY)) || null; } catch (e) { return null; } },
  set(s) {
    if (!s) { sessionStorage.removeItem(SB_SESSION_KEY); return; }
    sessionStorage.setItem(SB_SESSION_KEY, JSON.stringify({ a: s.access_token, r: s.refresh_token, x: Date.now() + (Number(s.expires_in || 3600) - 60) * 1000 }));
  },
};
const sbError = (message, code) => { const e = new Error(message); e.code = code; return e; };
const SB_MESSAGES = {
  invalid_credentials: '이메일 또는 비밀번호가 올바르지 않습니다.',
  email_not_confirmed: '이메일 확인이 끝나지 않은 계정입니다. 관리자에게 비밀번호 초기화를 요청하세요.',
  weak_password: '비밀번호가 너무 약합니다. 더 길게 만들어 주세요.',
  same_password: '지금 비밀번호와 다른 비밀번호로 해주세요.',
  over_request_rate_limit: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.',
};

async function sbCall(path, { method = 'POST', body, token, signal, keepalive } = {}) {
  const file = body instanceof Blob;
  const headers = { apikey: SB_CONF.key, 'Content-Type': file ? (body.type || 'image/jpeg') : 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(SB_CONF.url + path, { method, headers, signal, keepalive, body: body === undefined ? undefined : file ? body : JSON.stringify(body) });
  const text = await res.text();
  let d = null;
  try { d = text ? JSON.parse(text) : null; } catch (e) { /* JSON 아님 */ }
  if (!res.ok) {
    const code = (d && (d.error_code || d.code)) || 'HTTP_' + res.status;
    const err = sbError(SB_MESSAGES[code] || (d && (d.msg || d.message || d.error_description)) || `HTTP ${res.status}`, code);
    err.status = res.status;
    throw err;
  }
  return d;
}

const sbAuthRequired = () => sbError('로그인이 만료되었습니다. 다시 로그인해 주세요.', 'AUTH_REQUIRED');
let _sbRefreshing = null;
// 로그인 유지 시간(1시간)이 지나면 자동으로 이어 감. 동시에 여러 요청이 와도 한 번만
async function sbToken(force) {
  const s = sbSession.get();
  if (!s) throw sbAuthRequired();
  if (!force && Date.now() < s.x) return s.a;
  _sbRefreshing = _sbRefreshing || sbCall('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: s.r } })
    .then(n => {
      const now = sbSession.get();
      if (!now || now.r !== s.r) throw sbAuthRequired();   // 기다리는 사이 로그아웃·재로그인
      sbSession.set(n);
      return n.access_token;
    })
    .catch(e => { throw e.status >= 400 && e.status < 500 && e.status !== 429 ? sbAuthRequired() : e; })
    .finally(() => { _sbRefreshing = null; });
  return _sbRefreshing;
}

async function sbAuthed(path, opts) {
  try { return await sbCall(path, { ...opts, token: await sbToken() }); }
  catch (e) {
    if (e.status !== 401) throw e;
    try { return await sbCall(path, { ...opts, token: await sbToken(true) }); }
    catch (e2) { throw e2.status === 401 ? sbAuthRequired() : e2; }
  }
}
const sbRoute = (route, body, signal) => sbAuthed('/rest/v1/rpc/site_api', { body: { p_route: route, p_body: body || {} }, signal });
const sbCheck = (r) => { if (!r || r.ok === false) throw sbError((r && r.error) || '알 수 없는 오류', r && r.code); return r; };

// PDF 는 브라우저가 직접 만듦 — 이 요청은 브라우저 변환이 실패했을 때만 옴
const SB_NO_SERVER_PDF = ['expensePdf', 'expensePdfHtml'];

// apiFetch 와 같은 요청 이름 → 같은 응답 모양
async function supabaseRequest(route, opts, signal) {
  const body = { ...(opts.params || {}), ...(opts.body || {}) };
  if (route === 'ping') { await sbRoute('me', {}, signal); return { ok: true, version: 'Supabase' }; }
  if (SB_NO_SERVER_PDF.includes(route)) return { ok: false, code: 'NOT_READY', error: "PDF 변환 도구를 불러오지 못했습니다. 잠시 후 다시 하거나 [출력]을 누르고 프린터에서 'PDF로 저장'을 고르세요." };

  if (route === 'login') {
    const s = await sbCall('/auth/v1/token?grant_type=password', { body: { email: String(body.id || '').trim(), password: body.password }, signal });
    try {
      await sbCall('/rest/v1/rpc/claim_member', { body: {}, token: s.access_token, signal });
      sbSession.set(s);
      const me = sbCheck(await sbRoute('me', {}, signal));
      const st = await sbRoute('appSettings', {}, signal).catch(() => null);
      return { ok: true, token: 'sb-' + Date.now() + '-' + Math.random().toString(36).slice(2), user: me.user, settings: st && st.settings };
    } catch (e) {
      sbSession.set(null);
      sbCall('/auth/v1/logout?scope=local', { token: s.access_token }).catch(() => {});
      throw e.code === 'P0001' ? sbError(e.message, 'AUTH_DISABLED') : e;
    }
  }
  if (route === 'logout') {
    const s = sbSession.get();
    sbSession.set(null);
    if (s) await sbCall('/auth/v1/logout?scope=local', { token: s.a, keepalive: true });
    return { ok: true };
  }
  if (route === 'changePassword') {
    if (String(body.newPassword || '').length < 8) throw sbError('새 비밀번호는 8자 이상으로 해주세요.', 'BAD_PASSWORD');
    let s;
    try { s = await sbCall('/auth/v1/token?grant_type=password', { body: { email: (getAuthUser() || {}).id, password: body.currentPassword }, signal }); }
    catch (e) { throw e.code === 'invalid_credentials' ? sbError('현재 비밀번호가 올바르지 않습니다.', 'BAD_PASSWORD') : e; }
    try { await sbCall('/auth/v1/user', { method: 'PUT', body: { password: body.newPassword }, token: s.access_token, signal }); }
    catch (e) { sbCall('/auth/v1/logout?scope=local', { token: s.access_token }).catch(() => {}); throw e; }
    sbSession.set(s);
    await sbCall('/auth/v1/logout?scope=others', { token: s.access_token }).catch(() => {});
    return { ok: true, token: getAuthToken() };
  }
  // 계정 만들기 · 비밀번호 초기화는 관리자 전용 서버 함수로
  if (route === 'addUser') return sbAuthed('/functions/v1/admin-users', { body: { ...body, action: 'add' }, signal });
  if (route === 'updateUser' && body.patch && body.patch.password) return sbAuthed('/functions/v1/admin-users', { body: { action: 'password', id: body.id, password: body.patch.password }, signal });
  return sbRoute(route, body, signal);
}

// ─── 메모 사진 (비공개 보관함 note-photos) ───
async function notePhotoUrls(paths) {
  const r = await sbAuthed('/storage/v1/object/sign/note-photos', { body: { expiresIn: 21600, paths } });
  return Object.fromEntries(r.filter(x => x.signedURL).map(x => [x.path, SB_CONF.url + '/storage/v1' + x.signedURL]));
}
// 보관함에 파일 하나 올리고 경로를 돌려줌 (folder: 계약 고유ID 또는 'cert' = 사업자등록증)
async function uploadStored(folder, blob) {
  const id = window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2);
  const path = `${folder}/${id}.${{ 'image/png':'png', 'image/webp':'webp', 'application/pdf':'pdf' }[blob.type] || 'jpg'}`;
  await sbAuthed('/storage/v1/object/note-photos/' + path, { body: blob });
  return path;
}
const uploadNotePhoto = async (contractNo, blob) => apiClient.addNotePhoto(contractNo, await uploadStored(contractNo, blob));
async function deleteNotePhoto(contractNo, path) {
  const r = await apiClient.deleteNotePhoto(contractNo, path);
  await sbAuthed('/storage/v1/object/note-photos', { method: 'DELETE', body: { prefixes: [path] } }).catch(e => console.warn('[사진 파일 삭제]', e));
  return r;
}

// 시범 중이라는 표시 (맨 위 얇은 줄)
if (SB_MODE) {
  const bar = document.createElement('div');
  bar.className = 'no-print';
  bar.style.cssText = 'background:#7A5320;color:#fff;font-size:13px;font-weight:700;line-height:28px;text-align:center';
  bar.textContent = '시범 중 · 슈파베이스';
  document.body.insertBefore(bar, document.body.firstChild);
}

Object.assign(window, { usesSupabase, supabaseRequest, notePhotoUrls, uploadStored, uploadNotePhoto, deleteNotePhoto });
