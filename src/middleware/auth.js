'use strict';

const { generateRandomHex, timingSafeEqualStr, verifySignedSessionId } = require('../security/crypto');
const { isRequestSecure } = require('../security/headers');
const { DEFAULT_SCHOOL_ID } = require('../db/schema');
const { getNowParts, safeJsonParse } = require('../utils/schoolTime');
const { parseCookies, sendJson, getClientIp } = require('../routes/helpers');

const SESSION_COOKIE_NAME = 'vidya_sid';

function sanitizeUser(userRow) {
  if (!userRow) return null;
  return {
    id: userRow.id,
    schoolId: userRow.school_id || DEFAULT_SCHOOL_ID,
    schoolCode: userRow.school_code || '',
    schoolName: userRow.school_name || '',
    empId: userRow.emp_id,
    name: userRow.name,
    email: userRow.email,
    phone: userRow.phone,
    designation: userRow.designation,
    role: userRow.role,
    isActivated: !!userRow.is_activated,
    active: !!userRow.active,
    permissions: safeJsonParse(userRow.permissions_json, {}),
    assignedClasses: safeJsonParse(userRow.assigned_classes_json, []),
    specialtySubject: userRow.specialty_subject || '',
    createdAt: userRow.created_at
  };
}

let sessionSweepCounter = 0;

function resolveSession(req, db, hmacSecret) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const sessionId = verifySignedSessionId(rawToken, hmacSecret);
  if (!sessionId) return null;

  if (++sessionSweepCounter % 200 === 0) {
    try { db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()); } catch {}
  }

  const row = db.prepare(`
    SELECT s.id AS session_id, s.school_id AS session_school_id, s.csrf_token, s.academic_year, s.expires_at,
           sc.code AS school_code, sc.school_name AS school_name, sc.timezone AS school_timezone,
           u.*
    FROM sessions s
    JOIN users u ON u.id = s.user_id AND u.school_id = s.school_id
    JOIN schools sc ON sc.id = s.school_id
    WHERE s.id = ?
  `).get(sessionId);

  if (!row) return null;
  if (row.expires_at < Date.now() || !row.active || !row.is_activated) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    return null;
  }

  return {
    sessionId: row.session_id,
    schoolId: row.session_school_id,
    schoolCode: row.school_code,
    schoolName: row.school_name,
    timezone: row.school_timezone || 'Asia/Kolkata',
    csrfToken: row.csrf_token,
    academicYear: row.academic_year,
    user: sanitizeUser(row)
  };
}

function verifyFetchMetadataAndOrigin(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (!isMutation) return true;

  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && !['same-origin', 'none'].includes(fetchSite)) {
    sendJson(res, 403, { error: 'Cross-site request blocked by Fetch Metadata policy' });
    return false;
  }

  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== host) {
        sendJson(res, 403, { error: 'Origin mismatch blocked' });
        return false;
      }
    } catch {
      sendJson(res, 403, { error: 'Invalid Origin header' });
      return false;
    }
  }
  return true;
}

function requireAuth(req, res, ctx, { requireCsrf = true } = {}) {
  if (!ctx.session) {
    sendJson(res, 401, { error: 'Authentication required' });
    return false;
  }
  const method = (req.method || 'GET').toUpperCase();
  if (requireCsrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const sentCsrf = String(req.headers['x-csrf-token'] || '');
    if (!sentCsrf || !timingSafeEqualStr(sentCsrf, ctx.session.csrfToken)) {
      sendJson(res, 403, { error: 'Invalid or missing CSRF token' });
      return false;
    }
  }
  return true;
}

function requireRole(res, user, allowedRoles) {
  if (!user || !allowedRoles.includes(user.role)) {
    sendJson(res, 403, { error: 'Forbidden: insufficient role privileges' });
    return false;
  }
  return true;
}

function hasPermission(user, moduleKey, actionKey) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'staff') return false;
  // Audit logs, settings, and receipt voiding are strictly Principal-only
  if (moduleKey === 'audit') return false;
  if (moduleKey === 'fees' && actionKey === 'voidReceipt') return false;
  return Boolean(user.permissions?.[moduleKey]?.[actionKey]);
}

function requirePermission(res, user, moduleKey, actionKey) {
  if (!hasPermission(user, moduleKey, actionKey)) {
    sendJson(res, 403, { error: `Forbidden: missing permission ${moduleKey}.${actionKey}` });
    return false;
  }
  return true;
}

function hasTeacherClassAccess(user, classId) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'teacher') {
    return Array.isArray(user.assignedClasses) && user.assignedClasses.includes(classId);
  }
  return false;
}

function formatAuditDate(timezone) {
  return getNowParts(timezone).ddmmyyyy;
}

function recordAuditLog(db, req, actor, action, target, details = '', schoolIdOverride = null) {
  const id = 'aud_' + generateRandomHex(8);
  const schoolId = schoolIdOverride || actor?.schoolId || actor?.school_id || DEFAULT_SCHOOL_ID;
  const empId = actor?.empId || actor?.emp_id || 'SYSTEM';
  const name = actor?.name || 'System';
  const role = actor?.role || 'system';
  const ip = getClientIp(req);
  db.prepare(`
    INSERT INTO audit_logs (id, school_id, actor_emp_id, actor_name, actor_role, action, target, details, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, schoolId, empId, name, role, action, target, details, ip, formatAuditDate());
}

function buildSessionCookie(signedToken, maxAgeSeconds, req, cookiePath = '/') {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedToken)}`,
    `Path=${cookiePath || '/'}`,
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (maxAgeSeconds != null) {
    parts.push(`Max-Age=${maxAgeSeconds}`);
  }
  if (isRequestSecure(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function buildClearSessionCookie(req, cookiePath = '/') {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    `Path=${cookiePath || '/'}`,
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isRequestSecure(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

module.exports = {
  SESSION_COOKIE_NAME,
  sanitizeUser,
  resolveSession,
  verifyFetchMetadataAndOrigin,
  requireAuth,
  requireRole,
  hasPermission,
  requirePermission,
  hasTeacherClassAccess,
  recordAuditLog,
  buildSessionCookie,
  buildClearSessionCookie
};
