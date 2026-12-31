'use strict';

const { sanitizeText } = require('../security/crypto');
const { sendJson } = require('./helpers');
const { getActiveAcademicYear } = require('../utils/schoolTime');
const { DEFAULT_SCHOOL_ID } = require('../db/schema');
const { EXAM_TERMS } = require('./marksRoutes');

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

function resolveSchool(db, schoolCode, session) {
  const cleanCode = sanitizeText(schoolCode || '', 40).toLowerCase();
  if (cleanCode) {
    return db.prepare('SELECT id, code, school_name, affiliation FROM schools WHERE LOWER(code) = ?').get(cleanCode);
  }
  if (session && session.schoolId) {
    const sc = db.prepare('SELECT id, code, school_name, affiliation FROM schools WHERE id = ?').get(session.schoolId);
    if (sc) return sc;
  }
  return (
    db.prepare('SELECT id, code, school_name, affiliation FROM schools WHERE id = ?').get(DEFAULT_SCHOOL_ID) ||
    db.prepare('SELECT id, code, school_name, affiliation FROM schools ORDER BY created_at ASC LIMIT 1').get()
  );
}

async function handleResultRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/public/result/meta — lists sessions, exam terms, and schools count for the portal
  if (req.method === 'GET' && pathname === '/api/public/result/meta') {
    const urlObj = new URL(req.url, 'http://localhost');
    const school = resolveSchool(db, urlObj.searchParams.get('schoolCode'), session);
    const schoolsCount = db.prepare('SELECT COUNT(*) AS cnt FROM schools').get().cnt;
    const years = school
      ? db.prepare('SELECT code, label, is_active FROM academic_years WHERE school_id = ? ORDER BY code DESC').all(school.id)
      : [];
    return sendJson(res, 200, {
      schoolName: school?.school_name || 'VidyaOS School ERP',
      affiliation: school?.affiliation || '',
      schoolCode: school?.code || '',
      schoolsCount,
      academicYears: years,
      activeAcademicYear: school ? getActiveAcademicYear(db, school.id) : '',
      terms: Object.values(EXAM_TERMS)
    });
  }

  // GET /api/public/result?admNo=ADM-2026-001&term=ALL&academicYear=2026-27&schoolCode=...
  if (req.method === 'GET' && pathname === '/api/public/result') {
    const urlObj = new URL(req.url, 'http://localhost');
    const admNo = sanitizeText(urlObj.searchParams.get('admNo') || urlObj.searchParams.get('studentId') || '', 40).toUpperCase();
    const termFilter = sanitizeText(urlObj.searchParams.get('term') || 'ALL', 30);
    const schoolCodeParam = urlObj.searchParams.get('schoolCode') || '';

    if (!admNo) {
      return sendJson(res, 400, { error: 'Please enter a valid Student ID / Admission Number.' });
    }

    const school = resolveSchool(db, schoolCodeParam, session);
    if (!school) {
      return sendJson(res, 404, { error: 'School workspace not found.' });
    }

    const ay = sanitizeText(
      urlObj.searchParams.get('academicYear') || (session && session.academicYear) || getActiveAcademicYear(db, school.id),
      20
    );

    // Match by Admission Number (case-insensitive) or internal Student ID
    const student = db.prepare(`
      SELECT s.id, s.adm_no, s.roll_no, s.name, s.father_name, s.class_id, s.academic_year, s.status,
             c.display_name AS class_name
      FROM students s
      JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE s.school_id = ? AND s.academic_year = ?
        AND (UPPER(s.adm_no) = ? OR UPPER(s.id) = ?)
      LIMIT 1
    `).get(school.id, ay, admNo, admNo);

    if (!student) {
      return sendJson(res, 404, {
        error: `No student found for "${admNo}" in session ${ay}. Please check the Student ID / Admission No and session.`
      });
    }

    // Only fetch PUBLISHED subject exam submissions for this student's class & session
    let submSql = `
      SELECT es.exam_term, es.subject_id, es.updated_at, sub.name AS subject_name, sub.code AS subject_code
      FROM exam_submissions es
      JOIN subjects sub ON sub.id = es.subject_id AND sub.school_id = es.school_id
      WHERE es.school_id = ? AND es.academic_year = ? AND es.class_id = ? AND es.status = 'Published'
    `;
    const submParams = [school.id, ay, student.class_id];
    if (termFilter && termFilter !== 'ALL' && EXAM_TERMS[termFilter]) {
      submSql += ' AND es.exam_term = ?';
      submParams.push(termFilter);
    }
    submSql += ' ORDER BY es.exam_term ASC, sub.name ASC';
    const publishedSubs = db.prepare(submSql).all(...submParams);

    if (publishedSubs.length === 0) {
      return sendJson(res, 200, {
        found: true,
        published: false,
        school: {
          name: school.school_name,
          affiliation: school.affiliation,
          code: school.code
        },
        student: {
          admNo: student.adm_no,
          rollNo: student.roll_no,
          name: student.name,
          fatherName: student.father_name,
          className: student.class_name,
          academicYear: student.academic_year
        },
        termResults: [],
        message: 'Result is not published yet for the selected session/exam term.'
      });
    }

    // Fetch student's marks for the published exam terms
    const marksRows = db.prepare(`
      SELECT subject_id, exam_term, theory_marks, practical_marks, is_absent, remark
      FROM exam_marks
      WHERE school_id = ? AND academic_year = ? AND class_id = ? AND student_id = ?
    `).all(school.id, ay, student.class_id, student.id);

    const marksByKey = new Map(marksRows.map((m) => [`${m.exam_term}|${m.subject_id}`, m]));

    // Group by exam term
    const termMap = new Map();
    for (const ps of publishedSubs) {
      if (!termMap.has(ps.exam_term)) {
        termMap.set(ps.exam_term, []);
      }
      const termMeta = EXAM_TERMS[ps.exam_term] || { code: ps.exam_term, label: ps.exam_term, maxTheory: 80, maxPractical: 20, maxTotal: 100 };
      const m = marksByKey.get(`${ps.exam_term}|${ps.subject_id}`);
      const isAbsent = m ? Boolean(m.is_absent) : false;
      const theoryMarks = !isAbsent && m && m.theory_marks !== null ? Number(m.theory_marks) : null;
      const practicalMarks = !isAbsent && m && m.practical_marks !== null ? Number(m.practical_marks) : null;
      const total = !isAbsent && theoryMarks !== null && practicalMarks !== null ? theoryMarks + practicalMarks : null;
      const grade = isAbsent ? 'Absent' : computeGrade(total, termMeta.maxTotal);
      const passed = !isAbsent && total !== null && (total / termMeta.maxTotal) * 100 >= 33;

      termMap.get(ps.exam_term).push({
        subjectId: ps.subject_id,
        subjectName: ps.subject_name,
        subjectCode: ps.subject_code || '',
        maxTheory: termMeta.maxTheory,
        maxPractical: termMeta.maxPractical,
        maxTotal: termMeta.maxTotal,
        theoryMarks,
        practicalMarks,
        isAbsent,
        total,
        grade,
        passed,
        remark: m ? (m.remark || '') : '',
        publishedAt: ps.updated_at
      });
    }

    const termResults = [];
    for (const [termCode, subjects] of termMap.entries()) {
      const termMeta = EXAM_TERMS[termCode] || { code: termCode, label: termCode, maxTheory: 80, maxPractical: 20, maxTotal: 100 };
      let totalObtained = 0;
      let totalMax = 0;
      let allPassed = true;
      let hasAbsentOrPending = false;
      for (const s of subjects) {
        totalMax += s.maxTotal;
        if (s.isAbsent || s.total === null) {
          hasAbsentOrPending = true;
          allPassed = false;
        } else {
          totalObtained += s.total;
          if (!s.passed) allPassed = false;
        }
      }
      const percentage = totalMax > 0 ? Number(((totalObtained / totalMax) * 100).toFixed(2)) : 0;
      termResults.push({
        term: termCode,
        termLabel: termMeta.label,
        subjects,
        totalObtained,
        totalMax,
        percentage,
        overallGrade: hasAbsentOrPending && totalObtained === 0 ? 'Absent' : computeGrade(totalObtained, totalMax),
        resultStatus: hasAbsentOrPending ? 'FAIL / ABSENT' : (allPassed ? 'PASS' : 'FAIL')
      });
    }

    return sendJson(res, 200, {
      found: true,
      published: true,
      school: {
        name: school.school_name,
        affiliation: school.affiliation,
        code: school.code
      },
      student: {
        admNo: student.adm_no,
        rollNo: student.roll_no,
        name: student.name,
        fatherName: student.father_name,
        className: student.class_name,
        academicYear: student.academic_year
      },
      termResults
    });
  }

  return false;
}

module.exports = { handleResultRoutes };
