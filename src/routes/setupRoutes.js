'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, hasPermission, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { getActiveAcademicYear, runInTransaction, safeJsonParse } = require('../utils/schoolTime');
const {
  MAX_TEACHING_SESSIONS,
  parseHHMM,
  minutesToHHMM,
  formatRoomLabel,
  ensureDefaultSessions,
  ensureRoomsFromClasses,
  ensureDefaultClassSubjects,
  getSessionConfig,
  generateAutoSchedule
} = require('../utils/schoolSessions');
const {
  VALID_FEE_FREQUENCIES,
  ensureFeeTables,
  computeDueDateForFee
} = require('../db/feeSchedule');

const VALID_SUBJECT_CATEGORIES = ['Core', 'Language', 'Science', 'Commerce', 'Elective', 'Lab', 'Activity'];
const VALID_ROOM_TYPES = ['Classroom', 'Science Lab', 'Computer Lab', 'Library', 'Activity Room', 'Auditorium', 'Staff Room', 'Other'];
const VALID_ROOM_STATUSES = ['Active', 'Maintenance'];

function buildDisplayName(name, section) {
  const n = String(name || '').trim();
  const s = String(section || '').trim().toUpperCase();
  if (!n) return '';
  if (!s) return n;
  if (/^(nursery|lkg|ukg)$/i.test(n) && s === 'A') return n;
  if (/^class\s+/i.test(n)) return `${n}-${s}`;
  return `${n}-${s}`;
}

function addClassToTeacherProfile(db, schoolId, empId, classId) {
  if (!empId || !classId) return;
  const user = db.prepare("SELECT id, assigned_classes_json FROM users WHERE school_id = ? AND emp_id = ? AND role = 'teacher'").get(schoolId, empId);
  if (!user) return;
  const list = safeJsonParse(user.assigned_classes_json, []);
  if (!list.includes(classId)) {
    list.push(classId);
    db.prepare('UPDATE users SET assigned_classes_json = ? WHERE id = ? AND school_id = ?').run(JSON.stringify(list), user.id, schoolId);
  }
}

function syncRoomLabelToClasses(db, schoolId, roomRow) {
  if (!roomRow) return;
  const label = formatRoomLabel(roomRow);
  db.prepare('UPDATE classes SET room = ? WHERE school_id = ? AND room_id = ?').run(label, schoolId, roomRow.id);
}

function assignRoomToClassTx(db, schoolId, classId, roomId, replaceExisting) {
  const cls = db.prepare('SELECT * FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
  if (!cls) throw Object.assign(new Error('Class not found.'), { statusCode: 404 });

  if (!roomId) {
    db.prepare("UPDATE classes SET room_id = '', room = '' WHERE id = ? AND school_id = ?").run(classId, schoolId);
    return { classRow: cls, roomRow: null, previousClass: null };
  }

  const room = db.prepare('SELECT * FROM rooms WHERE id = ? AND school_id = ?').get(roomId, schoolId);
  if (!room) throw Object.assign(new Error('Room not found.'), { statusCode: 404 });

  const occupiedBy = db.prepare('SELECT id, display_name FROM classes WHERE school_id = ? AND room_id = ? AND id != ?').get(schoolId, roomId, classId);
  if (occupiedBy && !replaceExisting) {
    throw Object.assign(
      new Error(`Room ${room.room_number} is already assigned to ${occupiedBy.display_name}. Enable swap/replace to reassign it.`),
      { statusCode: 409, conflictType: 'ROOM_OCCUPIED', occupiedBy: occupiedBy.display_name, occupiedById: occupiedBy.id }
    );
  }

  if (occupiedBy && replaceExisting) {
    db.prepare("UPDATE classes SET room_id = '', room = '' WHERE id = ? AND school_id = ?").run(occupiedBy.id, schoolId);
  }

  const label = formatRoomLabel(room);
  db.prepare('UPDATE classes SET room_id = ?, room = ? WHERE id = ? AND school_id = ?').run(room.id, label, classId, schoolId);
  return { classRow: cls, roomRow: room, previousClass: occupiedBy || null };
}

function assignClassTeacherTx(db, schoolId, classId, teacherEmpId, replaceExisting) {
  const cls = db.prepare('SELECT * FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
  if (!cls) throw Object.assign(new Error('Class not found.'), { statusCode: 404 });

  if (!teacherEmpId) {
    db.prepare("UPDATE classes SET class_teacher_emp_id = '' WHERE id = ? AND school_id = ?").run(classId, schoolId);
    return { classRow: cls, teacherRow: null, previousClass: null };
  }

  const teacher = db.prepare("SELECT id, emp_id, name, specialty_subject FROM users WHERE school_id = ? AND emp_id = ? AND role = 'teacher' AND active = 1").get(schoolId, teacherEmpId);
  if (!teacher) {
    throw Object.assign(new Error('Active teacher not found in this school.'), { statusCode: 404 });
  }

  const existingHomeroom = db.prepare('SELECT id, display_name FROM classes WHERE school_id = ? AND class_teacher_emp_id = ? AND id != ?').get(schoolId, teacherEmpId, classId);
  if (existingHomeroom && !replaceExisting) {
    throw Object.assign(
      new Error(`${teacher.name} (${teacherEmpId}) is already Class Teacher of ${existingHomeroom.display_name}. Enable transfer to move them.`),
      { statusCode: 409, conflictType: 'TEACHER_ALREADY_HOMEROOM', occupiedBy: existingHomeroom.display_name, occupiedById: existingHomeroom.id }
    );
  }

  if (existingHomeroom && replaceExisting) {
    db.prepare("UPDATE classes SET class_teacher_emp_id = '' WHERE id = ? AND school_id = ?").run(existingHomeroom.id, schoolId);
  }

  db.prepare('UPDATE classes SET class_teacher_emp_id = ? WHERE id = ? AND school_id = ?').run(teacherEmpId, classId, schoolId);
  addClassToTeacherProfile(db, schoolId, teacherEmpId, classId);
  return { classRow: cls, teacherRow: teacher, previousClass: existingHomeroom || null };
}

function buildOverviewPayload(db, schoolId, ay, canEdit) {
  ensureDefaultSessions(db, schoolId);
  ensureRoomsFromClasses(db, schoolId);
  ensureDefaultClassSubjects(db, schoolId);
  ensureFeeTables(db, schoolId);

  const classesRaw = db.prepare(`
    SELECT c.id, c.name, c.section, c.display_name, c.room, c.room_id, c.class_teacher_emp_id, c.sort_order,
           u.name AS class_teacher_name, u.specialty_subject AS class_teacher_specialty,
           r.room_number AS room_number, r.building AS room_building, r.floor AS room_floor, r.capacity AS room_capacity, r.status AS room_status,
           (SELECT COUNT(*) FROM students s WHERE s.school_id = c.school_id AND s.class_id = c.id AND s.academic_year = ? AND s.status = 'Active') AS student_count
    FROM classes c
    LEFT JOIN users u ON u.school_id = c.school_id AND u.emp_id = c.class_teacher_emp_id
    LEFT JOIN rooms r ON r.school_id = c.school_id AND r.id = c.room_id
    WHERE c.school_id = ?
    ORDER BY c.sort_order ASC, c.display_name ASC
  `).all(ay, schoolId);

  const subjectsRaw = db.prepare(`
    SELECT id, name, code, category, description
    FROM subjects
    WHERE school_id = ?
    ORDER BY name ASC
  `).all(schoolId);

  const classSubjectRows = db.prepare(`
    SELECT cs.class_id, cs.subject_id, cs.periods_per_week, cs.is_mandatory, cs.default_teacher_emp_id,
           s.name AS subject_name, s.code AS subject_code, s.category AS subject_category,
           u.name AS default_teacher_name
    FROM class_subjects cs
    JOIN subjects s ON s.id = cs.subject_id AND s.school_id = cs.school_id
    LEFT JOIN users u ON u.school_id = cs.school_id AND u.emp_id = cs.default_teacher_emp_id
    WHERE cs.school_id = ?
    ORDER BY s.name ASC
  `).all(schoolId);

  const subjectsByClass = new Map();
  const classesBySubject = new Map();
  for (const row of classSubjectRows) {
    if (!subjectsByClass.has(row.class_id)) subjectsByClass.set(row.class_id, []);
    subjectsByClass.get(row.class_id).push({
      subjectId: row.subject_id,
      subjectName: row.subject_name,
      subjectCode: row.subject_code,
      category: row.subject_category || 'Core',
      periodsPerWeek: row.periods_per_week,
      isMandatory: Boolean(row.is_mandatory),
      defaultTeacherEmpId: row.default_teacher_emp_id || '',
      defaultTeacherName: row.default_teacher_name || ''
    });

    if (!classesBySubject.has(row.subject_id)) classesBySubject.set(row.subject_id, []);
    classesBySubject.get(row.subject_id).push({
      classId: row.class_id,
      periodsPerWeek: row.periods_per_week,
      isMandatory: Boolean(row.is_mandatory),
      defaultTeacherEmpId: row.default_teacher_emp_id || ''
    });
  }

  const allocRowsForClasses = db.prepare(`
    SELECT a.class_id, a.session_number, a.day_of_week, s.name AS subject_name, s.code AS subject_code
    FROM session_allocations a
    JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
    WHERE a.school_id = ? AND a.academic_year = ?
    ORDER BY a.session_number ASC, CASE WHEN a.day_of_week = 'MON-SAT' THEN 0 ELSE 1 END ASC
  `).all(schoolId, ay);

  const sessionSlotsByClass = new Map();
  for (const ar of allocRowsForClasses) {
    if (!sessionSlotsByClass.has(ar.class_id)) sessionSlotsByClass.set(ar.class_id, new Map());
    const slotMap = sessionSlotsByClass.get(ar.class_id);
    if (!slotMap.has(ar.session_number)) {
      slotMap.set(ar.session_number, {
        sessionNumber: ar.session_number,
        subjectName: ar.subject_name,
        subjectCode: ar.subject_code,
        dayOfWeek: ar.day_of_week
      });
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS subject_templates (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      subject_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  const templatesRaw = db.prepare(`
    SELECT id, name, description, subject_ids_json, updated_at
    FROM subject_templates
    WHERE school_id = ?
    ORDER BY name ASC
  `).all(schoolId);

  const subjectById = new Map(subjectsRaw.map((s) => [s.id, s]));
  const subjectTemplates = templatesRaw.map((t) => {
    const ids = safeJsonParse(t.subject_ids_json, []).filter((sid) => subjectById.has(sid));
    return {
      id: t.id,
      name: t.name,
      description: t.description || '',
      subjectIds: ids,
      subjects: ids.map((sid) => {
        const s = subjectById.get(sid);
        return { id: s.id, name: s.name, code: s.code };
      }),
      updatedAt: t.updated_at
    };
  });

  const feeHeadsRaw = db.prepare(`
    SELECT id, name, code, frequency, default_amount, admission_only, due_day, description, sort_order
    FROM fee_heads
    WHERE school_id = ?
    ORDER BY sort_order ASC, name ASC
  `).all(schoolId);

  const classFeeRows = db.prepare(`
    SELECT cf.class_id, cf.fee_head_id, cf.amount, cf.frequency, cf.admission_only, cf.due_date,
           fh.name AS fee_name, fh.code AS fee_code, fh.due_day AS default_due_day, fh.sort_order AS fee_sort
    FROM class_fees cf
    JOIN fee_heads fh ON fh.id = cf.fee_head_id AND fh.school_id = cf.school_id
    WHERE cf.school_id = ?
    ORDER BY fh.sort_order ASC, fh.name ASC
  `).all(schoolId);

  const feesByClass = new Map();
  const classesByFeeHead = new Map();
  for (const row of classFeeRows) {
    if (!feesByClass.has(row.class_id)) feesByClass.set(row.class_id, []);
    feesByClass.get(row.class_id).push({
      feeHeadId: row.fee_head_id,
      name: row.fee_name,
      code: row.fee_code,
      amount: Number(row.amount) || 0,
      frequency: row.frequency || 'Monthly',
      admissionOnly: Boolean(row.admission_only),
      dueDate: row.due_date || row.default_due_day || '10'
    });

    if (!classesByFeeHead.has(row.fee_head_id)) classesByFeeHead.set(row.fee_head_id, []);
    classesByFeeHead.get(row.fee_head_id).push({
      classId: row.class_id,
      amount: Number(row.amount) || 0,
      frequency: row.frequency || 'Monthly',
      admissionOnly: Boolean(row.admission_only),
      dueDate: row.due_date || row.default_due_day || '10'
    });
  }

  const feeHeadById = new Map(feeHeadsRaw.map((h) => [h.id, h]));
  const feeTemplatesRaw = db.prepare(`
    SELECT id, name, description, items_json, updated_at
    FROM fee_templates
    WHERE school_id = ?
    ORDER BY name ASC
  `).all(schoolId);

  const feeTemplates = feeTemplatesRaw.map((t) => {
    const items = safeJsonParse(t.items_json, [])
      .filter((it) => it && feeHeadById.has(it.feeHeadId))
      .map((it) => {
        const h = feeHeadById.get(it.feeHeadId);
        return {
          feeHeadId: it.feeHeadId,
          name: h.name,
          code: h.code,
          amount: Math.max(0, Math.round(Number(it.amount) || 0)),
          frequency: VALID_FEE_FREQUENCIES.includes(it.frequency) ? it.frequency : h.frequency,
          admissionOnly: it.admissionOnly !== undefined ? Boolean(it.admissionOnly) : Boolean(h.admission_only),
          dueDate: it.dueDate || h.due_day || '10'
        };
      });
    const monthlyTotal = items.filter((i) => i.frequency === 'Monthly' && !i.admissionOnly).reduce((s, i) => s + i.amount, 0);
    return {
      id: t.id,
      name: t.name,
      description: t.description || '',
      items,
      monthlyTotal,
      updatedAt: t.updated_at
    };
  });

  const feeHeads = feeHeadsRaw.map((h) => {
    const mapped = classesByFeeHead.get(h.id) || [];
    return {
      id: h.id,
      name: h.name,
      code: h.code,
      frequency: h.frequency || 'Monthly',
      defaultAmount: Number(h.default_amount) || 0,
      admissionOnly: Boolean(h.admission_only),
      dueDay: h.due_day || '10',
      description: h.description || '',
      sortOrder: h.sort_order || 0,
      classCount: mapped.length,
      assignedClasses: mapped
    };
  });

  const classes = classesRaw.map((c) => {
    const mapped = subjectsByClass.get(c.id) || [];
    const totalWeeklyPeriods = mapped.reduce((sum, m) => sum + (Number(m.periodsPerWeek) || 0), 0);
    const slotMap = sessionSlotsByClass.get(c.id);
    const sessionSlots = slotMap ? Array.from(slotMap.values()).sort((a, b) => a.sessionNumber - b.sessionNumber) : [];
    const mappedFees = feesByClass.get(c.id) || [];
    const monthlyTotal = mappedFees
      .filter((f) => f.frequency === 'Monthly' && !f.admissionOnly)
      .reduce((sum, f) => sum + (Number(f.amount) || 0), 0);
    const otherTotal = mappedFees
      .filter((f) => f.frequency !== 'Monthly')
      .reduce((sum, f) => sum + (Number(f.amount) || 0), 0);
    return {
      ...c,
      subjectCount: mapped.length,
      totalWeeklyPeriods,
      subjects: mapped,
      sessionSlots,
      fees: mappedFees,
      feeCount: mappedFees.length,
      monthlyTotal,
      otherTotal
    };
  });

  const allocCountsBySub = db.prepare(`
    SELECT subject_id, COUNT(*) AS cnt FROM session_allocations WHERE school_id = ? AND academic_year = ? GROUP BY subject_id
  `).all(schoolId, ay);
  const allocMap = new Map(allocCountsBySub.map((r) => [r.subject_id, r.cnt]));

  const subjects = subjectsRaw.map((s) => {
    const mapped = classesBySubject.get(s.id) || [];
    return {
      ...s,
      category: s.category || 'Core',
      description: s.description || '',
      classCount: mapped.length,
      allocationCount: allocMap.get(s.id) || 0,
      assignedClasses: mapped
    };
  });

  const roomsRaw = db.prepare(`
    SELECT r.*, c.id AS assigned_class_id, c.display_name AS assigned_class_name, c.class_teacher_emp_id AS assigned_class_teacher_emp_id
    FROM rooms r
    LEFT JOIN classes c ON c.school_id = r.school_id AND c.room_id = r.id
    WHERE r.school_id = ?
    ORDER BY
      CASE WHEN r.room_number GLOB '[0-9]*' THEN CAST(r.room_number AS INTEGER) ELSE 99999 END ASC,
      r.room_number ASC
  `).all(schoolId);

  const teachersRaw = db.prepare(`
    SELECT id, emp_id, name, designation, specialty_subject
    FROM users
    WHERE school_id = ? AND role = 'teacher' AND active = 1
    ORDER BY emp_id ASC, name ASC
  `).all(schoolId);

  const homeroomByEmp = new Map();
  for (const c of classesRaw) {
    if (c.class_teacher_emp_id) {
      homeroomByEmp.set(c.class_teacher_emp_id, { id: c.id, displayName: c.display_name });
    }
  }

  const teachers = teachersRaw.map((t) => ({
    ...t,
    homeroomClassId: homeroomByEmp.get(t.emp_id)?.id || '',
    homeroomClassName: homeroomByEmp.get(t.emp_id)?.displayName || ''
  }));

  const sessionConfig = getSessionConfig(db, schoolId);

  const maxAllocatedSession = db.prepare(`
    SELECT COALESCE(MAX(session_number), 0) AS max_s FROM session_allocations WHERE school_id = ? AND academic_year = ?
  `).get(schoolId, ay).max_s;

  return {
    academicYear: ay,
    canEdit,
    maxTeachingSessions: MAX_TEACHING_SESSIONS,
    maxAllocatedSession,
    classes,
    subjects,
    subjectTemplates,
    feeHeads,
    feeTemplates,
    rooms: roomsRaw,
    teachers,
    sessions: sessionConfig,
    meta: {
      subjectCategories: VALID_SUBJECT_CATEGORIES,
      roomTypes: VALID_ROOM_TYPES,
      roomStatuses: VALID_ROOM_STATUSES,
      feeFrequencies: VALID_FEE_FREQUENCIES
    },
    counts: {
      totalClasses: classes.length,
      classesWithTeacher: classes.filter((c) => Boolean(c.class_teacher_emp_id)).length,
      classesWithRoom: classes.filter((c) => Boolean(c.room_id || c.room)).length,
      classesWithFees: classes.filter((c) => c.feeCount > 0).length,
      totalSubjects: subjects.length,
      totalFeeHeads: feeHeads.length,
      totalRooms: roomsRaw.length,
      assignedRooms: roomsRaw.filter((r) => Boolean(r.assigned_class_id)).length,
      vacantRooms: roomsRaw.filter((r) => !r.assigned_class_id && r.status === 'Active').length,
      teachingSessions: sessionConfig.sessionCount,
      totalTeachingMinutes: sessionConfig.summary.totalTeachingMinutes
    }
  };
}

async function handleSetupRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/setup/overview
  if (req.method === 'GET' && pathname === '/api/setup/overview') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'view')) return true;
    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    return sendJson(res, 200, buildOverviewPayload(db, schoolId, ay, hasPermission(session.user, 'academic', 'edit')));
  }

  // POST /api/setup/classes — Create Class
  if (req.method === 'POST' && pathname === '/api/setup/classes') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const body = await readJsonBody(req);
    const name = sanitizeText(body.name, 40);
    const section = sanitizeText(body.section || 'A', 10).toUpperCase();
    const displayName = sanitizeText(body.displayName || buildDisplayName(name, section), 50);
    const roomId = sanitizeText(body.roomId || '', 40);
    const classTeacherEmpId = sanitizeText(body.classTeacherEmpId || '', 24).toUpperCase();
    const replaceRoom = Boolean(body.replaceRoom);
    const replaceTeacher = Boolean(body.replaceTeacher);
    const rawSort = Number(body.sortOrder);
    const subjectIds = Array.isArray(body.subjectIds) ? [...new Set(body.subjectIds.map((s) => sanitizeText(s, 40)).filter(Boolean))] : [];

    if (!name || !displayName) {
      return sendJson(res, 400, { error: 'Class name is required.' });
    }
    if (section && !/^[A-Z0-9-]{1,10}$/.test(section)) {
      return sendJson(res, 400, { error: 'Section must be 1-10 letters/numbers.' });
    }

    let createdId;
    try {
      createdId = runInTransaction(db, () => {
        const dup = db.prepare('SELECT id FROM classes WHERE school_id = ? AND LOWER(display_name) = LOWER(?)').get(schoolId, displayName);
        if (dup) {
          throw Object.assign(new Error(`Class "${displayName}" already exists.`), { statusCode: 409 });
        }

        const nextSort = Number.isInteger(rawSort) && rawSort >= 0 && rawSort <= 999
          ? rawSort
          : (db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS ns FROM classes WHERE school_id = ?').get(schoolId).ns);

        const classId = 'cls_' + generateRandomHex(6);
        db.prepare(`
          INSERT INTO classes (id, school_id, name, section, display_name, room, room_id, class_teacher_emp_id, sort_order)
          VALUES (?, ?, ?, ?, ?, '', '', '', ?)
        `).run(classId, schoolId, name, section || 'A', displayName, nextSort);

        if (roomId) {
          assignRoomToClassTx(db, schoolId, classId, roomId, replaceRoom);
        }
        if (classTeacherEmpId) {
          assignClassTeacherTx(db, schoolId, classId, classTeacherEmpId, replaceTeacher);
        }

        if (subjectIds.length > 0) {
          const validSub = db.prepare('SELECT id FROM subjects WHERE school_id = ? AND id = ?');
          const insCs = db.prepare(`
            INSERT OR IGNORE INTO class_subjects (school_id, class_id, subject_id, periods_per_week, is_mandatory, default_teacher_emp_id, updated_at)
            VALUES (?, ?, ?, 5, 1, '', ?)
          `);
          const nowIso = new Date().toISOString();
          for (const sid of subjectIds) {
            if (validSub.get(schoolId, sid)) insCs.run(schoolId, classId, sid, nowIso);
          }
        }

        recordAuditLog(db, req, session.user, 'CLASS_CREATED', displayName, `Section: ${section || 'A'}, Subjects: ${subjectIds.length}`, schoolId);
        return classId;
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, {
        error: err.message || 'Failed to create class.',
        ...(err.conflictType ? { conflictType: err.conflictType, occupiedBy: err.occupiedBy } : {})
      });
    }

    return sendJson(res, 201, { id: createdId });
  }

  // PUT /api/setup/classes/:id — Edit Class details (+ optional room / teacher)
  const classMatch = pathname.match(/^\/api\/setup\/classes\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'PUT' && classMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const classId = classMatch[1];
    const body = await readJsonBody(req);

    try {
      runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        if (!existing) throw Object.assign(new Error('Class not found.'), { statusCode: 404 });

        const name = body.name !== undefined ? sanitizeText(body.name, 40) : existing.name;
        const section = body.section !== undefined ? sanitizeText(body.section, 10).toUpperCase() : existing.section;
        const displayName = body.displayName !== undefined
          ? sanitizeText(body.displayName, 50)
          : (body.name !== undefined || body.section !== undefined ? buildDisplayName(name, section) : existing.display_name);
        const sortOrder = body.sortOrder !== undefined && Number.isInteger(Number(body.sortOrder))
          ? Math.max(0, Math.min(999, Number(body.sortOrder)))
          : existing.sort_order;

        if (!name || !displayName) {
          throw Object.assign(new Error('Class name and display name are required.'), { statusCode: 400 });
        }

        const dup = db.prepare('SELECT id FROM classes WHERE school_id = ? AND LOWER(display_name) = LOWER(?) AND id != ?').get(schoolId, displayName, classId);
        if (dup) {
          throw Object.assign(new Error(`Another class named "${displayName}" already exists.`), { statusCode: 409 });
        }

        db.prepare('UPDATE classes SET name = ?, section = ?, display_name = ?, sort_order = ? WHERE id = ? AND school_id = ?')
          .run(name, section || 'A', displayName, sortOrder, classId, schoolId);

        if (body.roomId !== undefined) {
          assignRoomToClassTx(db, schoolId, classId, sanitizeText(body.roomId || '', 40), Boolean(body.replaceRoom));
        }
        if (body.classTeacherEmpId !== undefined) {
          assignClassTeacherTx(db, schoolId, classId, sanitizeText(body.classTeacherEmpId || '', 24).toUpperCase(), Boolean(body.replaceTeacher));
        }

        recordAuditLog(db, req, session.user, 'CLASS_UPDATED', displayName, `Updated class details (sort ${sortOrder})`, schoolId);
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, {
        error: err.message || 'Failed to update class.',
        ...(err.conflictType ? { conflictType: err.conflictType, occupiedBy: err.occupiedBy } : {})
      });
    }

    return sendJson(res, 200, { updated: true, id: classId });
  }

  // DELETE /api/setup/classes/:id
  if (req.method === 'DELETE' && classMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const classId = classMatch[1];

    try {
      runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        if (!existing) throw Object.assign(new Error('Class not found.'), { statusCode: 404 });

        const stuCnt = db.prepare('SELECT COUNT(*) AS cnt FROM students WHERE school_id = ? AND class_id = ?').get(schoolId, classId).cnt;
        if (stuCnt > 0) {
          throw Object.assign(
            new Error(`Cannot delete ${existing.display_name} because ${stuCnt} student record(s) belong to it.`),
            { statusCode: 409 }
          );
        }

        const attCnt = db.prepare('SELECT COUNT(*) AS cnt FROM attendance_records WHERE school_id = ? AND class_id = ?').get(schoolId, classId).cnt;
        if (attCnt > 0) {
          throw Object.assign(
            new Error(`Cannot delete ${existing.display_name} because attendance history exists for it.`),
            { statusCode: 409 }
          );
        }

        db.prepare('DELETE FROM classes WHERE id = ? AND school_id = ?').run(classId, schoolId);
        recordAuditLog(db, req, session.user, 'CLASS_DELETED', existing.display_name, `Removed class ${classId}`, schoolId);
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to delete class.' });
    }

    return sendJson(res, 200, { deleted: true, id: classId });
  }

  // PUT /api/setup/classes/:id/subjects — Assign exact subject list + periods/week to a class
  const classSubMatch = pathname.match(/^\/api\/setup\/classes\/([a-zA-Z0-9_-]+)\/subjects$/);
  if (req.method === 'PUT' && classSubMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const classId = classSubMatch[1];
    const body = await readJsonBody(req);
    const items = Array.isArray(body.subjects) ? body.subjects : [];

    try {
      const savedCount = runInTransaction(db, () => {
        const cls = db.prepare('SELECT * FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        if (!cls) throw Object.assign(new Error('Class not found.'), { statusCode: 404 });

        const checkSub = db.prepare('SELECT id FROM subjects WHERE school_id = ? AND id = ?');
        const checkTeacher = db.prepare("SELECT emp_id FROM users WHERE school_id = ? AND emp_id = ? AND role = 'teacher'");
        const nowIso = new Date().toISOString();

        db.prepare('DELETE FROM class_subjects WHERE school_id = ? AND class_id = ?').run(schoolId, classId);
        const ins = db.prepare(`
          INSERT INTO class_subjects (school_id, class_id, subject_id, periods_per_week, is_mandatory, default_teacher_emp_id, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);

        const seen = new Set();
        for (const item of items) {
          const subjectId = sanitizeText(typeof item === 'string' ? item : item.subjectId, 40);
          if (!subjectId || seen.has(subjectId)) continue;
          if (!checkSub.get(schoolId, subjectId)) {
            throw Object.assign(new Error(`Invalid subject selected: ${subjectId}`), { statusCode: 400 });
          }
          const rawPeriods = typeof item === 'object' && item.periodsPerWeek !== undefined ? Number(item.periodsPerWeek) : 5;
          const periodsPerWeek = Number.isInteger(rawPeriods) ? Math.max(0, Math.min(48, rawPeriods)) : 5;
          const isMandatory = typeof item === 'object' && item.isMandatory === false ? 0 : 1;
          let defaultTeacherEmpId = typeof item === 'object' ? sanitizeText(item.defaultTeacherEmpId || '', 24).toUpperCase() : '';
          if (defaultTeacherEmpId && !checkTeacher.get(schoolId, defaultTeacherEmpId)) {
            defaultTeacherEmpId = '';
          }
          ins.run(schoolId, classId, subjectId, periodsPerWeek, isMandatory, defaultTeacherEmpId, nowIso);
          seen.add(subjectId);
        }

        recordAuditLog(db, req, session.user, 'CLASS_SUBJECTS_ASSIGNED', cls.display_name, `Mapped ${seen.size} subject(s)`, schoolId);
        return seen.size;
      }, { immediate: true });

      return sendJson(res, 200, { saved: true, classId, subjectCount: savedCount });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to assign subjects.' });
    }
  }

  // PUT /api/setup/classes/:id/class-teacher
  const classTeacherMatch = pathname.match(/^\/api\/setup\/classes\/([a-zA-Z0-9_-]+)\/class-teacher$/);
  if (req.method === 'PUT' && classTeacherMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const classId = classTeacherMatch[1];
    const body = await readJsonBody(req);
    const teacherEmpId = sanitizeText(body.teacherEmpId || '', 24).toUpperCase();
    const replaceExisting = Boolean(body.replaceExisting);

    try {
      const result = runInTransaction(db, () => {
        const resObj = assignClassTeacherTx(db, schoolId, classId, teacherEmpId, replaceExisting);
        const detail = resObj.teacherRow
          ? `${resObj.teacherRow.name} (${resObj.teacherRow.emp_id})${resObj.previousClass ? ` [moved from ${resObj.previousClass.display_name}]` : ''}`
          : 'Unassigned';
        recordAuditLog(db, req, session.user, 'CLASS_TEACHER_ASSIGNED', resObj.classRow.display_name, detail, schoolId);
        return resObj;
      }, { immediate: true });

      return sendJson(res, 200, {
        assigned: true,
        classId,
        teacherEmpId: result.teacherRow?.emp_id || '',
        teacherName: result.teacherRow?.name || '',
        previousClass: result.previousClass?.display_name || ''
      });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, {
        error: err.message || 'Failed to assign class teacher.',
        ...(err.conflictType ? { conflictType: err.conflictType, occupiedBy: err.occupiedBy } : {})
      });
    }
  }

  // PUT /api/setup/classes/:id/room
  const classRoomMatch = pathname.match(/^\/api\/setup\/classes\/([a-zA-Z0-9_-]+)\/room$/);
  if (req.method === 'PUT' && classRoomMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const classId = classRoomMatch[1];
    const body = await readJsonBody(req);
    const roomId = sanitizeText(body.roomId || '', 40);
    const replaceExisting = Boolean(body.replaceExisting);

    try {
      const result = runInTransaction(db, () => {
        const resObj = assignRoomToClassTx(db, schoolId, classId, roomId, replaceExisting);
        const detail = resObj.roomRow
          ? `${formatRoomLabel(resObj.roomRow)}${resObj.previousClass ? ` [moved from ${resObj.previousClass.display_name}]` : ''}`
          : 'Unassigned';
        recordAuditLog(db, req, session.user, 'CLASS_ROOM_ASSIGNED', resObj.classRow.display_name, detail, schoolId);
        return resObj;
      }, { immediate: true });

      return sendJson(res, 200, {
        assigned: true,
        classId,
        roomId: result.roomRow?.id || '',
        roomLabel: formatRoomLabel(result.roomRow),
        previousClass: result.previousClass?.display_name || ''
      });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, {
        error: err.message || 'Failed to assign room.',
        ...(err.conflictType ? { conflictType: err.conflictType, occupiedBy: err.occupiedBy } : {})
      });
    }
  }

  // POST /api/setup/subjects — Create Subject
  if (req.method === 'POST' && pathname === '/api/setup/subjects') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const body = await readJsonBody(req);
    const name = sanitizeText(body.name, 60);
    const code = sanitizeText(body.code, 16).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const category = VALID_SUBJECT_CATEGORIES.includes(body.category) ? body.category : 'Core';
    const description = sanitizeText(body.description || '', 160);

    if (!name || !code) {
      return sendJson(res, 400, { error: 'Subject name and code (e.g. MATH, SCI) are required.' });
    }

    try {
      const subjectId = runInTransaction(db, () => {
        const dup = db.prepare('SELECT id, name, code FROM subjects WHERE school_id = ? AND (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?))').get(schoolId, name, code);
        if (dup) {
          throw Object.assign(new Error(`Subject "${dup.name}" (${dup.code}) already exists.`), { statusCode: 409 });
        }
        const sid = 'sub_' + generateRandomHex(6);
        db.prepare('INSERT INTO subjects (id, school_id, name, code, category, description) VALUES (?, ?, ?, ?, ?, ?)')
          .run(sid, schoolId, name, code, category, description);
        recordAuditLog(db, req, session.user, 'SUBJECT_CREATED', `${name} (${code})`, `Category: ${category}`, schoolId);
        return sid;
      }, { immediate: true });
      return sendJson(res, 201, { id: subjectId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to create subject.' });
    }
  }

  // PUT /api/setup/subjects/:id — Edit Subject
  const subMatch = pathname.match(/^\/api\/setup\/subjects\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'PUT' && subMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const subId = subMatch[1];
    const body = await readJsonBody(req);

    try {
      runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM subjects WHERE id = ? AND school_id = ?').get(subId, schoolId);
        if (!existing) throw Object.assign(new Error('Subject not found.'), { statusCode: 404 });

        const name = body.name !== undefined ? sanitizeText(body.name, 60) : existing.name;
        const code = body.code !== undefined ? sanitizeText(body.code, 16).toUpperCase().replace(/[^A-Z0-9_-]/g, '') : existing.code;
        const category = body.category !== undefined && VALID_SUBJECT_CATEGORIES.includes(body.category)
          ? body.category
          : (existing.category || 'Core');
        const description = body.description !== undefined ? sanitizeText(body.description, 160) : (existing.description || '');

        if (!name || !code) {
          throw Object.assign(new Error('Subject name and code are required.'), { statusCode: 400 });
        }

        const dup = db.prepare('SELECT id, name, code FROM subjects WHERE school_id = ? AND id != ? AND (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?))').get(schoolId, subId, name, code);
        if (dup) {
          throw Object.assign(new Error(`Another subject "${dup.name}" (${dup.code}) already exists.`), { statusCode: 409 });
        }

        db.prepare('UPDATE subjects SET name = ?, code = ?, category = ?, description = ? WHERE id = ? AND school_id = ?')
          .run(name, code, category, description, subId, schoolId);
        recordAuditLog(db, req, session.user, 'SUBJECT_UPDATED', `${name} (${code})`, `Category: ${category}`, schoolId);
      }, { immediate: true });
      return sendJson(res, 200, { updated: true, id: subId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to update subject.' });
    }
  }

  // DELETE /api/setup/subjects/:id
  if (req.method === 'DELETE' && subMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const subId = subMatch[1];

    try {
      runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM subjects WHERE id = ? AND school_id = ?').get(subId, schoolId);
        if (!existing) throw Object.assign(new Error('Subject not found.'), { statusCode: 404 });

        const allocCnt = db.prepare('SELECT COUNT(*) AS cnt FROM session_allocations WHERE school_id = ? AND subject_id = ?').get(schoolId, subId).cnt;
        const marksCnt = db.prepare('SELECT COUNT(*) AS cnt FROM exam_marks WHERE school_id = ? AND subject_id = ?').get(schoolId, subId).cnt;
        const hwCnt = db.prepare('SELECT COUNT(*) AS cnt FROM homework_items WHERE school_id = ? AND subject_id = ?').get(schoolId, subId).cnt;
        if (allocCnt > 0 || marksCnt > 0 || hwCnt > 0) {
          throw Object.assign(
            new Error(`Cannot delete ${existing.name}: referenced by ${allocCnt} timetable slot(s), ${marksCnt} marks record(s), and ${hwCnt} homework item(s).`),
            { statusCode: 409 }
          );
        }

        db.prepare('DELETE FROM subjects WHERE id = ? AND school_id = ?').run(subId, schoolId);
        recordAuditLog(db, req, session.user, 'SUBJECT_DELETED', `${existing.name} (${existing.code})`, `Removed subject`, schoolId);
      }, { immediate: true });
      return sendJson(res, 200, { deleted: true, id: subId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to delete subject.' });
    }
  }

  // PUT /api/setup/subjects/:id/classes — Assign which classes take this subject
  const subClsMatch = pathname.match(/^\/api\/setup\/subjects\/([a-zA-Z0-9_-]+)\/classes$/);
  if (req.method === 'PUT' && subClsMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const subId = subClsMatch[1];
    const body = await readJsonBody(req);
    const items = Array.isArray(body.classes) ? body.classes : [];

    try {
      const savedCount = runInTransaction(db, () => {
        const sub = db.prepare('SELECT * FROM subjects WHERE id = ? AND school_id = ?').get(subId, schoolId);
        if (!sub) throw Object.assign(new Error('Subject not found.'), { statusCode: 404 });

        const checkCls = db.prepare('SELECT id FROM classes WHERE school_id = ? AND id = ?');
        const existingRows = db.prepare('SELECT class_id, periods_per_week, is_mandatory, default_teacher_emp_id FROM class_subjects WHERE school_id = ? AND subject_id = ?').all(schoolId, subId);
        const existingMap = new Map(existingRows.map((r) => [r.class_id, r]));
        const nowIso = new Date().toISOString();

        db.prepare('DELETE FROM class_subjects WHERE school_id = ? AND subject_id = ?').run(schoolId, subId);
        const ins = db.prepare(`
          INSERT INTO class_subjects (school_id, class_id, subject_id, periods_per_week, is_mandatory, default_teacher_emp_id, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);

        const seen = new Set();
        for (const item of items) {
          const classId = sanitizeText(typeof item === 'string' ? item : item.classId, 40);
          if (!classId || seen.has(classId) || !checkCls.get(schoolId, classId)) continue;
          const prev = existingMap.get(classId);
          const rawPeriods = typeof item === 'object' && item.periodsPerWeek !== undefined
            ? Number(item.periodsPerWeek)
            : (prev ? prev.periods_per_week : 5);
          const periodsPerWeek = Number.isInteger(rawPeriods) ? Math.max(0, Math.min(48, rawPeriods)) : 5;
          const isMandatory = typeof item === 'object' && item.isMandatory !== undefined
            ? (item.isMandatory ? 1 : 0)
            : (prev ? prev.is_mandatory : 1);
          const defaultTeacherEmpId = prev?.default_teacher_emp_id || '';
          ins.run(schoolId, classId, subId, periodsPerWeek, isMandatory, defaultTeacherEmpId, nowIso);
          seen.add(classId);
        }

        recordAuditLog(db, req, session.user, 'SUBJECT_CLASSES_MAPPED', `${sub.name} (${sub.code})`, `Assigned to ${seen.size} class(es)`, schoolId);
        return seen.size;
      }, { immediate: true });

      return sendJson(res, 200, { saved: true, subjectId: subId, classCount: savedCount });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to map subject to classes.' });
    }
  }

  // POST /api/setup/rooms — Create Room (+ optional class assignment)
  if (req.method === 'POST' && pathname === '/api/setup/rooms') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const body = await readJsonBody(req);
    const roomNumber = sanitizeText(body.roomNumber, 24);
    const name = sanitizeText(body.name || '', 60);
    const building = sanitizeText(body.building || '', 60);
    const floor = sanitizeText(body.floor || '', 30);
    const capacity = body.capacity !== undefined && body.capacity !== '' ? Number(body.capacity) : 40;
    const roomType = VALID_ROOM_TYPES.includes(body.roomType) ? body.roomType : 'Classroom';
    const status = VALID_ROOM_STATUSES.includes(body.status) ? body.status : 'Active';
    const notes = sanitizeText(body.notes || '', 160);
    const assignClassId = sanitizeText(body.assignClassId || '', 40);
    const replaceExisting = Boolean(body.replaceExisting);

    if (!roomNumber) {
      return sendJson(res, 400, { error: 'Room number is required (e.g. 7, 101, LAB-1).' });
    }
    if (!Number.isInteger(capacity) || capacity < 0 || capacity > 2000) {
      return sendJson(res, 400, { error: 'Room capacity must be an integer between 0 and 2000.' });
    }

    try {
      const roomId = runInTransaction(db, () => {
        const dup = db.prepare('SELECT id, room_number FROM rooms WHERE school_id = ? AND LOWER(room_number) = LOWER(?)').get(schoolId, roomNumber);
        if (dup) {
          throw Object.assign(new Error(`Room "${dup.room_number}" already exists.`), { statusCode: 409 });
        }

        const rid = 'rm_' + generateRandomHex(8);
        const nowIso = new Date().toISOString();
        db.prepare(`
          INSERT INTO rooms (id, school_id, room_number, name, building, floor, capacity, room_type, status, notes, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(rid, schoolId, roomNumber, name, building, floor, capacity, roomType, status, notes, nowIso, nowIso);

        if (assignClassId) {
          assignRoomToClassTx(db, schoolId, assignClassId, rid, replaceExisting);
        }

        recordAuditLog(db, req, session.user, 'ROOM_CREATED', `Room ${roomNumber}`, `Type: ${roomType}, Cap: ${capacity}${assignClassId ? `, Class: ${assignClassId}` : ''}`, schoolId);
        return rid;
      }, { immediate: true });
      return sendJson(res, 201, { id: roomId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, {
        error: err.message || 'Failed to create room.',
        ...(err.conflictType ? { conflictType: err.conflictType, occupiedBy: err.occupiedBy } : {})
      });
    }
  }

  // PUT /api/setup/rooms/:id — Edit Room (+ optional class assignment/clear)
  const roomMatch = pathname.match(/^\/api\/setup\/rooms\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'PUT' && roomMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const roomId = roomMatch[1];
    const body = await readJsonBody(req);

    try {
      runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM rooms WHERE id = ? AND school_id = ?').get(roomId, schoolId);
        if (!existing) throw Object.assign(new Error('Room not found.'), { statusCode: 404 });

        const roomNumber = body.roomNumber !== undefined ? sanitizeText(body.roomNumber, 24) : existing.room_number;
        const name = body.name !== undefined ? sanitizeText(body.name, 60) : existing.name;
        const building = body.building !== undefined ? sanitizeText(body.building, 60) : existing.building;
        const floor = body.floor !== undefined ? sanitizeText(body.floor, 30) : existing.floor;
        const capacity = body.capacity !== undefined && body.capacity !== '' ? Number(body.capacity) : existing.capacity;
        const roomType = body.roomType !== undefined && VALID_ROOM_TYPES.includes(body.roomType) ? body.roomType : existing.room_type;
        const status = body.status !== undefined && VALID_ROOM_STATUSES.includes(body.status) ? body.status : existing.status;
        const notes = body.notes !== undefined ? sanitizeText(body.notes, 160) : existing.notes;

        if (!roomNumber) throw Object.assign(new Error('Room number is required.'), { statusCode: 400 });
        if (!Number.isInteger(capacity) || capacity < 0 || capacity > 2000) {
          throw Object.assign(new Error('Room capacity must be an integer between 0 and 2000.'), { statusCode: 400 });
        }

        const dup = db.prepare('SELECT id, room_number FROM rooms WHERE school_id = ? AND id != ? AND LOWER(room_number) = LOWER(?)').get(schoolId, roomId, roomNumber);
        if (dup) throw Object.assign(new Error(`Another room "${dup.room_number}" already exists.`), { statusCode: 409 });

        const nowIso = new Date().toISOString();
        db.prepare(`
          UPDATE rooms SET room_number = ?, name = ?, building = ?, floor = ?, capacity = ?, room_type = ?, status = ?, notes = ?, updated_at = ?
          WHERE id = ? AND school_id = ?
        `).run(roomNumber, name, building, floor, capacity, roomType, status, notes, nowIso, roomId, schoolId);

        const updatedRoom = { id: roomId, room_number: roomNumber, name, building };

        if (body.assignClassId !== undefined) {
          const targetClassId = sanitizeText(body.assignClassId || '', 40);
          // Unassign any class previously holding this room if changing/clearing
          const prevClasses = db.prepare('SELECT id FROM classes WHERE school_id = ? AND room_id = ?').all(schoolId, roomId);
          for (const pc of prevClasses) {
            if (pc.id !== targetClassId) {
              db.prepare("UPDATE classes SET room_id = '', room = '' WHERE id = ? AND school_id = ?").run(pc.id, schoolId);
            }
          }
          if (targetClassId) {
            const targetCls = db.prepare('SELECT id, display_name, room_id FROM classes WHERE id = ? AND school_id = ?').get(targetClassId, schoolId);
            if (!targetCls) throw Object.assign(new Error('Target class not found.'), { statusCode: 404 });
            if (targetCls.room_id && targetCls.room_id !== roomId && !body.replaceExisting) {
              const otherRoom = db.prepare('SELECT room_number FROM rooms WHERE id = ? AND school_id = ?').get(targetCls.room_id, schoolId);
              throw Object.assign(
                new Error(`${targetCls.display_name} is already assigned to Room ${otherRoom?.room_number || 'another room'}. Enable replace to move it to Room ${roomNumber}.`),
                { statusCode: 409, conflictType: 'CLASS_HAS_ROOM', occupiedBy: otherRoom?.room_number || '' }
              );
            }
            db.prepare('UPDATE classes SET room_id = ?, room = ? WHERE id = ? AND school_id = ?')
              .run(roomId, formatRoomLabel(updatedRoom), targetClassId, schoolId);
          }
        } else {
          syncRoomLabelToClasses(db, schoolId, updatedRoom);
        }

        recordAuditLog(db, req, session.user, 'ROOM_UPDATED', `Room ${roomNumber}`, `Type: ${roomType}, Status: ${status}, Cap: ${capacity}`, schoolId);
      }, { immediate: true });
      return sendJson(res, 200, { updated: true, id: roomId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, {
        error: err.message || 'Failed to update room.',
        ...(err.conflictType ? { conflictType: err.conflictType, occupiedBy: err.occupiedBy } : {})
      });
    }
  }

  // DELETE /api/setup/rooms/:id
  if (req.method === 'DELETE' && roomMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const roomId = roomMatch[1];
    const urlObj = new URL(req.url, 'http://localhost');
    const forceUnassign = urlObj.searchParams.get('unassign') === '1' || urlObj.searchParams.get('unassign') === 'true';

    try {
      runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM rooms WHERE id = ? AND school_id = ?').get(roomId, schoolId);
        if (!existing) throw Object.assign(new Error('Room not found.'), { statusCode: 404 });

        const assigned = db.prepare('SELECT id, display_name FROM classes WHERE school_id = ? AND room_id = ?').all(schoolId, roomId);
        if (assigned.length > 0 && !forceUnassign) {
          throw Object.assign(
            new Error(`Room ${existing.room_number} is currently assigned to ${assigned.map((a) => a.display_name).join(', ')}. Unassign it first or confirm unassign & delete.`),
            { statusCode: 409, conflictType: 'ROOM_OCCUPIED' }
          );
        }
        if (assigned.length > 0 && forceUnassign) {
          db.prepare("UPDATE classes SET room_id = '', room = '' WHERE school_id = ? AND room_id = ?").run(schoolId, roomId);
        }

        db.prepare('DELETE FROM rooms WHERE id = ? AND school_id = ?').run(roomId, schoolId);
        recordAuditLog(db, req, session.user, 'ROOM_DELETED', `Room ${existing.room_number}`, `Removed room${assigned.length ? ` (cleared ${assigned.map((a) => a.display_name).join(', ')})` : ''}`, schoolId);
      }, { immediate: true });
      return sendJson(res, 200, { deleted: true, id: roomId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to delete room.' });
    }
  }

  // GET /api/setup/sessions
  if (req.method === 'GET' && pathname === '/api/setup/sessions') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'view')) return true;
    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const config = getSessionConfig(db, schoolId);
    const maxAllocatedSession = db.prepare('SELECT COALESCE(MAX(session_number), 0) AS max_s FROM session_allocations WHERE school_id = ? AND academic_year = ?').get(schoolId, ay).max_s;
    return sendJson(res, 200, {
      ...config,
      maxTeachingSessions: MAX_TEACHING_SESSIONS,
      maxAllocatedSession
    });
  }

  // POST /api/setup/sessions/auto-generate — Generate preview (and optionally save)
  if (req.method === 'POST' && pathname === '/api/setup/sessions/auto-generate') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const body = await readJsonBody(req);
    try {
      const slots = generateAutoSchedule({
        startTime: body.startTime,
        periodMinutes: body.periodMinutes,
        periodCount: body.periodCount,
        breaks: body.breaks
      });
      return sendJson(res, 200, { slots });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { error: err.message || 'Could not generate schedule.' });
    }
  }

  // PUT /api/setup/sessions — Save complete ordered session + break schedule
  if (req.method === 'PUT' && pathname === '/api/setup/sessions') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const body = await readJsonBody(req);
    const rawSlots = Array.isArray(body.slots) ? body.slots : [];

    if (rawSlots.length === 0) {
      return sendJson(res, 400, { error: 'At least one teaching session is required.' });
    }
    if (rawSlots.length > 20) {
      return sendJson(res, 400, { error: 'Too many schedule slots (maximum 20 total including breaks).' });
    }

    const normalized = [];
    let teachingCount = 0;
    let prevEndMin = -1;

    for (let i = 0; i < rawSlots.length; i++) {
      const r = rawSlots[i] || {};
      const slotType = r.slotType === 'break' ? 'break' : 'teaching';
      if (slotType === 'teaching') teachingCount += 1;

      const startMin = parseHHMM(r.startTime);
      if (startMin === null) {
        return sendJson(res, 400, { error: `Slot ${i + 1}: Invalid start time (use HH:MM, e.g. 09:00).` });
      }
      let durationMinutes = Number(r.durationMinutes);
      let endMin = r.endTime ? parseHHMM(r.endTime) : null;

      if (Number.isInteger(durationMinutes) && durationMinutes >= 5 && durationMinutes <= 240) {
        endMin = startMin + durationMinutes;
      } else if (endMin !== null && endMin > startMin) {
        durationMinutes = endMin - startMin;
      } else {
        return sendJson(res, 400, { error: `Slot ${i + 1}: Duration must be between 5 and 240 minutes.` });
      }

      if (durationMinutes < 5 || durationMinutes > 240) {
        return sendJson(res, 400, { error: `Slot ${i + 1}: Duration must be between 5 and 240 minutes.` });
      }
      if (endMin > 1440) {
        return sendJson(res, 400, { error: `Slot ${i + 1}: End time cannot pass midnight.` });
      }
      if (prevEndMin !== -1 && startMin < prevEndMin) {
        return sendJson(res, 400, { error: `Slot ${i + 1} overlaps the previous slot (starts before ${minutesToHHMM(prevEndMin)}).` });
      }
      prevEndMin = endMin;

      const defaultLabel = slotType === 'teaching' ? `Session ${teachingCount}` : 'Break';
      const label = sanitizeText(r.label || defaultLabel, 40) || defaultLabel;

      normalized.push({
        slotOrder: i + 1,
        slotType,
        sessionNumber: slotType === 'teaching' ? teachingCount : null,
        label,
        startTime: minutesToHHMM(startMin),
        endTime: minutesToHHMM(endMin),
        durationMinutes
      });
    }

    if (teachingCount === 0) {
      return sendJson(res, 400, { error: 'Schedule must contain at least 1 teaching session.' });
    }
    if (teachingCount > MAX_TEACHING_SESSIONS) {
      return sendJson(res, 400, { error: `Maximum ${MAX_TEACHING_SESSIONS} teaching sessions are supported.` });
    }

    const maxAllocRow = db.prepare(`
      SELECT COALESCE(MAX(session_number), 0) AS max_s FROM session_allocations WHERE school_id = ? AND academic_year = ?
    `).get(schoolId, ay);
    if (teachingCount < maxAllocRow.max_s) {
      return sendJson(res, 409, {
        error: `Cannot reduce teaching sessions to ${teachingCount} because timetable allocations exist in Session ${maxAllocRow.max_s}. Clear allocations in Session ${teachingCount + 1}–${maxAllocRow.max_s} first.`
      });
    }

    try {
      runInTransaction(db, () => {
        db.prepare('DELETE FROM school_sessions WHERE school_id = ?').run(schoolId);
        const ins = db.prepare(`
          INSERT INTO school_sessions (
            id, school_id, slot_order, slot_type, session_number, label, start_time, end_time, duration_minutes, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const nowIso = new Date().toISOString();
        for (const s of normalized) {
          ins.run(
            'ses_' + generateRandomHex(8),
            schoolId,
            s.slotOrder,
            s.slotType,
            s.sessionNumber,
            s.label,
            s.startTime,
            s.endTime,
            s.durationMinutes,
            nowIso
          );
        }
        recordAuditLog(
          db,
          req,
          session.user,
          'SESSIONS_SCHEDULE_UPDATED',
          `${teachingCount} Teaching Sessions`,
          `${normalized[0].startTime} – ${normalized[normalized.length - 1].endTime} (${normalized.length} slots incl. breaks)`,
          schoolId
        );
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to save session timings.' });
    }

    return sendJson(res, 200, getSessionConfig(db, schoolId));
  }

  // Ensure subject_templates table exists before handling template endpoints
  if (pathname.startsWith('/api/setup/subject-templates') || pathname.endsWith('/apply-template')) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS subject_templates (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        subject_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
  }

  // GET /api/setup/subject-templates
  if (req.method === 'GET' && pathname === '/api/setup/subject-templates') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'view')) return true;
    const schoolId = session.schoolId;
    const rows = db.prepare('SELECT id, name, description, subject_ids_json, updated_at FROM subject_templates WHERE school_id = ? ORDER BY name ASC').all(schoolId);
    const allSubs = db.prepare('SELECT id, name, code FROM subjects WHERE school_id = ?').all(schoolId);
    const subMap = new Map(allSubs.map((s) => [s.id, s]));
    const templates = rows.map((t) => {
      const ids = safeJsonParse(t.subject_ids_json, []).filter((id) => subMap.has(id));
      return {
        id: t.id,
        name: t.name,
        description: t.description || '',
        subjectIds: ids,
        subjects: ids.map((id) => subMap.get(id)),
        updatedAt: t.updated_at
      };
    });
    return sendJson(res, 200, { templates });
  }

  // POST /api/setup/subject-templates
  if (req.method === 'POST' && pathname === '/api/setup/subject-templates') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;
    const schoolId = session.schoolId;
    const body = await readJsonBody(req);
    const name = sanitizeText(body.name, 80);
    const description = sanitizeText(body.description || '', 160);
    const validSubIds = new Set(db.prepare('SELECT id FROM subjects WHERE school_id = ?').all(schoolId).map((s) => s.id));
    const subjectIds = Array.isArray(body.subjectIds)
      ? [...new Set(body.subjectIds.map((id) => sanitizeText(id, 40)).filter((id) => validSubIds.has(id)))]
      : [];
    if (!name) return sendJson(res, 400, { error: 'Template name is required (e.g. Class 1 to 5).' });
    if (subjectIds.length === 0) return sendJson(res, 400, { error: 'Select at least 1 subject for the template.' });

    const id = 'tpl_' + generateRandomHex(6);
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO subject_templates (id, school_id, name, description, subject_ids_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, schoolId, name, description, JSON.stringify(subjectIds), nowIso, nowIso);
    recordAuditLog(db, req, session.user, 'SUBJECT_TEMPLATE_CREATED', name, `${subjectIds.length} subjects`, schoolId);
    return sendJson(res, 201, { id, name, subjectCount: subjectIds.length });
  }

  // PUT /api/setup/subject-templates/:id
  const tplMatch = pathname.match(/^\/api\/setup\/subject-templates\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'PUT' && tplMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;
    const schoolId = session.schoolId;
    const existing = db.prepare('SELECT id FROM subject_templates WHERE id = ? AND school_id = ?').get(tplMatch[1], schoolId);
    if (!existing) return sendJson(res, 404, { error: 'Template not found.' });
    const body = await readJsonBody(req);
    const name = sanitizeText(body.name, 80);
    const description = sanitizeText(body.description || '', 160);
    const validSubIds = new Set(db.prepare('SELECT id FROM subjects WHERE school_id = ?').all(schoolId).map((s) => s.id));
    const subjectIds = Array.isArray(body.subjectIds)
      ? [...new Set(body.subjectIds.map((id) => sanitizeText(id, 40)).filter((id) => validSubIds.has(id)))]
      : [];
    if (!name) return sendJson(res, 400, { error: 'Template name is required.' });
    if (subjectIds.length === 0) return sendJson(res, 400, { error: 'Select at least 1 subject.' });
    db.prepare('UPDATE subject_templates SET name = ?, description = ?, subject_ids_json = ?, updated_at = ? WHERE id = ? AND school_id = ?')
      .run(name, description, JSON.stringify(subjectIds), new Date().toISOString(), tplMatch[1], schoolId);
    return sendJson(res, 200, { id: tplMatch[1], name, subjectCount: subjectIds.length });
  }

  // DELETE /api/setup/subject-templates/:id
  if (req.method === 'DELETE' && tplMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;
    const schoolId = session.schoolId;
    db.prepare('DELETE FROM subject_templates WHERE id = ? AND school_id = ?').run(tplMatch[1], schoolId);
    return sendJson(res, 200, { deleted: true, id: tplMatch[1] });
  }

  // POST /api/setup/classes/:id/apply-template — 1-click apply template subjects to a class
  const applyTplMatch = pathname.match(/^\/api\/setup\/classes\/([a-zA-Z0-9_-]+)\/apply-template$/);
  if (req.method === 'POST' && applyTplMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;
    const schoolId = session.schoolId;
    const classId = applyTplMatch[1];
    const body = await readJsonBody(req);
    const templateId = sanitizeText(body.templateId, 40);
    const replaceExisting = body.replaceExisting !== false;

    const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
    if (!cls) return sendJson(res, 404, { error: 'Class not found.' });
    const tpl = db.prepare('SELECT * FROM subject_templates WHERE id = ? AND school_id = ?').get(templateId, schoolId);
    if (!tpl) return sendJson(res, 404, { error: 'Subject template not found.' });

    const validSubIds = new Set(db.prepare('SELECT id FROM subjects WHERE school_id = ?').all(schoolId).map((s) => s.id));
    const subjectIds = safeJsonParse(tpl.subject_ids_json, []).filter((id) => validSubIds.has(id));
    if (subjectIds.length === 0) return sendJson(res, 400, { error: 'Template has no valid subjects.' });

    runInTransaction(db, () => {
      if (replaceExisting) {
        db.prepare('DELETE FROM class_subjects WHERE school_id = ? AND class_id = ?').run(schoolId, classId);
      }
      const ins = db.prepare(`
        INSERT OR IGNORE INTO class_subjects (school_id, class_id, subject_id, periods_per_week, is_mandatory, default_teacher_emp_id, updated_at)
        VALUES (?, ?, ?, 5, 1, '', ?)
      `);
      const nowIso = new Date().toISOString();
      for (const sid of subjectIds) {
        ins.run(schoolId, classId, sid, nowIso);
      }
      recordAuditLog(db, req, session.user, 'TEMPLATE_APPLIED', cls.display_name, `Applied template "${tpl.name}" (${subjectIds.length} subjects)`, schoolId);
    }, { immediate: true });

    return sendJson(res, 200, { applied: true, classId, templateName: tpl.name, subjectCount: subjectIds.length });
  }

  // =========================================================================
  // FEE HEADS, CLASS FEE STRUCTURES & FEE TEMPLATES
  // =========================================================================
  if (
    pathname.startsWith('/api/setup/fee-heads') ||
    pathname.startsWith('/api/setup/fee-templates') ||
    pathname.endsWith('/fees') ||
    pathname.endsWith('/sync-fees-to-students') ||
    pathname.endsWith('/apply-fee-template')
  ) {
    ensureFeeTables(db, session?.schoolId);
  }

  function syncClassFeesToStudentsTx(schoolId, classId, ay) {
    const classFees = db.prepare(`
      SELECT cf.amount, cf.frequency, cf.admission_only, cf.due_date,
             fh.name AS fee_name, fh.due_day AS default_due_day
      FROM class_fees cf
      JOIN fee_heads fh ON fh.id = cf.fee_head_id AND fh.school_id = cf.school_id
      WHERE cf.school_id = ? AND cf.class_id = ?
      ORDER BY fh.sort_order ASC, fh.name ASC
    `).all(schoolId, classId);

    const students = db.prepare(`
      SELECT id, admission_type FROM students
      WHERE school_id = ? AND class_id = ? AND academic_year = ? AND status = 'Active'
    `).all(schoolId, classId, ay);

    let added = 0;
    let updated = 0;
    const findItem = db.prepare(`
      SELECT id, amount, paid_amount, status FROM fee_items
      WHERE school_id = ? AND student_id = ? AND academic_year = ? AND LOWER(fee_head) = LOWER(?)
      LIMIT 1
    `);
    const insItem = db.prepare(`
      INSERT INTO fee_items (id, school_id, student_id, academic_year, fee_head, due_date, amount, paid_amount, status, receipt_no)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'Pending', '')
    `);
    const updItem = db.prepare(`
      UPDATE fee_items SET amount = ?, due_date = ?
      WHERE id = ? AND school_id = ? AND paid_amount = 0 AND status = 'Pending'
    `);

    for (const stu of students) {
      const isNew = stu.admission_type === 'New Admission';
      for (const cf of classFees) {
        if (cf.admission_only && !isNew) continue;
        const amt = Math.max(0, Math.round(Number(cf.amount) || 0));
        const dueDate = computeDueDateForFee(cf.due_date || cf.default_due_day || '10', ay);
        const existing = findItem.get(schoolId, stu.id, ay, cf.fee_name);
        if (!existing) {
          insItem.run('fee_' + generateRandomHex(8), schoolId, stu.id, ay, cf.fee_name, dueDate, amt);
          added += 1;
        } else if (existing.paid_amount === 0 && existing.status === 'Pending' && Number(existing.amount) !== amt) {
          updItem.run(amt, dueDate, existing.id, schoolId);
          updated += 1;
        }
      }
    }
    return { studentCount: students.length, added, updated };
  }

  // POST /api/setup/fee-heads — Create Fee Head
  if (req.method === 'POST' && pathname === '/api/setup/fee-heads') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const body = await readJsonBody(req);
    const name = sanitizeText(body.name, 60);
    const code = sanitizeText(body.code || '', 14).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const frequency = VALID_FEE_FREQUENCIES.includes(body.frequency) ? body.frequency : 'Monthly';
    const defaultAmount = Math.max(0, Math.round(Number(body.defaultAmount) || 0));
    const admissionOnly = body.admissionOnly ? 1 : 0;
    const dueDay = sanitizeText(body.dueDay || '10', 20) || '10';
    const description = sanitizeText(body.description || '', 160);

    if (!name || !code) {
      return sendJson(res, 400, { error: 'Fee name and code (e.g. MONTHLY, TRN) are required.' });
    }

    try {
      const feeHeadId = runInTransaction(db, () => {
        const dup = db.prepare('SELECT id, name, code FROM fee_heads WHERE school_id = ? AND (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?))').get(schoolId, name, code);
        if (dup) {
          throw Object.assign(new Error(`Fee head "${dup.name}" (${dup.code}) already exists.`), { statusCode: 409 });
        }
        const nextSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS ns FROM fee_heads WHERE school_id = ?').get(schoolId).ns;
        const fid = 'fhd_' + generateRandomHex(6);
        const nowIso = new Date().toISOString();
        db.prepare(`
          INSERT INTO fee_heads (id, school_id, name, code, frequency, default_amount, admission_only, due_day, description, sort_order, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(fid, schoolId, name, code, frequency, defaultAmount, admissionOnly, dueDay, description, nextSort, nowIso, nowIso);
        recordAuditLog(db, req, session.user, 'FEE_HEAD_CREATED', `${name} (${code})`, `${frequency} · ₹${defaultAmount}`, schoolId);
        return fid;
      }, { immediate: true });
      return sendJson(res, 201, { id: feeHeadId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to create fee head.' });
    }
  }

  // PUT /api/setup/fee-heads/:id — Edit Fee Head
  const feeHeadMatch = pathname.match(/^\/api\/setup\/fee-heads\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'PUT' && feeHeadMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const feeHeadId = feeHeadMatch[1];
    const body = await readJsonBody(req);

    try {
      runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM fee_heads WHERE id = ? AND school_id = ?').get(feeHeadId, schoolId);
        if (!existing) throw Object.assign(new Error('Fee head not found.'), { statusCode: 404 });

        const name = body.name !== undefined ? sanitizeText(body.name, 60) : existing.name;
        const code = body.code !== undefined ? sanitizeText(body.code, 14).toUpperCase().replace(/[^A-Z0-9_-]/g, '') : existing.code;
        const frequency = body.frequency !== undefined && VALID_FEE_FREQUENCIES.includes(body.frequency) ? body.frequency : existing.frequency;
        const defaultAmount = body.defaultAmount !== undefined ? Math.max(0, Math.round(Number(body.defaultAmount) || 0)) : existing.default_amount;
        const admissionOnly = body.admissionOnly !== undefined ? (body.admissionOnly ? 1 : 0) : existing.admission_only;
        const dueDay = body.dueDay !== undefined ? (sanitizeText(body.dueDay, 20) || '10') : existing.due_day;
        const description = body.description !== undefined ? sanitizeText(body.description, 160) : existing.description;

        if (!name || !code) throw Object.assign(new Error('Fee name and code are required.'), { statusCode: 400 });

        const dup = db.prepare('SELECT id, name, code FROM fee_heads WHERE school_id = ? AND id != ? AND (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?))').get(schoolId, feeHeadId, name, code);
        if (dup) throw Object.assign(new Error(`Another fee head "${dup.name}" (${dup.code}) already exists.`), { statusCode: 409 });

        db.prepare(`
          UPDATE fee_heads
          SET name = ?, code = ?, frequency = ?, default_amount = ?, admission_only = ?, due_day = ?, description = ?, updated_at = ?
          WHERE id = ? AND school_id = ?
        `).run(name, code, frequency, defaultAmount, admissionOnly, dueDay, description, new Date().toISOString(), feeHeadId, schoolId);

        recordAuditLog(db, req, session.user, 'FEE_HEAD_UPDATED', `${name} (${code})`, `${frequency} · ₹${defaultAmount}`, schoolId);
      }, { immediate: true });
      return sendJson(res, 200, { updated: true, id: feeHeadId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to update fee head.' });
    }
  }

  // DELETE /api/setup/fee-heads/:id — Delete Fee Head
  if (req.method === 'DELETE' && feeHeadMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const feeHeadId = feeHeadMatch[1];

    try {
      runInTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM fee_heads WHERE id = ? AND school_id = ?').get(feeHeadId, schoolId);
        if (!existing) throw Object.assign(new Error('Fee head not found.'), { statusCode: 404 });
        db.prepare('DELETE FROM class_fees WHERE school_id = ? AND fee_head_id = ?').run(schoolId, feeHeadId);
        db.prepare('DELETE FROM fee_heads WHERE id = ? AND school_id = ?').run(feeHeadId, schoolId);
        recordAuditLog(db, req, session.user, 'FEE_HEAD_DELETED', `${existing.name} (${existing.code})`, 'Removed fee head', schoolId);
      }, { immediate: true });
      return sendJson(res, 200, { deleted: true, id: feeHeadId });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to delete fee head.' });
    }
  }

  // PUT /api/setup/fee-heads/:id/classes — Map a fee head across multiple classes
  const fhClsMatch = pathname.match(/^\/api\/setup\/fee-heads\/([a-zA-Z0-9_-]+)\/classes$/);
  if (req.method === 'PUT' && fhClsMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const feeHeadId = fhClsMatch[1];
    const body = await readJsonBody(req);
    const items = Array.isArray(body.classes) ? body.classes : [];

    try {
      const count = runInTransaction(db, () => {
        const fh = db.prepare('SELECT * FROM fee_heads WHERE id = ? AND school_id = ?').get(feeHeadId, schoolId);
        if (!fh) throw Object.assign(new Error('Fee head not found.'), { statusCode: 404 });

        const checkCls = db.prepare('SELECT id FROM classes WHERE school_id = ? AND id = ?');
        const prevRows = db.prepare('SELECT * FROM class_fees WHERE school_id = ? AND fee_head_id = ?').all(schoolId, feeHeadId);
        const prevMap = new Map(prevRows.map((r) => [r.class_id, r]));
        const nowIso = new Date().toISOString();

        db.prepare('DELETE FROM class_fees WHERE school_id = ? AND fee_head_id = ?').run(schoolId, feeHeadId);
        const ins = db.prepare(`
          INSERT INTO class_fees (school_id, class_id, fee_head_id, amount, frequency, admission_only, due_date, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const seen = new Set();
        for (const it of items) {
          const classId = sanitizeText(typeof it === 'string' ? it : it.classId, 40);
          if (!classId || seen.has(classId) || !checkCls.get(schoolId, classId)) continue;
          const prev = prevMap.get(classId);
          const amount = typeof it === 'object' && it.amount !== undefined
            ? Math.max(0, Math.round(Number(it.amount) || 0))
            : (prev ? prev.amount : fh.default_amount);
          const frequency = typeof it === 'object' && VALID_FEE_FREQUENCIES.includes(it.frequency)
            ? it.frequency
            : (prev ? prev.frequency : fh.frequency);
          const admissionOnly = typeof it === 'object' && it.admissionOnly !== undefined
            ? (it.admissionOnly ? 1 : 0)
            : (prev ? prev.admission_only : fh.admission_only);
          const dueDate = typeof it === 'object' && it.dueDate !== undefined
            ? sanitizeText(it.dueDate, 20)
            : (prev ? prev.due_date : (fh.due_day || '10'));
          ins.run(schoolId, classId, feeHeadId, amount, frequency, admissionOnly, dueDate || '10', nowIso);
          seen.add(classId);
        }
        recordAuditLog(db, req, session.user, 'FEE_HEAD_CLASSES_MAPPED', `${fh.name} (${fh.code})`, `Mapped to ${seen.size} class(es)`, schoolId);
        return seen.size;
      }, { immediate: true });
      return sendJson(res, 200, { saved: true, feeHeadId, classCount: count });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to map fee head to classes.' });
    }
  }

  // PUT /api/setup/classes/:id/fees — Save class-wise fee structure (+ optional sync to students)
  const classFeesMatch = pathname.match(/^\/api\/setup\/classes\/([a-zA-Z0-9_-]+)\/fees$/);
  if (req.method === 'PUT' && classFeesMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const classId = classFeesMatch[1];
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const body = await readJsonBody(req);
    const items = Array.isArray(body.fees) ? body.fees : [];
    const syncStudents = Boolean(body.syncStudents);

    try {
      const result = runInTransaction(db, () => {
        const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        if (!cls) throw Object.assign(new Error('Class not found.'), { statusCode: 404 });

        const checkFh = db.prepare('SELECT id, frequency, default_amount, admission_only, due_day FROM fee_heads WHERE school_id = ? AND id = ?');
        const nowIso = new Date().toISOString();

        db.prepare('DELETE FROM class_fees WHERE school_id = ? AND class_id = ?').run(schoolId, classId);
        const ins = db.prepare(`
          INSERT INTO class_fees (school_id, class_id, fee_head_id, amount, frequency, admission_only, due_date, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const seen = new Set();
        for (const it of items) {
          const feeHeadId = sanitizeText(it.feeHeadId, 40);
          if (!feeHeadId || seen.has(feeHeadId)) continue;
          const fh = checkFh.get(schoolId, feeHeadId);
          if (!fh) continue;
          const amount = Math.max(0, Math.round(Number(it.amount) || 0));
          const frequency = VALID_FEE_FREQUENCIES.includes(it.frequency) ? it.frequency : fh.frequency;
          const admissionOnly = it.admissionOnly !== undefined ? (it.admissionOnly ? 1 : 0) : fh.admission_only;
          const dueDate = sanitizeText(it.dueDate || fh.due_day || '10', 20) || '10';
          ins.run(schoolId, classId, feeHeadId, amount, frequency, admissionOnly, dueDate, nowIso);
          seen.add(feeHeadId);
        }

        let syncStats = null;
        if (syncStudents) {
          syncStats = syncClassFeesToStudentsTx(schoolId, classId, ay);
        }
        recordAuditLog(db, req, session.user, 'CLASS_FEES_UPDATED', cls.display_name, `Saved ${seen.size} fee head(s)${syncStats ? ` · synced ${syncStats.added} added, ${syncStats.updated} updated` : ''}`, schoolId);
        return { feeCount: seen.size, syncStats };
      }, { immediate: true });
      return sendJson(res, 200, { saved: true, classId, ...result });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to save class fees.' });
    }
  }

  // POST /api/setup/classes/:id/sync-fees-to-students — Apply class fee structure to existing students
  const syncFeesMatch = pathname.match(/^\/api\/setup\/classes\/([a-zA-Z0-9_-]+)\/sync-fees-to-students$/);
  if (req.method === 'POST' && syncFeesMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const classId = syncFeesMatch[1];
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);

    try {
      const stats = runInTransaction(db, () => {
        const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
        if (!cls) throw Object.assign(new Error('Class not found.'), { statusCode: 404 });
        const cnt = db.prepare('SELECT COUNT(*) AS c FROM class_fees WHERE school_id = ? AND class_id = ?').get(schoolId, classId).c;
        if (cnt === 0) throw Object.assign(new Error(`Configure fees for ${cls.display_name} first.`), { statusCode: 400 });
        const s = syncClassFeesToStudentsTx(schoolId, classId, ay);
        recordAuditLog(db, req, session.user, 'CLASS_FEES_SYNCED', cls.display_name, `${s.studentCount} students (${s.added} added, ${s.updated} updated)`, schoolId);
        return s;
      }, { immediate: true });
      return sendJson(res, 200, { synced: true, classId, ...stats });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Failed to sync fees to students.' });
    }
  }

  // POST /api/setup/fee-templates — Create Fee Template
  if (req.method === 'POST' && pathname === '/api/setup/fee-templates') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const body = await readJsonBody(req);
    const name = sanitizeText(body.name, 80);
    const description = sanitizeText(body.description || '', 160);
    const validHeads = new Map(db.prepare('SELECT * FROM fee_heads WHERE school_id = ?').all(schoolId).map((h) => [h.id, h]));
    const seen = new Set();
    const items = [];
    for (const raw of (Array.isArray(body.items) ? body.items : [])) {
      const fid = sanitizeText(raw.feeHeadId, 40);
      if (!fid || seen.has(fid) || !validHeads.has(fid)) continue;
      const h = validHeads.get(fid);
      items.push({
        feeHeadId: fid,
        amount: Math.max(0, Math.round(Number(raw.amount) || 0)),
        frequency: VALID_FEE_FREQUENCIES.includes(raw.frequency) ? raw.frequency : h.frequency,
        admissionOnly: raw.admissionOnly !== undefined ? Boolean(raw.admissionOnly) : Boolean(h.admission_only),
        dueDate: sanitizeText(raw.dueDate || h.due_day || '10', 20) || '10'
      });
      seen.add(fid);
    }

    if (!name) return sendJson(res, 400, { error: 'Fee template name is required.' });
    if (items.length === 0) return sendJson(res, 400, { error: 'Select at least 1 fee head for the template.' });

    const id = 'ftpl_' + generateRandomHex(6);
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO fee_templates (id, school_id, name, description, items_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, schoolId, name, description, JSON.stringify(items), nowIso, nowIso);
    recordAuditLog(db, req, session.user, 'FEE_TEMPLATE_CREATED', name, `${items.length} fee head(s)`, schoolId);
    return sendJson(res, 201, { id, name, itemCount: items.length });
  }

  // PUT /api/setup/fee-templates/:id — Update Fee Template
  const feeTplMatch = pathname.match(/^\/api\/setup\/fee-templates\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'PUT' && feeTplMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const existing = db.prepare('SELECT id FROM fee_templates WHERE id = ? AND school_id = ?').get(feeTplMatch[1], schoolId);
    if (!existing) return sendJson(res, 404, { error: 'Fee template not found.' });

    const body = await readJsonBody(req);
    const name = sanitizeText(body.name, 80);
    const description = sanitizeText(body.description || '', 160);
    const validHeads = new Map(db.prepare('SELECT * FROM fee_heads WHERE school_id = ?').all(schoolId).map((h) => [h.id, h]));
    const seen = new Set();
    const items = [];
    for (const raw of (Array.isArray(body.items) ? body.items : [])) {
      const fid = sanitizeText(raw.feeHeadId, 40);
      if (!fid || seen.has(fid) || !validHeads.has(fid)) continue;
      const h = validHeads.get(fid);
      items.push({
        feeHeadId: fid,
        amount: Math.max(0, Math.round(Number(raw.amount) || 0)),
        frequency: VALID_FEE_FREQUENCIES.includes(raw.frequency) ? raw.frequency : h.frequency,
        admissionOnly: raw.admissionOnly !== undefined ? Boolean(raw.admissionOnly) : Boolean(h.admission_only),
        dueDate: sanitizeText(raw.dueDate || h.due_day || '10', 20) || '10'
      });
      seen.add(fid);
    }

    if (!name) return sendJson(res, 400, { error: 'Fee template name is required.' });
    if (items.length === 0) return sendJson(res, 400, { error: 'Select at least 1 fee head.' });

    db.prepare('UPDATE fee_templates SET name = ?, description = ?, items_json = ?, updated_at = ? WHERE id = ? AND school_id = ?')
      .run(name, description, JSON.stringify(items), new Date().toISOString(), feeTplMatch[1], schoolId);
    recordAuditLog(db, req, session.user, 'FEE_TEMPLATE_UPDATED', name, `${items.length} fee head(s)`, schoolId);
    return sendJson(res, 200, { id: feeTplMatch[1], name, itemCount: items.length });
  }

  // DELETE /api/setup/fee-templates/:id — Delete Fee Template
  if (req.method === 'DELETE' && feeTplMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;
    const schoolId = session.schoolId;
    db.prepare('DELETE FROM fee_templates WHERE id = ? AND school_id = ?').run(feeTplMatch[1], schoolId);
    return sendJson(res, 200, { deleted: true, id: feeTplMatch[1] });
  }

  // POST /api/setup/classes/:id/apply-fee-template — 1-click apply fee template to a class
  const applyFeeTplMatch = pathname.match(/^\/api\/setup\/classes\/([a-zA-Z0-9_-]+)\/apply-fee-template$/);
  if (req.method === 'POST' && applyFeeTplMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'academic', 'edit')) return true;

    const schoolId = session.schoolId;
    const classId = applyFeeTplMatch[1];
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const body = await readJsonBody(req);
    const templateId = sanitizeText(body.templateId, 40);
    const replaceExisting = body.replaceExisting !== false;
    const syncStudents = Boolean(body.syncStudents);

    const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
    if (!cls) return sendJson(res, 404, { error: 'Class not found.' });
    const tpl = db.prepare('SELECT * FROM fee_templates WHERE id = ? AND school_id = ?').get(templateId, schoolId);
    if (!tpl) return sendJson(res, 404, { error: 'Fee template not found.' });

    const validHeads = new Map(db.prepare('SELECT * FROM fee_heads WHERE school_id = ?').all(schoolId).map((h) => [h.id, h]));
    const items = safeJsonParse(tpl.items_json, []).filter((it) => it && validHeads.has(it.feeHeadId));
    if (items.length === 0) return sendJson(res, 400, { error: 'Template has no valid fee heads.' });

    let syncStats = null;
    runInTransaction(db, () => {
      if (replaceExisting) {
        db.prepare('DELETE FROM class_fees WHERE school_id = ? AND class_id = ?').run(schoolId, classId);
      }
      const ins = db.prepare(`
        INSERT OR REPLACE INTO class_fees (school_id, class_id, fee_head_id, amount, frequency, admission_only, due_date, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const nowIso = new Date().toISOString();
      for (const it of items) {
        const h = validHeads.get(it.feeHeadId);
        ins.run(
          schoolId,
          classId,
          it.feeHeadId,
          Math.max(0, Math.round(Number(it.amount) || 0)),
          VALID_FEE_FREQUENCIES.includes(it.frequency) ? it.frequency : h.frequency,
          it.admissionOnly ? 1 : 0,
          sanitizeText(it.dueDate || h.due_day || '10', 20) || '10',
          nowIso
        );
      }
      if (syncStudents) {
        syncStats = syncClassFeesToStudentsTx(schoolId, classId, ay);
      }
      recordAuditLog(db, req, session.user, 'FEE_TEMPLATE_APPLIED', cls.display_name, `Applied fee template "${tpl.name}" (${items.length} heads)`, schoolId);
    }, { immediate: true });

    return sendJson(res, 200, { applied: true, classId, templateName: tpl.name, feeCount: items.length, syncStats });
  }

  return false;
}

module.exports = { handleSetupRoutes };
