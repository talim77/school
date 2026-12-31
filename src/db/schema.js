'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_SCHOOL_ID = 'sch_default';

const DEFAULT_STAFF_PERMISSIONS = {
  students: { view: true, create: true, edit: true, delete: false },
  fees: { view: true, collect: true, requestDiscount: true, voidReceipt: false },
  academic: { view: true, edit: false },
  timetable: { view: true, edit: false },
  notices: { view: true, publish: false },
  audit: { view: false, modifySettings: false }
};

const IMMUTABILITY_TRIGGERS_SQL = `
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
`;

const INDEXES_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_receipts_offline_serial
    ON fee_receipts(school_id, offline_serial) WHERE offline_serial != '';
  CREATE INDEX IF NOT EXISTS idx_sessions_user_school ON sessions(school_id, user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_users_school_role_active ON users(school_id, role, active);
  CREATE INDEX IF NOT EXISTS idx_students_school_year_class ON students(school_id, academic_year, class_id, status);
  CREATE INDEX IF NOT EXISTS idx_fee_items_school_student_year ON fee_items(school_id, student_id, academic_year, status);
  CREATE INDEX IF NOT EXISTS idx_fee_receipts_school_year_stu ON fee_receipts(school_id, academic_year, student_id);
  CREATE INDEX IF NOT EXISTS idx_attendance_school_year_date ON attendance_records(school_id, academic_year, attendance_date, class_id);
  CREATE INDEX IF NOT EXISTS idx_approvals_school_status_type ON approval_queue(school_id, status, type);
  CREATE INDEX IF NOT EXISTS idx_approvals_school_requester ON approval_queue(school_id, requester_emp_id);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_school_actor ON audit_logs(school_id, actor_emp_id);
  CREATE INDEX IF NOT EXISTS idx_notices_school_year_arch ON notices(school_id, academic_year, is_archived);
  CREATE INDEX IF NOT EXISTS idx_homework_school_year_class ON homework_items(school_id, academic_year, class_id);
  CREATE INDEX IF NOT EXISTS idx_homework_attachment ON homework_items(school_id, attachment_id);
  CREATE INDEX IF NOT EXISTS idx_marks_school_year_cls_sub ON exam_marks(school_id, academic_year, class_id, subject_id, exam_term);
  CREATE INDEX IF NOT EXISTS idx_leaves_school_teacher_date ON teacher_leaves(school_id, teacher_emp_id, leave_date, status);
  CREATE INDEX IF NOT EXISTS idx_subs_school_year_date ON substitutions(school_id, academic_year, sub_date, substitute_teacher_emp_id);
  CREATE INDEX IF NOT EXISTS idx_alloc_school_year_day ON session_allocations(school_id, academic_year, day_of_week, session_number);
  CREATE INDEX IF NOT EXISTS idx_rooms_school_number ON rooms(school_id, room_number);
  CREATE INDEX IF NOT EXISTS idx_class_subjects_school_class ON class_subjects(school_id, class_id);
  CREATE INDEX IF NOT EXISTS idx_class_subjects_school_subject ON class_subjects(school_id, subject_id);
  CREATE INDEX IF NOT EXISTS idx_school_sessions_school_order ON school_sessions(school_id, slot_order);
`;

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');

  const needsMigration = detectLegacySingleTenantDb(db);
  if (needsMigration) {
    migrateLegacySingleTenantDb(db);
  }
  initSchema(db);
  return db;
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function hasColumn(db, tableName, colName) {
  if (!tableExists(db, tableName)) return false;
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return cols.some((c) => c.name === colName);
}

function ensureColumn(db, tableName, colName, colDef) {
  if (tableExists(db, tableName) && !hasColumn(db, tableName, colName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${colDef};`);
  }
}

function detectLegacySingleTenantDb(db) {
  return tableExists(db, 'users') && !hasColumn(db, 'users', 'school_id');
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schools (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      school_name TEXT NOT NULL,
      affiliation TEXT NOT NULL DEFAULT 'CBSE · Affiliation',
      attendance_cutoff_hour INTEGER NOT NULL DEFAULT 18 CHECK (attendance_cutoff_hour BETWEEN 0 AND 23),
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Legacy mirror kept read-safe for backward compatibility only if needed
    CREATE TABLE IF NOT EXISTS school_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      school_name TEXT NOT NULL,
      affiliation TEXT NOT NULL DEFAULT 'CBSE · Affiliation',
      attendance_cutoff_hour INTEGER NOT NULL DEFAULT 18,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS academic_years (
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      label TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (school_id, code)
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      emp_id TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      designation TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK (role IN ('admin', 'staff', 'teacher')),
      password_salt TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL DEFAULT '',
      invite_salt TEXT NOT NULL DEFAULT '',
      invite_hash TEXT NOT NULL DEFAULT '',
      invite_expires_at INTEGER NOT NULL DEFAULT 0,
      is_activated INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      permissions_json TEXT NOT NULL DEFAULT '{}',
      assigned_classes_json TEXT NOT NULL DEFAULT '[]',
      specialty_subject TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (school_id, emp_id),
      UNIQUE (school_id, email)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      academic_year TEXT NOT NULL DEFAULT '2026-27',
      remember_device INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS classes (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      section TEXT NOT NULL,
      display_name TEXT NOT NULL,
      room TEXT NOT NULL DEFAULT '',
      class_teacher_emp_id TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      UNIQUE (school_id, display_name)
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      room_number TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      building TEXT NOT NULL DEFAULT '',
      floor TEXT NOT NULL DEFAULT '',
      capacity INTEGER NOT NULL DEFAULT 40 CHECK (capacity >= 0),
      room_type TEXT NOT NULL DEFAULT 'Classroom',
      status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Maintenance')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (school_id, room_number)
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Core',
      description TEXT NOT NULL DEFAULT '',
      UNIQUE (school_id, name),
      UNIQUE (school_id, code)
    );

    CREATE TABLE IF NOT EXISTS class_subjects (
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      periods_per_week INTEGER NOT NULL DEFAULT 5 CHECK (periods_per_week BETWEEN 0 AND 48),
      is_mandatory INTEGER NOT NULL DEFAULT 1,
      default_teacher_emp_id TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (school_id, class_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS school_sessions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      slot_order INTEGER NOT NULL,
      slot_type TEXT NOT NULL DEFAULT 'teaching' CHECK (slot_type IN ('teaching', 'break')),
      session_number INTEGER,
      label TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 5 AND 240),
      updated_at TEXT NOT NULL,
      UNIQUE (school_id, slot_order)
    );

    CREATE TABLE IF NOT EXISTS session_allocations (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      day_of_week TEXT NOT NULL DEFAULT 'MON-SAT',
      session_number INTEGER NOT NULL CHECK (session_number BETWEEN 1 AND 8),
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      teacher_emp_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (school_id, academic_year, day_of_week, session_number, teacher_emp_id),
      UNIQUE (school_id, academic_year, day_of_week, session_number, class_id)
    );

    CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      adm_no TEXT NOT NULL,
      roll_no TEXT NOT NULL,
      name TEXT NOT NULL,
      class_id TEXT NOT NULL REFERENCES classes(id),
      father_name TEXT NOT NULL,
      father_phone TEXT NOT NULL,
      admission_date TEXT NOT NULL DEFAULT '',
      admission_type TEXT NOT NULL DEFAULT 'New Admission',
      previous_school TEXT NOT NULL DEFAULT '',
      gender TEXT NOT NULL DEFAULT '',
      academic_year TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Active',
      UNIQUE (school_id, adm_no)
    );

    CREATE TABLE IF NOT EXISTS fee_items (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      fee_head TEXT NOT NULL,
      due_date TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK (amount >= 0),
      paid_amount INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount >= 0 AND paid_amount <= amount),
      status TEXT NOT NULL CHECK (status IN ('Pending', 'Partial', 'Paid')),
      receipt_no TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS fee_receipts (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      receipt_no TEXT NOT NULL,
      offline_serial TEXT NOT NULL DEFAULT '',
      student_id TEXT NOT NULL REFERENCES students(id),
      academic_year TEXT NOT NULL,
      total_amount INTEGER NOT NULL CHECK (total_amount > 0),
      payment_mode TEXT NOT NULL CHECK (payment_mode IN ('Cash', 'UPI', 'Card', 'Bank Transfer')),
      txn_ref TEXT NOT NULL DEFAULT '',
      items_json TEXT NOT NULL,
      collected_by_emp_id TEXT NOT NULL,
      collected_by_name TEXT NOT NULL,
      issued_at TEXT NOT NULL,
      UNIQUE (school_id, receipt_no)
    );

    CREATE TABLE IF NOT EXISTS approval_queue (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL DEFAULT '2026-27',
      type TEXT NOT NULL CHECK (type IN ('leave', 'discount', 'attendance_unlock', 'marks_publish')),
      badge_label TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      requester_emp_id TEXT NOT NULL,
      requester_name TEXT NOT NULL,
      target_ref TEXT NOT NULL DEFAULT '',
      amount INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled')),
      decided_by TEXT NOT NULL DEFAULT '',
      decided_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      class_id TEXT NOT NULL REFERENCES classes(id),
      attendance_date TEXT NOT NULL,
      student_id TEXT NOT NULL REFERENCES students(id),
      status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Late', 'Half-Day', 'Leave', 'Unmarked')),
      remark TEXT NOT NULL DEFAULT '',
      marked_by_emp_id TEXT NOT NULL,
      device_id TEXT NOT NULL DEFAULT '',
      synced_at TEXT NOT NULL,
      UNIQUE (school_id, academic_year, class_id, attendance_date, student_id)
    );

    CREATE TABLE IF NOT EXISTS attendance_unlocks (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      class_id TEXT NOT NULL,
      attendance_date TEXT NOT NULL,
      unlocked_by TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      UNIQUE (school_id, academic_year, class_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}',
      actor_emp_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notices (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL DEFAULT '2026-27',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Academic',
      priority TEXT NOT NULL DEFAULT 'Normal',
      audience TEXT NOT NULL,
      audience_json TEXT NOT NULL DEFAULT '[]',
      attachment TEXT NOT NULL DEFAULT '',
      published_by TEXT NOT NULL,
      published_by_emp_id TEXT NOT NULL DEFAULT '',
      published_by_role TEXT NOT NULL DEFAULT '',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      view_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notice_views (
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}',
      notice_id TEXT NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
      user_emp_id TEXT NOT NULL,
      viewed_at TEXT NOT NULL,
      PRIMARY KEY (notice_id, user_emp_id)
    );

    CREATE TABLE IF NOT EXISTS exam_marks (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      exam_term TEXT NOT NULL,
      student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      theory_marks INTEGER,
      practical_marks INTEGER,
      is_absent INTEGER NOT NULL DEFAULT 0,
      remark TEXT NOT NULL DEFAULT '',
      entered_by_emp_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (school_id, academic_year, class_id, subject_id, exam_term, student_id)
    );

    CREATE TABLE IF NOT EXISTS exam_submissions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      exam_term TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Submitted', 'Published', 'Rejected')),
      submitted_by_emp_id TEXT NOT NULL DEFAULT '',
      approval_id TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE (school_id, academic_year, class_id, subject_id, exam_term)
    );

    CREATE TABLE IF NOT EXISTS homework_files (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
      uploaded_by_emp_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS homework_items (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      assignment_type TEXT NOT NULL CHECK (assignment_type IN ('Daily Homework', 'Practice Worksheet', 'Chapter Notes / PDF')),
      title TEXT NOT NULL,
      due_date TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '',
      attachment_id TEXT NOT NULL DEFAULT '',
      attachment_name TEXT NOT NULL DEFAULT '',
      attachment_size INTEGER NOT NULL DEFAULT 0,
      created_by_emp_id TEXT NOT NULL,
      created_by_name TEXT NOT NULL,
      view_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS phase2_parent_links (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      parent_phone TEXT NOT NULL,
      portal_enabled INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS phase3_bus_routes (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      route_code TEXT NOT NULL,
      vehicle_no TEXT NOT NULL DEFAULT '',
      driver_name TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 0,
      UNIQUE (school_id, route_code)
    );

    CREATE TABLE IF NOT EXISTS system_modules (
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Core Operations',
      phase TEXT NOT NULL DEFAULT 'Phase 1',
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (school_id, key)
    );

    CREATE TABLE IF NOT EXISTS teacher_leaves (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      teacher_emp_id TEXT NOT NULL,
      teacher_name TEXT NOT NULL,
      leave_date TEXT NOT NULL,
      leave_type TEXT NOT NULL CHECK (leave_type IN ('Casual Leave', 'Medical Leave', 'Duty / Exam Leave', 'Half-Day')),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled')),
      approval_id TEXT NOT NULL DEFAULT '',
      decided_by TEXT NOT NULL DEFAULT '',
      decided_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS substitutions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      sub_date TEXT NOT NULL,
      day_of_week TEXT NOT NULL DEFAULT 'MON-SAT',
      session_number INTEGER NOT NULL CHECK (session_number BETWEEN 1 AND 8),
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      absent_teacher_emp_id TEXT NOT NULL,
      substitute_teacher_emp_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      assigned_by_emp_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (school_id, academic_year, sub_date, session_number, substitute_teacher_emp_id),
      UNIQUE (school_id, academic_year, sub_date, session_number, class_id)
    );

    CREATE TABLE IF NOT EXISTS notification_reads (
      school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}',
      alert_id TEXT NOT NULL,
      user_emp_id TEXT NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (school_id, alert_id, user_emp_id)
    );

    ${IMMUTABILITY_TRIGGERS_SQL}
    ${INDEXES_SQL}
  `);

  // Non-destructive additive migrations for existing databases
  ensureColumn(db, 'classes', 'room_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'subjects', 'category', "TEXT NOT NULL DEFAULT 'Core'");
  ensureColumn(db, 'subjects', 'description', "TEXT NOT NULL DEFAULT ''");
}

function migrateLegacySingleTenantDb(db) {
  db.exec('PRAGMA legacy_alter_table = ON;');
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      DROP TRIGGER IF EXISTS prevent_fee_receipt_delete;
      DROP TRIGGER IF EXISTS prevent_fee_receipt_update;
      DROP TRIGGER IF EXISTS prevent_audit_log_delete;
      DROP TRIGGER IF EXISTS prevent_audit_log_update;

      CREATE TABLE IF NOT EXISTS schools (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        school_name TEXT NOT NULL,
        affiliation TEXT NOT NULL DEFAULT 'CBSE · Affiliation',
        attendance_cutoff_hour INTEGER NOT NULL DEFAULT 18 CHECK (attendance_cutoff_hour BETWEEN 0 AND 23),
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const nowIso = new Date().toISOString();
    let prof = null;
    if (tableExists(db, 'school_profile')) {
      prof = db.prepare('SELECT school_name, affiliation, attendance_cutoff_hour, updated_at FROM school_profile WHERE id = 1').get();
    }
    const cutoff = prof && Number.isInteger(prof.attendance_cutoff_hour) && prof.attendance_cutoff_hour >= 0 && prof.attendance_cutoff_hour <= 23
      ? prof.attendance_cutoff_hour
      : 18;
    db.prepare(`
      INSERT OR IGNORE INTO schools (id, code, school_name, affiliation, attendance_cutoff_hour, timezone, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'Asia/Kolkata', ?, ?)
    `).run(
      DEFAULT_SCHOOL_ID,
      'st-xavier',
      prof?.school_name || 'St. Xavier Public School',
      prof?.affiliation || 'CBSE · Affiliation',
      cutoff,
      prof?.updated_at || nowIso,
      prof?.updated_at || nowIso
    );

    const rebuildTable = (name, createNewSql, copySql) => {
      if (!tableExists(db, name)) return;
      db.exec(`ALTER TABLE ${name} RENAME TO ${name}_legacy_mt;`);
      db.exec(createNewSql);
      db.exec(copySql);
      db.exec(`DROP TABLE ${name}_legacy_mt;`);
    };

    rebuildTable('academic_years', `
      CREATE TABLE academic_years (
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        code TEXT NOT NULL,
        label TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (school_id, code)
      );`,
      `INSERT INTO academic_years (school_id, code, label, is_active)
       SELECT '${DEFAULT_SCHOOL_ID}', code, label, is_active FROM academic_years_legacy_mt;`
    );

    rebuildTable('users', `
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        emp_id TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        designation TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL CHECK (role IN ('admin', 'staff', 'teacher')),
        password_salt TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL DEFAULT '',
        invite_salt TEXT NOT NULL DEFAULT '',
        invite_hash TEXT NOT NULL DEFAULT '',
        invite_expires_at INTEGER NOT NULL DEFAULT 0,
        is_activated INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        permissions_json TEXT NOT NULL DEFAULT '{}',
        assigned_classes_json TEXT NOT NULL DEFAULT '[]',
        specialty_subject TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        UNIQUE (school_id, emp_id),
        UNIQUE (school_id, email)
      );`,
      `INSERT INTO users (
        id, school_id, emp_id, name, email, phone, designation, role,
        password_salt, password_hash, invite_salt, invite_hash, invite_expires_at,
        is_activated, active, permissions_json, assigned_classes_json, specialty_subject, created_at
      )
      SELECT
        id, '${DEFAULT_SCHOOL_ID}', emp_id, name, email, phone, designation, role,
        password_salt, password_hash, invite_salt, invite_hash, 0,
        is_activated, active, permissions_json, assigned_classes_json, specialty_subject, created_at
      FROM users_legacy_mt;`
    );

    rebuildTable('classes', `
      CREATE TABLE classes (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        section TEXT NOT NULL,
        display_name TEXT NOT NULL,
        room TEXT NOT NULL DEFAULT '',
        class_teacher_emp_id TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        UNIQUE (school_id, display_name)
      );`,
      `INSERT INTO classes (id, school_id, name, section, display_name, room, class_teacher_emp_id, sort_order)
       SELECT id, '${DEFAULT_SCHOOL_ID}', name, section, display_name, room, class_teacher_emp_id, COALESCE(sort_order, 0)
       FROM classes_legacy_mt;`
    );

    rebuildTable('subjects', `
      CREATE TABLE subjects (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        code TEXT NOT NULL,
        UNIQUE (school_id, name),
        UNIQUE (school_id, code)
      );`,
      `INSERT INTO subjects (id, school_id, name, code)
       SELECT id, '${DEFAULT_SCHOOL_ID}', name, code FROM subjects_legacy_mt;`
    );

    rebuildTable('session_allocations', `
      CREATE TABLE session_allocations (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL,
        day_of_week TEXT NOT NULL DEFAULT 'MON-SAT',
        session_number INTEGER NOT NULL CHECK (session_number BETWEEN 1 AND 8),
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        teacher_emp_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (school_id, academic_year, day_of_week, session_number, teacher_emp_id),
        UNIQUE (school_id, academic_year, day_of_week, session_number, class_id)
      );`,
      `INSERT INTO session_allocations (id, school_id, academic_year, day_of_week, session_number, class_id, subject_id, teacher_emp_id, updated_at)
       SELECT id, '${DEFAULT_SCHOOL_ID}', academic_year, day_of_week, session_number, class_id, subject_id, teacher_emp_id, updated_at
       FROM session_allocations_legacy_mt;`
    );

    rebuildTable('students', `
      CREATE TABLE students (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        adm_no TEXT NOT NULL,
        roll_no TEXT NOT NULL,
        name TEXT NOT NULL,
        class_id TEXT NOT NULL REFERENCES classes(id),
        father_name TEXT NOT NULL,
        father_phone TEXT NOT NULL,
        admission_date TEXT NOT NULL DEFAULT '',
        admission_type TEXT NOT NULL DEFAULT 'New Admission',
        previous_school TEXT NOT NULL DEFAULT '',
        gender TEXT NOT NULL DEFAULT '',
        academic_year TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Active',
        UNIQUE (school_id, adm_no)
      );`,
      `INSERT INTO students (
        id, school_id, adm_no, roll_no, name, class_id, father_name, father_phone,
        admission_date, admission_type, previous_school, gender, academic_year, status
      )
      SELECT
        id, '${DEFAULT_SCHOOL_ID}', adm_no, roll_no, name, class_id, father_name, father_phone,
        COALESCE(admission_date, ''), COALESCE(admission_type, 'New Admission'),
        COALESCE(previous_school, ''), COALESCE(gender, ''), academic_year, status
      FROM students_legacy_mt;`
    );

    rebuildTable('fee_items', `
      CREATE TABLE fee_items (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL,
        fee_head TEXT NOT NULL,
        due_date TEXT NOT NULL,
        amount INTEGER NOT NULL CHECK (amount >= 0),
        paid_amount INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount >= 0 AND paid_amount <= amount),
        status TEXT NOT NULL CHECK (status IN ('Pending', 'Partial', 'Paid')),
        receipt_no TEXT NOT NULL DEFAULT ''
      );`,
      `INSERT INTO fee_items (id, school_id, student_id, academic_year, fee_head, due_date, amount, paid_amount, status, receipt_no)
       SELECT id, '${DEFAULT_SCHOOL_ID}', student_id, academic_year, fee_head, due_date, amount, MIN(paid_amount, amount), status, receipt_no
       FROM fee_items_legacy_mt;`
    );

    rebuildTable('fee_receipts', `
      CREATE TABLE fee_receipts (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        receipt_no TEXT NOT NULL,
        offline_serial TEXT NOT NULL DEFAULT '',
        student_id TEXT NOT NULL REFERENCES students(id),
        academic_year TEXT NOT NULL,
        total_amount INTEGER NOT NULL CHECK (total_amount > 0),
        payment_mode TEXT NOT NULL CHECK (payment_mode IN ('Cash', 'UPI', 'Card', 'Bank Transfer')),
        txn_ref TEXT NOT NULL DEFAULT '',
        items_json TEXT NOT NULL,
        collected_by_emp_id TEXT NOT NULL,
        collected_by_name TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        UNIQUE (school_id, receipt_no)
      );`,
      `INSERT INTO fee_receipts (
        id, school_id, receipt_no, offline_serial, student_id, academic_year, total_amount,
        payment_mode, txn_ref, items_json, collected_by_emp_id, collected_by_name, issued_at
      )
      SELECT
        id, '${DEFAULT_SCHOOL_ID}', receipt_no, offline_serial, student_id, academic_year, total_amount,
        payment_mode, txn_ref, items_json, collected_by_emp_id, collected_by_name, issued_at
      FROM fee_receipts_legacy_mt;`
    );

    rebuildTable('approval_queue', `
      CREATE TABLE approval_queue (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL DEFAULT '2026-27',
        type TEXT NOT NULL CHECK (type IN ('leave', 'discount', 'attendance_unlock', 'marks_publish')),
        badge_label TEXT NOT NULL,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL,
        requester_emp_id TEXT NOT NULL,
        requester_name TEXT NOT NULL,
        target_ref TEXT NOT NULL DEFAULT '',
        amount INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled')),
        decided_by TEXT NOT NULL DEFAULT '',
        decided_at TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );`,
      `INSERT INTO approval_queue (
        id, school_id, academic_year, type, badge_label, title, subtitle,
        requester_emp_id, requester_name, target_ref, amount, status, decided_by, decided_at, created_at
      )
      SELECT
        id, '${DEFAULT_SCHOOL_ID}', '2026-27', type, badge_label, title, subtitle,
        requester_emp_id, requester_name, target_ref, amount, status, decided_by, decided_at, created_at
      FROM approval_queue_legacy_mt;`
    );

    rebuildTable('attendance_records', `
      CREATE TABLE attendance_records (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL,
        class_id TEXT NOT NULL REFERENCES classes(id),
        attendance_date TEXT NOT NULL,
        student_id TEXT NOT NULL REFERENCES students(id),
        status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Late', 'Half-Day', 'Leave', 'Unmarked')),
        remark TEXT NOT NULL DEFAULT '',
        marked_by_emp_id TEXT NOT NULL,
        device_id TEXT NOT NULL DEFAULT '',
        synced_at TEXT NOT NULL,
        UNIQUE (school_id, academic_year, class_id, attendance_date, student_id)
      );`,
      `INSERT INTO attendance_records (
        id, school_id, academic_year, class_id, attendance_date, student_id, status, remark, marked_by_emp_id, device_id, synced_at
      )
      SELECT
        id, '${DEFAULT_SCHOOL_ID}', academic_year, class_id, attendance_date, student_id, status, remark, marked_by_emp_id, device_id, synced_at
      FROM attendance_records_legacy_mt;`
    );

    rebuildTable('attendance_unlocks', `
      CREATE TABLE attendance_unlocks (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL,
        class_id TEXT NOT NULL,
        attendance_date TEXT NOT NULL,
        unlocked_by TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        UNIQUE (school_id, academic_year, class_id, attendance_date)
      );`,
      `INSERT INTO attendance_unlocks (id, school_id, academic_year, class_id, attendance_date, unlocked_by, expires_at)
       SELECT id, '${DEFAULT_SCHOOL_ID}', academic_year, class_id, attendance_date, unlocked_by, expires_at
       FROM attendance_unlocks_legacy_mt;`
    );

    rebuildTable('exam_marks', `
      CREATE TABLE exam_marks (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        exam_term TEXT NOT NULL,
        student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        theory_marks INTEGER,
        practical_marks INTEGER,
        is_absent INTEGER NOT NULL DEFAULT 0,
        remark TEXT NOT NULL DEFAULT '',
        entered_by_emp_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (school_id, academic_year, class_id, subject_id, exam_term, student_id)
      );`,
      `INSERT INTO exam_marks (
        id, school_id, academic_year, class_id, subject_id, exam_term, student_id,
        theory_marks, practical_marks, is_absent, remark, entered_by_emp_id, updated_at
      )
      SELECT
        id, '${DEFAULT_SCHOOL_ID}', academic_year, class_id, subject_id, exam_term, student_id,
        theory_marks, practical_marks, is_absent, remark, entered_by_emp_id, updated_at
      FROM exam_marks_legacy_mt;`
    );

    rebuildTable('exam_submissions', `
      CREATE TABLE exam_submissions (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        exam_term TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Submitted', 'Published', 'Rejected')),
        submitted_by_emp_id TEXT NOT NULL DEFAULT '',
        approval_id TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        UNIQUE (school_id, academic_year, class_id, subject_id, exam_term)
      );`,
      `INSERT INTO exam_submissions (
        id, school_id, academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at
      )
      SELECT
        id, '${DEFAULT_SCHOOL_ID}', academic_year, class_id, subject_id, exam_term, status, submitted_by_emp_id, approval_id, updated_at
      FROM exam_submissions_legacy_mt;`
    );

    rebuildTable('phase3_bus_routes', `
      CREATE TABLE phase3_bus_routes (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        route_code TEXT NOT NULL,
        vehicle_no TEXT NOT NULL DEFAULT '',
        driver_name TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 0,
        UNIQUE (school_id, route_code)
      );`,
      `INSERT INTO phase3_bus_routes (id, school_id, route_code, vehicle_no, driver_name, active)
       SELECT id, '${DEFAULT_SCHOOL_ID}', route_code, vehicle_no, driver_name, active FROM phase3_bus_routes_legacy_mt;`
    );

    rebuildTable('system_modules', `
      CREATE TABLE system_modules (
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        label TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Core Operations',
        phase TEXT NOT NULL DEFAULT 'Phase 1',
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (school_id, key)
      );`,
      `INSERT INTO system_modules (school_id, key, label, description, category, phase, enabled, updated_at)
       SELECT '${DEFAULT_SCHOOL_ID}', key, label, description, category, phase, enabled, updated_at
       FROM system_modules_legacy_mt;`
    );

    rebuildTable('substitutions', `
      CREATE TABLE substitutions (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}' REFERENCES schools(id) ON DELETE CASCADE,
        academic_year TEXT NOT NULL,
        sub_date TEXT NOT NULL,
        day_of_week TEXT NOT NULL DEFAULT 'MON-SAT',
        session_number INTEGER NOT NULL CHECK (session_number BETWEEN 1 AND 8),
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        absent_teacher_emp_id TEXT NOT NULL,
        substitute_teacher_emp_id TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        assigned_by_emp_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (school_id, academic_year, sub_date, session_number, substitute_teacher_emp_id),
        UNIQUE (school_id, academic_year, sub_date, session_number, class_id)
      );`,
      `INSERT INTO substitutions (
        id, school_id, academic_year, sub_date, day_of_week, session_number, class_id, subject_id,
        absent_teacher_emp_id, substitute_teacher_emp_id, reason, assigned_by_emp_id, created_at
      )
      SELECT
        id, '${DEFAULT_SCHOOL_ID}', academic_year, sub_date, day_of_week, session_number, class_id, subject_id,
        absent_teacher_emp_id, substitute_teacher_emp_id, reason, assigned_by_emp_id, created_at
      FROM substitutions_legacy_mt;`
    );

    rebuildTable('notification_reads', `
      CREATE TABLE notification_reads (
        school_id TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}',
        alert_id TEXT NOT NULL,
        user_emp_id TEXT NOT NULL,
        read_at TEXT NOT NULL,
        PRIMARY KEY (school_id, alert_id, user_emp_id)
      );`,
      `INSERT INTO notification_reads (school_id, alert_id, user_emp_id, read_at)
       SELECT '${DEFAULT_SCHOOL_ID}', alert_id, user_emp_id, read_at FROM notification_reads_legacy_mt;`
    );

    // Simple ALTER TABLE additions for tables whose PK/UNIQUE didn't change
    ensureColumn(db, 'sessions', 'school_id', `TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}'`);
    ensureColumn(db, 'audit_logs', 'school_id', `TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}'`);
    ensureColumn(db, 'notices', 'school_id', `TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}'`);
    ensureColumn(db, 'notice_views', 'school_id', `TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}'`);
    ensureColumn(db, 'homework_files', 'school_id', `TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}'`);
    ensureColumn(db, 'homework_items', 'school_id', `TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}'`);
    ensureColumn(db, 'phase2_parent_links', 'school_id', `TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}'`);
    ensureColumn(db, 'teacher_leaves', 'school_id', `TEXT NOT NULL DEFAULT '${DEFAULT_SCHOOL_ID}'`);

    db.exec(IMMUTABILITY_TRIGGERS_SQL);
    db.exec(INDEXES_SQL);
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA legacy_alter_table = OFF;');
  }
}

module.exports = {
  DEFAULT_SCHOOL_ID,
  DEFAULT_STAFF_PERMISSIONS,
  openDatabase
};
