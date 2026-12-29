(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var STATUS_OPTIONS = ['Present', 'Absent', 'Late', 'Half-Day'];
  var accessibleClasses = [];
  var currentWorkspace = null;
  var roster = [];

  function isoToday() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function isoToDDMMYYYY(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return S.formatDateDDMMYYYY(new Date());
    return m[3] + '/' + m[2] + '/' + m[1];
  }

  function getPillClass(opt, active) {
    if (!active) {
      return 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-surface-container-low dark:bg-slate-800 text-on-surface-variant dark:text-slate-300 border border-outline-variant/40 dark:border-slate-700 hover:bg-surface-container';
    }
    if (opt === 'Present') return 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white border border-emerald-600 shadow-sm';
    if (opt === 'Absent') return 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 text-white border border-rose-600 shadow-sm';
    if (opt === 'Late') return 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 text-white border border-amber-600 shadow-sm';
    return 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-primary text-white border border-primary shadow-sm';
  }

  function updateSummaryCounts() {
    var total = roster.length;
    var present = 0;
    var absent = 0;
    var late = 0;
    var unmarked = 0;

    roster.forEach(function (s) {
      if (s.status === 'Present' || s.status === 'Half-Day') present += 1;
      else if (s.status === 'Absent') absent += 1;
      else if (s.status === 'Late') late += 1;
      else unmarked += 1;
    });

    document.getElementById('countTotal').textContent = String(total);
    document.getElementById('countPresent').textContent = String(present);
    document.getElementById('countAbsent').textContent = String(absent);
    document.getElementById('countLate').textContent = String(late);
    document.getElementById('countUnmarked').textContent = String(unmarked);
  }

  function renderTable() {
    var tbody = document.getElementById('attendanceTableBody');
    var q = (document.getElementById('studentSearch').value || '').trim().toLowerCase();
    var editable = currentWorkspace?.lock?.editable || App.state.user.role === 'admin';
    S.clearNode(tbody);

    var filtered = roster.filter(function (s) {
      return !q || s.name.toLowerCase().includes(q) || s.rollNo.toLowerCase().includes(q) || s.admNo.toLowerCase().includes(q);
    });

    if (filtered.length === 0) {
      var emptyTr = document.createElement('tr');
      var emptyTd = S.el('td', 'p-6 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No students match this class or filter.');
      emptyTd.colSpan = 4;
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
      updateSummaryCounts();
      return;
    }

    filtered.forEach(function (stu) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/60 dark:hover:bg-slate-800/40 transition-colors');
      tr.appendChild(S.el('td', 'py-3.5 px-4 font-mono text-xs font-semibold text-on-surface-variant dark:text-slate-400', stu.rollNo));

      var th = S.el('th', 'py-3.5 px-4 font-normal');
      th.scope = 'row';
      var nameWrap = S.el('div', 'flex items-center gap-3');
      var parts = stu.name.trim().split(/\s+/);
      var initials = ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'ST';
      nameWrap.appendChild(S.el('div', 'w-9 h-9 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold flex items-center justify-center shrink-0', initials));
      var txt = S.el('div');
      txt.appendChild(S.el('p', 'font-semibold text-on-surface dark:text-white', stu.name));
      if (stu.status === 'Unmarked') {
        txt.appendChild(S.el('span', 'text-[11px] font-medium text-rose-600 dark:text-rose-400', 'Pending mark'));
      }
      nameWrap.appendChild(txt);
      th.appendChild(nameWrap);
      tr.appendChild(th);

      var tdStatus = S.el('td', 'py-3.5 px-4');
      var pillGroup = S.el('div', 'inline-flex flex-wrap items-center gap-1.5');
      pillGroup.setAttribute('role', 'group');
      pillGroup.setAttribute('aria-label', 'Attendance status for ' + stu.name);
      STATUS_OPTIONS.forEach(function (opt) {
        var btn = S.el('button', getPillClass(opt, stu.status === opt), opt);
        btn.type = 'button';
        btn.disabled = !editable;
        btn.setAttribute('aria-pressed', String(stu.status === opt));
        btn.addEventListener('click', function () {
          stu.status = opt;
          renderTable();
        });
        pillGroup.appendChild(btn);
      });
      tdStatus.appendChild(pillGroup);
      tr.appendChild(tdStatus);

      var tdRemark = S.el('td', 'py-3.5 px-4');
      var input = document.createElement('input');
      input.type = 'text';
      input.value = stu.remark || '';
      input.disabled = !editable;
      input.maxLength = 140;
      input.placeholder = 'Add remark...';
      input.setAttribute('aria-label', 'Remark for ' + stu.name);
      input.className = 'w-full px-3 py-1.5 text-xs rounded-lg bg-surface-container-low dark:bg-slate-950 border border-outline-variant/40 dark:border-slate-700 text-on-surface dark:text-white';
      input.addEventListener('input', function () {
        stu.remark = input.value;
      });
      tdRemark.appendChild(input);
      tr.appendChild(tdRemark);

      tbody.appendChild(tr);
    });

    updateSummaryCounts();
  }

  function applyWorkspace(data) {
    accessibleClasses = data.accessibleClasses || [];
    currentWorkspace = data.workspace;

    var selectEl = document.getElementById('classSelect');
    S.clearNode(selectEl);
    accessibleClasses.forEach(function (c) {
      var opt = S.el('option', '', c.displayName + (c.isClassTeacher ? ' · Class Teacher' : ' · Assigned'));
      opt.value = c.id;
      if (currentWorkspace && currentWorkspace.classInfo.id === c.id) opt.selected = true;
      selectEl.appendChild(opt);
    });

    if (!currentWorkspace) {
      roster = [];
      document.getElementById('lockStatusBadge').textContent = 'No classes assigned to this Teacher yet';
      document.getElementById('markAllPresentBtn').disabled = true;
      document.getElementById('saveSyncBtn').disabled = true;
      renderTable();
      return;
    }

    roster = (currentWorkspace.roster || []).map(function (r) { return Object.assign({}, r); });
    document.getElementById('sidebarClassName').textContent = currentWorkspace.classInfo.displayName;
    document.getElementById('sidebarFooterInfo').textContent = currentWorkspace.classInfo.room || 'Assigned Class';

    var lockBadge = document.getElementById('lockStatusBadge');
    var editable = currentWorkspace.lock.editable || App.state.user.role === 'admin';
    lockBadge.textContent = currentWorkspace.lock.reason;
    lockBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium ' + (
      editable
        ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
        : 'bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
    );

    document.getElementById('markAllPresentBtn').disabled = !editable;
    document.getElementById('saveSyncBtn').disabled = !editable;
    renderTable();
  }

  async function loadWorkspace(classId) {
    var dateIso = document.getElementById('attendanceDatePicker').value || isoToday();
    var dateStr = isoToDDMMYYYY(dateIso);
    var cacheKey = 'att_ws_' + (classId || 'first') + '_' + dateStr;

    try {
      var query = '?date=' + encodeURIComponent(dateStr) + (classId ? '&classId=' + encodeURIComponent(classId) : '');
      var data = await App.api('/api/attendance/workspace' + query);
      await ODB.setCache(cacheKey, data);
      if (data.workspace && data.workspace.classInfo) {
        await ODB.setCache('att_ws_' + data.workspace.classInfo.id + '_' + dateStr, data);
      }
      applyWorkspace(data);
    } catch (err) {
      var cached = await ODB.getCache(cacheKey);
      if (cached) {
        applyWorkspace(cached);
        App.showToast('Offline mode — loaded cached class roster.');
      } else {
        App.showToast(navigator.onLine ? err.message : 'Offline and no cached roster for this class/date.', true);
      }
    }
  }

  async function saveAndSyncAttendance() {
    if (!currentWorkspace) return;
    var btn = document.getElementById('saveSyncBtn');
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    var payload = {
      classId: currentWorkspace.classInfo.id,
      date: currentWorkspace.date,
      deviceId: ODB.getDeviceTag(),
      entries: roster.map(function (s) {
        return { studentId: s.studentId, status: s.status, remark: s.remark || '' };
      })
    };

    try {
      var res = await App.api('/api/attendance/save', { method: 'POST', body: payload });
      applyWorkspace({ accessibleClasses: accessibleClasses, workspace: res.workspace });
      App.showToast('Attendance saved & synced (' + res.savedCount + ' students).');
    } catch (err) {
      if (!navigator.onLine || err.status == null) {
        await ODB.enqueue('attendance_save', payload);
        await ODB.setCache('att_ws_' + payload.classId + '_' + payload.date, {
          accessibleClasses: accessibleClasses,
          workspace: Object.assign({}, currentWorkspace, { roster: roster })
        });
        await App.updateSyncStatusPill();
        App.showToast('Offline — attendance saved locally & queued for auto-sync.');
      } else {
        App.showToast(err.message, true);
      }
    } finally {
      if (btn) btn.disabled = currentWorkspace && currentWorkspace.lock && !currentWorkspace.lock.editable && App.state.user.role !== 'admin';
    }
  }

  async function boot() {
    var state = await App.initProtectedPage('attendance', ['admin', 'teacher']);
    if (!state) return;

    var picker = document.getElementById('attendanceDatePicker');
    picker.value = isoToday();

    document.getElementById('classSelect').addEventListener('change', function (e) {
      loadWorkspace(e.target.value);
    });
    picker.addEventListener('change', function () {
      loadWorkspace(document.getElementById('classSelect').value);
    });
    document.getElementById('studentSearch').addEventListener('input', renderTable);

    document.getElementById('markAllPresentBtn').addEventListener('click', function () {
      roster.forEach(function (s) { s.status = 'Present'; });
      renderTable();
      App.showToast('All ' + roster.length + ' students marked Present. Click Save & Sync.');
    });

    document.getElementById('saveSyncBtn').addEventListener('click', saveAndSyncAttendance);

    var unlockDialog = document.getElementById('unlockDialog');
    S.setupDialogLightDismiss(unlockDialog);
    document.getElementById('requestUnlockBtn').addEventListener('click', function () {
      if (!currentWorkspace) return;
      document.getElementById('unlockForm').reset();
      unlockDialog.showModal();
    });
    document.getElementById('closeUnlockBtn').addEventListener('click', function () { unlockDialog.close(); });
    document.getElementById('cancelUnlockBtn').addEventListener('click', function () { unlockDialog.close(); });

    document.getElementById('unlockForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!currentWorkspace) return;
      try {
        await App.api('/api/attendance/unlock-request', {
          method: 'POST',
          body: {
            classId: currentWorkspace.classInfo.id,
            date: currentWorkspace.date,
            reason: document.getElementById('unlockReason').value
          }
        });
        unlockDialog.close();
        App.showToast('Unlock request sent to Principal Approval Queue.');
      } catch (err) {
        App.showToast(err.message, true);
      }
    });

    window.addEventListener('vidyaos:synced', function () {
      loadWorkspace(document.getElementById('classSelect').value);
    });

    var params = new URLSearchParams(window.location.search);
    var initialClassId = params.get('classId') || '';
    await loadWorkspace(initialClassId || undefined);
  }

  boot();
})();
