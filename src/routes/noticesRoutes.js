'use strict';

const { generateRandomHex, sanitizeText, sanitizeSafeUrl } = require('../security/crypto');
const { requireAuth, hasPermission, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { getSchoolTimezone, formatTodayDDMMYYYY, getActiveAcademicYear, runInTransaction, safeJsonParse } = require('../utils/schoolTime');

const VALID_CATEGORIES = ['Academic', 'Exam Schedule', 'Holiday', 'Fee Reminder', 'Urgent Alert'];
const VALID_PRIORITIES = ['Normal', 'Urgent Pin'];
const VALID_AUDIENCES = ['All Teachers', 'Office Staff', 'All Parents'];

function normalizeAudienceBucket(audiences) {
  if (audiences.includes('All Teachers') && audiences.includes('Office Staff')) return 'all';
  if (audiences.includes('All Parents') && audiences.length === 1) return 'parents';
  if (audiences.includes('Office Staff') && !audiences.includes('All Teachers')) return 'staff';
  if (audiences.includes('All Teachers') && !audiences.includes('Office Staff')) return 'teachers';
  return 'all';
}

function canViewNotices(user) {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'teacher') return true;
  if (user.role === 'staff') return hasPermission(user, 'notices', 'view');
  return false;
}

function isNoticeVisibleToUser(noticeRow, user) {
  if (user.role === 'admin') return true;
  const audList = safeJsonParse(noticeRow.audience_json, []);
  if (user.role === 'teacher') {
    return noticeRow.audience === 'all' || noticeRow.audience === 'teachers' || audList.includes('All Teachers');
  }
  if (user.role === 'staff') {
    return noticeRow.audience === 'all' || noticeRow.audience === 'staff' || audList.includes('Office Staff') || noticeRow.published_by_emp_id === user.empId;
  }
  return false;
}

function sanitizeAttachmentInput(rawInput) {
  const rawAtt = sanitizeText(rawInput || '', 260);
  if (!rawAtt) return { ok: true, value: '' };
  // Block any dangerous URI scheme (javascript:, data:, vbscript:, file:, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawAtt) || rawAtt.startsWith('/')) {
    const safe = sanitizeSafeUrl(rawAtt);
    if (!safe || /^data:/i.test(safe)) {
      return { ok: false, error: 'Attachment URL must use http(s) or a safe relative path.' };
    }
    return { ok: true, value: safe };
  }
  // Plain filename label only (e.g. Academic_Calendar_2026.pdf)
  if (!/^[a-zA-Z0-9._\- ()]+$/.test(rawAtt)) {
    return { ok: false, error: 'Attachment must be a valid filename or http(s) URL.' };
  }
  return { ok: true, value: rawAtt };
}

async function handleNoticesRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/notices
  if (req.method === 'GET' && pathname === '/api/notices') {
    if (!requireAuth(req, res, ctx)) return true;
    const user = session.user;
    if (!canViewNotices(user)) {
      return sendJson(res, 403, { error: 'Forbidden: missing permission notices.view' });
    }

    const schoolId = session.schoolId;
    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const audienceFilter = sanitizeText(urlObj.searchParams.get('audience') || 'all', 24).toLowerCase();
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();

    const rows = db.prepare(`
      SELECT n.*,
             EXISTS(SELECT 1 FROM notice_views nv WHERE nv.notice_id = n.id AND nv.user_emp_id = ?) AS viewed_by_me
      FROM notices n
      WHERE n.school_id = ? AND n.is_archived = 0 AND (n.academic_year = ? OR n.academic_year = '')
      ORDER BY n.is_pinned DESC, n.rowid DESC
    `).all(user.empId, schoolId, ay);

    const visible = rows.filter((n) => {
      if (!isNoticeVisibleToUser(n, user)) return false;

      const audList = safeJsonParse(n.audience_json, []);
      if (audienceFilter && audienceFilter !== 'all') {
        if (audienceFilter === 'teachers' && n.audience !== 'all' && n.audience !== 'teachers' && !audList.includes('All Teachers')) return false;
        if (audienceFilter === 'staff' && n.audience !== 'all' && n.audience !== 'staff' && !audList.includes('Office Staff')) return false;
        if (audienceFilter === 'parents' && n.audience !== 'all' && n.audience !== 'parents' && !audList.includes('All Parents')) return false;
      }

      if (q) {
        const hay = `${n.title} ${n.body} ${n.category} ${n.published_by}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).map((n) => ({
      id: n.id,
      title: n.title,
      body: n.body,
      category: n.category || 'Academic',
      priority: n.priority || 'Normal',
      audience: n.audience,
      audiences: safeJsonParse(n.audience_json, []),
      attachment: n.attachment || '',
      publishedBy: n.published_by,
      publishedByEmpId: n.published_by_emp_id || '',
      publishedByRole: n.published_by_role || '',
      isPinned: Boolean(n.is_pinned),
      viewCount: Number(n.view_count || 0),
      viewedByMe: Boolean(n.viewed_by_me),
      createdAt: n.created_at
    }));

    return sendJson(res, 200, {
      notices: visible,
      canPublish: hasPermission(user, 'notices', 'publish')
    });
  }

  // POST /api/notices
  if (req.method === 'POST' && pathname === '/api/notices') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'notices', 'publish')) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const body = await readJsonBody(req);
    const title = sanitizeText(body.title, 140);
    const msgBody = sanitizeText(body.body, 2000);
    const category = VALID_CATEGORIES.includes(body.category) ? body.category : 'Academic';
    const priority = VALID_PRIORITIES.includes(body.priority) ? body.priority : 'Normal';
    const rawAudiences = Array.isArray(body.audiences) ? body.audiences.map((a) => sanitizeText(a, 40)) : [];
    const audiences = rawAudiences.filter((a) => VALID_AUDIENCES.includes(a));

    if (title.length < 3 || msgBody.length < 3) {
      return sendJson(res, 400, { error: 'Circular title and message body (minimum 3 characters) are required.' });
    }
    if (audiences.length === 0) {
      return sendJson(res, 400, { error: 'Select at least one target audience.' });
    }

    const attCheck = sanitizeAttachmentInput(body.attachment);
    if (!attCheck.ok) {
      return sendJson(res, 400, { error: attCheck.error });
    }

    const id = 'ntc_' + generateRandomHex(8);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const bucket = normalizeAudienceBucket(audiences);
    const isPinned = priority === 'Urgent Pin' ? 1 : 0;
    const todayStr = formatTodayDDMMYYYY(tz);

    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO notices (
          id, school_id, academic_year, title, body, category, priority, audience, audience_json,
          attachment, published_by, published_by_emp_id, published_by_role, is_pinned, is_archived, view_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
      `).run(
        id, schoolId, ay, title, msgBody, category, priority, bucket, JSON.stringify(audiences),
        attCheck.value, session.user.name, session.user.empId, session.user.role, isPinned, todayStr
      );
      recordAuditLog(db, req, session.user, 'NOTICE_PUBLISHED', id, `${category} (${priority}): ${title}`, schoolId);
    });

    return sendJson(res, 201, { id });
  }

  // POST /api/notices/:id/pin
  const pinMatch = pathname.match(/^\/api\/notices\/([a-zA-Z0-9_-]+)\/pin$/);
  if (req.method === 'POST' && pinMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'notices', 'publish')) return true;

    const schoolId = session.schoolId;
    const id = pinMatch[1];
    const existing = db.prepare('SELECT id, title, is_pinned, published_by_emp_id, published_by_role FROM notices WHERE id = ? AND school_id = ? AND is_archived = 0').get(id, schoolId);
    if (!existing) return sendJson(res, 404, { error: 'Circular not found' });
    if (session.user.role === 'staff' && existing.published_by_role === 'admin') {
      return sendJson(res, 403, { error: 'Forbidden: Only Principal can modify Principal circulars.' });
    }

    const nextPin = existing.is_pinned ? 0 : 1;
    const nextPriority = nextPin ? 'Urgent Pin' : 'Normal';
    db.prepare('UPDATE notices SET is_pinned = ?, priority = ? WHERE id = ? AND school_id = ?').run(nextPin, nextPriority, id, schoolId);
    recordAuditLog(db, req, session.user, 'NOTICE_PIN_TOGGLED', id, `${existing.title} -> ${nextPriority}`, schoolId);
    return sendJson(res, 200, { id, isPinned: Boolean(nextPin), priority: nextPriority });
  }

  // POST /api/notices/:id/archive
  const archiveMatch = pathname.match(/^\/api\/notices\/([a-zA-Z0-9_-]+)\/archive$/);
  if (req.method === 'POST' && archiveMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'notices', 'publish')) return true;

    const schoolId = session.schoolId;
    const id = archiveMatch[1];
    const existing = db.prepare('SELECT id, title, published_by_emp_id, published_by_role FROM notices WHERE id = ? AND school_id = ? AND is_archived = 0').get(id, schoolId);
    if (!existing) return sendJson(res, 404, { error: 'Circular not found' });
    if (session.user.role === 'staff' && existing.published_by_role === 'admin') {
      return sendJson(res, 403, { error: 'Forbidden: Only Principal can archive Principal circulars.' });
    }

    db.prepare('UPDATE notices SET is_archived = 1 WHERE id = ? AND school_id = ?').run(id, schoolId);
    recordAuditLog(db, req, session.user, 'NOTICE_ARCHIVED', id, existing.title, schoolId);
    return sendJson(res, 200, { id, archived: true });
  }

  // POST /api/notices/:id/view
  const viewMatch = pathname.match(/^\/api\/notices\/([a-zA-Z0-9_-]+)\/view$/);
  if (req.method === 'POST' && viewMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!canViewNotices(session.user)) {
      return sendJson(res, 403, { error: 'Forbidden: missing permission notices.view' });
    }

    const schoolId = session.schoolId;
    const id = viewMatch[1];
    const existing = db.prepare('SELECT id, audience, audience_json, published_by_emp_id, view_count FROM notices WHERE id = ? AND school_id = ? AND is_archived = 0').get(id, schoolId);
    if (!existing) return sendJson(res, 404, { error: 'Circular not found' });

    if (!isNoticeVisibleToUser(existing, session.user)) {
      return sendJson(res, 403, { error: 'Forbidden: circular is not scoped to your role' });
    }

    const updatedCount = runInTransaction(db, () => {
      const resInsert = db.prepare('INSERT OR IGNORE INTO notice_views (school_id, notice_id, user_emp_id, viewed_at) VALUES (?, ?, ?, ?)')
        .run(schoolId, id, session.user.empId, new Date().toISOString());
      if (resInsert.changes > 0) {
        db.prepare('UPDATE notices SET view_count = view_count + 1 WHERE id = ? AND school_id = ?').run(id, schoolId);
      }
      return db.prepare('SELECT view_count FROM notices WHERE id = ? AND school_id = ?').get(id, schoolId).view_count;
    });
    return sendJson(res, 200, { id, viewCount: updatedCount, viewedByMe: true });
  }

  return false;
}

module.exports = { handleNoticesRoutes };
