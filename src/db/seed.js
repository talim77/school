'use strict';

const { DEFAULT_SCHOOL_ID, DEFAULT_STAFF_PERMISSIONS } = require('./schema');
const { getStageFeeSchedule } = require('./feeSchedule');
const { formatTodayDDMMYYYY, runInTransaction } = require('../utils/schoolTime');

// 20 Classes from Nursery to Class 12 (Class 1 to Class 5 have double sections A & B)
const DEMO_CLASSES = [
  { id: 'cls_nur', name: 'Nursery', section: 'A', displayName: 'Nursery', room: 'Room 101 · Pre-Primary Wing', classTeacherEmpId: 'EMP-201', sortOrder: 1, studentCount: 22 },
  { id: 'cls_lkg', name: 'LKG', section: 'A', displayName: 'LKG', room: 'Room 102 · Pre-Primary Wing', classTeacherEmpId: 'EMP-202', sortOrder: 2, studentCount: 25 },
  { id: 'cls_ukg', name: 'UKG', section: 'A', displayName: 'UKG', room: 'Room 103 · Pre-Primary Wing', classTeacherEmpId: 'EMP-203', sortOrder: 3, studentCount: 27 },
  { id: 'cls_1a', name: 'Class 1', section: 'A', displayName: 'Class 1-A', room: 'Room 104 · Primary Wing', classTeacherEmpId: 'EMP-204', sortOrder: 4, studentCount: 24 },
  { id: 'cls_1b', name: 'Class 1', section: 'B', displayName: 'Class 1-B', room: 'Room 105 · Primary Wing', classTeacherEmpId: 'EMP-205', sortOrder: 5, studentCount: 28 },
  { id: 'cls_2a', name: 'Class 2', section: 'A', displayName: 'Class 2-A', room: 'Room 106 · Primary Wing', classTeacherEmpId: 'EMP-206', sortOrder: 6, studentCount: 21 },
  { id: 'cls_2b', name: 'Class 2', section: 'B', displayName: 'Class 2-B', room: 'Room 107 · Primary Wing', classTeacherEmpId: 'EMP-207', sortOrder: 7, studentCount: 26 },
  { id: 'cls_3a', name: 'Class 3', section: 'A', displayName: 'Class 3-A', room: 'Room 108 · Primary Wing', classTeacherEmpId: 'EMP-208', sortOrder: 8, studentCount: 29 },
  { id: 'cls_3b', name: 'Class 3', section: 'B', displayName: 'Class 3-B', room: 'Room 109 · Primary Wing', classTeacherEmpId: 'EMP-209', sortOrder: 9, studentCount: 23 },
  { id: 'cls_4a', name: 'Class 4', section: 'A', displayName: 'Class 4-A', room: 'Room 110 · Primary Wing', classTeacherEmpId: 'EMP-210', sortOrder: 10, studentCount: 30 },
  { id: 'cls_4b', name: 'Class 4', section: 'B', displayName: 'Class 4-B', room: 'Room 111 · Primary Wing', classTeacherEmpId: 'EMP-211', sortOrder: 11, studentCount: 20 },
  { id: 'cls_5a', name: 'Class 5', section: 'A', displayName: 'Class 5-A', room: 'Room 112 · Primary Wing', classTeacherEmpId: 'EMP-212', sortOrder: 12, studentCount: 25 },
  { id: 'cls_5b', name: 'Class 5', section: 'B', displayName: 'Class 5-B', room: 'Room 113 · Primary Wing', classTeacherEmpId: 'EMP-213', sortOrder: 13, studentCount: 27 },
  { id: 'cls_6', name: 'Class 6', section: 'A', displayName: 'Class 6', room: 'Room 201 · Middle Wing', classTeacherEmpId: 'EMP-214', sortOrder: 14, studentCount: 24 },
  { id: 'cls_7', name: 'Class 7', section: 'A', displayName: 'Class 7', room: 'Room 202 · Middle Wing', classTeacherEmpId: 'EMP-215', sortOrder: 15, studentCount: 28 },
  { id: 'cls_8', name: 'Class 8', section: 'A', displayName: 'Class 8', room: 'Room 203 · Middle Wing', classTeacherEmpId: 'EMP-216', sortOrder: 16, studentCount: 26 },
  { id: 'cls_9', name: 'Class 9', section: 'A', displayName: 'Class 9', room: 'Room 301 · Secondary Wing', classTeacherEmpId: 'EMP-217', sortOrder: 17, studentCount: 22 },
  { id: 'cls_10', name: 'Class 10', section: 'A', displayName: 'Class 10', room: 'Room 302 · Secondary Wing', classTeacherEmpId: 'EMP-218', sortOrder: 18, studentCount: 29 },
  { id: 'cls_11', name: 'Class 11', section: 'A', displayName: 'Class 11', room: 'Room 303 · Senior Secondary Wing', classTeacherEmpId: 'EMP-219', sortOrder: 19, studentCount: 23 },
  { id: 'cls_12', name: 'Class 12', section: 'A', displayName: 'Class 12', room: 'Room 304 · Senior Secondary Wing', classTeacherEmpId: 'EMP-220', sortOrder: 20, studentCount: 21 }
];

const DEMO_SUBJECTS = [
  { id: 'sub_eng', name: 'English', code: 'ENG' },
  { id: 'sub_hin', name: 'Hindi', code: 'HIN' },
  { id: 'sub_math', name: 'Mathematics', code: 'MATH' },
  { id: 'sub_evs', name: 'Environmental Studies', code: 'EVS' },
  { id: 'sub_sci', name: 'Science', code: 'SCI' },
  { id: 'sub_sst', name: 'Social Studies', code: 'SST' },
  { id: 'sub_cs', name: 'Computer Science', code: 'CS' },
  { id: 'sub_phy', name: 'Physics', code: 'PHY' },
  { id: 'sub_chem', name: 'Chemistry', code: 'CHEM' },
  { id: 'sub_bio', name: 'Biology', code: 'BIO' },
  { id: 'sub_com', name: 'Commerce & Accountancy', code: 'COM' },
  { id: 'sub_eco', name: 'Economics', code: 'ECO' },
  { id: 'sub_art', name: 'Art & Craft', code: 'ART' },
  { id: 'sub_pe', name: 'Physical Education', code: 'PE' }
];

// 27 Teachers (Teacher-1 .. Teacher-27) covering Nursery to Class 12 with explicit subject specialties
const DEMO_TEACHERS = [
  { num: 1, empId: 'EMP-201', designation: 'Pre-Primary Teacher', specialty: 'English', classes: ['cls_nur', 'cls_lkg'] },
  { num: 2, empId: 'EMP-202', designation: 'Pre-Primary Teacher', specialty: 'Hindi', classes: ['cls_lkg', 'cls_ukg'] },
  { num: 3, empId: 'EMP-203', designation: 'Pre-Primary Teacher', specialty: 'Art & Craft', classes: ['cls_nur', 'cls_lkg', 'cls_ukg'] },
  { num: 4, empId: 'EMP-204', designation: 'PRT English', specialty: 'English', classes: ['cls_1a', 'cls_1b', 'cls_2a'] },
  { num: 5, empId: 'EMP-205', designation: 'PRT Mathematics', specialty: 'Mathematics', classes: ['cls_1a', 'cls_1b', 'cls_2b'] },
  { num: 6, empId: 'EMP-206', designation: 'PRT Hindi', specialty: 'Hindi', classes: ['cls_1a', 'cls_2a', 'cls_2b'] },
  { num: 7, empId: 'EMP-207', designation: 'PRT Environmental Studies', specialty: 'Environmental Studies', classes: ['cls_2a', 'cls_2b', 'cls_3a'] },
  { num: 8, empId: 'EMP-208', designation: 'PRT Mathematics', specialty: 'Mathematics', classes: ['cls_3a', 'cls_3b', 'cls_4a'] },
  { num: 9, empId: 'EMP-209', designation: 'PRT English', specialty: 'English', classes: ['cls_3a', 'cls_3b', 'cls_4b'] },
  { num: 10, empId: 'EMP-210', designation: 'PRT Environmental Studies', specialty: 'Environmental Studies', classes: ['cls_4a', 'cls_4b', 'cls_5a'] },
  { num: 11, empId: 'EMP-211', designation: 'PRT Hindi', specialty: 'Hindi', classes: ['cls_4a', 'cls_4b', 'cls_5b'] },
  { num: 12, empId: 'EMP-212', designation: 'PRT Mathematics', specialty: 'Mathematics', classes: ['cls_5a', 'cls_5b', 'cls_4a'] },
  { num: 13, empId: 'EMP-213', designation: 'PRT Computer Science', specialty: 'Computer Science', classes: ['cls_5a', 'cls_5b', 'cls_3a', 'cls_4b'] },
  { num: 14, empId: 'EMP-214', designation: 'TGT Science', specialty: 'Science', classes: ['cls_6', 'cls_7', 'cls_8'] },
  { num: 15, empId: 'EMP-215', designation: 'TGT Mathematics', specialty: 'Mathematics', classes: ['cls_6', 'cls_7', 'cls_8'] },
  { num: 16, empId: 'EMP-216', designation: 'TGT Social Studies', specialty: 'Social Studies', classes: ['cls_6', 'cls_7', 'cls_8', 'cls_9'] },
  { num: 17, empId: 'EMP-217', designation: 'TGT English', specialty: 'English', classes: ['cls_8', 'cls_9', 'cls_10'] },
  { num: 18, empId: 'EMP-218', designation: 'TGT Hindi', specialty: 'Hindi', classes: ['cls_7', 'cls_9', 'cls_10'] },
  { num: 19, empId: 'EMP-219', designation: 'PGT Physics', specialty: 'Physics', classes: ['cls_9', 'cls_10', 'cls_11', 'cls_12'] },
  { num: 20, empId: 'EMP-220', designation: 'PGT Chemistry', specialty: 'Chemistry', classes: ['cls_9', 'cls_10', 'cls_11', 'cls_12'] },
  { num: 21, empId: 'EMP-221', designation: 'PGT Biology', specialty: 'Biology', classes: ['cls_9', 'cls_10', 'cls_11', 'cls_12'] },
  { num: 22, empId: 'EMP-222', designation: 'PGT Mathematics', specialty: 'Mathematics', classes: ['cls_9', 'cls_10', 'cls_11', 'cls_12'] },
  { num: 23, empId: 'EMP-223', designation: 'PGT English', specialty: 'English', classes: ['cls_6', 'cls_7', 'cls_11', 'cls_12'] },
  { num: 24, empId: 'EMP-224', designation: 'PGT Computer Science', specialty: 'Computer Science', classes: ['cls_6', 'cls_7', 'cls_8', 'cls_9', 'cls_10', 'cls_11', 'cls_12'] },
  { num: 25, empId: 'EMP-225', designation: 'PGT Commerce & Accountancy', specialty: 'Commerce & Accountancy', classes: ['cls_11', 'cls_12'] },
  { num: 26, empId: 'EMP-226', designation: 'PGT Economics', specialty: 'Economics', classes: ['cls_10', 'cls_11', 'cls_12'] },
  { num: 27, empId: 'EMP-227', designation: 'Physical Education Coach', specialty: 'Physical Education', classes: ['cls_1a', 'cls_2a', 'cls_3a', 'cls_4a', 'cls_5a', 'cls_6', 'cls_7', 'cls_8'] }
];

function insertSystemModules(db, schoolId, nowIso) {
  const insertMod = db.prepare(`
    INSERT OR IGNORE INTO system_modules (school_id, key, label, description, category, phase, enabled, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertMod.run(schoolId, 'attendance_auto_lock', 'Attendance Cutoff Auto-Lock', 'Locks teacher attendance register edits after the configured school cutoff hour; past dates require Principal unlock.', 'Attendance & Security', 'Phase 1', 1, nowIso);
  insertMod.run(schoolId, 'fee_concession_approval', 'Fee Concession Approval Gate', 'Routes staff school-fee discount requests through the Principal Approval Queue before ledger adjustment.', 'Finance & Billing', 'Phase 1', 1, nowIso);
  insertMod.run(schoolId, 'marks_publish_lock', 'Exam Marks Publish Lock', 'Freezes exam marks grids once submitted and published by the Principal.', 'Academics & Exams', 'Phase 1', 1, nowIso);
  insertMod.run(schoolId, 'offline_pwa_sync', 'Offline PWA & IndexedDB Auto-Sync', 'Queues attendance, fee receipts, and exam marks offline and syncs automatically when connectivity returns.', 'Reliability & PWA', 'Phase 1', 1, nowIso);
  insertMod.run(schoolId, 'parent_portal_links', 'Parent Portal & SMS Receipt Alerts', 'Prepares parent phone links for digital fee receipts and absence notifications.', 'Phase 2 Modules', 'Phase 2', 0, nowIso);
  insertMod.run(schoolId, 'transport_bus_routes', 'School Bus Routes & Transport Roster', 'Enables bus route assignment and transport fee allocation on student profiles.', 'Phase 3 Modules', 'Phase 3', 0, nowIso);
}

function insertDefaultAcademicYears(db, schoolId) {
  const insertYear = db.prepare(`
    INSERT OR REPLACE INTO academic_years (school_id, code, label, is_active) VALUES (?, ?, ?, ?)
  `);
  insertYear.run(schoolId, '2026-27', '2026–2027 (Active)', 1);
  insertYear.run(schoolId, '2025-26', '2025–2026 (Archived)', 0);
  insertYear.run(schoolId, '2024-25', '2024–2025 (Archived)', 0);
}

function seedNewTenantBaseline(db, schoolId, { includeStarterClasses = true } = {}) {
  const nowIso = new Date().toISOString();
  insertDefaultAcademicYears(db, schoolId);
  insertSystemModules(db, schoolId, nowIso);

  if (includeStarterClasses) {
    const pfx = `${schoolId}_`;
    const insertClass = db.prepare(`
      INSERT OR IGNORE INTO classes (id, school_id, name, section, display_name, room, class_teacher_emp_id, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, '', ?)
    `);
    for (const cls of DEMO_CLASSES) {
      insertClass.run(`${pfx}${cls.id}`, schoolId, cls.name, cls.section, cls.displayName, cls.room, cls.sortOrder);
    }
    const insertSubject = db.prepare('INSERT OR IGNORE INTO subjects (id, school_id, name, code) VALUES (?, ?, ?, ?)');
    for (const sub of DEMO_SUBJECTS) {
      insertSubject.run(`${pfx}${sub.id}`, schoolId, sub.name, sub.code);
    }
  }
}

function insertDemoDataset(db, { preserveUsers = false, schoolId = DEFAULT_SCHOOL_ID, schoolName = 'St. Xavier Public School', schoolCode = 'st-xavier', adminEmpId = 'EMP-1001', emailDomain = 'stxavier.edu.in' } = {}) {
  const nowIso = new Date().toISOString();
  const todayStr = formatTodayDDMMYYYY();
  const isDefault = schoolId === DEFAULT_SCHOOL_ID;
  const pfx = isDefault ? '' : `${schoolId}_`;
  const cid = (raw) => `${pfx}${raw}`;

  db.prepare(`
    INSERT INTO schools (id, code, school_name, affiliation, attendance_cutoff_hour, timezone, created_at, updated_at)
    VALUES (?, ?, ?, ?, 18, 'Asia/Kolkata', ?, ?)
    ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at
  `).run(schoolId, schoolCode, schoolName, 'CBSE · Affiliation (Nursery – Class 12 · No Tuition Fee)', nowIso, nowIso);

  if (isDefault) {
    db.prepare(`
      INSERT INTO school_profile (id, school_name, affiliation, attendance_cutoff_hour, updated_at)
      VALUES (1, ?, ?, 18, ?)
      ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at
    `).run(schoolName, 'CBSE · Affiliation (Nursery – Class 12 · No Tuition Fee)', nowIso);
  }

  insertDefaultAcademicYears(db, schoolId);

  const insertClass = db.prepare(`
    INSERT INTO classes (id, school_id, name, section, display_name, room, class_teacher_emp_id, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const cls of DEMO_CLASSES) {
    insertClass.run(cid(cls.id), schoolId, cls.name, cls.section, cls.displayName, cls.room, cls.classTeacherEmpId, cls.sortOrder);
  }

  const insertSubject = db.prepare('INSERT INTO subjects (id, school_id, name, code) VALUES (?, ?, ?, ?)');
  for (const sub of DEMO_SUBJECTS) {
    insertSubject.run(cid(sub.id), schoolId, sub.name, sub.code);
  }

  const insertUser = db.prepare(`
    INSERT INTO users (
      id, school_id, emp_id, name, email, phone, designation, role,
      password_salt, password_hash, invite_salt, invite_hash, invite_expires_at,
      is_activated, active, permissions_json, assigned_classes_json, specialty_subject, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', '', '', 0, 0, ?, ?, ?, ?, ?)
  `);

  const staff1Perms = {
    ...DEFAULT_STAFF_PERMISSIONS,
    notices: { view: true, publish: true },
    academic: { view: true, edit: true },
    timetable: { view: true, edit: true }
  };
  const staff2Perms = {
    ...DEFAULT_STAFF_PERMISSIONS,
    students: { view: true, create: true, edit: false, delete: false },
    fees: { view: true, collect: true, requestDiscount: true, voidReceipt: false },
    academic: { view: true, edit: false },
    notices: { view: true, publish: false }
  };

  const upsertStaffOrSkip = (id, empId, name, email, phone, designation, perms) => {
    const uid = cid(id);
    if (preserveUsers) {
      const exists = db.prepare('SELECT id FROM users WHERE school_id = ? AND (id = ? OR emp_id = ?)').get(schoolId, uid, empId);
      if (exists) return;
    }
    insertUser.run(uid, schoolId, empId, name, email, phone, designation, 'staff', 1, JSON.stringify(perms), '[]', '', nowIso);
  };

  upsertStaffOrSkip(
    'usr_staff1', 'EMP-101', 'Office Staff-1', `staff1@${emailDomain}`, '+91 98110 10101',
    'Admissions & Academic Coordinator', staff1Perms
  );
  upsertStaffOrSkip(
    'usr_staff2', 'EMP-102', 'Office Staff-2', `staff2@${emailDomain}`, '+91 98110 10102',
    'Accounts & School Fee Clerk', staff2Perms
  );

  for (const t of DEMO_TEACHERS) {
    const id = cid(`usr_teacher_${t.num}`);
    const name = `Teacher-${t.num}`;
    const email = `teacher${t.num}@${emailDomain}`;
    const phone = `+91 98200 ${String(10000 + t.num).slice(0, 5)}`;
    if (preserveUsers) {
      const exists = db.prepare('SELECT id FROM users WHERE school_id = ? AND (id = ? OR emp_id = ?)').get(schoolId, id, t.empId);
      if (exists) continue;
    }
    insertUser.run(
      id,
      schoolId,
      t.empId,
      name,
      email,
      phone,
      t.designation,
      'teacher',
      1,
      '{}',
      JSON.stringify(t.classes.map(cid)),
      t.specialty,
      nowIso
    );
  }

  // Seed 20 to 30 students per class
  const insertStudent = db.prepare(`
    INSERT INTO students (
      id, school_id, adm_no, roll_no, name, class_id, father_name, father_phone,
      admission_date, admission_type, previous_school, gender, academic_year, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-27', 'Active')
  `);
  const insertFee = db.prepare(`
    INSERT INTO fee_items (id, school_id, student_id, academic_year, fee_head, due_date, amount, paid_amount, status, receipt_no)
    VALUES (?, ?, ?, '2026-27', ?, ?, ?, ?, ?, ?)
  `);

  let globalStuIdx = 0;
  let firstCls10StuId = '';
  let firstCls8StuId = '';
  let stu2Id = '';
  let stu25Id = '';
  const allAttendanceSeeds = [];

  for (const cls of DEMO_CLASSES) {
    for (let r = 1; r <= cls.studentCount; r++) {
      globalStuIdx += 1;
      const stuId = cid(`stu_${String(globalStuIdx).padStart(3, '0')}`);
      const admNo = `ADM-2026-${String(globalStuIdx).padStart(3, '0')}`;
      const rollNo = String(r).padStart(2, '0');
      const name = `Student-${globalStuIdx}`;
      const fatherName = `Parent-${globalStuIdx}`;
      const fatherPhone = `+91 98100 ${String(globalStuIdx).padStart(5, '0')}`;
      const admDay = String(((globalStuIdx - 1) % 15) + 1).padStart(2, '0');
      const admissionDate = `${admDay}/04/2026`;
      const isPrePrimaryOrNew = cls.sortOrder <= 3 || r % 6 === 0;
      const admissionType = isPrePrimaryOrNew ? 'New Admission' : 'Continuing';
      const prevSchool = isPrePrimaryOrNew && cls.sortOrder > 3 ? 'Partner Primary Academy' : '';
      const gender = globalStuIdx % 2 === 0 ? 'Female' : 'Male';

      insertStudent.run(
        stuId, schoolId, admNo, rollNo, name, cid(cls.id), fatherName, fatherPhone,
        admissionDate, admissionType, prevSchool, gender
      );

      if (globalStuIdx === 2) stu2Id = stuId;
      if (globalStuIdx === 25) stu25Id = stuId;
      if (cls.id === 'cls_10' && r === 1) firstCls10StuId = stuId;
      if (cls.id === 'cls_8' && r === 1) firstCls8StuId = stuId;

      const schedule = getStageFeeSchedule(cls.sortOrder, admissionType, '2026-27');
      for (const item of schedule) {
        const feeId = `fee_${stuId}_${item.key}`;
        let paidAmount = 0;
        let feeStatus = 'Pending';
        let recNo = '';

        if (globalStuIdx === 1 && item.key === 'adm') {
          paidAmount = item.amount;
          feeStatus = 'Paid';
          recNo = 'REC-2026-4409';
        } else if (globalStuIdx > 1 && item.key === 'adm') {
          paidAmount = item.amount;
          feeStatus = 'Paid';
          recNo = `REC-2026-${3000 + globalStuIdx}`;
        } else if (globalStuIdx > 1 && globalStuIdx % 2 === 0 && item.key === 'sch') {
          paidAmount = item.amount;
          feeStatus = 'Paid';
          recNo = `REC-2026-${3500 + globalStuIdx}`;
        }

        insertFee.run(feeId, schoolId, stuId, item.head, item.dueDate, item.amount, paidAmount, feeStatus, recNo);
      }

      let status = 'Present';
      let remark = '';
      if (r === 3 && cls.sortOrder % 2 === 1) {
        status = 'Absent';
        remark = 'Parent informed leave';
      } else if (r === 7 && cls.sortOrder % 3 === 0) {
        status = 'Late';
        remark = 'School transport delayed';
      } else if (cls.id === 'cls_1a' && r === cls.studentCount) {
        status = 'Unmarked';
      } else if (r === 12 && cls.sortOrder === 16) {
        status = 'Half-Day';
        remark = 'Medical appointment';
      }
      allAttendanceSeeds.push({
        stuId,
        clsId: cid(cls.id),
        status,
        remark,
        markedBy: cls.classTeacherEmpId
      });
    }
  }

  const insertReceipt = db.prepare(`
    INSERT INTO fee_receipts (
      id, school_id, receipt_no, offline_serial, student_id, academic_year, total_amount,
      payment_mode, txn_ref, items_json, collected_by_emp_id, collected_by_name, issued_at
    ) VALUES (?, ?, ?, '', ?, '2026-27', ?, ?, ?, ?, ?, ?, ?)
  `);
  insertReceipt.run(
    cid('rcp_4411'), schoolId, 'REC-2026-4411', stu2Id || cid('stu_002'), 7000, 'UPI', 'UPI/432891008812',
    JSON.stringify([{ fee_head: 'Admission Fee + Annual School Fee', amount: 7000 }]),
    'EMP-102', 'Office Staff-2', `${todayStr} 11:42 AM`
  );
  insertReceipt.run(
    cid('rcp_4410'), schoolId, 'REC-2026-4410', firstCls10StuId || cid('stu_428'), 10200, 'Card', 'POS/882190',
    JSON.stringify([{ fee_head: 'Annual School Fee + Board & Exam Fee', amount: 10200 }]),
    'EMP-102', 'Office Staff-2', `${todayStr} 10:55 AM`
  );
  insertReceipt.run(
    cid('rcp_4409'), schoolId, 'REC-2026-4409', cid('stu_001'), 2500, 'Cash', 'CASH-COUNTER-01',
    JSON.stringify([{ fee_head: 'Admission Fee', amount: 2500 }]),
    'EMP-101', 'Office Staff-1', '01/04/2026 09:20 AM'
  );

  const insertAtt = db.prepare(`
    INSERT INTO attendance_records (
      id, school_id, academic_year, class_id, attendance_date, student_id, status, remark, marked_by_emp_id, device_id, synced_at
    ) VALUES (?, ?, '2026-27', ?, ?, ?, ?, ?, ?, 'seed', ?)
  `);
  const todayCompact = todayStr.replace(/\//g, '');
  for (const a of allAttendanceSeeds) {
    insertAtt.run(`att_${a.stuId}_${todayCompact}`, schoolId, a.clsId, todayStr, a.stuId, a.status, a.remark, a.markedBy, nowIso);
  }

  const insertApproval = db.prepare(`
    INSERT INTO approval_queue (
      id, school_id, academic_year, type, badge_label, title, subtitle, requester_emp_id, requester_name,
      target_ref, amount, status, created_at
    ) VALUES (?, ?, '2026-27', ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)
  `);
  insertApproval.run(
    cid('apr_1'), schoolId, 'leave', 'Teacher Leave', 'Teacher-8 (Mathematics)',
    'Class 3-A · 2 Days Medical Leave', 'EMP-208', 'Teacher-8', cid('lv_seed_1'), 0, todayStr
  );
  insertApproval.run(
    cid('apr_2'), schoolId, 'discount', 'School Fee Concession', '₹1,500',
    'Student-25 · LKG (Sibling Quota — Annual School Fee)', 'EMP-102', 'Office Staff-2', stu25Id || cid('stu_025'), 1500, todayStr
  );
  insertApproval.run(
    cid('apr_3'), schoolId, 'attendance_unlock', 'Attendance Unlock', 'Class 8 · Past Date',
    'Requested correction for past attendance register', 'EMP-216', 'Teacher-16', `${cid('cls_8')}|10/12/2026`, 0, todayStr
  );
  insertApproval.run(
    cid('apr_4'), schoolId, 'marks_publish', 'Marks Publish Approval', 'Class 12 · Chemistry Mid-Term',
    'All 21 student marks verified by Teacher-20', 'EMP-220', 'Teacher-20', `${cid('cls_12')}|${cid('sub_chem')}|Mid-Term`, 0, todayStr
  );

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (id, school_id, actor_emp_id, actor_name, actor_role, action, target, details, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '127.0.0.1', ?)
  `);
  insertAudit.run(cid('aud_1'), schoolId, 'EMP-102', 'Office Staff-2', 'staff', 'FEE_RECEIPT_ISSUED', 'REC-2026-4411', 'Collected ₹7,000 (Admission + Annual School Fee) via UPI', todayStr);
  insertAudit.run(cid('aud_2'), schoolId, 'EMP-101', 'Office Staff-1', 'staff', 'STUDENT_ADMISSION', 'ADM-2026-001', 'Student-1 admitted to Nursery (AY 2026-2027)', todayStr);
  insertAudit.run(cid('aud_3'), schoolId, 'EMP-216', 'Teacher-16', 'teacher', 'ATTENDANCE_UNLOCK_REQ', 'Class 8', 'Requested unlock for past date correction', todayStr);
  insertAudit.run(cid('aud_4'), schoolId, 'EMP-101', 'Office Staff-1', 'staff', 'SESSION_ALLOCATED', 'Session 1 (MON-SAT)', 'Assigned Pre-Primary to Senior Secondary periods', todayStr);

  const insertAlloc = db.prepare(`
    INSERT INTO session_allocations (id, school_id, academic_year, day_of_week, session_number, class_id, subject_id, teacher_emp_id, updated_at)
    VALUES (?, ?, '2026-27', 'MON-SAT', ?, ?, ?, ?, ?)
  `);
  insertAlloc.run(cid('alc_seed_1'), schoolId, 1, cid('cls_nur'), cid('sub_eng'), 'EMP-201', nowIso);
  insertAlloc.run(cid('alc_seed_2'), schoolId, 1, cid('cls_lkg'), cid('sub_hin'), 'EMP-202', nowIso);
  insertAlloc.run(cid('alc_seed_3'), schoolId, 1, cid('cls_ukg'), cid('sub_art'), 'EMP-203', nowIso);
  insertAlloc.run(cid('alc_seed_4'), schoolId, 1, cid('cls_1a'), cid('sub_eng'), 'EMP-204', nowIso);
  insertAlloc.run(cid('alc_seed_5'), schoolId, 1, cid('cls_1b'), cid('sub_math'), 'EMP-205', nowIso);
  insertAlloc.run(cid('alc_seed_6'), schoolId, 1, cid('cls_6'), cid('sub_sci'), 'EMP-214', nowIso);
  insertAlloc.run(cid('alc_seed_7'), schoolId, 1, cid('cls_8'), cid('sub_sst'), 'EMP-216', nowIso);
  insertAlloc.run(cid('alc_seed_8'), schoolId, 1, cid('cls_10'), cid('sub_math'), 'EMP-222', nowIso);
  insertAlloc.run(cid('alc_seed_9'), schoolId, 1, cid('cls_11'), cid('sub_phy'), 'EMP-219', nowIso);
  insertAlloc.run(cid('alc_seed_10'), schoolId, 1, cid('cls_12'), cid('sub_chem'), 'EMP-220', nowIso);
  insertAlloc.run(cid('alc_seed_11'), schoolId, 1, cid('cls_7'), cid('sub_hin'), 'EMP-218', nowIso);
  insertAlloc.run(cid('alc_seed_12'), schoolId, 4, cid('cls_6'), cid('sub_math'), 'EMP-215', nowIso);
  insertAlloc.run(cid('alc_seed_13'), schoolId, 4, cid('cls_9'), cid('sub_hin'), 'EMP-218', nowIso);
  insertAlloc.run(cid('alc_seed_14'), schoolId, 4, cid('cls_3a'), cid('sub_math'), 'EMP-208', nowIso);
  insertAlloc.run(cid('alc_seed_15'), schoolId, 5, cid('cls_7'), cid('sub_sci'), 'EMP-214', nowIso);
  insertAlloc.run(cid('alc_seed_16'), schoolId, 5, cid('cls_10'), cid('sub_eng'), 'EMP-217', nowIso);
  insertAlloc.run(cid('alc_seed_17'), schoolId, 6, cid('cls_8'), cid('sub_sci'), 'EMP-214', nowIso);

  insertSystemModules(db, schoolId, nowIso);

  const insertLeave = db.prepare(`
    INSERT INTO teacher_leaves (
      id, school_id, teacher_emp_id, teacher_name, leave_date, leave_type, reason,
      status, approval_id, decided_by, decided_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertLeave.run(cid('lv_seed_1'), schoolId, 'EMP-208', 'Teacher-8', todayStr, 'Medical Leave', 'Viral fever recovery (2 days medical leave)', 'Pending', cid('apr_1'), '', '', todayStr);
  insertLeave.run(cid('lv_seed_2'), schoolId, 'EMP-218', 'Teacher-18', todayStr, 'Casual Leave', 'Personal family commitment — substitute needed for Hindi periods', 'Approved', '', adminEmpId, nowIso, todayStr);

  db.prepare(`
    INSERT INTO substitutions (
      id, school_id, academic_year, sub_date, day_of_week, session_number, class_id, subject_id,
      absent_teacher_emp_id, substitute_teacher_emp_id, reason, assigned_by_emp_id, created_at
    ) VALUES (?, ?, '2026-27', ?, 'MON-SAT', 1, ?, ?, 'EMP-218', 'EMP-223', 'Covering Teacher-18 Casual Leave', ?, ?)
  `).run(cid('sub_seed_1'), schoolId, todayStr, cid('cls_7'), cid('sub_hin'), adminEmpId, nowIso);

  const insertNotice = db.prepare(`
    INSERT INTO notices (
      id, school_id, academic_year, title, body, category, priority, audience, audience_json,
      attachment, published_by, published_by_emp_id, published_by_role, is_pinned, is_archived, view_count, created_at
    ) VALUES (?, ?, '2026-27', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
  `);
  insertNotice.run(
    cid('ntc_1'), schoolId,
    'AY 2026–2027 Nursery to Class 12 Orientation & Timetable',
    'All class teachers (Nursery through Class 12) must verify student admission registers and display the updated Mon–Sat timetable in their homerooms.',
    'Urgent Alert', 'Urgent Pin', 'teachers', JSON.stringify(['All Teachers']),
    'Academic_Calendar_2026_2027.pdf', 'Office Staff-1', 'EMP-101', 'staff', 1, todayStr
  );
  insertNotice.run(
    cid('ntc_2'), schoolId,
    'Mid-Term Examination Schedule (Classes 1–12)',
    'Subject specialists for Primary, Middle, Secondary, and Senior Secondary wings are requested to submit moderated question papers to the Exam Cell.',
    'Exam Schedule', 'Normal', 'teachers', JSON.stringify(['All Teachers']),
    '', 'Office Staff-1', 'EMP-101', 'staff', 0, todayStr
  );
  insertNotice.run(
    cid('ntc_3'), schoolId,
    'Admission & Annual School Fee Counter Guidelines (AY 2026–2027)',
    'Office staff should collect Admission Fee, Annual School Fee, Lab/Activity Fee, Library & Exam Fees as per stage schedule. Note: No tuition fee is charged in this school.',
    'Fee Reminder', 'Normal', 'staff', JSON.stringify(['Office Staff']),
    '', 'Office Staff-1', 'EMP-101', 'staff', 0, todayStr
  );
  insertNotice.run(
    cid('ntc_4'), schoolId,
    'Annual Sports & Parent-Teacher Interaction Day',
    'Parents of Nursery to Class 12 students are invited to the Annual Academic & Sports Showcase on Saturday at 09:30 AM.',
    'Holiday', 'Normal', 'all', JSON.stringify(['All Teachers', 'Office Staff', 'All Parents']),
    '', 'Office Staff-1', 'EMP-101', 'staff', 0, todayStr
  );

  const insertMark = db.prepare(`
    INSERT INTO exam_marks (
      id, school_id, academic_year, class_id, subject_id, exam_term, student_id,
      theory_marks, practical_marks, is_absent, remark, entered_by_emp_id, updated_at
    ) VALUES (?, ?, '2026-27', ?, ?, 'Mid-Term', ?, ?, ?, ?, ?, ?, ?)
  `);
  const cls8Students = db.prepare('SELECT id FROM students WHERE school_id = ? AND class_id = ? ORDER BY CAST(roll_no AS INTEGER) ASC LIMIT 8').all(schoolId, cid('cls_8'));
  cls8Students.forEach((s, idx) => {
    const isAbs = idx === 5 ? 1 : 0;
    const theory = isAbs ? null : (idx === 4 ? null : 60 + ((idx * 3) % 18));
    const prac = isAbs ? null : (16 + (idx % 4));
    insertMark.run(
      cid(`mrk_8_sci_${idx + 1}`), schoolId, cid('cls_8'), cid('sub_sci'), s.id, theory, prac, isAbs,
      isAbs ? 'Medical leave' : 'Consistent work', 'EMP-214', nowIso
    );
  });
  if (firstCls10StuId) {
    insertMark.run(cid('mrk_10_math_1'), schoolId, cid('cls_10'), cid('sub_math'), firstCls10StuId, 74, 19, 0, 'Strong analytical skills', 'EMP-222', nowIso);
  }
  if (firstCls8StuId) {
    db.prepare(`
      INSERT INTO exam_submissions (id, school_id, academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at)
      VALUES (?, ?, '2026-27', ?, ?, 'Mid-Term', 'Draft', 'EMP-214', '', ?)
    `).run(cid('subm_8_sci_mt'), schoolId, cid('cls_8'), cid('sub_sci'), nowIso);
  }

  const insertHw = db.prepare(`
    INSERT INTO homework_items (
      id, school_id, academic_year, class_id, subject_id, assignment_type, title, due_date, instructions,
      attachment_id, attachment_name, attachment_size, created_by_emp_id, created_by_name, view_count, created_at, updated_at
    ) VALUES (?, ?, '2026-27', ?, ?, ?, ?, ?, ?, '', '', 0, ?, ?, 0, ?, ?)
  `);
  insertHw.run(
    cid('hw_1'), schoolId, cid('cls_1a'), cid('sub_eng'), 'Daily Homework',
    'Phonics & Sight Words Practice', '22/12/2026',
    'Read aloud Lesson 3 vocabulary words and write 5 simple sentences in notebook.',
    'EMP-204', 'Teacher-4', todayStr, nowIso
  );
  insertHw.run(
    cid('hw_2'), schoolId, cid('cls_5a'), cid('sub_math'), 'Practice Worksheet',
    'Fractions & Decimals — Exercise 5.2', '23/12/2026',
    'Solve questions 1 to 10 in your fair notebook showing all step-by-step working.',
    'EMP-212', 'Teacher-12', todayStr, nowIso
  );
  insertHw.run(
    cid('hw_3'), schoolId, cid('cls_10'), cid('sub_math'), 'Chapter Notes / PDF',
    'Quadratic Equations & Coordinate Geometry Summary', '24/12/2026',
    'Revise all standard formulas and solved examples ahead of Mid-Term evaluation.',
    'EMP-222', 'Teacher-22', todayStr, nowIso
  );
  insertHw.run(
    cid('hw_4'), schoolId, cid('cls_12'), cid('sub_phy'), 'Practice Worksheet',
    'Electrostatics & Current Electricity Numericals', '26/12/2026',
    'Complete the 12 board-pattern numericals and prepare lab practical record.',
    'EMP-219', 'Teacher-19', todayStr, nowIso
  );
}

function seedIfEmpty(db) {
  const schools = db.prepare('SELECT id FROM schools').all();
  if (schools.length > 0) {
    const nowIso = new Date().toISOString();
    for (const sc of schools) {
      insertSystemModules(db, sc.id, nowIso);
    }
    return;
  }

  runInTransaction(db, () => {
    insertDemoDataset(db, { preserveUsers: false, schoolId: DEFAULT_SCHOOL_ID });
  });
}

function resetDemoData(db, { preserveAdmins = true, schoolId = DEFAULT_SCHOOL_ID, dataDir = null } = {}) {
  const fs = require('node:fs');
  const path = require('node:path');
  const filesToDelete = dataDir
    ? db.prepare('SELECT stored_name FROM homework_files WHERE school_id = ?').all(schoolId)
    : [];

  runInTransaction(db, () => {
    db.exec(`
      DROP TRIGGER IF EXISTS prevent_fee_receipt_delete;
      DROP TRIGGER IF EXISTS prevent_fee_receipt_update;
      DROP TRIGGER IF EXISTS prevent_audit_log_delete;
      DROP TRIGGER IF EXISTS prevent_audit_log_update;
    `);
    for (const tbl of [
      'notification_reads', 'substitutions', 'teacher_leaves', 'system_modules',
      'notice_views', 'notices', 'homework_items', 'homework_files',
      'exam_marks', 'exam_submissions', 'attendance_records', 'attendance_unlocks',
      'session_allocations', 'approval_queue', 'fee_receipts', 'fee_items',
      'audit_logs', 'students', 'subjects', 'classes', 'academic_years'
    ]) {
      db.prepare(`DELETE FROM ${tbl} WHERE school_id = ?`).run(schoolId);
    }

    db.exec(`
      CREATE TRIGGER IF NOT EXISTS prevent_fee_receipt_delete
      BEFORE DELETE ON fee_receipts
      BEGIN
        SELECT RAISE(ABORT, 'Issued fee receipts are immutable and cannot be deleted');
      END;

      CREATE TRIGGER IF NOT EXISTS prevent_fee_receipt_update
      BEFORE UPDATE ON fee_receipts
      BEGIN
        SELECT RAISE(ABORT, 'Issued fee receipts are immutable and cannot be modified');
      END;

      CREATE TRIGGER IF NOT EXISTS prevent_audit_log_delete
      BEFORE DELETE ON audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Audit logs are immutable');
      END;

      CREATE TRIGGER IF NOT EXISTS prevent_audit_log_update
      BEFORE UPDATE ON audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Audit logs are immutable');
      END;
    `);
    if (preserveAdmins) {
      db.prepare("DELETE FROM users WHERE school_id = ? AND role != 'admin' AND is_activated = 0").run(schoolId);
      db.prepare("DELETE FROM users WHERE school_id = ? AND role = 'teacher'").run(schoolId);
    } else {
      db.prepare('DELETE FROM sessions WHERE school_id = ?').run(schoolId);
      db.prepare('DELETE FROM users WHERE school_id = ?').run(schoolId);
    }
    const existingSchool = db.prepare('SELECT school_name, code FROM schools WHERE id = ?').get(schoolId);
    insertDemoDataset(db, {
      preserveUsers: preserveAdmins,
      schoolId,
      schoolName: existingSchool?.school_name || 'St. Xavier Public School',
      schoolCode: existingSchool?.code || 'st-xavier'
    });
  });

  if (dataDir && filesToDelete.length > 0) {
    const uploadsDir = path.join(dataDir, 'uploads');
    for (const f of filesToDelete) {
      try { fs.unlinkSync(path.join(uploadsDir, path.basename(f.stored_name))); } catch {}
    }
  }
}

module.exports = {
  DEMO_CLASSES,
  DEMO_SUBJECTS,
  DEMO_TEACHERS,
  insertSystemModules,
  insertDefaultAcademicYears,
  seedNewTenantBaseline,
  insertDemoDataset,
  seedIfEmpty,
  resetDemoData,
  formatTodayDDMMYYYY
};
