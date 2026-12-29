'use strict';

const { generateRandomHex } = require('../security/crypto');

const MAX_TEACHING_SESSIONS = 8;

const DEFAULT_SESSION_BLUEPRINT = [
  { slotType: 'teaching', label: 'Session 1', startTime: '09:00', endTime: '09:45', durationMinutes: 45 },
  { slotType: 'teaching', label: 'Session 2', startTime: '09:45', endTime: '10:30', durationMinutes: 45 },
  { slotType: 'teaching', label: 'Session 3', startTime: '10:30', endTime: '11:15', durationMinutes: 45 },
  { slotType: 'break', label: 'Short Break', startTime: '11:15', endTime: '11:30', durationMinutes: 15 },
  { slotType: 'teaching', label: 'Session 4', startTime: '11:30', endTime: '12:15', durationMinutes: 45 },
  { slotType: 'teaching', label: 'Session 5', startTime: '12:15', endTime: '13:00', durationMinutes: 45 },
  { slotType: 'break', label: 'Lunch Break', startTime: '13:00', endTime: '13:45', durationMinutes: 45 },
  { slotType: 'teaching', label: 'Session 6', startTime: '13:45', endTime: '14:30', durationMinutes: 45 },
  { slotType: 'teaching', label: 'Session 7', startTime: '14:30', endTime: '15:15', durationMinutes: 45 }
];

function parseHHMM(raw) {
  const m = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function minutesToHHMM(totalMin) {
  const clamped = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatHHMM12Short(hhmm) {
  const mins = parseHHMM(hhmm);
  if (mins === null) return String(hhmm || '');
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const h12 = h24 % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatHHMM12(hhmm) {
  const mins = parseHHMM(hhmm);
  if (mins === null) return String(hhmm || '');
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${suffix}`;
}

function formatSlotRange(startHHMM, endHHMM) {
  return `${formatHHMM12Short(startHHMM)} – ${formatHHMM12Short(endHHMM)}`;
}

function formatRoomLabel(room) {
  if (!room) return '';
  const num = String(room.room_number || room.roomNumber || '').trim();
  const building = String(room.building || '').trim();
  const name = String(room.name || '').trim();
  const base = num
    ? (/^room\b/i.test(num) ? num : `Room ${num}`)
    : (name || '');
  if (!base) return '';
  if (building) return `${base} · ${building}`;
  if (name && name.toLowerCase() !== base.toLowerCase()) return `${base} · ${name}`;
  return base;
}

function parseLegacyRoomString(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const parts = text.split('·').map((s) => s.trim()).filter(Boolean);
  const first = parts[0] || text;
  const rest = parts.slice(1).join(' · ');
  const numMatch = first.match(/^room\s*(?:no\.?\s*)?([a-z0-9-]+)$/i);
  const roomNumber = numMatch ? numMatch[1].toUpperCase() : first.slice(0, 24);
  return {
    roomNumber,
    building: rest.slice(0, 60),
    name: numMatch ? '' : first.slice(0, 60)
  };
}

function ensureDefaultSessions(db, schoolId) {
  const existing = db.prepare('SELECT COUNT(*) AS cnt FROM school_sessions WHERE school_id = ?').get(schoolId).cnt;
  if (existing > 0) return;

  const insert = db.prepare(`
    INSERT INTO school_sessions (
      id, school_id, slot_order, slot_type, session_number, label, start_time, end_time, duration_minutes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const nowIso = new Date().toISOString();
  let sessionNum = 0;
  DEFAULT_SESSION_BLUEPRINT.forEach((slot, idx) => {
    const isTeaching = slot.slotType === 'teaching';
    if (isTeaching) sessionNum += 1;
    insert.run(
      'ses_' + generateRandomHex(8),
      schoolId,
      idx + 1,
      slot.slotType,
      isTeaching ? sessionNum : null,
      slot.label,
      slot.startTime,
      slot.endTime,
      slot.durationMinutes,
      nowIso
    );
  });
}

function ensureRoomsFromClasses(db, schoolId) {
  const classes = db.prepare('SELECT id, display_name, room, room_id, sort_order FROM classes WHERE school_id = ? ORDER BY sort_order ASC').all(schoolId);
  const nowIso = new Date().toISOString();
  const findRoomByNum = db.prepare('SELECT id, room_number, name, building FROM rooms WHERE school_id = ? AND LOWER(room_number) = LOWER(?)');
  const findRoomById = db.prepare('SELECT id, room_number, name, building FROM rooms WHERE school_id = ? AND id = ?');
  const insertRoom = db.prepare(`
    INSERT OR IGNORE INTO rooms (
      id, school_id, room_number, name, building, floor, capacity, room_type, status, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Classroom', 'Active', '', ?, ?)
  `);
  const updateClassRoomId = db.prepare('UPDATE classes SET room_id = ? WHERE id = ? AND school_id = ?');

  for (const cls of classes) {
    if (cls.room_id) {
      const linked = findRoomById.get(schoolId, cls.room_id);
      if (linked) continue;
    }
    if (!cls.room || !cls.room.trim()) continue;
    const parsed = parseLegacyRoomString(cls.room);
    if (!parsed || !parsed.roomNumber) continue;

    let room = findRoomByNum.get(schoolId, parsed.roomNumber);
    if (!room) {
      const floor = /30\d/.test(parsed.roomNumber) ? '2nd Floor'
        : (/20\d/.test(parsed.roomNumber) ? '1st Floor' : 'Ground Floor');
      const roomId = 'rm_' + generateRandomHex(8);
      insertRoom.run(roomId, schoolId, parsed.roomNumber, parsed.name, parsed.building, floor, 40, nowIso, nowIso);
      room = findRoomByNum.get(schoolId, parsed.roomNumber);
    }
    if (room) {
      updateClassRoomId.run(room.id, cls.id, schoolId);
    }
  }
}

function pickDefaultSubjectCodesForClass(cls) {
  const sortOrder = Number(cls.sort_order) || 0;
  const label = String(cls.name || cls.display_name || '').toLowerCase();
  if (/nursery|lkg|ukg/.test(label) || (sortOrder >= 1 && sortOrder <= 3)) {
    return ['ENG', 'HIN', 'MATH', 'ART', 'PE'];
  }
  if (/class\s*[1-5]\b/.test(label) || (sortOrder >= 4 && sortOrder <= 13)) {
    return ['ENG', 'HIN', 'MATH', 'EVS', 'CS', 'ART', 'PE'];
  }
  if (/class\s*[6-8]\b/.test(label) || (sortOrder >= 14 && sortOrder <= 16)) {
    return ['ENG', 'HIN', 'MATH', 'SCI', 'SST', 'CS', 'PE'];
  }
  if (/class\s*(9|10)\b/.test(label) || (sortOrder >= 17 && sortOrder <= 18)) {
    return ['ENG', 'HIN', 'MATH', 'SCI', 'SST', 'CS', 'PE'];
  }
  return ['ENG', 'MATH', 'PHY', 'CHEM', 'BIO', 'CS', 'COM', 'ECO', 'PE'];
}

function ensureDefaultClassSubjects(db, schoolId) {
  const count = db.prepare('SELECT COUNT(*) AS cnt FROM class_subjects WHERE school_id = ?').get(schoolId).cnt;
  if (count > 0) return;

  const classes = db.prepare('SELECT id, name, display_name, sort_order FROM classes WHERE school_id = ? ORDER BY sort_order ASC').all(schoolId);
  const subjects = db.prepare('SELECT id, code FROM subjects WHERE school_id = ?').all(schoolId);
  if (classes.length === 0 || subjects.length === 0) return;

  const subjectByCode = new Map(subjects.map((s) => [String(s.code || '').toUpperCase(), s.id]));
  const allocRows = db.prepare('SELECT DISTINCT class_id, subject_id, teacher_emp_id FROM session_allocations WHERE school_id = ?').all(schoolId);
  const nowIso = new Date().toISOString();

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO class_subjects (
      school_id, class_id, subject_id, periods_per_week, is_mandatory, default_teacher_emp_id, updated_at
    ) VALUES (?, ?, ?, ?, 1, ?, ?)
  `);

  for (const cls of classes) {
    const codes = pickDefaultSubjectCodesForClass(cls);
    const added = new Set();
    for (const code of codes) {
      const subId = subjectByCode.get(code);
      if (subId && !added.has(subId)) {
        const alloc = allocRows.find((a) => a.class_id === cls.id && a.subject_id === subId);
        const periods = ['ART', 'PE', 'CS'].includes(code) ? 3 : 6;
        insertStmt.run(schoolId, cls.id, subId, periods, alloc?.teacher_emp_id || '', nowIso);
        added.add(subId);
      }
    }
    // Also ensure any already-allocated timetable subject for this class is mapped
    for (const alloc of allocRows) {
      if (alloc.class_id === cls.id && !added.has(alloc.subject_id)) {
        insertStmt.run(schoolId, cls.id, alloc.subject_id, 5, alloc.teacher_emp_id || '', nowIso);
        added.add(alloc.subject_id);
      }
    }
  }
}

function getSessionConfig(db, schoolId) {
  ensureDefaultSessions(db, schoolId);
  const rows = db.prepare(`
    SELECT id, slot_order, slot_type, session_number, label, start_time, end_time, duration_minutes, updated_at
    FROM school_sessions
    WHERE school_id = ?
    ORDER BY slot_order ASC
  `).all(schoolId);

  const teachingSessions = [];
  const sessionTimes = {};
  const sessionDetails = {};
  let totalTeachingMinutes = 0;
  let totalBreakMinutes = 0;

  for (const r of rows) {
    const rangeShort = formatSlotRange(r.start_time, r.end_time);
    const range12 = `${formatHHMM12(r.start_time)} – ${formatHHMM12(r.end_time)}`;
    const enriched = {
      ...r,
      rangeShort,
      range12
    };
    if (r.slot_type === 'teaching' && r.session_number) {
      teachingSessions.push(enriched);
      sessionTimes[r.session_number] = rangeShort;
      sessionDetails[r.session_number] = enriched;
      totalTeachingMinutes += r.duration_minutes;
    } else {
      totalBreakMinutes += r.duration_minutes;
    }
  }

  return {
    slots: rows.map((r) => ({
      ...r,
      rangeShort: formatSlotRange(r.start_time, r.end_time),
      range12: `${formatHHMM12(r.start_time)} – ${formatHHMM12(r.end_time)}`
    })),
    teachingSessions,
    sessionCount: teachingSessions.length,
    sessionTimes,
    sessionDetails,
    summary: {
      teachingCount: teachingSessions.length,
      breakCount: rows.length - teachingSessions.length,
      totalTeachingMinutes,
      totalBreakMinutes,
      totalDayMinutes: totalTeachingMinutes + totalBreakMinutes,
      dayStart: rows[0]?.start_time || '09:00',
      dayEnd: rows[rows.length - 1]?.end_time || '15:15',
      dayStart12: formatHHMM12(rows[0]?.start_time || '09:00'),
      dayEnd12: formatHHMM12(rows[rows.length - 1]?.end_time || '15:15')
    }
  };
}

function generateAutoSchedule({ startTime = '08:30', periodMinutes = 40, periodCount = 7, breaks = [] } = {}) {
  const startMin = parseHHMM(startTime);
  if (startMin === null) {
    throw Object.assign(new Error('School start time must be in HH:MM format (e.g. 08:30).'), { statusCode: 400 });
  }
  const pMin = Number(periodMinutes);
  if (!Number.isInteger(pMin) || pMin < 15 || pMin > 120) {
    throw Object.assign(new Error('Each session duration must be between 15 and 120 minutes.'), { statusCode: 400 });
  }
  const pCount = Number(periodCount);
  if (!Number.isInteger(pCount) || pCount < 1 || pCount > MAX_TEACHING_SESSIONS) {
    throw Object.assign(new Error(`Teaching sessions count must be between 1 and ${MAX_TEACHING_SESSIONS}.`), { statusCode: 400 });
  }

  const breakMap = new Map();
  for (const br of Array.isArray(breaks) ? breaks : []) {
    const after = Number(br.afterSession);
    const dur = Number(br.durationMinutes);
    if (!Number.isInteger(after) || after < 1 || after >= pCount) continue;
    if (!Number.isInteger(dur) || dur < 5 || dur > 120) continue;
    const label = String(br.label || 'Break').trim().slice(0, 40) || 'Break';
    const arr = breakMap.get(after) || [];
    arr.push({ label, durationMinutes: dur });
    breakMap.set(after, arr);
  }

  let cursor = startMin;
  const slots = [];
  for (let i = 1; i <= pCount; i++) {
    const end = cursor + pMin;
    if (end >= 1440) {
      throw Object.assign(new Error('Generated schedule exceeds midnight. Choose an earlier start time or shorter durations.'), { statusCode: 400 });
    }
    slots.push({
      slotType: 'teaching',
      sessionNumber: i,
      label: `Session ${i}`,
      startTime: minutesToHHMM(cursor),
      endTime: minutesToHHMM(end),
      durationMinutes: pMin
    });
    cursor = end;

    const brList = breakMap.get(i);
    if (brList) {
      for (const b of brList) {
        const bEnd = cursor + b.durationMinutes;
        if (bEnd >= 1440) {
          throw Object.assign(new Error('Generated schedule exceeds midnight. Choose an earlier start time or shorter breaks.'), { statusCode: 400 });
        }
        slots.push({
          slotType: 'break',
          sessionNumber: null,
          label: b.label,
          startTime: minutesToHHMM(cursor),
          endTime: minutesToHHMM(bEnd),
          durationMinutes: b.durationMinutes
        });
        cursor = bEnd;
      }
    }
  }

  return slots;
}

module.exports = {
  MAX_TEACHING_SESSIONS,
  DEFAULT_SESSION_BLUEPRINT,
  parseHHMM,
  minutesToHHMM,
  formatHHMM12,
  formatSlotRange,
  formatRoomLabel,
  ensureDefaultSessions,
  ensureRoomsFromClasses,
  ensureDefaultClassSubjects,
  getSessionConfig,
  generateAutoSchedule
};
