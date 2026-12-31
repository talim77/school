(function () {
  'use strict';

  var S = window.VidyaSecurity;
  var BASE_PATH = '';
  try {
    var currentScript = document.currentScript;
    if (currentScript && currentScript.src) {
      BASE_PATH = new URL(currentScript.src).pathname.replace(/\/js\/result\.js$/, '');
    }
  } catch (e) {}

  function appUrl(path) {
    return BASE_PATH + (path.startsWith('/') ? path : '/' + path);
  }

  function showStatus(msg, tone) {
    var el = document.getElementById('resultStatus');
    el.textContent = msg;
    el.className = 'rounded-xl border px-4 py-3 text-sm font-medium ' + (
      tone === 'error'
        ? 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/40 dark:border-rose-800 dark:text-rose-200'
        : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-200'
    );
  }

  function hideStatus() {
    var el = document.getElementById('resultStatus');
    el.classList.add('hidden');
  }

  function gradeClass(grade) {
    if (grade === 'A+' || grade === 'A') return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200';
    if (grade === 'B+' || grade === 'B' || grade === 'C') return 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200';
    if (grade === 'Fail' || grade === 'Absent') return 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200';
    return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
  }

  function renderMarksheet(data) {
    var container = document.getElementById('resultContainer');
    var out = document.getElementById('marksheetOutput');
    S.clearNode(out);

    data.termResults.forEach(function (tr) {
      var card = S.el('article', 'bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-outline-variant/40 dark:border-slate-800 overflow-hidden');

      // School + Term Header
      var head = S.el('div', 'bg-on-primary-fixed dark:bg-slate-950 text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3');
      var headLeft = S.el('div');
      headLeft.appendChild(S.el('h3', 'text-lg font-bold font-headline', data.school.name));
      headLeft.appendChild(S.el('p', 'text-xs text-indigo-200', (data.school.affiliation ? data.school.affiliation + ' · ' : '') + 'Session ' + data.student.academicYear));
      var headRight = S.el('div', 'text-right');
      headRight.appendChild(S.el('span', 'inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-white/15 text-white', tr.term + ' Result'));
      head.appendChild(headLeft);
      head.appendChild(headRight);
      card.appendChild(head);

      // Student Info Grid
      var info = S.el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-3 px-6 py-4 bg-surface-container-low/60 dark:bg-slate-950/40 border-b border-outline-variant/30 dark:border-slate-800 text-sm');
      [
        ['Student Name', data.student.name],
        ['Student / Adm No', data.student.admNo],
        ['Class & Roll No', data.student.className + ' · Roll ' + data.student.rollNo],
        ["Father's Name", data.student.fatherName || '—']
      ].forEach(function (pair) {
        var box = S.el('div');
        box.appendChild(S.el('div', 'text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant dark:text-slate-400', pair[0]));
        box.appendChild(S.el('div', 'font-semibold text-on-surface dark:text-white mt-0.5', pair[1]));
        info.appendChild(box);
      });
      card.appendChild(info);

      // Subjects Table
      var wrap = S.el('div', 'overflow-x-auto');
      var table = S.el('table', 'w-full text-left border-collapse text-sm');
      var thead = S.el('thead');
      var hrow = S.el('tr', 'border-b border-outline-variant/40 dark:border-slate-800 text-xs font-semibold uppercase tracking-wider text-on-surface-variant dark:text-slate-400 bg-surface-container-low/30 dark:bg-slate-900');
      ['Subject', 'Theory', 'Practical', 'Total', 'Grade', 'Remark'].forEach(function (h) {
        hrow.appendChild(S.el('th', 'py-3 px-5', h));
      });
      thead.appendChild(hrow);
      table.appendChild(thead);

      var tbody = S.el('tbody', 'divide-y divide-outline-variant/25 dark:divide-slate-800');
      tr.subjects.forEach(function (sub) {
        var row = S.el('tr');
        row.appendChild(S.el('td', 'py-3 px-5 font-semibold text-on-surface dark:text-white', sub.subjectName));
        row.appendChild(S.el('td', 'py-3 px-5 tabular-nums', sub.isAbsent ? 'AB' : (sub.theoryMarks !== null ? sub.theoryMarks + ' / ' + sub.maxTheory : '—')));
        row.appendChild(S.el('td', 'py-3 px-5 tabular-nums', sub.isAbsent ? 'AB' : (sub.practicalMarks !== null ? sub.practicalMarks + ' / ' + sub.maxPractical : '—')));
        row.appendChild(S.el('td', 'py-3 px-5 font-bold tabular-nums', sub.isAbsent ? 'AB' : (sub.total !== null ? sub.total + ' / ' + sub.maxTotal : '—')));
        var gradeTd = S.el('td', 'py-3 px-5');
        gradeTd.appendChild(S.el('span', 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ' + gradeClass(sub.grade), sub.grade));
        row.appendChild(gradeTd);
        row.appendChild(S.el('td', 'py-3 px-5 text-xs text-on-surface-variant dark:text-slate-400', sub.remark || '—'));
        tbody.appendChild(row);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
      card.appendChild(wrap);

      // Summary Footer
      var foot = S.el('div', 'px-6 py-4 bg-surface-container-low/60 dark:bg-slate-950/40 border-t border-outline-variant/30 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4');
      var stats = S.el('div', 'flex flex-wrap items-center gap-6 text-sm');
      [
        ['Total Marks', tr.totalObtained + ' / ' + tr.totalMax],
        ['Percentage', tr.percentage.toFixed(2) + '%'],
        ['Overall Grade', tr.overallGrade]
      ].forEach(function (pair) {
        var st = S.el('div');
        st.appendChild(S.el('span', 'text-xs text-on-surface-variant dark:text-slate-400 mr-1.5', pair[0] + ':'));
        st.appendChild(S.el('span', 'font-bold font-headline text-on-surface dark:text-white tabular-nums', pair[1]));
        stats.appendChild(st);
      });
      foot.appendChild(stats);

      var statusBadge = S.el(
        'span',
        'inline-flex items-center px-3.5 py-1 rounded-full text-xs font-extrabold tracking-wide ' + (
          tr.resultStatus === 'PASS'
            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-200'
            : 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-200'
        ),
        'RESULT: ' + tr.resultStatus
      );
      foot.appendChild(statusBadge);
      card.appendChild(foot);

      out.appendChild(card);
    });

    container.classList.remove('hidden');
  }

  async function lookupResult(admNo, term, sessionCode, schoolCode) {
    hideStatus();
    document.getElementById('resultContainer').classList.add('hidden');
    var btn = document.getElementById('searchBtn');
    btn.disabled = true;
    btn.textContent = 'Checking...';

    try {
      var qs = 'admNo=' + encodeURIComponent(admNo)
        + '&term=' + encodeURIComponent(term || 'ALL')
        + '&academicYear=' + encodeURIComponent(sessionCode || '');
      if (schoolCode) qs += '&schoolCode=' + encodeURIComponent(schoolCode);

      var res = await fetch(appUrl('/api/public/result?' + qs), { credentials: 'same-origin' });
      var data = {};
      try { data = await res.json(); } catch (e) {}

      if (!res.ok) {
        showStatus(data.error || 'Could not fetch result.', 'error');
        return;
      }

      if (!data.published) {
        showStatus(data.student.name + ' (' + data.student.admNo + '): ' + (data.message || 'Result not published yet.'), 'warn');
        return;
      }

      renderMarksheet(data);
    } catch (err) {
      showStatus('Network error while checking result. Please try again.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Get Result';
    }
  }

  async function init() {
    try {
      var metaRes = await fetch(appUrl('/api/public/result/meta'), { credentials: 'same-origin' });
      var meta = await metaRes.json();
      if (meta.schoolName) {
        document.getElementById('portalSchoolName').textContent = meta.schoolName;
      }
      var termSel = document.getElementById('termSelect');
      (meta.terms || []).forEach(function (t) {
        var opt = S.el('option', '', t.code);
        opt.value = t.code;
        termSel.appendChild(opt);
      });
      var sesSel = document.getElementById('sessionSelect');
      (meta.academicYears || []).forEach(function (y) {
        var opt = S.el('option', '', y.code);
        opt.value = y.code;
        if (y.code === meta.activeAcademicYear) opt.selected = true;
        sesSel.appendChild(opt);
      });
      if (meta.schoolsCount > 1) {
        document.getElementById('schoolCodeRow').classList.remove('hidden');
      }
    } catch (e) {}

    document.getElementById('resultSearchForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var admNo = (document.getElementById('admNoInput').value || '').trim().toUpperCase();
      var term = document.getElementById('termSelect').value;
      var ses = document.getElementById('sessionSelect').value;
      var sc = (document.getElementById('schoolCodeInput').value || '').trim();
      if (!admNo) return;
      lookupResult(admNo, term, ses, sc);
    });

    document.getElementById('printBtn').addEventListener('click', function () {
      window.print();
    });

    // Allow deep-linking via ?admNo=ADM-2026-001
    var params = new URLSearchParams(window.location.search);
    var prefill = (params.get('admNo') || params.get('studentId') || '').trim();
    if (prefill) {
      document.getElementById('admNoInput').value = prefill.toUpperCase();
      lookupResult(prefill.toUpperCase(), params.get('term') || 'ALL', params.get('academicYear') || '', params.get('schoolCode') || '');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
