-- 매일 자동 백업 (30일 보관) · 되돌리기
-- 하루 한 번 9종 자료를 통째로 저장. 부르는 곳: ① pg_cron 새벽 3시 ② GitHub Actions 가 하루 4번 (무료 요금제가 7일 미사용으로 멈추지 않도록 외부 요청도 함께 생김)
create table app_backups(
  id bigint generated always as identity primary key,
  day date not null, kind text not null check (kind in ('daily','manual','before_restore')),
  at timestamptz not null default now(), counts jsonb not null, data jsonb not null
);
create unique index app_backups_daily on app_backups(day) where kind='daily';
alter table app_backups enable row level security;
revoke all on app_backups from public, anon, authenticated;

create function app_take_backup(p_kind text) returns bigint language plpgsql set search_path='' as $$
declare t text; a jsonb; d jsonb:='{}'; n jsonb:='{}'; v bigint;
begin
  foreach t in array array['contracts','payments','contract_cancels','clients','subcontractors','expense_log','contract_items','expense_corrections','change_log'] loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x) %s),''[]'') from public.%I x', case when t='change_log' then 'order by x.id' else '' end, t) into a;
    d := d||jsonb_build_object(t,a); n := n||jsonb_build_object(t,jsonb_array_length(a));
  end loop;
  if (n->>'contracts')::int=0 then return null; end if;   -- 빈 자료로 백업을 채우지 않음
  insert into public.app_backups(day,kind,counts,data) values(public.app_today(),p_kind,n,d) on conflict do nothing returning id into v;
  delete from public.app_backups where at < now()-interval '30 days';
  return v;
end $$;

-- 로그인 없이 불러도 되는 함수: 오늘 백업이 없을 때만 만들고, 자료는 돌려주지 않음
create function daily_backup() returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.app_backups where kind='daily' and day=public.app_today()) then return jsonb_build_object('ok',true,'day',public.app_today()); end if;
  if pg_try_advisory_xact_lock(hashtext('daily_backup')) then perform public.app_take_backup('daily'); end if;
  return jsonb_build_object('ok',exists(select 1 from public.app_backups where kind='daily' and day=public.app_today()),'day',public.app_today());
end $$;

-- 설정 화면의 백업 요청 (관리자만)
create function app_backup_route(p_route text, p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare me public.app_members := public.my_member(); b public.app_backups;
begin
  if me.user_id is null then perform public.app_err('로그인이 필요합니다.','AUTH_REQUIRED'); end if;
  if me.role<>'admin' then perform public.app_err('관리자만 사용할 수 있는 기능입니다.','FORBIDDEN'); end if;
  if p_route='backupList' then
    return jsonb_build_object('ok',true,'backups',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'date',public.app_ts(x.at,'YYYY-MM-DD HH24:MI'),
      'label',case x.kind when 'daily' then '자동 백업' when 'manual' then '직접 백업' else '되돌리기 직전 상태' end,'counts',x.counts) order by x.id desc) from public.app_backups x),'[]'));
  elsif p_route='runBackupNow' then
    if public.app_take_backup('manual') is null then perform public.app_err('백업할 계약이 없습니다.','EMPTY'); end if;
    return jsonb_build_object('ok',true,'created',jsonb_build_array('manual'));
  else
    select * into b from public.app_backups where id=public.app_num(p->>'fileId')::bigint;
    if b.id is null then perform public.app_err('백업을 찾을 수 없습니다.','NOT_FOUND'); end if;
    perform public.app_take_backup('before_restore');
    perform public.import_workbook(b.data);
    insert into public.change_log(who,category,target,summary,changes) values(me.name,'백업 되돌리기','전체',public.app_ts(b.at,'YYYY-MM-DD HH24:MI')||' 백업으로 되돌림','[]');
    return jsonb_build_object('ok',true);
  end if;
end $$;

create or replace function site_api(p_route text, p_body jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare h text;
begin
  if p_route in ('users','addUser','updateUser','deleteUser') then return public.app_user_route(p_route, coalesce(p_body,'{}')); end if;
  if p_route in ('backupList','runBackupNow','restoreBackup') then return public.app_backup_route(p_route, coalesce(p_body,'{}')); end if;
  return public.app_route(p_route, coalesce(p_body,'{}'));
exception
  when sqlstate 'SG001' then get stacked diagnostics h = pg_exception_hint; return jsonb_build_object('ok',false,'error',sqlerrm,'code',h);
  when query_canceled or deadlock_detected or lock_not_available then raise;
  when others then return jsonb_build_object('ok',false,'error',sqlerrm,'code','EXCEPTION');
end $$;

revoke execute on function app_take_backup(text), app_backup_route(text,jsonb), daily_backup() from public, anon, authenticated;
grant execute on function daily_backup() to anon, authenticated;
