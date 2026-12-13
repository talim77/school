'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');

/**
 * Full-WebApp Foundation APIs for Screen #6 & #13:
 * Academic Structure & Strict 4-Way Session/Teacher/Subject/Class Conflict Lock.
 */
async function handleAcademicRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/academic/session-matrix?session=1&day=MON-SAT
  if (req.method === 'GET' && pathname === '/api/academic/session-matrix') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'view')) return true;

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || '2026-27';
    const sessionNum = Math.min(8, Math.max(1, Number(urlObj.searchParams.get('session') || 1)));
    const day = sanitizeText(urlObj.searchParams.get('day') || 'MON-SAT', 16);

    const teachers = db.prepare(`
      SELECT id, emp_id, name, specialty_subject
      FROM users WHERE role = 'teacher' AND active = 1 ORDER BY name ASC
    `).all();
    const classes = db.prepare('SELECT id, display_name, room FROM classes ORDER BY display_name ASC').all();
    const subjects = db.prepare('SELECT id, name, code FROM subjects ORDER BY name ASC').all();
    const allocations = db.prepare(`
      SELECT a.*, s.name AS subject_name, c.display_name AS class_name, u.name AS teacher_name
      FROM session_allocations a
      JOIN subjects s ON s.id = a.subject_id
      JOIN classes c ON c.id = a.class_id
      JOIN users u ON u.emp_id = a.teacher_emp_id
      WHERE a.academic_year = ? AND a.day_of_week = ? AND a.session_number = ?
    `).all(ay, day, sessionNum);

    return sendJson(res, 200, {
      academicYear: ay,
      sessionNumber: sessionNum,
      dayOfWeek: day,
      teachers,
      classes,
      subjects,
      allocations
    });
  }

  // POST /api/academic/allocate — enforces 4-way composite lock (409 Conflict on double-booking)
  if (req.method === 'POST' && pathname === '/api/academic/allocate') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const body = await readJsonBody(req);
    const ay = session.academicYear || '2026-27';
    const day = sanitizeText(body.dayOfWeek || 'MON-SAT', 16);
    const sessionNum = Number(body.sessionNumber);
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const teacherEmpId = sanitizeText(body.teacherEmpId, 24).toUpperCase();

    if (!Number.isInteger(sessionNum) || sessionNum < 1 || sessionNum > 8 || !classId || !subjectId || !teacherEmpId) {
      return sendJson(res, 400, { error: 'Session (1-8), Class, Subject, and Teacher are required.' });
    }

    const teacherConflict = db.prepare(`
      SELECT a.id, c.display_name AS class_name, s.name AS subject_name, u.name AS teacher_name
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id
      JOIN subjects s ON s.id = a.subject_id
      JOIN users u ON u.emp_id = a.teacher_emp_id
      WHERE a.academic_year = ? AND a.day_of_week = ? AND a.session_number = ? AND a.teacher_emp_id = ?
    `).get(ay, day, sessionNum, teacherEmpId);

    if (teacherConflict) {
      return sendJson(res, 409, {
        conflictType: 'TEACHER_BUSY',
        error: `Conflict Warning: ${teacherConflict.teacher_name} is already assigned to ${teacherConflict.class_name} (${teacherConflict.subject_name}) in Session ${sessionNum}.`
      });
    }

    const classConflict = db.prepare(`
      SELECT a.id, c.display_name AS class_name, s.name AS subject_name, u.name AS teacher_name
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id
      JOIN subjects s ON s.id = a.subject_id
      JOIN users u ON u.emp_id = a.teacher_emp_id
      WHERE a.academic_year = ? AND a.day_of_week = ? AND a.session_number = ? AND a.class_id = ?
    `).get(ay, day, sessionNum, classId);

    if (classConflict) {
      return sendJson(res, 409, {
        conflictType: 'CLASS_BUSY',
        error: `Conflict Warning: ${classConflict.class_name} in Session ${sessionNum} already has ${classConflict.subject_name} by ${classConflict.teacher_name}.`
      });
    }

    const id = 'alc_' + generateRandomHex(8);
    db.prepare(`
      INSERT INTO session_allocations (id, academic_year, day_of_week, session_number, class_id, subject_id, teacher_emp_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, ay, day, sessionNum, classId, subjectId, teacherEmpId, new Date().toISOString());

    recordAuditLog(db, req, session.user, 'SESSION_ALLOCATED', `Session ${sessionNum}`, `${classId} -> ${subjectId} by ${teacherEmpId}`);
    return sendJson(res, 201, { id });
  }

  return false;
}

module.exports = { handleAcademicRoutes };
