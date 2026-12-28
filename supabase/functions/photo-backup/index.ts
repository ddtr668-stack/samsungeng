// 구글 드라이브 백업용: 백업 키가 맞을 때만 메모 사진의 1시간짜리 내려받기 주소를 돌려줌
const URL_ = Deno.env.get('SUPABASE_URL')!;
const SERVICE = (() => { try { const k = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default; if (k) return k; } catch { /* 예전 키 사용 */ } return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!; })();
const out = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const call = async (path: string, body: unknown) => {
  const r = await fetch(URL_ + path, { method: 'POST', headers: { apikey: SERVICE, ...(SERVICE.startsWith('eyJ') ? { Authorization: 'Bearer ' + SERVICE } : {}), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(path + ' ' + r.status);
  return r.json();
};
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return out({ ok: false, error: '지원하지 않는 요청입니다.' });
  try {
    const p = await req.json().catch(() => ({}));
    const all = await call('/rest/v1/rpc/photo_backup_list', { p_key: String(p.key || '') });
    if (!all) return out({ ok: false, code: 'BAD_KEY', error: '연결 키가 맞지 않습니다.' });
    if (!Array.isArray(p.want)) return out({ ok: true, paths: all });
    const want = p.want.filter((x: unknown) => all.includes(x)).slice(0, 50);
    if (!want.length) return out({ ok: true, urls: [] });
    const signed = await call('/storage/v1/object/sign/note-photos', { expiresIn: 3600, paths: want });
    return out({ ok: true, urls: signed.filter((s: any) => s.signedURL).map((s: any) => ({ path: s.path, url: URL_ + '/storage/v1' + s.signedURL })) });
  } catch (_e) { return out({ ok: false, error: '사진 목록을 만들지 못했습니다.' }); }
});
