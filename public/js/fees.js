(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var currentStudent = null;
  var currentFeeItems = [];
  var currentReceipts = [];
  var selectedMode = 'UPI';
  var canCollect = true;

  function updateSelectedTotal() {
    var total = 0;
    var checkedBoxes = document.querySelectorAll('.fee-item-cb');
    var enabledCount = 0;
    var checkedCount = 0;

    checkedBoxes.forEach(function (cb) {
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

    document.getElementById('selectedTotalDisplay').textContent = S.formatINR(total);
    var partialRaw = document.getElementById('partialPaymentInput').value.trim();
    var payAmount = partialRaw ? Number(partialRaw) : total;
    if (!Number.isFinite(payAmount) || payAmount < 0) payAmount = total;
    document.getElementById('collectSubmitBtn').textContent = 'Collect ' + S.formatINR(payAmount) + ' & Print Receipt';
  }

  function renderLedger(data) {
    currentStudent = data.student;
    currentFeeItems = data.feeItems || [];
    currentReceipts = data.receipts || [];

    var parts = currentStudent.name.trim().split(/\s+/);
    document.getElementById('stuAvatar').textContent = ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'ST';
    document.getElementById('stuSummaryText').textContent =
      currentStudent.name + ' · Adm #' + currentStudent.adm_no + ' · ' + currentStudent.class_name +
      ' · Father: ' + currentStudent.father_name + ' (' + currentStudent.father_phone + ')';

    var tbody = document.getElementById('feeItemsBody');
    S.clearNode(tbody);

    var pendingCnt = 0;
    currentFeeItems.forEach(function (item) {
      var due = Math.max(0, item.amount - item.paid_amount);
      var isPaid = item.status === 'Paid' || due === 0;
      if (!isPaid) pendingCnt += 1;

      var tr = S.el('tr', isPaid ? 'opacity-65 bg-surface-container-low/30 dark:bg-slate-950/30' : 'hover:bg-surface-container-low/50 dark:hover:bg-slate-800/40');
      var tdCb = S.el('td', 'py-3.5 pl-6 pr-2');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'fee-item-cb rounded border-outline-variant text-primary focus:ring-primary';
      cb.value = item.id;
      cb.dataset.due = String(due);
      cb.checked = !isPaid;
      cb.disabled = isPaid || !canCollect;
      cb.setAttribute('aria-label', 'Select ' + item.fee_head);
      cb.addEventListener('change', updateSelectedTotal);
      tdCb.appendChild(cb);
      tr.appendChild(tdCb);

      var th = S.el('th', 'py-3.5 px-3 font-medium text-on-surface dark:text-white', item.fee_head);
      th.scope = 'row';
      tr.appendChild(th);
      tr.appendChild(S.el('td', 'py-3.5 px-3 text-xs text-on-surface-variant dark:text-slate-400', item.due_date));

      var tdStat = S.el('td', 'py-3.5 px-3');
      var badgeCls = isPaid
        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
        : (item.status === 'Partial' ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200' : 'bg-tertiary-container text-on-tertiary-container');
      tdStat.appendChild(S.el('span', 'inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ' + badgeCls, item.status));
      tr.appendChild(tdStat);

      tr.appendChild(S.el('td', 'py-3.5 pl-3 pr-6 text-right font-semibold tabular-nums', S.formatINR(isPaid ? item.amount : due)));
      tbody.appendChild(tr);
    });

    document.getElementById('pendingCountPill').textContent = pendingCnt + ' Pending';
    updateSelectedTotal();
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

    (payload.receipts || []).forEach(function (r) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/50 dark:hover:bg-slate-800/40');
      var th = S.el('th', 'py-3 pl-6 pr-3 font-semibold text-primary dark:text-primary-fixed', '#' + r.receipt_no);
      th.scope = 'row';
      tr.appendChild(th);
      tr.appendChild(S.el('td', 'py-3 px-3', r.student_name + ' (' + r.class_name + ')'));
      tr.appendChild(S.el('td', 'py-3 px-3 font-semibold tabular-nums', S.formatINR(r.total_amount)));

      var modeTd = S.el('td', 'py-3 px-3');
      modeTd.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-xs bg-secondary-container text-on-secondary-container font-medium', r.payment_mode));
      tr.appendChild(modeTd);

      tr.appendChild(S.el('td', 'py-3 px-3 text-xs text-on-surface-variant dark:text-slate-400', r.issued_at));

      var actTd = S.el('td', 'py-3 pl-3 pr-6 text-right');
      var printBtn = S.el('button', 'px-2.5 py-1 rounded-lg text-xs font-semibold text-primary dark:text-primary-fixed bg-surface-container-low dark:bg-slate-800 hover:bg-secondary-container', 'Print PDF');
      printBtn.type = 'button';
      printBtn.addEventListener('click', function () { openReceiptModal(r); });
      actTd.appendChild(printBtn);
      tr.appendChild(actTd);

      tbody.appendChild(tr);
    });
  }

  function openReceiptModal(receipt) {
    var body = document.getElementById('receiptPrintBody');
    S.clearNode(body);

    body.appendChild(S.el('div', 'text-center border-b border-slate-200 pb-3', App.state.schoolName + ' — Official Fee Receipt'));
    var rows = [
      ['Receipt No', '#' + (receipt.receipt_no || receipt.offline_serial)],
      ['Student', (receipt.student_name || currentStudent?.name || '') + (receipt.adm_no ? ' (#' + receipt.adm_no + ')' : '')],
      ['Amount Paid', S.formatINR(receipt.total_amount)],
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

  async function loadStudentLedger(studentId) {
    try {
      var data = await App.api('/api/students/' + encodeURIComponent(studentId) + '/ledger');
      await ODB.setCache('ledger_' + studentId, data);
      renderLedger(data);
    } catch (err) {
      var cached = await ODB.getCache('ledger_' + studentId);
      if (cached) {
        renderLedger(cached);
      } else {
        App.showToast(err.message, true);
      }
    }
  }

  async function loadInitialStudentAndReceipts() {
    var params = new URLSearchParams(window.location.search);
    var admQuery = params.get('adm') || 'ADM-2026-001';
    try {
      var searchRes = await App.api('/api/students/search?q=' + encodeURIComponent(admQuery));
      var list = searchRes.students || [];
      if (list.length === 0) {
        searchRes = await App.api('/api/students/search?q=');
        list = searchRes.students || [];
      }
      await ODB.setCache('students_search_seed', list);
      if (list.length > 0) {
        document.getElementById('studentLookupInput').value = list[0].adm_no;
        await loadStudentLedger(list[0].id);
      }
      var rData = await App.api('/api/fees/receipts');
      await ODB.setCache('recent_receipts', rData);
      renderRecentReceipts(rData);
    } catch (err) {
      var cachedList = await ODB.getCache('students_search_seed');
      var cachedReceipts = await ODB.getCache('recent_receipts');
      if (cachedList && cachedList.length > 0) {
        await loadStudentLedger(cachedList[0].id);
      }
      if (cachedReceipts) {
        renderRecentReceipts(cachedReceipts);
      }
    }
  }

  async function boot() {
    var state = await App.initProtectedPage('fees', ['admin', 'staff']);
    if (!state) return;

    if (state.user.role === 'staff' && !state.user.permissions?.fees?.view) {
      App.showToast('You do not have permission to view Fees & Billing.', true);
      window.location.href = App.url('/staff-dashboard.html');
      return;
    }

    canCollect = state.user.role === 'admin' || Boolean(state.user.permissions?.fees?.collect);
    document.getElementById('collectSubmitBtn').disabled = !canCollect;
    var addHeadBtn = document.getElementById('openAddFeeHeadBtn');
    if (addHeadBtn && !canCollect) addHeadBtn.classList.add('hidden');

    var discountBtn = document.getElementById('openDiscountModalBtn');
    if (state.user.role === 'staff' && !state.user.permissions?.fees?.requestDiscount) {
      discountBtn.classList.add('hidden');
    }

    // Select all checkbox
    document.getElementById('selectAllFees').addEventListener('change', function (e) {
      document.querySelectorAll('.fee-item-cb').forEach(function (cb) {
        if (!cb.disabled) cb.checked = e.target.checked;
      });
      updateSelectedTotal();
    });

    document.getElementById('partialPaymentInput').addEventListener('input', updateSelectedTotal);

    // Payment mode pills
    var modePills = document.querySelectorAll('.mode-pill');
    modePills.forEach(function (pill) {
      pill.addEventListener('click', function () {
        selectedMode = pill.dataset.mode;
        modePills.forEach(function (p) {
          var active = p === pill;
          p.setAttribute('aria-pressed', String(active));
          p.className = active
            ? 'mode-pill px-3 py-2 rounded-lg text-xs font-semibold bg-primary text-white shadow-sm'
            : 'mode-pill px-3 py-2 rounded-lg text-xs font-semibold bg-surface-container-low dark:bg-slate-800 text-on-surface-variant dark:text-slate-300';
        });
      });
    });

    // Student live lookup dropdown
    var lookupInput = document.getElementById('studentLookupInput');
    var dropdown = document.getElementById('studentSearchDropdown');
    var searchTimer = null;
    lookupInput.addEventListener('input', function () {
      clearTimeout(searchTimer);
      var q = lookupInput.value.trim();
      searchTimer = setTimeout(async function () {
        try {
          var res = await App.api('/api/students/search?q=' + encodeURIComponent(q));
          S.clearNode(dropdown);
          (res.students || []).forEach(function (st) {
            var btn = S.el('button', 'w-full text-left px-4 py-2.5 hover:bg-surface-container-low dark:hover:bg-slate-800 flex items-center justify-between gap-2');
            btn.type = 'button';
            btn.appendChild(S.el('span', 'text-xs font-semibold text-on-surface dark:text-white', st.name + ' · Adm #' + st.adm_no));
            btn.appendChild(S.el('span', 'text-xs text-on-surface-variant dark:text-slate-400', st.class_name + ' · ' + st.father_phone));
            btn.addEventListener('click', function () {
              dropdown.classList.add('hidden');
              lookupInput.value = st.adm_no;
              loadStudentLedger(st.id);
            });
            dropdown.appendChild(btn);
          });
          dropdown.classList.toggle('hidden', (res.students || []).length === 0);
        } catch (e) {}
      }, 220);
    });
    document.addEventListener('click', function (e) {
      if (!dropdown.contains(e.target) && e.target !== lookupInput) dropdown.classList.add('hidden');
    });

    // Collect Payment submit
    document.getElementById('collectPaymentForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!currentStudent || !canCollect) return;

      var collectBtn = document.getElementById('collectSubmitBtn');
      if (collectBtn.disabled) return;
      collectBtn.disabled = true;

      var feeItemIds = [];
      document.querySelectorAll('.fee-item-cb:checked').forEach(function (cb) {
        if (!cb.disabled) feeItemIds.push(cb.value);
      });
      if (feeItemIds.length === 0) {
        App.showToast('Select at least one pending fee head.', true);
        collectBtn.disabled = !canCollect;
        return;
      }

      var partialVal = document.getElementById('partialPaymentInput').value.trim();
      var selectedSum = 0;
      document.querySelectorAll('.fee-item-cb:checked').forEach(function (cb) {
        if (!cb.disabled) selectedSum += Number(cb.getAttribute('data-due') || 0);
      });
      var payload = {
        studentId: currentStudent.id,
        feeItemIds: feeItemIds,
        partialAmount: partialVal ? Number(partialVal) : null,
        paymentMode: selectedMode,
        txnRef: document.getElementById('txnRefInput').value.trim()
      };

      try {
        var res = await App.api('/api/fees/collect', { method: 'POST', body: payload });
        document.getElementById('partialPaymentInput').value = '';
        document.getElementById('txnRefInput').value = '';
        renderLedger(res.ledger);
        var rData = await App.api('/api/fees/receipts');
        renderRecentReceipts(rData);
        openReceiptModal(res.receipt);
        App.showToast('Immutable receipt #' + res.receipt.receipt_no + ' issued.');
      } catch (err) {
        if (!navigator.onLine) {
          var offSerial = ODB.nextOfflineSerial();
          payload.offlineSerial = offSerial;
          await ODB.enqueue('fee_collect', payload);
          await App.updateSyncStatusPill();
          openReceiptModal({
            offline_serial: offSerial,
            student_name: currentStudent.name,
            adm_no: currentStudent.adm_no,
            total_amount: partialVal ? Number(partialVal) : selectedSum,
            payment_mode: selectedMode,
            txn_ref: payload.txnRef || 'OFFLINE-QUEUED',
            issued_at: S.formatDateDDMMYYYY(new Date()),
            collected_by_name: App.state.user.name
          });
          App.showToast('Offline — queued with temporary serial ' + offSerial + '.');
        } else {
          App.showToast(err.message, true);
        }
      } finally {
        collectBtn.disabled = !canCollect;
      }
    });

    // Modals
    var ledgerDialog = document.getElementById('fullLedgerDialog');
    var discountDialog = document.getElementById('discountDialog');
    var addFeeHeadDialog = document.getElementById('addFeeHeadDialog');
    var receiptDialog = document.getElementById('receiptDialog');
    S.setupDialogLightDismiss(ledgerDialog);
    S.setupDialogLightDismiss(discountDialog);
    S.setupDialogLightDismiss(addFeeHeadDialog);
    S.setupDialogLightDismiss(receiptDialog);

    if (addHeadBtn && addFeeHeadDialog) {
      addHeadBtn.addEventListener('click', function () {
        document.getElementById('addFeeHeadForm').reset();
        document.getElementById('newFeeHeadDue').value = S.formatDateDDMMYYYY(new Date());
        addFeeHeadDialog.showModal();
      });
      document.getElementById('closeAddFeeHeadBtn').addEventListener('click', function () { addFeeHeadDialog.close(); });
      document.getElementById('cancelAddFeeHeadBtn').addEventListener('click', function () { addFeeHeadDialog.close(); });
      document.getElementById('addFeeHeadForm').addEventListener('submit', async function (e) {
        e.preventDefault();
        if (!currentStudent) return;
        var headName = document.getElementById('newFeeHeadName').value.trim();
        if (/tuit?ion/i.test(headName)) {
          App.showToast('Tuition fees are not applicable in this school.', true);
          return;
        }
        try {
          var res = await App.api('/api/fees/add-head', {
            method: 'POST',
            body: {
              studentId: currentStudent.id,
              feeHead: headName,
              amount: Number(document.getElementById('newFeeHeadAmount').value),
              dueDate: document.getElementById('newFeeHeadDue').value.trim()
            }
          });
          addFeeHeadDialog.close();
          renderLedger(res.ledger);
          App.showToast('Added "' + headName + '" to student ledger.');
        } catch (err) {
          App.showToast(err.message, true);
        }
      });
    }

    document.getElementById('viewLedgerBtn').addEventListener('click', function () {
      if (!currentStudent) return;
      document.getElementById('ledgerModalTitle').textContent = 'Full Ledger — ' + currentStudent.name + ' (#' + currentStudent.adm_no + ')';
      var body = document.getElementById('ledgerModalBody');
      S.clearNode(body);
      currentFeeItems.forEach(function (it) {
        var row = S.el('div', 'flex justify-between p-2.5 rounded-lg bg-surface-container-low dark:bg-slate-800');
        row.appendChild(S.el('span', '', it.fee_head + ' (Due ' + it.due_date + ')'));
        row.appendChild(S.el('span', 'font-semibold', it.status + ' · ' + S.formatINR(it.amount)));
        body.appendChild(row);
      });
      ledgerDialog.showModal();
    });
    document.getElementById('closeLedgerBtn').addEventListener('click', function () { ledgerDialog.close(); });

    discountBtn.addEventListener('click', function () {
      document.getElementById('discountForm').reset();
      discountDialog.showModal();
    });
    document.getElementById('closeDiscountBtn').addEventListener('click', function () { discountDialog.close(); });
    document.getElementById('cancelDiscountBtn').addEventListener('click', function () { discountDialog.close(); });

    document.getElementById('discountForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!currentStudent) return;
      try {
        await App.api('/api/fees/discount-request', {
          method: 'POST',
          body: {
            studentId: currentStudent.id,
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

    window.addEventListener('vidyaos:synced', loadInitialStudentAndReceipts);
    await loadInitialStudentAndReceipts();
  }

  boot();
})();
