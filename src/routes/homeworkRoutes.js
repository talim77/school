'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requireRole, hasTeacherClassAccess, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { getSchoolTimezone, formatTodayDDMMYYYY, parseDDMMYYYY, getActiveAcademicYear, runInTransaction } = require('../utils/schoolTime');

const VALID_TYPES = ['Daily Homework', 'Practice Worksheet', 'Chapter Notes / PDF'];
const MAX_FILE_BYTES = 2 * 1024 * 1024;

const ALLOWED_EXTENSIONS = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8'
};

function verifyMagicBytes(ext, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  if (ext === '.pdf') {
    return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (ext === '.png') {
    return buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 &&
      buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
  }
  if (ext === '.webp') {
    return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (ext === '.txt') {
    return !buf.includes(0x00);
  }
  return false;
}

function getUploadsDir(ctx) {
  const baseDataDir = ctx.dataDir || path.join(process.cwd(), 'data');
  const dir = path.resolve(baseDataDir, 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getAccessibleClasses(db, schoolId, user) {
  const allClasses = db.prepare('SELECT id, display_name, room FROM classes WHERE school_id = ? ORDER BY sort_order ASC, display_name ASC').all(schoolId);
  if (user.role === 'admin') return allClasses;
  const allowed = new Set(user.assignedClasses || []);
  return allClasses.filter((c) => allowed.has(c.id));
}

async function handleHomeworkRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/homework/files/:fileId (Strictly teacher/admin, tenant & class scoped, no orphan leak)
  const fileMatch = pathname.match(/^\/api\/homework\/files\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'GET' && fileMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const schoolId = session.schoolId;
    const fileId = fileMatch[1];
    const fileRow = db.prepare('SELECT * FROM homework_files WHERE id = ? AND school_id = ?').get(fileId, schoolId);
    if (!fileRow) return sendJson(res, 404, { error: 'Attachment not found' });

    const hwRow = db.prepare('SELECT class_id, academic_year FROM homework_items WHERE school_id = ? AND attachment_id = ?').get(schoolId, fileId);
    if (session.user.role === 'teacher') {
      if (!hwRow || !hasTeacherClassAccess(session.user, hwRow.class_id)) {
        return sendJson(res, 403, { error: 'Forbidden: Attachment is not linked to your assigned classes' });
      }
    }

    const uploadsDir = getUploadsDir(ctx);
    const fullPath = path.resolve(uploadsDir, path.basename(fileRow.stored_name));
    if (!fullPath.startsWith(uploadsDir + path.sep) || !fs.existsSync(fullPath)) {
      return sendJson(res, 404, { error: 'Attachment file missing on server' });
    }

    const safeDownloadName = String(fileRow.original_name || 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_');
    res.writeHead(200, {
      'Content-Type': fileRow.mime_type || 'application/octet-stream',
      'Content-Length': String(fileRow.size_bytes),
      'Content-Disposition': `attachment; filename="${safeDownloadName}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store'
    });
    fs.createReadStream(fullPath).pipe(res);
    return true;
  }

  // GET /api/homework
  if (req.method === 'GET' && pathname === '/api/homework') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const schoolId = session.schoolId;
    const user = session.user;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const classIdFilter = sanitizeText(urlObj.searchParams.get('classId') || 'all', 40);
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();

    const accessibleClasses = getAccessibleClasses(db, schoolId, user);
    const accessibleSet = new Set(accessibleClasses.map((c) => c.id));
    const subjects = db.prepare('SELECT id, name, code FROM subjects WHERE school_id = ? ORDER BY name ASC').all(schoolId);

    if (classIdFilter !== 'all' && !hasTeacherClassAccess(user, classIdFilter)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to your profile' });
    }

    const rows = db.prepare(`
      SELECT h.*, c.display_name AS class_name, s.name AS subject_name
      FROM homework_items h
      JOIN classes c ON c.id = h.class_id AND c.school_id = h.school_id
      JOIN subjects s ON s.id = h.subject_id AND s.school_id = h.school_id
      WHERE h.school_id = ? AND h.academic_year = ?
      ORDER BY h.rowid DESC
    `).all(schoolId, ay);

    const items = rows.filter((h) => {
      if (user.role === 'teacher' && !accessibleSet.has(h.class_id)) return false;
      if (classIdFilter !== 'all' && h.class_id !== classIdFilter) return false;
      if (q) {
        const hay = `${h.title} ${h.instructions} ${h.class_name} ${h.subject_name} ${h.assignment_type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).map((h) => ({
      id: h.id, classId: h.class_id, className: h.class_name,
      subjectId: h.subject_id, subjectName: h.subject_name,
      assignmentType: h.assignment_type, title: h.title, dueDate: h.due_date,
      instructions: h.instructions, attachmentId: h.attachment_id,
      attachmentName: h.attachment_name, attachmentSize: Number(h.attachment_size || 0),
      createdByEmpId: h.created_by_emp_id, createdByName: h.created_by_name,
      viewCount: Number(h.view_count || 0), createdAt: h.created_at
    }));

    return sendJson(res, 200, { academicYear: ay, classes: accessibleClasses, subjects, items });
  }

  // POST /api/homework (Atomic disk + DB write with cleanup on failure)
  if (req.method === 'POST' && pathname === '/api/homework') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const user = session.user;
    const body = await readJsonBody(req, 4 * 1024 * 1024);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const classId = sanitizeText(body.classId, 40);
    const subjectId = sanitizeText(body.subjectId, 40);
    const assignmentType = VALID_TYPES.includes(body.assignmentType) ? body.assignmentType : 'Daily Homework';
    const title = sanitizeText(body.title, 160);
    const dueDate = sanitizeText(body.dueDate, 20);
    const instructions = sanitizeText(body.instructions || '', 2000);

    if (!classId || !subjectId || title.length < 3 || !parseDDMMYYYY(dueDate)) {
      return sendJson(res, 400, { error: 'Class, Subject, Title (min 3 chars), and valid Due Date (DD/MM/YYYY) are required.' });
    }
    if (!hasTeacherClassAccess(user, classId)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to your profile' });
    }

    const cls = db.prepare('SELECT id, display_name FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
    const sub = db.prepare('SELECT id, name FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, schoolId);
    if (!cls || !sub) {
      return sendJson(res, 404, { error: 'Class or Subject not found' });
    }

    let attachmentId = '';
    let attachmentName = '';
    let attachmentSize = 0;
    let storedName = '';
    let expectedMime = '';
    let writtenPath = '';

    if (body.attachment && typeof body.attachment === 'object' && body.attachment.base64Data) {
      const origName = sanitizeText(body.attachment.fileName || 'material.pdf', 120);
      const ext = path.extname(origName).toLowerCase();
      expectedMime = ALLOWED_EXTENSIONS[ext];
      if (!expectedMime) {
        return sendJson(res, 400, { error: 'Unsupported file type. Allowed: PDF, PNG, JPG, WEBP, TXT.' });
      }

      const cleanB64 = String(body.attachment.base64Data).replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
      if (!cleanB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
        return sendJson(res, 400, { error: 'Invalid base64 attachment data.' });
      }
      const buf = Buffer.from(cleanB64, 'base64');
      if (buf.length === 0 || buf.length > MAX_FILE_BYTES) {
        return sendJson(res, 400, { error: 'Attachment must be non-empty and under 2 MB.' });
      }
      if (!verifyMagicBytes(ext, buf)) {
        return sendJson(res, 400, { error: 'File signature does not match its extension.' });
      }

      attachmentId = 'hwf_' + generateRandomHex(8);
      storedName = `${attachmentId}${ext}`;
      const uploadsDir = getUploadsDir(ctx);
      writtenPath = path.join(uploadsDir, storedName);
      fs.writeFileSync(writtenPath, buf, { mode: 0o600 });

      attachmentName = origName;
      attachmentSize = buf.length;
    }

    const id = 'hw_' + generateRandomHex(8);
    const nowIso = new Date().toISOString();
    const todayStr = formatTodayDDMMYYYY(tz);

    try {
      runInTransaction(db, () => {
        if (attachmentId) {
          db.prepare(`
            INSERT INTO homework_files (id, school_id, original_name, stored_name, mime_type, size_bytes, uploaded_by_emp_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(attachmentId, schoolId, attachmentName, storedName, expectedMime, attachmentSize, user.empId, nowIso);
        }
        db.prepare(`
          INSERT INTO homework_items (
            id, school_id, academic_year, class_id, subject_id, assignment_type, title, due_date, instructions,
            attachment_id, attachment_name, attachment_size, created_by_emp_id, created_by_name, view_count, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        `).run(
          id, schoolId, ay, classId, subjectId, assignmentType, title, dueDate, instructions,
          attachmentId, attachmentName, attachmentSize, user.empId, user.name, todayStr, nowIso
        );
        recordAuditLog(db, req, user, 'HOMEWORK_PUBLISHED', `${cls.display_name} · ${sub.name}`, `${assignmentType}: ${title}`, schoolId);
      });
    } catch (err) {
      if (writtenPath) {
        try { fs.unlinkSync(writtenPath); } catch {}
      }
      throw err;
    }

    return sendJson(res, 201, { id, attachmentId, attachmentName, attachmentSize });
  }

  // PUT /api/homework/:id or DELETE /api/homework/:id
  const itemMatch = pathname.match(/^\/api\/homework\/([a-zA-Z0-9_-]+)$/);
  if (itemMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requireRole(res, session.user, ['teacher', 'admin'])) return true;

    const schoolId = session.schoolId;
    const hwId = itemMatch[1];
    const existing = db.prepare('SELECT * FROM homework_items WHERE id = ? AND school_id = ?').get(hwId, schoolId);
    if (!existing) return sendJson(res, 404, { error: 'Homework item not found' });

    if (!hasTeacherClassAccess(session.user, existing.class_id)) {
      return sendJson(res, 403, { error: 'Forbidden: Class is not assigned to your profile' });
    }

    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      const assignmentType = VALID_TYPES.includes(body.assignmentType) ? body.assignmentType : existing.assignment_type;
      const title = sanitizeText(body.title !== undefined ? body.title : existing.title, 160);
      const dueDate = sanitizeText(body.dueDate !== undefined ? body.dueDate : existing.due_date, 20);
      const instructions = sanitizeText(body.instructions !== undefined ? body.instructions : existing.instructions, 2000);

      if (title.length < 3 || !parseDDMMYYYY(dueDate)) {
        return sendJson(res, 400, { error: 'Title (min 3 chars) and valid Due Date (DD/MM/YYYY) are required.' });
      }

      runInTransaction(db, () => {
        db.prepare(`
          UPDATE homework_items SET assignment_type = ?, title = ?, due_date = ?, instructions = ?, updated_at = ?
          WHERE id = ? AND school_id = ?
        `).run(assignmentType, title, dueDate, instructions, new Date().toISOString(), hwId, schoolId);
        recordAuditLog(db, req, session.user, 'HOMEWORK_UPDATED', hwId, title, schoolId);
      });
      return sendJson(res, 200, { id: hwId, updated: true });
    }

    // DELETE: Remove DB rows first inside transaction, then unlink file from disk
    let storedNameToDelete = '';
    runInTransaction(db, () => {
      if (existing.attachment_id) {
        const fileRow = db.prepare('SELECT stored_name FROM homework_files WHERE id = ? AND school_id = ?').get(existing.attachment_id, schoolId);
        if (fileRow) storedNameToDelete = fileRow.stored_name;
        db.prepare('DELETE FROM homework_files WHERE id = ? AND school_id = ?').run(existing.attachment_id, schoolId);
      }
      db.prepare('DELETE FROM homework_items WHERE id = ? AND school_id = ?').run(hwId, schoolId);
      recordAuditLog(db, req, session.user, 'HOMEWORK_DELETED', hwId, existing.title, schoolId);
    });

    if (storedNameToDelete) {
      const uploadsDir = getUploadsDir(ctx);
      const fullPath = path.resolve(uploadsDir, path.basename(storedNameToDelete));
      if (fullPath.startsWith(uploadsDir + path.sep) && fs.existsSync(fullPath)) {
        try { fs.unlinkSync(fullPath); } catch {}
      }
    }
    return sendJson(res, 200, { id: hwId, deleted: true });
  }

  return false;
}

module.exports = { handleHomeworkRoutes };
