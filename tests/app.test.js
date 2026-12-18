'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAppServer } = require('../server');

async function startTestServer(extraOptions = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vidyaos-test-'));
  const server = createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'test.db'),
    ...extraOptions
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    server,
    cleanup: async () => {
      await server.closeAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

class ClientJar {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
    this.csrf = '';
  }

  async req(urlPath, { method = 'GET', body, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (this.cookie) reqHeaders.Cookie = this.cookie;
    if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase()) && this.csrf && !('X-CSRF-Token' in reqHeaders)) {
      reqHeaders['X-CSRF-Token'] = this.csrf;
    }

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual'
    });

    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      this.cookie = setCookie.split(';')[0];
    }

    let data = null;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      data = await res.json();
      if (data && data.csrfToken) this.csrf = data.csrfToken;
    } else {
      data = await res.text();
    }
    return { status: res.status, headers: res.headers, data };
  }
}

test('Security headers, zero default passwords, PBKDF2 setup, CSRF, Fetch Metadata, and brute-force lockout', async () => {
  const env = await startTestServer();
  try {
    const anon = new ClientJar(env.baseUrl);
    const statusRes = await anon.req('/api/auth/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.needsSetup, true);

    // Check strict CSP and security headers
    const csp = statusRes.headers.get('content-security-policy');
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(!csp.includes("'unsafe-inline'"));
    assert.equal(statusRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(statusRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(statusRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');

    // Cross-site Fetch Metadata mutation must be blocked (403)
    const crossSite = await anon.req('/api/auth/login', {
      method: 'POST',
      headers: { 'Sec-Fetch-Site': 'cross-site' },
      body: { identifier: 'EMP-1001', password: 'anything' }
    });
    assert.equal(crossSite.status, 403);

    // Initial Principal setup (zero hardcoded credentials)
    const admin = new ClientJar(env.baseUrl);
    const setupRes = await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        schoolName: 'St. Xavier Public School',
        name: 'Dr. Rajeshwari Iyer',
        empId: 'EMP-1001',
        email: 'principal@stxavier.edu.in',
        password: 'StrongPrincipalPassword!2026'
      }
    });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.data.user.role, 'admin');
    assert.ok(admin.cookie.includes('vidya_sid='));

    // Second setup attempt must be blocked (409)
    const dupSetup = await anon.req('/api/auth/setup', {
      method: 'POST',
      body: { name: 'Attacker', empId: 'EMP-9999', email: 'x@y.com', password: 'Password123' }
    });
    assert.equal(dupSetup.status, 409);

    // Protected POST without CSRF token must return 403
    const noCsrf = await admin.req('/api/auth/session-year', {
      method: 'POST',
      headers: { 'X-CSRF-Token': '' },
      body: { academicYear: '2026-27' }
    });
    assert.equal(noCsrf.status, 403);

    // Brute-force lockout after 5 wrong login attempts
    const brute = new ClientJar(env.baseUrl);
    for (let i = 0; i < 4; i++) {
      const r = await brute.req('/api/auth/login', {
        method: 'POST',
        body: { identifier: 'EMP-1001', password: 'WrongPassword' }
      });
      assert.equal(r.status, 401);
    }
    const fifth = await brute.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'EMP-1001', password: 'WrongPassword' }
    });
    assert.equal(fifth.status, 429);
    assert.ok(Number(fifth.headers.get('retry-after')) > 0);
  } finally {
    await env.cleanup();
  }
});

test('2026-2027 Nursery-12 Demo Data: 20 classes (1-5 double sections), 20-30 students/class with admissions, Teacher-N specialties, and school fees without tuition', async () => {
  const env = await startTestServer();
  try {
    const admin = new ClientJar(env.baseUrl);
    await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        name: 'Principal Iyer',
        empId: 'EMP-1001',
        email: 'principal@stxavier.edu.in',
        password: 'PrincipalPassword#123'
      }
    });

    // Verify 20 classes from Nursery to Class 12 and 20-30 students per class
    const stuRes = await admin.req('/api/students?limit=600');
    assert.equal(stuRes.status, 200);
    assert.equal(stuRes.data.academicYear, '2026-27');
    assert.equal(stuRes.data.classes.length, 20);

    const expectedNames = [
      'Nursery', 'LKG', 'UKG',
      'Class 1-A', 'Class 1-B', 'Class 2-A', 'Class 2-B', 'Class 3-A', 'Class 3-B',
      'Class 4-A', 'Class 4-B', 'Class 5-A', 'Class 5-B',
      'Class 6', 'Class 7', 'Class 8', 'Class 9', 'Class 10', 'Class 11', 'Class 12'
    ];
    assert.deepEqual(stuRes.data.classes.map((c) => c.display_name), expectedNames);

    const countsSet = new Set();
    for (const c of stuRes.data.classes) {
      assert.ok(c.student_count >= 20 && c.student_count <= 30, `${c.display_name} count ${c.student_count} out of [20, 30]`);
      assert.ok(c.class_teacher_emp_id, `${c.display_name} must have a class teacher`);
      countsSet.add(c.student_count);
    }
    assert.ok(countsSet.size >= 8, 'Class student counts should vary across classes');

    assert.equal(stuRes.data.totalStudents, 500);
    assert.equal(stuRes.data.students[0].name, 'Student-1');
    assert.equal(stuRes.data.students[0].adm_no, 'ADM-2026-001');
    assert.ok(stuRes.data.students[0].admission_date);
    assert.equal(stuRes.data.students[499].name, 'Student-500');
    assert.equal(stuRes.data.students[499].adm_no, 'ADM-2026-500');

    // Verify Student-1 ledger has non-tuition school fees (Admission Fee, Annual School Fee, Activity, Exam) and NO Tuition Fee
    const ledger1 = await admin.req('/api/students/stu_001/ledger');
    assert.equal(ledger1.status, 200);
    assert.ok(ledger1.data.feeItems.some((f) => f.fee_head === 'Admission Fee'));
    assert.ok(ledger1.data.feeItems.some((f) => f.fee_head === 'Annual School Fee'));
    assert.ok(ledger1.data.feeItems.every((f) => !/tuit?ion/i.test(f.fee_head)));

    // Adding a Tuition Fee head must be rejected (400), while Transport Fee succeeds (201)
    const badFeeHead = await admin.req('/api/fees/add-head', {
      method: 'POST',
      body: { studentId: 'stu_001', feeHead: 'Tuition Fee Q1', amount: 1500 }
    });
    assert.equal(badFeeHead.status, 400);

    const goodFeeHead = await admin.req('/api/fees/add-head', {
      method: 'POST',
      body: { studentId: 'stu_001', feeHead: 'Transport Fee', amount: 1200 }
    });
    assert.equal(goodFeeHead.status, 201);

    // Create a new admission record via API -> auto-generates non-tuition school fee items
    const newAdm = await admin.req('/api/students', {
      method: 'POST',
      body: {
        name: 'Student-501',
        classId: 'cls_12',
        fatherName: 'Parent-501',
        fatherPhone: '+91 98100 00501',
        admissionType: 'New Admission',
        gender: 'Female'
      }
    });
    assert.equal(newAdm.status, 201);
    assert.equal(newAdm.data.student.adm_no, 'ADM-2026-501');

    const newStuLedger = await admin.req(`/api/students/${newAdm.data.student.id}/ledger`);
    assert.equal(newStuLedger.status, 200);
    assert.ok(newStuLedger.data.feeItems.some((f) => f.fee_head === 'Admission Fee'));
    assert.ok(newStuLedger.data.feeItems.some((f) => f.fee_head === 'Annual School Fee'));
    assert.ok(newStuLedger.data.feeItems.every((f) => !/tuit?ion/i.test(f.fee_head)));

    // Verify 27 Teachers (Teacher-1 .. Teacher-27) all have subject specialties
    const usersRes = await admin.req('/api/users');
    assert.equal(usersRes.status, 200);
    const teachers = usersRes.data.users.filter((u) => u.role === 'teacher');
    assert.equal(teachers.length, 27);
    for (let i = 1; i <= 27; i++) {
      const t = teachers.find((u) => u.name === `Teacher-${i}`);
      assert.ok(t, `Missing Teacher-${i}`);
      assert.ok(t.specialtySubject && t.specialtySubject.length > 0, `Teacher-${i} must have a specialtySubject`);
    }

    // Dashboard summary reflects school fees (non-tuition) and all 20 classes
    const dashRes = await admin.req('/api/dashboard/summary');
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.kpis.totalClasses, 20);
    assert.equal(dashRes.data.kpis.totalTeachers, 27);
    assert.ok(dashRes.data.kpis.pendingDues > 0);
    assert.equal(dashRes.data.classSummary.length, 20);
  } finally {
    await env.cleanup();
  }
});

test('Custom Staff permissions, one-time invite activation, immutable school fee receipts, and Teacher row-level scoping', async () => {
  const env = await startTestServer();
  try {
    const admin = new ClientJar(env.baseUrl);
    await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        name: 'Principal Iyer',
        empId: 'EMP-1001',
        email: 'principal@stxavier.edu.in',
        password: 'PrincipalPassword#123'
      }
    });

    // Issue one-time invite code for seeded Staff (Office Staff-1, usr_staff1)
    const staffInv = await admin.req('/api/users/usr_staff1/invite', { method: 'POST', body: {} });
    assert.equal(staffInv.status, 200);
    assert.ok(staffInv.data.oneTimeInviteCode);

    // Staff activates account with personal password
    const staff = new ClientJar(env.baseUrl);
    const actStaff = await staff.req('/api/auth/activate', {
      method: 'POST',
      body: {
        identifier: 'EMP-101',
        inviteCode: staffInv.data.oneTimeInviteCode,
        newPassword: 'StaffPrivatePassword!9'
      }
    });
    assert.equal(actStaff.status, 200);
    assert.equal(actStaff.data.user.role, 'staff');

    // Staff CANNOT access Admin-only /api/users or /api/audit-logs
    assert.equal((await staff.req('/api/users')).status, 403);
    assert.equal((await staff.req('/api/audit-logs')).status, 403);

    // Staff CAN search & collect non-tuition school fees for Student-1 (stu_001)
    const searchRes = await staff.req('/api/students/search?q=ADM-2026-001');
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.students[0].id, 'stu_001');

    const collectRes = await staff.req('/api/fees/collect', {
      method: 'POST',
      body: {
        studentId: 'stu_001',
        feeItemIds: ['fee_stu_001_act', 'fee_stu_001_exm'],
        paymentMode: 'UPI',
        txnRef: 'UPI/99887766'
      }
    });
    assert.equal(collectRes.status, 201);
    assert.equal(collectRes.data.receipt.total_amount, 1300);

    // Issued fee receipt CANNOT be deleted (immutable)
    const delReceipt = await admin.req(`/api/fees/receipts/${collectRes.data.receipt.id}`, { method: 'DELETE' });
    assert.equal(delReceipt.status, 403);

    // Principal revokes Staff's fees.collect & students.create checkboxes (and tries to pass audit.view: true which server must force false)
    const updatePerms = await admin.req('/api/users/usr_staff1/permissions', {
      method: 'PUT',
      body: {
        permissions: {
          students: { view: true, create: false, edit: false, delete: false },
          fees: { view: true, collect: false, requestDiscount: true, voidReceipt: true },
          audit: { view: true, modifySettings: true }
        }
      }
    });
    assert.equal(updatePerms.status, 200);
    assert.equal(updatePerms.data.user.permissions.fees.voidReceipt, false);
    assert.equal(updatePerms.data.user.permissions.audit.view, false);

    // Staff collection & student creation must now be rejected (403 Forbidden)
    const blockedCollect = await staff.req('/api/fees/collect', {
      method: 'POST',
      body: { studentId: 'stu_001', feeItemIds: ['fee_stu_001_sch'], paymentMode: 'Cash' }
    });
    assert.equal(blockedCollect.status, 403);

    const blockedCreate = await staff.req('/api/students', {
      method: 'POST',
      body: { name: 'Blocked Student', classId: 'cls_nur', fatherName: 'Parent', fatherPhone: '+91 98000 00001' }
    });
    assert.equal(blockedCreate.status, 403);

    // Teacher onboarding & strict row-level class scoping (Teacher-14, usr_teacher_14 -> assigned cls_6, cls_7, cls_8)
    const teacherInv = await admin.req('/api/users/usr_teacher_14/invite', { method: 'POST', body: {} });
    const teacher = new ClientJar(env.baseUrl);
    await teacher.req('/api/auth/activate', {
      method: 'POST',
      body: {
        identifier: 'EMP-214',
        inviteCode: teacherInv.data.oneTimeInviteCode,
        newPassword: 'Teacher14Pass#2026'
      }
    });

    // Teacher CANNOT view Fees, Students directory, or Principal Dashboard
    assert.equal((await teacher.req('/api/fees/receipts')).status, 403);
    assert.equal((await teacher.req('/api/students')).status, 403);
    assert.equal((await teacher.req('/api/dashboard/summary')).status, 403);

    // Teacher CANNOT access unassigned class cls_10
    assert.equal((await teacher.req('/api/attendance/workspace?classId=cls_10')).status, 403);

    // Teacher CAN access assigned class cls_6
    const ws = await teacher.req('/api/attendance/workspace?classId=cls_6');
    assert.equal(ws.status, 200);
    assert.ok(ws.data.workspace.roster.length >= 20);
    const firstStuId = ws.data.workspace.roster[0].studentId;

    // Past-date attendance save must be locked (423) until Principal approves unlock
    const pastDate = '10/12/2026';
    const lockedSave = await teacher.req('/api/attendance/save', {
      method: 'POST',
      body: {
        classId: 'cls_6',
        date: pastDate,
        entries: [{ studentId: firstStuId, status: 'Present', remark: '' }]
      }
    });
    assert.equal(lockedSave.status, 423);

    const unlockReq = await teacher.req('/api/attendance/unlock-request', {
      method: 'POST',
      body: { classId: 'cls_6', date: pastDate, reason: 'Medical note received' }
    });
    assert.equal(unlockReq.status, 201);

    const approveUnlock = await admin.req(`/api/approvals/${unlockReq.data.id}/decision`, {
      method: 'POST',
      body: { decision: 'Approved' }
    });
    assert.equal(approveUnlock.status, 200);

    // Now Teacher offline batch sync for that unlocked past date succeeds
    const syncBatch = await teacher.req('/api/attendance/sync-batch', {
      method: 'POST',
      body: {
        items: [{
          queueId: 'q_test_1',
          classId: 'cls_6',
          date: pastDate,
          deviceId: 'D1',
          entries: [{ studentId: firstStuId, status: 'Present', remark: 'Unlocked' }]
        }]
      }
    });
    assert.equal(syncBatch.status, 200);
    assert.equal(syncBatch.data.results[0].ok, true);
  } finally {
    await env.cleanup();
  }
});

test('Academic 4-way composite lock rejects double-booked teacher or class in same session', async () => {
  const env = await startTestServer();
  try {
    const admin = new ClientJar(env.baseUrl);
    await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        name: 'Principal Iyer',
        empId: 'EMP-1001',
        email: 'principal@stxavier.edu.in',
        password: 'PrincipalPassword#123'
      }
    });

    // Assign Teacher-5 (EMP-205) to Class 5-A Math in Session 2
    const ok1 = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_5a', subjectId: 'sub_math', teacherEmpId: 'EMP-205' }
    });
    assert.equal(ok1.status, 201);

    // Double-booking EMP-205 in Session 2 for Class 6 must fail with 409 Conflict
    const conflictTeacher = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_6', subjectId: 'sub_sci', teacherEmpId: 'EMP-205' }
    });
    assert.equal(conflictTeacher.status, 409);
    assert.equal(conflictTeacher.data.conflictType, 'TEACHER_BUSY');

    // Double-booking Class 5-A in Session 2 with another teacher must fail with 409 Conflict
    const conflictClass = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_5a', subjectId: 'sub_eng', teacherEmpId: 'EMP-204' }
    });
    assert.equal(conflictClass.status, 409);
    assert.equal(conflictClass.data.conflictType, 'CLASS_BUSY');

    // Assigning EMP-205 in Session 3 succeeds cleanly
    const okSession3 = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 3, classId: 'cls_6', subjectId: 'sub_math', teacherEmpId: 'EMP-205' }
    });
    assert.equal(okSession3.status, 201);
  } finally {
    await env.cleanup();
  }
});

test('Base path /school mounting, redirects, scoped cookies, and prefixed API URLs', async () => {
  const env = await startTestServer({ basePath: '/school' });
  try {
    const anon = new ClientJar(env.baseUrl);

    // Unmounted root returns 404
    const rootRes = await anon.req('/');
    assert.equal(rootRes.status, 404);

    // /school and /school/ redirect to /school/login.html when unauthenticated
    const mountRes = await anon.req('/school');
    assert.equal(mountRes.status, 302);
    assert.equal(mountRes.headers.get('location'), '/school/login.html');

    const slashRes = await anon.req('/school/');
    assert.equal(slashRes.status, 302);
    assert.equal(slashRes.headers.get('location'), '/school/login.html');

    // Static assets and HTML load under /school/
    const loginHtml = await anon.req('/school/login.html');
    assert.equal(loginHtml.status, 200);
    assert.ok(loginHtml.data.includes('src="js/app-shell.js"'));
    assert.ok(loginHtml.data.includes('href="css/styles.css"'));

    const cssRes = await anon.req('/school/css/styles.css');
    assert.equal(cssRes.status, 200);

    // API under /school/api/* works and returns prefixed landingUrl and Path=/school cookie
    const admin = new ClientJar(env.baseUrl);
    const setupRes = await admin.req('/school/api/auth/setup', {
      method: 'POST',
      body: {
        name: 'Principal Iyer',
        empId: 'EMP-1001',
        email: 'principal@stxavier.edu.in',
        password: 'PrincipalPassword#123'
      }
    });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.data.landingUrl, '/school/dashboard.html');

    const setCookieHeader = setupRes.headers.get('set-cookie') || '';
    assert.ok(setCookieHeader.includes('Path=/school'));

    // Authenticated /school redirects to /school/dashboard.html
    const authedMount = await admin.req('/school');
    assert.equal(authedMount.status, 302);
    assert.equal(authedMount.headers.get('location'), '/school/dashboard.html');

    // Search URLs are prefixed with /school and point to /students.html
    const searchRes = await admin.req('/school/api/search?q=ADM-2026-001');
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.data.results[0].url.startsWith('/school/students.html?adm='));

    // All pages load under /school/ with strict CSP
    for (const page of [
      '/school/students.html', '/school/fees.html', '/school/academic.html', '/school/approvals.html',
      '/school/notices.html', '/school/marks.html', '/school/homework.html',
      '/school/profile.html', '/school/settings.html', '/school/staff-dashboard.html',
      '/school/directory.html', '/school/timetable.html', '/school/teacher-dashboard.html',
      '/school/teacher-timetable.html', '/school/notifications.html'
    ]) {
      const pageRes = await anon.req(page);
      assert.equal(pageRes.status, 200, `Expected 200 for ${page}`);
      assert.ok(pageRes.headers.get('content-security-policy').includes("script-src 'self'"));
    }
  } finally {
    await env.cleanup();
  }
});

test('Batch 2 RBAC & Security: Academic unassign, Notices scoping, Marks publish lock, and Homework magic-byte upload', async () => {
  const env = await startTestServer();
  try {
    const admin = new ClientJar(env.baseUrl);
    await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        name: 'Principal Iyer',
        empId: 'EMP-1001',
        email: 'principal@stxavier.edu.in',
        password: 'PrincipalPassword#123'
      }
    });

    // Activate Staff 2 (notices.publish=false, academic.view=true, academic.edit=false)
    const staff2Inv = await admin.req('/api/users/usr_staff2/invite', { method: 'POST', body: {} });
    const staff2 = new ClientJar(env.baseUrl);
    await staff2.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-102', inviteCode: staff2Inv.data.oneTimeInviteCode, newPassword: 'Staff2Password#2026' }
    });

    // Activate Teacher-14 (EMP-214, assigned cls_6, cls_7, cls_8; NOT cls_10)
    const t14Inv = await admin.req('/api/users/usr_teacher_14/invite', { method: 'POST', body: {} });
    const teacher = new ClientJar(env.baseUrl);
    await teacher.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-214', inviteCode: t14Inv.data.oneTimeInviteCode, newPassword: 'Teacher14Password#2026' }
    });

    // 1. Academic Matrix: Staff 2 (academic.view=true, edit=false) can GET, gets 403 on POST/DELETE; Admin can DELETE
    assert.equal((await staff2.req('/api/academic/session-matrix?session=2')).status, 200);
    assert.equal((await staff2.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_5a', subjectId: 'sub_math', teacherEmpId: 'EMP-205' }
    })).status, 403);
    assert.equal((await teacher.req('/api/academic/session-matrix?session=2')).status, 403);

    const allocOk = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_5a', subjectId: 'sub_math', teacherEmpId: 'EMP-205' }
    });
    assert.equal(allocOk.status, 201);
    const delAlloc = await admin.req(`/api/academic/allocate/${allocOk.data.id}`, { method: 'DELETE' });
    assert.equal(delAlloc.status, 200);

    // 2. Approvals Queue: strictly Principal-only
    assert.equal((await staff2.req('/api/approvals')).status, 403);
    assert.equal((await teacher.req('/api/approvals')).status, 403);
    const adminApprovals = await admin.req('/api/approvals?status=Pending');
    assert.equal(adminApprovals.status, 200);
    assert.ok(adminApprovals.data.pendingCount >= 3);

    // 3. Notices: Staff 2 lacks notices.publish -> 403 on POST; Teacher only sees teacher-scoped circulars
    assert.equal((await staff2.req('/api/notices', {
      method: 'POST',
      body: { title: 'Test Notice', body: 'Unauthorized test body', audiences: ['All Teachers'] }
    })).status, 403);

    const adminPostNotice = await admin.req('/api/notices', {
      method: 'POST',
      body: {
        title: 'Staff Only Records Circular',
        body: 'Admission register audit closes Friday.',
        category: 'Academic',
        priority: 'Normal',
        audiences: ['Office Staff']
      }
    });
    assert.equal(adminPostNotice.status, 201);

    const teacherNotices = await teacher.req('/api/notices');
    assert.equal(teacherNotices.status, 200);
    assert.ok(teacherNotices.data.notices.every((n) => n.audience !== 'staff' && n.audience !== 'parents'));
    assert.equal((await teacher.req(`/api/notices/${adminPostNotice.data.id}/view`, { method: 'POST', body: {} })).status, 403);

    const pinRes = await admin.req(`/api/notices/${adminPostNotice.data.id}/pin`, { method: 'POST', body: {} });
    assert.equal(pinRes.status, 200);
    assert.equal(pinRes.data.isPinned, true);
    const archRes = await admin.req(`/api/notices/${adminPostNotice.data.id}/archive`, { method: 'POST', body: {} });
    assert.equal(archRes.status, 200);

    // 4. Marks Entry: Row-level scoping + validation + Principal publish lock (423)
    assert.equal((await teacher.req('/api/marks?classId=cls_10')).status, 403);
    assert.equal((await staff2.req('/api/marks?classId=cls_7')).status, 403);

    const marks7 = await teacher.req('/api/marks?classId=cls_7&subjectId=sub_sci&term=Mid-Term');
    assert.equal(marks7.status, 200);
    const roster7 = marks7.data.workspace.roster;
    assert.ok(roster7.length >= 20);

    // Out-of-range theory marks (>80) must be rejected with 400
    const badMarks = await teacher.req('/api/marks/save', {
      method: 'POST',
      body: {
        classId: 'cls_7',
        subjectId: 'sub_sci',
        term: 'Mid-Term',
        entries: [{ studentId: roster7[0].studentId, theoryMarks: 95, practicalMarks: 15, isAbsent: false }]
      }
    });
    assert.equal(badMarks.status, 400);

    // Save valid marks for all students in cls_7 & submit for Principal publish
    const validEntries = roster7.map((s) => ({
      studentId: s.studentId,
      theoryMarks: 70,
      practicalMarks: 18,
      isAbsent: false,
      remark: 'Good'
    }));
    const submitMarks = await teacher.req('/api/marks/submit', {
      method: 'POST',
      body: { classId: 'cls_7', subjectId: 'sub_sci', term: 'Mid-Term', entries: validEntries }
    });
    assert.equal(submitMarks.status, 200);
    assert.equal(submitMarks.data.workflowStatus, 'Submitted');

    // Principal approves the marks_publish request -> Published & locked (423) for Teacher
    const pendingList = await admin.req('/api/approvals?status=Pending');
    const marksReq = pendingList.data.approvals.find((a) => a.type === 'marks_publish' && a.target_ref === 'cls_7|sub_sci|Mid-Term');
    assert.ok(marksReq);
    const pubDec = await admin.req(`/api/approvals/${marksReq.id}/decision`, {
      method: 'POST',
      body: { decision: 'Approved' }
    });
    assert.equal(pubDec.status, 200);

    const lockedMarks = await teacher.req('/api/marks/save', {
      method: 'POST',
      body: { classId: 'cls_7', subjectId: 'sub_sci', term: 'Mid-Term', entries: validEntries }
    });
    assert.equal(lockedMarks.status, 423);

    // 5. Homework & Uploader: Class scoping + Magic-byte validation + Secure download
    assert.equal((await teacher.req('/api/homework?classId=cls_10')).status, 403);
    const spoofedPdf = await teacher.req('/api/homework', {
      method: 'POST',
      body: {
        classId: 'cls_6',
        subjectId: 'sub_sci',
        assignmentType: 'Daily Homework',
        title: 'Spoofed File Test',
        dueDate: '28/12/2026',
        instructions: 'Test',
        attachment: {
          fileName: 'evil.pdf',
          base64Data: Buffer.from('<html><script>alert(1)</script></html>').toString('base64')
        }
      }
    });
    assert.equal(spoofedPdf.status, 400);

    const realPdfB64 = Buffer.from('%PDF-1.4\n%TestPDF\n').toString('base64');
    const hwOk = await teacher.req('/api/homework', {
      method: 'POST',
      body: {
        classId: 'cls_6',
        subjectId: 'sub_sci',
        assignmentType: 'Chapter Notes / PDF',
        title: 'Motion & Measurement Notes',
        dueDate: '29/12/2026',
        instructions: 'Read chapter notes.',
        attachment: { fileName: 'motion_notes.pdf', base64Data: realPdfB64 }
      }
    });
    assert.equal(hwOk.status, 201);
    assert.ok(hwOk.data.attachmentId);

    const dlRes = await teacher.req(`/api/homework/files/${hwOk.data.attachmentId}`);
    assert.equal(dlRes.status, 200);
    assert.ok(dlRes.headers.get('content-disposition').includes('attachment;'));
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');

    const delHw = await teacher.req(`/api/homework/${hwOk.data.id}`, { method: 'DELETE' });
    assert.equal(delHw.status, 200);
  } finally {
    await env.cleanup();
  }
});

test('Batch 3 RBAC & Workflows: Profile security, Admin-only Settings, Staff/Teacher dashboards, Directory, Leaves, and 4-way Substitution lock', async () => {
  const env = await startTestServer();
  try {
    const admin = new ClientJar(env.baseUrl);
    await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        name: 'Principal Iyer',
        empId: 'EMP-1001',
        email: 'principal@stxavier.edu.in',
        password: 'PrincipalPassword#123'
      }
    });

    // Activate Staff-1 (EMP-101)
    const staffInv = await admin.req('/api/users/usr_staff1/invite', { method: 'POST', body: {} });
    const staff = new ClientJar(env.baseUrl);
    const actStaff = await staff.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-101', inviteCode: staffInv.data.oneTimeInviteCode, newPassword: 'StaffOnePassword#2026' }
    });
    assert.equal(actStaff.status, 200);
    assert.equal(actStaff.data.landingUrl, '/staff-dashboard.html');

    // Activate Teacher-14 (EMP-214) & Teacher-18 (EMP-218)
    const t14Inv = await admin.req('/api/users/usr_teacher_14/invite', { method: 'POST', body: {} });
    const teacher14 = new ClientJar(env.baseUrl);
    const actT14 = await teacher14.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-214', inviteCode: t14Inv.data.oneTimeInviteCode, newPassword: 'Teacher14Pass#2026' }
    });
    assert.equal(actT14.status, 200);
    assert.equal(actT14.data.landingUrl, '/teacher-dashboard.html');

    // 1. Screen #11 Profile & Account Security
    const profGet = await teacher14.req('/api/profile');
    assert.equal(profGet.status, 200);
    assert.equal(profGet.data.user.empId, 'EMP-214');

    const profPatch = await teacher14.req('/api/profile', {
      method: 'PATCH',
      body: { phone: '+91 98111 22334' }
    });
    assert.equal(profPatch.status, 200);
    assert.equal(profPatch.data.user.phone, '+91 98111 22334');

    const badPw = await teacher14.req('/api/profile/password', {
      method: 'POST',
      body: { currentPassword: 'WrongPassword!', newPassword: 'NewValidPassword#99' }
    });
    assert.equal(badPw.status, 401);

    const goodPw = await teacher14.req('/api/profile/password', {
      method: 'POST',
      body: { currentPassword: 'Teacher14Pass#2026', newPassword: 'Teacher14NewPass#2026' }
    });
    assert.equal(goodPw.status, 200);
    assert.equal(goodPw.data.changed, true);

    // 2. Screen #12 School Settings & Modules (Strictly Admin only)
    assert.equal((await staff.req('/api/settings')).status, 403);
    assert.equal((await teacher14.req('/api/settings')).status, 403);

    const settingsGet = await admin.req('/api/settings');
    assert.equal(settingsGet.status, 200);
    assert.ok(settingsGet.data.modules.length >= 6);

    const modToggle = await admin.req('/api/settings/modules', {
      method: 'PUT',
      body: { key: 'parent_portal_links', enabled: true }
    });
    assert.equal(modToggle.status, 200);
    assert.equal(modToggle.data.module.enabled, true);

    const schoolUpdate = await admin.req('/api/settings/school', {
      method: 'PUT',
      body: { schoolName: 'St. Xavier Public School', affiliation: 'CBSE · Affiliation No. 2730112', attendanceCutoffHour: 19 }
    });
    assert.equal(schoolUpdate.status, 200);
    assert.equal(schoolUpdate.data.schoolProfile.attendance_cutoff_hour, 19);

    // 3. Screen #13 Staff Operations Dashboard & Screen #15 Directory
    const staffDash = await staff.req('/api/dashboard/staff-summary');
    assert.equal(staffDash.status, 200);
    assert.equal(staffDash.data.kpis.totalStudents, 500);
    assert.equal((await teacher14.req('/api/dashboard/staff-summary')).status, 403);

    const dirRes = await staff.req('/api/directory?role=teacher');
    assert.equal(dirRes.status, 200);
    assert.equal(dirRes.data.entries.length, 27);
    assert.equal((await teacher14.req('/api/directory')).status, 403);

    // 4. Screen #17 & #18 Teacher Dashboard, Timetable & Leave Request -> Approval Sync
    const tDash = await teacher14.req('/api/teacher/dashboard');
    assert.equal(tDash.status, 200);
    assert.ok(tDash.data.assignedClasses.length >= 3);

    const leaveDate = '28/12/2026';
    const leaveReq = await teacher14.req('/api/teacher/leaves', {
      method: 'POST',
      body: { leaveDate, leaveType: 'Casual Leave', reason: 'Family function out of town' }
    });
    assert.equal(leaveReq.status, 201);

    const approveLeave = await admin.req(`/api/approvals/${leaveReq.data.approvalId}/decision`, {
      method: 'POST',
      body: { decision: 'Approved' }
    });
    assert.equal(approveLeave.status, 200);

    const tTt = await teacher14.req('/api/teacher/timetable');
    assert.equal(tTt.status, 200);
    const approvedLeaveRow = tTt.data.leaves.find((l) => l.id === leaveReq.data.id);
    assert.equal(approvedLeaveRow.status, 'Approved');

    // 5. Screen #16 Smart Substitution Manager & 4-Way Conflict Guard
    // On 28/12/2026 (Monday), EMP-214 is on Approved Leave & teaches cls_6 (sub_sci) in Session 1 and cls_8 (sub_sci) in Session 6.
    const subsView = await admin.req(`/api/timetable/substitutions?date=${encodeURIComponent(leaveDate)}`);
    assert.equal(subsView.status, 200);
    assert.ok(subsView.data.affectedSlots.some((s) => s.absentTeacherEmpId === 'EMP-214'));

    // Conflict A: EMP-216 teaches cls_8 in Session 1 -> assigning EMP-216 as substitute in Session 1 must fail (409)
    const conflictRegular = await admin.req('/api/timetable/substitutions', {
      method: 'POST',
      body: {
        date: leaveDate,
        sessionNumber: 1,
        classId: 'cls_6',
        subjectId: 'sub_sci',
        absentTeacherEmpId: 'EMP-214',
        substituteTeacherEmpId: 'EMP-216'
      }
    });
    assert.equal(conflictRegular.status, 409);
    assert.equal(conflictRegular.data.conflictType, 'TEACHER_REGULAR_CLASS');

    // Valid substitution: EMP-215 is free in Session 1 -> succeeds (201)
    const subOk = await admin.req('/api/timetable/substitutions', {
      method: 'POST',
      body: {
        date: leaveDate,
        sessionNumber: 1,
        classId: 'cls_6',
        subjectId: 'sub_sci',
        absentTeacherEmpId: 'EMP-214',
        substituteTeacherEmpId: 'EMP-215'
      }
    });
    assert.equal(subOk.status, 201);

    // Conflict B: EMP-215 is now substituting in Session 1 on leaveDate -> assigning EMP-215 to cls_7 in Session 1 must fail (409)
    const conflictSubBusy = await admin.req('/api/timetable/substitutions', {
      method: 'POST',
      body: {
        date: leaveDate,
        sessionNumber: 1,
        classId: 'cls_7',
        subjectId: 'sub_hin',
        absentTeacherEmpId: 'EMP-218',
        substituteTeacherEmpId: 'EMP-215'
      }
    });
    assert.equal(conflictSubBusy.status, 409);
    assert.equal(conflictSubBusy.data.conflictType, 'TEACHER_SUB_BUSY');

    // Delete substitution cleanly
    const delSub = await admin.req(`/api/timetable/substitutions/${subOk.data.id}`, { method: 'DELETE' });
    assert.equal(delSub.status, 200);

    // 6. Screen #2 Notifications & Offline Sync Center (role-scoped alerts + read tracking)
    const adminNotifs = await admin.req('/api/notifications');
    assert.equal(adminNotifs.status, 200);
    assert.ok(adminNotifs.data.alerts.length > 0);
    assert.ok(adminNotifs.data.alerts.some((a) => a.category === 'Approvals'));

    const teacherNotifs = await teacher14.req('/api/notifications');
    assert.equal(teacherNotifs.status, 200);
    assert.ok(teacherNotifs.data.alerts.every((a) => a.category !== 'Approvals'));

    const firstAlertId = teacherNotifs.data.alerts[0]?.id;
    assert.ok(firstAlertId);
    const markReadRes = await teacher14.req('/api/notifications/read', {
      method: 'POST',
      body: { alertId: firstAlertId }
    });
    assert.equal(markReadRes.status, 200);

    const teacherNotifsAfter = await teacher14.req('/api/notifications');
    assert.equal(teacherNotifsAfter.data.alerts.find((a) => a.id === firstAlertId).isRead, true);
  } finally {
    await env.cleanup();
  }
});
