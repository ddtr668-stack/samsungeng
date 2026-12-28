/* ═══════════════════════════════════════════════════════════════
   앱 · 데이터 로딩 · 라우팅 · 모달 통합
═══════════════════════════════════════════════════════════════ */

// ─── 자동 로그아웃: 1시간 동안 사용하지 않으면 (마지막 사용 시각은 브라우저 탭끼리 공유) ───
const IDLE_LIMIT_MS = 60 * 60 * 1000;
const IDLE_WARN_MS = 60 * 1000;          // 로그아웃 1분 전 경고
const LAST_ACTIVITY_KEY = 'hb.lastActivity';
const getLastActivity = () => { try { return Number(localStorage.getItem(LAST_ACTIVITY_KEY)) || 0; } catch { return 0; } };
const setLastActivity = (t) => { try { localStorage.setItem(LAST_ACTIVITY_KEY, String(t)); } catch {} };

const App = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [loginNotice, setLoginNotice] = useState('');
  // 담당자별 보기 (사이드바에서 선택 · 모든 목록 화면에 공통 적용)
  const [viewManager, setViewManagerState] = useState(() => { try { return localStorage.getItem('hb.viewManager') || 'all'; } catch { return 'all'; } });
  const setViewManager = useCallback((v) => {
    setViewManagerState(v || 'all');
    try { localStorage.setItem('hb.viewManager', v || 'all'); } catch {}
  }, []);
  const [idleLeft, setIdleLeft] = useState(null);
  // 관리자: 가입·승인된 담당자 이름 (계약이 아직 없는 사람도 담당자 목록에 표시)
  const [userNames, setUserNames] = useState([]);   // 자동 로그아웃까지 남은 초 (경고 표시용)
  const [route, setRoute] = useState(() => {
    let r;
    try { r = JSON.parse(localStorage.getItem('hb.route')) || { screen:'dashboard' }; }
    catch { r = { screen:'dashboard' }; }
    // 뒤로가기 기록 준비 (새로고침이면 기존 기록의 화면을 그대로)
    return window.hbHistory ? window.hbHistory.init(r) : r;
  });
  // 화면 이동 = 화면 바꾸기 + 뒤로가기 기록 남기기
  const go = useCallback((r) => { setRoute(r); window.hbHistory?.pushRoute(r); }, []);
  // 기록을 늘리지 않고 화면만 바꿈 (로그인 직후 · 첫 설정 화면)
  const goReplace = useCallback((r) => { setRoute(r); window.hbHistory?.replaceRoute(r); }, []);
  const [exitHint, setExitHint] = useState(false);
  useEffect(() => {
    if (!window.hbHistory) return;
    const off = window.hbHistory.onRoute((r) => { setRoute(r); setNavOpen(false); window.scrollTo(0, 0); });
    let t;
    window.hbHistory.onExitHint(() => { setExitHint(true); clearTimeout(t); t = setTimeout(() => setExitHint(false), 2000); });
    return () => { off(); clearTimeout(t); window.hbHistory.onExitHint(null); };
  }, []);
  const [globalSearch, setGlobalSearch] = useState('');
  const [newContractOpen, setNewContractOpen] = useState(false);
  const [expenseContract, setExpenseContract] = useState(null);
  const [expenseDraft, setExpenseDraft] = useState(null);   // 비용 수정에서 넘긴 이번 요청액·업체
  const [subcontractContract, setSubcontractContract] = useState(null);   // 설치도급계약서
  const [bulkExpenseOpen, setBulkExpenseOpen] = useState(false);
  // 설정 변경 시 사이드바 등 리렌더용 카운터
  const [uiTick, setUiTick] = useState(0);
  const bumpUi = useCallback(() => setUiTick(t => t + 1), []);

  // 새 버전 알림 — 브라우저가 예전 화면 파일을 쓰고 있으면 [새로고침] 안내
  const [newVersion, setNewVersion] = useState(null);
  useEffect(() => {
    const mine = String(window.APP_VERSION || '');
    if (!mine) return;
    const check = async () => {
      try {
        const res = await fetch('index.html?t=' + Date.now(), { cache: 'no-store' });
        const m = (await res.text()).match(/APP_VERSION\s*=\s*'([^']+)'/);
        if (m && m[1] !== mine) setNewVersion(m[1]);
      } catch (e) { /* 오프라인 등 — 무시 */ }
    };
    check();
    const t = setInterval(check, 5 * 60 * 1000);
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, []);

  // Persist route
  useEffect(() => {
    localStorage.setItem('hb.route', JSON.stringify(route));
  }, [route]);

  // Initial load
  const load = useCallback(async () => {
    setLoading(true);
    try {
      // 창을 닫아 둔 사이 1시간이 지났으면 로그아웃된 상태로 시작
      const last = getLastActivity();
      if (isLoggedIn() && last && Date.now() - last > IDLE_LIMIT_MS) {
        await apiClient.logout();
        setLoginNotice('1시간 동안 사용하지 않아 자동으로 로그아웃되었습니다.');
      }
      // 지난번에 불러온 데이터가 있으면 먼저 보여주고, 최신 데이터는 뒤에서 교체
      const cached = cachedData();
      if (cached) {
        setData(cached); setNeedLogin(false); setError(null); setLoading(false);
        setLastActivity(Date.now());
        // 실패하면 저장된 데이터 유지 · 로그인 만료는 hb:auth-required 가 처리
        refreshData().then(setData).catch(() => setData(d => d && { ...d, _updating: false }));
        return;
      }
      const res = await loadInitialData();
      if (!res.needLogin) setLastActivity(Date.now());
      if (res.needLogin) { setNeedLogin(true); setData(null); setError(null); return; }
      setNeedLogin(false);
      if (!res.data) throw new Error(res.errors?.join(' / ') || '데이터 로드 실패');
      setData(res.data);
      setError(null);
      // 데이터가 없으면 API 연결부터 하도록 설정 화면으로 이동
      if (res.source === 'empty') goReplace({ screen:'settings' });
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // 세션 만료 등으로 서버가 로그인을 요구하면 로그인 화면으로
  useEffect(() => {
    const onAuth = () => { setNeedLogin(true); setData(null); };
    window.addEventListener('hb:auth-required', onAuth);
    return () => window.removeEventListener('hb:auth-required', onAuth);
  }, []);

  const logout = useCallback(async () => {
    if (!window.confirm('로그아웃할까요?')) return;
    await apiClient.logout();
    setLoginNotice('');
    setData(null);
    setNeedLogin(true);
  }, []);

  // 사용 감지 · 1시간 무사용 시 자동 로그아웃
  const loggedInView = !needLogin && !!data;

  useEffect(() => {
    if (!loggedInView || !(typeof isAdmin === 'function' && isAdmin())) { setUserNames([]); return; }
    apiClient.listUsers()
      .then(r => setUserNames((r.users || []).filter(u => u.status === 'active' && u.name).map(u => u.name)))
      .catch(() => setUserNames([]));
  }, [loggedInView]);
  useEffect(() => {
    if (!loggedInView) { setIdleLeft(null); return; }
    let lastWrite = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastWrite > 5000) { lastWrite = now; setLastActivity(now); }
    };
    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'wheel'];
    events.forEach(ev => window.addEventListener(ev, onActivity, { passive: true }));
    setLastActivity(Date.now());
    const timer = setInterval(async () => {
      const idle = Date.now() - (getLastActivity() || Date.now());
      if (idle >= IDLE_LIMIT_MS) {
        clearInterval(timer);
        await apiClient.logout();
        setLoginNotice('1시간 동안 사용하지 않아 자동으로 로그아웃되었습니다.');
        setData(null);
        setNeedLogin(true);
      } else if (idle >= IDLE_LIMIT_MS - IDLE_WARN_MS) {
        setIdleLeft(Math.ceil((IDLE_LIMIT_MS - idle) / 1000));
      } else {
        setIdleLeft(null);
      }
    }, 1000);
    return () => { clearInterval(timer); events.forEach(ev => window.removeEventListener(ev, onActivity)); };
  }, [loggedInView]);

  const refresh = useCallback(async () => {
    const fresh = await refreshData();
    setData(fresh);
    return fresh;
  }, []);

  // ─── 저장 후 화면 갱신 (속도 개선) ───
  // 예전: 저장 → 전체 데이터(계약·거래처·도급업체·지출이력) 다시 불러오기가 끝날 때까지 대기
  // 지금: 서버가 돌려준 계약 한 건을 즉시 반영하고, 전체 새로고침은 뒤에서 조용히 진행
  useEffect(() => {
    const onUpdated = (ev) => {
      const { no, contract, checkDates } = ev.detail || {};
      if (!no) return;
      setData(d => {
        if (!d || !Array.isArray(d.contracts)) return d;
        let hit = false;
        const contracts = d.contracts.map(c => {
          if (Number(c.no) !== Number(no)) return c;
          hit = true;
          // 키(no·sheetNo·row)와 담당자 정보는 기존 값 유지 (예전 서버는 시트 NO 를 no 로 돌려줌)
          const { no: _n, sheetNo: _s, row: _r, ...fields } = contract || {};
          const next = { ...c, ...fields };
          if (checkDates || fields.checkDates) next.checkDates = checkDates || fields.checkDates;
          return next;
        });
        if (!hit) return d;
        const next = { ...d, contracts };
        return typeof recountStatus === 'function' ? recountStatus(next) : next;
      });
    };
    window.addEventListener('hb:contract-updated', onUpdated);
    return () => window.removeEventListener('hb:contract-updated', onUpdated);
  }, []);

  // 구글 드라이브 연동 준비를 미리 (로그인 후 한가할 때) — 현장 폴더·업로드를 처음 누를 때 기다림 감소
  // (로그인 창은 띄우지 않음: 스크립트와 Drive API 정보만 받아 둠)
  useEffect(() => {
    if (needLogin || !data) return;
    if (typeof hasDriveCredentials !== 'function' || !hasDriveCredentials() || typeof loadGoogleApis !== 'function') return;
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 2000));
    const id = idle(() => { loadGoogleApis().catch(() => {}); });
    return () => { try { (window.cancelIdleCallback || clearTimeout)(id); } catch {} };
  }, [needLogin, !!data]);

  // 뒤에서 전체 새로고침 — 연달아 저장해도 한 번만 실행 (1.5초 모아서)
  const bgRefreshRef = useRef({ timer: null, running: false, again: false });
  const softRefresh = useCallback(() => {
    const s = bgRefreshRef.current;
    const run = async () => {
      if (s.running) { s.again = true; return; }
      s.running = true;
      try { const fresh = await refreshData(); setData(fresh); }
      catch (e) { /* 실패해도 화면에는 이미 저장 결과가 반영됨 — 다음 새로고침 때 맞춰짐 */ }
      finally {
        s.running = false;
        if (s.again) { s.again = false; run(); }
      }
    };
    clearTimeout(s.timer);
    s.timer = setTimeout(run, 1500);
    return Promise.resolve();   // 호출한 화면은 기다리지 않음
  }, []);

  const [navOpen, setNavOpen] = useState(false);   // 모바일: ☰ 로 여는 사이드바
  const nav = useCallback((screen) => {
    setNavOpen(false);
    go({ screen });
    setGlobalSearch('');
    window.scrollTo(0, 0);
  }, []);

  const selectContract = useCallback((no) => {
    go({ screen:'detail', contractNo:no });
    window.scrollTo(0, 0);
  }, [go]);

  const handleGlobalSearch = useCallback((val) => {
    setGlobalSearch(val);
    if (val && route.screen !== 'contracts') {
      go({ screen:'contracts' });
    }
  }, [route.screen]);

  const onContractCreated = useCallback(async (contract) => {
    // 서버가 돌려준 새 계약을 바로 목록에 넣고 상세 화면으로 이동 → 전체 새로고침은 뒤에서
    if (!contract) { softRefresh(); return; }
    setData(d => {
      if (!d) return d;
      const exists = d.contracts.some(c => Number(c.no) === Number(contract.no));
      const id = d.contracts.reduce((m, c) => Math.max(m, Number(c.id) || 0), 0) + 1;
      return exists ? d : { ...d, contracts: [...d.contracts, { checkDates: {}, ...contract, id }] };
    });
    go({ screen:'detail', contractNo: contract.no });
    softRefresh();
  }, [softRefresh, go]);

  if (loading) return <div className="boot">불러오는 중…</div>;
  if (needLogin) return <LoginScreen notice={loginNotice} onLoggedIn={() => { setLastActivity(Date.now()); setLoginNotice(''); goReplace({ screen:'dashboard' }); load(); }}/>;
  if (error && !data) return (
    <div style={{padding:40,fontSize:14,color:'var(--ink-2)'}}>
      <div style={{fontSize:16,fontWeight:700,marginBottom:8}}>데이터 로드 실패</div>
      <div style={{color:'var(--danger)',marginBottom:16}}>{error}</div>
      <button className="btn-primary" onClick={load}>다시 시도</button>
    </div>
  );
  if (!data) return null;

  // 담당자별 보기: 전체 계약을 보는 사용자(관리자·조회·'본인 담당만'이 꺼진 편집)만 — 본인 담당만 보는 사용자는 숨기고 항상 '전체' 기준
  const adminView = typeof seesAllContracts === 'function' ? seesAllContracts() : (typeof isAdmin === 'function' && isAdmin());
  const managerStats = !adminView ? [] : (() => {
    const m = {};
    userNames.forEach(n => { m[n] = m[n] || 0; });
    data.contracts.forEach(c => { if (c.manager && !(typeof isCancelledContract === 'function' && isCancelledContract(c))) m[c.manager] = (m[c.manager] || 0) + 1; });
    return Object.keys(m).sort().map(name => ({ name, count: m[name] }));
  })();
  const activeManager = adminView && viewManager !== 'all' && managerStats.some(x => x.name === viewManager) ? viewManager : 'all';
  // 선택한 담당자의 계약만으로 다시 계산한 데이터 (계약 상세·설정·모달은 전체 데이터 사용)
  const viewData = buildDashboardView(data, activeManager, null);

  const counts = {
    total: viewData.contracts.length,
    receivable: viewData.contracts.filter(isReceivableContract).length,   // 미진행·취소 제외 (v3.52)
    clients: viewData.clientStats.length,
  };

  const crumbTitles = {
    dashboard:'대시보드', contracts:'계약 관리', detail:'계약 상세',
    receivable:'미수금 관리', clients:'거래처 관리',
    expense:'지출·기성 관리', reports:'리포트·통계', settings:'설정',
  };
  const crumbs = route.screen === 'detail'
    ? ['홈', '계약 관리', `#${route.contractNo}`]
    : ['홈', crumbTitles[route.screen] || '대시보드'];

  const sideCurrent = route.screen === 'detail' ? 'contracts' : route.screen;

  return (
    <ToastProvider>
      {newVersion && (
        <div className="no-print" role="status"
          style={{position:'fixed',left:'50%',top:14,transform:'translateX(-50%)',zIndex:10000,
            background:'#1a5490',color:'#fff',borderRadius:10,padding:'10px 14px',
            boxShadow:'0 10px 28px rgba(0,0,0,.22)',display:'flex',alignItems:'center',gap:12,
            fontSize:13,maxWidth:'calc(100vw - 32px)',flexWrap:'wrap'}}>
          <span>새 버전(v{newVersion})이 나왔습니다. 새로고침하면 바로 적용됩니다.</span>
          <button type="button" onClick={() => location.reload()}
            style={{background:'#fff',color:'#1a5490',border:0,borderRadius:7,padding:'6px 12px',fontWeight:700,cursor:'pointer'}}>
            새로고침
          </button>
        </div>
      )}
      {idleLeft != null && (
        <div className="no-print" role="alertdialog" aria-live="assertive"
          style={{position:'fixed',left:'50%',bottom:24,transform:'translateX(-50%)',zIndex:9999,
            background:'var(--green-800)',color:'#F5F1E4',borderRadius:12,padding:'12px 16px',
            boxShadow:'0 12px 32px rgba(0,0,0,.25)',display:'flex',alignItems:'center',gap:14,
            fontSize:13.5,maxWidth:'calc(100vw - 32px)',flexWrap:'wrap'}}>
          <span>사용이 없어 <b>{idleLeft}초</b> 후 자동으로 로그아웃됩니다.</span>
          <button type="button" onClick={() => { setLastActivity(Date.now()); setIdleLeft(null); }}
            style={{background:'#F5F1E4',color:'var(--green-800)',border:0,borderRadius:7,padding:'6px 12px',fontWeight:700,cursor:'pointer'}}>
            계속 사용
          </button>
        </div>
      )}
      {exitHint && (
        <div className="no-print" role="status"
          style={{position:'fixed',left:'50%',bottom:28,transform:'translateX(-50%)',zIndex:10001,
            background:'rgba(20,24,22,.88)',color:'#fff',borderRadius:999,padding:'9px 16px',
            fontSize:13,boxShadow:'0 8px 24px rgba(0,0,0,.2)',whiteSpace:'nowrap'}}>
          뒤로 버튼을 한 번 더 누르면 사이트를 나갑니다
        </div>
      )}
      {navOpen && <BackClose onClose={() => setNavOpen(false)}/>}
      <div className={'app' + (navOpen ? ' nav-open' : '')}>
        <Sidebar key={uiTick} current={sideCurrent} onNav={nav} counts={counts} onLogout={logout}
          managers={managerStats} activeManager={activeManager} onPickManager={(m) => { setNavOpen(false); setViewManager(m); }}/>
        <div className="side-backdrop" onClick={() => setNavOpen(false)}/>
        <main>
          <Topbar
            onMenu={() => setNavOpen(o => !o)}
            crumbs={crumbs}
            searchValue={globalSearch}
            onSearch={handleGlobalSearch}
            onAddContract={() => route.screen === 'expense' ? setBulkExpenseOpen(true) : setNewContractOpen(true)}
            addLabel={route.screen === 'expense' ? '지출품의서' : '신규 계약'}
            source={data._updating ? 'updating' : data._source}
            onRefresh={refresh}
            viewManager={route.screen === 'detail' || route.screen === 'settings' ? 'all' : activeManager}
            onClearManager={() => setViewManager('all')}
          />

          {route.screen === 'dashboard' && (
            <ScreenDashboard key={uiTick} data={data} onNav={nav} onSelectContract={selectContract} viewManager={activeManager} onManagerChange={setViewManager}/>
          )}
          {route.screen === 'contracts' && (
            <ScreenContracts data={viewData} managerOptions={managerStats} viewManager={activeManager} onManagerChange={setViewManager} onSelectContract={selectContract} initialSearch={globalSearch} onOpenNew={() => setNewContractOpen(true)} onUpdated={softRefresh}/>
          )}
          {route.screen === 'detail' && (
            <ScreenDetail
              data={data}
              contractNo={route.contractNo}
              onBack={() => nav('contracts')}
              onOpenExpense={(c, draft) => { setExpenseDraft(draft || null); setExpenseContract(c); }}
              onOpenSubcontract={(c) => setSubcontractContract(c)}
              onUpdated={softRefresh}
              onSelectContract={selectContract}
            />
          )}
          {route.screen === 'receivable' && (
            <ScreenReceivable data={viewData} managerOptions={managerStats} viewManager={activeManager} onManagerChange={setViewManager} onSelectContract={selectContract}/>
          )}
          {route.screen === 'clients' && (
            <ScreenClients data={viewData} managerOptions={managerStats} viewManager={activeManager} onManagerChange={setViewManager} onSelectContract={selectContract} onUpdated={softRefresh}/>
          )}
          {route.screen === 'expense' && (
            <ScreenExpense data={viewData} onOpenBulk={() => setBulkExpenseOpen(true)} managerOptions={managerStats} viewManager={activeManager} onManagerChange={setViewManager} onSelectContract={selectContract} onOpenExpense={(c) => setExpenseContract(c)}/>
          )}
          {route.screen === 'reports' && (
            <ScreenReports data={data} viewManager={activeManager} onManagerChange={setViewManager}/>
          )}
          {route.screen === 'settings' && (
            <ScreenSettings data={data} onRefresh={refresh} onApiUpdated={() => { bumpUi(); refresh(); }}/>
          )}
        </main>
      </div>

      {bulkExpenseOpen && (
        <BulkExpenseModal open={true} onClose={() => setBulkExpenseOpen(false)} data={viewData} onSaved={softRefresh}/>
      )}

      <NewContractModal
        open={newContractOpen}
        onClose={() => setNewContractOpen(false)}
        onCreated={onContractCreated}
        data={data}
      />

      {/* 조건부 마운트: contract 이 세팅될 때만 렌더 (hooks 순서 안정성 확보) */}
      {expenseContract && (
        <ExpenseModal
          key={expenseContract.id ?? expenseContract.no}
          open={true}
          contract={expenseContract}
          draft={expenseDraft}
          onClose={() => { setExpenseContract(null); setExpenseDraft(null); }}
          data={data}
          onSaved={softRefresh}
        />
      )}
      {subcontractContract && (
        <SubcontractModal
          key={'sc-' + (subcontractContract.id ?? subcontractContract.no)}
          open={true}
          contract={subcontractContract}
          onClose={() => setSubcontractContract(null)}
          data={data}
        />
      )}
    </ToastProvider>
  );
};

const root = ReactDOM.createRoot(document.getElementById('app'));
root.render(<App/>);
