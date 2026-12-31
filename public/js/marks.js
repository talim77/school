(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var workspace = null;
  var roster = [];

  function computeGrade(total, maxTotal) {
    if (total === null || total === undefined) return 'Pending';
    var pct = (total / maxTotal) * 100;
    if (pct >= 90) return 'A+';
    if (pct >= 80) return 'A';
    if (pct >= 70) return 'B+';
    if (pct >= 60) return 'B';
    if (pct >= 45) return 'C';
    if (pct >= 33) return 'D';
    return 'Fail';
  }

  function gradeBadgeClass(grade) {
    if (grade === 'A+' || grade === 'A') return 'bg-primary-container/50 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed';
    if (grade === 'B+' || grade === 'B' || grade === 'C') return 'bg-secondary-container text-on-secondary-container';
    if (grade === 'Absent' || grade === 'Fail' || grade === 'Invalid') return 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200';
    return 'bg-tertiary-container text-on-tertiary-container';
  }

  function updateKpis() {
    if (!workspace) return;
    var maxTotal = workspace.term.maxTotal;
    var maxT = workspace.term.maxTheory;
    var maxP = workspace.term.maxPractical;

    var totals = [];
    var passed = 0;
    var pending = 0;
    var highest = 0;

    roster.forEach(function (r) {
      if (r.isAbsent) return;
      var tValid = r.theoryMarks !== null && r.theoryMarks !== '' && Number.isInteger(Number(r.theoryMarks)) && Number(r.theoryMarks) >= 0 && Number(r.theoryMarks) <= maxT;
      var pValid = r.practicalMarks !== null && r.practicalMarks !== '' && Number.isInteger(Number(r.practicalMarks)) && Number(r.practicalMarks) >= 0 && Number(r.practicalMarks) <= maxP;
      if (!tValid || !pValid) {
        pending += 1;
        return;
      }
      var sum = Number(r.theoryMarks) + Number(r.practicalMarks);
      totals.push(sum);
      if (sum > highest) highest = sum;
      if ((sum / maxTotal) * 100 >= 33) passed += 1;
    });

    if (totals.length > 0) {
      var avgPct = (totals.reduce(function (a, b) { return a + b; }, 0) / totals.length / maxTotal) * 100;
      document.getElementById('kpiAvg').textContent = avgPct.toFixed(1) + '%';
      document.getElementById('kpiHighest').textContent = highest + '/' + maxTotal;
      document.getElementById('kpiPassRate').textContent = ((passed / totals.length) * 100).toFixed(1) + '%';
    } else {
      document.getElementById('kpiAvg').textContent = '—';
      document.getElementById('kpiHighest').textContent = '—';
      document.getElementById('kpiPassRate').textContent = '—';
    }
    document.getElementById('kpiPending').textContent = pending + ' Student' + (pending === 1 ? '' : 's');
  }

  function evaluateRow(r) {
    var maxT = workspace.term.maxTheory;
    var maxP = workspace.term.maxPractical;
    var maxTotal = workspace.term.maxTotal;

    if (r.isAbsent) {
      return { totalText: 'AB', grade: 'Absent', invalid: false, pending: false };
    }
    var tRaw = r.theoryMarks === null || r.theoryMarks === undefined ? '' : String(r.theoryMarks).trim();
    var pRaw = r.practicalMarks === null || r.practicalMarks === undefined ? '' : String(r.practicalMarks).trim();

    var tNum = tRaw === '' ? null : Number(tRaw);
    var pNum = pRaw === '' ? null : Number(pRaw);

    var tInvalid = tNum !== null && (!Number.isInteger(tNum) || tNum < 0 || tNum > maxT);
    var pInvalid = pNum !== null && (!Number.isInteger(pNum) || pNum < 0 || pNum > maxP);

    if (tInvalid || pInvalid) {
      return { totalText: '--', grade: 'Invalid', invalid: true, pending: false, tInvalid: tInvalid, pInvalid: pInvalid };
    }
    if (tNum === null || pNum === null) {
      return { totalText: '--', grade: 'Pending', invalid: false, pending: true };
    }
    var sum = tNum + pNum;
    return { totalText: String(sum), grade: computeGrade(sum, maxTotal), invalid: false, pending: false };
  }

  function renderTable() {
    if (!workspace) return;
    var tbody = document.getElementById('marksTableBody');
    var q = (document.getElementById('studentSearch').value || '').trim().toLowerCase();
    var editable = Boolean(workspace.editable);
    var maxT = workspace.term.maxTheory;
    var maxP = workspace.term.maxPractical;

    document.getElementById('thTheoryHeader').textContent = 'Theory (/' + maxT + ')';
    document.getElementById('thPracticalHeader').textContent = 'Practical (/' + maxP + ')';
    document.getElementById('thTotalHeader').textContent = 'Total (/' + workspace.term.maxTotal + ')';

    var wfBadge = document.getElementById('workflowBadge');
    wfBadge.textContent = workspace.workflowStatus || 'Draft';
    wfBadge.className = 'inline-flex items-center px-3 py-1.5 rounded-full text-xs font-semibold ' + (
      workspace.workflowStatus === 'Published'
        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
        : (workspace.workflowStatus === 'Submitted'
          ? 'bg-primary-container text-on-primary-container'
          : 'bg-tertiary-container text-on-tertiary-container')
    );

    document.getElementById('saveDraftBtn').disabled = !editable;
    document.getElementById('submitPublishBtn').disabled = !editable;

    var submitBtn = document.getElementById('submitPublishBtn');
    var publishBtn = document.getElementById('publishNowBtn');
    var reopenBtn = document.getElementById('reopenMarksBtn');
    var isAdmin = Boolean(workspace.isAdmin);
    var isPublished = workspace.workflowStatus === 'Published';
    if (publishBtn) {
      publishBtn.classList.toggle('hidden', !isAdmin || isPublished);
      publishBtn.disabled = isPublished;
      publishBtn.className = (!isAdmin || isPublished) ? 'hidden vos-btn-primary' : 'vos-btn-primary';
    }
    if (submitBtn) {
      // Single primary CTA rule: if Admin sees Publish Result Now, demote Submit Marks to Secondary
      submitBtn.className = (isAdmin && !isPublished) ? 'vos-btn-secondary' : 'vos-btn-primary';
    }
    if (reopenBtn) {
      reopenBtn.classList.toggle('hidden', !isAdmin || !isPublished);
      reopenBtn.className = (isAdmin && isPublished) ? 'vos-btn-secondary' : 'hidden vos-btn-secondary';
    }

    S.clearNode(tbody);
    var filtered = roster.filter(function (r) {
      return !q || r.name.toLowerCase().includes(q) || r.rollNo.toLowerCase().includes(q) || r.admNo.toLowerCase().includes(q);
    });

    if (filtered.length === 0) {
      var emptyTr = document.createElement('tr');
      var emptyTd = S.el('td', 'p-6 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No students match this filter.');
      emptyTd.colSpan = 8;
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
      updateKpis();
      return;
    }

    filtered.forEach(function (stu) {
      var state = evaluateRow(stu);
      var tr = S.el('tr', 'transition-colors ' + (state.invalid ? 'bg-rose-50/70 dark:bg-rose-950/20' : (state.pending ? 'bg-amber-50/40 dark:bg-amber-950/10' : 'hover:bg-surface-container-low/50 dark:hover:bg-slate-800/40')));
      tr.appendChild(S.el('td', 'py-3 px-4 font-mono text-xs font-semibold text-on-surface-variant dark:text-slate-400', stu.rollNo));

      var th = S.el('th', 'py-3 px-4 font-normal');
      th.scope = 'row';
      var wrap = S.el('div', 'flex items-center gap-2.5');
      var parts = stu.name.trim().split(/\s+/);
      var initials = ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'ST';
      wrap.appendChild(S.el('div', 'w-8 h-8 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold flex items-center justify-center shrink-0', initials));
      wrap.appendChild(S.el('span', 'font-semibold text-on-surface dark:text-white', stu.name));
      th.appendChild(wrap);
      tr.appendChild(th);

      // Total & Grade cells created upfront so input listeners can update them in-place without losing focus!
      var totalTd = S.el('td', 'py-3 px-4 font-bold tabular-nums ' + (state.invalid ? 'text-error' : 'text-on-surface dark:text-white'), state.totalText);
      var gradeTd = S.el('td', 'py-3 px-4');
      var gradeBadge = S.el('span', 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ' + gradeBadgeClass(state.grade), state.grade);
      gradeTd.appendChild(gradeBadge);

      function refreshRowDom() {
        var next = evaluateRow(stu);
        totalTd.textContent = next.totalText;
        totalTd.className = 'py-3 px-4 font-bold tabular-nums ' + (next.invalid ? 'text-error' : 'text-on-surface dark:text-white');
        gradeBadge.textContent = next.grade;
        gradeBadge.className = 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ' + gradeBadgeClass(next.grade);
        theoryInput.classList.toggle('border-error', Boolean(next.tInvalid));
        practicalInput.classList.toggle('border-error', Boolean(next.pInvalid));
        updateKpis();
      }

      // Theory Input
      var tdTheory = S.el('td', 'py-3 px-4');
      var theoryInput = document.createElement('input');
      theoryInput.type = 'number';
      theoryInput.min = '0';
      theoryInput.max = String(maxT);
      theoryInput.step = '1';
      theoryInput.placeholder = stu.isAbsent ? 'AB' : '--';
      theoryInput.value = !stu.isAbsent && stu.theoryMarks !== null ? String(stu.theoryMarks) : '';
      theoryInput.disabled = !editable || stu.isAbsent;
      theoryInput.setAttribute('aria-label', 'Theory marks for ' + stu.name);
      theoryInput.className = 'w-20 px-2.5 py-1.5 text-sm rounded-lg border bg-white dark:bg-slate-950 text-on-surface dark:text-white border-outline-variant/50 dark:border-slate-700 disabled:opacity-50';
      theoryInput.addEventListener('input', function () {
        stu.theoryMarks = theoryInput.value === '' ? null : Number(theoryInput.value);
        refreshRowDom();
      });
      tdTheory.appendChild(theoryInput);
      tr.appendChild(tdTheory);

      // Practical Input
      var tdPractical = S.el('td', 'py-3 px-4');
      var practicalInput = document.createElement('input');
      practicalInput.type = 'number';
      practicalInput.min = '0';
      practicalInput.max = String(maxP);
      practicalInput.step = '1';
      practicalInput.placeholder = stu.isAbsent ? 'AB' : '--';
      practicalInput.value = !stu.isAbsent && stu.practicalMarks !== null ? String(stu.practicalMarks) : '';
      practicalInput.disabled = !editable || stu.isAbsent;
      practicalInput.setAttribute('aria-label', 'Practical marks for ' + stu.name);
      practicalInput.className = 'w-20 px-2.5 py-1.5 text-sm rounded-lg border bg-white dark:bg-slate-950 text-on-surface dark:text-white border-outline-variant/50 dark:border-slate-700 disabled:opacity-50';
      practicalInput.addEventListener('input', function () {
        stu.practicalMarks = practicalInput.value === '' ? null : Number(practicalInput.value);
        refreshRowDom();
      });
      tdPractical.appendChild(practicalInput);
      tr.appendChild(tdPractical);

      // Absent Checkbox
      var tdAbsent = S.el('td', 'py-3 px-4');
      var absLabel = S.el('label', 'inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer');
      var absCb = document.createElement('input');
      absCb.type = 'checkbox';
      absCb.checked = Boolean(stu.isAbsent);
      absCb.disabled = !editable;
      absCb.className = 'rounded border-outline-variant text-error';
      absCb.addEventListener('change', function () {
        stu.isAbsent = absCb.checked;
        if (stu.isAbsent) {
          stu.theoryMarks = null;
          stu.practicalMarks = null;
          theoryInput.value = '';
          practicalInput.value = '';
        }
        theoryInput.disabled = !editable || stu.isAbsent;
        practicalInput.disabled = !editable || stu.isAbsent;
        refreshRowDom();
      });
      absLabel.appendChild(absCb);
      absLabel.appendChild(S.el('span', '', 'AB'));
      tdAbsent.appendChild(absLabel);
      tr.appendChild(tdAbsent);

      tr.appendChild(totalTd);
      tr.appendChild(gradeTd);

      // Remark Input
      var tdRemark = S.el('td', 'py-3 px-4');
      var remarkInput = document.createElement('input');
      remarkInput.type = 'text';
      remarkInput.maxLength = 140;
      remarkInput.value = stu.remark || '';
      remarkInput.disabled = !editable;
      remarkInput.placeholder = 'Add remark...';
      remarkInput.setAttribute('aria-label', 'Remark for ' + stu.name);
      remarkInput.className = 'w-full px-2.5 py-1.5 text-xs rounded-lg bg-surface-container-low dark:bg-slate-950 border border-outline-variant/40 dark:border-slate-700 text-on-surface dark:text-white';
      remarkInput.addEventListener('input', function () {
        stu.remark = remarkInput.value;
      });
      tdRemark.appendChild(remarkInput);
      tr.appendChild(tdRemark);

      tbody.appendChild(tr);
    });

    updateKpis();
  }

  function buildPayloadEntries() {
    return roster.map(function (s) {
      return {
        studentId: s.studentId,
        theoryMarks: s.isAbsent ? null : s.theoryMarks,
        practicalMarks: s.isAbsent ? null : s.practicalMarks,
        isAbsent: Boolean(s.isAbsent),
        remark: s.remark || ''
      };
    });
  }

  function hasInvalidMarks() {
    return roster.some(function (s) { return evaluateRow(s).invalid; });
  }

  async function saveMarks(submitForPublish) {
    if (!workspace) return;
    if (hasInvalidMarks()) {
      App.showToast('Fix invalid out-of-range marks before saving.', true);
      return;
    }

    var classId = document.getElementById('classSelect').value;
    var subjectId = document.getElementById('subjectSelect').value;
    var term = document.getElementById('termSelect').value;
    var payload = { classId: classId, subjectId: subjectId, term: term, entries: buildPayloadEntries() };

    if (!navigator.onLine) {
      if (submitForPublish) {
        App.showToast('Connect online to submit marks for Principal publish approval.', true);
        return;
      }
      await ODB.enqueue('marks_save', payload);
      await ODB.setCache('marks_' + App.state.academicYear + '_' + classId + '_' + subjectId + '_' + term, workspace);
      await App.updateSyncStatusPill();
      App.showToast('Offline: marks draft queued in IndexedDB for auto-sync.');
      return;
    }

    try {
      var endpoint = submitForPublish ? '/api/marks/submit' : '/api/marks/save';
      var res = await App.api(endpoint, { method: 'POST', body: payload });
      App.showToast(submitForPublish ? 'Submitted for publish.' : 'Marks draft saved (' + res.saved + ' students).');
      await loadMarks();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function publishMarksNow() {
    if (!workspace) return;
    var classId = document.getElementById('classSelect').value;
    var subjectId = document.getElementById('subjectSelect').value;
    var term = document.getElementById('termSelect').value;
    var payload = { classId: classId, subjectId: subjectId, term: term, entries: buildPayloadEntries() };
    try {
      var res = await App.api('/api/marks/publish', { method: 'POST', body: payload });
      App.showToast('Result Published! (' + res.students + ' students) — Now live on Student Result Portal.');
      await loadMarks();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function reopenMarks() {
    if (!workspace) return;
    var classId = document.getElementById('classSelect').value;
    var subjectId = document.getElementById('subjectSelect').value;
    var term = document.getElementById('termSelect').value;
    try {
      await App.api('/api/marks/reopen', { method: 'POST', body: { classId: classId, subjectId: subjectId, term: term } });
      App.showToast('Result reopened to Draft for editing.');
      await loadMarks();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  function populateSelectors(res) {
    var classSel = document.getElementById('classSelect');
    var subSel = document.getElementById('subjectSelect');
    var termSel = document.getElementById('termSelect');

    if (classSel.options.length === 0) {
      (res.classes || []).forEach(function (c) {
        var opt = S.el('option', '', c.display_name + (c.room ? ' · ' + c.room : ''));
        opt.value = c.id;
        classSel.appendChild(opt);
      });
    }
    if (res.workspace && res.workspace.classInfo) {
      classSel.value = res.workspace.classInfo.id;
    }

    // Always sync Subject dropdown to ONLY the subjects assigned to the selected class!
    var assignedSubs = res.subjects || [];
    S.clearNode(subSel);
    if (assignedSubs.length === 0) {
      var noneOpt = S.el('option', '', 'No subjects assigned');
      noneOpt.value = '';
      noneOpt.disabled = true;
      noneOpt.selected = true;
      subSel.appendChild(noneOpt);
      subSel.disabled = true;
    } else {
      subSel.disabled = false;
      assignedSubs.forEach(function (s) {
        var opt = S.el('option', '', s.name);
        opt.value = s.id;
        if (res.workspace && res.workspace.subject && res.workspace.subject.id === s.id) opt.selected = true;
        subSel.appendChild(opt);
      });
    }

    if (termSel.options.length === 0) {
      (res.terms || []).forEach(function (t) {
        var opt = S.el('option', '', t.label);
        opt.value = t.code;
        termSel.appendChild(opt);
      });
    }
  }

  async function loadMarks() {
    var classId = document.getElementById('classSelect').value;
    var subjectId = document.getElementById('subjectSelect').value;
    var term = document.getElementById('termSelect').value;

    var qs = [];
    if (classId) qs.push('classId=' + encodeURIComponent(classId));
    if (subjectId) qs.push('subjectId=' + encodeURIComponent(subjectId));
    if (term) qs.push('term=' + encodeURIComponent(term));
    var url = '/api/marks' + (qs.length ? '?' + qs.join('&') : '');

    var cacheKey = 'marks_' + App.state.academicYear + '_' + (classId || 'def') + '_' + (subjectId || 'def') + '_' + (term || 'Mid-Term');

    try {
      var res = await App.api(url);
      populateSelectors(res);
      workspace = res.workspace;
      roster = workspace ? (workspace.roster || []) : [];
      if (workspace) {
        var exactKey = 'marks_' + App.state.academicYear + '_' + workspace.classInfo.id + '_' + workspace.subject.id + '_' + workspace.term.code;
        await ODB.setCache(exactKey, workspace);
        await ODB.setCache(cacheKey, workspace);
      }
    } catch (err) {
      if (!navigator.onLine) {
        var cached = await ODB.getCache(cacheKey);
        if (cached) {
          workspace = cached;
          roster = workspace.roster || [];
          App.showToast('Offline mode: loaded cached marks draft.');
        } else {
          App.showToast('Offline and no cached marks for this selection.', true);
          return;
        }
      } else {
        App.showToast(err.message, true);
        return;
      }
    }

    if (workspace) {
      document.getElementById('sidebarClassName').textContent = workspace.classInfo.display_name + ' · ' + workspace.subject.name;
    }
    renderTable();
  }

  async function init() {
    var session = await App.initProtectedPage('marks', ['teacher', 'admin']);
    if (!session) return;

    document.getElementById('classSelect').addEventListener('change', function () {
      // Clear subject selection so backend picks a valid subject assigned to the new class
      var subSel = document.getElementById('subjectSelect');
      S.clearNode(subSel);
      loadMarks();
    });
    document.getElementById('subjectSelect').addEventListener('change', loadMarks);
    document.getElementById('termSelect').addEventListener('change', loadMarks);
    document.getElementById('studentSearch').addEventListener('input', renderTable);
    document.getElementById('saveDraftBtn').addEventListener('click', function () { saveMarks(false); });
    document.getElementById('submitPublishBtn').addEventListener('click', function () { saveMarks(true); });
    var publishBtn = document.getElementById('publishNowBtn');
    if (publishBtn) publishBtn.addEventListener('click', publishMarksNow);
    var reopenBtn = document.getElementById('reopenMarksBtn');
    if (reopenBtn) reopenBtn.addEventListener('click', reopenMarks);

    window.addEventListener('vidyaos:synced', loadMarks);
    await loadMarks();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
