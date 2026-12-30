/* ═══════════════════════════════════════════════════════════════
   현장설치정보 입력 모달
   - S열(siteInfo) + R열(drawing) 저장
   - 복사하기: ㆍ 불릿 텍스트를 클립보드로
   - 저장: siteInfo 문자열 + drawing 링크를 GAS로 전송
═══════════════════════════════════════════════════════════════ */

const BIGO_DEFAULTS = ['유선리모컨', '무선리모컨', 'DMS', '중앙제어기', '철거공사'];

// ─── 도면 링크 여러 개 (v3.64) ───
// 저장 형식: 한 줄에 하나씩 '설명 https://…' (설명이 없으면 링크만 → 예전 한 개짜리 값과 같음)
const isLinkUrl = (u) => /^https?:\/\//i.test(u || '');
const parseDrawings = (raw) => String(raw || '').split(/[\n\r]+/).map(line => {
  const t = line.trim();
  const m = t.match(/^(.*?)\s*(https?:\/\/\S+)$/i);
  return m ? { name: m[1].trim(), url: m[2] } : { name: '', url: t };
}).filter(d => d.url);
// 같은 파일이면 주소 뒤쪽(view?usp=…)이 달라도 같은 것으로 봄
const driveFileKey = (u) => { const m = String(u || '').match(/\/d\/([\w-]{10,})/); return m ? m[1] : String(u || '').trim(); };
const drawingLine = (d) => [String(d.name || '').replace(/\s+/g, ' ').trim(), String(d.url || '').trim()].filter(Boolean).join(' ');
// 링크 없이 설명만 적은 줄은 저장하지 않음
const filledDrawings = (list) => (list || []).filter(d => String(d.url || '').trim());

// ─── 담당자 여러 명 (v3.65) ───
// 저장 형식: 'ㆍ담당자: 이름 전화' (구분 없음 = 예전 값과 같음) · 'ㆍ담당자(전기업체): 이름 전화'
const CONTACT_ROLES = ['현장 담당', '전기업체', '철거업체', '설치업체', '배관업체', '덕트업체', '크레인 · 장비', '발주처'];
const cleanRole = (v) => String(v || '').replace(/[()（）:：\n\r]/g, ' ').replace(/\s+/g, ' ').trim();
// 이름·전화가 비어 있는 줄은 저장하지 않음
const filledContacts = (list) => (list || []).filter(x => String(x.text || '').trim());
// 도급계약서 등 한 명만 쓰는 곳: 구분이 없거나 '현장 담당'인 첫 사람 (전기·철거업체가 대신 들어가지 않게)
const mainContact = (list) => (filledContacts(list).find(x => !x.role || /^현장/.test(x.role)) || {}).text || '';

// ─── siteInfo 문자열 → 구조화 데이터 파싱 ───
const parseSiteInfoFull = (raw) => {
  const out = {
    siteName: '',
    product: '',
    address: '',
    startDate: '',
    endDate: '',
    manager: '',       // 대표 담당자 한 명
    contacts: [],      // 담당자 전체 [{ role, text }]
    drawing: '',
    bigoChecked: [],   // 체크된 기본 항목
    bigoExtra: [],     // 사용자 추가 항목
  };
  if (!raw) return out;

  const lines = String(raw).split(/[\n\r]+/);
  lines.forEach(line => {
    const t = line.trim();
    if (!t) return;
    // ㆍ 프리픽스와 콜론 매칭
    const m = t.match(/^ㆍ?\s*([^:：]+)\s*[:：]\s*(.+)$/);
    if (!m) return;
    const key = m[1].trim();
    const val = m[2].trim();
    if (/^현장명/.test(key)) out.siteName = val;
    else if (/^제품/.test(key)) out.product = val;
    else if (/^(현장주소|주소)/.test(key)) out.address = val;
    else if (/^공사일정/.test(key)) {
      const m2 = val.match(/(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/);
      if (m2) { out.startDate = m2[1]; out.endDate = m2[2]; }
    }
    else if (/^담당자/.test(key)) out.contacts.push({ role: ((key.match(/\(([^)]*)\)/) || [])[1] || '').trim(), text: val });
    else if (/^도면/.test(key)) out.drawing += (out.drawing ? '\n' : '') + val;
    else if (/^비고/.test(key)) {
      const items = val.split(/\s*,\s*/).filter(Boolean);
      items.forEach(it => {
        if (BIGO_DEFAULTS.includes(it)) out.bigoChecked.push(it);
        else out.bigoExtra.push(it);
      });
    }
  });
  out.manager = mainContact(out.contacts);
  return out;
};

// ─── 구조화 데이터 → ㆍ 불릿 텍스트 (저장/복사 공용) ───
// forCopy: 카톡 등에 붙여넣을 글자 — Drive 도면은 긴 주소를 빼고 번호와 이름만 (열기는 [카톡으로 도면 보내기] 카드로)
const buildSiteInfoText = (form, forCopy) => {
  const lines = [];
  if (form.siteName) lines.push(`ㆍ현장명: ${form.siteName}`);
  if (form.product) lines.push(`ㆍ제품: ${form.product}`);
  if (form.address) lines.push(`ㆍ현장주소: ${form.address}`);
  if (form.startDate || form.endDate) {
    lines.push(`ㆍ공사일정: ${form.startDate || '?'} ~ ${form.endDate || '?'}`);
  }
  filledContacts(form.contacts).forEach(x => {
    const role = cleanRole(x.role);
    lines.push(`ㆍ담당자${role ? `(${role})` : ''}: ${x.text.trim()}`);
  });
  const drawings = filledDrawings(form.drawings || parseDrawings(form.drawing));
  drawings.forEach((d, i) => lines.push(`ㆍ도면${drawings.length > 1 ? i + 1 : ''}: ${
    forCopy && /^https:\/\/drive\.google\.com\//i.test(d.url.trim()) ? (String(d.name || '').trim() || 'Drive 도면') : drawingLine(d)}`));
  const bigoAll = [...(form.bigoChecked || []), ...(form.bigoExtra || [])];
  if (bigoAll.length) lines.push(`ㆍ비고: ${bigoAll.join(', ')}`);
  return lines.join('\n');
};

// 클립보드 복사 (안 되는 브라우저는 예전 방식으로) → 성공 여부
const copySiteText = async (text) => {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    document.body.removeChild(ta);
    return ok;
  }
};

// ─── 모달 본체 ───
const SiteInfoModal = ({ open, contract, onClose, onSave, saving }) => {
  const initial = useMemo(
    () => parseSiteInfoFull(contract?.siteInfo || contract?.note || ''),
    [contract?.no, open]
  );
  // 시트에 R열(drawing)이 별도로 있으면 우선 · 줄이 하나도 없으면 빈 줄 하나
  const rowId = useRef(0);
  const toContacts = (list) => (list && list.length ? list : [{}]).map(x => ({ role: '', text: '', ...x, id: ++rowId.current }));
  const newRow = (d) => ({ name: '', url: '', ...d, id: ++rowId.current });
  const toRows = (raw) => { const l = parseDrawings(raw); return (l.length ? l : [{}]).map(newRow); };

  const [form, setForm] = useState(initial);
  const [drawings, setDrawings] = useState(() => toRows(contract?.drawing || initial.drawing));
  const [contacts, setContacts] = useState(() => toContacts(initial.contacts));
  const [newBigo, setNewBigo] = useState('');
  const [pickingDrive, setPickingDrive] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    // 모달이 열릴 때마다 계약 데이터 재파싱
    const fresh = parseSiteInfoFull(contract?.siteInfo || contract?.note || '');
    setForm(fresh);
    setDrawings(toRows(contract?.drawing || fresh.drawing));
    setContacts(toContacts(fresh.contacts));
    setNewBigo('');
    setCopied(false);
  }, [open, contract?.no, contract?.siteInfo, contract?.note, contract?.drawing]);

  if (!open) return null;

  const set = (k, v) => setForm(prev => ({ ...prev, [k]: v }));
  const toggleBigo = (item) => {
    setForm(prev => ({
      ...prev,
      bigoChecked: prev.bigoChecked.includes(item)
        ? prev.bigoChecked.filter(x => x !== item)
        : [...prev.bigoChecked, item],
    }));
  };
  const addExtraBigo = () => {
    const v = newBigo.trim();
    if (!v) return;
    if (form.bigoExtra.includes(v) || form.bigoChecked.includes(v)) {
      setNewBigo('');
      return;
    }
    setForm(prev => ({ ...prev, bigoExtra: [...prev.bigoExtra, v] }));
    setNewBigo('');
  };
  const removeExtraBigo = (item) => {
    setForm(prev => ({ ...prev, bigoExtra: prev.bigoExtra.filter(x => x !== item) }));
  };

  // 프리뷰 텍스트 (drawing은 별도 필드도 있지만 텍스트에도 포함)
  const savedText = buildSiteInfoText({ ...form, drawings, contacts });      // 저장용 (도면 주소 포함)
  const previewText = buildSiteInfoText({ ...form, drawings, contacts }, true); // 복사용

  const setContact = (id, patch) => setContacts(prev => prev.map(x => x.id === id ? { ...x, ...patch } : x));
  const addContact = (role) => setContacts(prev => [...prev, ...toContacts([{ role: role || '' }])]);
  const removeContact = (id) => setContacts(prev => { const rest = prev.filter(x => x.id !== id); return rest.length ? rest : toContacts(); });
  const setDrawing = (id, patch) => setDrawings(prev => prev.map(d => d.id === id ? { ...d, ...patch } : d));
  const addDrawing = () => setDrawings(prev => [...prev, newRow()]);
  const removeDrawing = (id) => setDrawings(prev => {
    const rest = prev.filter(d => d.id !== id);
    return rest.length ? rest : [newRow()];
  });

  // 복사하기
  const handleCopy = async () => {
    if (await copySiteText(previewText)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  // Google Drive Picker
  const handleDrivePick = async () => {
    if (!window.hasDriveCredentials || !window.hasDriveCredentials()) {
      alert('설정 화면에서 Google Drive API Key / Client ID를 먼저 등록하세요.');
      return;
    }
    setPickingDrive(true);
    try {
      const picked = await window.pickDriveLink({ title: '도면 파일 선택 (여러 개 가능)', multiple: true });
      setDrawings(prev => {
        const kept = prev.filter(d => d.url.trim() || d.name.trim());
        const have = new Set(kept.map(d => driveFileKey(d.url)));
        const added = (picked || []).filter(f => f.url && !have.has(driveFileKey(f.url))).map(f => newRow({ name: f.name || '', url: f.url }));
        const next = [...kept, ...added];
        return next.length ? next : [newRow()];
      });
    } catch (e) {
      const msg = e && e.message || '알 수 없는 오류';
      if (!/취소/.test(msg)) alert('Drive 선택 실패: ' + msg);
    } finally {
      setPickingDrive(false);
    }
  };

  // 저장
  const handleSave = async () => {
    const siteInfoStr = savedText;
    await onSave({
      siteInfo: siteInfoStr,
      drawing: filledDrawings(drawings).map(drawingLine).join('\n'),
    });
  };

  const footer = (
        <div style={{display:'flex',justifyContent:'center',flexWrap:'wrap',gap:12,width:'100%'}}>
          <button
            onClick={handleCopy}
            disabled={!previewText}
            style={{
              padding:'10px 22px',fontSize:13,fontWeight:700,
              background: copied ? '#22A96A' : '#F5B301',
              color:'#fff',border:0,borderRadius:7,
              cursor: previewText ? 'pointer' : 'not-allowed',
              opacity: previewText ? 1 : 0.5,
              display:'inline-flex',alignItems:'center',gap:6,
              minWidth:100,justifyContent:'center',
              transition:'background .15s',
            }}
          >
            {copied ? (
              <>
                <Icon name="check" size={13} stroke={2.4}/>복사됨
              </>
            ) : hasKakaoDrawing(drawings) ? '① 글 복사' : '복사하기'}
          </button>
          <KakaoShareButton siteName={form.siteName} drawings={drawings} style={{height:'auto',padding:'10px 18px',fontSize:13,borderRadius:7}}/>
          <button
            onClick={handleSave}
            disabled={saving}
            style={{
              padding:'10px 22px',fontSize:13,fontWeight:700,
              background:'#22A96A',color:'#fff',border:0,borderRadius:7,
              cursor: saving ? 'wait' : 'pointer',
              minWidth:120,
            }}
          >
            {saving ? '저장 중…' : '현장정보 저장'}
          </button>
        </div>
  );

  // ─── 스타일 ───
  const rowStyle = {
    display: 'grid',
    gridTemplateColumns: '90px 1fr',
    alignItems: 'center',
    gap: 12,
    marginBottom: 10,
  };
  const labelStyle = {
    fontSize: 12.5,
    fontWeight: 700,
    color: 'var(--ink-2)',
    letterSpacing: '-0.01em',
    display: 'flex',
    alignItems: 'center',
    gap: 4,
  };
  const inputStyle = {
    width: '100%',
    padding: '9px 12px',
    fontSize: 13,
    border: '1px solid var(--line)',
    borderRadius: 7,
    background: '#fff',
    outline: 'none',
    boxSizing: 'border-box',
    fontFamily: 'inherit',
  };
  const dateStyle = { ...inputStyle, fontFamily: 'ui-monospace,Menlo,monospace' };

  return (
    <Modal
      open={open}
      onClose={() => { if (!pickingDrive) onClose(); }}   /* Drive 선택창에서 누른 Esc 로 이 창까지 닫히지 않게 */
      width={780}
      title={<><span style={{
        display:'inline-flex',alignItems:'center',justifyContent:'center',marginRight:8,
        width:26,height:26,borderRadius:6,background:'var(--green-50)',
        border:'1px solid #C9DFD1',color:'var(--green-800)',fontSize:14
      }}>🏗️</span>현장설치정보</>}
      subtitle={`계약 ${contractCode(contract)} · ${contract?.client || ''}`}
      footer={footer}
    >
          <datalist id="drawing-desc-list">
            {['냉난방 도면', '배관 도면', '전기 도면', '평면도', '장비 배치도', '준공 도면'].map(x => <option key={x} value={x}/>)}
          </datalist>
          {/* 현장명 */}
          <div style={rowStyle}>
            <div style={labelStyle}><span style={{color:'var(--ink-1)'}}>■</span>현장명:</div>
            <input
              type="text"
              value={form.siteName}
              onChange={e => set('siteName', e.target.value)}
              placeholder="예: [탄소바우처]대진이엔지 냉난방기 공사"
              style={inputStyle}
            />
          </div>

          {/* 제품 */}
          <div style={rowStyle}>
            <div style={labelStyle}><span style={{color:'var(--ink-3)'}}>ㆍ</span>제품:</div>
            <input
              type="text"
              value={form.product}
              onChange={e => set('product', e.target.value)}
              placeholder="예: 10마력 3대   23평 스텐드 1대"
              style={inputStyle}
            />
          </div>

          {/* 현장주소 */}
          <div style={rowStyle}>
            <div style={labelStyle}><span style={{color:'var(--ink-3)'}}>ㆍ</span>현장주소:</div>
            <div style={{display:'flex', gap:6}}>
              <input
                type="text"
                value={form.address}
                onChange={e => set('address', e.target.value)}
                placeholder="예: 경기도 부천시 오정구 오정로 195-17(내동)"
                style={{...inputStyle, flex:1, minWidth:0}}
              />
              <button
                type="button"
                onClick={() => {
                  const q = (form.address || form.siteName || '').trim();
                  const url = q ? `https://map.naver.com/p/search/${encodeURIComponent(q)}` : 'https://map.naver.com/p/';
                  window.open(url, '_blank', 'noopener');
                }}
                title="네이버 지도에서 주소를 검색한 뒤, 정확한 주소를 복사해 왼쪽 칸에 붙여넣으세요"
                style={{
                  padding:'0 12px', fontSize:12, fontWeight:700, color:'#03C75A',
                  background:'#fff', border:'1px solid #B7E4C7', borderRadius:7,
                  cursor:'pointer', whiteSpace:'nowrap', flexShrink:0,
                }}>
                🗺️ 네이버지도
              </button>
            </div>
          </div>

          {/* 공사일정 */}
          <div style={rowStyle}>
            <div style={labelStyle}><span style={{color:'var(--ink-3)'}}>ㆍ</span>공사일정:</div>
            <div className="dw-dates">
              <input
                type="date"
                value={form.startDate}
                onChange={e => set('startDate', e.target.value)}
                style={dateStyle}
              />
              <span style={{color:'var(--ink-3)',fontSize:13,fontWeight:600}}>~</span>
              <input
                type="date"
                value={form.endDate}
                onChange={e => set('endDate', e.target.value)}
                style={dateStyle}
              />
            </div>
          </div>

          {/* 담당자 (여러 명) */}
          <div style={rowStyle}>
            <div style={{...labelStyle, alignSelf:'start', paddingTop:9}}>
              <span style={{color:'var(--ink-3)'}}>ㆍ</span>담당자:
            </div>
            <div>
              <datalist id="contact-role-list">
                {CONTACT_ROLES.map(x => <option key={x} value={x}/>)}
              </datalist>
              <div style={{display:'flex',flexDirection:'column',gap:6}}>
                {contacts.map((x, i) => (
                  <div key={x.id} className="ct-row">
                    <input type="text" value={x.role} list="contact-role-list" aria-label={`담당자 ${i + 1} 구분`} placeholder="구분 (예: 전기업체)"
                      onChange={e => setContact(x.id, { role: e.target.value })}
                      style={{...inputStyle, fontSize:12}}/>
                    <input type="text" value={x.text} aria-label={`담당자 ${i + 1} 이름·전화`} placeholder="예: 박창규 대표  010-3703-8164"
                      onChange={e => setContact(x.id, { text: e.target.value })}
                      style={inputStyle}/>
                    <button type="button" className="sf-act danger" title="이 담당자 빼기" aria-label={`담당자 ${i + 1} 빼기`} onClick={() => removeContact(x.id)}>
                      <Icon name="x" size={12}/>
                    </button>
                  </div>
                ))}
              </div>
              <div style={{display:'flex',flexWrap:'wrap',gap:6,marginTop:8}}>
                <button type="button" className="sf-btn" onClick={() => addContact()}>+ 담당자 추가</button>
                {['전기업체', '철거업체'].filter(x => !contacts.some(y => y.role.trim() === x)).map(x => (
                  <button key={x} type="button" className="sf-btn" style={{fontWeight:500}} onClick={() => addContact(x)}>+ {x}</button>
                ))}
              </div>
            </div>
          </div>

          {/* 도면 */}
          <div style={rowStyle}>
            <div style={{...labelStyle, alignSelf:'start', paddingTop:9}}>
              <span style={{color:'var(--ink-3)'}}>ㆍ</span>도면:
            </div>
            <div>
              <div style={{display:'flex',flexDirection:'column',gap:6}}>
                {drawings.map((d, i) => (
                  <div key={d.id} className="dw-row">
                    <span className="dw-no">{i + 1}</span>
                    <input type="text" value={d.name} aria-label={`도면 ${i + 1} 설명`} placeholder="설명 (예: 냉난방 도면)" list="drawing-desc-list"
                      onChange={e => setDrawing(d.id, { name: e.target.value })}
                      style={{...inputStyle, fontSize:12}}/>
                    <input type="url" value={d.url} aria-label={`도면 ${i + 1} 링크`} placeholder="https://drive.google.com/... 링크 붙여넣기"
                      onChange={e => setDrawing(d.id, { url: e.target.value })}
                      style={{...inputStyle, fontSize:12}}/>
                    {isLinkUrl(d.url.trim())
                      ? <a className="sf-act" href={d.url.trim()} target="_blank" rel="noreferrer" title="새 창에서 열기" aria-label={`도면 ${i + 1} 새 창에서 열기`}><Icon name="external" size={12}/></a>
                      : <span className="sf-act" aria-hidden="true" style={{opacity:.35,cursor:'default'}}><Icon name="external" size={12}/></span>}
                    <button type="button" className="sf-act danger" title="이 도면 링크 빼기" aria-label={`도면 ${i + 1} 빼기`} onClick={() => removeDrawing(d.id)}>
                      <Icon name="x" size={12}/>
                    </button>
                  </div>
                ))}
              </div>
              <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:6,marginTop:8}}>
                <button type="button" className="sf-btn" onClick={addDrawing}>+ 링크 추가</button>
                <button
                  type="button" className="sf-btn"
                  onClick={handleDrivePick}
                  disabled={pickingDrive}
                  title="Google Drive에서 도면 파일 선택 (여러 개 가능)"
                  style={{borderColor:'#c8dbe5',background:'#f0f7fb',color:'#1a5490'}}
                >
                  {pickingDrive ? '⏳' : '📁'} Drive에서 선택 (여러 개)
                </button>
              </div>
            </div>
          </div>

          {/* 비고 */}
          <div style={{...rowStyle, alignItems:'start'}}>
            <div style={{...labelStyle, paddingTop:9}}>
              <span style={{color:'var(--ink-3)'}}>ㆍ</span>비고:
            </div>
            <div style={{
              border:'1px solid var(--line)',borderRadius:7,padding:10,background:'#fafaf9',
            }}>
              {/* 기본 5개 체크박스 */}
              <div style={{display:'flex',flexWrap:'wrap',gap:8,marginBottom:8}}>
                {BIGO_DEFAULTS.map(item => {
                  const checked = form.bigoChecked.includes(item);
                  return (
                    <label
                      key={item}
                      style={{
                        display:'inline-flex',alignItems:'center',gap:6,
                        padding:'6px 12px',fontSize:12.5,fontWeight:500,
                        border:'1px solid '+(checked?'var(--green-600)':'var(--line)'),
                        background:checked?'var(--green-50)':'#fff',
                        color:checked?'var(--green-800)':'var(--ink-2)',
                        borderRadius:6,cursor:'pointer',
                        transition:'all .12s',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBigo(item)}
                        style={{width:14,height:14,margin:0,cursor:'pointer',accentColor:'var(--green-600)'}}
                      />
                      {item}
                    </label>
                  );
                })}
              </div>

              {/* 사용자 추가 리스트 */}
              {form.bigoExtra.length > 0 && (
                <div style={{display:'flex',flexWrap:'wrap',gap:6,marginBottom:8}}>
                  {form.bigoExtra.map(item => (
                    <span
                      key={item}
                      style={{
                        display:'inline-flex',alignItems:'center',gap:4,
                        padding:'4px 6px 4px 10px',fontSize:12,
                        background:'var(--bronze-50)',border:'1px solid #ECD9AE',
                        color:'var(--bronze-800)',borderRadius:5,fontWeight:600,
                      }}
                    >
                      {item}
                      <button
                        onClick={() => removeExtraBigo(item)}
                        style={{
                          width:16,height:16,padding:0,marginLeft:2,
                          border:0,background:'transparent',cursor:'pointer',
                          fontSize:14,lineHeight:1,color:'var(--bronze-800)',
                        }}
                        title="삭제"
                      >×</button>
                    </span>
                  ))}
                </div>
              )}

              {/* 추가 입력 */}
              <div style={{display:'grid',gridTemplateColumns:'1fr auto',gap:6}}>
                <input
                  type="text"
                  value={newBigo}
                  onChange={e => setNewBigo(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addExtraBigo(); } }}
                  placeholder="추가할 비고 항목"
                  style={{...inputStyle, padding:'7px 10px', fontSize:12}}
                />
                <button
                  onClick={addExtraBigo}
                  style={{
                    padding:'0 14px',fontSize:12,fontWeight:700,
                    background:'#2563EB',color:'#fff',border:0,borderRadius:7,
                    cursor:'pointer',whiteSpace:'nowrap',
                  }}
                >+ 추가</button>
              </div>
            </div>
          </div>

          {/* 미리보기 */}
          {previewText && (
            <div style={{marginTop:16, borderTop:'1px dashed var(--line-2)', paddingTop:12}}>
              <div style={{fontSize:10.5,color:'var(--ink-3)',fontWeight:700,letterSpacing:'0.05em',marginBottom:6}}>
                미리보기 (복사할 텍스트 · 도면 주소는 저장만 되고 복사에서는 빠짐)
              </div>
              <pre style={{
                margin:0,padding:'10px 12px',background:'var(--surface-2)',
                border:'1px solid var(--line)',borderRadius:6,fontSize:11.5,
                color:'var(--ink-2)',lineHeight:1.7,whiteSpace:'pre-wrap',
                fontFamily:'inherit',
              }}>{previewText}</pre>
            </div>
          )}
    </Modal>
  );
};

// ─── 요약 카드 (계약 세부내용 페이지에 표시) ───
// site: parseSiteInfoFull 결과, drawing: contract.drawing
const SiteInfoSummaryCard = ({ contract, onEdit }) => {
  const site = useMemo(
    () => parseSiteInfoFull(contract?.siteInfo || contract?.note || ''),
    [contract?.siteInfo, contract?.note]
  );
  const drawings = parseDrawings(contract?.drawing || site.drawing);
  const bigoAll = [...site.bigoChecked, ...site.bigoExtra];
  const copyText = buildSiteInfoText({ ...site, drawings }, true);
  const [copied, setCopied] = useState(false);
  const toast = window.useToast ? window.useToast() : null;
  const copyAll = async () => {
    if (await copySiteText(copyText)) {
      setCopied(true);
      if (hasKakaoDrawing(drawings)) toast?.('복사했습니다. 카톡 채팅창에 붙여넣어 보낸 뒤 ② 도면 보내기를 누르세요', 'success');
      setTimeout(() => setCopied(false), 1600);
    } else alert('복사하지 못했습니다. [수정] 창의 미리보기 글자를 직접 복사해 주세요.');
  };
  const hasAny = site.siteName || site.product || site.address || site.startDate || site.contacts.length || drawings.length || bigoAll.length;

  const rowIconStyle = {
    display:'inline-flex',alignItems:'center',justifyContent:'center',
    width:22,height:22,borderRadius:5,
    fontSize:11,color:'var(--ink-3)',
    background:'#fff',border:'1px solid var(--line)',
    flexShrink:0,
  };
  const rowStyle = {
    display:'grid',gridTemplateColumns:'22px 78px 1fr',gap:10,
    alignItems:'start',padding:'6px 0',
    fontSize:12.5,lineHeight:1.5,
  };
  const labelStyle = { color:'var(--ink-3)', fontWeight:600, fontSize:11.5, paddingTop:2 };
  const valueStyle = { color:'var(--ink-1)', fontWeight:500, wordBreak:'break-word' };

  return (
    <div className="card" style={{position:'relative'}}>
      <div style={{
        display:'flex',alignItems:'center',justifyContent:'space-between',
        marginBottom:10,paddingBottom:10,borderBottom:'1px solid var(--line)',
      }}>
        <div>
          <div style={{fontSize:14,fontWeight:700,color:'var(--ink-1)',display:'flex',alignItems:'center',gap:6}}>
            <span style={{fontSize:15}}>🏗️</span>
            현장설치정보
          </div>
          <div style={{fontSize:11,color:'var(--ink-3)',marginTop:2}}>
            시공 현장 · 담당자 · 도면 · 비고
          </div>
        </div>
        <div className="no-print" style={{display:'flex',gap:6,flexWrap:'wrap',justifyContent:'flex-end'}}>
        {hasAny ? (
          <button
            type="button"
            onClick={copyAll}
            title="현장설치정보 전체를 글자로 복사 (카톡·문자에 붙여넣기)"
            style={{
              padding:'6px 12px',fontSize:11.5,fontWeight:700,minWidth:64,justifyContent:'center',
              background: copied ? 'var(--green-50)' : '#fff',
              color: copied ? 'var(--green-800)' : 'var(--ink-2)',
              border:'1px solid ' + (copied ? '#C9DFD1' : 'var(--line-2)'),borderRadius:6,
              cursor:'pointer',display:'inline-flex',alignItems:'center',gap:5,
            }}
          >
            <Icon name={copied ? 'check' : 'file'} size={11} stroke={2.2}/>
            {copied ? '복사됨' : hasKakaoDrawing(drawings) ? '① 글 복사' : '복사'}
          </button>
        ) : null}
        <KakaoShareButton siteName={site.siteName || contract?.projectName} drawings={drawings}/>
        <button
          onClick={onEdit}
          className="no-print"
          style={{
            padding:'6px 12px',fontSize:11.5,fontWeight:700,
            background:'#22A96A',color:'#fff',border:0,borderRadius:6,
            cursor:'pointer',display:'inline-flex',alignItems:'center',gap:5,
          }}
        >
          <Icon name="edit" size={11} stroke={2.2}/>
          {hasAny ? '수정' : '입력'}
        </button>
        </div>
      </div>

      {!hasAny ? (
        <div style={{
          padding:'20px 14px',textAlign:'center',
          background:'var(--surface-2)',borderRadius:8,
          border:'1px dashed var(--line-2)',color:'var(--ink-3)',fontSize:12.5,
        }}>
          현장설치정보가 입력되지 않았습니다.<br/>
          <span style={{fontSize:11}}>우측 상단 <b>입력</b> 버튼을 눌러 등록하세요.</span>
        </div>
      ) : (
        <div style={{
          padding:'8px 12px',background:'var(--surface-2)',
          border:'1px solid var(--line)',borderRadius:8,
        }}>
          {site.siteName && (
            <div style={rowStyle}>
              <span style={{...rowIconStyle, background:'var(--green-50)', borderColor:'#C9DFD1', color:'var(--green-800)'}}>■</span>
              <span style={labelStyle}>현장명</span>
              <span style={{...valueStyle, fontWeight:700}}>{site.siteName}</span>
            </div>
          )}
          {site.product && (
            <div style={rowStyle}>
              <span style={rowIconStyle}>📦</span>
              <span style={labelStyle}>제품</span>
              <span style={valueStyle}>{site.product}</span>
            </div>
          )}
          {site.address && (
            <div style={rowStyle}>
              <span style={rowIconStyle}>📍</span>
              <span style={labelStyle}>현장주소</span>
              <span style={valueStyle}>{site.address}</span>
            </div>
          )}
          {(site.startDate || site.endDate) && (
            <div style={rowStyle}>
              <span style={rowIconStyle}>📅</span>
              <span style={labelStyle}>공사일정</span>
              <span style={{...valueStyle, fontFamily:'ui-monospace,Menlo,monospace', fontSize:12}}>
                {site.startDate || '?'} <span style={{color:'var(--ink-3)'}}>~</span> {site.endDate || '?'}
              </span>
            </div>
          )}
          {site.contacts.length > 0 && (
            <div style={rowStyle}>
              <span style={rowIconStyle}>👤</span>
              <span style={labelStyle}>담당자{site.contacts.length > 1 ? ` (${site.contacts.length})` : ''}</span>
              <span style={{display:'flex',flexDirection:'column',gap:4,minWidth:0}}>
                {site.contacts.map((x, i) => (
                  <span key={i} style={valueStyle}>
                    {x.role && <span style={{display:'inline-block',marginRight:6,padding:'1px 7px',fontSize:11,fontWeight:600,background:'var(--green-50)',border:'1px solid #C9DFD1',color:'var(--green-800)',borderRadius:5}}>{x.role}</span>}
                    {x.text}
                  </span>
                ))}
              </span>
            </div>
          )}
          {drawings.length > 0 && (
            <div style={rowStyle}>
              <span style={rowIconStyle}>📐</span>
              <span style={labelStyle}>도면{drawings.length > 1 ? ` (${drawings.length})` : ''}</span>
              <span style={{display:'flex',flexDirection:'column',alignItems:'flex-start',gap:4,minWidth:0}}>
                {drawings.map((d, i) => isLinkUrl(d.url) ? (
                  <a key={i} href={d.url} target="_blank" rel="noreferrer" title={d.url}
                    style={{...valueStyle, color:'#1a5490', textDecoration:'none', display:'inline-flex', alignItems:'center', gap:4, maxWidth:'100%'}}>
                    <Icon name="external" size={10}/>
                    <span style={{minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{drawings.length > 1 && d.name ? `${i + 1}. ` : ''}{d.name || (drawings.length > 1 ? `도면 ${i + 1} 열기` : 'Drive 링크 열기')}</span>
                  </a>
                ) : <span key={i} style={valueStyle}>{d.url}</span>)}
              </span>
            </div>
          )}
          {bigoAll.length > 0 && (
            <div style={rowStyle}>
              <span style={rowIconStyle}>📝</span>
              <span style={labelStyle}>비고</span>
              <span style={{display:'flex',flexWrap:'wrap',gap:4}}>
                {bigoAll.map(item => (
                  <span key={item} style={{
                    display:'inline-block',padding:'2px 8px',fontSize:11,
                    background:'#fff',border:'1px solid var(--line-2)',
                    borderRadius:11,color:'var(--ink-2)',fontWeight:500,
                  }}>{item}</span>
                ))}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

window.SiteInfoModal = SiteInfoModal;
window.SiteInfoSummaryCard = SiteInfoSummaryCard;
window.parseSiteInfoFull = parseSiteInfoFull;
window.buildSiteInfoText = buildSiteInfoText;
