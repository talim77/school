# VidyaOS — Role-Based, Offline-Capable School Management Web App

Built from **all 20 Phase 1 Screens** (19 Stitch core screens + Classes, Subjects, Rooms & Sessions Setup), paired with full backend business logic, SQLite persistence, offline PWA + IndexedDB auto-sync, Day & Night mode, and portfolio-grade security hardening.

## Implemented Screens (All 20 Phase 1 Screens)
1. **Login, First-Run Setup & Account Activation** (`/login.html`)
2. **Notifications & Offline Sync Center** (`/notifications.html`)
3. **My Profile & Account Security** (`/profile.html`)
4. **Principal (Admin) Command Dashboard** (`/dashboard.html`)
5. **Users, Roles & Custom Staff Permission Checkboxes Matrix** (`/roles.html`)
6. **Classes, Subjects, Rooms & Sessions Setup** (`/academics-setup.html`)
7. **Academic & Session Allocation Matrix (4-Way Conflict Lock)** (`/academic.html`)
8. **Principal Approval Queue & Immutable Audit Logs** (`/approvals.html`)
9. **School Settings & System Modules** (`/settings.html`)
10. **Staff Operations Dashboard** (`/staff-dashboard.html`)
11. **Students Directory & New Admission Wizard** (`/students.html`)
12. **Teachers & Staff Directory** (`/directory.html`)
13. **Staff Fee Collection Counter & Student Lookup** (`/fees.html`)
14. **Timetable & Smart Substitution Manager** (`/timetable.html`)
15. **Notices & Circulars Publisher** (`/notices.html`)
16. **Teacher Workspace Dashboard** (`/teacher-dashboard.html`)
17. **Teacher Daily Attendance & Class Workspace** (`/attendance.html`)
18. **Teacher Exam & Marks Entry Grid** (`/marks.html`)
19. **Teacher Homework & Study Material Uploader** (`/homework.html`)
20. **Teacher My Timetable & Leave Requests** (`/teacher-timetable.html`)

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
