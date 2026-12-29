(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  function renderProfile(data) {
    var user = data.user;
    if (!user) return;

    var parts = (user.name || 'U').trim().split(/\s+/);
    var initials = ((parts[0] && parts[0][0]) || '') + ((parts[1] && parts[1][0]) || '');
    document.getElementById('profileAvatar').textContent = (initials || 'U').toUpperCase();
    document.getElementById('profileDisplayName').textContent = user.name;
    document.getElementById('profileRolePill').textContent =
      user.role === 'admin' ? 'Principal (Admin)' : (user.role === 'staff' ? 'Office Staff' : 'Faculty Teacher');
    document.getElementById('profileStatusPill').textContent = user.active ? 'Active & Verified' : 'Inactive';
    document.getElementById('profileEmpIdStat').textContent = user.empId;
    document.getElementById('profileSessionCountStat').textContent = String((data.activeSessions || []).length);
    document.getElementById('profileMetaLine').textContent =
      (user.designation || user.role) + ' · ' + user.email + (user.specialtySubject ? ' · Specialty: ' + user.specialtySubject : '');

    var badges = document.getElementById('profileScopeBadges');
    S.clearNode(badges);
    if (user.role === 'admin') {
      badges.appendChild(S.el('span', 'px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200', 'Full Institutional Authority'));
    } else if (user.role === 'teacher') {
      (data.assignedClassDetails || []).forEach(function (c) {
        badges.appendChild(S.el('span', 'px-2 py-0.5 rounded-md text-[11px] font-semibold bg-surface-container dark:bg-slate-800 text-on-surface dark:text-slate-200', c.display_name));
      });
    } else if (user.role === 'staff') {
      var perms = user.permissions || {};
      Object.keys(perms).forEach(function (mod) {
        var modObj = perms[mod] || {};
        var allowed = Object.keys(modObj).filter(function (k) { return modObj[k]; });
        if (allowed.length) {
          badges.appendChild(S.el('span', 'px-2 py-0.5 rounded-md text-[11px] font-semibold bg-surface-container dark:bg-slate-800 text-on-surface dark:text-slate-200', mod + ': ' + allowed.join(', ')));
        }
      });
    }

    document.getElementById('profName').value = user.name || '';
    document.getElementById('profEmail').value = user.email || '';
    document.getElementById('profPhone').value = user.phone || '';
    document.getElementById('profEmpId').value = user.empId || '';
    document.getElementById('profDesignation').value = user.designation || '';

    var tbody = document.getElementById('sessionsTableBody');
    S.clearNode(tbody);
    (data.activeSessions || []).forEach(function (sess) {
      var tr = S.el('tr', '');
      var th = S.el('th', 'py-2.5 px-4 font-mono text-on-surface dark:text-white', sess.tokenHint);
      th.scope = 'row';
      tr.appendChild(th);
      tr.appendChild(S.el('td', 'py-2.5 px-3 text-on-surface-variant dark:text-slate-300', 'AY ' + sess.academicYear));
      tr.appendChild(S.el('td', 'py-2.5 px-3 text-on-surface-variant dark:text-slate-400', sess.rememberDevice ? '14-Day Trusted Device' : '12-Hour Session'));
      var statusTd = S.el('td', 'py-2.5 px-4 text-right');
      statusTd.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[11px] font-semibold ' + (sess.isCurrent ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200' : 'bg-surface-container dark:bg-slate-800 text-on-surface-variant dark:text-slate-300'), sess.isCurrent ? 'Current Browser' : 'Active'));
      tr.appendChild(statusTd);
      tbody.appendChild(tr);
    });

    var feed = document.getElementById('myAuditFeed');
    S.clearNode(feed);
    if (!data.recentLogs || data.recentLogs.length === 0) {
      feed.appendChild(S.el('div', 'p-4 text-xs text-on-surface-variant dark:text-slate-400', 'No recent security or audit events recorded yet.'));
    } else {
      data.recentLogs.forEach(function (log) {
        var row = S.el('div', 'px-4 py-3 flex items-start justify-between gap-3');
        var left = S.el('div', 'min-w-0');
        left.appendChild(S.el('div', 'text-xs font-semibold text-on-surface dark:text-white', log.action + ' · ' + log.target));
        left.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400 truncate', log.details || ''));
        row.appendChild(left);
        row.appendChild(S.el('span', 'text-[11px] font-mono text-on-surface-variant dark:text-slate-400 shrink-0', log.created_at));
        feed.appendChild(row);
      });
    }
  }

  async function loadProfile() {
    try {
      var data = await App.api('/api/profile');
      renderProfile(data);
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function boot() {
    var state = await App.initProtectedPage('profile', ['admin', 'staff', 'teacher']);
    if (!state) return;

    document.querySelectorAll('[data-toggle-pw]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var input = document.getElementById(btn.getAttribute('data-toggle-pw'));
        if (!input) return;
        var nextShow = input.type === 'password';
        input.type = nextShow ? 'text' : 'password';
        btn.setAttribute('aria-pressed', String(nextShow));
        btn.textContent = nextShow ? 'Hide' : 'Show';
      });
    });

    document.getElementById('profileContactForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var btn = document.getElementById('saveProfileBtn');
      btn.disabled = true;
      try {
        var res = await App.api('/api/profile', {
          method: 'PATCH',
          body: {
            name: document.getElementById('profName').value.trim(),
            email: document.getElementById('profEmail').value.trim(),
            phone: document.getElementById('profPhone').value.trim()
          }
        });
        document.getElementById('topUserName').textContent = res.user.name;
        App.state.user.name = res.user.name;
        var initialsEl = document.getElementById('topUserInitials');
        if (initialsEl) {
          initialsEl.textContent = res.user.name.split(/\s+/).map(function (w) { return w[0] || ''; }).join('').slice(0, 2).toUpperCase();
        }
        App.showToast('Profile contact information updated.');
        await loadProfile();
      } catch (err) {
        App.showToast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('changePasswordForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var curr = document.getElementById('currPassword').value;
      var nextPw = document.getElementById('newPassword').value;
      var confirmPw = document.getElementById('confirmPassword').value;
      if (nextPw !== confirmPw) {
        App.showToast('New password and confirmation do not match.', true);
        document.getElementById('confirmPassword').focus();
        return;
      }
      var btn = document.getElementById('changePasswordBtn');
      btn.disabled = true;
      try {
        var res = await App.api('/api/profile/password', {
          method: 'POST',
          body: { currentPassword: curr, newPassword: nextPw }
        });
        document.getElementById('changePasswordForm').reset();
        App.showToast('Password updated. Signed out ' + (res.revokedOtherSessions || 0) + ' other session(s).');
        await loadProfile();
      } catch (err) {
        App.showToast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('revokeOtherSessionsBtn').addEventListener('click', async function () {
      try {
        var res = await App.api('/api/profile/sessions', { method: 'DELETE' });
        App.showToast('Signed out ' + (res.revoked || 0) + ' other device session(s).');
        await loadProfile();
      } catch (err) {
        App.showToast(err.message, true);
      }
    });

    await loadProfile();
  }

  boot();
})();
