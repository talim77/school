'use strict';

const { generateRandomHex, sanitizeText, sanitizeSafeUrl } = require('../security/crypto');
const { requireAuth, hasPermission, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { formatTodayDDMMYYYY } = require('../db/seed');

const VALID_CATEGORIES = ['Academic', 'Exam Schedule', 'Holiday', 'Fee Reminder', 'Urgent Alert'];
const VALID_PRIORITIES = ['Normal', 'Urgent Pin'];
const VALID_AUDIENCES = ['All Teachers', 'Office Staff', 'Class 8-A Parents'];

function normalizeAudienceBucket(audiences) {
  if (audiences.includes('All Teachers') && audiences.includes('Office Staff')) return 'all';
  if (audiences.includes('Class 8-A Parents') && audiences.length === 1) return 'parents';
  if (audiences.includes('Office Staff') && !audiences.includes('All Teachers')) return 'staff';
  if (audiences.includes('All Teachers') && !audiences.includes('Office Staff')) return 'teachers';
  return 'all';
}

function canViewNotices(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'teacher') return true;
  if (user.role === 'staff') return hasPermission(user, 'notices', 'view');
  return false;
}

async function handleNoticesRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/notices?audience=all|teachers|staff|parents&q=...
  if (req.method === 'GET' && pathname === '/api/notices') {
    if (!requireAuth(req, res, ctx)) return true;
    const user = session.user;
    if (!canViewNotices(user)) {
      return sendJson(res, 403, { error: 'Forbidden: missing permission notices.view' });
    }

    const urlObj = new URL(req.url, 'http://localhost');
    const ay = session.academicYear || '2026-27';
    const audienceFilter = sanitizeText(urlObj.searchParams.get('audience') || 'all', 24).toLowerCase();
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();

    const rows = db.prepare(`
      SELECT n.*,
             EXISTS(SELECT 1 FROM notice_views nv WHERE nv.notice_id = n.id AND nv.user_emp_id = ?) AS viewed_by_me
      FROM notices n
      WHERE n.is_archived = 0 AND (n.academic_year = ? OR n.academic_year = '')
      ORDER BY n.is_pinned DESC, n.rowid DESC
    `).all(user.empId, ay);

    const visible = rows.filter((n) => {
      let audList = [];
      try { audList = JSON.parse(n.audience_json || '[]'); } catch {}

      if (user.role === 'teacher') {
        const forTeachers = n.audience === 'all' || n.audience === 'teachers' || audList.includes('All Teachers');
        if (!forTeachers) return false;
      }

      if (audienceFilter && audienceFilter !== 'all') {
        if (audienceFilter === 'teachers' && n.audience !== 'teachers' && !audList.includes('All Teachers')) return false;
        if (audienceFilter === 'staff' && n.audience !== 'staff' && !audList.includes('Office Staff')) return false;
        if (audienceFilter === 'parents' && n.audience !== 'parents' && !audList.includes('Class 8-A Parents')) return false;
      }

      if (q) {
        const hay = `${n.title} ${n.body} ${n.category} ${n.published_by}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).map((n) => {
      let audiences = [];
      try { audiences = JSON.parse(n.audience_json || '[]'); } catch {}
      return {
        id: n.id,
        title: n.title,
        body: n.body,
        category: n.category || 'Academic',
        priority: n.priority || 'Normal',
        audience: n.audience,
        audiences,
        attachment: n.attachment || '',
        publishedBy: n.published_by,
        publishedByEmpId: n.published_by_emp_id || '',
        publishedByRole: n.published_by_role || '',
        isPinned: Boolean(n.is_pinned),
        viewCount: Number(n.view_count || 0),
        viewedByMe: Boolean(n.viewed_by_me),
        createdAt: n.created_at
      };
    });

    return sendJson(res, 200, {
      notices: visible,
      canPublish: hasPermission(user, 'notices', 'publish')
    });
  }

  // POST /api/notices (Requires notices.publish)
  if (req.method === 'POST' && pathname === '/api/notices') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'notices', 'publish')) return true;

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

    let attachment = '';
    const rawAtt = sanitizeText(body.attachment || '', 260);
    if (rawAtt) {
      if (/^https?:\/\//i.test(rawAtt) || rawAtt.startsWith('/')) {
        attachment = sanitizeSafeUrl(rawAtt);
        if (!attachment) {
          return sendJson(res, 400, { error: 'Attachment URL must use http(s) or a safe relative path.' });
        }
      } else {
        attachment = rawAtt;
      }
    }

    const id = 'ntc_' + generateRandomHex(8);
    const ay = session.academicYear || '2026-27';
    const bucket = normalizeAudienceBucket(audiences);
    const isPinned = priority === 'Urgent Pin' ? 1 : 0;
    const todayStr = formatTodayDDMMYYYY();

    db.prepare(`
      INSERT INTO notices (
        id, academic_year, title, body, category, priority, audience, audience_json,
        attachment, published_by, published_by_emp_id, published_by_role, is_pinned, is_archived, view_count, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)
    `).run(
      id, ay, title, msgBody, category, priority, bucket, JSON.stringify(audiences),
      attachment, session.user.name, session.user.empId, session.user.role, isPinned, todayStr
    );

    db.prepare('INSERT OR IGNORE INTO notice_views (notice_id, user_emp_id, viewed_at) VALUES (?, ?, ?)')
      .run(id, session.user.empId, new Date().toISOString());

    recordAuditLog(db, req, session.user, 'NOTICE_PUBLISHED', id, `${category} (${priority}): ${title}`);
    return sendJson(res, 201, { id });
  }

  // POST /api/notices/:id/pin (Toggle pin, requires notices.publish)
  const pinMatch = pathname.match(/^\/api\/notices\/([a-zA-Z0-9_-]+)\/pin$/);
  if (req.method === 'POST' && pinMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'notices', 'publish')) return true;

    const id = pinMatch[1];
    const existing = db.prepare('SELECT id, title, is_pinned FROM notices WHERE id = ? AND is_archived = 0').get(id);
    if (!existing) return sendJson(res, 404, { error: 'Circular not found' });

    const nextPin = existing.is_pinned ? 0 : 1;
    const nextPriority = nextPin ? 'Urgent Pin' : 'Normal';
    db.prepare('UPDATE notices SET is_pinned = ?, priority = ? WHERE id = ?').run(nextPin, nextPriority, id);
    recordAuditLog(db, req, session.user, 'NOTICE_PIN_TOGGLED', id, `${existing.title} -> ${nextPriority}`);
    return sendJson(res, 200, { id, isPinned: Boolean(nextPin), priority: nextPriority });
  }

  // POST /api/notices/:id/archive (Requires notices.publish)
  const archiveMatch = pathname.match(/^\/api\/notices\/([a-zA-Z0-9_-]+)\/archive$/);
  if (req.method === 'POST' && archiveMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'notices', 'publish')) return true;

    const id = archiveMatch[1];
    const existing = db.prepare('SELECT id, title FROM notices WHERE id = ? AND is_archived = 0').get(id);
    if (!existing) return sendJson(res, 404, { error: 'Circular not found' });

    db.prepare('UPDATE notices SET is_archived = 1 WHERE id = ?').run(id);
    recordAuditLog(db, req, session.user, 'NOTICE_ARCHIVED', id, existing.title);
    return sendJson(res, 200, { id, archived: true });
  }

  // POST /api/notices/:id/view (Records unique user read acknowledgement)
  const viewMatch = pathname.match(/^\/api\/notices\/([a-zA-Z0-9_-]+)\/view$/);
  if (req.method === 'POST' && viewMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!canViewNotices(session.user)) {
      return sendJson(res, 403, { error: 'Forbidden: missing permission notices.view' });
    }

    const id = viewMatch[1];
    const existing = db.prepare('SELECT id, audience, audience_json, view_count FROM notices WHERE id = ? AND is_archived = 0').get(id);
    if (!existing) return sendJson(res, 404, { error: 'Circular not found' });

    if (session.user.role === 'teacher') {
      let audList = [];
      try { audList = JSON.parse(existing.audience_json || '[]'); } catch {}
      if (!(existing.audience === 'all' || existing.audience === 'teachers' || audList.includes('All Teachers'))) {
        return sendJson(res, 403, { error: 'Forbidden: circular is not scoped to Teachers' });
      }
    }

    const resInsert = db.prepare('INSERT OR IGNORE INTO notice_views (notice_id, user_emp_id, viewed_at) VALUES (?, ?, ?)')
      .run(id, session.user.empId, new Date().toISOString());
    if (resInsert.changes > 0) {
      db.prepare('UPDATE notices SET view_count = view_count + 1 WHERE id = ?').run(id);
    }
    const updated = db.prepare('SELECT view_count FROM notices WHERE id = ?').get(id);
    return sendJson(res, 200, { id, viewCount: updated.view_count, viewedByMe: true });
  }

  return false;
}

module.exports = { handleNoticesRoutes };
