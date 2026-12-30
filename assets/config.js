/* ═══════════════════════════════════════════════════════════════
   배포 설정 · 모든 브라우저 공통
   apiUrl: Google Apps Script 웹앱 배포 URL (…/exec)
   - 여기에 넣어두면 어떤 브라우저로 접속해도 바로 로그인 화면이 뜹니다.
   - 로그인 없이 데이터를 볼 수는 없습니다 (Apps Script 가 로그인 토큰을 확인).
═══════════════════════════════════════════════════════════════ */
window.APP_CONFIG = {
  apiUrl: 'https://script.google.com/macros/s/AKfycbyJAyiQ4nDx9z5fF8fJf3hm6-H22OFnWpfq4Yu3zwcJdTvq8wCMp_HOI98AfU_iGWMy8w/exec',
  // 데이터 저장소: 'sheet'(구글 시트) 또는 'supabase'. 전환 전까지 'sheet' — 시범은 주소 끝에 ?db=supabase
  backend: 'sheet',
  supabase: { url: 'https://rttghdrdkdtuhoqwapxz.supabase.co', key: 'sb_publishable_d3m2rNotuW3NWvpgnNpPMw_vAIiEoSI' },   // 공개용 키
  // 카카오톡 공유 (카카오디벨로퍼스 앱 '삼성이엔지 도면공유'의 JavaScript 키 · 공개용, 등록한 사이트 주소에서만 동작)
  kakaoJsKey: '9c15e7255dfebbde953b7f0b684d9256',
};
