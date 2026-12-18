'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { formatTodayDDMMYYYY } = require('../db/seed');
const { isTuitionFeeHead } = require('../db/feeSchedule');

const VALID_MODES = ['Cash', 'UPI', 'Card', 'Bank Transfer'];

function nextReceiptNumber(db) {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM fee_receipts').get();
  const seq = 4412 + Number(countRow.cnt || 0);
  return `REC-2026-${seq}`;
}

function formatNowDisplay() {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  let hours = now.getHours();
  const mins = String(now.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${dd}/${mm}/${yyyy} ${String(hours).padStart(2, '0')}:${mins} ${ampm}`;
}

function getStudentWithLedger(db, studentId, ay) {
  const student = db.prepare(`
    SELECT s.*, c.display_name AS class_name
    FROM students s
    JOIN classes c ON c.id = s.class_id
    WHERE s.id = ?
  `).get(studentId);
  if (!student) return null;

  const feeItems = db.prepare(`
    SELECT id, fee_head, due_date, amount, paid_amount, status, receipt_no
    FROM fee_items
    WHERE student_id = ? AND academic_year = ?
    ORDER BY CASE WHEN status = 'Paid' THEN 1 ELSE 0 END ASC, rowid ASC
  `).all(studentId, ay);

  const receipts = db.prepare(`
    SELECT id, receipt_no, offline_serial, total_amount, payment_mode, txn_ref, items_json, collected_by_name, issued_at
    FROM fee_receipts
    WHERE student_id = ? AND academic_year = ?
    ORDER BY rowid DESC
  `).all(studentId, ay);

  return { student, feeItems, receipts };
}

async function handleFeesRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/students/search?q=...
  if (req.method === 'GET' && pathname === '/api/students/search') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'view')) return true;

    const urlObj = new URL(req.url, 'http://localhost');
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();
    const ay = session.academicYear || '2026-27';

    const rows = q
      ? db.prepare(`
          SELECT s.id, s.adm_no, s.roll_no, s.name, s.father_name, s.father_phone, c.display_name AS class_name
          FROM students s JOIN classes c ON c.id = s.class_id
          WHERE s.academic_year = ? AND (LOWER(s.adm_no) LIKE ? OR LOWER(s.name) LIKE ? OR s.father_phone LIKE ?)
          ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC, s.adm_no ASC
          LIMIT 25
        `).all(ay, `%${q}%`, `%${q}%`, `%${q}%`)
      : db.prepare(`
          SELECT s.id, s.adm_no, s.roll_no, s.name, s.father_name, s.father_phone, c.display_name AS class_name
          FROM students s JOIN classes c ON c.id = s.class_id
          WHERE s.academic_year = ?
          ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC, s.adm_no ASC
          LIMIT 25
        `).all(ay);

    return sendJson(res, 200, { students: rows });
  }

  // GET /api/students/:id/ledger
  const ledgerMatch = pathname.match(/^\/api\/students\/([a-zA-Z0-9_-]+)\/ledger$/);
  if (req.method === 'GET' && ledgerMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'view')) return true;

    const data = getStudentWithLedger(db, ledgerMatch[1], session.academicYear || '2026-27');
    if (!data) return sendJson(res, 404, { error: 'Student not found' });
    return sendJson(res, 200, data);
  }

  // GET /api/fees/receipts
  if (req.method === 'GET' && pathname === '/api/fees/receipts') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'view')) return true;

    const ay = session.academicYear || '2026-27';
    const receipts = db.prepare(`
      SELECT r.id, r.receipt_no, r.offline_serial, r.total_amount, r.payment_mode, r.txn_ref,
             r.items_json, r.collected_by_name, r.issued_at,
             s.name AS student_name, s.adm_no, c.display_name AS class_name
      FROM fee_receipts r
      JOIN students s ON s.id = r.student_id
      JOIN classes c ON c.id = s.class_id
      WHERE r.academic_year = ?
      ORDER BY r.rowid DESC
      LIMIT 25
    `).all(ay);

    return sendJson(res, 200, {
      receipts,
      nextReceiptPreview: nextReceiptNumber(db),
      today: formatTodayDDMMYYYY()
    });
  }

  // Explicit immutability guard on fee receipts (even Admin cannot delete/overwrite issued receipts)
  if ((req.method === 'DELETE' || req.method === 'PUT' || req.method === 'PATCH') && pathname.startsWith('/api/fees/receipts')) {
    if (!requireAuth(req, res, ctx)) return true;
    return sendJson(res, 403, { error: 'Issued fee receipts are immutable and cannot be modified or deleted.' });
  }

  // POST /api/fees/collect
  if (req.method === 'POST' && pathname === '/api/fees/collect') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'collect')) return true;

    const body = await readJsonBody(req);
    const studentId = sanitizeText(body.studentId, 40);
    const itemIds = Array.isArray(body.feeItemIds) ? body.feeItemIds.map((x) => sanitizeText(x, 40)).filter(Boolean) : [];
    const paymentMode = sanitizeText(body.paymentMode, 24);
    const txnRef = sanitizeText(body.txnRef || '', 80);
    const offlineSerial = sanitizeText(body.offlineSerial || '', 48);
    const partialAmountRaw = body.partialAmount != null && body.partialAmount !== '' ? Number(body.partialAmount) : null;
    const ay = session.academicYear || '2026-27';

    if (!studentId || itemIds.length === 0) {
      return sendJson(res, 400, { error: 'Select a student and at least one pending fee item.' });
    }
    if (!VALID_MODES.includes(paymentMode)) {
      return sendJson(res, 400, { error: 'Invalid payment mode.' });
    }

    if (offlineSerial) {
      const existingOffline = db.prepare('SELECT * FROM fee_receipts WHERE offline_serial = ?').get(offlineSerial);
      if (existingOffline) {
        return sendJson(res, 200, { receipt: existingOffline, deduplicated: true });
      }
    }

    const student = db.prepare('SELECT id, name, adm_no FROM students WHERE id = ?').get(studentId);
    if (!student) return sendJson(res, 404, { error: 'Student not found' });

    const placeholders = itemIds.map(() => '?').join(',');
    const feeRows = db.prepare(`
      SELECT * FROM fee_items
      WHERE student_id = ? AND academic_year = ? AND status != 'Paid' AND id IN (${placeholders})
      ORDER BY rowid ASC
    `).all(studentId, ay, ...itemIds);

    if (feeRows.length === 0) {
      return sendJson(res, 409, { error: 'Selected fee heads are already paid or unavailable.' });
    }

    const totalOutstanding = feeRows.reduce((sum, r) => sum + (r.amount - r.paid_amount), 0);
    let amountToCollect = totalOutstanding;
    if (partialAmountRaw !== null) {
      if (!Number.isFinite(partialAmountRaw) || partialAmountRaw <= 0 || !Number.isInteger(partialAmountRaw)) {
        return sendJson(res, 400, { error: 'Partial payment must be a positive whole ₹ amount.' });
      }
      if (partialAmountRaw > totalOutstanding) {
        return sendJson(res, 400, { error: `Partial amount (₹${partialAmountRaw}) cannot exceed selected dues (₹${totalOutstanding}).` });
      }
      amountToCollect = partialAmountRaw;
    }

    const receiptNo = nextReceiptNumber(db);
    const receiptId = 'rcp_' + generateRandomHex(8);
    const issuedAt = formatNowDisplay();

    db.exec('BEGIN');
    try {
      let remaining = amountToCollect;
      const appliedItems = [];

      for (const item of feeRows) {
        if (remaining <= 0) break;
        const itemDue = item.amount - item.paid_amount;
        const payNow = Math.min(itemDue, remaining);
        const newPaid = item.paid_amount + payNow;
        const newStatus = newPaid >= item.amount ? 'Paid' : 'Partial';
        db.prepare('UPDATE fee_items SET paid_amount = ?, status = ?, receipt_no = ? WHERE id = ?')
          .run(newPaid, newStatus, receiptNo, item.id);
        appliedItems.push({ id: item.id, fee_head: item.fee_head, amount: payNow });
        remaining -= payNow;
      }

      db.prepare(`
        INSERT INTO fee_receipts (
          id, receipt_no, offline_serial, student_id, academic_year, total_amount,
          payment_mode, txn_ref, items_json, collected_by_emp_id, collected_by_name, issued_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        receiptId,
        receiptNo,
        offlineSerial,
        studentId,
        ay,
        amountToCollect,
        paymentMode,
        txnRef || `${paymentMode.toUpperCase()}-COUNTER`,
        JSON.stringify(appliedItems),
        session.user.empId,
        session.user.name,
        issuedAt
      );

      recordAuditLog(
        db,
        req,
        session.user,
        'FEE_RECEIPT_ISSUED',
        receiptNo,
        `Collected ₹${amountToCollect.toLocaleString('en-IN')} from ${student.name} (${student.adm_no}) via ${paymentMode}`
      );

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const receipt = db.prepare(`
      SELECT r.*, s.name AS student_name, s.adm_no, c.display_name AS class_name
      FROM fee_receipts r
      JOIN students s ON s.id = r.student_id
      JOIN classes c ON c.id = s.class_id
      WHERE r.id = ?
    `).get(receiptId);

    return sendJson(res, 201, {
      receipt,
      ledger: getStudentWithLedger(db, studentId, ay),
      nextReceiptPreview: nextReceiptNumber(db)
    });
  }

  // POST /api/fees/discount-request (Staff submits -> goes to Principal Approval Queue)
  if (req.method === 'POST' && pathname === '/api/fees/discount-request') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'requestDiscount')) return true;

    const body = await readJsonBody(req);
    const studentId = sanitizeText(body.studentId, 40);
    const amount = Number(body.amount);
    const reason = sanitizeText(body.reason, 180);

    if (!studentId || !Number.isFinite(amount) || amount <= 0 || !reason) {
      return sendJson(res, 400, { error: 'Student, positive discount amount, and reason are required.' });
    }

    const student = db.prepare(`
      SELECT s.id, s.name, c.display_name AS class_name
      FROM students s JOIN classes c ON c.id = s.class_id
      WHERE s.id = ?
    `).get(studentId);
    if (!student) return sendJson(res, 404, { error: 'Student not found' });

    const id = 'apr_' + generateRandomHex(6);
    const todayStr = formatTodayDDMMYYYY();

    db.prepare(`
      INSERT INTO approval_queue (
        id, type, badge_label, title, subtitle, requester_emp_id, requester_name,
        target_ref, amount, status, created_at
      ) VALUES (?, 'discount', 'Fee Concession', ?, ?, ?, ?, ?, ?, 'Pending', ?)
    `).run(
      id,
      `₹${Math.round(amount).toLocaleString('en-IN')}`,
      `${student.name} · ${student.class_name} (${reason})`,
      session.user.empId,
      session.user.name,
      student.id,
      Math.round(amount),
      todayStr
    );

    recordAuditLog(db, req, session.user, 'FEE_DISCOUNT_REQUESTED', student.name, `Requested ₹${Math.round(amount)} concession: ${reason}`);
    return sendJson(res, 201, { id, status: 'Pending' });
  }

  // POST /api/fees/add-head (Add non-tuition school fee head such as Admission Fee, Exam Fee, Transport Fee, Lab Fee)
  if (req.method === 'POST' && pathname === '/api/fees/add-head') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'collect')) return true;

    const body = await readJsonBody(req);
    const studentId = sanitizeText(body.studentId, 40);
    const feeHead = sanitizeText(body.feeHead, 80);
    const dueDate = sanitizeText(body.dueDate || formatTodayDDMMYYYY(), 20);
    const amount = Number(body.amount);
    const ay = session.academicYear || '2026-27';

    if (!studentId || !feeHead || !Number.isInteger(amount) || amount <= 0) {
      return sendJson(res, 400, { error: 'Student, fee head name, and positive whole ₹ amount are required.' });
    }
    if (isTuitionFeeHead(feeHead)) {
      return sendJson(res, 400, { error: 'Tuition fees are not applicable in this school. Only school, admission, exam, lab, or activity fees are allowed.' });
    }

    const student = db.prepare('SELECT id, name, adm_no FROM students WHERE id = ?').get(studentId);
    if (!student) return sendJson(res, 404, { error: 'Student not found' });

    const id = 'fee_' + generateRandomHex(8);
    db.prepare(`
      INSERT INTO fee_items (id, student_id, academic_year, fee_head, due_date, amount, paid_amount, status, receipt_no)
      VALUES (?, ?, ?, ?, ?, ?, 0, 'Pending', '')
    `).run(id, studentId, ay, feeHead, dueDate, amount);

    recordAuditLog(db, req, session.user, 'FEE_HEAD_ADDED', student.adm_no, `Added ${feeHead} (₹${amount}) for ${student.name}`);
    return sendJson(res, 201, { id, ledger: getStudentWithLedger(db, studentId, ay) });
  }

  return false;
}

module.exports = { handleFeesRoutes };
