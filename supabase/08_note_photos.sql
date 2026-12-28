-- 비고·메모 캡처 사진: 파일은 비공개 보관함(note-photos/계약고유ID/파일), 목록은 contract_photos
-- contracts 를 참조키로 묶지 않음: 백업 되돌리기가 계약을 지웠다 다시 넣을 때 사진 목록이 함께 지워지지 않도록
create table contract_photos(
  id bigint generated always as identity primary key, contract_uid bigint not null, path text not null unique,
  created_at timestamptz not null default now(), created_by text not null default ''
);
create index contract_photos_uid on contract_photos(contract_uid);
alter table contract_photos enable row level security;
revoke all on contract_photos from public, anon, authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('note-photos','note-photos',false,5242880,array['image/jpeg','image/png','image/webp']);

-- 폴더 이름(계약 고유ID)의 계약을 볼 수 있는지 · 고칠 수 있는지
create function photo_access(p_folder text, p_write boolean) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.contracts c join public.app_members m on m.user_id=auth.uid() and m.active
    where c.uid::text=p_folder and public.can_see(c.manager) and (not p_write or m.role<>'viewer')) $$;
revoke execute on function photo_access(text,boolean) from public, anon;
grant execute on function photo_access(text,boolean) to authenticated;
create policy note_photos_read on storage.objects for select to authenticated using (bucket_id='note-photos' and public.photo_access(split_part(name,'/',1),false));
create policy note_photos_add on storage.objects for insert to authenticated with check (bucket_id='note-photos' and public.photo_access(split_part(name,'/',1),true));
create policy note_photos_delete on storage.objects for delete to authenticated using (bucket_id='note-photos' and public.photo_access(split_part(name,'/',1),true));

create function app_photo_route(p_route text, p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare me public.app_members := public.my_member(); u bigint := public.app_num(p->>'contractNo')::bigint; f text := coalesce(p->>'path',''); x public.contract_photos;
begin
  if me.user_id is null then perform public.app_err('로그인이 필요합니다.','AUTH_REQUIRED'); end if;
  if not public.photo_access(u::text, p_route<>'notePhotos') then perform public.app_err('이 계약의 사진을 다룰 권한이 없습니다.','FORBIDDEN'); end if;
  if p_route='addNotePhoto' then
    if split_part(f,'/',1)<>u::text or not exists(select 1 from storage.objects o where o.bucket_id='note-photos' and o.name=f) then perform public.app_err('올라온 사진을 찾을 수 없습니다.','NOT_FOUND'); end if;
    insert into public.contract_photos(contract_uid,path,created_by) values(u,f,me.name) on conflict(path) do nothing;
    perform public.app_log(u,'메모 사진 추가','#'||u||' '||(select c.project_name from public.contracts c where c.uid=u),jsonb_build_array(jsonb_build_object('field','photo','label','사진','before','','after','1장 추가')));
  elsif p_route='deleteNotePhoto' then
    delete from public.contract_photos where contract_uid=u and path=f returning * into x;
    if x.id is not null then perform public.app_log(u,'메모 사진 삭제','#'||u||' '||(select c.project_name from public.contracts c where c.uid=u),jsonb_build_array(jsonb_build_object('field','photo','label','사진','before','1장','after','삭제'))); end if;
  end if;
  return jsonb_build_object('ok',true,'photos',coalesce((select jsonb_agg(jsonb_build_object('path',q.path,'at',public.app_ts(q.created_at,'MM.DD HH24:MI'),'by',q.created_by) order by q.id) from public.contract_photos q where q.contract_uid=u),'[]'));
end $$;

create or replace function site_api(p_route text, p_body jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare h text;
begin
  if p_route in ('users','addUser','updateUser','deleteUser') then return public.app_user_route(p_route, coalesce(p_body,'{}')); end if;
  if p_route in ('backupList','runBackupNow','restoreBackup') then return public.app_backup_route(p_route, coalesce(p_body,'{}')); end if;
  if p_route in ('sheetBackup','sheetBackupConnect') then return public.app_sheet_backup_route(p_route); end if;
  if p_route in ('notePhotos','addNotePhoto','deleteNotePhoto') then return public.app_photo_route(p_route, coalesce(p_body,'{}')); end if;
  return public.app_route(p_route, coalesce(p_body,'{}'));
exception
  when sqlstate 'SG001' then get stacked diagnostics h = pg_exception_hint; return jsonb_build_object('ok',false,'error',sqlerrm,'code',h);
  when query_canceled or deadlock_detected or lock_not_available then raise;
  when others then return jsonb_build_object('ok',false,'error',sqlerrm,'code','EXCEPTION');
end $$;

-- Edge Function photo-backup 전용: 구글 시트 백업 키가 맞으면 사진 목록
create function photo_backup_list(p_key text) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.app_sheet_backup where key_hash=encode(sha256(convert_to(coalesce(p_key,''),'UTF8')),'hex')) then return null; end if;
  return coalesce((select jsonb_agg(path order by id) from public.contract_photos),'[]');
end $$;
revoke execute on function app_photo_route(text,jsonb), photo_backup_list(text) from public, anon, authenticated;
grant execute on function photo_backup_list(text) to service_role;
