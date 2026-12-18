'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { formatTodayDDMMYYYY } = require('../db/seed');
const { getStageFeeSchedule } = require('../db/feeSchedule');

const VALID_ADMISSION_TYPES = ['New Admission', 'Continuing'];
const VALID_GENDERS = ['Male', 'Female', 'Other', ''];
const VALID_STATUSES = ['Active', 'Inactive', 'Transferred'];

function nextAdmissionNumber(db) {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM students').get();
  let seq = Number(countRow.cnt || 0) + 1;
  while (true) {
    const candidate = `ADM-2026-${String(seq).padStart(3, '0')}`;
    const exists = db.prepare('SELECT 1 FROM students WHERE adm_no = ?').get(candidate);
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

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || '2026-27';
    const classId = sanitizeText(urlObj.searchParams.get('classId') || 'all', 40);
    const admissionType = sanitizeText(urlObj.searchParams.get('admissionType') || 'all', 30);
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();
    const limit = Math.min(600, Math.max(1, Number(urlObj.searchParams.get('limit') || 100)));
    const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

    const classes = db.prepare(`
      SELECT c.id, c.name, c.section, c.display_name, c.room, c.class_teacher_emp_id, c.sort_order,
             u.name AS class_teacher_name, u.specialty_subject AS class_teacher_specialty,
             COUNT(s.id) AS student_count
      FROM classes c
      LEFT JOIN users u ON u.emp_id = c.class_teacher_emp_id
      LEFT JOIN students s ON s.class_id = c.id AND s.academic_year = ?
      GROUP BY c.id
      ORDER BY c.sort_order ASC, c.display_name ASC
    `).all(ay);

    const allRows = db.prepare(`
      SELECT s.*, c.display_name AS class_name, c.sort_order AS class_sort
      FROM students s
      JOIN classes c ON c.id = s.class_id
      WHERE s.academic_year = ?
      ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC, s.adm_no ASC
    `).all(ay);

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

  // GET /api/students/:id (skip /api/students/search which is handled by feesRoutes)
  const getMatch = pathname.match(/^\/api\/students\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'GET' && getMatch && getMatch[1] !== 'search') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'students', 'view')) return true;

    const student = db.prepare(`
      SELECT s.*, c.display_name AS class_name, c.room AS class_room, u.name AS class_teacher_name
      FROM students s
      JOIN classes c ON c.id = s.class_id
      LEFT JOIN users u ON u.emp_id = c.class_teacher_emp_id
      WHERE s.id = ?
    `).get(getMatch[1]);
    if (!student) return sendJson(res, 404, { error: 'Student admission record not found' });
    return sendJson(res, 200, { student });
  }

  // POST /api/students (Create new admission record)
  if (req.method === 'POST' && pathname === '/api/students') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'students', 'create')) return true;

    const body = await readJsonBody(req);
    const ay = session.academicYear || '2026-27';
    const name = sanitizeText(body.name, 80);
    const classId = sanitizeText(body.classId, 40);
    const fatherName = sanitizeText(body.fatherName, 80);
    const fatherPhone = sanitizeText(body.fatherPhone, 24);
    const admissionDate = sanitizeText(body.admissionDate || formatTodayDDMMYYYY(), 20);
    const admissionType = VALID_ADMISSION_TYPES.includes(body.admissionType) ? body.admissionType : 'New Admission';
    const previousSchool = sanitizeText(body.previousSchool || '', 120);
    const gender = VALID_GENDERS.includes(body.gender) ? body.gender : '';

    if (!name || !classId || !fatherName || !fatherPhone) {
      return sendJson(res, 400, { error: 'Student Name, Class, Father/Guardian Name, and Phone are required.' });
    }

    const cls = db.prepare('SELECT id, display_name, sort_order FROM classes WHERE id = ?').get(classId);
    if (!cls) {
      return sendJson(res, 400, { error: 'Invalid class selected.' });
    }

    let admNo = sanitizeText(body.admNo || '', 30).toUpperCase();
    if (admNo) {
      const dupAdm = db.prepare('SELECT id FROM students WHERE adm_no = ?').get(admNo);
      if (dupAdm) return sendJson(res, 409, { error: `Admission No. ${admNo} already exists.` });
    } else {
      admNo = nextAdmissionNumber(db);
    }

    const maxRollRow = db.prepare(`
      SELECT COALESCE(MAX(CAST(roll_no AS INTEGER)), 0) AS max_roll
      FROM students WHERE class_id = ? AND academic_year = ?
    `).get(classId, ay);
    const rollNo = String((Number(maxRollRow?.max_roll || 0) + 1)).padStart(2, '0');

    const studentId = 'stu_' + generateRandomHex(8);
    db.exec('BEGIN');
    try {
      db.prepare(`
        INSERT INTO students (
          id, adm_no, roll_no, name, class_id, father_name, father_phone,
          admission_date, admission_type, previous_school, gender, academic_year, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')
      `).run(
        studentId, admNo, rollNo, name, classId, fatherName, fatherPhone,
        admissionDate, admissionType, previousSchool, gender, ay
      );

      // Assign standard non-tuition school fees (Admission Fee, Annual School Fee, Lab/Activity, Exam, Library)
      const feeSchedule = getStageFeeSchedule(Number(cls.sort_order || 1), admissionType);
      const insertFee = db.prepare(`
        INSERT INTO fee_items (id, student_id, academic_year, fee_head, due_date, amount, paid_amount, status, receipt_no)
        VALUES (?, ?, ?, ?, ?, ?, 0, 'Pending', '')
      `);
      for (const item of feeSchedule) {
        insertFee.run('fee_' + generateRandomHex(8), studentId, ay, item.head, item.dueDate, item.amount);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const created = db.prepare(`
      SELECT s.*, c.display_name AS class_name
      FROM students s JOIN classes c ON c.id = s.class_id
      WHERE s.id = ?
    `).get(studentId);

    recordAuditLog(db, req, session.user, 'STUDENT_ADMISSION', admNo, `${name} admitted to ${cls.display_name} (AY ${ay})`);
    return sendJson(res, 201, { student: created });
  }

  // PATCH /api/students/:id
  const patchMatch = pathname.match(/^\/api\/students\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'PATCH' && patchMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'students', 'edit')) return true;

    const existing = db.prepare('SELECT * FROM students WHERE id = ?').get(patchMatch[1]);
    if (!existing) return sendJson(res, 404, { error: 'Student not found' });

    const body = await readJsonBody(req);
    const name = sanitizeText(body.name || existing.name, 80);
    const classId = sanitizeText(body.classId || existing.class_id, 40);
    const fatherName = sanitizeText(body.fatherName || existing.father_name, 80);
    const fatherPhone = sanitizeText(body.fatherPhone || existing.father_phone, 24);
    const admissionDate = sanitizeText(body.admissionDate !== undefined ? body.admissionDate : existing.admission_date, 20);
    const admissionType = VALID_ADMISSION_TYPES.includes(body.admissionType) ? body.admissionType : existing.admission_type;
    const previousSchool = sanitizeText(body.previousSchool !== undefined ? body.previousSchool : existing.previous_school, 120);
    const gender = VALID_GENDERS.includes(body.gender) ? body.gender : existing.gender;
    const status = VALID_STATUSES.includes(body.status) ? body.status : existing.status;

    const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ?').get(classId);
    if (!cls) return sendJson(res, 400, { error: 'Invalid class selected.' });

    db.prepare(`
      UPDATE students
      SET name = ?, class_id = ?, father_name = ?, father_phone = ?,
          admission_date = ?, admission_type = ?, previous_school = ?, gender = ?, status = ?
      WHERE id = ?
    `).run(name, classId, fatherName, fatherPhone, admissionDate, admissionType, previousSchool, gender, status, existing.id);

    const updated = db.prepare(`
      SELECT s.*, c.display_name AS class_name
      FROM students s JOIN classes c ON c.id = s.class_id
      WHERE s.id = ?
    `).get(existing.id);

    recordAuditLog(db, req, session.user, 'STUDENT_UPDATED', existing.adm_no, `Updated admission record for ${name} (${cls.display_name})`);
    return sendJson(res, 200, { student: updated });
  }

  return false;
}

module.exports = { handleStudentsRoutes };
