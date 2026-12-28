/* ═══════════════════════════════════════════════════════════════
   화면 2 · 계약 리스트 (검색·필터·정렬·페이지네이션)
═══════════════════════════════════════════════════════════════ */

/* 진행 상태 다중 선택 (v3.53) — 체크박스로 여러 개 선택. 아무것도 안 고르면 '전체'.
   '취소'는 합계에서 빠지는 별도 목록이라 다른 상태와 같이 고를 수 없음(고르면 나머지는 해제). */
const STATUS_OPTIONS = ['진행중', '완료', '미진행'];
const StatusMultiSelect = ({ value, onChange, cancelledCount }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('touchstart', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('touchstart', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const toggle = (name) => {
    if (name === '취소') { onChange(value.includes('취소') ? [] : ['취소']); return; }
    const base = value.filter(v => v !== '취소');
    onChange(base.includes(name) ? base.filter(v => v !== name) : [...base, name]);
  };
  const label = value.length === 0 ? '진행 상태 · 전체' : '진행 상태 · ' + value.join(', ');
  const row = { display:'flex', alignItems:'center', gap:8, padding:'8px 10px', borderRadius:6, cursor:'pointer', fontSize:13, userSelect:'none' };
  const box = { width:16, height:16, margin:0, accentColor:'var(--green-600, #3F7A5C)', cursor:'pointer' };
  const item = (name, checked, text) => (
    <label key={name} style={row}>
      <input type="checkbox" style={box} checked={checked} onChange={() => (name === 'all' ? onChange([]) : toggle(name))}/>
      <span>{text || name}</span>
    </label>
  );
  return (
    <div ref={ref} style={{position:'relative', display:'inline-block'}}>
      <button type="button" className="filter-select" onClick={() => setOpen(o => !o)}
              aria-haspopup="true" aria-expanded={open}
              style={{textAlign:'left', cursor:'pointer', minWidth:150}}>
        {label} <span style={{opacity:.6, fontSize:10}}>▾</span>
      </button>
      {open && (
        <div role="group" aria-label="진행 상태 선택"
             style={{position:'absolute', top:'calc(100% + 4px)', left:0, zIndex:50, minWidth:170, padding:6,
                     background:'#fff', border:'1px solid var(--line-2, #ddd)', borderRadius:10, boxShadow:'0 8px 24px rgba(0,0,0,.14)'}}>
          {item('all', value.length === 0, '전체')}
          {STATUS_OPTIONS.map(n => item(n, value.includes(n)))}
          <div style={{height:1, background:'var(--line-2, #e5e5e5)', margin:'4px 6px'}}/>
          {item('취소', value.includes('취소'), '취소' + (cancelledCount ? ` (${cancelledCount})` : ''))}
        </div>
      )}
    </div>
  );
};

/* 지역 칸 (v3.58) — 누르면 바로 적고 Enter 로 저장 */
const RegionCell = ({ contract: c, value, onSaved }) => {
  const toast = useToast();
  const [draft, setDraft] = useState(null);   // null = 보기
  const [busy, setBusy] = useState(false);
  const code = contractCode(c);
  if (!canEdit()) return <span>{value || '—'}</span>;
  const save = async () => {
    const v = draft.trim();
    if (v === value) { setDraft(null); return; }
    setBusy(true);
    try { await apiClient.updateContract(c.no, { region: v }); onSaved(c.no, v); setDraft(null); }
    catch (e) { toast?.('지역 저장 실패: ' + (e.message || e), 'error'); }
    finally { setBusy(false); }
  };
  return draft === null
    ? <button type="button" className={'region-btn' + (value ? '' : ' empty')} aria-label={code + ' 지역 수정'} title={value} onClick={() => setDraft(value)}>{value || '지역 넣기'}</button>
    : <div className="region-edit">
        <input autoFocus list="region-list" maxLength={30} value={draft} disabled={busy} aria-label={code + ' 지역'} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) save(); if (e.key === 'Escape') setDraft(null); }}/>
        <button type="button" disabled={busy} onClick={save}>저장</button>
      </div>;
};

const ScreenContracts = ({ data, onSelectContract, initialSearch = '', onOpenNew, onUpdated, managerOptions, viewManager, onManagerChange }) => {
  const [search, setSearch] = useState(initialSearch);
  const [category, setCategory] = useState('all');
  const [statuses, setStatuses] = useState([]); // 선택한 진행 상태 (비어 있으면 전체)
  const [manager, setManager] = useState('all');
  const managers = useMemo(() => [...new Set(data.contracts.map(c => c.manager).filter(Boolean))].sort(), [data]);
  const withRegion = usesSupabase();
  const [region, setRegion] = useState('');            // '' 전체 · '-' 지역 없음
  const [regionEdits, setRegionEdits] = useState({});  // 방금 저장한 지역 (전체 새로고침은 뒤에서 옴)
  const regionOf = (c) => regionEdits[c.no] ?? c.region ?? '';
  const saveRegion = (no, v) => { setRegionEdits(m => ({ ...m, [no]: v })); onUpdated?.(); };
  const [year, setYear] = useState('all');
  const [month, setMonth] = useState('all');
  const [sortKey, setSortKey] = useState('no');
  const [sortDir, setSortDir] = useState('desc');
  // 취소된 계약(v3.50): 평소 목록·합계에서 빠지고 진행 상태 '취소' 를 고를 때만 보임
  const cancelledList = data.cancelledContracts || [];
  const showCancelled = statuses.length === 1 && statuses[0] === '취소';
  const baseList = showCancelled ? cancelledList : data.contracts;

  // Reset search when initialSearch changes
  useEffect(() => { setSearch(initialSearch); }, [initialSearch]);

  const years = useMemo(() => {
    const ys = new Set();
    baseList.forEach(c => { if (c.contractDate) ys.add(c.contractDate.substring(0,4)); });
    return [...ys].sort();
  }, [data, showCancelled]);

  // 선택된 연도에 실제 데이터가 있는 월만 선택지에 표시
  const monthsInYear = useMemo(() => {
    const ms = new Set();
    baseList.forEach(c => {
      if (!c.contractDate) return;
      if (year !== 'all' && !c.contractDate.startsWith(year)) return;
      ms.add(c.contractDate.substring(5,7));
    });
    return [...ms].sort();
  }, [data, year, showCancelled]);

  // 연도 변경 시 유효하지 않은 월이면 초기화
  useEffect(() => {
    if (month !== 'all' && !monthsInYear.includes(month)) setMonth('all');
  }, [year, monthsInYear, month]);

  const regionStats = useMemo(() => {
    const m = {};
    baseList.forEach(c => { const r = regionOf(c); m[r] = (m[r] || 0) + 1; });
    return { names: Object.keys(m).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ko')), count: m };
  }, [data, showCancelled, regionEdits]);

  // Filter
  const matchesSearch = (c, q) => {
    const hay = `${c.sheetNo ?? c.no} ${c.projectName} ${c.client} ${c.category} ${c.subcontractor||''} ${c.manager||''} ${c.managerCode||''} ${regionOf(c)}`.toLowerCase();
    return hay.includes(q);
  };
  const filtered = useMemo(() => {
    return baseList.filter(c => {
      if (category !== 'all' && c.category !== category) return false;
      if (statuses.length && !showCancelled && !statuses.includes(c.status)) return false;
      if (manager !== 'all' && c.manager !== manager) return false;
      if (region && (region === '-' ? regionOf(c) : regionOf(c) !== region)) return false;
      if (year !== 'all' && (!c.contractDate || !c.contractDate.startsWith(year))) return false;
      if (month !== 'all' && (!c.contractDate || c.contractDate.substring(5,7) !== month)) return false;
      if (search && !matchesSearch(c, search.toLowerCase())) return false;
      return true;
    });
  }, [data, search, category, statuses, year, month, monthsInYear, manager, region, regionEdits]);

  // 검색어에 걸리는 취소 계약이 숨어 있으면 안내 (예: 취소한 계약을 이름으로 찾을 때)
  const hiddenCancelHits = useMemo(() => {
    if (showCancelled || !search) return 0;
    const q = search.toLowerCase();
    return cancelledList.filter(c => matchesSearch(c, q)).length;
  }, [data, search, showCancelled]);

  // Sort
  const sorted = useMemo(() => {
    const arr = [...filtered];
    arr.sort((a, b) => {
      let av = a[sortKey], bv = b[sortKey];
      if (sortKey === 'contractDate') { av = av || ''; bv = bv || ''; }
      if (typeof av === 'string') return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
      return sortDir === 'asc' ? (av - bv) : (bv - av);
    });
    return arr;
  }, [filtered, sortKey, sortDir]);

  const { page, setPage, totalPages, paged, start, end } = usePagination(sorted, 15);

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('desc'); }
  };

  const catCounts = useMemo(() => {
    const c = { 전체: data.contracts.length };
    data.categoryStats.forEach(s => c[s.name] = s.count);
    return c;
  }, [data]);

  // ─── 엑셀 내보내기 (서식 있는 .xlsx, v3.37) ───
  const toast = typeof useToast === 'function' ? useToast() : null;
  const [xlBusy, setXlBusy] = useState(false);
  const XL_SORT = { no:'계약번호', contractDate:'계약월', totalAmount:'계약금', balance:'잔금', profit:'이익금', progress:'진행률' };
  const mgrName = manager !== 'all' ? manager : (!viewManager || viewManager === 'all' ? '전체' : viewManager);
  const exportXlsx = async () => {
    if (xlBusy) return;
    const cond = [
      `담당 ${mgrName}`,
      category !== 'all' && `구분 ${category}`,
      `진행 상태 ${statuses.length ? statuses.join('·') : '전체'}`,
      year === 'all' ? '연도 전체' : `${year}년${month !== 'all' ? ' ' + parseInt(month) + '월' : ''}`,
      year === 'all' && month !== 'all' && `${parseInt(month)}월`,
      region && `지역 ${region === '-' ? '없음' : region}`,
      search && `검색 "${search}"`,
      `정렬 ${XL_SORT[sortKey] || sortKey} ${sortDir === 'asc' ? '↑' : '↓'}`,
    ].filter(Boolean).join(' · ');
    setXlBusy(true);
    try { await exportContractsXlsx({ rows: withRegion ? sorted.map(c => ({ ...c, region: regionOf(c) })) : sorted, withRegion, conditions: cond, manager: mgrName }); }
    catch (e) { toast?.('엑셀 만들기 실패: ' + (e.message || e), 'error'); }
    finally { setXlBusy(false); }
  };

  // 필터 요약 KPI
  const filtered총 = filtered.reduce((s,c) => s+c.totalAmount, 0);
  const filtered잔 = filtered.reduce((s,c) => s+c.balance, 0);
  const filtered이 = filtered.reduce((s,c) => s+c.profit, 0);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>계약 관리</h1>
          {showCancelled ? (
            <div className="page-sub">
              취소된 계약 <b>{filtered.length}건</b> · 취소 계약금 <b>{fmtKRW억(filtered총)}원</b> <span style={{color:'var(--ink-3)'}}>(합계·대시보드·미수금에서는 빠져 있습니다)</span>
            </div>
          ) : (
            <div className="page-sub">
              <b>{filtered.length}건</b> 계약 · 총 계약금 <b>{fmtKRW억(filtered총)}원</b> · 미수 잔금 <b style={{color:'var(--danger)'}}>{fmtKRW억(filtered잔)}원</b> · 이윤 <b style={{color:'var(--pos)'}}>{fmtKRW억(filtered이)}원</b>
            </div>
          )}
        </div>
        <div className="hstack">
          <ManagerPicker managers={managerOptions} value={viewManager} onChange={onManagerChange}/>
          <button className="btn-ghost" disabled={xlBusy} title="지금 목록(필터·정렬 적용)을 서식 있는 엑셀 파일(.xlsx)로 저장" onClick={exportXlsx}>
            <Icon name="download" size={14}/>{xlBusy ? '만드는 중…' : '엑셀 내보내기'}</button>
        </div>
      </div>

      {/* 카테고리 칩 */}
      <div className="controls-bar" style={{marginBottom:16}}>
        <button className={`chip ${category === 'all' ? 'on' : ''}`} onClick={()=>setCategory('all')}>전체 <span className="n">{catCounts.전체}</span></button>
        {['민수','조달공사','정부지원사업','조달납품'].map(cat => (
          <button key={cat} className={`chip ${category === cat ? 'on' : ''}`} onClick={()=>setCategory(cat)}>
            {cat} <span className="n">{catCounts[cat] || 0}</span>
          </button>
        ))}
      </div>

      <div className="card tight">
        {/* 정렬·필터 툴바 */}
        <div className="controls-bar">
          <div className="search" style={{width:280,margin:0}}>
            <span className="sicon"><Icon name="search" size={14} stroke={2}/></span>
            <input placeholder="프로젝트·거래처·도급업체 검색"
                   value={search}
                   onChange={e => setSearch(e.target.value)}
                   style={{height:32,fontSize:12.5,paddingLeft:32}}/>
          </div>

          <StatusMultiSelect value={statuses} onChange={setStatuses} cancelledCount={cancelledList.length}/>

          {withRegion && <select className="filter-select" aria-label="지역" value={region} onChange={e => setRegion(e.target.value)}>
            <option value="">지역 · 전체</option>
            {regionStats.names.map(r => <option key={r} value={r}>{r} {regionStats.count[r]}건</option>)}
            {region && region !== '-' && !regionStats.count[region] && <option value={region}>{region} 0건</option>}
            <option value="-">지역 없음 {regionStats.count[''] || 0}건</option>
          </select>}

          <select className="filter-select" value={year} onChange={e => setYear(e.target.value)}>
            <option value="all">연도 · 전체</option>
            {years.map(y => <option key={y} value={y}>{y}년</option>)}
          </select>

          <select className="filter-select" value={month} onChange={e => setMonth(e.target.value)}>
            <option value="all">월 · 전체</option>
            {monthsInYear.map(m => <option key={m} value={m}>{parseInt(m)}월</option>)}
          </select>

          {(category !== 'all' || statuses.length > 0 || year !== 'all' || month !== 'all' || region || search) && (
            <button
              className="chip"
              onClick={() => { setCategory('all'); setStatuses([]); setYear('all'); setMonth('all'); setRegion(''); setSearch(''); }}
              style={{borderColor:'var(--bronze-500)',color:'var(--bronze-800)',fontWeight:600}}
            >
              필터 초기화 ×
            </button>
          )}

          <div className="spacer"/>

          <div style={{fontSize:12,color:'var(--ink-3)'}}>
            정렬: <b style={{color:'var(--ink-2)'}}>{
              {no:'계약번호', contractDate:'계약일', totalAmount:'계약금액', balance:'미수잔금', profit:'이익금', marginRate:'마진율', progress:'진행률'}[sortKey]
            } {sortDir === 'asc' ? '↑' : '↓'}</b>
          </div>
        </div>

        {hiddenCancelHits > 0 && (
          <div className="cancel-hint no-print">
            <StatusPill status="취소"/>
            <span>검색어에 맞는 <b>취소된 계약 {hiddenCancelHits}건</b>은 목록에서 숨겨져 있습니다.</span>
            <button type="button" onClick={() => setStatuses(['취소'])}>취소 계약 보기</button>
          </div>
        )}
        <datalist id="region-list">{regionStats.names.map(r => <option key={r} value={r}/>)}</datalist>
        <div className="tbl-wrap">
          <table className="tbl contracts-tbl">
            <thead>
              <tr>
                <th className="sortable" onClick={() => toggleSort('no')} style={{width:104}}>
                  계약번호 <span className="sarr">{sortKey==='no' ? (sortDir==='asc'?'▲':'▼') : '⇅'}</span>
                </th>
                <th className="sortable" onClick={() => toggleSort('contractDate')} style={{width:88}}>
                  계약월 <span className="sarr">{sortKey==='contractDate' ? (sortDir==='asc'?'▲':'▼') : '⇅'}</span>
                </th>
                <th style={{width:92}}>구분</th>
                <th style={{width:140}}>거래처</th>
                <th style={{width:76}}>담당자</th>
                <th>프로젝트명</th>
                <th className="right sortable" onClick={() => toggleSort('totalAmount')} style={{width:120}}>
                  계약금 <span className="sarr">{sortKey==='totalAmount' ? (sortDir==='asc'?'▲':'▼') : '⇅'}</span>
                </th>
                <th className="right sortable" onClick={() => toggleSort('balance')} style={{width:110}}>
                  잔금 <span className="sarr">{sortKey==='balance' ? (sortDir==='asc'?'▲':'▼') : '⇅'}</span>
                </th>
                <th className="right sortable" onClick={() => toggleSort('profit')} style={{width:120}}>
                  이익금 <span className="sarr">{sortKey==='profit' ? (sortDir==='asc'?'▲':'▼') : '⇅'}</span>
                </th>
                <th className="center sortable" onClick={() => toggleSort('progress')} style={{width:100}}>
                  진행률 <span className="sarr">{sortKey==='progress' ? (sortDir==='asc'?'▲':'▼') : '⇅'}</span>
                </th>
                <th className="center" style={{width:78}}>상태</th>
                {withRegion && <th style={{width:112}}>지역</th>}
              </tr>
            </thead>
            <tbody>
              {paged.length === 0 && (
                <tr><td colSpan={withRegion ? 12 : 11} className="empty">
                  <Icon name="search" size={32} stroke={1.4}/>
                  <div>{showCancelled ? '취소된 계약이 없습니다.' : '검색 조건에 맞는 계약이 없습니다.'}</div>
                </td></tr>
              )}
              {paged.map(c => (
                <tr key={c.id ?? c.no} className={'clickable' + (showCancelled ? ' row-cancelled' : '')} onClick={() => onSelectContract(c.id ?? c.no)}
                    title={showCancelled && c.cancelInfo ? `취소 ${c.cancelInfo.date || ''}${c.cancelInfo.reason ? ' · ' + c.cancelInfo.reason : ''}` : undefined}>
                  <td className="tnum" style={{fontWeight:600,color:'var(--ink-2)',whiteSpace:'nowrap'}} title={`시트 NO ${c.sheetNo ?? c.no}`}>{contractCode(c)}</td>
                  <td className="num tnum">{fmtMonthShort(c.contractDate)}</td>
                  <td><CatTag cat={c.category}/></td>
                  <td style={{fontSize:12.5,color:'var(--ink-2)',fontWeight:500,maxWidth:160,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{c.client}</td>
                  <td style={{fontSize:12.5,color:'var(--ink-2)',whiteSpace:'nowrap'}}>{c.manager || '—'}</td>
                  <td className="proj-cell">
                    <div className="p-name" title={c.projectName || ''}>{c.projectName || <span className="muted">(제목 없음)</span>}</div>
                    {c.subcontractor && <div className="p-client" title={`도급 · ${c.subcontractor}`}>도급 · {c.subcontractor}</div>}
                  </td>
                  <td className="right"><Amt v={c.totalAmount}/></td>
                  <td className="right">
                    {c.balance > 0
                      ? <Amt v={c.balance} className="neg"/>
                      : <span className="amt mute">완결</span>}
                  </td>
                  <td className="right" title={c.totalAmount > 0 ? `마진율 ${((c.profit || 0) / c.totalAmount * 100).toFixed(1)}%` : ''}>
                    <Amt v={c.profit} className={(c.profit || 0) < 0 ? 'neg' : 'pos'}/>
                    {c.totalAmount > 0 && c.profit ? <div style={{fontSize:10.5,color:'var(--ink-3)',fontVariantNumeric:'tabular-nums'}}>{((c.profit || 0) / c.totalAmount * 100).toFixed(1)}%</div> : null}
                  </td>
                  <td className="center"><MiniProgress value={c.progress}/></td>
                  <td className="center"><StatusPill status={c.status}/></td>
                  {withRegion && <td onClick={e => e.stopPropagation()} style={{cursor:'default'}}><RegionCell contract={c} value={regionOf(c)} onSaved={saveRegion}/></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {sorted.length > 0 && (
          <div className="table-foot">
            <span>전체 <b className="tnum" style={{color:'var(--ink-1)'}}>{sorted.length}건</b> 중 <b className="tnum" style={{color:'var(--ink-1)'}}>{start}–{end}</b> 표시</span>
            <Pager page={page} totalPages={totalPages} onChange={setPage}/>
          </div>
        )}
      </div>
    </>
  );
};

window.ScreenContracts = ScreenContracts;
