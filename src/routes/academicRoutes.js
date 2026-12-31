'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, hasPermission, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { getActiveAcademicYear, runInTransaction } = require('../utils/schoolTime');
const { getSessionConfig } = require('../utils/schoolSessions');

const VALID_DAYS = ['MON-SAT', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MW_DAYS = ['MON', 'TUE', 'WED'];
const TS_DAYS = ['THU', 'FRI', 'SAT'];
const VALID_PATTERNS = ['ALL', 'MW', 'TS', 'SINGLE'];

function overlappingDaysFor(day) {
  return day === 'MON-SAT' ? VALID_DAYS : ['MON-SAT', day];
}

function expandPatternToDays(pattern, singleDay) {
  if (pattern === 'ALL') return ['MON-SAT'];
  if (pattern === 'MW') return [...MW_DAYS];
  if (pattern === 'TS') return [...TS_DAYS];
  if (pattern === 'SINGLE' && WEEKDAYS.includes(singleDay)) return [singleDay];
  return null;
}

function expandPatternToWeekdays(pattern, singleDay) {
  if (pattern === 'ALL') return [...WEEKDAYS];
  if (pattern === 'MW') return [...MW_DAYS];
  if (pattern === 'TS') return [...TS_DAYS];
  if (pattern === 'SINGLE' && WEEKDAYS.includes(singleDay)) return [singleDay];
  return null;
}

function splitMasterRowForDays(db, schoolId, ay, classId, sessionNum, coveredWeekdays) {
  const masterRow = db.prepare(`
    SELECT * FROM session_allocations
    WHERE school_id = ? AND academic_year = ? AND class_id = ? AND session_number = ? AND day_of_week = 'MON-SAT'
  `).get(schoolId, ay, classId, sessionNum);

  if (!masterRow) return;

  const coveredSet = new Set(coveredWeekdays);
  const keepDays = WEEKDAYS.filter((d) => !coveredSet.has(d));
  db.prepare('DELETE FROM session_allocations WHERE id = ? AND school_id = ?').run(masterRow.id, schoolId);

  const insertStmt = db.prepare(`
    INSERT INTO session_allocations (id, school_id, academic_year, day_of_week, session_number, class_id, subject_id, teacher_emp_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const nowIso = new Date().toISOString();
  for (const d of keepDays) {
    insertStmt.run('alc_' + generateRandomHex(8), schoolId, ay, d, sessionNum, classId, masterRow.subject_id, masterRow.teacher_emp_id, nowIso);
  }
}

async function handleAcademicRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/academic/overview?mode=class|teacher|subject
  if (req.method === 'GET' && pathname === '/api/academic/overview') {
    if (!requireAuth(req, res, ctx)) return true;
    if (session.user.role !== 'teacher' && !requirePermission(res, session.user, 'academic', 'view')) return true;

    const schoolId = session.schoolId;
    const sessionCfg = getSessionConfig(db, schoolId);
    const SESSION_COUNT = sessionCfg.sessionCount;
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const rawMode = sanitizeText(urlObj.searchParams.get('mode') || 'class', 16).toLowerCase();
    const mode = ['class', 'teacher', 'subject'].includes(rawMode) ? rawMode : 'class';
    const rawSession = Number(urlObj.searchParams.get('session'));
    const sessionNum = Number.isInteger(rawSession) && rawSession >= 1 && rawSession <= SESSION_COUNT ? rawSession : 1;
    const rawDay = sanitizeText(urlObj.searchParams.get('day') || 'MON-SAT', 16).toUpperCase();
    const day = VALID_DAYS.includes(rawDay) ? rawDay : 'MON-SAT';

    const teachersRaw = db.prepare(`
      SELECT id, emp_id, name, specialty_subject
      FROM users WHERE school_id = ? AND role = 'teacher' AND active = 1 ORDER BY emp_id ASC, name ASC
    `).all(schoolId);
    const classes = db.prepare('SELECT id, display_name, room, class_teacher_emp_id FROM classes WHERE school_id = ? ORDER BY sort_order ASC, display_name ASC').all(schoolId);
    const subjects = db.prepare('SELECT id, name, code FROM subjects WHERE school_id = ? ORDER BY name ASC').all(schoolId);

    const classSubjectRows = db.prepare(`
      SELECT class_id, subject_id FROM class_subjects WHERE school_id = ?
    `).all(schoolId);
    const classSubjects = {};
    for (const cs of classSubjectRows) {
      if (!classSubjects[cs.class_id]) classSubjects[cs.class_id] = [];
      classSubjects[cs.class_id].push(cs.subject_id);
    }

    const allocations = db.prepare(`
      SELECT a.id, a.day_of_week, a.session_number, a.class_id, a.subject_id, a.teacher_emp_id, a.updated_at,
             s.name AS subject_name, s.code AS subject_code,
             c.display_name AS class_name, c.room AS class_room,
             u.name AS teacher_name
      FROM session_allocations a
      JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
      JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
      JOIN users u ON u.emp_id = a.teacher_emp_id AND u.school_id = a.school_id
      WHERE a.school_id = ? AND a.academic_year = ? AND a.session_number BETWEEN 1 AND ?
      ORDER BY a.session_number ASC, c.sort_order ASC
    `).all(schoolId, ay, SESSION_COUNT);

    // Compute weekly teaching load per teacher (max SESSION_COUNT * 6)
    const loadByTeacher = new Map();
    for (const a of allocations) {
      const weight = a.day_of_week === 'MON-SAT' ? 6 : 1;
      loadByTeacher.set(a.teacher_emp_id, (loadByTeacher.get(a.teacher_emp_id) || 0) + weight);
    }
    const teachers = teachersRaw.map((t) => ({
      ...t,
      weeklyLoad: loadByTeacher.get(t.emp_id) || 0
    }));

    return sendJson(res, 200, {
      academicYear: ay,
      mode,
      sessionCount: SESSION_COUNT,
      sessionNumber: sessionNum,
      dayOfWeek: day,
      canEdit: hasPermission(session.user, 'academic', 'edit'),
      days: WEEKDAYS,
      sessionTimes: sessionCfg.sessionTimes,
      sessionDetails: sessionCfg.sessionDetails,
      sessionSlots: sessionCfg.slots,
      classSubjects,
      classes,
      teachers,
      subjects,
      allocations
    });
  }

  // POST /api/academic/allocate-batch — atomic split-week / all-week / single-day allocator
  if (req.method === 'POST' && pathname === '/api/academic/allocate-batch') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const SESSION_COUNT = getSessionConfig(db, schoolId).sessionCount;
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const sessionNum = Number(body.sessionNumber);
    const rawPattern = sanitizeText(body.pattern || 'ALL', 16).toUpperCase();
    const pattern = VALID_PATTERNS.includes(rawPattern) ? rawPattern : null;
    const rawDay = sanitizeText(body.day || '', 16).toUpperCase();
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const teacherEmpId = sanitizeText(body.teacherEmpId, 24).toUpperCase();
    const replaceExisting = Boolean(body.replaceExisting);

    if (!pattern) {
      return sendJson(res, 400, { error: 'Invalid pattern. Use ALL, MW, TS, or SINGLE.' });
    }
    const targetDays = expandPatternToDays(pattern, rawDay);
    const targetWeekdays = expandPatternToWeekdays(pattern, rawDay);
    if (!targetDays || !targetWeekdays) {
      return sendJson(res, 400, { error: 'Valid day (MON-SAT) is required for SINGLE pattern.' });
    }
    if (!Number.isInteger(sessionNum) || sessionNum < 1 || sessionNum > SESSION_COUNT || !classId || !subjectId || !teacherEmpId) {
      return sendJson(res, 400, { error: `Session (1-${SESSION_COUNT}), Class, Subject, and Teacher are required.` });
    }

    const overlapDays = pattern === 'ALL' ? VALID_DAYS : ['MON-SAT', ...targetWeekdays];
    const overlapPh = overlapDays.map(() => '?').join(',');

    let createdIds;
    try {
      createdIds = runInTransaction(db, () => {
        const clsRow = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        const subRow = db.prepare('SELECT id, name FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, schoolId);
        const teacherRow = db.prepare("SELECT id, emp_id, name FROM users WHERE school_id = ? AND emp_id = ? AND role = 'teacher' AND active = 1").get(schoolId, teacherEmpId);
        if (!clsRow || !subRow || !teacherRow) {
          throw Object.assign(new Error('Invalid Class, Subject, or active Teacher selected.'), { statusCode: 400 });
        }

        // 0. Ensure class has mapped subjects AND requested subject belongs to this class
        const mappedCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM class_subjects WHERE school_id = ? AND class_id = ?').get(schoolId, classId);
        if (!mappedCountRow || mappedCountRow.cnt === 0) {
          throw Object.assign(
            new Error(`No subjects are assigned to ${clsRow.display_name} yet. Please assign subjects in Classes, Subjects & Sessions first.`),
            { statusCode: 400, conflictType: 'NO_SUBJECTS_MAPPED' }
          );
        }
        const isMapped = db.prepare('SELECT 1 FROM class_subjects WHERE school_id = ? AND class_id = ? AND subject_id = ?').get(schoolId, classId, subjectId);
        if (!isMapped) {
          throw Object.assign(
            new Error(`${subRow.name} is not assigned to ${clsRow.display_name}. Please assign it in Classes, Subjects & Sessions first.`),
            { statusCode: 400, conflictType: 'SUBJECT_NOT_MAPPED' }
          );
        }

        // 1. Check teacher conflict against OTHER classes across all overlapping days
        const teacherConflict = db.prepare(`
          SELECT a.day_of_week, c.display_name AS class_name, s.name AS subject_name
          FROM session_allocations a
          JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
          JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
          WHERE a.school_id = ? AND a.academic_year = ? AND a.session_number = ?
            AND a.teacher_emp_id = ? AND a.class_id != ?
            AND a.day_of_week IN (${overlapPh})
          LIMIT 1
        `).get(schoolId, ay, sessionNum, teacherEmpId, classId, ...overlapDays);

        if (teacherConflict) {
          throw Object.assign(
            new Error(`Conflict Warning: ${teacherRow.name} is already assigned to ${teacherConflict.class_name} (${teacherConflict.subject_name}) in Session ${sessionNum} (${teacherConflict.day_of_week}).`),
            { statusCode: 409, conflictType: 'TEACHER_BUSY' }
          );
        }

        // 1b. Block assigning the same subject to the same class in multiple sessions on overlapping days
        const duplicateSubject = db.prepare(`
          SELECT a.session_number, a.day_of_week, u.name AS teacher_name
          FROM session_allocations a
          LEFT JOIN users u ON u.emp_id = a.teacher_emp_id AND u.school_id = a.school_id
          WHERE a.school_id = ? AND a.academic_year = ? AND a.class_id = ?
            AND a.subject_id = ? AND a.session_number != ?
            AND a.day_of_week IN (${overlapPh})
          LIMIT 1
        `).get(schoolId, ay, classId, subjectId, sessionNum, ...overlapDays);

        if (duplicateSubject) {
          throw Object.assign(
            new Error(`Conflict Warning: ${subRow.name} is already assigned to ${clsRow.display_name} in Session ${duplicateSubject.session_number} (${duplicateSubject.day_of_week})${duplicateSubject.teacher_name ? ` by ${duplicateSubject.teacher_name}` : ''}. Each subject can only be assigned once per class.`),
            { statusCode: 409, conflictType: 'SUBJECT_ALREADY_ASSIGNED' }
          );
        }

        // 1c. Block assigning the same teacher to the same class in multiple sessions on overlapping days
        const teacherSameClassConflict = db.prepare(`
          SELECT a.session_number, a.day_of_week, s.name AS subject_name
          FROM session_allocations a
          JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
          WHERE a.school_id = ? AND a.academic_year = ? AND a.class_id = ?
            AND a.teacher_emp_id = ? AND a.session_number != ?
            AND a.day_of_week IN (${overlapPh})
          LIMIT 1
        `).get(schoolId, ay, classId, teacherEmpId, sessionNum, ...overlapDays);

        if (teacherSameClassConflict) {
          throw Object.assign(
            new Error(`Conflict Warning: ${teacherRow.name} is already assigned to ${clsRow.display_name} in Session ${teacherSameClassConflict.session_number} (${teacherSameClassConflict.subject_name}). Each teacher can only be assigned once per class.`),
            { statusCode: 409, conflictType: 'TEACHER_ALREADY_IN_CLASS' }
          );
        }

        // 2. Check existing allocations on THIS class+session
        const existingSameClass = db.prepare(`
          SELECT id, day_of_week, subject_id, teacher_emp_id
          FROM session_allocations
          WHERE school_id = ? AND academic_year = ? AND session_number = ? AND class_id = ?
            AND day_of_week IN (${overlapPh})
        `).all(schoolId, ay, sessionNum, classId, ...overlapDays);

        if (existingSameClass.length > 0 && !replaceExisting) {
          throw Object.assign(
            new Error(`Conflict Warning: ${clsRow.display_name} already has an allocation in Session ${sessionNum} (${existingSameClass[0].day_of_week}).`),
            { statusCode: 409, conflictType: 'CLASS_BUSY' }
          );
        }

        if (existingSameClass.length > 0 && replaceExisting) {
          if (pattern === 'ALL') {
            db.prepare('DELETE FROM session_allocations WHERE school_id = ? AND academic_year = ? AND class_id = ? AND session_number = ?')
              .run(schoolId, ay, classId, sessionNum);
          } else {
            // Split any existing MON-SAT master row so untouched days remain intact
            splitMasterRowForDays(db, schoolId, ay, classId, sessionNum, targetWeekdays);
            const delPh = targetWeekdays.map(() => '?').join(',');
            db.prepare(`DELETE FROM session_allocations WHERE school_id = ? AND academic_year = ? AND class_id = ? AND session_number = ? AND day_of_week IN (${delPh})`)
              .run(schoolId, ay, classId, sessionNum, ...targetWeekdays);
          }
        }

        const insertStmt = db.prepare(`
          INSERT INTO session_allocations (id, school_id, academic_year, day_of_week, session_number, class_id, subject_id, teacher_emp_id, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const nowIso = new Date().toISOString();
        const ids = [];
        for (const d of targetDays) {
          const allocId = 'alc_' + generateRandomHex(8);
          insertStmt.run(allocId, schoolId, ay, d, sessionNum, classId, subjectId, teacherEmpId, nowIso);
          ids.push(allocId);
        }

        const label = pattern === 'ALL' ? 'MON-SAT' : (pattern === 'MW' ? 'MON-WED' : (pattern === 'TS' ? 'THU-SAT' : rawDay));
        recordAuditLog(db, req, session.user, 'SESSION_ALLOCATED', `Session ${sessionNum} (${label})`, `${clsRow.display_name} -> ${subRow.name} by ${teacherRow.name} (${teacherEmpId})`, schoolId);
        return ids;
      }, { immediate: true });
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE constraint failed')) {
        return sendJson(res, 409, { conflictType: 'CONCURRENT_CONFLICT', error: 'Slot conflict detected. Please refresh and try again.' });
      }
      const payload = { error: err.message || 'Allocation failed' };
      if (err.conflictType) payload.conflictType = err.conflictType;
      return sendJson(res, err.statusCode || 500, payload);
    }

    return sendJson(res, 201, { ids: createdIds, pattern, days: targetDays });
  }

  // POST /api/academic/unassign-batch — cleanly clear ALL, MW, TS, or SINGLE day (auto-splits MON-SAT if needed)
  if (req.method === 'POST' && pathname === '/api/academic/unassign-batch') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const SESSION_COUNT = getSessionConfig(db, schoolId).sessionCount;
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const sessionNum = Number(body.sessionNumber);
    const rawPattern = sanitizeText(body.pattern || 'ALL', 16).toUpperCase();
    const pattern = VALID_PATTERNS.includes(rawPattern) ? rawPattern : null;
    const rawDay = sanitizeText(body.day || '', 16).toUpperCase();
    const classId = sanitizeText(body.classId, 40);

    if (!pattern || !Number.isInteger(sessionNum) || sessionNum < 1 || sessionNum > SESSION_COUNT || !classId) {
      return sendJson(res, 400, { error: `Valid Class, Session (1-${SESSION_COUNT}), and Pattern are required.` });
    }
    const targetWeekdays = expandPatternToWeekdays(pattern, rawDay);
    if (!targetWeekdays) {
      return sendJson(res, 400, { error: 'Valid day (MON-SAT) is required for SINGLE pattern.' });
    }

    try {
      runInTransaction(db, () => {
        const clsRow = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        if (!clsRow) {
          throw Object.assign(new Error('Class not found.'), { statusCode: 404 });
        }
        if (pattern === 'ALL') {
          db.prepare('DELETE FROM session_allocations WHERE school_id = ? AND academic_year = ? AND class_id = ? AND session_number = ?')
            .run(schoolId, ay, classId, sessionNum);
        } else {
          splitMasterRowForDays(db, schoolId, ay, classId, sessionNum, targetWeekdays);
          const delPh = targetWeekdays.map(() => '?').join(',');
          db.prepare(`DELETE FROM session_allocations WHERE school_id = ? AND academic_year = ? AND class_id = ? AND session_number = ? AND day_of_week IN (${delPh})`)
            .run(schoolId, ay, classId, sessionNum, ...targetWeekdays);
        }
        const label = pattern === 'ALL' ? 'MON-SAT' : (pattern === 'MW' ? 'MON-WED' : (pattern === 'TS' ? 'THU-SAT' : rawDay));
        recordAuditLog(db, req, session.user, 'SESSION_UNASSIGNED', `Session ${sessionNum} (${label})`, `Cleared ${clsRow.display_name}`, schoolId);
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Unassign failed' });
    }

    return sendJson(res, 200, { cleared: true, pattern, days: targetWeekdays });
  }

  // GET /api/academic/session-matrix?session=1&day=MON-SAT
  if (req.method === 'GET' && pathname === '/api/academic/session-matrix') {
    if (!requireAuth(req, res, ctx)) return true;
    if (session.user.role !== 'teacher' && !requirePermission(res, session.user, 'academic', 'view')) return true;

    const schoolId = session.schoolId;
    const SESSION_COUNT = getSessionConfig(db, schoolId).sessionCount;
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const rawSession = Number(urlObj.searchParams.get('session'));
    const sessionNum = Number.isInteger(rawSession) && rawSession >= 1 && rawSession <= SESSION_COUNT ? rawSession : 1;
    const rawDay = sanitizeText(urlObj.searchParams.get('day') || 'MON-SAT', 16).toUpperCase();
    const day = VALID_DAYS.includes(rawDay) ? rawDay : 'MON-SAT';

    const teachers = db.prepare(`
      SELECT id, emp_id, name, specialty_subject
      FROM users WHERE school_id = ? AND role = 'teacher' AND active = 1 ORDER BY emp_id ASC, name ASC
    `).all(schoolId);
    const classes = db.prepare('SELECT id, display_name, room FROM classes WHERE school_id = ? ORDER BY sort_order ASC, display_name ASC').all(schoolId);
    const subjects = db.prepare('SELECT id, name, code FROM subjects WHERE school_id = ? ORDER BY name ASC').all(schoolId);

    const overlapDays = overlappingDaysFor(day);
    const dayPlaceholders = overlapDays.map(() => '?').join(',');
    const allocations = db.prepare(`
      SELECT a.*, s.name AS subject_name, c.display_name AS class_name, c.room AS class_room, u.name AS teacher_name
      FROM session_allocations a
      JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
      JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
      JOIN users u ON u.emp_id = a.teacher_emp_id AND u.school_id = a.school_id
      WHERE a.school_id = ? AND a.academic_year = ? AND a.day_of_week IN (${dayPlaceholders}) AND a.session_number = ?
    `).all(schoolId, ay, ...overlapDays, sessionNum);

    return sendJson(res, 200, {
      academicYear: ay,
      sessionNumber: sessionNum,
      dayOfWeek: day,
      canEdit: hasPermission(session.user, 'academic', 'edit'),
      teachers,
      classes,
      subjects,
      allocations
    });
  }

  // POST /api/academic/allocate — strict 4-way composite lock including MON-SAT ↔ weekday overlap!
  if (req.method === 'POST' && pathname === '/api/academic/allocate') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const SESSION_COUNT = getSessionConfig(db, schoolId).sessionCount;
    const body = await readJsonBody(req);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const rawDay = sanitizeText(body.dayOfWeek || 'MON-SAT', 16).toUpperCase();
    const day = VALID_DAYS.includes(rawDay) ? rawDay : null;
    const sessionNum = Number(body.sessionNumber);
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const teacherEmpId = sanitizeText(body.teacherEmpId, 24).toUpperCase();

    if (!day) {
      return sendJson(res, 400, { error: 'Invalid day of week. Use MON-SAT or MON through SAT.' });
    }
    if (!Number.isInteger(sessionNum) || sessionNum < 1 || sessionNum > SESSION_COUNT || !classId || !subjectId || !teacherEmpId) {
      return sendJson(res, 400, { error: `Session (1-${SESSION_COUNT}), Class, Subject, and Teacher are required.` });
    }

    const overlapDays = overlappingDaysFor(day);
    const dayPlaceholders = overlapDays.map(() => '?').join(',');

    let id;
    try {
      id = runInTransaction(db, () => {
        const clsRow = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        const subRow = db.prepare('SELECT id, name FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, schoolId);
        const teacherRow = db.prepare("SELECT id, emp_id, name FROM users WHERE school_id = ? AND emp_id = ? AND role = 'teacher' AND active = 1").get(schoolId, teacherEmpId);
        if (!clsRow || !subRow || !teacherRow) {
          throw Object.assign(new Error('Invalid Class, Subject, or active Teacher selected.'), { statusCode: 400 });
        }

        const mappedCountSingle = db.prepare('SELECT COUNT(*) AS cnt FROM class_subjects WHERE school_id = ? AND class_id = ?').get(schoolId, classId);
        if (!mappedCountSingle || mappedCountSingle.cnt === 0) {
          throw Object.assign(
            new Error(`No subjects are assigned to ${clsRow.display_name} yet. Please assign subjects in Classes, Subjects & Sessions first.`),
            { statusCode: 400, conflictType: 'NO_SUBJECTS_MAPPED' }
          );
        }
        const isMappedSingle = db.prepare('SELECT 1 FROM class_subjects WHERE school_id = ? AND class_id = ? AND subject_id = ?').get(schoolId, classId, subjectId);
        if (!isMappedSingle) {
          throw Object.assign(
            new Error(`${subRow.name} is not assigned to ${clsRow.display_name}. Please assign it in Classes, Subjects & Sessions first.`),
            { statusCode: 400, conflictType: 'SUBJECT_NOT_MAPPED' }
          );
        }

        const teacherConflict = db.prepare(`
          SELECT a.id, a.day_of_week, c.display_name AS class_name, s.name AS subject_name, u.name AS teacher_name
          FROM session_allocations a
          JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
          JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
          JOIN users u ON u.emp_id = a.teacher_emp_id AND u.school_id = a.school_id
          WHERE a.school_id = ? AND a.academic_year = ? AND a.day_of_week IN (${dayPlaceholders}) AND a.session_number = ? AND a.teacher_emp_id = ?
        `).get(schoolId, ay, ...overlapDays, sessionNum, teacherEmpId);

        if (teacherConflict) {
          throw Object.assign(
            new Error(`Conflict Warning: ${teacherConflict.teacher_name} is already assigned to ${teacherConflict.class_name} (${teacherConflict.subject_name}) in Session ${sessionNum} (${teacherConflict.day_of_week}).`),
            { statusCode: 409, conflictType: 'TEACHER_BUSY' }
          );
        }

        const classConflict = db.prepare(`
          SELECT a.id, a.day_of_week, c.display_name AS class_name, s.name AS subject_name, u.name AS teacher_name
          FROM session_allocations a
          JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
          JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
          JOIN users u ON u.emp_id = a.teacher_emp_id AND u.school_id = a.school_id
          WHERE a.school_id = ? AND a.academic_year = ? AND a.day_of_week IN (${dayPlaceholders}) AND a.session_number = ? AND a.class_id = ?
        `).get(schoolId, ay, ...overlapDays, sessionNum, classId);

        if (classConflict) {
          throw Object.assign(
            new Error(`Conflict Warning: ${classConflict.class_name} in Session ${sessionNum} (${classConflict.day_of_week}) already has ${classConflict.subject_name} by ${classConflict.teacher_name}.`),
            { statusCode: 409, conflictType: 'CLASS_BUSY' }
          );
        }

        const subjectConflict = db.prepare(`
          SELECT a.session_number, a.day_of_week, u.name AS teacher_name
          FROM session_allocations a
          LEFT JOIN users u ON u.emp_id = a.teacher_emp_id AND u.school_id = a.school_id
          WHERE a.school_id = ? AND a.academic_year = ? AND a.day_of_week IN (${dayPlaceholders})
            AND a.class_id = ? AND a.subject_id = ? AND a.session_number != ?
          LIMIT 1
        `).get(schoolId, ay, ...overlapDays, classId, subjectId, sessionNum);

        if (subjectConflict) {
          throw Object.assign(
            new Error(`Conflict Warning: ${subRow.name} is already assigned to ${clsRow.display_name} in Session ${subjectConflict.session_number} (${subjectConflict.day_of_week})${subjectConflict.teacher_name ? ` by ${subjectConflict.teacher_name}` : ''}. Each subject can only be assigned once per class.`),
            { statusCode: 409, conflictType: 'SUBJECT_ALREADY_ASSIGNED' }
          );
        }

        const teacherSameClassSingle = db.prepare(`
          SELECT a.session_number, a.day_of_week, s.name AS subject_name
          FROM session_allocations a
          JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
          WHERE a.school_id = ? AND a.academic_year = ? AND a.class_id = ?
            AND a.teacher_emp_id = ? AND a.session_number != ?
            AND a.day_of_week IN (${dayPlaceholders})
          LIMIT 1
        `).get(schoolId, ay, classId, teacherEmpId, sessionNum, ...overlapDays);

        if (teacherSameClassSingle) {
          throw Object.assign(
            new Error(`Conflict Warning: ${teacherRow.name} is already assigned to ${clsRow.display_name} in Session ${teacherSameClassSingle.session_number} (${teacherSameClassSingle.subject_name}). Each teacher can only be assigned once per class.`),
            { statusCode: 409, conflictType: 'TEACHER_ALREADY_IN_CLASS' }
          );
        }

        const allocId = 'alc_' + generateRandomHex(8);
        db.prepare(`
          INSERT INTO session_allocations (id, school_id, academic_year, day_of_week, session_number, class_id, subject_id, teacher_emp_id, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(allocId, schoolId, ay, day, sessionNum, classId, subjectId, teacherEmpId, new Date().toISOString());

        recordAuditLog(db, req, session.user, 'SESSION_ALLOCATED', `Session ${sessionNum} (${day})`, `${clsRow.display_name} -> ${subRow.name} by ${teacherRow.name} (${teacherEmpId})`, schoolId);
        return allocId;
      }, { immediate: true });
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE constraint failed')) {
        return sendJson(res, 409, { conflictType: 'CONCURRENT_CONFLICT', error: 'Slot conflict detected. Please refresh and try again.' });
      }
      const payload = { error: err.message || 'Allocation failed' };
      if (err.conflictType) payload.conflictType = err.conflictType;
      return sendJson(res, err.statusCode || 500, payload);
    }

    return sendJson(res, 201, { id });
  }

  // DELETE /api/academic/allocate/:id
  const delMatch = pathname.match(/^\/api\/academic\/allocate\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'DELETE' && delMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const allocId = delMatch[1];
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const existing = db.prepare(`
      SELECT a.*, c.display_name AS class_name, s.name AS subject_name
      FROM session_allocations a
      JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
      JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
      WHERE a.id = ? AND a.school_id = ? AND a.academic_year = ?
    `).get(allocId, schoolId, ay);

    if (!existing) {
      return sendJson(res, 404, { error: 'Session allocation not found' });
    }

    runInTransaction(db, () => {
      db.prepare('DELETE FROM session_allocations WHERE id = ? AND school_id = ?').run(allocId, schoolId);
      recordAuditLog(db, req, session.user, 'SESSION_UNASSIGNED', `Session ${existing.session_number} (${existing.day_of_week})`, `${existing.class_name} (${existing.subject_name}) freed ${existing.teacher_emp_id}`, schoolId);
    });
    return sendJson(res, 200, { deleted: true, id: allocId });
  }

  return false;
}

module.exports = { handleAcademicRoutes };
