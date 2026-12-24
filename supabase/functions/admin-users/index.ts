// 관리자용 계정 만들기 · 비밀번호 초기화
// 부른 사람의 로그인으로 site_api 를 불러 관리자인지 DB 에서 확인한 뒤에만 서비스 키를 씀
const URL_ = Deno.env.get('SUPABASE_URL')!;
// 새 방식 키가 있으면 그것을, 없으면 예전 키
const pick = (dict: string, legacy: string) => { try { const k = JSON.parse(Deno.env.get(dict) || '{}').default; if (k) return k; } catch { /* 예전 키 사용 */ } return Deno.env.get(legacy)!; };
const ANON = pick('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
const SERVICE = pick('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');
const CORS = {
  'Access-Control-Allow-Origin': 'https://ddtr668-stack.github.io',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const out = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (error: string, code: string) => out({ ok: false, error, code });

async function call(path: string, method: string, auth: string, key: string, body: unknown) {
  const r = await fetch(URL_ + path, { method, headers: { apikey: key, ...(auth ? { Authorization: auth } : {}), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const t = await r.text();
  let d: any = null;
  try { d = t ? JSON.parse(t) : null; } catch { /* JSON 아님 */ }
  return { ok: r.ok, status: r.status, d };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return fail('지원하지 않는 요청입니다.', 'BAD_INPUT');
  try {
    const caller = req.headers.get('Authorization') || '';
    const p = await req.json().catch(() => ({}));
    const asCaller = (route: string, body: unknown) => call('/rest/v1/rpc/site_api', 'POST', caller, ANON, { p_route: route, p_body: body });
    const admin = (path: string, method: string, body: unknown) => call(path, method, SERVICE.startsWith('eyJ') ? 'Bearer ' + SERVICE : '', SERVICE, body);

    // 관리자만 통과 (users 는 DB 에서 관리자만 허용)
    const users = await asCaller('users', {});
    if (!users.ok) return fail('로그인이 필요합니다.', 'AUTH_REQUIRED');
    if (users.d?.ok !== true) return out(users.d?.ok === false ? users.d : { ok: false, error: '권한을 확인하지 못했습니다.', code: 'FORBIDDEN' });

    const email = String(p.id || '').trim().toLowerCase();
    const password = String(p.password || '');
    if (password.length < 8) return fail('비밀번호는 8자 이상으로 해주세요.', 'BAD_PASSWORD');
    if (new TextEncoder().encode(password).length > 72) return fail('비밀번호가 너무 깁니다.', 'BAD_PASSWORD');

    const registered = users.d.users.find((u: any) => u.id === email);
    if (p.action === 'add') {
      const check = await asCaller('addUser', { ...p, password: undefined, check: true });
      if (check.d?.ok !== true) return out(check.d?.ok === false ? check.d : { ok: false, error: '등록 확인에 실패했습니다.', code: 'EXCEPTION' });
    } else if (p.action === 'password') {
      if (!registered) return fail('사용자를 찾을 수 없습니다.', 'NOT_FOUND');
    } else return fail('알 수 없는 요청입니다.', 'BAD_INPUT');

    // 같은 이메일의 계정이 이미 있으면(본인이 먼저 가입한 경우 등) 비밀번호를 바꾸고 기존 로그인은 끊음
    const found = await admin('/rest/v1/rpc/auth_account', 'POST', { p_email: email });
    if (!found.ok) return fail('계정을 확인하지 못했습니다.', 'EXCEPTION');
    const saved = found.d
      ? await admin('/auth/v1/admin/users/' + found.d, 'PUT', { password, email_confirm: true })
      : await admin('/auth/v1/admin/users', 'POST', { email, password, email_confirm: true });
    if (!saved.ok) {
      const code = saved.d?.error_code || '';
      return fail(code === 'weak_password' ? '비밀번호가 너무 약합니다. 더 길게 만들어 주세요.' : '계정 저장 실패: ' + (saved.d?.msg || saved.d?.message || saved.status), code || 'EXCEPTION');
    }
    if (found.d) {
      const ended = await admin('/rest/v1/rpc/auth_account', 'POST', { p_email: email, p_end: true });
      if (!ended.ok) return fail('비밀번호는 바뀌었지만 기존 로그인을 끊지 못했습니다. 다시 시도해 주세요.', 'EXCEPTION');
    }
    if (p.action === 'password') return out({ ok: true, user: registered });
    const added = await asCaller('addUser', { ...p, password: undefined });
    return out(added.d ?? { ok: false, error: '사용자 등록에 실패했습니다.', code: 'EXCEPTION' });
  } catch (_e) {
    return fail('처리 중 오류가 발생했습니다.', 'EXCEPTION');
  }
});
