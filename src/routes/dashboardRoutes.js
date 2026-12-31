'use strict';

const { sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { getSchoolTimezone, formatTodayDDMMYYYY, getActiveAcademicYear, runInTransaction } = require('../utils/schoolTime');

async function handleDashboardRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/dashboard/summary (Strictly Principal / Admin only)
  if (req.method === 'GET' && pathname === '/api/dashboard/summary') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const todayStr = formatTodayDDMMYYYY(tz);
    const canSeeFees = true;
    const isAdmin = true;

    const totalStudents = db.prepare("SELECT COUNT(*) AS cnt FROM students WHERE school_id = ? AND academic_year = ? AND status = 'Active'").get(schoolId, ay).cnt;
    const newAdmissions = db.prepare("SELECT COUNT(*) AS cnt FROM students WHERE school_id = ? AND academic_year = ? AND status = 'Active' AND admission_type = 'New Admission'").get(schoolId, ay).cnt;
    const totalClasses = db.prepare('SELECT COUNT(*) AS cnt FROM classes WHERE school_id = ?').get(schoolId).cnt;
    const totalTeachers = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE school_id = ? AND role = 'teacher' AND active = 1").get(schoolId).cnt;

    const pendingDuesRow = canSeeFees
      ? db.prepare("SELECT COALESCE(SUM(amount - paid_amount), 0) AS due FROM fee_items WHERE school_id = ? AND academic_year = ? AND status != 'Paid'").get(schoolId, ay)
      : { due: 0 };
    const todayReceipts = canSeeFees
      ? db.prepare('SELECT COALESCE(SUM(total_amount), 0) AS total FROM fee_receipts WHERE school_id = ? AND academic_year = ? AND issued_at LIKE ?').get(schoolId, ay, `${todayStr}%`)
      : { total: 0 };
    const allReceiptsTotal = canSeeFees
      ? db.prepare('SELECT COALESCE(SUM(total_amount), 0) AS total FROM fee_receipts WHERE school_id = ? AND academic_year = ?').get(schoolId, ay).total
      : 0;

    const attTotals = db.prepare(`
      SELECT
        COUNT(*) AS marked,
        SUM(CASE WHEN status IN ('Present', 'Late', 'Half-Day') THEN 1 ELSE 0 END) AS present_cnt
      FROM attendance_records
      WHERE school_id = ? AND academic_year = ? AND attendance_date = ? AND status != 'Unmarked'
    `).get(schoolId, ay, todayStr);

    const attendancePct = attTotals.marked > 0
      ? Number(((attTotals.present_cnt / attTotals.marked) * 100).toFixed(1))
      : null;

    const approvals = isAdmin
      ? db.prepare(`
          SELECT id, academic_year, type, badge_label, title, subtitle, requester_emp_id, requester_name, target_ref, amount, status, created_at
          FROM approval_queue
          WHERE school_id = ? AND status = 'Pending'
          ORDER BY rowid DESC
          LIMIT 12
        `).all(schoolId)
      : [];

    const classSummary = db.prepare(`
      SELECT
        c.id,
        c.display_name,
        COUNT(DISTINCT s.id) AS total_students,
        COALESCE(SUM(CASE WHEN a.status IN ('Present', 'Late', 'Half-Day') THEN 1 ELSE 0 END), 0) AS present_count,
        COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
      FROM classes c
      LEFT JOIN students s ON s.school_id = c.school_id AND s.class_id = c.id AND s.academic_year = ? AND s.status = 'Active'
      LEFT JOIN attendance_records a ON a.school_id = s.school_id AND a.student_id = s.id AND a.attendance_date = ? AND a.academic_year = ?
      WHERE c.school_id = ?
      GROUP BY c.id, c.display_name, c.sort_order
      HAVING total_students > 0
      ORDER BY c.sort_order ASC, c.display_name ASC
    `).all(ay, todayStr, ay, schoolId).map((row) => {
      const marked = row.present_count + row.absent_count;
      const pct = marked > 0 ? Number(((row.present_count / marked) * 100).toFixed(1)) : null;
      return {
        classId: row.id,
        className: row.display_name,
        totalStudents: row.total_students,
        present: row.present_count,
        absent: row.absent_count,
        marked,
        attendancePct: pct
      };
    });

    const recentAudit = isAdmin
      ? db.prepare('SELECT id, actor_emp_id, actor_name, actor_role, action, target, details, created_at FROM audit_logs WHERE school_id = ? ORDER BY rowid DESC LIMIT 8').all(schoolId)
      : [];

    const stageRows = db.prepare(`
      SELECT
        CASE
          WHEN c.sort_order BETWEEN 1 AND 3 THEN 'Pre-Primary'
          WHEN c.sort_order BETWEEN 4 AND 13 THEN 'Primary (1–5)'
          WHEN c.sort_order BETWEEN 14 AND 16 THEN 'Middle (6–8)'
          WHEN c.sort_order BETWEEN 17 AND 18 THEN 'Secondary (9–10)'
          ELSE 'Sr. Secondary (11–12)'
        END AS stage,
        MIN(c.sort_order) AS stage_order,
        COUNT(DISTINCT c.id) AS class_count,
        COUNT(s.id) AS enrolled
      FROM classes c
      LEFT JOIN students s ON s.school_id = c.school_id AND s.class_id = c.id AND s.academic_year = ? AND s.status = 'Active'
      WHERE c.school_id = ?
      GROUP BY stage
      ORDER BY stage_order ASC
    `).all(ay, schoolId);

    const stageSeries = stageRows.map((row) => ({
      stage: row.stage,
      classCount: row.class_count,
      enrolled: row.enrolled,
      capacity: Math.max(row.enrolled, row.class_count * 30)
    }));

    return sendJson(res, 200, {
      academicYear: ay,
      today: todayStr,
      kpis: {
        totalStudents,
        newAdmissions,
        totalClasses,
        totalTeachers,
        todayAttendancePct: attendancePct,
        attendanceMarkedCount: attTotals.marked,
        todayFeeCollection: todayReceipts.total,
        pendingDues: pendingDuesRow.due,
        allReceiptsTotal,
        pendingApprovals: approvals.length,
        canSeeFees
      },
      stageSeries,
      approvals,
      classSummary,
      recentAudit
    });
  }

  // GET /api/dashboard/staff-summary (Screen #13: Staff Operations Dashboard)
  if (req.method === 'GET' && pathname === '/api/dashboard/staff-summary') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['staff', 'admin'])) return true;

    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const todayStr = formatTodayDDMMYYYY(tz);
    const user = session.user;
    const canStudents = user.role === 'admin' || Boolean(user.permissions?.students?.view);
    const canFees = user.role === 'admin' || Boolean(user.permissions?.fees?.view);
    const canTimetable = user.role === 'admin' || Boolean(user.permissions?.timetable?.view);
    const canNotices = user.role === 'admin' || Boolean(user.permissions?.notices?.view);

    const totalStudents = canStudents
      ? db.prepare("SELECT COUNT(*) AS cnt FROM students WHERE school_id = ? AND academic_year = ? AND status = 'Active'").get(schoolId, ay).cnt
      : 0;
    const newAdmissions = canStudents
      ? db.prepare("SELECT COUNT(*) AS cnt FROM students WHERE school_id = ? AND academic_year = ? AND status = 'Active' AND admission_type = 'New Admission'").get(schoolId, ay).cnt
      : 0;

    const todayFeeRow = canFees
      ? db.prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(total_amount), 0) AS total FROM fee_receipts WHERE school_id = ? AND academic_year = ? AND issued_at LIKE ?').get(schoolId, ay, `${todayStr}%`)
      : { cnt: 0, total: 0 };
    const pendingDues = canFees
      ? db.prepare("SELECT COALESCE(SUM(amount - paid_amount), 0) AS due FROM fee_items WHERE school_id = ? AND academic_year = ? AND status != 'Paid'").get(schoolId, ay).due
      : 0;

    const recentReceipts = canFees
      ? db.prepare(`
          SELECT r.id, r.receipt_no, r.total_amount, r.payment_mode, r.issued_at, r.collected_by_name,
                 s.name AS student_name, s.adm_no, c.display_name AS class_name
          FROM fee_receipts r
          JOIN students s ON s.id = r.student_id AND s.school_id = r.school_id
          JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
          WHERE r.school_id = ? AND r.academic_year = ?
          ORDER BY r.rowid DESC LIMIT 8
        `).all(schoolId, ay)
      : [];

    const myRequests = db.prepare(`
      SELECT id, type, badge_label, title, subtitle, amount, status, created_at, decided_by
      FROM approval_queue
      WHERE school_id = ? AND requester_emp_id = ?
      ORDER BY rowid DESC LIMIT 6
    `).all(schoolId, user.empId);

    const pendingLeavesCount = canTimetable
      ? db.prepare("SELECT COUNT(*) AS cnt FROM teacher_leaves WHERE school_id = ? AND leave_date = ? AND status IN ('Approved', 'Pending')").get(schoolId, todayStr).cnt
      : 0;
    const substitutionsToday = canTimetable
      ? db.prepare('SELECT COUNT(*) AS cnt FROM substitutions WHERE school_id = ? AND academic_year = ? AND sub_date = ?').get(schoolId, ay, todayStr).cnt
      : 0;

    const notices = canNotices
      ? db.prepare(`
          SELECT id, title, category, priority, created_at
          FROM notices
          WHERE school_id = ? AND academic_year = ? AND is_archived = 0 AND audience IN ('all', 'staff')
          ORDER BY is_pinned DESC, rowid DESC LIMIT 5
        `).all(schoolId, ay)
      : [];

    return sendJson(res, 200, {
      academicYear: ay,
      today: todayStr,
      permissions: user.permissions || {},
      kpis: {
        totalStudents,
        newAdmissions,
        todayFeeTotal: todayFeeRow.total,
        todayReceiptCount: todayFeeRow.cnt,
        pendingDues,
        myPendingRequests: myRequests.filter((r) => r.status === 'Pending').length,
        pendingLeavesCount,
        substitutionsToday
      },
      recentReceipts,
      myRequests,
      notices
    });
  }

  // GET /api/approvals?status=Pending|History|All&q=... (Strictly Principal / Admin only)
  if (req.method === 'GET' && pathname === '/api/approvals') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const schoolId = session.schoolId;
    const urlObj = new URL(req.url, 'http://localhost');
    const statusFilter = sanitizeText(urlObj.searchParams.get('status') || 'All', 20);
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 60).toLowerCase();

    const rows = db.prepare(`
      SELECT id, academic_year, type, badge_label, title, subtitle, requester_emp_id, requester_name,
             target_ref, amount, status, decided_by, decided_at, created_at
      FROM approval_queue
      WHERE school_id = ?
      ORDER BY rowid DESC
    `).all(schoolId);

    const pendingCount = rows.filter((r) => r.status === 'Pending').length;
    const filtered = rows.filter((r) => {
      if (statusFilter === 'Pending' && r.status !== 'Pending') return false;
      if (statusFilter === 'History' && r.status === 'Pending') return false;
      if (q) {
        const hay = `${r.badge_label} ${r.title} ${r.subtitle} ${r.requester_name} ${r.requester_emp_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return sendJson(res, 200, { approvals: filtered, pendingCount });
  }

  // POST /api/approvals/:id/decision (Strictly Principal / Admin only, atomic transaction)
  const decisionMatch = pathname.match(/^\/api\/approvals\/([a-zA-Z0-9_-]+)\/decision$/);
  if (req.method === 'POST' && decisionMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const schoolId = session.schoolId;
    const approvalId = decisionMatch[1];
    const body = await readJsonBody(req);
    const decision = sanitizeText(body.decision, 20);
    if (!['Approved', 'Rejected'].includes(decision)) {
      return sendJson(res, 400, { error: 'Decision must be Approved or Rejected' });
    }

    let result;
    try {
      result = runInTransaction(db, () => {
        const row = db.prepare('SELECT * FROM approval_queue WHERE id = ? AND school_id = ?').get(approvalId, schoolId);
        if (!row) {
          throw Object.assign(new Error('Approval request not found'), { statusCode: 404 });
        }
        if (row.status !== 'Pending') {
          throw Object.assign(new Error(`Request is already ${row.status}`), { statusCode: 409 });
        }

        const nowIso = new Date().toISOString();
        const upd = db.prepare(`
          UPDATE approval_queue
          SET status = ?, decided_by = ?, decided_at = ?
          WHERE id = ? AND school_id = ? AND status = 'Pending'
        `).run(decision, session.user.empId, nowIso, approvalId, schoolId);
        if (!upd.changes) {
          throw Object.assign(new Error('Request was already decided concurrently'), { statusCode: 409 });
        }

        const reqAy = row.academic_year || session.academicYear || getActiveAcademicYear(db, schoolId);
        let extraDetails = '';

        // 1. Discount / Fee Concession: ACTUALLY adjust student's pending fee_items!
        if (decision === 'Approved' && row.type === 'discount' && row.target_ref && row.amount > 0) {
          const pendingItems = db.prepare(`
            SELECT * FROM fee_items
            WHERE school_id = ? AND student_id = ? AND academic_year = ? AND status != 'Paid' AND amount > paid_amount
            ORDER BY CASE WHEN fee_head LIKE '%School Monthly Fee%' THEN 0 ELSE 1 END, rowid ASC
          `).all(schoolId, row.target_ref, reqAy);

          const totalAvailableDue = pendingItems.reduce((sum, f) => sum + (f.amount - f.paid_amount), 0);
          if (totalAvailableDue <= 0) {
            throw Object.assign(new Error('Student has no remaining pending fee balance for this concession.'), { statusCode: 409 });
          }

          let remainingDiscount = Math.min(Math.round(row.amount), totalAvailableDue);
          let appliedTotal = 0;
          for (const item of pendingItems) {
            if (remainingDiscount <= 0) break;
            const itemDue = item.amount - item.paid_amount;
            const reduceBy = Math.min(itemDue, remainingDiscount);
            const newAmount = item.amount - reduceBy;
            const newStatus = item.paid_amount >= newAmount ? 'Paid' : (item.paid_amount > 0 ? 'Partial' : 'Pending');
            db.prepare('UPDATE fee_items SET amount = ?, status = ? WHERE id = ? AND school_id = ?')
              .run(newAmount, newStatus, item.id, schoolId);
            remainingDiscount -= reduceBy;
            appliedTotal += reduceBy;
          }
          extraDetails = ` · Applied ₹${appliedTotal.toLocaleString('en-IN')} concession to ledger`;
        }

        // 2. Attendance unlock approved: grant 24h edit window in the REQUEST's academic year
        if (decision === 'Approved' && row.type === 'attendance_unlock' && row.target_ref.includes('|')) {
          const [classId, dateStr] = row.target_ref.split('|');
          const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          db.prepare(`
            INSERT INTO attendance_unlocks (id, school_id, academic_year, class_id, attendance_date, unlocked_by, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(school_id, academic_year, class_id, attendance_date)
            DO UPDATE SET unlocked_by = excluded.unlocked_by, expires_at = excluded.expires_at
          `).run(`ulk_${schoolId}_${classId}_${dateStr.replace(/\//g, '')}`, schoolId, reqAy, classId, dateStr, session.user.empId, expiresAt);
        }

        // 3. Marks publish approved/rejected: update matching exam_submissions row safely
        if (row.type === 'marks_publish' && row.target_ref.includes('|')) {
          const parts = row.target_ref.split('|');
          if (parts.length >= 3) {
            const [classId, subjectId, examTerm] = parts;
            const nextStatus = decision === 'Approved' ? 'Published' : 'Rejected';
            db.prepare(`
              UPDATE exam_submissions
              SET status = ?, updated_at = ?
              WHERE school_id = ? AND academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
                AND (approval_id = ? OR approval_id = '')
            `).run(nextStatus, nowIso, schoolId, reqAy, classId, subjectId, examTerm, approvalId);
          }
        }

        // 4. Teacher leave approved/rejected: sync teacher_leaves status
        if (row.type === 'leave' && row.target_ref) {
          db.prepare(`
            UPDATE teacher_leaves
            SET status = ?, decided_by = ?, decided_at = ?
            WHERE school_id = ? AND (id = ? OR approval_id = ?)
          `).run(decision, session.user.empId, nowIso, schoolId, row.target_ref, approvalId);
        }

        recordAuditLog(db, req, session.user, `APPROVAL_${decision.toUpperCase()}`, row.id, `${row.badge_label}: ${row.title} (${row.subtitle})${extraDetails}`, schoolId);
        return { id: approvalId, status: decision, appliedDetails: extraDetails };
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Approval update failed' });
    }

    return sendJson(res, 200, result);
  }

  // GET /api/audit-logs (Strictly Principal / Admin only — SQL-side filtering!)
  if (req.method === 'GET' && pathname === '/api/audit-logs') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;
    const urlObj = new URL(req.url, 'http://localhost');
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 60).toLowerCase();
    const category = sanitizeText(urlObj.searchParams.get('category') || 'all', 40);

    const where = ['school_id = ?'];
    const params = [schoolId];

    if (category && category !== 'all') {
      if (category === 'Admissions') where.push("UPPER(action) LIKE '%STUDENT%'");
      else if (category === 'Fee Receipts') where.push("UPPER(action) LIKE '%FEE%'");
      else if (category === 'Permissions') where.push("(UPPER(action) LIKE '%PERM%' OR UPPER(action) LIKE '%USER%' OR UPPER(action) LIKE '%INVITE%')");
      else if (category === 'Attendance Unlocks') where.push("UPPER(action) LIKE '%ATTENDANCE%'");
      else if (category === 'Academic') where.push("(UPPER(action) LIKE '%SESSION%' OR UPPER(action) LIKE '%MARKS%' OR UPPER(action) LIKE '%HOMEWORK%')");
      else if (category === 'Notices') where.push("UPPER(action) LIKE '%NOTICE%'");
      else if (category === 'Logins') where.push("(UPPER(action) LIKE '%LOGIN%' OR UPPER(action) LIKE '%SETUP%' OR UPPER(action) LIKE '%ACTIVAT%' OR UPPER(action) LIKE '%SCHOOL_REGISTERED%')");
    }

    if (q) {
      const like = `%${q}%`;
      where.push('(LOWER(actor_name) LIKE ? OR LOWER(actor_emp_id) LIKE ? OR LOWER(action) LIKE ? OR LOWER(target) LIKE ? OR LOWER(details) LIKE ?)');
      params.push(like, like, like, like, like);
    }

    const filtered = db.prepare(`
      SELECT id, actor_emp_id, actor_name, actor_role, action, target, details, created_at
      FROM audit_logs
      WHERE ${where.join(' AND ')}
      ORDER BY rowid DESC
      LIMIT 200
    `).all(...params);
    return sendJson(res, 200, { logs: filtered });
  }

  // GET /api/search?q=... (Role-scoped & tenant-scoped global search)
  if (req.method === 'GET' && pathname === '/api/search') {
    if (!requireAuth(req, res, ctx)) return true;
    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 60).toLowerCase();
    if (!q) return sendJson(res, 200, { results: [] });

    const like = `%${q}%`;
    const results = [];
    const user = session.user;
    const basePath = ctx.basePath || '';

    if (user.role === 'admin' || user.permissions?.students?.view) {
      const stuRows = db.prepare(`
        SELECT s.id, s.adm_no, s.name, c.display_name AS class_name
        FROM students s JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
        WHERE s.school_id = ? AND s.academic_year = ? AND s.status = 'Active'
          AND (LOWER(s.name) LIKE ? OR LOWER(s.adm_no) LIKE ? OR s.father_phone LIKE ?)
        ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC
        LIMIT 8
      `).all(schoolId, ay, like, like, like);
      for (const s of stuRows) {
        results.push({ type: 'Student', label: `${s.name} (${s.adm_no})`, meta: s.class_name, url: `${basePath}/students.html?adm=${encodeURIComponent(s.adm_no)}` });
      }
    }

    if (user.role === 'admin') {
      const staffRows = db.prepare(`
        SELECT emp_id, name, role, designation FROM users
        WHERE school_id = ? AND (LOWER(name) LIKE ? OR LOWER(emp_id) LIKE ?)
        LIMIT 5
      `).all(schoolId, like, like);
      for (const u of staffRows) {
        results.push({ type: u.role.toUpperCase(), label: `${u.name} (${u.emp_id})`, meta: u.designation, url: `${basePath}/roles.html` });
      }
    }

    return sendJson(res, 200, { results });
  }

  return false;
}

module.exports = { handleDashboardRoutes };
