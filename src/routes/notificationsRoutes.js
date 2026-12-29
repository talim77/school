'use strict';

const { sanitizeText } = require('../security/crypto');
const { requireAuth } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { getSchoolTimezone, formatTodayDDMMYYYY, getActiveAcademicYear, runInTransaction } = require('../utils/schoolTime');

function formatIsoToDate(isoStr, fallback) {
  if (!isoStr || typeof isoStr !== 'string') return fallback;
  const m = isoStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : fallback;
}

async function handleNotificationsRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;
  const basePath = ctx.basePath || '';
  const withBase = (p) => `${basePath}${p}`;

  // GET /api/notifications
  if (req.method === 'GET' && pathname === '/api/notifications') {
    if (!requireAuth(req, res, ctx)) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const user = session.user;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const todayStr = formatTodayDDMMYYYY(tz);

    const readRows = db.prepare('SELECT alert_id FROM notification_reads WHERE school_id = ? AND user_emp_id = ?').all(schoolId, user.empId);
    const readSet = new Set(readRows.map((r) => r.alert_id));

    const alerts = [];
    const pushAlert = (a) => {
      alerts.push({ ...a, isRead: readSet.has(a.id) });
    };

    if (user.role === 'admin') {
      const pendingApprovals = db.prepare(`
        SELECT id, type, badge_label, title, subtitle, requester_name, created_at
        FROM approval_queue
        WHERE school_id = ? AND status = 'Pending'
        ORDER BY rowid DESC LIMIT 20
      `).all(schoolId);

      for (const a of pendingApprovals) {
        const isLeave = a.type === 'leave';
        const isMarks = a.type === 'marks_publish';
        pushAlert({
          id: `apr_${a.id}`,
          category: isLeave ? 'Leaves & Substitutions' : (isMarks ? 'Academics' : 'Approvals'),
          priority: (a.type === 'attendance_unlock' || isLeave) ? 'Urgent' : 'Action Required',
          timestamp: a.created_at,
          title: `${a.badge_label}: ${a.title}`,
          body: `${a.subtitle} · Requested by ${a.requester_name}`,
          url: withBase(isLeave ? '/timetable.html' : '/approvals.html')
        });
      }

      const notices = db.prepare(`
        SELECT id, title, body, category, priority, created_at, is_pinned
        FROM notices
        WHERE school_id = ? AND academic_year = ? AND is_archived = 0
        ORDER BY is_pinned DESC, rowid DESC LIMIT 10
      `).all(schoolId, ay);
      for (const n of notices) {
        pushAlert({
          id: `ntc_${n.id}`,
          category: 'Notices',
          priority: (n.is_pinned || n.priority === 'Urgent Pin') ? 'Urgent' : 'Info',
          timestamp: n.created_at,
          title: n.title,
          body: n.body,
          url: withBase('/notices.html')
        });
      }
    } else if (user.role === 'staff') {
      const myReqs = db.prepare(`
        SELECT id, badge_label, title, subtitle, status, created_at
        FROM approval_queue
        WHERE school_id = ? AND requester_emp_id = ?
        ORDER BY rowid DESC LIMIT 10
      `).all(schoolId, user.empId);
      for (const r of myReqs) {
        pushAlert({
          id: `myreq_${r.id}_${r.status}`,
          category: 'Approvals',
          priority: r.status === 'Pending' ? 'Action Required' : 'Info',
          timestamp: r.created_at,
          title: `${r.badge_label} (${r.status}): ${r.title}`,
          body: r.subtitle,
          url: withBase('/staff-dashboard.html')
        });
      }

      if (user.permissions?.timetable?.view) {
        const leavesToday = db.prepare(`
          SELECT id, teacher_name, teacher_emp_id, leave_type, status, leave_date
          FROM teacher_leaves
          WHERE school_id = ? AND leave_date = ? AND status IN ('Approved', 'Pending')
          ORDER BY rowid DESC LIMIT 10
        `).all(schoolId, todayStr);
        for (const l of leavesToday) {
          pushAlert({
            id: `lv_${l.id}_${l.status}`,
            category: 'Leaves & Substitutions',
            priority: l.status === 'Approved' ? 'Action Required' : 'Info',
            timestamp: l.leave_date,
            title: `${l.teacher_name} (${l.teacher_emp_id}) — ${l.leave_type}`,
            body: `Status: ${l.status}. Check Smart Substitution Manager for class period coverage.`,
            url: withBase('/timetable.html')
          });
        }
      }

      if (user.permissions?.notices?.view) {
        const notices = db.prepare(`
          SELECT id, title, body, priority, created_at, is_pinned
          FROM notices
          WHERE school_id = ? AND academic_year = ? AND is_archived = 0 AND audience IN ('all', 'staff')
          ORDER BY is_pinned DESC, rowid DESC LIMIT 10
        `).all(schoolId, ay);
        for (const n of notices) {
          pushAlert({
            id: `ntc_${n.id}`,
            category: 'Notices',
            priority: (n.is_pinned || n.priority === 'Urgent Pin') ? 'Urgent' : 'Info',
            timestamp: n.created_at,
            title: n.title,
            body: n.body,
            url: withBase('/notices.html')
          });
        }
      }
    } else if (user.role === 'teacher') {
      const subDuties = db.prepare(`
        SELECT sub.id, sub.sub_date, sub.session_number, c.display_name AS class_name,
               s.name AS subject_name, u.name AS absent_teacher_name
        FROM substitutions sub
        JOIN classes c ON c.id = sub.class_id AND c.school_id = sub.school_id
        JOIN subjects s ON s.id = sub.subject_id AND s.school_id = sub.school_id
        JOIN users u ON u.emp_id = sub.absent_teacher_emp_id AND u.school_id = sub.school_id
        WHERE sub.school_id = ? AND sub.academic_year = ? AND sub.substitute_teacher_emp_id = ?
        ORDER BY sub.rowid DESC LIMIT 10
      `).all(schoolId, ay, user.empId);
      for (const sd of subDuties) {
        pushAlert({
          id: `subduty_${sd.id}`,
          category: 'Leaves & Substitutions',
          priority: 'Action Required',
          timestamp: sd.sub_date,
          title: `Substitution Duty: ${sd.class_name} · Session ${sd.session_number}`,
          body: `${sd.subject_name} (covering for ${sd.absent_teacher_name}).`,
          url: withBase('/teacher-dashboard.html')
        });
      }

      const myLeaves = db.prepare(`
        SELECT id, leave_date, leave_type, status, reason
        FROM teacher_leaves
        WHERE school_id = ? AND teacher_emp_id = ?
        ORDER BY rowid DESC LIMIT 8
      `).all(schoolId, user.empId);
      for (const lv of myLeaves) {
        pushAlert({
          id: `mylv_${lv.id}_${lv.status}`,
          category: 'Leaves & Substitutions',
          priority: lv.status === 'Pending' ? 'Action Required' : 'Info',
          timestamp: lv.leave_date,
          title: `Leave ${lv.status}: ${lv.leave_date} (${lv.leave_type})`,
          body: lv.reason,
          url: withBase('/teacher-timetable.html')
        });
      }

      const mySubmissions = db.prepare(`
        SELECT es.id, es.exam_term, es.status, es.updated_at, c.display_name AS class_name, s.name AS subject_name
        FROM exam_submissions es
        JOIN classes c ON c.id = es.class_id AND c.school_id = es.school_id
        JOIN subjects s ON s.id = es.subject_id AND s.school_id = es.school_id
        WHERE es.school_id = ? AND es.academic_year = ? AND es.submitted_by_emp_id = ?
        ORDER BY es.rowid DESC LIMIT 8
      `).all(schoolId, ay, user.empId);
      for (const ms of mySubmissions) {
        pushAlert({
          id: `subm_${ms.id}_${ms.status}`,
          category: 'Academics',
          priority: ms.status === 'Rejected' ? 'Urgent' : 'Info',
          timestamp: formatIsoToDate(ms.updated_at, todayStr),
          title: `Marks ${ms.status}: ${ms.class_name} · ${ms.subject_name} (${ms.exam_term})`,
          body: ms.status === 'Published' ? 'Published and locked by Principal.' : 'View or update in Exam Marks Entry.',
          url: withBase('/marks.html')
        });
      }

      const notices = db.prepare(`
        SELECT id, title, body, priority, created_at, is_pinned
        FROM notices
        WHERE school_id = ? AND academic_year = ? AND is_archived = 0 AND audience IN ('all', 'teachers')
        ORDER BY is_pinned DESC, rowid DESC LIMIT 10
      `).all(schoolId, ay);
      for (const n of notices) {
        pushAlert({
          id: `ntc_${n.id}`,
          category: 'Notices',
          priority: (n.is_pinned || n.priority === 'Urgent Pin') ? 'Urgent' : 'Info',
          timestamp: n.created_at,
          title: n.title,
          body: n.body,
          url: withBase('/notices.html')
        });
      }
    }

    const unreadCount = alerts.filter((a) => !a.isRead).length;
    const urgentCount = alerts.filter((a) => !a.isRead && a.priority === 'Urgent').length;

    const roleLabel = user.role === 'admin'
      ? 'Principal (Admin)'
      : (user.role === 'staff' ? 'Office Staff' : 'Faculty Teacher');
    const roleScopeLabel = user.role === 'admin'
      ? 'All Modules'
      : (user.role === 'staff' ? 'Permission-Scoped' : `${(user.assignedClasses || []).length} Assigned Classes`);

    return sendJson(res, 200, {
      academicYear: ay, roleLabel, roleScopeLabel, unreadCount, urgentCount, alerts
    });
  }

  // POST /api/notifications/read
  if (req.method === 'POST' && pathname === '/api/notifications/read') {
    if (!requireAuth(req, res, ctx)) return true;

    const schoolId = session.schoolId;
    const body = await readJsonBody(req);
    const nowIso = new Date().toISOString();
    const validIdRe = /^(apr|ntc|myreq|lv|subduty|mylv|subm)_[a-zA-Z0-9_-]{1,70}$/;
    const insertRead = db.prepare(`
      INSERT OR IGNORE INTO notification_reads (school_id, alert_id, user_emp_id, read_at)
      VALUES (?, ?, ?, ?)
    `);

    if (body.markAll && Array.isArray(body.alertIds)) {
      const count = runInTransaction(db, () => {
        let c = 0;
        for (const rawId of body.alertIds.slice(0, 100)) {
          const cleanId = sanitizeText(rawId, 80);
          if (cleanId && validIdRe.test(cleanId)) {
            insertRead.run(schoolId, cleanId, session.user.empId, nowIso);
            c += 1;
          }
        }
        return c;
      });
      return sendJson(res, 200, { marked: count });
    }

    const alertId = sanitizeText(body.alertId, 80);
    if (!alertId || !validIdRe.test(alertId)) {
      return sendJson(res, 400, { error: 'Valid alertId or markAll alertIds is required.' });
    }
    insertRead.run(schoolId, alertId, session.user.empId, nowIso);
    return sendJson(res, 200, { marked: 1, alertId });
  }

  return false;
}

module.exports = { handleNotificationsRoutes };
