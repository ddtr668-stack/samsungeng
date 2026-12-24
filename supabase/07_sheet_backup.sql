-- 5단계: 매일 구글 시트 백업. 구글 쪽 스크립트(gas-backend/SheetBackup.gs)가 연결 키로 전체 자료를 읽어 백업 전용 시트에 씀
-- 키 원문은 저장하지 않고 sha256 만 보관. 새 키를 만들면 이전 키는 바로 못 씀. 이 키로는 읽기만 가능
create table app_sheet_backup(
  id boolean primary key default true check (id), key_hash text not null, created_at timestamptz not null default now(),
  read_at timestamptz, done_at timestamptz, sheet_url text
);
alter table app_sheet_backup enable row level security;
revoke all on app_sheet_backup from public, anon, authenticated;

create function sheet_backup(p_key text, p_done_url text default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare t text; a jsonb; d jsonb:='{}';
begin
  if not exists(select 1 from public.app_sheet_backup where key_hash=encode(sha256(convert_to(coalesce(p_key,''),'UTF8')),'hex')) then
    return jsonb_build_object('ok',false,'error','연결 키가 맞지 않습니다. 시범판 설정 화면에서 코드를 다시 복사해 주세요.','code','BAD_KEY');
  end if;
  if p_done_url is not null then   -- 시트에 다 쓴 뒤 알림
    if p_done_url !~ '^https://docs[.]google[.]com/spreadsheets/d/[A-Za-z0-9_-]+(/|$)' then return jsonb_build_object('ok',false,'error','시트 주소가 올바르지 않습니다.','code','BAD_PARAM'); end if;
    update public.app_sheet_backup set done_at=now(), sheet_url=left(p_done_url,300) where id;
    return jsonb_build_object('ok',true);
  end if;
  foreach t in array array['contracts','payments','contract_cancels','clients','subcontractors','expense_log','contract_items','expense_corrections','change_log'] loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x) order by %s),''[]'') from public.%I x',
      case t when 'contracts' then 'x.pos,x.uid' when 'payments' then 'x.no' when 'expense_log' then 'x.no' when 'contract_items' then 'x.contract_uid,x.kind' else 'x.id' end, t) into a;
    d := d||jsonb_build_object(t,a);
  end loop;
  update public.app_sheet_backup set read_at=now() where id;
  return jsonb_build_object('ok',true,'at',public.app_ts(now(),'YYYY-MM-DD HH24:MI'),'data',d);
end $$;

create function app_sheet_backup_route(p_route text) returns jsonb language plpgsql set search_path='' as $$
declare me public.app_members := public.my_member(); s public.app_sheet_backup; k text;
begin
  if me.user_id is null then perform public.app_err('로그인이 필요합니다.','AUTH_REQUIRED'); end if;
  if me.role<>'admin' then perform public.app_err('관리자만 사용할 수 있는 기능입니다.','FORBIDDEN'); end if;
  if p_route='sheetBackupConnect' then
    k := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
    insert into public.app_sheet_backup(key_hash) values(encode(sha256(convert_to(k,'UTF8')),'hex'))
      on conflict(id) do update set key_hash=excluded.key_hash, created_at=now(), read_at=null, done_at=null, sheet_url=null;
    return jsonb_build_object('ok',true,'key',k);
  end if;
  select * into s from public.app_sheet_backup;
  return jsonb_build_object('ok',true,'connected',s.done_at is not null,'issued',s.id is not null,'doneAt',public.app_ts(s.done_at,'YYYY-MM-DD HH24:MI'),
    'stale',s.done_at < now()-interval '2 days','sheetUrl',s.sheet_url);
end $$;

create or replace function site_api(p_route text, p_body jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare h text;
begin
  if p_route in ('users','addUser','updateUser','deleteUser') then return public.app_user_route(p_route, coalesce(p_body,'{}')); end if;
  if p_route in ('backupList','runBackupNow','restoreBackup') then return public.app_backup_route(p_route, coalesce(p_body,'{}')); end if;
  if p_route in ('sheetBackup','sheetBackupConnect') then return public.app_sheet_backup_route(p_route); end if;
  return public.app_route(p_route, coalesce(p_body,'{}'));
exception
  when sqlstate 'SG001' then get stacked diagnostics h = pg_exception_hint; return jsonb_build_object('ok',false,'error',sqlerrm,'code',h);
  when query_canceled or deadlock_detected or lock_not_available then raise;
  when others then return jsonb_build_object('ok',false,'error',sqlerrm,'code','EXCEPTION');
end $$;

revoke execute on function sheet_backup(text,text), app_sheet_backup_route(text) from public, anon, authenticated;
grant execute on function sheet_backup(text,text) to anon;
