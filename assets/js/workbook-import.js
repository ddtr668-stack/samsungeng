/* 운영 시트 xlsx → Supabase import_workbook 에 넣을 행 (시범판 전용 · ExcelJS 로 읽은 workbook 을 받음)
   해석 규칙은 gas-backend/DashboardApi.gs 의 읽기 함수들과 같게 맞춤. 시트의 시간대는 서울 */
(function (root) {
  const val = c => { let v = c && c.value; if (v && typeof v === 'object' && !(v instanceof Date)) v = v.richText ? v.richText.map(x => x.text).join('') : 'text' in v ? (v.text && v.text.richText ? v.text.richText.map(x => x.text).join('') : v.text) : 'result' in v ? v.result : null; return v && v.error ? null : v === undefined ? null : v; };
  const txt = v => v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  const trim = v => txt(v).trim();
  const num = v => typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : (Number(trim(v)) || 0);
  const day = v => v instanceof Date ? v.toISOString().slice(0, 10) : (/^\d{4}-\d{2}-\d{2}/.test(trim(v)) ? trim(v).slice(0, 10) : null);
  const at = v => v instanceof Date ? v.toISOString().slice(0, 19) + '+09:00' : (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(trim(v)) ? trim(v).replace(' ', 'T') + '+09:00' : null);
  const json = (v, d) => { const t = txt(v); if (!t) return d; return JSON.parse(t); };   // 깨진 JSON 은 조용히 넘기지 않고 멈춤
  const checked = v => v === true || v === 1 || ['TRUE', '1', '완료', 'O', '○', 'V', 'Y', '✓', '✔', '☑'].includes(trim(v).toUpperCase());
  const STEPS = ['배관', '실내기', '실외기', '시운전', '인수인계'];
  const NOW = () => new Date().toISOString();

  function parseWorkbook(wb) {
    const rows = (name, need) => {
      const ws = wb.getWorksheet(name);
      if (!ws) { if (need) throw new Error(`'${name}' 탭이 없습니다. 운영 시트를 xlsx 로 받은 파일인지 확인해 주세요.`); return []; }
      const out = []; for (let r = 1; r <= ws.rowCount; r++) { const row = ws.getRow(r); out.push({ r, g: i => val(row.getCell(i)) }); } return out;
    };
    const db = rows('DB', true), head = db.findIndex(x => trim(x.g(1)) === 'NO');
    if (head < 0) throw new Error("'DB' 탭에서 머리글(NO)을 찾지 못했습니다.");
    let uidCol = 0; for (let c = 30; c <= 60 && !uidCol; c++) if (trim(db[head].g(c)) === '고유ID') uidCol = c;
    if (!uidCol) throw new Error("'DB' 탭에 고유ID 열이 없습니다.");

    const mgr = {}; rows('계약담당자').slice(1).forEach(x => { const no = num(x.g(1)); if (no && !mgr[no]) mgr[no] = { name: trim(x.g(2)) || '이상규', seq: num(x.g(3)) }; });
    const steps = {}; rows('공사진행일자').slice(1).forEach(x => { const no = num(x.g(1)); if (!no || steps[no]) return; steps[no] = {}; STEPS.forEach((k, i) => { const d = day(x.g(i + 2)); if (d) steps[no][k] = d; }); });

    const seen = new Set();
    const contracts = db.slice(head + 1).filter(x => num(x.g(1)) > 0).map(x => {
      const uid = num(x.g(uidCol)); if (!uid || seen.has(uid)) throw new Error(`DB 탭 ${x.r}행의 고유ID 가 비었거나 겹칩니다. 지금 사이트를 한 번 연 뒤 다시 받아 주세요.`); seen.add(uid);
      const raw = x.g(2); let date = day(raw), dateText = null;
      if (!date && trim(raw)) { const m = trim(raw).match(/(\d{4})년\s*(\d{1,2})월/); if (m) date = `${m[1]}-${m[2].padStart(2, '0')}-01`; else dateText = trim(raw); }
      const pc = x.g(11), chk = [23, 24, 25, 26, 27].map(c => checked(x.g(c))), st = trim(x.g(22)).replace(/\s+/g, ''), m = mgr[uid] || { name: '이상규', seq: 0 };
      const cost = typeof pc === 'string' ? (Number(pc) || 0) : num(pc), sub = num(x.g(13)), inc = num(x.g(16)), sal = num(x.g(17)), profit = num(x.g(20));
      return { uid, sheet_no: num(x.g(1)), pos: x.r, contract_date: date, contract_date_text: dateText, category: txt(x.g(3)) || '기타', client: txt(x.g(4)), project_name: trim(x.g(5)),
        total_amount: num(x.g(6)), paid_amount: num(x.g(7)), balance: 0, tax_invoice_issued: num(x.g(9)), tax_invoice_pending: num(x.g(10)),
        product_cost: cost, product_cost_note: typeof pc === 'string' ? pc : null, subcontractor: txt(x.g(12)), subcontract_amount: sub, subcontract_paid: num(x.g(14)), subcontract_balance: 0,
        incidental: inc, sales_cost: sal, profit_manual: profit && !cost && !sub && !inc && !sal ? profit : null,
        status: ['완료', '진행중', '미진행', '취소'].includes(st) ? st : '미진행', chk1: chk[0], chk2: chk[1], chk3: chk[2], chk4: chk[3], chk5: chk[4],
        note: txt(x.g(29)), drawing: txt(x.g(18)), site_info: txt(x.g(19)), manager: m.name, manager_no: m.seq, check_dates: steps[uid] || {} };
    });
    // 담당자번호가 비어 있는 계약은 계약번호 순으로 이어서 매김
    contracts.filter(c => !c.manager_no).sort((a, b) => a.uid - b.uid).forEach(c => { c.manager_no = Math.max(0, ...contracts.filter(o => o.manager === c.manager).map(o => o.manager_no)) + 1; });

    const payments = rows('수금이력').slice(1).filter(x => num(x.g(1))).map(x => ({ no: num(x.g(1)), contract_uid: num(x.g(2)), round_no: num(x.g(3)), payment_date: day(x.g(4)), amount: num(x.g(5)), method: txt(x.g(6)), note: txt(x.g(7)), created_at: at(x.g(8)) || NOW(), created_by: txt(x.g(9)) }));
    const contract_cancels = rows('계약취소').slice(1).filter(x => num(x.g(1))).map(x => ({ contract_uid: num(x.g(1)), cancel_date: day(x.g(2)), reason: txt(x.g(3)), by_name: txt(x.g(4)), at: at(x.g(5)) || NOW(), prev_status: trim(x.g(6)), restored_by: txt(x.g(7)) || null, restored_at: x.g(8) ? at(x.g(8)) || NOW() : null }));
    const clients = rows('거래처관리').slice(1).filter(x => x.g(1) || x.g(2)).map(x => ({ biz_no: txt(x.g(1)), name: txt(x.g(2)), ceo: txt(x.g(3)), address: txt(x.g(4)), biz_type: txt(x.g(5)), biz_item: txt(x.g(6)), category: txt(x.g(7)), recent_project: txt(x.g(8)), registry_url: txt(x.g(9)), reg_date: day(x.g(10)), updated_on: day(x.g(11)), tel: txt(x.g(12)) }));

    let sr = []; for (const n of ['도급업체관리', '도급업체', '도급업체 대장', '설치팀']) if (wb.getWorksheet(n)) { sr = rows(n); break; }
    let subcontractors = [];
    if (sr.length > 1) {
      const h = []; for (let c = 1; c <= 30; c++) h.push(txt(sr[0].g(c)).replace(/\s/g, ''));
      const C = { biz_no: /사업자|등록번호/, name: /^(상호|업체명|회사명|사업자명|도급업체)/, ceo: /대표/, tel: /전화|연락처|휴대폰/, manager: /담당|소장/, address: /주소/, bank: /은행/, account: /계좌/, holder: /예금주/ };
      const ix = Object.fromEntries(Object.entries(C).map(([k, re]) => [k, h.findIndex(t => re.test(t)) + 1]));
      subcontractors = sr.slice(1).map(x => Object.fromEntries(Object.entries(ix).map(([k, i]) => [k, i ? trim(x.g(i)) : '']))).filter(x => x.name);
    }

    const expense_log = rows('지출품의서이력').slice(1).filter(x => x.g(1)).map(x => ({ no: x.r, doc_no: txt(x.g(1)), doc_date: day(x.g(2)), site: txt(x.g(3)), client: txt(x.g(4)), subcontractor: txt(x.g(5)), amount: num(x.g(6)), prev_progress: num(x.g(7)), total_progress: num(x.g(8)),
      contract_amount: num(x.g(9)), balance: num(x.g(10)), author: txt(x.g(11)), status: txt(x.g(12)), pdf_link: txt(x.g(13)), file_id: txt(x.g(14)), contract_uid: num(x.g(15)) || null, round_no: num(x.g(16)), saved_at: at(x.g(17)) || NOW(), detail: json(x.g(18), {}) || {} }));
    const items = {}; rows('계약내역서').slice(1).filter(x => num(x.g(1)) && ['product', 'install', 'etc', 'commission', 'subcontract'].includes(txt(x.g(2)))).forEach(x => { items[num(x.g(1)) + '|' + txt(x.g(2))] = { contract_uid: num(x.g(1)), kind: txt(x.g(2)), data: json(x.g(3), []), saved_at: at(x.g(4)) || NOW(), saved_by: txt(x.g(5)) }; });
    const cats = { 제품대: 'product', 설치비: 'install', 기타경비: 'etc', 영업수수료: 'commission' };
    const expense_corrections = rows('기성정정이력').slice(1).filter(x => num(x.g(2))).map(x => ({ at: at(x.g(1)) || NOW(), contract_uid: num(x.g(2)), category: cats[txt(x.g(3))] || txt(x.g(3)), round_no: num(x.g(4)), kind: txt(x.g(5)) === '수기' ? 'manual' : 'doc', expense_no: num(x.g(6)) || null, before_amount: num(x.g(7)), after_amount: num(x.g(8)), before_date: day(x.g(9)), after_date: day(x.g(10)), reason: txt(x.g(11)), by_name: txt(x.g(12)) }));
    const change_log = rows('변경이력').slice(1).filter(x => x.g(1)).map(x => ({ at: at(x.g(1)) || NOW(), who: '', contract_uid: Number((trim(x.g(3)).match(/^(?:#|계약 )(\d+)/) || [])[1]) || null, category: txt(x.g(2)), target: txt(x.g(3)), summary: txt(x.g(4)), changes: json(x.g(5), []) }));
    return { contracts, payments, contract_cancels, clients, subcontractors, expense_log, contract_items: Object.values(items), expense_corrections, change_log };
  }
  /* 파일 없이 옮기기: 지금 사이트가 돌려준 응답으로 같은 행을 만듦
     화면이 쓰는 값은 모두 들어가지만, 응답에 없는 값(변경이력 최근 10건 이전, 첨부 메모, 저장 시각, 취소 전 상태)은 빠짐
     → 최종 전환 때는 xlsx 파일로 옮길 것 */
  function rowsFromSite(boot, by, log) {
    const n = v => Number(v) || 0, s = v => v == null ? '' : String(v), pick = (o, ks) => Object.fromEntries(ks.map(k => [k, s(o[k])]));
    const stamp = (v) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s(v)) ? s(v).replace(' ', 'T') + '+09:00' : NOW();
    const contracts = boot.contracts.map((c, i) => ({ uid: c.no, sheet_no: n(c.sheetNo), pos: n(c.row) || i + 1, contract_date: day(c.contractDate), contract_date_text: day(c.contractDate) ? null : (c.contractDate || null), category: c.category, client: s(c.client), project_name: s(c.projectName),
      total_amount: n(c.totalAmount), paid_amount: n(c.paidAmount), balance: 0, tax_invoice_issued: n(c.taxInvoiceIssued), tax_invoice_pending: n(c.taxInvoicePending), product_cost: n(c.productCost), product_cost_note: c.productCostNote || null,
      subcontractor: s(c.subcontractor), subcontract_amount: n(c.subcontractAmount), subcontract_paid: n(c.subcontractPaid), subcontract_balance: 0, incidental: n(c.incidental), sales_cost: n(c.salesCost),
      profit_manual: n(c.profit) && !n(c.productCost) && !n(c.subcontractAmount) && !n(c.incidental) && !n(c.salesCost) ? n(c.profit) : null, status: c.status,
      chk1: !!c.checks.배관, chk2: !!c.checks.실내기, chk3: !!c.checks.실외기, chk4: !!c.checks.시운전, chk5: !!c.checks.인수인계, note: s(c.note), drawing: s(c.drawing), site_info: s(c.siteInfo), manager: c.manager, manager_no: n(c.managerNo), check_dates: c.checkDates || {} }));
    const list = {}; boot.expenseHistory.forEach(h => (list[h.docNo] = list[h.docNo] || []).push(h));
    const payments = [], expense_log = [], contract_items = [], expense_corrections = [];
    boot.contracts.forEach(c => { const r = by[c.no];
      r.payments.payments.forEach(p => payments.push({ no: p.no, contract_uid: c.no, round_no: p.roundNo, payment_date: day(p.paymentDate), amount: p.amount, method: s(p.method), note: s(p.note), created_at: p.createdAt || NOW(), created_by: s(p.createdBy) }));
      r.expenseByContract.history.forEach(h => { const L = list[h.docNo] || [], k = Math.max(0, L.findIndex(x => x.site === c.projectName)), g = L.splice(k, 1)[0]; if (!g) throw new Error('지출품의서 ' + h.docNo + ' 의 기본 정보를 찾지 못했습니다.');
        const d = { ...pick(h, ['note', 'subBizNo', 'subCeo', 'subManager', 'subManagerTel', 'subBank', 'subAccount', 'subHolder', 'subAddress', 'companyName', 'productVendorName', 'commissionVendorName', 'etcVendorName']),
          includeInstall: h.includeInstall, includeProduct: h.includeProduct, includeCommission: h.includeCommission, includeEtc: h.includeEtc, docCategory: h.docCategory, catNotes: h.catNotes || {}, productSummary: h.productSummary || null, snapshot: h.snapshot || null, manual: !!h.manual };
        ['productItems', 'installItems', 'expenseItems', 'commissionItems'].forEach(x => { d[x] = JSON.parse(h[x + '_JSON'] || '[]'); });
        if (h.productAmount !== undefined) d.productAmount = h.productAmount; if (h.commissionAmount !== undefined) d.commission = h.commissionAmount; if (h.etcAmount !== undefined) d.etcCost = h.etcAmount;
        expense_log.push({ no: h.no, doc_no: s(h.docNo), doc_date: day(h.docDate), site: s(g.site), client: s(g.client), subcontractor: s(h.subcontractor), amount: n(h.amount), prev_progress: n(h.prevProgress), total_progress: n(h.totalProgress), contract_amount: n(g.contractAmount), balance: n(g.balance), author: s(h.author),
          status: h.status === 'active' ? '정상' : '취소됨', pdf_link: s(h.pdfLink), file_id: '', contract_uid: c.no, round_no: n(h.roundNo), saved_at: NOW(), detail: d }); });
      (r.expenseByContract.corrections || []).slice().reverse().forEach(k => expense_corrections.push({ at: NOW().slice(0, 4) + '-' + s(k.at).replace('.', '-').replace(' ', 'T') + ':00+09:00', contract_uid: c.no, category: k.category, round_no: n(k.roundNo), kind: k.kind, expense_no: k.no || null, before_amount: n(k.beforeAmount), after_amount: n(k.afterAmount), before_date: day(k.beforeDate), after_date: day(k.afterDate), reason: s(k.reason), by_name: s(k.by) }));
      Object.entries(r.contractItems.items || {}).forEach(([kind, data]) => contract_items.push({ contract_uid: c.no, kind, data, saved_at: stamp((r.contractItems.savedAt || {})[kind]), saved_by: '' })); });
    return { contracts, payments, expense_log, contract_items, expense_corrections,
      contract_cancels: boot.contracts.filter(c => c.status === '취소').map(c => ({ contract_uid: c.no, cancel_date: day((c.cancelInfo || {}).date), reason: s((c.cancelInfo || {}).reason), by_name: s((c.cancelInfo || {}).by), at: stamp((c.cancelInfo || {}).at), prev_status: '' })),
      clients: boot.clients.map(c => ({ biz_no: s(c.bizNo), name: s(c.name), ceo: s(c.ceo), address: s(c.address), biz_type: s(c.bizType), biz_item: s(c.bizItem), category: s(c.category), recent_project: s(c.recentProject), registry_url: s(c.registryUrl), reg_date: day(c.regDate), updated_on: day(c.updatedAt), tel: s(c.tel) })),
      subcontractors: boot.subcontractors.map(c => ({ biz_no: s(c.bizNo), ...pick(c, ['name', 'ceo', 'tel', 'manager', 'address', 'bank', 'account', 'holder']) })),
      change_log: log.slice().reverse().map(l => ({ at: stamp(l.time), who: '', contract_uid: Number((s(l.target).match(/^(?:#|계약 )(\d+)/) || [])[1]) || null, category: s(l.category), target: s(l.target), summary: s(l.summary), changes: [] })) };
  }
  root.parseWorkbook = parseWorkbook;
  root.rowsFromSite = rowsFromSite;
})(typeof window === 'undefined' ? globalThis : window);
