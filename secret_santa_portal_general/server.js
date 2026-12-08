'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');

const { createDatabase } = require('./src/db');
const { createAuthService } = require('./src/auth');
const { createApiRouter } = require('./src/routes');

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const MAX_BODY_BYTES = 64 * 1024; // 64 KB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function setSecurityHeaders(res, isSensitiveRoute) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data:",
      "connect-src 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ')
  );
  if (isSensitiveRoute) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  }
}

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Payload too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        const err = new Error('Invalid JSON');
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });

    req.on('error', reject);
  });
}

function serveStaticFile(res, filePath, isSensitive = false) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolved, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal server error');
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': mime };
    if (isSensitive) {
      headers['Cache-Control'] = 'no-store';
    } else if (ext === '.css' || ext === '.js') {
      headers['Cache-Control'] = 'public, max-age=300';
    }
    res.writeHead(200, headers);
    res.end(content);
  });
}

function createApp(options = {}) {
  const dbCtx = createDatabase(options);
  const auth = createAuthService(dbCtx, options);
  const api = createApiRouter(dbCtx, auth, options);

  async function requestHandler(req, res) {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = decodeURIComponent(reqUrl.pathname);

    const isSensitive =
      pathname.startsWith('/api/') || pathname.startsWith('/admin');
    setSecurityHeaders(res, isSensitive);

    if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : '{"ok":true}');
      return;
    }

    if (pathname.startsWith('/api/')) {
      await api.handleApiRequest(req, res, pathname, () => readJsonBody(req));
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    if (
      pathname === '/' ||
      pathname === '/index.html' ||
      pathname === '/user' ||
      pathname === '/user.html'
    ) {
      serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'), false);
      return;
    }

    if (pathname === '/admin' || pathname === '/admin.html') {
      serveStaticFile(res, path.join(PUBLIC_DIR, 'admin.html'), true);
      return;
    }

    const safeRel = pathname.replace(/^\/+/, '');
    serveStaticFile(res, path.join(PUBLIC_DIR, safeRel), false);
  }

  const server = http.createServer((req, res) => {
    requestHandler(req, res).catch((err) => {
      console.error('Unhandled HTTP error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal server error');
      }
    });
  });

  async function init() {
    await dbCtx.ensureReady();
  }

  function close() {
    return new Promise((resolve) => {
      server.close(async () => {
        await dbCtx.close();
        resolve();
      });
    });
  }

  return {
    server,
    requestHandler,
    dbCtx,
    auth,
    init,
    close,
  };
}

if (require.main === module) {
  (async () => {
    const port = Number(process.env.PORT || 3000);
    const host = process.env.HOST || '0.0.0.0';
    const app = createApp();
    await app.init();

    const headCode = await app.auth.getHeadInviteCode();
    const subCode = await app.auth.getInviteCode();
    const seats = await app.auth.getSeatSummary();
    const revealSecret = app.dbCtx.getInitialPairingsSecret();

    app.server.listen(port, host, () => {
      console.log('\n=======================================================');
      console.log('  North Pole Secret Santa Portal is running!');
      console.log('=======================================================');
      console.log(`  User Page (shareable):     http://localhost:${port}/`);
      console.log(`  Admin Page (max 5):        http://localhost:${port}/admin`);
      console.log(`  Admin Seats Occupied:      ${seats.seatsUsed} / ${seats.maxAdmins}`);
      console.log(`  Head Admin Setup Code:     ${headCode}`);
      console.log(`  Sub-Admin Invite Code:     ${subCode}`);
      if (revealSecret) {
        console.log('');
        console.log('\x1b[41;97m  [RED BOX] PAIRINGS SECRET REVEAL CODE (PRIVATE):  \x1b[0m');
        console.log(`\x1b[41;97m    >>>  ${revealSecret}  <<<                              \x1b[0m`);
      } else {
        console.log('  Pairings Secret Code:      (configured in database)');
      }
      console.log('  (Saved in data/admin-invite.txt & data/admin-codes-redbox.html)');
      console.log('=======================================================\n');
    });

    const handleSignal = () => {
      app.close().then(() => process.exit(0));
    };
    process.once('SIGTERM', handleSignal);
    process.once('SIGINT', handleSignal);
  })().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
} else {
  // Export a generic Node (req, res) request handler for programmatic or serverless adapters
  let defaultApp = null;
  function serverHandler(req, res) {
    if (!defaultApp) {
      defaultApp = createApp();
    }
    return defaultApp.requestHandler(req, res);
  }
  serverHandler.createApp = createApp;
  module.exports = serverHandler;
}
