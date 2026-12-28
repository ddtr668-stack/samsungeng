-- v3.58: 거래처·도급업체 사업자등록증 + 업태·종목, 계약 지역
-- 등록증 파일은 메모 사진과 같은 비공개 보관함의 cert/ 폴더. 어느 업체 것인지는 clients·subcontractors.cert_path (매일 백업에 함께 들어감)
alter table contracts add column region text not null default '';
alter table clients add column cert_path text not null default '';
alter table subcontractors add column biz_type text not null default '', add column biz_item text not null default '', add column cert_path text not null default '';

update storage.buckets set file_size_limit=10485760, allowed_mime_types=array['image/jpeg','image/png','image/webp','application/pdf'] where id='note-photos';

-- cert 폴더: 거래처 목록을 보는 직원은 볼 수 있고, 조회 권한은 올릴 수 없음. 올린 등록증은 사이트에서 지울 수 없음(예전 백업으로 되돌려도 파일이 남아 있게)
create or replace function photo_access(p_folder text, p_write boolean) returns boolean language sql stable security definer set search_path='' as $$
  select case when p_folder='cert' then exists(select 1 from public.app_members m where m.user_id=auth.uid() and m.active and (not p_write or m.role<>'viewer'))
    else exists(select 1 from public.contracts c join public.app_members m on m.user_id=auth.uid() and m.active
      where c.uid::text=p_folder and public.can_see(c.manager) and (not p_write or m.role<>'viewer')) end $$;
drop policy note_photos_delete on storage.objects;
create policy note_photos_delete on storage.objects for delete to authenticated using (bucket_id='note-photos' and split_part(name,'/',1)<>'cert' and public.photo_access(split_part(name,'/',1),true));

-- 저장할 등록증 경로: 보내지 않았으면 그대로, 보냈으면 실제로 올라온 파일만
create function app_cert(p jsonb, p_old text) returns text language plpgsql stable set search_path='' as $$
declare f text := coalesce(p->>'certPath','');
begin
  if f='' or f=p_old then return p_old; end if;
  if split_part(f,'/',1)<>'cert' or not exists(select 1 from storage.objects o where o.bucket_id='note-photos' and o.name=f) then perform public.app_err('올라온 사업자등록증을 찾을 수 없습니다.','NOT_FOUND'); end if;
  return f;
end $$;

create or replace function app_contract(c public.contracts) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('no',c.uid,'sheetNo',c.sheet_no,'row',c.pos,
    'contractDate',coalesce(c.contract_date::text,c.contract_date_text),'contractDateRaw',coalesce(c.contract_date::text,c.contract_date_text),
    'category',c.category,'client',c.client,'projectName',c.project_name,
    'totalAmount',c.total_amount,'paidAmount',c.paid_amount,'balance',c.balance,'taxInvoiceIssued',c.tax_invoice_issued,'taxInvoicePending',c.tax_invoice_pending,
    'productCost',c.product_cost,'productCostNote',c.product_cost_note,'subcontractor',nullif(c.subcontractor,''),
    'subcontractAmount',c.subcontract_amount,'subcontractPaid',c.subcontract_paid,'subcontractBalance',c.subcontract_balance,
    'incidental',c.incidental,'salesCost',c.sales_cost,'profit',c.profit,'marginRate',c.margin_rate,'status',c.status,'progress',c.progress,
    'checks',jsonb_build_object('배관',c.chk1,'실내기',c.chk2,'실외기',c.chk3,'시운전',c.chk4,'인수인계',c.chk5),
    'note',nullif(c.note,''),'drawing',nullif(c.drawing,''),'siteInfo',nullif(c.site_info,''))
  || jsonb_build_object('manager',c.manager,'managerNo',c.manager_no,'region',c.region,'managerCode',public.app_code(c.manager,c.manager_no),'checkDates',c.check_dates,
    'cancelInfo',case when c.status='취소' then coalesce((select jsonb_build_object('date',coalesce(x.cancel_date::text,''),'reason',x.reason,'by',x.by_name,'at',public.app_ts(x.at,'YYYY-MM-DD HH24:MI'))
      from public.contract_cancels x where x.contract_uid=c.uid and x.restored_at is null order by x.id desc limit 1),'{"date":"","reason":"","by":"","at":""}') end) $$;

create or replace function app_patch_contract(p_uid bigint, p jsonb, p_category text) returns jsonb language plpgsql set search_path='' as $$
declare
  f record; b jsonb; a jsonb; c public.contracts; nv jsonb; ch jsonb:='[]'; upd jsonb:='[]'; st text;
begin
  select * into c from public.contracts where uid=p_uid for update;
  b := to_jsonb(c); a := b;
  for f in select * from (values
    ('category','category','구분','t'),('client','client','거래처','t'),('projectName','project_name','공사명','t'),
    ('totalAmount','total_amount','총 계약금액','n'),('paidAmount','paid_amount','수금액','n'),
    ('taxInvoiceIssued','tax_invoice_issued','세금계산서 발행','n'),('taxInvoicePending','tax_invoice_pending','세금계산서 미발행','n'),
    ('productCost','product_cost','제품대','n'),('subcontractor','subcontractor','도급업체','t'),('subcontractAmount','subcontract_amount','도급금액','n'),
    ('subcontractPaid','subcontract_paid','도급 지급액','n'),('incidental','incidental','기타경비','n'),('salesCost','sales_cost','영업수수료','n'),
    ('status','status','진행상태','s'),('note','note','비고','t'),('chk배관','chk1','배관','b'),('chk실내기','chk2','실내기','b'),('chk실외기','chk3','실외기','b'),
    ('chk시운전','chk4','시운전','b'),('chk인수인계','chk5','인수인계','b'),('contractDate','contract_date','계약일','d'),
    ('drawing','drawing','도면','t'),('siteInfo','site_info','현장설치정보','t'),('region','region','지역','t')) v(k,col,label,ty) where p ? k
  loop
    if f.ty='s' then
      st := regexp_replace(coalesce(p->>f.k,''),'\s','','g');
      if c.status='취소' or st='취소' then continue; end if;             -- 취소·해제는 [계약 취소] 로만
      nv := to_jsonb(case when st in ('완료','진행중','미진행') then st else '미진행' end);
    elsif f.ty='n' then nv := to_jsonb(public.app_num(p->>f.k));
      -- 숫자 칸을 그대로 다시 저장하면 '조달공사 제품삼성지급' 같은 제품대 글자는 유지
      if f.k='productCost' and (b->>'product_cost_note') is not null and (nv='0'::jsonb) and p->>f.k = b->>'product_cost_note' then upd:=upd||to_jsonb(f.k); continue; end if;
      if f.k='productCost' then a := a || '{"product_cost_note":null}'; end if;
    elsif f.ty='b' then nv := to_jsonb(public.app_bool(p->f.k) and p->>f.k <> 'false');
    elsif f.ty='d' then
      nv := coalesce(to_jsonb(public.app_date(p->>f.k)),'null');
      a := a || jsonb_build_object('contract_date_text', case when nv='null' then nullif(p->>f.k,'') end);
    else nv := to_jsonb(case when f.k='projectName' then btrim(coalesce(p->>f.k,'')) when f.k='region' then left(btrim(regexp_replace(coalesce(p->>f.k,''),'\s+',' ','g')),30) else coalesce(p->>f.k,'') end); end if;
    if coalesce(b->>f.col,'') <> coalesce(nv#>>'{}','') and not (f.ty='n' and (b->>f.col)::numeric=(nv#>>'{}')::numeric) then
      ch := ch || jsonb_build_object('field',f.k,'label',f.label,'before',b->f.col,'after',nv);
    end if;
    a := a || jsonb_build_object(f.col,nv); upd := upd||to_jsonb(f.k);
  end loop;
  c := jsonb_populate_record(null::public.contracts, a);
  update public.contracts t set category=c.category,client=c.client,project_name=c.project_name,total_amount=c.total_amount,paid_amount=c.paid_amount,
    tax_invoice_issued=c.tax_invoice_issued,tax_invoice_pending=c.tax_invoice_pending,product_cost=c.product_cost,product_cost_note=c.product_cost_note,
    subcontractor=c.subcontractor,subcontract_amount=c.subcontract_amount,subcontract_paid=c.subcontract_paid,incidental=c.incidental,sales_cost=c.sales_cost,
    status=c.status,note=c.note,chk1=c.chk1,chk2=c.chk2,chk3=c.chk3,chk4=c.chk4,chk5=c.chk5,contract_date=c.contract_date,contract_date_text=c.contract_date_text,
    drawing=c.drawing,site_info=c.site_info,region=c.region where uid=p_uid returning * into c;
  perform public.app_log(p_uid, p_category, '#'||p_uid||' '||(b->>'project_name'), ch);
  return jsonb_build_object('ok',true,'updated',upd,'contract',public.app_contract(c));
end $$;

create or replace function app_client(c public.clients) returns jsonb language sql stable set search_path='' as
$$ select jsonb_build_object('bizNo',c.biz_no,'name',c.name,'ceo',c.ceo,'address',c.address,'bizType',c.biz_type,'bizItem',c.biz_item,'category',c.category,
  'recentProject',c.recent_project,'registryUrl',c.registry_url,'regDate',c.reg_date,'updatedAt',c.updated_on,'tel',nullif(c.tel,''),'certPath',c.cert_path) $$;

create or replace function app_subcontractors() returns jsonb language sql stable set search_path='' as
$$ select coalesce(jsonb_agg(to_jsonb(s)-'id'-'biz_no'-'biz_type'-'biz_item'-'cert_path'||jsonb_build_object('bizNo',s.biz_no,'bizType',s.biz_type,'bizItem',s.biz_item,'certPath',s.cert_path) order by s.id),'[]') from public.subcontractors s $$;

create or replace function app_save_client(p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare nm text:=btrim(coalesce(p->>'name','')); bz text:=btrim(coalesce(p->>'bizNo','')); isnew boolean:=public.app_bool(p->'isNew'); o public.clients; n public.clients; ch jsonb;
begin
  if nm='' then perform public.app_err('거래처명을 입력하세요.','BAD_PARAM'); end if;
  lock table public.clients in share row exclusive mode;
  if bz<>'' then select * into o from public.clients where btrim(biz_no)=bz order by id limit 1;
  else select * into o from public.clients where name<>'' and public.app_norm(name)=public.app_norm(nm) order by id limit 1; end if;
  -- 이름만 있던 거래처에 번호를 적거나 '수정'에서 번호를 고치면 새 줄을 만들지 않고 그 줄을 고침
  if o.id is null and bz<>'' then select * into o from public.clients where name<>'' and (not isnew or btrim(biz_no)='') and public.app_norm(name)=public.app_norm(nm) order by id limit 1; end if;
  if o.id is null then
    insert into public.clients(biz_no,name,ceo,address,tel,biz_type,biz_item,cert_path,reg_date,updated_on) values(bz,nm,coalesce(p->>'ceo',''),coalesce(p->>'address',''),coalesce(p->>'tel',''),
      coalesce(p->>'bizType',''),coalesce(p->>'bizItem',''),public.app_cert(p,''),public.app_today(),public.app_today());
    perform public.app_log(null,'거래처 신규 등록',nm,jsonb_build_array(jsonb_build_object('field','name','label','신규 등록','before','','after',nm||case when bz<>'' then ' ('||bz||')' else '' end)));
    return jsonb_build_object('ok',true,'name',nm,'bizNo',bz,'result','created');
  end if;
  -- '등록'인데 이미 있는 거래처면 빈 칸으로 기존 정보를 지우지 않음 ('수정'은 빈 칸 = 삭제)
  update public.clients set biz_no=coalesce(nullif(bz,''),biz_no),name=nm,
    ceo=case when isnew and btrim(coalesce(p->>'ceo',''))='' then ceo else coalesce(p->>'ceo','') end,
    address=case when isnew and btrim(coalesce(p->>'address',''))='' then address else coalesce(p->>'address','') end,
    tel=case when isnew and btrim(coalesce(p->>'tel',''))='' then tel else coalesce(p->>'tel','') end,
    biz_type=coalesce(p->>'bizType',biz_type),biz_item=coalesce(p->>'bizItem',biz_item),cert_path=public.app_cert(p,cert_path),updated_on=public.app_today() where id=o.id returning * into n;
  select jsonb_agg(jsonb_build_object('field',k,'label',l,'before',to_jsonb(o)->>col,'after',to_jsonb(n)->>col) order by i) into ch
    from (values(1,'bizNo','biz_no','사업자번호'),(2,'name','name','상호'),(3,'ceo','ceo','대표자'),(4,'address','address','주소'),(5,'tel','tel','전화번호'),(6,'bizType','biz_type','업태'),(7,'bizItem','biz_item','종목'),(8,'certPath','cert_path','사업자등록증')) v(i,k,col,l)
    where to_jsonb(o)->>col is distinct from to_jsonb(n)->>col;
  perform public.app_log(null,'거래처정보 수정',nm,ch);
  return jsonb_build_object('ok',true,'name',nm,'bizNo',bz,'result','updated');
end $$;

create or replace function app_save_subcontractor(p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare nm text:=btrim(coalesce(p->>'name','')); bz text:=btrim(coalesce(p->>'bizNo','')); ky text; o public.subcontractors; n public.subcontractors; k public.clients; ch jsonb; reg text; par text;
begin
  if nm='' then perform public.app_err('업체명을 입력하세요.','BAD_PARAM'); end if;
  lock table public.subcontractors, public.clients in share row exclusive mode;
  ky := regexp_replace(nm,'\s+','','g');
  -- 이름이 같은 줄 → (주)·띄어쓰기만 다른 줄 → 사업자번호가 같은 줄
  select * into o from public.subcontractors s where regexp_replace(s.name,'\s+','','g')=ky or public.app_norm(s.name)=public.app_norm(nm) or (bz<>'' and btrim(s.biz_no)=bz)
    order by case when regexp_replace(s.name,'\s+','','g')=ky then 0 when public.app_norm(s.name)=public.app_norm(nm) then 1 else 2 end, s.id limit 1;
  if o.id is null then
    insert into public.subcontractors(biz_no,name,ceo,tel,manager,address,bank,account,holder,biz_type,biz_item,cert_path) values(bz,nm,coalesce(p->>'ceo',''),coalesce(p->>'tel',''),coalesce(p->>'manager',''),
      coalesce(p->>'address',''),coalesce(p->>'bank',''),coalesce(p->>'account',''),coalesce(p->>'holder',''),
      coalesce(p->>'bizType',''),coalesce(p->>'bizItem',''),public.app_cert(p,''));
    reg := 'created';
    perform public.app_log(null,'도급업체 신규 등록',nm,jsonb_build_array(jsonb_build_object('field','name','label','신규 등록','before','','after',nm||case when bz<>'' then ' ('||bz||')' else '' end)));
  else  -- 보낸 항목만 갱신
    update public.subcontractors set biz_no=coalesce(nullif(bz,''),biz_no),name=nm,ceo=coalesce(p->>'ceo',ceo),tel=coalesce(p->>'tel',tel),manager=coalesce(p->>'manager',manager),
      address=coalesce(p->>'address',address),bank=coalesce(p->>'bank',bank),account=coalesce(p->>'account',account),holder=coalesce(p->>'holder',holder),
      biz_type=coalesce(p->>'bizType',biz_type),biz_item=coalesce(p->>'bizItem',biz_item),cert_path=public.app_cert(p,cert_path) where id=o.id returning * into n;
    reg := 'updated';
    select jsonb_agg(jsonb_build_object('field',f,'label',l,'before',to_jsonb(o)->>f,'after',to_jsonb(n)->>f) order by i) into ch
      from (values(1,'ceo','대표자'),(2,'tel','전화번호'),(3,'manager','담당자'),(4,'address','주소'),(5,'bank','은행'),(6,'account','계좌번호'),(7,'holder','예금주'),(8,'biz_type','업태'),(9,'biz_item','종목'),(10,'cert_path','사업자등록증')) v(i,f,l)
      where to_jsonb(o)->>f is distinct from to_jsonb(n)->>f;
    perform public.app_log(null,'도급업체정보 수정',nm,ch);
  end if;
  -- 거래처관리에도 함께 반영
  select * into k from public.clients s where s.name<>'' and (regexp_replace(s.name,'\s+','','g')=ky or public.app_norm(s.name)=public.app_norm(nm)) or (bz<>'' and btrim(s.biz_no)=bz)
    order by case when regexp_replace(s.name,'\s+','','g')=ky then 0 when public.app_norm(s.name)=public.app_norm(nm) then 1 else 2 end, s.id limit 1;
  if k.id is null then
    insert into public.clients(biz_no,name,ceo,address,category,reg_date,updated_on,tel) values(bz,nm,coalesce(p->>'ceo',''),coalesce(p->>'address',''),'도급업체',public.app_today(),public.app_today(),coalesce(p->>'tel',''));
    par := 'created';
  else
    update public.clients set biz_no=coalesce(nullif(bz,''),biz_no),name=nm,ceo=coalesce(p->>'ceo',ceo),address=coalesce(nullif(p->>'address',''),address),tel=coalesce(nullif(p->>'tel',''),tel),
      category=case when btrim(category)='' then '도급업체' else category end,updated_on=public.app_today() where id=k.id;
    par := 'updated';
  end if;
  return jsonb_build_object('ok',true,'name',nm,'bizNo',bz,'result',jsonb_build_object('registry',reg,'partner',par));
end $$;

-- 구글 드라이브 백업 목록에 등록증도 포함
create or replace function photo_backup_list(p_key text) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.app_sheet_backup where key_hash=encode(sha256(convert_to(coalesce(p_key,''),'UTF8')),'hex')) then return null; end if;
  return coalesce((select jsonb_agg(q.path order by q.path) from (select path from public.contract_photos union select cert_path from public.clients where cert_path<>'' union select cert_path from public.subcontractors where cert_path<>'') q),'[]');
end $$;
revoke execute on function app_cert(jsonb,text), app_contract(public.contracts), app_patch_contract(bigint,jsonb,text), app_client(public.clients), app_subcontractors(), app_save_client(jsonb), app_save_subcontractor(jsonb) from public, anon, authenticated;
