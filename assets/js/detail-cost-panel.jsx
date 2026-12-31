/* ═══════════════════════════════════════════════════════════════
   계약 상세 · 비용 수정 (제품대·설치비·기타경비·영업수수료) — v3.57
   - 총액 = 계약, 세부 내역·업체 = 계약내역서 → 지출품의서 창과 같은 자료를 읽고 씀
   - 지급 누계 = 저장된 지출품의서 + 수기 지급이력 (여기서는 고칠 수 없음)
   - '이번 요청액'은 [저장하고 지출품의서 열기]로 지출품의서 창에 넘어감
═══════════════════════════════════════════════════════════════ */
const COST_KINDS = [
  { k:'product',    name:'제품대',     field:'productCost',       unitPrice:true,  spec:['model', '규격 · 모델'] },
  { k:'install',    name:'설치비',     field:'subcontractAmount', unitPrice:true,  spec:['spec', '규격'] },
  { k:'etc',        name:'기타경비',   field:'incidental',        unitPrice:false, spec:['note', '비고'] },
  { k:'commission', name:'영업수수료', field:'salesCost',         unitPrice:false, spec:['note', '비고'] },
];
const COST_DONE_NOTE = '지급완료 처리';
const _cNum = (v) => Number(String(v ?? '').replace(/[^0-9.-]/g, '')) || 0;
const _cFmt = (v) => v === '' || v == null ? '' : Math.round(_cNum(v)).toLocaleString('ko-KR');
const _costRecord = (v) => Array.isArray(v) ? { items: v } : { ...(v || {}), items: (v && Array.isArray(v.items)) ? v.items : [] };
const _lineAmount = (kind, r) => kind.unitPrice ? _cNum(r.qty) * _cNum(r.unitPrice) : _cNum(r.amount);
const _lineBlank = (r) => !['name','model','spec','note','qty','unitPrice','amount'].some(f => String(r[f] ?? '').trim() && String(r[f]) !== '0');

// 항목별 지급 누계·업체·다음 회차
const loadCostPay = async (contractNo) => {
  const [ci, eh] = await Promise.all([apiClient.getContractItems(contractNo), apiClient.expenseByContract(contractNo)]);
  const hist = (eh.history || []).filter(h => h.status !== 'cancelled');
  const last = [...hist].sort((a, b) => (Number(a.roundNo) - Number(b.roundNo)) || (Number(a.no) - Number(b.no))).pop();
  const out = {}, lastItems = window.lastRoundItems(eh.history);
  let maxRound = Math.max(0, ...hist.map(h => Number(h.roundNo) || 0));
  COST_KINDS.forEach(({ k }) => {
    const record = _costRecord((ci.items || {})[k]);
    const manual = record.history || [];
    // 따로 저장한 내역이 없으면 지난 회차 품의서의 내역을 보여 줌
    if (window.expenseRowsBlank(record.items) && lastItems[k]) { record.items = lastItems[k].items; if (lastItems[k].summary) record.summary = lastItems[k].summary; }
    manual.forEach(m => { maxRound = Math.max(maxRound, Number(m.roundNo) || 0); });
    const paid = hist.reduce((s, h) => s + (window.expenseRoundBreakdown(h)[k] || 0), 0) + manual.reduce((s, m) => s + (Number(m.amount) || 0), 0);
    const snap = (last && last.snapshot) || {};
    out[k] = { record, paid: Math.round(paid), vendor: record.vendor || (last ? (snap[k + 'VendorName'] ?? last[k + 'VendorName'] ?? '') : '') };
  });
  return { ...out, maxRound };
};

const VENDOR_FIELDS = [['bizNo','사업자번호'], ['ceo','대표자'], ['manager','담당자'], ['tel','전화'], ['bank','은행'], ['account','계좌번호'], ['holder','예금주']];
const _vendorOf = (v, name) => ({ name: v ? v.name : (name || ''), ...Object.fromEntries([...VENDOR_FIELDS.map(([f]) => f), 'address'].map(f => [f, (v && v[f]) || ''])) });
const _sameName = (a, b) => String(a || '').replace(/\s+/g, '') === String(b || '').replace(/\s+/g, '');

// DC율(%) 칸 — 적는 동안은 입력한 글자 그대로 보여 줌 ('43.' 같은 중간 값이 지워지지 않게)
const DcInput = ({ rate, onRate, label }) => {
  const [typing, setTyping] = useState(null);
  return <input className="n" inputMode="decimal" placeholder="DC%" aria-label={label}
    value={typing ?? (rate ? String(Math.round(rate * 1000) / 10) : '')}
    onChange={e => { const t = e.target.value.replace(/[^0-9.]/g, ''); setTyping(t); onRate(Math.min(100, Number(t) || 0) / 100); }}
    onBlur={() => setTyping(null)}/>;
};

const CostPanel = ({ contract: c, pay, data, sel, onSel, onClose, onReload, onUpdated, onOpenExpense }) => {
  const toast = useToast();
  const [savedV, setSavedV] = useState([]);   // 방금 저장한 업체 (전체 새로고침은 뒤에서 늦게 옴)
  const vendors = [...((data && data.subcontractors) || []).filter(v => v && !savedV.some(s => s.name === v.name)), ...savedV];
  const reg = (name) => window.findVendorByName(vendors, name);
  const [rows, setRows] = useState(() => Object.fromEntries(COST_KINDS.map(({ k, field }) => {
    const name = k === 'install' ? (c.subcontractor || '') : pay[k].vendor;
    return [k, { total: String(Math.round(c[field] || 0)), req: '', items: pay[k].record.items, itemsDirty: false, vendor: _vendorOf(reg(name), name), vendor0: name }];
  })));
  const [busy, setBusy] = useState('');
  const [list, setList] = useState(false);
  const [q, setQ] = useState('');
  const [company, setCompany] = useState(false);
  const boxRef = useRef(null);
  useEffect(() => { setList(false); setQ(''); }, [sel]);
  const patch = (k, p) => setRows(r => ({ ...r, [k]: { ...r[k], ...(typeof p === 'function' ? p(r[k]) : p) } }));
  const paidOf = (k) => k === 'install' ? Math.round(c.subcontractPaid || 0) : pay[k].paid;
  const round = pay.maxRound + 1;

  // ── 업체 ──
  const vState = (v) => {
    const name = String(v.name || '').trim();
    if (!name) return 'empty';
    const r = reg(name);
    if (!r) return 'new';
    return VENDOR_FIELDS.some(([f]) => String(r[f] || '').trim() !== String(v[f] || '').trim()) ? 'changed' : 'ok';
  };
  const setVendorName = (k, name) => patch(k, (r) => {
    const exact = vendors.find(v => v && name.trim() && _sameName(v.name, name));
    if (exact) return { vendor: _vendorOf(exact) };
    // 등록 업체를 불러온 뒤 이름을 바꾸면 앞 업체의 계좌가 남지 않게 비움
    return { vendor: reg(r.vendor.name) ? _vendorOf(null, name) : { ...r.vendor, name } };
  });
  const settleVendorName = (k) => patch(k, (r) => {   // '(주)' 만 다르게 적은 경우도 등록 업체로
    const m = reg(r.vendor.name);
    return m && !_sameName(m.name, r.vendor.name) && VENDOR_FIELDS.every(([f]) => !String(r.vendor[f] || '').trim()) ? { vendor: _vendorOf(m) } : {};
  });
  const saveVendor = async (k) => {
    const v = rows[k].vendor, st = vState(v);
    if (st === 'empty') { onSel(k); setList(true); return; }
    if (st === 'ok') return;
    const biz = String(v.bizNo || '').replace(/\D/g, '');
    const m = reg(v.name);
    const clash = biz && vendors.find(x => x && String(x.bizNo || '').replace(/\D/g, '') === biz && x.name !== (m ? m.name : ''));
    if (clash) { toast?.(`사업자번호가 등록 업체 "${clash.name}" 과(와) 같습니다. 그 업체를 불러오거나 번호를 확인해 주세요.`, 'error'); return; }
    if (st === 'changed' && !window.confirm(`등록된 "${m.name}" 업체 정보를 바꿀까요?\n이 업체를 쓰는 다른 계약의 지출품의서에도 바뀐 정보가 나옵니다.`)) return;
    setBusy('v' + k);
    try {
      const body = { ...v, name: m ? m.name : v.name.trim() };
      await apiClient.saveSubcontractor(body);
      setSavedV(l => [...l.filter(x => x.name !== body.name), body]);
      patch(k, { vendor: body });
      toast?.(st === 'new' ? `"${body.name}" 업체를 새로 등록했습니다` : `"${body.name}" 업체 정보를 바꿨습니다`, 'success');
      await onUpdated?.();
    } catch (e) { toast?.('업체 저장 실패: ' + e.message, 'error'); }
    finally { setBusy(''); }
  };
  const V_LABEL = { empty:'불러오기', new:'신규 저장', changed:'수정 저장', ok:'등록됨' };

  // ── 세부 내역 ──
  const setItems = (k, items) => patch(k, { items, itemsDirty: true });
  const itemsSum = (kind) => Math.round(rows[kind.k].items.reduce((s, r) => s + _lineAmount(kind, r), 0));
  const checkItems = (kind) => {
    const bad = rows[kind.k].items.findIndex(r => !_lineBlank(r) && !String(r.name || '').trim());
    if (bad < 0) return true;
    onSel(kind.k);
    toast?.(`${kind.name} 세부 내역 ${bad + 1}번째 줄의 품명을 적어 주세요`, 'error');
    return false;
  };
  // 저장 직전에 최신 레코드를 다시 읽어 지급이력·도급계약 조건 등 다른 값은 그대로 둠
  const saveRecord = async (kind, fresh) => {
    const r = rows[kind.k], base = _costRecord((fresh || {})[kind.k]);
    const rec = { ...base };
    if (kind.k !== 'install') rec.vendor = r.vendor.name.trim();
    if (r.itemsDirty) {
      rec.items = r.items.filter(x => !_lineBlank(x));
      if (kind.k === 'product') {
        const list = rec.items.reduce((s, x) => s + _cNum(x.qty) * _cNum(x.listPrice), 0), mat = itemsSum(kind);
        if (base.summary || list > 0) rec.summary = { ...(base.summary || {}), totalMaterial: mat, totalList: list, effectiveDc: list > 0 ? 1 - mat / list : 0,
          dcRate: rec.items.length ? rec.items.reduce((s, x) => s + _cNum(x.dcRate), 0) / rec.items.length : 0 };
      }
    }
    await apiClient.saveContractItems(c.no, kind.k, rec);
    patch(kind.k, { itemsDirty: false, items: rec.items, vendor0: r.vendor.name.trim() });
  };
  const saveItems = async (kind) => {
    if (!checkItems(kind)) return;
    setBusy('i' + kind.k);
    try {
      const fresh = (await apiClient.getContractItems(c.no)).items;
      await saveRecord(kind, fresh);
      toast?.(`${kind.name} 세부 내역을 저장했습니다 (지출품의서 내역서에도 반영)`, 'success');
      onReload?.();
    } catch (e) { toast?.('세부 내역 저장 실패: ' + e.message, 'error'); }
    finally { setBusy(''); }
  };

  // ── 전체 저장 ──
  const contractPatch = () => {
    const p = {};
    COST_KINDS.forEach(({ k, field }) => { const v = _cNum(rows[k].total); if (v !== Math.round(c[field] || 0)) p[field] = v; });
    if (rows.install.vendor.name.trim() !== (c.subcontractor || '').trim()) p.subcontractor = rows.install.vendor.name.trim();
    return p;
  };
  const dirtyRecords = () => COST_KINDS.filter(({ k }) => rows[k].itemsDirty || (k !== 'install' && rows[k].vendor.name.trim() !== rows[k].vendor0));
  const saveAll = async (thenOpen) => {
    if (busy) return;
    const recs = dirtyRecords(), p = contractPatch();
    if (!recs.every(checkItems)) return;
    const over = COST_KINDS.filter(({ k }) => _cNum(rows[k].req) > 0 && paidOf(k) + _cNum(rows[k].req) > _cNum(rows[k].total));
    if (thenOpen && over.length && !window.confirm(`${over.map(x => x.name).join(', ')} 요청액이 잔액보다 많습니다. 그래도 지출품의서를 열까요?`)) return;
    setBusy('all');
    try {
      if (recs.length) {
        const fresh = (await apiClient.getContractItems(c.no)).items;
        for (const kind of recs) await saveRecord(kind, fresh);
      }
      if (Object.keys(p).length) await apiClient.updateContract(c.no, p);
      if (recs.length || Object.keys(p).length) toast?.('비용을 저장했습니다', 'success');
      else if (!thenOpen) toast?.('바뀐 내용이 없습니다', 'default');
      onReload?.();
      await onUpdated?.();
      if (thenOpen) {
        const total = p.subcontractAmount ?? c.subcontractAmount ?? 0;
        const amounts = Object.fromEntries(COST_KINDS.map(({ k }) => [k, _cNum(rows[k].req)]));
        onOpenExpense?.({ ...c, ...p, subcontractBalance: total - (c.subcontractPaid || 0) },
          Object.values(amounts).some(v => v > 0) ? { amounts, vendors: Object.fromEntries(COST_KINDS.map(({ k }) => [k, rows[k].vendor.name.trim()])) } : null);
        onClose?.();
      }
    } catch (e) { toast?.('저장 실패: ' + e.message, 'error'); }
    finally { setBusy(''); }
  };
  const close = () => {
    if ((dirtyRecords().length || Object.keys(contractPatch()).length) && !window.confirm('저장하지 않은 비용 수정이 있습니다. 닫을까요?')) return;
    onClose?.();
  };

  const sum = (f) => COST_KINDS.reduce((s, x) => s + f(x), 0);
  const totals = { total: sum(x => _cNum(rows[x.k].total)), paid: sum(x => paidOf(x.k)), req: sum(x => _cNum(rows[x.k].req)) };
  const profit = (c.totalAmount || 0) - totals.total;
  const cur = COST_KINDS.find(x => x.k === sel), curRow = cur && rows[cur.k];
  const vst = cur && vState(curRow.vendor);
  const found = vendors.filter(v => v && v.name && [v.name, v.manager, v.bizNo].some(t => String(t || '').replace(/\s/g, '').includes(q.replace(/\s/g, ''))));
  const line = (i, p) => setItems(cur.k, curRow.items.map((r, n) => n === i ? { ...r, ...p } : r));
  const linePrice = (r, v) => ({ unitPrice: v, ...(cur.k === 'product' && _cNum(r.listPrice) > 0 ? { dcRate: 1 - _cNum(v) / _cNum(r.listPrice) } : {}) });
  const diff = cur ? itemsSum(cur) - _cNum(curRow.total) : 0;
  const isProduct = sel === 'product';
  // 출고가·DC율 (지출품의서 제품 내역서와 같은 값)
  const listSum = isProduct ? Math.round(curRow.items.reduce((s, r) => s + _cNum(r.qty) * _cNum(r.listPrice), 0)) : 0;
  const listMat = isProduct ? curRow.items.reduce((s, r) => s + (_cNum(r.listPrice) > 0 ? _lineAmount(cur, r) : 0), 0) : 0;
  const setList_ = (r, i, v) => {
    const lp = _cNum(v), p = { listPrice: v };
    if (lp > 0 && r.dcRate) p.unitPrice = String(Math.round(lp * (1 - r.dcRate)));
    else if (lp > 0 && _cNum(r.unitPrice) > 0) p.dcRate = 1 - _cNum(r.unitPrice) / lp;
    line(i, p);
  };
  const setDc = (r, i, dc) => line(i, { dcRate: dc, ...(_cNum(r.listPrice) > 0 ? { unitPrice: String(Math.round(_cNum(r.listPrice) * (1 - dc))) } : {}) });

  return (
    <div className="card cost-panel no-print" ref={boxRef}>
      <div className="cost-top">
        <h3>비용 수정 · 지출품의서 {round}차</h3>
        <span className="cost-hint">지급 누계는 저장된 지출품의서에서 자동으로 가져옵니다</span>
        <button type="button" className="btn-ghost" onClick={close} disabled={!!busy}>닫기</button>
      </div>

      {company && cur && <CompanyDialog data={{ subcontractors: vendors }} kind="sub" kinds={['sub']} name={curRow.vendor.name} current={{ sub: curRow.vendor.name }} onClose={() => setCompany(false)} onUpdated={onUpdated}
        onSaved={v => { setSavedV(l => [...l.filter(x => x.name !== v.name), v]); if (_sameName(v.name, curRow.vendor.name)) patch(cur.k, { vendor: _vendorOf(v) }); }}
        onPick={(_, v) => patch(cur.k, { vendor: _vendorOf(v) })}/>}
      <datalist id="cost-vendors">{vendors.map((v, i) => v && v.name ? <option key={i} value={v.name}/> : null)}</datalist>
      <div className="cost-grid" role="table" aria-label="비용 항목">
        <div className="cost-row head" role="row">
          {['항목','업체','총액','지급 누계',`이번 요청액 (${round}차)`,'요청 후 잔액','세부 내역'].map(t => <span key={t} role="columnheader">{t}</span>)}
        </div>
        {COST_KINDS.map(kind => {
          const k = kind.k, r = rows[k], st = vState(r.vendor), paid = paidOf(k);
          const bal = _cNum(r.total) - paid - _cNum(r.req), n = r.items.filter(x => !_lineBlank(x)).length;
          return (
            <div key={k} className="cost-row" role="row">
              <b role="rowheader">{kind.name}</b>
              <span role="cell" className="cost-pair">
                <input list="cost-vendors" value={r.vendor.name} placeholder={k === 'install' ? '직시공이면 비움' : '업체명'} aria-label={kind.name + ' 업체'}
                  onChange={e => setVendorName(k, e.target.value)} onBlur={() => settleVendorName(k)}/>
                <button type="button" className={'cost-v ' + st} disabled={!!busy} onClick={() => saveVendor(k)}>{busy === 'v' + k ? '저장 중' : V_LABEL[st]}</button>
              </span>
              <span role="cell" data-t="총액"><input className="n" inputMode="numeric" value={_cFmt(r.total)} aria-label={kind.name + ' 총액'} onChange={e => patch(k, { total: String(_cNum(e.target.value)) })}/></span>
              <span role="cell" data-t="지급 누계" className="n">{fmtKRW(paid)}</span>
              <span role="cell" data-t={`이번 요청액 (${round}차)`} className="cost-pair req">
                <input className="n" inputMode="numeric" value={_cFmt(r.req)} placeholder="0" aria-label={kind.name + ' 이번 요청액'} style={bal < 0 ? {borderColor:'var(--danger)'} : undefined} onChange={e => patch(k, { req: e.target.value ? String(_cNum(e.target.value)) : '' })}/>
                <button type="button" onClick={() => patch(k, { req: String(Math.max(0, _cNum(r.total) - paid)) })}>잔액 전부</button>
              </span>
              <span role="cell" data-t="요청 후 잔액" className="n"><b style={{color: bal !== 0 ? 'var(--danger)' : 'var(--ink-3)'}}>{fmtKRW(bal)}</b></span>
              <span role="cell"><button type="button" className={'cost-open' + (sel === k ? ' on' : '')} aria-expanded={sel === k} onClick={() => onSel(sel === k ? null : k)}>{n ? `내역 ${n}건` : '내역 입력'}</button></span>
            </div>
          );
        })}
        <div className="cost-row foot" role="row">
          <b role="rowheader">합계</b><span/>
          <b className="n" data-t="총액">{fmtKRW(totals.total)}</b><b className="n" data-t="지급 누계">{fmtKRW(totals.paid)}</b>
          <b className="n" data-t="이번 요청액" style={{color:'var(--bronze-800)'}}>{fmtKRW(totals.req)}</b><b className="n" data-t="요청 후 잔액">{fmtKRW(totals.total - totals.paid - totals.req)}</b><span/>
        </div>
      </div>

      {cur && (
        <section className="cost-detail" aria-label={cur.name + ' 세부 내역'}>
          <div className="cost-top"><h3>{cur.name} 업체 · 세부 내역</h3></div>
          <div className="cost-vendor">
            <div className="cost-top">
              <span className="cost-hint" style={{marginLeft:0}}><b>업체 정보</b> · {{ empty:'업체를 불러오거나 새로 적어 주세요', new:'등록되지 않은 업체입니다. 저장하면 다음부터 불러올 수 있습니다', changed:'등록된 정보와 다릅니다', ok:'업체 목록에 있는 정보입니다' }[vst]}</span>
              <button type="button" className="btn-ghost" aria-expanded={list} onClick={() => { setList(!list); setQ(''); }}>업체 불러오기</button>
              {usesSupabase() && <button type="button" className="btn-ghost" onClick={() => setCompany(true)}>사업자등록증</button>}
              {vst !== 'empty' && <button type="button" className={vst === 'ok' ? 'btn-ghost' : 'btn-primary'} disabled={!!busy || vst === 'ok'} onClick={() => saveVendor(cur.k)}>{{ new:'신규 업체로 저장', changed:'바뀐 정보 저장', ok:'등록된 업체' }[vst]}</button>}
            </div>
            {list && (
              <div className="cost-list">
                <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="업체명 · 담당자 · 사업자번호로 찾기" aria-label="등록 업체 찾기"/>
                <div>
                  {found.map((v, i) => <button type="button" key={i} onClick={() => { patch(cur.k, { vendor: _vendorOf(v) }); setList(false); }}><b>{v.name}</b> <span>{[v.manager || v.ceo, v.tel].filter(Boolean).join(' ')}</span></button>)}
                  {q.trim() && !reg(q) && <button type="button" className="new" onClick={() => { patch(cur.k, { vendor: _vendorOf(null, q.trim()) }); setList(false); }}>신규 업체 추가: {q.trim()}</button>}
                  {!found.length && !q.trim() && <span className="cost-hint">등록된 업체가 없습니다</span>}
                </div>
              </div>
            )}
            <div className="cost-fields">
              {VENDOR_FIELDS.map(([f, label]) => <label key={f}>{label}<input value={curRow.vendor[f]} onChange={e => patch(cur.k, r => ({ vendor: { ...r.vendor, [f]: e.target.value } }))}/></label>)}
            </div>
          </div>

          <div className="cost-lines">
            <div className={'cost-line head' + (isProduct ? ' product' : '')}><span>품명</span><span>{cur.spec[1]}</span><span>수량</span>{isProduct && <><span>출고가</span><span>DC%</span></>}{cur.unitPrice && <span>단가</span>}<span>금액</span><span/></div>
            {curRow.items.map((r, i) => (
              <div className={'cost-line' + (isProduct ? ' product' : cur.unitPrice ? '' : ' simple')} key={i}>
                <input value={r.name || ''} placeholder="품명" aria-label={`${i + 1}번째 줄 품명`} onChange={e => line(i, { name: e.target.value })}/>
                <input value={r[cur.spec[0]] || ''} placeholder={cur.spec[1]} aria-label={`${i + 1}번째 줄 ${cur.spec[1]}`} onChange={e => line(i, { [cur.spec[0]]: e.target.value })}/>
                <input className="n" inputMode="decimal" value={r.qty ?? ''} placeholder="수량" aria-label={`${i + 1}번째 줄 수량`} onChange={e => line(i, { qty: e.target.value.replace(/[^0-9.-]/g, '') })}/>
                {isProduct && <input className="n" inputMode="numeric" value={_cFmt(r.listPrice)} placeholder="출고가" aria-label={`${i + 1}번째 줄 출고가`} onChange={e => setList_(r, i, e.target.value ? String(_cNum(e.target.value)) : '')}/>}
                {isProduct && <DcInput rate={r.dcRate} label={`${i + 1}번째 줄 DC율`} onRate={dc => setDc(r, i, dc)}/>}
                {cur.unitPrice && <input className="n" inputMode="numeric" value={_cFmt(r.unitPrice)} placeholder="단가" aria-label={`${i + 1}번째 줄 단가`} onChange={e => line(i, linePrice(r, e.target.value ? String(_cNum(e.target.value)) : ''))}/>}
                {cur.unitPrice ? <b className="n">{fmtKRW(Math.round(_lineAmount(cur, r)))}</b>
                  : <input className="n" inputMode="numeric" value={_cFmt(r.amount)} placeholder="금액" aria-label={`${i + 1}번째 줄 금액`} onChange={e => line(i, { amount: e.target.value ? String(_cNum(e.target.value)) : '' })}/>}
                <button type="button" className="del" aria-label={`${i + 1}번째 줄 삭제`} onClick={() => { if (!r.receipt || window.confirm('증빙이 첨부된 줄입니다. 지울까요?')) setItems(cur.k, curRow.items.filter((_, n) => n !== i)); }}>삭제</button>
              </div>
            ))}
            {!curRow.items.length && <div className="cost-hint" style={{padding:'10px 2px',marginLeft:0}}>아직 내역이 없습니다. [줄 추가]를 눌러 적어 주세요.</div>}
          </div>
          <div className="cost-foot">
            <button type="button" className="btn-ghost" onClick={() => setItems(cur.k, [...curRow.items, { product:{ name:'', model:'', unit:'대', qty:'', unitPrice:'', listPrice:'', dcRate:0 }, install:{ name:'', spec:'', qty:'', unit:'식', unitPrice:'', note:'' } }[cur.k] || { name:'', unit:'', qty:'', amount:'', note:'', receipt:null }])}>줄 추가</button>
            {isProduct && listSum > 0 && <span>출고가 합계 <b>{fmtKRW(listSum)}원</b> · 실효 DC율 <b style={{color:'var(--bronze-800)'}}>{((1 - listMat / listSum) * 100).toFixed(1)}%</b></span>}
            <span role="status">내역 합계 <b>{fmtKRW(itemsSum(cur))}원</b> <b style={{color: diff ? 'var(--danger)' : 'var(--pos)'}}>{diff ? `총액과 ${fmtKRW(Math.abs(diff))}원 차이` : '총액과 같음'}</b></span>
            <button type="button" className="btn-ghost" disabled={!diff} onClick={() => patch(cur.k, { total: String(itemsSum(cur)) })}>합계를 총액에 넣기</button>
            <button type="button" className="btn-primary" disabled={!!busy || !curRow.itemsDirty} onClick={() => saveItems(cur)}>{busy === 'i' + cur.k ? '저장 중…' : '세부 내역 저장'}</button>
          </div>
        </section>
      )}

      <div className="cost-foot">
        <span role="status">영업 이윤 <b style={{fontSize:16}}>{fmtKRW(profit)}원</b> · 마진율 <b>{fmtPct(c.totalAmount > 0 ? profit / c.totalAmount : 0)}</b></span>
        <button type="button" className="btn-ghost" disabled={!!busy} onClick={() => saveAll(false)} title="이번 요청액은 지출품의서를 저장해야 기록됩니다">{busy === 'all' ? '저장 중…' : '금액만 저장'}</button>
        <button type="button" className="btn-primary" disabled={!!busy} onClick={() => saveAll(true)}>저장하고 지출품의서 열기</button>
      </div>
    </div>
  );
};

/* ─── 비고 · 메모 + 캡처 사진 ─── */
// 글자가 읽히는 크기로 줄여 저장 (긴 쪽 1800px). 작은 캡처는 원본이 더 작으면 원본 그대로
const shrinkImage = async (file, max = 1800) => {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('열 수 없는 사진 형식입니다')); i.src = url; });
    const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * s)); cv.height = Math.max(1, Math.round(img.naturalHeight * s));
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
    const jpg = await new Promise(ok => cv.toBlob(ok, 'image/jpeg', 0.85));
    if (!jpg) throw new Error('사진을 줄이지 못했습니다');
    return s === 1 && file.size <= jpg.size && ['image/png','image/jpeg','image/webp'].includes(file.type) ? file : jpg;
  } finally { URL.revokeObjectURL(url); }
};

const NoteCard = ({ contract: c, onUpdated }) => {
  const toast = useToast();
  const withPhotos = usesSupabase();
  const editable = typeof canEdit !== 'function' || canEdit();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [photos, setPhotos] = useState([]);      // 저장된 사진 { path, at, by, url }
  const [added, setAdded] = useState([]);        // 저장 전 { id, file, url }
  const [removed, setRemoved] = useState([]);    // 저장하면 지울 path
  const [big, setBig] = useState(null);
  const [photoError, setPhotoError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const show = async (list) => {
    const urls = list.length ? await notePhotoUrls(list.map(p => p.path)) : {};
    if (alive.current) { setPhotos(list.map(p => ({ ...p, url: urls[p.path] }))); setPhotoError(''); }
  };
  const load = async () => {
    try { await show((await apiClient.notePhotos(c.no)).photos); }
    catch (e) { if (alive.current) setPhotoError('사진을 불러오지 못했습니다: ' + e.message); }
  };
  useEffect(() => { if (withPhotos) load(); }, [c.no]);
  useEffect(() => {
    if (!big) return;
    const key = (e) => { if (e.key === 'Escape') setBig(null); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [big]);

  const start = () => { setDraft(c.note || ''); setEditing(true); };
  const reset = () => { added.forEach(a => URL.revokeObjectURL(a.url)); setAdded([]); setRemoved([]); setEditing(false); };
  const addFiles = (files) => {
    const imgs = Array.from(files || []).filter(f => f && f.type.startsWith('image/'));
    if (!imgs.length) return false;
    setAdded(a => [...a, ...imgs.map(file => ({ id: Math.random().toString(36).slice(2), file, url: URL.createObjectURL(file) }))]);
    return true;
  };
  const save = async () => {
    setSaving(true);
    let failed = [];
    try {
      if (draft !== (c.note || '')) await apiClient.updateContract(c.no, { note: draft });
      let last = null;
      for (const path of removed) last = await deleteNotePhoto(c.no, path);
      setRemoved([]);
      for (const a of added) {
        try { last = await uploadNotePhoto(c.no, await shrinkImage(a.file)); URL.revokeObjectURL(a.url); }
        catch (e) { failed.push({ ...a, error: e.message }); }
      }
      if (last) await show(last.photos).catch(e => setPhotoError('사진을 불러오지 못했습니다: ' + e.message));
      setAdded(failed);
      if (failed.length) toast?.(`사진 ${failed.length}장을 올리지 못했습니다 (${failed[0].error}). [저장]을 다시 눌러 주세요.`, 'error');
      else { toast?.('비고 저장 완료', 'success'); setEditing(false); }
      onUpdated?.();
    } catch (e) { toast?.('저장 실패: ' + (e.message || '알 수 없는 오류'), 'error'); }
    finally { setSaving(false); }
  };
  const shown = photos.filter(p => !removed.includes(p.path));
  const thumb = (key, url, date, onDel) => (
    <div className="note-photo" key={key}>
      <button type="button" className="pic" aria-label="사진 크게 보기" onClick={() => url && setBig(url)}>{url ? <img src={url} alt={'메모 사진 ' + date} loading="lazy"/> : '불러오지 못함'}</button>
      <div><span>{date}</span>{editing && <button type="button" onClick={onDel} disabled={saving}>삭제</button>}</div>
    </div>
  );
  return (
    <div className="card" onPaste={e => { if (editing && withPhotos && !saving && addFiles(e.clipboardData && e.clipboardData.files)) e.preventDefault(); }}
      onDragOver={e => { if (editing && withPhotos) e.preventDefault(); }} onDrop={e => { if (editing && withPhotos) { e.preventDefault(); if (!saving) addFiles(e.dataTransfer.files); } }}>
      <CardHead title="비고 · 메모"
        sub={withPhotos ? '메모와 캡처 사진을 함께 저장합니다' : '자유롭게 입력해서 저장하는 메모입니다 (자동으로 채워지지 않습니다)'}
        right={!editing && editable && <div className="hstack no-print"><button className="btn-ghost" onClick={start}><Icon name="edit" size={13} stroke={2}/>{c.note || photos.length ? '수정' : withPhotos ? '메모 · 사진 추가' : '메모 추가'}</button></div>}/>
      {editing ? (
        <textarea value={draft} onChange={e => setDraft(e.target.value)} autoFocus rows={5} disabled={saving}
          placeholder={withPhotos ? '메모를 적거나, 캡처한 화면을 Ctrl+V로 붙여 넣으세요' : '메모를 입력하세요 (예: 담당자 연락처, 현장 특이사항 등)'} aria-label="메모"
          style={{width:'100%',boxSizing:'border-box',padding:'10px 14px',fontSize:13,color:'var(--ink-2)',lineHeight:1.6,border:'1.5px solid var(--green-600)',borderRadius:9,background:'#fff',resize:'vertical',fontFamily:'inherit'}}/>
      ) : c.note ? (
        <div style={{fontSize:13,color:'var(--ink-2)',lineHeight:1.6,padding:'10px 14px',background:'var(--surface-2)',borderRadius:9,border:'1px solid var(--line)',whiteSpace:'pre-wrap'}}>{c.note}</div>
      ) : !photos.length && <div style={{fontSize:12.5,color:'var(--ink-3)',padding:'10px 14px'}}>등록된 메모가 없습니다.</div>}
      {photoError && <div role="alert" style={{fontSize:12,color:'var(--danger)',marginTop:8}}>{photoError} <button type="button" className="btn-ghost" onClick={load}>다시 불러오기</button></div>}
      {(shown.length > 0 || editing && withPhotos) && (
        <div className="note-photos no-print">
          {shown.map(p => thumb(p.path, p.url, p.at, () => setRemoved(r => [...r, p.path])))}
          {added.map(a => thumb(a.id, a.url, '저장 전', () => { URL.revokeObjectURL(a.url); setAdded(l => l.filter(x => x.id !== a.id)); }))}
          {editing && <label className="note-add">사진 추가<span>여러 장 선택 가능</span><input type="file" accept="image/*" multiple disabled={saving} onChange={e => { addFiles(e.target.files); e.target.value = ''; }}/></label>}
        </div>
      )}
      {editing && (
        <div className="hstack" style={{marginTop:10}}>
          <button className="btn-primary" onClick={save} disabled={saving}><Icon name="check" size={14} stroke={2.4}/>{saving ? '저장 중…' : '저장'}</button>
          <button className="btn-ghost" onClick={() => { if (!(added.length || removed.length || draft !== (c.note || '')) || window.confirm('저장하지 않은 메모·사진이 있습니다. 취소할까요?')) reset(); }} disabled={saving}>취소</button>
        </div>
      )}
      {big && <div className="note-big no-print" role="dialog" aria-label="사진 크게 보기" onClick={() => setBig(null)}><img src={big} alt="크게 본 메모 사진"/><button type="button" className="btn-ghost" autoFocus>닫기</button></div>}
    </div>
  );
};

Object.assign(window, { COST_KINDS, COST_DONE_NOTE, loadCostPay, CostPanel, NoteCard, shrinkImage });
