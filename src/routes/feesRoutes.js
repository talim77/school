'use strict';

const { generateRandomHex, sanitizeText } = require('../security/crypto');
const { requireAuth, requirePermission, recordAuditLog } = require('../middleware/auth');
const { sendJson, readJsonBody } = require('./helpers');
const { isTuitionFeeHead } = require('../db/feeSchedule');
const {
  getSchoolTimezone,
  formatTodayDDMMYYYY,
  formatNowDisplay,
  parseDDMMYYYY,
  getActiveAcademicYear,
  yearPrefixFromAcademicYear,
  isModuleEnabled,
  parsePositiveIntStrict,
  runInTransaction
} = require('../utils/schoolTime');

const VALID_MODES = ['Cash', 'UPI', 'Card', 'Bank Transfer'];

function nextReceiptNumber(db, schoolId, ay) {
  const yr = yearPrefixFromAcademicYear(ay);
  const rows = db.prepare('SELECT receipt_no FROM fee_receipts WHERE school_id = ?').all(schoolId);
  let maxSeq = 4411;
  for (const r of rows) {
    const m = String(r.receipt_no || '').match(/(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return `REC-${yr}-${maxSeq + 1}`;
}

function getStudentWithLedger(db, schoolId, studentId, ay) {
  const student = db.prepare(`
    SELECT s.*, c.display_name AS class_name
    FROM students s
    JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
    WHERE s.id = ? AND s.school_id = ?
  `).get(studentId, schoolId);
  if (!student) return null;

  const feeItems = db.prepare(`
    SELECT id, fee_head, due_date, amount, paid_amount, status, receipt_no
    FROM fee_items
    WHERE school_id = ? AND student_id = ? AND academic_year = ?
    ORDER BY CASE WHEN status = 'Paid' THEN 1 ELSE 0 END ASC, rowid ASC
  `).all(schoolId, studentId, ay);

  const receipts = db.prepare(`
    SELECT id, receipt_no, offline_serial, total_amount, payment_mode, txn_ref, items_json, collected_by_name, issued_at
    FROM fee_receipts
    WHERE school_id = ? AND student_id = ? AND academic_year = ?
    ORDER BY rowid DESC
  `).all(schoolId, studentId, ay);

  return { student, feeItems, receipts };
}

async function handleFeesRoutes(req, res, pathname, ctx) {
  const { db, session } = ctx;

  // GET /api/fees/overview — All active students with itemized fees & live totals (for Cards/Table & Lookup)
  if (req.method === 'GET' && pathname === '/api/fees/overview') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'view')) return true;

    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);

    const classes = db.prepare(`
      SELECT id, name, section, display_name, sort_order
      FROM classes
      WHERE school_id = ?
      ORDER BY sort_order ASC, display_name ASC
    `).all(schoolId);

    const studentRows = db.prepare(`
      SELECT s.id, s.adm_no, s.roll_no, s.name, s.class_id, s.father_name, s.father_phone,
             s.admission_date, s.admission_type, s.gender, s.status,
             c.display_name AS class_name, c.sort_order AS class_sort
      FROM students s
      JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE s.school_id = ? AND s.academic_year = ? AND s.status = 'Active'
      ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC, s.adm_no ASC
    `).all(schoolId, ay);

    const feeRows = db.prepare(`
      SELECT id, student_id, fee_head, due_date, amount, paid_amount, status, receipt_no
      FROM fee_items
      WHERE school_id = ? AND academic_year = ?
      ORDER BY rowid ASC
    `).all(schoolId, ay);

    const feesByStu = new Map();
    for (const f of feeRows) {
      if (!feesByStu.has(f.student_id)) feesByStu.set(f.student_id, []);
      feesByStu.get(f.student_id).push(f);
    }

    let totalCollected = 0;
    let totalOutstanding = 0;
    let studentsWithDue = 0;

    const students = studentRows.map((s) => {
      const items = feesByStu.get(s.id) || [];
      let stuTotal = 0;
      let stuPaid = 0;
      let stuDue = 0;
      let pendingCount = 0;
      for (const it of items) {
        const amt = Number(it.amount) || 0;
        const paid = Number(it.paid_amount) || 0;
        const due = Math.max(0, amt - paid);
        stuTotal += amt;
        stuPaid += paid;
        stuDue += due;
        if (it.status !== 'Paid' && due > 0) pendingCount += 1;
      }
      totalCollected += stuPaid;
      totalOutstanding += stuDue;
      if (stuDue > 0) studentsWithDue += 1;
      return {
        ...s,
        feeItems: items,
        totalAmount: stuTotal,
        totalPaid: stuPaid,
        totalDue: stuDue,
        pendingCount
      };
    });

    const receiptStats = db.prepare(`
      SELECT COUNT(*) AS cnt, COALESCE(SUM(total_amount), 0) AS total
      FROM fee_receipts
      WHERE school_id = ? AND academic_year = ?
    `).get(schoolId, ay);

    return sendJson(res, 200, {
      academicYear: ay,
      today: formatTodayDDMMYYYY(tz),
      nextReceiptPreview: nextReceiptNumber(db, schoolId, ay),
      classes,
      students,
      stats: {
        totalCollected,
        totalReceiptsAmount: Number(receiptStats?.total) || 0,
        totalOutstanding,
        totalReceipts: Number(receiptStats?.cnt) || 0,
        studentCount: students.length,
        studentsWithDue
      }
    });
  }

  // GET /api/students/search?q=...
  if (req.method === 'GET' && pathname === '/api/students/search') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'view')) return true;

    const schoolId = session.schoolId;
    const urlObj = new URL(req.url, 'http://localhost');
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 80).toLowerCase();
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);

    const rows = q
      ? db.prepare(`
          SELECT s.id, s.adm_no, s.roll_no, s.name, s.father_name, s.father_phone, c.display_name AS class_name
          FROM students s JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
          WHERE s.school_id = ? AND s.academic_year = ? AND s.status = 'Active'
            AND (LOWER(s.adm_no) LIKE ? OR LOWER(s.name) LIKE ? OR s.father_phone LIKE ?)
          ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC, s.adm_no ASC
          LIMIT 25
        `).all(schoolId, ay, `%${q}%`, `%${q}%`, `%${q}%`)
      : db.prepare(`
          SELECT s.id, s.adm_no, s.roll_no, s.name, s.father_name, s.father_phone, c.display_name AS class_name
          FROM students s JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
          WHERE s.school_id = ? AND s.academic_year = ? AND s.status = 'Active'
          ORDER BY c.sort_order ASC, CAST(s.roll_no AS INTEGER) ASC, s.adm_no ASC
          LIMIT 25
        `).all(schoolId, ay);

    return sendJson(res, 200, { students: rows });
  }

  // GET /api/students/:id/ledger
  const ledgerMatch = pathname.match(/^\/api\/students\/([a-zA-Z0-9_-]+)\/ledger$/);
  if (req.method === 'GET' && ledgerMatch) {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'view')) return true;

    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const data = getStudentWithLedger(db, schoolId, ledgerMatch[1], ay);
    if (!data) return sendJson(res, 404, { error: 'Student not found' });
    return sendJson(res, 200, data);
  }

  // GET /api/fees/receipts
  if (req.method === 'GET' && pathname === '/api/fees/receipts') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'view')) return true;

    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const urlObj = new URL(req.url, 'http://localhost');
    const q = sanitizeText(urlObj.searchParams.get('q') || '', 60).toLowerCase();
    const rawLimit = Number(urlObj.searchParams.get('limit'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50;

    let receipts;
    if (q) {
      const like = `%${q}%`;
      receipts = db.prepare(`
        SELECT r.id, r.receipt_no, r.offline_serial, r.total_amount, r.payment_mode, r.txn_ref,
               r.items_json, r.collected_by_name, r.issued_at,
               s.name AS student_name, s.adm_no, c.display_name AS class_name
        FROM fee_receipts r
        JOIN students s ON s.id = r.student_id AND s.school_id = r.school_id
        JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
        WHERE r.school_id = ? AND r.academic_year = ?
          AND (LOWER(r.receipt_no) LIKE ? OR LOWER(s.name) LIKE ? OR LOWER(s.adm_no) LIKE ? OR LOWER(r.txn_ref) LIKE ?)
        ORDER BY r.rowid DESC
        LIMIT ?
      `).all(schoolId, ay, like, like, like, like, limit);
    } else {
      receipts = db.prepare(`
        SELECT r.id, r.receipt_no, r.offline_serial, r.total_amount, r.payment_mode, r.txn_ref,
               r.items_json, r.collected_by_name, r.issued_at,
               s.name AS student_name, s.adm_no, c.display_name AS class_name
        FROM fee_receipts r
        JOIN students s ON s.id = r.student_id AND s.school_id = r.school_id
        JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
        WHERE r.school_id = ? AND r.academic_year = ?
        ORDER BY r.rowid DESC
        LIMIT ?
      `).all(schoolId, ay, limit);
    }

    return sendJson(res, 200, {
      receipts,
      nextReceiptPreview: nextReceiptNumber(db, schoolId, ay),
      today: formatTodayDDMMYYYY(tz)
    });
  }

  // Explicit immutability guard on fee receipts
  if ((req.method === 'DELETE' || req.method === 'PUT' || req.method === 'PATCH') && pathname.startsWith('/api/fees/receipts')) {
    if (!requireAuth(req, res, ctx)) return true;
    return sendJson(res, 403, { error: 'Issued fee receipts are immutable and cannot be modified or deleted.' });
  }

  // POST /api/fees/collect (Atomic BEGIN IMMEDIATE transaction!)
  if (req.method === 'POST' && pathname === '/api/fees/collect') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'collect')) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const body = await readJsonBody(req);
    const studentId = sanitizeText(body.studentId, 40);
    const itemIds = Array.isArray(body.feeItemIds)
      ? Array.from(new Set(body.feeItemIds.map((x) => sanitizeText(x, 40)).filter(Boolean)))
      : [];
    const paymentMode = sanitizeText(body.paymentMode, 24);
    const txnRef = sanitizeText(body.txnRef || '', 80);
    const offlineSerial = sanitizeText(body.offlineSerial || '', 48);
    const hasPartial = body.partialAmount !== null && body.partialAmount !== undefined && body.partialAmount !== '';
    const partialAmountStrict = hasPartial ? parsePositiveIntStrict(body.partialAmount) : null;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);

    if (!studentId || itemIds.length === 0) {
      return sendJson(res, 400, { error: 'Select a student and at least one pending fee item.' });
    }
    if (!VALID_MODES.includes(paymentMode)) {
      return sendJson(res, 400, { error: 'Invalid payment mode.' });
    }
    if (hasPartial && partialAmountStrict === null) {
      return sendJson(res, 400, { error: 'Partial payment must be a positive whole ₹ amount.' });
    }

    let outcome;
    try {
      outcome = runInTransaction(db, () => {
        if (offlineSerial) {
          const existingOffline = db.prepare('SELECT * FROM fee_receipts WHERE school_id = ? AND offline_serial = ?').get(schoolId, offlineSerial);
          if (existingOffline) {
            // Prevent cross-student receipt leakage on colliding offline serial!
            if (existingOffline.student_id !== studentId) {
              throw Object.assign(new Error('Offline receipt serial already belongs to a different student.'), { statusCode: 409 });
            }
            return { deduplicated: true, receiptId: existingOffline.id };
          }
        }

        const student = db.prepare('SELECT id, name, adm_no FROM students WHERE id = ? AND school_id = ?').get(studentId, schoolId);
        if (!student) throw Object.assign(new Error('Student not found'), { statusCode: 404 });

        const placeholders = itemIds.map(() => '?').join(',');
        const feeRows = db.prepare(`
          SELECT * FROM fee_items
          WHERE school_id = ? AND student_id = ? AND academic_year = ? AND status != 'Paid' AND id IN (${placeholders})
          ORDER BY rowid ASC
        `).all(schoolId, studentId, ay, ...itemIds);

        if (feeRows.length === 0) {
          throw Object.assign(new Error('Selected fee heads are already paid or unavailable.'), { statusCode: 409 });
        }
        if (feeRows.length !== itemIds.length) {
          throw Object.assign(new Error('One or more selected fee heads are invalid or already paid.'), { statusCode: 409 });
        }

        const totalOutstanding = feeRows.reduce((sum, r) => sum + (r.amount - r.paid_amount), 0);
        let amountToCollect = totalOutstanding;
        if (hasPartial) {
          if (partialAmountStrict > totalOutstanding) {
            throw Object.assign(new Error(`Partial amount (₹${partialAmountStrict}) cannot exceed selected dues (₹${totalOutstanding}).`), { statusCode: 400 });
          }
          amountToCollect = partialAmountStrict;
        }

        const receiptNo = nextReceiptNumber(db, schoolId, ay);
        const receiptId = 'rcp_' + generateRandomHex(8);
        const issuedAt = formatNowDisplay(tz);

        let remaining = amountToCollect;
        const appliedItems = [];

        for (const item of feeRows) {
          if (remaining <= 0) break;
          const itemDue = item.amount - item.paid_amount;
          const payNow = Math.min(itemDue, remaining);
          const newPaid = item.paid_amount + payNow;
          const newStatus = newPaid >= item.amount ? 'Paid' : 'Partial';
          db.prepare('UPDATE fee_items SET paid_amount = ?, status = ?, receipt_no = ? WHERE id = ? AND school_id = ?')
            .run(newPaid, newStatus, receiptNo, item.id, schoolId);
          appliedItems.push({ id: item.id, fee_head: item.fee_head, amount: payNow });
          remaining -= payNow;
        }

        db.prepare(`
          INSERT INTO fee_receipts (
            id, school_id, receipt_no, offline_serial, student_id, academic_year, total_amount,
            payment_mode, txn_ref, items_json, collected_by_emp_id, collected_by_name, issued_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          receiptId, schoolId, receiptNo, offlineSerial, studentId, ay, amountToCollect,
          paymentMode, txnRef || `${paymentMode.toUpperCase()}-COUNTER`,
          JSON.stringify(appliedItems), session.user.empId, session.user.name, issuedAt
        );

        recordAuditLog(
          db, req, session.user, 'FEE_RECEIPT_ISSUED', receiptNo,
          `Collected ₹${amountToCollect.toLocaleString('en-IN')} from ${student.name} (${student.adm_no}) via ${paymentMode}`,
          schoolId
        );
        return { deduplicated: false, receiptId };
      }, { immediate: true });
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE constraint failed')) {
        return sendJson(res, 409, { error: 'Duplicate receipt or offline serial detected. Please refresh and retry.' });
      }
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Payment collection failed' });
    }

    const receipt = db.prepare(`
      SELECT r.*, s.name AS student_name, s.adm_no, c.display_name AS class_name
      FROM fee_receipts r
      JOIN students s ON s.id = r.student_id AND s.school_id = r.school_id
      JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE r.id = ? AND r.school_id = ?
    `).get(outcome.receiptId, schoolId);

    if (outcome.deduplicated) {
      return sendJson(res, 200, { receipt, deduplicated: true });
    }

    return sendJson(res, 201, {
      receipt,
      ledger: getStudentWithLedger(db, schoolId, studentId, ay),
      nextReceiptPreview: nextReceiptNumber(db, schoolId, ay)
    });
  }

  // POST /api/fees/discount-request (Validates balance, honors fee_concession_approval module toggle!)
  if (req.method === 'POST' && pathname === '/api/fees/discount-request') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'requestDiscount')) return true;

    const schoolId = session.schoolId;
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);
    const tz = getSchoolTimezone(db, schoolId);
    const body = await readJsonBody(req);
    const studentId = sanitizeText(body.studentId, 40);
    const amount = parsePositiveIntStrict(body.amount);
    const reason = sanitizeText(body.reason, 180);

    if (!studentId || amount === null || !reason) {
      return sendJson(res, 400, { error: 'Student, positive whole ₹ discount amount, and reason are required.' });
    }

    const requireApproval = isModuleEnabled(db, schoolId, 'fee_concession_approval', true);
    let resp;
    try {
      resp = runInTransaction(db, () => {
        const student = db.prepare(`
          SELECT s.id, s.name, s.status, c.display_name AS class_name
          FROM students s JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
          WHERE s.id = ? AND s.school_id = ?
        `).get(studentId, schoolId);
        if (!student) throw Object.assign(new Error('Student not found'), { statusCode: 404 });
        if (student.status !== 'Active') {
          throw Object.assign(new Error('Concessions can only be requested for Active students.'), { statusCode: 400 });
        }

        const pendingItems = db.prepare(`
          SELECT * FROM fee_items
          WHERE school_id = ? AND student_id = ? AND academic_year = ? AND status != 'Paid' AND amount > paid_amount
          ORDER BY CASE WHEN fee_head LIKE '%School Monthly Fee%' THEN 0 ELSE 1 END, rowid ASC
        `).all(schoolId, studentId, ay);

        const totalDue = pendingItems.reduce((sum, f) => sum + (f.amount - f.paid_amount), 0);
        if (totalDue <= 0) {
          throw Object.assign(new Error('Student has no pending fee dues for a concession.'), { statusCode: 400 });
        }
        if (amount > totalDue) {
          throw Object.assign(new Error(`Discount amount (₹${amount.toLocaleString('en-IN')}) cannot exceed pending balance (₹${totalDue.toLocaleString('en-IN')}).`), { statusCode: 400 });
        }

        // If fee_concession_approval module is disabled, apply concession immediately!
        if (!requireApproval) {
          let rem = amount;
          for (const item of pendingItems) {
            if (rem <= 0) break;
            const itemDue = item.amount - item.paid_amount;
            const reduceBy = Math.min(itemDue, rem);
            const newAmount = item.amount - reduceBy;
            const newStatus = item.paid_amount >= newAmount ? 'Paid' : (item.paid_amount > 0 ? 'Partial' : 'Pending');
            db.prepare('UPDATE fee_items SET amount = ?, status = ? WHERE id = ? AND school_id = ?')
              .run(newAmount, newStatus, item.id, schoolId);
            rem -= reduceBy;
          }
          recordAuditLog(db, req, session.user, 'FEE_DISCOUNT_APPLIED', student.name, `Direct concession ₹${amount} (approval gate disabled): ${reason}`, schoolId);
          return {
            statusCode: 200,
            body: { status: 'Approved', appliedAmount: amount, autoApproved: true, ledger: getStudentWithLedger(db, schoolId, studentId, ay) }
          };
        }

        const dupPending = db.prepare(`
          SELECT id FROM approval_queue
          WHERE school_id = ? AND academic_year = ? AND type = 'discount' AND target_ref = ? AND status = 'Pending'
        `).get(schoolId, ay, studentId);
        if (dupPending) {
          throw Object.assign(new Error('A fee concession request is already pending for this student.'), { statusCode: 409 });
        }

        const id = 'apr_' + generateRandomHex(6);
        const todayStr = formatTodayDDMMYYYY(tz);

        db.prepare(`
          INSERT INTO approval_queue (
            id, school_id, academic_year, type, badge_label, title, subtitle, requester_emp_id, requester_name,
            target_ref, amount, status, created_at
          ) VALUES (?, ?, ?, 'discount', 'Fee Concession', ?, ?, ?, ?, ?, ?, 'Pending', ?)
        `).run(
          id, schoolId, ay,
          `₹${amount.toLocaleString('en-IN')}`,
          `${student.name} · ${student.class_name} (${reason})`,
          session.user.empId, session.user.name, student.id, amount, todayStr
        );

        recordAuditLog(db, req, session.user, 'FEE_DISCOUNT_REQUESTED', student.name, `Requested ₹${amount} concession: ${reason}`, schoolId);
        return { statusCode: 201, body: { id, status: 'Pending' } };
      }, { immediate: true });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Discount request failed' });
    }

    return sendJson(res, resp.statusCode, resp.body);
  }

  // POST /api/fees/add-head
  if (req.method === 'POST' && pathname === '/api/fees/add-head') {
    if (!requireAuth(req, res, ctx)) return true;
    if (!requirePermission(res, session.user, 'fees', 'collect')) return true;

    const schoolId = session.schoolId;
    const tz = getSchoolTimezone(db, schoolId);
    const body = await readJsonBody(req);
    const studentId = sanitizeText(body.studentId, 40);
    const feeHead = sanitizeText(body.feeHead, 80);
    const dueDate = sanitizeText(body.dueDate || formatTodayDDMMYYYY(tz), 20);
    const amount = parsePositiveIntStrict(body.amount);
    const ay = session.academicYear || getActiveAcademicYear(db, schoolId);

    if (!studentId || !feeHead || amount === null) {
      return sendJson(res, 400, { error: 'Student, fee head name, and positive whole ₹ amount are required.' });
    }
    if (!parseDDMMYYYY(dueDate)) {
      return sendJson(res, 400, { error: 'Due date must be a valid DD/MM/YYYY calendar date.' });
    }
    if (isTuitionFeeHead(feeHead)) {
      return sendJson(res, 400, { error: 'Tuition fees are not applicable in this school. Only school, admission, exam, lab, or activity fees are allowed.' });
    }

    const student = db.prepare('SELECT id, name, adm_no FROM students WHERE id = ? AND school_id = ?').get(studentId, schoolId);
    if (!student) return sendJson(res, 404, { error: 'Student not found' });

    const id = 'fee_' + generateRandomHex(8);
    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO fee_items (id, school_id, student_id, academic_year, fee_head, due_date, amount, paid_amount, status, receipt_no)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'Pending', '')
      `).run(id, schoolId, studentId, ay, feeHead, dueDate, amount);
      recordAuditLog(db, req, session.user, 'FEE_HEAD_ADDED', student.adm_no, `Added ${feeHead} (₹${amount}) for ${student.name}`, schoolId);
    });

    return sendJson(res, 201, { id, ledger: getStudentWithLedger(db, schoolId, studentId, ay) });
  }

  return false;
}

module.exports = { handleFeesRoutes };
