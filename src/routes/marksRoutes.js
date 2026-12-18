'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, hasTeacherClassAccess, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { formatTodayDDMMYYYY } = require('../db/seed');

const EXAM_TERMS = {
  'Mid-Term': { code: 'Mid-Term', label: 'Mid-Term Examination · Max 100', maxTheory: 80, maxPractical: 20, maxTotal: 100 },
  'Unit Test 2': { code: 'Unit Test 2', label: 'Unit Test 2 · Max 50', maxTheory: 40, maxPractical: 10, maxTotal: 50 },
  'Annual': { code: 'Annual', label: 'Annual Examination · Max 100', maxTheory: 80, maxPractical: 20, maxTotal: 100 }
};

function computeGrade(total, maxTotal) {
  if (total === null || total === undefined) return 'Pending';
  const pct = (total / maxTotal) * 100;
  if (pct >= 90) return 'A+';
  if (pct >= 80) return 'A';
  if (pct >= 70) return 'B+';
  if (pct >= 60) return 'B';
  if (pct >= 45) return 'C';
  if (pct >= 33) return 'D';
  return 'Fail';
}

function getAccessibleClasses(db, user) {
  const allClasses = db.prepare('SELECT id, display_name, room FROM classes ORDER BY sort_order ASC, display_name ASC').all();
  if (user.role === 'admin') return allClasses;
  const allowed = new Set(user.assignedClasses || []);
  return allClasses.filter((c) => allowed.has(c.id));
}

function parseNullableInt(val) {
  if (val === null || val === undefined || val === '') return null;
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

    const user = session.user;
    const ay = session.academicYear || '2026-27';
    const accessibleClasses = getAccessibleClasses(db, user);
    const subjects = db.prepare('SELECT id, name, code FROM subjects ORDER BY name ASC').all();

    if (accessibleClasses.length === 0) {
      return sendJson(res, 200, {
        academicYear: ay,
        classes: [],
        subjects,
        terms: Object.values(EXAM_TERMS),
        workspace: null
      });
    }

    const urlObj = new URL(req.url, 'http://localhost');
    const classId = sanitizeText(urlObj.searchParams.get('classId') || accessibleClasses[0].id, 40);
    if (!hasTeacherClassAccess(user, classId)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to your profile' });
    }

    const defaultSub = subjects.find((s) => s.name.toLowerCase() === String(user.specialtySubject || '').toLowerCase()) || subjects[0];
    const subjectId = sanitizeText(urlObj.searchParams.get('subjectId') || defaultSub.id, 40);
    const termCode = sanitizeText(urlObj.searchParams.get('term') || 'Mid-Term', 30);
    const term = EXAM_TERMS[termCode] || EXAM_TERMS['Mid-Term'];

    const cls = db.prepare('SELECT id, display_name, room FROM classes WHERE id = ?').get(classId);
    const sub = db.prepare('SELECT id, name, code FROM subjects WHERE id = ?').get(subjectId);
    if (!cls || !sub) {
      return sendJson(res, 404, { error: 'Class or Subject not found' });
    }

    const students = db.prepare(`
      SELECT id, adm_no, roll_no, name
      FROM students
      WHERE class_id = ? AND academic_year = ? AND status = 'Active'
      ORDER BY CAST(roll_no AS INTEGER) ASC, name ASC
    `).all(classId, ay);

    const marksRows = db.prepare(`
      SELECT student_id, theory_marks, practical_marks, is_absent, remark, updated_at
      FROM exam_marks
      WHERE academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
    `).all(ay, classId, subjectId, term.code);

    const marksMap = new Map(marksRows.map((m) => [m.student_id, m]));
    const submission = db.prepare(`
      SELECT status, submitted_by_emp_id, approval_id, updated_at
      FROM exam_submissions
      WHERE academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
    `).get(ay, classId, subjectId, term.code);

    const roster = students.map((s) => {
      const m = marksMap.get(s.id);
      const isAbsent = m ? Boolean(m.is_absent) : false;
      const theoryMarks = !isAbsent && m && m.theory_marks !== null ? Number(m.theory_marks) : null;
      const practicalMarks = !isAbsent && m && m.practical_marks !== null ? Number(m.practical_marks) : null;
      const total = (!isAbsent && theoryMarks !== null && practicalMarks !== null) ? (theoryMarks + practicalMarks) : null;
      const grade = isAbsent ? 'Absent' : computeGrade(total, term.maxTotal);
      return {
        studentId: s.id,
        admNo: s.adm_no,
        rollNo: s.roll_no,
        name: s.name,
        theoryMarks,
        practicalMarks,
        isAbsent,
        total,
        grade,
        remark: m ? m.remark : ''
      };
    });

    const workflowStatus = submission?.status || 'Draft';
    const editable = workflowStatus !== 'Published' || user.role === 'admin';

    return sendJson(res, 200, {
      academicYear: ay,
      classes: accessibleClasses,
      subjects,
      terms: Object.values(EXAM_TERMS),
      workspace: {
        classInfo: cls,
        subject: sub,
        term,
        workflowStatus,
        editable,
        roster
      }
    });
  }

  // POST /api/marks/save or POST /api/marks/submit
  if (req.method === 'POST' && (pathname === '/api/marks/save' || pathname === '/api/marks/submit')) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const isSubmit = pathname === '/api/marks/submit';
    const user = session.user;
    const body = await readJsonBody(req);
    const ay = session.academicYear || '2026-27';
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

    const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ?').get(classId);
    const sub = db.prepare('SELECT id, name FROM subjects WHERE id = ?').get(subjectId);
    if (!cls || !sub) {
      return sendJson(res, 404, { error: 'Class or Subject not found' });
    }

    const existingSubm = db.prepare(`
      SELECT id, status, approval_id FROM exam_submissions
      WHERE academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
    `).get(ay, classId, subjectId, term.code);

    if (existingSubm && existingSubm.status === 'Published' && user.role !== 'admin') {
      return sendJson(res, 423, { error: 'Published marks are locked. Contact Principal to reopen.' });
    }

    const classStudents = db.prepare(`
      SELECT id, name FROM students WHERE class_id = ? AND academic_year = ? AND status = 'Active'
    `).all(classId, ay);
    const validStudentIds = new Set(classStudents.map((s) => s.id));

    const sanitizedEntries = [];
    for (const item of entries) {
      const studentId = sanitizeText(item.studentId, 40);
      if (!validStudentIds.has(studentId)) {
        return sendJson(res, 400, { error: 'Invalid student in marks payload for this class.' });
      }
      const isAbsent = Boolean(item.isAbsent);
      const theoryMarks = isAbsent ? null : parseNullableInt(item.theoryMarks);
      const practicalMarks = isAbsent ? null : parseNullableInt(item.practicalMarks);

      if (!isAbsent) {
        if (Number.isNaN(theoryMarks) || (theoryMarks !== null && (theoryMarks < 0 || theoryMarks > term.maxTheory))) {
          return sendJson(res, 400, { error: `Theory marks must be an integer between 0 and ${term.maxTheory}.` });
        }
        if (Number.isNaN(practicalMarks) || (practicalMarks !== null && (practicalMarks < 0 || practicalMarks > term.maxPractical))) {
          return sendJson(res, 400, { error: `Practical marks must be an integer between 0 and ${term.maxPractical}.` });
        }
      }

      sanitizedEntries.push({
        studentId,
        isAbsent: isAbsent ? 1 : 0,
        theoryMarks,
        practicalMarks,
        remark: sanitizeText(item.remark || '', 140)
      });
    }

    const nowIso = new Date().toISOString();
    const upsertStmt = db.prepare(`
      INSERT INTO exam_marks (
        id, academic_year, class_id, subject_id, exam_term, student_id,
        theory_marks, practical_marks, is_absent, remark, entered_by_emp_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(academic_year, class_id, subject_id, exam_term, student_id)
      DO UPDATE SET theory_marks = excluded.theory_marks, practical_marks = excluded.practical_marks,
                    is_absent = excluded.is_absent, remark = excluded.remark,
                    entered_by_emp_id = excluded.entered_by_emp_id, updated_at = excluded.updated_at
    `);

    db.exec('BEGIN');
    try {
      for (const e of sanitizedEntries) {
        upsertStmt.run(
          'mrk_' + generateRandomHex(8), ay, classId, subjectId, term.code, e.studentId,
          e.theoryMarks, e.practicalMarks, e.isAbsent, e.remark, user.empId, nowIso
        );
      }

      if (isSubmit) {
        // Verify all active students in the class have complete marks or Absent flag
        const allSaved = db.prepare(`
          SELECT student_id, theory_marks, practical_marks, is_absent
          FROM exam_marks
          WHERE academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
        `).all(ay, classId, subjectId, term.code);
        const savedMap = new Map(allSaved.map((r) => [r.student_id, r]));
        let pendingCount = 0;
        for (const stu of classStudents) {
          const rec = savedMap.get(stu.id);
          if (!rec) {
            pendingCount += 1;
          } else if (!rec.is_absent && (rec.theory_marks === null || rec.practical_marks === null)) {
            pendingCount += 1;
          }
        }
        if (pendingCount > 0) {
          db.exec('ROLLBACK');
          return sendJson(res, 400, { error: `${pendingCount} student(s) still have pending marks. Complete or mark Absent before submitting.` });
        }

        const targetRef = `${classId}|${subjectId}|${term.code}`;
        const approvalId = 'apr_' + generateRandomHex(6);
        db.prepare(`
          INSERT INTO approval_queue (
            id, type, badge_label, title, subtitle, requester_emp_id, requester_name,
            target_ref, amount, status, created_at
          ) VALUES (?, 'marks_publish', 'Marks Publish Approval', ?, ?, ?, ?, ?, 0, 'Pending', ?)
        `).run(
          approvalId,
          `${cls.display_name} · ${sub.name} ${term.code}`,
          `All ${classStudents.length} student marks verified & ready to publish`,
          user.empId,
          user.name,
          targetRef,
          formatTodayDDMMYYYY()
        );

        db.prepare(`
          INSERT INTO exam_submissions (id, academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at)
          VALUES (?, ?, ?, ?, ?, 'Submitted', ?, ?, ?)
          ON CONFLICT(academic_year, class_id, subject_id, exam_term)
          DO UPDATE SET status = 'Submitted', submitted_by_emp_id = excluded.submitted_by_emp_id,
                        approval_id = excluded.approval_id, updated_at = excluded.updated_at
        `).run('subm_' + generateRandomHex(8), ay, classId, subjectId, term.code, user.empId, approvalId, nowIso);
      } else {
        db.prepare(`
          INSERT INTO exam_submissions (id, academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at)
          VALUES (?, ?, ?, ?, ?, 'Draft', ?, '', ?)
          ON CONFLICT(academic_year, class_id, subject_id, exam_term)
          DO UPDATE SET status = CASE WHEN exam_submissions.status = 'Published' THEN 'Published' ELSE 'Draft' END,
                        updated_at = excluded.updated_at
        `).run('subm_' + generateRandomHex(8), ay, classId, subjectId, term.code, user.empId, nowIso);
      }

      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }

    recordAuditLog(
      db, req, user,
      isSubmit ? 'MARKS_SUBMITTED' : 'MARKS_DRAFT_SAVED',
      `${cls.display_name} · ${sub.name}`,
      `${term.code} (${sanitizedEntries.length} rows)`
    );

    return sendJson(res, 200, {
      saved: sanitizedEntries.length,
      workflowStatus: isSubmit ? 'Submitted' : 'Draft'
    });
  }

  return false;
}

module.exports = { handleMarksRoutes, EXAM_TERMS };
