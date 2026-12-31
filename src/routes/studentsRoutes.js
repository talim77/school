'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const {
  getSchoolTimezone,
  formatTodayDDMMYYYY,
  parseDDMMYYYY,
  getActiveAcademicYear,
  yearPrefixFromAcademicYear,
  runInTransaction
} = require('../utils/schoolTime');
const { ensureFeeTables, getClassFeeScheduleForStudent } = require('../db/feeSchedule');

const VALID_ADMISSION_TYPES = ['New Admission', 'Continuing'];
const VALID_GENDERS = ['Male', 'Female', 'Other', ''];
const VALID_STATUSES = ['Active', 'Inactive', 'Transferred'];
const PROMOTION_REASONS = ['Regular Next Class', 'Best Performance', 'Guardian Request', 'Merit Scholarship', 'Age Criteria', 'Other'];

function ensurePromotionsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS student_promotions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      academic_year TEXT NOT NULL,
      student_id TEXT NOT NULL,
      from_class_id TEXT NOT NULL,
      from_class_name TEXT NOT NULL,
      to_class_id TEXT NOT NULL,
      to_class_name TEXT NOT NULL,
      is_skip INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT 'Regular Next Class',
      note TEXT NOT NULL DEFAULT '',
      requested_by_emp_id TEXT NOT NULL,
      requested_by_name TEXT NOT NULL,
      requested_by_role TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      decided_by_name TEXT NOT NULL DEFAULT '',
      decided_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_promotions_school_status ON student_promotions(school_id, status);
  `);
}

function getTeacherPerms(user) {
  if (!user || user.role !== 'teacher') return {};
  return (user.permissions && user.permissions.teacher) || {};
}

function getTeacherHomeroomClasses(db, schoolId, empId) {
  return db.prepare(`
    SELECT c.id, c.name, c.section, c.display_name, c.room, c.class_teacher_emp_id, c.sort_order,
           u.name AS class_teacher_name, u.specialty_subject AS class_teacher_specialty
    FROM classes c
    LEFT JOIN users u ON u.school_id = c.school_id AND u.emp_id = c.class_teacher_emp_id
    WHERE c.school_id = ? AND c.class_teacher_emp_id = ?
    ORDER BY c.sort_order ASC, c.display_name ASC
  `).all(schoolId, empId);
}

function getNextRollForClass(db, schoolId, classId, ay) {
  const maxRollRow = db.prepare(`
    SELECT COALESCE(MAX(CAST(roll_no AS INTEGER)), 0) AS max_roll
    FROM students WHERE school_id = ? AND class_id = ? AND academic_year = ?
  `).get(schoolId, classId, ay);
  return String(Number(maxRollRow?.max_roll || 0) + 1).padStart(2, '0');
}

function gradeRankFromClass(cls) {
  const m = String(cls?.name || cls?.display_name || '').match(/(\d+)/);
  if (m) return Number(m[1]);
  if (/nursery|play/i.test(cls?.name || '')) return -2;
  if (/lkg/i.test(cls?.name || '')) return -1;
  if (/ukg/i.test(cls?.name || '')) return 0;
  return Number(cls?.sort_order) || 0;
}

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

    const schoolId = session.schoolId;
    ensurePromotionsTable(db);
    const isTeacher = session.user.role === 'teacher';
    const tPerms = getTeacherPerms(session.user);

    if (isTeacher) {
      if (!tPerms.viewClassFees && !tPerms.promoteStudents) {
        return sendJson(res, 403, { error: 'You do not have permission to view class students or fees.' });
      }
    } else if (!requirePermission(res, session.user, 'students', 'view')) {
      return true;
    }

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const requestedClassId = sanitizeText(urlObj.searchParams.get('classId') || 'all', 40);
    const admissionType = sanitizeText(urlObj.searchParams.get('admissionType') || 'all', 30);
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();
    const rawLimit = Number(urlObj.searchParams.get('limit'));
    const rawOffset = Number(urlObj.searchParams.get('offset'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(600, Math.floor(rawLimit)) : 100;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

    const allSchoolClasses = db.prepare(`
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

    // STRICT server-side lock: Teachers ONLY see classes where they are the designated Class Teacher!
    const classes = isTeacher
      ? allSchoolClasses.filter((c) => c.class_teacher_emp_id === session.user.empId)
      : allSchoolClasses;

    const allowedClassIds = new Set(classes.map((c) => c.id));
    const effectiveClassId = isTeacher
      ? (allowedClassIds.has(requestedClassId) ? requestedClassId : (classes[0]?.id || '__none__'))
      : requestedClassId;

    const showFeeSummary = session.user.role === 'admin' || (isTeacher && Boolean(tPerms.viewClassFees)) || Boolean(session.user.permissions?.fees?.view);
    const canViewFullLedger = session.user.role === 'admin' || (session.user.role === 'staff' && Boolean(session.user.permissions?.fees?.view));
    const canPromote = session.user.role === 'admin' || (isTeacher && Boolean(tPerms.promoteStudents));
    const canDirectPromote = session.user.role === 'admin' || (isTeacher && Boolean(tPerms.promoteStudents && tPerms.directPromote));

    let allRows = [];
    if (!isTeacher || allowedClassIds.size > 0) {
      allRows = db.prepare(`
        SELECT s.*, c.display_name AS class_name, c.sort_order AS class_sort
        FROM students s
        JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
        WHERE s.school_id = ? AND s.academic_year = ?
        ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC, s.adm_no ASC
      `).all(schoolId, ay);

      if (isTeacher) {
        allRows = allRows.filter((s) => allowedClassIds.has(s.class_id));
      }
    }

    // Aggregate Paid & Due totals ONLY (NO payment history, NO receipt numbers, NO item dates!)
    const feeTotalsMap = new Map();
    if (showFeeSummary && allRows.length > 0) {
      const feeAgg = db.prepare(`
        SELECT student_id,
               COALESCE(SUM(paid_amount), 0) AS total_paid,
               COALESCE(SUM(CASE WHEN amount > paid_amount THEN amount - paid_amount ELSE 0 END), 0) AS total_due
        FROM fee_items
        WHERE school_id = ? AND academic_year = ?
        GROUP BY student_id
      `).all(schoolId, ay);
      for (const f of feeAgg) {
        feeTotalsMap.set(f.student_id, { totalPaid: Number(f.total_paid) || 0, totalDue: Number(f.total_due) || 0 });
      }
    }

    const pendingPromotionsRaw = db.prepare(`
      SELECT p.*, s.name AS student_name, s.adm_no AS adm_no
      FROM student_promotions p
      JOIN students s ON s.id = p.student_id AND s.school_id = p.school_id
      WHERE p.school_id = ? AND p.status = 'Pending'
      ORDER BY p.created_at DESC
    `).all(schoolId);

    const pendingPromotions = isTeacher
      ? pendingPromotionsRaw.filter((p) => allowedClassIds.has(p.from_class_id))
      : pendingPromotionsRaw;
    const pendingByStudent = new Map(pendingPromotions.map((p) => [p.student_id, p]));

    const enriched = allRows.map((s) => {
      const ft = feeTotalsMap.get(s.id) || { totalPaid: 0, totalDue: 0 };
      const pend = pendingByStudent.get(s.id);
      return {
        ...s,
        ...(showFeeSummary ? { totalPaid: ft.totalPaid, totalDue: ft.totalDue } : {}),
        pendingPromotion: pend ? { id: pend.id, toClassName: pend.to_class_name, reason: pend.reason, isSkip: Boolean(pend.is_skip) } : null
      };
    });

    const totalStudents = enriched.length;
    const newAdmissionsCount = enriched.filter((r) => r.admission_type === 'New Admission').length;
    const continuingCount = totalStudents - newAdmissionsCount;

    const filtered = enriched.filter((s) => {
      if (effectiveClassId && effectiveClassId !== 'all' && s.class_id !== effectiveClassId) return false;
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
      allClassesForPromotion: allSchoolClasses.map((c) => ({
        id: c.id,
        name: c.name,
        section: c.section,
        display_name: c.display_name,
        sort_order: c.sort_order,
        gradeRank: gradeRankFromClass(c)
      })),
      students: paged,
      totalMatched: filtered.length,
      totalStudents,
      newAdmissionsCount,
      continuingCount,
      isTeacher,
      classLocked: isTeacher,
      lockedClassId: isTeacher ? (classes[0]?.id || '') : '',
      showFeeSummary,
      canViewFullLedger,
      canPromote,
      canDirectPromote,
      promotionReasons: PROMOTION_REASONS,
      pendingPromotions,
      canCreate: !isTeacher && (session.user.role === 'admin' || Boolean(session.user.permissions?.students?.create)),
      canEdit: !isTeacher && (session.user.role === 'admin' || Boolean(session.user.permissions?.students?.edit))
    });
  }

  // POST /api/students/:id/promote — Rule-based promotion (with skip reason & approval workflow)
  const promoteMatch = pathname.match(/^\/api\/students\/([a-zA-Z0-9_-]+)\/promote$/);
  if (req.method === 'POST' && promoteMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    ensurePromotionsTable(db);

    const schoolId = session.schoolId;
    const isAdmin = session.user.role === 'admin';
    const isTeacher = session.user.role === 'teacher';
    const tPerms = getTeacherPerms(session.user);

    if (!isAdmin && !(isTeacher && tPerms.promoteStudents)) {
      return sendJson(res, 403, { error: 'You do not have permission to promote students.' });
    }

    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const body = await readJsonBody(req);
    const studentId = promoteMatch[1];
    const toClassId = sanitizeText(body.toClassId || '', 40);
    const reason = PROMOTION_REASONS.includes(body.reason) ? body.reason : sanitizeText(body.reason || 'Regular Next Class', 60);
    const note = sanitizeText(body.note || '', 200);

    if (!toClassId) {
      return sendJson(res, 400, { error: 'Target class is required.' });
    }

    try {
      const outcome = runInTransaction(db, () => {
        const student = db.prepare(`
          SELECT s.*, c.name AS from_name, c.display_name AS from_display_name, c.sort_order AS from_sort, c.class_teacher_emp_id
          FROM students s
          JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
          WHERE s.id = ? AND s.school_id = ?
        `).get(studentId, schoolId);
        if (!student) throw Object.assign(new Error('Student not found.'), { statusCode: 404 });

        if (isTeacher && student.class_teacher_emp_id !== session.user.empId) {
          throw Object.assign(new Error('You can only promote students from the class where you are Class Teacher.'), { statusCode: 403 });
        }

        if (student.class_id === toClassId) {
          throw Object.assign(new Error('Student is already in this class.'), { statusCode: 400 });
        }

        const toCls = db.prepare('SELECT id, name, display_name, sort_order FROM classes WHERE id = ? AND school_id = ?').get(toClassId, schoolId);
        if (!toCls) throw Object.assign(new Error('Target class not found.'), { statusCode: 404 });

        const fromRank = gradeRankFromClass({ name: student.from_name, display_name: student.from_display_name, sort_order: student.from_sort });
        const toRank = gradeRankFromClass(toCls);
        const isSkip = (toRank - fromRank > 1) || (toRank < fromRank);

        if (isSkip && (!reason || reason === 'Regular Next Class')) {
          throw Object.assign(new Error('Class jump / special promotion requires a valid reason (e.g. Best Performance or Guardian Request).'), { statusCode: 400 });
        }

        const canDirect = isAdmin || (isTeacher && Boolean(tPerms.directPromote));
        const nowIso = new Date().toISOString();

        if (!canDirect) {
          const dup = db.prepare("SELECT id FROM student_promotions WHERE school_id = ? AND student_id = ? AND status = 'Pending'").get(schoolId, studentId);
          if (dup) {
            throw Object.assign(new Error('A promotion request is already pending Principal approval for this student.'), { statusCode: 409 });
          }
          const promoId = 'prm_' + generateRandomHex(6);
          db.prepare(`
            INSERT INTO student_promotions (
              id, school_id, academic_year, student_id, from_class_id, from_class_name,
              to_class_id, to_class_name, is_skip, reason, note,
              requested_by_emp_id, requested_by_name, requested_by_role, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)
          `).run(
            promoId, schoolId, ay, student.id, student.class_id, student.from_display_name,
            toCls.id, toCls.display_name, isSkip ? 1 : 0, reason, note,
            session.user.empId, session.user.name, session.user.role, nowIso
          );
          recordAuditLog(db, req, session.user, 'PROMOTION_REQUESTED', student.adm_no, `${student.name}: ${student.from_display_name} -> ${toCls.display_name} (${reason})`, schoolId);
          return { status: 'Pending', promotionId: promoId, message: 'Promotion request sent to Principal for approval.' };
        }

        // Direct promotion execution (Principal OR Teacher with directPromote permission)
        const nextRoll = getNextRollForClass(db, schoolId, toCls.id, student.academic_year);
        db.prepare('UPDATE students SET class_id = ?, roll_no = ? WHERE id = ? AND school_id = ?')
          .run(toCls.id, nextRoll, student.id, schoolId);

        // Close any existing pending promotion request for this student
        db.prepare("UPDATE student_promotions SET status = 'Approved', decided_by_name = ?, decided_note = 'Superseded by direct promotion', decided_at = ? WHERE school_id = ? AND student_id = ? AND status = 'Pending'")
          .run(session.user.name, nowIso, schoolId, student.id);

        const promoId = 'prm_' + generateRandomHex(6);
        db.prepare(`
          INSERT INTO student_promotions (
            id, school_id, academic_year, student_id, from_class_id, from_class_name,
            to_class_id, to_class_name, is_skip, reason, note,
            requested_by_emp_id, requested_by_name, requested_by_role, status,
            decided_by_name, decided_note, created_at, decided_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Direct', ?, ?, ?, ?)
        `).run(
          promoId, schoolId, ay, student.id, student.class_id, student.from_display_name,
          toCls.id, toCls.display_name, isSkip ? 1 : 0, reason, note,
          session.user.empId, session.user.name, session.user.role,
          session.user.name, note, nowIso, nowIso
        );
        recordAuditLog(db, req, session.user, 'STUDENT_PROMOTED', student.adm_no, `${student.name}: ${student.from_display_name} -> ${toCls.display_name} (${reason}) [Roll ${nextRoll}]`, schoolId);
        return { status: 'Direct', promotionId: promoId, newClassName: toCls.display_name, newRollNo: nextRoll, message: `${student.name} promoted to ${toCls.display_name} (Roll ${nextRoll}).` };
      }, { immediate: true });

      return sendJson(res, outcome.status === 'Pending' ? 202 : 200, outcome);
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Promotion failed.' });
    }
  }

  // POST /api/promotions/:id/decide — Principal (Admin) approves or rejects pending promotion
  const decideMatch = pathname.match(/^\/api\/promotions\/([a-zA-Z0-9_-]+)\/decide$/);
  if (req.method === 'POST' && decideMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    ensurePromotionsTable(db);

    const schoolId = session.schoolId;
    const promoId = decideMatch[1];
    const body = await readJsonBody(req);
    const decision = body.decision === 'Approved' ? 'Approved' : (body.decision === 'Rejected' ? 'Rejected' : '');
    const decidedNote = sanitizeText(body.note || '', 180);

    if (!decision) {
      return sendJson(res, 400, { error: 'Decision must be Approved or Rejected.' });
    }

    try {
      const result = runInTransaction(db, () => {
        const promo = db.prepare('SELECT * FROM student_promotions WHERE id = ? AND school_id = ?').get(promoId, schoolId);
        if (!promo) throw Object.assign(new Error('Promotion request not found.'), { statusCode: 404 });
        if (promo.status !== 'Pending') throw Object.assign(new Error(`Request is already ${promo.status}.`), { statusCode: 409 });

        const nowIso = new Date().toISOString();
        if (decision === 'Approved') {
          const stu = db.prepare('SELECT id, adm_no, name, academic_year FROM students WHERE id = ? AND school_id = ?').get(promo.student_id, schoolId);
          if (!stu) throw Object.assign(new Error('Student record not found.'), { statusCode: 404 });
          const nextRoll = getNextRollForClass(db, schoolId, promo.to_class_id, stu.academic_year);
          db.prepare('UPDATE students SET class_id = ?, roll_no = ? WHERE id = ? AND school_id = ?')
            .run(promo.to_class_id, nextRoll, stu.id, schoolId);
          db.prepare("UPDATE student_promotions SET status = 'Approved', decided_by_name = ?, decided_note = ?, decided_at = ? WHERE id = ? AND school_id = ?")
            .run(session.user.name, decidedNote, nowIso, promoId, schoolId);
          recordAuditLog(db, req, session.user, 'PROMOTION_APPROVED', stu.adm_no, `${stu.name} promoted ${promo.from_class_name} -> ${promo.to_class_name} (Roll ${nextRoll})`, schoolId);
          return { decision, studentName: stu.name, toClassName: promo.to_class_name, newRollNo: nextRoll };
        }

        db.prepare("UPDATE student_promotions SET status = 'Rejected', decided_by_name = ?, decided_note = ?, decided_at = ? WHERE id = ? AND school_id = ?")
          .run(session.user.name, decidedNote, nowIso, promoId, schoolId);
        recordAuditLog(db, req, session.user, 'PROMOTION_REJECTED', promoId, `Rejected ${promo.from_class_name} -> ${promo.to_class_name}`, schoolId);
        return { decision };
      }, { immediate: true });

      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Could not process decision.' });
    }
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

    ensureFeeTables(db, schoolId);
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

        const feeSchedule = getClassFeeScheduleForStudent(db, schoolId, classId, Number(cls.sort_order || 1), admissionType, ay);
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
