'use strict';

const {
  generateRandomHex,
  generateInviteCode,
  hashSecretAsync,
  sanitizeText
} = require('../security/crypto');
const { DEFAULT_STAFF_PERMISSIONS } = require('../db/schema');
const { runInTransaction } = require('../utils/schoolTime');
const {
  sanitizeUser,
  requireAuth,
  requireRole,
  recordAuditLog
} = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function normalizeStaffPermissions(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    students: {
      view: Boolean(src.students?.view),
      create: Boolean(src.students?.create),
      edit: Boolean(src.students?.edit),
      delete: Boolean(src.students?.delete)
    },
    fees: {
      view: Boolean(src.fees?.view),
      collect: Boolean(src.fees?.collect),
      requestDiscount: Boolean(src.fees?.requestDiscount),
      voidReceipt: false
    },
    academic: {
      view: Boolean(src.academic?.view),
      edit: Boolean(src.academic?.edit)
    },
    timetable: {
      view: Boolean(src.timetable?.view),
      edit: Boolean(src.timetable?.edit)
    },
    notices: {
      view: Boolean(src.notices?.view),
      publish: Boolean(src.notices?.publish)
    },
    audit: {
      view: false,
      modifySettings: false
    }
  };
}

function normalizeTeacherPermissions(input) {
  const src = input && typeof input === 'object' ? input : {};
  const t = src.teacher && typeof src.teacher === 'object' ? src.teacher : src;
  return {
    teacher: {
      manageAttendance: Boolean(t.manageAttendance),
      viewClassFees: Boolean(t.viewClassFees),
      promoteStudents: Boolean(t.promoteStudents),
      directPromote: Boolean(t.promoteStudents && t.directPromote)
    }
  };
}

async function handleRolesRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/users (Principal Admin only, tenant-scoped)
  if (req.method === 'GET' && pathname === '/api/users') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const rows = db.prepare('SELECT * FROM users WHERE school_id = ? ORDER BY role ASC, emp_id ASC, name ASC').all(schoolId);
    const classes = db.prepare('SELECT id, display_name FROM classes WHERE school_id = ? ORDER BY sort_order ASC, display_name ASC').all(schoolId);
    return sendJson(res, 200, {
      users: rows.map(sanitizeUser),
      classes
    });
  }

  // POST /api/users (Create Staff or Teacher account + one-time activation code)
  if (req.method === 'POST' && pathname === '/api/users') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const body = await readJsonBody(req);
    const name = sanitizeText(body.name, 80);
    const empId = sanitizeText(body.empId, 24).toUpperCase();
    const email = sanitizeText(body.email, 120).toLowerCase();
    const phone = sanitizeText(body.phone, 24);
    const designation = sanitizeText(body.designation, 80);
    const role = sanitizeText(body.role, 20);
    const specialtySubject = sanitizeText(body.specialtySubject || '', 60);

    if (!['staff', 'teacher'].includes(role)) {
      return sendJson(res, 400, { error: 'Role must be either staff or teacher.' });
    }
    if (!name || !empId || !email || !email.includes('@')) {
      return sendJson(res, 400, { error: 'Name, Employee ID, and valid Email are required.' });
    }
    if (!/^[A-Z0-9-]{3,24}$/.test(empId)) {
      return sendJson(res, 400, { error: 'Employee ID must be 3-24 uppercase letters/numbers/hyphens.' });
    }

    const inviteCode = generateInviteCode();
    const { salt: inviteSalt, hash: inviteHash } = await hashSecretAsync(inviteCode);
    const inviteExpiresAt = Date.now() + INVITE_TTL_MS;
    const userId = 'usr_' + generateRandomHex(8);
    const nowIso = new Date().toISOString();

    let created;
    try {
      created = runInTransaction(db, () => {
        const dup = db.prepare('SELECT id FROM users WHERE school_id = ? AND (LOWER(email) = ? OR UPPER(emp_id) = ?)').get(schoolId, email, empId);
        if (dup) {
          throw Object.assign(new Error('Employee ID or Email already exists in this school.'), { statusCode: 409 });
        }

        const validClassIds = new Set(db.prepare('SELECT id FROM classes WHERE school_id = ?').all(schoolId).map((c) => c.id));
        const assignedClasses = role === 'teacher' && Array.isArray(body.assignedClasses)
          ? body.assignedClasses.filter((id) => validClassIds.has(id))
          : [];

        const permissions = role === 'staff'
          ? normalizeStaffPermissions(body.permissions || DEFAULT_STAFF_PERMISSIONS)
          : normalizeTeacherPermissions(body.permissions || { manageAttendance: true, viewClassFees: false, promoteStudents: false, directPromote: false });

        db.prepare(`
          INSERT INTO users (
            id, school_id, emp_id, name, email, phone, designation, role,
            password_salt, password_hash, invite_salt, invite_hash, invite_expires_at,
            is_activated, active, permissions_json, assigned_classes_json, specialty_subject, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, 0, 1, ?, ?, ?, ?)
        `).run(
          userId, schoolId, empId, name, email, phone,
          designation || (role === 'staff' ? 'Office Staff' : 'Subject Teacher'),
          role, inviteSalt, inviteHash, inviteExpiresAt,
          JSON.stringify(permissions), JSON.stringify(assignedClasses), specialtySubject, nowIso
        );

        recordAuditLog(db, req, session.user, 'USER_CREATED', empId, `Created ${role} account for ${name}`, schoolId);
        return sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(userId, schoolId));
      }, { immediate: true });
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE constraint failed')) {
        return sendJson(res, 409, { error: 'Employee ID or Email already exists in this school.' });
      }
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Could not create user' });
    }

    return sendJson(res, 201, {
      user: created,
      oneTimeInviteCode: inviteCode,
      inviteExpiresAt
    });
  }

  // PUT /api/users/:id/permissions
  const permMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_-]+)\/permissions$/);
  if (req.method === 'PUT' && permMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const targetId = permMatch[1];
    const target = db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(targetId, schoolId);
    if (!target) return sendJson(res, 404, { error: 'User not found' });
    if (target.role === 'admin') {
      return sendJson(res, 400, { error: 'Principal (Admin) permissions are full-access and cannot be restricted.' });
    }

    const body = await readJsonBody(req);
    if (target.role === 'staff') {
      const normalized = normalizeStaffPermissions(body.permissions);
      db.prepare('UPDATE users SET permissions_json = ? WHERE id = ? AND school_id = ?').run(JSON.stringify(normalized), targetId, schoolId);
      recordAuditLog(db, req, session.user, 'STAFF_PERMISSIONS_UPDATED', target.emp_id, `Updated custom checkboxes for ${target.name}`, schoolId);
    } else if (target.role === 'teacher') {
      const validClassIds = new Set(db.prepare('SELECT id FROM classes WHERE school_id = ?').all(schoolId).map((c) => c.id));
      const classes = Array.isArray(body.assignedClasses)
        ? body.assignedClasses.filter((id) => validClassIds.has(id))
        : [];
      const specialty = body.specialtySubject !== undefined
        ? sanitizeText(body.specialtySubject, 60)
        : target.specialty_subject;
      const teacherPerms = normalizeTeacherPermissions(body.permissions || safeJsonParseLocal(target.permissions_json));
      db.prepare('UPDATE users SET assigned_classes_json = ?, specialty_subject = ?, permissions_json = ? WHERE id = ? AND school_id = ?')
        .run(JSON.stringify(classes), specialty, JSON.stringify(teacherPerms), targetId, schoolId);
      recordAuditLog(db, req, session.user, 'TEACHER_CLASSES_UPDATED', target.emp_id, `Updated class scope (${classes.length}) & teacher permissions for ${target.name}`, schoolId);
    }

    const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(targetId, schoolId));
    return sendJson(res, 200, { user: updated });
  }

  // PATCH /api/users/:id/status
  const statusMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_-]+)\/status$/);
  if (req.method === 'PATCH' && statusMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const targetId = statusMatch[1];
    const target = db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(targetId, schoolId);
    if (!target) return sendJson(res, 404, { error: 'User not found' });
    if (target.id === session.user.id) {
      return sendJson(res, 400, { error: 'You cannot disable your own active Principal account.' });
    }

    const body = await readJsonBody(req);
    const active = Boolean(body.active);
    runInTransaction(db, () => {
      if (active) {
        db.prepare('UPDATE users SET active = 1 WHERE id = ? AND school_id = ?').run(targetId, schoolId);
      } else {
        db.prepare("UPDATE users SET active = 0, invite_salt = '', invite_hash = '', invite_expires_at = 0 WHERE id = ? AND school_id = ?").run(targetId, schoolId);
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND school_id = ?').run(targetId, schoolId);
      }
      recordAuditLog(db, req, session.user, active ? 'USER_ENABLED' : 'USER_DISABLED', target.emp_id, `${target.name} marked ${active ? 'Active' : 'Disabled'}`, schoolId);
    });
    return sendJson(res, 200, { user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(targetId, schoolId)) });
  }

  // POST /api/users/:id/invite
  const inviteMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_-]+)\/invite$/);
  if (req.method === 'POST' && inviteMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;

    const targetId = inviteMatch[1];
    const target = db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(targetId, schoolId);
    if (!target) return sendJson(res, 404, { error: 'User not found' });
    if (target.id === session.user.id) {
      return sendJson(res, 400, { error: 'Cannot issue onboarding invite for active self.' });
    }
    if (!target.active) {
      return sendJson(res, 400, { error: 'Cannot issue activation code for a disabled account. Enable the account first.' });
    }

    const inviteCode = generateInviteCode();
    const { salt, hash } = await hashSecretAsync(inviteCode);
    const inviteExpiresAt = Date.now() + INVITE_TTL_MS;

    runInTransaction(db, () => {
      db.prepare(`
        UPDATE users
        SET invite_salt = ?, invite_hash = ?, invite_expires_at = ?,
            password_salt = '', password_hash = '', is_activated = 0
        WHERE id = ? AND school_id = ?
      `).run(salt, hash, inviteExpiresAt, targetId, schoolId);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND school_id = ?').run(targetId, schoolId);
      recordAuditLog(db, req, session.user, 'INVITE_CODE_ISSUED', target.emp_id, `Issued one-time activation code for ${target.name}`, schoolId);
    });

    return sendJson(res, 200, { empId: target.emp_id, oneTimeInviteCode: inviteCode, inviteExpiresAt });
  }

  // DELETE /api/users/:id — Permanently delete a Staff or Teacher account
  const delMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'DELETE' && delMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;
    const schoolId = session.schoolId;
    const targetId = delMatch[1];

    const target = db.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').get(targetId, schoolId);
    if (!target) return sendJson(res, 404, { error: 'User not found' });
    if (target.id === session.user.id) {
      return sendJson(res, 400, { error: 'You cannot delete your own active Principal account.' });
    }
    if (target.role === 'admin') {
      return sendJson(res, 400, { error: 'Principal (Admin) accounts cannot be deleted.' });
    }

    runInTransaction(db, () => {
      // Unassign homeroom class teacher mapping & session allocations for deleted teacher
      db.prepare("UPDATE classes SET class_teacher_emp_id = '' WHERE school_id = ? AND class_teacher_emp_id = ?")
        .run(schoolId, target.emp_id);
      db.prepare('DELETE FROM session_allocations WHERE school_id = ? AND teacher_emp_id = ?')
        .run(schoolId, target.emp_id);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND school_id = ?')
        .run(targetId, schoolId);
      db.prepare('DELETE FROM users WHERE id = ? AND school_id = ?')
        .run(targetId, schoolId);
      recordAuditLog(db, req, session.user, 'USER_DELETED', target.emp_id, `Deleted ${target.role} account for ${target.name}`, schoolId);
    }, { immediate: true });

    return sendJson(res, 200, { deleted: true, id: targetId, empId: target.emp_id, name: target.name });
  }

  return false;
}

function safeJsonParseLocal(raw) {
  try { return JSON.parse(raw || '{}') || {}; } catch { return {}; }
}

module.exports = { handleRolesRoutes, normalizeStaffPermissions, normalizeTeacherPermissions };
