/* ═══════════════════════════════════════════════════════════════
   카카오톡으로 도면 보내기 (v3.66)
   - 카카오톡 공유 API(JavaScript SDK). 도면 이름을 누르면 Drive 파일이 열리는 카드를 보냄 (주소는 안 보임)
   - 카드 링크는 카카오디벨로퍼스 [제품 링크 관리 → 웹 도메인]에 등록한 주소만 열림 → drive.google.com 만 보냄
   - 카드 한 장: 1개 = 피드, 2~3개 = 목록, 4~5개 = 목록 3 + 아래 버튼 2. 더 많으면 나눠 보냄
═══════════════════════════════════════════════════════════════ */
const KAKAO_SDK_URL = 'https://t1.kakaocdn.net/kakao_js_sdk/2.8.5/kakao.min.js';
const KAKAO_PER_CARD = 5;
let _kakaoLoading = null;

// 버튼을 누른 순간 바로 창을 열어야 팝업이 막히지 않으므로, 버튼이 보일 때 미리 불러 둠
function loadKakaoShare() {
  if (window.Kakao?.Share && window.Kakao.isInitialized()) return Promise.resolve(true);
  if (!_kakaoLoading) {
    _kakaoLoading = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = KAKAO_SDK_URL;
      el.async = true;
      el.onload = () => {
        try {
          if (!window.Kakao.isInitialized()) window.Kakao.init(window.APP_CONFIG.kakaoJsKey);
          resolve(true);
        } catch (e) { reject(e); }
      };
      el.onerror = () => { el.remove(); reject(new Error('카카오톡 연결 파일을 불러오지 못했습니다')); };
      document.head.appendChild(el);
    }).catch(e => { _kakaoLoading = null; throw e; });
  }
  return _kakaoLoading;
}

const isKakaoSendable = (d) => /^https:\/\/drive\.google\.com\//i.test(String(d?.url || '').trim());

// 도면 목록 → 카카오 카드 내용
function buildDrawingCard(siteName, items) {
  const link = (d) => ({ webUrl: d.url.trim(), mobileWebUrl: d.url.trim() });
  const plain = (d) => String(d.name || '').trim() || '도면';
  const name = (d) => d.no + '. ' + plain(d);   // 현장설치정보의 도면 번호와 같음
  const title = String(siteName || '').trim() || '현장 도면';
  if (items.length === 1) {
    return {
      objectType: 'feed',
      content: { title: items[0].only ? plain(items[0]) : name(items[0]), description: title, link: link(items[0]) },
      buttons: [{ title: '도면 보기', link: link(items[0]) }],
    };
  }
  const rest = items.slice(3);
  return {
    objectType: 'list',
    headerTitle: title.slice(0, 200),
    headerLink: link(items[0]),
    contents: items.slice(0, 3).map(d => ({ title: name(d), description: '눌러서 도면 보기', link: link(d) })),
    // 아래 버튼: 4·5번째 도면, 없으면 1·2번 도면 바로 열기
    buttons: rest.length ? rest.map(d => ({ title: name(d), link: link(d) }))
      : items.slice(0, 2).map(d => ({ title: d.no + '번 도면 보기', link: link(d) })),
  };
}

// 현장정보 글 + 도면 버튼을 한 장으로 (v3.70). 카카오 제한: 글 200자, 버튼 2개 → 넘으면 null
const KAKAO_TEXT_MAX = 200;
function buildOneCard(info, all) {
  const text = String(info || '').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  if (!text || text.length > KAKAO_TEXT_MAX || !all.length || all.length > 2 || !all.every(isKakaoSendable)) return null;
  const link = (d) => ({ webUrl: d.url.trim(), mobileWebUrl: d.url.trim() });
  const label = (d) => {
    const n = String(d.name || '').trim().replace(/^[.\s]+/, '') || '도면 보기';
    return (all.length > 1 ? d.no + '. ' : '') + (n.length > 14 ? n.slice(0, 13) + '…' : n);
  };
  return { objectType: 'text', text, link: link(all[0]), buttons: all.map(d => ({ title: label(d), link: link(d) })) };
}

// 도면이 없으면 아무것도 안 보임
// info: 도면을 뺀 현장정보 글 (한 장에 들어가면 한 번에 보냄)
// text: 한 장에 안 들어갈 때 함께 복사해 둘 현장정보 글자 (카드에는 도면만 들어가므로, 보낸 뒤 채팅창에 붙여넣기)
const KakaoShareButton = ({ siteName, drawings, info, text, style }) => {
  const toast = window.useToast ? window.useToast() : null;
  const [part, setPart] = useState(0);
  const all = (drawings || []).filter(d => String(d.url || '').trim()).map((d, i, l) => ({ ...d, no: i + 1, only: l.length === 1 }));
  const items = all.filter(isKakaoSendable);
  const key = items.map(d => d.url + d.name).join('|');
  useEffect(() => { setPart(0); }, [key]);
  useEffect(() => { if (items.length) loadKakaoShare().catch(e => console.warn('[카카오톡 공유]', e)); }, [items.length > 0]);
  if (!items.length || !window.APP_CONFIG?.kakaoJsKey) return null;

  const parts = Math.ceil(items.length / KAKAO_PER_CARD);
  const cur = part % parts;
  const send = async () => {
    try {
      if (!(window.Kakao?.Share && window.Kakao.isInitialized())) await loadKakaoShare();
      const one = buildOneCard(info, all);
      if (one) { window.Kakao.Share.sendDefault(one); return; }
      // 창이 열리면 복사가 안 되므로 먼저 복사 (나눠 보낼 때는 첫 번째에만)
      // 복사가 늦어져도 0.7초 뒤에는 카톡 창을 엶 (오래 기다리면 브라우저가 팝업을 막음)
      const wait = new Promise(r => setTimeout(() => r(false), 700));
      if (text && cur === 0 && await Promise.race([copySiteText(text), wait])) {
        const say = () => toast?.('한 장에 다 들어가지 않아 현장정보는 복사해 두었습니다. 카드를 보낸 뒤 채팅창에 붙여넣기(Ctrl+V) 하세요', 'success');
        const t0 = Date.now();
        say();
        window.addEventListener('focus', () => { if (Date.now() - t0 > 2500) say(); }, { once: true });
      }
      window.Kakao.Share.sendDefault(buildDrawingCard(siteName, items.slice(cur * KAKAO_PER_CARD, (cur + 1) * KAKAO_PER_CARD)));
      if (parts > 1) setPart(cur + 1);
      const left = all.length - items.length;
      if (left && cur === 0) alert(`Google Drive 링크가 아닌 도면 ${left}개는 카톡 카드에 넣을 수 없어 뺐습니다.`);
    } catch (e) {
      console.error('[카카오톡 공유]', e);
      alert('카카오톡으로 보내지 못했습니다: ' + (e.message || '알 수 없는 오류'));
    }
  };
  return (
    <button type="button" className="kakao-send no-print" onClick={send} style={style}
      title="현장정보와 도면을 카카오톡으로 보냅니다 (글 200자·도면 2개까지 한 번에)">
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3C6.5 3 2 6.5 2 10.8c0 2.8 1.9 5.2 4.7 6.6L6 21l4-2.6c.7.1 1.3.1 2 .1 5.5 0 10-3.4 10-7.7S17.5 3 12 3z"/></svg>
      카톡으로 보내기{parts > 1 ? ` (${cur + 1}/${parts})` : ''}
    </button>
  );
};

Object.assign(window, { loadKakaoShare, buildDrawingCard, KakaoShareButton });
