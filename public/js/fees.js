(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var state = {
    activeTab: 'collect',
    dirView: 'cards',
    showFees: true,
    overview: null,
    students: [],
    classes: [],
    selectedStudentId: '',
    currentStudent: null,
    currentFeeItems: [],
    currentReceipts: [],
    canCollect: true,
    amountTouched: false
  };

  function money(n) {
    return S.formatINR(Math.round(Number(n) || 0));
  }

  function personAvatarSvg() {
    var ns = 'http://www.w3.org/2000/svg';
    var box = S.el('div', 'fp-avatar-lg');
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-label', 'Student');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M12 3a5 5 0 1 0 0 10 5 5 0 0 0 0-10ZM3 21v-2c0-3.5 4-5.5 9-5.5s9 2 9 5.5v2Z');
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    box.appendChild(svg);
    return box;
  }

  function switchTab(tab) {
    state.activeTab = tab;
    var isCollect = tab === 'collect';
    document.getElementById('tabCollectBtn').setAttribute('aria-selected', String(isCollect));
    document.getElementById('tabStudentsBtn').setAttribute('aria-selected', String(!isCollect));
    document.getElementById('panelCollect').classList.toggle('hidden', !isCollect);
    document.getElementById('panelStudents').classList.toggle('hidden', isCollect);
    try { history.replaceState(null, '', '#' + tab); } catch (e) {}
  }

  function renderStats() {
    var st = (state.overview && state.overview.stats) || { totalCollected: 0, totalOutstanding: 0, totalReceipts: 0, studentCount: 0 };
    document.getElementById('statCollected').textContent = money(st.totalCollected);
    document.getElementById('statOutstanding').textContent = money(st.totalOutstanding);
    document.getElementById('statReceipts').textContent = String(st.totalReceipts);
    document.getElementById('overviewCountBadge').textContent = st.studentCount + ' students';
  }

  function populateClassFilters() {
    var lookupSel = document.getElementById('lookupClassFilter');
    var dirSel = document.getElementById('dirClassFilter');
    var prevL = lookupSel.value || 'all';
    var prevD = dirSel.value || '';

    S.clearNode(lookupSel);
    lookupSel.appendChild(new Option('All Classes', 'all'));
    S.clearNode(dirSel);
    dirSel.appendChild(new Option('All classes', ''));

    state.classes.forEach(function (c) {
      lookupSel.appendChild(new Option(c.display_name, c.id));
      dirSel.appendChild(new Option(c.display_name, c.id));
    });

    lookupSel.value = prevL;
    dirSel.value = prevD;
  }

  // =========================================================================
  // TAB 1: FEE COLLECTION (fee-collection-preview layout)
  // =========================================================================
  function renderLookupList() {
    var root = document.getElementById('lookupStudentList');
    S.clearNode(root);
    var q = (document.getElementById('lookupSearchInput').value || '').trim().toLowerCase();
    var clsF = document.getElementById('lookupClassFilter').value || 'all';

    var list = state.students.filter(function (s) {
      if (clsF !== 'all' && s.class_id !== clsF) return false;
      if (!q) return true;
      var hay = (s.name + ' ' + s.adm_no + ' ' + s.class_name + ' ' + s.father_phone + ' ' + s.roll_no).toLowerCase();
      return hay.includes(q);
    });

    if (list.length === 0) {
      root.appendChild(S.el('p', 'fp-box-sub', 'No students found.'));
      return;
    }

    list.forEach(function (s, idx) {
      var isSelected = s.id === state.selectedStudentId;
      var btn = S.el('button', 'fp-student-item' + (isSelected ? ' selected' : ''));
      btn.type = 'button';

      var badgeText = s.roll_no ? String(Number(s.roll_no) || s.roll_no) : String(idx + 1);
      btn.appendChild(S.el('span', 'fp-num-avatar', badgeText));

      var info = S.el('span', 'fp-student-info');
      info.appendChild(S.el('div', 'fp-student-name', s.name));
      info.appendChild(S.el('div', 'fp-student-meta', s.class_name + ' · ' + s.adm_no));
      btn.appendChild(info);

      var due = Number(s.totalDue) || 0;
      var dueEl = S.el('span', 'fp-student-due ' + (due > 0 ? 'fp-amber' : 'fp-green'), due > 0 ? money(due) : 'PAID');
      btn.appendChild(dueEl);

      btn.addEventListener('click', function () {
        selectStudent(s.id, false);
      });
      root.appendChild(btn);
    });
  }

  function updateSelectedTotal(forcePrefill) {
    var total = 0;
    var boxes = document.querySelectorAll('.fee-item-cb');
    var enabledCount = 0;
    var checkedCount = 0;

    boxes.forEach(function (cb) {
      if (!cb.disabled) {
        enabledCount += 1;
        if (cb.checked) {
          checkedCount += 1;
          total += Number(cb.dataset.due || 0);
        }
      }
    });

    var selectAll = document.getElementById('selectAllFees');
    selectAll.checked = enabledCount > 0 && checkedCount === enabledCount;
    selectAll.disabled = enabledCount === 0 || !state.canCollect;

    document.getElementById('selectedTotalDisplay').textContent = money(total);
    var amtInput = document.getElementById('amountReceivedInput');
    if (forcePrefill || !state.amountTouched) {
      amtInput.value = total > 0 ? String(total) : '';
    }
    var entered = Number(amtInput.value);
    var payAmt = amtInput.value.trim() && Number.isFinite(entered) && entered > 0 ? Math.round(entered) : total;
    var submitBtn = document.getElementById('collectSubmitBtn');
    submitBtn.textContent = 'Collect ' + money(payAmt) + ' & Issue Receipt';
    submitBtn.disabled = !state.canCollect || total <= 0;
  }

  function renderCollectPanel(data) {
    state.currentStudent = data.student;
    state.currentFeeItems = data.feeItems || [];
    state.currentReceipts = data.receipts || [];
    state.amountTouched = false;

    document.getElementById('selectedStuSubtitle').textContent =
      data.student.name + ' · ' + data.student.adm_no + ' · ' + data.student.class_name;

    var list = document.getElementById('feeChecklistBody');
    S.clearNode(list);

    var pendingCnt = 0;
    if (state.currentFeeItems.length === 0) {
      list.appendChild(S.el('div', 'py-4 text-center fp-box-sub', 'No fee heads assigned to this student yet.'));
    }

    state.currentFeeItems.forEach(function (item) {
      var amt = Number(item.amount) || 0;
      var paid = Number(item.paid_amount) || 0;
      var due = Math.max(0, amt - paid);
      var isPaid = item.status === 'Paid' || due === 0;
      if (!isPaid) pendingCnt += 1;

      var row = S.el('div', 'fp-fee-row');
      var lbl = S.el('label', '');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'fee-item-cb';
      cb.value = item.id;
      cb.dataset.due = String(due);
      cb.checked = !isPaid;
      cb.disabled = isPaid || !state.canCollect;
      cb.addEventListener('change', function () {
        state.amountTouched = false;
        updateSelectedTotal(true);
      });
      lbl.appendChild(cb);

      var textWrap = S.el('span', 'min-w-0');
      textWrap.appendChild(S.el('div', 'fp-fee-row-title', item.fee_head));
      var subText = 'Due ' + item.due_date + (item.status === 'Partial' ? (' · Paid ' + money(paid) + ' of ' + money(amt)) : '');
      textWrap.appendChild(S.el('div', 'fp-fee-row-meta', subText));
      lbl.appendChild(textWrap);
      row.appendChild(lbl);

      var rightText = isPaid ? 'PAID' : money(due);
      var rightCls = 'fp-fee-row-amt ' + (isPaid ? 'fp-green' : 'fp-amber');
      row.appendChild(S.el('strong', rightCls, rightText));
      list.appendChild(row);
    });

    document.getElementById('pendingCountPill').textContent = pendingCnt + ' Pending';
    updateSelectedTotal(true);
  }

  async function selectStudent(studentId, switchToCollect) {
    state.selectedStudentId = studentId;
    if (switchToCollect) switchTab('collect');
    renderLookupList();

    try {
      var data = await App.api('/api/students/' + encodeURIComponent(studentId) + '/ledger');
      await ODB.setCache('ledger_' + studentId, data);
      renderCollectPanel(data);
    } catch (err) {
      var cached = await ODB.getCache('ledger_' + studentId);
      if (cached) {
        renderCollectPanel(cached);
      } else {
        App.showToast(err.message || 'Failed to load student ledger.', true);
      }
    }
  }

  function renderRecentReceipts(payload) {
    var tbody = document.getElementById('recentReceiptsBody');
    S.clearNode(tbody);
    if (payload.nextReceiptPreview) {
      document.getElementById('nextReceiptPreview').textContent = '#' + payload.nextReceiptPreview;
    }
    if (payload.today) {
      document.getElementById('receiptsDateLabel').textContent = payload.today;
    }

    var receipts = payload.receipts || [];
    if (receipts.length === 0) {
      var trE = S.el('tr', '');
      var tdE = S.el('td', 'fp-box-sub fp-empty-cell', 'No receipts issued yet.');
      tdE.colSpan = 6;
      trE.appendChild(tdE);
      tbody.appendChild(trE);
      return;
    }

    receipts.forEach(function (r) {
      var tr = S.el('tr', '');
      tr.appendChild(S.el('td', 'font-bold fp-accent', '#' + r.receipt_no));
      tr.appendChild(S.el('td', '', r.student_name + ' (' + r.class_name + ')'));
      tr.appendChild(S.el('td', 'font-bold fp-green', money(r.total_amount)));
      var modeTd = S.el('td', '');
      modeTd.appendChild(S.el('span', 'fp-pill', r.payment_mode));
      tr.appendChild(modeTd);
      tr.appendChild(S.el('td', 'fp-box-sub', r.issued_at));
      var actTd = S.el('td', 'fp-align-right');
      var printBtn = S.el('button', 'fp-footer-btn', 'Print PDF');
      printBtn.type = 'button';
      printBtn.addEventListener('click', function () { openReceiptModal(r); });
      actTd.appendChild(printBtn);
      tr.appendChild(actTd);
      tbody.appendChild(tr);
    });
  }

  // =========================================================================
  // TAB 2: STUDENTS & FEE DETAILS (student-cards Cards / Table view)
  // =========================================================================
  function getFilteredDirStudents() {
    var q = (document.getElementById('dirSearchInput').value || '').trim().toLowerCase();
    var clsF = document.getElementById('dirClassFilter').value || '';
    var typeF = document.getElementById('dirTypeFilter').value || '';
    var dueF = document.getElementById('dirDueFilter').value || '';

    return state.students.filter(function (s) {
      if (clsF && s.class_id !== clsF) return false;
      if (typeF && s.admission_type !== typeF) return false;
      if (dueF === 'due' && (Number(s.totalDue) || 0) <= 0) return false;
      if (dueF === 'paid' && (Number(s.totalDue) || 0) > 0) return false;
      if (!q) return true;
      var hay = [s.name, s.adm_no, s.roll_no, s.class_name, s.father_name, s.father_phone, s.admission_type].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  function renderStudentCard(s) {
    var card = S.el('article', 'fp-stu-card');

    // Header: Avatar + Name/Class/Roll | ADM No + Type Pill
    var head = S.el('div', 'fp-profile-head');
    var identity = S.el('div', 'fp-identity');
    identity.appendChild(personAvatarSvg());
    var profileText = S.el('div', 'min-w-0');
    profileText.appendChild(S.el('h2', 'fp-card-name', s.name));
    profileText.appendChild(S.el('div', 'fp-card-meta', s.class_name + ' · Roll ' + (s.roll_no || '—')));
    identity.appendChild(profileText);

    var idStack = S.el('div', 'fp-id-stack');
    idStack.appendChild(S.el('span', 'fp-stu-id', s.adm_no));
    idStack.appendChild(S.el('span', 'fp-pill' + (s.admission_type === 'New Admission' ? ' new' : ''), s.admission_type || 'Continuing'));
    head.appendChild(identity);
    head.appendChild(idStack);
    card.appendChild(head);

    // Guardian box
    var guardian = S.el('div', 'fp-guardian-box');
    guardian.appendChild(S.el('div', 'fp-guardian-label', 'Guardian'));
    guardian.appendChild(S.el('div', 'fp-guardian-name', s.father_name || '—'));
    guardian.appendChild(S.el('div', 'fp-guardian-phone', '☎ ' + (s.father_phone || '—')));
    card.appendChild(guardian);

    // Compact Fee status panel
    if (state.showFees) {
      var panel = S.el('section', 'fp-fees-compact');
      panel.appendChild(S.el('div', 'fp-fees-heading', 'Fee status'));
      var items = s.feeItems || [];
      if (items.length === 0) {
        panel.appendChild(S.el('div', 'fp-box-sub', 'No fee items configured.'));
      } else {
        items.forEach(function (it) {
          var amt = Number(it.amount) || 0;
          var paid = Number(it.paid_amount) || 0;
          var isPaid = it.status === 'Paid' || paid >= amt;
          var row = S.el('div', 'fp-compact-row');
          row.title = isPaid ? 'Paid' : (it.status === 'Partial' ? ('Partial — Paid ' + money(paid)) : 'Due');
          row.appendChild(S.el('span', 'fp-compact-name', it.fee_head));
          row.appendChild(S.el('span', 'fp-compact-amt ' + (isPaid ? 'fp-green' : 'fp-amber'), money(amt)));
          panel.appendChild(row);
        });
      }

      var paidRow = S.el('div', 'fp-compact-total paid');
      paidRow.appendChild(S.el('strong', '', 'Total paid'));
      paidRow.appendChild(S.el('strong', '', money(s.totalPaid)));
      panel.appendChild(paidRow);

      var dueRow = S.el('div', 'fp-compact-total due');
      dueRow.appendChild(S.el('strong', '', 'Total due'));
      dueRow.appendChild(S.el('strong', '', money(s.totalDue)));
      panel.appendChild(dueRow);

      card.appendChild(panel);
    }

    // Footer actions
    var foot = S.el('footer', 'fp-card-footer');
    var ledgerBtn = S.el('button', 'fp-footer-btn', 'View Ledger');
    ledgerBtn.type = 'button';
    ledgerBtn.addEventListener('click', function () { openLedgerModalForStudent(s); });
    var collectBtn = S.el('button', 'fp-footer-btn primary', 'Collect Fee →');
    collectBtn.type = 'button';
    collectBtn.addEventListener('click', function () { selectStudent(s.id, true); });
    foot.appendChild(ledgerBtn);
    foot.appendChild(collectBtn);
    card.appendChild(foot);

    return card;
  }

  function renderStudentsDirectory() {
    var root = document.getElementById('dirResults');
    S.clearNode(root);
    var list = getFilteredDirStudents();
    document.getElementById('dirMatchSummary').textContent = 'Student profiles · ' + list.length + ' of ' + state.students.length;

    if (list.length === 0) {
      root.className = 'fp-box';
      root.appendChild(S.el('p', 'fp-box-sub', 'No students match your filters.'));
      return;
    }

    if (state.dirView === 'cards') {
      root.className = 'fp-cards-grid';
      list.forEach(function (s) {
        root.appendChild(renderStudentCard(s));
      });
      return;
    }

    // Table / List View
    root.className = 'fp-table-wrap';
    var tbl = S.el('table', 'fp-table');
    var thead = S.el('thead', '');
    var hRow = S.el('tr', '');
    var headers = ['Admission', 'Roll', 'Student', 'Class', 'Type', 'Guardian'];
    if (state.showFees) headers.push('Total Paid', 'Total Due');
    headers.push('Actions');
    headers.forEach(function (h) { hRow.appendChild(S.el('th', '', h)); });
    thead.appendChild(hRow);
    tbl.appendChild(thead);

    var tbody = S.el('tbody', '');
    list.forEach(function (s) {
      var tr = S.el('tr', '');
      tr.appendChild(S.el('td', 'font-mono text-xs', s.adm_no));
      tr.appendChild(S.el('td', '', s.roll_no || '—'));
      tr.appendChild(S.el('td', 'font-bold', s.name));
      tr.appendChild(S.el('td', '', s.class_name));
      var tTd = S.el('td', '');
      tTd.appendChild(S.el('span', 'fp-pill' + (s.admission_type === 'New Admission' ? ' new' : ''), s.admission_type || 'Continuing'));
      tr.appendChild(tTd);
      tr.appendChild(S.el('td', '', (s.father_name || '—') + ' · ' + (s.father_phone || '—')));
      if (state.showFees) {
        tr.appendChild(S.el('td', 'font-bold fp-green', money(s.totalPaid)));
        var due = Number(s.totalDue) || 0;
        tr.appendChild(S.el('td', 'font-bold ' + (due > 0 ? 'fp-amber' : 'fp-green'), due > 0 ? money(due) : 'PAID'));
      }
      var actTd = S.el('td', '');
      var wrap = S.el('div', 'flex gap-1.5');
      var lBtn = S.el('button', 'fp-footer-btn', 'Ledger');
      lBtn.type = 'button';
      lBtn.addEventListener('click', function () { openLedgerModalForStudent(s); });
      var cBtn = S.el('button', 'fp-footer-btn primary', 'Collect →');
      cBtn.type = 'button';
      cBtn.addEventListener('click', function () { selectStudent(s.id, true); });
      wrap.appendChild(lBtn);
      wrap.appendChild(cBtn);
      actTd.appendChild(wrap);
      tr.appendChild(actTd);
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    root.appendChild(tbl);
  }

  // =========================================================================
  // MODALS (Ledger, Receipt, Discount, Add Fee Head)
  // =========================================================================
  function openLedgerModalForStudent(stu) {
    document.getElementById('ledgerModalTitle').textContent = 'Full Ledger — ' + stu.name + ' (#' + stu.adm_no + ')';
    var body = document.getElementById('ledgerModalBody');
    S.clearNode(body);
    var items = stu.feeItems || [];
    if (items.length === 0) {
      body.appendChild(S.el('p', 'text-xs text-slate-400', 'No fee items found for this student.'));
    } else {
      items.forEach(function (it) {
        var row = S.el('div', 'flex items-center justify-between gap-3 p-2.5 rounded-lg bg-surface-container-low dark:bg-slate-800');
        var left = S.el('div', '');
        left.appendChild(S.el('div', 'font-semibold', it.fee_head));
        left.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', 'Due ' + it.due_date + (it.receipt_no ? (' · #' + it.receipt_no) : '')));
        row.appendChild(left);
        var isPaid = it.status === 'Paid';
        row.appendChild(S.el('span', 'font-bold tabular-nums ' + (isPaid ? 'fp-green' : 'fp-amber'), it.status + ' · ' + money(it.amount)));
        body.appendChild(row);
      });
    }
    document.getElementById('fullLedgerDialog').showModal();
  }

  function openReceiptModal(receipt) {
    var body = document.getElementById('receiptPrintBody');
    S.clearNode(body);
    body.appendChild(S.el('div', 'text-center font-bold border-b border-slate-200 pb-3', App.state.schoolName + ' — Official Fee Receipt'));
    var rows = [
      ['Receipt No', '#' + (receipt.receipt_no || receipt.offline_serial)],
      ['Student', (receipt.student_name || state.currentStudent?.name || '') + (receipt.adm_no ? ' (#' + receipt.adm_no + ')' : '')],
      ['Amount Paid', money(receipt.total_amount)],
      ['Payment Mode', receipt.payment_mode],
      ['Reference', receipt.txn_ref || '—'],
      ['Issued At', receipt.issued_at],
      ['Collected By', receipt.collected_by_name || App.state.user.name]
    ];
    rows.forEach(function (pair) {
      var r = S.el('div', 'flex justify-between gap-4 py-1 border-b border-slate-100');
      r.appendChild(S.el('span', 'text-xs text-slate-500', pair[0]));
      r.appendChild(S.el('span', 'text-xs font-semibold text-slate-900', pair[1]));
      body.appendChild(r);
    });
    if (receipt.offline_serial && !receipt.receipt_no) {
      body.appendChild(S.el('p', 'text-xs text-amber-800 bg-amber-50 p-2 rounded', 'Offline Temporary Serial — will reconcile automatically when online.'));
    }
    document.getElementById('receiptDialog').showModal();
  }

  async function loadAllData(keepSelection) {
    try {
      var ov = await App.api('/api/fees/overview');
      state.overview = ov;
      state.students = ov.students || [];
      state.classes = ov.classes || [];
      await ODB.setCache('fees_overview', ov);

      renderStats();
      populateClassFilters();

      if (ov.nextReceiptPreview) {
        document.getElementById('nextReceiptPreview').textContent = '#' + ov.nextReceiptPreview;
      }

      if (!keepSelection || !state.selectedStudentId || !state.students.some(function (s) { return s.id === state.selectedStudentId; })) {
        var params = new URLSearchParams(window.location.search);
        var admParam = (params.get('adm') || '').trim().toUpperCase();
        var match = admParam ? state.students.find(function (s) { return s.adm_no.toUpperCase() === admParam; }) : null;
        state.selectedStudentId = (match && match.id) || (state.students[0] && state.students[0].id) || '';
      }

      renderLookupList();
      renderStudentsDirectory();

      if (state.selectedStudentId) {
        await selectStudent(state.selectedStudentId, false);
      }

      var rData = await App.api('/api/fees/receipts');
      await ODB.setCache('recent_receipts', rData);
      renderRecentReceipts(rData);
    } catch (err) {
      var cachedOv = await ODB.getCache('fees_overview');
      var cachedRec = await ODB.getCache('recent_receipts');
      if (cachedOv) {
        state.overview = cachedOv;
        state.students = cachedOv.students || [];
        state.classes = cachedOv.classes || [];
        renderStats();
        populateClassFilters();
        renderLookupList();
        renderStudentsDirectory();
      }
      if (cachedRec) renderRecentReceipts(cachedRec);
      if (!cachedOv) App.showToast(err.message || 'Could not load fee data.', true);
    }
  }

  async function boot() {
    var session = await App.initProtectedPage('fees', ['admin', 'staff']);
    if (!session) return;

    if (session.user.role === 'staff' && !session.user.permissions?.fees?.view) {
      App.showToast('You do not have permission to view Fees & Billing.', true);
      window.location.href = App.url('/students.html');
      return;
    }

    state.canCollect = session.user.role === 'admin' || Boolean(session.user.permissions?.fees?.collect);
    var addHeadBtn = document.getElementById('openAddFeeHeadBtn');
    if (addHeadBtn && !state.canCollect) addHeadBtn.classList.add('hidden');
    var discountBtn = document.getElementById('openDiscountModalBtn');
    if (session.user.role === 'staff' && !session.user.permissions?.fees?.requestDiscount) {
      discountBtn.classList.add('hidden');
    }

    // Tabs
    document.getElementById('tabCollectBtn').addEventListener('click', function () { switchTab('collect'); });
    document.getElementById('tabStudentsBtn').addEventListener('click', function () { switchTab('students'); });

    // Tab 1 controls
    document.getElementById('lookupSearchInput').addEventListener('input', renderLookupList);
    document.getElementById('lookupClassFilter').addEventListener('change', renderLookupList);
    document.getElementById('selectAllFees').addEventListener('change', function (e) {
      document.querySelectorAll('.fee-item-cb').forEach(function (cb) {
        if (!cb.disabled) cb.checked = e.target.checked;
      });
      state.amountTouched = false;
      updateSelectedTotal(true);
    });
    document.getElementById('amountReceivedInput').addEventListener('input', function () {
      state.amountTouched = true;
      updateSelectedTotal(false);
    });

    // Tab 2 controls
    document.getElementById('dirSearchInput').addEventListener('input', renderStudentsDirectory);
    document.getElementById('dirClassFilter').addEventListener('change', renderStudentsDirectory);
    document.getElementById('dirTypeFilter').addEventListener('change', renderStudentsDirectory);
    document.getElementById('dirDueFilter').addEventListener('change', renderStudentsDirectory);

    var feeToggle = document.getElementById('dirFeeToggleBtn');
    feeToggle.addEventListener('click', function () {
      state.showFees = !state.showFees;
      feeToggle.textContent = state.showFees ? '₹ Hide fees' : '₹ Show fees';
      feeToggle.setAttribute('aria-pressed', String(state.showFees));
      renderStudentsDirectory();
    });

    var cardsBtn = document.getElementById('dirCardsViewBtn');
    var tableBtn = document.getElementById('dirTableViewBtn');
    cardsBtn.addEventListener('click', function () {
      state.dirView = 'cards';
      cardsBtn.setAttribute('aria-pressed', 'true');
      tableBtn.setAttribute('aria-pressed', 'false');
      renderStudentsDirectory();
    });
    tableBtn.addEventListener('click', function () {
      state.dirView = 'table';
      tableBtn.setAttribute('aria-pressed', 'true');
      cardsBtn.setAttribute('aria-pressed', 'false');
      renderStudentsDirectory();
    });

    // Collect Payment submit
    document.getElementById('collectPaymentForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!state.currentStudent || !state.canCollect) return;

      var collectBtn = document.getElementById('collectSubmitBtn');
      if (collectBtn.disabled) return;

      var feeItemIds = [];
      var selectedSum = 0;
      document.querySelectorAll('.fee-item-cb:checked').forEach(function (cb) {
        if (!cb.disabled) {
          feeItemIds.push(cb.value);
          selectedSum += Number(cb.dataset.due || 0);
        }
      });
      if (feeItemIds.length === 0) {
        App.showToast('Select at least one pending fee head.', true);
        return;
      }

      var rawAmt = document.getElementById('amountReceivedInput').value.trim();
      var enteredAmt = rawAmt ? Number(rawAmt) : selectedSum;
      if (!Number.isFinite(enteredAmt) || enteredAmt <= 0 || enteredAmt > selectedSum) {
        App.showToast('Amount must be between ₹1 and ' + money(selectedSum) + '.', true);
        return;
      }
      var partialVal = enteredAmt < selectedSum ? Math.round(enteredAmt) : null;
      var paymentMode = document.getElementById('paymentModeSelect').value;
      var txnRef = document.getElementById('txnRefInput').value.trim();

      var payload = {
        studentId: state.currentStudent.id,
        feeItemIds: feeItemIds,
        partialAmount: partialVal,
        paymentMode: paymentMode,
        txnRef: txnRef
      };

      collectBtn.disabled = true;
      try {
        var res = await App.api('/api/fees/collect', { method: 'POST', body: payload });
        document.getElementById('txnRefInput').value = '';
        state.amountTouched = false;
        openReceiptModal(res.receipt);
        App.showToast('Immutable receipt #' + res.receipt.receipt_no + ' issued.');
        await loadAllData(true);
      } catch (err) {
        if (!navigator.onLine) {
          var offSerial = ODB.nextOfflineSerial();
          payload.offlineSerial = offSerial;
          await ODB.enqueue('fee_collect', payload);
          await App.updateSyncStatusPill();
          openReceiptModal({
            offline_serial: offSerial,
            student_name: state.currentStudent.name,
            adm_no: state.currentStudent.adm_no,
            total_amount: partialVal || selectedSum,
            payment_mode: paymentMode,
            txn_ref: txnRef || 'OFFLINE-QUEUED',
            issued_at: S.formatDateDDMMYYYY(new Date()),
            collected_by_name: App.state.user.name
          });
          App.showToast('Offline — queued with temporary serial ' + offSerial + '.');
        } else {
          App.showToast(err.message, true);
        }
      } finally {
        updateSelectedTotal(false);
      }
    });

    // Modals setup
    var ledgerDialog = document.getElementById('fullLedgerDialog');
    var discountDialog = document.getElementById('discountDialog');
    var addFeeHeadDialog = document.getElementById('addFeeHeadDialog');
    var receiptDialog = document.getElementById('receiptDialog');
    S.setupDialogLightDismiss(ledgerDialog);
    S.setupDialogLightDismiss(discountDialog);
    S.setupDialogLightDismiss(addFeeHeadDialog);
    S.setupDialogLightDismiss(receiptDialog);

    document.getElementById('viewLedgerBtn').addEventListener('click', function () {
      if (!state.currentStudent) return;
      openLedgerModalForStudent({
        name: state.currentStudent.name,
        adm_no: state.currentStudent.adm_no,
        feeItems: state.currentFeeItems
      });
    });
    document.getElementById('closeLedgerBtn').addEventListener('click', function () { ledgerDialog.close(); });

    if (addHeadBtn && addFeeHeadDialog) {
      addHeadBtn.addEventListener('click', function () {
        if (!state.currentStudent) return;
        document.getElementById('addFeeHeadForm').reset();
        document.getElementById('newFeeHeadDue').value = S.formatDateDDMMYYYY(new Date());
        addFeeHeadDialog.showModal();
      });
      document.getElementById('closeAddFeeHeadBtn').addEventListener('click', function () { addFeeHeadDialog.close(); });
      document.getElementById('cancelAddFeeHeadBtn').addEventListener('click', function () { addFeeHeadDialog.close(); });
      document.getElementById('addFeeHeadForm').addEventListener('submit', async function (e) {
        e.preventDefault();
        if (!state.currentStudent) return;
        var headName = document.getElementById('newFeeHeadName').value.trim();
        try {
          await App.api('/api/fees/add-head', {
            method: 'POST',
            body: {
              studentId: state.currentStudent.id,
              feeHead: headName,
              amount: Number(document.getElementById('newFeeHeadAmount').value),
              dueDate: document.getElementById('newFeeHeadDue').value.trim()
            }
          });
          addFeeHeadDialog.close();
          App.showToast('Added "' + headName + '" to student ledger.');
          await loadAllData(true);
        } catch (err) {
          App.showToast(err.message, true);
        }
      });
    }

    discountBtn.addEventListener('click', function () {
      if (!state.currentStudent) return;
      document.getElementById('discountForm').reset();
      discountDialog.showModal();
    });
    document.getElementById('closeDiscountBtn').addEventListener('click', function () { discountDialog.close(); });
    document.getElementById('cancelDiscountBtn').addEventListener('click', function () { discountDialog.close(); });
    document.getElementById('discountForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!state.currentStudent) return;
      try {
        await App.api('/api/fees/discount-request', {
          method: 'POST',
          body: {
            studentId: state.currentStudent.id,
            amount: Number(document.getElementById('discountAmount').value),
            reason: document.getElementById('discountReason').value
          }
        });
        discountDialog.close();
        App.showToast('Discount request sent to Principal Approval Queue.');
      } catch (err) {
        App.showToast(err.message, true);
      }
    });

    document.getElementById('closeReceiptBtn').addEventListener('click', function () { receiptDialog.close(); });
    document.getElementById('printReceiptBtn').addEventListener('click', function () { window.print(); });

    var hash = (window.location.hash || '').replace(/^#/, '');
    if (hash === 'students' || hash === 'collect') switchTab(hash);

    window.addEventListener('vidyaos:synced', function () { loadAllData(true); });
    await loadAllData(false);
  }

  boot();
})();
