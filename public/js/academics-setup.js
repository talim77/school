(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  var state = {
    data: null,
    activeTab: 'classes',
    sessionDraft: [],
    sessionsDirty: false,
    quickAssignCtx: null,
    editingClassSubjectsId: '',
    editingSubjectClassesId: ''
  };

  function canEdit() {
    return Boolean(state.data && state.data.canEdit);
  }

  function getQuery() {
    var d = document.getElementById('setupSearchInput');
    var m = document.getElementById('setupMobileSearchInput');
    return ((d && d.value) || (m && m.value) || '').trim().toLowerCase();
  }

  function parseHHMM(raw) {
    var m = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    var h = Number(m[1]);
    var min = Number(m[2]);
    if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  }

  function minutesToHHMM(totalMin) {
    var clamped = ((Math.round(totalMin) % 1440) + 1440) % 1440;
    return String(Math.floor(clamped / 60)).padStart(2, '0') + ':' + String(clamped % 60).padStart(2, '0');
  }

  function format12(hhmm) {
    var mins = parseHHMM(hhmm);
    if (mins === null) return hhmm || '';
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    var suffix = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 || 12;
    return String(h12).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ' ' + suffix;
  }

  function openDialog(id) {
    var dlg = document.getElementById(id);
    if (dlg && typeof dlg.showModal === 'function') dlg.showModal();
  }

  function closeDialog(id) {
    var dlg = document.getElementById(id);
    if (dlg && dlg.open) dlg.close();
  }

  function switchTab(tabId) {
    state.activeTab = tabId;
    var map = {
      classes: ['tabBtnClasses', 'panelClasses'],
      subjects: ['tabBtnSubjects', 'panelSubjects'],
      rooms: ['tabBtnRooms', 'panelRooms'],
      sessions: ['tabBtnSessions', 'panelSessions']
    };
    Object.keys(map).forEach(function (key) {
      var btn = document.getElementById(map[key][0]);
      var panel = document.getElementById(map[key][1]);
      var active = key === tabId;
      btn.setAttribute('aria-selected', String(active));
      panel.classList.toggle('hidden', !active);
      btn.className = active
        ? 'px-4 py-2 rounded-lg text-xs font-semibold transition-colors bg-primary text-white'
        : 'px-4 py-2 rounded-lg text-xs font-semibold transition-colors text-on-surface-variant dark:text-slate-300 hover:bg-surface-container-low dark:hover:bg-slate-800';
    });
    try { history.replaceState(null, '', '#' + tabId); } catch (e) {}
  }

  function applyEditVisibility() {
    var editable = canEdit();
    var badge = document.getElementById('setupReadOnlyBadge');
    if (badge) badge.classList.toggle('hidden', editable);
    document.querySelectorAll('[data-edit-only]').forEach(function (el) {
      el.classList.toggle('hidden', !editable);
    });
  }

  function renderKPIs() {
    var c = state.data.counts;
    document.getElementById('kpiClassesTotal').textContent = String(c.totalClasses);
    document.getElementById('kpiClassesMeta').textContent = c.classesWithTeacher + ' teachers · ' + c.classesWithRoom + ' rooms';
    document.getElementById('kpiSubjectsTotal').textContent = String(c.totalSubjects);
    document.getElementById('kpiRoomsTotal').textContent = String(c.totalRooms);
    document.getElementById('kpiRoomsMeta').textContent = c.assignedRooms + ' assigned · ' + c.vacantRooms + ' vacant';
    document.getElementById('kpiSessionsTotal').textContent = String(c.teachingSessions);
    document.getElementById('kpiSessionsMeta').textContent = c.totalTeachingMinutes + ' min teaching · ' + state.data.sessions.summary.dayStart12 + '–' + state.data.sessions.summary.dayEnd12;
  }

  function populateFilterDropdowns() {
    var subCat = document.getElementById('subjectCategoryFilter');
    var prevSub = subCat.value || 'all';
    S.clearNode(subCat);
    subCat.appendChild(new Option('All Categories', 'all'));
    (state.data.meta.subjectCategories || []).forEach(function (cat) {
      subCat.appendChild(new Option(cat, cat));
    });
    subCat.value = prevSub;

    var subModalCat = document.getElementById('subCategorySelect');
    S.clearNode(subModalCat);
    (state.data.meta.subjectCategories || []).forEach(function (cat) {
      subModalCat.appendChild(new Option(cat, cat));
    });

    var rmTypeFilter = document.getElementById('roomTypeFilter');
    var prevRmType = rmTypeFilter.value || 'all';
    S.clearNode(rmTypeFilter);
    rmTypeFilter.appendChild(new Option('All Room Types', 'all'));
    (state.data.meta.roomTypes || []).forEach(function (rt) {
      rmTypeFilter.appendChild(new Option(rt, rt));
    });
    rmTypeFilter.value = prevRmType;

    var rmModalType = document.getElementById('rmTypeSelect');
    S.clearNode(rmModalType);
    (state.data.meta.roomTypes || []).forEach(function (rt) {
      rmModalType.appendChild(new Option(rt, rt));
    });
  }

  function makeActionBtn(label, className, onClick) {
    var b = S.el('button', 'px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ' + className, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function renderClassesTable() {
    var tbody = document.getElementById('classesTableBody');
    S.clearNode(tbody);
    var editable = canEdit();
    var q = getQuery();
    var filter = document.getElementById('classFilterSelect').value;

    var rows = state.data.classes.filter(function (c) {
      if (filter === 'no-teacher' && c.class_teacher_emp_id) return false;
      if (filter === 'no-room' && (c.room_id || c.room)) return false;
      if (filter === 'no-subjects' && c.subjectCount > 0) return false;
      if (!q) return true;
      var hay = [
        c.display_name, c.name, c.section, c.room, c.room_number,
        c.class_teacher_name, c.class_teacher_emp_id,
        c.subjects.map(function (s) { return s.subjectName + ' ' + s.subjectCode; }).join(' ')
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });

    if (rows.length === 0) {
      var trE = S.el('tr', '');
      var tdE = S.el('td', 'py-10 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No classes match this filter.');
      tdE.colSpan = 6;
      trE.appendChild(tdE);
      tbody.appendChild(trE);
      return;
    }

    rows.forEach(function (c) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/40 dark:hover:bg-slate-800/30');

      // Class Name
      var tdName = S.el('td', 'py-3 px-4 align-top');
      tdName.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', c.display_name));
      tdName.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', c.name + ' · Sec ' + c.section));
      tr.appendChild(tdName);

      // Room
      var tdRoom = S.el('td', 'py-3 px-4 align-top');
      if (c.room_number) {
        tdRoom.appendChild(S.el('span', 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-800 dark:bg-sky-950/60 dark:text-sky-200 border border-sky-200 dark:border-sky-800', 'Room ' + c.room_number));
        if (c.room_building || c.room_floor) {
          tdRoom.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400 mt-1', [c.room_building, c.room_floor].filter(Boolean).join(' · ')));
        }
      } else if (c.room) {
        tdRoom.appendChild(S.el('span', 'text-xs text-on-surface dark:text-slate-200', c.room));
      } else {
        tdRoom.appendChild(S.el('span', 'inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300', 'Unassigned'));
      }
      if (editable) {
        var rBtn = S.el('button', 'block mt-1 text-[10.5px] font-semibold text-primary dark:text-primary-fixed hover:underline', c.room_id ? 'Change Room' : '+ Assign Room');
        rBtn.type = 'button';
        rBtn.addEventListener('click', function () { openQuickAssign('room', c); });
        tdRoom.appendChild(rBtn);
      }
      tr.appendChild(tdRoom);

      // Class Teacher
      var tdTeacher = S.el('td', 'py-3 px-4 align-top');
      if (c.class_teacher_emp_id) {
        tdTeacher.appendChild(S.el('div', 'font-semibold text-on-surface dark:text-white', c.class_teacher_name || c.class_teacher_emp_id));
        tdTeacher.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400', c.class_teacher_emp_id + (c.class_teacher_specialty ? ' · ' + c.class_teacher_specialty : '')));
      } else {
        tdTeacher.appendChild(S.el('span', 'inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300', 'Unassigned'));
      }
      if (editable) {
        var tBtn = S.el('button', 'block mt-1 text-[10.5px] font-semibold text-primary dark:text-primary-fixed hover:underline', c.class_teacher_emp_id ? 'Change Teacher' : '+ Assign Teacher');
        tBtn.type = 'button';
        tBtn.addEventListener('click', function () { openQuickAssign('teacher', c); });
        tdTeacher.appendChild(tBtn);
      }
      tr.appendChild(tdTeacher);

      // Subjects Mapped
      var tdSub = S.el('td', 'py-3 px-4 align-top max-w-[300px]');
      var subHeader = S.el('div', 'flex items-center gap-2 mb-1');
      subHeader.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-primary-container/50 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed tabular-nums', c.subjectCount + ' Subjects'));
      if (c.totalWeeklyPeriods > 0) {
        subHeader.appendChild(S.el('span', 'text-[10.5px] text-on-surface-variant dark:text-slate-400 tabular-nums', c.totalWeeklyPeriods + ' periods/wk'));
      }
      tdSub.appendChild(subHeader);
      if (c.subjects.length > 0) {
        var chipWrap = S.el('div', 'flex flex-wrap gap-1');
        c.subjects.slice(0, 6).forEach(function (s) {
          chipWrap.appendChild(S.el('span', 'px-1.5 py-0.5 rounded bg-surface-container-low dark:bg-slate-800 text-[10px] font-medium text-on-surface dark:text-slate-200 border border-outline-variant/30 dark:border-slate-700', s.subjectCode));
        });
        if (c.subjects.length > 6) {
          chipWrap.appendChild(S.el('span', 'px-1.5 py-0.5 rounded text-[10px] font-semibold text-on-surface-variant dark:text-slate-400', '+' + (c.subjects.length - 6) + ' more'));
        }
        tdSub.appendChild(chipWrap);
      }
      tr.appendChild(tdSub);

      // Student Count
      var tdStu = S.el('td', 'py-3 px-4 align-top text-center font-semibold tabular-nums text-on-surface dark:text-white', String(c.student_count || 0));
      tr.appendChild(tdStu);

      // Actions
      var tdAct = S.el('td', 'py-3 px-4 align-top text-right');
      var actWrap = S.el('div', 'inline-flex flex-wrap justify-end gap-1.5');
      if (editable) {
        actWrap.appendChild(makeActionBtn('Subjects', 'bg-primary-container/40 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed hover:bg-primary/20', function () { openClassSubjectsModal(c); }));
        actWrap.appendChild(makeActionBtn('Edit', 'bg-surface-container-low dark:bg-slate-800 text-on-surface dark:text-slate-200 border border-outline-variant/40 dark:border-slate-700 hover:bg-surface-container', function () { openClassModal(c); }));
        actWrap.appendChild(makeActionBtn('Delete', 'text-error dark:text-rose-300 border border-error/25 hover:bg-rose-50 dark:hover:bg-rose-950/40', function () { deleteClass(c); }));
      } else {
        actWrap.appendChild(S.el('span', 'text-[11px] text-on-surface-variant dark:text-slate-500', 'Read-only'));
      }
      tdAct.appendChild(actWrap);
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    });
  }

  function renderSubjectsGrid() {
    var grid = document.getElementById('subjectsGrid');
    S.clearNode(grid);
    var editable = canEdit();
    var q = getQuery();
    var catFilter = document.getElementById('subjectCategoryFilter').value;

    var items = state.data.subjects.filter(function (s) {
      if (catFilter !== 'all' && s.category !== catFilter) return false;
      if (!q) return true;
      return (s.name + ' ' + s.code + ' ' + s.category + ' ' + s.description).toLowerCase().includes(q);
    });

    if (items.length === 0) {
      grid.appendChild(S.el('div', 'col-span-full py-10 text-center text-xs text-on-surface-variant dark:text-slate-400 bg-white dark:bg-slate-900 rounded-xl border border-outline-variant/30 dark:border-slate-800', 'No subjects match your filter.'));
      return;
    }

    var classById = new Map(state.data.classes.map(function (c) { return [c.id, c.display_name]; }));

    items.forEach(function (s) {
      var card = S.el('div', 'bg-white dark:bg-slate-900 rounded-xl p-4 shadow-sm border border-outline-variant/30 dark:border-slate-800 flex flex-col justify-between gap-3');

      var top = S.el('div', 'space-y-1.5');
      var head = S.el('div', 'flex items-start justify-between gap-2');
      var titleBox = S.el('div', 'min-w-0');
      titleBox.appendChild(S.el('h3', 'text-sm font-bold font-headline text-on-surface dark:text-white truncate', s.name));
      var badgeRow = S.el('div', 'flex items-center gap-1.5 mt-1');
      badgeRow.appendChild(S.el('span', 'px-2 py-0.5 rounded font-mono text-[10.5px] font-bold bg-surface-container-low dark:bg-slate-800 text-on-surface dark:text-slate-200 border border-outline-variant/40 dark:border-slate-700', s.code));
      badgeRow.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-primary-container/40 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed', s.category));
      titleBox.appendChild(badgeRow);
      head.appendChild(titleBox);
      head.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 whitespace-nowrap tabular-nums', s.classCount + ' classes'));
      top.appendChild(head);

      if (s.description) {
        top.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', s.description));
      }

      if (s.assignedClasses.length > 0) {
        var clsWrap = S.el('div', 'flex flex-wrap gap-1 pt-1');
        s.assignedClasses.slice(0, 8).forEach(function (ac) {
          var cname = classById.get(ac.classId) || ac.classId;
          clsWrap.appendChild(S.el('span', 'px-1.5 py-0.5 rounded text-[10px] font-medium bg-surface-container-low dark:bg-slate-800 text-on-surface-variant dark:text-slate-300', cname));
        });
        if (s.assignedClasses.length > 8) {
          clsWrap.appendChild(S.el('span', 'px-1.5 py-0.5 rounded text-[10px] font-semibold text-on-surface-variant dark:text-slate-400', '+' + (s.assignedClasses.length - 8)));
        }
        top.appendChild(clsWrap);
      } else {
        top.appendChild(S.el('p', 'text-[11px] italic text-on-surface-variant dark:text-slate-500 pt-1', 'Not assigned to any class yet.'));
      }

      card.appendChild(top);

      var foot = S.el('div', 'flex items-center justify-between gap-2 pt-2 border-t border-outline-variant/20 dark:border-slate-800');
      foot.appendChild(S.el('span', 'text-[10.5px] text-on-surface-variant dark:text-slate-400 tabular-nums', s.allocationCount + ' timetable slots'));
      if (editable) {
        var acts = S.el('div', 'flex gap-1.5');
        acts.appendChild(makeActionBtn('Map Classes', 'bg-primary-container/40 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed hover:bg-primary/20', function () { openSubjectClassesModal(s); }));
        acts.appendChild(makeActionBtn('Edit', 'bg-surface-container-low dark:bg-slate-800 text-on-surface dark:text-slate-200 border border-outline-variant/40 dark:border-slate-700', function () { openSubjectModal(s); }));
        acts.appendChild(makeActionBtn('Delete', 'text-error dark:text-rose-300 border border-error/25 hover:bg-rose-50 dark:hover:bg-rose-950/40', function () { deleteSubject(s); }));
        foot.appendChild(acts);
      }
      card.appendChild(foot);
      grid.appendChild(card);
    });
  }

  function renderRoomsTable() {
    var tbody = document.getElementById('roomsTableBody');
    S.clearNode(tbody);
    var editable = canEdit();
    var q = getQuery();
    var statusF = document.getElementById('roomStatusFilter').value;
    var typeF = document.getElementById('roomTypeFilter').value;

    var rows = state.data.rooms.filter(function (r) {
      if (statusF === 'assigned' && !r.assigned_class_id) return false;
      if (statusF === 'vacant' && (r.assigned_class_id || r.status !== 'Active')) return false;
      if (statusF === 'maintenance' && r.status !== 'Maintenance') return false;
      if (typeF !== 'all' && r.room_type !== typeF) return false;
      if (!q) return true;
      var hay = [r.room_number, r.name, r.building, r.floor, r.room_type, r.assigned_class_name, r.notes].join(' ').toLowerCase();
      return hay.includes(q);
    });

    if (rows.length === 0) {
      var trE = S.el('tr', '');
      var tdE = S.el('td', 'py-10 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No rooms match this filter.');
      tdE.colSpan = 6;
      trE.appendChild(tdE);
      tbody.appendChild(trE);
      return;
    }

    rows.forEach(function (r) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/40 dark:hover:bg-slate-800/30');

      var tdNo = S.el('td', 'py-3 px-4');
      tdNo.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', 'Room No. ' + r.room_number));
      if (r.name) tdNo.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400', r.name));
      tr.appendChild(tdNo);

      var tdWing = S.el('td', 'py-3 px-4 text-xs text-on-surface dark:text-slate-200');
      tdWing.appendChild(S.el('div', '', r.building || '—'));
      tdWing.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400', r.floor || ''));
      tr.appendChild(tdWing);

      var tdType = S.el('td', 'py-3 px-4');
      tdType.appendChild(S.el('div', 'text-xs font-medium text-on-surface dark:text-slate-200', r.room_type));
      tdType.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400 tabular-nums', 'Capacity: ' + r.capacity));
      tr.appendChild(tdType);

      var tdCls = S.el('td', 'py-3 px-4');
      if (r.assigned_class_name) {
        tdCls.appendChild(S.el('span', 'inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800', r.assigned_class_name));
      } else {
        tdCls.appendChild(S.el('span', 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300', 'Vacant'));
      }
      tr.appendChild(tdCls);

      var tdSt = S.el('td', 'py-3 px-4');
      var stCls = r.status === 'Active'
        ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
        : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300';
      tdSt.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10.5px] font-semibold ' + stCls, r.status));
      tr.appendChild(tdSt);

      var tdAct = S.el('td', 'py-3 px-4 text-right');
      var acts = S.el('div', 'inline-flex justify-end gap-1.5');
      if (editable) {
        acts.appendChild(makeActionBtn('Edit / Assign', 'bg-surface-container-low dark:bg-slate-800 text-on-surface dark:text-slate-200 border border-outline-variant/40 dark:border-slate-700 hover:bg-surface-container', function () { openRoomModal(r); }));
        acts.appendChild(makeActionBtn('Delete', 'text-error dark:text-rose-300 border border-error/25 hover:bg-rose-50 dark:hover:bg-rose-950/40', function () { deleteRoom(r); }));
      } else {
        acts.appendChild(S.el('span', 'text-[11px] text-on-surface-variant dark:text-slate-500', 'Read-only'));
      }
      tdAct.appendChild(acts);
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    });
  }

  function recalcDraftSummary() {
    var teaching = 0;
    var teachMin = 0;
    var breakMin = 0;
    state.sessionDraft.forEach(function (s) {
      var d = Number(s.durationMinutes) || 0;
      if (s.slotType === 'teaching') {
        teaching += 1;
        teachMin += d;
      } else {
        breakMin += d;
      }
      var sm = parseHHMM(s.startTime);
      if (sm !== null && d > 0) s.endTime = minutesToHHMM(sm + d);
    });
    var first = state.sessionDraft[0];
    var last = state.sessionDraft[state.sessionDraft.length - 1];
    var span = first && last ? (format12(first.startTime) + ' – ' + format12(last.endTime)) : '—';
    document.getElementById('sessionsSummaryText').textContent =
      teaching + ' teaching sessions (' + teachMin + ' min) · ' + (state.sessionDraft.length - teaching) + ' break(s) (' + breakMin + ' min) · Day: ' + span;
    document.getElementById('sessionsDirtyNotice').textContent = state.sessionsDirty
      ? 'Unsaved changes — click "Save Schedule" to apply across the timetable.'
      : 'All changes saved.';
    document.getElementById('sessionsDirtyNotice').className = state.sessionsDirty
      ? 'font-semibold text-amber-700 dark:text-amber-300'
      : 'font-medium';
  }

  function renderSessionsTable() {
    var tbody = document.getElementById('sessionsTableBody');
    S.clearNode(tbody);
    var editable = canEdit();
    var tIdx = 0;

    state.sessionDraft.forEach(function (slot, idx) {
      var isTeaching = slot.slotType === 'teaching';
      if (isTeaching) tIdx += 1;
      var tr = S.el('tr', isTeaching ? 'bg-white dark:bg-slate-900' : 'bg-amber-50/50 dark:bg-amber-950/15');

      var tdNum = S.el('td', 'py-2.5 px-3 font-semibold tabular-nums text-on-surface-variant dark:text-slate-400', isTeaching ? 'S' + tIdx : '—');
      tr.appendChild(tdNum);

      var tdType = S.el('td', 'py-2.5 px-3');
      tdType.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10.5px] font-semibold ' + (
        isTeaching
          ? 'bg-primary-container/40 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed'
          : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200'
      ), isTeaching ? 'Teaching' : 'Break'));
      tr.appendChild(tdType);

      var tdLabel = S.el('td', 'py-2.5 px-3');
      var lblIn = document.createElement('input');
      lblIn.type = 'text';
      lblIn.maxLength = 40;
      lblIn.value = slot.label;
      lblIn.disabled = !editable;
      lblIn.className = 'w-full min-w-[120px] rounded-lg border border-outline-variant/50 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs';
      lblIn.addEventListener('input', function () {
        slot.label = lblIn.value;
        state.sessionsDirty = true;
        recalcDraftSummary();
      });
      tdLabel.appendChild(lblIn);
      tr.appendChild(tdLabel);

      var tdStart = S.el('td', 'py-2.5 px-3');
      var stIn = document.createElement('input');
      stIn.type = 'time';
      stIn.value = slot.startTime;
      stIn.disabled = !editable;
      stIn.className = 'rounded-lg border border-outline-variant/50 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs';
      var endSpan = S.el('span', 'font-semibold tabular-nums text-on-surface dark:text-white', format12(slot.endTime));
      stIn.addEventListener('change', function () {
        slot.startTime = stIn.value;
        state.sessionsDirty = true;
        recalcDraftSummary();
        endSpan.textContent = format12(slot.endTime);
      });
      tdStart.appendChild(stIn);
      tr.appendChild(tdStart);

      var tdDur = S.el('td', 'py-2.5 px-3');
      var durIn = document.createElement('input');
      durIn.type = 'number';
      durIn.min = 5;
      durIn.max = 240;
      durIn.value = String(slot.durationMinutes);
      durIn.disabled = !editable;
      durIn.className = 'w-20 rounded-lg border border-outline-variant/50 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs tabular-nums';
      durIn.addEventListener('input', function () {
        slot.durationMinutes = Math.max(5, Math.min(240, Number(durIn.value) || 0));
        state.sessionsDirty = true;
        recalcDraftSummary();
        endSpan.textContent = format12(slot.endTime);
      });
      tdDur.appendChild(durIn);
      tr.appendChild(tdDur);

      var tdEnd = S.el('td', 'py-2.5 px-3');
      tdEnd.appendChild(endSpan);
      tr.appendChild(tdEnd);

      var tdAct = S.el('td', 'py-2.5 px-3 text-right');
      if (editable) {
        var wrap = S.el('div', 'inline-flex gap-1');
        var upBtn = makeActionBtn('↑', 'bg-surface-container-low dark:bg-slate-800 border border-outline-variant/40 dark:border-slate-700', function () {
          if (idx === 0) return;
          var tmp = state.sessionDraft[idx - 1];
          state.sessionDraft[idx - 1] = state.sessionDraft[idx];
          state.sessionDraft[idx] = tmp;
          rechainDraftTimes();
          renderSessionsTable();
        });
        upBtn.disabled = idx === 0;
        var dnBtn = makeActionBtn('↓', 'bg-surface-container-low dark:bg-slate-800 border border-outline-variant/40 dark:border-slate-700', function () {
          if (idx >= state.sessionDraft.length - 1) return;
          var tmp = state.sessionDraft[idx + 1];
          state.sessionDraft[idx + 1] = state.sessionDraft[idx];
          state.sessionDraft[idx] = tmp;
          rechainDraftTimes();
          renderSessionsTable();
        });
        dnBtn.disabled = idx >= state.sessionDraft.length - 1;
        var rmBtn = makeActionBtn('Remove', 'text-error dark:text-rose-300 border border-error/25 hover:bg-rose-50 dark:hover:bg-rose-950/40', function () {
          state.sessionDraft.splice(idx, 1);
          state.sessionsDirty = true;
          rechainDraftTimes();
          renderSessionsTable();
        });
        wrap.appendChild(upBtn);
        wrap.appendChild(dnBtn);
        wrap.appendChild(rmBtn);
        tdAct.appendChild(wrap);
      } else {
        tdAct.appendChild(S.el('span', 'text-[11px] text-on-surface-variant dark:text-slate-500', 'Read-only'));
      }
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    });
    recalcDraftSummary();
  }

  function rechainDraftTimes() {
    if (state.sessionDraft.length === 0) return;
    var cursor = parseHHMM(state.sessionDraft[0].startTime);
    if (cursor === null) cursor = 9 * 60;
    state.sessionDraft.forEach(function (s) {
      var dur = Math.max(5, Math.min(240, Number(s.durationMinutes) || 40));
      s.startTime = minutesToHHMM(cursor);
      s.endTime = minutesToHHMM(cursor + dur);
      s.durationMinutes = dur;
      cursor += dur;
    });
    state.sessionsDirty = true;
  }

  function renderAll() {
    if (!state.data) return;
    applyEditVisibility();
    renderKPIs();
    populateFilterDropdowns();
    renderClassesTable();
    renderSubjectsGrid();
    renderRoomsTable();
    renderSessionsTable();
  }

  async function loadOverview(resetSessionDraft) {
    try {
      var res = await App.api('/api/setup/overview');
      state.data = res;
      if (resetSessionDraft || state.sessionDraft.length === 0 || !state.sessionsDirty) {
        state.sessionDraft = (res.sessions.slots || []).map(function (s) {
          return {
            slotType: s.slot_type,
            label: s.label,
            startTime: s.start_time,
            endTime: s.end_time,
            durationMinutes: s.duration_minutes
          };
        });
        state.sessionsDirty = false;
      }
      renderAll();
    } catch (err) {
      App.showToast(err.message || 'Failed to load academic setup.', true);
    }
  }

  // --- Class Modal ---
  function openClassModal(cls) {
    document.getElementById('classDialogTitle').textContent = cls ? ('Edit Class — ' + cls.display_name) : 'Add New Class';
    document.getElementById('clsIdInput').value = cls ? cls.id : '';
    document.getElementById('clsNameInput').value = cls ? cls.name : '';
    document.getElementById('clsSectionInput').value = cls ? cls.section : 'A';
    document.getElementById('clsDisplayInput').value = cls ? cls.display_name : '';
    document.getElementById('clsSortInput').value = cls ? String(cls.sort_order) : '';
    document.getElementById('clsReplaceConflict').checked = false;

    var rmSel = document.getElementById('clsRoomSelect');
    S.clearNode(rmSel);
    rmSel.appendChild(new Option('— No Room Assigned —', ''));
    state.data.rooms.forEach(function (r) {
      var occ = r.assigned_class_name && (!cls || r.assigned_class_id !== cls.id) ? (' (in use: ' + r.assigned_class_name + ')') : '';
      rmSel.appendChild(new Option('Room ' + r.room_number + (r.building ? ' · ' + r.building : '') + occ, r.id));
    });
    rmSel.value = cls ? (cls.room_id || '') : '';

    var tSel = document.getElementById('clsTeacherSelect');
    S.clearNode(tSel);
    tSel.appendChild(new Option('— No Class Teacher —', ''));
    state.data.teachers.forEach(function (t) {
      var occ = t.homeroomClassName && (!cls || t.homeroomClassId !== cls.id) ? (' (CT of ' + t.homeroomClassName + ')') : '';
      tSel.appendChild(new Option(t.name + ' (' + t.emp_id + ')' + occ, t.emp_id));
    });
    tSel.value = cls ? (cls.class_teacher_emp_id || '') : '';

    openDialog('classDialog');
  }

  async function saveClassForm(e) {
    e.preventDefault();
    var id = document.getElementById('clsIdInput').value;
    var sortRaw = document.getElementById('clsSortInput').value;
    var payload = {
      name: document.getElementById('clsNameInput').value.trim(),
      section: document.getElementById('clsSectionInput').value.trim().toUpperCase(),
      displayName: document.getElementById('clsDisplayInput').value.trim() || undefined,
      sortOrder: sortRaw !== '' ? Number(sortRaw) : undefined,
      roomId: document.getElementById('clsRoomSelect').value,
      classTeacherEmpId: document.getElementById('clsTeacherSelect').value,
      replaceRoom: document.getElementById('clsReplaceConflict').checked,
      replaceTeacher: document.getElementById('clsReplaceConflict').checked
    };
    try {
      if (id) {
        await App.api('/api/setup/classes/' + encodeURIComponent(id), { method: 'PUT', body: payload });
        App.showToast('Class updated.');
      } else {
        await App.api('/api/setup/classes', { method: 'POST', body: payload });
        App.showToast('Class created.');
      }
      closeDialog('classDialog');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Could not save class.', true);
    }
  }

  async function deleteClass(cls) {
    if (!window.confirm('Delete class "' + cls.display_name + '"? Classes with students or attendance history cannot be deleted.')) return;
    try {
      await App.api('/api/setup/classes/' + encodeURIComponent(cls.id), { method: 'DELETE' });
      App.showToast('Class deleted.');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Could not delete class.', true);
    }
  }

  // --- Quick Assign Teacher / Room ---
  function openQuickAssign(kind, cls) {
    state.quickAssignCtx = { kind: kind, classId: cls.id, className: cls.display_name };
    var sel = document.getElementById('quickAssignSelect');
    S.clearNode(sel);
    document.getElementById('quickAssignReplace').checked = false;

    if (kind === 'teacher') {
      document.getElementById('quickAssignTitle').textContent = 'Assign Class Teacher';
      document.getElementById('quickAssignSubtitle').textContent = 'Select the homeroom Class Teacher for ' + cls.display_name + '.';
      document.getElementById('quickAssignLabel').textContent = 'Teacher';
      document.getElementById('quickAssignReplaceText').textContent = 'Move teacher from their current homeroom class if already assigned.';
      sel.appendChild(new Option('— Unassigned —', ''));
      state.data.teachers.forEach(function (t) {
        var note = t.homeroomClassName && t.homeroomClassId !== cls.id ? (' [CT: ' + t.homeroomClassName + ']') : '';
        sel.appendChild(new Option(t.name + ' (' + t.emp_id + ' · ' + (t.specialty_subject || 'General') + ')' + note, t.emp_id));
      });
      sel.value = cls.class_teacher_emp_id || '';
    } else {
      document.getElementById('quickAssignTitle').textContent = 'Assign Room Number';
      document.getElementById('quickAssignSubtitle').textContent = 'Select which room is assigned to ' + cls.display_name + '.';
      document.getElementById('quickAssignLabel').textContent = 'Room';
      document.getElementById('quickAssignReplaceText').textContent = 'Reassign room from its current class if already occupied.';
      sel.appendChild(new Option('— Unassigned —', ''));
      state.data.rooms.forEach(function (r) {
        var note = r.assigned_class_name && r.assigned_class_id !== cls.id ? (' [Occupied: ' + r.assigned_class_name + ']') : ' [Vacant]';
        sel.appendChild(new Option('Room No. ' + r.room_number + (r.building ? ' · ' + r.building : '') + note, r.id));
      });
      sel.value = cls.room_id || '';
    }
    openDialog('quickAssignDialog');
  }

  async function saveQuickAssign(e) {
    e.preventDefault();
    var ctx = state.quickAssignCtx;
    if (!ctx) return;
    var val = document.getElementById('quickAssignSelect').value;
    var replaceExisting = document.getElementById('quickAssignReplace').checked;
    try {
      if (ctx.kind === 'teacher') {
        await App.api('/api/setup/classes/' + encodeURIComponent(ctx.classId) + '/class-teacher', {
          method: 'PUT',
          body: { teacherEmpId: val, replaceExisting: replaceExisting }
        });
        App.showToast('Class teacher updated for ' + ctx.className + '.');
      } else {
        await App.api('/api/setup/classes/' + encodeURIComponent(ctx.classId) + '/room', {
          method: 'PUT',
          body: { roomId: val, replaceExisting: replaceExisting }
        });
        App.showToast('Room updated for ' + ctx.className + '.');
      }
      closeDialog('quickAssignDialog');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Assignment failed.', true);
    }
  }

  // --- Class Subjects Checklist Modal ---
  function updateCsSelectedCount() {
    var cnt = document.querySelectorAll('#classSubjectsChecklist input[data-sub-check]:checked').length;
    document.getElementById('classSubjectsCountLabel').textContent = cnt + ' subject(s) selected';
  }

  function openClassSubjectsModal(cls) {
    state.editingClassSubjectsId = cls.id;
    document.getElementById('classSubjectsTitle').textContent = 'Subjects for ' + cls.display_name;
    document.getElementById('classSubjectsSubtitle').textContent = 'Check the subjects taught in ' + cls.display_name + ', set weekly periods, and optionally choose a default subject teacher.';

    var listEl = document.getElementById('classSubjectsChecklist');
    S.clearNode(listEl);
    var mappedBySub = new Map(cls.subjects.map(function (s) { return [s.subjectId, s]; }));

    state.data.subjects.forEach(function (sub) {
      var mapped = mappedBySub.get(sub.id);
      var row = S.el('div', 'flex flex-wrap items-center gap-3 p-2.5 rounded-lg border border-outline-variant/35 dark:border-slate-700 bg-surface-container-low/40 dark:bg-slate-950/60');

      var label = S.el('label', 'flex items-center gap-2 flex-1 min-w-[160px] cursor-pointer');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(mapped);
      cb.dataset.subCheck = sub.id;
      cb.className = 'rounded border-outline-variant text-primary focus:ring-primary';
      cb.addEventListener('change', updateCsSelectedCount);
      label.appendChild(cb);
      var txt = S.el('div', 'min-w-0');
      txt.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', sub.name + ' (' + sub.code + ')'));
      txt.appendChild(S.el('div', 'text-[10.5px] text-on-surface-variant dark:text-slate-400', sub.category));
      label.appendChild(txt);
      row.appendChild(label);

      var pWrap = S.el('div', 'flex items-center gap-1.5');
      pWrap.appendChild(S.el('span', 'text-[10.5px] text-on-surface-variant dark:text-slate-400', 'Periods/wk'));
      var pIn = document.createElement('input');
      pIn.type = 'number';
      pIn.min = 0;
      pIn.max = 48;
      pIn.value = String(mapped ? mapped.periodsPerWeek : 5);
      pIn.dataset.subPeriods = sub.id;
      pIn.className = 'w-14 rounded-md border border-outline-variant/50 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs tabular-nums';
      pWrap.appendChild(pIn);
      row.appendChild(pWrap);

      var tSel = document.createElement('select');
      tSel.dataset.subTeacher = sub.id;
      tSel.className = 'rounded-md border border-outline-variant/50 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] max-w-[165px]';
      tSel.appendChild(new Option('Default teacher (any)', ''));
      state.data.teachers.forEach(function (t) {
        tSel.appendChild(new Option(t.name + ' (' + t.emp_id + ')', t.emp_id));
      });
      tSel.value = mapped ? (mapped.defaultTeacherEmpId || '') : '';
      row.appendChild(tSel);

      listEl.appendChild(row);
    });

    updateCsSelectedCount();
    openDialog('classSubjectsDialog');
  }

  async function saveClassSubjects() {
    var classId = state.editingClassSubjectsId;
    if (!classId) return;
    var subjects = [];
    document.querySelectorAll('#classSubjectsChecklist input[data-sub-check]:checked').forEach(function (cb) {
      var sid = cb.dataset.subCheck;
      var pEl = document.querySelector('#classSubjectsChecklist input[data-sub-periods="' + sid + '"]');
      var tEl = document.querySelector('#classSubjectsChecklist select[data-sub-teacher="' + sid + '"]');
      subjects.push({
        subjectId: sid,
        periodsPerWeek: Number(pEl ? pEl.value : 5) || 0,
        isMandatory: true,
        defaultTeacherEmpId: tEl ? tEl.value : ''
      });
    });
    try {
      await App.api('/api/setup/classes/' + encodeURIComponent(classId) + '/subjects', {
        method: 'PUT',
        body: { subjects: subjects }
      });
      App.showToast('Saved ' + subjects.length + ' subject(s) for class.');
      closeDialog('classSubjectsDialog');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Could not save class subjects.', true);
    }
  }

  // --- Subject Modal ---
  function openSubjectModal(sub) {
    document.getElementById('subjectDialogTitle').textContent = sub ? ('Edit Subject — ' + sub.name) : 'Add New Subject';
    document.getElementById('subIdInput').value = sub ? sub.id : '';
    document.getElementById('subNameInput').value = sub ? sub.name : '';
    document.getElementById('subCodeInput').value = sub ? sub.code : '';
    document.getElementById('subCategorySelect').value = sub ? (sub.category || 'Core') : 'Core';
    document.getElementById('subDescInput').value = sub ? (sub.description || '') : '';
    openDialog('subjectDialog');
  }

  async function saveSubjectForm(e) {
    e.preventDefault();
    var id = document.getElementById('subIdInput').value;
    var payload = {
      name: document.getElementById('subNameInput').value.trim(),
      code: document.getElementById('subCodeInput').value.trim().toUpperCase(),
      category: document.getElementById('subCategorySelect').value,
      description: document.getElementById('subDescInput').value.trim()
    };
    try {
      if (id) {
        await App.api('/api/setup/subjects/' + encodeURIComponent(id), { method: 'PUT', body: payload });
        App.showToast('Subject updated.');
      } else {
        await App.api('/api/setup/subjects', { method: 'POST', body: payload });
        App.showToast('Subject created.');
      }
      closeDialog('subjectDialog');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Could not save subject.', true);
    }
  }

  async function deleteSubject(sub) {
    if (!window.confirm('Delete subject "' + sub.name + ' (' + sub.code + ')"? Subjects used in timetables, marks, or homework cannot be deleted.')) return;
    try {
      await App.api('/api/setup/subjects/' + encodeURIComponent(sub.id), { method: 'DELETE' });
      App.showToast('Subject deleted.');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Could not delete subject.', true);
    }
  }

  // --- Subject -> Classes Mapping Modal ---
  function updateScSelectedCount() {
    var cnt = document.querySelectorAll('#subjectClassesGrid input[data-cls-check]:checked').length;
    document.getElementById('subjectClassesCountLabel').textContent = cnt + ' class(es) selected';
  }

  function openSubjectClassesModal(sub) {
    state.editingSubjectClassesId = sub.id;
    document.getElementById('subjectClassesTitle').textContent = 'Assign "' + sub.name + '" to Classes';
    document.getElementById('subjectClassesSubtitle').textContent = 'Select every class where ' + sub.name + ' (' + sub.code + ') is taught.';

    var grid = document.getElementById('subjectClassesGrid');
    S.clearNode(grid);
    var mappedIds = new Set(sub.assignedClasses.map(function (c) { return c.classId; }));

    state.data.classes.forEach(function (cls) {
      var label = S.el('label', 'flex items-center gap-2 p-2.5 rounded-lg border border-outline-variant/35 dark:border-slate-700 bg-surface-container-low/40 dark:bg-slate-950/60 cursor-pointer');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = mappedIds.has(cls.id);
      cb.dataset.clsCheck = cls.id;
      cb.className = 'rounded border-outline-variant text-primary';
      cb.addEventListener('change', updateScSelectedCount);
      label.appendChild(cb);
      label.appendChild(S.el('span', 'text-xs font-semibold text-on-surface dark:text-white', cls.display_name));
      grid.appendChild(label);
    });

    updateScSelectedCount();
    openDialog('subjectClassesDialog');
  }

  async function saveSubjectClasses() {
    var subId = state.editingSubjectClassesId;
    if (!subId) return;
    var classes = [];
    document.querySelectorAll('#subjectClassesGrid input[data-cls-check]:checked').forEach(function (cb) {
      classes.push({ classId: cb.dataset.clsCheck });
    });
    try {
      await App.api('/api/setup/subjects/' + encodeURIComponent(subId) + '/classes', {
        method: 'PUT',
        body: { classes: classes }
      });
      App.showToast('Subject mapped to ' + classes.length + ' class(es).');
      closeDialog('subjectClassesDialog');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Could not map subject.', true);
    }
  }

  // --- Room Modal ---
  function openRoomModal(room) {
    document.getElementById('roomDialogTitle').textContent = room ? ('Edit Room No. ' + room.room_number) : 'Add New Room';
    document.getElementById('rmIdInput').value = room ? room.id : '';
    document.getElementById('rmNumberInput').value = room ? room.room_number : '';
    document.getElementById('rmNameInput').value = room ? (room.name || '') : '';
    document.getElementById('rmBuildingInput').value = room ? (room.building || '') : '';
    document.getElementById('rmFloorInput').value = room ? (room.floor || '') : '';
    document.getElementById('rmCapacityInput').value = room ? String(room.capacity) : '40';
    document.getElementById('rmTypeSelect').value = room ? room.room_type : 'Classroom';
    document.getElementById('rmStatusSelect').value = room ? room.status : 'Active';
    document.getElementById('rmNotesInput').value = room ? (room.notes || '') : '';
    document.getElementById('rmReplaceConflict').checked = false;

    var cSel = document.getElementById('rmAssignClassSelect');
    S.clearNode(cSel);
    cSel.appendChild(new Option('— Vacant / No Class Assigned —', ''));
    state.data.classes.forEach(function (c) {
      var note = c.room_id && (!room || c.room_id !== room.id) ? (' (currently: ' + (c.room_number ? 'Room ' + c.room_number : c.room) + ')') : '';
      cSel.appendChild(new Option(c.display_name + note, c.id));
    });
    cSel.value = room ? (room.assigned_class_id || '') : '';

    openDialog('roomDialog');
  }

  async function saveRoomForm(e) {
    e.preventDefault();
    var id = document.getElementById('rmIdInput').value;
    var payload = {
      roomNumber: document.getElementById('rmNumberInput').value.trim(),
      name: document.getElementById('rmNameInput').value.trim(),
      building: document.getElementById('rmBuildingInput').value.trim(),
      floor: document.getElementById('rmFloorInput').value.trim(),
      capacity: Number(document.getElementById('rmCapacityInput').value),
      roomType: document.getElementById('rmTypeSelect').value,
      status: document.getElementById('rmStatusSelect').value,
      notes: document.getElementById('rmNotesInput').value.trim(),
      assignClassId: document.getElementById('rmAssignClassSelect').value,
      replaceExisting: document.getElementById('rmReplaceConflict').checked
    };
    try {
      if (id) {
        await App.api('/api/setup/rooms/' + encodeURIComponent(id), { method: 'PUT', body: payload });
        App.showToast('Room updated.');
      } else {
        await App.api('/api/setup/rooms', { method: 'POST', body: payload });
        App.showToast('Room added.');
      }
      closeDialog('roomDialog');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Could not save room.', true);
    }
  }

  async function deleteRoom(room) {
    var msg = room.assigned_class_name
      ? 'Room No. ' + room.room_number + ' is assigned to ' + room.assigned_class_name + '. Unassign it and delete this room?'
      : 'Delete Room No. ' + room.room_number + '?';
    if (!window.confirm(msg)) return;
    try {
      var qs = room.assigned_class_name ? '?unassign=1' : '';
      await App.api('/api/setup/rooms/' + encodeURIComponent(room.id) + qs, { method: 'DELETE' });
      App.showToast('Room deleted.');
      await loadOverview(false);
    } catch (err) {
      App.showToast(err.message || 'Could not delete room.', true);
    }
  }

  // --- Sessions Actions ---
  async function autoGenerateSessions() {
    var breaks = [];
    var b1After = Number(document.getElementById('autoBreak1After').value) || 0;
    var b1Mins = Number(document.getElementById('autoBreak1Mins').value) || 0;
    if (b1After > 0 && b1Mins >= 5) breaks.push({ afterSession: b1After, durationMinutes: b1Mins, label: 'Short Break' });

    var b2After = Number(document.getElementById('autoLunchAfter').value) || 0;
    var b2Mins = Number(document.getElementById('autoLunchMins').value) || 0;
    if (b2After > 0 && b2Mins >= 5) breaks.push({ afterSession: b2After, durationMinutes: b2Mins, label: 'Lunch Break' });

    try {
      var res = await App.api('/api/setup/sessions/auto-generate', {
        method: 'POST',
        body: {
          startTime: document.getElementById('autoStartTime').value,
          periodMinutes: Number(document.getElementById('autoPeriodMinutes').value),
          periodCount: Number(document.getElementById('autoPeriodCount').value),
          breaks: breaks
        }
      });
      state.sessionDraft = res.slots;
      state.sessionsDirty = true;
      renderSessionsTable();
      App.showToast('Preview generated — click "Save Schedule" to apply.');
    } catch (err) {
      App.showToast(err.message || 'Failed to generate preview.', true);
    }
  }

  function addSessionRow(type) {
    var teachingCount = state.sessionDraft.filter(function (s) { return s.slotType === 'teaching'; }).length;
    if (type === 'teaching' && teachingCount >= (state.data.maxTeachingSessions || 8)) {
      App.showToast('Maximum ' + (state.data.maxTeachingSessions || 8) + ' teaching sessions supported.', true);
      return;
    }
    var last = state.sessionDraft[state.sessionDraft.length - 1];
    var start = last ? last.endTime : '09:00';
    var dur = type === 'teaching' ? 45 : 15;
    state.sessionDraft.push({
      slotType: type,
      label: type === 'teaching' ? ('Session ' + (teachingCount + 1)) : 'Break',
      startTime: start,
      endTime: minutesToHHMM((parseHHMM(start) || 540) + dur),
      durationMinutes: dur
    });
    state.sessionsDirty = true;
    renderSessionsTable();
  }

  async function saveSessions() {
    try {
      await App.api('/api/setup/sessions', {
        method: 'PUT',
        body: { slots: state.sessionDraft }
      });
      state.sessionsDirty = false;
      App.showToast('Daily session schedule saved.');
      await loadOverview(true);
    } catch (err) {
      App.showToast(err.message || 'Could not save session schedule.', true);
    }
  }

  function wireEvents() {
    ['tabBtnClasses', 'tabBtnSubjects', 'tabBtnRooms', 'tabBtnSessions'].forEach(function (id) {
      var btn = document.getElementById(id);
      btn.addEventListener('click', function () { switchTab(btn.dataset.tab); });
    });

    document.querySelectorAll('[data-close-dialog]').forEach(function (btn) {
      btn.addEventListener('click', function () { closeDialog(btn.dataset.closeDialog); });
    });

    var rerender = function () {
      if (!state.data) return;
      renderClassesTable();
      renderSubjectsGrid();
      renderRoomsTable();
    };
    document.getElementById('setupSearchInput').addEventListener('input', rerender);
    document.getElementById('setupMobileSearchInput').addEventListener('input', rerender);
    document.getElementById('classFilterSelect').addEventListener('change', renderClassesTable);
    document.getElementById('subjectCategoryFilter').addEventListener('change', renderSubjectsGrid);
    document.getElementById('roomStatusFilter').addEventListener('change', renderRoomsTable);
    document.getElementById('roomTypeFilter').addEventListener('change', renderRoomsTable);

    document.getElementById('addClassBtn').addEventListener('click', function () { openClassModal(null); });
    document.getElementById('classForm').addEventListener('submit', saveClassForm);
    document.getElementById('quickAssignForm').addEventListener('submit', saveQuickAssign);

    document.getElementById('csSelectAllBtn').addEventListener('click', function () {
      document.querySelectorAll('#classSubjectsChecklist input[data-sub-check]').forEach(function (cb) { cb.checked = true; });
      updateCsSelectedCount();
    });
    document.getElementById('csClearAllBtn').addEventListener('click', function () {
      document.querySelectorAll('#classSubjectsChecklist input[data-sub-check]').forEach(function (cb) { cb.checked = false; });
      updateCsSelectedCount();
    });
    document.getElementById('saveClassSubjectsBtn').addEventListener('click', saveClassSubjects);

    document.getElementById('addSubjectBtn').addEventListener('click', function () { openSubjectModal(null); });
    document.getElementById('subjectForm').addEventListener('submit', saveSubjectForm);

    document.getElementById('scSelectAllBtn').addEventListener('click', function () {
      document.querySelectorAll('#subjectClassesGrid input[data-cls-check]').forEach(function (cb) { cb.checked = true; });
      updateScSelectedCount();
    });
    document.getElementById('scClearAllBtn').addEventListener('click', function () {
      document.querySelectorAll('#subjectClassesGrid input[data-cls-check]').forEach(function (cb) { cb.checked = false; });
      updateScSelectedCount();
    });
    document.getElementById('saveSubjectClassesBtn').addEventListener('click', saveSubjectClasses);

    document.getElementById('addRoomBtn').addEventListener('click', function () { openRoomModal(null); });
    document.getElementById('roomForm').addEventListener('submit', saveRoomForm);

    document.getElementById('autoGenerateBtn').addEventListener('click', autoGenerateSessions);
    document.getElementById('addTeachingSlotBtn').addEventListener('click', function () { addSessionRow('teaching'); });
    document.getElementById('addBreakSlotBtn').addEventListener('click', function () { addSessionRow('break'); });
    document.getElementById('saveSessionsBtn').addEventListener('click', saveSessions);
    document.getElementById('rechainTimesBtn').addEventListener('click', function () {
      rechainDraftTimes();
      renderSessionsTable();
    });
  }

  async function init() {
    var session = await App.initProtectedPage('academics-setup', ['admin', 'staff']);
    if (!session) return;

    if (session.user.role === 'staff' && !session.user.permissions?.academic?.view) {
      App.showToast('You do not have permission to view Classes, Rooms & Subjects.', true);
      window.location.href = App.url('/staff-dashboard.html');
      return;
    }

    wireEvents();

    var hash = (window.location.hash || '').replace(/^#/, '');
    if (['classes', 'subjects', 'rooms', 'sessions'].includes(hash)) {
      switchTab(hash);
    }
    await loadOverview(true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
