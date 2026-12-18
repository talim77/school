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
const { formatTodayDDMMYYYY } = require('../db/seed');

const VALID_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const VALID_LEAVE_TYPES = ['Casual Leave', 'Medical Leave', 'Duty / Exam Leave', 'Half-Day'];
const SESSION_TIMES = {
  1: '09:00 – 09:45',
  2: '09:45 – 10:30',
  3: '10:30 – 11:15',
  4: '11:30 – 12:15',
  5: '12:15 – 01:00',
  6: '01:45 – 02:30',
  7: '02:30 – 03:15',
  8: '03:15 – 04:00'
};

function parseDDMMYYYY(str) {
  const m = String(str || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function dayCodeForDateStr(dateStr) {
  const d = parseDDMMYYYY(dateStr);
  if (!d) return 'MON';
  const idx = d.getDay(); // 0=Sun..6=Sat
  const map = ['MON', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  return map[idx] || 'MON';
}

/**
 * Screens #16, #17, #18:
 * - Screen #16: Timetable & Smart Substitution Manager (Admin & Staff with timetable perms)
 * - Screen #17: Teacher Workspace Dashboard (Teacher & Admin)
 * - Screen #18: Teacher My Timetable & Leave Requests (Teacher & Admin)
 */
async function handleTimetableRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/timetable?mode=class|teacher&targetId=...&date=DD/MM/YYYY
  if (req.method === 'GET' && pathname === '/api/timetable') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'timetable', 'view')) return true;

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || '2026-27';
    const mode = sanitizeText(urlObj.searchParams.get('mode') || 'class', 16) === 'teacher' ? 'teacher' : 'class';
    const dateStr = sanitizeText(urlObj.searchParams.get('date') || formatTodayDDMMYYYY(), 20);

    const classes = db.prepare('SELECT id, display_name, room, class_teacher_emp_id FROM classes ORDER BY sort_order ASC').all();
    const teachers = db.prepare("SELECT id, emp_id, name, specialty_subject FROM users WHERE role = 'teacher' AND active = 1 ORDER BY emp_id ASC").all();
    const subjects = db.prepare('SELECT id, name, code FROM subjects ORDER BY name ASC').all();

    let targetId = sanitizeText(urlObj.searchParams.get('targetId') || '', 40);
    if (mode === 'class' && !classes.some((c) => c.id === targetId)) {
      targetId = classes[0]?.id || '';
    }
    if (mode === 'teacher' && !teachers.some((t) => t.emp_id === targetId)) {
      targetId = teachers[0]?.emp_id || '';
    }

    const whereClause = mode === 'class' ? 'a.class_id = ?' : 'a.teacher_emp_id = ?';
    const rawAllocs = db.prepare(`
      SELECT a.*, c.display_name AS class_name, c.room AS class_room,
             s.name AS subject_name, s.code AS subject_code, u.name AS teacher_name
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id
      JOIN subjects s ON s.id = a.subject_id
      JOIN users u ON u.emp_id = a.teacher_emp_id
      WHERE a.academic_year = ? AND ${whereClause}
      ORDER BY a.session_number ASC
    `).all(ay, targetId);

    const subWhere = mode === 'class' ? 'sub.class_id = ?' : '(sub.substitute_teacher_emp_id = ? OR sub.absent_teacher_emp_id = ?)';
    const subParams = mode === 'class' ? [ay, dateStr, targetId] : [ay, dateStr, targetId, targetId];
    const dateSubs = db.prepare(`
      SELECT sub.*, c.display_name AS class_name, s.name AS subject_name,
             u1.name AS absent_teacher_name, u2.name AS substitute_teacher_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id
      JOIN subjects s ON s.id = sub.subject_id
      JOIN users u1 ON u1.emp_id = sub.absent_teacher_emp_id
      JOIN users u2 ON u2.emp_id = sub.substitute_teacher_emp_id
      WHERE sub.academic_year = ? AND sub.sub_date = ? AND ${subWhere}
      ORDER BY sub.session_number ASC
    `).all(...subParams);

    return sendJson(res, 200, {
      academicYear: ay,
      mode,
      targetId,
      date: dateStr,
      canEdit: hasPermission(session.user, 'timetable', 'edit'),
      sessionTimes: SESSION_TIMES,
      days: VALID_DAYS,
      classes,
      teachers,
      subjects,
      allocations: rawAllocs,
      substitutions: dateSubs
    });
  }

  // GET /api/timetable/substitutions?date=DD/MM/YYYY
  if (req.method === 'GET' && pathname === '/api/timetable/substitutions') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'timetable', 'view')) return true;

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || '2026-27';
    const dateStr = sanitizeText(urlObj.searchParams.get('date') || formatTodayDDMMYYYY(), 20);
    const dayCode = dayCodeForDateStr(dateStr);

    const leavesOnDate = db.prepare(`
      SELECT * FROM teacher_leaves
      WHERE leave_date = ? AND status IN ('Approved', 'Pending')
      ORDER BY CASE status WHEN 'Approved' THEN 0 ELSE 1 END, teacher_emp_id ASC
    `).all(dateStr);

    const allTeachers = db.prepare(`
      SELECT id, emp_id, name, specialty_subject, assigned_classes_json
      FROM users WHERE role = 'teacher' AND active = 1 ORDER BY emp_id ASC
    `).all();

    const dayAllocs = db.prepare(`
      SELECT a.*, c.display_name AS class_name, c.room AS class_room,
             s.name AS subject_name, u.name AS teacher_name
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id
      JOIN subjects s ON s.id = a.subject_id
      JOIN users u ON u.emp_id = a.teacher_emp_id
      WHERE a.academic_year = ? AND a.day_of_week IN ('MON-SAT', ?)
      ORDER BY a.session_number ASC, c.sort_order ASC
    `).all(ay, dayCode);

    const activeSubs = db.prepare(`
      SELECT sub.*, c.display_name AS class_name, s.name AS subject_name,
             u1.name AS absent_teacher_name, u2.name AS substitute_teacher_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id
      JOIN subjects s ON s.id = sub.subject_id
      JOIN users u1 ON u1.emp_id = sub.absent_teacher_emp_id
      JOIN users u2 ON u2.emp_id = sub.substitute_teacher_emp_id
      WHERE sub.academic_year = ? AND sub.sub_date = ?
      ORDER BY sub.session_number ASC, c.sort_order ASC
    `).all(ay, dateStr);

    // Compute daily load & leave set to rank smart substitute candidates
    const approvedLeaveSet = new Set(
      leavesOnDate.filter((l) => l.status === 'Approved').map((l) => l.teacher_emp_id)
    );

    const loadCount = new Map();
    const busyBySession = new Map();
    for (let s = 1; s <= 8; s++) busyBySession.set(s, new Set());
    for (const a of dayAllocs) {
      busyBySession.get(a.session_number)?.add(a.teacher_emp_id);
      loadCount.set(a.teacher_emp_id, (loadCount.get(a.teacher_emp_id) || 0) + 1);
    }
    for (const sub of activeSubs) {
      busyBySession.get(sub.session_number)?.add(sub.substitute_teacher_emp_id);
      loadCount.set(sub.substitute_teacher_emp_id, (loadCount.get(sub.substitute_teacher_emp_id) || 0) + 1);
    }

    // Build affected slots for teachers on leave (or allow manual slot selection)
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
            empId: t.emp_id,
            name: t.name,
            specialty: t.specialty_subject,
            specialtyMatch: t.specialty_subject === a.subject_name,
            dailyLoad: loadCount.get(t.emp_id) || 0
          }))
          .sort((x, y) => {
            if (x.specialtyMatch !== y.specialtyMatch) return x.specialtyMatch ? -1 : 1;
            return x.dailyLoad - y.dailyLoad;
          })
          .slice(0, 12);

        return {
          sessionNumber: a.session_number,
          sessionTime: SESSION_TIMES[a.session_number],
          classId: a.class_id,
          className: a.class_name,
          classRoom: a.class_room,
          subjectId: a.subject_id,
          subjectName: a.subject_name,
          absentTeacherEmpId: a.teacher_emp_id,
          absentTeacherName: a.teacher_name,
          leaveStatus: leaveRow?.status || 'Pending',
          existingSubstitution: existingSub,
          candidates
        };
      });

    return sendJson(res, 200, {
      academicYear: ay,
      date: dateStr,
      dayCode,
      canEdit: hasPermission(session.user, 'timetable', 'edit'),
      sessionTimes: SESSION_TIMES,
      leavesOnDate,
      affectedSlots,
      substitutions: activeSubs,
      allAllocations: dayAllocs,
      teachers: allTeachers
    });
  }

  // POST /api/timetable/substitutions (assign a smart substitute with 4-way conflict check)
  if (req.method === 'POST' && pathname === '/api/timetable/substitutions') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'timetable', 'edit')) return true;

    const body = await readJsonBody(req);
    const ay = session.academicYear || '2026-27';
    const subDate = sanitizeText(body.date || formatTodayDDMMYYYY(), 20);
    const dayCode = dayCodeForDateStr(subDate);
    const sessionNum = Number(body.sessionNumber);
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const absentEmpId = sanitizeText(body.absentTeacherEmpId, 24).toUpperCase();
    const subEmpId = sanitizeText(body.substituteTeacherEmpId, 24).toUpperCase();
    const reason = sanitizeText(body.reason || 'Cover for absent teacher', 160);

    if (!parseDDMMYYYY(subDate)) {
      return sendJson(res, 400, { error: 'Substitution date must be in DD/MM/YYYY format.' });
    }
    if (!Number.isInteger(sessionNum) || sessionNum < 1 || sessionNum > 8 || !classId || !subjectId || !absentEmpId || !subEmpId) {
      return sendJson(res, 400, { error: 'Date, Session (1-8), Class, Subject, Absent Teacher, and Substitute Teacher are required.' });
    }
    if (absentEmpId === subEmpId) {
      return sendJson(res, 400, { error: 'Substitute teacher cannot be the same as the absent teacher.' });
    }

    const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ?').get(classId);
    const sub = db.prepare('SELECT id, name FROM subjects WHERE id = ?').get(subjectId);
    const subTeacher = db.prepare("SELECT emp_id, name FROM users WHERE emp_id = ? AND role = 'teacher' AND active = 1").get(subEmpId);
    if (!cls || !sub || !subTeacher) {
      return sendJson(res, 400, { error: 'Invalid Class, Subject, or active Substitute Teacher.' });
    }

    // Guard 1: Check if substitute teacher is on Approved leave that day
    const onLeave = db.prepare("SELECT id FROM teacher_leaves WHERE teacher_emp_id = ? AND leave_date = ? AND status = 'Approved'")
      .get(subEmpId, subDate);
    if (onLeave) {
      return sendJson(res, 409, { error: `Conflict: ${subTeacher.name} (${subEmpId}) is on Approved Leave on ${subDate}.` });
    }

    // Guard 2: Check if substitute teacher already has a regular class in this session
    const regularBusy = db.prepare(`
      SELECT a.id, c.display_name AS class_name, s.name AS subject_name
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id
      JOIN subjects s ON s.id = a.subject_id
      WHERE a.academic_year = ? AND a.day_of_week IN ('MON-SAT', ?) AND a.session_number = ? AND a.teacher_emp_id = ?
    `).get(ay, dayCode, sessionNum, subEmpId);
    if (regularBusy) {
      return sendJson(res, 409, {
        conflictType: 'TEACHER_REGULAR_CLASS',
        error: `Conflict: ${subTeacher.name} has regular ${regularBusy.subject_name} in ${regularBusy.class_name} during Session ${sessionNum}.`
      });
    }

    // Guard 3: Check if substitute teacher already assigned to another substitution in same slot
    const subBusy = db.prepare(`
      SELECT sub.id, c.display_name AS class_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id
      WHERE sub.academic_year = ? AND sub.sub_date = ? AND sub.session_number = ? AND sub.substitute_teacher_emp_id = ?
    `).get(ay, subDate, sessionNum, subEmpId);
    if (subBusy) {
      return sendJson(res, 409, {
        conflictType: 'TEACHER_SUB_BUSY',
        error: `Conflict: ${subTeacher.name} is already substituting for ${subBusy.class_name} in Session ${sessionNum} on ${subDate}.`
      });
    }

    // Guard 4: Check if class already has a substitution in this slot
    const classSub = db.prepare(`
      SELECT id FROM substitutions
      WHERE academic_year = ? AND sub_date = ? AND session_number = ? AND class_id = ?
    `).get(ay, subDate, sessionNum, classId);
    if (classSub) {
      return sendJson(res, 409, {
        conflictType: 'CLASS_ALREADY_COVERED',
        error: `Conflict: ${cls.display_name} already has a substitution assigned for Session ${sessionNum} on ${subDate}.`
      });
    }

    const id = 'sub_' + generateRandomHex(8);
    db.prepare(`
      INSERT INTO substitutions (
        id, academic_year, sub_date, day_of_week, session_number, class_id, subject_id,
        absent_teacher_emp_id, substitute_teacher_emp_id, reason, assigned_by_emp_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, ay, subDate, dayCode, sessionNum, classId, subjectId, absentEmpId, subEmpId, reason, session.user.empId, new Date().toISOString());

    recordAuditLog(db, req, session.user, 'SUBSTITUTION_ASSIGNED', `${cls.display_name} · S${sessionNum} (${subDate})`, `${subTeacher.name} (${subEmpId}) covering for ${absentEmpId}`);
    return sendJson(res, 201, { id });
  }

  // DELETE /api/timetable/substitutions/:id
  const delSubMatch = pathname.match(/^\/api\/timetable\/substitutions\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'DELETE' && delSubMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'timetable', 'edit')) return true;

    const existing = db.prepare('SELECT * FROM substitutions WHERE id = ?').get(delSubMatch[1]);
    if (!existing) return sendJson(res, 404, { error: 'Substitution record not found' });

    db.prepare('DELETE FROM substitutions WHERE id = ?').run(existing.id);
    recordAuditLog(db, req, session.user, 'SUBSTITUTION_REMOVED', `${existing.class_id} · S${existing.session_number} (${existing.sub_date})`, `Removed ${existing.substitute_teacher_emp_id}`);
    return sendJson(res, 200, { deleted: true });
  }

  // GET /api/teacher/dashboard (Screen #17: Teacher Workspace Dashboard)
  if (req.method === 'GET' && pathname === '/api/teacher/dashboard') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || '2026-27';
    const todayStr = formatTodayDDMMYYYY();
    const dayCode = dayCodeForDateStr(todayStr);

    let targetEmpId = session.user.empId;
    if (session.user.role === 'admin' && urlObj.searchParams.get('teacherEmpId')) {
      targetEmpId = sanitizeText(urlObj.searchParams.get('teacherEmpId'), 24).toUpperCase();
    }

    const teacherRow = db.prepare("SELECT * FROM users WHERE emp_id = ? AND role = 'teacher'").get(targetEmpId);
    const assignedIds = teacherRow
      ? JSON.parse(teacherRow.assigned_classes_json || '[]')
      : [];

    const assignedClasses = assignedIds.length > 0
      ? db.prepare(`
          SELECT c.id, c.display_name, c.room, c.class_teacher_emp_id,
                 COUNT(DISTINCT s.id) AS total_students,
                 COALESCE(SUM(CASE WHEN a.status IN ('Present', 'Late', 'Half-Day') THEN 1 ELSE 0 END), 0) AS present_count,
                 COALESCE(SUM(CASE WHEN a.status IN ('Present', 'Absent', 'Late', 'Half-Day') THEN 1 ELSE 0 END), 0) AS marked_count
          FROM classes c
          LEFT JOIN students s ON s.class_id = c.id AND s.academic_year = ?
          LEFT JOIN attendance_records a ON a.student_id = s.id AND a.attendance_date = ? AND a.academic_year = ?
          WHERE c.id IN (${assignedIds.map(() => '?').join(',')})
          GROUP BY c.id
          ORDER BY c.sort_order ASC
        `).all(ay, todayStr, ay, ...assignedIds)
      : [];

    const regularSchedule = db.prepare(`
      SELECT a.session_number, a.class_id, c.display_name AS class_name, c.room AS class_room,
             s.name AS subject_name, a.day_of_week
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id
      JOIN subjects s ON s.id = a.subject_id
      WHERE a.academic_year = ? AND a.teacher_emp_id = ? AND a.day_of_week IN ('MON-SAT', ?)
      ORDER BY a.session_number ASC
    `).all(ay, targetEmpId, dayCode);

    const subDuties = db.prepare(`
      SELECT sub.session_number, sub.class_id, c.display_name AS class_name, c.room AS class_room,
             s.name AS subject_name, sub.absent_teacher_emp_id, u.name AS absent_teacher_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id
      JOIN subjects s ON s.id = sub.subject_id
      JOIN users u ON u.emp_id = sub.absent_teacher_emp_id
      WHERE sub.academic_year = ? AND sub.sub_date = ? AND sub.substitute_teacher_emp_id = ?
      ORDER BY sub.session_number ASC
    `).all(ay, todayStr, targetEmpId);

    const homeworkCount = db.prepare('SELECT COUNT(*) AS cnt FROM homework_items WHERE academic_year = ? AND created_by_emp_id = ?')
      .get(ay, targetEmpId).cnt;
    const recentHomework = db.prepare(`
      SELECT h.id, h.title, h.assignment_type, h.due_date, c.display_name AS class_name, s.name AS subject_name
      FROM homework_items h
      JOIN classes c ON c.id = h.class_id
      JOIN subjects s ON s.id = h.subject_id
      WHERE h.academic_year = ? AND h.created_by_emp_id = ?
      ORDER BY h.rowid DESC LIMIT 5
    `).all(ay, targetEmpId);

    const notices = db.prepare(`
      SELECT id, title, category, priority, created_at
      FROM notices
      WHERE is_archived = 0 AND audience IN ('all', 'teachers')
      ORDER BY is_pinned DESC, rowid DESC
      LIMIT 5
    `).all();

    const leaves = db.prepare(`
      SELECT id, leave_date, leave_type, reason, status, created_at
      FROM teacher_leaves
      WHERE teacher_emp_id = ?
      ORDER BY rowid DESC
      LIMIT 5
    `).all(targetEmpId);

    return sendJson(res, 200, {
      academicYear: ay,
      today: todayStr,
      dayCode,
      teacher: {
        empId: teacherRow?.emp_id || session.user.empId,
        name: teacherRow?.name || session.user.name,
        designation: teacherRow?.designation || session.user.designation,
        specialtySubject: teacherRow?.specialty_subject || session.user.specialtySubject || ''
      },
      sessionTimes: SESSION_TIMES,
      assignedClasses,
      regularSchedule,
      subDuties,
      homeworkCount,
      recentHomework,
      notices,
      leaves
    });
  }

  // GET /api/teacher/timetable (Screen #18: Teacher My Timetable & Leave Requests)
  if (req.method === 'GET' && pathname === '/api/teacher/timetable') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || '2026-27';
    let targetEmpId = session.user.empId;
    if (session.user.role === 'admin' && urlObj.searchParams.get('teacherEmpId')) {
      targetEmpId = sanitizeText(urlObj.searchParams.get('teacherEmpId'), 24).toUpperCase();
    }

    const allocations = db.prepare(`
      SELECT a.*, c.display_name AS class_name, c.room AS class_room, s.name AS subject_name, s.code AS subject_code
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id
      JOIN subjects s ON s.id = a.subject_id
      WHERE a.academic_year = ? AND a.teacher_emp_id = ?
      ORDER BY a.session_number ASC
    `).all(ay, targetEmpId);

    const substitutionDuties = db.prepare(`
      SELECT sub.*, c.display_name AS class_name, c.room AS class_room, s.name AS subject_name,
             u.name AS absent_teacher_name
      FROM substitutions sub
      JOIN classes c ON c.id = sub.class_id
      JOIN subjects s ON s.id = sub.subject_id
      JOIN users u ON u.emp_id = sub.absent_teacher_emp_id
      WHERE sub.academic_year = ? AND sub.substitute_teacher_emp_id = ?
      ORDER BY sub.sub_date DESC, sub.session_number ASC
    `).all(ay, targetEmpId);

    const leaves = db.prepare(`
      SELECT * FROM teacher_leaves
      WHERE teacher_emp_id = ?
      ORDER BY rowid DESC
    `).all(targetEmpId);

    return sendJson(res, 200, {
      academicYear: ay,
      teacherEmpId: targetEmpId,
      sessionTimes: SESSION_TIMES,
      days: VALID_DAYS,
      allocations,
      substitutionDuties,
      leaves
    });
  }

  // POST /api/teacher/leaves (Submit Leave Request -> creates teacher_leaves + linked approval_queue item)
  if (req.method === 'POST' && pathname === '/api/teacher/leaves') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher'])) return true;

    const body = await readJsonBody(req);
    const leaveDate = sanitizeText(body.leaveDate, 20);
    const leaveType = VALID_LEAVE_TYPES.includes(body.leaveType) ? body.leaveType : '';
    const reason = sanitizeText(body.reason, 240);

    if (!parseDDMMYYYY(leaveDate)) {
      return sendJson(res, 400, { error: 'Leave date must be in DD/MM/YYYY format.' });
    }
    if (!leaveType || !reason) {
      return sendJson(res, 400, { error: 'Leave type and reason are required.' });
    }

    const dup = db.prepare(`
      SELECT id FROM teacher_leaves
      WHERE teacher_emp_id = ? AND leave_date = ? AND status IN ('Pending', 'Approved')
    `).get(session.user.empId, leaveDate);
    if (dup) {
      return sendJson(res, 409, { error: `You already have a ${leaveDate} leave request on file.` });
    }

    const leaveId = 'lv_' + generateRandomHex(8);
    const approvalId = 'apr_' + generateRandomHex(8);
    const todayStr = formatTodayDDMMYYYY();

    db.exec('BEGIN');
    try {
      db.prepare(`
        INSERT INTO teacher_leaves (
          id, teacher_emp_id, teacher_name, leave_date, leave_type, reason,
          status, approval_id, decided_by, decided_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, '', '', ?)
      `).run(leaveId, session.user.empId, session.user.name, leaveDate, leaveType, reason, approvalId, todayStr);

      db.prepare(`
        INSERT INTO approval_queue (
          id, type, badge_label, title, subtitle, requester_emp_id, requester_name,
          target_ref, amount, status, created_at
        ) VALUES (?, 'leave', 'Teacher Leave', ?, ?, ?, ?, ?, 0, 'Pending', ?)
      `).run(
        approvalId,
        `${session.user.name} (${session.user.specialtySubject || session.user.designation})`,
        `${leaveDate} · ${leaveType} — ${reason}`,
        session.user.empId,
        session.user.name,
        leaveId,
        todayStr
      );

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, req, session.user, 'LEAVE_REQUESTED', leaveDate, `${leaveType}: ${reason}`);
    return sendJson(res, 201, { id: leaveId, approvalId, status: 'Pending' });
  }

  // DELETE /api/teacher/leaves/:id (Cancel own Pending leave)
  const delLeaveMatch = pathname.match(/^\/api\/teacher\/leaves\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'DELETE' && delLeaveMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher'])) return true;

    const row = db.prepare('SELECT * FROM teacher_leaves WHERE id = ?').get(delLeaveMatch[1]);
    if (!row) return sendJson(res, 404, { error: 'Leave request not found' });
    if (row.teacher_emp_id !== session.user.empId) {
      return sendJson(res, 403, { error: 'Forbidden: you can only cancel your own leave requests.' });
    }
    if (row.status !== 'Pending') {
      return sendJson(res, 409, { error: `Cannot cancel leave that is already ${row.status}.` });
    }

    db.exec('BEGIN');
    try {
      db.prepare("UPDATE teacher_leaves SET status = 'Cancelled' WHERE id = ?").run(row.id);
      if (row.approval_id) {
        db.prepare("UPDATE approval_queue SET status = 'Rejected', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'Pending'")
          .run(session.user.empId, new Date().toISOString(), row.approval_id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, req, session.user, 'LEAVE_CANCELLED', row.leave_date, `Cancelled ${row.leave_type}`);
    return sendJson(res, 200, { cancelled: true });
  }

  return false;
}

module.exports = { handleTimetableRoutes };
