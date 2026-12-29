'use strict';

const { hasPermission } = require('../middleware/auth');

function canStaffViewDirectory(user) {
  return (
    hasPermission(user, 'students', 'view') ||
    hasPermission(user, 'academic', 'view') ||
    hasPermission(user, 'timetable', 'view') ||
    hasPermission(user, 'notices', 'view')
  );
}

/**
 * Single source of truth for page-level RBAC across both
 * server-side HTML route protection (server.js) and the
 * client sidebar / navigation payload (/api/auth/status).
 */
const PAGE_ACCESS_POLICY = {
  dashboard: (user) => Boolean(user && user.role === 'admin'),
  roles: (user) => Boolean(user && user.role === 'admin'),
  approvals: (user) => Boolean(user && user.role === 'admin'),
  settings: (user) => Boolean(user && user.role === 'admin'),

  'staff-dashboard': (user) => Boolean(user && (user.role === 'admin' || user.role === 'staff')),

  'teacher-dashboard': (user) => Boolean(user && (user.role === 'admin' || user.role === 'teacher')),
  'teacher-timetable': (user) => Boolean(user && (user.role === 'admin' || user.role === 'teacher')),
  attendance: (user) => Boolean(user && (user.role === 'admin' || user.role === 'teacher')),
  marks: (user) => Boolean(user && (user.role === 'admin' || user.role === 'teacher')),
  homework: (user) => Boolean(user && (user.role === 'admin' || user.role === 'teacher')),

  students: (user) => Boolean(user && (user.role === 'admin' || hasPermission(user, 'students', 'view'))),
  directory: (user) => Boolean(user && (user.role === 'admin' || (user.role === 'staff' && canStaffViewDirectory(user)))),
  fees: (user) => Boolean(user && (user.role === 'admin' || hasPermission(user, 'fees', 'view'))),
  academic: (user) => Boolean(user && (user.role === 'admin' || hasPermission(user, 'academic', 'view'))),
  'academics-setup': (user) => Boolean(user && (user.role === 'admin' || hasPermission(user, 'academic', 'view'))),
  timetable: (user) => Boolean(user && (user.role === 'admin' || hasPermission(user, 'timetable', 'view'))),

  notices: (user) => Boolean(
    user && (user.role === 'admin' || user.role === 'teacher' || hasPermission(user, 'notices', 'view'))
  ),
  notifications: (user) => Boolean(user && ['admin', 'staff', 'teacher'].includes(user.role)),
  profile: (user) => Boolean(user && ['admin', 'staff', 'teacher'].includes(user.role))
};

const ALL_PAGE_IDS = Object.keys(PAGE_ACCESS_POLICY);

function resolvePageIdFromPath(pathname) {
  if (!pathname) return null;
  const clean = String(pathname).replace(/^\/+/, '').replace(/\.html$/i, '').toLowerCase();
  if (!clean || clean === 'index' || clean === 'login') return null;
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
  resolvePageIdFromPath,
  canAccessPage,
  getAllowedPageIds
};
