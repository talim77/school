'use strict';

const { sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, hasPermission } = require('../middleware/auth');
const { sendJson } = require('./helpers');
const { getActiveAcademicYear, safeJsonParse } = require('../utils/schoolTime');

/**
 * Screen #15: Teachers & Staff Directory
 * Accessible to Principal (Admin) and Office Staff with at least one operational view permission.
 */
async function handleDirectoryRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  if (req.method === 'GET' && pathname === '/api/directory') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin', 'staff'])) return true;
    if (session.user.role === 'staff') {
      const allowed = hasPermission(session.user, 'students', 'view')
        || hasPermission(session.user, 'academic', 'view')
        || hasPermission(session.user, 'timetable', 'view')
        || hasPermission(session.user, 'notices', 'view');
      if (!allowed) {
        return sendJson(res, 403, { error: 'Forbidden: insufficient permissions to view Employee Directory.' });
      }
    }

    const schoolId = session.schoolId;
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const roleFilter = sanitizeText(urlObj.searchParams.get('role') || 'all', 20).toLowerCase();
    const specialtyFilter = sanitizeText(urlObj.searchParams.get('specialty') || 'all', 60);
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();

    const users = db.prepare(`
      SELECT id, emp_id, name, email, phone, designation, role,
             is_activated, active, assigned_classes_json, specialty_subject, created_at
      FROM users
      WHERE school_id = ?
      ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'staff' THEN 1 ELSE 2 END, emp_id ASC, name ASC
    `).all(schoolId);

    const classes = db.prepare('SELECT id, display_name, room, class_teacher_emp_id FROM classes WHERE school_id = ? ORDER BY sort_order ASC').all(schoolId);
    const classMap = new Map(classes.map((c) => [c.id, c]));
    const homeroomByEmp = new Map();
    for (const c of classes) {
      if (c.class_teacher_emp_id) {
        homeroomByEmp.set(c.class_teacher_emp_id, c.display_name);
      }
    }

    const loadRows = db.prepare(`
      SELECT teacher_emp_id, COUNT(*) AS period_count
      FROM session_allocations
      WHERE school_id = ? AND academic_year = ? AND day_of_week = 'MON-SAT'
      GROUP BY teacher_emp_id
    `).all(schoolId, ay);
    const loadMap = new Map(loadRows.map((r) => [r.teacher_emp_id, r.period_count]));

    const entries = users.map((u) => {
      const assignedIds = safeJsonParse(u.assigned_classes_json, []);
      const assignedClassNames = assignedIds.map((cid) => classMap.get(cid)?.display_name || cid);
      return {
        id: u.id,
        empId: u.emp_id,
        name: u.name,
        email: u.email,
        phone: u.phone || '—',
        designation: u.designation || u.role,
        role: u.role,
        active: !!u.active,
        isActivated: !!u.is_activated,
        specialtySubject: u.specialty_subject || '',
        assignedClasses: assignedClassNames,
        homeroomClass: homeroomByEmp.get(u.emp_id) || '',
        sessionLoad: loadMap.get(u.emp_id) || 0
      };
    });

    const specialties = Array.from(new Set(
      entries.map((e) => e.specialtySubject).filter(Boolean)
    )).sort();

    const filtered = entries.filter((e) => {
      if (roleFilter !== 'all' && e.role !== roleFilter) return false;
      if (specialtyFilter !== 'all' && e.specialtySubject !== specialtyFilter) return false;
      if (q) {
        const hay = `${e.empId} ${e.name} ${e.designation} ${e.specialtySubject} ${e.homeroomClass} ${e.assignedClasses.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return sendJson(res, 200, {
      academicYear: ay,
      canManageRoles: session.user.role === 'admin',
      specialties,
      counts: {
        total: entries.length,
        teachers: entries.filter((e) => e.role === 'teacher').length,
        staff: entries.filter((e) => e.role === 'staff').length,
        admins: entries.filter((e) => e.role === 'admin').length,
        homeroomAssigned: homeroomByEmp.size,
        totalClasses: classes.length
      },
      entries: filtered
    });
  }

  return false;
}

module.exports = { handleDirectoryRoutes };
