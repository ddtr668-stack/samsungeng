-- 처음 로그인할 때 자동 등록할 사람 (이메일 확인을 마친 계정만)
create table app_invites(email text primary key, name text not null, role text not null check (role in ('admin','editor','viewer')));
alter table app_invites enable row level security;
revoke all on app_invites from anon, authenticated;

create function claim_member() returns public.app_members language plpgsql security definer set search_path='' as $$
declare m public.app_members;
begin
  insert into public.app_members(user_id,name,role)
    select u.id,i.name,i.role from auth.users u join public.app_invites i on lower(i.email)=lower(u.email)
    where u.id=auth.uid() and u.email_confirmed_at is not null
    on conflict (user_id) do nothing;
  select * into m from public.app_members where user_id=auth.uid() and active;
  if m.user_id is null then raise exception '등록되지 않은 계정입니다. 관리자에게 문의하세요.'; end if;
  return m;
end $$;

-- 지금 사이트의 계약·수금을 통째로 다시 복사 (관리자만, 시범판 데이터는 덮어씀)
create function import_from_site(p_contracts jsonb, p_payments jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m public.app_members := public.my_member(); nc int; np int;
begin
  if m.user_id is null or m.role<>'admin' then raise exception '관리자만 가져올 수 있습니다.'; end if;
  if coalesce(jsonb_array_length(p_contracts),0)=0 then raise exception '가져올 계약이 없습니다.'; end if;
  delete from public.payments where no is not null;
  delete from public.contracts where uid is not null;
  insert into public.contracts(uid,sheet_no,contract_date,category,client,project_name,total_amount,paid_amount,
    tax_invoice_issued,tax_invoice_pending,product_cost,product_cost_note,subcontractor,subcontract_amount,subcontract_paid,
    incidental,sales_cost,status,chk1,chk2,chk3,chk4,chk5,note,drawing,site_info,manager,manager_no,profit_manual)
  select (c->>'no')::bigint, coalesce((c->>'sheetNo')::int,0),
    case when c->>'contractDate' ~ '^\d{4}-\d{2}-\d{2}$' then (c->>'contractDate')::date end,
    coalesce(c->>'category','기타'), coalesce(c->>'client',''), coalesce(c->>'projectName',''),
    coalesce((c->>'totalAmount')::numeric,0), coalesce((c->>'paidAmount')::numeric,0),
    coalesce((c->>'taxInvoiceIssued')::numeric,0), coalesce((c->>'taxInvoicePending')::numeric,0),
    coalesce((c->>'productCost')::numeric,0), c->>'productCostNote', c->>'subcontractor',
    coalesce((c->>'subcontractAmount')::numeric,0), coalesce((c->>'subcontractPaid')::numeric,0),
    coalesce((c->>'incidental')::numeric,0), coalesce((c->>'salesCost')::numeric,0), coalesce(c->>'status','미진행'),
    coalesce((c#>>'{checks,배관}')::boolean,false), coalesce((c#>>'{checks,실내기}')::boolean,false), coalesce((c#>>'{checks,실외기}')::boolean,false),
    coalesce((c#>>'{checks,시운전}')::boolean,false), coalesce((c#>>'{checks,인수인계}')::boolean,false),
    c->>'note', c->>'drawing', c->>'siteInfo', coalesce(c->>'manager','이상규'), coalesce((c->>'managerNo')::int,0),
    case when (c->>'profit')::numeric<>0 and coalesce((c->>'productCost')::numeric,0)=0 and coalesce((c->>'subcontractAmount')::numeric,0)=0
      and coalesce((c->>'incidental')::numeric,0)=0 and coalesce((c->>'salesCost')::numeric,0)=0 then (c->>'profit')::numeric end
  from jsonb_array_elements(p_contracts) c;
  get diagnostics nc = row_count;
  insert into public.payments(no,contract_uid,round_no,payment_date,amount,method,note,created_by)
  select (p->>'no')::bigint,(p->>'contractNo')::bigint,(p->>'roundNo')::int,
    case when p->>'paymentDate' ~ '^\d{4}-\d{2}-\d{2}$' then (p->>'paymentDate')::date end,
    (p->>'amount')::numeric,coalesce(p->>'method',''),coalesce(p->>'note',''),coalesce(p->>'createdBy','')
  from jsonb_array_elements(coalesce(p_payments,'[]')) p;
  get diagnostics np = row_count;
  perform setval(pg_get_serial_sequence('public.payments','no'), coalesce((select max(no) from public.payments),0)+1, false);
  return jsonb_build_object('contracts',nc,'payments',np);
end $$;

-- 화면에서 부를 수 있는 함수만 남기고 나머지는 잠금
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function save_contract(bigint,jsonb), save_payment(bigint,bigint,date,numeric,text,text,boolean),
  can_see(text), claim_member(), import_from_site(jsonb,jsonb) to authenticated;
