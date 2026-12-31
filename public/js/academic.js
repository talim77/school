(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var SESSION_COUNT = 7;
  var MAX_WEEKLY_SLOTS = SESSION_COUNT * 6; // 42
  var WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  var MW_DAYS = ['MON', 'TUE', 'WED'];
  var TS_DAYS = ['THU', 'FRI', 'SAT'];

  var DEFAULT_SESSION_TIMES = {
    1: '09:00 – 09:45',
    2: '09:45 – 10:30',
    3: '10:30 – 11:15',
    4: '11:30 – 12:15',
    5: '12:15 – 01:00',
    6: '01:45 – 02:30',
    7: '02:30 – 03:15'
  };

  var DAY_SHORT = {
    MON: 'Mon',
    TUE: 'Tue',
    WED: 'Wed',
    THU: 'Thu',
    FRI: 'Fri',
    SAT: 'Sat'
  };

  var overviewData = null;
  var currentMode = 'class'; // 'class' | 'teacher' | 'subject'
  var highlightTeacherEmpId = '';

  var modalState = {
    lockMode: 'class', // 'class' | 'teacher' | 'subject'
    classId: '',
    teacherEmpId: '',
    subjectId: '',
    sessionNumber: 1,
    singleDay: 'MON',
    pattern: 'ALL' // 'ALL' | 'MW' | 'TS' | 'SINGLE'
  };

  function getSessionTimes() {
    return (overviewData && overviewData.sessionTimes) || DEFAULT_SESSION_TIMES;
  }

  function getAllocations() {
    return (overviewData && overviewData.allocations) || [];
  }

  function getClasses() {
    return (overviewData && overviewData.classes) || [];
  }

  function getTeachers() {
    return (overviewData && overviewData.teachers) || [];
  }

  function getSubjects() {
    return (overviewData && overviewData.subjects) || [];
  }

  function canEdit() {
    return Boolean(overviewData && overviewData.canEdit);
  }

  function getFilterQuery() {
    var d = document.getElementById('matrixFilterInput');
    var m = document.getElementById('mobileFilterInput');
    return ((d && d.value) || (m && m.value) || '').trim().toLowerCase();
  }

  function findClassAllocForDay(classId, sessionNum, day) {
    var list = getAllocations();
    var exact = list.find(function (a) {
      return a.class_id === classId && a.session_number === sessionNum && a.day_of_week === day;
    });
    if (exact) return exact;
    return list.find(function (a) {
      return a.class_id === classId && a.session_number === sessionNum && a.day_of_week === 'MON-SAT';
    }) || null;
  }

  function findTeacherAllocForDay(teacherEmpId, sessionNum, day) {
    var list = getAllocations();
    var exact = list.find(function (a) {
      return a.teacher_emp_id === teacherEmpId && a.session_number === sessionNum && a.day_of_week === day;
    });
    if (exact) return exact;
    return list.find(function (a) {
      return a.teacher_emp_id === teacherEmpId && a.session_number === sessionNum && a.day_of_week === 'MON-SAT';
    }) || null;
  }

  function getPatternWeekdays(pattern, singleDay) {
    if (pattern === 'ALL') return WEEKDAYS.slice();
    if (pattern === 'MW') return MW_DAYS.slice();
    if (pattern === 'TS') return TS_DAYS.slice();
    return [singleDay];
  }

  function getTeacherConflict(teacherEmpId, sessionNum, weekdays, ignoreClassId) {
    for (var i = 0; i < weekdays.length; i++) {
      var d = weekdays[i];
      var match = findTeacherAllocForDay(teacherEmpId, sessionNum, d);
      if (match && match.class_id !== ignoreClassId) {
        return { day: d, alloc: match };
      }
    }
    return null;
  }

  function getClassConflict(classId, sessionNum, weekdays, ignoreTeacherEmpId) {
    for (var i = 0; i < weekdays.length; i++) {
      var d = weekdays[i];
      var match = findClassAllocForDay(classId, sessionNum, d);
      if (match && match.teacher_emp_id !== ignoreTeacherEmpId) {
        return { day: d, alloc: match };
      }
    }
    return null;
  }

  function getClassAnyAllocInPattern(classId, sessionNum, weekdays) {
    for (var i = 0; i < weekdays.length; i++) {
      var m = findClassAllocForDay(classId, sessionNum, weekdays[i]);
      if (m) return m;
    }
    return null;
  }

  function sameSlot(a, b) {
    return a && b && a.subject_id === b.subject_id && a.teacher_emp_id === b.teacher_emp_id;
  }

  function sameTeacherSlot(a, b) {
    return a && b && a.class_id === b.class_id && a.subject_id === b.subject_id;
  }

  // Group a class+session into clean display blocks:
  // - empty: { state: 'free', blocks: [] }
  // - 1 block (ALL Mon-Sat): { state: 'all', blocks: [{ label:'ALL', pattern:'ALL', day:'MON', alloc }] }
  // - split (MW / TS / individual days): { state: 'split', blocks: [...] }
  function groupClassSession(classId, sessionNum) {
    var byDay = {};
    var filledDays = [];
    WEEKDAYS.forEach(function (d) {
      var a = findClassAllocForDay(classId, sessionNum, d);
      byDay[d] = a;
      if (a) filledDays.push(d);
    });

    if (filledDays.length === 0) return { state: 'free', blocks: [] };

    if (filledDays.length === 6) {
      var first = byDay.MON;
      if (WEEKDAYS.every(function (d) { return sameSlot(byDay[d], first); })) {
        return {
          state: 'all',
          blocks: [{ label: 'ALL', pattern: 'ALL', day: 'MON', alloc: first }]
        };
      }
    }

    var blocks = [];
    var mwAllSame = byDay.MON && MW_DAYS.every(function (d) { return sameSlot(byDay[d], byDay.MON); });
    if (mwAllSame) {
      blocks.push({ label: 'M–W', pattern: 'MW', day: 'MON', alloc: byDay.MON });
    } else {
      MW_DAYS.forEach(function (d) {
        if (byDay[d]) blocks.push({ label: DAY_SHORT[d], pattern: 'SINGLE', day: d, alloc: byDay[d] });
      });
    }

    var tsAllSame = byDay.THU && TS_DAYS.every(function (d) { return sameSlot(byDay[d], byDay.THU); });
    if (tsAllSame) {
      blocks.push({ label: 'T–S', pattern: 'TS', day: 'THU', alloc: byDay.THU });
    } else {
      TS_DAYS.forEach(function (d) {
        if (byDay[d]) blocks.push({ label: DAY_SHORT[d], pattern: 'SINGLE', day: d, alloc: byDay[d] });
      });
    }

    return { state: 'split', blocks: blocks };
  }

  // Group a teacher+session into clean display blocks across classes
  function groupTeacherSession(teacherEmpId, sessionNum) {
    var byDay = {};
    var filledDays = [];
    WEEKDAYS.forEach(function (d) {
      var a = findTeacherAllocForDay(teacherEmpId, sessionNum, d);
      byDay[d] = a;
      if (a) filledDays.push(d);
    });

    if (filledDays.length === 0) return { state: 'free', blocks: [] };

    if (filledDays.length === 6) {
      var first = byDay.MON;
      if (WEEKDAYS.every(function (d) { return sameTeacherSlot(byDay[d], first); })) {
        return {
          state: 'all',
          blocks: [{ label: 'ALL', pattern: 'ALL', day: 'MON', alloc: first }]
        };
      }
    }

    var blocks = [];
    var mwAllSame = byDay.MON && MW_DAYS.every(function (d) { return sameTeacherSlot(byDay[d], byDay.MON); });
    if (mwAllSame) {
      blocks.push({ label: 'M–W', pattern: 'MW', day: 'MON', alloc: byDay.MON });
    } else {
      MW_DAYS.forEach(function (d) {
        if (byDay[d]) blocks.push({ label: DAY_SHORT[d], pattern: 'SINGLE', day: d, alloc: byDay[d] });
      });
    }

    var tsAllSame = byDay.THU && TS_DAYS.every(function (d) { return sameTeacherSlot(byDay[d], byDay.THU); });
    if (tsAllSame) {
      blocks.push({ label: 'T–S', pattern: 'TS', day: 'THU', alloc: byDay.THU });
    } else {
      TS_DAYS.forEach(function (d) {
        if (byDay[d]) blocks.push({ label: DAY_SHORT[d], pattern: 'SINGLE', day: d, alloc: byDay[d] });
      });
    }

    return { state: 'split', blocks: blocks };
  }

  // Group a subject+session into per-class blocks
  function groupSubjectSession(subjectId, sessionNum) {
    var items = [];
    getClasses().forEach(function (cls) {
      var grp = groupClassSession(cls.id, sessionNum);
      grp.blocks.forEach(function (blk) {
        if (blk.alloc.subject_id === subjectId) {
          items.push({
            classId: cls.id,
            className: cls.display_name,
            label: blk.label,
            pattern: blk.pattern,
            day: blk.day,
            alloc: blk.alloc
          });
        }
      });
    });
    return items;
  }

  // Detect teachers who appear twice on overlapping days within the same session
  function computeConflictMap() {
    var conflictTeachersBySession = {};
    var totalConflicts = 0;

    for (var s = 1; s <= SESSION_COUNT; s++) {
      var seen = {};
      var badSet = {};
      for (var dIdx = 0; dIdx < WEEKDAYS.length; dIdx++) {
        var d = WEEKDAYS[dIdx];
        var clsList = getClasses();
        for (var cIdx = 0; cIdx < clsList.length; cIdx++) {
          var a = findClassAllocForDay(clsList[cIdx].id, s, d);
          if (!a) continue;
          var key = d + '|' + a.teacher_emp_id;
          if (seen[key]) {
            badSet[a.teacher_emp_id] = true;
            totalConflicts++;
          } else {
            seen[key] = true;
          }
        }
      }
      conflictTeachersBySession[s] = badSet;
    }

    return { bySession: conflictTeachersBySession, total: totalConflicts };
  }

  function blockStyles(pattern, isConflict, isHighlight, isDim) {
    if (isConflict) {
      return {
        box: 'border-error dark:border-rose-500 bg-rose-50 dark:bg-rose-950/40 text-error dark:text-rose-200',
        badge: 'bg-rose-200/80 dark:bg-rose-900/70 text-error dark:text-rose-100'
      };
    }
    if (isHighlight) {
      return {
        box: 'border-primary bg-primary text-white shadow-sm',
        badge: 'bg-white/25 text-white'
      };
    }
    var dimCls = isDim ? ' opacity-25' : '';
    if (pattern === 'MW') {
      return {
        box: 'border-sky-300 dark:border-sky-700/80 bg-sky-50 dark:bg-sky-950/35 text-on-surface dark:text-slate-100 hover:border-sky-500' + dimCls,
        badge: 'bg-sky-200/70 dark:bg-sky-900/60 text-sky-900 dark:text-sky-200'
      };
    }
    if (pattern === 'TS') {
      return {
        box: 'border-teal-300 dark:border-teal-700/80 bg-teal-50 dark:bg-teal-950/35 text-on-surface dark:text-slate-100 hover:border-teal-500' + dimCls,
        badge: 'bg-teal-200/70 dark:bg-teal-900/60 text-teal-900 dark:text-teal-200'
      };
    }
    if (pattern === 'SINGLE') {
      return {
        box: 'border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/30 text-on-surface dark:text-slate-100 hover:border-amber-500' + dimCls,
        badge: 'bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200'
      };
    }
    return {
      box: 'border-primary/25 dark:border-primary/40 bg-primary-container/25 dark:bg-primary/20 text-on-surface dark:text-white hover:border-primary' + dimCls,
      badge: 'bg-primary/15 dark:bg-primary/40 text-primary dark:text-primary-fixed'
    };
  }

  function populateHighlightDropdown() {
    var sel = document.getElementById('highlightTeacherSelect');
    var prev = highlightTeacherEmpId;
    S.clearNode(sel);
    var none = S.el('option', '', 'None (Show All)');
    none.value = '';
    sel.appendChild(none);
    getTeachers().forEach(function (t) {
      var opt = S.el('option', '', t.name + ' (' + (t.weeklyLoad || 0) + '/' + MAX_WEEKLY_SLOTS + ')');
      opt.value = t.emp_id;
      if (t.emp_id === prev) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function renderBoardHead() {
    var thead = document.getElementById('boardHead');
    S.clearNode(thead);
    var tr = S.el('tr', 'text-on-surface-variant dark:text-slate-400 uppercase tracking-wider text-[11px]');
    var firstLabel = currentMode === 'class' ? 'Class' : (currentMode === 'teacher' ? 'Teacher' : 'Subject');
    var firstTh = S.el('th', 'py-2.5 px-3 font-bold border-r border-outline-variant/30 dark:border-slate-800 sticky left-0 lg:top-16 bg-surface-container-low dark:bg-slate-950 z-[15] min-w-[140px] max-w-[180px] rounded-tl-xl shadow-[inset_0_-1px_0_0_rgba(148,163,184,0.35)] dark:shadow-[inset_0_-1px_0_0_rgba(30,41,59,1)]', firstLabel);
    tr.appendChild(firstTh);

    var times = getSessionTimes();
    var details = (overviewData && overviewData.sessionDetails) || {};
    for (var s = 1; s <= SESSION_COUNT; s++) {
      var cornerCls = s === SESSION_COUNT ? ' rounded-tr-xl' : '';
      var th = S.el('th', 'py-2 px-2 text-center border-r last:border-r-0 border-outline-variant/25 dark:border-slate-800 min-w-[116px] lg:min-w-0 lg:sticky lg:top-16 bg-surface-container-low dark:bg-slate-950 z-10 shadow-[inset_0_-1px_0_0_rgba(148,163,184,0.35)] dark:shadow-[inset_0_-1px_0_0_rgba(30,41,59,1)]' + cornerCls);
      var lbl = (details[s] && details[s].label) || ('Session ' + s);
      var dur = details[s] && details[s].duration_minutes ? (' · ' + details[s].duration_minutes + 'm') : '';
      th.appendChild(S.el('div', 'font-bold text-on-surface dark:text-white', lbl));
      th.appendChild(S.el('div', 'text-[10px] font-normal text-on-surface-variant dark:text-slate-400 normal-case', (times[s] || '') + dur));
      tr.appendChild(th);
    }
    thead.appendChild(tr);
  }

  function renderClassRows(tbody, conflictMap, q) {
    var editable = canEdit();
    var classes = getClasses().filter(function (c) {
      if (!q) return true;
      if (c.display_name.toLowerCase().includes(q) || (c.room || '').toLowerCase().includes(q)) return true;
      for (var s = 1; s <= SESSION_COUNT; s++) {
        var grp = groupClassSession(c.id, s);
        if (grp.blocks.some(function (b) {
          return b.alloc.subject_name.toLowerCase().includes(q) || b.alloc.teacher_name.toLowerCase().includes(q);
        })) return true;
      }
      return false;
    });

    var filledTotal = 0;
    var splitTotal = 0;
    var possibleTotal = classes.length * SESSION_COUNT;

    if (classes.length === 0) {
      var emptyTr = S.el('tr', '');
      var emptyTd = S.el('td', 'py-10 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No classes match your filter.');
      emptyTd.colSpan = SESSION_COUNT + 1;
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
    }

    function getClassSubjectStatus(clsId) {
      var mappedIds = (overviewData && overviewData.classSubjects && Array.isArray(overviewData.classSubjects[clsId]))
        ? overviewData.classSubjects[clsId]
        : [];
      var allSubs = (overviewData && Array.isArray(overviewData.subjects)) ? overviewData.subjects : [];
      var subMap = new Map(allSubs.map(function (s) { return [s.id, s]; }));
      var allocs = (overviewData && Array.isArray(overviewData.allocations)) ? overviewData.allocations : [];

      var assignedSubIds = new Set();
      var fullDaySessions = 0;
      var WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      var dayCoverageBySession = new Map();

      allocs.forEach(function (a) {
        if (a.class_id !== clsId) return;
        assignedSubIds.add(a.subject_id);
        if (!dayCoverageBySession.has(a.session_number)) dayCoverageBySession.set(a.session_number, new Set());
        var ds = dayCoverageBySession.get(a.session_number);
        if (a.day_of_week === 'MON-SAT') {
          WEEKDAYS.forEach(function (d) { ds.add(d); });
        } else {
          ds.add(a.day_of_week);
        }
      });

      for (var sn = 1; sn <= SESSION_COUNT; sn++) {
        var covered = dayCoverageBySession.get(sn);
        if (covered && covered.size >= 6) fullDaySessions++;
      }

      var pendingSubjects = mappedIds
        .filter(function (sid) { return !assignedSubIds.has(sid) && subMap.has(sid); })
        .map(function (sid) { return subMap.get(sid); });

      return {
        pendingSubjects: pendingSubjects,
        allSessionsFilled: SESSION_COUNT > 0 && fullDaySessions >= SESSION_COUNT,
        freeSessions: Math.max(0, SESSION_COUNT - fullDaySessions)
      };
    }

    function openPendingSubjectsModal(cls, info) {
      var dlg = document.getElementById('pendingSubjectsDialog');
      if (!dlg) return;
      document.getElementById('pendingSubTitle').textContent = cls.display_name + ' — Pending Subjects';
      document.getElementById('pendingSubSubtitle').textContent = info.allSessionsFilled
        ? ('All ' + SESSION_COUNT + ' sessions (6 days) are filled, but ' + info.pendingSubjects.length + ' subject(s) are still unassigned.')
        : (info.pendingSubjects.length + ' mapped subject(s) not assigned yet · ' + info.freeSessions + ' session(s) still open.');

      var alertEl = document.getElementById('pendingSubAlert');
      alertEl.classList.remove('hidden');
      if (info.allSessionsFilled) {
        alertEl.className = 'rounded-lg px-3 py-2 text-xs font-semibold bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800';
        alertEl.textContent = 'All sessions (MON–SAT) are assigned! Remove/adjust a session or add a period to assign these pending subjects.';
      } else {
        alertEl.className = 'rounded-lg px-3 py-2 text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700';
        alertEl.textContent = 'These subjects are mapped to ' + cls.display_name + ' and still need a session slot.';
      }

      var listEl = document.getElementById('pendingSubList');
      S.clearNode(listEl);
      info.pendingSubjects.forEach(function (sub) {
        listEl.appendChild(S.el('span', 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border ' + (
          info.allSessionsFilled
            ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-300 dark:border-rose-800'
            : 'bg-surface-container-low dark:bg-slate-800 text-on-surface dark:text-slate-200 border-outline-variant/50 dark:border-slate-700'
        ), sub.name + ' (' + sub.code + ')'));
      });

      var closeFn = function () { dlg.close(); };
      document.getElementById('closePendingSubBtn').onclick = closeFn;
      document.getElementById('okPendingSubBtn').onclick = closeFn;
      dlg.showModal();
    }

    classes.forEach(function (cls) {
      var classMappedList = (overviewData && overviewData.classSubjects && Array.isArray(overviewData.classSubjects[cls.id]))
        ? overviewData.classSubjects[cls.id]
        : [];
      var hasNoSubjects = classMappedList.length === 0;
      var tr = S.el('tr', hasNoSubjects ? 'matrix-row-locked' : 'hover:bg-surface-container-low/30 dark:hover:bg-slate-800/20');
      var rowTd = S.el('th', 'py-2 px-3 border-r border-outline-variant/30 dark:border-slate-800 sticky left-0 bg-white dark:bg-slate-900 z-[5] align-middle text-left');
      rowTd.scope = 'row';
      var titleRow = S.el('div', 'flex items-center justify-between gap-2');
      titleRow.appendChild(S.el('div', 'text-xs font-bold whitespace-nowrap ' + (hasNoSubjects ? 'text-slate-400' : 'text-on-surface dark:text-white'), cls.display_name));

      var subStatus = getClassSubjectStatus(cls.id);
      if (hasNoSubjects) {
        var noSubBadge = S.el('span', 'text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 matrix-nosub-badge', 'No Subjects');
        noSubBadge.title = 'Assign subjects to ' + cls.display_name + ' first in Classes, Subjects & Sessions.';
        titleRow.appendChild(noSubBadge);
      } else if (subStatus.pendingSubjects.length > 0) {
        var isAlert = subStatus.allSessionsFilled;
        var iconBtn = S.el(
          'button',
          'w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] font-extrabold shrink-0 transition-transform hover:scale-110 ' + (isAlert ? 'matrix-icon-alert' : 'matrix-icon-info'),
          isAlert ? '!' : 'i'
        );
        iconBtn.type = 'button';
        iconBtn.title = isAlert
          ? ('All sessions filled! ' + subStatus.pendingSubjects.length + ' pending subject(s) — click to view')
          : (subStatus.pendingSubjects.length + ' subject(s) pending — click to view');
        iconBtn.setAttribute('aria-label', iconBtn.title);
        iconBtn.addEventListener('click', (function (cObj, info) {
          return function (ev) {
            ev.stopPropagation();
            openPendingSubjectsModal(cObj, info);
          };
        })(cls, subStatus));
        titleRow.appendChild(iconBtn);
      }

      rowTd.appendChild(titleRow);
      rowTd.appendChild(S.el('div', 'text-[10.5px] font-normal text-on-surface-variant dark:text-slate-400 truncate max-w-[155px]', cls.room || ''));
      tr.appendChild(rowTd);

      for (var s = 1; s <= SESSION_COUNT; s++) {
        var td = S.el('td', 'p-1.5 border-r last:border-r-0 border-outline-variant/20 dark:border-slate-800/80 align-middle');
        var grp = groupClassSession(cls.id, s);

        if (grp.state === 'free') {
          var cellDisabled = !editable || hasNoSubjects;
          var freeBtn = S.el('button', 'w-full py-2.5 px-1.5 rounded-lg border border-dashed border-outline-variant/50 dark:border-slate-700 text-on-surface-variant/60 dark:text-slate-500 text-[11px] font-medium transition-colors ' + (!cellDisabled ? 'hover:border-primary/60 hover:bg-primary-container/15 hover:text-primary dark:hover:text-primary-fixed' : 'cursor-not-allowed'), hasNoSubjects ? 'Locked' : 'Free');
          freeBtn.type = 'button';
          freeBtn.disabled = cellDisabled;
          if (hasNoSubjects) {
            freeBtn.title = 'Assign subjects to ' + cls.display_name + ' first in Classes, Subjects & Sessions.';
          } else if (editable) {
            freeBtn.addEventListener('click', (function (cid, sn) {
              return function () {
                openSlotEditor({ lockMode: 'class', classId: cid, sessionNumber: sn, pattern: 'ALL', singleDay: 'MON' });
              };
            })(cls.id, s));
          }
          td.appendChild(freeBtn);
        } else {
          filledTotal++;
          if (grp.state === 'split') splitTotal++;

          if (grp.state === 'all') {
            var blk = grp.blocks[0];
            var isConf = Boolean(conflictMap.bySession[s] && conflictMap.bySession[s][blk.alloc.teacher_emp_id]);
            var isHL = Boolean(highlightTeacherEmpId && highlightTeacherEmpId === blk.alloc.teacher_emp_id);
            var isDim = Boolean(highlightTeacherEmpId && highlightTeacherEmpId !== blk.alloc.teacher_emp_id);
            var st = blockStyles('ALL', isConf, isHL, isDim);

            var cellBtn = S.el('button', 'w-full text-left px-2 py-1.5 rounded-lg border transition-all ' + st.box);
            cellBtn.type = 'button';
            cellBtn.disabled = !editable;
            cellBtn.appendChild(S.el('div', 'text-[11.5px] font-bold truncate', blk.alloc.subject_name + (isConf ? ' ⚠' : '')));
            cellBtn.appendChild(S.el('div', 'text-[10.5px] truncate ' + (isHL ? 'text-white/90' : 'text-on-surface-variant dark:text-slate-300'), blk.alloc.teacher_name));
            if (editable) {
              cellBtn.addEventListener('click', (function (cid, sn, b) {
                return function () {
                  openSlotEditor({
                    lockMode: 'class',
                    classId: cid,
                    sessionNumber: sn,
                    pattern: 'ALL',
                    singleDay: 'MON',
                    subjectId: b.alloc.subject_id,
                    teacherEmpId: b.alloc.teacher_emp_id
                  });
                };
              })(cls.id, s, blk));
            }
            td.appendChild(cellBtn);
          } else {
            // Stacked split blocks ONLY when M-W / T-S / single days differ!
            var stack = S.el('div', 'space-y-1');
            grp.blocks.forEach(function (blk) {
              var isConf = Boolean(conflictMap.bySession[s] && conflictMap.bySession[s][blk.alloc.teacher_emp_id]);
              var isHL = Boolean(highlightTeacherEmpId && highlightTeacherEmpId === blk.alloc.teacher_emp_id);
              var isDim = Boolean(highlightTeacherEmpId && highlightTeacherEmpId !== blk.alloc.teacher_emp_id);
              var st = blockStyles(blk.pattern, isConf, isHL, isDim);

              var subBtn = S.el('button', 'w-full text-left px-1.5 py-1 rounded border transition-all flex items-center justify-between gap-1 ' + st.box);
              subBtn.type = 'button';
              subBtn.disabled = !editable;
              var leftTxt = S.el('div', 'min-w-0 leading-tight');
              leftTxt.appendChild(S.el('div', 'text-[10.5px] font-bold truncate', blk.alloc.subject_name + (isConf ? ' ⚠' : '')));
              leftTxt.appendChild(S.el('div', 'text-[9.5px] truncate ' + (isHL ? 'text-white/90' : 'text-on-surface-variant dark:text-slate-300'), blk.alloc.teacher_name));
              subBtn.appendChild(leftTxt);
              subBtn.appendChild(S.el('span', 'px-1 py-0.5 rounded text-[9px] font-bold shrink-0 ' + st.badge, blk.label));
              if (editable) {
                subBtn.addEventListener('click', (function (cid, sn, b) {
                  return function () {
                    openSlotEditor({
                      lockMode: 'class',
                      classId: cid,
                      sessionNumber: sn,
                      pattern: b.pattern,
                      singleDay: b.day,
                      subjectId: b.alloc.subject_id,
                      teacherEmpId: b.alloc.teacher_emp_id
                    });
                  };
                })(cls.id, s, blk));
              }
              stack.appendChild(subBtn);
            });
            td.appendChild(stack);
          }
        }
        tr.appendChild(td);
      }

      tbody.appendChild(tr);
    });

    document.getElementById('primaryStatBadge').textContent = 'Filled: ' + filledTotal + ' / ' + possibleTotal;
    document.getElementById('secondaryStatBadge').textContent = 'Split Cells: ' + splitTotal;
  }

  function renderTeacherRows(tbody, conflictMap, q) {
    var editable = canEdit();
    var teachers = getTeachers().filter(function (t) {
      if (!q) return true;
      if (t.name.toLowerCase().includes(q) || (t.specialty_subject || '').toLowerCase().includes(q) || t.emp_id.toLowerCase().includes(q)) return true;
      for (var s = 1; s <= SESSION_COUNT; s++) {
        var grp = groupTeacherSession(t.emp_id, s);
        if (grp.blocks.some(function (b) {
          return b.alloc.class_name.toLowerCase().includes(q) || b.alloc.subject_name.toLowerCase().includes(q);
        })) return true;
      }
      return false;
    });

    var totalFreeSlots = 0;
    var splitTotal = 0;

    if (teachers.length === 0) {
      var emptyTr = S.el('tr', '');
      var emptyTd = S.el('td', 'py-10 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No teachers match your filter.');
      emptyTd.colSpan = SESSION_COUNT + 1;
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
    }

    teachers.forEach(function (t) {
      var isRowHL = Boolean(highlightTeacherEmpId && highlightTeacherEmpId === t.emp_id);
      var isRowDim = Boolean(highlightTeacherEmpId && highlightTeacherEmpId !== t.emp_id);
      var tr = S.el('tr', (isRowHL ? 'bg-primary/5 dark:bg-primary/10 ' : 'hover:bg-surface-container-low/30 dark:hover:bg-slate-800/20 ') + (isRowDim ? 'opacity-35' : ''));

      var rowTd = S.el('th', 'py-2 px-3 border-r border-outline-variant/30 dark:border-slate-800 sticky left-0 bg-white dark:bg-slate-900 z-[5] align-middle text-left');
      rowTd.scope = 'row';
      rowTd.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white whitespace-nowrap', t.name));
      rowTd.appendChild(S.el('div', 'text-[10px] font-normal text-on-surface-variant dark:text-slate-400 truncate max-w-[165px]', (t.specialty_subject || 'General') + ' · ' + (t.weeklyLoad || 0) + '/' + MAX_WEEKLY_SLOTS));
      tr.appendChild(rowTd);

      for (var s = 1; s <= SESSION_COUNT; s++) {
        var td = S.el('td', 'p-1.5 border-r last:border-r-0 border-outline-variant/20 dark:border-slate-800/80 align-middle');
        var grp = groupTeacherSession(t.emp_id, s);

        if (grp.state === 'free') {
          totalFreeSlots++;
          var freeBtn = S.el('button', 'w-full py-2.5 px-1.5 rounded-lg border border-dashed border-emerald-300/70 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/15 text-emerald-700 dark:text-emerald-400 text-[11px] font-medium transition-colors ' + (editable ? 'hover:border-primary/60 hover:bg-primary-container/15 hover:text-primary dark:hover:text-primary-fixed' : 'cursor-default'), 'Free');
          freeBtn.type = 'button';
          freeBtn.disabled = !editable;
          if (editable) {
            freeBtn.addEventListener('click', (function (empId, sn) {
              return function () {
                openSlotEditor({ lockMode: 'teacher', teacherEmpId: empId, sessionNumber: sn, pattern: 'ALL', singleDay: 'MON' });
              };
            })(t.emp_id, s));
          }
          td.appendChild(freeBtn);
        } else {
          if (grp.state === 'split') splitTotal++;
          var isConf = Boolean(conflictMap.bySession[s] && conflictMap.bySession[s][t.emp_id]);

          if (grp.state === 'all') {
            var blk = grp.blocks[0];
            var st = blockStyles('ALL', isConf, isRowHL, false);
            var cellBtn = S.el('button', 'w-full text-left px-2 py-1.5 rounded-lg border transition-all ' + st.box);
            cellBtn.type = 'button';
            cellBtn.disabled = !editable;
            cellBtn.appendChild(S.el('div', 'text-[11.5px] font-bold truncate', blk.alloc.class_name + (isConf ? ' ⚠' : '')));
            cellBtn.appendChild(S.el('div', 'text-[10.5px] truncate ' + (isRowHL ? 'text-white/90' : 'text-on-surface-variant dark:text-slate-300'), blk.alloc.subject_name));
            if (editable) {
              cellBtn.addEventListener('click', (function (b, sn) {
                return function () {
                  openSlotEditor({
                    lockMode: 'class',
                    classId: b.alloc.class_id,
                    sessionNumber: sn,
                    pattern: 'ALL',
                    singleDay: 'MON',
                    subjectId: b.alloc.subject_id,
                    teacherEmpId: b.alloc.teacher_emp_id
                  });
                };
              })(blk, s));
            }
            td.appendChild(cellBtn);
          } else {
            var stack = S.el('div', 'space-y-1');
            grp.blocks.forEach(function (blk) {
              var st = blockStyles(blk.pattern, isConf, isRowHL, false);
              var subBtn = S.el('button', 'w-full text-left px-1.5 py-1 rounded border transition-all flex items-center justify-between gap-1 ' + st.box);
              subBtn.type = 'button';
              subBtn.disabled = !editable;
              var leftTxt = S.el('div', 'min-w-0 leading-tight');
              leftTxt.appendChild(S.el('div', 'text-[10.5px] font-bold truncate', blk.alloc.class_name + (isConf ? ' ⚠' : '')));
              leftTxt.appendChild(S.el('div', 'text-[9.5px] truncate ' + (isRowHL ? 'text-white/90' : 'text-on-surface-variant dark:text-slate-300'), blk.alloc.subject_name));
              subBtn.appendChild(leftTxt);
              subBtn.appendChild(S.el('span', 'px-1 py-0.5 rounded text-[9px] font-bold shrink-0 ' + st.badge, blk.label));
              if (editable) {
                subBtn.addEventListener('click', (function (b, sn) {
                  return function () {
                    openSlotEditor({
                      lockMode: 'class',
                      classId: b.alloc.class_id,
                      sessionNumber: sn,
                      pattern: b.pattern,
                      singleDay: b.day,
                      subjectId: b.alloc.subject_id,
                      teacherEmpId: b.alloc.teacher_emp_id
                    });
                  };
                })(blk, s));
              }
              stack.appendChild(subBtn);
            });
            td.appendChild(stack);
          }
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });

    document.getElementById('primaryStatBadge').textContent = 'Teachers: ' + teachers.length;
    document.getElementById('secondaryStatBadge').textContent = 'Free Slots: ' + totalFreeSlots + (splitTotal ? ' · Split: ' + splitTotal : '');
  }

  function renderSubjectRows(tbody, conflictMap, q) {
    var editable = canEdit();
    var subjects = getSubjects().filter(function (sub) {
      if (!q) return true;
      if (sub.name.toLowerCase().includes(q) || (sub.code || '').toLowerCase().includes(q)) return true;
      for (var s = 1; s <= SESSION_COUNT; s++) {
        var items = groupSubjectSession(sub.id, s);
        if (items.some(function (it) {
          return it.className.toLowerCase().includes(q) || it.alloc.teacher_name.toLowerCase().includes(q);
        })) return true;
      }
      return false;
    });

    var totalAllocBlocks = 0;

    if (subjects.length === 0) {
      var emptyTr = S.el('tr', '');
      var emptyTd = S.el('td', 'py-10 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No subjects match your filter.');
      emptyTd.colSpan = SESSION_COUNT + 1;
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
    }

    subjects.forEach(function (sub) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/30 dark:hover:bg-slate-800/20');
      var rowTd = S.el('th', 'py-2 px-3 border-r border-outline-variant/30 dark:border-slate-800 sticky left-0 bg-white dark:bg-slate-900 z-[5] align-middle text-left');
      rowTd.scope = 'row';
      rowTd.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', sub.name));
      rowTd.appendChild(S.el('div', 'text-[10px] font-mono text-on-surface-variant dark:text-slate-400', sub.code || ''));
      tr.appendChild(rowTd);

      for (var s = 1; s <= SESSION_COUNT; s++) {
        var td = S.el('td', 'p-1.5 border-r last:border-r-0 border-outline-variant/20 dark:border-slate-800/80 align-top');
        var items = groupSubjectSession(sub.id, s);
        totalAllocBlocks += items.length;

        var wrap = S.el('div', 'space-y-1');
        items.forEach(function (it) {
          var isConf = Boolean(conflictMap.bySession[s] && conflictMap.bySession[s][it.alloc.teacher_emp_id]);
          var isHL = Boolean(highlightTeacherEmpId && highlightTeacherEmpId === it.alloc.teacher_emp_id);
          var isDim = Boolean(highlightTeacherEmpId && highlightTeacherEmpId !== it.alloc.teacher_emp_id);
          var st = blockStyles(it.pattern, isConf, isHL, isDim);

          var pill = S.el('button', 'w-full text-left px-1.5 py-1 rounded border transition-all flex items-center justify-between gap-1 ' + st.box);
          pill.type = 'button';
          pill.disabled = !editable;
          var txt = S.el('div', 'min-w-0 leading-tight');
          txt.appendChild(S.el('div', 'text-[10.5px] font-bold truncate', it.className + (isConf ? ' ⚠' : '')));
          txt.appendChild(S.el('div', 'text-[9.5px] truncate ' + (isHL ? 'text-white/90' : 'text-on-surface-variant dark:text-slate-300'), it.alloc.teacher_name));
          pill.appendChild(txt);
          if (it.pattern !== 'ALL') {
            pill.appendChild(S.el('span', 'px-1 py-0.5 rounded text-[8.5px] font-bold shrink-0 ' + st.badge, it.label));
          }
          if (editable) {
            pill.addEventListener('click', (function (item, sn) {
              return function () {
                openSlotEditor({
                  lockMode: 'class',
                  classId: item.classId,
                  sessionNumber: sn,
                  pattern: item.pattern,
                  singleDay: item.day,
                  subjectId: item.alloc.subject_id,
                  teacherEmpId: item.alloc.teacher_emp_id
                });
              };
            })(it, s));
          }
          wrap.appendChild(pill);
        });

        if (editable) {
          var addBtn = S.el('button', 'w-full py-1 px-1.5 rounded border border-dashed border-outline-variant/45 dark:border-slate-700 text-[10px] font-semibold text-on-surface-variant/70 dark:text-slate-500 hover:border-primary/60 hover:text-primary dark:hover:text-primary-fixed transition-colors', items.length ? '+ Add' : '+ Assign');
          addBtn.type = 'button';
          addBtn.addEventListener('click', (function (sid, sn) {
            return function () {
              openSlotEditor({ lockMode: 'subject', subjectId: sid, sessionNumber: sn, pattern: 'ALL', singleDay: 'MON' });
            };
          })(sub.id, s));
          wrap.appendChild(addBtn);
        } else if (items.length === 0) {
          wrap.appendChild(S.el('div', 'py-2 text-center text-[10.5px] text-on-surface-variant/50 dark:text-slate-600', '—'));
        }

        td.appendChild(wrap);
        tr.appendChild(td);
      }

      tbody.appendChild(tr);
    });

    document.getElementById('primaryStatBadge').textContent = 'Subjects: ' + subjects.length;
    document.getElementById('secondaryStatBadge').textContent = 'Active Blocks: ' + totalAllocBlocks;
  }

  function updateConflictBadge(totalConflicts) {
    var badge = document.getElementById('conflictGuardBadge');
    var txt = document.getElementById('conflictGuardText');
    if (totalConflicts === 0) {
      badge.className = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300 text-xs font-semibold';
      txt.textContent = '4-Way Guard Active · 0 Conflicts';
    } else {
      badge.className = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-error dark:text-rose-300 text-xs font-semibold';
      txt.textContent = totalConflicts + ' Conflict(s) Detected';
    }
  }

  function renderBoard() {
    if (!overviewData) return;

    var readOnlyBadge = document.getElementById('readOnlyBadge');
    if (readOnlyBadge) readOnlyBadge.classList.toggle('hidden', canEdit());
    var hintEl = document.getElementById('boardHintText');
    if (hintEl) {
      hintEl.textContent = canEdit()
        ? 'Click any cell to assign, edit, or split into Mon–Wed / Thu–Sat'
        : 'View-only schedule — contact Principal to make changes';
    }

    document.getElementById('viewBySelect').value = currentMode;
    populateHighlightDropdown();
    renderBoardHead();

    var conflictMap = computeConflictMap();
    updateConflictBadge(conflictMap.total);

    var tbody = document.getElementById('boardBody');
    S.clearNode(tbody);
    var q = getFilterQuery();

    if (currentMode === 'class') {
      renderClassRows(tbody, conflictMap, q);
    } else if (currentMode === 'teacher') {
      renderTeacherRows(tbody, conflictMap, q);
    } else {
      renderSubjectRows(tbody, conflictMap, q);
    }
  }

  function syncUrlState() {
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('mode', currentMode);
      window.history.replaceState({}, '', u.toString());
    } catch (e) {}
  }

  /* =========================================================
     SHARED SLOT EDITOR DIALOG (Class / Teacher / Subject)
     ========================================================= */

  function openSlotEditor(opts) {
    if (!canEdit()) return;
    var dialog = document.getElementById('slotEditorDialog');
    var times = getSessionTimes();
    var classes = getClasses();
    var subjects = getSubjects();
    var teachers = getTeachers();

    var subWrap = document.getElementById('modalSubjectWrap');
    var clsWrap = document.getElementById('modalClassWrap');
    var pickerLabel = document.getElementById('modalPickerLabel');

    modalState = {
      lockMode: opts.lockMode || 'class',
      classId: opts.classId || (classes[0] ? classes[0].id : ''),
      teacherEmpId: opts.teacherEmpId || '',
      subjectId: opts.subjectId || (subjects[0] ? subjects[0].id : ''),
      sessionNumber: opts.sessionNumber,
      singleDay: opts.singleDay || 'MON',
      pattern: opts.pattern || 'ALL'
    };

    if (modalState.lockMode === 'teacher') {
      var teacher = teachers.find(function (t) { return t.emp_id === modalState.teacherEmpId; });
      if (!teacher) return;
      if (!opts.subjectId && teacher.specialty_subject) {
        var matchedSub = subjects.find(function (s) {
          return s.name.toLowerCase() === teacher.specialty_subject.toLowerCase();
        });
        if (matchedSub) modalState.subjectId = matchedSub.id;
      }
      modalState.classId = '';
      subWrap.classList.remove('hidden');
      clsWrap.classList.add('hidden');
      pickerLabel.textContent = '3. Select Class (Live Conflict Check)';
      document.getElementById('slotModalTitle').textContent = 'Assign ' + teacher.name + ' · Session ' + opts.sessionNumber;
      document.getElementById('slotModalSubtitle').textContent = (times[opts.sessionNumber] || '') + ' · Pick pattern, subject & conflict-free class';
    } else if (modalState.lockMode === 'subject') {
      var subObj = subjects.find(function (s) { return s.id === modalState.subjectId; });
      subWrap.classList.add('hidden');
      clsWrap.classList.remove('hidden');
      pickerLabel.textContent = '3. Select Teacher (Live Conflict Check)';
      document.getElementById('slotModalTitle').textContent = 'Assign ' + (subObj ? subObj.name : 'Subject') + ' · Session ' + opts.sessionNumber;
      document.getElementById('slotModalSubtitle').textContent = (times[opts.sessionNumber] || '') + ' · Pick pattern, class & conflict-free teacher';
    } else {
      var cls = classes.find(function (c) { return c.id === modalState.classId; });
      subWrap.classList.remove('hidden');
      clsWrap.classList.add('hidden');
      pickerLabel.textContent = '3. Select Teacher (Live Conflict Check)';
      document.getElementById('slotModalTitle').textContent = (cls ? cls.display_name : 'Class') + ' · Session ' + opts.sessionNumber;
      document.getElementById('slotModalSubtitle').textContent = (times[opts.sessionNumber] || '') + ' · Keep All 6 Days or split Mon–Wed / Thu–Sat';
    }

    // Populate Subject dropdown — ONLY subjects assigned to this class are active; others are disabled in gray
    var subSel = document.getElementById('modalSubjectSelect');
    S.clearNode(subSel);
    var classSubMap = (overviewData && overviewData.classSubjects) || {};
    var assignedIds = modalState.classId && Array.isArray(classSubMap[modalState.classId])
      ? new Set(classSubMap[modalState.classId])
      : new Set();

    var activeCls = classes.find(function (c) { return c.id === modalState.classId; });
    var gAssigned = document.createElement('optgroup');
    gAssigned.label = 'Assigned to ' + (activeCls ? activeCls.display_name : 'Class');
    var gOther = document.createElement('optgroup');
    gOther.label = 'Not Assigned (Inactive — Assign in Setup first)';

    // Map subjects already assigned in OTHER sessions for this class
    var usedSubjectSessions = new Map();
    var allAllocs = (overviewData && Array.isArray(overviewData.allocations)) ? overviewData.allocations : [];
    allAllocs.forEach(function (a) {
      if (a.class_id === modalState.classId && Number(a.session_number) !== Number(modalState.sessionNumber)) {
        if (!usedSubjectSessions.has(a.subject_id)) {
          usedSubjectSessions.set(a.subject_id, 'S' + a.session_number);
        }
      }
    });

    var firstAvailableId = '';
    subjects.forEach(function (sub) {
      var isAssigned = assignedIds.has(sub.id);
      var usedIn = isAssigned ? usedSubjectSessions.get(sub.id) : null;
      var suffix = !isAssigned ? ' — Not assigned' : (usedIn ? (' — Assigned (' + usedIn + ')') : '');
      var opt = S.el('option', '', sub.name + ' (' + sub.code + ')' + suffix);
      opt.value = sub.id;
      if (isAssigned && !usedIn) {
        if (!firstAvailableId) firstAvailableId = sub.id;
        if (sub.id === modalState.subjectId) opt.selected = true;
        gAssigned.appendChild(opt);
      } else if (isAssigned && usedIn) {
        opt.disabled = true;
        opt.className = 'matrix-opt-disabled';
        gAssigned.appendChild(opt);
      } else {
        opt.disabled = true;
        opt.className = 'matrix-opt-disabled';
        gOther.appendChild(opt);
      }
    });

    if (firstAvailableId && (!assignedIds.has(modalState.subjectId) || usedSubjectSessions.has(modalState.subjectId))) {
      modalState.subjectId = firstAvailableId;
    }
    if (gAssigned.children.length > 0) subSel.appendChild(gAssigned);
    if (gOther.children.length > 0) subSel.appendChild(gOther);
    if (firstAvailableId) subSel.value = modalState.subjectId;

    // Populate Class dropdown (Subject mode) — disable classes without this subject mapped
    var clsSel = document.getElementById('modalClassSelect');
    S.clearNode(clsSel);
    classes.forEach(function (c) {
      var cSubs = Array.isArray(classSubMap[c.id]) ? classSubMap[c.id] : [];
      var cHasSubject = modalState.lockMode !== 'subject' || cSubs.includes(modalState.subjectId);
      var opt = S.el('option', '', c.display_name + (c.room ? ' · ' + c.room.split('·')[0].trim() : '') + (cHasSubject ? '' : ' — Subject not assigned'));
      opt.value = c.id;
      if (!cHasSubject) {
        opt.disabled = true;
        opt.className = 'matrix-opt-disabled';
      }
      if (c.id === modalState.classId) opt.selected = true;
      clsSel.appendChild(opt);
    });

    document.getElementById('modalSingleDaySelect').value = modalState.singleDay;
    document.getElementById('modalPickerSearch').value = '';
    document.getElementById('modalFreeOnlyCheckbox').checked = false;

    renderModalPatterns();
    renderModalPickerList();
    updateModalFooter();

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', 'open');
  }

  function closeSlotEditor() {
    var dialog = document.getElementById('slotEditorDialog');
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  function renderModalPatterns() {
    var grid = document.getElementById('modalPatternGrid');
    S.clearNode(grid);
    var opts = [
      { id: 'ALL', title: 'All 6 Days', desc: '1 block (Mon–Sat)' },
      { id: 'MW', title: 'Mon–Wed', desc: 'Split 3 days' },
      { id: 'TS', title: 'Thu–Sat', desc: 'Split 3 days' },
      { id: 'SINGLE', title: 'Single Day', desc: 'Pick 1 weekday' }
    ];
    opts.forEach(function (o) {
      var selected = modalState.pattern === o.id;
      var btn = S.el('button', 'p-2.5 rounded-lg border text-left transition-all ' + (
        selected
          ? 'bg-primary/10 dark:bg-primary/25 border-primary text-primary dark:text-primary-fixed ring-1 ring-primary/40'
          : 'bg-surface-container-low dark:bg-slate-950 border-outline-variant/40 dark:border-slate-700 hover:border-primary/50 text-on-surface dark:text-slate-200'
      ));
      btn.type = 'button';
      btn.appendChild(S.el('div', 'text-xs font-bold', o.title));
      btn.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400', o.desc));
      btn.addEventListener('click', function () {
        modalState.pattern = o.id;
        renderModalPatterns();
        renderModalPickerList();
        updateModalFooter();
      });
      grid.appendChild(btn);
    });
    document.getElementById('modalSingleDayWrap').classList.toggle('hidden', modalState.pattern !== 'SINGLE');
  }

  function renderModalPickerList() {
    var listEl = document.getElementById('modalPickerList');
    S.clearNode(listEl);
    var search = (document.getElementById('modalPickerSearch').value || '').trim().toLowerCase();
    var freeOnly = document.getElementById('modalFreeOnlyCheckbox').checked;
    var weekdays = getPatternWeekdays(modalState.pattern, modalState.singleDay);

    if (modalState.lockMode === 'teacher') {
      // Pick a Class
      var classes = getClasses().filter(function (c) {
        if (search && !c.display_name.toLowerCase().includes(search) && !(c.room || '').toLowerCase().includes(search)) return false;
        var conflict = getClassConflict(c.id, modalState.sessionNumber, weekdays, modalState.teacherEmpId);
        if (freeOnly && conflict) return false;
        return true;
      });
      if (classes.length === 0) {
        listEl.appendChild(S.el('p', 'col-span-full text-center text-xs text-on-surface-variant dark:text-slate-400 py-4', 'No classes match filters.'));
        return;
      }
      classes.forEach(function (c) {
        var conflict = getClassConflict(c.id, modalState.sessionNumber, weekdays, modalState.teacherEmpId);
        var isBusy = Boolean(conflict);
        var isSelected = modalState.classId === c.id;
        var btn = S.el('button', 'flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left text-xs transition-all ' + (
          isSelected
            ? 'bg-primary/15 dark:bg-primary/30 border-primary ring-1 ring-primary'
            : (isBusy
              ? 'bg-rose-50/50 dark:bg-rose-950/25 border-rose-200 dark:border-rose-900/60 opacity-80 cursor-not-allowed'
              : 'bg-surface-container-low dark:bg-slate-950 border-outline-variant/40 dark:border-slate-700 hover:border-primary/60')
        ));
        btn.type = 'button';
        btn.disabled = isBusy;
        var left = S.el('div', 'min-w-0');
        left.appendChild(S.el('div', 'font-semibold truncate text-on-surface dark:text-white', c.display_name));
        left.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400 truncate', c.room || ''));
        btn.appendChild(left);
        if (isBusy) {
          btn.appendChild(S.el('span', 'px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-error dark:text-rose-300 text-[10px] font-semibold shrink-0', conflict.day + ': ' + conflict.alloc.teacher_name));
        } else {
          btn.appendChild(S.el('span', 'px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-semibold shrink-0', 'Free'));
        }
        if (!isBusy) {
          btn.addEventListener('click', function () {
            modalState.classId = c.id;
            renderModalPickerList();
            updateModalFooter();
          });
        }
        listEl.appendChild(btn);
      });
    } else {
      // Pick a Teacher (for locked Class + Subject)
      var subObj = getSubjects().find(function (s) { return s.id === modalState.subjectId; });
      var subNameLower = subObj ? subObj.name.toLowerCase() : '';
      var sameClassTeacherSession = new Map();
      ((overviewData && overviewData.allocations) || []).forEach(function (a) {
        if (a.class_id === modalState.classId && Number(a.session_number) !== Number(modalState.sessionNumber)) {
          if (!sameClassTeacherSession.has(a.teacher_emp_id)) {
            sameClassTeacherSession.set(a.teacher_emp_id, 'S' + a.session_number);
          }
        }
      });

      var teachers = getTeachers().filter(function (t) {
        if (search && !t.name.toLowerCase().includes(search) && !(t.specialty_subject || '').toLowerCase().includes(search) && !t.emp_id.toLowerCase().includes(search)) return false;
        var conflict = getTeacherConflict(t.emp_id, modalState.sessionNumber, weekdays, modalState.classId);
        var inSameClass = sameClassTeacherSession.has(t.emp_id);
        if (freeOnly && (conflict || inSameClass)) return false;
        return true;
      });
      teachers.sort(function (a, b) {
        var aFree = !getTeacherConflict(a.emp_id, modalState.sessionNumber, weekdays, modalState.classId) && !sameClassTeacherSession.has(a.emp_id);
        var bFree = !getTeacherConflict(b.emp_id, modalState.sessionNumber, weekdays, modalState.classId) && !sameClassTeacherSession.has(b.emp_id);
        if (aFree !== bFree) return aFree ? -1 : 1;
        var aMatch = Boolean(subNameLower && (a.specialty_subject || '').toLowerCase() === subNameLower);
        var bMatch = Boolean(subNameLower && (b.specialty_subject || '').toLowerCase() === subNameLower);
        if (aMatch !== bMatch) return aMatch ? -1 : 1;
        return (a.weeklyLoad || 0) - (b.weeklyLoad || 0);
      });

      if (teachers.length === 0) {
        listEl.appendChild(S.el('p', 'col-span-full text-center text-xs text-on-surface-variant dark:text-slate-400 py-4', 'No teachers match filters.'));
        return;
      }
      teachers.forEach(function (t) {
        var conflict = getTeacherConflict(t.emp_id, modalState.sessionNumber, weekdays, modalState.classId);
        var inSameClassAt = sameClassTeacherSession.get(t.emp_id) || '';
        var isBusy = Boolean(conflict) || Boolean(inSameClassAt);
        var isSelected = modalState.teacherEmpId === t.emp_id;
        var isMatch = !isBusy && Boolean(subNameLower && (t.specialty_subject || '').toLowerCase() === subNameLower);

        var btn = S.el('button', 'flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left text-xs transition-all ' + (
          isSelected
            ? 'bg-primary/15 dark:bg-primary/30 border-primary ring-1 ring-primary'
            : (isBusy
              ? 'bg-rose-50/50 dark:bg-rose-950/25 border-rose-200 dark:border-rose-900/60 opacity-75 cursor-not-allowed'
              : 'bg-surface-container-low dark:bg-slate-950 border-outline-variant/40 dark:border-slate-700 hover:border-primary/60')
        ));
        btn.type = 'button';
        btn.disabled = isBusy;
        var left = S.el('div', 'min-w-0');
        left.appendChild(S.el('div', 'font-semibold truncate text-on-surface dark:text-white', t.name + (isMatch ? ' ★' : '')));
        left.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400 truncate', (t.specialty_subject || 'General') + ' · Load ' + (t.weeklyLoad || 0) + '/' + MAX_WEEKLY_SLOTS));
        btn.appendChild(left);
        if (conflict) {
          btn.appendChild(S.el('span', 'px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-error dark:text-rose-300 text-[10px] font-semibold shrink-0', conflict.alloc.class_name + ' (' + conflict.day + ')'));
        } else if (inSameClassAt) {
          var badge = S.el('span', 'px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 matrix-nosub-badge', 'Assigned (' + inSameClassAt + ')');
          btn.appendChild(badge);
        } else {
          btn.appendChild(S.el('span', 'px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-semibold shrink-0', 'Free'));
        }
        if (!isBusy) {
          btn.addEventListener('click', function () {
            modalState.teacherEmpId = t.emp_id;
            renderModalPickerList();
            updateModalFooter();
          });
        }
        listEl.appendChild(btn);
      });
    }
  }

  function updateModalFooter() {
    var clearBtn = document.getElementById('slotModalClearBtn');
    var notice = document.getElementById('modalReplaceNotice');
    var weekdays = getPatternWeekdays(modalState.pattern, modalState.singleDay);
    var existing = modalState.classId ? getClassAnyAllocInPattern(modalState.classId, modalState.sessionNumber, weekdays) : null;

    clearBtn.classList.toggle('hidden', !existing || modalState.lockMode === 'teacher');

    if (existing && modalState.lockMode !== 'teacher') {
      notice.textContent = 'Saving will update the selected days (currently ' + existing.subject_name + ' by ' + existing.teacher_name + '). Untouched days remain safe — e.g. changing Mon–Wed keeps Thu–Sat intact!';
      notice.classList.remove('hidden');
    } else {
      notice.classList.add('hidden');
    }
  }

  async function saveSlotEditor() {
    if (!modalState.classId) {
      App.showToast('Please select a class first.', true);
      return;
    }
    if (!modalState.teacherEmpId) {
      App.showToast('Please select an available teacher first.', true);
      return;
    }
    if (!modalState.subjectId) {
      App.showToast('Please select a subject.', true);
      return;
    }

    var saveBtn = document.getElementById('slotModalSaveBtn');
    saveBtn.disabled = true;
    try {
      await App.api('/api/academic/allocate-batch', {
        method: 'POST',
        body: {
          sessionNumber: modalState.sessionNumber,
          pattern: modalState.pattern,
          day: modalState.singleDay,
          classId: modalState.classId,
          subjectId: modalState.subjectId,
          teacherEmpId: modalState.teacherEmpId,
          replaceExisting: true
        }
      });
      closeSlotEditor();
      App.showToast('Slot saved cleanly (Conflict Guard verified).');
      await loadOverview();
    } catch (err) {
      App.showToast(err.message, true);
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function clearCurrentSlot() {
    try {
      await App.api('/api/academic/unassign-batch', {
        method: 'POST',
        body: {
          classId: modalState.classId,
          sessionNumber: modalState.sessionNumber,
          pattern: modalState.pattern,
          day: modalState.singleDay
        }
      });
      closeSlotEditor();
      App.showToast('Selected days cleared.');
      await loadOverview();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function loadOverview() {
    var cacheKey = 'academic_master_board_' + App.state.academicYear;
    try {
      overviewData = await App.api('/api/academic/overview?mode=' + encodeURIComponent(currentMode));
      if (overviewData && Number.isInteger(overviewData.sessionCount) && overviewData.sessionCount > 0) {
        SESSION_COUNT = overviewData.sessionCount;
        MAX_WEEKLY_SLOTS = SESSION_COUNT * 6;
      }
      await ODB.setCache(cacheKey, overviewData);
    } catch (err) {
      if (!navigator.onLine) {
        var cached = await ODB.getCache(cacheKey);
        if (cached) {
          overviewData = cached;
          overviewData.canEdit = false;
          App.showToast('Offline mode: displaying cached Master Board.');
        } else {
          App.showToast('Offline and no cached Master Board.', true);
          return;
        }
      } else {
        App.showToast(err.message, true);
        return;
      }
    }
    renderBoard();
  }

  function readInitialQueryParams() {
    try {
      var p = new URLSearchParams(window.location.search);
      var m = (p.get('mode') || '').toLowerCase();
      if (m === 'class' || m === 'teacher' || m === 'subject') {
        currentMode = m;
      }
      var tid = p.get('targetId') || '';
      if (currentMode === 'teacher' && tid) {
        highlightTeacherEmpId = tid;
      }
    } catch (e) {}
  }

  function wireEvents() {
    document.getElementById('viewBySelect').addEventListener('change', function (e) {
      currentMode = e.target.value;
      syncUrlState();
      renderBoard();
    });

    document.getElementById('highlightTeacherSelect').addEventListener('change', function (e) {
      highlightTeacherEmpId = e.target.value;
      renderBoard();
    });

    document.getElementById('matrixFilterInput').addEventListener('input', function () {
      var m = document.getElementById('mobileFilterInput');
      if (m) m.value = this.value;
      renderBoard();
    });

    document.getElementById('mobileFilterInput').addEventListener('input', function () {
      var d = document.getElementById('matrixFilterInput');
      if (d) d.value = this.value;
      renderBoard();
    });

    document.getElementById('printBoardBtn').addEventListener('click', function () {
      window.print();
    });

    var dialog = document.getElementById('slotEditorDialog');
    document.getElementById('slotModalCloseBtn').addEventListener('click', closeSlotEditor);
    document.getElementById('slotModalCancelBtn').addEventListener('click', closeSlotEditor);
    document.getElementById('slotModalSaveBtn').addEventListener('click', saveSlotEditor);
    document.getElementById('slotModalClearBtn').addEventListener('click', clearCurrentSlot);
    document.getElementById('modalSingleDaySelect').addEventListener('change', function (e) {
      modalState.singleDay = e.target.value;
      renderModalPickerList();
      updateModalFooter();
    });
    document.getElementById('modalSubjectSelect').addEventListener('change', function (e) {
      modalState.subjectId = e.target.value;
      renderModalPickerList();
    });
    document.getElementById('modalClassSelect').addEventListener('change', function (e) {
      modalState.classId = e.target.value;
      renderModalPickerList();
      updateModalFooter();
    });
    document.getElementById('modalPickerSearch').addEventListener('input', renderModalPickerList);
    document.getElementById('modalFreeOnlyCheckbox').addEventListener('change', renderModalPickerList);
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog) closeSlotEditor();
    });
  }

  async function init() {
    var session = await App.initProtectedPage('academic', ['admin', 'staff', 'teacher']);
    if (!session) return;

    if (session.user.role === 'staff' && !session.user.permissions?.academic?.view) {
      App.showToast('You do not have permission to view the Academic Matrix.', true);
      window.location.href = App.url('/students.html');
      return;
    }

    readInitialQueryParams();
    // Auto-highlight logged-in Teacher's own schedule (view-only, full filter options available)
    if (session.user.role === 'teacher' && !highlightTeacherEmpId) {
      highlightTeacherEmpId = session.user.empId || '';
    }
    wireEvents();
    await loadOverview();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
