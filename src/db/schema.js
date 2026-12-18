'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_STAFF_PERMISSIONS = {
  students: { view: true, create: true, edit: true, delete: false },
  fees: { view: true, collect: true, requestDiscount: true, voidReceipt: false },
  academic: { view: true, edit: false },
  timetable: { view: true, edit: false },
  notices: { view: true, publish: false },
  audit: { view: false, modifySettings: false }
};

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS school_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      school_name TEXT NOT NULL,
      affiliation TEXT NOT NULL DEFAULT 'CBSE · Affiliation',
      attendance_cutoff_hour INTEGER NOT NULL DEFAULT 18,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS academic_years (
      code TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      emp_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      designation TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK (role IN ('admin', 'staff', 'teacher')),
      password_salt TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL DEFAULT '',
      invite_salt TEXT NOT NULL DEFAULT '',
      invite_hash TEXT NOT NULL DEFAULT '',
      is_activated INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      permissions_json TEXT NOT NULL DEFAULT '{}',
      assigned_classes_json TEXT NOT NULL DEFAULT '[]',
      specialty_subject TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      academic_year TEXT NOT NULL DEFAULT '2026-27',
      remember_device INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS classes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      section TEXT NOT NULL,
      display_name TEXT NOT NULL UNIQUE,
      room TEXT NOT NULL DEFAULT '',
      class_teacher_emp_id TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE
    );

    -- Screen #6 & #13 Strict 4-Way Composite Lock:
    -- 1. Same teacher cannot take two classes in the same (year, day, session)
    -- 2. Same class cannot have two subjects/teachers in the same (year, day, session)
    CREATE TABLE IF NOT EXISTS session_allocations (
      id TEXT PRIMARY KEY,
      academic_year TEXT NOT NULL,
      day_of_week TEXT NOT NULL DEFAULT 'MON-SAT',
      session_number INTEGER NOT NULL CHECK (session_number BETWEEN 1 AND 8),
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      teacher_emp_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (academic_year, day_of_week, session_number, teacher_emp_id),
      UNIQUE (academic_year, day_of_week, session_number, class_id)
    );

    CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY,
      adm_no TEXT NOT NULL UNIQUE,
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
      status TEXT NOT NULL DEFAULT 'Active'
    );

    CREATE TABLE IF NOT EXISTS fee_items (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      academic_year TEXT NOT NULL,
      fee_head TEXT NOT NULL,
      due_date TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK (amount >= 0),
      paid_amount INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
      status TEXT NOT NULL CHECK (status IN ('Pending', 'Partial', 'Paid')),
      receipt_no TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS fee_receipts (
      id TEXT PRIMARY KEY,
      receipt_no TEXT NOT NULL UNIQUE,
      offline_serial TEXT NOT NULL DEFAULT '',
      student_id TEXT NOT NULL REFERENCES students(id),
      academic_year TEXT NOT NULL,
      total_amount INTEGER NOT NULL CHECK (total_amount > 0),
      payment_mode TEXT NOT NULL CHECK (payment_mode IN ('Cash', 'UPI', 'Card', 'Bank Transfer')),
      txn_ref TEXT NOT NULL DEFAULT '',
      items_json TEXT NOT NULL,
      collected_by_emp_id TEXT NOT NULL,
      collected_by_name TEXT NOT NULL,
      issued_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS approval_queue (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('leave', 'discount', 'attendance_unlock', 'marks_publish')),
      badge_label TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      requester_emp_id TEXT NOT NULL,
      requester_name TEXT NOT NULL,
      target_ref TEXT NOT NULL DEFAULT '',
      amount INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
      decided_by TEXT NOT NULL DEFAULT '',
      decided_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id TEXT PRIMARY KEY,
      academic_year TEXT NOT NULL,
      class_id TEXT NOT NULL REFERENCES classes(id),
      attendance_date TEXT NOT NULL,
      student_id TEXT NOT NULL REFERENCES students(id),
      status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Late', 'Half-Day', 'Unmarked')),
      remark TEXT NOT NULL DEFAULT '',
      marked_by_emp_id TEXT NOT NULL,
      device_id TEXT NOT NULL DEFAULT '',
      synced_at TEXT NOT NULL,
      UNIQUE (academic_year, class_id, attendance_date, student_id)
    );

    CREATE TABLE IF NOT EXISTS attendance_unlocks (
      id TEXT PRIMARY KEY,
      academic_year TEXT NOT NULL,
      class_id TEXT NOT NULL,
      attendance_date TEXT NOT NULL,
      unlocked_by TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      UNIQUE (academic_year, class_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_emp_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    -- Phase 1 Batch 2+ & Phase 2/3 modular schema hooks
    CREATE TABLE IF NOT EXISTS notices (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      audience TEXT NOT NULL,
      published_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notice_views (
      notice_id TEXT NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
      user_emp_id TEXT NOT NULL,
      viewed_at TEXT NOT NULL,
      PRIMARY KEY (notice_id, user_emp_id)
    );

    CREATE TABLE IF NOT EXISTS exam_marks (
      id TEXT PRIMARY KEY,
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
      UNIQUE (academic_year, class_id, subject_id, exam_term, student_id)
    );

    CREATE TABLE IF NOT EXISTS exam_submissions (
      id TEXT PRIMARY KEY,
      academic_year TEXT NOT NULL,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      exam_term TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Submitted', 'Published', 'Rejected')),
      submitted_by_emp_id TEXT NOT NULL DEFAULT '',
      approval_id TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE (academic_year, class_id, subject_id, exam_term)
    );

    CREATE TABLE IF NOT EXISTS homework_files (
      id TEXT PRIMARY KEY,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
      uploaded_by_emp_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS homework_items (
      id TEXT PRIMARY KEY,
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
      student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      parent_phone TEXT NOT NULL,
      portal_enabled INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS phase3_bus_routes (
      id TEXT PRIMARY KEY,
      route_code TEXT NOT NULL UNIQUE,
      vehicle_no TEXT NOT NULL DEFAULT '',
      driver_name TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 0
    );

    -- Batch 3: School System Modules, Teacher Leaves, and Smart Substitution Manager
    CREATE TABLE IF NOT EXISTS system_modules (
      key TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Core Operations',
      phase TEXT NOT NULL DEFAULT 'Phase 1',
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS teacher_leaves (
      id TEXT PRIMARY KEY,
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
      UNIQUE (academic_year, sub_date, session_number, substitute_teacher_emp_id),
      UNIQUE (academic_year, sub_date, session_number, class_id)
    );

    CREATE TABLE IF NOT EXISTS notification_reads (
      alert_id TEXT NOT NULL,
      user_emp_id TEXT NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (alert_id, user_emp_id)
    );

    -- Enforce immutability of issued fee receipts and audit logs at the database layer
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

  // Safe incremental column migrations for existing databases
  ensureColumn(db, 'notices', 'academic_year', "TEXT NOT NULL DEFAULT '2026-27'");
  ensureColumn(db, 'notices', 'category', "TEXT NOT NULL DEFAULT 'Academic'");
  ensureColumn(db, 'notices', 'priority', "TEXT NOT NULL DEFAULT 'Normal'");
  ensureColumn(db, 'notices', 'attachment', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'notices', 'audience_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'notices', 'published_by_emp_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'notices', 'published_by_role', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'notices', 'is_pinned', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'notices', 'is_archived', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'notices', 'view_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'classes', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'students', 'admission_date', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'students', 'admission_type', "TEXT NOT NULL DEFAULT 'New Admission'");
  ensureColumn(db, 'students', 'previous_school', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'students', 'gender', "TEXT NOT NULL DEFAULT ''");
}

function ensureColumn(db, tableName, colName, colDef) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!cols.some((c) => c.name === colName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${colDef};`);
  }
}

module.exports = {
  DEFAULT_STAFF_PERMISSIONS,
  openDatabase
};
