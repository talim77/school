'use strict';

const path = require('node:path');
const { openDatabase } = require('../src/db/schema');
const { resetDemoData } = require('../src/db/seed');

const dbPath = path.join(__dirname, '..', 'data', 'vidyaos.db');
const db = openDatabase(dbPath);

try {
  resetDemoData(db, { preserveAdmins: true });
  const classesCount = db.prepare('SELECT COUNT(*) AS c FROM classes').get().c;
  const teachersCount = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'teacher'").get().c;
  const studentsCount = db.prepare('SELECT COUNT(*) AS c FROM students').get().c;
  const feesCount = db.prepare('SELECT COUNT(*) AS c FROM fee_items').get().c;
  const tuitionCount = db.prepare("SELECT COUNT(*) AS c FROM fee_items WHERE LOWER(fee_head) LIKE '%tuition%' OR LOWER(fee_head) LIKE '%tution%'").get().c;
  const receiptsCount = db.prepare('SELECT COUNT(*) AS c FROM fee_receipts').get().c;
  const admins = db.prepare("SELECT emp_id, name FROM users WHERE role = 'admin'").all();

  console.log('Demo data refreshed successfully:');
  console.log(`- Classes: ${classesCount}`);
  console.log(`- Teachers: ${teachersCount}`);
  console.log(`- Students (with admission records): ${studentsCount}`);
  console.log(`- School fee items (Admission/Annual/Lab/Exam/Library): ${feesCount} (Tuition fee items: ${tuitionCount})`);
  console.log(`- Fee receipts: ${receiptsCount}`);
  console.log(`- Preserved Admin(s): ${admins.map((a) => `${a.name} (${a.emp_id})`).join(', ') || 'None'}`);
} finally {
  db.close();
}
