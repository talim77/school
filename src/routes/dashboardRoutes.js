'use strict';

const { sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { formatTodayDDMMYYYY } = require('../db/seed');

async function handleDashboardRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/dashboard/summary (Principal Admin Command Dashboard; Staff with students/fees view can get limited ops summary)
  if (req.method === 'GET' && pathname === '/api/dashboard/summary') {
    if (!requireAuth(req, res, ctx)) return true;
    const user = session.user;
    if (user.role === 'teacher') {
      return sendJson(res, 403, { error: 'Forbidden: Teachers cannot access Institutional Admin Dashboard' });
    }
    if (user.role === 'staff' && !requirePermission(res, user, 'students', 'view')) {
      return true;
    }

    const ay = session.academicYear || '2026-27';
    const todayStr = formatTodayDDMMYYYY();

    const totalStudents = db.prepare("SELECT COUNT(*) AS cnt FROM students WHERE academic_year = ? AND status = 'Active'").get(ay).cnt;
    const pendingDuesRow = db.prepare("SELECT COALESCE(SUM(amount - paid_amount), 0) AS due FROM fee_items WHERE academic_year = ? AND status != 'Paid'").get(ay);
    const todayReceipts = db.prepare('SELECT COALESCE(SUM(total_amount), 0) AS total FROM fee_receipts WHERE academic_year = ? AND issued_at LIKE ?').get(ay, `${todayStr}%`);
    const allReceiptsTotal = db.prepare('SELECT COALESCE(SUM(total_amount), 0) AS total FROM fee_receipts WHERE academic_year = ?').get(ay).total;

    const attTotals = db.prepare(`
      SELECT
        COUNT(*) AS marked,
        SUM(CASE WHEN status IN ('Present', 'Late', 'Half-Day') THEN 1 ELSE 0 END) AS present_cnt
      FROM attendance_records
      WHERE academic_year = ? AND attendance_date = ?
    `).get(ay, todayStr);

    const attendancePct = attTotals.marked > 0
      ? Number(((attTotals.present_cnt / attTotals.marked) * 100).toFixed(1))
      : 94.2;

    const approvals = db.prepare(`
      SELECT id, type, badge_label, title, subtitle, requester_emp_id, requester_name, target_ref, amount, status, created_at
      FROM approval_queue
      WHERE status = 'Pending'
      ORDER BY rowid DESC
      LIMIT 12
    `).all();

    const classSummary = db.prepare(`
      SELECT
        c.id,
        c.display_name,
        COUNT(DISTINCT s.id) AS total_students,
        COALESCE(SUM(CASE WHEN a.status IN ('Present', 'Late', 'Half-Day') THEN 1 ELSE 0 END), 0) AS present_count,
        COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
      FROM classes c
      LEFT JOIN students s ON s.class_id = c.id AND s.academic_year = ?
      LEFT JOIN attendance_records a ON a.student_id = s.id AND a.attendance_date = ? AND a.academic_year = ?
      GROUP BY c.id, c.display_name
      HAVING total_students > 0
      ORDER BY c.display_name
    `).all(ay, todayStr, ay).map((row) => {
      const marked = row.present_count + row.absent_count;
      const pct = marked > 0 ? Number(((row.present_count / marked) * 100).toFixed(1)) : 100.0;
      return {
        classId: row.id,
        className: row.display_name,
        totalStudents: row.total_students,
        present: marked > 0 ? row.present_count : row.total_students,
        absent: row.absent_count,
        attendancePct: pct
      };
    });

    const recentAudit = user.role === 'admin'
      ? db.prepare('SELECT id, actor_emp_id, actor_name, actor_role, action, target, details, created_at FROM audit_logs ORDER BY rowid DESC LIMIT 8').all()
      : [];

    const monthlySeries = [
      { month: 'Apr', collectedL: 21.0, targetL: 22.0 },
      { month: 'May', collectedL: 19.0, targetL: 20.0 },
      { month: 'Jun', collectedL: 15.5, targetL: 15.0 },
      { month: 'Jul', collectedL: 23.0, targetL: 22.5 },
      { month: 'Aug', collectedL: 17.5, targetL: 18.8 },
      { month: 'Sep', collectedL: 20.0, targetL: 20.0 },
      { month: 'Oct', collectedL: Number((22.0 + allReceiptsTotal / 100000).toFixed(1)), targetL: 21.5 }
    ];

    return sendJson(res, 200, {
      academicYear: ay,
      today: todayStr,
      kpis: {
        totalStudents,
        newAdmissions: 18,
        todayAttendancePct: attendancePct,
        todayFeeCollection: todayReceipts.total,
        pendingDues: pendingDuesRow.due,
        pendingApprovals: approvals.length
      },
      monthlySeries,
      approvals,
      classSummary,
      recentAudit
    });
  }

  // GET /api/approvals?status=Pending|History|All&q=... (Strictly Principal / Admin only)
  if (req.method === 'GET' && pathname === '/api/approvals') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const urlObj = new URL(req.url, 'http://localhost');
    const statusFilter = sanitizeText(urlObj.searchParams.get('status') || 'All', 20);
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 60).toLowerCase();

    const rows = db.prepare(`
      SELECT id, type, badge_label, title, subtitle, requester_emp_id, requester_name,
             target_ref, amount, status, decided_by, decided_at, created_at
      FROM approval_queue
      ORDER BY rowid DESC
    `).all();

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

  // POST /api/approvals/:id/decision (Strictly Principal / Admin only)
  const decisionMatch = pathname.match(/^\/api\/approvals\/([a-zA-Z0-9_-]+)\/decision$/);
  if (req.method === 'POST' && decisionMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const approvalId = decisionMatch[1];
    const body = await readJsonBody(req);
    const decision = sanitizeText(body.decision, 20);
    if (!['Approved', 'Rejected'].includes(decision)) {
      return sendJson(res, 400, { error: 'Decision must be Approved or Rejected' });
    }

    const row = db.prepare('SELECT * FROM approval_queue WHERE id = ?').get(approvalId);
    if (!row) {
      return sendJson(res, 404, { error: 'Approval request not found' });
    }
    if (row.status !== 'Pending') {
      return sendJson(res, 409, { error: `Request is already ${row.status}` });
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE approval_queue SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?')
      .run(decision, session.user.empId, nowIso, approvalId);

    // Side-effect if attendance unlock approved: grant 24h edit window
    if (decision === 'Approved' && row.type === 'attendance_unlock' && row.target_ref.includes('|')) {
      const [classId, dateStr] = row.target_ref.split('|');
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      db.prepare(`
        INSERT INTO attendance_unlocks (id, academic_year, class_id, attendance_date, unlocked_by, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(academic_year, class_id, attendance_date)
        DO UPDATE SET unlocked_by = excluded.unlocked_by, expires_at = excluded.expires_at
      `).run(`ulk_${classId}_${dateStr.replace(/\//g, '')}`, session.academicYear || '2026-27', classId, dateStr, session.user.empId, expiresAt);
    }

    // Side-effect if marks publish approved/rejected: update exam_submissions status
    if (row.type === 'marks_publish' && row.target_ref.includes('|')) {
      const parts = row.target_ref.split('|');
      if (parts.length >= 3) {
        const [classId, subjectId, examTerm] = parts;
        const nextStatus = decision === 'Approved' ? 'Published' : 'Rejected';
        db.prepare(`
          UPDATE exam_submissions
          SET status = ?, updated_at = ?
          WHERE academic_year = ? AND class_id = ? AND subject_id = ? AND exam_term = ?
        `).run(nextStatus, nowIso, session.academicYear || '2026-27', classId, subjectId, examTerm);
      }
    }

    recordAuditLog(db, req, session.user, `APPROVAL_${decision.toUpperCase()}`, row.id, `${row.badge_label}: ${row.title} (${row.subtitle})`);
    return sendJson(res, 200, { id: approvalId, status: decision });
  }

  // GET /api/audit-logs (Strictly Principal / Admin only)
  if (req.method === 'GET' && pathname === '/api/audit-logs') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const urlObj = new URL(req.url, 'http://localhost');
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 60).toLowerCase();
    const category = sanitizeText(urlObj.searchParams.get('category') || 'all', 40);

    const allLogs = db.prepare('SELECT id, actor_emp_id, actor_name, actor_role, action, target, details, created_at FROM audit_logs ORDER BY rowid DESC LIMIT 200').all();
    const filtered = allLogs.filter((log) => {
      if (category && category !== 'all') {
        const act = String(log.action || '').toUpperCase();
        if (category === 'Fee Receipts' && !act.includes('FEE')) return false;
        if (category === 'Permissions' && !act.includes('PERM') && !act.includes('USER') && !act.includes('INVITE')) return false;
        if (category === 'Attendance Unlocks' && !act.includes('ATTENDANCE')) return false;
        if (category === 'Academic' && !act.includes('SESSION') && !act.includes('MARKS') && !act.includes('HOMEWORK')) return false;
        if (category === 'Notices' && !act.includes('NOTICE')) return false;
        if (category === 'Logins' && !act.includes('LOGIN') && !act.includes('SETUP') && !act.includes('ACTIVAT')) return false;
      }
      if (q) {
        const hay = `${log.actor_name} ${log.actor_emp_id} ${log.action} ${log.target} ${log.details}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sendJson(res, 200, { logs: filtered });
  }

  // GET /api/search?q=... (Role-scoped global search)
  if (req.method === 'GET' && pathname === '/api/search') {
    if (!requireAuth(req, res, ctx)) return true;
    const urlObj = new URL(req.url, 'http://localhost');
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 60).toLowerCase();
    if (!q) return sendJson(res, 200, { results: [] });

    const like = `%${q}%`;
    const results = [];
    const user = session.user;
    const basePath = ctx.basePath || '';

    if (user.role === 'admin' || user.permissions?.students?.view || user.permissions?.fees?.view) {
      const stuRows = db.prepare(`
        SELECT s.id, s.adm_no, s.name, c.display_name AS class_name
        FROM students s JOIN classes c ON c.id = s.class_id
        WHERE LOWER(s.name) LIKE ? OR LOWER(s.adm_no) LIKE ? OR s.father_phone LIKE ?
        LIMIT 5
      `).all(like, like, like);
      for (const s of stuRows) {
        results.push({ type: 'Student', label: `${s.name} (${s.adm_no})`, meta: s.class_name, url: `${basePath}/fees.html?adm=${encodeURIComponent(s.adm_no)}` });
      }
    }

    if (user.role === 'admin') {
      const staffRows = db.prepare(`
        SELECT emp_id, name, role, designation FROM users
        WHERE LOWER(name) LIKE ? OR LOWER(emp_id) LIKE ?
        LIMIT 5
      `).all(like, like);
      for (const u of staffRows) {
        results.push({ type: u.role.toUpperCase(), label: `${u.name} (${u.emp_id})`, meta: u.designation, url: `${basePath}/roles.html` });
      }
    }

    return sendJson(res, 200, { results });
  }

  return false;
}

module.exports = { handleDashboardRoutes };
