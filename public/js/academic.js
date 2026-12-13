(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var SESSION_TIMES = {
    1: '09:00 AM – 09:45 AM',
    2: '09:45 AM – 10:30 AM',
    3: '10:30 AM – 11:15 AM',
    4: '11:30 AM – 12:15 PM',
    5: '12:15 PM – 01:00 PM',
    6: '01:45 PM – 02:30 PM',
    7: '02:30 PM – 03:15 PM',
    8: '03:15 PM – 04:00 PM'
  };

  var matrixData = null;
  var selectedClassId = null;
  var selectedSubjectByClass = {};

  function getSessionNum() {
    return Number(document.getElementById('sessionSelect').value || 2);
  }

  function getDayCode() {
    return document.getElementById('daySelect').value || 'MON-SAT';
  }

  function renderMatrix() {
    if (!matrixData) return;

    var sessionNum = matrixData.sessionNumber;
    var timeLabel = SESSION_TIMES[sessionNum] || '';
    var canEdit = Boolean(matrixData.canEdit);
    var q = (document.getElementById('matrixFilterInput').value || '').trim().toLowerCase();

    var readOnlyBadge = document.getElementById('readOnlyBadge');
    if (readOnlyBadge) readOnlyBadge.classList.toggle('hidden', canEdit);

    var allocationsByClass = {};
    var busyTeacherEmpIds = {};
    (matrixData.allocations || []).forEach(function (a) {
      allocationsByClass[a.class_id] = a;
      busyTeacherEmpIds[a.teacher_emp_id] = a;
    });

    var totalClasses = (matrixData.classes || []).length;
    var assignedCount = (matrixData.allocations || []).length;
    var totalTeachers = (matrixData.teachers || []).length;
    var availableTeachersCount = (matrixData.teachers || []).filter(function (t) {
      return !busyTeacherEmpIds[t.emp_id];
    }).length;

    document.getElementById('assignedCounter').textContent = 'Assigned Classes: ' + assignedCount + ' / ' + totalClasses;
    document.getElementById('availableCounter').textContent = 'Available Teachers: ' + availableTeachersCount + ' / ' + totalTeachers;
    document.getElementById('conflictBannerText').textContent = 'Conflict Guard Active: Busy teachers cannot be double-booked in Session ' + sessionNum;

    var hintEl = document.getElementById('selectedClassHint');
    if (!canEdit) {
      hintEl.textContent = 'View-only mode';
    } else if (selectedClassId) {
      var selCls = (matrixData.classes || []).find(function (c) { return c.id === selectedClassId; });
      hintEl.textContent = selCls ? ('Target: ' + selCls.display_name + ' — click an available teacher') : 'Select an unassigned class card';
    } else {
      hintEl.textContent = 'Select an unassigned class card below';
    }

    // Render Teacher Pool
    var poolEl = document.getElementById('teacherPool');
    S.clearNode(poolEl);
    var filteredTeachers = (matrixData.teachers || []).filter(function (t) {
      return !q || t.name.toLowerCase().includes(q) || (t.specialty_subject || '').toLowerCase().includes(q) || t.emp_id.toLowerCase().includes(q);
    });

    if (filteredTeachers.length === 0) {
      poolEl.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400 col-span-full py-2', 'No active teachers match your filter.'));
    } else {
      filteredTeachers.forEach(function (t) {
        var assignedAlloc = busyTeacherEmpIds[t.emp_id];
        var isBusy = Boolean(assignedAlloc);

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.disabled = isBusy || !canEdit;
        btn.className = isBusy
          ? 'flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-surface-container dark:bg-slate-800/70 text-on-surface-variant/70 dark:text-slate-400 border border-outline-variant/30 dark:border-slate-700 text-xs font-medium cursor-not-allowed text-left'
          : 'flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white dark:bg-slate-950 text-on-surface dark:text-white border border-primary/40 hover:bg-primary-container/25 dark:hover:bg-primary/20 hover:border-primary text-xs font-semibold transition-all text-left shadow-xs';

        var label = S.el('span', 'truncate', t.name + (t.specialty_subject ? ' · ' + t.specialty_subject : ''));
        btn.appendChild(label);

        if (isBusy) {
          btn.appendChild(S.el('span', 'px-1.5 py-0.5 rounded bg-surface-variant dark:bg-slate-700 text-[10px] font-semibold shrink-0', assignedAlloc.class_name));
        } else {
          btn.appendChild(S.el('span', 'w-2 h-2 rounded-full bg-emerald-500 shrink-0'));
        }

        if (!isBusy && canEdit) {
          btn.addEventListener('click', function () {
            assignTeacherToSelected(t);
          });
        }
        poolEl.appendChild(btn);
      });
    }

    // Render Class Grid
    var gridEl = document.getElementById('classGrid');
    S.clearNode(gridEl);

    var filteredClasses = (matrixData.classes || []).filter(function (c) {
      var alloc = allocationsByClass[c.id];
      if (!q) return true;
      return c.display_name.toLowerCase().includes(q)
        || (alloc && (alloc.teacher_name.toLowerCase().includes(q) || alloc.subject_name.toLowerCase().includes(q)));
    });

    filteredClasses.forEach(function (cls) {
      var alloc = allocationsByClass[cls.id];
      var isSelected = !alloc && selectedClassId === cls.id;

      var card = S.el('article', 'bg-white dark:bg-slate-900 rounded-xl p-4 shadow-sm flex flex-col justify-between gap-3 transition-all ' + (
        isSelected
          ? 'border-2 border-primary shadow-md'
          : 'border border-outline-variant/40 dark:border-slate-800 hover:border-primary/50'
      ));

      var header = S.el('div', 'flex items-center justify-between border-b border-outline-variant/25 dark:border-slate-800 pb-2.5');
      header.appendChild(S.el('h3', 'text-sm font-bold font-headline ' + (isSelected ? 'text-primary dark:text-primary-fixed' : 'text-on-surface dark:text-white'), cls.display_name + ' · Session ' + sessionNum));

      if (alloc) {
        header.appendChild(S.el('span', 'px-2 py-0.5 rounded-full bg-primary-container/50 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed text-[11px] font-semibold', 'Assigned'));
      } else if (isSelected) {
        header.appendChild(S.el('span', 'px-2 py-0.5 rounded-full bg-primary text-white text-[11px] font-semibold', 'Selected'));
      } else {
        header.appendChild(S.el('span', 'px-2 py-0.5 rounded-full bg-surface-container dark:bg-slate-800 text-on-surface-variant dark:text-slate-400 text-[11px] font-medium', 'Unassigned'));
      }
      card.appendChild(header);

      if (alloc) {
        var body = S.el('div', 'py-1 space-y-1');
        body.appendChild(S.el('div', 'text-sm font-semibold text-on-surface dark:text-white', alloc.subject_name + ' by ' + alloc.teacher_name));
        body.appendChild(S.el('div', 'text-xs text-on-surface-variant dark:text-slate-400', (cls.room || 'Classroom') + ' · ' + timeLabel));
        card.appendChild(body);

        var footer = S.el('div', 'flex items-center justify-between pt-1');
        footer.appendChild(S.el('span', 'text-[11px] font-mono text-on-surface-variant dark:text-slate-400', alloc.teacher_emp_id));
        if (canEdit) {
          var unassignBtn = S.el('button', 'text-xs font-semibold text-error dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 px-2.5 py-1 rounded-lg transition-colors', 'Unassign');
          unassignBtn.type = 'button';
          unassignBtn.addEventListener('click', function () {
            unassignSlot(alloc.id);
          });
          footer.appendChild(unassignBtn);
        }
        card.appendChild(footer);
      } else if (isSelected && canEdit) {
        var selBody = S.el('div', 'space-y-2.5');
        var selectLabel = S.el('label', 'visually-hidden', 'Select Subject for ' + cls.display_name);
        selectLabel.htmlFor = 'sub_' + cls.id;
        var select = document.createElement('select');
        select.id = 'sub_' + cls.id;
        select.className = 'w-full text-xs font-semibold text-on-surface dark:text-white bg-surface-container-low dark:bg-slate-950 border border-outline-variant/50 dark:border-slate-700 rounded-lg px-2.5 py-2';

        var subjects = matrixData.subjects || [];
        var defaultSubId = selectedSubjectByClass[cls.id] || (subjects[0] ? subjects[0].id : '');
        subjects.forEach(function (sub) {
          var opt = S.el('option', '', 'Subject: ' + sub.name);
          opt.value = sub.id;
          if (sub.id === defaultSubId) opt.selected = true;
          select.appendChild(opt);
        });
        selectedSubjectByClass[cls.id] = select.value;
        select.addEventListener('change', function () {
          selectedSubjectByClass[cls.id] = select.value;
        });

        selBody.appendChild(selectLabel);
        selBody.appendChild(select);
        selBody.appendChild(S.el('p', 'text-xs font-medium text-primary dark:text-primary-fixed', 'Click an available teacher above to allocate'));
        card.appendChild(selBody);
      } else {
        var emptyBody = S.el('div', 'py-4 text-center space-y-1');
        emptyBody.appendChild(S.el('p', 'text-xs font-medium text-on-surface-variant dark:text-slate-400', canEdit ? 'Click to select & assign' : 'No class scheduled'));
        emptyBody.appendChild(S.el('p', 'text-[11px] text-on-surface-variant/70 dark:text-slate-500', cls.room || ''));
        card.appendChild(emptyBody);

        if (canEdit) {
          var selectBtn = S.el('button', 'w-full py-1.5 rounded-lg text-xs font-semibold text-primary dark:text-primary-fixed bg-surface-container-low dark:bg-slate-800 hover:bg-primary-container/30 transition-colors', 'Select Slot');
          selectBtn.type = 'button';
          selectBtn.addEventListener('click', function () {
            selectedClassId = cls.id;
            renderMatrix();
          });
          card.appendChild(selectBtn);
        }
      }

      gridEl.appendChild(card);
    });
  }

  async function assignTeacherToSelected(teacher) {
    if (!selectedClassId) {
      App.showToast('Select an unassigned class card first.', true);
      return;
    }
    var subjectId = selectedSubjectByClass[selectedClassId];
    if (!subjectId && matrixData.subjects && matrixData.subjects[0]) {
      subjectId = matrixData.subjects[0].id;
    }

    try {
      await App.api('/api/academic/allocate', {
        method: 'POST',
        body: {
          sessionNumber: getSessionNum(),
          dayOfWeek: getDayCode(),
          classId: selectedClassId,
          subjectId: subjectId,
          teacherEmpId: teacher.emp_id
        }
      });
      App.showToast('Allocated ' + teacher.name + ' cleanly (Conflict Guard verified).');
      selectedClassId = null;
      await loadMatrix();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function unassignSlot(allocId) {
    try {
      await App.api('/api/academic/allocate/' + encodeURIComponent(allocId), {
        method: 'DELETE'
      });
      App.showToast('Session slot unassigned.');
      await loadMatrix();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function loadMatrix() {
    var sessionNum = getSessionNum();
    var day = getDayCode();
    var cacheKey = 'academic_' + App.state.academicYear + '_' + day + '_' + sessionNum;

    try {
      matrixData = await App.api('/api/academic/session-matrix?session=' + sessionNum + '&day=' + encodeURIComponent(day));
      await ODB.setCache(cacheKey, matrixData);
    } catch (err) {
      if (!navigator.onLine) {
        var cached = await ODB.getCache(cacheKey);
        if (cached) {
          matrixData = cached;
          matrixData.canEdit = false;
          App.showToast('Offline mode: displaying cached session matrix.');
        } else {
          App.showToast('Offline and no cached matrix for this session.', true);
          return;
        }
      } else {
        App.showToast(err.message, true);
        return;
      }
    }

    if (selectedClassId) {
      var alreadyAssigned = (matrixData.allocations || []).some(function (a) { return a.class_id === selectedClassId; });
      if (alreadyAssigned) selectedClassId = null;
    }
    renderMatrix();
  }

  async function init() {
    var session = await App.initProtectedPage('academic', ['admin', 'staff']);
    if (!session) return;

    if (session.user.role === 'staff' && !session.user.permissions?.academic?.view) {
      App.showToast('You do not have permission to view the Academic Matrix.', true);
      window.location.href = App.url('/dashboard.html');
      return;
    }

    document.getElementById('sessionSelect').addEventListener('change', function () {
      selectedClassId = null;
      loadMatrix();
    });
    document.getElementById('daySelect').addEventListener('change', function () {
      selectedClassId = null;
      loadMatrix();
    });
    document.getElementById('matrixFilterInput').addEventListener('input', renderMatrix);

    await loadMatrix();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
