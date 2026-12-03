/* ═══════════════════════════════════════════════════════════════
   계약 Drive 폴더 파일 선택창 (v3.49)

   구글 기본 선택창(Picker)은 구글이 만든 화면이라 버튼을 넣을 수 없어서,
   계약 폴더 안에서 내역서를 고를 때는 이 선택창을 띄운다.
   - 🔄 새로고침 (다른 곳에서 파일을 넣었을 때) + 창으로 돌아오면 자동 새로고침
   - ✏️ 이름 바꾸기 / 🗑 삭제(Drive 휴지통으로 이동 — 30일 안에 Drive에서 복원 가능)
   - ⬆ PC 파일 올리기 (끌어다 놓기도 됨) — 예전 선택창의 '업로드' 탭 대신
   - 🌐 전체 Drive에서 찾기 → 예전 구글 선택창
   반환: { id, name, mimeType, url } · 전체 Drive 선택: { fallback: 'google' } · 닫기: reject('취소되었습니다')
═══════════════════════════════════════════════════════════════ */

const DFB_SHEET_MIMES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.google-apps.spreadsheet',
];
const DFB_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DFB_API = 'https://www.googleapis.com/drive/v3/files';
const DFB_FIELDS = 'id,name,mimeType,size,modifiedTime,webViewLink,capabilities(canRename,canTrash),lastModifyingUser(displayName)';

const dfbIsSheet = (mime) => DFB_SHEET_MIMES.includes(mime);

async function dfbError(res, what) {
  let msg = '';
  try { const j = await res.json(); msg = (j && j.error && j.error.message) || ''; } catch (e) {}
  if (res.status === 403) return new Error(`${what} 권한이 없습니다 (다른 사람이 올린 파일일 수 있음)`);
  if (res.status === 404) return new Error('파일을 찾을 수 없습니다 — 이미 지워졌을 수 있습니다');
  return new Error(`${what} 실패 (HTTP ${res.status})${msg ? ': ' + msg : ''}`);
}

async function dfbListFiles(folderId) {
  const q = `'${folderId}' in parents and trashed=false and mimeType != '${DFB_FOLDER_MIME}'`;
  const out = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({
      q, orderBy: 'modifiedTime desc', pageSize: '200',
      fields: `nextPageToken,files(${DFB_FIELDS})`,
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await window.driveFetch(`${DFB_API}?${params}`);
    if (!res.ok) throw await dfbError(res, '파일 목록 조회');
    const j = await res.json();
    out.push(...(j.files || []));
    pageToken = j.nextPageToken || '';
  } while (pageToken && out.length < 2000);
  return out;
}

async function dfbPatch(fileId, body, what) {
  const res = await window.driveFetch(`${DFB_API}/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(DFB_FIELDS)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await dfbError(res, what);
  return res.json();
}

async function dfbGetFolder(folderId) {
  try {
    const res = await window.driveFetch(`${DFB_API}/${encodeURIComponent(folderId)}?supportsAllDrives=true&fields=id,name,webViewLink`);
    if (res.ok) return await res.json();
  } catch (e) {}
  return null;
}

// 확장자 분리: '내역서.xlsx' → ['내역서', '.xlsx'] (구글시트는 확장자 없음)
function dfbSplitExt(name) {
  const m = /^(.*?)(\.[A-Za-z0-9]{1,5})$/.exec(name || '');
  return m && m[1] ? [m[1], m[2]] : [name || '', ''];
}

function dfbSize(n) {
  n = Number(n) || 0;
  if (!n) return '';
  if (n < 1024) return n + 'B';
  if (n < 1048576) return (n / 1024).toFixed(1) + 'KB';
  return (n / 1048576).toFixed(1) + 'MB';
}
function dfbTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = (x) => String(x).padStart(2, '0');
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay ? `오늘 ${p(d.getHours())}:${p(d.getMinutes())}`
    : `${d.getFullYear() !== today.getFullYear() ? d.getFullYear() + '.' : ''}${d.getMonth() + 1}.${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function dfbIcon(mime) {
  if (dfbIsSheet(mime)) return '📊';
  if (!mime) return '📎';
  if (mime === 'application/pdf') return '📄';
  if (mime.startsWith('image/')) return '🖼️';
  if (/word|document/.test(mime)) return '📝';
  return '📎';
}

function DriveFolderPicker({ folderId, title, contractNo, onPick, onClose, onFallback }) {
  const { useState, useEffect, useRef, useCallback, useMemo } = React;
  const [files, setFiles] = useState(null);           // null = 처음 불러오는 중
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [folder, setFolder] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState(null);     // { id, base, ext }
  const [confirmDel, setConfirmDel] = useState(null); // file id
  const [busyId, setBusyId] = useState(null);
  const [uploading, setUploading] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [notice, setNotice] = useState(null);         // { text, kind }
  const [lastLoaded, setLastLoaded] = useState(0);
  const renameInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const loadSeq = useRef(0);
  const flashTimer = useRef(null);

  const flash = (text, kind = 'ok') => {
    setNotice({ text, kind });
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setNotice(null), kind === 'err' ? 6000 : 3500);
  };
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  const touchCache = () => { try { if (contractNo) window.invalidateFoldersCache?.(contractNo); } catch (e) {} };

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true); setError('');
    try {
      const list = await dfbListFiles(folderId);
      if (seq !== loadSeq.current) return;
      setFiles(list);
      setLastLoaded(Date.now());
      setSelectedId((cur) => (cur && list.some((f) => f.id === cur) ? cur : null));
    } catch (e) {
      if (seq === loadSeq.current) setError(e.message || String(e));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [folderId]);

  useEffect(() => { load(); dfbGetFolder(folderId).then(setFolder); }, [folderId, load]);

  // 다른 탭(Drive 등)에서 파일을 넣고 돌아오면 자동으로 다시 불러옴
  useEffect(() => {
    const onBack = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastLoaded > 2000 && !renaming) load();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => { window.removeEventListener('focus', onBack); document.removeEventListener('visibilitychange', onBack); };
  }, [load, lastLoaded, renaming]);

  // Esc: 이름 바꾸기 → 삭제 확인 → 창 닫기 순서. 뒤에 있는 지출품의서 창은 닫히지 않게 막음
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation(); e.preventDefault();
      if (renaming) setRenaming(null);
      else if (confirmDel) setConfirmDel(null);
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [renaming, confirmDel, onClose]);

  useEffect(() => {
    if (renaming && renameInputRef.current) { renameInputRef.current.focus(); renameInputRef.current.select(); }
  }, [renaming && renaming.id]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (files || []).filter((f) => (showAll || dfbIsSheet(f.mimeType)) && (!q || String(f.name).toLowerCase().includes(q)));
  }, [files, showAll, query]);
  const hiddenCount = (files || []).filter((f) => !dfbIsSheet(f.mimeType)).length;
  const selected = (files || []).find((f) => f.id === selectedId) || null;
  const canSelect = !!selected && dfbIsSheet(selected.mimeType);

  const pick = (f) => {
    if (!f || !dfbIsSheet(f.mimeType)) return;
    onPick({ id: f.id, name: f.name, mimeType: f.mimeType, url: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view` });
  };

  const startRename = (f) => {
    const [base, ext] = f.mimeType === 'application/vnd.google-apps.spreadsheet' ? [f.name, ''] : dfbSplitExt(f.name);
    setConfirmDel(null);
    setRenaming({ id: f.id, base, ext });
  };
  const saveRename = async () => {
    if (!renaming) return;
    const f = (files || []).find((x) => x.id === renaming.id);
    const base = renaming.base.replace(/[\\/]/g, '_').trim();
    if (!f) { setRenaming(null); return; }
    if (!base) { flash('파일 이름을 입력하세요', 'err'); return; }
    const newName = base + renaming.ext;
    if (newName === f.name) { setRenaming(null); return; }
    setBusyId(f.id);
    try {
      const upd = await dfbPatch(f.id, { name: newName }, '이름 바꾸기');
      setFiles((list) => list.map((x) => (x.id === f.id ? { ...x, ...upd } : x)));
      setRenaming(null);
      touchCache();
      flash(`이름을 '${newName}'(으)로 바꿨습니다`);
    } catch (e) { flash(e.message || String(e), 'err'); }
    finally { setBusyId(null); }
  };

  const doDelete = async (f) => {
    setBusyId(f.id);
    try {
      await dfbPatch(f.id, { trashed: true }, '삭제');
      setFiles((list) => list.filter((x) => x.id !== f.id));
      if (selectedId === f.id) setSelectedId(null);
      setConfirmDel(null);
      touchCache();
      flash(`'${f.name}' 을(를) Drive 휴지통으로 옮겼습니다 (30일 안에 Drive 휴지통에서 복원 가능)`);
    } catch (e) { flash(e.message || String(e), 'err'); }
    finally { setBusyId(null); }
  };

  const uploadFiles = async (list) => {
    const arr = Array.from(list || []);
    if (!arr.length) return;
    let ok = 0, lastId = null;
    for (let i = 0; i < arr.length; i++) {
      const f = arr[i];
      setUploading(arr.length > 1 ? `올리는 중 ${i + 1}/${arr.length} · ${f.name}` : `올리는 중 · ${f.name}`);
      try {
        const r = await window.uploadFileToDrive(f, f.name, folderId);
        ok++; lastId = r && r.id;
      } catch (e) { flash(`'${f.name}' 올리기 실패: ${e.message || e}`, 'err'); }
    }
    setUploading('');
    if (ok) {
      touchCache();
      await load();
      if (lastId) setSelectedId(lastId);
      flash(`${ok}개 파일을 이 폴더에 올렸습니다`);
    }
  };

  const onDrop = (e) => {
    e.preventDefault(); setDragOver(false);
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
  };

  const folderUrl = (folder && folder.webViewLink) || `https://drive.google.com/drive/folders/${folderId}`;

  return (
    <div className="dfb-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dfb" role="dialog" aria-modal="true" aria-label={title}>
        <div className="dfb-head">
          <div style={{ minWidth: 0 }}>
            <div className="dfb-title">{title || '엑셀 파일 선택'}</div>
            <div className="dfb-sub">
              📁 <a href={folderUrl} target="_blank" rel="noopener noreferrer">{(folder && folder.name) || 'Drive 폴더'}</a>
              {lastLoaded > 0 && <span> · {dfbTime(new Date(lastLoaded).toISOString())} 기준</span>}
            </div>
          </div>
          <button className="dfb-x" onClick={onClose} aria-label="닫기">✕</button>
        </div>

        <div className="dfb-tools">
          <button className="dfb-btn" onClick={load} disabled={loading} title="다른 곳에서 파일을 넣었으면 눌러서 다시 불러오기">
            <span className={loading ? 'dfb-spin' : ''}>🔄</span> 새로고침
          </button>
          <button className="dfb-btn" onClick={() => fileInputRef.current && fileInputRef.current.click()} disabled={!!uploading}>
            ⬆ PC 파일 올리기
          </button>
          <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }}
            accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            onChange={(e) => { const fl = e.target.files; uploadFiles(fl); e.target.value = ''; }} />
          <input className="dfb-search" placeholder="파일 이름 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
          {hiddenCount > 0 && (
            <label className="dfb-chk">
              <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> 다른 파일도 보기 ({hiddenCount})
            </label>
          )}
        </div>

        {(notice || uploading) && (
          <div className={'dfb-notice ' + (uploading ? 'info' : notice.kind)}>{uploading || notice.text}</div>
        )}

        <div className={'dfb-list' + (dragOver ? ' drag' : '')}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
          onDrop={onDrop}>
          {files === null && !error && <div className="dfb-empty">불러오는 중…</div>}
          {error && (
            <div className="dfb-empty err">
              {error}<br />
              <button className="dfb-btn" style={{ marginTop: 10 }} onClick={load}>다시 시도</button>
            </div>
          )}
          {files !== null && !error && visible.length === 0 && (
            <div className="dfb-empty">
              {query ? '검색 결과가 없습니다' : '이 폴더에 엑셀 파일이 없습니다'}<br />
              <span style={{ fontSize: 12 }}>파일을 여기로 끌어다 놓거나 [⬆ PC 파일 올리기]를 누르세요</span>
            </div>
          )}
          {visible.map((f) => {
            const isSel = f.id === selectedId;
            const isRen = renaming && renaming.id === f.id;
            const isDel = confirmDel === f.id;
            const busy = busyId === f.id;
            const caps = f.capabilities || {};
            const sheet = dfbIsSheet(f.mimeType);
            return (
              <div key={f.id}
                className={'dfb-row' + (isSel ? ' sel' : '') + (sheet ? '' : ' other') + (busy ? ' busy' : '')}
                onClick={() => { if (!isRen && !isDel) setSelectedId(f.id); }}
                onDoubleClick={() => { if (!isRen && !isDel) pick(f); }}>
                <div className="dfb-ic">{dfbIcon(f.mimeType)}</div>
                <div className="dfb-main">
                  {isRen ? (
                    <div className="dfb-ren" onClick={(e) => e.stopPropagation()}>
                      <input ref={renameInputRef} value={renaming.base}
                        onChange={(e) => setRenaming({ ...renaming, base: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveRename(); } }} />
                      {renaming.ext && <span className="dfb-ext">{renaming.ext}</span>}
                      <button className="dfb-btn pri sm" onClick={saveRename} disabled={busy}>{busy ? '저장 중…' : '저장'}</button>
                      <button className="dfb-btn sm" onClick={() => setRenaming(null)} disabled={busy}>취소</button>
                    </div>
                  ) : (
                    <>
                      <div className="dfb-name" title={f.name}>{f.name}</div>
                      <div className="dfb-meta">
                        {dfbTime(f.modifiedTime)}
                        {f.lastModifyingUser && f.lastModifyingUser.displayName ? ` · ${f.lastModifyingUser.displayName}` : ''}
                        {f.size ? ` · ${dfbSize(f.size)}` : ''}
                        {!sheet ? ' · 엑셀 아님(선택 불가)' : ''}
                      </div>
                    </>
                  )}
                  {isDel && (
                    <div className="dfb-del" onClick={(e) => e.stopPropagation()}>
                      <span>이 파일을 Drive 휴지통으로 옮길까요? (30일 안에 복원 가능)</span>
                      <button className="dfb-btn danger sm" onClick={() => doDelete(f)} disabled={busy}>{busy ? '삭제 중…' : '삭제'}</button>
                      <button className="dfb-btn sm" onClick={() => setConfirmDel(null)} disabled={busy}>취소</button>
                    </div>
                  )}
                </div>
                {!isRen && !isDel && (
                  <div className="dfb-acts" onClick={(e) => e.stopPropagation()}>
                    <a className="dfb-act" href={f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`} target="_blank" rel="noopener noreferrer" title="새 탭에서 열기">🔗</a>
                    <button className="dfb-act" title={caps.canRename === false ? '이름을 바꿀 권한이 없습니다' : '이름 바꾸기'}
                      disabled={caps.canRename === false || busy} onClick={() => startRename(f)}>✏️</button>
                    <button className="dfb-act" title={caps.canTrash === false ? '삭제할 권한이 없습니다' : '삭제 (휴지통으로)'}
                      disabled={caps.canTrash === false || busy} onClick={() => { setRenaming(null); setConfirmDel(f.id); }}>🗑</button>
                  </div>
                )}
              </div>
            );
          })}
          {dragOver && <div className="dfb-dropmsg">여기에 놓으면 이 폴더에 올라갑니다</div>}
        </div>

        <div className="dfb-foot">
          <button className="dfb-btn link" onClick={onFallback} title="예전 구글 선택창으로 Drive 전체에서 찾기">🌐 전체 Drive에서 찾기</button>
          <div style={{ flex: 1 }} />
          <button className="dfb-btn" onClick={onClose}>취소</button>
          <button className="dfb-btn pri" disabled={!canSelect} onClick={() => pick(selected)}>선택</button>
        </div>
      </div>
    </div>
  );
}

// 선택창 열기 → Promise
function openDriveFolderPicker({ folderId, title, contractNo }) {
  return new Promise((resolve, reject) => {
    const host = document.createElement('div');
    host.className = 'dfb-host';
    document.body.appendChild(host);
    const root = ReactDOM.createRoot(host);
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      setTimeout(() => { try { root.unmount(); } catch (e) {} host.remove(); }, 0);
      fn(v);
    };
    root.render(
      <DriveFolderPicker folderId={folderId} title={title} contractNo={contractNo}
        onPick={(f) => finish(resolve, f)}
        onFallback={() => finish(resolve, { fallback: 'google' })}
        onClose={() => finish(reject, new Error('취소되었습니다'))} />
    );
  });
}

Object.assign(window, { openDriveFolderPicker, DriveFolderPicker });
