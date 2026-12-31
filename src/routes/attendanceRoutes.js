'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const {
  getSchoolTimezone,
  formatTodayDDMMYYYY,
  parseDDMMYYYY,
  getActiveAcademicYear,
  runInTransaction
} = require('../utils/schoolTime');

const VALID_STATUSES = ['Present', 'Absent', 'Late', 'Half-Day', 'Leave', 'Unmarked'];

function ensureLeaveStatusSupported(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attendance_records'").get();
  if (!row || String(row.sql).includes("'Leave'")) return;
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE attendance_records_new (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT 'sch_default' REFERENCES schools(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL,
        class_id TEXT NOT NULL REFERENCES classes(id),
        attendance_date TEXT NOT NULL,
        student_id TEXT NOT NULL REFERENCES students(id),
        status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Late', 'Half-Day', 'Leave', 'Unmarked')),
        remark TEXT NOT NULL DEFAULT '',
        marked_by_emp_id TEXT NOT NULL,
        device_id TEXT NOT NULL DEFAULT '',
        synced_at TEXT NOT NULL,
        UNIQUE (school_id, academic_year, class_id, attendance_date, student_id)
      );
      INSERT INTO attendance_records_new SELECT * FROM attendance_records;
      DROP TABLE attendance_records;
      ALTER TABLE attendance_records_new RENAME TO attendance_records;
      CREATE INDEX IF NOT EXISTS idx_attendance_school_year_date ON attendance_records(school_id, academic_year, attendance_date, class_id);
    `);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function canUserManageAttendance(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'teacher') {
    return Boolean(user.permissions?.teacher?.manageAttendance);
  }
  return false;
}

function getAccessibleClassesForAttendance(db, schoolId, user) {
  if (user.role === 'admin') {
    return db.prepare(`
      SELECT id, display_name, room, class_teacher_emp_id, sort_order
      FROM classes
      WHERE school_id = ?
      ORDER BY sort_order ASC, display_name ASC
    `).all(schoolId);
  }
  // Teachers: homeroom (Class Teacher) classes first, plus assigned classes
  const homeroomRows = db.prepare(`
    SELECT id, display_name, room, class_teacher_emp_id, sort_order
    FROM classes
    WHERE school_id = ? AND class_teacher_emp_id = ?
    ORDER BY sort_order ASC, display_name ASC
  `).all(schoolId, user.empId);

  const byId = new Map(homeroomRows.map((c) => [c.id, { ...c, isClassTeacher: true }]));
  const assignedIds = Array.isArray(user.assignedClasses) ? user.assignedClasses : [];
  if (assignedIds.length > 0) {
    const ph = assignedIds.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT id, display_name, room, class_teacher_emp_id, sort_order
      FROM classes
      WHERE school_id = ? AND id IN (${ph})
      ORDER BY sort_order ASC, display_name ASC
    `).all(schoolId, ...assignedIds);
    for (const r of rows) {
      if (!byId.has(r.id)) byId.set(r.id, { ...r, isClassTeacher: r.class_teacher_emp_id === user.empId });
    }
  }
  return Array.from(byId.values()).sort((a, b) => (a.sort_order - b.sort_order) || a.display_name.localeCompare(b.display_name));
}

async function handleAttendanceRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/attendance/week?classId=...&date=DD/MM/YYYY — Mon–Sat weekly spreadsheet grid (Columns C–I)
  if (req.method === 'GET' && pathname === '/api/attendance/week') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!canUserManageAttendance(session.user)) {
      return sendJson(res, 403, { error: 'Attendance management permission is required.' });
    }

    const schoolId = session.schoolId;
    ensureLeaveStatusSupported(db);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const todayStr = formatTodayDDMMYYYY(tz);
    const todayParts = parseDDMMYYYY(todayStr);
    const todayUtc = todayParts.utcDate.getTime();

    const urlObj = new URL(req.url, 'http://localhost');
    const anchorStr = sanitizeText(urlObj.searchParams.get('date') || todayStr, 20);
    const anchorParts = parseDDMMYYYY(anchorStr) || todayParts;
    const anchorDate = anchorParts.utcDate;
    // Compute Monday of this week (Sunday=0 -> go back to Monday of previous week, or Mon-Sat of current week)
    const dow = anchorDate.getUTCDay(); // 0=Sun, 1=Mon ... 6=Sat
    const diffToMon = dow === 0 ? -6 : (1 - dow);
    const monUtc = anchorDate.getTime() + diffToMon * 86400000;

    const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const MON_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const days = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(monUtc + i * 86400000);
      const dd = String(d.getUTCDate()).padStart(2, '0');
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const yyyy = d.getUTCFullYear();
      const dateStr = `${dd}/${mm}/${yyyy}`;
      const dUtc = Date.UTC(yyyy, d.getUTCMonth(), d.getUTCDate());
      days.push({
        date: dateStr,
        iso: `${yyyy}-${mm}-${dd}`,
        label: `${DAY_NAMES[i]} ${dd} ${MON_NAMES[d.getUTCMonth()]}`,
        dayShort: DAY_NAMES[i],
        isToday: dUtc === todayUtc,
        isFuture: dUtc > todayUtc
      });
    }

    const classes = getAccessibleClassesForAttendance(db, schoolId, session.user);
    if (classes.length === 0) {
      return sendJson(res, 200, {
        academicYear: ay,
        today: todayStr,
        activeDate: todayStr,
        days,
        classes: [],
        selectedClass: null,
        roster: [],
        summary: { total: 0, present: 0, absent: 0, late: 0, halfDay: 0, leave: 0 }
      });
    }

    const requestedClassId = sanitizeText(urlObj.searchParams.get('classId') || '', 40);
    const allowedSet = new Set(classes.map((c) => c.id));
    if (requestedClassId && !allowedSet.has(requestedClassId)) {
      return sendJson(res, 403, { error: 'You do not have attendance access to this class.' });
    }
    const selectedClass = classes.find((c) => c.id === requestedClassId) || classes[0];

    // Strict rule: ONLY Today is editable (previous and future days are locked view-only!)
    const activeDate = days.find((d) => d.isToday)?.date || '';

    const students = db.prepare(`
      SELECT id, adm_no, roll_no, name
      FROM students
      WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'
      ORDER BY CAST(roll_no AS INTEGER) ASC, adm_no ASC
    `).all(schoolId, selectedClass.id, ay);

    const dateList = days.map((d) => d.date);
    const ph = dateList.map(() => '?').join(',');
    const recRows = db.prepare(`
      SELECT student_id, attendance_date, status, remark
      FROM attendance_records
      WHERE school_id = ? AND academic_year = ? AND class_id = ? AND attendance_date IN (${ph})
    `).all(schoolId, ay, selectedClass.id, ...dateList);

    const recMap = new Map();
    for (const r of recRows) {
      recMap.set(`${r.student_id}|${r.attendance_date}`, r);
    }

    const summary = { total: students.length, present: 0, absent: 0, late: 0, halfDay: 0, leave: 0 };
    const roster = students.map((s) => {
      const cells = {};
      for (const d of days) {
        const rec = recMap.get(`${s.id}|${d.date}`);
        if (d.isFuture) {
          cells[d.date] = { status: '', remark: rec?.remark || '', isDefault: true, isFuture: true };
        } else {
          const hasSaved = Boolean(rec && VALID_STATUSES.includes(rec.status) && rec.status !== 'Unmarked');
          const status = hasSaved ? rec.status : 'Present';
          cells[d.date] = { status, remark: rec?.remark || '', isDefault: !hasSaved, isFuture: false };
          if (d.date === activeDate) {
            if (status === 'Present') summary.present += 1;
            else if (status === 'Absent') summary.absent += 1;
            else if (status === 'Late') summary.late += 1;
            else if (status === 'Half-Day') summary.halfDay += 1;
            else if (status === 'Leave') summary.leave += 1;
          }
        }
      }
      return {
        studentId: s.id,
        admNo: s.adm_no,
        rollNo: s.roll_no,
        name: s.name,
        cells
      };
    });

    return sendJson(res, 200, {
      academicYear: ay,
      today: todayStr,
      activeDate,
      weekStartLabel: days[0].label,
      weekEndLabel: days[5].label,
      days,
      classes,
      selectedClass,
      roster,
      summary
    });
  }

  // GET /api/attendance?classId=...&date=DD/MM/YYYY
  if (req.method === 'GET' && pathname === '/api/attendance') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!canUserManageAttendance(session.user)) {
      return sendJson(res, 403, { error: 'Attendance management permission is required.' });
    }

    const schoolId = session.schoolId;
    ensureLeaveStatusSupported(db);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const dateStr = sanitizeText(urlObj.searchParams.get('date') || formatTodayDDMMYYYY(tz), 20);
    if (!parseDDMMYYYY(dateStr)) {
      return sendJson(res, 400, { error: 'Invalid date. Use DD/MM/YYYY format.' });
    }

    const classes = getAccessibleClassesForAttendance(db, schoolId, session.user);
    if (classes.length === 0) {
      return sendJson(res, 200, {
        academicYear: ay,
        date: dateStr,
        classes: [],
        selectedClass: null,
        roster: [],
        summary: { total: 0, present: 0, absent: 0, late: 0, halfDay: 0, leave: 0, savedCount: 0, defaultPresentCount: 0 }
      });
    }

    const requestedClassId = sanitizeText(urlObj.searchParams.get('classId') || '', 40);
    const allowedSet = new Set(classes.map((c) => c.id));
    if (requestedClassId && !allowedSet.has(requestedClassId)) {
      return sendJson(res, 403, { error: 'You do not have attendance access to this class.' });
    }
    const selectedClass = classes.find((c) => c.id === requestedClassId) || classes[0];

    const students = db.prepare(`
      SELECT id, adm_no, roll_no, name
      FROM students
      WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'
      ORDER BY CAST(roll_no AS INTEGER) ASC, adm_no ASC
    `).all(schoolId, selectedClass.id, ay);

    const recRows = db.prepare(`
      SELECT student_id, status, remark, marked_by_emp_id, synced_at
      FROM attendance_records
      WHERE school_id = ? AND academic_year = ? AND class_id = ? AND attendance_date = ?
    `).all(schoolId, ay, selectedClass.id, dateStr);

    const recMap = new Map(recRows.map((r) => [r.student_id, r]));
    const summary = { total: students.length, present: 0, absent: 0, late: 0, halfDay: 0, leave: 0, savedCount: 0, defaultPresentCount: 0 };

    const roster = students.map((s) => {
      const r = recMap.get(s.id);
      const hasSaved = Boolean(r && VALID_STATUSES.includes(r.status) && r.status !== 'Unmarked');
      // Default rule: Every student is Present by default every day unless teacher explicitly overrides!
      const status = hasSaved ? r.status : 'Present';
      if (hasSaved) summary.savedCount += 1;
      else summary.defaultPresentCount += 1;

      if (status === 'Present') summary.present += 1;
      else if (status === 'Absent') summary.absent += 1;
      else if (status === 'Late') summary.late += 1;
      else if (status === 'Half-Day') summary.halfDay += 1;
      else if (status === 'Leave') summary.leave += 1;

      return {
        studentId: s.id,
        admNo: s.adm_no,
        rollNo: s.roll_no,
        name: s.name,
        status,
        isDefault: !hasSaved,
        remark: r?.remark || '',
        markedBy: r?.marked_by_emp_id || '',
        syncedAt: r?.synced_at || ''
      };
    });

    return sendJson(res, 200, {
      academicYear: ay,
      date: dateStr,
      today: formatTodayDDMMYYYY(tz),
      classes,
      selectedClass,
      roster,
      summary
    });
  }

  // POST /api/attendance/save
  if (req.method === 'POST' && pathname === '/api/attendance/save') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!canUserManageAttendance(session.user)) {
      return sendJson(res, 403, { error: 'Attendance management permission is required.' });
    }

    const schoolId = session.schoolId;
    ensureLeaveStatusSupported(db);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const body = await readJsonBody(req);
    const classId = sanitizeText(body.classId || '', 40);
    const dateStr = sanitizeText(body.date || '', 20);
    const entries = Array.isArray(body.entries) ? body.entries : [];

    if (!classId || !parseDDMMYYYY(dateStr)) {
      return sendJson(res, 400, { error: 'Valid class and DD/MM/YYYY date are required.' });
    }

    // Strict server-side lock: ONLY Today's attendance may be marked or edited!
    const tz = getSchoolTimezone(db, schoolId);
    const todayStr = formatTodayDDMMYYYY(tz);
    if (dateStr !== todayStr) {
      return sendJson(res, 403, { error: `Only today's attendance (${todayStr}) can be edited. Previous and future days are locked.` });
    }

    const classes = getAccessibleClassesForAttendance(db, schoolId, session.user);
    const selectedClass = classes.find((c) => c.id === classId);
    if (!selectedClass) {
      return sendJson(res, 403, { error: 'You do not have permission to mark attendance for this class.' });
    }

    const validStudentIds = new Set(
      db.prepare("SELECT id FROM students WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'")
        .all(schoolId, classId, ay)
        .map((s) => s.id)
    );

    const nowIso = new Date().toISOString();
    let savedCount = 0;

    runInTransaction(db, () => {
      const upsert = db.prepare(`
        INSERT INTO attendance_records (
          id, school_id, academic_year, class_id, attendance_date, student_id,
          status, remark, marked_by_emp_id, device_id, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'web', ?)
        ON CONFLICT(school_id, academic_year, class_id, attendance_date, student_id)
        DO UPDATE SET
          status = excluded.status,
          remark = excluded.remark,
          marked_by_emp_id = excluded.marked_by_emp_id,
          synced_at = excluded.synced_at
      `);

      for (const item of entries) {
        const sid = sanitizeText(item.studentId || '', 40);
        if (!validStudentIds.has(sid)) continue;
        const status = VALID_STATUSES.includes(item.status) ? item.status : 'Present';
        const remark = sanitizeText(item.remark || '', 120);
        upsert.run('att_' + generateRandomHex(6), schoolId, ay, classId, dateStr, sid, status, remark, session.user.empId, nowIso);
        savedCount += 1;
      }

      recordAuditLog(db, req, session.user, 'ATTENDANCE_SAVED', selectedClass.display_name, `${dateStr} · ${savedCount} student(s) marked`, schoolId);
    }, { immediate: true });

    return sendJson(res, 200, { saved: true, classId, date: dateStr, savedCount });
  }

  return false;
}

module.exports = { handleAttendanceRoutes };
