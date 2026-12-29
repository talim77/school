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

    // Unauthenticated access to protected pages returns 302 redirect to /school/login.html; authenticated returns 200 with strict CSP
    for (const page of [
      '/school/students.html', '/school/fees.html', '/school/academic.html', '/school/approvals.html',
      '/school/notices.html', '/school/marks.html', '/school/homework.html',
      '/school/profile.html', '/school/settings.html', '/school/staff-dashboard.html',
      '/school/directory.html', '/school/timetable.html', '/school/teacher-dashboard.html',
      '/school/teacher-timetable.html', '/school/notifications.html'
    ]) {
      const anonPageRes = await anon.req(page);
      assert.equal(anonPageRes.status, 302, `Expected 302 redirect for unauthenticated ${page}`);
      assert.equal(anonPageRes.headers.get('location'), '/school/login.html');

      const authPageRes = await admin.req(page);
      assert.equal(authPageRes.status, 200, `Expected 200 for authenticated ${page}`);
      assert.ok(authPageRes.headers.get('content-security-policy').includes("script-src 'self'"));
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

    // Compute next upcoming Monday dynamically so test remains valid on any future date
    const dMon = new Date();
    const daysUntilMon = ((8 - dMon.getDay()) % 7) || 7;
    dMon.setDate(dMon.getDate() + daysUntilMon);
    const leaveDate = `${String(dMon.getDate()).padStart(2, '0')}/${String(dMon.getMonth() + 1).padStart(2, '0')}/${dMon.getFullYear()}`;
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


test('Multi-Tenant Isolation & Production QA Bug-Fix Regressions', async () => {
  const env = await startTestServer({ basePath: '/school' });
  try {
    const anon = new ClientJar(env.baseUrl + '/school');

    // 1. Register two independent schools (same Admin empId & email allowed across tenants!)
    const schoolA = new ClientJar(env.baseUrl + '/school');
    const regA = await schoolA.req('/api/auth/register-school', {
      method: 'POST',
      body: {
        schoolName: 'Alpha Public School',
        schoolCode: 'alpha-school',
        affiliation: 'CBSE',
        name: 'Alpha Principal',
        empId: 'EMP-1001',
        email: 'admin@same-email.test',
        password: 'AlphaStrongPassword!1',
        includeDemoData: true
      }
    });
    assert.equal(regA.status, 201);
    assert.equal(regA.data.schoolCode, 'alpha-school');

    const schoolB = new ClientJar(env.baseUrl + '/school');
    const regB = await schoolB.req('/api/auth/register-school', {
      method: 'POST',
      body: {
        schoolName: 'Beta Modern Academy',
        schoolCode: 'beta-academy',
        affiliation: 'ICSE',
        name: 'Beta Principal',
        empId: 'EMP-1001',
        email: 'admin@same-email.test',
        password: 'BetaStrongPassword!1',
        includeDemoData: false
      }
    });
    assert.equal(regB.status, 201);
    assert.equal(regB.data.schoolCode, 'beta-academy');

    // Duplicate schoolCode rejected (409)
    const dupReg = await anon.req('/api/auth/register-school', {
      method: 'POST',
      body: {
        schoolName: 'Duplicate Alpha',
        schoolCode: 'alpha-school',
        name: 'Dup Admin',
        empId: 'EMP-1002',
        email: 'dup@x.test',
        password: 'Password!1234'
      }
    });
    assert.equal(dupReg.status, 409);

    // Login without schoolCode when email exists in 2 schools -> 409 requiresSchoolCode
    const ambigLogin = await anon.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@same-email.test', password: 'AlphaStrongPassword!1' }
    });
    assert.equal(ambigLogin.status, 409);
    assert.equal(ambigLogin.data.requiresSchoolCode, true);

    // Login WITH schoolCode succeeds and lands in correct tenant
    const alphaLogin = new ClientJar(env.baseUrl + '/school');
    const okLogin = await alphaLogin.req('/api/auth/login', {
      method: 'POST',
      body: { schoolCode: 'alpha-school', identifier: 'admin@same-email.test', password: 'AlphaStrongPassword!1' }
    });
    assert.equal(okLogin.status, 200);
    assert.equal(okLogin.data.schoolCode, 'alpha-school');

    // 2. Verify strict tenant isolation: School B starts with 0 students, 0 receipts, 0 approvals!
    const aStudents = await schoolA.req('/api/students');
    const bStudents = await schoolB.req('/api/students');
    assert.equal(aStudents.data.totalStudents, 500);
    assert.equal(bStudents.data.totalStudents, 0);

    const aStuId = aStudents.data.students[0].id;
    // School B cannot access School A's student or fee ledger
    assert.equal((await schoolB.req(`/api/students/${aStuId}`)).status, 404);
    assert.equal((await schoolB.req(`/api/students/${aStuId}/ledger`)).status, 404);
    // School B sees 0 approvals & 0 notices from School A
    assert.equal((await schoolB.req('/api/approvals')).data.approvals.length, 0);
    assert.equal((await schoolB.req('/api/notices')).data.notices.length, 0);

    // 3. Fee discount approval ACTUALLY reduces student pending balance!
    const aStu25 = aStudents.data.students.find((s) => s.adm_no === 'ADM-2026-025');
    assert.ok(aStu25);
    const beforeLedger = await schoolA.req(`/api/students/${aStu25.id}/ledger`);
    const calcPending = (d) => d.feeItems.reduce((s, f) => s + (f.amount - f.paid_amount), 0);
    const beforeDue = calcPending(beforeLedger.data);

    const aApprovals = await schoolA.req('/api/approvals?status=Pending');
    const discApproval = aApprovals.data.approvals.find((a) => a.type === 'discount');
    assert.ok(discApproval);
    const decRes = await schoolA.req(`/api/approvals/${discApproval.id}/decision`, {
      method: 'POST',
      body: { decision: 'Approved' }
    });
    assert.equal(decRes.status, 200);
    // Double decision blocked (409)
    assert.equal((await schoolA.req(`/api/approvals/${discApproval.id}/decision`, {
      method: 'POST',
      body: { decision: 'Rejected' }
    })).status, 409);

    const afterLedger = await schoolA.req(`/api/students/${aStu25.id}/ledger`);
    assert.equal(calcPending(afterLedger.data), beforeDue - discApproval.amount);

    // 4. Cross-student offlineSerial rejected (409) instead of leaking receipt
    const stu1 = aStudents.data.students[0];
    const stu2 = aStudents.data.students[1];
    const stu1Led = await schoolA.req(`/api/students/${stu1.id}/ledger`);
    const stu1Fee = stu1Led.data.feeItems.find((f) => f.status !== 'Paid');
    const ser = 'OFF-ISO-001';
    const p1 = await schoolA.req('/api/fees/collect', {
      method: 'POST',
      body: { studentId: stu1.id, feeItemIds: [stu1Fee.id], partialAmount: 100, paymentMode: 'Cash', offlineSerial: ser }
    });
    assert.equal(p1.status, 201);
    const pLeak = await schoolA.req('/api/fees/collect', {
      method: 'POST',
      body: { studentId: stu2.id, feeItemIds: [stu1Fee.id], partialAmount: 50, paymentMode: 'Cash', offlineSerial: ser }
    });
    assert.equal(pLeak.status, 409);

    // 5. Discount > pending balance rejected (400)
    const hugeDisc = await schoolA.req('/api/fees/discount-request', {
      method: 'POST',
      body: { studentId: stu1.id, amount: 999999, reason: 'Too huge' }
    });
    assert.equal(hugeDisc.status, 400);

    // 6. Student validation rejects invalid phone & date
    const badStu = await schoolA.req('/api/students', {
      method: 'POST',
      body: { name: 'Bad Stu', classId: aStudents.data.classes[0].id, fatherName: 'F', fatherPhone: '123', admissionDate: '2026-13-99' }
    });
    assert.equal(badStu.status, 400);

    // 7. MON-SAT vs MON timetable 4-way conflict lock returns 409
    const matrix = await schoolA.req('/api/academic/session-matrix?session=1&day=MON-SAT');
    const existingAlloc = matrix.data.allocations[0];
    assert.ok(existingAlloc);
    const monConflict = await schoolA.req('/api/academic/allocate', {
      method: 'POST',
      body: {
        dayOfWeek: 'MON',
        sessionNumber: 1,
        classId: matrix.data.classes.find((c) => c.id !== existingAlloc.class_id).id,
        subjectId: existingAlloc.subject_id,
        teacherEmpId: existingAlloc.teacher_emp_id
      }
    });
    assert.equal(monConflict.status, 409);

    // 8. Notices block javascript: URLs (400)
    const badNotice = await schoolA.req('/api/notices', {
      method: 'POST',
      body: {
        title: 'XSS Link Test',
        body: 'Testing dangerous URL scheme blocking.',
        category: 'Academic',
        audiences: ['All Teachers'],
        attachment: 'javascript:alert(1)'
      }
    });
    assert.equal(badNotice.status, 400);

    // 9. Zero-permission Staff blocked on /api/directory (403) & Staff without fees.view gets no fee KPIs on /api/dashboard/summary
    const zeroStaffCreate = await schoolA.req('/api/users', {
      method: 'POST',
      body: {
        name: 'Zero Staff',
        empId: 'EMP-950',
        email: 'zero@alpha.test',
        role: 'staff',
        permissions: {
          students: { view: false, create: false, edit: false, delete: false },
          fees: { view: false, collect: false, requestDiscount: false, voidReceipt: false },
          academic: { view: false, edit: false },
          timetable: { view: false, edit: false },
          notices: { view: false, publish: false }
        }
      }
    });
    assert.equal(zeroStaffCreate.status, 201);
    const zClient = new ClientJar(env.baseUrl + '/school');
    const zAct = await zClient.req('/api/auth/activate', {
      method: 'POST',
      body: { schoolCode: 'alpha-school', identifier: 'EMP-950', inviteCode: zeroStaffCreate.data.oneTimeInviteCode, newPassword: 'ZeroPassword!1' }
    });
    assert.equal(zAct.status, 200);
    assert.equal((await zClient.req('/api/directory')).status, 403);

    // Staff with students.view=true but fees.view=false is strictly blocked (403) from Admin /api/dashboard/summary
    await schoolA.req(`/api/users/${zeroStaffCreate.data.user.id}/permissions`, {
      method: 'PUT',
      body: {
        permissions: {
          students: { view: true, create: false, edit: false, delete: false },
          fees: { view: false, collect: false, requestDiscount: false, voidReceipt: false },
          academic: { view: false, edit: false },
          timetable: { view: false, edit: false },
          notices: { view: false, publish: false }
        }
      }
    });
    const blockedAdminSummary = await zClient.req('/api/dashboard/summary');
    assert.equal(blockedAdminSummary.status, 403);
    const scopedStaffSummary = await zClient.req('/api/dashboard/staff-summary');
    assert.equal(scopedStaffSummary.status, 200);
    assert.equal(scopedStaffSummary.data.kpis.todayFeeTotal, 0);
    assert.equal(scopedStaffSummary.data.kpis.pendingDues, 0);
    assert.equal(scopedStaffSummary.data.recentReceipts.length, 0);

    // 10. System module toggle (fee_concession_approval OFF applies concession immediately)
    await schoolA.req('/api/settings/modules', {
      method: 'PUT',
      body: { key: 'fee_concession_approval', enabled: false }
    });
    const stu3 = aStudents.data.students[2];
    const stu3Before = calcPending((await schoolA.req(`/api/students/${stu3.id}/ledger`)).data);
    const directDisc = await schoolA.req('/api/fees/discount-request', {
      method: 'POST',
      body: { studentId: stu3.id, amount: 200, reason: 'Direct toggle test' }
    });
    assert.equal(directDisc.status, 200);
    assert.equal(directDisc.data.autoApproved, true);
    const stu3After = calcPending((await schoolA.req(`/api/students/${stu3.id}/ledger`)).data);
    assert.equal(stu3After, stu3Before - 200);

    // 11. School B empty attendance returns null (not fake 94.2%!)
    const bSummary = await schoolB.req('/api/dashboard/summary');
    assert.equal(bSummary.status, 200);
    assert.equal(bSummary.data.kpis.todayAttendancePct, null);
  } finally {
    await env.cleanup();
  }
});

test('Strict Role- & Permission-Based Access Matrix across HTML pages, /api/auth/status allowedPages, and Backend APIs', async () => {
  const env = await startTestServer({ basePath: '/school' });
  try {
    const base = env.baseUrl + '/school';
    const admin = new ClientJar(base);
    const setupRes = await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        schoolName: 'RBAC Verify School',
        name: 'Principal Verify',
        empId: 'EMP-1001',
        email: 'principal@rbac.test',
        password: 'StrongAdminPassword!1'
      }
    });
    assert.equal(setupRes.status, 201);

    const ALL_PAGES = [
      'dashboard', 'staff-dashboard', 'teacher-dashboard', 'students', 'directory',
      'fees', 'roles', 'academic', 'academics-setup', 'timetable', 'teacher-timetable',
      'approvals', 'attendance', 'marks', 'homework', 'notices',
      'settings', 'notifications', 'profile'
    ];

    // 1. Admin allowedPages includes all 18 pages and every HTML route returns 200
    const adminStatus = await admin.req('/api/auth/status');
    assert.equal(adminStatus.status, 200);
    assert.deepEqual([...adminStatus.data.allowedPages].sort(), [...ALL_PAGES].sort());
    for (const p of ALL_PAGES) {
      const pageRes = await admin.req(`/${p}.html`);
      assert.equal(pageRes.status, 200, `Admin should access /${p}.html`);
      assert.equal(pageRes.headers.get('vary'), 'Cookie');
    }

    // Helper to create & activate a staff user with given permissions
    async function createActivatedStaff(empId, permissions) {
      const created = await admin.req('/api/users', {
        method: 'POST',
        body: {
          name: `Staff ${empId}`,
          empId,
          email: `${empId.toLowerCase()}@rbac.test`,
          role: 'staff',
          permissions
        }
      });
      assert.equal(created.status, 201);
      const client = new ClientJar(base);
      const act = await client.req('/api/auth/activate', {
        method: 'POST',
        body: {
          identifier: empId,
          inviteCode: created.data.oneTimeInviteCode,
          newPassword: 'StrongStaffPassword!1'
        }
      });
      assert.equal(act.status, 200);
      return client;
    }

    // 2. Zero-permission Staff
    const zeroStaff = await createActivatedStaff('EMP-901', {
      students: { view: false, create: false, edit: false, delete: false },
      fees: { view: false, collect: false, requestDiscount: false, voidReceipt: false },
      academic: { view: false, edit: false },
      timetable: { view: false, edit: false },
      notices: { view: false, publish: false }
    });
    const zeroExpected = ['staff-dashboard', 'notifications', 'profile'];
    const zeroStatus = await zeroStaff.req('/api/auth/status');
    assert.deepEqual([...zeroStatus.data.allowedPages].sort(), [...zeroExpected].sort());

    for (const p of ALL_PAGES) {
      const res = await zeroStaff.req(`/${p}.html`);
      if (zeroExpected.includes(p)) {
        assert.equal(res.status, 200, `Zero-perm staff should access /${p}.html`);
      } else {
        assert.equal(res.status, 302, `Zero-perm staff should be redirected from /${p}.html`);
        assert.equal(res.headers.get('location'), '/school/staff-dashboard.html');
        assert.equal(res.headers.get('cache-control'), 'no-store');
      }
    }
    for (const ep of [
      '/api/dashboard/summary', '/api/users', '/api/approvals', '/api/audit-logs',
      '/api/settings', '/api/students', '/api/directory', '/api/fees/receipts',
      '/api/academic/session-matrix', '/api/timetable', '/api/notices',
      '/api/attendance/workspace', '/api/marks', '/api/homework',
      '/api/teacher/dashboard', '/api/teacher/timetable'
    ]) {
      assert.equal((await zeroStaff.req(ep)).status, 403, `Zero-perm staff must get 403 on ${ep}`);
    }

    // 3. Fees-only Staff (cannot see students, directory, academic, timetable, notices, or admin pages)
    const feesStaff = await createActivatedStaff('EMP-902', {
      students: { view: false, create: false, edit: false, delete: false },
      fees: { view: true, collect: true, requestDiscount: false, voidReceipt: false },
      academic: { view: false, edit: false },
      timetable: { view: false, edit: false },
      notices: { view: false, publish: false }
    });
    const feesExpected = ['staff-dashboard', 'fees', 'notifications', 'profile'];
    assert.deepEqual([...(await feesStaff.req('/api/auth/status')).data.allowedPages].sort(), [...feesExpected].sort());
    assert.equal((await feesStaff.req('/fees.html')).status, 200);
    assert.equal((await feesStaff.req('/fees')).status, 200);
    assert.equal((await feesStaff.req('/students.html')).status, 302);
    assert.equal((await feesStaff.req('/directory.html')).status, 302);
    assert.equal((await feesStaff.req('/dashboard.html')).status, 302);
    assert.equal((await feesStaff.req('/api/fees/receipts')).status, 200);
    assert.equal((await feesStaff.req('/api/students')).status, 403);
    assert.equal((await feesStaff.req('/api/dashboard/summary')).status, 403);

    // 4. Students-only Staff (can access students + directory, blocked from fees & admin)
    const stuStaff = await createActivatedStaff('EMP-903', {
      students: { view: true, create: false, edit: false, delete: false },
      fees: { view: false, collect: false, requestDiscount: false, voidReceipt: false },
      academic: { view: false, edit: false },
      timetable: { view: false, edit: false },
      notices: { view: false, publish: false }
    });
    const stuExpected = ['staff-dashboard', 'students', 'directory', 'notifications', 'profile'];
    assert.deepEqual([...(await stuStaff.req('/api/auth/status')).data.allowedPages].sort(), [...stuExpected].sort());
    assert.equal((await stuStaff.req('/students.html')).status, 200);
    assert.equal((await stuStaff.req('/directory.html')).status, 200);
    assert.equal((await stuStaff.req('/fees.html')).status, 302);
    assert.equal((await stuStaff.req('/api/students')).status, 200);
    assert.equal((await stuStaff.req('/api/directory')).status, 200);
    assert.equal((await stuStaff.req('/api/fees/receipts')).status, 403);

    // 5. Teacher role
    const tCreate = await admin.req('/api/users', {
      method: 'POST',
      body: {
        name: 'Teacher Verify',
        empId: 'EMP-910',
        email: 'teacher910@rbac.test',
        role: 'teacher',
        specialtySubject: 'Mathematics',
        assignedClasses: ['cls_10']
      }
    });
    assert.equal(tCreate.status, 201);
    const teacher = new ClientJar(base);
    assert.equal((await teacher.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-910', inviteCode: tCreate.data.oneTimeInviteCode, newPassword: 'StrongTeacherPassword!1' }
    })).status, 200);

    const teacherExpected = [
      'teacher-dashboard', 'attendance', 'marks', 'homework',
      'teacher-timetable', 'notices', 'notifications', 'profile'
    ];
    assert.deepEqual([...(await teacher.req('/api/auth/status')).data.allowedPages].sort(), [...teacherExpected].sort());
    for (const p of ALL_PAGES) {
      const res = await teacher.req(`/${p}.html`);
      if (teacherExpected.includes(p)) {
        assert.equal(res.status, 200, `Teacher should access /${p}.html`);
      } else {
        assert.equal(res.status, 302, `Teacher should be redirected from /${p}.html`);
        assert.equal(res.headers.get('location'), '/school/teacher-dashboard.html');
      }
    }
    for (const ep of [
      '/api/dashboard/summary', '/api/dashboard/staff-summary', '/api/users',
      '/api/approvals', '/api/audit-logs', '/api/settings', '/api/students',
      '/api/directory', '/api/fees/receipts', '/api/academic/session-matrix', '/api/timetable'
    ]) {
      assert.equal((await teacher.req(ep)).status, 403, `Teacher must get 403 on ${ep}`);
    }
  } finally {
    await env.cleanup();
  }
});

test('Academic hybrid overview, split-week allocate-batch (auto-splitting MON-SAT), conflict guard, and unassign-batch', async () => {
  const env = await startTestServer();
  try {
    const admin = new ClientJar(env.baseUrl);
    const setup = await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        name: 'Principal Test',
        empId: 'EMP-1001',
        email: 'principal@test.edu',
        password: 'StrongPassword!1'
      }
    });
    assert.equal(setup.status, 201);

    const ov = await admin.req('/api/academic/overview?mode=subject');
    assert.equal(ov.status, 200);
    assert.equal(ov.data.mode, 'subject');
    assert.equal(ov.data.sessionCount, 7);
    assert.equal(Object.keys(ov.data.sessionTimes).length, 7);
    assert.equal(ov.data.classes.length, 20);
    assert.equal(ov.data.teachers.length, 27);
    assert.equal(typeof ov.data.teachers[0].weeklyLoad, 'number');

    const cls = ov.data.classes.find((c) => c.id === 'cls_ukg');
    const otherCls = ov.data.classes.find((c) => c.id === 'cls_1a');
    const sub1 = ov.data.subjects[0];
    const sub2 = ov.data.subjects[1];
    const busySet = new Set(ov.data.allocations.filter((a) => a.session_number === 3).map((a) => a.teacher_emp_id));
    const freeTeachers = ov.data.teachers.filter((t) => !busySet.has(t.emp_id));
    const t1 = freeTeachers[0];
    const t2 = freeTeachers[1];
    assert.ok(cls && otherCls && sub1 && sub2 && t1 && t2);

    // Session 8 must now be rejected (7 sessions max)
    const badSess = await admin.req('/api/academic/allocate-batch', {
      method: 'POST',
      body: { sessionNumber: 8, pattern: 'ALL', day: 'MON', classId: cls.id, subjectId: sub1.id, teacherEmpId: t1.emp_id, replaceExisting: true }
    });
    assert.equal(badSess.status, 400);

    // Allocate ALL (MON-SAT) in Session 3 for UKG
    const allocAll = await admin.req('/api/academic/allocate-batch', {
      method: 'POST',
      body: { sessionNumber: 3, pattern: 'ALL', day: 'MON', classId: cls.id, subjectId: sub1.id, teacherEmpId: t1.emp_id, replaceExisting: true }
    });
    assert.equal(allocAll.status, 201);
    assert.deepEqual(allocAll.data.days, ['MON-SAT']);

    // Replace TS (THU-SAT) with t2 -> must auto-split MON-SAT keeping MON,TUE,WED on t1
    const allocTS = await admin.req('/api/academic/allocate-batch', {
      method: 'POST',
      body: { sessionNumber: 3, pattern: 'TS', day: 'THU', classId: cls.id, subjectId: sub2.id, teacherEmpId: t2.emp_id, replaceExisting: true }
    });
    assert.equal(allocTS.status, 201);
    assert.deepEqual(allocTS.data.days, ['THU', 'FRI', 'SAT']);

    const afterSplit = await admin.req('/api/academic/overview?mode=class&targetId=' + cls.id);
    const ukgS3 = afterSplit.data.allocations.filter((a) => a.class_id === cls.id && a.session_number === 3);
    assert.equal(ukgS3.length, 6);
    assert.equal(ukgS3.filter((a) => a.teacher_emp_id === t1.emp_id).length, 3);
    assert.equal(ukgS3.filter((a) => a.teacher_emp_id === t2.emp_id).length, 3);

    // Attempting to double-book t2 on FRI in another class must fail 409
    const conflictFri = await admin.req('/api/academic/allocate-batch', {
      method: 'POST',
      body: { sessionNumber: 3, pattern: 'SINGLE', day: 'FRI', classId: otherCls.id, subjectId: sub2.id, teacherEmpId: t2.emp_id, replaceExisting: true }
    });
    assert.equal(conflictFri.status, 409);

    // Clear just MW for UKG Session 3 -> TS rows for t2 must remain intact
    const clearMW = await admin.req('/api/academic/unassign-batch', {
      method: 'POST',
      body: { classId: cls.id, sessionNumber: 3, pattern: 'MW', day: 'MON' }
    });
    assert.equal(clearMW.status, 200);
    const afterClear = await admin.req('/api/academic/overview?mode=class&targetId=' + cls.id);
    const remaining = afterClear.data.allocations.filter((a) => a.class_id === cls.id && a.session_number === 3);
    assert.equal(remaining.length, 3);
    assert.ok(remaining.every((a) => a.teacher_emp_id === t2.emp_id));
  } finally {
    await env.cleanup();
  }
});

test('Classes, Subjects, Rooms & Sessions Setup: CRUD, Room No.7 = Class 2-A sync, Class Teacher conflict lock, Subject mapping, Dynamic Session durations, RBAC', async () => {
  const env = await startTestServer();
  try {
    const admin = new ClientJar(env.baseUrl);
    const setupRes = await admin.req('/api/auth/setup', {
      method: 'POST',
      body: {
        schoolName: 'Setup Test Academy',
        name: 'Principal Setup',
        empId: 'EMP-1001',
        email: 'principal@setup.test',
        password: 'StrongSetupPassword!1'
      }
    });
    assert.equal(setupRes.status, 201);

    // Activate Staff 2 (academic.view=true, academic.edit=false) and Teacher 1
    const staffInv = await admin.req('/api/users/usr_staff2/invite', { method: 'POST', body: {} });
    const staffViewOnly = new ClientJar(env.baseUrl);
    assert.equal((await staffViewOnly.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-102', inviteCode: staffInv.data.oneTimeInviteCode, newPassword: 'StaffPassword!123' }
    })).status, 200);

    const tInv = await admin.req('/api/users/usr_teacher_1/invite', { method: 'POST', body: {} });
    const teacher = new ClientJar(env.baseUrl);
    assert.equal((await teacher.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-201', inviteCode: tInv.data.oneTimeInviteCode, newPassword: 'TeacherPassword!123' }
    })).status, 200);

    // 1. RBAC checks on /academics-setup.html and /api/setup/*
    assert.equal((await admin.req('/academics-setup.html')).status, 200);
    assert.equal((await staffViewOnly.req('/academics-setup.html')).status, 200);
    assert.equal((await teacher.req('/academics-setup.html')).status, 302);
    assert.equal((await teacher.req('/api/setup/overview')).status, 403);
    assert.equal((await staffViewOnly.req('/api/setup/overview')).status, 200);
    assert.equal((await staffViewOnly.req('/api/setup/rooms', {
      method: 'POST',
      body: { roomNumber: '999' }
    })).status, 403);

    // 2. Overview returns backfilled rooms, classes, subjects, default class-subject mappings & 7 default sessions
    const ov = await admin.req('/api/setup/overview');
    assert.equal(ov.status, 200);
    assert.equal(ov.data.classes.length, 20);
    assert.ok(ov.data.rooms.length >= 20);
    assert.equal(ov.data.sessions.sessionCount, 7);
    assert.ok(ov.data.classes.every((c) => c.subjectCount > 0));

    // 3. Create Room No. 7 and assign to Class 2-A (cls_2a), verify room conflict lock & sync to classes/students
    const roomCreate = await admin.req('/api/setup/rooms', {
      method: 'POST',
      body: {
        roomNumber: '7',
        name: 'Ground East Classroom',
        building: 'Primary Block',
        floor: 'Ground Floor',
        capacity: 35,
        roomType: 'Classroom',
        assignClassId: 'cls_2a',
        replaceExisting: true
      }
    });
    assert.equal(roomCreate.status, 201);

    // Trying to assign Room 7 to Class 2-B without replaceExisting must fail 409
    const roomConflict = await admin.req('/api/setup/classes/cls_2b/room', {
      method: 'PUT',
      body: { roomId: roomCreate.data.id, replaceExisting: false }
    });
    assert.equal(roomConflict.status, 409);

    const studentsRes = await admin.req('/api/students');
    const cls2aFromStudents = studentsRes.data.classes.find((c) => c.id === 'cls_2a');
    assert.ok(cls2aFromStudents.room.includes('Room 7'));

    // 4. Create new class, edit it, assign class teacher (conflict lock + transfer), delete when empty
    const newCls = await admin.req('/api/setup/classes', {
      method: 'POST',
      body: { name: 'Class 12', section: 'B', sortOrder: 21 }
    });
    assert.equal(newCls.status, 201);

    // Delete class with students (cls_2a) must fail 409
    assert.equal((await admin.req('/api/setup/classes/cls_2a', { method: 'DELETE' })).status, 409);

    // Assigning EMP-201 (already CT of Nursery) without replaceExisting must fail 409
    assert.equal((await admin.req(`/api/setup/classes/${newCls.data.id}/class-teacher`, {
      method: 'PUT',
      body: { teacherEmpId: 'EMP-201', replaceExisting: false }
    })).status, 409);

    // With replaceExisting=true it transfers cleanly
    assert.equal((await admin.req(`/api/setup/classes/${newCls.data.id}/class-teacher`, {
      method: 'PUT',
      body: { teacherEmpId: 'EMP-201', replaceExisting: true }
    })).status, 200);

    // 5. Create custom subject, assign to Class 2-A & reverse-map to new class
    const newSub = await admin.req('/api/setup/subjects', {
      method: 'POST',
      body: { name: 'Robotics', code: 'ROBO', category: 'Lab', description: 'STEM Robotics Lab' }
    });
    assert.equal(newSub.status, 201);

    const mapRes = await admin.req(`/api/setup/classes/cls_2a/subjects`, {
      method: 'PUT',
      body: {
        subjects: [
          { subjectId: 'sub_eng', periodsPerWeek: 6 },
          { subjectId: 'sub_math', periodsPerWeek: 6 },
          { subjectId: newSub.data.id, periodsPerWeek: 2, defaultTeacherEmpId: 'EMP-224' }
        ]
      }
    });
    assert.equal(mapRes.status, 200);
    assert.equal(mapRes.data.subjectCount, 3);

    const ovAfterMap = await admin.req('/api/setup/overview');
    const cls2a = ovAfterMap.data.classes.find((c) => c.id === 'cls_2a');
    assert.equal(cls2a.subjectCount, 3);
    assert.equal(cls2a.totalWeeklyPeriods, 14);

    // Academic overview exposes classSubjects mapping for the slot editor
    const acOv = await admin.req('/api/academic/overview?mode=class');
    assert.ok(acOv.data.classSubjects.cls_2a.includes(newSub.data.id));

    // Delete empty class & unreferenced subject succeed
    assert.equal((await admin.req(`/api/setup/classes/${newCls.data.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await admin.req(`/api/setup/subjects/${newSub.data.id}`, { method: 'DELETE' })).status, 200);

    // 6. Room delete guard: deleting Room 7 while assigned to Class 2-A fails 409, unassign=1 succeeds and clears cls_2a.room
    assert.equal((await admin.req(`/api/setup/rooms/${roomCreate.data.id}`, { method: 'DELETE' })).status, 409);
    assert.equal((await admin.req(`/api/setup/rooms/${roomCreate.data.id}?unassign=1`, { method: 'DELETE' })).status, 200);

    // 7. Auto-generate & save custom 8-session × 40-min schedule with breaks, verify academic/overview & timetable reflect it
    const genRes = await admin.req('/api/setup/sessions/auto-generate', {
      method: 'POST',
      body: {
        startTime: '08:00',
        periodMinutes: 40,
        periodCount: 8,
        breaks: [
          { afterSession: 3, durationMinutes: 15, label: 'Morning Break' },
          { afterSession: 5, durationMinutes: 30, label: 'Lunch' }
        ]
      }
    });
    assert.equal(genRes.status, 200);
    assert.equal(genRes.data.slots.length, 10);

    const saveSess = await admin.req('/api/setup/sessions', {
      method: 'PUT',
      body: { slots: genRes.data.slots }
    });
    assert.equal(saveSess.status, 200);
    assert.equal(saveSess.data.sessionCount, 8);
    assert.equal(saveSess.data.summary.totalTeachingMinutes, 320);

    const acAfterSess = await admin.req('/api/academic/overview?mode=class');
    assert.equal(acAfterSess.data.sessionCount, 8);
    assert.equal(acAfterSess.data.sessionTimes[1], '08:00 – 08:40');
    assert.equal(acAfterSess.data.sessionDetails[1].duration_minutes, 40);
    assert.ok(acAfterSess.data.sessionTimes[8]);

    // Reducing sessions below existing allocated session number (6) must fail 409
    const shrinkRes = await admin.req('/api/setup/sessions', {
      method: 'PUT',
      body: {
        slots: [
          { slotType: 'teaching', label: 'Session 1', startTime: '08:00', durationMinutes: 60 }
        ]
      }
    });
    assert.equal(shrinkRes.status, 409);

    // Timetable API dynamically picks up the 8 sessions
    const ttRes = await admin.req('/api/timetable?mode=class');
    assert.equal(ttRes.status, 200);
    assert.equal(Object.keys(ttRes.data.sessionTimes).length, 8);
  } finally {
    await env.cleanup();
  }
});
