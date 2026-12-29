'use strict';

const DEFAULT_TIMEZONE = 'Asia/Kolkata';

function getSchoolTimezone(db, schoolId) {
  if (!db || !schoolId) return DEFAULT_TIMEZONE;
  try {
    const row = db.prepare('SELECT timezone FROM schools WHERE id = ?').get(schoolId);
    if (row && row.timezone) return row.timezone;
  } catch {}
  return DEFAULT_TIMEZONE;
}

function getNowParts(timeZone = DEFAULT_TIMEZONE) {
  let tz = timeZone;
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      weekday: 'short'
    });
  } catch {
    tz = DEFAULT_TIMEZONE;
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      weekday: 'short'
    });
  }
  const parts = {};
  for (const p of fmt.formatToParts(new Date())) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hourNum = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
  const minuteNum = Number(parts.minute);
  const day = parts.day;
  const month = parts.month;
  const year = parts.year;
  const ddmmyyyy = `${day}/${month}/${year}`;
  const isoDate = `${year}-${month}-${day}`;
  return {
    day: Number(day),
    month: Number(month),
    year: Number(year),
    hour: hourNum,
    minute: minuteNum,
    ddmmyyyy,
    isoDate,
    weekday: String(parts.weekday || '').toUpperCase().slice(0, 3)
  };
}

function formatTodayDDMMYYYY(timeZone = DEFAULT_TIMEZONE) {
  return getNowParts(timeZone).ddmmyyyy;
}

function formatNowDisplay(timeZone = DEFAULT_TIMEZONE) {
  const parts = getNowParts(timeZone);
  const suffix = parts.hour >= 12 ? 'PM' : 'AM';
  const hr12 = parts.hour % 12 || 12;
  return `${parts.ddmmyyyy} ${String(hr12).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')} ${suffix}`;
}

function formatHour12(hour24) {
  const h = Number(hour24);
  if (!Number.isFinite(h) || h < 0 || h > 23) return '06:00 PM';
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hr12 = h % 12 || 12;
  return `${String(hr12).padStart(2, '0')}:00 ${suffix}`;
}

function parseDDMMYYYY(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  const yyyy = Number(m[3]);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || yyyy < 2000 || yyyy > 2100) return null;
  const dt = new Date(Date.UTC(yyyy, mm - 1, dd));
  // Strict calendar rollover check (rejects 31/02/2026 etc.)
  if (dt.getUTCFullYear() !== yyyy || dt.getUTCMonth() !== mm - 1 || dt.getUTCDate() !== dd) {
    return null;
  }
  return { dd, mm, yyyy, utcDate: dt, iso: `${String(yyyy)}-${m[2]}-${m[1]}`, key: `${String(yyyy)}${m[2]}${m[1]}` };
}

function ddmmyyyyToSortKey(dateStr) {
  const parsed = parseDDMMYYYY(dateStr);
  return parsed ? parsed.iso : '0000-00-00';
}

function dayCodeForDateStr(dateStr) {
  const parsed = parseDDMMYYYY(dateStr);
  if (!parsed) return 'MON';
  const map = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  return map[parsed.utcDate.getUTCDay()];
}

function compareDateWithToday(dateStr, timeZone = DEFAULT_TIMEZONE) {
  const parsed = parseDDMMYYYY(dateStr);
  if (!parsed) return null;
  const todayIso = getNowParts(timeZone).isoDate;
  if (parsed.iso < todayIso) return -1;
  if (parsed.iso > todayIso) return 1;
  return 0;
}

function getActiveAcademicYear(db, schoolId) {
  try {
    const row = db.prepare('SELECT code FROM academic_years WHERE school_id = ? AND is_active = 1 LIMIT 1').get(schoolId);
    if (row?.code) return row.code;
    const any = db.prepare('SELECT code FROM academic_years WHERE school_id = ? ORDER BY code DESC LIMIT 1').get(schoolId);
    if (any?.code) return any.code;
  } catch {}
  return '2026-27';
}

function yearPrefixFromAcademicYear(ayCode) {
  const m = String(ayCode || '').match(/^(\d{4})-/);
  return m ? m[1] : String(getNowParts().year);
}

function isModuleEnabled(db, schoolId, key, defaultValue = true) {
  try {
    const row = db.prepare('SELECT enabled FROM system_modules WHERE school_id = ? AND key = ?').get(schoolId, key);
    if (!row) return defaultValue;
    return Boolean(row.enabled);
  } catch {
    return defaultValue;
  }
}

function parsePositiveIntStrict(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  if (typeof raw === 'string' && !/^\d+$/.test(raw.trim())) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) return null;
  return num;
}

function parseNonNegIntStrict(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  if (typeof raw === 'string' && !/^\d+$/.test(raw.trim())) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) return null;
  return num;
}

function runInTransaction(db, fn, { immediate = false } = {}) {
  db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function slugifySchoolCode(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

module.exports = {
  DEFAULT_TIMEZONE,
  getSchoolTimezone,
  getNowParts,
  formatTodayDDMMYYYY,
  formatNowDisplay,
  formatHour12,
  parseDDMMYYYY,
  ddmmyyyyToSortKey,
  dayCodeForDateStr,
  compareDateWithToday,
  getActiveAcademicYear,
  yearPrefixFromAcademicYear,
  isModuleEnabled,
  parsePositiveIntStrict,
  parseNonNegIntStrict,
  runInTransaction,
  slugifySchoolCode,
  safeJsonParse
};
