/* ═══════════════════════════════════════════════════════════════
   업체 선택 · 사업자등록증 (거래처 / 도급업체) — v3.58, Supabase 에서만
   - 등록증은 비공개 보관함 cert/ 에 저장, 글자는 구글 드라이브의 문서 변환(OCR)으로 읽음
   - 읽은 값은 빈 칸에만 채우고 노란색으로 표시. 이미 적힌 값과 다르면 바꾸지 않고 옆에 보여 줌
═══════════════════════════════════════════════════════════════ */
const COMPANY_FIELDS = [['bizNo','사업자번호'], ['name','상호'], ['ceo','대표자'], ['address','주소'], ['bizType','업태'], ['bizItem','종목'], ['tel','전화']];
const COMPANY_SUB_FIELDS = [...COMPANY_FIELDS, ['manager','담당자'], ['bank','은행'], ['account','계좌번호'], ['holder','예금주']];
const _digits = (v) => String(v || '').replace(/\D/g, '');
const fmtBizNo = (v) => { const d = _digits(v); return d.length === 10 ? `${d.slice(0,3)}-${d.slice(3,5)}-${d.slice(5)}` : String(v || '').trim(); };
// 국세청 사업자번호 검증 숫자 — 한 글자 잘못 읽은 것을 걸러냄
const validBizNo = (v) => {
  const d = _digits(v).split('').map(Number);
  if (d.length !== 10) return false;
  const s = [1,3,7,1,3,7,1,3,5].reduce((a, w, i) => a + w * d[i], 0) + Math.floor(d[8] * 5 / 10);
  return (10 - s % 10) % 10 === d[9];
};

// 등록증 글자 → 칸별 값
const parseBizCert = (text) => {
  const t = String(text || '').replace(/^\uFEFF/, '').replace(/[\u00a0\t]+/g, ' ').replace(/：/g, ':').replace(/\r/g, '').split('\n').map(s => s.trim()).filter(Boolean).join('\n');
  const sp = (w) => w.split('').join(' *');   // '성 명'처럼 띄어 쓴 제목도
  const L = {
    no: `(?:${sp('사업자')} *)?${sp('등록번호')}`, corp: sp('법인등록번호'),
    name: `(?:${sp('법인명')} *(?:\\( *${sp('단체명')} *\\))?|${sp('상호')} *(?:\\( *${sp('법인명')} *\\))?)`,
    ceo: `(?:${sp('성명')}|${sp('대표자')})(?: *\\( *${sp('대표자')} *\\)| *\\( *${sp('성명')} *\\))?`,
    open: `${sp('개업')} *(?:${sp('연월일')}|${sp('년월일')}|일)`, birth: sp('생년월일'),
    addr: `${sp('사업장')} *(?:${sp('소재지')}|${sp('주소')})`, head: `${sp('본점')} *${sp('소재지')}`,
    kind: `${sp('사업의')} *${sp('종류')}`, type: sp('업태'), item: sp('종목'),
    etc: `(?:${sp('발급')} *${sp('사유')}|${sp('공동')} *${sp('사업자')}|${sp('사업자')} *${sp('단위')}|${sp('전자세금')}|${sp('주류')} *${sp('판매')}|\\d{4} *년)`,
  };
  const END = `(?=\\n? *(?:${Object.values(L).join('|')})|$)`;
  const pick = (label, multi) => {
    const m = t.match(new RegExp(`${label} *[:;]? *\\n?([\\s\\S]*?)${END}`));
    if (!m) return '';
    const v = multi ? m[1].replace(/\n/g, ' ') : m[1].trim().split('\n')[0];
    return v.replace(/^[\s:;]+|[\s:;]+$/g, '').replace(/ {2,}/g, ' ');
  };
  const no = t.match(/(?:^|[^\d-])(\d{3}) *[-–—] *(\d{2}) *[-–—] *(\d{5})(?!\d)/);
  const out = { bizNo: no ? `${no[1]}-${no[2]}-${no[3]}` : '', name: pick(L.name), ceo: pick(L.ceo), address: pick(L.addr, true), bizType: pick(L.type), bizItem: pick(L.item) };
  if (/^[가-힣]( [가-힣]){1,4}$/.test(out.ceo)) out.ceo = out.ceo.replace(/ /g, '');
  return out;
};

// 구글 드라이브에 문서로 잠깐 바꿔 올려 글자만 받고 바로 지움
const readCertText = async (blob) => {
  await loadGoogleApis();
  const b = '----hbocr' + Math.random().toString(36).slice(2) + Date.now();
  const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: '사업자등록증 글자 읽기 (자동 삭제)', mimeType: 'application/vnd.google-apps.document' })}\r\n--${b}\r\nContent-Type: ${blob.type}\r\n\r\n`, blob, `\r\n--${b}--`]);
  const up = await driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=ko&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
  if (!up.ok) throw new Error('구글 드라이브가 읽지 못했습니다 (HTTP ' + up.status + ')');
  const { id } = await up.json();
  try {
    const r = await driveFetch(`https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=text/plain`);
    if (!r.ok) throw new Error('읽은 글자를 받지 못했습니다 (HTTP ' + r.status + ')');
    return await r.text();
  } finally {
    await driveFetch('https://www.googleapis.com/drive/v3/files/' + id, { method: 'DELETE' }).catch(e => console.warn('[글자 읽기 임시 파일 삭제]', e));
  }
};

// 방금 저장한 업체 — 전체 새로고침이 끝나기 전에 창을 다시 열어도 새 정보가 보이게 1분 동안 기억
const _recentCompany = { client: [], sub: [] };
const recentCompany = (k) => _recentCompany[k].filter(x => Date.now() - x.at < 60000).map(x => x.rec);

/* onPick(kind, 업체) 이 있으면 계약에 넣는 용도, 없으면 업체 관리 용도.
   current: { client, sub } 지금 계약에 들어 있는 이름 */
const CompanyDialog = ({ data, kind = 'client', kinds = ['client', 'sub'], name = '', current = {}, onPick, onSaved, onClose, onUpdated }) => {
  const toast = useToast();
  const editable = canEdit();
  const [saved, setSaved] = useState(() => ({ client: recentCompany('client'), sub: recentCompany('sub') }));   // 방금 저장한 업체 (전체 새로고침은 뒤에서 늦게 옴)
  const listOf = (k) => {
    const src = ((data && (k === 'sub' ? data.subcontractors : data.clients)) || []).filter(v => v && v.name);
    return [...src.filter(v => !saved[k].some(s => s.name === v.name)), ...saved[k]];
  };
  const blank = (nm) => ({ name: nm || '', certPath: '' });
  const find = (k, nm) => listOf(k).find(v => v.name === nm) || listOf(k).find(v => nm && v.name.replace(/\s+/g, '') === String(nm).replace(/\s+/g, ''))
    || (nm && window.findVendorByName(listOf(k), nm));   // '(주)' 만 다르게 적은 이름도 등록 업체로
  const [tab, setTab] = useState(kind);
  const [q, setQ] = useState('');
  const [base, setBase] = useState(() => find(kind, name) || null);
  const [cur, setCur] = useState(() => ({ ...(find(kind, name) || blank(name)) }));
  const [file, setFile] = useState(null);        // 저장 전 등록증 { blob, url }
  const [scan, setScan] = useState(null);        // 읽은 값 { all, auto:{칸:true}, diff:{칸:값} }
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [certUrl, setCertUrl] = useState('');
  const fields = tab === 'sub' ? COMPANY_SUB_FIELDS : COMPANY_FIELDS;
  const list = listOf(tab);
  const val = (o, f) => String((o && o[f]) || '').trim();
  const changed = fields.filter(([f]) => val(cur, f) !== val(base, f)).map(([f]) => f);
  const dirty = !!file || (base ? changed.length > 0 : changed.some(f => f !== 'name'));
  const dropFile = () => { if (file) URL.revokeObjectURL(file.url); setFile(null); setScan(null); setMsg(''); };
  const leave = () => !dirty || window.confirm('저장하지 않은 업체 정보가 있습니다. 버릴까요?');
  const open = (k, v, nm) => { dropFile(); setTab(k); setBase(v || null); setCur({ ...(v || blank(nm)) }); };
  const close = () => { if (!busy && leave()) onClose(); };
  const closeRef = useRef(close); closeRef.current = close;
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeRef.current(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  useEffect(() => {
    let on = true;
    setCertUrl('');
    if (cur.certPath) notePhotoUrls([cur.certPath]).then(u => on && setCertUrl(u[cur.certPath] || '')).catch(() => {});
    return () => { on = false; };
  }, [cur.certPath]);

  // ── 등록증 ──
  const same = (f, a, b) => f === 'bizNo' ? _digits(a) === _digits(b) : String(a).replace(/\s+/g, '') === String(b).replace(/\s+/g, '');
  const applyScan = (all, target) => {
    const next = { ...target }, auto = {}, diff = {};
    Object.entries(all).forEach(([f, v]) => {
      if (!v) return;
      if (!val(target, f)) { next[f] = v; auto[f] = true; }
      else if (!same(f, v, target[f])) diff[f] = v;
    });
    setCur(next); setScan({ all, auto, diff });
  };
  const read = async (blob) => {
    setBusy('read'); setMsg('');
    try {
      const all = parseBizCert(await readCertText(blob));
      if (!Object.values(all).some(Boolean)) { setMsg('등록증에서 글자를 찾지 못했습니다. 직접 적어 주세요'); return; }
      applyScan(all, cur);
    } catch (e) { setMsg('글자를 읽지 못했습니다. 직접 적어도 됩니다 (' + ((e && e.message) || e) + ')'); }
    finally { setBusy(''); }
  };
  const take = async (f) => {
    if (!f || busy) return;
    const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
    try {
      const blob = pdf ? (f.type === 'application/pdf' ? f : new Blob([f], { type: 'application/pdf' })) : await shrinkImage(f, 2200);
      if (blob.size > 10 * 1024 * 1024) throw new Error('10MB보다 큰 파일은 올릴 수 없습니다');
      dropFile();
      setFile({ blob, url: URL.createObjectURL(blob) });
      if (hasDriveToken()) await read(blob);     // 로그인돼 있지 않으면 [글자 읽기]를 눌러 로그인 창을 엶 (팝업 차단 방지)
    } catch (e) { toast?.('등록증을 열지 못했습니다: ' + e.message, 'error'); }
  };
  const fromDrive = async () => {
    startDriveLoginIfNeeded();
    try {
      const r = await pickFromDrive({ mimeTypes: 'application/pdf,image/jpeg,image/png,image/webp', query: '사업자등록증', title: '사업자등록증 선택' });
      await take(new File([r.blob], r.filename, { type: r.mimeType }));
    } catch (e) { if (!/취소/.test(e.message || '')) toast?.('드라이브에서 가져오지 못했습니다: ' + (e.message || e), 'error'); }
  };

  // ── 저장 ──
  const twin = _digits(cur.bizNo).length === 10 && list.find(v => _digits(v.bizNo) === _digits(cur.bizNo) && v.name !== (base && base.name));
  const nameTaken = !base && find(tab, val(cur, 'name'));
  const save = async (pick) => {
    const nm = val(cur, 'name');
    if (!nm) { toast?.('상호를 적어 주세요', 'error'); return; }
    if (nameTaken) { toast?.(`"${nameTaken.name}" 은(는) 이미 등록된 업체입니다. 왼쪽 목록에서 골라 주세요`, 'error'); return; }
    if (dirty || !base) {
      if (twin) { toast?.(`사업자번호가 등록 업체 "${twin.name}" 과(와) 같습니다. 그 업체를 불러오거나 번호를 확인해 주세요`, 'error'); return; }
      if (changed.includes('bizNo') && val(cur, 'bizNo') && !validBizNo(cur.bizNo) && !window.confirm(`사업자번호 ${cur.bizNo} 은(는) 올바른 번호가 아닌 것 같습니다. 그래도 저장할까요?`)) return;
      const over = base ? fields.filter(([f]) => changed.includes(f) && val(base, f)) : [];
      if (over.length && !window.confirm(`등록된 "${nm}" 의 ${over.map(x => x[1]).join(', ')} 을(를) 바꿀까요?\n이 업체를 쓰는 다른 계약에도 바뀐 정보가 나옵니다.`)) return;
    }
    setBusy('save');
    try {
      let rec = cur;
      if (dirty || !base) {
        rec = { ...cur, ...Object.fromEntries(fields.map(([f]) => [f, val(cur, f)])), bizNo: fmtBizNo(cur.bizNo), name: nm };
        if (file) rec.certPath = await uploadStored('cert', file.blob);
        const body = Object.fromEntries([...fields.map(([f]) => f), 'certPath'].map(f => [f, rec[f] || '']));
        await (tab === 'sub' ? apiClient.saveSubcontractor(body) : apiClient.saveClient({ ...body, isNew: !base }));
        setSaved(s => ({ ...s, [tab]: [...s[tab].filter(v => v.name !== nm), rec] }));
        _recentCompany[tab] = [..._recentCompany[tab].filter(x => x.rec.name !== nm), { rec, at: Date.now() }];
        dropFile(); setBase(rec); setCur({ ...rec }); setQ('');
        onSaved?.(rec);
        onUpdated?.();
      }
      if (pick) { await onPick(tab, rec); onClose(); }
      else toast?.(`"${nm}" 업체를 저장했습니다`, 'success');
    } catch (e) { toast?.('저장 실패: ' + (e.message || e), 'error'); }
    finally { setBusy(''); }
  };

  const key = q.replace(/\s/g, '').toLowerCase();
  const found = list.filter(v => (v.name + (v.bizNo || '') + _digits(v.bizNo)).replace(/\s/g, '').toLowerCase().includes(key));
  const pickable = !!onPick && val(cur, 'name') !== String(current[tab] || '').trim();
  const link = file ? file.url : certUrl || (/^https?:/.test(cur.registryUrl || '') ? cur.registryUrl : '');
  const hasCert = !!(file || cur.certPath || link);
  const isImg = file ? file.blob.type !== 'application/pdf' : /\.(jpg|png|webp)$/.test(cur.certPath || '');
  const pic = file ? file.url : certUrl;
  const head = busy === 'read' ? '등록증을 읽는 중입니다…' : msg || (scan ? '등록증을 읽었습니다. 값을 확인해 주세요' : file ? '등록증을 넣었습니다. 저장하면 보관됩니다' : hasCert ? '저장된 사업자등록증이 있습니다' : '저장된 사업자등록증이 없습니다');

  return ReactDOM.createPortal(
    <div className="modal-backdrop no-print" {...backdropClose(close)}>
      <BackClose onClose={() => closeRef.current()}/>
      <div className="modal company" role="dialog" aria-modal="true" aria-label="업체 선택"
        onPaste={e => { const f = editable && Array.from((e.clipboardData && e.clipboardData.files) || []).find(x => /^image\/|pdf$/.test(x.type)); if (f) { e.preventDefault(); e.stopPropagation(); take(f); } }}>
        <div className="modal-head">
          <div className="modal-title">{onPick ? '업체 선택' : '업체 정보'}</div>
          {kinds.length > 1 && <div className="company-tabs">{[['client','거래처'], ['sub','도급업체']].map(([k, t]) => (
            <button type="button" key={k} aria-pressed={tab === k} disabled={!!busy} onClick={() => { if (k !== tab && leave()) { setQ(''); open(k, find(k, current[k]), current[k]); } }}>{t}</button>))}</div>}
          <button type="button" className="modal-close" aria-label="닫기" onClick={close}><Icon name="xCircle" size={16}/></button>
        </div>
        <div className="modal-body company-body">
          <div className="company-list">
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="상호 · 사업자번호로 찾기" aria-label="업체 찾기"/>
            {editable && <button type="button" className="new" disabled={!!busy} onClick={() => { if (leave()) open(tab, null, find(tab, q.trim()) ? '' : q.trim()); }}>신규 추가 {q.trim()}</button>}
            <div className="rows">
              {found.map(v => (
                <button type="button" key={v.name} className={base && base.name === v.name ? 'on' : ''} disabled={!!busy} onClick={() => { if (leave()) open(tab, v); }}>
                  <span><b>{v.name}</b><small>{v.bizNo || '번호 없음'}</small></span><small className={v.certPath || v.registryUrl ? 'has' : ''}>{v.certPath || v.registryUrl ? '등록증 있음' : '등록증 없음'}</small>
                </button>
              ))}
              {!found.length && <span className="cost-hint" style={{margin:0}}>맞는 업체가 없습니다</span>}
            </div>
          </div>
          <div className="company-form">
            <div className="company-cert" onDragOver={e => { if (editable) e.preventDefault(); }} onDrop={e => { if (editable) { e.preventDefault(); take(e.dataTransfer.files[0]); } }}>
              <div className="thumb">{isImg && pic ? <img src={pic} alt="사업자등록증"/> : hasCert ? '사업자 등록증' : '등록증 없음'}</div>
              <div>
                <div role="status"><b>{head}</b></div>
                {editable && <small>사진이나 PDF를 올리면 빈 칸이 자동으로 채워집니다. 캡처는 Ctrl+V로 붙여 넣어도 됩니다.</small>}
                <div className="hstack" style={{flexWrap:'wrap'}}>
                  {editable && <label className={'btn-primary' + (busy ? ' off' : '')}>등록증 올리기 · 촬영<input type="file" accept="image/*,application/pdf" disabled={!!busy} onChange={e => { const f = e.target.files[0]; e.target.value = ''; take(f); }}/></label>}
                  {editable && hasDriveCredentials() && <button type="button" className="btn-ghost" disabled={!!busy} onClick={fromDrive}>드라이브에서 가져오기</button>}
                  {file && !scan && !busy && hasDriveCredentials() && <button type="button" className="btn-ghost" onClick={() => { startDriveLoginIfNeeded(); read(file.blob); }}>글자 읽기 (구글 로그인)</button>}
                  {link && <a className="btn-ghost" href={link} target="_blank" rel="noopener">등록증 보기</a>}
                </div>
              </div>
            </div>
            {twin && <div className="company-twin" role="alert"><span>이 사업자번호는 이미 등록된 <b>{twin.name}</b> 입니다</span><button type="button" className="btn-ghost" disabled={!!busy} onClick={() => { const all = scan && scan.all; setBase(twin); if (all) applyScan(all, twin); else setCur({ ...twin }); }}>그 업체 불러오기</button></div>}
            <div className="company-fields">
              {fields.map(([f, label]) => (
                <label key={f} className={f === 'address' ? 'wide' : ''}>{label}
                  <input value={cur[f] || ''} className={scan && scan.auto[f] ? 'auto' : ''} readOnly={!editable || (f === 'name' && !!base)} disabled={busy === 'save'} aria-label={label}
                    onBlur={() => { if (f === 'bizNo' && editable) setCur(c => ({ ...c, bizNo: fmtBizNo(c.bizNo) })); }}
                    onChange={e => { const v = e.target.value; setCur(c => ({ ...c, [f]: v })); setScan(s => s && { ...s, auto: { ...s.auto, [f]: false } }); }}/>
                  {scan && scan.diff[f] && <span className="diff">등록증에는 {scan.diff[f]}{!(f === 'name' && base) && <button type="button" onClick={() => { const v = scan.diff[f]; setCur(c => ({ ...c, [f]: v })); setScan(s => ({ ...s, auto: { ...s.auto, [f]: true }, diff: { ...s.diff, [f]: '' } })); }}>이 값으로</button>}</span>}
                </label>
              ))}
            </div>
            {base && editable && <small style={{color:'var(--ink-3)'}}>등록된 상호는 계약과 연결되어 있어 여기서 바꿀 수 없습니다.</small>}
          </div>
        </div>
        <div className="modal-foot">
          <span className="company-warn">{scan && Object.values(scan.auto).some(Boolean) ? '노란 칸은 등록증에서 읽은 값입니다. 숫자를 꼭 확인하세요' : ''}</span>
          {!editable ? <button type="button" className="btn-ghost" onClick={close}>닫기</button> : <>
            {pickable && dirty && <button type="button" className="btn-ghost" disabled={!!busy} onClick={() => save(false)}>업체만 저장</button>}
            <button type="button" className="btn-primary" disabled={!!busy || !val(cur, 'name') || (!pickable && !dirty && !!base)} onClick={() => save(pickable)}>
              {busy === 'save' ? '저장 중…' : !pickable ? (base ? '저장' : '신규 저장') : !base ? '신규 저장하고 계약에 넣기' : dirty ? '저장하고 계약에 넣기' : '이 계약에 넣기'}</button></>}
        </div>
      </div>
    </div>, document.body);
};

Object.assign(window, { CompanyDialog, parseBizCert, validBizNo });
