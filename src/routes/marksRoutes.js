'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, hasTeacherClassAccess, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const {
  getSchoolTimezone,
  formatTodayDDMMYYYY,
  getActiveAcademicYear,
  isModuleEnabled,
  runInTransaction
} = require('../utils/schoolTime');

const EXAM_TERMS = {
  'Mid-Term': { code: 'Mid-Term', label: 'Mid-Term Examination · Max 100', maxTheory: 80, maxPractical: 20, maxTotal: 100 },
  'Unit Test 2': { code: 'Unit Test 2', label: 'Unit Test 2 · Max 50', maxTheory: 40, maxPractical: 10, maxTotal: 50 },
  'Annual': { code: 'Annual', label: 'Annual Examination · Max 100', maxTheory: 80, maxPractical: 20, maxTotal: 100 }
};

function computeGrade(total, maxTotal) {
  if (total === null || total === undefined || !maxTotal) return 'Pending';
  const pct = (total / maxTotal) * 100;
  if (pct >= 90) return 'A+';
  if (pct >= 80) return 'A';
  if (pct >= 70) return 'B+';
  if (pct >= 60) return 'B';
  if (pct >= 45) return 'C';
  if (pct >= 33) return 'D';
  return 'Fail';
}

function getAccessibleClasses(db, schoolId, user) {
  const allClasses = db.prepare('SELECT id, display_name, room FROM classes WHERE school_id = ? ORDER BY sort_order ASC, display_name ASC').all(schoolId);
  if (user.role === 'admin') return allClasses;
  const allowed = new Set(user.assignedClasses || []);
  return allClasses.filter((c) => allowed.has(c.id));
}

function canTeacherEditSubject(db, schoolId, ay, user, classId, subjectRow) {
  if (user.role === 'admin') return true;
  if (!hasTeacherClassAccess(user, classId)) return false;
  if (!user.specialtySubject) return true;
  if (subjectRow.name.toLowerCase() === String(user.specialtySubject).toLowerCase()) return true;
  const allocated = db.prepare(`
    SELECT 1 FROM session_allocations
    WHERE school_id = ? AND academic_year = ? AND class_id = ? AND subject_id = ? AND teacher_emp_id = ?
    LIMIT 1
  `).get(schoolId, ay, classId, subjectRow.id, user.empId);
  return Boolean(allocated);
}

function parseNullableInt(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'boolean') return NaN;
  const num = Number(val);
  if (!Number.isInteger(num)) return NaN;
  return num;
}

async function handleMarksRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/marks?classId=...&subjectId=...&term=...
  if (req.method === 'GET' && pathname === '/api/marks') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const schoolId = session.schoolId;
    const user = session.user;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const accessibleClasses = getAccessibleClasses(db, schoolId, user);
    const urlObj = new URL(req.url, 'http://localhost');

    if (accessibleClasses.length === 0) {
      return sendJson(res, 200, {
        academicYear: ay,
        classes: accessibleClasses,
        subjects: [],
        terms: Object.values(EXAM_TERMS),
        workspace: null
      });
    }

    const classId = sanitizeText(urlObj.searchParams.get('classId') || accessibleClasses[0].id, 40);
    if (!hasTeacherClassAccess(user, classId)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to your profile' });
    }

    // ONLY return subjects assigned to this specific class (class_subjects mapping)!
    const subjects = db.prepare(`
      SELECT s.id, s.name, s.code
      FROM subjects s
      JOIN class_subjects cs ON cs.subject_id = s.id AND cs.school_id = s.school_id
      WHERE s.school_id = ? AND cs.class_id = ?
      ORDER BY s.name ASC
    `).all(schoolId, classId);

    if (subjects.length === 0) {
      return sendJson(res, 200, {
        academicYear: ay,
        classes: accessibleClasses,
        subjects: [],
        terms: Object.values(EXAM_TERMS),
        workspace: null
      });
    }

    const requestedSubId = sanitizeText(urlObj.searchParams.get('subjectId') || '', 40);
    const validSub = subjects.find((s) => s.id === requestedSubId);
    const defaultSub = subjects.find((s) => s.name.toLowerCase() === String(user.specialtySubject || '').toLowerCase()) || subjects[0];
    const subjectId = validSub ? validSub.id : defaultSub.id;
    const termCode = sanitizeText(urlObj.searchParams.get('term') || 'Mid-Term', 30);
    const term = EXAM_TERMS[termCode] || EXAM_TERMS['Mid-Term'];

    const cls = db.prepare('SELECT id, display_name, room FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
    const sub = db.prepare('SELECT id, name, code FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, schoolId);
    if (!cls || !sub) {
      return sendJson(res, 404, { error: 'Class or Subject not found' });
    }

    const students = db.prepare(`
      SELECT id, adm_no, roll_no, name
      FROM students
      WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'
      ORDER BY CAST(roll_no AS INTEGER) ASC, name ASC
    `).all(schoolId, classId, ay);

    const marksRows = db.prepare(`
      SELECT student_id, theory_marks, practical_marks, is_absent, remark, updated_at
      FROM exam_marks
      WHERE school_id = ? AND academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
    `).all(schoolId, ay, classId, subjectId, term.code);

    const marksMap = new Map(marksRows.map((m) => [m.student_id, m]));
    const submission = db.prepare(`
      SELECT status, submitted_by_emp_id, approval_id, updated_at
      FROM exam_submissions
      WHERE school_id = ? AND academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
    `).get(schoolId, ay, classId, subjectId, term.code);

    const roster = students.map((s) => {
      const m = marksMap.get(s.id);
      const isAbsent = m ? Boolean(m.is_absent) : false;
      const theoryMarks = !isAbsent && m && m.theory_marks !== null ? Number(m.theory_marks) : null;
      const practicalMarks = !isAbsent && m && m.practical_marks !== null ? Number(m.practical_marks) : null;
      const total = (!isAbsent && theoryMarks !== null && practicalMarks !== null) ? (theoryMarks + practicalMarks) : null;
      const grade = isAbsent ? 'Absent' : computeGrade(total, term.maxTotal);
      return {
        studentId: s.id, admNo: s.adm_no, rollNo: s.roll_no, name: s.name,
        theoryMarks, practicalMarks, isAbsent, total, grade, remark: m ? m.remark : ''
      };
    });

    const lockModuleOn = isModuleEnabled(db, schoolId, 'marks_publish_lock', true);
    const workflowStatus = submission?.status || 'Draft';
    const isLockedStatus = lockModuleOn && (workflowStatus === 'Published' || workflowStatus === 'Submitted');
    const subjectAllowed = canTeacherEditSubject(db, schoolId, ay, user, classId, sub);
    const editable = user.role === 'admin' || (!isLockedStatus && subjectAllowed);

    return sendJson(res, 200, {
      academicYear: ay,
      classes: accessibleClasses,
      subjects,
      terms: Object.values(EXAM_TERMS),
      isAdmin: user.role === 'admin',
      workspace: {
        classInfo: cls,
        subject: sub,
        term,
        workflowStatus,
        editable,
        subjectAllowed,
        isAdmin: user.role === 'admin',
        roster
      }
    });
  }

  // POST /api/marks/save or POST /api/marks/submit
  if (req.method === 'POST' && (pathname === '/api/marks/save' || pathname === '/api/marks/submit')) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const isSubmit = pathname === '/api/marks/submit';
    const user = session.user;
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const termCode = sanitizeText(body.term || 'Mid-Term', 30);
    const term = EXAM_TERMS[termCode];
    const entries = Array.isArray(body.entries) ? body.entries : [];

    if (!classId || !subjectId || !term) {
      return sendJson(res, 400, { error: 'Valid Class, Subject, and Exam Term are required.' });
    }
    if (!hasTeacherClassAccess(user, classId)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to your profile' });
    }

    const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
    const sub = db.prepare('SELECT id, name FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, schoolId);
    if (!cls || !sub) {
      return sendJson(res, 404, { error: 'Class or Subject not found' });
    }
    if (!canTeacherEditSubject(db, schoolId, ay, user, classId, sub)) {
      return sendJson(res, 403, { error: `Forbidden: You are not assigned to teach ${sub.name} in ${cls.display_name}.` });
    }

    const lockModuleOn = isModuleEnabled(db, schoolId, 'marks_publish_lock', true);

    let result;
    try {
      result = runInTransaction(db, () => {
        const existingSubm = db.prepare(`
          SELECT id, status, approval_id FROM exam_submissions
          WHERE school_id = ? AND academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
        `).get(schoolId, ay, classId, subjectId, term.code);

        if (lockModuleOn && existingSubm && existingSubm.status === 'Published' && user.role !== 'admin') {
          throw Object.assign(new Error('Published marks are locked. Contact Principal to reopen.'), { statusCode: 423 });
        }
        if (existingSubm && existingSubm.status === 'Submitted' && user.role !== 'admin') {
          throw Object.assign(new Error('Marks are currently Submitted and awaiting Principal approval. Wait for decision before editing.'), { statusCode: 423 });
        }

        const classStudents = db.prepare(`
          SELECT id, name FROM students WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'
        `).all(schoolId, classId, ay);
        const validStudentIds = new Set(classStudents.map((s) => s.id));

        const sanitizedEntries = [];
        for (const item of entries) {
          const studentId = sanitizeText(item.studentId, 40);
          if (!validStudentIds.has(studentId)) {
            throw Object.assign(new Error('Invalid student in marks payload for this class.'), { statusCode: 400 });
          }
          const isAbsent = Boolean(item.isAbsent);
          const theoryMarks = isAbsent ? null : parseNullableInt(item.theoryMarks);
          const practicalMarks = isAbsent ? null : parseNullableInt(item.practicalMarks);

          if (!isAbsent) {
            if (Number.isNaN(theoryMarks) || (theoryMarks !== null && (theoryMarks < 0 || theoryMarks > term.maxTheory))) {
              throw Object.assign(new Error(`Theory marks must be an integer between 0 and ${term.maxTheory}.`), { statusCode: 400 });
            }
            if (Number.isNaN(practicalMarks) || (practicalMarks !== null && (practicalMarks < 0 || practicalMarks > term.maxPractical))) {
              throw Object.assign(new Error(`Practical marks must be an integer between 0 and ${term.maxPractical}.`), { statusCode: 400 });
            }
          }

          sanitizedEntries.push({
            studentId, isAbsent: isAbsent ? 1 : 0, theoryMarks, practicalMarks,
            remark: sanitizeText(item.remark || '', 140)
          });
        }

        const nowIso = new Date().toISOString();
        const upsertStmt = db.prepare(`
          INSERT INTO exam_marks (
            id, school_id, academic_year, class_id, subject_id, exam_term, student_id,
            theory_marks, practical_marks, is_absent, remark, entered_by_emp_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(school_id, academic_year, class_id, subject_id, exam_term, student_id)
          DO UPDATE SET theory_marks = excluded.theory_marks, practical_marks = excluded.practical_marks,
                        is_absent = excluded.is_absent, remark = excluded.remark,
                        entered_by_emp_id = excluded.entered_by_emp_id, updated_at = excluded.updated_at
        `);

        for (const e of sanitizedEntries) {
          upsertStmt.run(
            'mrk_' + generateRandomHex(8), schoolId, ay, classId, subjectId, term.code, e.studentId,
            e.theoryMarks, e.practicalMarks, e.isAbsent, e.remark, user.empId, nowIso
          );
        }

        if (isSubmit) {
          const allSaved = db.prepare(`
            SELECT student_id, theory_marks, practical_marks, is_absent
            FROM exam_marks
            WHERE school_id = ? AND academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
          `).all(schoolId, ay, classId, subjectId, term.code);
          const savedMap = new Map(allSaved.map((r) => [r.student_id, r]));
          let pendingCount = 0;
          for (const stu of classStudents) {
            const rec = savedMap.get(stu.id);
            if (!rec || (!rec.is_absent && (rec.theory_marks === null || rec.practical_marks === null))) {
              pendingCount += 1;
            }
          }
          if (pendingCount > 0) {
            throw Object.assign(new Error(`${pendingCount} student(s) still have pending marks. Complete or mark Absent before submitting.`), { statusCode: 400 });
          }

          const targetRef = `${classId}|${subjectId}|${term.code}`;
          const dupPending = db.prepare(`
            SELECT id FROM approval_queue
            WHERE school_id = ? AND academic_year = ? AND type = 'marks_publish' AND target_ref = ? AND status = 'Pending'
          `).get(schoolId, ay, targetRef);
          if (dupPending) {
            throw Object.assign(new Error('Marks are already submitted and pending Principal approval.'), { statusCode: 409 });
          }

          const approvalId = 'apr_' + generateRandomHex(6);
          db.prepare(`
            INSERT INTO approval_queue (
              id, school_id, academic_year, type, badge_label, title, subtitle, requester_emp_id, requester_name,
              target_ref, amount, status, created_at
            ) VALUES (?, ?, ?, 'marks_publish', 'Marks Publish Approval', ?, ?, ?, ?, ?, 0, 'Pending', ?)
          `).run(
            approvalId, schoolId, ay,
            `${cls.display_name} · ${sub.name} ${term.code}`,
            `All ${classStudents.length} student marks verified & ready to publish`,
            user.empId, user.name, targetRef, formatTodayDDMMYYYY(tz)
          );

          db.prepare(`
            INSERT INTO exam_submissions (id, school_id, academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'Submitted', ?, ?, ?)
            ON CONFLICT(school_id, academic_year, class_id, subject_id, exam_term)
            DO UPDATE SET status = 'Submitted', submitted_by_emp_id = excluded.submitted_by_emp_id,
                          approval_id = excluded.approval_id, updated_at = excluded.updated_at
          `).run('subm_' + generateRandomHex(8), schoolId, ay, classId, subjectId, term.code, user.empId, approvalId, nowIso);
        } else {
          db.prepare(`
            INSERT INTO exam_submissions (id, school_id, academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'Draft', ?, '', ?)
            ON CONFLICT(school_id, academic_year, class_id, subject_id, exam_term)
            DO UPDATE SET status = CASE WHEN exam_submissions.status IN ('Published', 'Submitted') THEN exam_submissions.status ELSE 'Draft' END,
                          updated_at = excluded.updated_at
          `).run('subm_' + generateRandomHex(8), schoolId, ay, classId, subjectId, term.code, user.empId, nowIso);
        }

        recordAuditLog(
          db, req, user,
          isSubmit ? 'MARKS_SUBMITTED' : 'MARKS_DRAFT_SAVED',
          `${cls.display_name} · ${sub.name}`,
          `${term.code} (${sanitizedEntries.length} rows)`,
          schoolId
        );

        return { saved: sanitizedEntries.length, workflowStatus: isSubmit ? 'Submitted' : 'Draft' };
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Marks operation failed' });
    }

    return sendJson(res, 200, result);
  }

  // POST /api/marks/publish — Direct Admin publish (saves entries if provided, then marks Published immediately)
  if (req.method === 'POST' && pathname === '/api/marks/publish') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const schoolId = session.schoolId;
    const user = session.user;
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const termCode = sanitizeText(body.term || 'Mid-Term', 30);
    const term = EXAM_TERMS[termCode];
    const entries = Array.isArray(body.entries) ? body.entries : [];

    if (!classId || !subjectId || !term) {
      return sendJson(res, 400, { error: 'Valid Class, Subject, and Exam Term are required.' });
    }
    const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
    const sub = db.prepare('SELECT id, name FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, schoolId);
    if (!cls || !sub) {
      return sendJson(res, 404, { error: 'Class or Subject not found' });
    }

    let result;
    try {
      result = runInTransaction(db, () => {
        const classStudents = db.prepare(`
          SELECT id, name FROM students WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'
        `).all(schoolId, classId, ay);
        if (classStudents.length === 0) {
          throw Object.assign(new Error('No active students in this class to publish marks for.'), { statusCode: 400 });
        }
        const validStudentIds = new Set(classStudents.map((s) => s.id));
        const nowIso = new Date().toISOString();

        if (entries.length > 0) {
          const upsertStmt = db.prepare(`
            INSERT INTO exam_marks (
              id, school_id, academic_year, class_id, subject_id, exam_term, student_id,
              theory_marks, practical_marks, is_absent, remark, entered_by_emp_id, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(school_id, academic_year, class_id, subject_id, exam_term, student_id)
            DO UPDATE SET theory_marks = excluded.theory_marks, practical_marks = excluded.practical_marks,
                          is_absent = excluded.is_absent, remark = excluded.remark,
                          entered_by_emp_id = excluded.entered_by_emp_id, updated_at = excluded.updated_at
          `);
          for (const item of entries) {
            const studentId = sanitizeText(item.studentId, 40);
            if (!validStudentIds.has(studentId)) continue;
            const isAbsent = Boolean(item.isAbsent);
            const theoryMarks = isAbsent ? null : parseNullableInt(item.theoryMarks);
            const practicalMarks = isAbsent ? null : parseNullableInt(item.practicalMarks);
            if (!isAbsent) {
              if (Number.isNaN(theoryMarks) || (theoryMarks !== null && (theoryMarks < 0 || theoryMarks > term.maxTheory))) {
                throw Object.assign(new Error(`Theory marks must be an integer between 0 and ${term.maxTheory}.`), { statusCode: 400 });
              }
              if (Number.isNaN(practicalMarks) || (practicalMarks !== null && (practicalMarks < 0 || practicalMarks > term.maxPractical))) {
                throw Object.assign(new Error(`Practical marks must be an integer between 0 and ${term.maxPractical}.`), { statusCode: 400 });
              }
            }
            upsertStmt.run(
              'mrk_' + generateRandomHex(8), schoolId, ay, classId, subjectId, term.code, studentId,
              theoryMarks, practicalMarks, isAbsent ? 1 : 0, sanitizeText(item.remark || '', 140), user.empId, nowIso
            );
          }
        }

        const allSaved = db.prepare(`
          SELECT student_id, theory_marks, practical_marks, is_absent
          FROM exam_marks
          WHERE school_id = ? AND academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
        `).all(schoolId, ay, classId, subjectId, term.code);
        const savedMap = new Map(allSaved.map((r) => [r.student_id, r]));
        let pendingCount = 0;
        for (const stu of classStudents) {
          const rec = savedMap.get(stu.id);
          if (!rec || (!rec.is_absent && (rec.theory_marks === null || rec.practical_marks === null))) {
            pendingCount += 1;
          }
        }
        if (pendingCount > 0) {
          throw Object.assign(new Error(`${pendingCount} student(s) still have pending marks. Complete or mark Absent before publishing.`), { statusCode: 400 });
        }

        db.prepare(`
          INSERT INTO exam_submissions (id, school_id, academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'Published', ?, '', ?)
          ON CONFLICT(school_id, academic_year, class_id, subject_id, exam_term)
          DO UPDATE SET status = 'Published', submitted_by_emp_id = excluded.submitted_by_emp_id, updated_at = excluded.updated_at
        `).run('subm_' + generateRandomHex(8), schoolId, ay, classId, subjectId, term.code, user.empId, nowIso);

        recordAuditLog(db, req, user, 'MARKS_PUBLISHED', `${cls.display_name} · ${sub.name}`, `${term.code} (${classStudents.length} students)`, schoolId);
        return { published: true, workflowStatus: 'Published', students: classStudents.length };
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Publish failed' });
    }

    return sendJson(res, 200, result);
  }

  // POST /api/marks/reopen — Admin reopens Published/Submitted marks back to Draft
  if (req.method === 'POST' && pathname === '/api/marks/reopen') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const schoolId = session.schoolId;
    const user = session.user;
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const termCode = sanitizeText(body.term || 'Mid-Term', 30);

    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE exam_submissions SET status = 'Draft', updated_at = ?
      WHERE school_id = ? AND academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
    `).run(nowIso, schoolId, ay, classId, subjectId, termCode);

    recordAuditLog(db, req, user, 'MARKS_REOPENED', `${classId} · ${subjectId}`, termCode, schoolId);
    return sendJson(res, 200, { reopened: true, workflowStatus: 'Draft' });
  }

  return false;
}

module.exports = { handleMarksRoutes, EXAM_TERMS };
