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

test('Custom Staff permissions, one-time invite activation, immutable fee receipts, and Teacher row-level scoping', async () => {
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

    // Issue one-time invite code for seeded Staff (Anita Verma, usr_anita)
    const staffInv = await admin.req('/api/users/usr_anita/invite', { method: 'POST', body: {} });
    assert.equal(staffInv.status, 200);
    assert.ok(staffInv.data.oneTimeInviteCode);

    // Staff activates account with her own password
    const staff = new ClientJar(env.baseUrl);
    const actStaff = await staff.req('/api/auth/activate', {
      method: 'POST',
      body: {
        identifier: 'EMP-104',
        inviteCode: staffInv.data.oneTimeInviteCode,
        newPassword: 'AnitaPrivatePassword!9'
      }
    });
    assert.equal(actStaff.status, 200);
    assert.equal(actStaff.data.user.role, 'staff');

    // Staff CANNOT access Admin-only /api/users or /api/audit-logs
    const staffUsers = await staff.req('/api/users');
    assert.equal(staffUsers.status, 403);
    const staffAudit = await staff.req('/api/audit-logs');
    assert.equal(staffAudit.status, 403);

    // Staff CAN search students & collect fee for Aarav Patel (stu_8a_01)
    const searchRes = await staff.req('/api/students/search?q=2024-0814');
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.students[0].id, 'stu_8a_01');

    const collectRes = await staff.req('/api/fees/collect', {
      method: 'POST',
      body: {
        studentId: 'stu_8a_01',
        feeItemIds: ['fee_ap_lab', 'fee_ap_exm'],
        paymentMode: 'UPI',
        txnRef: 'UPI/99887766'
      }
    });
    assert.equal(collectRes.status, 201);
    assert.equal(collectRes.data.receipt.total_amount, 2000);

    // Issued fee receipt CANNOT be deleted (immutable)
    const delReceipt = await admin.req(`/api/fees/receipts/${collectRes.data.receipt.id}`, { method: 'DELETE' });
    assert.equal(delReceipt.status, 403);

    // Principal revokes Staff's fees.collect checkbox (and tries to pass audit.view: true which server must force false)
    const updatePerms = await admin.req('/api/users/usr_anita/permissions', {
      method: 'PUT',
      body: {
        permissions: {
          students: { view: true, create: true, edit: true, delete: false },
          fees: { view: true, collect: false, requestDiscount: true, voidReceipt: true },
          audit: { view: true, modifySettings: true }
        }
      }
    });
    assert.equal(updatePerms.status, 200);
    assert.equal(updatePerms.data.user.permissions.fees.voidReceipt, false);
    assert.equal(updatePerms.data.user.permissions.audit.view, false);

    // Staff collection must now be rejected (403 Forbidden)
    const blockedCollect = await staff.req('/api/fees/collect', {
      method: 'POST',
      body: { studentId: 'stu_8a_01', feeItemIds: ['fee_ap_late'], paymentMode: 'Cash' }
    });
    assert.equal(blockedCollect.status, 403);

    // Teacher onboarding & strict row-level class scoping (Rahul Sharma, usr_rahul -> assigned cls_8a, cls_8b, cls_9a)
    const teacherInv = await admin.req('/api/users/usr_rahul/invite', { method: 'POST', body: {} });
    const teacher = new ClientJar(env.baseUrl);
    await teacher.req('/api/auth/activate', {
      method: 'POST',
      body: {
        identifier: 'EMP-108',
        inviteCode: teacherInv.data.oneTimeInviteCode,
        newPassword: 'RahulTeacherPass#2026'
      }
    });

    // Teacher CANNOT view Fees or Principal Dashboard
    assert.equal((await teacher.req('/api/fees/receipts')).status, 403);
    assert.equal((await teacher.req('/api/dashboard/summary')).status, 403);

    // Teacher CANNOT access unassigned class cls_10a
    assert.equal((await teacher.req('/api/attendance/workspace?classId=cls_10a')).status, 403);

    // Teacher CAN access & save assigned class cls_8a
    const ws = await teacher.req('/api/attendance/workspace?classId=cls_8a');
    assert.equal(ws.status, 200);
    assert.ok(ws.data.workspace.roster.length > 0);

    // Past-date attendance save must be locked (423) until Principal approves unlock
    const pastDate = '10/12/2026';
    const lockedSave = await teacher.req('/api/attendance/save', {
      method: 'POST',
      body: {
        classId: 'cls_8a',
        date: pastDate,
        entries: [{ studentId: 'stu_8a_01', status: 'Present', remark: '' }]
      }
    });
    assert.equal(lockedSave.status, 423);

    const unlockReq = await teacher.req('/api/attendance/unlock-request', {
      method: 'POST',
      body: { classId: 'cls_8a', date: pastDate, reason: 'Medical note received' }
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
          classId: 'cls_8a',
          date: pastDate,
          deviceId: 'D1',
          entries: [{ studentId: 'stu_8a_01', status: 'Present', remark: 'Unlocked' }]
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

    // Assign Teacher EMP-108 (Rahul) to Class 5-A Math in Session 2
    const ok1 = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_5a', subjectId: 'sub_math', teacherEmpId: 'EMP-108' }
    });
    assert.equal(ok1.status, 201);

    // Double-booking EMP-108 in Session 2 for Class 6-B must fail with 409 Conflict
    const conflictTeacher = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_6b', subjectId: 'sub_sci', teacherEmpId: 'EMP-108' }
    });
    assert.equal(conflictTeacher.status, 409);
    assert.equal(conflictTeacher.data.conflictType, 'TEACHER_BUSY');

    // Double-booking Class 5-A in Session 2 with another teacher must fail with 409 Conflict
    const conflictClass = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_5a', subjectId: 'sub_eng', teacherEmpId: 'EMP-115' }
    });
    assert.equal(conflictClass.status, 409);
    assert.equal(conflictClass.data.conflictType, 'CLASS_BUSY');

    // Assigning EMP-108 in Session 3 succeeds cleanly
    const okSession3 = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 3, classId: 'cls_6b', subjectId: 'sub_math', teacherEmpId: 'EMP-108' }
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

    // Search URLs are prefixed with /school
    const searchRes = await admin.req('/school/api/search?q=2024-0814');
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.data.results[0].url.startsWith('/school/fees.html?adm='));

    // All Batch 2 pages & JS load under /school/ with strict CSP
    for (const page of ['/school/academic.html', '/school/approvals.html', '/school/notices.html', '/school/marks.html', '/school/homework.html']) {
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

    // Activate Staff Anita (has notices.publish=true) and Meera (notices.publish=false, academic.view=true, academic.edit=false)
    const meeraInv = await admin.req('/api/users/usr_meera/invite', { method: 'POST', body: {} });
    const meera = new ClientJar(env.baseUrl);
    await meera.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-112', inviteCode: meeraInv.data.oneTimeInviteCode, newPassword: 'MeeraPassword#2026' }
    });

    // Activate Teacher Rahul (assigned cls_8a, cls_8b, cls_9a; NOT cls_10a)
    const rahulInv = await admin.req('/api/users/usr_rahul/invite', { method: 'POST', body: {} });
    const teacher = new ClientJar(env.baseUrl);
    await teacher.req('/api/auth/activate', {
      method: 'POST',
      body: { identifier: 'EMP-108', inviteCode: rahulInv.data.oneTimeInviteCode, newPassword: 'RahulPassword#2026' }
    });

    // 1. Academic Matrix: Meera (academic.view=true, edit=false) can GET, gets 403 on POST/DELETE; Admin can DELETE
    assert.equal((await meera.req('/api/academic/session-matrix?session=2')).status, 200);
    assert.equal((await meera.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_5a', subjectId: 'sub_math', teacherEmpId: 'EMP-108' }
    })).status, 403);
    assert.equal((await teacher.req('/api/academic/session-matrix?session=2')).status, 403);

    const allocOk = await admin.req('/api/academic/allocate', {
      method: 'POST',
      body: { sessionNumber: 2, classId: 'cls_5a', subjectId: 'sub_math', teacherEmpId: 'EMP-108' }
    });
    assert.equal(allocOk.status, 201);
    const delAlloc = await admin.req(`/api/academic/allocate/${allocOk.data.id}`, { method: 'DELETE' });
    assert.equal(delAlloc.status, 200);

    // 2. Approvals Queue: strictly Principal-only
    assert.equal((await meera.req('/api/approvals')).status, 403);
    assert.equal((await teacher.req('/api/approvals')).status, 403);
    const adminApprovals = await admin.req('/api/approvals?status=Pending');
    assert.equal(adminApprovals.status, 200);
    assert.ok(adminApprovals.data.pendingCount >= 3);

    // 3. Notices: Meera lacks notices.publish -> 403 on POST; Teacher only sees teacher-scoped circulars
    assert.equal((await meera.req('/api/notices', {
      method: 'POST',
      body: { title: 'Test Notice', body: 'Unauthorized test body', audiences: ['All Teachers'] }
    })).status, 403);

    const adminPostNotice = await admin.req('/api/notices', {
      method: 'POST',
      body: {
        title: 'Staff Only Payroll Circular',
        body: 'Payroll verification closes Friday.',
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
    assert.equal((await teacher.req('/api/marks?classId=cls_10a')).status, 403);
    assert.equal((await meera.req('/api/marks?classId=cls_8a')).status, 403);

    const marks8b = await teacher.req('/api/marks?classId=cls_8b&subjectId=sub_math&term=Mid-Term');
    assert.equal(marks8b.status, 200);
    const roster8b = marks8b.data.workspace.roster;
    assert.ok(roster8b.length > 0);

    // Out-of-range theory marks (>80) must be rejected with 400
    const badMarks = await teacher.req('/api/marks/save', {
      method: 'POST',
      body: {
        classId: 'cls_8b',
        subjectId: 'sub_math',
        term: 'Mid-Term',
        entries: [{ studentId: roster8b[0].studentId, theoryMarks: 95, practicalMarks: 15, isAbsent: false }]
      }
    });
    assert.equal(badMarks.status, 400);

    // Save valid marks for all students in cls_8b & submit for Principal publish
    const validEntries = roster8b.map((s) => ({
      studentId: s.studentId,
      theoryMarks: 70,
      practicalMarks: 18,
      isAbsent: false,
      remark: 'Good'
    }));
    const submitMarks = await teacher.req('/api/marks/submit', {
      method: 'POST',
      body: { classId: 'cls_8b', subjectId: 'sub_math', term: 'Mid-Term', entries: validEntries }
    });
    assert.equal(submitMarks.status, 200);
    assert.equal(submitMarks.data.workflowStatus, 'Submitted');

    // Principal approves the marks_publish request -> Published & locked (423) for Teacher
    const pendingList = await admin.req('/api/approvals?status=Pending');
    const marksReq = pendingList.data.approvals.find((a) => a.type === 'marks_publish');
    assert.ok(marksReq);
    const pubDec = await admin.req(`/api/approvals/${marksReq.id}/decision`, {
      method: 'POST',
      body: { decision: 'Approved' }
    });
    assert.equal(pubDec.status, 200);

    const lockedMarks = await teacher.req('/api/marks/save', {
      method: 'POST',
      body: { classId: 'cls_8b', subjectId: 'sub_math', term: 'Mid-Term', entries: validEntries }
    });
    assert.equal(lockedMarks.status, 423);

    // 5. Homework & Uploader: Class scoping + Magic-byte validation + Secure download
    assert.equal((await teacher.req('/api/homework?classId=cls_10a')).status, 403);
    const spoofedPdf = await teacher.req('/api/homework', {
      method: 'POST',
      body: {
        classId: 'cls_8a',
        subjectId: 'sub_math',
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
        classId: 'cls_8a',
        subjectId: 'sub_math',
        assignmentType: 'Chapter Notes / PDF',
        title: 'Trigonometry Notes',
        dueDate: '29/12/2026',
        instructions: 'Read chapter 8 notes.',
        attachment: { fileName: 'trig_notes.pdf', base64Data: realPdfB64 }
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
