(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  function renderSettings(data) {
    var prof = data.schoolProfile || {};
    document.getElementById('setSchoolName').value = prof.school_name || '';
    document.getElementById('setAffiliation').value = prof.affiliation || '';
    document.getElementById('setCutoffHour').value = String(prof.attendance_cutoff_hour ?? 18);

    // Academic Years
    var ayList = document.getElementById('academicYearsList');
    S.clearNode(ayList);
    (data.academicYears || []).forEach(function (y) {
      var row = S.el('div', 'flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-surface-container-low dark:bg-slate-950 border border-outline-variant/30 dark:border-slate-800');
      var left = S.el('div', 'min-w-0');
      left.appendChild(S.el('div', 'text-xs font-bold font-mono text-on-surface dark:text-white', y.code));
      left.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400 truncate', y.label));
      row.appendChild(left);

      if (y.is_active) {
        row.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200', 'Active'));
      } else {
        var btn = S.el('button', 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-white dark:bg-slate-900 border border-outline-variant/50 dark:border-slate-700 hover:bg-primary hover:text-white transition-colors', 'Set Active');
        btn.type = 'button';
        btn.addEventListener('click', async function () {
          try {
            await App.api('/api/settings/academic-year', {
              method: 'POST',
              body: { code: y.code, label: y.label, setActive: true }
            });
            App.showToast('Academic Year ' + y.code + ' marked active.');
            await loadSettings();
          } catch (err) {
            App.showToast(err.message, true);
          }
        });
        row.appendChild(btn);
      }
      ayList.appendChild(row);
    });

    // System Modules
    var modGrid = document.getElementById('modulesGrid');
    S.clearNode(modGrid);
    (data.modules || []).forEach(function (m) {
      var card = S.el('div', 'p-4 rounded-xl bg-surface-container-low/60 dark:bg-slate-950 border border-outline-variant/40 dark:border-slate-800 flex flex-col justify-between gap-3');
      var top = S.el('div', 'space-y-1.5');
      var head = S.el('div', 'flex items-center justify-between gap-2');
      head.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ' + (m.phase === 'Phase 1' ? 'bg-primary-container text-on-primary-container dark:bg-primary/40 dark:text-primary-fixed' : 'bg-secondary-container text-on-secondary-container dark:bg-slate-800 dark:text-slate-300'), m.phase + ' · ' + m.category));

      var toggleBtn = S.el('button', 'px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ' + (m.enabled ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'), m.enabled ? 'Enabled' : 'Disabled');
      toggleBtn.type = 'button';
      toggleBtn.setAttribute('aria-pressed', String(m.enabled));
      toggleBtn.addEventListener('click', async function () {
        try {
          await App.api('/api/settings/modules', {
            method: 'PUT',
            body: { key: m.key, enabled: !m.enabled }
          });
          App.showToast(m.label + ' ' + (!m.enabled ? 'enabled' : 'disabled') + '.');
          await loadSettings();
        } catch (err) {
          App.showToast(err.message, true);
        }
      });
      head.appendChild(toggleBtn);
      top.appendChild(head);
      top.appendChild(S.el('h3', 'text-sm font-bold text-on-surface dark:text-white', m.label));
      top.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', m.description));
      card.appendChild(top);
      modGrid.appendChild(card);
    });

    // Fee Policy
    var feeList = document.getElementById('feePolicyList');
    S.clearNode(feeList);
    (data.feeStages || []).forEach(function (st) {
      var row = S.el('div', 'py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1');
      row.appendChild(S.el('span', 'font-semibold text-on-surface dark:text-white', st.stage));
      var summary = (st.items || []).map(function (i) {
        return i.head + ': ' + S.formatINR(i.amount);
      }).join(' · ');
      row.appendChild(S.el('span', 'text-on-surface-variant dark:text-slate-400 tabular-nums', summary));
      feeList.appendChild(row);
    });

    // Security Posture
    var sec = data.securityPosture || {};
    var secList = document.getElementById('securityPostureList');
    S.clearNode(secList);
    [
      ['Password Hashing', sec.passwordHashing],
      ['Session Integrity', sec.sessionSigning],
      ['Content Security Policy', sec.cspPolicy],
      ['Database Immutability', (sec.immutableTriggers || []).join(' & ')]
    ].forEach(function (pair) {
      var item = S.el('div', 'p-3 rounded-lg bg-surface-container-low dark:bg-slate-950 border border-outline-variant/30 dark:border-slate-800');
      item.appendChild(S.el('div', 'text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant dark:text-slate-400', pair[0]));
      item.appendChild(S.el('div', 'font-mono text-xs text-on-surface dark:text-slate-200 mt-0.5 break-all', pair[1] || ''));
      secList.appendChild(item);
    });
  }

  async function loadSettings() {
    try {
      var data = await App.api('/api/settings');
      renderSettings(data);
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function boot() {
    var state = await App.initProtectedPage('settings', ['admin']);
    if (!state) return;

    document.getElementById('schoolProfileForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var btn = document.getElementById('saveSchoolBtn');
      btn.disabled = true;
      try {
        var res = await App.api('/api/settings/school', {
          method: 'PUT',
          body: {
            schoolName: document.getElementById('setSchoolName').value.trim(),
            affiliation: document.getElementById('setAffiliation').value.trim(),
            attendanceCutoffHour: Number(document.getElementById('setCutoffHour').value)
          }
        });
        document.getElementById('sidebarSchoolName').textContent = res.schoolProfile.school_name;
        App.showToast('School institutional settings updated.');
      } catch (err) {
        App.showToast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('addAcademicYearForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var submitBtn = e.target.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      try {
        await App.api('/api/settings/academic-year', {
          method: 'POST',
          body: {
            code: document.getElementById('newAyCode').value.trim(),
            label: document.getElementById('newAyLabel').value.trim(),
            setActive: false
          }
        });
        document.getElementById('addAcademicYearForm').reset();
        App.showToast('Academic year added.');
        await loadSettings();
      } catch (err) {
        App.showToast(err.message, true);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    await loadSettings();
  }

  boot();
})();
