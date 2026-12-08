'use strict';

const crypto = require('node:crypto');
const { hashSecret, verifySecret } = require('./db');

const MAX_ADMINS = 5;
const SESSION_COOKIE_NAME = 'santa_admin_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const REVEAL_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

class AuthError extends Error {
  constructor(message, statusCode = 400, code = 'AUTH_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function timingSafeMatch(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (_) {
      cookies[key] = val;
    }
  }
  return cookies;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function createAuthService(dbCtx, options = {}) {
  const {
    ensureReady,
    get,
    all,
    run,
    withTransaction,
    generateModeratorInviteCode,
    setSetting,
    getAllSettings,
    writeInviteFile,
    logAudit,
  } = dbCtx;

  const disableBruteForceLock = Boolean(options.disableBruteForceLock);
  const failedAttempts = new Map();

  function getLockState(key) {
    if (disableBruteForceLock) return null;
    const entry = failedAttempts.get(key);
    if (!entry) return null;
    if (entry.lockedUntil && entry.lockedUntil > Date.now()) {
      return Math.ceil((entry.lockedUntil - Date.now()) / 1000);
    }
    if (entry.lockedUntil && entry.lockedUntil <= Date.now()) {
      failedAttempts.delete(key);
    }
    return null;
  }

  function recordFailedAttempt(key) {
    if (disableBruteForceLock) return;
    const now = Date.now();
    const existing = failedAttempts.get(key);
    if (!existing || now - existing.firstAt > LOCKOUT_WINDOW_MS) {
      failedAttempts.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
      return;
    }
    existing.count += 1;
    if (existing.count >= MAX_FAILED_ATTEMPTS) {
      existing.lockedUntil = now + LOCKOUT_WINDOW_MS;
    }
  }

  function clearFailedAttempts(key) {
    failedAttempts.delete(key);
  }

  async function purgeExpiredSessions(executor, nowIso) {
    await executor.run('DELETE FROM admin_sessions WHERE expires_at <= ?', [
      nowIso,
    ]);
  }

  async function createSessionForAdmin(tx, adminId, userAgent) {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

    await purgeExpiredSessions(tx, nowIso);

    // 1 active session per admin account => at most 5 active sessions total
    await tx.run('DELETE FROM admin_sessions WHERE admin_id = ?', [adminId]);

    const countRow = await tx.get('SELECT COUNT(*) AS count FROM admin_sessions');
    const activeSessions = Number(countRow?.count || 0);
    if (activeSessions >= MAX_ADMINS) {
      throw new AuthError(
        `Maximum of ${MAX_ADMINS} active admin sessions reached.`,
        403,
        'SESSION_LIMIT_REACHED'
      );
    }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(token);
    const csrfToken = crypto.randomBytes(24).toString('hex');
    const ua = String(userAgent || '').slice(0, 200);

    await tx.run(
      `INSERT INTO admin_sessions (
        admin_id, token_hash, csrf_token, revealed_until, user_agent, created_at, last_seen_at, expires_at
      ) VALUES (?, ?, ?, '', ?, ?, ?, ?)`,
      [adminId, tokenHash, csrfToken, ua, nowIso, nowIso, expiresIso]
    );

    return { token, csrfToken, expiresIso };
  }

  async function getSeatSummary(includeActiveSessions = true) {
    await ensureReady();
    const nowIso = new Date().toISOString();
    await purgeExpiredSessions({ run }, nowIso);
    const countRow = await get('SELECT COUNT(*) AS count FROM admins');
    const headRow = await get(
      "SELECT COUNT(*) AS count FROM admins WHERE role = 'head_admin'"
    );
    const count = Number(countRow?.count || 0);
    const headCount = Number(headRow?.count || 0);

    const summary = {
      maxAdmins: MAX_ADMINS,
      seatsUsed: count,
      seatsRemaining: Math.max(0, MAX_ADMINS - count),
      isFull: count >= MAX_ADMINS,
      headAdminExists: headCount > 0,
    };

    if (includeActiveSessions) {
      const sessRow = await get('SELECT COUNT(*) AS count FROM admin_sessions');
      summary.activeSessions = Number(sessRow?.count || 0);
    }

    return summary;
  }

  function validateAdminInputs({ name, email, password }) {
    const cleanName = String(name || '').trim();
    const cleanEmail = normalizeEmail(email);
    const rawPassword = String(password || '');

    if (cleanName.length < 2 || cleanName.length > 80) {
      throw new AuthError('Please enter a name between 2 and 80 characters.', 400);
    }
    if (!isValidEmail(cleanEmail) || cleanEmail.length > 160) {
      throw new AuthError('Please enter a valid email address.', 400);
    }
    if (rawPassword.length < 8 || rawPassword.length > 128) {
      throw new AuthError('Password must be at least 8 characters long.', 400);
    }
    return { cleanName, cleanEmail, rawPassword };
  }

  async function registerAdmin({
    name,
    email,
    password,
    inviteCode,
    userAgent,
    ipAddress = '',
  }) {
    await ensureReady();
    const { cleanName, cleanEmail, rawPassword } = validateAdminInputs({
      name,
      email,
      password,
    });
    const rawInvite = String(inviteCode || '').trim();
    if (!rawInvite) {
      throw new AuthError('Admin invite code is required.', 400);
    }

    const lockKey = `reg:${ipAddress}`;
    const lockedSec = getLockState(lockKey);
    if (lockedSec) {
      throw new AuthError(
        `Too many failed invite attempts. Try again in ${Math.ceil(lockedSec / 60)} minute(s).`,
        429,
        'RATE_LOCKED'
      );
    }

    return withTransaction(async (tx) => {
      const seatRow = await tx.get('SELECT COUNT(*) AS count FROM admins');
      const seatCount = Number(seatRow?.count || 0);

      if (seatCount >= MAX_ADMINS) {
        throw new AuthError(
          `Admin capacity reached (${MAX_ADMINS}/${MAX_ADMINS}). Only ${MAX_ADMINS} people max can access the admin page.`,
          403,
          'SEAT_LIMIT_REACHED'
        );
      }

      const headRow = await tx.get(
        "SELECT COUNT(*) AS count FROM admins WHERE role = 'head_admin'"
      );
      const headExists = Number(headRow?.count || 0) > 0;

      const settings = await getAllSettings(tx);
      if (headExists && settings.invite_registration_enabled !== '1') {
        throw new AuthError(
          'Sub-Admin self-registration is closed by the Head Admin. Ask the Head Admin to add your seat directly.',
          403,
          'REGISTRATION_DISABLED'
        );
      }

      const expectedInvite = headExists
        ? settings.moderator_invite_code || ''
        : settings.admin_invite_code || '';
      if (!expectedInvite || !timingSafeMatch(rawInvite, expectedInvite)) {
        recordFailedAttempt(lockKey);
        await logAudit(
          {
            actorName: cleanEmail,
            actorRole: 'guest',
            action: 'INVITE_FAILED',
            detail: headExists
              ? 'Invalid Sub-Admin invite code during seat claim'
              : 'Invalid Head Admin setup code during seat claim',
            ipAddress,
          },
          tx
        );
        throw new AuthError(
          headExists
            ? 'Invalid Sub-Admin invite code.'
            : 'Invalid Head Admin setup code.',
          403,
          'INVALID_INVITE'
        );
      }

      clearFailedAttempts(lockKey);

      const existing = await tx.get('SELECT id FROM admins WHERE email = ?', [
        cleanEmail,
      ]);
      if (existing) {
        throw new AuthError(
          'An admin account with this email already exists.',
          409,
          'DUPLICATE_EMAIL'
        );
      }

      const role = headExists ? 'moderator' : 'head_admin';
      const nowIso = new Date().toISOString();
      const passwordHash = hashSecret(rawPassword);

      const info = await tx.run(
        `INSERT INTO admins (name, email, password_hash, role, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
        [cleanName, cleanEmail, passwordHash, role, nowIso, nowIso]
      );

      const adminId = Number(info.lastInsertRowid);
      const session = await createSessionForAdmin(tx, adminId, userAgent);

      await logAudit(
        {
          actorAdminId: adminId,
          actorName: cleanName,
          actorRole: role,
          action: role === 'head_admin' ? 'HEAD_ADMIN_CLAIMED' : 'MODERATOR_JOINED',
          detail: `${cleanEmail} claimed Seat #${seatCount + 1}`,
          ipAddress,
        },
        tx
      );

      return {
        admin: {
          id: adminId,
          name: cleanName,
          email: cleanEmail,
          role,
          createdAt: nowIso,
          lastLoginAt: nowIso,
        },
        token: session.token,
        csrfToken: session.csrfToken,
      };
    });
  }

  async function createModeratorByHeadAdmin(
    actingAdmin,
    { name, email, password, ipAddress = '' }
  ) {
    await ensureReady();
    if (!actingAdmin || actingAdmin.role !== 'head_admin') {
      throw new AuthError(
        'Only the Head Admin can add sub-moderators.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    const { cleanName, cleanEmail, rawPassword } = validateAdminInputs({
      name,
      email,
      password,
    });

    return withTransaction(async (tx) => {
      const seatRow = await tx.get('SELECT COUNT(*) AS count FROM admins');
      const seatCount = Number(seatRow?.count || 0);

      if (seatCount >= MAX_ADMINS) {
        throw new AuthError(
          `All ${MAX_ADMINS} admin seats are occupied. Dismiss a sub-moderator first to free a slot.`,
          403,
          'SEAT_LIMIT_REACHED'
        );
      }

      const existing = await tx.get('SELECT id FROM admins WHERE email = ?', [
        cleanEmail,
      ]);
      if (existing) {
        throw new AuthError(
          'An admin account with this email already exists.',
          409,
          'DUPLICATE_EMAIL'
        );
      }

      const nowIso = new Date().toISOString();
      const passwordHash = hashSecret(rawPassword);
      const info = await tx.run(
        `INSERT INTO admins (name, email, password_hash, role, created_at, last_login_at)
         VALUES (?, ?, ?, 'moderator', ?, NULL) RETURNING id`,
        [cleanName, cleanEmail, passwordHash, nowIso]
      );

      await logAudit(
        {
          actorAdminId: actingAdmin.id,
          actorName: actingAdmin.name,
          actorRole: actingAdmin.role,
          action: 'MODERATOR_ADDED',
          detail: `Added sub-moderator ${cleanName} (${cleanEmail})`,
          ipAddress,
        },
        tx
      );

      return {
        id: Number(info.lastInsertRowid),
        name: cleanName,
        email: cleanEmail,
        role: 'moderator',
        createdAt: nowIso,
      };
    });
  }

  async function loginAdmin({ email, password, userAgent, ipAddress = '' }) {
    await ensureReady();
    const cleanEmail = normalizeEmail(email);
    const rawPassword = String(password || '');

    if (!cleanEmail || !rawPassword) {
      throw new AuthError('Email and password are required.', 400);
    }

    const emailLockKey = `login:${cleanEmail}`;
    const lockedSec = getLockState(emailLockKey);
    if (lockedSec) {
      throw new AuthError(
        `Too many failed login attempts for this account. Try again in ${Math.ceil(lockedSec / 60)} minute(s).`,
        429,
        'ACCOUNT_LOCKED'
      );
    }

    const admin = await get('SELECT * FROM admins WHERE email = ?', [cleanEmail]);

    if (!admin || !verifySecret(rawPassword, admin.password_hash)) {
      recordFailedAttempt(emailLockKey);
      await logAudit({
        actorName: cleanEmail,
        actorRole: 'unknown',
        action: 'LOGIN_FAILED',
        detail: 'Invalid email or password',
        ipAddress,
      });
      throw new AuthError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
    }

    clearFailedAttempts(emailLockKey);

    return withTransaction(async (tx) => {
      const nowIso = new Date().toISOString();
      await tx.run('UPDATE admins SET last_login_at = ? WHERE id = ?', [
        nowIso,
        admin.id,
      ]);
      const session = await createSessionForAdmin(tx, admin.id, userAgent);

      await logAudit(
        {
          actorAdminId: admin.id,
          actorName: admin.name,
          actorRole: admin.role,
          action: 'ADMIN_LOGIN',
          detail: `${admin.email} signed in`,
          ipAddress,
        },
        tx
      );

      return {
        admin: {
          id: admin.id,
          name: admin.name,
          email: admin.email,
          role: admin.role,
          createdAt: admin.created_at,
          lastLoginAt: nowIso,
        },
        token: session.token,
        csrfToken: session.csrfToken,
      };
    });
  }

  async function authenticateRequest(req) {
    await ensureReady();
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token || typeof token !== 'string' || token.length < 32) {
      return null;
    }

    const nowIso = new Date().toISOString();
    const tokenHash = sha256Hex(token);

    const row = await get(
      `SELECT
         s.id AS session_id,
         s.csrf_token,
         s.revealed_until,
         s.expires_at,
         a.id AS admin_id,
         a.name,
         a.email,
         a.role,
         a.created_at,
         a.last_login_at
       FROM admin_sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      [tokenHash, nowIso]
    );

    if (!row) {
      return null;
    }

    await run('UPDATE admin_sessions SET last_seen_at = ? WHERE id = ?', [
      nowIso,
      row.session_id,
    ]);

    return {
      sessionId: row.session_id,
      token,
      csrfToken: row.csrf_token,
      revealedUntil: row.revealed_until || '',
      admin: {
        id: row.admin_id,
        name: row.name,
        email: row.email,
        role: row.role,
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at,
      },
    };
  }

  function verifyCsrf(req, authCtx) {
    const headerToken = String(req.headers['x-csrf-token'] || '');
    if (!headerToken || !authCtx?.csrfToken) {
      return false;
    }
    return timingSafeMatch(headerToken, authCtx.csrfToken);
  }

  async function logoutByRequest(req, ipAddress = '') {
    const authCtx = await authenticateRequest(req);
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return;
    await run('DELETE FROM admin_sessions WHERE token_hash = ?', [
      sha256Hex(token),
    ]);
    if (authCtx) {
      await logAudit({
        actorAdminId: authCtx.admin.id,
        actorName: authCtx.admin.name,
        actorRole: authCtx.admin.role,
        action: 'ADMIN_LOGOUT',
        detail: `${authCtx.admin.email} signed out`,
        ipAddress,
      });
    }
  }

  async function listAdmins() {
    await ensureReady();
    const nowIso = new Date().toISOString();
    await purgeExpiredSessions({ run }, nowIso);

    const rows = await all(
      `SELECT
         a.id,
         a.name,
         a.email,
         a.role,
         a.created_at,
         a.last_login_at,
         s.last_seen_at AS active_last_seen_at
       FROM admins a
       LEFT JOIN admin_sessions s
         ON s.admin_id = a.id AND s.expires_at > ?
       ORDER BY CASE WHEN a.role = 'head_admin' THEN 0 ELSE 1 END, a.id ASC`,
      [nowIso]
    );

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      role: r.role,
      createdAt: r.created_at,
      lastLoginAt: r.last_login_at,
      isOnline: Boolean(r.active_last_seen_at),
      lastSeenAt: r.active_last_seen_at || r.last_login_at,
    }));
  }

  async function revokeAdminSeat(actingAdmin, targetAdminId, ipAddress = '') {
    await ensureReady();
    if (!actingAdmin || actingAdmin.role !== 'head_admin') {
      throw new AuthError(
        'Only the Head Admin can dismiss sub-moderators.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    const targetId = Number(targetAdminId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      throw new AuthError('Invalid admin ID.', 400);
    }
    if (targetId === actingAdmin.id) {
      throw new AuthError('You cannot dismiss your own Head Admin seat.', 400);
    }

    return withTransaction(async (tx) => {
      const target = await tx.get(
        'SELECT id, name, email, role FROM admins WHERE id = ?',
        [targetId]
      );
      if (!target) {
        throw new AuthError('Admin seat not found.', 404);
      }
      if (target.role === 'head_admin') {
        throw new AuthError('The Head Admin seat cannot be dismissed.', 403);
      }

      await tx.run('DELETE FROM admins WHERE id = ?', [targetId]);

      await logAudit(
        {
          actorAdminId: actingAdmin.id,
          actorName: actingAdmin.name,
          actorRole: actingAdmin.role,
          action: 'MODERATOR_DISMISSED',
          detail: `Dismissed ${target.name} (${target.email})`,
          ipAddress,
        },
        tx
      );

      return target;
    });
  }

  async function getHeadInviteCode() {
    await ensureReady();
    const row = await get(
      "SELECT value FROM settings WHERE key = 'admin_invite_code'"
    );
    return row ? row.value : '';
  }

  async function getInviteCode() {
    await ensureReady();
    const row = await get(
      "SELECT value FROM settings WHERE key = 'moderator_invite_code'"
    );
    return row ? row.value : '';
  }

  async function rotateInviteCode(actingAdmin, ipAddress = '') {
    await ensureReady();
    if (!actingAdmin || actingAdmin.role !== 'head_admin') {
      throw new AuthError(
        'Only the Head Admin can rotate the Sub-Admin invite code.',
        403,
        'FORBIDDEN_ROLE'
      );
    }
    const nextCode = generateModeratorInviteCode();
    await setSetting('moderator_invite_code', nextCode);
    const headCode = await getHeadInviteCode();
    writeInviteFile(headCode, nextCode);

    await logAudit({
      actorAdminId: actingAdmin.id,
      actorName: actingAdmin.name,
      actorRole: actingAdmin.role,
      action: 'SUB_INVITE_ROTATED',
      detail: 'Generated a new Sub-Admin invite code',
      ipAddress,
    });
    return nextCode;
  }

  async function verifyPairingsRevealSecret(
    actingAdmin,
    sessionId,
    secretCode,
    ipAddress = ''
  ) {
    await ensureReady();
    if (!actingAdmin || actingAdmin.role !== 'head_admin') {
      throw new AuthError(
        'Only the main Head Admin can unlock and view assigned Secret Santa pairs.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    const rawCode = String(secretCode || '').trim();
    if (!rawCode) {
      throw new AuthError('Please enter your Secret Reveal Code.', 400);
    }

    const lockKey = `reveal:${actingAdmin.id}`;
    const lockedSec = getLockState(lockKey);
    if (lockedSec) {
      throw new AuthError(
        `Too many wrong secret code attempts. Try again in ${Math.ceil(lockedSec / 60)} minute(s).`,
        429,
        'SECRET_CODE_LOCKED'
      );
    }

    const row = await get(
      "SELECT value FROM settings WHERE key = 'pairings_secret_hash'"
    );
    if (!row || !verifySecret(rawCode, row.value)) {
      recordFailedAttempt(lockKey);
      await logAudit({
        actorAdminId: actingAdmin.id,
        actorName: actingAdmin.name,
        actorRole: actingAdmin.role,
        action: 'PAIRINGS_REVEAL_FAILED',
        detail: 'Incorrect secret reveal code entered',
        ipAddress,
      });
      throw new AuthError(
        'Incorrect Secret Reveal Code.',
        403,
        'INVALID_SECRET_CODE'
      );
    }

    clearFailedAttempts(lockKey);
    const revealedUntil = new Date(Date.now() + REVEAL_TTL_MS).toISOString();
    await run('UPDATE admin_sessions SET revealed_until = ? WHERE id = ?', [
      revealedUntil,
      sessionId,
    ]);

    await logAudit({
      actorAdminId: actingAdmin.id,
      actorName: actingAdmin.name,
      actorRole: actingAdmin.role,
      action: 'PAIRINGS_REVEALED',
      detail: 'Unlocked assigned pairs using secret code',
      ipAddress,
    });

    return { revealedUntil };
  }

  async function isPairingsRevealed(sessionId) {
    if (!sessionId) return false;
    const row = await get(
      'SELECT revealed_until FROM admin_sessions WHERE id = ?',
      [sessionId]
    );
    if (!row || !row.revealed_until) return false;
    return row.revealed_until > new Date().toISOString();
  }

  async function hidePairingsReveal(sessionId = null) {
    if (sessionId) {
      await run("UPDATE admin_sessions SET revealed_until = '' WHERE id = ?", [
        sessionId,
      ]);
    } else {
      await run("UPDATE admin_sessions SET revealed_until = ''");
    }
  }

  async function updatePairingsSecret(
    actingAdmin,
    { currentSecretCode, adminPassword, newSecretCode, ipAddress = '' }
  ) {
    await ensureReady();
    if (!actingAdmin || actingAdmin.role !== 'head_admin') {
      throw new AuthError(
        'Only the Head Admin can change the Secret Reveal Code.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    const nextCode = String(newSecretCode || '').trim();
    if (nextCode.length < 4 || nextCode.length > 80) {
      throw new AuthError(
        'New Secret Reveal Code must be between 4 and 80 characters.',
        400
      );
    }

    const adminRow = await get('SELECT password_hash FROM admins WHERE id = ?', [
      actingAdmin.id,
    ]);
    const secretRow = await get(
      "SELECT value FROM settings WHERE key = 'pairings_secret_hash'"
    );

    const verifiedByPassword =
      Boolean(adminPassword) &&
      adminRow &&
      verifySecret(String(adminPassword), adminRow.password_hash);
    const verifiedByCurrentCode =
      Boolean(currentSecretCode) &&
      secretRow &&
      verifySecret(String(currentSecretCode).trim(), secretRow.value);

    if (!verifiedByPassword && !verifiedByCurrentCode) {
      throw new AuthError(
        'Enter your current Secret Reveal Code or Head Admin password to change it.',
        403,
        'INVALID_VERIFICATION'
      );
    }

    await setSetting('pairings_secret_hash', hashSecret(nextCode));
    const headCode = await getHeadInviteCode();
    const subCode = await getInviteCode();
    writeInviteFile(headCode, subCode, nextCode);
    await hidePairingsReveal(null);

    await logAudit({
      actorAdminId: actingAdmin.id,
      actorName: actingAdmin.name,
      actorRole: actingAdmin.role,
      action: 'PAIRINGS_SECRET_UPDATED',
      detail: 'Changed the secret reveal code for pairings',
      ipAddress,
    });
  }

  function buildSessionCookie(token, req) {
    const isSecure =
      Boolean(req?.socket?.encrypted) ||
      req?.headers?.['x-forwarded-proto'] === 'https';
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    return [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Strict',
      'Path=/',
      `Max-Age=${maxAgeSec}`,
      isSecure ? 'Secure' : '',
    ]
      .filter(Boolean)
      .join('; ');
  }

  function buildClearSessionCookie() {
    return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
  }

  return {
    MAX_ADMINS,
    AuthError,
    getSeatSummary,
    registerAdmin,
    createModeratorByHeadAdmin,
    loginAdmin,
    authenticateRequest,
    verifyCsrf,
    logoutByRequest,
    listAdmins,
    revokeAdminSeat,
    getHeadInviteCode,
    getInviteCode,
    rotateInviteCode,
    verifyPairingsRevealSecret,
    isPairingsRevealed,
    hidePairingsReveal,
    updatePairingsSecret,
    buildSessionCookie,
    buildClearSessionCookie,
  };
}

module.exports = {
  MAX_ADMINS,
  AuthError,
  createAuthService,
};
