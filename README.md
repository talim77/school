# VidyaOS — Role-Based, Offline-Capable School Management Web App

Built from **all 19 Phase 1 Screens** in Stitch (`School Management Web App (RBAC)`), paired with full backend business logic, SQLite persistence, offline PWA + IndexedDB auto-sync, Day & Night mode, and portfolio-grade security hardening.

## Implemented Screens (All 19 Phase 1 Screens)
1. **Login, First-Run Setup & Account Activation** (`/login.html`)
2. **Notifications & Offline Sync Center** (`/notifications.html`)
3. **My Profile & Account Security** (`/profile.html`)
4. **Principal (Admin) Command Dashboard** (`/dashboard.html`)
5. **Users, Roles & Custom Staff Permission Checkboxes Matrix** (`/roles.html`)
6. **Academic & Session Allocation Matrix (4-Way Conflict Lock)** (`/academic.html`)
7. **Principal Approval Queue & Immutable Audit Logs** (`/approvals.html`)
8. **School Settings & System Modules** (`/settings.html`)
9. **Staff Operations Dashboard** (`/staff-dashboard.html`)
10. **Students Directory & New Admission Wizard** (`/students.html`)
11. **Teachers & Staff Directory** (`/directory.html`)
12. **Staff Fee Collection Counter & Student Lookup** (`/fees.html`)
13. **Timetable & Smart Substitution Manager** (`/timetable.html`)
14. **Notices & Circulars Publisher** (`/notices.html`)
15. **Teacher Workspace Dashboard** (`/teacher-dashboard.html`)
16. **Teacher Daily Attendance & Class Workspace** (`/attendance.html`)
17. **Teacher Exam & Marks Entry Grid** (`/marks.html`)
18. **Teacher Homework & Study Material Uploader** (`/homework.html`)
19. **Teacher My Timetable & Leave Requests** (`/teacher-timetable.html`)

## Run Locally
```bash
npm install
npm run build:css
npm start
```
By default `server.js` hosts the app on `http://localhost/school` (port `80`, base path `/school`, bound to `127.0.0.1` and `::1`). You can override `PORT` and `BASE_PATH` via environment variables.

On Windows, [scripts/start-hidden.vbs](scripts/start-hidden.vbs) runs the server silently in the background via the `VidyaOS-School-Server` Task Scheduler task (auto-starts at user logon).

On first visit to `http://localhost/school`, complete the **First-Time Principal Setup** (no default passwords are shipped in source code).

## Run Automated Tests
```bash
npm test
```
