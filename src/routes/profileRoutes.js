'use strict';

const { hashSecret, verifySecret, sanitizeText } = require('../security/crypto');
const { sanitizeUser, requireAuth, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');

/**
 * Screen #11: My Profile & Account Security
 * Accessible to all authenticated roles (admin, staff, teacher).
 * Strictly scoped to the logged-in user's own account & sessions.
 */
async function handleProfileRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/profile
  if (req.method === 'GET' && pathname === '/api/profile') {
    if (!requireAuth(req, res, ctx)) return true;

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user.id);
    if (!userRow) return sendJson(res, 404, { error: 'User account not found' });

    const safeUser = sanitizeUser(userRow);
    const assignedClassDetails = safeUser.assignedClasses.length > 0
      ? db.prepare(`SELECT id, display_name, room, class_teacher_emp_id FROM classes WHERE id IN (${safeUser.assignedClasses.map(() => '?').join(',')}) ORDER BY sort_order ASC`).all(...safeUser.assignedClasses)
      : [];

    const activeSessions = db.prepare(`
      SELECT id, academic_year, remember_device, expires_at, created_at
      FROM sessions
      WHERE user_id = ? AND expires_at > ?
      ORDER BY created_at DESC
    `).all(session.user.id, Date.now()).map((s) => ({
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
      WHERE actor_emp_id = ?
      ORDER BY rowid DESC
      LIMIT 15
    `).all(safeUser.empId);

    return sendJson(res, 200, {
      user: safeUser,
      assignedClassDetails,
      activeSessions,
      recentLogs
    });
  }

  // PATCH /api/profile (update own name, email, phone — never role, empId, or permissions)
  if (req.method === 'PATCH' && pathname === '/api/profile') {
    if (!requireAuth(req, res, ctx)) return true;

    const body = await readJsonBody(req);
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user.id);
    if (!userRow) return sendJson(res, 404, { error: 'User not found' });

    const name = sanitizeText(body.name !== undefined ? body.name : userRow.name, 80);
    const email = sanitizeText(body.email !== undefined ? body.email : userRow.email, 120).toLowerCase();
    const phone = sanitizeText(body.phone !== undefined ? body.phone : userRow.phone, 24);

    if (!name || !email || !email.includes('@')) {
      return sendJson(res, 400, { error: 'Valid full name and email address are required.' });
    }

    const dup = db.prepare('SELECT id FROM users WHERE LOWER(email) = ? AND id != ?').get(email, userRow.id);
    if (dup) {
      return sendJson(res, 409, { error: 'That email address is already linked to another account.' });
    }

    db.prepare('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?')
      .run(name, email, phone, userRow.id);

    const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userRow.id));
    recordAuditLog(db, req, updated, 'PROFILE_UPDATED', updated.empId, `Updated personal profile contact details`);
    return sendJson(res, 200, { user: updated });
  }

  // POST /api/profile/password (verify current password via PBKDF2, set new password, revoke other sessions)
  if (req.method === 'POST' && pathname === '/api/profile/password') {
    if (!requireAuth(req, res, ctx)) return true;

    const body = await readJsonBody(req);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');

    if (!currentPassword) {
      return sendJson(res, 400, { error: 'Current password is required.' });
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      return sendJson(res, 400, { error: 'New password must be between 8 and 128 characters.' });
    }
    if (newPassword === currentPassword) {
      return sendJson(res, 400, { error: 'New password must be different from your current password.' });
    }

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user.id);
    if (!userRow || !verifySecret(currentPassword, userRow.password_salt, userRow.password_hash)) {
      return sendJson(res, 401, { error: 'Current password is incorrect.' });
    }

    const { salt, hash } = hashSecret(newPassword);
    db.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?')
      .run(salt, hash, userRow.id);

    // Revoke all other sessions on password change
    const revoked = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?')
      .run(userRow.id, session.sessionId);

    recordAuditLog(db, req, session.user, 'PASSWORD_CHANGED', session.user.empId, `Password rotated (${revoked.changes || 0} other session(s) signed out)`);
    return sendJson(res, 200, { changed: true, revokedOtherSessions: revoked.changes || 0 });
  }

  // DELETE /api/profile/sessions (sign out all other devices/sessions except current)
  if (req.method === 'DELETE' && pathname === '/api/profile/sessions') {
    if (!requireAuth(req, res, ctx)) return true;

    const result = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?')
      .run(session.user.id, session.sessionId);
    recordAuditLog(db, req, session.user, 'SESSIONS_REVOKED', session.user.empId, `Signed out ${result.changes || 0} other active session(s)`);
    return sendJson(res, 200, { revoked: result.changes || 0 });
  }

  return false;
}

module.exports = { handleProfileRoutes };
