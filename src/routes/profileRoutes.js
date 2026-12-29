'use strict';

const { hashSecretAsync, verifySecretAsync, sanitizeText } = require('../security/crypto');
const { sanitizeUser, requireAuth, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { runInTransaction } = require('../utils/schoolTime');

async function handleProfileRoutes(req, res, pathname, ctx) {
  const { db, session, rateLimiter } = ctx;

  // GET /api/profile
  if (req.method === 'GET' && pathname === '/api/profile') {
    if (!requireAuth(req, res, ctx)) return true;
    const schoolId = session.schoolId;

    const userRow = db.prepare(`
      SELECT u.*, sc.code AS school_code, sc.school_name AS school_name
      FROM users u JOIN schools sc ON sc.id = u.school_id
      WHERE u.id = ? AND u.school_id = ?
    `).get(session.user.id, schoolId);
    if (!userRow) return sendJson(res, 404, { error: 'User account not found' });

    const safeUser = sanitizeUser(userRow);
    const assignedClassDetails = safeUser.assignedClasses.length > 0
      ? db.prepare(`SELECT id, display_name, room, class_teacher_emp_id FROM classes WHERE school_id = ? AND id IN (${safeUser.assignedClasses.map(() => '?').join(',')}) ORDER BY sort_order ASC`).all(schoolId, ...safeUser.assignedClasses)
      : [];

    const activeSessions = db.prepare(`
      SELECT id, academic_year, remember_device, expires_at, created_at
      FROM sessions
      WHERE user_id = ? AND school_id = ? AND expires_at > ?
      ORDER BY created_at DESC
    `).all(session.user.id, schoolId, Date.now()).map((s) => ({
      tokenHint: s.id.slice(0, 6) + '••••' + s.id.slice(-4),
      academicYear: s.academic_year,
      rememberDevice: !!s.remember_device,
      expiresAt: s.expires_at,
      createdAt: s.created_at,
      isCurrent: s.id === session.sessionId
    }));

    const recentLogs = db.prepare(`
      SELECT id, action, target, details, ip, created_at
      FROM audit_logs
      WHERE school_id = ? AND actor_emp_id = ?
      ORDER BY rowid DESC
      LIMIT 15
    `).all(schoolId, safeUser.empId);

    return sendJson(res, 200, {
      user: safeUser,
      assignedClassDetails,
      activeSessions,
      recentLogs
    });
  }

  // PATCH /api/profile
  if (req.method === 'PATCH' && pathname === '/api/profile') {
    if (!requireAuth(req, res, ctx)) return true;
    const schoolId = session.schoolId;

    const body = await readJsonBody(req);
    let updated;
    try {
      updated = runInTransaction(db, () => {
        const userRow = db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(session.user.id, schoolId);
        if (!userRow) throw Object.assign(new Error('User not found'), { statusCode: 404 });

        const name = sanitizeText(body.name !== undefined ? body.name : userRow.name, 80);
        const email = sanitizeText(body.email !== undefined ? body.email : userRow.email, 120).toLowerCase();
        const phone = sanitizeText(body.phone !== undefined ? body.phone : userRow.phone, 24);

        if (!name || !email || !email.includes('@')) {
          throw Object.assign(new Error('Valid full name and email address are required.'), { statusCode: 400 });
        }

        const dup = db.prepare('SELECT id FROM users WHERE school_id = ? AND LOWER(email) = ? AND id != ?').get(schoolId, email, userRow.id);
        if (dup) {
          throw Object.assign(new Error('That email address is already linked to another account in your school.'), { statusCode: 409 });
        }

        db.prepare('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ? AND school_id = ?')
          .run(name, email, phone, userRow.id, schoolId);

        const refreshed = db.prepare(`
          SELECT u.*, sc.code AS school_code, sc.school_name AS school_name
          FROM users u JOIN schools sc ON sc.id = u.school_id
          WHERE u.id = ? AND u.school_id = ?
        `).get(userRow.id, schoolId);
        const safe = sanitizeUser(refreshed);
        recordAuditLog(db, req, safe, 'PROFILE_UPDATED', safe.empId, 'Updated personal profile contact details', schoolId);
        return safe;
      }, { immediate: true });
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE constraint failed')) {
        return sendJson(res, 409, { error: 'That email address is already linked to another account.' });
      }
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Profile update failed' });
    }

    return sendJson(res, 200, { user: updated });
  }

  // POST /api/profile/password (with brute-force lockout + async PBKDF2)
  if (req.method === 'POST' && pathname === '/api/profile/password') {
    if (!requireAuth(req, res, ctx)) return true;
    const schoolId = session.schoolId;

    const lockKey = `pwchange:${schoolId}:${session.user.id}`;
    const lock = rateLimiter.checkLoginLockout(lockKey);
    if (lock.locked) {
      res.setHeader('Retry-After', String(lock.waitSec));
      return sendJson(res, 429, { error: `Too many wrong password attempts. Try again in ${lock.waitSec}s.` });
    }

    const body = await readJsonBody(req);
    const currentPassword = String(body.currentPassword ?? '');
    const newPassword = String(body.newPassword ?? '');

    if (!currentPassword) {
      return sendJson(res, 400, { error: 'Current password is required.' });
    }
    if (newPassword.trim().length < 8 || newPassword.length < 8 || newPassword.length > 128) {
      return sendJson(res, 400, { error: 'New password must be between 8 and 128 characters (not blank spaces).' });
    }
    if (newPassword === currentPassword) {
      return sendJson(res, 400, { error: 'New password must be different from your current password.' });
    }

    const userRow = db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(session.user.id, schoolId);
    const ok = userRow && await verifySecretAsync(currentPassword, userRow.password_salt, userRow.password_hash);
    if (!ok) {
      const fail = rateLimiter.recordLoginFailure(lockKey);
      if (fail.locked) {
        res.setHeader('Retry-After', String(fail.waitSec));
        return sendJson(res, 429, { error: `Locked for ${fail.waitSec}s due to repeated wrong current passwords.` });
      }
      return sendJson(res, 401, { error: `Current password is incorrect (${fail.attemptsLeft} attempts left).` });
    }

    rateLimiter.clearLoginFailures(lockKey);
    const { salt, hash } = await hashSecretAsync(newPassword);

    const revokedCount = runInTransaction(db, () => {
      db.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ? AND school_id = ?')
        .run(salt, hash, userRow.id, schoolId);
      const revoked = db.prepare('DELETE FROM sessions WHERE user_id = ? AND school_id = ? AND id != ?')
        .run(userRow.id, schoolId, session.sessionId);
      recordAuditLog(db, req, session.user, 'PASSWORD_CHANGED', session.user.empId, `Password rotated (${revoked.changes || 0} other session(s) signed out)`, schoolId);
      return revoked.changes || 0;
    });

    return sendJson(res, 200, { changed: true, revokedOtherSessions: revokedCount });
  }

  // DELETE /api/profile/sessions
  if (req.method === 'DELETE' && pathname === '/api/profile/sessions') {
    if (!requireAuth(req, res, ctx)) return true;
    const schoolId = session.schoolId;

    const result = db.prepare('DELETE FROM sessions WHERE user_id = ? AND school_id = ? AND id != ?')
      .run(session.user.id, schoolId, session.sessionId);
    recordAuditLog(db, req, session.user, 'SESSIONS_REVOKED', session.user.empId, `Signed out ${result.changes || 0} other active session(s)`, schoolId);
    return sendJson(res, 200, { revoked: result.changes || 0 });
  }

  return false;
}

module.exports = { handleProfileRoutes };
