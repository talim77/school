(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var canEdit = false;

  function switchTab(tabId) {
    var isSub = tabId === 'sub';
    var btnSub = document.getElementById('tabSubBtn');
    var btnGrid = document.getElementById('tabGridBtn');
    document.getElementById('panelSubstitutions').hidden = !isSub;
    document.getElementById('panelGrid').hidden = isSub;

    btnSub.setAttribute('aria-selected', String(isSub));
    btnGrid.setAttribute('aria-selected', String(!isSub));
    btnSub.className = 'tt-tab px-3 py-1.5 rounded-md text-xs ' + (isSub ? 'font-semibold bg-white dark:bg-primary text-primary dark:text-white shadow-sm' : 'font-medium text-on-surface-variant dark:text-slate-300');
    btnGrid.className = 'tt-tab px-3 py-1.5 rounded-md text-xs ' + (!isSub ? 'font-semibold bg-white dark:bg-primary text-primary dark:text-white shadow-sm' : 'font-medium text-on-surface-variant dark:text-slate-300');

    if (!isSub) loadMasterGrid();
  }

  function renderSubstitutions(data) {
    canEdit = Boolean(data.canEdit);
    var kpi = document.getElementById('subKpiBadges');
    S.clearNode(kpi);
    kpi.appendChild(S.el('span', 'px-2.5 py-1 rounded-full font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200', (data.leavesOnDate || []).length + ' Leave(s)'));
    kpi.appendChild(S.el('span', 'px-2.5 py-1 rounded-full font-semibold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200', (data.affectedSlots || []).length + ' Affected Slot(s)'));
    kpi.appendChild(S.el('span', 'px-2.5 py-1 rounded-full font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200', (data.substitutions || []).length + ' Covered'));

    var slotsBox = document.getElementById('affectedSlotsList');
    S.clearNode(slotsBox);
    if (!data.affectedSlots || data.affectedSlots.length === 0) {
      slotsBox.appendChild(S.el('div', 'bg-white dark:bg-slate-900 rounded-xl p-6 text-center text-xs text-on-surface-variant dark:text-slate-400 border border-outline-variant/30 dark:border-slate-800', 'No teachers on leave with scheduled classes on ' + data.date + '.'));
    } else {
      data.affectedSlots.forEach(function (slot) {
        var card = S.el('div', 'bg-white dark:bg-slate-900 rounded-xl p-4 shadow-sm border border-outline-variant/30 dark:border-slate-800 space-y-3');
        var head = S.el('div', 'flex flex-wrap items-center justify-between gap-2');
        var left = S.el('div', '');
        left.appendChild(S.el('div', 'text-sm font-bold text-on-surface dark:text-white', 'Session ' + slot.sessionNumber + ' (' + slot.sessionTime + ') · ' + slot.className));
        left.appendChild(S.el('div', 'text-xs text-on-surface-variant dark:text-slate-400', slot.subjectName + ' · Absent: ' + slot.absentTeacherName + ' (' + slot.absentTeacherEmpId + ')'));
        head.appendChild(left);
        head.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[11px] font-semibold ' + (slot.existingSubstitution ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200' : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200'), slot.existingSubstitution ? 'Covered' : 'Needs Cover'));
        card.appendChild(head);

        if (slot.existingSubstitution) {
          card.appendChild(S.el('div', 'text-xs font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2 rounded-lg', 'Assigned Substitute: ' + slot.existingSubstitution.substitute_teacher_name + ' (' + slot.existingSubstitution.substitute_teacher_emp_id + ')'));
        } else if (canEdit) {
          var form = S.el('div', 'flex flex-wrap items-center gap-2 pt-1');
          var sel = S.el('select', 'flex-1 min-w-[200px] px-3 py-1.5 text-xs rounded-lg bg-surface-container-low dark:bg-slate-950 border border-outline-variant/50 dark:border-slate-700');
          (slot.candidates || []).forEach(function (c) {
            var lbl = c.name + ' (' + c.empId + ') · ' + c.specialty + (c.specialtyMatch ? ' ★ Match' : '') + ' · Load: ' + c.dailyLoad;
            var opt = S.el('option', '', lbl);
            opt.value = c.empId;
            sel.appendChild(opt);
          });
          var btn = S.el('button', 'px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary-dim text-white text-xs font-semibold', 'Assign Substitute');
          btn.type = 'button';
          btn.addEventListener('click', async function () {
            if (!sel.value) return;
            try {
              await App.api('/api/timetable/substitutions', {
                method: 'POST',
                body: {
                  date: data.date,
                  sessionNumber: slot.sessionNumber,
                  classId: slot.classId,
                  subjectId: slot.subjectId,
                  absentTeacherEmpId: slot.absentTeacherEmpId,
                  substituteTeacherEmpId: sel.value,
                  reason: 'Smart cover for ' + slot.absentTeacherName
                }
              });
              App.showToast('Substitute assigned for ' + slot.className + ' Session ' + slot.sessionNumber + '.');
              await loadSubstitutions();
            } catch (err) {
              App.showToast(err.message, true);
            }
          });
          form.appendChild(sel);
          form.appendChild(btn);
          card.appendChild(form);
        }
        slotsBox.appendChild(card);
      });
    }

    var activeBox = document.getElementById('activeSubsList');
    S.clearNode(activeBox);
    if (!data.substitutions || data.substitutions.length === 0) {
      activeBox.appendChild(S.el('div', 'bg-white dark:bg-slate-900 rounded-xl p-5 text-center text-xs text-on-surface-variant dark:text-slate-400 border border-outline-variant/30 dark:border-slate-800', 'No substitutions assigned yet for ' + data.date + '.'));
    } else {
      data.substitutions.forEach(function (sub) {
        var item = S.el('div', 'bg-white dark:bg-slate-900 rounded-xl p-4 shadow-sm border border-outline-variant/30 dark:border-slate-800 flex items-center justify-between gap-3');
        var info = S.el('div', 'min-w-0');
        info.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', 'Session ' + sub.session_number + ' · ' + sub.class_name + ' (' + sub.subject_name + ')'));
        info.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', sub.substitute_teacher_name + ' covering for ' + sub.absent_teacher_name));
        item.appendChild(info);
        if (canEdit) {
          var rm = S.el('button', 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-error dark:text-rose-300 border border-error/30 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0', 'Remove');
          rm.type = 'button';
          rm.addEventListener('click', async function () {
            try {
              await App.api('/api/timetable/substitutions/' + encodeURIComponent(sub.id), { method: 'DELETE' });
              App.showToast('Substitution removed.');
              await loadSubstitutions();
            } catch (err) {
              App.showToast(err.message, true);
            }
          });
          item.appendChild(rm);
        }
        activeBox.appendChild(item);
      });
    }

    var lvBox = document.getElementById('dateLeavesList');
    S.clearNode(lvBox);
    if (!data.leavesOnDate || data.leavesOnDate.length === 0) {
      lvBox.appendChild(S.el('p', 'text-on-surface-variant dark:text-slate-400', 'All teachers present on ' + data.date + '.'));
    } else {
      data.leavesOnDate.forEach(function (l) {
        var row = S.el('div', 'p-2.5 rounded-lg bg-surface-container-low dark:bg-slate-950 flex items-center justify-between gap-2');
        row.appendChild(S.el('span', 'font-semibold text-on-surface dark:text-white', l.teacher_name + ' (' + l.teacher_emp_id + ') · ' + l.leave_type));
        row.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200', l.status));
        lvBox.appendChild(row);
      });
    }
  }

  async function loadSubstitutions() {
    var dateStr = document.getElementById('subDateInput').value.trim() || S.formatDateDDMMYYYY(new Date());
    try {
      var data = await App.api('/api/timetable/substitutions?date=' + encodeURIComponent(dateStr));
      renderSubstitutions(data);
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function loadMasterGrid() {
    var mode = document.getElementById('ttModeSelect').value;
    var targetSel = document.getElementById('ttTargetSelect');
    var targetId = targetSel.value || '';
    try {
      var data = await App.api('/api/timetable?mode=' + encodeURIComponent(mode) + '&targetId=' + encodeURIComponent(targetId));
      S.clearNode(targetSel);
      var list = mode === 'class' ? (data.classes || []) : (data.teachers || []);
      list.forEach(function (item) {
        var val = mode === 'class' ? item.id : item.emp_id;
        var lbl = mode === 'class' ? item.display_name : (item.name + ' (' + item.emp_id + ' · ' + item.specialty_subject + ')');
        var opt = S.el('option', '', lbl);
        opt.value = val;
        if (val === data.targetId) opt.selected = true;
        targetSel.appendChild(opt);
      });

      var editLink = document.getElementById('editPeriodAllocLink');
      if (editLink) {
        editLink.href = 'academic.html?mode=' + encodeURIComponent(mode) + '&targetId=' + encodeURIComponent(data.targetId || '');
      }

      var tbody = document.getElementById('masterGridBody');
      S.clearNode(tbody);
      var days = data.days || ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      var times = data.sessionTimes || {};

      for (var sNum = 1; sNum <= 7; sNum++) {
        var tr = S.el('tr', '');
        var th = S.el('th', 'py-3 px-4 font-semibold text-on-surface dark:text-white whitespace-nowrap bg-surface-container-low/40 dark:bg-slate-950/30');
        th.scope = 'row';
        th.appendChild(S.el('div', '', 'Session ' + sNum));
        th.appendChild(S.el('div', 'text-[11px] font-normal text-on-surface-variant dark:text-slate-400', times[sNum] || ''));
        tr.appendChild(th);

        days.forEach(function (dayCode) {
          var td = S.el('td', 'py-2.5 px-3 align-top min-w-[130px]');
          var exact = (data.allocations || []).find(function (a) {
            return a.session_number === sNum && a.day_of_week === dayCode;
          });
          var match = exact || (data.allocations || []).find(function (a) {
            return a.session_number === sNum && a.day_of_week === 'MON-SAT';
          });
          if (match) {
            var box = S.el('div', 'p-2 rounded-lg bg-primary-container/35 dark:bg-primary/25 border border-primary/20 dark:border-primary/40');
            box.appendChild(S.el('div', 'font-semibold text-on-primary-container dark:text-primary-fixed', match.subject_name));
            box.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-300', mode === 'class' ? match.teacher_name : match.class_name));
            td.appendChild(box);
          } else {
            td.appendChild(S.el('span', 'text-[11px] text-on-surface-variant/60 dark:text-slate-600', 'Free'));
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function boot() {
    var state = await App.initProtectedPage('timetable', ['admin', 'staff']);
    if (!state) return;

    if (state.user.role === 'staff' && !state.user.permissions?.timetable?.view) {
      App.showToast('Timetable permission is not enabled for your account.', true);
      window.location.href = App.url('/staff-dashboard.html');
      return;
    }

    document.getElementById('subDateInput').value = S.formatDateDDMMYYYY(new Date());
    document.getElementById('tabSubBtn').addEventListener('click', function () { switchTab('sub'); });
    document.getElementById('tabGridBtn').addEventListener('click', function () { switchTab('grid'); });
    document.getElementById('loadSubDateBtn').addEventListener('click', loadSubstitutions);
    document.getElementById('ttModeSelect').addEventListener('change', function () {
      document.getElementById('ttTargetSelect').value = '';
      loadMasterGrid();
    });
    document.getElementById('ttTargetSelect').addEventListener('change', loadMasterGrid);
    document.getElementById('printTtBtn').addEventListener('click', function () { window.print(); });

    await loadSubstitutions();
  }

  boot();
})();
