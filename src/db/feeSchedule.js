'use strict';

const { generateRandomHex } = require('../security/crypto');
const { safeJsonParse } = require('../utils/schoolTime');

const VALID_FEE_FREQUENCIES = ['Monthly', 'Quarterly', 'Half-Yearly', 'Annual', 'One-Time'];

const DEFAULT_FEE_HEADS = [
  { name: 'School Monthly Fee', code: 'MONTHLY', frequency: 'Monthly', defaultAmount: 500, admissionOnly: 0, dueDay: '10', description: 'Regular monthly school fee' },
  { name: 'Admission Fee', code: 'ADM', frequency: 'One-Time', defaultAmount: 3000, admissionOnly: 1, dueDay: '15/04', description: 'One-time fee for new admissions' },
  { name: 'Exam Fee', code: 'EXM', frequency: 'Half-Yearly', defaultAmount: 700, admissionOnly: 0, dueDay: '10/12', description: 'Term and annual assessment fee' },
  { name: 'Computer & Smart Class Fee', code: 'CMP', frequency: 'Monthly', defaultAmount: 200, admissionOnly: 0, dueDay: '10', description: 'Smart board and computer classes' },
  { name: 'Activity & Craft Fee', code: 'ACT', frequency: 'Annual', defaultAmount: 800, admissionOnly: 0, dueDay: '10/08', description: 'Co-curricular activities and art material' },
  { name: 'Library & Sports Fee', code: 'LIB', frequency: 'Annual', defaultAmount: 600, admissionOnly: 0, dueDay: '10/09', description: 'Library books and sports equipment' },
  { name: 'Science & Computer Lab Fee', code: 'LAB', frequency: 'Annual', defaultAmount: 1200, admissionOnly: 0, dueDay: '10/08', description: 'Lab consumables and practical fee' },
  { name: 'Transport / Bus Fee', code: 'TRN', frequency: 'Monthly', defaultAmount: 600, admissionOnly: 0, dueDay: '10', description: 'Optional monthly school bus/van fee' },
  { name: 'ID Card & Diary Fee', code: 'IDD', frequency: 'One-Time', defaultAmount: 250, admissionOnly: 0, dueDay: '20/04', description: 'Student ID card and school almanac' },
  { name: 'Uniform & Books Fee', code: 'UNF', frequency: 'One-Time', defaultAmount: 1500, admissionOnly: 0, dueDay: '25/04', description: 'School uniform set and textbook bundle' },
  { name: 'Board & Registration Fee', code: 'BRD', frequency: 'One-Time', defaultAmount: 1200, admissionOnly: 0, dueDay: '15/10', description: 'Board exam registration fee' }
];

function computeDueDateForFee(dueDayOrDate, academicYear = '2026-27') {
  const m = String(academicYear || '').match(/^(\d{4})-/);
  const startYear = m ? m[1] : String(new Date().getFullYear());
  const raw = String(dueDayOrDate || '10').trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) return raw;
  if (/^\d{2}\/\d{2}$/.test(raw)) return `${raw}/${startYear}`;
  const dayNum = Math.max(1, Math.min(28, Number(raw) || 10));
  return `${String(dayNum).padStart(2, '0')}/05/${startYear}`;
}

function ensureFeeTables(db, schoolId) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fee_heads (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      frequency TEXT NOT NULL DEFAULT 'Monthly',
      default_amount INTEGER NOT NULL DEFAULT 0,
      admission_only INTEGER NOT NULL DEFAULT 0,
      due_day TEXT DEFAULT '10',
      description TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS class_fees (
      school_id TEXT NOT NULL,
      class_id TEXT NOT NULL,
      fee_head_id TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      frequency TEXT NOT NULL DEFAULT 'Monthly',
      admission_only INTEGER NOT NULL DEFAULT 0,
      due_date TEXT DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (school_id, class_id, fee_head_id)
    );

    CREATE TABLE IF NOT EXISTS fee_templates (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      items_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_fee_heads_school ON fee_heads(school_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_class_fees_school_class ON class_fees(school_id, class_id);
  `);

  if (!schoolId) return;

  // Replace legacy "Annual School Fee" with "School Monthly Fee" cleanly
  db.prepare(`
    UPDATE fee_items
    SET fee_head = 'School Monthly Fee'
    WHERE school_id = ? AND fee_head = 'Annual School Fee'
  `).run(schoolId);

  const nowIso = new Date().toISOString();
  const existingHeadCnt = db.prepare('SELECT COUNT(*) AS cnt FROM fee_heads WHERE school_id = ?').get(schoolId).cnt;

  if (existingHeadCnt === 0) {
    const insHead = db.prepare(`
      INSERT INTO fee_heads (id, school_id, name, code, frequency, default_amount, admission_only, due_day, description, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    DEFAULT_FEE_HEADS.forEach((h, idx) => {
      insHead.run(
        'fhd_' + generateRandomHex(6),
        schoolId,
        h.name,
        h.code,
        h.frequency,
        h.defaultAmount,
        h.admissionOnly,
        h.dueDay,
        h.description,
        idx + 1,
        nowIso,
        nowIso
      );
    });
  }

  const headRows = db.prepare('SELECT * FROM fee_heads WHERE school_id = ?').all(schoolId);
  const byCode = new Map(headRows.map((h) => [h.code, h]));

  const existingTplCnt = db.prepare('SELECT COUNT(*) AS cnt FROM fee_templates WHERE school_id = ?').get(schoolId).cnt;
  if (existingTplCnt === 0 && byCode.size > 0) {
    const mkItem = (code, amount, freq, admOnly, due) => {
      const h = byCode.get(code);
      if (!h) return null;
      return {
        feeHeadId: h.id,
        amount: amount !== undefined ? amount : h.default_amount,
        frequency: freq || h.frequency,
        admissionOnly: admOnly !== undefined ? Boolean(admOnly) : Boolean(h.admission_only),
        dueDate: due || h.due_day || '10'
      };
    };

    const starterTemplates = [
      {
        name: 'Pre-Primary (Nursery–UKG)',
        description: 'Monthly school fee + basic activity & exam fees',
        items: [
          mkItem('MONTHLY', 400, 'Monthly', false, '10'),
          mkItem('ADM', 2500, 'One-Time', true, '15/04'),
          mkItem('ACT', 800, 'Annual', false, '10/08'),
          mkItem('EXM', 500, 'Half-Yearly', false, '10/12')
        ].filter(Boolean)
      },
      {
        name: 'Primary (Class 1–5)',
        description: 'Class 1 to 5 standard monthly + smart class + exam plan',
        items: [
          mkItem('MONTHLY', 500, 'Monthly', false, '10'),
          mkItem('ADM', 3000, 'One-Time', true, '15/04'),
          mkItem('CMP', 200, 'Monthly', false, '10'),
          mkItem('LIB', 600, 'Annual', false, '10/09'),
          mkItem('EXM', 700, 'Half-Yearly', false, '10/12')
        ].filter(Boolean)
      },
      {
        name: 'Middle & High (Class 6–10)',
        description: 'Class 6 to 10 fee structure with lab & exam charges',
        items: [
          mkItem('MONTHLY', 700, 'Monthly', false, '10'),
          mkItem('ADM', 3500, 'One-Time', true, '15/04'),
          mkItem('LAB', 1400, 'Annual', false, '10/08'),
          mkItem('LIB', 800, 'Annual', false, '10/09'),
          mkItem('EXM', 900, 'Half-Yearly', false, '10/12')
        ].filter(Boolean)
      }
    ];

    const insTpl = db.prepare(`
      INSERT INTO fee_templates (id, school_id, name, description, items_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    starterTemplates.forEach((tpl) => {
      if (tpl.items.length > 0) {
        insTpl.run('ftpl_' + generateRandomHex(6), schoolId, tpl.name, tpl.description, JSON.stringify(tpl.items), nowIso, nowIso);
      }
    });
  }

  // Seed class_fees for existing classes once if empty
  const existingClassFeesCnt = db.prepare('SELECT COUNT(*) AS cnt FROM class_fees WHERE school_id = ?').get(schoolId).cnt;
  if (existingClassFeesCnt === 0 && byCode.size > 0) {
    const classes = db.prepare('SELECT id, name, sort_order FROM classes WHERE school_id = ?').all(schoolId);
    const insCf = db.prepare(`
      INSERT OR IGNORE INTO class_fees (school_id, class_id, fee_head_id, amount, frequency, admission_only, due_date, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const c of classes) {
      const nm = String(c.name || '').toLowerCase();
      let planCodes;
      if (/nursery|lkg|ukg|play|prep/i.test(nm)) {
        planCodes = [
          ['MONTHLY', 400], ['ADM', 2500], ['ACT', 800], ['EXM', 500]
        ];
      } else if (/class\s*(6|7|8|9|10|11|12)/i.test(nm)) {
        planCodes = [
          ['MONTHLY', 700], ['ADM', 3500], ['LAB', 1400], ['LIB', 800], ['EXM', 900]
        ];
      } else {
        planCodes = [
          ['MONTHLY', 500], ['ADM', 3000], ['CMP', 200], ['LIB', 600], ['EXM', 700]
        ];
      }
      for (const [code, amt] of planCodes) {
        const h = byCode.get(code);
        if (!h) continue;
        insCf.run(schoolId, c.id, h.id, amt, h.frequency, h.admission_only, h.due_day || '10', nowIso);
      }
    }
  }
}

function getStageFeeSchedule(sortOrder, admissionType, academicYear = '2026-27') {
  const isNew = admissionType === 'New Admission';
  const m = String(academicYear || '').match(/^(\d{4})-/);
  const startYear = m ? m[1] : String(new Date().getFullYear());
  const items = [];

  if (sortOrder <= 3) {
    // Nursery, LKG, UKG
    if (isNew) items.push({ key: 'adm', head: 'Admission Fee', amount: 2500, dueDate: `15/04/${startYear}` });
    items.push({ key: 'sch', head: 'School Monthly Fee', amount: 400, dueDate: `10/05/${startYear}` });
    items.push({ key: 'act', head: 'Activity & Craft Fee', amount: 800, dueDate: `10/08/${startYear}` });
    items.push({ key: 'exm', head: 'Exam & Assessment Fee', amount: 500, dueDate: `10/12/${startYear}` });
  } else if (sortOrder <= 13) {
    // Class 1-A .. Class 5-B
    if (isNew) items.push({ key: 'adm', head: 'Admission Fee', amount: 3000, dueDate: `15/04/${startYear}` });
    items.push({ key: 'sch', head: 'School Monthly Fee', amount: 500, dueDate: `10/05/${startYear}` });
    items.push({ key: 'cmp', head: 'Computer & Smart Class Fee', amount: 200, dueDate: `10/08/${startYear}` });
    items.push({ key: 'lib', head: 'Library & Sports Fee', amount: 600, dueDate: `10/09/${startYear}` });
    items.push({ key: 'exm', head: 'Exam Fee', amount: 700, dueDate: `10/12/${startYear}` });
  } else if (sortOrder <= 16) {
    // Class 6 .. Class 8
    if (isNew) items.push({ key: 'adm', head: 'Admission Fee', amount: 3500, dueDate: `15/04/${startYear}` });
    items.push({ key: 'sch', head: 'School Monthly Fee', amount: 700, dueDate: `10/05/${startYear}` });
    items.push({ key: 'lab', head: 'Science & Computer Lab Fee', amount: 1400, dueDate: `10/08/${startYear}` });
    items.push({ key: 'lib', head: 'Library & Sports Fee', amount: 800, dueDate: `10/09/${startYear}` });
    items.push({ key: 'exm', head: 'Exam Fee', amount: 900, dueDate: `10/12/${startYear}` });
  } else {
    // Class 9 .. Class 12
    if (isNew) items.push({ key: 'adm', head: 'Admission Fee', amount: 4500, dueDate: `15/04/${startYear}` });
    items.push({ key: 'sch', head: 'School Monthly Fee', amount: 900, dueDate: `10/05/${startYear}` });
    items.push({ key: 'lab', head: 'Science & Computer Lab Fee', amount: 1800, dueDate: `10/08/${startYear}` });
    items.push({ key: 'lib', head: 'Library & Sports Fee', amount: 1000, dueDate: `10/09/${startYear}` });
    items.push({ key: 'exm', head: 'Board & Exam Fee', amount: 1200, dueDate: `10/12/${startYear}` });
  }

  return items;
}

function getClassFeeScheduleForStudent(db, schoolId, classId, sortOrder, admissionType, academicYear = '2026-27') {
  ensureFeeTables(db, schoolId);
  const rows = db.prepare(`
    SELECT cf.fee_head_id, cf.amount, cf.frequency, cf.admission_only, cf.due_date,
           fh.name AS fee_name, fh.code AS fee_code, fh.due_day AS default_due_day
    FROM class_fees cf
    JOIN fee_heads fh ON fh.id = cf.fee_head_id AND fh.school_id = cf.school_id
    WHERE cf.school_id = ? AND cf.class_id = ?
    ORDER BY fh.sort_order ASC, fh.name ASC
  `).all(schoolId, classId);

  if (rows.length === 0) {
    return getStageFeeSchedule(sortOrder, admissionType, academicYear);
  }

  const isNew = admissionType === 'New Admission';
  return rows
    .filter((r) => !(r.admission_only && !isNew))
    .map((r) => ({
      key: r.fee_code.toLowerCase(),
      head: r.fee_name,
      amount: Math.max(0, Math.round(Number(r.amount) || 0)),
      dueDate: computeDueDateForFee(r.due_date || r.default_due_day || '10', academicYear)
    }));
}

function isTuitionFeeHead(feeHead) {
  const collapsed = String(feeHead || '').toLowerCase().replace(/[^a-z]/g, '');
  return /tuit?ion/.test(collapsed) || /tuition/.test(collapsed);
}

module.exports = {
  VALID_FEE_FREQUENCIES,
  DEFAULT_FEE_HEADS,
  computeDueDateForFee,
  ensureFeeTables,
  getStageFeeSchedule,
  getClassFeeScheduleForStudent,
  isTuitionFeeHead
};
