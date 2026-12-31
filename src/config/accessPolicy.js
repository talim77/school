'use strict';

const { hasPermission } = require('../middleware/auth');

function canStaffViewDirectory(user) {
  return (
    hasPermission(user, 'students', 'view') ||
    hasPermission(user, 'academic', 'view')
  );
}

function canTeacherAccessStudents(user) {
  if (!user || user.role !== 'teacher') return false;
  const tp = user.permissions && user.permissions.teacher;
  return Boolean(tp && (tp.viewClassFees || tp.promoteStudents));
}

function canTeacherManageAttendance(user) {
  if (!user || user.role !== 'teacher') return false;
  const tp = user.permissions && user.permissions.teacher;
  return Boolean(tp && tp.manageAttendance);
}

/**
 * Access policy for VidyaOS sandbox:
 * - Admin: full access
 * - Staff: module permission-based
 * - Teacher: Marks + Result Portal + optional Attendance, Class-locked Fee Status (Paid/Due only), Student Promotion
 */
const PAGE_ACCESS_POLICY = {
  dashboard: (user) => Boolean(user && user.role === 'admin'),
  roles: (user) => Boolean(user && user.role === 'admin'),

  students: (user) => Boolean(user && (user.role === 'admin' || hasPermission(user, 'students', 'view') || canTeacherAccessStudents(user))),
  directory: (user) => Boolean(user && (user.role === 'admin' || (user.role === 'staff' && canStaffViewDirectory(user)))),
  fees: (user) => Boolean(user && (user.role === 'admin' || (user.role === 'staff' && hasPermission(user, 'fees', 'view')))),
  academic: (user) => Boolean(user && (user.role === 'admin' || user.role === 'teacher' || hasPermission(user, 'academic', 'view'))),
  'academics-setup': (user) => Boolean(user && (user.role === 'admin' || hasPermission(user, 'academic', 'view'))),
  attendance: (user) => Boolean(user && (user.role === 'admin' || canTeacherManageAttendance(user))),
  marks: (user) => Boolean(user && (user.role === 'admin' || user.role === 'teacher'))
};

const ALL_PAGE_IDS = Object.keys(PAGE_ACCESS_POLICY);

function resolvePageIdFromPath(pathname) {
  if (!pathname) return null;
  const clean = String(pathname).replace(/^\/+/, '').replace(/\.html$/i, '').toLowerCase();
  if (!clean || clean === 'index' || clean === 'login' || clean === 'result') return null;
  return Object.prototype.hasOwnProperty.call(PAGE_ACCESS_POLICY, clean) ? clean : null;
}

function canAccessPage(user, pageId) {
  if (!user || !pageId) return false;
  const check = PAGE_ACCESS_POLICY[pageId];
  return typeof check === 'function' ? Boolean(check(user)) : false;
}

function getAllowedPageIds(user) {
  if (!user) return [];
  return ALL_PAGE_IDS.filter((id) => canAccessPage(user, id));
}

module.exports = {
  PAGE_ACCESS_POLICY,
  ALL_PAGE_IDS,
  canTeacherAccessStudents,
  canTeacherManageAttendance,
  resolvePageIdFromPath,
  canAccessPage,
  getAllowedPageIds
};
