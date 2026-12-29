'use strict';

function getStageFeeSchedule(sortOrder, admissionType, academicYear = '2026-27') {
  const isNew = admissionType === 'New Admission';
  const m = String(academicYear || '').match(/^(\d{4})-/);
  const startYear = m ? m[1] : String(new Date().getFullYear());
  const items = [];

  if (sortOrder <= 3) {
    // Nursery, LKG, UKG
    if (isNew) items.push({ key: 'adm', head: 'Admission Fee', amount: 2500, dueDate: `15/04/${startYear}` });
    items.push({ key: 'sch', head: 'Annual School Fee', amount: 4500, dueDate: `10/05/${startYear}` });
    items.push({ key: 'act', head: 'Activity & Craft Fee', amount: 800, dueDate: `10/08/${startYear}` });
    items.push({ key: 'exm', head: 'Exam & Assessment Fee', amount: 500, dueDate: `10/12/${startYear}` });
  } else if (sortOrder <= 13) {
    // Class 1-A .. Class 5-B
    if (isNew) items.push({ key: 'adm', head: 'Admission Fee', amount: 3000, dueDate: `15/04/${startYear}` });
    items.push({ key: 'sch', head: 'Annual School Fee', amount: 6000, dueDate: `10/05/${startYear}` });
    items.push({ key: 'cmp', head: 'Computer & Smart Class Fee', amount: 1000, dueDate: `10/08/${startYear}` });
    items.push({ key: 'lib', head: 'Library & Sports Fee', amount: 600, dueDate: `10/09/${startYear}` });
    items.push({ key: 'exm', head: 'Exam Fee', amount: 700, dueDate: `10/12/${startYear}` });
  } else if (sortOrder <= 16) {
    // Class 6 .. Class 8
    if (isNew) items.push({ key: 'adm', head: 'Admission Fee', amount: 3500, dueDate: `15/04/${startYear}` });
    items.push({ key: 'sch', head: 'Annual School Fee', amount: 7500, dueDate: `10/05/${startYear}` });
    items.push({ key: 'lab', head: 'Science & Computer Lab Fee', amount: 1400, dueDate: `10/08/${startYear}` });
    items.push({ key: 'lib', head: 'Library & Sports Fee', amount: 800, dueDate: `10/09/${startYear}` });
    items.push({ key: 'exm', head: 'Exam Fee', amount: 900, dueDate: `10/12/${startYear}` });
  } else {
    // Class 9 .. Class 12
    if (isNew) items.push({ key: 'adm', head: 'Admission Fee', amount: 4500, dueDate: `15/04/${startYear}` });
    items.push({ key: 'sch', head: 'Annual School Fee', amount: 9000, dueDate: `10/05/${startYear}` });
    items.push({ key: 'lab', head: 'Science & Computer Lab Fee', amount: 1800, dueDate: `10/08/${startYear}` });
    items.push({ key: 'lib', head: 'Library & Sports Fee', amount: 1000, dueDate: `10/09/${startYear}` });
    items.push({ key: 'exm', head: 'Board & Exam Fee', amount: 1200, dueDate: `10/12/${startYear}` });
  }

  return items;
}

function isTuitionFeeHead(feeHead) {
  const collapsed = String(feeHead || '').toLowerCase().replace(/[^a-z]/g, '');
  return /tuit?ion/.test(collapsed) || /tuition/.test(collapsed);
}

module.exports = {
  getStageFeeSchedule,
  isTuitionFeeHead
};
