'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { loadOrCreateHmacSecret } = require('./src/security/crypto');
const { applySecurityHeaders } = require('./src/security/headers');
const { RateLimiter } = require('./src/security/rateLimiter');
const { openDatabase } = require('./src/db/schema');
const { seedIfEmpty } = require('./src/db/seed');
const { resolveSession, verifyFetchMetadataAndOrigin } = require('./src/middleware/auth');
const { sendJson, getClientIp } = require('./src/routes/helpers');

const { handleAuthRoutes, getLandingRouteForUser } = require('./src/routes/authRoutes');
const { handleDashboardRoutes } = require('./src/routes/dashboardRoutes');
const { handleRolesRoutes } = require('./src/routes/rolesRoutes');
const { handleStudentsRoutes } = require('./src/routes/studentsRoutes');
const { handleFeesRoutes } = require('./src/routes/feesRoutes');
const { handleAttendanceRoutes } = require('./src/routes/attendanceRoutes');
const { handleAcademicRoutes } = require('./src/routes/academicRoutes');
const { handleNoticesRoutes } = require('./src/routes/noticesRoutes');
const { handleMarksRoutes } = require('./src/routes/marksRoutes');
const { handleHomeworkRoutes } = require('./src/routes/homeworkRoutes');
const { handleProfileRoutes } = require('./src/routes/profileRoutes');
const { handleSettingsRoutes } = require('./src/routes/settingsRoutes');
const { handleDirectoryRoutes } = require('./src/routes/directoryRoutes');
const { handleTimetableRoutes } = require('./src/routes/timetableRoutes');
const { handleNotificationsRoutes } = require('./src/routes/notificationsRoutes');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

const ROUTE_ALIASES = {
  '/login': 'login.html',
  '/dashboard': 'dashboard.html',
  '/roles': 'roles.html',
  '/students': 'students.html',
  '/fees': 'fees.html',
  '/attendance': 'attendance.html',
  '/academic': 'academic.html',
  '/approvals': 'approvals.html',
  '/notices': 'notices.html',
  '/marks': 'marks.html',
  '/homework': 'homework.html',
  '/profile': 'profile.html',
  '/settings': 'settings.html',
  '/staff-dashboard': 'staff-dashboard.html',
  '/directory': 'directory.html',
  '/timetable': 'timetable.html',
  '/teacher-dashboard': 'teacher-dashboard.html',
  '/teacher-timetable': 'teacher-timetable.html',
  '/notifications': 'notifications.html'
};

function normalizeBasePath(raw) {
  if (!raw) return '';
  const trimmed = String(raw).trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '';
  return trimmed.startsWith('/') ? trimmed : '/' + trimmed;
}

function createAppServer(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const dataDir = options.dataDir || path.join(rootDir, 'data');
  const publicDir = path.resolve(options.publicDir || path.join(rootDir, 'public'));
  const dbPath = options.dbPath || path.join(dataDir, 'vidyaos.db');
  const basePath = normalizeBasePath(
    options.basePath !== undefined ? options.basePath : (process.env.BASE_PATH || '')
  );
  const cookiePath = basePath || '/';
  const withBase = (p) => `${basePath}${p}`;

  const db = openDatabase(dbPath);
  seedIfEmpty(db);

  const hmacSecret = options.hmacSecret || loadOrCreateHmacSecret(dataDir);
  const rateLimiter = new RateLimiter();

  function serveStatic(req, res, pathname, session) {
    if (pathname === '/' || pathname === '/index.html') {
      const target = withBase(session ? getLandingRouteForUser(session.user) : '/login.html');
      res.writeHead(302, { Location: target });
      return res.end();
    }

    let mapped = ROUTE_ALIASES[pathname] || pathname;
    const safeRel = path.normalize(mapped).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
    let filePath = path.resolve(publicDir, safeRel);

    if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }

    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }

    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': mime };
    if (path.basename(filePath) === 'sw.js') {
      headers['Cache-Control'] = 'no-cache, max-age=0';
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  }

  async function requestHandler(req, res) {
    let urlObj;
    try {
      urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      applySecurityHeaders(req, res, { isApi: true });
      return sendJson(res, 400, { error: 'Invalid request URL' });
    }

    let rawPathname;
    try {
      rawPathname = decodeURIComponent(urlObj.pathname);
    } catch {
      applySecurityHeaders(req, res, { isApi: true });
      return sendJson(res, 400, { error: 'Malformed URL path' });
    }

    let pathname = rawPathname;
    if (basePath) {
      if (rawPathname === basePath) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          applySecurityHeaders(req, res);
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Method Not Allowed');
        }
        const session = resolveSession(req, db, hmacSecret);
        applySecurityHeaders(req, res);
        const target = withBase(session ? getLandingRouteForUser(session.user) : '/login.html');
        res.writeHead(302, { Location: target });
        return res.end();
      }
      if (!rawPathname.startsWith(basePath + '/')) {
        applySecurityHeaders(req, res);
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(`404 Not Found. VidyaOS is hosted at ${basePath}/`);
      }
      pathname = rawPathname.slice(basePath.length);
    }

    const isApi = pathname.startsWith('/api/');
    const isLogout = pathname === '/api/auth/logout';
    applySecurityHeaders(req, res, { isApi, isLogout });

    const session = resolveSession(req, db, hmacSecret);

    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Method Not Allowed');
      }
      return serveStatic(req, res, pathname, session);
    }

    if (!verifyFetchMetadataAndOrigin(req, res)) {
      return;
    }

    const rate = rateLimiter.checkApiRate(getClientIp(req));
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      return sendJson(res, 429, { error: 'Rate limit exceeded. Please slow down.' });
    }

    const ctx = { db, dataDir, hmacSecret, rateLimiter, session, basePath, cookiePath };

    try {
      const handlers = [
        handleAuthRoutes,
        handleDashboardRoutes,
        handleRolesRoutes,
        handleStudentsRoutes,
        handleFeesRoutes,
        handleAttendanceRoutes,
        handleAcademicRoutes,
        handleNoticesRoutes,
        handleMarksRoutes,
        handleHomeworkRoutes,
        handleProfileRoutes,
        handleSettingsRoutes,
        handleDirectoryRoutes,
        handleTimetableRoutes,
        handleNotificationsRoutes
      ];

      for (const handler of handlers) {
        const handled = await handler(req, res, pathname, ctx);
        if (handled || res.writableEnded || res.headersSent) return;
      }

      return sendJson(res, 404, { error: 'API endpoint not found' });
    } catch (err) {
      const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
      const safeMessage = status < 500 ? err.message : 'Internal server error';
      if (status >= 500) {
        console.error('[VidyaOS API Error]', err.message);
      }
      return sendJson(res, status, { error: safeMessage });
    }
  }

  const server = http.createServer(requestHandler);
  const extraServers = [];

  server.db = db;
  server.basePath = basePath;
  server.requestHandler = requestHandler;
  server.attachExtraServer = (s) => extraServers.push(s);
  server.closeAll = async () => {
    try { db.close(); } catch {}
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      ...extraServers.map((s) => new Promise((resolve) => s.close(resolve)))
    ]);
  };

  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 80;
  const basePath = process.env.BASE_PATH !== undefined ? process.env.BASE_PATH : '/school';
  const server = createAppServer({ basePath });
  const mountSuffix = server.basePath ? `${server.basePath}` : '';
  const portSuffix = port === 80 ? '' : `:${port}`;

  if (process.env.HOST) {
    const host = process.env.HOST;
    server.listen(port, host, () => {
      console.log(`VidyaOS School ERP server listening on http://${host}${portSuffix}${mountSuffix}`);
    });
  } else {
    server.listen(port, '127.0.0.1', () => {
      console.log(`VidyaOS School ERP server listening on http://localhost${portSuffix}${mountSuffix} (127.0.0.1)`);
    });
    const ipv6Server = http.createServer(server.requestHandler);
    ipv6Server.on('error', (err) => {
      console.warn(`[VidyaOS] IPv6 loopback (::1) listen skipped: ${err.code || err.message}`);
    });
    ipv6Server.listen(port, '::1', () => {
      server.attachExtraServer(ipv6Server);
      console.log(`VidyaOS School ERP server also listening on http://[::1]${portSuffix}${mountSuffix}`);
    });
  }
}

module.exports = { createAppServer, normalizeBasePath };
