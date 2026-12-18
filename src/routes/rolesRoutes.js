'use strict';

const {
  generateRandomHex,
  generateInviteCode,
  hashSecret,
  sanitizeText
} = require('../security/crypto');
const { DEFAULT_STAFF_PERMISSIONS } = require('../db/schema');
const {
  sanitizeUser,
  requireAuth,
  requireRole,
  recordAuditLog
} = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');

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
      // Strictly locked to Principal/Admin regardless of client payload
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
    // Strictly locked to Principal/Admin regardless of client payload
    audit: {
      view: false,
      modifySettings: false
    }
  };
}

async function handleRolesRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/users (Principal Admin only)
  if (req.method === 'GET' && pathname === '/api/users') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const rows = db.prepare('SELECT * FROM users ORDER BY role ASC, emp_id ASC, name ASC').all();
    const classes = db.prepare('SELECT id, display_name FROM classes ORDER BY sort_order ASC, display_name ASC').all();
    return sendJson(res, 200, {
      users: rows.map(sanitizeUser),
      classes
    });
  }

  // POST /api/users (Create Staff or Teacher account + generate one-time activation code; zero hardcoded defaults)
  if (req.method === 'POST' && pathname === '/api/users') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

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

    const dup = db.prepare('SELECT id FROM users WHERE LOWER(email) = ? OR UPPER(emp_id) = ?').get(email, empId);
    if (dup) {
      return sendJson(res, 409, { error: 'Employee ID or Email already exists.' });
    }

    const validClassIds = new Set(db.prepare('SELECT id FROM classes').all().map((c) => c.id));
    const assignedClasses = role === 'teacher' && Array.isArray(body.assignedClasses)
      ? body.assignedClasses.filter((id) => validClassIds.has(id))
      : [];

    const permissions = role === 'staff'
      ? normalizeStaffPermissions(body.permissions || DEFAULT_STAFF_PERMISSIONS)
      : {};

    // Generate cryptographically random one-time invite code (never stored in plaintext)
    const inviteCode = generateInviteCode();
    const { salt: inviteSalt, hash: inviteHash } = hashSecret(inviteCode);

    const userId = 'usr_' + generateRandomHex(8);
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO users (
        id, emp_id, name, email, phone, designation, role,
        password_salt, password_hash, invite_salt, invite_hash,
        is_activated, active, permissions_json, assigned_classes_json, specialty_subject, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, 0, 1, ?, ?, ?, ?)
    `).run(
      userId,
      empId,
      name,
      email,
      phone,
      designation || (role === 'staff' ? 'Office Staff' : 'Subject Teacher'),
      role,
      inviteSalt,
      inviteHash,
      JSON.stringify(permissions),
      JSON.stringify(assignedClasses),
      specialtySubject,
      nowIso
    );

    const created = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
    recordAuditLog(db, req, session.user, 'USER_CREATED', empId, `Created ${role} account for ${name}`);

    return sendJson(res, 201, {
      user: created,
      oneTimeInviteCode: inviteCode
    });
  }

  // PUT /api/users/:id/permissions (Update custom Staff permission checkboxes OR Teacher assigned classes)
  const permMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_-]+)\/permissions$/);
  if (req.method === 'PUT' && permMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const targetId = permMatch[1];
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
    if (!target) return sendJson(res, 404, { error: 'User not found' });
    if (target.role === 'admin') {
      return sendJson(res, 400, { error: 'Principal (Admin) permissions are full-access and cannot be restricted.' });
    }

    const body = await readJsonBody(req);
    if (target.role === 'staff') {
      const normalized = normalizeStaffPermissions(body.permissions);
      db.prepare('UPDATE users SET permissions_json = ? WHERE id = ?').run(JSON.stringify(normalized), targetId);
      recordAuditLog(db, req, session.user, 'STAFF_PERMISSIONS_UPDATED', target.emp_id, `Updated custom checkboxes for ${target.name}`);
    } else if (target.role === 'teacher') {
      const validClassIds = new Set(db.prepare('SELECT id FROM classes').all().map((c) => c.id));
      const classes = Array.isArray(body.assignedClasses)
        ? body.assignedClasses.filter((id) => validClassIds.has(id))
        : [];
      const specialty = body.specialtySubject !== undefined
        ? sanitizeText(body.specialtySubject, 60)
        : target.specialty_subject;
      db.prepare('UPDATE users SET assigned_classes_json = ?, specialty_subject = ? WHERE id = ?')
        .run(JSON.stringify(classes), specialty, targetId);
      recordAuditLog(db, req, session.user, 'TEACHER_CLASSES_UPDATED', target.emp_id, `Assigned ${classes.length} class(es) & specialty "${specialty}" for ${target.name}`);
    }

    const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(targetId));
    return sendJson(res, 200, { user: updated });
  }

  // PATCH /api/users/:id/status (Activate/Disable user account; revokes active sessions when disabled)
  const statusMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_-]+)\/status$/);
  if (req.method === 'PATCH' && statusMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const targetId = statusMatch[1];
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
    if (!target) return sendJson(res, 404, { error: 'User not found' });
    if (target.id === session.user.id) {
      return sendJson(res, 400, { error: 'You cannot disable your own active Principal account.' });
    }

    const body = await readJsonBody(req);
    const active = Boolean(body.active);
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, targetId);
    if (!active) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
    }

    recordAuditLog(db, req, session.user, active ? 'USER_ENABLED' : 'USER_DISABLED', target.emp_id, `${target.name} marked ${active ? 'Active' : 'Disabled'}`);
    return sendJson(res, 200, { user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(targetId)) });
  }

  // POST /api/users/:id/invite (Generate fresh one-time activation code for onboarding or password reset)
  const inviteMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_-]+)\/invite$/);
  if (req.method === 'POST' && inviteMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['admin'])) return true;

    const targetId = inviteMatch[1];
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
    if (!target) return sendJson(res, 404, { error: 'User not found' });
    if (target.id === session.user.id) {
      return sendJson(res, 400, { error: 'Cannot issue onboarding invite for active self.' });
    }

    const inviteCode = generateInviteCode();
    const { salt, hash } = hashSecret(inviteCode);
    db.prepare('UPDATE users SET invite_salt = ?, invite_hash = ?, is_activated = 0 WHERE id = ?').run(salt, hash, targetId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
    recordAuditLog(db, req, session.user, 'INVITE_CODE_ISSUED', target.emp_id, `Issued one-time activation code for ${target.name}`);

    return sendJson(res, 200, { empId: target.emp_id, oneTimeInviteCode: inviteCode });
  }

  return false;
}

module.exports = { handleRolesRoutes, normalizeStaffPermissions };
