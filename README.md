# VidyaOS — Role-Based, Offline-Capable School Management Web App

Built from **Batch 1 (5 Core Screens)** generated in Stitch (`School Management Web App (RBAC)`), paired with full backend business logic, SQLite persistence, offline PWA + IndexedDB auto-sync, Day & Night mode, and portfolio-grade security hardening.

## Implemented Screens (Batch 1)
1. **Login, First-Run Setup & Account Activation** (`/login.html`)
2. **Principal (Admin) Command Dashboard** (`/dashboard.html`)
3. **Users, Roles & Custom Staff Permission Checkboxes Matrix** (`/roles.html`)
4. **Staff Fee Collection Counter & Student Lookup** (`/fees.html`)
5. **Teacher Daily Attendance & Class Workspace** (`/attendance.html`)

## Run Locally
```bash
npm install
npm run build:css
npm start
```
Open `http://127.0.0.1:3000`. On first visit, complete the **First-Time Principal Setup** (no default passwords are shipped in source code).

## Run Automated Tests
```bash
npm test
```
