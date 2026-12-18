'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, hasTeacherClassAccess, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { formatTodayDDMMYYYY } = require('../db/seed');

const VALID_STATUSES = ['Present', 'Absent', 'Late', 'Half-Day', 'Unmarked'];

function parseDDMMYYYY(str) {
  const m = String(str || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  const yyyy = Number(m[3]);
  const d = new Date(yyyy, mm - 1, dd);
  if (d.getFullYear() !== yyyy || d.getMonth() !== mm - 1 || d.getDate() !== dd) return null;
  return d;
}

function getLockStatus(db, ay, classId, dateStr, now = new Date()) {
  const todayStr = formatTodayDDMMYYYY();
  const profile = db.prepare('SELECT attendance_cutoff_hour FROM school_profile WHERE id = 1').get();
  const cutoffHour = profile?.attendance_cutoff_hour || 18;

  const unlock = db.prepare(`
    SELECT expires_at FROM attendance_unlocks
    WHERE academic_year = ? AND class_id = ? AND attendance_date = ?
  `).get(ay, classId, dateStr);

  if (unlock && new Date(unlock.expires_at).getTime() > now.getTime()) {
    return { editable: true, reason: 'Unlocked by Principal (24h window)' };
  }

  if (dateStr === todayStr) {
    if (now.getHours() < cutoffHour) {
      const hour12 = cutoffHour > 12 ? `${String(cutoffHour - 12).padStart(2, '0')}:00 PM` : `${cutoffHour}:00 AM`;
      return { editable: true, reason: `Editable until ${hour12} Today` };
    }
    return { editable: false, reason: 'Daily cutoff passed — Request Principal Unlock' };
  }

  const parsedTarget = parseDDMMYYYY(dateStr);
  const parsedToday = parseDDMMYYYY(todayStr);
  if (parsedTarget && parsedToday && parsedTarget < parsedToday) {
    return { editable: false, reason: 'Past date locked — Request Principal Unlock' };
  }

  return { editable: false, reason: 'Future date attendance cannot be marked early' };
}

function getClassAttendancePayload(db, user, ay, classId, dateStr) {
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!cls) return null;

  const students = db.prepare(`
    SELECT id, adm_no, roll_no, name
    FROM students
    WHERE class_id = ? AND academic_year = ? AND status = 'Active'
    ORDER BY CAST(roll_no AS INTEGER) ASC, name ASC
  `).all(classId, ay);

  const records = db.prepare(`
    SELECT student_id, status, remark, synced_at
    FROM attendance_records
    WHERE academic_year = ? AND class_id = ? AND attendance_date = ?
  `).all(ay, classId, dateStr);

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

  const lock = getLockStatus(db, ay, classId, dateStr);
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

function upsertAttendanceBatch(db, req, user, ay, classId, dateStr, entries, deviceId) {
  const nowIso = new Date().toISOString();
  const validStudents = new Set(
    db.prepare('SELECT id FROM students WHERE class_id = ? AND academic_year = ?').all(classId, ay).map((s) => s.id)
  );

  const stmt = db.prepare(`
    INSERT INTO attendance_records (
      id, academic_year, class_id, attendance_date, student_id, status, remark, marked_by_emp_id, device_id, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(academic_year, class_id, attendance_date, student_id)
    DO UPDATE SET status = excluded.status, remark = excluded.remark, marked_by_emp_id = excluded.marked_by_emp_id,
                  device_id = excluded.device_id, synced_at = excluded.synced_at
  `);

  let savedCount = 0;
  db.exec('BEGIN');
  try {
    for (const item of entries) {
      const studentId = sanitizeText(item.studentId, 40);
      const status = sanitizeText(item.status, 20);
      const remark = sanitizeText(item.remark || '', 140);
      if (!validStudents.has(studentId) || !VALID_STATUSES.includes(status)) {
        continue;
      }
      const id = `att_${studentId}_${dateStr.replace(/\//g, '')}`;
      stmt.run(id, ay, classId, dateStr, studentId, status, remark, user.empId, deviceId, nowIso);
      savedCount += 1;
    }
    recordAuditLog(db, req, user, 'ATTENDANCE_SAVED', `${classId} (${dateStr})`, `Saved ${savedCount} student record(s)`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return savedCount;
}

async function handleAttendanceRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/attendance/workspace?classId=...&date=DD/MM/YYYY
  if (req.method === 'GET' && pathname === '/api/attendance/workspace') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin', 'teacher'])) return true;

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || '2026-27';
    const dateStr = sanitizeText(urlObj.searchParams.get('date') || formatTodayDDMMYYYY(), 16);
    if (!parseDDMMYYYY(dateStr)) {
      return sendJson(res, 400, { error: 'Date must be in DD/MM/YYYY format.' });
    }

    const allClasses = db.prepare('SELECT id, display_name, room, class_teacher_emp_id FROM classes ORDER BY sort_order ASC, display_name ASC').all();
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

    const workspace = getClassAttendancePayload(db, session.user, ay, requestedClassId, dateStr);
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

    const body = await readJsonBody(req);
    const ay = session.academicYear || '2026-27';
    const classId = sanitizeText(body.classId, 40);
    const dateStr = sanitizeText(body.date || formatTodayDDMMYYYY(), 16);
    const deviceId = sanitizeText(body.deviceId || 'web', 40);
    const entries = Array.isArray(body.entries) ? body.entries : [];

    if (!classId || !parseDDMMYYYY(dateStr) || entries.length === 0) {
      return sendJson(res, 400, { error: 'Valid classId, DD/MM/YYYY date, and attendance entries are required.' });
    }
    if (!hasTeacherClassAccess(session.user, classId)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to your teacher account.' });
    }

    const lock = getLockStatus(db, ay, classId, dateStr);
    if (!lock.editable && session.user.role !== 'admin') {
      return sendJson(res, 423, { error: `Attendance sheet locked: ${lock.reason}` });
    }

    const savedCount = upsertAttendanceBatch(db, req, session.user, ay, classId, dateStr, entries, deviceId);
    const workspace = getClassAttendancePayload(db, session.user, ay, classId, dateStr);
    return sendJson(res, 200, { savedCount, workspace });
  }

  // POST /api/attendance/sync-batch (Sync offline IndexedDB queued batches)
  if (req.method === 'POST' && pathname === '/api/attendance/sync-batch') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin', 'teacher'])) return true;

    const body = await readJsonBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    const results = [];

    for (const batch of items) {
      const ay = session.academicYear || '2026-27';
      const classId = sanitizeText(batch.classId, 40);
      const dateStr = sanitizeText(batch.date, 16);
      const deviceId = sanitizeText(batch.deviceId || 'offline-pwa', 40);
      const entries = Array.isArray(batch.entries) ? batch.entries : [];

      if (!hasTeacherClassAccess(session.user, classId)) {
        results.push({ queueId: batch.queueId, ok: false, error: 'Forbidden class access' });
        continue;
      }
      const lock = getLockStatus(db, ay, classId, dateStr);
      if (!lock.editable && session.user.role !== 'admin') {
        results.push({ queueId: batch.queueId, ok: false, error: lock.reason });
        continue;
      }
      const savedCount = upsertAttendanceBatch(db, req, session.user, ay, classId, dateStr, entries, deviceId);
      results.push({ queueId: batch.queueId, ok: true, savedCount });
    }

    return sendJson(res, 200, { results });
  }

  // POST /api/attendance/unlock-request
  if (req.method === 'POST' && pathname === '/api/attendance/unlock-request') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin', 'teacher'])) return true;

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

    const cls = db.prepare('SELECT display_name FROM classes WHERE id = ?').get(classId);
    if (!cls) return sendJson(res, 404, { error: 'Class not found' });

    const id = 'apr_' + generateRandomHex(6);
    const todayStr = formatTodayDDMMYYYY();

    db.prepare(`
      INSERT INTO approval_queue (
        id, type, badge_label, title, subtitle, requester_emp_id, requester_name,
        target_ref, amount, status, created_at
      ) VALUES (?, 'attendance_unlock', 'Attendance Unlock', ?, ?, ?, ?, ?, 0, 'Pending', ?)
    `).run(
      id,
      `${cls.display_name} · ${dateStr}`,
      `${reason} (${session.user.name})`,
      session.user.empId,
      session.user.name,
      `${classId}|${dateStr}`,
      todayStr
    );

    recordAuditLog(db, req, session.user, 'ATTENDANCE_UNLOCK_REQ', `${cls.display_name} (${dateStr})`, reason);
    return sendJson(res, 201, { id, status: 'Pending' });
  }

  return false;
}

module.exports = { handleAttendanceRoutes, getLockStatus };
