// ============================================================
// 한별상회 계약관리 대시보드 · Web API
// ============================================================
//
// 사용 방법:
//   1. 기존 계약관리 스프레드시트의 Apps Script 편집기에서
//      새 스크립트 파일을 만들고 이 파일 전체를 붙여넣습니다.
//   2. 오른쪽 위 "배포" → "새 배포" → 유형: "웹 앱"
//      · 다음 사용자로 실행: 나
//      · 액세스 권한: 모든 사용자 (로그인은 대시보드 관리자 계정으로 확인)
//   3. 배포 URL 을 저장소의 assets/config.js 의 apiUrl 에 넣습니다.
//      (Auth.gs 도 같은 프로젝트에 추가하고 SG_setAdminPassword 를 한 번 실행)
//   4. 새 시트 컬럼이나 로직이 바뀌면 "새 버전 배포"로 재배포합니다.
//
// 이 파일은 기존 Code.gs / BusinessTools.gs / ExpenseRequest.gs 에
// 정의된 상수·헬퍼(DB_SHEET_NAME, DATA_START_ROW, PARTNER_SHEET_NAME,
// PROJECT_COL, getDbSheet_(), lookupPartnerInfo_(), resolveExpensePayload_(),
// buildExpenseRequestHtml_() 등)를 그대로 재사용합니다.
// ============================================================

// ─── 배포 버전 확인용 (설정 화면 "연결 테스트"에 표시) ───
// 이 값이 바뀌지 않으면 Apps Script 에 최신 코드가 반영·재배포되지 않은 것입니다.
var BUILD_VERSION_ = '2026-12-07-01 (계약 취소)';

// ─── DB 컬럼 매핑 (계약관리_v1.3 시트 기준) ───
var COL_MAP_ = {
  no: 1, contractDate: 2, category: 3, client: 4, projectName: 5,
  totalAmount: 6, paidAmount: 7, balance: 8,
  taxInvoiceIssued: 9, taxInvoicePending: 10,
  productCost: 11, subcontractor: 12, subcontractAmount: 13,
  subcontractPaid: 14, subcontractBalance: 15,
  incidental: 16, salesCost: 17, drawing: 18, siteInfo: 19,
  profit: 20, marginRate: 21, status: 22,
  chk배관: 23, chk실내기: 24, chk실외기: 25, chk시운전: 26, chk인수인계: 27,
  progress: 28, note: 29
};
var DB_LAST_COL_ = 29;

// ─── CORS 대응 helper ───
function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function errorOut_(msg, code) {
  return jsonOut_({ ok: false, error: msg, code: code || 'ERROR' });
}

// ─── Router ───
function doGet(e) {
  return handleRequest_(e, 'GET');
}
function doPost(e) {
  return handleRequest_(e, 'POST');
}

function handleRequest_(e, method) {
  try {
    var params = (e && e.parameter) || {};
    var route = params.route || 'summary';

    // POST payload
    var payload = {};
    if (method === 'POST' && e.postData && e.postData.contents) {
      try { payload = JSON.parse(e.postData.contents) || {}; }
      catch (err) { return errorOut_('잘못된 JSON 형식: ' + err.message, 'BAD_JSON'); }
      if (payload.route) route = payload.route;
    }

    // ─── 로그인 확인 (Auth.gs) ───
    var token = params.token || payload.token || '';
    if (route === 'login')  return SG_apiLogin_(payload);
    if (route === 'signup') return SG_apiSignup_(payload);
    if (route === 'logout') return SG_apiLogout_(token);
    var user = null;
    if (route !== 'ping') {
      user = SG_getSessionUser_(token);
      if (!user) return errorOut_('로그인이 필요합니다.', 'AUTH_REQUIRED');
      var denied = SG_checkPermission_(route, user);
      if (denied) return errorOut_(denied, 'FORBIDDEN');
      if (!SG_canAccessContract_(user, SG_contractNoOf_(route, params, payload))) {
        return errorOut_('본인이 담당한 계약만 볼 수 있습니다.', 'FORBIDDEN');
      }
    }

    switch (route) {
      case 'me':            return jsonOut_({ ok:true, user: SG_publicUser_(user) });
      case 'appSettings':   return SG_apiGetAppSettings_();
      case 'saveAppSettings': return SG_apiSaveAppSettings_(payload);
      case 'changePassword':  return SG_apiChangePassword_(payload, user);
      case 'users':         return SG_apiListUsers_();
      case 'updateUser':    return SG_apiUpdateUser_(payload, user);
      case 'deleteUser':    return SG_apiDeleteUser_(payload, user);
      case 'setManager':    return SG_apiSetManager_(payload);
      case 'ping':          return jsonOut_({ ok:true, message:'pong', ts:new Date().toISOString(), version: BUILD_VERSION_, sheetName: (function(){ try { return SpreadsheetApp.getActiveSpreadsheet().getName(); } catch (e) { return ''; } })() });
      case 'bootstrap':     return apiBootstrap_(user);
      case 'contracts':     return apiListContracts_(user);
      case 'contract':      return apiGetContract_(params.no || payload.no, user);
      case 'update':        return apiUpdateContract_(payload);
      case 'create':        return apiCreateContract_(payload, user);
      case 'cancelContract': return apiCancelContract_(payload, user);   // 계약 취소 · 취소 해제 (2026-12-07)
      case 'clients':       return apiListClients_();
      case 'saveClient':    return apiSaveClient_(payload);
      case 'subcontractors':return jsonOut_({ ok: true, subcontractors: readSubcontractors_() });
      case 'saveSubcontractor': return apiSaveSubcontractor_(payload);
      case 'expenseHistory':return apiExpenseHistory_();
      case 'expensePdf':    return apiGenerateExpensePdf_(payload);
      case 'expensePdfHtml': return apiExpensePdfFromHtml_(payload);
      // ─── 신규: 수금 누적 관리 ───
      case 'payments':      return apiListPayments_(params.contractNo || payload.contractNo);
      case 'createPayment': return apiCreatePayment_(payload);
      case 'updatePayment': return apiUpdatePayment_(payload);
      case 'deletePayment': return apiDeletePayment_(payload);
      // ─── 신규: 지출품의서 확장 (모달용 이력 조회) ───
      case 'expenseByContract': return apiExpenseHistoryByContract_(params.contractNo || payload.contractNo);
      case 'saveExpense':   return apiSaveExpense_(payload);
      case 'cancelExpenseRound': return apiCancelExpenseRound_(payload);
      case 'correctExpenseRound': return apiCorrectExpenseRound_(payload, user);
      // ─── 계약별 내역서(제품·설치·기타·수수료 품목) 저장·조회 ───
      case 'contractItems':      return apiGetContractItems_(params.contractNo || payload.contractNo);
      case 'saveContractItems':  return apiSaveContractItems_(payload, user);
      // ─── 신규: 변경 이력 조회 ───
      case 'changeLog':     return SG_isOwnOnly_(user) ? jsonOut_({ ok:true, log:[] }) : apiChangeLog_();
      // ─── 신규: 자동 백업(30일 보관) ───
      case 'backupSettings':     return apiGetBackupSettings_();
      case 'saveBackupSettings': return apiSaveBackupSettings_(payload);
      case 'backupList':         return apiListBackups_();
      case 'runBackupNow':       return apiRunBackupNow_();
      case 'restoreBackup':      return apiRestoreBackup_(payload);
      default:
        return errorOut_('알 수 없는 라우트: ' + route, 'UNKNOWN_ROUTE');
    }
  } catch (err) {
    return errorOut_(err.message + ' @ ' + err.stack, 'EXCEPTION');
  }
}

// ============================================================
// Bootstrap · 대시보드 초기 로딩용 통합 엔드포인트
// (한 번의 요청으로 요약·계약·거래처·지출이력을 모두 반환)
// ============================================================

function apiBootstrap_(user) {
  var contracts = applyCancelInfo_(applyCheckDates_(SG_applyManagers_(readContracts_(), user)));
  // 취소된 계약은 목록(contracts)에는 남기고 합계·통계에서는 뺌
  var active = contracts.filter(function (c) { return c.status !== CANCEL_STATUS_; });
  var clients = readClients_();
  var subcontractors = readSubcontractors_();
  var expenseHistory = readExpenseHistory_();
  if (SG_isOwnOnly_(user)) {
    var ownSites = {};
    contracts.forEach(function (c) { ownSites[c.projectName] = true; });
    expenseHistory = expenseHistory.filter(function (h) { return ownSites[String(h.site || '').trim()]; });
  }

  return jsonOut_({
    ok: true,
    meta: {
      company: '한별상회',
      ceo: '정한별',
      industry: '냉난방·설비공사',
      generatedAt: new Date().toISOString(),
      totalContracts: active.length,
      cancelledContracts: contracts.length - active.length
    },
    summary: computeSummary_(active),
    contracts: contracts,
    clients: clients,
    subcontractors: subcontractors,
    clientStats: aggregateClients_(active),
    categoryStats: aggregateCategory_(active),
    monthlyStats: aggregateMonthly_(active),
    topBalance: topBalance_(active, 10),
    expenseHistory: expenseHistory,
    user: user ? SG_publicUser_(user) : null
  });
}

// ============================================================
// 계약 목록 조회
// ============================================================

function apiListContracts_(user) {
  var contracts = applyCancelInfo_(SG_applyManagers_(readContracts_(), user));
  return jsonOut_({ ok: true, contracts: contracts });
}

function apiGetContract_(no, user) {
  no = Number(no);
  if (!no) return errorOut_('계약 번호가 필요합니다.', 'BAD_PARAM');
  var contracts = applyCancelInfo_(applyCheckDates_(SG_applyManagers_(readContracts_(), user)));
  var found = null;
  for (var i = 0; i < contracts.length; i++) {
    if (Number(contracts[i].no) === no) { found = contracts[i]; break; }
  }
  if (!found) return errorOut_('계약을 찾을 수 없습니다: #' + no, 'NOT_FOUND');
  return jsonOut_({ ok: true, contract: found });
}

// ============================================================
// 계약 수정 (특정 필드만)
// payload: { no: number, patch: { field1: val1, ... } }
// 허용 필드는 EDITABLE_FIELDS_ 참조
// ============================================================

var EDITABLE_FIELDS_ = {
  category:'category', client:'client', projectName:'projectName',
  totalAmount:'totalAmount', paidAmount:'paidAmount',
  taxInvoiceIssued:'taxInvoiceIssued', taxInvoicePending:'taxInvoicePending',
  productCost:'productCost', subcontractor:'subcontractor',
  subcontractAmount:'subcontractAmount', subcontractPaid:'subcontractPaid',
  incidental:'incidental', salesCost:'salesCost',
  status:'status', progress:'progress', note:'note',
  chk배관:'chk배관', chk실내기:'chk실내기', chk실외기:'chk실외기',
  chk시운전:'chk시운전', chk인수인계:'chk인수인계',
  contractDate:'contractDate',
  drawing:'drawing', siteInfo:'siteInfo'
};

// 변경 이력에 표시할 필드 한글 라벨
var FIELD_LABELS_ = {
  category:'구분', client:'거래처', projectName:'공사명',
  totalAmount:'총 계약금액', paidAmount:'수금액',
  taxInvoiceIssued:'세금계산서 발행', taxInvoicePending:'세금계산서 미발행',
  productCost:'제품대', subcontractor:'도급업체',
  subcontractAmount:'도급금액', subcontractPaid:'도급 지급액',
  incidental:'기타경비', salesCost:'영업수수료',
  status:'진행상태', progress:'진행률', note:'비고',
  chk배관:'배관', chk실내기:'실내기', chk실외기:'실외기',
  chk시운전:'시운전', chk인수인계:'인수인계',
  contractDate:'계약일', drawing:'도면', siteInfo:'현장설치정보'
};

function apiUpdateContract_(payload) {
  var no = Number(payload.no);
  var patch = payload.patch || {};
  if (!no) return errorOut_('계약 번호가 필요합니다.', 'BAD_PARAM');
  var result = { ok: true, updated: [] };
  if (Object.keys(patch).length) {
    result = applyContractPatch_(no, patch);
    if (!result.ok) return errorOut_(result.error, result.code || 'ERROR');
  }
  // 공사 진행 단계 날짜 (완료로 바꾼 단계는 지정 날짜 또는 오늘, 해제한 단계는 날짜 삭제)
  if (payload.checkDates || CHECK_STEPS_.some(function (k) { return ('chk' + k) in patch; })) {
    result.checkDates = saveCheckDates_(no, patch, payload.checkDates || {});
    if (result.contract) result.contract.checkDates = result.checkDates;
  }
  return jsonOut_(result);
}

// ============================================================
// 계약별 내역서 ("계약내역서" 시트: 계약번호 · 구분 · 내역(JSON) · 저장일시 · 저장자)
// 지출품의서를 저장하지 않아도 불러온 품목 내역을 계약별로 보관 → 다음에 열면 자동으로 불러옴
// ============================================================
var CONTRACT_ITEMS_SHEET_ = '계약내역서';
var CONTRACT_ITEM_KINDS_ = ['product', 'install', 'etc', 'commission', 'subcontract'];   // subcontract = 설치도급계약서 조건

function getContractItemsSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CONTRACT_ITEMS_SHEET_);
  if (!sh) {
    sh = ss.insertSheet(CONTRACT_ITEMS_SHEET_);
    sh.getRange(1, 1, 1, 5).setValues([['계약번호', '구분', '내역(JSON)', '저장일시', '저장자']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function apiGetContractItems_(contractNo) {
  contractNo = Number(contractNo);
  if (!contractNo) return errorOut_('계약 번호가 필요합니다.', 'BAD_PARAM');
  runOneTimeRepairs_();
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONTRACT_ITEMS_SHEET_);
  var items = {}, savedAt = {};
  if (sh && sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(function (r) {
      if (Number(r[0]) !== contractNo) return;
      var kind = String(r[1] || '');
      if (CONTRACT_ITEM_KINDS_.indexOf(kind) < 0) return;
      try { items[kind] = JSON.parse(r[2] || '[]'); } catch (e) { items[kind] = []; }
      var d = r[3];
      savedAt[kind] = d instanceof Date ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') : String(d || '');
    });
  }
  return jsonOut_({ ok: true, items: items, savedAt: savedAt });
}

function apiSaveContractItems_(payload, user) {
  var p = payload || {};
  var contractNo = Number(p.contractNo);
  var kind = String(p.kind || '');
  if (!contractNo) return errorOut_('계약 번호가 필요합니다.', 'BAD_PARAM');
  if (CONTRACT_ITEM_KINDS_.indexOf(kind) < 0) return errorOut_('알 수 없는 내역 구분입니다.', 'BAD_PARAM');
  // items: { items:[...], summary?, filename? } (배열만 와도 허용)
  var json = JSON.stringify(p.items != null ? p.items : []);
  if (json.length > 49000) return errorOut_('내역이 너무 깁니다 (시트 한 칸 5만자 제한). 품목 수를 줄여 주세요.', 'TOO_LARGE');
  var sh = getContractItemsSheet_();
  var now = new Date();
  var who = (user && user.name) || '';
  var last = sh.getLastRow();
  if (last >= 2) {
    var vals = sh.getRange(2, 1, last - 1, 2).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (Number(vals[i][0]) === contractNo && String(vals[i][1]) === kind) {
        sh.getRange(i + 2, 3, 1, 3).setValues([[json, now, who]]);
        return jsonOut_({ ok: true, savedAt: Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') });
      }
    }
  }
  sh.appendRow([contractNo, kind, json, now, who]);
  return jsonOut_({ ok: true, savedAt: Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') });
}

// ============================================================
// 공사 진행 단계별 날짜 ("공사진행일자" 시트: 계약번호 · 배관 · 실내기 · 실외기 · 시운전 · 인수인계)
// ============================================================
var CHECK_STEPS_ = ['배관', '실내기', '실외기', '시운전', '인수인계'];
var CHECK_DATE_SHEET_ = '공사진행일자';

function getCheckDateSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CHECK_DATE_SHEET_);
  if (!sh) {
    sh = ss.insertSheet(CHECK_DATE_SHEET_);
    sh.getRange(1, 1, 1, 6).setValues([['계약번호'].concat(CHECK_STEPS_)]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function fmtCheckDate_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var t = String(v || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : '';
}

// { 계약번호: { 배관:'2026-09-25', ... } }
function readCheckDates_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CHECK_DATE_SHEET_);
  var map = {};
  if (!sh || sh.getLastRow() < 2) return map;
  sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues().forEach(function (r) {
    var no = Number(r[0]);
    if (!no || map[no]) return;
    var d = {};
    CHECK_STEPS_.forEach(function (k, i) { var v = fmtCheckDate_(r[i + 1]); if (v) d[k] = v; });
    map[no] = d;
  });
  return map;
}

function saveCheckDates_(no, patch, dates) {
  var sh = getCheckDateSheet_();
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var rowIdx = -1, current = {};
  var last = sh.getLastRow();
  if (last >= 2) {
    var vals = sh.getRange(2, 1, last - 1, 6).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (Number(vals[i][0]) === no) {
        rowIdx = i + 2;
        CHECK_STEPS_.forEach(function (k, j) { var v = fmtCheckDate_(vals[i][j + 1]); if (v) current[k] = v; });
        break;
      }
    }
  }
  CHECK_STEPS_.forEach(function (k) {
    var chk = patch['chk' + k];
    var picked = fmtCheckDate_(dates[k]);
    if (chk === false) delete current[k];                 // 해제 → 날짜 삭제
    else if (chk === true) current[k] = picked || today;  // 완료 → 선택한 날짜, 없으면 오늘(저장한 날)
    else if (picked) current[k] = picked;                 // 이미 완료된 단계의 날짜만 변경
  });
  var row = [no].concat(CHECK_STEPS_.map(function (k) { return current[k] || ''; }));
  if (rowIdx > 0) sh.getRange(rowIdx, 1, 1, 6).setValues([row]);
  else sh.appendRow(row);
  return current;
}

function applyCheckDates_(contracts) {
  var map = readCheckDates_();
  contracts.forEach(function (c) { c.checkDates = map[Number(c.no)] || {}; });
  return contracts;
}

// 계약 한 행에 patch 를 적용하는 실제 로직 (apiUpdateContract_ 와 지출품의서 연동
// 동기화 양쪽에서 공용으로 사용) — ContentService 로 감싸지 않은 순수 객체를 돌려준다.
// categoryLabel: 변경 이력에 남길 구분(직접 수정 vs 지출품의서 금액 반영 등)
// preFound: 같은 요청 안에서 이미 findContractByUid_ 로 찾은 결과가 있으면 넘겨서 다시 읽지 않음
function applyContractPatch_(no, patch, categoryLabel, preFound) {
  no = Number(no);
  patch = patch || {};
  if (!no) return { ok: false, error: '계약 번호가 필요합니다.', code: 'BAD_PARAM' };

  var sheet = getDbSheet_();
  // 계약 NO 는 시트에서 중복될 수 있어(연도별 재시작 등) 고유ID 로 행을 찾는다
  // (속도) 행 찾기에서 읽은 값을 그대로 씀 → 셀마다 다시 읽지 않음
  var found = preFound || findContractByUid_(sheet, no);
  if (!found) return { ok: false, error: '계약 행을 찾지 못했습니다: #' + no, code: 'NOT_FOUND' };
  var targetRow = found.row;
  var rowVals = found.values.slice();

  var tz = Session.getScriptTimeZone();
  var fmt = function (v) { return v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : v; };
  var projectNameForLog = rowVals[COL_MAP_.projectName - 1] || '';
  var changesForLog = [];
  var updated = [];
  var writes = {};   // { 열번호: 값 } — 읽기와 섞지 않고 마지막에 한꺼번에 씀
  var isCancelledRow = isCancelledRow_(rowVals);
  Object.keys(patch).forEach(function(field) {
    if (!EDITABLE_FIELDS_[field] || !COL_MAP_[field]) return;
    // 취소된 계약의 진행상태는 [계약 취소]/[취소 해제] 로만 바뀜 (일반 저장이 '미진행' 등으로 덮어쓰지 않도록)
    if (field === 'status' && (isCancelledRow || String(patch[field]).replace(/\s+/g, '') === CANCEL_STATUS_)) return;
    var col = COL_MAP_[field];
    var value = patch[field];
    var beforeStr = fmt(rowVals[col - 1]);
    var afterStr = fmt(value);
    if (String(beforeStr == null ? '' : beforeStr) !== String(afterStr == null ? '' : afterStr)) {
      changesForLog.push({ field: field, label: FIELD_LABELS_[field] || field, before: beforeStr, after: afterStr });
    }
    rowVals[col - 1] = value;
    writes[col] = value;
    updated.push(field);
  });

  // 자동 계산 필드 재계산: 잔금·기성잔액·이윤·마진율·진행률 (메모리에서 계산)
  var derived = computeDerivedFields_(rowVals);
  Object.keys(derived).forEach(function (col) { rowVals[col - 1] = derived[col]; writes[col] = derived[col]; });

  // 변경 이력 먼저 (이력 시트의 마지막 행 읽기가 계약 쓰기 뒤에 오면 쓰기 반영을 기다리게 됨)
  if (changesForLog.length) {
    logChange_(categoryLabel || '계약정보 수정', '#' + no + ' ' + projectNameForLog, changesForLog);
  }

  // 쓰기만 연속으로 → Apps Script 가 한 번에 모아서 반영 (중간 flush 없음)
  Object.keys(writes).forEach(function (col) { sheet.getRange(targetRow, Number(col)).setValue(writes[col]); });

  // 갱신된 행을 화면용 계약 객체로 (다시 읽지 않고 메모리 값 사용)
  var contract = rowToContract_(rowVals);
  contract.sheetNo = contract.no;
  contract.no = no;
  contract.row = targetRow;
  return { ok: true, updated: updated, contract: contract };
}

// ─── 한 번만 실행: 시트의 진행상태·진행율 칸을 체크박스에 맞춰 일괄 정리 ───
// Apps Script 편집기에서 함수 목록 → syncAllContractStatus → [실행]
// (사이트 화면은 이 함수를 돌리지 않아도 이미 체크 기준으로 보여 줌. 시트를 직접 보거나 피벗에 쓸 때 정리용)
function syncAllContractStatus() {
  var sheet = getDbSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < DATA_START_ROW) return '계약 없음';
  var n = lastRow - DATA_START_ROW + 1;
  var rows = sheet.getRange(DATA_START_ROW, 1, n, DB_LAST_COL_).getValues();
  var statusVals = [], progVals = [], changed = 0;
  rows.forEach(function (r) {
    var hasRow = r[COL_MAP_.projectName - 1] !== '' || r[COL_MAP_.client - 1] !== '';
    var st = hasRow ? deriveStatus_(r) : r[COL_MAP_.status - 1];
    var pg = hasRow ? countChecks_(r) / 5 : r[COL_MAP_.progress - 1];
    if (hasRow && (String(st) !== String(r[COL_MAP_.status - 1]) || Number(pg) !== Number(r[COL_MAP_.progress - 1]))) changed++;
    statusVals.push([st]); progVals.push([pg]);
  });
  sheet.getRange(DATA_START_ROW, COL_MAP_.status, n, 1).setValues(statusVals);
  sheet.getRange(DATA_START_ROW, COL_MAP_.progress, n, 1).setValues(progVals);
  var msg = '진행상태·진행율 정리 완료: ' + changed + '건 바뀜';
  Logger.log(msg);
  try { logChange_('진행상태 일괄 정리', '전체 계약', [{ field: 'status', label: '진행상태', before: '', after: msg }]); } catch (e) {}
  return msg;
}

// 잔금·기성잔액·이윤·마진율·진행률 — 행 값 배열로 계산 → { 열번호: 값 }
function computeDerivedFields_(r) {
  var n = function (col) { return Number(r[col - 1]) || 0; };
  var total = n(COL_MAP_.totalAmount), paid = n(COL_MAP_.paidAmount);
  var subA = n(COL_MAP_.subcontractAmount), subP = n(COL_MAP_.subcontractPaid);
  var profit = total - n(COL_MAP_.productCost) - subA - n(COL_MAP_.incidental) - n(COL_MAP_.salesCost);
  var done = countChecks_(r);
  var out = {};
  out[COL_MAP_.balance] = total - paid;
  out[COL_MAP_.subcontractBalance] = subA - subP;
  out[COL_MAP_.profit] = profit;
  out[COL_MAP_.marginRate] = total > 0 ? profit / total : 0;
  out[COL_MAP_.progress] = done / 5;
  out[COL_MAP_.status] = deriveStatus_(r);   // 진행상태 칸도 체크에 맞춰 함께 갱신
  return out;
}

// ============================================================
// 지출품의서 저장 → 계약 금액 동기화
//  - 설치비(subcontractAmount)/제품대(productCost)/영업수수료(salesCost)/
//    기타경비(incidental) 를 계약에서 따로 또 입력하지 않도록, 지출품의서를
//    저장할 때 이번 회차에 실제로 입력한 금액으로 계약의 총액을 덮어쓴다.
//  - 이번 회차에 해당 항목을 아예 입력하지 않은 경우(0원)까지 덮어쓰면
//    이전에 기록해둔 금액이 지워지므로, 0보다 큰 값이 들어온 항목만 반영한다.
//    (예: 이번 회차에 제품 내역서를 입력하지 않았으면 계약의 제품대는 그대로 유지)
// ============================================================
// found: findContractByUid_ 결과(같은 요청에서 이미 읽은 것) — 있으면 계약 시트를 다시 읽지 않음
// budgetPatch: 화면에서 직접 고친 계약 총액 { productCost, subcontractAmount, incidental, salesCost }
//              → 예전엔 브라우저가 update 요청을 따로 한 번 더 보냈음. 이제 같은 쓰기에 합침
var EXPENSE_BUDGET_FIELDS_ = ['productCost', 'subcontractAmount', 'incidental', 'salesCost'];
function syncContractAmountsFromExpense_(contractNo, p, found, budgetPatch) {
  try {
    if (found) {
      var current0 = rowToContract_(found.values);
      var patch0 = {};
      if (!p.manual) {
        var cand0 = expenseSyncCandidates_(p);
        Object.keys(cand0).forEach(function (field) {
          if (cand0[field] > 0 && (Number(current0[field]) || 0) <= 0) patch0[field] = cand0[field];
        });
      }
      var budgetFields = [];
      Object.keys(budgetPatch || {}).forEach(function (field) {
        if (EXPENSE_BUDGET_FIELDS_.indexOf(field) < 0) return;
        var v = Number(budgetPatch[field]);
        if (isNaN(v)) return;
        patch0[field] = v;
        budgetFields.push(field);
      });
      if (Object.keys(patch0).length === 0) return { ok: true, updated: [], budgetFields: [] };
      var res0 = applyContractPatch_(contractNo, patch0, '지출품의서 금액 반영', found);
      res0.budgetFields = res0.ok ? budgetFields : [];
      // 화면 토스트용: 자동 채움만 updated 에 (화면에서 직접 고친 총액은 budgetFields 로 따로)
      res0.updated = (res0.updated || []).filter(function (f) { return budgetFields.indexOf(f) < 0; });
      return res0;
    }
    return syncContractAmountsFromExpenseLegacy_(contractNo, p);
  } catch (err) {
    Logger.log('syncContractAmountsFromExpense_ 실패: ' + err.message);
    return { ok: false, error: err.message };
  }
}

function expenseSyncCandidates_(p) {
  var productTotal = 0;
  if (p.productSummary && Number(p.productSummary.totalMaterial)) {
    productTotal = Number(p.productSummary.totalMaterial) || 0;
  } else if (Array.isArray(p.productItems)) {
    p.productItems.forEach(function (it) {
      productTotal += (Number(it.qty) || 0) * (Number(it.unitPrice) || 0);
    });
  }
  return {
    subcontractAmount: Number(p.amount) || 0,      // 금회 요청금액(설치비)
    productCost: productTotal,                      // 제품 내역서 합계
    salesCost: Number(p.commission) || 0,           // 영업 수수료 합계
    incidental: Number(p.etcCost) || 0              // 기타 경비 합계
  };
}

function syncContractAmountsFromExpenseLegacy_(contractNo, p) {
  try {
    var productTotal = 0;
    if (p.productSummary && Number(p.productSummary.totalMaterial)) {
      productTotal = Number(p.productSummary.totalMaterial) || 0;
    } else if (Array.isArray(p.productItems)) {
      p.productItems.forEach(function (it) {
        productTotal += (Number(it.qty) || 0) * (Number(it.unitPrice) || 0);
      });
    }

    var candidates = {
      subcontractAmount: Number(p.amount) || 0,      // 금회 요청금액(설치비)
      productCost: productTotal,                      // 제품 내역서 합계
      salesCost: Number(p.commission) || 0,           // 영업 수수료 합계
      incidental: Number(p.etcCost) || 0              // 기타 경비 합계
    };

    // 지출품의서의 금액은 '이번 회차 요청액'이므로 계약 총액을 덮어쓰면 안 됨
    // (예: 도급금액 1,650만 중 1차 500만 요청 → 도급금액이 500만으로 바뀌던 문제)
    // → 계약관리 시트에 총액이 비어 있는 항목만 채운다
    var current = null;
    try {
      var list = readContracts_();
      for (var i = 0; i < list.length; i++) { if (Number(list[i].no) === Number(contractNo)) { current = list[i]; break; } }
    } catch (e) { current = null; }
    var patch = {};
    Object.keys(candidates).forEach(function (field) {
      var existing = current ? (Number(current[field]) || 0) : 0;
      if (candidates[field] > 0 && existing <= 0) patch[field] = candidates[field];
    });
    if (Object.keys(patch).length === 0) return { ok: true, updated: [] };

    return applyContractPatch_(contractNo, patch, '지출품의서 금액 반영');
  } catch (err) {
    // 동기화 실패가 지출품의서 저장 자체를 막지 않도록 조용히 무시(로그만 남김)
    Logger.log('syncContractAmountsFromExpense_ 실패: ' + err.message);
    return { ok: false, error: err.message };
  }
}

// 시트의 한 행을 한 번에 읽어 자동 계산 필드(잔금·기성잔액·이윤·마진율·진행률)를 다시 씀
// (예전: 셀마다 읽기 12번 + 쓰기 5번이 섞여 매번 시트 반영을 기다림)
// overrides: { 열번호: 값 } — 방금 쓴 값이 있으면 다시 읽지 않고 이 값으로 계산
function recomputeDerivedFields_(sheet, row, overrides) {
  var r = sheet.getRange(row, 1, 1, DB_LAST_COL_).getValues()[0];
  if (overrides) Object.keys(overrides).forEach(function (col) { r[Number(col) - 1] = overrides[col]; });
  var derived = computeDerivedFields_(r);
  Object.keys(derived).forEach(function (col) { sheet.getRange(row, Number(col)).setValue(derived[col]); r[Number(col) - 1] = derived[col]; });
  return r;
}

// ============================================================
// 신규 계약 등록
// ============================================================

// 신규 계약 등록 시 계약번호(NO) 채번 + 행 추가를 하나의 잠금(LockService) 안에서 처리한다.
// (잠금이 없으면 거의 동시에 두 번 등록될 때 두 계약이 같은 NO를 배정받는 경우가 생길 수 있다.)
function apiCreateContract_(payload, user) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000); // 최대 10초 대기
  } catch (e) {
    return errorOut_('다른 저장 작업이 진행 중입니다. 잠시 후 다시 시도해주세요.', 'LOCK_TIMEOUT');
  }
  try {
    var sheet = getDbSheet_();
    var lastRow = sheet.getLastRow();

    // 다음 NO
    var noValues = lastRow >= DATA_START_ROW
      ? sheet.getRange(DATA_START_ROW, COL_MAP_.no, lastRow - DATA_START_ROW + 1, 1).getValues()
      : [];
    var maxNo = 0;
    noValues.forEach(function(r) { if (Number(r[0]) > maxNo) maxNo = Number(r[0]); });
    var newNo = maxNo + 1;
    var newRow = lastRow + 1;
    if (newRow < DATA_START_ROW) newRow = DATA_START_ROW;

    var contract = payload.contract || {};
    var rowData = new Array(DB_LAST_COL_).fill('');
    rowData[COL_MAP_.no - 1] = newNo;
    rowData[COL_MAP_.contractDate - 1] = contract.contractDate ? new Date(contract.contractDate) : new Date();
    rowData[COL_MAP_.category - 1] = contract.category || '민수';
    rowData[COL_MAP_.client - 1] = contract.client || '';
    rowData[COL_MAP_.projectName - 1] = contract.projectName || '';
    rowData[COL_MAP_.totalAmount - 1] = Number(contract.totalAmount) || 0;
    rowData[COL_MAP_.paidAmount - 1] = Number(contract.paidAmount) || 0;
    rowData[COL_MAP_.productCost - 1] = Number(contract.productCost) || 0;
    rowData[COL_MAP_.subcontractor - 1] = contract.subcontractor || '';
    rowData[COL_MAP_.subcontractAmount - 1] = Number(contract.subcontractAmount) || 0;
    rowData[COL_MAP_.subcontractPaid - 1] = Number(contract.subcontractPaid) || 0;
    rowData[COL_MAP_.incidental - 1] = Number(contract.incidental) || 0;
    rowData[COL_MAP_.salesCost - 1] = Number(contract.salesCost) || 0;
    rowData[COL_MAP_.status - 1] = contract.status || '미진행';
    rowData[COL_MAP_.note - 1] = contract.note || '';

    // 자동 계산 필드까지 메모리에서 채워 한 번에 씀 (쓰기 1번)
    var derivedNew = computeDerivedFields_(rowData);
    Object.keys(derivedNew).forEach(function (col) { rowData[Number(col) - 1] = derivedNew[col]; });
    sheet.getRange(newRow, 1, 1, DB_LAST_COL_).setValues([rowData]);

    var created = rowToContract_(rowData);
    // 새 행에도 고유ID 부여 → 이후 모든 기능은 고유ID 로 이 계약을 구분
    var allRows = sheet.getRange(DATA_START_ROW, 1, newRow - DATA_START_ROW + 1, DB_LAST_COL_).getValues();
    var allUids = ensureContractUids_(sheet, allRows);
    created.sheetNo = newNo;
    created.no = allUids[newRow - DATA_START_ROW] || newNo;
    created.row = newRow;
    newNo = created.no;
    // 담당자: 관리자가 지정하면 그 사람, 아니면 등록한 사람
    var managerName = (user && user.role === 'admin' && contract.manager) ? String(contract.manager).trim()
      : ((user && user.name) || SG_DEFAULT_MANAGER_);
    var mr = SG_setManagerOf_(newNo, managerName);
    created.manager = managerName;
    created.managerNo = mr.seq;
    created.managerCode = SG_managerCode_(managerName, mr.seq);
    return jsonOut_({ ok: true, contract: created });
  } finally {
    lock.releaseLock();
  }
}

// ============================================================
// 거래처 조회
// ============================================================

function apiListClients_() {
  return jsonOut_({ ok: true, clients: readClients_() });
}

// ============================================================
// 지출품의서 이력 조회
// ============================================================

function apiExpenseHistory_() {
  return jsonOut_({ ok: true, history: readExpenseHistory_() });
}

// ============================================================
// 지출품의서 PDF 생성 (base64 반환 → 브라우저에서 다운로드)
// generateExpenseRequestPdfDownload() 는 ExpenseRequest.gs에 이미 정의됨
// ============================================================

// ============================================================
// 지출품의서 PDF — 새 출력 양식 (v3.18)
//  화면의 [🖨️ 출력] 양식을 브라우저가 Google 문서용 HTML(표·인라인 스타일)로 바꿔 보내면
//  여기서 Google 문서로 변환 → A4 세로·여백 12mm → PDF(base64)로 돌려준다.
//  변환용 임시 문서는 바로 휴지통으로. (예전 서버 양식 expensePdf 경로는 그대로 둠)
// payload: { contractNo, html, fileName }
// ============================================================
function apiExpensePdfFromHtml_(payload) {
  var p = payload || {};
  var html = String(p.html || '');
  if (!html || html.indexOf('<') < 0) return errorOut_('출력할 내용이 없습니다.', 'BAD_PARAM');
  if (html.length > 3000000) return errorOut_('출력 내용이 너무 큽니다.', 'TOO_LARGE');
  var name = String(p.fileName || '지출품의서').replace(/[\\\/:*?"<>|]/g, '_').slice(0, 120);
  var docId = '';
  try {
    docId = convertHtmlToGoogleDoc_(Utilities.newBlob(html, 'text/html', name + '.html'), '[임시PDF] ' + name);
    setDocA4Portrait_(docId);
    var pdf = DriveApp.getFileById(docId).getAs('application/pdf');
    return jsonOut_({ ok: true, pdf: { base64: Utilities.base64Encode(pdf.getBytes()), fileName: name + '.pdf' } });
  } catch (err) {
    return errorOut_('PDF 변환 실패: ' + err.message, 'PDF_EXCEPTION');
  } finally {
    if (docId) { try { DriveApp.getFileById(docId).setTrashed(true); } catch (e) {} }
  }
}

// HTML → Google 문서 (기존 BusinessTools.gs 의 변환 함수가 있으면 그대로 사용, 없으면 Drive 고급 서비스)
function convertHtmlToGoogleDoc_(blob, title) {
  if (typeof insertConvertedDriveFile_ === 'function') {
    return insertConvertedDriveFile_({ title: title, mimeType: MimeType.GOOGLE_DOCS }, blob, { convert: true }).id;
  }
  if (typeof Drive !== 'undefined' && Drive.Files) {
    if (typeof Drive.Files.insert === 'function') return Drive.Files.insert({ title: title, mimeType: MimeType.GOOGLE_DOCS }, blob, { convert: true }).id;
    return Drive.Files.create({ name: title, mimeType: MimeType.GOOGLE_DOCS }, blob).id;
  }
  throw new Error('HTML 을 Google 문서로 바꾸는 기능이 없습니다. Apps Script 편집기 왼쪽 "서비스 +" 에서 Drive API 를 추가해 주세요.');
}

// A4 세로 (595.3 × 841.9pt) · 여백 위 12mm · 아래 14mm · 좌우 12mm — 화면 인쇄 양식과 같은 값
function setDocA4Portrait_(docId) {
  var mm = 72 / 25.4;
  var d = DocumentApp.openById(docId);
  d.getBody()
    .setPageWidth(595.3).setPageHeight(841.9)
    .setMarginTop(12 * mm).setMarginBottom(14 * mm)
    .setMarginLeft(12 * mm).setMarginRight(12 * mm);
  d.saveAndClose();
}

function apiGenerateExpensePdf_(payload) {
  try {
    if (typeof generateExpenseRequestPdfDownload !== 'function') {
      return errorOut_('ExpenseRequest.gs가 GAS 프로젝트에 없습니다. 먼저 붙여넣어 주세요.', 'MISSING_MODULE');
    }
    var result = generateExpenseRequestPdfDownload(payload.row, payload.payload || {});
    return jsonOut_(result.error ? { ok:false, error:result.error } : { ok:true, pdf:result });
  } catch (err) {
    return errorOut_(err.message, 'PDF_EXCEPTION');
  }
}

// ============================================================
// Sheet → Object 변환 유틸
// ============================================================

function readContracts_() {
  var sheet = getDbSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < DATA_START_ROW) return [];

  var values = sheet.getRange(DATA_START_ROW, 1, lastRow - DATA_START_ROW + 1, DB_LAST_COL_).getValues();
  var uids = ensureContractUids_(sheet, values);
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    if (row[0] === '' || row[0] == null) continue;
    var contract = rowToContract_(row);
    if (contract.no > 0 && uids[i]) {
      contract.sheetNo = contract.no;     // 시트에 적힌 NO (화면 표시용)
      contract.no = uids[i];              // 고유ID — 지출품의서·수금·수정 등 모든 기능의 키
      contract.row = DATA_START_ROW + i;
      out.push(contract);
    }
  }
  return out;
}

// ============================================================
// 계약 고유ID — 계약관리 시트의 NO 는 연도마다 1부터 다시 시작하거나 같은 번호가
// 두 번 쓰인 경우가 있어, 번호만으로는 프로젝트가 겹친다(지출품의서·수금·수정이 다른
// 프로젝트로 들어감). 시트 오른쪽 빈 열에 "고유ID" 열을 만들어 행마다 겹치지 않는 번호를
// 자동으로 적는다. 행을 정렬·삽입해도 번호가 행과 함께 움직이므로 연결이 유지된다.
//  - 처음 부여할 때: 그 NO 를 처음 쓰는 행은 NO 그대로(기존 저장 기록과 연결 유지),
//    같은 NO 를 다시 쓰는 행은 10001 부터 새 번호
//  - 새 번호를 받은 행의 지출품의서 기록은 현장명이 같으면 새 번호로 옮김
// ============================================================
var CONTRACT_UID_HEADER_ = '고유ID';
var CONTRACT_UID_BASE_ = 10000;
var contractUidColCache_ = 0;

function contractUidCol_(sheet) {
  if (contractUidColCache_) return contractUidColCache_;
  var hdrRow = Math.max(1, DATA_START_ROW - 1);
  var lastCol = Math.max(sheet.getLastColumn(), DB_LAST_COL_);
  var lastRow = sheet.getLastRow();
  var col = 0;
  if (lastCol > DB_LAST_COL_) {
    var hdr = sheet.getRange(hdrRow, DB_LAST_COL_ + 1, 1, lastCol - DB_LAST_COL_).getValues()[0];
    for (var i = 0; i < hdr.length; i++) {
      if (String(hdr[i]).trim() === CONTRACT_UID_HEADER_) { contractUidColCache_ = DB_LAST_COL_ + 1 + i; return contractUidColCache_; }
    }
    // 머리글도 데이터도 비어 있는 첫 열을 사용 (다른 용도로 쓰는 열은 건드리지 않음)
    for (var c = DB_LAST_COL_ + 1; c <= lastCol && !col; c++) {
      if (String(hdr[c - DB_LAST_COL_ - 1]).trim() !== '') continue;
      var empty = true;
      if (lastRow >= DATA_START_ROW) {
        var vals = sheet.getRange(DATA_START_ROW, c, lastRow - DATA_START_ROW + 1, 1).getValues();
        for (var k = 0; k < vals.length; k++) { if (String(vals[k][0]).trim() !== '') { empty = false; break; } }
      }
      if (empty) col = c;
    }
  }
  if (!col) col = lastCol + 1;
  if (sheet.getMaxColumns() < col) sheet.insertColumnsAfter(sheet.getMaxColumns(), col - sheet.getMaxColumns());
  sheet.getRange(hdrRow, col).setValue(CONTRACT_UID_HEADER_);
  contractUidColCache_ = col;
  return col;
}

// values: 계약관리 시트 DATA_START_ROW 부터의 행들 → 같은 순서의 고유ID 배열 (빈 행은 0)
function ensureContractUids_(sheet, values) {
  var n = values.length;
  if (!n) return [];
  var col = contractUidCol_(sheet);
  var cur = sheet.getRange(DATA_START_ROW, col, n, 1).getValues();
  var uids = [], used = {}, maxUsed = 0, changed = false;
  for (var i = 0; i < n; i++) {
    var u = Number(cur[i][0]) || 0;
    var hasRow = !(values[i][0] === '' || values[i][0] == null) && (Number(values[i][COL_MAP_.no - 1]) || 0) > 0;
    if (!hasRow) { uids.push(0); continue; }
    if (u && used[u]) { u = 0; }             // 행 복사로 같은 고유ID 가 두 번 → 뒤쪽 행은 새로 부여
    if (u) { used[u] = true; if (u > maxUsed) maxUsed = u; }
    uids.push(u);
  }
  var fresh = [];
  for (var j = 0; j < n; j++) {
    if (uids[j]) continue;
    var row = values[j];
    if (row[0] === '' || row[0] == null) continue;
    var no = Number(row[COL_MAP_.no - 1]) || 0;
    if (!no) continue;
    var uid;
    if (!used[no]) {
      uid = no;
    } else {
      uid = Math.max(CONTRACT_UID_BASE_, maxUsed) + 1;
      fresh.push({ uid: uid, oldNo: no, name: String(row[COL_MAP_.projectName - 1] || '').trim() });
    }
    used[uid] = true;
    if (uid > maxUsed) maxUsed = uid;
    uids[j] = uid;
    changed = true;
  }
  if (changed) {
    sheet.getRange(DATA_START_ROW, col, n, 1).setValues(uids.map(function (u, idx) {
      return [u || (cur[idx][0] === '' ? '' : cur[idx][0])];
    }));
    if (fresh.length) {
      // 원래 번호를 계속 쓰는 행의 현장명 (같은 이름이면 기록을 옮기지 않음 — 구분 불가)
      var keptName = {};
      for (var q = 0; q < n; q++) {
        var qn = Number(values[q][COL_MAP_.no - 1]) || 0;
        if (qn && uids[q] === qn) keptName[qn] = String(values[q][COL_MAP_.projectName - 1] || '').trim();
      }
      try { migrateDuplicateNoRecords_(fresh, keptName); } catch (e) { /* 이전 기록 이동 실패는 무시 */ }
    }
  }
  return uids;
}

// 같은 NO 를 쓰던 다른 프로젝트의 지출품의서 기록(O열 계약번호)을 현장명으로 구분해 새 고유ID 로 옮김
function migrateDuplicateNoRecords_(fresh, keptName) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(expenseLogName_());
  if (!sheet || sheet.getLastRow() < 2 || sheet.getLastColumn() < EXPENSE_EXT_FIRST_COL_) return;
  var n = sheet.getLastRow() - 1;
  var names = sheet.getRange(2, 3, n, 1).getValues();
  var nos = sheet.getRange(2, EXPENSE_EXT_FIRST_COL_, n, 1).getValues();
  var changed = false;
  for (var i = 0; i < n; i++) {
    var no = Number(nos[i][0]) || 0;
    if (!no) continue;
    var site = String(names[i][0] || '').trim();
    for (var f = 0; f < fresh.length; f++) {
      var fr = fresh[f];
      if (fr.oldNo === no && fr.name && site === fr.name && keptName[no] !== fr.name) {
        nos[i][0] = fr.uid; changed = true; break;
      }
    }
  }
  if (changed) sheet.getRange(2, EXPENSE_EXT_FIRST_COL_, n, 1).setValues(nos);
}

function findContractRowByUid_(sheet, uid) {
  var f = findContractByUid_(sheet, uid);
  return f ? f.row : -1;
}

// 고유ID 로 계약 행 찾기 → { row: 시트 행번호, values: 그 행의 A~AC 값 } (없으면 null)
// 행 전체를 이미 읽었으므로 호출한 쪽이 셀을 다시 읽을 필요가 없다
function findContractByUid_(sheet, uid) {
  uid = Number(uid);
  var lastRow = sheet.getLastRow();
  if (!uid || lastRow < DATA_START_ROW) return null;
  var values = sheet.getRange(DATA_START_ROW, 1, lastRow - DATA_START_ROW + 1, DB_LAST_COL_).getValues();
  var uids = ensureContractUids_(sheet, values);
  for (var i = 0; i < uids.length; i++) {
    if (uids[i] === uid) return { row: DATA_START_ROW + i, values: values[i] };
  }
  return null;
}

// ============================================================
// 계약 취소 · 취소 해제 (2026-12-07)
//  - 계약 행은 지우지 않음: 지우면 NO 가 당겨져 지출품의서·수금·내역서 기록이 다른 계약에 붙음 (9월 사고)
//  - 진행상태(V열)를 '취소' 로 바꾸고, 취소일·사유·처리자는 "계약취소" 시트에 남김
//  - 취소 해제: V열을 취소 전 값으로 되돌림 (체크가 있으면 체크 기준으로 다시 계산) — 관리자만
//  - 화면: 기본 목록·합계·대시보드·미수금에서 빠지고, 진행 상태 필터 '취소' 로만 보임
// "계약취소" 시트: 계약번호(고유ID) · 취소일 · 사유 · 처리자 · 처리일시 · 이전상태 · 해제자 · 해제일시
// ============================================================
var CANCEL_STATUS_ = '취소';
var CANCEL_SHEET_ = '계약취소';
var CANCEL_HEAD_ = ['계약번호', '취소일', '사유', '처리자', '처리일시', '이전상태', '해제자', '해제일시'];

function isCancelledRow_(row) {
  return String(row[COL_MAP_.status - 1] == null ? '' : row[COL_MAP_.status - 1]).replace(/\s+/g, '') === CANCEL_STATUS_;
}

function getCancelSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CANCEL_SHEET_);
  if (!sh) {
    sh = ss.insertSheet(CANCEL_SHEET_);
    sh.getRange(1, 1, 1, CANCEL_HEAD_.length).setValues([CANCEL_HEAD_]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

// { 계약번호: { date, reason, by, at, prevStatus, row } } — 해제되지 않은 가장 최근 취소 기록
function readCancelInfo_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CANCEL_SHEET_);
  var map = {};
  if (!sh || sh.getLastRow() < 2) return map;
  var tz = Session.getScriptTimeZone();
  var fd = function (v, f) { return v instanceof Date && !isNaN(v.getTime()) ? Utilities.formatDate(v, tz, f) : String(v || ''); };
  sh.getRange(2, 1, sh.getLastRow() - 1, CANCEL_HEAD_.length).getValues().forEach(function (r, i) {
    var no = Number(r[0]);
    if (!no || r[7]) return;   // 해제된 기록은 건너뜀
    map[no] = { date: fd(r[1], 'yyyy-MM-dd'), reason: String(r[2] || ''), by: String(r[3] || ''),
                at: fd(r[4], 'yyyy-MM-dd HH:mm'), prevStatus: String(r[5] || ''), row: i + 2 };
  });
  return map;
}

// 취소된 계약에만 cancelInfo 를 붙임 (취소 계약이 없으면 시트를 읽지 않음)
function applyCancelInfo_(contracts) {
  if (!contracts.some(function (c) { return c.status === CANCEL_STATUS_; })) return contracts;
  var map = readCancelInfo_();
  contracts.forEach(function (c) {
    if (c.status !== CANCEL_STATUS_) return;
    var info = map[Number(c.no)];
    c.cancelInfo = info ? { date: info.date, reason: info.reason, by: info.by, at: info.at } : { date: '', reason: '', by: '', at: '' };
  });
  return contracts;
}

// payload: { no, cancel: true|false, reason, date:'yyyy-MM-dd' }
function apiCancelContract_(payload, user) {
  var p = payload || {};
  var no = Number(p.no);
  if (!no) return errorOut_('계약 번호가 필요합니다.', 'BAD_PARAM');
  var cancel = p.cancel !== false;
  if (!cancel && !(user && user.role === 'admin')) return errorOut_('취소 해제는 관리자만 할 수 있습니다.', 'FORBIDDEN');
  var reason = String(p.reason || '').trim();
  if (cancel && !reason) return errorOut_('취소 사유를 입력해 주세요.', 'BAD_PARAM');
  if (reason.length > 500) reason = reason.substring(0, 500);

  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return errorOut_('다른 저장이 진행 중입니다. 잠시 후 다시 시도해 주세요.', 'BUSY'); }
  try {
    var sheet = getDbSheet_();
    var found = findContractByUid_(sheet, no);
    if (!found) return errorOut_('계약 행을 찾지 못했습니다: #' + no, 'NOT_FOUND');
    var rowVals = found.values.slice();
    var wasCancelled = isCancelledRow_(rowVals);
    var tz = Session.getScriptTimeZone();
    var now = new Date();
    var who = (user && user.name) || '';
    var target = '#' + no + ' ' + (rowVals[COL_MAP_.projectName - 1] || '');
    var csh = getCancelSheet_();
    var info = readCancelInfo_()[no];

    if (cancel) {
      if (wasCancelled) return errorOut_('이미 취소된 계약입니다.', 'ALREADY');
      var prev = deriveStatus_(rowVals);
      var date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) ? String(p.date) : Utilities.formatDate(now, tz, 'yyyy-MM-dd');
      // 이전상태는 시트에 적혀 있던 값(체크 0개인 옛 계약의 '완료' 등)을 그대로 보관
      var prevCell = String(rowVals[COL_MAP_.status - 1] == null ? '' : rowVals[COL_MAP_.status - 1]);
      csh.appendRow([no, date, reason, who, now, prevCell || prev, '', '']);
      rowVals[COL_MAP_.status - 1] = CANCEL_STATUS_;
      sheet.getRange(found.row, COL_MAP_.status).setValue(CANCEL_STATUS_);
      logChange_('계약 취소', target, [
        { field: 'status', label: '진행상태', before: prev, after: CANCEL_STATUS_ },
        { field: 'cancelReason', label: '취소 사유', before: '', after: date + ' · ' + reason }
      ]);
    } else {
      if (!wasCancelled) return errorOut_('취소된 계약이 아닙니다.', 'NOT_CANCELLED');
      var back = info && info.prevStatus && String(info.prevStatus).replace(/\s+/g, '') !== CANCEL_STATUS_ ? info.prevStatus : '미진행';
      rowVals[COL_MAP_.status - 1] = back;
      var restored = deriveStatus_(rowVals);   // 체크가 있으면 체크 기준
      rowVals[COL_MAP_.status - 1] = restored;
      sheet.getRange(found.row, COL_MAP_.status).setValue(restored);
      if (info && info.row) csh.getRange(info.row, 7, 1, 2).setValues([[who, now]]);
      logChange_('계약 취소 해제', target, [{ field: 'status', label: '진행상태', before: CANCEL_STATUS_, after: restored }]);
    }

    var contract = rowToContract_(rowVals);
    contract.sheetNo = contract.no;
    contract.no = no;
    contract.row = found.row;
    if (cancel) contract.cancelInfo = { date: date, reason: reason, by: who, at: Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm') };
    else contract.cancelInfo = null;
    return jsonOut_({ ok: true, contract: contract });
  } finally {
    lock.releaseLock();
  }
}

// ─── 공사 진행 체크 · 진행상태 (2026-11-06) ───
// 체크 칸에는 체크박스(TRUE) 말고도 예전에 손으로 적은 '완료'·'O'·'✓' 등이 섞여 있음 → 모두 체크로 봄
function isCheckedVal_(v) {
  if (v === true || v === 1) return true;
  var t = String(v == null ? '' : v).trim().toUpperCase();
  return t === 'TRUE' || t === '1' || t === '완료' || t === 'O' || t === '○' || t === 'V' || t === 'Y' || t === '✓' || t === '✔' || t === '☑';
}
var CHECK_COLS_ = function () { return [COL_MAP_.chk배관, COL_MAP_.chk실내기, COL_MAP_.chk실외기, COL_MAP_.chk시운전, COL_MAP_.chk인수인계]; };
function countChecks_(row) {
  return CHECK_COLS_().filter(function (col) { return isCheckedVal_(row[col - 1]); }).length;
}
// 진행상태 = 체크박스로 자동: 5개 모두 → 완료 · 1~4개 → 진행중 · 0개 → 시트에 적힌 값(없으면 미진행)
// (예전: '진행상태' 칸을 손으로 적어야 해서 체크를 다 해도 '미진행'으로 남는 등 어긋났음)
// 체크가 하나도 없는 옛 계약은 손으로 적은 '완료'를 그대로 둠 — 과거 완료 공사가 미진행으로 바뀌지 않도록
// '취소'(2026-12-07): 계약 취소 버튼으로만 들어가는 값 — 체크와 상관없이 그대로 유지
function deriveStatus_(row) {
  var manual = String(row[COL_MAP_.status - 1] == null ? '' : row[COL_MAP_.status - 1]).replace(/\s+/g, '');
  if (manual === CANCEL_STATUS_) return CANCEL_STATUS_;
  var done = countChecks_(row);
  if (done >= 5) return '완료';
  if (done > 0) return '진행중';
  if (manual === '완료' || manual === '진행중' || manual === '미진행') return manual;
  return '미진행';
}

function rowToContract_(row) {
  var date = row[COL_MAP_.contractDate - 1];
  var iso = null;
  if (date instanceof Date && !isNaN(date.getTime())) {
    iso = Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  } else if (typeof date === 'string' && date) {
    var m = date.match(/(\d{4})년\s*(\d{1,2})월/);
    if (m) iso = m[1] + '-' + String(m[2]).padStart(2,'0') + '-01';
    else iso = date;
  }
  var totalAmount = Number(row[COL_MAP_.totalAmount - 1]) || 0;
  var paidAmount = Number(row[COL_MAP_.paidAmount - 1]) || 0;
  var balanceCell = Number(row[COL_MAP_.balance - 1]);
  var profit = Number(row[COL_MAP_.profit - 1]) || 0;
  var marginRate = Number(row[COL_MAP_.marginRate - 1]) || (totalAmount ? profit/totalAmount : 0);
  var productCostCell = row[COL_MAP_.productCost - 1];
  var productCostNum = Number(productCostCell);

  var toBool = isCheckedVal_;

  return {
    no: Number(row[COL_MAP_.no - 1]) || 0,
    contractDate: iso,
    contractDateRaw: date instanceof Date ? date.toISOString() : date,
    category: row[COL_MAP_.category - 1] || '기타',
    client: row[COL_MAP_.client - 1] || '',
    projectName: String(row[COL_MAP_.projectName - 1] || '').trim(),
    totalAmount: totalAmount,
    paidAmount: paidAmount,
    balance: isNaN(balanceCell) ? (totalAmount - paidAmount) : balanceCell,
    taxInvoiceIssued: Number(row[COL_MAP_.taxInvoiceIssued - 1]) || 0,
    taxInvoicePending: Number(row[COL_MAP_.taxInvoicePending - 1]) || 0,
    productCost: isNaN(productCostNum) ? 0 : productCostNum,
    productCostNote: typeof productCostCell === 'string' ? productCostCell : null,
    subcontractor: row[COL_MAP_.subcontractor - 1] || null,
    subcontractAmount: Number(row[COL_MAP_.subcontractAmount - 1]) || 0,
    subcontractPaid: Number(row[COL_MAP_.subcontractPaid - 1]) || 0,
    subcontractBalance: Number(row[COL_MAP_.subcontractBalance - 1]) || 0,
    incidental: Number(row[COL_MAP_.incidental - 1]) || 0,
    salesCost: Number(row[COL_MAP_.salesCost - 1]) || 0,
    profit: profit,
    marginRate: marginRate,
    status: deriveStatus_(row),
    progress: countChecks_(row) / 5,   // 시트의 진행율 칸 대신 체크로 계산 ('완료' 글자 체크도 반영)
    checks: {
      배관: toBool(row[COL_MAP_.chk배관 - 1]),
      실내기: toBool(row[COL_MAP_.chk실내기 - 1]),
      실외기: toBool(row[COL_MAP_.chk실외기 - 1]),
      시운전: toBool(row[COL_MAP_.chk시운전 - 1]),
      인수인계: toBool(row[COL_MAP_.chk인수인계 - 1])
    },
    note: row[COL_MAP_.note - 1] || null,
    drawing: row[COL_MAP_.drawing - 1] || null,
    siteInfo: row[COL_MAP_.siteInfo - 1] || null
  };
}

function readClients_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(typeof PARTNER_SHEET_NAME !== 'undefined' ? PARTNER_SHEET_NAME : '거래처관리');
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  // A:사업자번호 B:상호 C:대표자 D:주소 E:업태 F:종목 G:구분 H:최근프로젝트 I:등록증링크 J:최초등록일 K:최종수정일 L:전화번호
  var values = sheet.getRange(2, 1, lastRow - 1, 12).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (!r[0] && !r[1]) continue;
    out.push({
      bizNo: r[0] || '',
      name: r[1] || '',
      ceo: r[2] || '',
      address: r[3] || '',
      bizType: r[4] || '',
      bizItem: r[5] || '',
      category: r[6] || '',
      recentProject: r[7] || '',
      registryUrl: r[8] || '',
      regDate: r[9] instanceof Date ? Utilities.formatDate(r[9], Session.getScriptTimeZone(), 'yyyy-MM-dd') : (r[9] || null),
      updatedAt: r[10] instanceof Date ? Utilities.formatDate(r[10], Session.getScriptTimeZone(), 'yyyy-MM-dd') : (r[10] || null),
      tel: r[11] || null
    });
  }
  return out;
}

// ============================================================
// 거래처 정보 수정 · 신규 등록 — 거래처 관리 화면의 "✏️ 수정" / "+ 거래처 등록"
//  - 거래처관리(PARTNER_SHEET_NAME) 시트에만 반영한다(도급업체 등록 시트는 건드리지 않음).
//  - 사업자등록번호가 있으면 그것으로, 없으면 정규화한 상호명(_gNorm_)으로 기존 행을 찾아
//    갱신하고, 없으면 새 줄로 추가한다. 상호(name)는 계약 데이터의 거래처명과 매칭되는
//    키이므로 비워둘 수 없다.
// ============================================================
function apiSaveClient_(payload) {
  var p = payload || {};
  var name = String(p.name || '').trim();
  if (!name) return errorOut_('거래처명을 입력하세요.', 'BAD_PARAM');
  var bizNo = String(p.bizNo || '').trim();
  var nk = _gNorm_(name);

  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var pname = typeof PARTNER_SHEET_NAME !== 'undefined' ? PARTNER_SHEET_NAME : '거래처관리';
    var psheet = ss.getSheetByName(pname);
    if (!psheet) {
      psheet = ss.insertSheet(pname);
      var pheaders = ['사업자번호', '상호', '대표자', '주소', '업태', '종목', '구분', '최근프로젝트', '등록증링크', '최초등록일', '최종수정일', '전화번호'];
      psheet.getRange(1, 1, 1, pheaders.length).setValues([pheaders])
        .setBackground('#1D2330').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
      psheet.setFrozenRows(1);
    }
    var plastRow = psheet.getLastRow();
    var ptargetRow = 0;
    if (plastRow >= 2) {
      var pvals = psheet.getRange(2, 1, plastRow - 1, 12).getValues();
      for (var j = 0; j < pvals.length; j++) {
        var pRowBizNo = String(pvals[j][0] || '').trim();
        var pRowName = String(pvals[j][1] || '').trim();
        if (bizNo && pRowBizNo && pRowBizNo === bizNo) { ptargetRow = j + 2; break; }
        if (!bizNo && pRowName && _gNorm_(pRowName) === nk) { ptargetRow = j + 2; break; }
      }
    }
    var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    var result;
    if (ptargetRow) {
      var oldRow = pvals[ptargetRow - 2];
      var beforeVals = { bizNo: oldRow[0] || '', name: oldRow[1] || '', ceo: oldRow[2] || '', address: oldRow[3] || '', tel: oldRow[11] || '' };
      var afterVals = { bizNo: bizNo, name: name, ceo: p.ceo || '', address: p.address || '', tel: p.tel || '' };
      if (!bizNo) afterVals.bizNo = beforeVals.bizNo;
      if (p.isNew) ['ceo', 'address', 'tel'].forEach(function (k) { if (!String(afterVals[k]).trim()) afterVals[k] = beforeVals[k]; });
      var clientLabels_ = { bizNo:'사업자번호', name:'상호', ceo:'대표자', address:'주소', tel:'전화번호' };
      var changesForLog = [];
      Object.keys(clientLabels_).forEach(function(k) {
        if (String(beforeVals[k]) !== String(afterVals[k])) {
          changesForLog.push({ field: k, label: clientLabels_[k], before: beforeVals[k], after: afterVals[k] });
        }
      });

      if (bizNo) psheet.getRange(ptargetRow, 1).setValue(bizNo);   // 비어 있으면 기존 번호 유지
      psheet.getRange(ptargetRow, 2).setValue(name);
      // '거래처 등록'인데 이미 있는 거래처면, 빈 칸으로 기존 정보를 지우지 않음 ('수정'은 빈 칸 = 삭제)
      var write_ = function (col, v) { if (!p.isNew || String(v || '').trim()) psheet.getRange(ptargetRow, col).setValue(v || ''); };
      write_(3, p.ceo);
      write_(4, p.address);
      write_(12, p.tel);
      psheet.getRange(ptargetRow, 11).setValue(today);
      result = 'updated';
      if (changesForLog.length) logChange_('거래처정보 수정', name, changesForLog);
    } else {
      psheet.appendRow([bizNo, name, p.ceo || '', p.address || '', '', '', '', '', '', today, today, p.tel || '']);
      result = 'created';
      logChange_('거래처 신규 등록', name, [{ field:'name', label:'신규 등록', before:'', after: name + (bizNo ? ' (' + bizNo + ')' : '') }]);
    }
    return jsonOut_({ ok: true, name: name, bizNo: bizNo, result: result });
  } catch (err) {
    return errorOut_(err.message, 'SAVE_FAILED');
  }
}

// ============================================================
// 도급업체 목록 · 지출품의서 "지급 대상(도급업체)" 선택용
//  - 시트 이름 후보 중 처음 발견되는 시트를 사용 (없으면 빈 배열)
//  - 1행 = 헤더. 열 순서는 자유이며 헤더 이름으로 인식합니다.
//    사업자등록번호(사업자번호) · 상호(업체명/회사명) · 대표자(대표) · 전화번호(연락처)
//    담당자(소장) · 주소 · 은행(은행명) · 계좌번호 · 예금주
// ============================================================
var SUBCONTRACTOR_SHEET_NAMES_ = ['도급업체관리', '도급업체', '도급업체 대장', '설치팀'];

function readSubcontractors_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = null;
  for (var i = 0; i < SUBCONTRACTOR_SHEET_NAMES_.length; i++) {
    sheet = ss.getSheetByName(SUBCONTRACTOR_SHEET_NAMES_[i]);
    if (sheet) break;
  }
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var head = values[0].map(function (h) { return String(h || '').replace(/\s/g, ''); });
  function col(re) {
    for (var c = 0; c < head.length; c++) { if (re.test(head[c])) return c; }
    return -1;
  }
  var C = {
    bizNo:   col(/사업자|등록번호/),
    name:    col(/^(상호|업체명|회사명|사업자명|도급업체)/),
    ceo:     col(/대표/),
    tel:     col(/전화|연락처|휴대폰/),
    manager: col(/담당|소장/),
    address: col(/주소/),
    bank:    col(/은행/),
    account: col(/계좌/),
    holder:  col(/예금주/)
  };
  if (C.name < 0) return [];
  function cell(r, idx) { return idx >= 0 && r[idx] != null ? String(r[idx]).trim() : ''; }
  var out = [];
  for (var j = 1; j < values.length; j++) {
    var r = values[j];
    if (!cell(r, C.name)) continue;
    out.push({
      bizNo: cell(r, C.bizNo), name: cell(r, C.name), ceo: cell(r, C.ceo),
      tel: cell(r, C.tel), manager: cell(r, C.manager), address: cell(r, C.address),
      bank: cell(r, C.bank), account: cell(r, C.account), holder: cell(r, C.holder)
    });
  }
  return out;
}

// ============================================================
// 도급업체 신규 등록 · 정보 수정 저장
//  - 지출품의서 "지급 대상(도급업체)" 블록에서 업체를 새로 입력하거나
//    수정한 뒤 저장하면, 아래 두 시트에 함께 반영한다.
//    ① 도급업체 등록 시트 (SUBCONTRACTOR_SHEET_NAMES_) — 은행·계좌·예금주·담당자까지 전체 보관
//    ② 거래처관리(PARTNER_SHEET_NAME) — 사업자번호·상호·대표자·주소·전화번호만 반영(있으면 갱신, 없으면 신규)
//    사업자등록번호가 있으면 그것으로, 없으면 정규화한 상호명으로 기존 행을 찾아 갱신하고
//    없으면 새 줄로 추가한다(신규 거래처 자동 등록).
// ============================================================
function _gNorm_(v) {
  return String(v || '')
    .replace(/\(주\)|㈜|주식회사/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s/g, '')
    .toLowerCase();
}

// 도급업체 등록 시트를 찾거나(없으면 첫 번째 후보 이름으로) 새로 만들고, 헤더 열 위치를 돌려준다.
function getOrCreateSubcontractorSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = null;
  for (var i = 0; i < SUBCONTRACTOR_SHEET_NAMES_.length; i++) {
    sheet = ss.getSheetByName(SUBCONTRACTOR_SHEET_NAMES_[i]);
    if (sheet) break;
  }
  var headers = ['사업자등록번호', '상호', '대표자', '전화번호', '담당자', '주소', '은행', '계좌번호', '예금주'];
  if (!sheet) {
    sheet = ss.insertSheet(SUBCONTRACTOR_SHEET_NAMES_[0]);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers])
      .setBackground('#1D2330').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
    sheet.setFrozenRows(1);
  }
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var head = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').replace(/\s/g, ''); });
  function col(re) { for (var c = 0; c < head.length; c++) { if (re.test(head[c])) return c; } return -1; }
  var C = {
    bizNo: col(/사업자|등록번호/), name: col(/^(상호|업체명|회사명|사업자명|도급업체)/), ceo: col(/대표/),
    tel: col(/전화|연락처|휴대폰/), manager: col(/담당|소장/), address: col(/주소/),
    bank: col(/은행/), account: col(/계좌/), holder: col(/예금주/)
  };
  // 방금 만든 시트라면 위 헤더 순서 그대로 컬럼이 매핑되어 있어야 한다 — 혹시 인식 실패 시 순서대로 강제
  if (C.name < 0 && sheet.getLastRow() <= 1 && lastCol >= headers.length) {
    C = { bizNo: 0, name: 1, ceo: 2, tel: 3, manager: 4, address: 5, bank: 6, account: 7, holder: 8 };
  }
  return { sheet: sheet, C: C, width: lastCol };
}

function apiSaveSubcontractor_(payload) {
  var p = payload || {};
  var name = String(p.name || '').trim();
  if (!name) return errorOut_('업체명을 입력하세요.', 'BAD_PARAM');
  var bizNo = String(p.bizNo || '').trim();
  var nk = _gNorm_(name);

  // 보낸 항목만 갱신 — 업체명만 보내면 기존 대표자·계좌 등이 빈칸으로 지워지던 문제 방지
  var has_ = function (k) { return Object.prototype.hasOwnProperty.call(p, k) && p[k] !== undefined && p[k] !== null; };
  var result = { registry: 'skip', partner: 'skip' };
  var changesForLog = [];

  // ① 도급업체 등록 시트
  try {
    var reg = getOrCreateSubcontractorSheet_();
    var sheet = reg.sheet, C = reg.C;
    var lastRow = sheet.getLastRow();
    var targetRow = 0;
    var oldRow = null;
    if (lastRow >= 2 && C.name >= 0) {
      var vals = sheet.getRange(2, 1, lastRow - 1, reg.width).getValues();
      // 같은 업체명 줄을 먼저 찾고, 없을 때만 사업자번호로 찾음 (업체명을 고친 경우)
      // (예전: 사업자번호가 같으면 이름이 다른 업체 줄을 먼저 찾아 그 업체 이름·정보를 바꿔버림)
      // 이름이 정확히 같은 줄 → (주)·띄어쓰기만 다른 줄 → 사업자번호가 같은 줄 순서
      var exactKey = name.replace(/\s+/g, '');
      var byExact = 0, byNorm = 0, byBiz = 0;
      for (var i = 0; i < vals.length; i++) {
        var rowBizNo = C.bizNo >= 0 ? String(vals[i][C.bizNo] || '').trim() : '';
        var rowName = C.name >= 0 ? String(vals[i][C.name] || '').trim() : '';
        if (rowName && rowName.replace(/\s+/g, '') === exactKey) { byExact = i + 2; break; }
        if (!byNorm && rowName && _gNorm_(rowName) === nk) byNorm = i + 2;
        if (!byBiz && bizNo && rowBizNo && rowBizNo === bizNo) byBiz = i + 2;
      }
      targetRow = byExact || byNorm || byBiz;
      if (targetRow) oldRow = vals[targetRow - 2];
    }
    var setCol = function (row, idx, val) { if (idx >= 0 && val !== undefined && val !== null) sheet.getRange(row, idx + 1).setValue(val); };
    if (targetRow) {
      var regLabels_ = { ceo:'대표자', tel:'전화번호', manager:'담당자', address:'주소', bank:'은행', account:'계좌번호', holder:'예금주' };
      var newRegVals_ = { ceo: p.ceo || '', tel: p.tel || '', manager: p.manager || '', address: p.address || '', bank: p.bank || '', account: p.account || '', holder: p.holder || '' };
      Object.keys(regLabels_).forEach(function(k) {
        var idx = C[k];
        if (idx == null || idx < 0) return;
        if (!has_(k)) return;
        var before = String((oldRow && oldRow[idx]) || '');
        var after = String(newRegVals_[k]);
        if (before !== after) changesForLog.push({ field: k, label: regLabels_[k], before: before, after: after });
      });

      if (has_('bizNo') && bizNo) setCol(targetRow, C.bizNo, bizNo);
      setCol(targetRow, C.name, name);
      ['ceo', 'tel', 'manager', 'address', 'bank', 'account', 'holder'].forEach(function (k) {
        if (has_(k)) setCol(targetRow, C[k], p[k]);
      });
      result.registry = 'updated';
    } else {
      var row = new Array(reg.width).fill('');
      setCol2(row, C.bizNo, bizNo); setCol2(row, C.name, name); setCol2(row, C.ceo, p.ceo || '');
      setCol2(row, C.tel, p.tel || ''); setCol2(row, C.manager, p.manager || ''); setCol2(row, C.address, p.address || '');
      setCol2(row, C.bank, p.bank || ''); setCol2(row, C.account, p.account || ''); setCol2(row, C.holder, p.holder || '');
      function setCol2(arr, idx, val) { if (idx >= 0) arr[idx] = val; }
      sheet.appendRow(row);
      result.registry = 'created';
    }
  } catch (err) {
    result.registry = 'error: ' + err.message;
  }

  // ② 거래처관리 (사업자번호·상호·대표자·주소·전화번호만)
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var pname = typeof PARTNER_SHEET_NAME !== 'undefined' ? PARTNER_SHEET_NAME : '거래처관리';
    var psheet = ss.getSheetByName(pname);
    if (!psheet) {
      psheet = ss.insertSheet(pname);
      var pheaders = ['사업자번호', '상호', '대표자', '주소', '업태', '종목', '구분', '최근프로젝트', '등록증링크', '최초등록일', '최종수정일', '전화번호'];
      psheet.getRange(1, 1, 1, pheaders.length).setValues([pheaders])
        .setBackground('#1D2330').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
      psheet.setFrozenRows(1);
    }
    var plastRow = psheet.getLastRow();
    var ptargetRow = 0;
    if (plastRow >= 2) {
      var pvals = psheet.getRange(2, 1, plastRow - 1, 12).getValues();
      var pExact = 0, pNorm = 0, pByBiz = 0, pKey = name.replace(/\s+/g, '');
      for (var j = 0; j < pvals.length; j++) {
        var pRowBizNo = String(pvals[j][0] || '').trim();
        var pRowName = String(pvals[j][1] || '').trim();
        if (pRowName && pRowName.replace(/\s+/g, '') === pKey) { pExact = j + 2; break; }
        if (!pNorm && pRowName && _gNorm_(pRowName) === nk) pNorm = j + 2;
        if (!pByBiz && bizNo && pRowBizNo && pRowBizNo === bizNo) pByBiz = j + 2;
      }
      ptargetRow = pExact || pNorm || pByBiz;
    }
    var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    if (ptargetRow) {
      if (bizNo) psheet.getRange(ptargetRow, 1).setValue(bizNo);   // 비어 있으면 기존 번호 유지
      psheet.getRange(ptargetRow, 2).setValue(name);
      if (has_('ceo')) psheet.getRange(ptargetRow, 3).setValue(p.ceo);
      if (p.address) psheet.getRange(ptargetRow, 4).setValue(p.address);
      if (p.tel) psheet.getRange(ptargetRow, 12).setValue(p.tel);
      psheet.getRange(ptargetRow, 11).setValue(today);
      // 구분이 비어있으면 도급업체로 채워둔다 (기존 값이 있으면 보존)
      if (!String(psheet.getRange(ptargetRow, 7).getValue() || '').trim()) psheet.getRange(ptargetRow, 7).setValue('도급업체');
      result.partner = 'updated';
    } else {
      psheet.appendRow([bizNo, name, p.ceo || '', p.address || '', '', '', '도급업체', '', '', today, today, p.tel || '']);
      result.partner = 'created';
    }
  } catch (err) {
    result.partner = 'error: ' + err.message;
  }

  if (changesForLog.length) {
    logChange_('도급업체정보 수정', name, changesForLog);
  } else if (result.registry === 'created') {
    logChange_('도급업체 신규 등록', name, [{ field:'name', label:'신규 등록', before:'', after: name + (bizNo ? ' (' + bizNo + ')' : '') }]);
  }

  return jsonOut_({ ok: true, name: name, bizNo: bizNo, result: result });
}

function readExpenseHistory_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var name = typeof EXPENSE_LOG_SHEET_NAME !== 'undefined' ? EXPENSE_LOG_SHEET_NAME : '지출품의서이력';
  var sheet = ss.getSheetByName(name);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  // A:문서번호 B:작성일 C:현장명 D:거래처 E:도급업체 F:요청금액 G:전회기성 H:누계기성 I:도급금액 J:잔액 K:작성자
  var values = sheet.getRange(2, 1, lastRow - 1, 11).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (!r[0]) continue;
    out.push({
      docNo: r[0], date: r[1] instanceof Date ? Utilities.formatDate(r[1], Session.getScriptTimeZone(), 'yyyy-MM-dd') : r[1],
      site: r[2], client: r[3], subcontractor: r[4],
      requestAmount: Number(r[5]) || 0, prevProgress: Number(r[6]) || 0, totalProgress: Number(r[7]) || 0,
      contractAmount: Number(r[8]) || 0, balance: Number(r[9]) || 0, author: r[10]
    });
  }
  return out;
}

// ============================================================
// 집계 유틸 (백엔드에서 계산 → 프론트 부하 감소)
// ============================================================

function computeSummary_(contracts) {
  var total = 0, paid = 0, balance = 0, profit = 0;
  var 완료 = 0, 진행중 = 0, 미진행 = 0;
  contracts.forEach(function(c) {
    total += c.totalAmount || 0;
    paid += c.paidAmount || 0;
    balance += c.balance || 0;
    profit += c.profit || 0;
    if (c.status === '완료') 완료++;
    else if (c.status === '진행중') 진행중++;
    else 미진행++;
  });
  return { totalAmount: total, paidAmount: paid, balance: balance, profit: profit,
           statusCounts: { 완료: 완료, 진행중: 진행중, 미진행: 미진행 } };
}

function aggregateCategory_(contracts) {
  var m = {};
  contracts.forEach(function(c) {
    var key = c.category || '기타';
    if (!m[key]) m[key] = { name:key, count:0, total:0, paid:0, balance:0, profit:0 };
    m[key].count++; m[key].total += c.totalAmount; m[key].paid += c.paidAmount;
    m[key].balance += c.balance; m[key].profit += c.profit;
  });
  return Object.keys(m).map(function(k) {
    var v = m[k]; v.marginRate = v.total ? v.profit/v.total : 0; return v;
  }).sort(function(a,b) { return b.total - a.total; });
}

function aggregateClients_(contracts) {
  var m = {};
  contracts.forEach(function(c) {
    var name = c.client;
    if (!m[name]) m[name] = { name:name, count:0, total:0, paid:0, balance:0, categories:{} };
    m[name].count++; m[name].total += c.totalAmount; m[name].paid += c.paidAmount; m[name].balance += c.balance;
    m[name].categories[c.category] = true;
  });
  return Object.keys(m).map(function(k) {
    var v = m[k]; v.categories = Object.keys(v.categories); return v;
  }).sort(function(a,b) { return b.total - a.total; });
}

function aggregateMonthly_(contracts) {
  var m = {};
  contracts.forEach(function(c) {
    if (!c.contractDate) return;
    var ym = c.contractDate.substring(0,7);
    if (!m[ym]) m[ym] = { month:ym, count:0, total:0, paid:0, balance:0, profit:0 };
    m[ym].count++; m[ym].total += c.totalAmount; m[ym].paid += c.paidAmount;
    m[ym].balance += c.balance; m[ym].profit += c.profit;
  });
  return Object.keys(m).sort().map(function(k) { return m[k]; });
}

function topBalance_(contracts, n) {
  return contracts.filter(function(c) { return c.balance > 0; })
    .sort(function(a,b) { return b.balance - a.balance; })
    .slice(0, n);
}

// ============================================================
// ═══════════════════════════════════════════════════════════════
//  수금 누적 관리 · 수금이력 시트
// ═══════════════════════════════════════════════════════════════
// 시트: 수금이력
// 컬럼: A no · B contractNo · C roundNo · D paymentDate ·
//       E amount · F method · G note · H createdAt · I createdBy
// ============================================================

var PAYMENT_SHEET_NAME_ = '수금이력';
var PAYMENT_COL_MAP_ = {
  no: 1, contractNo: 2, roundNo: 3, paymentDate: 4,
  amount: 5, method: 6, note: 7, createdAt: 8, createdBy: 9
};
var PAYMENT_LAST_COL_ = 9;

function getPaymentSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(PAYMENT_SHEET_NAME_);
  if (!sheet) {
    sheet = ss.insertSheet(PAYMENT_SHEET_NAME_);
    // 헤더 작성
    sheet.getRange(1, 1, 1, PAYMENT_LAST_COL_).setValues([[
      'no', 'contractNo', 'roundNo', 'paymentDate',
      'amount', 'method', 'note', 'createdAt', 'createdBy'
    ]]);
    sheet.getRange(1, 1, 1, PAYMENT_LAST_COL_)
         .setBackground('#F3F3EE').setFontWeight('bold').setFontSize(10);
    sheet.setFrozenRows(1);
    // 컬럼 폭
    sheet.setColumnWidth(1, 50);   // no
    sheet.setColumnWidth(2, 80);   // contractNo
    sheet.setColumnWidth(3, 60);   // roundNo
    sheet.setColumnWidth(4, 100);  // paymentDate
    sheet.setColumnWidth(5, 110);  // amount
    sheet.setColumnWidth(6, 100);  // method
    sheet.setColumnWidth(7, 240);  // note
  }
  return sheet;
}

function paymentRowToObj_(row) {
  var d = row[PAYMENT_COL_MAP_.paymentDate - 1];
  var dateStr = null;
  if (d instanceof Date && !isNaN(d.getTime())) {
    dateStr = Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  } else if (d) {
    dateStr = String(d);
  }
  var created = row[PAYMENT_COL_MAP_.createdAt - 1];
  var createdIso = created instanceof Date ? created.toISOString() : (created || null);
  return {
    no: Number(row[PAYMENT_COL_MAP_.no - 1]) || 0,
    contractNo: Number(row[PAYMENT_COL_MAP_.contractNo - 1]) || 0,
    roundNo: Number(row[PAYMENT_COL_MAP_.roundNo - 1]) || 0,
    paymentDate: dateStr,
    amount: Number(row[PAYMENT_COL_MAP_.amount - 1]) || 0,
    method: row[PAYMENT_COL_MAP_.method - 1] || '',
    note: row[PAYMENT_COL_MAP_.note - 1] || '',
    createdAt: createdIso,
    createdBy: row[PAYMENT_COL_MAP_.createdBy - 1] || ''
  };
}

// 특정 계약의 수금 목록 (roundNo 순 정렬)
function apiListPayments_(contractNo) {
  contractNo = Number(contractNo);
  if (!contractNo) return errorOut_('계약 번호가 필요합니다.', 'BAD_PARAM');
  var sheet = getPaymentSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return jsonOut_({ ok: true, payments: [] });
  var values = sheet.getRange(2, 1, lastRow - 1, PAYMENT_LAST_COL_).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    if (Number(values[i][PAYMENT_COL_MAP_.contractNo - 1]) === contractNo) {
      out.push(paymentRowToObj_(values[i]));
    }
  }
  out.sort(function(a, b) { return a.roundNo - b.roundNo; });
  return jsonOut_({ ok: true, payments: out });
}

// 수금 회차 추가
// payload: { contractNo, paymentDate, amount, method, note }
function apiCreatePayment_(payload) {
  var contractNo = Number(payload.contractNo);
  if (!contractNo) return errorOut_('계약 번호가 필요합니다.', 'BAD_PARAM');
  var amount = Number(payload.amount);
  if (!(amount > 0)) return errorOut_('수금액은 0보다 커야 합니다.', 'BAD_PARAM');

  var sheet = getPaymentSheet_();
  var lastRow = sheet.getLastRow();

  // 다음 no · 이 계약의 다음 roundNo
  var nextNo = 1;
  var nextRound = 1;
  if (lastRow >= 2) {
    var values = sheet.getRange(2, 1, lastRow - 1, PAYMENT_LAST_COL_).getValues();
    for (var i = 0; i < values.length; i++) {
      var n = Number(values[i][PAYMENT_COL_MAP_.no - 1]) || 0;
      if (n >= nextNo) nextNo = n + 1;
      if (Number(values[i][PAYMENT_COL_MAP_.contractNo - 1]) === contractNo) {
        var r = Number(values[i][PAYMENT_COL_MAP_.roundNo - 1]) || 0;
        if (r >= nextRound) nextRound = r + 1;
      }
    }
  }

  var newRow = Math.max(lastRow + 1, 2);
  var user = Session.getActiveUser().getEmail() || '';
  var paymentDate = payload.paymentDate ? new Date(payload.paymentDate) : new Date();

  var rowData = new Array(PAYMENT_LAST_COL_).fill('');
  rowData[PAYMENT_COL_MAP_.no - 1] = nextNo;
  rowData[PAYMENT_COL_MAP_.contractNo - 1] = contractNo;
  rowData[PAYMENT_COL_MAP_.roundNo - 1] = nextRound;
  rowData[PAYMENT_COL_MAP_.paymentDate - 1] = paymentDate;
  rowData[PAYMENT_COL_MAP_.amount - 1] = amount;
  rowData[PAYMENT_COL_MAP_.method - 1] = payload.method || '';
  rowData[PAYMENT_COL_MAP_.note - 1] = payload.note || '';
  rowData[PAYMENT_COL_MAP_.createdAt - 1] = new Date();
  rowData[PAYMENT_COL_MAP_.createdBy - 1] = user;

  sheet.getRange(newRow, 1, 1, PAYMENT_LAST_COL_).setValues([rowData]);

  // 계약관리 시트의 paidAmount 합계 자동 갱신
  var paidContract = syncContractPaidAmount_(contractNo);

  SpreadsheetApp.flush();
  var saved = paymentRowToObj_(sheet.getRange(newRow, 1, 1, PAYMENT_LAST_COL_).getValues()[0]);
  return jsonOut_({ ok: true, payment: saved, contract: paidContract || null });
}

// 수금 회차 수정
// payload: { no, paymentDate?, amount?, method?, note? }
function apiUpdatePayment_(payload) {
  var no = Number(payload.no);
  if (!no) return errorOut_('수금 no 가 필요합니다.', 'BAD_PARAM');
  var sheet = getPaymentSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return errorOut_('수금 이력이 없습니다.', 'NOT_FOUND');
  var noValues = sheet.getRange(2, PAYMENT_COL_MAP_.no, lastRow - 1, 1).getValues();
  var targetRow = -1;
  var contractNo = 0;
  for (var i = 0; i < noValues.length; i++) {
    if (Number(noValues[i][0]) === no) {
      targetRow = 2 + i;
      contractNo = Number(sheet.getRange(targetRow, PAYMENT_COL_MAP_.contractNo).getValue());
      break;
    }
  }
  if (targetRow < 0) return errorOut_('수금 행을 찾지 못했습니다: #' + no, 'NOT_FOUND');

  if (payload.paymentDate) sheet.getRange(targetRow, PAYMENT_COL_MAP_.paymentDate).setValue(new Date(payload.paymentDate));
  if (payload.amount != null) sheet.getRange(targetRow, PAYMENT_COL_MAP_.amount).setValue(Number(payload.amount) || 0);
  if (payload.method != null) sheet.getRange(targetRow, PAYMENT_COL_MAP_.method).setValue(payload.method);
  if (payload.note != null) sheet.getRange(targetRow, PAYMENT_COL_MAP_.note).setValue(payload.note);

  var paidContract = syncContractPaidAmount_(contractNo);
  SpreadsheetApp.flush();
  var saved = paymentRowToObj_(sheet.getRange(targetRow, 1, 1, PAYMENT_LAST_COL_).getValues()[0]);
  return jsonOut_({ ok: true, payment: saved, contract: paidContract || null });
}

// 수금 회차 삭제
// payload: { no }
function apiDeletePayment_(payload) {
  var no = Number(payload.no);
  if (!no) return errorOut_('수금 no 가 필요합니다.', 'BAD_PARAM');
  var sheet = getPaymentSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return errorOut_('수금 이력이 없습니다.', 'NOT_FOUND');
  var noValues = sheet.getRange(2, PAYMENT_COL_MAP_.no, lastRow - 1, 1).getValues();
  var targetRow = -1;
  var contractNo = 0;
  for (var i = 0; i < noValues.length; i++) {
    if (Number(noValues[i][0]) === no) {
      targetRow = 2 + i;
      contractNo = Number(sheet.getRange(targetRow, PAYMENT_COL_MAP_.contractNo).getValue());
      break;
    }
  }
  if (targetRow < 0) return errorOut_('수금 행을 찾지 못했습니다: #' + no, 'NOT_FOUND');

  sheet.deleteRow(targetRow);
  var paidContract = syncContractPaidAmount_(contractNo);
  SpreadsheetApp.flush();
  return jsonOut_({ ok: true, deleted: no, contract: paidContract || null });
}

// 계약관리 시트의 paidAmount 를 수금이력 합계로 동기화
function syncContractPaidAmount_(contractNo) {
  if (!contractNo) return;
  var pSheet = getPaymentSheet_();
  var lastRow = pSheet.getLastRow();
  var total = 0;
  if (lastRow >= 2) {
    var values = pSheet.getRange(2, 1, lastRow - 1, PAYMENT_LAST_COL_).getValues();
    for (var i = 0; i < values.length; i++) {
      if (Number(values[i][PAYMENT_COL_MAP_.contractNo - 1]) === contractNo) {
        total += Number(values[i][PAYMENT_COL_MAP_.amount - 1]) || 0;
      }
    }
  }
  // 계약관리 시트에서 해당 계약 행 찾아 paidAmount 업데이트
  var cSheet = getDbSheet_();
  var row = findContractRowByUid_(cSheet, contractNo);
  if (row < 0) return;
  var ov = {}; ov[COL_MAP_.paidAmount] = total;
  var r = recomputeDerivedFields_(cSheet, row, ov);          // 읽기 먼저
  cSheet.getRange(row, COL_MAP_.paidAmount).setValue(total);   // 쓰기는 뒤에 모아서
  // 화면이 전체를 다시 불러오지 않고 이 계약만 바로 고칠 수 있도록 갱신된 계약을 돌려줌
  var c = rowToContract_(r);
  c.sheetNo = c.no; c.no = Number(contractNo); c.row = row;
  return c;
}

// ═══════════════════════════════════════════════════════════════
//  지출품의서이력 · 확장 라우트
// ═══════════════════════════════════════════════════════════════

// 특정 계약의 지출품의서 이력 (드롭박스용)
// 저장 버튼으로 쌓인 행(O열 계약번호 기준)을 회차 순으로 돌려준다.
function apiExpenseHistoryByContract_(contractNo) {
  contractNo = Number(contractNo);
  if (!contractNo) return errorOut_('계약 번호가 필요합니다.', 'BAD_PARAM');
  runOneTimeRepairs_();   // 옛 계약번호 기록 바로잡기 (배포 후 한 번만)
  var res;
  try { res = readExpenseHistoryByContract_(contractNo); }
  catch (err) { return errorOut_('지출품의서 이력 조회 실패: ' + err.message, 'HISTORY_FAILED'); }
  return jsonOut_({ ok: true, history: res.history, corrections: res.corrections });
}

// 계약 한 건의 지출품의서 이력 + 정정 이력 → { history, corrections }
// (속도) 상세 JSON 열(R)은 줄마다 수십 KB 라, 시트 전체의 JSON 을 읽지 않고
//        A~Q 로 이 계약의 줄만 고른 뒤 그 줄들의 JSON 만 읽음
function readExpenseHistoryByContract_(contractNo) {
  contractNo = Number(contractNo);
  var out = [];
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(expenseLogName_());
  if (sheet && sheet.getLastRow() >= 2 && sheet.getLastColumn() >= EXPENSE_EXT_FIRST_COL_) {
      var n = sheet.getLastRow() - 1;
      var jsonCol = EXPENSE_EXT_FIRST_COL_ + EXPENSE_EXT_HEADERS_.length - 1;   // R열
      var vals = sheet.getRange(2, 1, n, jsonCol - 1).getValues();
      var hits = [];
      for (var h = 0; h < vals.length; h++) {
        if (vals[h][0] && Number(vals[h][EXPENSE_EXT_FIRST_COL_ - 1]) === contractNo) hits.push(h);
      }
      var jsons = readCellsInRows_(sheet, hits.map(function (x) { return x + 2; }), jsonCol, n + 1);
      for (var q = 0; q < hits.length; q++) {
        var i = hits[q];
        var r = vals[i];
        var detail = {};
        try { detail = JSON.parse(jsons[q] || '{}') || {}; } catch (e) { detail = {}; }
        var d = r[1];
        out.push({
          no: i + 2,                                   // 시트 행번호 (선택 키)
          docNo: r[0],
          roundNo: Number(r[EXPENSE_EXT_FIRST_COL_]) || 0,
          docDate: d instanceof Date ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd') : (d || ''),
          amount: Number(r[5]) || 0,
          prevProgress: Number(r[6]) || 0,
          totalProgress: Number(r[7]) || 0,
          subcontractor: r[4] || '',
          author: r[10] || '',
          note: detail.note || '',
          status: String(r[11]) === '정상' ? 'active' : 'cancelled',
          pdfLink: r[12] || '',
          // 지급 대상(도급업체) 스냅샷 — 전회 기성 이력 선택 시 함께 복원
          subBizNo: detail.subBizNo || '', subCeo: detail.subCeo || '',
          subManager: detail.subManager || '', subManagerTel: detail.subManagerTel || '',
          subBank: detail.subBank || '', subAccount: detail.subAccount || '', subHolder: detail.subHolder || '', subAddress: detail.subAddress || '',
          companyName: detail.companyName || '',
          productItems_JSON: JSON.stringify(detail.productItems || []),
          installItems_JSON: JSON.stringify(detail.installItems || []),
          expenseItems_JSON: JSON.stringify(detail.expenseItems || []),
          commissionItems_JSON: JSON.stringify(detail.commissionItems || []),
          // 🆕 항목별 기성 관리 — 이 회차에 설치비/제품대/영업수수료/기타경비가 실제로 포함됐는지
          // (includeInstall 이 없는 과거 저장 건은 포함(true)으로 취급)
          includeInstall: detail.includeInstall === undefined ? true : !!detail.includeInstall,
          includeProduct: !!detail.includeProduct, includeCommission: !!detail.includeCommission, includeEtc: !!detail.includeEtc,
          // 🆕 v3: 구분 · 항목별 "금회 요청" 금액(품목표 합계와 독립적으로 저장된 값 — 없으면
          // 프론트에서 품목표 합계로 폴백) · 항목별 업체명 오버라이드
          docCategory: detail.docCategory || 'install',
          productAmount: detail.productAmount === undefined ? undefined : Number(detail.productAmount) || 0,
          commissionAmount: detail.commission === undefined ? undefined : Number(detail.commission) || 0,
          etcAmount: detail.etcCost === undefined ? undefined : Number(detail.etcCost) || 0,
          productVendorName: detail.productVendorName || '', commissionVendorName: detail.commissionVendorName || '', etcVendorName: detail.etcVendorName || '',
          catNotes: detail.catNotes || {},
          productSummary: detail.productSummary || null,
          snapshot: detail.snapshot || null,
          manual: !!detail.manual
        });
      }
  }
  out.sort(function(a, b) { return a.roundNo - b.roundNo; });
  var corrections = [];
  try { corrections = readCorrections_(contractNo); } catch (e) { corrections = []; }
  return { history: out, corrections: corrections };
}

// 여러 줄의 한 칸씩 읽기 — 줄 수가 적으면 그 칸만 따로, 많으면 열 전체를 한 번에
// rows: 시트 행번호 배열, lastRow: 시트 마지막 행 → 같은 순서의 값 배열
function readCellsInRows_(sheet, rows, col, lastRow) {
  if (!rows.length) return [];
  if (rows.length > 12) {
    var first = rows[0], last = rows[rows.length - 1];
    var colVals = sheet.getRange(first, col, last - first + 1, 1).getValues();
    return rows.map(function (r) { return colVals[r - first][0]; });
  }
  return rows.map(function (r) { return sheet.getRange(r, col).getValue(); });
}

// 지출품의서 저장 (PDF 없이 이력만) · 저장 버튼 전용
// payload: { contractNo, roundNo, docDate, manager, subcontractor, amount, prevProgress, note,
//            productItems, installItems, expenseItems, commissionItems, attachments,
//            subBizNo, subCeo, subManager, subManagerTel, subBank, subAccount, subHolder,
//            companyName, commission, etcCost, grandTotal }
// ※ 지출품의서이력 시트 A~N 은 PDF 생성(ExpenseRequest.gs)과 공유하고,
//   O~R(계약번호·회차·저장일시·상세JSON)열은 이 저장 기능이 추가로 사용한다.
// (속도 v3.19) 예전에는 브라우저가 저장 → 계약 총액 저장 → 이력 다시 조회 를 차례로 3번 요청했음.
//   이제 한 번의 요청에서 모두 처리:
//   - p.budgetPatch : 화면에서 고친 계약 총액도 같은 쓰기로 반영 (응답 budgetFields)
//   - p.returnHistory : 저장 후 이 계약의 회차 이력·정정 이력을 함께 돌려줌 (응답 history/corrections)
//   - 계약관리 시트는 한 번만 읽음 (예전 3번)
function apiSaveExpense_(payload) {
  try {
    var p = payload || {};
    var contractNo = Number(p.contractNo);
    var found = contractNo ? findContractByUid_(getDbSheet_(), contractNo) : null;
    var known = null;
    if (found) {
      known = rowToContract_(found.values);
      known.sheetNo = known.no; known.no = contractNo; known.row = found.row;
    }
    var saved = appendExpenseLogEntry_(p, known);
    // 지출품의서에 입력한 설치비/제품대/영업수수료/기타경비를 계약 총액에도 반영
    // (수기로 추가한 과거 지급이력은 자동 채움을 하지 않음 — 화면에서 직접 고친 총액만 반영)
    var hasBudget = p.budgetPatch && Object.keys(p.budgetPatch).length;
    var sync = (p.manual && !hasBudget) ? { ok: true, updated: [] }
      : syncContractAmountsFromExpense_(contractNo, p, found, p.budgetPatch);
    var out = { ok: true, entry: saved, contractSync: sync, budgetFields: (sync && sync.budgetFields) || [] };
    if (sync && sync.contract) out.contract = sync.contract;
    if (p.returnHistory) {
      try {
        var hist = readExpenseHistoryByContract_(contractNo);
        out.history = hist.history;
        out.corrections = hist.corrections;
      } catch (e) { /* 이력 조회 실패는 저장 결과에 영향 없음 — 화면이 따로 다시 조회 */ }
    }
    return jsonOut_(out);
  } catch (err) {
    return errorOut_(err.message, 'SAVE_FAILED');
  }
}

// 저장된 회차(지출품의서이력 한 줄)를 취소 처리 — 기록/상세 JSON은 시트에 그대로 남기고
// 상태(L열)만 "취소됨"으로 바꾼다. 화면의 "설치비 기성" 표·전회 기성 이력에서는
// status:'cancelled' 인 행을 걸러내므로 목록에서 즉시 사라진다.
// payload: { contractNo, no }  ※ no = apiExpenseHistoryByContract_ 가 돌려준 시트 행번호
function apiCancelExpenseRound_(payload) {
  var p = payload || {};
  var contractNo = Number(p.contractNo);
  var row = Number(p.no);
  if (!contractNo || !row || row < 2) return errorOut_('삭제할 회차 정보가 올바르지 않습니다.', 'BAD_PARAM');
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(expenseLogName_());
    if (!sheet || row > sheet.getLastRow()) return errorOut_('해당 회차 기록을 찾을 수 없습니다.', 'NOT_FOUND');
    var docNo = sheet.getRange(row, 1).getValue();
    if (!docNo) return errorOut_('해당 회차 기록을 찾을 수 없습니다.', 'NOT_FOUND');
    var rowContractNo = Number(sheet.getRange(row, EXPENSE_EXT_FIRST_COL_).getValue());
    if (rowContractNo !== contractNo) return errorOut_('계약 번호가 일치하지 않아 삭제할 수 없습니다.', 'MISMATCH');
    var curStatus = String(sheet.getRange(row, 12).getValue() || '');
    if (curStatus === '취소됨') return jsonOut_({ ok: true, alreadyCancelled: true, docNo: docNo });
    sheet.getRange(row, 12).setValue('취소됨');
    return jsonOut_({ ok: true, docNo: docNo });
  } catch (err) {
    return errorOut_(err.message, 'CANCEL_FAILED');
  }
}

// ═══════════════════════════════════════════════════════════════
//  옛 계약번호로 저장된 기록 바로잡기 (2026-11-25)
// ═══════════════════════════════════════════════════════════════
// 고유ID(2026-09-30) 도입 전에는 계약관리 시트의 NO 를 그대로 키로 썼다. 그 사이 시트의 행을
// 지우면서 NO 가 한 칸씩 당겨졌고, 고유ID 는 '당겨진 뒤의 NO' 로 매겨졌다.
// 그래서 그 전에 저장한 지출품의서·내역서가 옛 번호에 남아
//   - 원래 프로젝트에서는 사라지고 (예: 세미산업 AHU공사 1차 → 옛 번호 106)
//   - 지금 그 번호를 가진 다른 프로젝트에 끼어 보였다 (예: 106 = 가정용 스텐드 냉방기 납품)
// 현장명(지출품의서이력 C열)·내역서 파일명으로 원래 프로젝트를 찾아 지금의 고유ID 로 옮긴다.
//  - 현장명이 지금 계약과 같으면 건드리지 않음 · 같은 현장명 계약이 둘 이상이면 건드리지 않음
//  - 옮긴 옛 기록과 같은 회차에 더 최근 '정상' 기록이 있으면 옛 기록은 '취소됨'(중복 집계 방지,
//    L열을 '정상'으로 바꾸면 되살아남)
//  - 바꾼 내용은 모두 변경이력 시트에 남김
// 자동: 새 버전 배포 후 지출품의서·내역서를 처음 열 때 한 번 실행 (스크립트 속성에 완료 표시)
// 수동: Apps Script 편집기에서 previewOrphanRecordRepair (미리보기) / applyOrphanRecordRepair (적용)
var ORPHAN_REPAIR_KEY_ = 'repairOrphanContractRecords_v1';

function previewOrphanRecordRepair() {
  var r = repairOrphanContractRecords_(true);
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}
function applyOrphanRecordRepair() {
  var r = repairOrphanContractRecords_(false);
  PropertiesService.getScriptProperties().setProperty(ORPHAN_REPAIR_KEY_, new Date().toISOString());
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

function runOneTimeRepairs_() {
  try {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty(ORPHAN_REPAIR_KEY_)) return;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) return;
    try {
      if (props.getProperty(ORPHAN_REPAIR_KEY_)) return;
      repairOrphanContractRecords_(false);
      props.setProperty(ORPHAN_REPAIR_KEY_, new Date().toISOString());
    } finally { lock.releaseLock(); }
  } catch (e) {
    Logger.log('runOneTimeRepairs_ 실패: ' + e.message);
  }
}

// 시트 값(Date 또는 "2026-09-21 22:29:06" / "2026. 9. 27 오후 7:55:44") → ms (모르면 0)
function repairTime_(v) {
  if (v instanceof Date) return v.getTime();
  var s = String(v || '').trim();
  var m = s.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})\D*?(오전|오후)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return 0;
  var h = Number(m[5]);
  if (m[4] === '오후' && h < 12) h += 12;
  if (m[4] === '오전' && h === 12) h = 0;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, Number(m[6]), Number(m[7] || 0)).getTime();
}

function repairOrphanContractRecords_(dryRun) {
  var norm = function (s) { return String(s || '').replace(/\s+/g, '').toLowerCase(); };
  var contracts = readContracts_();
  var nameOf = {}, uidsByName = {}, names = [];
  contracts.forEach(function (c) {
    var n = norm(c.projectName);
    nameOf[c.no] = n;
    if (!n) return;
    if (!uidsByName[n]) { uidsByName[n] = []; names.push(n); }
    uidsByName[n].push(c.no);
  });
  var uidOfName = function (n) { var l = uidsByName[n]; return l && l.length === 1 ? l[0] : 0; };
  var report = { dryRun: !!dryRun, expense: [], cancelled: [], items: [], itemsSkipped: [], corrections: [] };
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var logChanges = [];

  // ① 지출품의서이력 — C열 현장명으로 판단
  var oldNoLastUse = {};   // 옛 번호 → { to, t: 그 번호로 마지막 저장한 시각 }
  var movedRows = {};      // 시트 행번호 → { from, to }
  var log = ss.getSheetByName(expenseLogName_());
  if (log && log.getLastRow() >= 2 && log.getLastColumn() >= EXPENSE_EXT_FIRST_COL_ + 2) {
    var n = log.getLastRow() - 1;
    var NO = EXPENSE_EXT_FIRST_COL_ - 1, RD = EXPENSE_EXT_FIRST_COL_, SV = EXPENSE_EXT_FIRST_COL_ + 1;
    var vals = log.getRange(2, 1, n, EXPENSE_EXT_FIRST_COL_ + 2).getValues();   // A~Q
    var nos = vals.map(function (r) { return [r[NO]]; });
    for (var i = 0; i < n; i++) {
      var r = vals[i];
      var cur = Number(r[NO]) || 0;
      var site = norm(r[2]);
      if (!r[0] || !cur || !site || nameOf[cur] === site) continue;
      var to = uidOfName(site);
      if (!to || to === cur) continue;
      nos[i][0] = to;
      movedRows[i + 2] = { from: cur, to: to };
      var t = repairTime_(r[SV]);
      var k = cur + '>' + to;
      if (!oldNoLastUse[k] || oldNoLastUse[k].t < t) oldNoLastUse[k] = { from: cur, to: to, t: t };
      report.expense.push({ row: i + 2, docNo: r[0], site: String(r[2]), round: r[RD], status: r[11], from: cur, to: to });
      logChanges.push({ label: '지출품의서이력 ' + (i + 2) + '행 ' + String(r[2]).trim() + ' ' + r[RD] + '차', before: cur, after: to });
    }
    // 옮긴 '정상' 기록과 같은 계약·같은 회차에 더 최근 '정상' 기록이 있으면 옛 기록은 취소
    var cancelRows = [];
    Object.keys(movedRows).forEach(function (rowStr) {
      var row = Number(rowStr), a = vals[row - 2];
      if (String(a[11]) !== '정상') return;
      var ta = repairTime_(a[SV]);
      for (var j = 0; j < n; j++) {
        if (j === row - 2 || !vals[j][0] || String(vals[j][11]) !== '정상') continue;
        if (Number(nos[j][0]) !== movedRows[row].to || Number(vals[j][RD]) !== Number(a[RD])) continue;
        if (repairTime_(vals[j][SV]) > ta) { cancelRows.push(row); break; }
      }
    });
    cancelRows.forEach(function (row) {
      var a = vals[row - 2];
      report.cancelled.push({ row: row, docNo: a[0], site: String(a[2]), round: a[RD], subcontractor: String(a[4]), amount: a[5] });
      logChanges.push({ label: '지출품의서이력 ' + row + '행 ' + String(a[2]).trim() + ' ' + a[RD] + '차 (같은 회차 최근 기록 있음)', before: '정상', after: '취소됨' });
    });
    if (!dryRun && report.expense.length) {
      log.getRange(2, EXPENSE_EXT_FIRST_COL_, n, 1).setValues(nos);
      cancelRows.forEach(function (row) { log.getRange(row, 12).setValue('취소됨'); });
    }
  }

  // ② 기성정정이력 — 옮긴 지출품의서 줄(시트행)을 가리키는 정정 기록도 같이
  var corr = ss.getSheetByName(typeof CORRECTION_SHEET_NAME_ !== 'undefined' ? CORRECTION_SHEET_NAME_ : '기성정정이력');
  if (corr && corr.getLastRow() >= 2 && Object.keys(movedRows).length) {
    var cn = corr.getLastRow() - 1;
    var cv = corr.getRange(2, 1, cn, 6).getValues();
    var cnos = cv.map(function (r) { return [r[1]]; });
    var cChanged = false;
    for (var q = 0; q < cn; q++) {
      var mv = movedRows[Number(cv[q][5])];
      if (!mv || Number(cv[q][1]) !== mv.from) continue;
      cnos[q][0] = mv.to; cChanged = true;
      report.corrections.push({ row: q + 2, from: mv.from, to: mv.to });
      logChanges.push({ label: '기성정정이력 ' + (q + 2) + '행', before: mv.from, after: mv.to });
    }
    if (!dryRun && cChanged) corr.getRange(2, 2, cn, 1).setValues(cnos);
  }

  // ③ 계약내역서 — 내역 JSON 의 파일명·현장명으로 판단, 이름이 없는 줄은
  //    지출품의서이력에서 확인된 '옛 번호 → 새 번호' 중 옛 번호를 마지막으로 쓴 시각 이전에 저장된 것만
  var items = ss.getSheetByName(CONTRACT_ITEMS_SHEET_);
  if (items && items.getLastRow() >= 2) {
    var inN = items.getLastRow() - 1;
    var iv = items.getRange(2, 1, inN, 4).getValues();
    var inos = iv.map(function (r) { return [r[0]]; });
    var have = {};
    iv.forEach(function (r) { have[Number(r[0]) + '|' + r[1]] = true; });
    var siteOfJson = function (txt) {
      var o; try { o = JSON.parse(txt || '{}') || {}; } catch (e) { return ''; }
      var cands = [o.filename, o.terms && o.terms.siteName, o.subcontractTerms && o.subcontractTerms.siteName]
        .map(norm).filter(Boolean);
      var best = '';
      cands.forEach(function (c) { names.forEach(function (nm) { if (nm.length > best.length && c.indexOf(nm) >= 0) best = nm; }); });
      return best;
    };
    var plan = [];
    for (var x = 0; x < inN; x++) {
      var curNo = Number(iv[x][0]) || 0;
      if (!curNo) continue;
      var kind = String(iv[x][1] || '');
      var named = siteOfJson(iv[x][2]);
      var target = 0, why = '';
      if (named) {
        if (named === nameOf[curNo]) continue;
        // 파일명에 지금 계약의 현장명도 들어 있으면(이름이 서로 포함되는 경우) 그대로 둠
        if (nameOf[curNo] && String(iv[x][2]).replace(/\s+/g, '').toLowerCase().indexOf(nameOf[curNo]) >= 0) continue;
        target = uidOfName(named); why = '파일명';
      } else {
        var tx = repairTime_(iv[x][3]);
        Object.keys(oldNoLastUse).forEach(function (k) {
          var u = oldNoLastUse[k];
          if (u.from === curNo && tx && u.t && tx <= u.t) { target = u.to; why = '옛 번호 사용 기간'; }
        });
      }
      if (!target || target === curNo) continue;
      plan.push({ x: x, from: curNo, to: target, kind: kind, why: why });
    }
    var iChanged = false;
    plan.forEach(function (p) {
      if (have[p.to + '|' + p.kind]) { report.itemsSkipped.push({ row: p.x + 2, from: p.from, to: p.to, kind: p.kind, reason: '새 번호에 같은 구분 내역이 이미 있음' }); return; }
      have[p.to + '|' + p.kind] = true;
      inos[p.x][0] = p.to; iChanged = true;
      report.items.push({ row: p.x + 2, from: p.from, to: p.to, kind: p.kind, by: p.why });
      logChanges.push({ label: '계약내역서 ' + (p.x + 2) + '행 ' + p.kind, before: p.from, after: p.to });
    });
    if (!dryRun && iChanged) items.getRange(2, 1, inN, 1).setValues(inos);
  }

  if (!dryRun && logChanges.length) logChange_('기록 연결 복구', '옛 계약번호 → 고유ID', logChanges);
  return report;
}

var EXPENSE_EXT_FIRST_COL_ = 15;   // O열
var EXPENSE_EXT_HEADERS_ = ['계약번호', '회차', '저장일시', '상세(JSON)'];

// ============================================================
// 지난 회차 정정 (관리자 전용) — v3.17
//  - 품의서 회차: 지출품의서이력 시트의 그 줄에서 해당 항목 금액·작성일을 고치고
//    상세 JSON 의 snapshot(화면 복원값)과 corrections 에도 반영
//  - 수기 회차: 계약내역서 시트의 그 항목 history 에서 해당 줄을 고침
//  - 어느 쪽이든 "기성정정이력" 시트에 변경 전/후 · 사유 · 수정자를 한 줄씩 남김
// ============================================================
var CORRECTION_SHEET_NAME_ = '기성정정이력';
var CORRECTION_HEADERS_ = ['일시', '계약번호', '항목', '회차', '구분', '시트행', '변경 전 금액', '변경 후 금액', '변경 전 지급일', '변경 후 지급일', '사유', '수정자'];
var CORRECTION_CATS_ = { product: '제품대', install: '설치비', etc: '기타경비', commission: '영업수수료' };

function getCorrectionSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CORRECTION_SHEET_NAME_);
  if (!sh) {
    sh = ss.insertSheet(CORRECTION_SHEET_NAME_);
    sh.getRange(1, 1, 1, CORRECTION_HEADERS_.length).setValues([CORRECTION_HEADERS_]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function fmtYmd_(v) {
  if (v instanceof Date || Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return String(v || '').slice(0, 10);
}

// 계약별 정정 이력 (최근 것이 먼저)
function readCorrections_(contractNo) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CORRECTION_SHEET_NAME_);
  if (!sh || sh.getLastRow() < 2) return [];
  var keyOf = {};
  Object.keys(CORRECTION_CATS_).forEach(function (k) { keyOf[CORRECTION_CATS_[k]] = k; });
  var out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, CORRECTION_HEADERS_.length).getValues().forEach(function (r) {
    if (Number(r[1]) !== Number(contractNo)) return;
    var at = r[0] instanceof Date ? Utilities.formatDate(r[0], Session.getScriptTimeZone(), 'MM.dd HH:mm') : String(r[0] || '');
    out.push({
      at: at, category: keyOf[String(r[2])] || String(r[2]), roundNo: Number(r[3]) || 0,
      kind: String(r[4]) === '수기' ? 'manual' : 'doc', no: Number(r[5]) || null,
      beforeAmount: Number(r[6]) || 0, afterAmount: Number(r[7]) || 0,
      beforeDate: fmtYmd_(r[8]), afterDate: fmtYmd_(r[9]),
      reason: String(r[10] || ''), by: String(r[11] || '')
    });
  });
  return out.reverse();
}

// 지출품의서이력 한 줄에서 항목별 금액 (프런트 _roundBreakdown 과 같은 규칙)
function expenseCategoryAmount_(r, detail, cat) {
  var sum = function (items, key) {
    return (items || []).reduce(function (s, it) {
      return s + (key === 'amount' ? (Number(it.amount) || 0) : (Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
    }, 0);
  };
  var has = function (v) { return v !== undefined && v !== null && v !== ''; };
  if (cat === 'install') return (detail.includeInstall === undefined || detail.includeInstall) ? (Number(r[5]) || 0) : 0;
  if (cat === 'product') return !detail.includeProduct ? 0 : (has(detail.productAmount) ? Number(detail.productAmount) || 0 : sum(detail.productItems, 'qty'));
  if (cat === 'etc') return !detail.includeEtc ? 0 : (has(detail.etcCost) ? Number(detail.etcCost) || 0 : sum(detail.expenseItems, 'amount'));
  if (cat === 'commission') return !detail.includeCommission ? 0 : (has(detail.commission) ? Number(detail.commission) || 0 : sum(detail.commissionItems, 'amount'));
  return 0;
}

// payload: { contractNo, category, kind:'doc'|'manual', no?, manualIndex?, roundNo, beforeAmount, beforeDate, amount, docDate, reason }
function apiCorrectExpenseRound_(payload, user) {
  var p = payload || {};
  var contractNo = Number(p.contractNo);
  var cat = String(p.category || '');
  var kind = p.kind === 'manual' ? 'manual' : 'doc';
  if (!contractNo || !CORRECTION_CATS_[cat]) return errorOut_('정정할 회차 정보가 올바르지 않습니다.', 'BAD_PARAM');
  var reason = String(p.reason || '').trim();
  if (!reason) return errorOut_('정정 사유를 입력해 주세요.', 'BAD_PARAM');
  var amount = Math.round(Number(p.amount));
  if (isNaN(amount) || amount < 0) return errorOut_('금액이 올바르지 않습니다.', 'BAD_PARAM');
  var docDate = String(p.docDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(docDate)) return errorOut_('지급일이 올바르지 않습니다.', 'BAD_PARAM');
  var who = (user && user.name) || '';
  var now = new Date();
  var beforeAmount = 0, beforeDate = '', sheetRow = '';
  var stale = '그 사이 기록이 바뀌었습니다. 지출품의서 창을 닫았다가 다시 열어 주세요.';

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (kind === 'doc') {
      var row = Number(p.no);
      var sheet = getExpenseLogSheet_();
      if (!row || row < 2 || row > sheet.getLastRow()) return errorOut_('해당 회차 기록을 찾을 수 없습니다.', 'NOT_FOUND');
      var width = EXPENSE_EXT_FIRST_COL_ + EXPENSE_EXT_HEADERS_.length - 1;
      var r = sheet.getRange(row, 1, 1, width).getValues()[0];
      if (!r[0] || Number(r[EXPENSE_EXT_FIRST_COL_ - 1]) !== contractNo) return errorOut_('계약 번호가 일치하지 않아 정정할 수 없습니다.', 'MISMATCH');
      if (String(r[11]) !== '정상') return errorOut_('삭제(취소)된 회차는 정정할 수 없습니다.', 'CANCELLED');
      var detail = {};
      try { detail = JSON.parse(r[EXPENSE_EXT_FIRST_COL_ + 2] || '{}') || {}; } catch (e) { detail = {}; }
      beforeAmount = Math.round(expenseCategoryAmount_(r, detail, cat));
      beforeDate = fmtYmd_(r[1]);
      if (p.beforeAmount !== undefined && beforeAmount !== Math.round(Number(p.beforeAmount))) return errorOut_(stale, 'STALE');
      var snap = detail.snapshot || null;
      if (cat === 'install') {
        var prev = Number(r[6]) || 0;
        r[5] = amount; r[7] = prev + amount; r[9] = (Number(r[8]) || 0) - (prev + amount);
        if (snap && snap.form) snap.form.requestAmount = amount;
      } else if (cat === 'product') {
        detail.productAmount = amount; if (snap) snap.productAmount = String(amount);
      } else if (cat === 'etc') {
        detail.etcCost = amount; if (snap) snap.etcAmount = String(amount);
      } else {
        detail.commission = amount; if (snap) snap.commissionAmount = String(amount);
      }
      if (docDate !== beforeDate) {
        r[1] = docDate;
        if (snap && snap.form) snap.form.docDate = docDate;
      }
      detail.corrections = (detail.corrections || []).concat([{
        at: Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'), by: who, category: cat,
        beforeAmount: beforeAmount, afterAmount: amount, beforeDate: beforeDate, afterDate: docDate, reason: reason
      }]);
      var json = JSON.stringify(detail);
      if (json.length > 49000) { detail.productItems = []; detail.productOmitted = true; json = JSON.stringify(detail); }
      r[EXPENSE_EXT_FIRST_COL_ + 2] = json;
      sheet.getRange(row, 1, 1, width).setValues([r]);
      sheetRow = row;
    } else {
      var sh = getContractItemsSheet_();
      var last = sh.getLastRow();
      var target = 0, rec = null;
      if (last >= 2) {
        var vals = sh.getRange(2, 1, last - 1, 3).getValues();
        for (var i = 0; i < vals.length; i++) {
          if (Number(vals[i][0]) === contractNo && String(vals[i][1]) === cat) {
            target = i + 2;
            try { rec = JSON.parse(vals[i][2] || '[]'); } catch (e) { rec = null; }
            break;
          }
        }
      }
      if (Array.isArray(rec)) rec = { items: rec };
      var hist = (rec && rec.history) || [];
      var bAmt = Math.round(Number(p.beforeAmount) || 0), bDate = String(p.beforeDate || '').slice(0, 10), rn = Number(p.roundNo) || 0;
      var match = function (m) { return m && (Number(m.roundNo) || 0) === rn && Math.round(Number(m.amount) || 0) === bAmt && String(m.docDate || '').slice(0, 10) === bDate; };
      var idx = -1;
      var mi = Number(p.manualIndex);
      if (!isNaN(mi) && match(hist[mi])) idx = mi;
      if (idx < 0) for (var j = 0; j < hist.length; j++) { if (match(hist[j])) { idx = j; break; } }
      if (!target || idx < 0) return errorOut_('저장된 수기 지급이력에서 이 줄을 찾지 못했습니다. [지급이력 저장]을 먼저 누른 뒤 다시 정정해 주세요.', 'NOT_FOUND');
      beforeAmount = Math.round(Number(hist[idx].amount) || 0);
      beforeDate = String(hist[idx].docDate || '').slice(0, 10);
      hist[idx].amount = amount;
      hist[idx].docDate = docDate;
      rec.history = hist;
      rec.corrections = (rec.corrections || []).concat([{
        at: Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'), by: who, roundNo: rn,
        beforeAmount: beforeAmount, afterAmount: amount, beforeDate: beforeDate, afterDate: docDate, reason: reason
      }]);
      var recJson = JSON.stringify(rec);
      if (recJson.length > 49000) return errorOut_('내역이 너무 길어 정정 기록을 저장할 수 없습니다.', 'TOO_LARGE');
      sh.getRange(target, 3, 1, 3).setValues([[recJson, now, who]]);
    }

    getCorrectionSheet_().appendRow([
      now, contractNo, CORRECTION_CATS_[cat], Number(p.roundNo) || 0, kind === 'manual' ? '수기' : '품의서', sheetRow,
      beforeAmount, amount, beforeDate, docDate, reason, who
    ]);
  } finally {
    lock.releaseLock();
  }

  var changes = [];
  if (beforeAmount !== amount) changes.push({ label: CORRECTION_CATS_[cat] + ' ' + (Number(p.roundNo) || 0) + '차 금액', before: beforeAmount, after: amount });
  if (beforeDate !== docDate) changes.push({ label: (Number(p.roundNo) || 0) + '차 지급일', before: beforeDate, after: docDate });
  logChange_('기성 정정', '계약 ' + contractNo + ' · ' + reason, changes);
  return jsonOut_({ ok: true, beforeAmount: beforeAmount, afterAmount: amount, beforeDate: beforeDate, afterDate: docDate });
}

function expenseLogName_() {
  return typeof EXPENSE_LOG_SHEET_NAME !== 'undefined' ? EXPENSE_LOG_SHEET_NAME : '지출품의서이력';
}

// 이력 시트 확보 (ExpenseRequest.gs 가 없어도 동작) + O~R 열 머리글 보장
function getExpenseLogSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(expenseLogName_());
  if (!sheet) {
    if (typeof ensureExpenseLogSheet_ === 'function') {
      sheet = ensureExpenseLogSheet_();
    } else {
      sheet = ss.insertSheet(expenseLogName_());
      var headers = ['문서번호','작성일','현장명','거래처','도급업체','요청금액','전회기성','누계기성','도급금액','잔액','작성자','상태','PDF','파일ID'];
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
  }
  var lastCol = EXPENSE_EXT_FIRST_COL_ + EXPENSE_EXT_HEADERS_.length - 1;
  if (sheet.getMaxColumns() < lastCol) sheet.insertColumnsAfter(sheet.getMaxColumns(), lastCol - sheet.getMaxColumns());
  var cur = sheet.getRange(1, EXPENSE_EXT_FIRST_COL_).getValue();
  if (String(cur) !== EXPENSE_EXT_HEADERS_[0]) {
    sheet.getRange(1, EXPENSE_EXT_FIRST_COL_, 1, EXPENSE_EXT_HEADERS_.length)
      .setValues([EXPENSE_EXT_HEADERS_])
      .setBackground('#1D2330').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
  }
  return sheet;
}

// 같은 계약·같은 회차·같은 도급업체(정상 상태)를 다시 저장하면 새 줄을 만들지 않고
// "수정 지급건"으로 인식해서 그 줄을 갱신한다(누적에 새로 더해지지 않음).
// 회차 번호는 같은데 도급업체가 다르면(예: 회차 채번이 우연히 겹친 경우) 서로 다른
// 업체의 기록을 실수로 덮어쓰지 않도록 별도의 새 줄로 저장한다.
// knownContract: 같은 요청에서 이미 읽은 계약 객체 (있으면 계약 시트 전체를 다시 읽지 않음)
function appendExpenseLogEntry_(p, knownContract) {
  var contractNo = Number(p.contractNo);
  if (!contractNo) throw new Error('계약 번호가 없습니다.');
  var roundNo = Number(p.roundNo) || 1;
  var amount = Number(p.amount) || 0;
  var prev = Number(p.prevProgress) || 0;

  var contract = knownContract || null;
  if (!contract) {
    var all = readContracts_();
    for (var i = 0; i < all.length; i++) { if (Number(all[i].no) === contractNo) { contract = all[i]; break; } }
  }
  contract = contract || {};
  var subcontractorName = String(p.subcontractor || contract.subcontractor || '').trim();

  var detail = {
    note: p.note || '', attachments: p.attachments || '',
    subBizNo: p.subBizNo || '', subCeo: p.subCeo || '', subManager: p.subManager || '', subManagerTel: p.subManagerTel || '',
    subBank: p.subBank || '', subAccount: p.subAccount || '', subHolder: p.subHolder || '', subAddress: p.subAddress || '',
    companyName: p.companyName || '', commission: Number(p.commission) || 0, etcCost: Number(p.etcCost) || 0,
    grandTotal: Number(p.grandTotal) || 0,
    installItems: p.installItems || [], productItems: p.productItems || [],
    expenseItems: p.expenseItems || [], commissionItems: p.commissionItems || [],
    // 🆕 항목별 기성 관리 — 이번 회차에 설치비/제품대/영업수수료/기타경비가 실제로 청구(지급)에
    // 포함됐는지 여부. true 인 항목만 apiExpenseHistoryByContract_ 의 항목별 회차 이력·진행률·
    // 출력양식(지급대상/지급 내역 요약)에 "지급된 회차"로 집계된다. 값이 없는 과거 저장 건은
    // (includeInstall 제외) 모두 false 로 취급(하위 호환 — 과거엔 이 개념이 없었으므로 참고
    // 내역으로만 표시됨). includeInstall 이 없는 과거 저장 건은 포함(true)으로 취급한다
    // (v3 이전엔 설치비가 항상 포함이었으므로).
    includeInstall: p.includeInstall === undefined ? true : !!p.includeInstall,
    includeProduct: !!p.includeProduct, includeCommission: !!p.includeCommission, includeEtc: !!p.includeEtc,
    // 🆕 v3: 구분(이 문서의 대표 항목) · 제품대 금회 요청금액(품목표 합계와 독립적으로 저장) ·
    // 항목별(제품대/영업수수료/기타경비) 업체명 오버라이드 — 스프레드시트 컬럼은 그대로 두고
    // 이 JSON 상세 블록에만 추가(비파괴적 확장).
    docCategory: p.docCategory || 'install',
    productAmount: p.productAmount === undefined ? undefined : Number(p.productAmount) || 0,
    productVendorName: p.productVendorName || '', commissionVendorName: p.commissionVendorName || '', etcVendorName: p.etcVendorName || '',
    // 항목별 비고(지급 사유) { product, install, etc, commission }
    catNotes: p.catNotes || {},
    productSummary: p.productSummary || null,
    // 수기로 추가한 과거 지급이력 (지출품의서 없이 지급 기록만)
    manual: !!p.manual,
    // 저장 당시 화면 상태 전체(입력칸·비고·토글·금액·업체명 등) — 회차를 다시 열면 그대로 복원
    snapshot: p.snapshot || null
  };
  var json = JSON.stringify(detail);
  if (json.length > 49000) {            // 셀 한도(5만자) 보호 - 제품 상세는 생략
    detail.productItems = [];
    detail.productOmitted = true;
    json = JSON.stringify(detail);
  }

  var sheet = getExpenseLogSheet_();
  var extCol = EXPENSE_EXT_FIRST_COL_;
  var width = extCol + EXPENSE_EXT_HEADERS_.length - 1;
  var lastRow = sheet.getLastRow();

  // 기존 행 찾기
  // (속도) 상세 JSON 열(R)은 줄마다 수십 KB 라 전체를 읽으면 느림 → A~Q 만 한 번에 읽고
  //        후보 줄의 JSON 만 따로 확인
  var targetRow = 0, docNo = '';
  var keys = lastRow >= 2 && !p.manual ? sheet.getRange(2, 1, lastRow - 1, width - 1).getValues() : [];
  for (var k = 0; k < keys.length; k++) {
    var sameContract = Number(keys[k][extCol - 1]) === contractNo;
    var sameRound = Number(keys[k][extCol]) === roundNo;
    var isActive = String(keys[k][11]) === '정상';
    var sameSubcontractor = String(keys[k][4] || '').trim() === subcontractorName;
    if (!(sameContract && sameRound && isActive && sameSubcontractor)) continue;
    var rowIsManual = /"manual":true/.test(String(sheet.getRange(k + 2, width).getValue() || ''));
    if (!rowIsManual) { targetRow = k + 2; docNo = keys[k][0]; break; }
  }
  // 변경 저장: 화면에서 "이미 저장된 회차를 변경"으로 확인한 경우 그 행을 그대로 덮어씀
  var replaceNo = p.manual ? 0 : (Number(p.replaceNo) || 0);
  if (replaceNo >= 2 && replaceNo <= lastRow) {
    var rr = keys.length >= replaceNo - 1 ? keys[replaceNo - 2] : sheet.getRange(replaceNo, 1, 1, width - 1).getValues()[0];
    if (Number(rr[extCol - 1]) === contractNo && String(rr[11]) === '정상' && rr[0]) {
      targetRow = replaceNo; docNo = rr[0];
    }
  }
  if (!docNo) {
    docNo = typeof generateDocNumber_ === 'function'
      ? generateDocNumber_()
      : 'EXP-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
  }

  var subAmt = Number(contract.subcontractAmount) || 0;
  var row = [
    docNo, p.docDate || '', contract.projectName || '', contract.client || '', subcontractorName,
    amount, prev, prev + amount, subAmt, subAmt - (prev + amount), p.manager || '', '정상', '', '',
    contractNo, roundNo, Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss'), json
  ];

  if (targetRow) {
    // PDF 링크·파일ID(M,N열)는 PDF 생성 기능이 채운 값을 보존
    var keep = keys.length >= targetRow - 1 ? [keys[targetRow - 2][12], keys[targetRow - 2][13]] : sheet.getRange(targetRow, 13, 1, 2).getValues()[0];
    row[12] = keep[0]; row[13] = keep[1];
    sheet.getRange(targetRow, 1, 1, width).setValues([row]);
  } else {
    sheet.appendRow(row);
  }
  return { docNo: docNo, roundNo: roundNo, updated: !!targetRow, no: targetRow || Math.max(lastRow, 1) + 1 };
}

// ============================================================
// 변경 이력 로그 — 상단바 🔔 버튼에서 최근 10건 조회
//  - 계약정보/거래처정보/도급업체정보 수정 시 어떤 항목이 어떻게
//    바뀌었는지 "변경이력" 시트에 한 줄씩 남긴다(항목별 상세는 E열 JSON).
//  - 시트가 너무 커지지 않도록 최근 CHANGE_LOG_MAX_ROWS_건만 보관한다.
// ============================================================
var CHANGE_LOG_SHEET_NAME_ = '변경이력';
var CHANGE_LOG_MAX_ROWS_ = 500;

function getChangeLogSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(CHANGE_LOG_SHEET_NAME_);
  if (!sheet) {
    sheet = ss.insertSheet(CHANGE_LOG_SHEET_NAME_);
    var headers = ['시간', '구분', '대상', '요약', '상세JSON'];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers])
      .setBackground('#1D2330').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// changes: [{ field, label, before, after }, ...] — 실제로 값이 달라진 항목만 넘겨야 한다.
function logChange_(category, target, changes) {
  try {
    if (!changes || !changes.length) return;
    var sheet = getChangeLogSheet_();
    var summary = changes.map(function (c) {
      var before = (c.before === '' || c.before == null) ? '(없음)' : String(c.before);
      var after = (c.after === '' || c.after == null) ? '(없음)' : String(c.after);
      return c.label + ': ' + before + ' → ' + after;
    }).join(', ');
    // (속도) 마지막 행을 먼저 읽고 쓰기만 이어서 → 쓴 직후 다시 읽느라 기다리지 않음
    var lastRow = sheet.getLastRow() + 1;
    sheet.getRange(lastRow, 1, 1, 5).setValues([[new Date(), category, target, summary, JSON.stringify(changes)]]);

    // 오래된 기록 정리 (최근 CHANGE_LOG_MAX_ROWS_건만 유지)
    // (속도) 저장할 때마다 1줄씩 지우지 않고 50건 넘게 쌓이면 한꺼번에 정리
    if (lastRow > CHANGE_LOG_MAX_ROWS_ + 51) {
      sheet.deleteRows(2, lastRow - (CHANGE_LOG_MAX_ROWS_ + 1));
    }
  } catch (err) {
    Logger.log('logChange_ 실패: ' + err.message);
  }
}

function apiChangeLog_() {
  try {
    var sheet = getChangeLogSheet_();
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return jsonOut_({ ok: true, log: [] });
    var count = Math.min(10, lastRow - 1);
    var values = sheet.getRange(lastRow - count + 1, 1, count, 4).getValues();
    var out = [];
    for (var i = values.length - 1; i >= 0; i--) {
      var r = values[i];
      out.push({
        time: r[0] instanceof Date ? Utilities.formatDate(r[0], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss') : String(r[0]),
        category: r[1], target: r[2], summary: r[3]
      });
    }
    return jsonOut_({ ok: true, log: out });
  } catch (err) {
    return errorOut_(err.message, 'CHANGELOG_FAILED');
  }
}

// ============================================================
// 자동 백업(30일 보관) — 설정 화면에서 대상을 선택하면 매일 새벽 3시에
// Google Drive의 "계약관리_자동백업" 폴더에 시트별 JSON 스냅샷을 저장하고,
// 보관 기간이 지난 백업은 자동으로 삭제한다. 필요 시 특정 백업 시점으로
// 해당 시트를 되돌릴 수 있다(복원 직전 현재 상태도 별도로 안전 백업한다).
// ============================================================
var BACKUP_FOLDER_NAME_ = '계약관리_자동백업';
var BACKUP_SETTINGS_KEY_ = 'BACKUP_SETTINGS_';
var BACKUP_TARGETS_ = {
  contracts: { label: '계약 정보 (계약관리 시트)', getSheet: function () { return getDbSheet_(); } },
  clients: {
    label: '거래처 정보 (거래처관리 시트)',
    getSheet: function () {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      return ss.getSheetByName(typeof PARTNER_SHEET_NAME !== 'undefined' ? PARTNER_SHEET_NAME : '거래처관리');
    }
  },
  subcontractors: { label: '도급업체 정보', getSheet: function () { return getOrCreateSubcontractorSheet_().sheet; } },
  expenseLog: { label: '지출품의서 이력', getSheet: function () { return getExpenseLogSheet_(); } }
};

function getBackupFolder_() {
  var root = DriveApp.getRootFolder();
  var it = root.getFoldersByName(BACKUP_FOLDER_NAME_);
  if (it.hasNext()) return it.next();
  return root.createFolder(BACKUP_FOLDER_NAME_);
}

function getBackupSettings_() {
  var def = { sheets: { contracts: true, clients: true, subcontractors: true, expenseLog: true }, retentionDays: 30 };
  var raw = PropertiesService.getScriptProperties().getProperty(BACKUP_SETTINGS_KEY_);
  if (!raw) return def;
  try {
    var parsed = JSON.parse(raw);
    return { sheets: Object.assign({}, def.sheets, parsed.sheets || {}), retentionDays: Number(parsed.retentionDays) || 30 };
  } catch (err) {
    return def;
  }
}

function apiGetBackupSettings_() {
  try {
    return jsonOut_({
      ok: true,
      settings: getBackupSettings_(),
      targets: Object.keys(BACKUP_TARGETS_).map(function (k) { return { key: k, label: BACKUP_TARGETS_[k].label }; })
    });
  } catch (err) {
    return errorOut_(err.message, 'BACKUP_SETTINGS_FAILED');
  }
}

function apiSaveBackupSettings_(payload) {
  var p = payload || {};
  var settings = { sheets: p.sheets || {}, retentionDays: Number(p.retentionDays) || 30 };
  PropertiesService.getScriptProperties().setProperty(BACKUP_SETTINGS_KEY_, JSON.stringify(settings));

  // 매일 새벽 3시에 자동 실행되는 트리거를 (재)설치
  try {
    var triggers = ScriptApp.getProjectTriggers();
    triggers.forEach(function (t) { if (t.getHandlerFunction() === 'runDailyBackup_') ScriptApp.deleteTrigger(t); });
    ScriptApp.newTrigger('runDailyBackup_').timeBased().atHour(3).everyDays(1).create();
  } catch (err) {
    return jsonOut_({ ok: true, settings: settings, triggerWarning: '자동 실행 예약에 실패했습니다(Apps Script 편집기에서 runDailyBackup_ 함수를 한 번 직접 실행해 권한을 승인해주세요): ' + err.message });
  }
  return jsonOut_({ ok: true, settings: settings });
}

// 매일 자동 실행(트리거) — "지금 백업" 버튼으로 수동 실행도 가능
function runDailyBackup_() {
  var settings = getBackupSettings_();
  var folder = getBackupFolder_();
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var created = [];

  Object.keys(BACKUP_TARGETS_).forEach(function (key) {
    if (!settings.sheets[key]) return;
    try {
      var sheet = BACKUP_TARGETS_[key].getSheet();
      if (!sheet) return;
      var values = sheet.getDataRange().getValues();
      var payload = {
        key: key, label: BACKUP_TARGETS_[key].label, sheetName: sheet.getName(),
        backedUpAt: new Date().toISOString(), rows: values
      };
      var filename = 'backup_' + key + '_' + today + '.json';
      var existing = folder.getFilesByName(filename);
      while (existing.hasNext()) existing.next().setTrashed(true); // 같은 날 재실행 시 최신 내용으로 교체
      folder.createFile(filename, JSON.stringify(payload), MimeType.PLAIN_TEXT);
      created.push(filename);
    } catch (err) {
      Logger.log('runDailyBackup_ 실패(' + key + '): ' + err.message);
    }
  });

  // 보관 기간이 지난 백업 삭제
  try {
    var cutoff = new Date(Date.now() - (settings.retentionDays || 30) * 24 * 60 * 60 * 1000);
    var files = folder.getFiles();
    while (files.hasNext()) {
      var f = files.next();
      if (f.getDateCreated() < cutoff) f.setTrashed(true);
    }
  } catch (err) {
    Logger.log('백업 정리 실패: ' + err.message);
  }

  return created;
}

function apiRunBackupNow_() {
  try {
    var created = runDailyBackup_();
    return jsonOut_({ ok: true, created: created });
  } catch (err) {
    return errorOut_(err.message, 'BACKUP_FAILED');
  }
}

function apiListBackups_() {
  try {
    var folder = getBackupFolder_();
    var files = folder.getFiles();
    var out = [];
    while (files.hasNext()) {
      var f = files.next();
      var name = f.getName();
      var m = name.match(/^backup_([a-zA-Z]+)_(\d{4}-\d{2}-\d{2})\.json$/);
      if (!m) continue; // restore-before_* 안전백업 등은 목록에 노출하지 않음
      out.push({
        id: f.getId(), name: name, key: m[1], date: m[2],
        label: BACKUP_TARGETS_[m[1]] ? BACKUP_TARGETS_[m[1]].label : name,
        createdAt: f.getDateCreated().toISOString(), size: f.getSize()
      });
    }
    out.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    return jsonOut_({ ok: true, backups: out.slice(0, 60) });
  } catch (err) {
    return errorOut_(err.message, 'BACKUP_LIST_FAILED');
  }
}

// 선택한 백업 파일 시점으로 해당 시트를 되돌린다(시트 전체 덮어쓰기).
// 되돌리기 직전 현재 상태도 "복원 전" 안전 백업으로 별도 저장해둔다.
function apiRestoreBackup_(payload) {
  var p = payload || {};
  var fileId = p.fileId;
  if (!fileId) return errorOut_('백업 파일 ID가 필요합니다.', 'BAD_PARAM');
  try {
    var file = DriveApp.getFileById(fileId);
    var data = JSON.parse(file.getBlob().getDataAsString());
    var key = data.key;
    if (!BACKUP_TARGETS_[key]) return errorOut_('알 수 없는 백업 대상입니다: ' + key, 'BAD_TARGET');
    var sheet = BACKUP_TARGETS_[key].getSheet();
    if (!sheet) return errorOut_('복원할 시트를 찾지 못했습니다.', 'NOT_FOUND');

    try {
      var folder = getBackupFolder_();
      var nowTag = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd_HHmmss');
      var preValues = sheet.getDataRange().getValues();
      folder.createFile(
        'restore-before_' + key + '_' + nowTag + '.json',
        JSON.stringify({ key: key, label: BACKUP_TARGETS_[key].label, sheetName: sheet.getName(), backedUpAt: new Date().toISOString(), rows: preValues }),
        MimeType.PLAIN_TEXT
      );
    } catch (err) {
      Logger.log('복원 전 안전 백업 실패: ' + err.message);
    }

    sheet.clearContents();
    if (data.rows && data.rows.length) {
      sheet.getRange(1, 1, data.rows.length, data.rows[0].length).setValues(data.rows);
    }
    SpreadsheetApp.flush();

    logChange_('백업 복원', BACKUP_TARGETS_[key].label, [
      { field: 'restore', label: '복원', before: '현재 데이터', after: (data.backedUpAt || file.getName()) + ' 시점으로 복원' }
    ]);

    return jsonOut_({ ok: true, key: key, restoredRows: data.rows ? data.rows.length : 0 });
  } catch (err) {
    return errorOut_(err.message, 'RESTORE_FAILED');
  }
}

// ============================================================
// 로컬 테스트 (편집기에서 실행해서 결과 확인)
// ============================================================
function testBootstrap() {
  var out = apiBootstrap_();
  Logger.log(out.getContent().substring(0, 1500));
}

function testPayments() {
  Logger.log(apiListPayments_(58).getContent());
}
