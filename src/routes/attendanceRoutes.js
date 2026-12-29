'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, hasTeacherClassAccess, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const {
  getSchoolTimezone,
  getNowParts,
  formatTodayDDMMYYYY,
  formatHour12,
  parseDDMMYYYY,
  compareDateWithToday,
  getActiveAcademicYear,
  isModuleEnabled,
  runInTransaction
} = require('../utils/schoolTime');

const VALID_STATUSES = ['Present', 'Absent', 'Late', 'Half-Day', 'Unmarked'];

function getLockStatus(db, schoolId, ay, classId, dateStr) {
  const tz = getSchoolTimezone(db, schoolId);
  const nowParts = getNowParts(tz);
  const autoLockEnabled = isModuleEnabled(db, schoolId, 'attendance_auto_lock', true);

  const cmp = compareDateWithToday(dateStr, tz);
  if (cmp === 1) {
    return { editable: false, isFuture: true, reason: 'Future date attendance cannot be marked early' };
  }

  if (!autoLockEnabled) {
    return { editable: true, isFuture: false, reason: 'Auto-lock disabled in School Settings' };
  }

  const school = db.prepare('SELECT attendance_cutoff_hour FROM schools WHERE id = ?').get(schoolId);
  const cutoffHour = school?.attendance_cutoff_hour ?? 18;

  const unlock = db.prepare(`
    SELECT expires_at FROM attendance_unlocks
    WHERE school_id = ? AND academic_year = ? AND class_id = ? AND attendance_date = ?
  `).get(schoolId, ay, classId, dateStr);

  if (unlock && new Date(unlock.expires_at).getTime() > Date.now()) {
    return { editable: true, isFuture: false, reason: 'Unlocked by Principal (24h window)' };
  }

  if (cmp === 0) {
    if (nowParts.hour < cutoffHour) {
      return { editable: true, isFuture: false, reason: `Editable until ${formatHour12(cutoffHour)} Today` };
    }
    return { editable: false, isFuture: false, reason: 'Daily cutoff passed — Request Principal Unlock' };
  }

  return { editable: false, isFuture: false, reason: 'Past date locked — Request Principal Unlock' };
}

function getClassAttendancePayload(db, schoolId, user, ay, classId, dateStr) {
  const cls = db.prepare('SELECT * FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
  if (!cls) return null;

  const students = db.prepare(`
    SELECT id, adm_no, roll_no, name
    FROM students
    WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'
    ORDER BY CAST(roll_no AS INTEGER) ASC, name ASC
  `).all(schoolId, classId, ay);

  const records = db.prepare(`
    SELECT student_id, status, remark, synced_at
    FROM attendance_records
    WHERE school_id = ? AND academic_year = ? AND class_id = ? AND attendance_date = ?
  `).all(schoolId, ay, classId, dateStr);

  const recMap = new Map(records.map((r) => [r.student_id, r]));
  const roster = students.map((s) => {
    const rec = recMap.get(s.id);
    return {
      studentId: s.id,
      admNo: s.adm_no,
      rollNo: s.roll_no,
      name: s.name,
      status: rec ? rec.status : 'Unmarked',
      remark: rec ? rec.remark : '',
      syncedAt: rec ? rec.synced_at : ''
    };
  });

  const lock = getLockStatus(db, schoolId, ay, classId, dateStr);
  return {
    academicYear: ay,
    date: dateStr,
    classInfo: {
      id: cls.id,
      displayName: cls.display_name,
      room: cls.room,
      isClassTeacher: cls.class_teacher_emp_id === user.empId
    },
    lock,
    roster
  };
}

function upsertAttendanceBatch(db, req, schoolId, user, ay, classId, dateStr, entries, deviceId) {
  const nowIso = new Date().toISOString();
  const validStudents = new Set(
    db.prepare("SELECT id FROM students WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'")
      .all(schoolId, classId, ay)
      .map((s) => s.id)
  );

  const stmt = db.prepare(`
    INSERT INTO attendance_records (
      id, school_id, academic_year, class_id, attendance_date, student_id, status, remark, marked_by_emp_id, device_id, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(school_id, academic_year, class_id, attendance_date, student_id)
    DO UPDATE SET status = excluded.status, remark = excluded.remark, marked_by_emp_id = excluded.marked_by_emp_id,
                  device_id = excluded.device_id, synced_at = excluded.synced_at
  `);

  return runInTransaction(db, () => {
    let savedCount = 0;
    for (const item of entries) {
      const studentId = sanitizeText(item.studentId, 40);
      const status = sanitizeText(item.status, 20);
      const remark = sanitizeText(item.remark || '', 140);
      if (!validStudents.has(studentId) || !VALID_STATUSES.includes(status)) {
        continue;
      }
      const id = `att_${studentId}_${dateStr.replace(/\//g, '')}`;
      stmt.run(id, schoolId, ay, classId, dateStr, studentId, status, remark, user.empId, deviceId, nowIso);
      savedCount += 1;
    }
    recordAuditLog(db, req, user, 'ATTENDANCE_SAVED', `${classId} (${dateStr})`, `Saved ${savedCount} student record(s)`, schoolId);
    return savedCount;
  });
}

async function handleAttendanceRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/attendance/workspace?classId=...&date=DD/MM/YYYY
  if (req.method === 'GET' && pathname === '/api/attendance/workspace') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin', 'teacher'])) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const dateStr = sanitizeText(urlObj.searchParams.get('date') || formatTodayDDMMYYYY(tz), 16);
    if (!parseDDMMYYYY(dateStr)) {
      return sendJson(res, 400, { error: 'Date must be a valid DD/MM/YYYY calendar date.' });
    }

    const allClasses = db.prepare('SELECT id, display_name, room, class_teacher_emp_id FROM classes WHERE school_id = ? ORDER BY sort_order ASC, display_name ASC').all(schoolId);
    const accessibleClasses = session.user.role === 'admin'
      ? allClasses
      : allClasses.filter((c) => hasTeacherClassAccess(session.user, c.id));

    if (accessibleClasses.length === 0) {
      return sendJson(res, 200, { accessibleClasses: [], workspace: null });
    }

    const requestedClassId = sanitizeText(urlObj.searchParams.get('classId') || accessibleClasses[0].id, 40);
    if (!hasTeacherClassAccess(session.user, requestedClassId)) {
      return sendJson(res, 403, { error: 'Forbidden: You can only view attendance for your assigned classes.' });
    }
    const classExists = accessibleClasses.some((c) => c.id === requestedClassId);
    if (!classExists) {
      return sendJson(res, 404, { error: 'Class not found in this school.' });
    }

    const workspace = getClassAttendancePayload(db, schoolId, session.user, ay, requestedClassId, dateStr);
    return sendJson(res, 200, {
      accessibleClasses: accessibleClasses.map((c) => ({
        id: c.id,
        displayName: c.display_name,
        room: c.room,
        isClassTeacher: c.class_teacher_emp_id === session.user.empId
      })),
      workspace
    });
  }

  // POST /api/attendance/save
  if (req.method === 'POST' && pathname === '/api/attendance/save') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin', 'teacher'])) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const classId = sanitizeText(body.classId, 40);
    const dateStr = sanitizeText(body.date || formatTodayDDMMYYYY(tz), 16);
    const deviceId = sanitizeText(body.deviceId || 'web', 40);
    const entries = Array.isArray(body.entries) ? body.entries : [];

    if (!classId || !parseDDMMYYYY(dateStr) || entries.length === 0) {
      return sendJson(res, 400, { error: 'Valid classId, DD/MM/YYYY date, and attendance entries are required.' });
    }
    if (!hasTeacherClassAccess(session.user, classId)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to your teacher account.' });
    }
    const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
    if (!cls) return sendJson(res, 404, { error: 'Class not found in this school.' });

    const lock = getLockStatus(db, schoolId, ay, classId, dateStr);
    if (lock.isFuture) {
      return sendJson(res, 400, { error: lock.reason });
    }
    if (!lock.editable && session.user.role !== 'admin') {
      return sendJson(res, 423, { error: `Attendance sheet locked: ${lock.reason}` });
    }

    const savedCount = upsertAttendanceBatch(db, req, schoolId, session.user, ay, classId, dateStr, entries, deviceId);
    const workspace = getClassAttendancePayload(db, schoolId, session.user, ay, classId, dateStr);
    return sendJson(res, 200, { savedCount, workspace });
  }

  // POST /api/attendance/sync-batch
  if (req.method === 'POST' && pathname === '/api/attendance/sync-batch') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin', 'teacher'])) return true;

    const schoolId = session.schoolId;
    const body = await readJsonBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    const results = [];

    for (const batch of items) {
      const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
      const classId = sanitizeText(batch.classId, 40);
      const dateStr = sanitizeText(batch.date, 16);
      const deviceId = sanitizeText(batch.deviceId || 'offline-pwa', 40);
      const entries = Array.isArray(batch.entries) ? batch.entries : [];

      if (!classId || !parseDDMMYYYY(dateStr) || entries.length === 0) {
        results.push({ queueId: batch.queueId, ok: false, permanent: true, error: 'Invalid class, date, or entries' });
        continue;
      }
      if (!hasTeacherClassAccess(session.user, classId)) {
        results.push({ queueId: batch.queueId, ok: false, permanent: true, error: 'Forbidden class access' });
        continue;
      }
      const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
      if (!cls) {
        results.push({ queueId: batch.queueId, ok: false, permanent: true, error: 'Class not found' });
        continue;
      }
      const lock = getLockStatus(db, schoolId, ay, classId, dateStr);
      if (lock.isFuture) {
        results.push({ queueId: batch.queueId, ok: false, permanent: true, error: lock.reason });
        continue;
      }
      if (!lock.editable && session.user.role !== 'admin') {
        results.push({ queueId: batch.queueId, ok: false, permanent: true, error: lock.reason });
        continue;
      }
      const savedCount = upsertAttendanceBatch(db, req, schoolId, session.user, ay, classId, dateStr, entries, deviceId);
      results.push({ queueId: batch.queueId, ok: true, savedCount });
    }

    return sendJson(res, 200, { results });
  }

  // POST /api/attendance/unlock-request
  if (req.method === 'POST' && pathname === '/api/attendance/unlock-request') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin', 'teacher'])) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const body = await readJsonBody(req);
    const classId = sanitizeText(body.classId, 40);
    const dateStr = sanitizeText(body.date, 16);
    const reason = sanitizeText(body.reason || 'Past-date correction required', 160);

    if (!classId || !parseDDMMYYYY(dateStr)) {
      return sendJson(res, 400, { error: 'Valid classId and DD/MM/YYYY date required.' });
    }
    if (!hasTeacherClassAccess(session.user, classId)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to you.' });
    }

    const cls = db.prepare('SELECT display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
    if (!cls) return sendJson(res, 404, { error: 'Class not found' });

    const lock = getLockStatus(db, schoolId, ay, classId, dateStr);
    if (lock.isFuture) {
      return sendJson(res, 400, { error: 'Cannot request unlock for a future date.' });
    }
    if (lock.editable) {
      return sendJson(res, 400, { error: 'Attendance sheet is already editable; unlock is not needed.' });
    }

    const targetRef = `${classId}|${dateStr}`;
    const dup = db.prepare(`
      SELECT id FROM approval_queue
      WHERE school_id = ? AND academic_year = ? AND type = 'attendance_unlock' AND target_ref = ? AND status = 'Pending'
    `).get(schoolId, ay, targetRef);
    if (dup) {
      return sendJson(res, 409, { error: 'An unlock request is already pending for this class and date.' });
    }

    const id = 'apr_' + generateRandomHex(6);
    const todayStr = formatTodayDDMMYYYY(tz);

    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO approval_queue (
          id, school_id, academic_year, type, badge_label, title, subtitle, requester_emp_id, requester_name,
          target_ref, amount, status, created_at
        ) VALUES (?, ?, ?, 'attendance_unlock', 'Attendance Unlock', ?, ?, ?, ?, ?, 0, 'Pending', ?)
      `).run(
        id, schoolId, ay, `${cls.display_name} · ${dateStr}`,
        `${reason} (${session.user.name})`, session.user.empId, session.user.name,
        targetRef, todayStr
      );
      recordAuditLog(db, req, session.user, 'ATTENDANCE_UNLOCK_REQ', `${cls.display_name} (${dateStr})`, reason, schoolId);
    });

    return sendJson(res, 201, { id, status: 'Pending' });
  }

  return false;
}

module.exports = { handleAttendanceRoutes, getLockStatus };
