'use strict';

const {
  generateRandomHex,
  generateRandomToken,
  hashSecret,
  verifySecret,
  signSessionId,
  sanitizeText
} = require('../security/crypto');
const {
  SESSION_COOKIE_NAME,
  sanitizeUser,
  requireAuth,
  recordAuditLog,
  buildSessionCookie
} = require('../middleware/auth');
const { sendJson, readJsonBody, getClientIp } = require('./helpers');

function createSessionForUser(db, req, res, hmacSecret, userRow, academicYear, rememberDevice, cookiePath = '/') {
  const sessionId = generateRandomToken(24);
  const csrfToken = generateRandomToken(24);
  const ttlMs = rememberDevice ? 14 * 24 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000;
  const expiresAt = Date.now() + ttlMs;

  db.prepare(`
    INSERT INTO sessions (id, user_id, csrf_token, academic_year, remember_device, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(sessionId, userRow.id, csrfToken, academicYear || '2026-27', rememberDevice ? 1 : 0, expiresAt, new Date().toISOString());

  const signed = signSessionId(sessionId, hmacSecret);
  res.setHeader('Set-Cookie', buildSessionCookie(signed, rememberDevice ? 14 * 24 * 3600 : null, req, cookiePath));

  return { csrfToken, academicYear: academicYear || '2026-27' };
}

function getLandingRouteForUser(user) {
  if (!user) return '/login.html';
  if (user.role === 'admin') return '/dashboard.html';
  if (user.role === 'staff') {
    if (user.permissions?.fees?.view) return '/fees.html';
    return '/dashboard.html';
  }
  if (user.role === 'teacher') return '/attendance.html';
  return '/login.html';
}

async function handleAuthRoutes(req, res, pathname, ctx) {
  const { db, hmacSecret, rateLimiter, session } = ctx;
  const basePath = ctx.basePath || '';
  const cookiePath = ctx.cookiePath || '/';
  const withBase = (p) => `${basePath}${p}`;

  // GET /api/auth/status
  if (req.method === 'GET' && pathname === '/api/auth/status') {
    const adminCount = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_activated = 1").get().cnt;
    const years = db.prepare('SELECT code, label, is_active FROM academic_years ORDER BY code DESC').all();
    const school = db.prepare('SELECT school_name, affiliation, attendance_cutoff_hour FROM school_profile WHERE id = 1').get();

    if (!session) {
      return sendJson(res, 200, {
        authenticated: false,
        needsSetup: adminCount === 0,
        schoolName: school?.school_name || 'St. Xavier Public School',
        affiliation: school?.affiliation || 'CBSE · Affiliation',
        academicYears: years
      });
    }

    return sendJson(res, 200, {
      authenticated: true,
      needsSetup: false,
      csrfToken: session.csrfToken,
      academicYear: session.academicYear,
      schoolName: school?.school_name || 'St. Xavier Public School',
      affiliation: school?.affiliation || 'CBSE · Affiliation',
      attendanceCutoffHour: school?.attendance_cutoff_hour || 18,
      academicYears: years,
      user: session.user,
      landingUrl: withBase(getLandingRouteForUser(session.user))
    });
  }

  // POST /api/auth/setup (First-run Principal account creation — allowed ONLY when 0 active admins exist)
  if (req.method === 'POST' && pathname === '/api/auth/setup') {
    const adminCount = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_activated = 1").get().cnt;
    if (adminCount > 0) {
      return sendJson(res, 409, { error: 'School Principal account already exists. Please sign in.' });
    }

    const body = await readJsonBody(req);
    const schoolName = sanitizeText(body.schoolName || 'St. Xavier Public School', 100);
    const name = sanitizeText(body.name, 80);
    const empId = sanitizeText(body.empId, 30).toUpperCase();
    const email = sanitizeText(body.email, 120).toLowerCase();
    const password = String(body.password || '');

    if (!name || !empId || !email || !email.includes('@')) {
      return sendJson(res, 400, { error: 'Valid Principal Name, Employee ID, and Email are required.' });
    }
    if (!/^[A-Z0-9-]{3,24}$/.test(empId)) {
      return sendJson(res, 400, { error: 'Employee ID must be 3-24 alphanumeric/hyphen characters (e.g. EMP-1001).' });
    }
    if (password.length < 8 || password.length > 128) {
      return sendJson(res, 400, { error: 'Password must be between 8 and 128 characters.' });
    }

    const existingConflict = db.prepare('SELECT id FROM users WHERE LOWER(email) = ? OR UPPER(emp_id) = ?').get(email, empId);
    if (existingConflict) {
      return sendJson(res, 409, { error: 'That Employee ID or Email is already in use.' });
    }

    const { salt, hash } = hashSecret(password);
    const userId = 'usr_' + generateRandomHex(8);
    const nowIso = new Date().toISOString();

    db.prepare('UPDATE school_profile SET school_name = ?, updated_at = ? WHERE id = 1').run(schoolName, nowIso);
    db.prepare(`
      INSERT INTO users (
        id, emp_id, name, email, phone, designation, role,
        password_salt, password_hash, is_activated, active, permissions_json, assigned_classes_json, created_at
      ) VALUES (?, ?, ?, ?, '', 'Principal (Admin)', 'admin', ?, ?, 1, 1, '{}', '[]', ?)
    `).run(userId, empId, name, email, salt, hash, nowIso);

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const safeUser = sanitizeUser(userRow);
    const { csrfToken } = createSessionForUser(db, req, res, hmacSecret, userRow, '2026-27', false, cookiePath);
    recordAuditLog(db, req, safeUser, 'PRINCIPAL_SETUP', empId, `Initial Principal workspace configured for ${schoolName}`);

    return sendJson(res, 201, {
      user: safeUser,
      csrfToken,
      academicYear: '2026-27',
      landingUrl: withBase('/dashboard.html')
    });
  }

  // POST /api/auth/activate (Staff/Teacher activates account with Principal-issued one-time invite code)
  if (req.method === 'POST' && pathname === '/api/auth/activate') {
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const identifier = sanitizeText(body.identifier, 120).toLowerCase();
    const inviteCode = sanitizeText(body.inviteCode, 32).toUpperCase();
    const newPassword = String(body.newPassword || '');

    const lockKey = `activate:${ip}:${identifier}`;
    const lock = rateLimiter.checkLoginLockout(lockKey);
    if (lock.locked) {
      res.setHeader('Retry-After', String(lock.waitSec));
      return sendJson(res, 429, { error: `Too many failed attempts. Try again in ${lock.waitSec}s.` });
    }

    if (!identifier || !inviteCode || newPassword.length < 8 || newPassword.length > 128) {
      return sendJson(res, 400, { error: 'Enter Employee ID/Email, one-time invite code, and a password (min 8 chars).' });
    }

    const userRow = db.prepare(`
      SELECT * FROM users
      WHERE (LOWER(email) = ? OR UPPER(emp_id) = ?) AND active = 1
    `).get(identifier, identifier.toUpperCase());

    if (!userRow || !userRow.invite_hash || !verifySecret(inviteCode, userRow.invite_salt, userRow.invite_hash)) {
      const fail = rateLimiter.recordLoginFailure(lockKey);
      if (fail.locked) {
        return sendJson(res, 429, { error: `Activation locked for ${fail.waitSec}s due to repeated invalid codes.` });
      }
      return sendJson(res, 401, { error: `Invalid credentials or activation code (${fail.attemptsLeft} attempts left).` });
    }

    rateLimiter.clearLoginFailures(lockKey);
    const { salt, hash } = hashSecret(newPassword);
    db.prepare(`
      UPDATE users
      SET password_salt = ?, password_hash = ?, invite_salt = '', invite_hash = '', is_activated = 1
      WHERE id = ?
    `).run(salt, hash, userRow.id);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userRow.id);
    const safeUser = sanitizeUser(updated);
    const { csrfToken } = createSessionForUser(db, req, res, hmacSecret, updated, '2026-27', false, cookiePath);
    recordAuditLog(db, req, safeUser, 'ACCOUNT_ACTIVATED', safeUser.empId, 'Account activated with personal password');

    return sendJson(res, 200, {
      user: safeUser,
      csrfToken,
      academicYear: '2026-27',
      landingUrl: withBase(getLandingRouteForUser(safeUser))
    });
  }

  // POST /api/auth/login
  if (req.method === 'POST' && pathname === '/api/auth/login') {
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const identifier = sanitizeText(body.identifier, 120).toLowerCase();
    const password = String(body.password || '');
    const academicYear = sanitizeText(body.academicYear || '2026-27', 20);
    const rememberDevice = Boolean(body.rememberDevice);

    const lockKey = `login:${ip}:${identifier || 'blank'}`;
    const lock = rateLimiter.checkLoginLockout(lockKey);
    if (lock.locked) {
      res.setHeader('Retry-After', String(lock.waitSec));
      return sendJson(res, 429, { error: `Too many failed login attempts. Try again in ${lock.waitSec}s.` });
    }

    if (!identifier || !password) {
      return sendJson(res, 400, { error: 'Email / Employee ID and password are required.' });
    }

    const userRow = db.prepare(`
      SELECT * FROM users
      WHERE LOWER(email) = ? OR UPPER(emp_id) = ?
    `).get(identifier, identifier.toUpperCase());

    if (!userRow || !userRow.active) {
      const fail = rateLimiter.recordLoginFailure(lockKey);
      return sendJson(res, 401, {
        error: fail.locked
          ? `Account login temporarily locked for ${fail.waitSec}s.`
          : `Invalid credentials (${fail.attemptsLeft} attempts remaining).`
      });
    }

    if (!userRow.is_activated || !userRow.password_hash) {
      return sendJson(res, 403, {
        needsActivation: true,
        error: 'Account is not activated yet. Switch to "Activate Account" with your Principal invite code.'
      });
    }

    const ok = verifySecret(password, userRow.password_salt, userRow.password_hash);
    if (!ok) {
      const fail = rateLimiter.recordLoginFailure(lockKey);
      recordAuditLog(db, req, { empId: userRow.emp_id, name: userRow.name, role: userRow.role }, 'LOGIN_FAILED', userRow.emp_id, 'Invalid password attempt');
      if (fail.locked) {
        res.setHeader('Retry-After', String(fail.waitSec));
        return sendJson(res, 429, { error: `5 failed attempts. Security lockout active for ${fail.waitSec}s.` });
      }
      return sendJson(res, 401, { error: `Invalid credentials (${fail.attemptsLeft} attempts remaining).` });
    }

    rateLimiter.clearLoginFailures(lockKey);

    const validYear = db.prepare('SELECT code FROM academic_years WHERE code = ?').get(academicYear);
    const chosenYear = validYear ? validYear.code : '2026-27';

    const safeUser = sanitizeUser(userRow);
    const { csrfToken } = createSessionForUser(db, req, res, hmacSecret, userRow, chosenYear, rememberDevice, cookiePath);
    recordAuditLog(db, req, safeUser, 'LOGIN_SUCCESS', safeUser.empId, `Signed in for AY ${chosenYear}`);

    return sendJson(res, 200, {
      user: safeUser,
      csrfToken,
      academicYear: chosenYear,
      landingUrl: withBase(getLandingRouteForUser(safeUser))
    });
  }

  // POST /api/auth/session-year (Switch active academic year in session for Admin/Staff)
  if (req.method === 'POST' && pathname === '/api/auth/session-year') {
    if (!requireAuth(req, res, ctx)) return true;
    if (session.user.role === 'teacher') {
      return sendJson(res, 403, { error: 'Academic Year is read-only for Teacher accounts.' });
    }
    const body = await readJsonBody(req);
    const yearCode = sanitizeText(body.academicYear, 20);
    const year = db.prepare('SELECT code FROM academic_years WHERE code = ?').get(yearCode);
    if (!year) {
      return sendJson(res, 400, { error: 'Unknown academic year' });
    }
    db.prepare('UPDATE sessions SET academic_year = ? WHERE id = ?').run(year.code, session.sessionId);
    return sendJson(res, 200, { academicYear: year.code });
  }

  // POST /api/auth/logout
  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    if (!requireAuth(req, res, ctx)) return true;
    db.prepare('DELETE FROM sessions WHERE id = ?').run(session.sessionId);
    recordAuditLog(db, req, session.user, 'LOGOUT', session.user.empId, 'User signed out');
    res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; Path=${cookiePath}; Max-Age=0; HttpOnly; SameSite=Lax`);
    res.setHeader('Clear-Site-Data', '"cookies"');
    return sendJson(res, 200, { loggedOut: true });
  }

  return false;
}

module.exports = { handleAuthRoutes, getLandingRouteForUser };
