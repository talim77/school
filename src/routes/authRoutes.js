'use strict';

const {
  generateRandomHex,
  generateRandomToken,
  hashSecretAsync,
  verifySecretAsync,
  signSessionId,
  sanitizeText
} = require('../security/crypto');
const { DEFAULT_SCHOOL_ID } = require('../db/schema');
const { seedNewTenantBaseline, insertDemoDataset } = require('../db/seed');
const { getActiveAcademicYear, slugifySchoolCode, runInTransaction } = require('../utils/schoolTime');
const {
  sanitizeUser,
  requireAuth,
  recordAuditLog,
  buildSessionCookie,
  buildClearSessionCookie
} = require('../middleware/auth');
const { getAllowedPageIds } = require('../config/accessPolicy');
const { sendJson, readJsonBody, getClientIp } = require('./helpers');

// Pre-computed dummy salt/hash for constant-time missing-user login checks
const DUMMY_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_HASH = 'pbkdf2_0000000000000000000000000000000000000000000000000000000000000000';

function createSessionForUser(db, req, res, hmacSecret, userRow, academicYear, rememberDevice, cookiePath = '/', existingSessionId = null) {
  if (existingSessionId) {
    try { db.prepare('DELETE FROM sessions WHERE id = ?').run(existingSessionId); } catch {}
  }
  const schoolId = userRow.school_id || DEFAULT_SCHOOL_ID;
  const sessionId = generateRandomToken(24);
  const csrfToken = generateRandomToken(24);
  const ttlMs = rememberDevice ? 14 * 24 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000;
  const expiresAt = Date.now() + ttlMs;
  const chosenYear = academicYear || getActiveAcademicYear(db, schoolId);

  db.prepare(`
    INSERT INTO sessions (id, school_id, user_id, csrf_token, academic_year, remember_device, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(sessionId, schoolId, userRow.id, csrfToken, chosenYear, rememberDevice ? 1 : 0, expiresAt, new Date().toISOString());

  const signed = signSessionId(sessionId, hmacSecret);
  res.setHeader('Set-Cookie', buildSessionCookie(signed, rememberDevice ? 14 * 24 * 3600 : null, req, cookiePath));

  return { csrfToken, academicYear: chosenYear, schoolId };
}

function getLandingRouteForUser(user) {
  if (!user) return '/login.html';
  if (user.role === 'admin') return '/dashboard.html';
  if (user.role === 'staff') return '/staff-dashboard.html';
  if (user.role === 'teacher') return '/teacher-dashboard.html';
  return '/login.html';
}

function fetchUserWithSchool(db, userId) {
  return db.prepare(`
    SELECT u.*, sc.code AS school_code, sc.school_name AS school_name
    FROM users u
    JOIN schools sc ON sc.id = u.school_id
    WHERE u.id = ?
  `).get(userId);
}

async function handleAuthRoutes(req, res, pathname, ctx) {
  const { db, hmacSecret, rateLimiter, session } = ctx;
  const basePath = ctx.basePath || '';
  const cookiePath = ctx.cookiePath || '/';
  const withBase = (p) => `${basePath}${p}`;

  // GET /api/auth/status
  if (req.method === 'GET' && pathname === '/api/auth/status') {
    const adminCount = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_activated = 1").get().cnt;
    const schoolsCount = db.prepare('SELECT COUNT(*) AS cnt FROM schools').get().cnt;

    if (!session) {
      const defSchool = db.prepare('SELECT id, code, school_name, affiliation, attendance_cutoff_hour FROM schools WHERE id = ?').get(DEFAULT_SCHOOL_ID)
        || db.prepare('SELECT id, code, school_name, affiliation, attendance_cutoff_hour FROM schools ORDER BY created_at ASC LIMIT 1').get();
      const targetSchoolId = defSchool?.id || DEFAULT_SCHOOL_ID;
      const years = db.prepare('SELECT code, label, is_active FROM academic_years WHERE school_id = ? ORDER BY code DESC').all(targetSchoolId);

      return sendJson(res, 200, {
        authenticated: false,
        needsSetup: adminCount === 0,
        schoolsCount,
        schoolCode: defSchool?.code || 'st-xavier',
        schoolName: defSchool?.school_name || 'VidyaOS School ERP',
        affiliation: defSchool?.affiliation || 'CBSE · Affiliation',
        academicYears: years
      });
    }

    const school = db.prepare('SELECT id, code, school_name, affiliation, attendance_cutoff_hour, timezone FROM schools WHERE id = ?').get(session.schoolId);
    const years = db.prepare('SELECT code, label, is_active FROM academic_years WHERE school_id = ? ORDER BY code DESC').all(session.schoolId);

    return sendJson(res, 200, {
      authenticated: true,
      needsSetup: false,
      schoolsCount,
      csrfToken: session.csrfToken,
      academicYear: session.academicYear,
      schoolId: session.schoolId,
      schoolCode: school?.code || session.schoolCode || '',
      schoolName: school?.school_name || session.schoolName || 'VidyaOS School ERP',
      affiliation: school?.affiliation || 'CBSE · Affiliation',
      attendanceCutoffHour: school?.attendance_cutoff_hour ?? 18,
      timezone: school?.timezone || 'Asia/Kolkata',
      academicYears: years,
      user: session.user,
      allowedPages: getAllowedPageIds(session.user),
      landingUrl: withBase(getLandingRouteForUser(session.user))
    });
  }

  // POST /api/auth/setup (First-run Principal account creation for default school — ONLY when 0 active admins exist)
  if (req.method === 'POST' && pathname === '/api/auth/setup') {
    const body = await readJsonBody(req);
    const schoolName = sanitizeText(body.schoolName || 'St. Xavier Public School', 100);
    const name = sanitizeText(body.name, 80);
    const empId = sanitizeText(body.empId, 30).toUpperCase();
    const email = sanitizeText(body.email, 120).toLowerCase();
    const password = String(body.password ?? '');

    if (!name || !empId || !email || !email.includes('@')) {
      return sendJson(res, 400, { error: 'Valid Principal Name, Employee ID, and Email are required.' });
    }
    if (!/^[A-Z0-9-]{3,24}$/.test(empId)) {
      return sendJson(res, 400, { error: 'Employee ID must be 3-24 alphanumeric/hyphen characters (e.g. EMP-1001).' });
    }
    if (password.trim().length < 8 || password.length < 8 || password.length > 128) {
      return sendJson(res, 400, { error: 'Password must be between 8 and 128 characters (not blank spaces).' });
    }

    const { salt, hash } = await hashSecretAsync(password);
    const userId = 'usr_' + generateRandomHex(8);
    const nowIso = new Date().toISOString();

    let created;
    try {
      created = runInTransaction(db, () => {
        const adminCount = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_activated = 1").get().cnt;
        if (adminCount > 0) {
          throw Object.assign(new Error('School Principal account already exists. Please sign in or use Register New School.'), { statusCode: 409 });
        }
        const existingConflict = db.prepare('SELECT id FROM users WHERE school_id = ? AND (LOWER(email) = ? OR UPPER(emp_id) = ?)').get(DEFAULT_SCHOOL_ID, email, empId);
        if (existingConflict) {
          throw Object.assign(new Error('That Employee ID or Email is already in use.'), { statusCode: 409 });
        }

        const schoolRow = db.prepare('SELECT id FROM schools WHERE id = ?').get(DEFAULT_SCHOOL_ID);
        if (!schoolRow) {
          db.prepare(`
            INSERT INTO schools (id, code, school_name, affiliation, attendance_cutoff_hour, timezone, created_at, updated_at)
            VALUES (?, 'st-xavier', ?, 'CBSE · Affiliation', 18, 'Asia/Kolkata', ?, ?)
          `).run(DEFAULT_SCHOOL_ID, schoolName, nowIso, nowIso);
          seedNewTenantBaseline(db, DEFAULT_SCHOOL_ID, { includeStarterClasses: true });
        } else {
          db.prepare('UPDATE schools SET school_name = ?, updated_at = ? WHERE id = ?').run(schoolName, nowIso, DEFAULT_SCHOOL_ID);
        }
        db.prepare('UPDATE school_profile SET school_name = ?, updated_at = ? WHERE id = 1').run(schoolName, nowIso);

        db.prepare(`
          INSERT INTO users (
            id, school_id, emp_id, name, email, phone, designation, role,
            password_salt, password_hash, is_activated, active, permissions_json, assigned_classes_json, created_at
          ) VALUES (?, ?, ?, ?, ?, '', 'Principal (Admin)', 'admin', ?, ?, 1, 1, '{}', '[]', ?)
        `).run(userId, DEFAULT_SCHOOL_ID, empId, name, email, salt, hash, nowIso);

        return fetchUserWithSchool(db, userId);
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Setup failed' });
    }

    const safeUser = sanitizeUser(created);
    const activeYear = getActiveAcademicYear(db, DEFAULT_SCHOOL_ID);
    const { csrfToken } = createSessionForUser(db, req, res, hmacSecret, created, activeYear, false, cookiePath);
    recordAuditLog(db, req, safeUser, 'PRINCIPAL_SETUP', empId, `Initial Principal workspace configured for ${schoolName}`, DEFAULT_SCHOOL_ID);

    return sendJson(res, 201, {
      user: safeUser,
      schoolId: DEFAULT_SCHOOL_ID,
      schoolCode: created.school_code,
      csrfToken,
      academicYear: activeYear,
      landingUrl: withBase('/dashboard.html')
    });
  }

  // POST /api/auth/register-school (Multi-Tenant Self-Service School Registration)
  if (req.method === 'POST' && pathname === '/api/auth/register-school') {
    const ip = getClientIp(req);
    const regRate = rateLimiter.checkApiRate(`regschool:${ip}`, { limit: 10, windowMs: 10 * 60_000 });
    if (!regRate.allowed) {
      res.setHeader('Retry-After', String(regRate.retryAfterSec));
      return sendJson(res, 429, { error: 'Too many school registrations from this IP. Please try again later.' });
    }

    const body = await readJsonBody(req);
    const schoolName = sanitizeText(body.schoolName, 100);
    const rawCode = sanitizeText(body.schoolCode || schoolName, 40);
    const schoolCode = slugifySchoolCode(rawCode);
    const affiliation = sanitizeText(body.affiliation || 'CBSE · Affiliation', 120);
    const name = sanitizeText(body.name, 80);
    const empId = sanitizeText(body.empId || 'EMP-1001', 30).toUpperCase();
    const email = sanitizeText(body.email, 120).toLowerCase();
    const password = String(body.password ?? '');
    const includeDemoData = Boolean(body.includeDemoData);

    if (!schoolName || schoolName.length < 3) {
      return sendJson(res, 400, { error: 'Valid School Name (at least 3 characters) is required.' });
    }
    if (!schoolCode || !/^[a-z0-9][a-z0-9-]{2,39}$/.test(schoolCode)) {
      return sendJson(res, 400, { error: 'School Code must be 3-40 lowercase letters, numbers, or hyphens (e.g. sunrise-academy).' });
    }
    if (!name || !email || !email.includes('@')) {
      return sendJson(res, 400, { error: 'Valid Principal Name and Email are required.' });
    }
    if (!/^[A-Z0-9-]{3,24}$/.test(empId)) {
      return sendJson(res, 400, { error: 'Employee ID must be 3-24 alphanumeric/hyphen characters (e.g. EMP-1001).' });
    }
    if (password.trim().length < 8 || password.length < 8 || password.length > 128) {
      return sendJson(res, 400, { error: 'Password must be between 8 and 128 characters (not blank spaces).' });
    }

    const { salt, hash } = await hashSecretAsync(password);
    const schoolId = 'sch_' + generateRandomHex(6);
    const userId = 'usr_' + generateRandomHex(8);
    const nowIso = new Date().toISOString();

    let createdUser;
    try {
      createdUser = runInTransaction(db, () => {
        const dupCode = db.prepare('SELECT id FROM schools WHERE LOWER(code) = ?').get(schoolCode);
        if (dupCode) {
          throw Object.assign(new Error(`School Code "${schoolCode}" is already registered. Choose another code.`), { statusCode: 409 });
        }

        db.prepare(`
          INSERT INTO schools (id, code, school_name, affiliation, attendance_cutoff_hour, timezone, created_at, updated_at)
          VALUES (?, ?, ?, ?, 18, 'Asia/Kolkata', ?, ?)
        `).run(schoolId, schoolCode, schoolName, affiliation, nowIso, nowIso);

        if (includeDemoData) {
          const emailDomain = `${schoolCode.replace(/-/g, '')}.edu.local`;
          insertDemoDataset(db, {
            preserveUsers: true,
            schoolId,
            schoolName,
            schoolCode,
            adminEmpId: empId,
            emailDomain
          });
        } else {
          seedNewTenantBaseline(db, schoolId, { includeStarterClasses: true });
        }

        db.prepare(`
          INSERT INTO users (
            id, school_id, emp_id, name, email, phone, designation, role,
            password_salt, password_hash, is_activated, active, permissions_json, assigned_classes_json, created_at
          ) VALUES (?, ?, ?, ?, ?, '', 'Principal (Admin)', 'admin', ?, ?, 1, 1, '{}', '[]', ?)
        `).run(userId, schoolId, empId, name, email, salt, hash, nowIso);

        return fetchUserWithSchool(db, userId);
      }, { immediate: true });
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE constraint failed')) {
        return sendJson(res, 409, { error: `School Code "${schoolCode}" or Principal Email/ID already exists.` });
      }
      return sendJson(res, err.statusCode || 500, { error: err.message || 'School registration failed' });
    }

    const safeUser = sanitizeUser(createdUser);
    const activeYear = getActiveAcademicYear(db, schoolId);
    const { csrfToken } = createSessionForUser(db, req, res, hmacSecret, createdUser, activeYear, false, cookiePath, session?.sessionId || null);
    recordAuditLog(db, req, safeUser, 'SCHOOL_REGISTERED', schoolCode, `Registered new tenant school: ${schoolName}${includeDemoData ? ' (with demo dataset)' : ''}`, schoolId);

    return sendJson(res, 201, {
      user: safeUser,
      schoolId,
      schoolCode,
      schoolName,
      csrfToken,
      academicYear: activeYear,
      landingUrl: withBase('/dashboard.html')
    });
  }

  // POST /api/auth/activate (Staff/Teacher activates account with Principal-issued one-time invite code)
  if (req.method === 'POST' && pathname === '/api/auth/activate') {
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const schoolCode = slugifySchoolCode(body.schoolCode || '');
    const identifier = sanitizeText(body.identifier, 120).toLowerCase();
    const inviteCode = sanitizeText(body.inviteCode, 32).toUpperCase();
    const newPassword = String(body.newPassword ?? '');

    const lockKey = `activate:${ip}:${schoolCode || 'any'}:${identifier}`;
    const lock = rateLimiter.checkLoginLockout(lockKey);
    if (lock.locked) {
      res.setHeader('Retry-After', String(lock.waitSec));
      return sendJson(res, 429, { error: `Too many failed attempts. Try again in ${lock.waitSec}s.` });
    }

    if (!identifier || !inviteCode || newPassword.trim().length < 8 || newPassword.length < 8 || newPassword.length > 128) {
      return sendJson(res, 400, { error: 'Enter Employee ID/Email, one-time invite code, and a password (min 8 non-space chars).' });
    }

    let candidates;
    if (schoolCode) {
      candidates = db.prepare(`
        SELECT u.*, sc.code AS school_code, sc.school_name AS school_name
        FROM users u
        JOIN schools sc ON sc.id = u.school_id
        WHERE LOWER(sc.code) = ? AND (LOWER(u.email) = ? OR UPPER(u.emp_id) = ?) AND u.active = 1
      `).all(schoolCode, identifier, identifier.toUpperCase());
    } else {
      candidates = db.prepare(`
        SELECT u.*, sc.code AS school_code, sc.school_name AS school_name
        FROM users u
        JOIN schools sc ON sc.id = u.school_id
        WHERE (LOWER(u.email) = ? OR UPPER(u.emp_id) = ?) AND u.active = 1
      `).all(identifier, identifier.toUpperCase());
    }

    if (candidates.length > 1) {
      return sendJson(res, 409, {
        requiresSchoolCode: true,
        error: 'Multiple schools match this Employee ID/Email. Please enter your School Code.'
      });
    }

    const userRow = candidates[0] || null;
    const isExpired = userRow && userRow.invite_expires_at && userRow.invite_expires_at > 0 && Date.now() > userRow.invite_expires_at;
    const inviteOk = userRow && userRow.invite_hash && !isExpired
      ? await verifySecretAsync(inviteCode, userRow.invite_salt, userRow.invite_hash)
      : await verifySecretAsync(inviteCode, DUMMY_SALT, DUMMY_HASH);

    if (!userRow || !userRow.invite_hash || isExpired || !inviteOk) {
      const fail = rateLimiter.recordLoginFailure(lockKey);
      if (fail.locked) {
        return sendJson(res, 429, { error: `Activation locked for ${fail.waitSec}s due to repeated invalid codes.` });
      }
      if (isExpired) {
        return sendJson(res, 401, { error: 'Invite code has expired. Ask your Principal for a fresh activation code.' });
      }
      return sendJson(res, 401, { error: `Invalid credentials or activation code (${fail.attemptsLeft} attempts left).` });
    }

    rateLimiter.clearLoginFailures(lockKey);
    const { salt, hash } = await hashSecretAsync(newPassword);

    const updated = runInTransaction(db, () => {
      db.prepare(`
        UPDATE users
        SET password_salt = ?, password_hash = ?, invite_salt = '', invite_hash = '', invite_expires_at = 0, is_activated = 1
        WHERE id = ? AND school_id = ?
      `).run(salt, hash, userRow.id, userRow.school_id);
      return fetchUserWithSchool(db, userRow.id);
    }, { immediate: true });

    const safeUser = sanitizeUser(updated);
    const activeYear = getActiveAcademicYear(db, updated.school_id);
    const { csrfToken } = createSessionForUser(db, req, res, hmacSecret, updated, activeYear, false, cookiePath, session?.sessionId || null);
    recordAuditLog(db, req, safeUser, 'ACCOUNT_ACTIVATED', safeUser.empId, 'Account activated with personal password', updated.school_id);

    return sendJson(res, 200, {
      user: safeUser,
      schoolId: updated.school_id,
      schoolCode: updated.school_code,
      csrfToken,
      academicYear: activeYear,
      landingUrl: withBase(getLandingRouteForUser(safeUser))
    });
  }

  // POST /api/auth/login
  if (req.method === 'POST' && pathname === '/api/auth/login') {
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const schoolCode = slugifySchoolCode(body.schoolCode || '');
    const identifier = sanitizeText(body.identifier, 120).toLowerCase();
    const password = String(body.password ?? '');
    const academicYear = sanitizeText(body.academicYear || '', 20);
    const rememberDevice = Boolean(body.rememberDevice);

    const lockKey = `login:${ip}:${schoolCode || 'any'}:${identifier || 'blank'}`;
    const lock = rateLimiter.checkLoginLockout(lockKey);
    if (lock.locked) {
      res.setHeader('Retry-After', String(lock.waitSec));
      return sendJson(res, 429, { error: `Too many failed login attempts. Try again in ${lock.waitSec}s.` });
    }

    if (!identifier || !password) {
      return sendJson(res, 400, { error: 'Email / Employee ID and password are required.' });
    }

    let candidates;
    if (schoolCode) {
      candidates = db.prepare(`
        SELECT u.*, sc.code AS school_code, sc.school_name AS school_name
        FROM users u
        JOIN schools sc ON sc.id = u.school_id
        WHERE LOWER(sc.code) = ? AND (LOWER(u.email) = ? OR UPPER(u.emp_id) = ?)
      `).all(schoolCode, identifier, identifier.toUpperCase());
    } else {
      candidates = db.prepare(`
        SELECT u.*, sc.code AS school_code, sc.school_name AS school_name
        FROM users u
        JOIN schools sc ON sc.id = u.school_id
        WHERE LOWER(u.email) = ? OR UPPER(u.emp_id) = ?
      `).all(identifier, identifier.toUpperCase());
    }

    if (candidates.length > 1) {
      return sendJson(res, 409, {
        requiresSchoolCode: true,
        error: 'Multiple schools match this account. Please enter your School Code to sign in.'
      });
    }

    const userRow = candidates[0] || null;
    if (!userRow || !userRow.active) {
      // Constant-time dummy PBKDF2 to prevent user enumeration timing leak
      await verifySecretAsync(password, DUMMY_SALT, DUMMY_HASH);
      const fail = rateLimiter.recordLoginFailure(lockKey);
      return sendJson(res, 401, {
        error: fail.locked
          ? `Account login temporarily locked for ${fail.waitSec}s.`
          : `Invalid credentials (${fail.attemptsLeft} attempts remaining).`
      });
    }

    if (!userRow.is_activated || !userRow.password_hash) {
      const fail = rateLimiter.recordLoginFailure(lockKey);
      if (fail.locked) {
        res.setHeader('Retry-After', String(fail.waitSec));
        return sendJson(res, 429, { error: `Security lockout active for ${fail.waitSec}s.` });
      }
      return sendJson(res, 403, {
        needsActivation: true,
        error: 'Account is not activated yet. Switch to "Activate Account" with your Principal invite code.'
      });
    }

    const ok = await verifySecretAsync(password, userRow.password_salt, userRow.password_hash);
    if (!ok) {
      const fail = rateLimiter.recordLoginFailure(lockKey);
      recordAuditLog(db, req, { empId: userRow.emp_id, name: userRow.name, role: userRow.role, schoolId: userRow.school_id }, 'LOGIN_FAILED', userRow.emp_id, 'Invalid password attempt', userRow.school_id);
      if (fail.locked) {
        res.setHeader('Retry-After', String(fail.waitSec));
        return sendJson(res, 429, { error: `5 failed attempts. Security lockout active for ${fail.waitSec}s.` });
      }
      return sendJson(res, 401, { error: `Invalid credentials (${fail.attemptsLeft} attempts remaining).` });
    }

    rateLimiter.clearLoginFailures(lockKey);

    const validYear = academicYear
      ? db.prepare('SELECT code FROM academic_years WHERE school_id = ? AND code = ?').get(userRow.school_id, academicYear)
      : null;
    const chosenYear = validYear ? validYear.code : getActiveAcademicYear(db, userRow.school_id);

    const safeUser = sanitizeUser(userRow);
    const { csrfToken } = createSessionForUser(db, req, res, hmacSecret, userRow, chosenYear, rememberDevice, cookiePath, session?.sessionId || null);
    recordAuditLog(db, req, safeUser, 'LOGIN_SUCCESS', safeUser.empId, `Signed in for AY ${chosenYear}`, userRow.school_id);

    return sendJson(res, 200, {
      user: safeUser,
      schoolId: userRow.school_id,
      schoolCode: userRow.school_code,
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
    const year = db.prepare('SELECT code FROM academic_years WHERE school_id = ? AND code = ?').get(session.schoolId, yearCode);
    if (!year) {
      return sendJson(res, 400, { error: 'Unknown academic year' });
    }
    db.prepare('UPDATE sessions SET academic_year = ? WHERE id = ? AND school_id = ?').run(year.code, session.sessionId, session.schoolId);
    return sendJson(res, 200, { academicYear: year.code });
  }

  // POST /api/auth/logout
  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    if (!requireAuth(req, res, ctx)) return true;
    db.prepare('DELETE FROM sessions WHERE id = ? AND school_id = ?').run(session.sessionId, session.schoolId);
    recordAuditLog(db, req, session.user, 'LOGOUT', session.user.empId, 'User signed out', session.schoolId);
    res.setHeader('Set-Cookie', buildClearSessionCookie(req, cookiePath));
    res.setHeader('Clear-Site-Data', '"cookies"');
    return sendJson(res, 200, { loggedOut: true });
  }

  return false;
}

module.exports = { handleAuthRoutes, getLandingRouteForUser };
