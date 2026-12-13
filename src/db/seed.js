'use strict';

const { DEFAULT_STAFF_PERMISSIONS } = require('./schema');

function formatTodayDDMMYYYY() {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function seedIfEmpty(db) {
  const hasYears = db.prepare('SELECT COUNT(*) AS cnt FROM academic_years').get().cnt;
  if (hasYears > 0) return;

  const nowIso = new Date().toISOString();
  const todayStr = formatTodayDDMMYYYY();

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO school_profile (id, school_name, affiliation, attendance_cutoff_hour, updated_at)
      VALUES (1, ?, ?, 18, ?)
    `).run('St. Xavier Public School', 'CBSE · Affiliation', nowIso);

    const insertYear = db.prepare('INSERT INTO academic_years (code, label, is_active) VALUES (?, ?, ?)');
    insertYear.run('2026-27', '2026–27 (Active)', 1);
    insertYear.run('2025-26', '2025–26 (Archived)', 0);
    insertYear.run('2024-25', '2024–25 (Archived)', 0);

    const insertClass = db.prepare(`
      INSERT INTO classes (id, name, section, display_name, room, class_teacher_emp_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertClass.run('cls_8a', 'Class 8', 'A', 'Class 8-A', 'Room 204 · Wing B', 'EMP-108');
    insertClass.run('cls_8b', 'Class 8', 'B', 'Class 8-B', 'Room 205 · Wing B', 'EMP-115');
    insertClass.run('cls_9a', 'Class 9', 'A', 'Class 9-A', 'Room 301 · Wing C', 'EMP-115');
    insertClass.run('cls_9b', 'Class 9', 'B', 'Class 9-B', 'Room 302 · Wing C', '');
    insertClass.run('cls_10a', 'Class 10', 'A', 'Class 10-A', 'Room 304 · Wing C', '');
    insertClass.run('cls_5a', 'Class 5', 'A', 'Class 5-A', 'Room 102 · Wing A', 'EMP-119');
    insertClass.run('cls_6b', 'Class 6', 'B', 'Class 6-B', 'Room 108 · Wing A', '');
    insertClass.run('cls_4c', 'Class 4', 'C', 'Class 4-C', 'Room 101 · Wing A', '');
    insertClass.run('cls_3c', 'Class 3', 'C', 'Class 3-C', 'Room 100 · Wing A', '');

    const insertSubject = db.prepare('INSERT INTO subjects (id, name, code) VALUES (?, ?, ?)');
    insertSubject.run('sub_math', 'Mathematics', 'MATH');
    insertSubject.run('sub_sci', 'Science', 'SCI');
    insertSubject.run('sub_eng', 'English', 'ENG');
    insertSubject.run('sub_sst', 'Social Studies', 'SST');
    insertSubject.run('sub_cs', 'Computer Science', 'CS');
    insertSubject.run('sub_hin', 'Hindi', 'HIN');

    // Seed Staff & Teacher directory metadata WITHOUT any default passwords or active login credentials.
    // Accounts start as unactivated (is_activated = 0); Principal generates one-time invite codes when onboarding.
    const insertUser = db.prepare(`
      INSERT INTO users (
        id, emp_id, name, email, phone, designation, role,
        password_salt, password_hash, invite_salt, invite_hash,
        is_activated, active, permissions_json, assigned_classes_json, specialty_subject, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', '', '', '', 0, ?, ?, ?, ?, ?)
    `);

    const anitaPerms = {
      ...DEFAULT_STAFF_PERMISSIONS,
      notices: { view: true, publish: true },
      academic: { view: true, edit: true },
      timetable: { view: true, edit: true }
    };
    const meeraPerms = {
      ...DEFAULT_STAFF_PERMISSIONS,
      students: { view: true, create: false, edit: false, delete: false },
      fees: { view: true, collect: true, requestDiscount: true, voidReceipt: false }
    };

    insertUser.run(
      'usr_anita', 'EMP-104', 'Anita Verma', 'anita.verma@stxavier.edu.in', '+91 98110 10401',
      'Senior Office Staff', 'staff', 1, JSON.stringify(anitaPerms), '[]', '', nowIso
    );
    insertUser.run(
      'usr_rahul', 'EMP-108', 'Rahul Sharma', 'rahul.sharma@stxavier.edu.in', '+91 98110 10802',
      'PGT Mathematics', 'teacher', 1, '{}', JSON.stringify(['cls_8a', 'cls_8b', 'cls_9a']), 'Mathematics', nowIso
    );
    insertUser.run(
      'usr_meera', 'EMP-112', 'Meera Nair', 'meera.nair@stxavier.edu.in', '+91 98110 11203',
      'Accounts & Fee Clerk', 'staff', 1, JSON.stringify(meeraPerms), '[]', '', nowIso
    );
    insertUser.run(
      'usr_vikram', 'EMP-115', 'Vikram Joshi', 'vikram.joshi@stxavier.edu.in', '+91 98110 11504',
      'TGT Science', 'teacher', 1, '{}', JSON.stringify(['cls_8b', 'cls_9a', 'cls_10a']), 'Science', nowIso
    );
    insertUser.run(
      'usr_priya', 'EMP-119', 'Priya Desai', 'priya.desai@stxavier.edu.in', '+91 98110 11905',
      'PRT English', 'teacher', 0, '{}', JSON.stringify(['cls_5a', 'cls_6b']), 'English', nowIso
    );

    // Seed Students across classes
    const insertStudent = db.prepare(`
      INSERT INTO students (id, adm_no, roll_no, name, class_id, father_name, father_phone, academic_year, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, '2026-27', 'Active')
    `);

    const class8AStudents = [
      ['stu_8a_01', '2024-0814', '01', 'Aarav Patel', 'Rajesh Patel', '+91 98765 43210'],
      ['stu_8a_02', '2024-0815', '02', 'Ananya Sharma', 'Vikash Sharma', '+91 98765 43211'],
      ['stu_8a_03', '2024-0816', '03', 'Kabir Verma', 'Suresh Verma', '+91 98765 43212'],
      ['stu_8a_04', '2024-0817', '04', 'Diya Nair', 'Prakash Nair', '+91 98765 43213'],
      ['stu_8a_05', '2024-0818', '05', 'Rohan Deshmukh', 'Mahesh Deshmukh', '+91 98765 43214'],
      ['stu_8a_06', '2024-0819', '06', 'Meera Iyer', 'Subramanian Iyer', '+91 98765 43215'],
      ['stu_8a_07', '2024-0820', '07', 'Vivaan Joshi', 'Nitin Joshi', '+91 98765 43216'],
      ['stu_8a_08', '2024-0821', '08', 'Ishita Gupta', 'Rakesh Gupta', '+91 98765 43217'],
      ['stu_8a_09', '2024-0822', '09', 'Arjun Mehta', 'Deepak Mehta', '+91 98765 43218'],
      ['stu_8a_10', '2024-0823', '10', 'Sanya Kapoor', 'Sanjay Kapoor', '+91 98765 43219'],
      ['stu_8a_11', '2024-0824', '11', 'Devansh Singh', 'Manoj Singh', '+91 98765 43220'],
      ['stu_8a_12', '2024-0825', '12', 'Niharika Roy', 'Amitabh Roy', '+91 98765 43221']
    ];
    for (const [id, adm, roll, name, father, phone] of class8AStudents) {
      insertStudent.run(id, adm, roll, name, 'cls_8a', father, phone);
    }

    const otherStudents = [
      ['stu_8b_01', '2024-0901', '01', 'Reyansh Kulkarni', 'cls_8b', 'Ashok Kulkarni', '+91 98220 11001'],
      ['stu_8b_02', '2024-0902', '02', 'Tara Bansal', 'cls_8b', 'Rohit Bansal', '+91 98220 11002'],
      ['stu_8b_03', '2024-0903', '03', 'Yashwant Rao', 'cls_8b', 'Mohan Rao', '+91 98220 11003'],
      ['stu_9a_01', '2023-0411', '01', 'Aditi Saxena', 'cls_9a', 'Pankaj Saxena', '+91 98220 12001'],
      ['stu_9a_02', '2023-0412', '02', 'Karan Malhotra', 'cls_9a', 'Rajiv Malhotra', '+91 98220 12002'],
      ['stu_10a_01', '2022-0105', '01', 'Rohan Tiwari', 'cls_10a', 'Anil Tiwari', '+91 98220 13001'],
      ['stu_6b_01', '2025-0612', '01', 'Ananya Mishra', 'cls_6b', 'Vivek Mishra', '+91 98220 14001'],
      ['stu_5a_01', '2026-0501', '01', 'Pranav Yadav', 'cls_5a', 'Dinesh Yadav', '+91 98220 15001']
    ];
    for (const [id, adm, roll, name, clsId, father, phone] of otherStudents) {
      insertStudent.run(id, adm, roll, name, clsId, father, phone);
    }

    // Seed Fee Ledger items
    const insertFee = db.prepare(`
      INSERT INTO fee_items (id, student_id, academic_year, fee_head, due_date, amount, paid_amount, status, receipt_no)
      VALUES (?, ?, '2026-27', ?, ?, ?, ?, ?, ?)
    `);
    insertFee.run('fee_ap_q3', 'stu_8a_01', 'Tuition Fee Q3', '10/12/2026', 12500, 0, 'Pending', '');
    insertFee.run('fee_ap_lab', 'stu_8a_01', 'Computer Lab Fee', '10/12/2026', 1200, 0, 'Pending', '');
    insertFee.run('fee_ap_exm', 'stu_8a_01', 'Exam Fee', '10/12/2026', 800, 0, 'Pending', '');
    insertFee.run('fee_ap_late', 'stu_8a_01', 'Late Fee', '15/12/2026', 200, 0, 'Pending', '');
    insertFee.run('fee_ap_q2', 'stu_8a_01', 'Tuition Fee Q2', '10/09/2026', 12500, 12500, 'Paid', 'REC-2026-3890');
    insertFee.run('fee_ap_q1', 'stu_8a_01', 'Tuition Fee Q1', '10/06/2026', 12500, 12500, 'Paid', 'REC-2026-3102');

    insertFee.run('fee_as_q3', 'stu_8a_02', 'Tuition Fee Q3', '10/12/2026', 12500, 0, 'Pending', '');
    insertFee.run('fee_as_exm', 'stu_8a_02', 'Exam Fee', '10/12/2026', 800, 0, 'Pending', '');
    insertFee.run('fee_kv_q3', 'stu_8a_03', 'Tuition Fee Q3', '10/12/2026', 12500, 0, 'Pending', '');
    insertFee.run('fee_rk_q3', 'stu_8b_01', 'Tuition Fee Q3', '10/12/2026', 12500, 0, 'Pending', '');
    insertFee.run('fee_am_q3', 'stu_6b_01', 'Tuition Fee Q3', '10/12/2026', 11000, 11000, 'Paid', 'REC-2026-4411');

    // Seed Sample Fee Receipts (Immutable history)
    const insertReceipt = db.prepare(`
      INSERT INTO fee_receipts (
        id, receipt_no, offline_serial, student_id, academic_year, total_amount,
        payment_mode, txn_ref, items_json, collected_by_emp_id, collected_by_name, issued_at
      ) VALUES (?, ?, '', ?, '2026-27', ?, ?, ?, ?, ?, ?, ?)
    `);
    insertReceipt.run(
      'rcp_4411', 'REC-2026-4411', 'stu_6b_01', 13300, 'UPI', 'UPI/432891008812',
      JSON.stringify([{ fee_head: 'Tuition Fee Q3 + Lab', amount: 13300 }]),
      'EMP-112', 'Meera Nair', `${todayStr} 11:42 AM`
    );
    insertReceipt.run(
      'rcp_4410', 'REC-2026-4410', 'stu_10a_01', 15800, 'Card', 'POS/882190',
      JSON.stringify([{ fee_head: 'Tuition Fee Q3 + Board Fee', amount: 15800 }]),
      'EMP-112', 'Meera Nair', `${todayStr} 10:55 AM`
    );
    insertReceipt.run(
      'rcp_4409', 'REC-2026-4409', 'stu_8a_01', 12500, 'Cash', 'CASH-COUNTER-02',
      JSON.stringify([{ fee_head: 'Tuition Fee Q2', amount: 12500 }]),
      'EMP-104', 'Anita Verma', '10/09/2026 09:20 AM'
    );

    // Seed initial Attendance records for today in Class 8-A
    const insertAtt = db.prepare(`
      INSERT INTO attendance_records (
        id, academic_year, class_id, attendance_date, student_id, status, remark, marked_by_emp_id, device_id, synced_at
      ) VALUES (?, '2026-27', ?, ?, ?, ?, ?, 'EMP-108', 'seed', ?)
    `);
    const initialAtt = [
      ['stu_8a_01', 'Present', ''],
      ['stu_8a_02', 'Present', ''],
      ['stu_8a_03', 'Absent', 'Medical leave note'],
      ['stu_8a_04', 'Late', 'School bus delayed by 15 mins'],
      ['stu_8a_05', 'Present', ''],
      ['stu_8a_06', 'Unmarked', ''],
      ['stu_8a_07', 'Present', ''],
      ['stu_8a_08', 'Half-Day', 'Parent pickup at 12:30 PM'],
      ['stu_8a_09', 'Present', ''],
      ['stu_8a_10', 'Present', ''],
      ['stu_8a_11', 'Present', ''],
      ['stu_8a_12', 'Present', '']
    ];
    for (const [stuId, status, remark] of initialAtt) {
      insertAtt.run(`att_${stuId}_${todayStr.replace(/\//g, '')}`, 'cls_8a', todayStr, stuId, status, remark, nowIso);
    }

    // Seed Pending Approvals Queue
    const insertApproval = db.prepare(`
      INSERT INTO approval_queue (
        id, type, badge_label, title, subtitle, requester_emp_id, requester_name,
        target_ref, amount, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)
    `);
    insertApproval.run(
      'apr_1', 'leave', 'Teacher Leave', 'Rahul Sharma',
      'Class 5-A · 2 Days (15/12 – 16/12)', 'EMP-108', 'Rahul Sharma', 'cls_5a', 0, todayStr
    );
    insertApproval.run(
      'apr_2', 'discount', 'Fee Concession', '₹3,500',
      'Ananya Verma · Class 8-B (Sibling Quota)', 'EMP-104', 'Anita Verma', 'stu_8b_02', 3500, todayStr
    );
    insertApproval.run(
      'apr_3', 'attendance_unlock', 'Attendance Unlock', 'Class 8-A · Past Date',
      'Requested for 10/12/2026 correction', 'EMP-108', 'Rahul Sharma', `cls_8a|10/12/2026`, 0, todayStr
    );

    // Seed initial Audit Logs
    const insertAudit = db.prepare(`
      INSERT INTO audit_logs (id, actor_emp_id, actor_name, actor_role, action, target, details, ip, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, '127.0.0.1', ?)
    `);
    insertAudit.run('aud_1', 'EMP-112', 'Meera Nair', 'staff', 'FEE_RECEIPT_ISSUED', 'REC-2026-4411', 'Collected ₹13,300 via UPI', todayStr);
    insertAudit.run('aud_2', 'EMP-115', 'Vikram Joshi', 'teacher', 'ATTENDANCE_UNLOCK_REQ', 'Class 9-A', 'Requested unlock for past date', todayStr);
    insertAudit.run('aud_3', 'EMP-104', 'Anita Verma', 'staff', 'STUDENT_ADMISSION', 'Adm #2026-0501', 'Pranav Yadav enrolled in Class 5-A', todayStr);

    // Seed Session Allocations (Session 1 & Session 2 sample matrix — leaves EMP-108 & EMP-115 free in Session 2 & 3 for tests)
    const insertAlloc = db.prepare(`
      INSERT INTO session_allocations (id, academic_year, day_of_week, session_number, class_id, subject_id, teacher_emp_id, updated_at)
      VALUES (?, '2026-27', 'MON-SAT', ?, ?, ?, ?, ?)
    `);
    insertAlloc.run('alc_seed_1', 1, 'cls_8a', 'sub_math', 'EMP-108', nowIso);
    insertAlloc.run('alc_seed_2', 1, 'cls_9a', 'sub_sci', 'EMP-115', nowIso);
    insertAlloc.run('alc_seed_3', 2, 'cls_4c', 'sub_eng', 'EMP-119', nowIso);

    // Seed Batch 2 Circulars & Notices
    const insertNotice = db.prepare(`
      INSERT INTO notices (
        id, academic_year, title, body, category, priority, audience, audience_json,
        attachment, published_by, published_by_emp_id, published_by_role, is_pinned, is_archived, view_count, created_at
      ) VALUES (?, '2026-27', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `);
    insertNotice.run(
      'ntc_1',
      'Pre-Board Practical Invigilation Duty Roster',
      'All senior secondary science and computer faculty must report to the Examination Cell by 08:15 AM on 16/12/2026 for lab sealing and external examiner briefing.',
      'Urgent Alert', 'Urgent Pin', 'teachers', JSON.stringify(['All Teachers']),
      'Practical_Duty_Roster_2026.pdf', 'Anita Verma', 'EMP-104', 'staff', 1, 32, todayStr
    );
    insertNotice.run(
      'ntc_2',
      'Term-II Assessment Question Paper Submission',
      'Subject coordinators for Classes VI–X are requested to submit moderated Term-II question papers in sealed envelopes to the Academic Coordinator before 18/12/2026.',
      'Exam Schedule', 'Normal', 'teachers', JSON.stringify(['All Teachers']),
      '', 'Anita Verma', 'EMP-104', 'staff', 0, 29, '12/12/2026'
    );
    insertNotice.run(
      'ntc_3',
      'Winter Break Office & Maintenance Schedule',
      'The administrative office will operate from 09:30 AM to 01:30 PM during the winter recess (24/12/2026 to 02/01/2027). Estate & transport staff will follow rotational shifts.',
      'Holiday', 'Normal', 'staff', JSON.stringify(['Office Staff']),
      '', 'Anita Verma', 'EMP-104', 'staff', 0, 12, '10/12/2026'
    );
    insertNotice.run(
      'ntc_4',
      'Q3 Tuition & Transport Fee Due Date Notice',
      'Parents of Class 8-A are reminded that the Q3 fee installment is due by 15/12/2026. Online UPI and counter receipts are processed daily.',
      'Fee Reminder', 'Normal', 'parents', JSON.stringify(['Class 8-A Parents']),
      '', 'Anita Verma', 'EMP-104', 'staff', 0, 38, '08/12/2026'
    );

    // Seed Sample Exam Marks (Mid-Term Mathematics Class 8-A)
    const insertMark = db.prepare(`
      INSERT INTO exam_marks (
        id, academic_year, class_id, subject_id, exam_term, student_id,
        theory_marks, practical_marks, is_absent, remark, entered_by_emp_id, updated_at
      ) VALUES (?, '2026-27', 'cls_8a', 'sub_math', 'Mid-Term', ?, ?, ?, ?, ?, 'EMP-108', ?)
    `);
    insertMark.run('mrk_8a_01', 'stu_8a_01', 76, 20, 0, 'Excellent problem-solving', nowIso);
    insertMark.run('mrk_8a_02', 'stu_8a_02', 68, 18, 0, 'Consistent performance', nowIso);
    insertMark.run('mrk_8a_03', 'stu_8a_03', 64, 17, 0, 'Good algebraic accuracy', nowIso);
    insertMark.run('mrk_8a_04', 'stu_8a_04', 62, 16, 0, 'Good conceptual clarity', nowIso);
    insertMark.run('mrk_8a_05', 'stu_8a_05', null, 15, 0, '', nowIso);
    insertMark.run('mrk_8a_06', 'stu_8a_06', null, null, 1, 'Medical leave approved', nowIso);
    insertMark.run('mrk_8a_07', 'stu_8a_07', 71, 19, 0, 'Strong analytical skills', nowIso);
    insertMark.run('mrk_8a_08', 'stu_8a_08', 58, 17, 0, '', nowIso);

    db.prepare(`
      INSERT INTO exam_submissions (id, academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at)
      VALUES ('subm_8a_math_mt', '2026-27', 'cls_8a', 'sub_math', 'Mid-Term', 'Draft', 'EMP-108', '', ?)
    `).run(nowIso);

    // Seed Sample Homework & Study Material items
    const insertHw = db.prepare(`
      INSERT INTO homework_items (
        id, academic_year, class_id, subject_id, assignment_type, title, due_date, instructions,
        attachment_id, attachment_name, attachment_size, created_by_emp_id, created_by_name, view_count, created_at, updated_at
      ) VALUES (?, '2026-27', ?, ?, ?, ?, ?, ?, '', ?, ?, 'EMP-108', 'Rahul Sharma', ?, ?, ?)
    `);
    insertHw.run(
      'hw_1', 'cls_8a', 'sub_math', 'Daily Homework',
      'Quadratic Equations — Exercise 4.2', '26/12/2026',
      'Complete questions 1 to 10 in your fair notebook using the splitting the middle term method.',
      '', 0, 34, todayStr, nowIso
    );
    insertHw.run(
      'hw_2', 'cls_8b', 'sub_math', 'Practice Worksheet',
      'Linear Equations in One Variable — Word Problems', '25/12/2026',
      'Solve the 8 application-based word problems. Bring doubts to tomorrow remedial period.',
      '', 0, 38, todayStr, nowIso
    );
    insertHw.run(
      'hw_3', 'cls_9a', 'sub_math', 'Chapter Notes / PDF',
      'Coordinate Geometry — Summary & Formula Sheet', '24/12/2026',
      'Revision notes covering Cartesian plane, quadrants, and distance formula for Unit Test 2.',
      '', 0, 41, todayStr, nowIso
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  seedIfEmpty,
  formatTodayDDMMYYYY
};
