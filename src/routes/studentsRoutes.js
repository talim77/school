'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const {
  getSchoolTimezone,
  formatTodayDDMMYYYY,
  parseDDMMYYYY,
  getActiveAcademicYear,
  yearPrefixFromAcademicYear,
  runInTransaction
} = require('../utils/schoolTime');
const { getStageFeeSchedule } = require('../db/feeSchedule');

const VALID_ADMISSION_TYPES = ['New Admission', 'Continuing'];
const VALID_GENDERS = ['Male', 'Female', 'Other', ''];
const VALID_STATUSES = ['Active', 'Inactive', 'Transferred'];

function isValidPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

function nextAdmissionNumber(db, schoolId, ay) {
  const yr = yearPrefixFromAcademicYear(ay);
  const rows = db.prepare('SELECT adm_no FROM students WHERE school_id = ?').all(schoolId);
  let maxSeq = 0;
  for (const r of rows) {
    const m = String(r.adm_no || '').match(/(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  let seq = maxSeq + 1;
  while (true) {
    const candidate = `ADM-${yr}-${String(seq).padStart(3, '0')}`;
    const exists = db.prepare('SELECT 1 FROM students WHERE school_id = ? AND adm_no = ?').get(schoolId, candidate);
    if (!exists) return candidate;
    seq += 1;
  }
}

async function handleStudentsRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/students
  if (req.method === 'GET' && pathname === '/api/students') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'students', 'view')) return true;

    const schoolId = session.schoolId;
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const classId = sanitizeText(urlObj.searchParams.get('classId') || 'all', 40);
    const admissionType = sanitizeText(urlObj.searchParams.get('admissionType') || 'all', 30);
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();
    const rawLimit = Number(urlObj.searchParams.get('limit'));
    const rawOffset = Number(urlObj.searchParams.get('offset'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(600, Math.floor(rawLimit)) : 100;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

    const classes = db.prepare(`
      SELECT c.id, c.name, c.section, c.display_name, c.room, c.class_teacher_emp_id, c.sort_order,
             u.name AS class_teacher_name, u.specialty_subject AS class_teacher_specialty,
             COUNT(s.id) AS student_count
      FROM classes c
      LEFT JOIN users u ON u.school_id = c.school_id AND u.emp_id = c.class_teacher_emp_id
      LEFT JOIN students s ON s.school_id = c.school_id AND s.class_id = c.id AND s.academic_year = ?
      WHERE c.school_id = ?
      GROUP BY c.id
      ORDER BY c.sort_order ASC, c.display_name ASC
    `).all(ay, schoolId);

    const allRows = db.prepare(`
      SELECT s.*, c.display_name AS class_name, c.sort_order AS class_sort
      FROM students s
      JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE s.school_id = ? AND s.academic_year = ?
      ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC, s.adm_no ASC
    `).all(schoolId, ay);

    const totalStudents = allRows.length;
    const newAdmissionsCount = allRows.filter((r) => r.admission_type === 'New Admission').length;
    const continuingCount = totalStudents - newAdmissionsCount;

    const filtered = allRows.filter((s) => {
      if (classId && classId !== 'all' && s.class_id !== classId) return false;
      if (admissionType && admissionType !== 'all' && s.admission_type !== admissionType) return false;
      if (q) {
        const hay = `${s.adm_no} ${s.name} ${s.father_name} ${s.father_phone} ${s.class_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const paged = filtered.slice(offset, offset + limit);

    return sendJson(res, 200, {
      academicYear: ay,
      classes,
      students: paged,
      totalMatched: filtered.length,
      totalStudents,
      newAdmissionsCount,
      continuingCount,
      canCreate: session.user.role === 'admin' || Boolean(session.user.permissions?.students?.create),
      canEdit: session.user.role === 'admin' || Boolean(session.user.permissions?.students?.edit)
    });
  }

  // GET /api/students/:id
  const getMatch = pathname.match(/^\/api\/students\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'GET' && getMatch && getMatch[1] !== 'search') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'students', 'view')) return true;
    const schoolId = session.schoolId;

    const student = db.prepare(`
      SELECT s.*, c.display_name AS class_name, c.room AS class_room, u.name AS class_teacher_name
      FROM students s
      JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      LEFT JOIN users u ON u.school_id = c.school_id AND u.emp_id = c.class_teacher_emp_id
      WHERE s.id = ? AND s.school_id = ?
    `).get(getMatch[1], schoolId);
    if (!student) return sendJson(res, 404, { error: 'Student admission record not found' });
    return sendJson(res, 200, { student });
  }

  // POST /api/students (Create new admission record, atomic transaction)
  if (req.method === 'POST' && pathname === '/api/students') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'students', 'create')) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const name = sanitizeText(body.name, 80);
    const classId = sanitizeText(body.classId, 40);
    const fatherName = sanitizeText(body.fatherName, 80);
    const fatherPhone = sanitizeText(body.fatherPhone, 24);
    const admissionDate = sanitizeText(body.admissionDate || formatTodayDDMMYYYY(tz), 20);
    const admissionType = VALID_ADMISSION_TYPES.includes(body.admissionType) ? body.admissionType : 'New Admission';
    const previousSchool = sanitizeText(body.previousSchool || '', 120);
    const gender = VALID_GENDERS.includes(body.gender) ? body.gender : '';

    if (!name || !classId || !fatherName || !fatherPhone) {
      return sendJson(res, 400, { error: 'Student Name, Class, Father/Guardian Name, and Phone are required.' });
    }
    if (!isValidPhone(fatherPhone)) {
      return sendJson(res, 400, { error: 'Enter a valid guardian phone number (7–15 digits).' });
    }
    if (!parseDDMMYYYY(admissionDate)) {
      return sendJson(res, 400, { error: 'Admission date must be a valid DD/MM/YYYY calendar date.' });
    }

    const studentId = 'stu_' + generateRandomHex(8);
    let created;
    try {
      created = runInTransaction(db, () => {
        const cls = db.prepare('SELECT id, display_name, sort_order FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        if (!cls) {
          throw Object.assign(new Error('Invalid class selected.'), { statusCode: 400 });
        }

        let admNo = sanitizeText(body.admNo || '', 30).toUpperCase();
        if (admNo) {
          const dupAdm = db.prepare('SELECT id FROM students WHERE school_id = ? AND adm_no = ?').get(schoolId, admNo);
          if (dupAdm) throw Object.assign(new Error(`Admission No. ${admNo} already exists.`), { statusCode: 409 });
        } else {
          admNo = nextAdmissionNumber(db, schoolId, ay);
        }

        const maxRollRow = db.prepare(`
          SELECT COALESCE(MAX(CAST(roll_no AS INTEGER)), 0) AS max_roll
          FROM students WHERE school_id = ? AND class_id = ? AND academic_year = ?
        `).get(schoolId, classId, ay);
        const rollNo = String(Number(maxRollRow?.max_roll || 0) + 1).padStart(2, '0');

        db.prepare(`
          INSERT INTO students (
            id, school_id, adm_no, roll_no, name, class_id, father_name, father_phone,
            admission_date, admission_type, previous_school, gender, academic_year, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')
        `).run(
          studentId, schoolId, admNo, rollNo, name, classId, fatherName, fatherPhone,
          admissionDate, admissionType, previousSchool, gender, ay
        );

        const feeSchedule = getStageFeeSchedule(Number(cls.sort_order || 1), admissionType, ay);
        const insertFee = db.prepare(`
          INSERT INTO fee_items (id, school_id, student_id, academic_year, fee_head, due_date, amount, paid_amount, status, receipt_no)
          VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'Pending', '')
        `);
        for (const item of feeSchedule) {
          insertFee.run('fee_' + generateRandomHex(8), schoolId, studentId, ay, item.head, item.dueDate, item.amount);
        }

        recordAuditLog(db, req, session.user, 'STUDENT_ADMISSION', admNo, `${name} admitted to ${cls.display_name} (AY ${ay})`, schoolId);
        return db.prepare(`
          SELECT s.*, c.display_name AS class_name
          FROM students s JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
          WHERE s.id = ? AND s.school_id = ?
        `).get(studentId, schoolId);
      }, { immediate: true });
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE constraint failed')) {
        return sendJson(res, 409, { error: 'Admission number already exists. Please retry.' });
      }
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Could not create student record.' });
    }

    return sendJson(res, 201, { student: created });
  }

  // PATCH /api/students/:id
  const patchMatch = pathname.match(/^\/api\/students\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'PATCH' && patchMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'students', 'edit')) return true;

    const schoolId = session.schoolId;
    const body = await readJsonBody(req);

    let updated;
    try {
      updated = runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM students WHERE id = ? AND school_id = ?').get(patchMatch[1], schoolId);
        if (!existing) throw Object.assign(new Error('Student not found'), { statusCode: 404 });

        const name = body.name !== undefined ? sanitizeText(body.name, 80) : existing.name;
        const classId = body.classId !== undefined ? sanitizeText(body.classId, 40) : existing.class_id;
        const fatherName = body.fatherName !== undefined ? sanitizeText(body.fatherName, 80) : existing.father_name;
        const fatherPhone = body.fatherPhone !== undefined ? sanitizeText(body.fatherPhone, 24) : existing.father_phone;
        const admissionDate = body.admissionDate !== undefined ? sanitizeText(body.admissionDate, 20) : existing.admission_date;
        const admissionType = VALID_ADMISSION_TYPES.includes(body.admissionType) ? body.admissionType : existing.admission_type;
        const previousSchool = body.previousSchool !== undefined ? sanitizeText(body.previousSchool, 120) : existing.previous_school;
        const gender = VALID_GENDERS.includes(body.gender) ? body.gender : existing.gender;
        const status = VALID_STATUSES.includes(body.status) ? body.status : existing.status;

        if (!name || !fatherName) {
          throw Object.assign(new Error('Student Name and Guardian Name cannot be empty.'), { statusCode: 400 });
        }
        if (!isValidPhone(fatherPhone)) {
          throw Object.assign(new Error('Enter a valid guardian phone number (7–15 digits).'), { statusCode: 400 });
        }
        if (admissionDate && !parseDDMMYYYY(admissionDate)) {
          throw Object.assign(new Error('Admission date must be a valid DD/MM/YYYY calendar date.'), { statusCode: 400 });
        }

        const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        if (!cls) throw Object.assign(new Error('Invalid class selected.'), { statusCode: 400 });

        let rollNo = existing.roll_no;
        if (classId !== existing.class_id) {
          const maxRollRow = db.prepare(`
            SELECT COALESCE(MAX(CAST(roll_no AS INTEGER)), 0) AS max_roll
            FROM students WHERE school_id = ? AND class_id = ? AND academic_year = ?
          `).get(schoolId, classId, existing.academic_year);
          rollNo = String(Number(maxRollRow?.max_roll || 0) + 1).padStart(2, '0');
        }

        db.prepare(`
          UPDATE students
          SET name = ?, class_id = ?, roll_no = ?, father_name = ?, father_phone = ?,
              admission_date = ?, admission_type = ?, previous_school = ?, gender = ?, status = ?
          WHERE id = ? AND school_id = ?
        `).run(name, classId, rollNo, fatherName, fatherPhone, admissionDate, admissionType, previousSchool, gender, status, existing.id, schoolId);

        recordAuditLog(db, req, session.user, 'STUDENT_UPDATED', existing.adm_no, `Updated admission record for ${name} (${cls.display_name})`, schoolId);
        return db.prepare(`
          SELECT s.*, c.display_name AS class_name
          FROM students s JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
          WHERE s.id = ? AND s.school_id = ?
        `).get(existing.id, schoolId);
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Student update failed' });
    }

    return sendJson(res, 200, { student: updated });
  }

  return false;
}

module.exports = { handleStudentsRoutes };
