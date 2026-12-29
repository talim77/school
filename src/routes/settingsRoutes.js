'use strict';

const { sanitizeText } = require('../security/crypto');
const { DEFAULT_SCHOOL_ID } = require('../db/schema');
const { requireAuth, requireRole, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { getStageFeeSchedule } = require('../db/feeSchedule');
const { getActiveAcademicYear, parseNonNegIntStrict, runInTransaction } = require('../utils/schoolTime');

async function handleSettingsRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/settings (Admin only, tenant-scoped)
  if (req.method === 'GET' && pathname === '/api/settings') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const schoolProfile = db.prepare('SELECT id, code, school_name, affiliation, attendance_cutoff_hour, timezone, updated_at FROM schools WHERE id = ?').get(schoolId);
    const academicYears = db.prepare('SELECT code, label, is_active FROM academic_years WHERE school_id = ? ORDER BY code DESC').all(schoolId);
    const modules = db.prepare('SELECT key, label, description, category, phase, enabled, updated_at FROM system_modules WHERE school_id = ? ORDER BY phase ASC, category ASC, label ASC').all(schoolId);
    const activeAy = session.academicYear || getActiveAcademicYear(db, schoolId);

    const feeStages = [
      { stage: 'Pre-Primary (Nursery – UKG)', items: getStageFeeSchedule(1, 'New Admission', activeAy) },
      { stage: 'Primary (Classes 1 – 5)', items: getStageFeeSchedule(4, 'New Admission', activeAy) },
      { stage: 'Middle (Classes 6 – 8)', items: getStageFeeSchedule(14, 'New Admission', activeAy) },
      { stage: 'Secondary (Classes 9 – 10)', items: getStageFeeSchedule(17, 'New Admission', activeAy) },
      { stage: 'Sr. Secondary (Classes 11 – 12)', items: getStageFeeSchedule(19, 'New Admission', activeAy) }
    ];

    return sendJson(res, 200, {
      schoolProfile,
      academicYears,
      modules: modules.map((m) => ({ ...m, enabled: !!m.enabled })),
      feeStages,
      securityPosture: {
        tenantIsolation: `Strict Multi-Tenant (${schoolProfile?.code || schoolId})`,
        passwordHashing: 'PBKDF2-HMAC-SHA256 (120,000 iterations, async)',
        sessionSigning: 'HMAC-SHA256 HttpOnly SameSite=Lax',
        cspPolicy: "default-src 'self'; script-src 'self'; object-src 'none'",
        immutableTriggers: ['fee_receipts (no update/delete)', 'audit_logs (append-only)']
      }
    });
  }

  // PUT /api/settings/school
  if (req.method === 'PUT' && pathname === '/api/settings/school') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const body = await readJsonBody(req);
    const schoolName = sanitizeText(body.schoolName, 100);
    const affiliation = sanitizeText(body.affiliation, 120);
    const cutoffHour = parseNonNegIntStrict(body.attendanceCutoffHour);
    const timezone = sanitizeText(body.timezone || 'Asia/Kolkata', 60);

    if (!schoolName || !affiliation) {
      return sendJson(res, 400, { error: 'School Name and Affiliation label are required.' });
    }
    if (cutoffHour === null || cutoffHour < 0 || cutoffHour > 23) {
      return sendJson(res, 400, { error: 'Attendance cutoff hour must be an integer between 0 and 23.' });
    }

    const nowIso = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare(`
        UPDATE schools
        SET school_name = ?, affiliation = ?, attendance_cutoff_hour = ?, timezone = ?, updated_at = ?
        WHERE id = ?
      `).run(schoolName, affiliation, cutoffHour, timezone, nowIso, schoolId);
      if (schoolId === DEFAULT_SCHOOL_ID) {
        db.prepare(`
          UPDATE school_profile
          SET school_name = ?, affiliation = ?, attendance_cutoff_hour = ?, updated_at = ?
          WHERE id = 1
        `).run(schoolName, affiliation, cutoffHour, nowIso);
      }
      recordAuditLog(db, req, session.user, 'SCHOOL_SETTINGS_UPDATED', schoolName, `Affiliation: ${affiliation}, Cutoff: ${cutoffHour}:00`, schoolId);
    });

    const updated = db.prepare('SELECT id, code, school_name, affiliation, attendance_cutoff_hour, timezone, updated_at FROM schools WHERE id = ?').get(schoolId);
    return sendJson(res, 200, { schoolProfile: updated });
  }

  // POST /api/settings/academic-year
  if (req.method === 'POST' && pathname === '/api/settings/academic-year') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const body = await readJsonBody(req);
    const code = sanitizeText(body.code, 16);
    const label = sanitizeText(body.label || `${code} Academic Session`, 60);
    const setActive = Boolean(body.setActive);

    if (!/^\d{4}-\d{2}$/.test(code)) {
      return sendJson(res, 400, { error: 'Academic year code must follow YYYY-YY format (e.g. 2027-28).' });
    }

    runInTransaction(db, () => {
      if (setActive) {
        db.prepare('UPDATE academic_years SET is_active = 0 WHERE school_id = ?').run(schoolId);
      }
      db.prepare(`
        INSERT INTO academic_years (school_id, code, label, is_active) VALUES (?, ?, ?, ?)
        ON CONFLICT(school_id, code) DO UPDATE SET label = excluded.label, is_active = CASE WHEN ? = 1 THEN 1 ELSE academic_years.is_active END
      `).run(schoolId, code, label, setActive ? 1 : 0, setActive ? 1 : 0);
      recordAuditLog(db, req, session.user, 'ACADEMIC_YEAR_UPDATED', code, `Label: ${label}, Active: ${setActive}`, schoolId);
    });

    const academicYears = db.prepare('SELECT code, label, is_active FROM academic_years WHERE school_id = ? ORDER BY code DESC').all(schoolId);
    return sendJson(res, 200, { academicYears });
  }

  // PUT /api/settings/modules
  if (req.method === 'PUT' && pathname === '/api/settings/modules') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const body = await readJsonBody(req);
    const key = sanitizeText(body.key, 60);
    const enabled = Boolean(body.enabled);

    const existing = db.prepare('SELECT * FROM system_modules WHERE school_id = ? AND key = ?').get(schoolId, key);
    if (!existing) {
      return sendJson(res, 404, { error: 'System module not found' });
    }

    const nowIso = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare('UPDATE system_modules SET enabled = ?, updated_at = ? WHERE school_id = ? AND key = ?')
        .run(enabled ? 1 : 0, nowIso, schoolId, key);
      recordAuditLog(db, req, session.user, 'SYSTEM_MODULE_TOGGLED', key, `${existing.label} -> ${enabled ? 'Enabled' : 'Disabled'}`, schoolId);
    });

    return sendJson(res, 200, {
      module: { ...existing, enabled, updated_at: nowIso }
    });
  }

  return false;
}

module.exports = { handleSettingsRoutes };
