(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  var weekData = null;
  var anchorDate = ''; // DD/MM/YYYY
  var activeDate = ''; // DD/MM/YYYY
  var selectedClassId = '';

  var STATUSES = [
    { key: 'Present', label: 'P', title: 'Present (Default)' },
    { key: 'Absent', label: 'A', title: 'Absent' },
    { key: 'Late', label: 'L', title: 'Late' },
    { key: 'Half-Day', label: 'H', title: 'Half-Day' },
    { key: 'Leave', label: 'Lv', title: 'Leave' }
  ];

  function parseDMY(dmy) {
    var m = String(dmy || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!m) return null;
    return new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
  }

  function formatDMY(dt) {
    var dd = String(dt.getUTCDate()).padStart(2, '0');
    var mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    var yyyy = dt.getUTCFullYear();
    return dd + '/' + mm + '/' + yyyy;
  }

  function shiftAnchorDays(daysDelta) {
    var base = parseDMY(anchorDate || (weekData && weekData.today)) || new Date();
    base.setUTCDate(base.getUTCDate() + daysDelta);
    anchorDate = formatDMY(base);
    loadWeek();
  }

  function shortCodeForStatus(st) {
    if (st === 'Absent') return 'A';
    if (st === 'Late') return 'L';
    if (st === 'Half-Day') return 'H';
    if (st === 'Leave') return 'Lv';
    if (st === 'Present') return 'P';
    return '';
  }

  function badgeClassForStatus(st) {
    if (st === 'Absent') return 'att-code-absent';
    if (st === 'Late') return 'att-code-late';
    if (st === 'Half-Day') return 'att-code-half';
    if (st === 'Leave') return 'att-code-leave';
    return 'att-code-present';
  }

  function setAutoSaveStatus(text, tone) {
    var pill = document.getElementById('attAutoSavePill');
    if (!pill) return;
    pill.textContent = text;
    if (tone === 'saving') {
      pill.className = 'px-3 py-1 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200 shrink-0';
    } else if (tone === 'error') {
      pill.className = 'px-3 py-1 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200 shrink-0';
    } else {
      pill.className = 'px-3 py-1 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200 shrink-0';
    }
  }

  function updateKPIs() {
    var p = 0, a = 0, l = 0, lv = 0;
    var roster = (weekData && weekData.roster) || [];
    roster.forEach(function (stu) {
      var cell = stu.cells && stu.cells[activeDate];
      if (!cell || cell.isFuture) return;
      if (cell.status === 'Present') p += 1;
      else if (cell.status === 'Absent') a += 1;
      else if (cell.status === 'Late' || cell.status === 'Half-Day') l += 1;
      else if (cell.status === 'Leave') lv += 1;
      else p += 1;
    });
    document.getElementById('attKpiPresent').textContent = String(p);
    document.getElementById('attKpiAbsent').textContent = String(a);
    document.getElementById('attKpiLate').textContent = String(l);
    document.getElementById('attKpiLeave').textContent = String(lv);
  }

  async function autoSaveCell(stu, dateStr) {
    if (!selectedClassId || !stu || !stu.cells[dateStr]) return;
    var cell = stu.cells[dateStr];
    setAutoSaveStatus('Saving ' + stu.name + '...', 'saving');
    try {
      await App.api('/api/attendance/save', {
        method: 'POST',
        body: {
          classId: selectedClassId,
          date: dateStr,
          entries: [{ studentId: stu.studentId, status: cell.status, remark: cell.remark || '' }]
        }
      });
      cell.isDefault = false;
      setAutoSaveStatus('Auto-saved · ' + stu.name + ' (' + cell.status + ')', 'ok');
    } catch (err) {
      setAutoSaveStatus('Save failed — retry', 'error');
      App.showToast(err.message || 'Could not auto-save.', true);
    }
  }

  function renderSheet() {
    var thead = document.getElementById('attendanceHead');
    var tbody = document.getElementById('attendanceTableBody');
    S.clearNode(thead);
    S.clearNode(tbody);
    if (!weekData) return;

    var days = weekData.days || [];
    var roster = weekData.roster || [];

    // Header Row (Columns A–I: Roll | Student | Mon..Sat | Remark)
    var hTr = S.el('tr', 'bg-surface-container-low dark:bg-slate-950 border-b border-outline-variant/40 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-on-surface-variant dark:text-slate-400');

    var thRoll = S.el('th', 'py-3 pl-4 pr-2 att-col-roll', 'Roll');
    hTr.appendChild(thRoll);
    var thName = S.el('th', 'py-3 px-3 att-col-name', 'Student');
    hTr.appendChild(thName);

    days.forEach(function (d) {
      var isEditableToday = Boolean(d.isToday);
      var th = S.el('th', 'py-2 px-2 text-center border-l border-outline-variant/25 dark:border-slate-800 ' + (isEditableToday ? 'att-col-active-head' : (d.isFuture ? 'att-col-future' : '')));
      var hdr = S.el('div', 'py-1 px-1.5 font-bold text-[11px] leading-tight ' + (d.isFuture ? 'opacity-50' : ''));
      hdr.appendChild(S.el('div', '', d.label));
      if (isEditableToday) {
        hdr.appendChild(S.el('div', 'text-[9px] font-semibold mt-0.5 text-primary dark:text-primary-fixed', 'TODAY · ACTIVE'));
      } else if (!d.isFuture) {
        hdr.appendChild(S.el('div', 'text-[9px] font-medium mt-0.5 opacity-60', 'LOCKED'));
      }
      th.appendChild(hdr);
      hTr.appendChild(th);
    });

    hTr.appendChild(S.el('th', 'py-3 pl-3 pr-4 border-l border-outline-variant/25 dark:border-slate-800 att-col-remark', 'Remark'));
    thead.appendChild(hTr);

    var hasTodayInWeek = Boolean(activeDate);
    var markAllBtn = document.getElementById('markAllPresentBtn');
    var saveBtn = document.getElementById('saveAttendanceBtn');
    if (markAllBtn) markAllBtn.disabled = !hasTodayInWeek;
    if (saveBtn) saveBtn.disabled = !hasTodayInWeek;

    // Hint text
    var activeDayObj = days.find(function (d) { return d.isToday; });
    var hintEl = document.getElementById('attActiveDayHint');
    if (hintEl) {
      hintEl.textContent = activeDayObj
        ? ('Editing ' + activeDayObj.label + ' (Today) — changes auto-save immediately.')
        : 'Viewing a past/future week — all days are locked (click "Today" to mark today\'s attendance).';
    }

    if (roster.length === 0) {
      var trE = S.el('tr', '');
      var tdE = S.el('td', 'p-6 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No active students found for this class.');
      tdE.colSpan = 9;
      trE.appendChild(tdE);
      tbody.appendChild(trE);
      updateKPIs();
      return;
    }

    roster.forEach(function (stu) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/40 dark:hover:bg-slate-800/25');

      tr.appendChild(S.el('td', 'py-2.5 pl-4 pr-2 font-mono text-xs text-on-surface-variant dark:text-slate-400', stu.rollNo || '—'));

      var tdName = S.el('td', 'py-2.5 px-3 whitespace-nowrap');
      tdName.appendChild(S.el('div', 'font-semibold text-on-surface dark:text-white text-xs', stu.name));
      tr.appendChild(tdName);

      days.forEach(function (d) {
        var cell = stu.cells[d.date] || { status: d.isFuture ? '' : 'Present', remark: '', isDefault: true, isFuture: d.isFuture };
        var isEditableToday = Boolean(d.isToday);
        var td = S.el('td', 'py-2 px-1.5 text-center border-l border-outline-variant/20 dark:border-slate-800 ' + (isEditableToday ? 'att-col-active-cell' : (d.isFuture ? 'att-col-future' : '')));

        if (d.isFuture) {
          td.appendChild(S.el('span', 'text-[11px] opacity-35', '—'));
        } else if (isEditableToday) {
          // Active TODAY column ONLY: Show ALL inline options (P A L H Lv)
          var grp = S.el('div', 'att-inline-group');
          STATUSES.forEach(function (opt) {
            var selected = cell.status === opt.key;
            var b = S.el('button', 'att-opt-btn ' + (selected ? ('active ' + badgeClassForStatus(opt.key)) : ''), opt.label);
            b.type = 'button';
            b.title = opt.title;
            b.setAttribute('aria-pressed', String(selected));
            b.addEventListener('click', function () {
              if (cell.status === opt.key && !cell.isDefault) return;
              cell.status = opt.key;
              renderSheet();
              autoSaveCell(stu, d.date);
            });
            grp.appendChild(b);
          });
          td.appendChild(grp);
        } else {
          // Previous days: strictly VIEW-ONLY static chip (non-editable!)
          var pill = S.el('span', 'inline-flex items-center justify-center att-day-chip ' + badgeClassForStatus(cell.status), shortCodeForStatus(cell.status));
          pill.title = d.label + ': ' + cell.status + (cell.isDefault ? ' (Default)' : ' (Saved)') + ' — Locked';
          td.appendChild(pill);
        }

        tr.appendChild(td);
      });

      // Column I: Remark for Today ONLY (disabled when viewing a past/future week)
      var tdRem = S.el('td', 'py-2 pl-3 pr-4 border-l border-outline-variant/20 dark:border-slate-800');
      var activeCell = activeDate ? (stu.cells[activeDate] || { status: 'Present', remark: '' }) : { status: '', remark: '' };
      var remIn = document.createElement('input');
      remIn.type = 'text';
      remIn.maxLength = 120;
      remIn.disabled = !hasTodayInWeek;
      remIn.value = activeCell.remark || '';
      remIn.placeholder = hasTodayInWeek ? 'Remark...' : 'Locked';
      remIn.className = 'w-full min-w-[130px] rounded-md border border-outline-variant/45 dark:border-slate-700 bg-surface-container-low dark:bg-slate-950 px-2 py-1 text-xs disabled:opacity-50';
      var lastRem = activeCell.remark || '';
      remIn.addEventListener('input', function () { activeCell.remark = remIn.value; });
      remIn.addEventListener('change', function () {
        if (hasTodayInWeek && remIn.value !== lastRem) {
          lastRem = remIn.value;
          autoSaveCell(stu, activeDate);
        }
      });
      tdRem.appendChild(remIn);
      tr.appendChild(tdRem);

      tbody.appendChild(tr);
    });

    updateKPIs();
  }

  async function loadWeek() {
    try {
      var url = '/api/attendance/week' +
        '?date=' + encodeURIComponent(anchorDate || '') +
        (selectedClassId ? '&classId=' + encodeURIComponent(selectedClassId) : '');
      var res = await App.api(url);
      weekData = res;
      selectedClassId = res.selectedClass ? res.selectedClass.id : '';
      activeDate = res.activeDate || '';
      anchorDate = anchorDate || res.today;

      var sel = document.getElementById('attClassSelect');
      S.clearNode(sel);
      (res.classes || []).forEach(function (c) {
        var opt = S.el('option', '', c.display_name + (c.isClassTeacher ? ' (Class Teacher)' : ''));
        opt.value = c.id;
        if (c.id === selectedClassId) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.disabled = (res.classes || []).length <= 1;

      var wLbl = document.getElementById('weekRangeLabel');
      if (wLbl && res.weekStartLabel && res.weekEndLabel) {
        wLbl.textContent = res.weekStartLabel + ' – ' + res.weekEndLabel;
      }

      setAutoSaveStatus('Default: All Present', 'ok');
      renderSheet();
    } catch (err) {
      App.showToast(err.message || 'Could not load weekly attendance.', true);
    }
  }

  async function saveActiveDayAll() {
    if (!weekData || !selectedClassId || !activeDate) return;
    var entries = (weekData.roster || []).map(function (stu) {
      var c = stu.cells[activeDate] || { status: 'Present', remark: '' };
      return { studentId: stu.studentId, status: c.status || 'Present', remark: c.remark || '' };
    });
    if (entries.length === 0) return;

    var btn = document.getElementById('saveAttendanceBtn');
    btn.disabled = true;
    setAutoSaveStatus('Saving ' + activeDate + '...', 'saving');
    try {
      var res = await App.api('/api/attendance/save', {
        method: 'POST',
        body: { classId: selectedClassId, date: activeDate, entries: entries }
      });
      (weekData.roster || []).forEach(function (stu) {
        if (stu.cells[activeDate]) stu.cells[activeDate].isDefault = false;
      });
      setAutoSaveStatus('Saved ' + res.savedCount + ' student(s) · ' + activeDate, 'ok');
      App.showToast('Attendance saved for ' + activeDate + '.');
    } catch (err) {
      setAutoSaveStatus('Save failed', 'error');
      App.showToast(err.message || 'Could not save attendance.', true);
    } finally {
      btn.disabled = false;
    }
  }

  async function boot() {
    var session = await App.initProtectedPage('attendance', ['admin', 'teacher']);
    if (!session) return;

    document.getElementById('attClassSelect').addEventListener('change', function (e) {
      selectedClassId = e.target.value;
      loadWeek();
    });
    document.getElementById('prevWeekBtn').addEventListener('click', function () { shiftAnchorDays(-7); });
    document.getElementById('nextWeekBtn').addEventListener('click', function () { shiftAnchorDays(7); });
    document.getElementById('todayWeekBtn').addEventListener('click', function () {
      anchorDate = (weekData && weekData.today) || S.formatDateDDMMYYYY(new Date());
      loadWeek();
    });
    document.getElementById('markAllPresentBtn').addEventListener('click', async function () {
      if (!weekData || !activeDate) return;
      (weekData.roster || []).forEach(function (stu) {
        if (stu.cells[activeDate] && !stu.cells[activeDate].isFuture) {
          stu.cells[activeDate].status = 'Present';
        }
      });
      renderSheet();
      await saveActiveDayAll();
    });
    document.getElementById('saveAttendanceBtn').addEventListener('click', saveActiveDayAll);

    await loadWeek();
  }

  boot();
})();
