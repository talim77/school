'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const {
  requireAuth,
  requireRole,
  hasPermission,
  requirePermission,
  recordAuditLog
} = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const {
  getSchoolTimezone,
  formatTodayDDMMYYYY,
  parseDDMMYYYY,
  ddmmyyyyToSortKey,
  dayCodeForDateStr,
  compareDateWithToday,
  getActiveAcademicYear,
  runInTransaction,
  safeJsonParse
} = require('../utils/schoolTime');
const { getSessionConfig } = require('../utils/schoolSessions');

const VALID_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const VALID_LEAVE_TYPES = ['Casual Leave', 'Medical Leave', 'Duty / Exam Leave', 'Half-Day'];

async function handleTimetableRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/timetable
  if (req.method === 'GET' && pathname === '/api/timetable') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'timetable', 'view')) return true;

    const schoolId = session.schoolId;
    const { sessionTimes: SESSION_TIMES } = getSessionConfig(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const mode = sanitizeText(urlObj.searchParams.get('mode') || 'class', 16) === 'teacher' ? 'teacher' : 'class';
    const dateStr = sanitizeText(urlObj.searchParams.get('date') || formatTodayDDMMYYYY(tz), 20);

    const classes = db.prepare('SELECT id, display_name, room, class_teacher_emp_id FROM classes WHERE school_id = ? ORDER BY sort_order ASC').all(schoolId);
    const teachers = db.prepare("SELECT id, emp_id, name, specialty_subject FROM users WHERE school_id = ? AND role = 'teacher' AND active = 1 ORDER BY emp_id ASC").all(schoolId);
    const subjects = db.prepare('SELECT id, name, code FROM subjects WHERE school_id = ? ORDER BY name ASC').all(schoolId);

    let targetId = sanitizeText(urlObj.searchParams.get('targetId') || '', 40);
    if (mode === 'class' && !classes.some((c) => c.id === targetId)) {
      targetId = classes[0]?.id || '';
    }
    if (mode === 'teacher' && !teachers.some((t) => t.emp_id === targetId)) {
      targetId = teachers[0]?.emp_id || '';
    }

    const whereClause = mode === 'class' ? 'a.class_id = ?' : 'a.teacher_emp_id = ?';
    const rawAllocs = targetId ? db.prepare(`
      SELECT a.*, c.display_name AS class_name, c.room AS class_room,
             s.name AS subject_name, s.code AS subject_code, u.name AS teacher_name
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
      JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
      JOIN users u ON u.emp_id = a.teacher_emp_id AND u.school_id = a.school_id
      WHERE a.school_id = ? AND a.academic_year = ? AND ${whereClause}
      ORDER BY a.session_number ASC
    `).all(schoolId, ay, targetId) : [];

    const subWhere = mode === 'class' ? 'sub.class_id = ?' : '(sub.substitute_teacher_emp_id = ? OR sub.absent_teacher_emp_id = ?)';
    const subParams = mode === 'class' ? [schoolId, ay, dateStr, targetId] : [schoolId, ay, dateStr, targetId, targetId];
    const dateSubs = targetId ? db.prepare(`
      SELECT sub.*, c.display_name AS class_name, s.name AS subject_name,
             u1.name AS absent_teacher_name, u2.name AS substitute_teacher_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id AND c.school_id = sub.school_id
      JOIN subjects s ON s.id = sub.subject_id AND s.school_id = sub.school_id
      JOIN users u1 ON u1.emp_id = sub.absent_teacher_emp_id AND u1.school_id = sub.school_id
      JOIN users u2 ON u2.emp_id = sub.substitute_teacher_emp_id AND u2.school_id = sub.school_id
      WHERE sub.school_id = ? AND sub.academic_year = ? AND sub.sub_date = ? AND ${subWhere}
      ORDER BY sub.session_number ASC
    `).all(...subParams) : [];

    return sendJson(res, 200, {
      academicYear: ay, mode, targetId, date: dateStr,
      canEdit: hasPermission(session.user, 'timetable', 'edit'),
      sessionTimes: SESSION_TIMES, days: VALID_DAYS,
      classes, teachers, subjects, allocations: rawAllocs, substitutions: dateSubs
    });
  }

  // GET /api/timetable/substitutions
  if (req.method === 'GET' && pathname === '/api/timetable/substitutions') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'timetable', 'view')) return true;

    const schoolId = session.schoolId;
    const { sessionTimes: SESSION_TIMES, sessionCount } = getSessionConfig(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const dateStr = sanitizeText(urlObj.searchParams.get('date') || formatTodayDDMMYYYY(tz), 20);
    if (!parseDDMMYYYY(dateStr)) {
      return sendJson(res, 400, { error: 'Invalid date format. Use DD/MM/YYYY.' });
    }
    const dayCode = dayCodeForDateStr(dateStr);

    const leavesOnDate = db.prepare(`
      SELECT * FROM teacher_leaves
      WHERE school_id = ? AND leave_date = ? AND status IN ('Approved', 'Pending')
      ORDER BY CASE status WHEN 'Approved' THEN 0 ELSE 1 END, teacher_emp_id ASC
    `).all(schoolId, dateStr);

    const allTeachers = db.prepare(`
      SELECT id, emp_id, name, specialty_subject, assigned_classes_json
      FROM users WHERE school_id = ? AND role = 'teacher' AND active = 1 ORDER BY emp_id ASC
    `).all(schoolId);

    const dayAllocs = dayCode === 'SUN' ? [] : db.prepare(`
      SELECT a.*, c.display_name AS class_name, c.room AS class_room,
             s.name AS subject_name, u.name AS teacher_name
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
      JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
      JOIN users u ON u.emp_id = a.teacher_emp_id AND u.school_id = a.school_id
      WHERE a.school_id = ? AND a.academic_year = ? AND a.day_of_week IN ('MON-SAT', ?)
      ORDER BY a.session_number ASC, c.sort_order ASC
    `).all(schoolId, ay, dayCode);

    const activeSubs = db.prepare(`
      SELECT sub.*, c.display_name AS class_name, s.name AS subject_name,
             u1.name AS absent_teacher_name, u2.name AS substitute_teacher_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id AND c.school_id = sub.school_id
      JOIN subjects s ON s.id = sub.subject_id AND s.school_id = sub.school_id
      JOIN users u1 ON u1.emp_id = sub.absent_teacher_emp_id AND u1.school_id = sub.school_id
      JOIN users u2 ON u2.emp_id = sub.substitute_teacher_emp_id AND u2.school_id = sub.school_id
      WHERE sub.school_id = ? AND sub.academic_year = ? AND sub.sub_date = ?
      ORDER BY sub.session_number ASC, c.sort_order ASC
    `).all(schoolId, ay, dateStr);

    const approvedLeaveSet = new Set(leavesOnDate.filter((l) => l.status === 'Approved').map((l) => l.teacher_emp_id));
    const loadCount = new Map();
    const busyBySession = new Map();
    for (let s = 1; s <= sessionCount; s++) busyBySession.set(s, new Set());
    for (const a of dayAllocs) {
      busyBySession.get(a.session_number)?.add(a.teacher_emp_id);
      loadCount.set(a.teacher_emp_id, (loadCount.get(a.teacher_emp_id) || 0) + 1);
    }
    for (const sub of activeSubs) {
      busyBySession.get(sub.session_number)?.add(sub.substitute_teacher_emp_id);
      loadCount.set(sub.substitute_teacher_emp_id, (loadCount.get(sub.substitute_teacher_emp_id) || 0) + 1);
    }

    const leaveEmpSet = new Set(leavesOnDate.map((l) => l.teacher_emp_id));
    const subKeyMap = new Map(activeSubs.map((s) => [`${s.session_number}|${s.class_id}`, s]));

    const affectedSlots = dayAllocs
      .filter((a) => leaveEmpSet.has(a.teacher_emp_id))
      .map((a) => {
        const leaveRow = leavesOnDate.find((l) => l.teacher_emp_id === a.teacher_emp_id);
        const existingSub = subKeyMap.get(`${a.session_number}|${a.class_id}`) || null;
        const busySet = busyBySession.get(a.session_number) || new Set();
        const candidates = allTeachers
          .filter((t) => t.emp_id !== a.teacher_emp_id && !approvedLeaveSet.has(t.emp_id) && !busySet.has(t.emp_id))
          .map((t) => ({
            empId: t.emp_id, name: t.name, specialty: t.specialty_subject,
            specialtyMatch: t.specialty_subject === a.subject_name,
            dailyLoad: loadCount.get(t.emp_id) || 0
          }))
          .sort((x, y) => {
            if (x.specialtyMatch !== y.specialtyMatch) return x.specialtyMatch ? -1 : 1;
            return x.dailyLoad - y.dailyLoad;
          })
          .slice(0, 12);

        return {
          sessionNumber: a.session_number, sessionTime: SESSION_TIMES[a.session_number],
          classId: a.class_id, className: a.class_name, classRoom: a.class_room,
          subjectId: a.subject_id, subjectName: a.subject_name,
          absentTeacherEmpId: a.teacher_emp_id, absentTeacherName: a.teacher_name,
          leaveStatus: leaveRow?.status || 'Pending', existingSubstitution: existingSub, candidates
        };
      });

    return sendJson(res, 200, {
      academicYear: ay, date: dateStr, dayCode,
      canEdit: hasPermission(session.user, 'timetable', 'edit'),
      sessionTimes: SESSION_TIMES, leavesOnDate, affectedSlots,
      substitutions: activeSubs, allAllocations: dayAllocs, teachers: allTeachers
    });
  }

  // POST /api/timetable/substitutions (Atomic 4-way lock)
  if (req.method === 'POST' && pathname === '/api/timetable/substitutions') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'timetable', 'edit')) return true;

    const schoolId = session.schoolId;
    const { sessionCount } = getSessionConfig(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const subDate = sanitizeText(body.date || formatTodayDDMMYYYY(tz), 20);
    const dayCode = dayCodeForDateStr(subDate);
    const sessionNum = Number(body.sessionNumber);
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const absentEmpId = sanitizeText(body.absentTeacherEmpId, 24).toUpperCase();
    const subEmpId = sanitizeText(body.substituteTeacherEmpId, 24).toUpperCase();
    const reason = sanitizeText(body.reason || 'Cover for absent teacher', 160);

    if (!parseDDMMYYYY(subDate)) {
      return sendJson(res, 400, { error: 'Substitution date must be a valid DD/MM/YYYY date.' });
    }
    if (dayCode === 'SUN') {
      return sendJson(res, 400, { error: 'Substitutions cannot be scheduled on Sunday.' });
    }
    if (!Number.isInteger(sessionNum) || sessionNum < 1 || sessionNum > sessionCount || !classId || !subjectId || !absentEmpId || !subEmpId) {
      return sendJson(res, 400, { error: `Date, Session (1-${sessionCount}), Class, Subject, Absent Teacher, and Substitute Teacher are required.` });
    }
    if (absentEmpId === subEmpId) {
      return sendJson(res, 400, { error: 'Substitute teacher cannot be the same as the absent teacher.' });
    }

    let id;
    try {
      id = runInTransaction(db, () => {
        const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        const sub = db.prepare('SELECT id, name FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, schoolId);
        const absentTeacher = db.prepare("SELECT emp_id, name FROM users WHERE school_id = ? AND emp_id = ? AND role = 'teacher'").get(schoolId, absentEmpId);
        const subTeacher = db.prepare("SELECT emp_id, name FROM users WHERE school_id = ? AND emp_id = ? AND role = 'teacher' AND active = 1").get(schoolId, subEmpId);
        if (!cls || !sub || !absentTeacher || !subTeacher) {
          throw Object.assign(new Error('Invalid Class, Subject, Absent Teacher, or active Substitute Teacher.'), { statusCode: 400 });
        }

        const onLeave = db.prepare("SELECT id FROM teacher_leaves WHERE school_id = ? AND teacher_emp_id = ? AND leave_date = ? AND status = 'Approved'")
          .get(schoolId, subEmpId, subDate);
        if (onLeave) {
          throw Object.assign(new Error(`Conflict: ${subTeacher.name} (${subEmpId}) is on Approved Leave on ${subDate}.`), { statusCode: 409 });
        }

        const regularBusy = db.prepare(`
          SELECT a.id, c.display_name AS class_name, s.name AS subject_name
          FROM session_allocations a
          JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
          JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
          WHERE a.school_id = ? AND a.academic_year = ? AND a.day_of_week IN ('MON-SAT', ?) AND a.session_number = ? AND a.teacher_emp_id = ?
        `).get(schoolId, ay, dayCode, sessionNum, subEmpId);
        if (regularBusy) {
          throw Object.assign(new Error(`Conflict: ${subTeacher.name} has regular ${regularBusy.subject_name} in ${regularBusy.class_name} during Session ${sessionNum}.`), { statusCode: 409, conflictType: 'TEACHER_REGULAR_CLASS' });
        }

        const subBusy = db.prepare(`
          SELECT sub.id, c.display_name AS class_name
          FROM substitutions sub
          JOIN classes c ON c.id = sub.class_id AND c.school_id = sub.school_id
          WHERE sub.school_id = ? AND sub.academic_year = ? AND sub.sub_date = ? AND sub.session_number = ? AND sub.substitute_teacher_emp_id = ?
        `).get(schoolId, ay, subDate, sessionNum, subEmpId);
        if (subBusy) {
          throw Object.assign(new Error(`Conflict: ${subTeacher.name} is already substituting for ${subBusy.class_name} in Session ${sessionNum} on ${subDate}.`), { statusCode: 409, conflictType: 'TEACHER_SUB_BUSY' });
        }

        const classSub = db.prepare(`
          SELECT id FROM substitutions
          WHERE school_id = ? AND academic_year = ? AND sub_date = ? AND session_number = ? AND class_id = ?
        `).get(schoolId, ay, subDate, sessionNum, classId);
        if (classSub) {
          throw Object.assign(new Error(`Conflict: ${cls.display_name} already has a substitution assigned for Session ${sessionNum} on ${subDate}.`), { statusCode: 409, conflictType: 'CLASS_ALREADY_COVERED' });
        }

        const subId = 'sub_' + generateRandomHex(8);
        db.prepare(`
          INSERT INTO substitutions (
            id, school_id, academic_year, sub_date, day_of_week, session_number, class_id, subject_id,
            absent_teacher_emp_id, substitute_teacher_emp_id, reason, assigned_by_emp_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(subId, schoolId, ay, subDate, dayCode, sessionNum, classId, subjectId, absentEmpId, subEmpId, reason, session.user.empId, new Date().toISOString());

        recordAuditLog(db, req, session.user, 'SUBSTITUTION_ASSIGNED', `${cls.display_name} · S${sessionNum} (${subDate})`, `${subTeacher.name} (${subEmpId}) covering for ${absentEmpId}`, schoolId);
        return subId;
      }, { immediate: true });
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE constraint failed')) {
        return sendJson(res, 409, { error: 'Substitution conflict detected. Please refresh.' });
      }
      const payload = { error: err.message || 'Substitution failed' };
      if (err.conflictType) payload.conflictType = err.conflictType;
      return sendJson(res, err.statusCode || 500, payload);
    }

    return sendJson(res, 201, { id });
  }

  // DELETE /api/timetable/substitutions/:id
  const delSubMatch = pathname.match(/^\/api\/timetable\/substitutions\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'DELETE' && delSubMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'timetable', 'edit')) return true;

    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const existing = db.prepare('SELECT * FROM substitutions WHERE id = ? AND school_id = ? AND academic_year = ?').get(delSubMatch[1], schoolId, ay);
    if (!existing) return sendJson(res, 404, { error: 'Substitution record not found' });

    runInTransaction(db, () => {
      db.prepare('DELETE FROM substitutions WHERE id = ? AND school_id = ?').run(existing.id, schoolId);
      recordAuditLog(db, req, session.user, 'SUBSTITUTION_REMOVED', `${existing.class_id} · S${existing.session_number} (${existing.sub_date})`, `Removed ${existing.substitute_teacher_emp_id}`, schoolId);
    });
    return sendJson(res, 200, { deleted: true });
  }

  // GET /api/teacher/dashboard
  if (req.method === 'GET' && pathname === '/api/teacher/dashboard') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const schoolId = session.schoolId;
    const { sessionTimes: SESSION_TIMES } = getSessionConfig(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const todayStr = formatTodayDDMMYYYY(tz);
    const dayCode = dayCodeForDateStr(todayStr);

    let targetEmpId = session.user.empId;
    if (session.user.role === 'admin' && urlObj.searchParams.get('teacherEmpId')) {
      targetEmpId = sanitizeText(urlObj.searchParams.get('teacherEmpId'), 24).toUpperCase();
    }

    const teacherRow = db.prepare("SELECT * FROM users WHERE school_id = ? AND emp_id = ? AND role = 'teacher'").get(schoolId, targetEmpId);
    if (session.user.role === 'admin' && urlObj.searchParams.get('teacherEmpId') && !teacherRow) {
      return sendJson(res, 404, { error: 'Teacher not found in this school.' });
    }
    const assignedIds = teacherRow ? safeJsonParse(teacherRow.assigned_classes_json, []) : [];

    const assignedClasses = assignedIds.length > 0
      ? db.prepare(`
          SELECT c.id, c.display_name, c.room, c.class_teacher_emp_id,
                 COUNT(DISTINCT s.id) AS total_students,
                 COALESCE(SUM(CASE WHEN a.status IN ('Present', 'Late', 'Half-Day') THEN 1 ELSE 0 END), 0) AS present_count,
                 COALESCE(SUM(CASE WHEN a.status IN ('Present', 'Absent', 'Late', 'Half-Day') THEN 1 ELSE 0 END), 0) AS marked_count
          FROM classes c
          LEFT JOIN students s ON s.school_id = c.school_id AND s.class_id = c.id AND s.academic_year = ? AND s.status = 'Active'
          LEFT JOIN attendance_records a ON a.school_id = s.school_id AND a.student_id = s.id AND a.attendance_date = ? AND a.academic_year = ?
          WHERE c.school_id = ? AND c.id IN (${assignedIds.map(() => '?').join(',')})
          GROUP BY c.id
          ORDER BY c.sort_order ASC
        `).all(ay, todayStr, ay, schoolId, ...assignedIds)
      : [];

    const regularSchedule = dayCode === 'SUN' ? [] : db.prepare(`
      SELECT a.session_number, a.class_id, c.display_name AS class_name, c.room AS class_room,
             s.name AS subject_name, a.day_of_week
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
      JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
      WHERE a.school_id = ? AND a.academic_year = ? AND a.teacher_emp_id = ? AND a.day_of_week IN ('MON-SAT', ?)
      ORDER BY a.session_number ASC
    `).all(schoolId, ay, targetEmpId, dayCode);

    const subDuties = db.prepare(`
      SELECT sub.session_number, sub.class_id, c.display_name AS class_name, c.room AS class_room,
             s.name AS subject_name, sub.absent_teacher_emp_id, u.name AS absent_teacher_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id AND c.school_id = sub.school_id
      JOIN subjects s ON s.id = sub.subject_id AND s.school_id = sub.school_id
      JOIN users u ON u.emp_id = sub.absent_teacher_emp_id AND u.school_id = sub.school_id
      WHERE sub.school_id = ? AND sub.academic_year = ? AND sub.sub_date = ? AND sub.substitute_teacher_emp_id = ?
      ORDER BY sub.session_number ASC
    `).all(schoolId, ay, todayStr, targetEmpId);

    const homeworkCount = db.prepare('SELECT COUNT(*) AS cnt FROM homework_items WHERE school_id = ? AND academic_year = ? AND created_by_emp_id = ?')
      .get(schoolId, ay, targetEmpId).cnt;
    const recentHomework = db.prepare(`
      SELECT h.id, h.title, h.assignment_type, h.due_date, c.display_name AS class_name, s.name AS subject_name
      FROM homework_items h
      JOIN classes c ON c.id = h.class_id AND c.school_id = h.school_id
      JOIN subjects s ON s.id = h.subject_id AND s.school_id = h.school_id
      WHERE h.school_id = ? AND h.academic_year = ? AND h.created_by_emp_id = ?
      ORDER BY h.rowid DESC LIMIT 5
    `).all(schoolId, ay, targetEmpId);

    const notices = db.prepare(`
      SELECT id, title, category, priority, created_at
      FROM notices
      WHERE school_id = ? AND academic_year = ? AND is_archived = 0 AND audience IN ('all', 'teachers')
      ORDER BY is_pinned DESC, rowid DESC
      LIMIT 5
    `).all(schoolId, ay);

    const leaves = db.prepare(`
      SELECT id, leave_date, leave_type, reason, status, created_at
      FROM teacher_leaves
      WHERE school_id = ? AND teacher_emp_id = ?
      ORDER BY rowid DESC
      LIMIT 5
    `).all(schoolId, targetEmpId);

    return sendJson(res, 200, {
      academicYear: ay, today: todayStr, dayCode,
      teacher: {
        empId: teacherRow?.emp_id || session.user.empId,
        name: teacherRow?.name || session.user.name,
        designation: teacherRow?.designation || session.user.designation,
        specialtySubject: teacherRow?.specialty_subject || session.user.specialtySubject || ''
      },
      sessionTimes: SESSION_TIMES, assignedClasses, regularSchedule, subDuties,
      homeworkCount, recentHomework, notices, leaves
    });
  }

  // GET /api/teacher/timetable
  if (req.method === 'GET' && pathname === '/api/teacher/timetable') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const schoolId = session.schoolId;
    const { sessionTimes: SESSION_TIMES } = getSessionConfig(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    let targetEmpId = session.user.empId;
    if (session.user.role === 'admin' && urlObj.searchParams.get('teacherEmpId')) {
      targetEmpId = sanitizeText(urlObj.searchParams.get('teacherEmpId'), 24).toUpperCase();
    }

    const allocations = db.prepare(`
      SELECT a.*, c.display_name AS class_name, c.room AS class_room, s.name AS subject_name, s.code AS subject_code
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
      JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
      WHERE a.school_id = ? AND a.academic_year = ? AND a.teacher_emp_id = ?
      ORDER BY a.session_number ASC
    `).all(schoolId, ay, targetEmpId);

    const substitutionDuties = db.prepare(`
      SELECT sub.*, c.display_name AS class_name, c.room AS class_room, s.name AS subject_name,
             u.name AS absent_teacher_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id AND c.school_id = sub.school_id
      JOIN subjects s ON s.id = sub.subject_id AND s.school_id = sub.school_id
      JOIN users u ON u.emp_id = sub.absent_teacher_emp_id AND u.school_id = sub.school_id
      WHERE sub.school_id = ? AND sub.academic_year = ? AND sub.substitute_teacher_emp_id = ?
    `).all(schoolId, ay, targetEmpId).sort((a, b) => {
      const da = ddmmyyyyToSortKey(a.sub_date);
      const dbk = ddmmyyyyToSortKey(b.sub_date);
      if (da !== dbk) return dbk.localeCompare(da);
      return a.session_number - b.session_number;
    });

    const leaves = db.prepare(`
      SELECT * FROM teacher_leaves
      WHERE school_id = ? AND teacher_emp_id = ?
      ORDER BY rowid DESC
    `).all(schoolId, targetEmpId);

    return sendJson(res, 200, {
      academicYear: ay, teacherEmpId: targetEmpId, sessionTimes: SESSION_TIMES,
      days: VALID_DAYS, allocations, substitutionDuties, leaves
    });
  }

  // POST /api/teacher/leaves
  if (req.method === 'POST' && pathname === '/api/teacher/leaves') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher'])) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const body = await readJsonBody(req);
    const leaveDate = sanitizeText(body.leaveDate, 20);
    const leaveType = VALID_LEAVE_TYPES.includes(body.leaveType) ? body.leaveType : '';
    const reason = sanitizeText(body.reason, 240);

    if (!parseDDMMYYYY(leaveDate)) {
      return sendJson(res, 400, { error: 'Leave date must be a valid DD/MM/YYYY date.' });
    }
    if (compareDateWithToday(leaveDate, tz) === -1) {
      return sendJson(res, 400, { error: 'Cannot apply leave for a past date.' });
    }
    if (!leaveType || !reason) {
      return sendJson(res, 400, { error: 'Leave type and reason are required.' });
    }

    const leaveId = 'lv_' + generateRandomHex(8);
    const approvalId = 'apr_' + generateRandomHex(8);
    const todayStr = formatTodayDDMMYYYY(tz);

    try {
      runInTransaction(db, () => {
        const dup = db.prepare(`
          SELECT id FROM teacher_leaves
          WHERE school_id = ? AND teacher_emp_id = ? AND leave_date = ? AND status IN ('Pending', 'Approved')
        `).get(schoolId, session.user.empId, leaveDate);
        if (dup) {
          throw Object.assign(new Error(`You already have a ${leaveDate} leave request on file.`), { statusCode: 409 });
        }

        db.prepare(`
          INSERT INTO teacher_leaves (
            id, school_id, teacher_emp_id, teacher_name, leave_date, leave_type, reason,
            status, approval_id, decided_by, decided_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Pending', ?, '', '', ?)
        `).run(leaveId, schoolId, session.user.empId, session.user.name, leaveDate, leaveType, reason, approvalId, todayStr);

        db.prepare(`
          INSERT INTO approval_queue (
            id, school_id, academic_year, type, badge_label, title, subtitle, requester_emp_id, requester_name,
            target_ref, amount, status, created_at
          ) VALUES (?, ?, ?, 'leave', 'Teacher Leave', ?, ?, ?, ?, ?, 0, 'Pending', ?)
        `).run(
          approvalId, schoolId, ay,
          `${session.user.name} (${session.user.specialtySubject || session.user.designation})`,
          `${leaveDate} · ${leaveType} — ${reason}`,
          session.user.empId, session.user.name, leaveId, todayStr
        );

        recordAuditLog(db, req, session.user, 'LEAVE_REQUESTED', leaveDate, `${leaveType}: ${reason}`, schoolId);
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Leave request failed' });
    }

    return sendJson(res, 201, { id: leaveId, approvalId, status: 'Pending' });
  }

  // DELETE /api/teacher/leaves/:id
  const delLeaveMatch = pathname.match(/^\/api\/teacher\/leaves\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'DELETE' && delLeaveMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher'])) return true;

    const schoolId = session.schoolId;
    try {
      runInTransaction(db, () => {
        const row = db.prepare('SELECT * FROM teacher_leaves WHERE id = ? AND school_id = ?').get(delLeaveMatch[1], schoolId);
        if (!row) throw Object.assign(new Error('Leave request not found'), { statusCode: 404 });
        if (row.teacher_emp_id !== session.user.empId) {
          throw Object.assign(new Error('Forbidden: you can only cancel your own leave requests.'), { statusCode: 403 });
        }
        if (row.status !== 'Pending') {
          throw Object.assign(new Error(`Cannot cancel leave that is already ${row.status}.`), { statusCode: 409 });
        }

        db.prepare("UPDATE teacher_leaves SET status = 'Cancelled' WHERE id = ? AND school_id = ?").run(row.id, schoolId);
        if (row.approval_id) {
          db.prepare("UPDATE approval_queue SET status = 'Cancelled', decided_by = ?, decided_at = ? WHERE id = ? AND school_id = ? AND status = 'Pending'")
            .run(session.user.empId, new Date().toISOString(), row.approval_id, schoolId);
        }
        recordAuditLog(db, req, session.user, 'LEAVE_CANCELLED', row.leave_date, `Cancelled ${row.leave_type}`, schoolId);
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Leave cancellation failed' });
    }

    return sendJson(res, 200, { cancelled: true });
  }

  return false;
}

module.exports = { handleTimetableRoutes };
