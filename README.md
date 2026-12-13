# VidyaOS — Role-Based, Offline-Capable School Management Web App

Built from **Batch 1 (5 Core Screens)** and **Batch 2 (5 Operational & Teacher Screens)** generated in Stitch (`School Management Web App (RBAC)`), paired with full backend business logic, SQLite persistence, offline PWA + IndexedDB auto-sync, Day & Night mode, and portfolio-grade security hardening.

## Implemented Screens (Batch 1 & Batch 2)
1. **Login, First-Run Setup & Account Activation** (`/login.html`)
2. **Principal (Admin) Command Dashboard** (`/dashboard.html`)
3. **Users, Roles & Custom Staff Permission Checkboxes Matrix** (`/roles.html`)
4. **Staff Fee Collection Counter & Student Lookup** (`/fees.html`)
5. **Teacher Daily Attendance & Class Workspace** (`/attendance.html`)
6. **Academic & Session Allocation Matrix (4-Way Conflict Lock)** (`/academic.html`)
7. **Principal Approval Queue & Immutable Audit Logs** (`/approvals.html`)
8. **Notices & Circulars Publisher** (`/notices.html`)
9. **Teacher Exam & Marks Entry Grid** (`/marks.html`)
10. **Teacher Homework & Study Material Uploader** (`/homework.html`)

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
