-- 3단계 로그인: 이메일 + 비밀번호, 관리자가 화면에서 사용자 관리
-- 계정 만들기·비밀번호 초기화는 Edge Function admin-users 가, 나머지는 여기서 처리
alter table app_members add column phone text not null default '', add column dept text not null default '', add column created_at timestamptz not null default now();
alter table app_invites add column own_only boolean not null default false, add column phone text not null default '', add column dept text not null default '';

create or replace function claim_member() returns public.app_members language plpgsql security definer set search_path='' as $$
declare m public.app_members;
begin
  insert into public.app_members(user_id,name,role,own_only,phone,dept)
    select u.id,i.name,i.role,i.own_only,i.phone,i.dept from auth.users u join public.app_invites i on lower(i.email)=lower(u.email)
    where u.id=auth.uid() and u.email_confirmed_at is not null
    on conflict (user_id) do nothing;
  select * into m from public.app_members where user_id=auth.uid();
  if m.user_id is null then raise exception '등록되지 않은 계정입니다. 관리자에게 문의하세요.'; end if;
  if not m.active then raise exception '사용이 중지된 계정입니다. 관리자에게 문의하세요.'; end if;
  return m;
end $$;

-- 화면이 쓰던 사용자 모양 (id = 이메일)
create function app_user(m public.app_members, p_email text) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('id',lower(p_email),'name',m.name,'phone',m.phone,'dept',m.dept,'role',m.role,
    'roleLabel',case m.role when 'admin' then '관리자' when 'editor' then '편집' else '조회' end,
    'ownOnly',m.own_only and m.role='editor','status',case when m.active then 'active' else 'disabled' end,'createdAt',public.app_ts(m.created_at,'YYYY-MM-DD HH24:MI')) $$;

-- 사용자 관리 요청 (관리자만): users · addUser · updateUser · deleteUser
create function app_user_route(p_route text, p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare
  me public.app_members := public.my_member(); t public.app_members; q jsonb := coalesce(nullif(p->'patch','null'),'{}');
  v_email text := lower(btrim(coalesce(p->>'id',''))); v_uid uuid; v_name text; v_role text;
begin
  if me.user_id is null then perform public.app_err('로그인이 필요합니다.','AUTH_REQUIRED'); end if;
  if me.role<>'admin' then perform public.app_err('관리자만 사용할 수 있는 기능입니다.','FORBIDDEN'); end if;
  if p_route='users' then
    return jsonb_build_object('ok',true,'users',coalesce((select jsonb_agg(public.app_user(m,u.email) order by m.created_at,u.email) from public.app_members m join auth.users u on u.id=m.user_id),'[]'));
  end if;
  perform pg_advisory_xact_lock(hashtext('app_members'));   -- 동시에 바꿔도 관리자 수·이름 중복 검사가 맞도록
  select id into v_uid from auth.users where lower(email)=v_email;
  select * into t from public.app_members where user_id=v_uid;

  if p_route='addUser' then
    v_name := btrim(coalesce(p->>'name','')); v_role := coalesce(p->>'role','viewer');
    if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then perform public.app_err('이메일 주소를 확인해 주세요.','BAD_INPUT'); end if;
    if v_name='' then perform public.app_err('이름을 입력해 주세요.','BAD_INPUT'); end if;
    if v_role not in ('admin','editor','viewer') then perform public.app_err('알 수 없는 권한입니다.','BAD_INPUT'); end if;
    if t.user_id is not null then perform public.app_err('이미 등록된 이메일입니다.','DUPLICATE_ID'); end if;
    -- 담당자는 이름으로 구분하므로 같은 이름을 막음
    if exists(select 1 from public.app_members where name=v_name) then perform public.app_err('같은 이름의 사용자가 이미 있습니다. 담당 계약이 섞이지 않도록 다르게 적어 주세요.','DUPLICATE_NAME'); end if;
    -- 확인만 할 때는 여기까지. 등록은 계정이 만들어진 뒤에
    if public.app_bool(p->'check') then return jsonb_build_object('ok',true); end if;
    if v_uid is null then perform public.app_err('로그인 계정이 아직 없습니다.','NO_ACCOUNT'); end if;
    insert into public.app_members(user_id,name,role,own_only,phone,dept)
      values(v_uid,v_name,v_role,public.app_bool(p->'ownOnly'),btrim(coalesce(p->>'phone','')),btrim(coalesce(p->>'dept',''))) returning * into t;
    return jsonb_build_object('ok',true,'user',public.app_user(t,v_email));
  end if;

  if t.user_id is null then perform public.app_err('사용자를 찾을 수 없습니다.','NOT_FOUND'); end if;
  if p_route='updateUser' then
    if q ? 'role' and coalesce(q->>'role','') not in ('admin','editor','viewer') then perform public.app_err('알 수 없는 권한입니다.','BAD_INPUT'); end if;
    if q ? 'status' and coalesce(q->>'status','') not in ('active','disabled') then perform public.app_err('알 수 없는 상태입니다.','BAD_INPUT'); end if;
    if t.role='admin' and t.active and (coalesce(q->>'role','admin')<>'admin' or coalesce(q->>'status','active')<>'active')
      and not exists(select 1 from public.app_members where role='admin' and active and user_id<>v_uid) then
      perform public.app_err('활성 관리자가 최소 1명은 있어야 합니다.','LAST_ADMIN'); end if;
    update public.app_members set role=coalesce(q->>'role',role), own_only=case when q ? 'ownOnly' then public.app_bool(q->'ownOnly') else own_only end,
      active=case when q ? 'status' then q->>'status'='active' else active end,
      phone=btrim(coalesce(q->>'phone',phone)), dept=btrim(coalesce(q->>'dept',dept)) where user_id=v_uid returning * into t;
    if not t.active then delete from auth.sessions where user_id=v_uid; end if;
    return jsonb_build_object('ok',true,'user',public.app_user(t,v_email));
  elsif p_route='deleteUser' then
    if v_uid=me.user_id then perform public.app_err('본인 계정은 삭제할 수 없습니다.','BAD_INPUT'); end if;
    delete from public.app_invites where lower(email)=v_email;   -- 남아 있으면 다시 로그인할 때 되살아남
    delete from auth.users where id=v_uid;                        -- app_members·로그인 상태도 함께 삭제됨
    return jsonb_build_object('ok',true);
  end if;
  perform public.app_err('알 수 없는 라우트: '||p_route,'UNKNOWN_ROUTE');
end $$;

create or replace function site_api(p_route text, p_body jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare h text;
begin
  if p_route in ('users','addUser','updateUser','deleteUser') then return public.app_user_route(p_route, coalesce(p_body,'{}')); end if;
  return public.app_route(p_route, coalesce(p_body,'{}'));
exception
  when sqlstate 'SG001' then get stacked diagnostics h = pg_exception_hint; return jsonb_build_object('ok',false,'error',sqlerrm,'code',h);
  when query_canceled or deadlock_detected or lock_not_available then raise;
  when others then return jsonb_build_object('ok',false,'error',sqlerrm,'code','EXCEPTION');
end $$;

-- Edge Function 전용: 이메일 → 계정 번호, 필요하면 모든 기기에서 로그아웃
create function auth_account(p_email text, p_end boolean default false) returns uuid language plpgsql security definer set search_path='' as $$
declare v uuid;
begin
  select id into v from auth.users where lower(email)=lower(btrim(p_email));
  if p_end then delete from auth.sessions where user_id=v; end if;
  return v;
end $$;

revoke execute on function app_user(public.app_members,text), app_user_route(text,jsonb), auth_account(text,boolean) from public, anon, authenticated;
grant execute on function auth_account(text,boolean) to service_role;
