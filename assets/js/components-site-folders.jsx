/* ═══════════════════════════════════════════════════════════════
   현장 폴더 카드 + 파일 미리보기 모달
   - Drive 폴더 자동 연동 UI (1단계 목업)
   - 프로젝트 폴더 + 5개 카테고리 최신 파일 표시
═══════════════════════════════════════════════════════════════ */

// ─── gapi 에러 객체에서 사람이 읽을 수 있는 메시지 추출 ───
// gapi 에러 예시:
//   { result: { error: { code, message, errors:[{reason,message}] } }, body, status }
// GIS OAuth 에러 예시:
//   { error: 'popup_closed', error_description: '...' }
function extractDriveError(e) {
  if (!e) return '알 수 없는 오류';
  if (typeof e === 'string') return e;

  // 1) 우리가 던진 Error 객체
  if (e.message && typeof e.message === 'string' && !e.message.includes('[object Object]')) {
    // gapi 에러 내부 정보가 있으면 병기
    const inner = e.result?.error?.message || e.body;
    if (inner && !e.message.includes(inner)) return `${e.message} (${inner})`;
    return e.message;
  }
  // 1-b) message가 있지만 [object Object]로 오염됐다면 다른 경로로 fallback

  // 2) gapi.client 예외 (result.error.message)
  const apiMsg = e.result?.error?.message;
  if (apiMsg) {
    const reasons = (e.result.error.errors || []).map(x => x.reason).filter(Boolean).join(', ');
    const code = e.result.error.code || e.status;
    return `${apiMsg}${reasons ? ` [${reasons}]` : ''}${code ? ` (HTTP ${code})` : ''}`;
  }

  // 3) body JSON 파싱
  if (typeof e.body === 'string') {
    try {
      const parsed = JSON.parse(e.body);
      if (parsed?.error?.message) return `${parsed.error.message} (HTTP ${e.status || '?'})`;
    } catch { /* body가 JSON이 아니면 그대로 */ }
    if (e.body) return `${e.body.slice(0, 200)} (HTTP ${e.status || '?'})`;
  }

  // 4) GIS OAuth 에러
  if (e.error) {
    const desc = e.error_description || e.details;
    return `OAuth 에러: ${e.error}${desc ? ' — ' + desc : ''}`;
  }

  // 5) HTTP 상태만 있는 경우
  if (e.status) return `HTTP ${e.status} ${e.statusText || ''}`.trim();

  // 6) 최후의 수단: JSON stringify
  try {
    const s = JSON.stringify(e, Object.getOwnPropertyNames(e));
    if (s && s !== '{}') return s.slice(0, 400);
  } catch { /* stringify 불가 객체 */ }

  return '알 수 없는 오류 (콘솔 확인)';
}


// ─── 파일 미리보기 모달 ───
const FilePreviewModal = ({ open, file, onClose }) => {
  const [linkCopied, setLinkCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLinkCopied(false);
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !file) return null;

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(file.url || ''); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = file.url || '';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch {}
      document.body.removeChild(ta);
    }
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 1600);
  };

  const canPreview = isPreviewableMimeType(file.mimeType);
  const isImage = file.mimeType && file.mimeType.startsWith('image/');
  const isPdf = file.mimeType === 'application/pdf';

  return (
    <div className="modal-backdrop" {...backdropClose(onClose)}>
      <BackClose onClose={onClose}/>
      <div className="modal modal-wide" style={{maxWidth:900, maxHeight:'90vh', display:'flex', flexDirection:'column'}}>
        {/* 헤드 */}
        <div className="modal-head">
          <div style={{minWidth:0, flex:1}}>
            <div className="modal-title" style={{display:'flex',alignItems:'center',gap:8,minWidth:0}}>
              <span style={{fontSize:16, flexShrink:0}}>{fileTypeIcon(file.mimeType)}</span>
              <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{file.name}</span>
            </div>
            <div className="modal-sub">
              {fmtFileSize(file.size)}{file.size ? ' · ' : ''}수정 {fmtRelativeTime(file.modifiedTime)}
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="닫기">
            <Icon name="x" size={16}/>
          </button>
        </div>

        {/* 바디 - 미리보기 */}
        <div style={{flex:1, minHeight:400, background:'#F5F5F0', overflow:'hidden', position:'relative'}}>
          {canPreview && file.previewUrl ? (
            isImage ? (
              <div style={{width:'100%', height:'100%', minHeight:400, display:'flex', alignItems:'center', justifyContent:'center', padding:20}}>
                <img
                  src={file.previewUrl}
                  alt={file.name}
                  style={{maxWidth:'100%', maxHeight:'70vh', objectFit:'contain', boxShadow:'0 4px 20px rgba(0,0,0,0.15)'}}
                  onError={e => { e.currentTarget.style.display='none'; }}
                />
              </div>
            ) : (
              <iframe
                src={file.previewUrl}
                style={{width:'100%', height:'70vh', border:0, display:'block'}}
                title={file.name}
                allow="autoplay"
              />
            )
          ) : (
            <div style={{
              display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center',
              minHeight:400, padding:'40px 20px', color:'var(--ink-3)',
            }}>
              <div style={{fontSize:64, marginBottom:16, opacity:0.6}}>{fileTypeIcon(file.mimeType)}</div>
              <div style={{fontSize:14, marginBottom:8, fontWeight:600, color:'var(--ink-2)'}}>미리보기 지원 안 함</div>
              <div style={{fontSize:12, color:'var(--ink-3)', textAlign:'center', maxWidth:360, lineHeight:1.5}}>
                이 파일 형식은 브라우저에서 바로 볼 수 없습니다.<br/>
                아래 [원본 열기] 버튼으로 Drive 에서 여세요.
              </div>
            </div>
          )}
        </div>

        {/* 푸터 */}
        <div className="modal-foot" style={{justifyContent:'space-between', gap:12, padding:'12px 22px', flexShrink:0}}>
          <div style={{fontSize:11, color:'var(--ink-3)', display:'flex', alignItems:'center', gap:6, minWidth:0, flex:1}}>
            <Icon name="external" size={11}/>
            <span style={{overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', fontFamily:'ui-monospace,Menlo,monospace'}}>
              {file.url}
            </span>
          </div>
          <div style={{display:'flex', gap:8, flexShrink:0}}>
            <button
              onClick={copyLink}
              style={{
                padding:'8px 14px', fontSize:12, fontWeight:600,
                background: linkCopied ? '#22A96A' : '#fff',
                color: linkCopied ? '#fff' : 'var(--ink-2)',
                border: '1px solid ' + (linkCopied ? '#22A96A' : 'var(--line)'),
                borderRadius:6, cursor:'pointer',
                display:'inline-flex', alignItems:'center', gap:5,
                transition:'all .12s',
              }}>
              {linkCopied ? (
                <><Icon name="check" size={11} stroke={2.4}/>복사됨</>
              ) : (
                <>🔗 링크 복사</>
              )}
            </button>
            <a
              href={file.url}
              target="_blank" rel="noreferrer"
              style={{
                padding:'8px 14px', fontSize:12, fontWeight:700,
                background:'#22A96A', color:'#fff',
                border:0, borderRadius:6, cursor:'pointer',
                display:'inline-flex', alignItems:'center', gap:5,
                textDecoration:'none',
              }}>
              <Icon name="external" size={11}/>
              원본 열기
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};

// ─── 폴더 이름 변경 · 삭제 · 선택 (v3.63) ───
const FolderActionBtn = ({ kind, label, onClick, disabled }) => (
  <button type="button" className={'sf-act no-print' + (kind === 'trash' ? ' danger' : '')} aria-label={label} title={label}
    onClick={onClick} disabled={disabled}>
    {kind === 'trash' ? (
      <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>
    ) : <Icon name="edit" size={12}/>}
  </button>
);

const FolderRenameForm = ({ label, initial, note, busy, onSave, onCancel }) => {
  const [name, setName] = useState(initial);
  const value = name.trim();
  const save = () => { if (!busy && value) value === initial.trim() ? onCancel() : onSave(value); };
  return (
    <div className="sf-panel no-print">
      <label>{label}
        <input type="text" value={name} maxLength={150} autoFocus disabled={busy}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;   // 한글 조합 중 Enter 무시
            if (e.key === 'Enter') { e.preventDefault(); save(); }
            if (e.key === 'Escape') { e.stopPropagation(); if (!busy) onCancel(); }
          }}/>
      </label>
      <div className="sf-panel-foot">
        <span>{note || 'Drive 폴더 이름도 함께 바뀝니다.'}</span>
        <button type="button" className="sf-btn" onClick={onCancel} disabled={busy}>취소</button>
        <button type="button" className="sf-btn primary" onClick={save} disabled={busy || !value}>{busy ? '저장 중…' : '이름 저장'}</button>
      </div>
    </div>
  );
};

// 열릴 때 Drive 에서 안쪽 폴더까지 개수를 세고, 다 센 뒤에만 삭제할 수 있음
const FolderDeleteConfirm = ({ folder, isProject, sharedCount, busy, onDelete, onCancel }) => {
  const [info, setInfo] = useState(null);
  const [failed, setFailed] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [tryNo, setTryNo] = useState(0);
  useEffect(() => {
    let live = true;
    setInfo(null); setFailed('');
    countSiteFolderContents(folder.id)
      .then(x => { if (live) setInfo(x); })
      .catch(e => { if (live) setFailed(extractDriveError(e)); });
    return () => { live = false; };
  }, [folder.id, tryNo]);

  const empty = info && !info.files && !info.folders;
  const inside = info ? [info.folders ? `하위 폴더 ${info.folders}개` : '', info.files ? `파일 ${info.files}개` : ''].filter(Boolean).join('와 ') : '';
  const title = isProject ? '프로젝트 폴더 전체를 삭제할까요?'
    : !info ? '폴더 안을 확인하는 중…'
    : empty ? '빈 폴더입니다. 삭제할까요?' : `${inside}가 들어 있습니다. 폴더째 삭제할까요?`;
  return (
    <div className="sf-panel danger no-print" role="alertdialog" aria-label="폴더 삭제 확인">
      <div>
        <b>{failed ? '폴더 안을 확인하지 못했습니다' : title}</b>
        <p>
          {failed ? failed : isProject
            ? (!info ? '폴더 안을 확인하는 중…' : empty ? '빈 폴더입니다. ' : `${inside}가 모두 함께 삭제됩니다. `)
            : ''}
          {!failed && info && 'Drive 휴지통으로 갑니다. 30일 안에는 복원할 수 있습니다.'}
        </p>
        {isProject && sharedCount > 0 && <p><b>이름이 같은 다른 계약 {sharedCount}건도 이 폴더를 함께 쓰고 있습니다.</b></p>}
      </div>
      {isProject && info && (
        <label className="sf-agree">
          <input type="checkbox" checked={agreed} disabled={busy} onChange={e => setAgreed(e.target.checked)}/>
          {empty ? '프로젝트 폴더를 삭제하는 것을 확인했습니다' : '안에 있는 내용까지 함께 삭제되는 것을 확인했습니다'}
        </label>
      )}
      <div className="sf-panel-foot">
        <span/>
        <button type="button" className="sf-btn" onClick={onCancel} disabled={busy}>취소</button>
        {failed
          ? <button type="button" className="sf-btn" onClick={() => setTryNo(n => n + 1)}>다시 확인</button>
          : <button type="button" className="sf-btn del" onClick={onDelete} disabled={busy || !info || (isProject && !agreed)}>
              {busy ? '삭제 중…' : isProject ? '전체 삭제' : info && info.files ? `파일 ${info.files}개와 함께 삭제` : '삭제'}
            </button>}
      </div>
    </div>
  );
};

const FolderChecks = ({ items, picked, onToggle, disabled, grid }) => (
  <div className={'sf-checks' + (grid ? ' grid' : '')}>
    {items.map(c => (
      <label key={c.key} className={picked.has(c.key) ? 'on' : ''}>
        <input type="checkbox" checked={picked.has(c.key)} disabled={disabled} onChange={() => onToggle(c.key)}/>
        <span aria-hidden="true">{c.icon}</span>{c.name}
      </label>
    ))}
  </div>
);

// ─── 개별 카테고리 로우 ───
// ※ 지출품의서의 CategoryRow 와 이름이 겹치면(전역 공유) 이 카드가 지출 행으로 그려지므로 고유 이름 사용
const SiteFolderRow = ({ category, state, onPreview, canManage, action, busy, onAction, onRename, onDelete }) => {
  const { folder, latestFile, fileCount } = state;
  const hasFolder = !!folder;
  const hasFile = !!latestFile;

  const copyFileLink = async (e, file) => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(file.url); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = file.url;
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch {}
      document.body.removeChild(ta);
    }
    // 짧은 피드백
    const btn = e.currentTarget;
    const orig = btn.innerHTML;
    btn.innerHTML = '<span style="font-size:11px;color:#22A96A">✓</span>';
    setTimeout(() => { btn.innerHTML = orig; }, 1200);
  };

  return (
    <div style={{
      padding: hasFile ? '10px 12px' : '8px 12px',
      background:'#fff',
      border:'1px solid var(--line)',
      borderRadius:8,
      transition:'border-color .12s',
    }}>
      {/* 카테고리 헤더 */}
      <div style={{
        display:'flex', alignItems:'center', gap:8, marginBottom: hasFile || hasFolder ? 8 : 0,
      }}>
        <span style={{fontSize:15, lineHeight:1, flexShrink:0}}>{category.icon}</span>
        <span style={{fontSize:12.5, fontWeight:700, color:'var(--ink-1)', flex:1, letterSpacing:'-0.01em'}}>
          {hasFolder ? folder.name : category.name}
          {hasFolder && folder.name.trim() !== category.name && (
            <span style={{marginLeft:6, fontSize:10.5, fontWeight:500, color:'var(--ink-3)'}}>기본 이름: {category.name}</span>
          )}
        </span>
        {hasFolder && (
          <>
            {fileCount > 0 && (
              <span style={{
                fontSize:10, color:'var(--ink-3)', fontWeight:600,
                background:'var(--surface-2)', padding:'2px 6px', borderRadius:10,
                border:'1px solid var(--line)',
              }}>{fileCount}</span>
            )}
            {canManage && <FolderActionBtn kind="edit" label={`${folder.name} 폴더 이름 변경`} disabled={busy} onClick={() => onAction('rename')}/>}
            <a
              href={folder.url} target="_blank" rel="noreferrer"
              title="폴더 열기" aria-label={`${folder.name} 폴더 열기`} className="sf-act">
              <Icon name="external" size={11}/>
            </a>
            {canManage && <FolderActionBtn kind="trash" label={`${folder.name} 폴더 삭제`} disabled={busy} onClick={() => onAction('delete')}/>}
          </>
        )}
      </div>

      {hasFolder && action === 'rename' && (
        <FolderRenameForm label="폴더 이름" initial={folder.name} busy={busy} onSave={onRename} onCancel={() => onAction(null)}/>
      )}
      {hasFolder && action === 'delete' && (
        <FolderDeleteConfirm folder={folder} busy={busy} onDelete={onDelete} onCancel={() => onAction(null)}/>
      )}

      {/* 최신 파일 or 폴더 없음 상태 */}
      {hasFile ? (
        <div
          style={{
            display:'flex', alignItems:'center', gap:8,
            padding:'8px 10px',
            background:'var(--surface-2)',
            border:'1px solid var(--line)',
            borderRadius:6,
          }}>
          <span style={{fontSize:14, lineHeight:1, flexShrink:0}}>
            {fileTypeIcon(latestFile.mimeType)}
          </span>
          <div style={{flex:1, minWidth:0}}>
            <div style={{
              fontSize:12, fontWeight:600, color:'var(--ink-1)',
              overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap',
            }} title={latestFile.name}>
              {latestFile.name}
            </div>
            <div style={{fontSize:10.5, color:'var(--ink-3)', marginTop:1}}>
              {fmtRelativeTime(latestFile.modifiedTime)}
              {latestFile.size ? ' · ' + fmtFileSize(latestFile.size) : ''}
              <span style={{marginLeft:6, color:'var(--ink-4)'}}>· 최신</span>
            </div>
          </div>
          <div style={{display:'flex', gap:4, flexShrink:0}}>
            <button
              onClick={() => onPreview(latestFile)}
              title="미리보기"
              style={{
                width:26, height:26, padding:0,
                border:'1px solid var(--line)', background:'#fff',
                borderRadius:5, cursor:'pointer',
                display:'inline-flex', alignItems:'center', justifyContent:'center',
                color:'var(--ink-2)',
              }}>
              <Icon name="eye" size={12}/>
            </button>
            <button
              onClick={(e) => copyFileLink(e, latestFile)}
              title="링크 복사"
              style={{
                width:26, height:26, padding:0,
                border:'1px solid var(--line)', background:'#fff',
                borderRadius:5, cursor:'pointer',
                display:'inline-flex', alignItems:'center', justifyContent:'center',
                color:'var(--ink-2)', fontSize:12,
              }}>
              🔗
            </button>
          </div>
        </div>
      ) : (
        // 폴더는 있는데 파일이 없음
        <div style={{
          padding:'8px 10px', fontSize:11.5, color:'var(--ink-3)',
          background:'var(--surface-2)', border:'1px dashed var(--line-2)',
          borderRadius:6, textAlign:'center',
        }}>
          파일 없음 · <a href={folder.url} target="_blank" rel="noreferrer"
            style={{color:'#1a5490', textDecoration:'none', fontWeight:600}}>
            폴더 열기 ↗
          </a>
        </div>
      )}
    </div>
  );
};

// ─── 메인 카드 ───
const SiteFoldersCard = ({ contract, contracts }) => {
  // mode: 'live' (Drive 실연동) | 'mock' (자격 증명 없을 때 목업)
  const [mode, setMode] = useState(() => hasDriveCredentials() ? 'live' : 'mock');
  const [state, setState] = useState(() =>
    hasDriveCredentials()
      ? { projectFolder: null, categories: {}, _pending: true, _cached: false }
      : getMockSiteFolders(contract)
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [needConnect, setNeedConnect] = useState(false);
  const [creating, setCreating] = useState(false);            // 생성·이름 변경·삭제 진행 중
  const [picked, setPicked] = useState(() => new Set());      // 만들려고 체크한 하위 폴더
  const [action, setAction] = useState(null);                 // { type:'rename'|'delete', target:'project'|카테고리 key }
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem('hb.siteFolders.folded') === '1'; } catch { return false; } });
  const toggleFold = () => {
    setFolded(!folded);
    try { localStorage.setItem('hb.siteFolders.folded', folded ? '0' : '1'); } catch {}   // 이 브라우저에 기억
  };
  const noRef = useRef(contract?.no);
  noRef.current = contract?.no;                               // 다른 계약으로 넘어간 뒤 온 응답은 버림
  const [previewFile, setPreviewFile] = useState(null);
  const toast = window.useToast ? window.useToast() : null;

  const projectFolderName = useMemo(
    () => buildProjectFolderName(contract),
    [contract?.no, contract?.projectName, contract?.contractDate]
  );

  // ─── 실연동: Drive 조회 ───
  // interactive=false : 화면 진입 시 자동 조회 (Google 로그인 창을 띄우지 않음)
  const loadFromDrive = useCallback(async (force, interactive = true) => {
    if (!contract?.no) return;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchSiteFoldersFromDrive(contract, { force: !!force, interactive });
      if (noRef.current !== contract.no) return;
      setNeedConnect(false);
      setState({ ...data, _pending: false });
    } catch (e) {
      if (noRef.current !== contract.no) return;
      if (e && e.needConnect) {
        setNeedConnect(true);
        setState(s => ({ ...s, _pending: false }));
        return;
      }
      const msg = extractDriveError(e);
      setError(msg);
      // 콘솔에 원본도 남김 (개발자용)
      // eslint-disable-next-line no-console
      console.error('[SiteFolders] Drive 조회 실패', e);
      // 실패 시 빈 상태
      setState({
        projectFolder: null,
        categories: SITE_CATEGORIES.reduce((acc, c) => {
          acc[c.key] = { folder: null, latestFile: null, fileCount: 0 };
          return acc;
        }, {}),
        _pending: false,
      });
    } finally {
      if (noRef.current === contract.no) setLoading(false);
    }
  }, [contract?.no, contract?.projectName, contract?.contractDate]);

  // 계약 바뀔 때마다 재조회
  useEffect(() => {
    setPicked(new Set());
    setAction(null);
    if (mode === 'live') {
      // 지난번 조회 결과가 있으면 먼저 보여 주고 (빈 화면 대기 없음) 뒤에서 새로 조회
      const stale = typeof peekFoldersCache === 'function' ? peekFoldersCache(contract?.no) : null;
      setState(stale ? { ...stale, _pending: false } : { projectFolder: null, categories: {}, _pending: true });
      loadFromDrive(false, false);
    } else {
      setState(getMockSiteFolders(contract));
    }
  }, [contract?.no, mode, loadFromDrive]);

  // 자격 증명 변경 감지 (설정 저장 시 storage 이벤트로도 좋지만, 카드 focus 시 재확인)
  useEffect(() => {
    const check = () => {
      const hasCreds = hasDriveCredentials();
      setMode(prev => {
        const next = hasCreds ? 'live' : 'mock';
        if (next !== prev) return next;
        return prev;
      });
    };
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);

  // 같은 이름(계약월+프로젝트명)이라 이 프로젝트 폴더를 함께 쓰는 다른 계약
  const sharedNos = useMemo(() => projectFolderName
    ? (contracts || []).filter(o => o.no !== contract?.no && buildProjectFolderName(o) === projectFolderName).map(o => o.no)
    : [], [contracts, contract?.no, projectFolderName]);

  const mayEdit = mode === 'live' && (typeof canEdit !== 'function' || canEdit());
  const mayDeleteProject = mode === 'live' && typeof isAdmin === 'function' && isAdmin();
  const missingCats = SITE_CATEGORIES.filter(c => !state.categories?.[c.key]?.folder);
  const pickedKeys = missingCats.filter(c => picked.has(c.key)).map(c => c.key);
  const togglePick = (key) => setPicked(prev => {
    const next = new Set(prev);
    next.has(key) ? next.delete(key) : next.add(key);
    return next;
  });
  const openAction = (target, type) => setAction(type ? { type, target } : null);
  const actionOf = (target) => action?.target === target ? action.type : null;

  // 생성·이름 변경·삭제 공통: 진행 표시 → 실행 → 알림 → Drive 에서 다시 불러오기
  const runFolderJob = async (job, doneText, failText) => {
    setCreating(true);
    let ok = false;
    try {
      await job();
      ok = true;
      toast?.(doneText, 'success');
    } catch (e) {
      console.error('[SiteFolders] ' + failText, e);
      toast?.(`${failText}: ` + extractDriveError(e), 'error');
    }
    if (noRef.current === contract.no) {
      if (ok) { setAction(null); setPicked(new Set()); }
      await loadFromDrive(true);
    }
    setCreating(false);
  };

  const handleCreate = () => {
    if (mode !== 'live') {
      toast?.('설정 화면에서 Google Drive API Key와 Client ID를 먼저 등록하세요', 'error');
      return;
    }
    const names = SITE_CATEGORIES.filter(c => pickedKeys.includes(c.key)).map(c => c.name).join(', ');
    runFolderJob(() => createSiteFolders(contract, pickedKeys),
      names ? `${names} 폴더를 만들었습니다` : '프로젝트 폴더를 만들었습니다', '폴더 생성 실패');
  };
  const handleRename = (target, folder, name) => runFolderJob(
    () => renameSiteFolder(contract, target, folder.id, name, target === 'project' ? sharedNos : []),
    `폴더 이름을 '${name}'(으)로 바꿨습니다`, '이름 변경 실패');
  const handleDelete = (target, folder) => runFolderJob(
    () => trashSiteFolder(contract, target, folder.id),
    `'${folder.name}' 폴더를 Drive 휴지통으로 옮겼습니다`, '폴더 삭제 실패');

  const handleRefresh = () => {
    if (mode === 'live') loadFromDrive(true);
    else setState(getMockSiteFolders(contract));
  };

  const isMock = mode === 'mock';
  const isPending = state._pending && mode === 'live';
  // 닫았을 때 제목 아래 한 줄 요약
  const madeCats = SITE_CATEGORIES.filter(c => state.categories?.[c.key]?.folder);
  const foldSummary = isPending ? '불러오는 중…' : needConnect ? 'Google Drive 연결 필요' : error ? '불러오지 못했습니다'
    : !state.projectFolder ? '프로젝트 폴더 없음'
    : `하위 폴더 ${madeCats.length}개 · 파일 ${madeCats.reduce((n, c) => n + (state.categories[c.key].fileCount || 0), 0)}개`;

  return (
    <div className="card">
      {/* 카드 헤더 */}
      <div style={{
        display:'flex', alignItems:'center', justifyContent:'space-between',
        ...(folded ? {} : { marginBottom:12, paddingBottom:10, borderBottom:'1px solid var(--line)' }),
      }}>
        <div>
          <div style={{fontSize:14, fontWeight:700, color:'var(--ink-1)', display:'flex', alignItems:'center', gap:6}}>
            <span style={{fontSize:15}}>📁</span>
            현장 자료 폴더
            {isMock ? (
              <span style={{
                fontSize:9.5, fontWeight:700, color:'var(--bronze-800)',
                background:'var(--bronze-50)', border:'1px solid #ECD9AE',
                padding:'1px 6px', borderRadius:3, letterSpacing:'0.05em', marginLeft:2,
              }} title="Drive 자격 증명이 없어 목업 데이터로 표시 중입니다. 설정에서 API Key/Client ID를 등록하세요.">
                MOCK
              </span>
            ) : loading ? (
              <span style={{
                fontSize:9.5, fontWeight:700, color:'#1a5490',
                background:'#EEF4F8', border:'1px solid #C8DBE5',
                padding:'1px 6px', borderRadius:3, letterSpacing:'0.05em', marginLeft:2,
              }}>동기화 중…</span>
            ) : (
              <span style={{
                fontSize:9.5, fontWeight:700, color:'var(--green-800)',
                background:'var(--green-50)', border:'1px solid #C9DFD1',
                padding:'1px 6px', borderRadius:3, letterSpacing:'0.05em', marginLeft:2,
              }} title="Google Drive 실시간 연동">LIVE</span>
            )}
          </div>
          <div style={{fontSize:11, color:'var(--ink-3)', marginTop:2}}>
            {folded ? foldSummary : 'Google Drive · 폴더 자동 연동'}
          </div>
        </div>
        <div style={{display:'flex', gap:4}}>
          {!isMock && (
            <button
              onClick={handleRefresh}
              disabled={loading}
              className="no-print"
              title="Drive에서 다시 불러오기"
              style={{
                width:26, height:26, padding:0,
                border:'1px solid var(--line)', background:'#fff',
                borderRadius:5, cursor:loading?'wait':'pointer',
                display:'inline-flex', alignItems:'center', justifyContent:'center',
                color:'var(--ink-3)',
              }}>
              <span style={{
                display:'inline-block',
                animation: loading ? 'spin 1s linear infinite' : 'none',
                fontSize:12, lineHeight:1,
              }}>↻</span>
            </button>
          )}
          <a
            href={DRIVE_ROOT_FOLDER_URL} target="_blank" rel="noreferrer"
            className="no-print"
            style={{
              padding:'5px 10px', fontSize:11, fontWeight:600,
              background:'#fff', color:'var(--ink-3)',
              border:'1px solid var(--line)', borderRadius:5,
              textDecoration:'none', display:'inline-flex', alignItems:'center', gap:4,
            }} title="Drive 최상위 '현장관리 자료' 폴더 열기">
            <Icon name="external" size={10}/>
            루트
          </a>
          <button type="button" className="sf-btn no-print" onClick={toggleFold} aria-expanded={!folded}
            style={{height:26, padding:'0 10px', fontSize:11, borderRadius:5}} title={folded ? '현장 자료 폴더 펼치기' : '현장 자료 폴더 접기'}>
            {folded ? '열기 ▼' : '닫기 ▲'}
          </button>
        </div>
      </div>

      {/* 접었을 때: 만들어진 폴더 이름만 (누르면 Drive 폴더 열기) */}
      {folded && !isPending && !needConnect && !error && state.projectFolder && (
        <div className="sf-folded">
          <a href={state.projectFolder.url} target="_blank" rel="noreferrer" title={state.projectFolder.name}>📂 <b>{state.projectFolder.name}</b></a>
          {madeCats.length > 0 && (
            <div>
              {madeCats.map(c => {
                const { folder, fileCount } = state.categories[c.key];
                return (
                  <a key={c.key} href={folder.url} target="_blank" rel="noreferrer" title={`${folder.name} 폴더 열기`}>
                    <span aria-hidden="true">{c.icon}</span>{folder.name}{fileCount > 0 && <em>{fileCount}</em>}
                  </a>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!folded && (<>
      {/* Drive 연결 안내 (자동으로 로그인 창을 띄우지 않음) */}
      {needConnect && !isMock && !loading && (
        <div className="no-print" style={{
          padding:'10px 12px', marginBottom:12, background:'#EEF4F8', border:'1px solid #C8DBE5',
          borderRadius:6, fontSize:12, color:'#1a4a70', display:'flex', alignItems:'center', gap:10, flexWrap:'wrap',
        }}>
          <span style={{flex:1, minWidth:180}}>Google Drive 폴더를 보려면 한 번 연결해 주세요. (약 1시간 유지)</span>
          <button onClick={() => loadFromDrive(false, true)}
            style={{padding:'5px 12px', fontSize:12, fontWeight:700, background:'#fff', color:'#1a4a70', border:'1px solid #C8DBE5', borderRadius:5, cursor:'pointer'}}>
            Google Drive 연결
          </button>
        </div>
      )}

      {/* 에러 배너 */}
      {error && !isMock && (() => {
        // 에러 패턴 매칭 → 원인별 대응 안내
        const errLow = String(error).toLowerCase();
        let hint = null;
        if (/idpiframe|not a valid origin|invalid_client|origin.*not/i.test(errLow)) {
          hint = `OAuth Client ID 설정에서 "승인된 JavaScript 원본"에 현재 접속 주소(${window.location.origin})를 추가하고 몇 분 후 다시 시도하세요. Google 설정 변경은 반영에 5분 정도 걸릴 수 있습니다.`;
        } else if (/access[_ ]?denied|test user|not authorized/i.test(errLow)) {
          hint = 'OAuth 동의 화면 → 테스트 사용자 목록에 로그인한 Google 계정을 추가한 뒤 다시 시도하세요.';
        } else if (/popup[_ ]?closed|popup blocked|팝업/i.test(errLow)) {
          hint = '브라우저 주소창 옆 팝업 차단 아이콘을 눌러 이 사이트를 허용한 뒤 재시도하세요.';
        } else if (/immediate_failed/i.test(errLow)) {
          hint = '자동 로그인에 실패했습니다. 재시도 버튼을 눌러 팝업으로 로그인하세요.';
        } else if (/403|forbidden/i.test(String(error))) {
          hint = 'Google Drive API가 활성화되지 않았거나 권한이 부족합니다. Cloud Console에서 Drive API를 사용 설정하세요.';
        } else if (/api key|invalid.*key|400.*invalid/i.test(errLow)) {
          hint = 'API Key가 잘못되었거나 Drive API가 활성화되지 않았습니다. Cloud Console에서 확인하세요.';
        } else if (/network|failed to fetch|net::/i.test(errLow)) {
          hint = '네트워크 문제입니다. 인터넷 연결을 확인하고 재시도하세요.';
        } else if (/자격 증명|credentials|not set|not configured/i.test(errLow)) {
          hint = '설정 화면에서 API Key와 Client ID를 다시 확인하세요.';
        } else if (/oauth 실패|oauth 에러/i.test(errLow)) {
          hint = 'OAuth 토큰 요청이 실패했습니다. 위 원본 에러 코드를 확인하고 Cloud Console 설정을 점검하세요.';
        }

        return (
          <div style={{
            padding:'10px 12px', marginBottom:12,
            background:'#FCE9E4', border:'1px solid #F0BFB4',
            borderRadius:6, fontSize:11.5, color:'#7A2A1E',
            display:'flex', alignItems:'start', gap:8, lineHeight:1.5,
          }}>
            <span style={{fontSize:14, lineHeight:1, flexShrink:0}}>⚠️</span>
            <div style={{flex:1, minWidth:0}}>
              <b>Drive 연동 실패</b>
              <div style={{
                fontSize:10.5, opacity:0.9, marginTop:3,
                fontFamily:'ui-monospace,Menlo,monospace',
                wordBreak:'break-word', whiteSpace:'pre-wrap',
                background:'rgba(255,255,255,0.5)',
                padding:'4px 6px', borderRadius:3,
                border:'1px solid rgba(240,191,180,0.5)',
              }}>{error}</div>
              {hint && (
                <div style={{
                  fontSize:11, marginTop:6, padding:'6px 8px',
                  background:'#FFF6E7', border:'1px solid #F0D9A0',
                  borderRadius:4, color:'#7A5A1E',
                  display:'flex', gap:6, alignItems:'start',
                }}>
                  <span>💡</span>
                  <span>{hint}</span>
                </div>
              )}
              <div style={{fontSize:10, marginTop:4, opacity:0.7}}>
                브라우저 개발자 도구 (F12) → Console 탭에서 원본 에러도 확인할 수 있습니다.
              </div>
            </div>
            <button
              onClick={handleRefresh}
              style={{padding:'2px 8px', fontSize:10, fontWeight:600, background:'#fff', color:'#7A2A1E', border:'1px solid #F0BFB4', borderRadius:4, cursor:'pointer', flexShrink:0}}>
              재시도
            </button>
          </div>
        );
      })()}

      {/* 초기 로딩 스켈레톤 */}
      {isPending && !error && (
        <div style={{padding:'30px 12px', textAlign:'center', color:'var(--ink-3)', fontSize:12}}>
          <div style={{fontSize:24, marginBottom:8, animation:'spin 1s linear infinite', display:'inline-block'}}>↻</div>
          <div>Google Drive 에서 폴더 정보를 불러오는 중…</div>
          <div style={{fontSize:10.5, marginTop:4, opacity:0.7}}>최초 1회 인증 팝업이 표시될 수 있습니다</div>
        </div>
      )}

      {/* 프로젝트 폴더 상태 (Drive 연결 전·조회 실패 때는 숨김) */}
      {!isPending && !needConnect && !error && (state.projectFolder ? (
        <>
          <div className="sf-project">
            <span style={{fontSize:16, lineHeight:1}}>📂</span>
            <div style={{flex:1, minWidth:0}}>
              <div style={{fontSize:11, color:'var(--green-700)', fontWeight:600, marginBottom:1}}>프로젝트 폴더</div>
              <a href={state.projectFolder.url} target="_blank" rel="noreferrer" title={state.projectFolder.name}>
                {state.projectFolder.name}
              </a>
            </div>
            {mayEdit && <FolderActionBtn kind="edit" label="프로젝트 폴더 이름 변경" disabled={creating} onClick={() => openAction('project', 'rename')}/>}
            <a className="sf-act no-print" href={state.projectFolder.url} target="_blank" rel="noreferrer" title="프로젝트 폴더 열기" aria-label="프로젝트 폴더 열기">
              <Icon name="external" size={12}/>
            </a>
            {mayDeleteProject && <FolderActionBtn kind="trash" label="프로젝트 폴더 전체 삭제" disabled={creating} onClick={() => openAction('project', 'delete')}/>}
          </div>
          {actionOf('project') === 'rename' && (
            <FolderRenameForm label="프로젝트 폴더 이름" initial={state.projectFolder.name} busy={creating}
              note={sharedNos.length ? `이름이 같은 다른 계약 ${sharedNos.length}건도 이 폴더를 함께 씁니다.` : ''}
              onSave={name => handleRename('project', state.projectFolder, name)} onCancel={() => setAction(null)}/>
          )}
          {actionOf('project') === 'delete' && (
            <FolderDeleteConfirm folder={state.projectFolder} isProject sharedCount={sharedNos.length} busy={creating}
              onDelete={() => handleDelete('project', state.projectFolder)} onCancel={() => setAction(null)}/>
          )}
          <div style={{display:'flex', flexDirection:'column', gap:6, marginTop:8}}>
            {SITE_CATEGORIES.filter(cat => state.categories?.[cat.key]?.folder).map(cat => (
              <SiteFolderRow
                key={cat.key}
                category={cat}
                state={state.categories[cat.key]}
                onPreview={setPreviewFile}
                canManage={mayEdit}
                busy={creating}
                action={actionOf(cat.key)}
                onAction={type => openAction(cat.key, type)}
                onRename={name => handleRename(cat.key, state.categories[cat.key].folder, name)}
                onDelete={() => handleDelete(cat.key, state.categories[cat.key].folder)}
              />
            ))}
          </div>
          {missingCats.length > 0 && (
            <div className="sf-add no-print">
              <b>폴더 추가</b>
              <FolderChecks grid items={missingCats} picked={picked} onToggle={togglePick} disabled={creating}/>
              <button type="button" className="sf-create" onClick={handleCreate} disabled={creating || !pickedKeys.length}>
                {creating ? '처리 중…' : pickedKeys.length ? `선택한 ${pickedKeys.length}개 폴더 생성` : '추가할 폴더를 선택하세요'}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="sf-new">
          <div className="sf-new-name">
            <span>새로 만들 프로젝트 폴더</span>
            <b>📂 {projectFolderName || '(계약일·프로젝트명 필요)'}</b>
          </div>
          {projectFolderName && (
            <>
              <div className="sf-new-head">
                <b>함께 만들 하위 폴더 <em>{pickedKeys.length}</em> / {missingCats.length}</b>
                <button type="button" className="sf-btn" disabled={creating}
                  onClick={() => setPicked(pickedKeys.length === missingCats.length ? new Set() : new Set(missingCats.map(c => c.key)))}>
                  {pickedKeys.length === missingCats.length ? '전체 해제' : '전체 선택'}
                </button>
              </div>
              <FolderChecks items={missingCats} picked={picked} onToggle={togglePick} disabled={creating}/>
              <button type="button" className="sf-create" onClick={handleCreate} disabled={creating}>
                {creating ? '생성 중…' : pickedKeys.length ? `프로젝트 폴더 + 하위 ${pickedKeys.length}개 생성` : '프로젝트 폴더만 생성'}
              </button>
              <p>선택하지 않은 폴더는 나중에 따로 추가할 수 있습니다.</p>
            </>
          )}
        </div>
      ))}

      {/* 안내 */}
      {isMock ? (
        <div style={{
          marginTop:12, padding:'8px 10px',
          background:'var(--bronze-50)', border:'1px solid #ECD9AE',
          borderRadius:6, fontSize:10.5, color:'var(--bronze-800)', lineHeight:1.5,
        }}>
          💡 <b>목업 데이터로 표시 중</b>입니다. 실제 Drive 연동을 하려면
          <b> 설정 화면 → Google Drive 인증 정보</b>에서 API Key와 Client ID를 등록하세요.
        </div>
      ) : (
        <div style={{
          marginTop:12, padding:'8px 10px',
          background:'#EEF4F8', border:'1px solid #C8DBE5',
          borderRadius:6, fontSize:10.5, color:'#1a5490', lineHeight:1.5,
        }}>
          💡 각 카테고리 폴더의 <b>가장 최근 파일</b>이 자동으로 표시됩니다.
          새 파일 업로드는 Drive 에서 직접 하고, ↻ 버튼으로 새로고침하세요.
        </div>
      )}

      </>)}

      {/* 파일 미리보기 모달 */}
      <FilePreviewModal
        open={!!previewFile}
        file={previewFile}
        onClose={() => setPreviewFile(null)}
      />
    </div>
  );
};

// ─── 전역 노출 ───
window.SiteFoldersCard = SiteFoldersCard;
window.FilePreviewModal = FilePreviewModal;
window.SiteFolderRow = SiteFolderRow;
