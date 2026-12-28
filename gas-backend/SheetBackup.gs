/**
 * 계약관리 새 DB(Supabase) → 구글 시트 매일 백업
 *
 * 처음 한 번: 위쪽 함수 이름이 setup 인지 보고 [실행] → 권한 허용
 * 그다음부터는 매일 새벽 4시에 저절로 백업합니다.
 *
 * - 백업 전용 시트와 폴더를 새로 만듭니다. 지금 쓰는 계약관리 시트는 건드리지 않습니다.
 * - 시트는 매일 새로 덮어씁니다. 시트를 고쳐도 새 DB 에는 반영되지 않습니다.
 * - 되돌리기용 전체 자료(JSON 파일)는 같은 폴더에 30일 동안 보관합니다.
 * - 아래 BACKUP_KEY 는 자료를 읽는 열쇠입니다. 이 코드를 다른 사람에게 보내지 마세요.
 */
function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'dailyBackup') ScriptApp.deleteTrigger(t); });
  dailyBackup();
  ScriptApp.newTrigger('dailyBackup').timeBased().atHour(4).everyDays(1).inTimezone('Asia/Seoul').create();
  Logger.log('설정 완료. 매일 새벽 4시에 백업합니다.');
}

var BACKUP_KEY = '__BACKUP_KEY__';
var DB_URL = '__DB_URL__';
var DB_PUBLIC_KEY = '__DB_PUBLIC_KEY__';
var BACKUP_NAME = '계약관리 새DB 백업';
var KEEP_DAYS = 30;

// [자료 이름, 시트에 보일 제목, 종류]  종류: n 금액·숫자, p 비율, b 체크, 없으면 글자
var TABS = [
  { name: '계약', table: 'contracts', cols: [['uid', '고유ID', 'n'], ['sheet_no', 'NO', 'n'], ['_code', '담당번호'], ['contract_date', '계약일'], ['category', '구분'], ['client', '거래처'], ['project_name', '프로젝트'],
    ['total_amount', '총 계약금액', 'n'], ['paid_amount', '수금액', 'n'], ['balance', '잔금', 'n'], ['tax_invoice_issued', '세금계산서 발행', 'n'], ['tax_invoice_pending', '세금계산서 미발행', 'n'],
    ['product_cost', '제품대', 'n'], ['subcontractor', '도급업체'], ['subcontract_amount', '설치비', 'n'], ['subcontract_paid', '설치비 지급', 'n'], ['subcontract_balance', '설치비 잔액', 'n'],
    ['incidental', '기타경비', 'n'], ['sales_cost', '영업수수료', 'n'], ['profit', '이윤', 'n'], ['margin_rate', '마진율', 'p'], ['status', '진행상태'],
    ['chk1', '배관', 'b'], ['chk2', '실내기', 'b'], ['chk3', '실외기', 'b'], ['chk4', '시운전', 'b'], ['chk5', '인수인계', 'b'], ['note', '비고'], ['drawing', '도면'], ['site_info', '현장정보'], ['manager', '담당자'], ['region', '지역']] },
  { name: '수금', table: 'payments', cols: [['no', '번호', 'n'], ['contract_uid', '계약 고유ID', 'n'], ['_project', '프로젝트'], ['round_no', '회차', 'n'], ['payment_date', '수금일'], ['amount', '수금액', 'n'], ['method', '방법'], ['note', '비고'], ['created_by', '입력자']] },
  { name: '지출품의서', table: 'expense_log', cols: [['no', '번호', 'n'], ['doc_no', '문서번호'], ['doc_date', '작성일'], ['contract_uid', '계약 고유ID', 'n'], ['site', '현장'], ['client', '거래처'], ['subcontractor', '업체'], ['round_no', '회차', 'n'],
    ['amount', '요청금액', 'n'], ['contract_amount', '계약금액', 'n'], ['balance', '잔액', 'n'], ['author', '작성자'], ['status', '상태'], ['pdf_link', 'PDF']] },
  { name: '내역서', table: 'contract_items', items: true, cols: [['contract_uid', '계약 고유ID', 'n'], ['_project', '프로젝트'], ['_kind', '구분'], ['_seq', '순번', 'n'], ['name', '품명'], ['_spec', '규격·모델'], ['unit', '단위'], ['qty', '수량', 'n'], ['unitPrice', '단가', 'n'], ['amount', '금액', 'n'], ['note', '비고']] },
  { name: '거래처', table: 'clients', cols: [['biz_no', '사업자번호'], ['name', '상호'], ['ceo', '대표자'], ['tel', '전화'], ['address', '주소'], ['biz_type', '업태'], ['biz_item', '종목'], ['category', '구분'], ['reg_date', '등록일'], ['updated_on', '수정일']] },
  { name: '도급업체', table: 'subcontractors', cols: [['biz_no', '사업자번호'], ['name', '상호'], ['ceo', '대표자'], ['tel', '전화'], ['manager', '담당자'], ['address', '주소'], ['bank', '은행'], ['account', '계좌번호'], ['holder', '예금주'], ['biz_type', '업태'], ['biz_item', '종목']] },
  { name: '계약취소', table: 'contract_cancels', cols: [['contract_uid', '계약 고유ID', 'n'], ['_project', '프로젝트'], ['cancel_date', '취소일'], ['reason', '사유'], ['by_name', '처리자'], ['prev_status', '취소 전 상태'], ['restored_by', '해제한 사람'], ['restored_at', '해제 시각']] },
  { name: '기성정정', table: 'expense_corrections', cols: [['at', '정정 시각'], ['contract_uid', '계약 고유ID', 'n'], ['_project', '프로젝트'], ['category', '항목'], ['round_no', '회차', 'n'], ['before_amount', '정정 전', 'n'], ['after_amount', '정정 후', 'n'], ['before_date', '전 지급일'], ['after_date', '후 지급일'], ['reason', '사유'], ['by_name', '처리자']] },
  { name: '변경이력', table: 'change_log', cols: [['at', '시각'], ['who', '사용자'], ['category', '구분'], ['target', '대상'], ['summary', '내용']] }
];
var KINDS = { product: '제품', install: '설치', etc: '기타경비', commission: '영업수수료', subcontract: '도급계약' };

function callDb_(body) {
  var res = UrlFetchApp.fetch(DB_URL + '/rest/v1/rpc/sheet_backup', { method: 'post', contentType: 'application/json', headers: { apikey: DB_PUBLIC_KEY }, payload: JSON.stringify(body), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('새 DB 연결 실패 (HTTP ' + res.getResponseCode() + ')');
  var r = JSON.parse(res.getContentText());
  if (!r.ok) throw new Error(r.error || '새 DB 응답 오류');
  return r;
}

function dailyBackup() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var r = callDb_({ p_key: BACKUP_KEY });
    var d = r.data;
    // 빈 자료로 지난 백업을 덮어쓰지 않음
    if (!d || !d.contracts || !d.contracts.length) throw new Error('받은 계약이 없어 백업을 멈췄습니다. 지난 백업은 그대로입니다.');
    var folder = getFolder_();
    saveJson_(folder, d);
    var ss = getSheetFile_(folder);
    var projects = {};
    d.contracts.forEach(function (c) { projects[c.uid] = c.project_name; });
    var counts = TABS.map(function (tab) { var rows = toRows_(tab, d[tab.table] || [], projects); writeTab_(ss, tab, rows); return [tab.name, rows.length]; });
    writeInfo_(ss, r.at, counts, d.contracts);
    SpreadsheetApp.flush();
    // 다 쓴 뒤 줄 수 확인
    counts.forEach(function (c) { var n = Math.max(ss.getSheetByName(c[0]).getLastRow() - 1, 0); if (n !== c[1]) throw new Error(c[0] + ' 줄 수가 다릅니다: ' + c[1] + ' / ' + n); });
    backupPhotos_(folder);
    callDb_({ p_key: BACKUP_KEY, p_done_url: 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/edit' });
    Logger.log('백업 완료: ' + ss.getUrl());
  } finally { lock.releaseLock(); }
}

// 메모 사진 · 사업자등록증: 아직 복사하지 않은 것만 '메모 사진' 폴더로 (사이트에서 지운 사진도 백업에는 남음)
function backupPhotos_(folder) {
  var api = function (body) {
    var res = UrlFetchApp.fetch(DB_URL + '/functions/v1/photo-backup', { method: 'post', contentType: 'application/json', headers: { apikey: DB_PUBLIC_KEY }, payload: JSON.stringify(body), muteHttpExceptions: true });
    var r = res.getResponseCode() === 200 ? JSON.parse(res.getContentText()) : { error: '사진 백업 연결 실패 (HTTP ' + res.getResponseCode() + ')' };
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  var paths = api({ key: BACKUP_KEY }).paths;
  if (!paths.length) return;
  var it = folder.getFoldersByName('메모 사진'), dir = it.hasNext() ? it.next() : folder.createFolder('메모 사진');
  var have = {}, files = dir.getFiles();
  while (files.hasNext()) have[files.next().getName()] = true;
  var fileName = function (p) { return p.indexOf('cert/') === 0 ? '사업자등록증_' + p.slice(5) : '계약' + p.replace('/', '_'); };
  var todo = paths.filter(function (p) { return !have[fileName(p)]; }), start = Date.now();
  // 한 번 실행에 3분까지만. 남은 사진은 다음 날 이어서
  for (var i = 0; i < todo.length && Date.now() - start < 180000; i += 20) {
    api({ key: BACKUP_KEY, want: todo.slice(i, i + 20) }).urls.forEach(function (u) {
      dir.createFile(UrlFetchApp.fetch(u.url).getBlob().setName(fileName(u.path)));
    });
  }
}

function getFolder_() {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('FOLDER_ID');
  if (id) { try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* 지워졌으면 새로 만듦 */ } }
  var n = DriveApp.createFolder(BACKUP_NAME);
  props.setProperty('FOLDER_ID', n.getId());
  return n;
}
function getSheetFile_(folder) {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('SHEET_ID');
  if (id) { try { if (!DriveApp.getFileById(id).isTrashed()) return SpreadsheetApp.openById(id); } catch (e) { /* 지워졌으면 새로 만듦 */ } }
  var ss = SpreadsheetApp.create(BACKUP_NAME);
  props.setProperty('SHEET_ID', ss.getId());
  ss.setSpreadsheetTimeZone('Asia/Seoul');
  DriveApp.getFileById(ss.getId()).moveTo(folder);
  return ss;
}
function saveJson_(folder, d) {
  var name = '전체자료_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd') + '.json';
  var old = [], it = folder.getFilesByName(name);
  while (it.hasNext()) old.push(it.next());
  folder.createFile(name, JSON.stringify(d), 'application/json');
  old.forEach(function (f) { f.setTrashed(true); });
  var limit = Date.now() - KEEP_DAYS * 86400000, all = folder.getFiles();
  while (all.hasNext()) { var f = all.next(); if (/^전체자료_\d{4}-\d{2}-\d{2}\.json$/.test(f.getName()) && f.getDateCreated().getTime() < limit) f.setTrashed(true); }
}

function toRows_(tab, list, projects) {
  if (tab.items) {
    var flat = [];
    list.forEach(function (rec) {
      var items = Array.isArray(rec.data) ? rec.data : ((rec.data && rec.data.items) || []);
      items.filter(function (i) { return i && String(i.name || '').trim(); }).forEach(function (i, n) {
        var o = {}; Object.keys(i).forEach(function (k) { o[k] = i[k]; });
        o.contract_uid = rec.contract_uid; o._kind = KINDS[rec.kind] || rec.kind; o._seq = n + 1; o._spec = i.model || i.spec || '';
        if (o.amount == null || o.amount === '') { var a = Number(i.qty) * Number(i.unitPrice); if (a) o.amount = a; }
        flat.push(o);
      });
    });
    list = flat;
  }
  return list.map(function (x) {
    return tab.cols.map(function (c) {
      var v = x[c[0]];
      if (c[0] === '_project') v = projects[x.contract_uid];
      if (c[0] === '_code') v = x.manager_no ? x.manager + '-' + ('00' + x.manager_no).slice(-Math.max(3, String(x.manager_no).length)) : '';
      if (c[0] === 'contract_date' && !v) v = x.contract_date_text;
      if (v === null || v === undefined || v === '') return '';
      if (c[2] === 'b') return v ? '완료' : '';
      if (c[2] === 'n' || c[2] === 'p') { var n = Number(String(v).replace(/,/g, '')); return isNaN(n) ? String(v) : n; }
      if (/^\d{4}-\d{2}-\d{2}T/.test(v)) v = Utilities.formatDate(new Date(v), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
      v = String(v);
      if (v.length > 45000) v = v.slice(0, 45000) + '…';
      return /^[=+]/.test(v) ? "'" + v : v;   // 수식으로 바뀌지 않게
    });
  });
}

function writeTab_(ss, tab, rows) {
  var sh = ss.getSheetByName(tab.name) || ss.insertSheet(tab.name), w = tab.cols.length, h = rows.length + 1;
  sh.clear();
  if (sh.getMaxRows() < h) sh.insertRowsAfter(sh.getMaxRows(), h - sh.getMaxRows());
  if (sh.getMaxColumns() < w) sh.insertColumnsAfter(sh.getMaxColumns(), w - sh.getMaxColumns());
  // 글자 칸은 먼저 '일반 텍스트'로 — 계좌번호 앞자리 0, 날짜가 바뀌지 않게
  tab.cols.forEach(function (c, i) { sh.getRange(1, i + 1, h, 1).setNumberFormat(c[2] === 'n' ? '#,##0.##' : c[2] === 'p' ? '0.0%' : '@'); });
  sh.getRange(1, 1, 1, w).setValues([tab.cols.map(function (c) { return c[1]; })]).setFontWeight('bold').setBackground('#16302A').setFontColor('#FFFFFF');
  if (rows.length) sh.getRange(2, 1, rows.length, w).setValues(rows);
  sh.setFrozenRows(1);
}

function writeInfo_(ss, at, counts, contracts) {
  var sh = ss.getSheetByName('백업 정보') || ss.insertSheet('백업 정보', 0);
  var live = contracts.filter(function (c) { return c.status !== '취소'; });
  var sum = function (k) { return live.reduce(function (s, c) { return s + (Number(c[k]) || 0); }, 0); };
  var rows = [['백업 시각', at], ['안내', '매일 새로 덮어쓰는 열람용 복사본입니다. 여기서 고쳐도 새 DB 에는 반영되지 않습니다.'],
    ['총 계약금 (취소 제외)', sum('total_amount')], ['수금액 (취소 제외)', sum('paid_amount')], ['이윤 (취소 제외)', sum('profit')]]
    .concat(counts.map(function (c) { return [c[0] + ' 줄 수', c[1]]; }));
  sh.clear();
  sh.getRange(1, 1, rows.length, 2).setValues(rows);
  sh.getRange(3, 2, rows.length - 2, 1).setNumberFormat('#,##0');
  sh.getRange(1, 1, rows.length, 1).setFontWeight('bold');
  sh.setColumnWidth(1, 180); sh.setColumnWidth(2, 460);
  // 처음 만들 때 생기는 빈 시트 정리
  ss.getSheets().forEach(function (s) { if (/^(시트|Sheet)\s?1$/.test(s.getName()) && s.getLastRow() === 0) ss.deleteSheet(s); });
}
