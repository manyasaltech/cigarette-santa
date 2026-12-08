'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_SETTINGS = {
  event_title: 'North Pole Secret Santa 2026',
  gift_budget: '₹500 only',
  exchange_date: 'December 29, 2026',
  event_note:
    'Share your hobbies, wish list clues, and allergies below so your Secret Santa can pick something thoughtful. Your match remains strictly secret!',
  submissions_open: '1',
  draw_locked: '0',
  invite_registration_enabled: '1',
};

function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto
    .scryptSync(String(secret), salt, 64, { N: 16384, r: 8, p: 1 })
    .toString('hex');
  return `${salt}:${derived}`;
}

function verifySecret(secret, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const derivedBuf = crypto.scryptSync(String(secret), salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
  });
  if (expectedBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, derivedBuf);
}

function generateCodeWithPrefix(prefix, segments = 3) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = (len) => {
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += alphabet[crypto.randomInt(0, alphabet.length)];
    }
    return out;
  };
  const chunks = [];
  for (let i = 0; i < segments; i += 1) {
    chunks.push(part(4));
  }
  return `${prefix}-${chunks.join('-')}`;
}

function generateInviteCode() {
  return generateCodeWithPrefix('HEAD', 3);
}

function generateModeratorInviteCode() {
  return generateCodeWithPrefix('SUB', 3);
}

function generatePairingsSecretCode() {
  return generateCodeWithPrefix('REVEAL', 2);
}

function convertPlaceholders(sqlText) {
  let idx = 0;
  let out = '';
  let inSingleQuote = false;
  for (let i = 0; i < sqlText.length; i += 1) {
    const ch = sqlText[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sqlText[i + 1] === "'") {
        out += "'";
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (ch === '?' && !inSingleQuote) {
      idx += 1;
      out += `$${idx}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function splitSqlStatements(sqlText) {
  const statements = [];
  let current = '';
  let inSingleQuote = false;
  for (let i = 0; i < sqlText.length; i += 1) {
    const ch = sqlText[i];
    if (ch === "'") {
      current += ch;
      if (inSingleQuote && sqlText[i + 1] === "'") {
        current += "'";
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (ch === ';' && !inSingleQuote) {
      const trimmed = current.trim();
      if (trimmed) {
        statements.push(trimmed);
      }
      current = '';
    } else {
      current += ch;
    }
  }
  const trailing = current.trim();
  if (trailing) {
    statements.push(trailing);
  }
  return statements;
}

const SQLITE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'moderator',
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );

  CREATE TABLE IF NOT EXISTS admin_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    csrf_token TEXT NOT NULL DEFAULT '',
    revealed_until TEXT NOT NULL DEFAULT '',
    user_agent TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_code TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    preferred_name TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT '',
    interests_json TEXT NOT NULL DEFAULT '[]',
    extra_interests TEXT NOT NULL DEFAULT '',
    wishlist TEXT NOT NULL,
    dislikes_allergies TEXT NOT NULL DEFAULT '',
    vibe_style TEXT NOT NULL DEFAULT 'Surprise Me',
    shirt_size TEXT NOT NULL DEFAULT '',
    favorite_treat TEXT NOT NULL DEFAULT '',
    favorite_color TEXT NOT NULL DEFAULT '',
    avoid_pairing TEXT NOT NULL DEFAULT '',
    santa_note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'junk')),
    junk_reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS exclusions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    giver_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    blocked_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    UNIQUE(giver_entry_id, blocked_entry_id)
  );

  CREATE TABLE IF NOT EXISTS draws (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    created_by_name TEXT NOT NULL,
    participant_count INTEGER NOT NULL,
    avoid_mutual INTEGER NOT NULL DEFAULT 1,
    stale INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pairings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draw_id INTEGER NOT NULL REFERENCES draws(id) ON DELETE CASCADE,
    giver_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    receiver_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    ip_address TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_entries_status ON entries(status);
  CREATE INDEX IF NOT EXISTS idx_pairings_draw_id ON pairings(draw_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_admin_id ON admin_sessions(admin_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON admin_sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(id DESC);
`;

const POSTGRES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admins (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'moderator',
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );

  CREATE TABLE IF NOT EXISTS admin_sessions (
    id SERIAL PRIMARY KEY,
    admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    csrf_token TEXT NOT NULL DEFAULT '',
    revealed_until TEXT NOT NULL DEFAULT '',
    user_agent TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS entries (
    id SERIAL PRIMARY KEY,
    receipt_code TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    preferred_name TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT '',
    interests_json TEXT NOT NULL DEFAULT '[]',
    extra_interests TEXT NOT NULL DEFAULT '',
    wishlist TEXT NOT NULL,
    dislikes_allergies TEXT NOT NULL DEFAULT '',
    vibe_style TEXT NOT NULL DEFAULT 'Surprise Me',
    shirt_size TEXT NOT NULL DEFAULT '',
    favorite_treat TEXT NOT NULL DEFAULT '',
    favorite_color TEXT NOT NULL DEFAULT '',
    avoid_pairing TEXT NOT NULL DEFAULT '',
    santa_note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'junk')),
    junk_reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS exclusions (
    id SERIAL PRIMARY KEY,
    giver_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    blocked_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    UNIQUE(giver_entry_id, blocked_entry_id)
  );

  CREATE TABLE IF NOT EXISTS draws (
    id SERIAL PRIMARY KEY,
    created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    created_by_name TEXT NOT NULL,
    participant_count INTEGER NOT NULL,
    avoid_mutual INTEGER NOT NULL DEFAULT 1,
    stale INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pairings (
    id SERIAL PRIMARY KEY,
    draw_id INTEGER NOT NULL REFERENCES draws(id) ON DELETE CASCADE,
    giver_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    receiver_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id SERIAL PRIMARY KEY,
    actor_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    ip_address TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_entries_status ON entries(status);
  CREATE INDEX IF NOT EXISTS idx_pairings_draw_id ON pairings(draw_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_admin_id ON admin_sessions(admin_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON admin_sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(id DESC);
`;

function createSqliteBackend(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const rawDb = new DatabaseSync(dbPath);
  rawDb.exec('PRAGMA foreign_keys = ON;');
  if (!isMemory) {
    rawDb.exec('PRAGMA journal_mode = WAL;');
  }

  function makeExecutor() {
    return {
      async get(sqlText, params = []) {
        return rawDb.prepare(sqlText).get(...params);
      },
      async all(sqlText, params = []) {
        return rawDb.prepare(sqlText).all(...params);
      },
      async run(sqlText, params = []) {
        const stmt = rawDb.prepare(sqlText);
        if (/\bRETURNING\b/i.test(sqlText)) {
          const row = stmt.get(...params);
          return {
            changes: row ? 1 : 0,
            lastInsertRowid: row && row.id !== undefined ? Number(row.id) : null,
            row,
          };
        }
        const info = stmt.run(...params);
        return {
          changes: Number(info.changes || 0),
          lastInsertRowid:
            info.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null,
        };
      },
      async exec(sqlText) {
        rawDb.exec(sqlText);
      },
    };
  }

  const base = makeExecutor();

  return {
    dialect: 'sqlite',
    isMemory,
    ...base,
    async withTransaction(fn) {
      rawDb.exec('BEGIN IMMEDIATE;');
      try {
        const result = await fn(base);
        rawDb.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          rawDb.exec('ROLLBACK;');
        } catch (_) {
          // Ignore rollback errors
        }
        throw err;
      }
    },
    async close() {
      try {
        rawDb.close();
      } catch (_) {
        // Ignore close error
      }
    },
    rawDb,
  };
}

function createPostgresBackend(connectionString) {
  const { Pool, neonConfig } = require('@neondatabase/serverless');
  neonConfig.poolQueryViaFetch = true;
  if (typeof globalThis.WebSocket !== 'undefined') {
    neonConfig.webSocketConstructor = globalThis.WebSocket;
  }

  const pool = new Pool({ connectionString });

  function makeExecutor(clientOrPool) {
    return {
      async get(sqlText, params = []) {
        const res = await clientOrPool.query(convertPlaceholders(sqlText), params);
        return res.rows[0];
      },
      async all(sqlText, params = []) {
        const res = await clientOrPool.query(convertPlaceholders(sqlText), params);
        return res.rows;
      },
      async run(sqlText, params = []) {
        const res = await clientOrPool.query(convertPlaceholders(sqlText), params);
        const firstRow = res.rows && res.rows[0];
        return {
          changes: Number(res.rowCount || 0),
          lastInsertRowid:
            firstRow && firstRow.id !== undefined ? Number(firstRow.id) : null,
          row: firstRow,
        };
      },
      async exec(sqlText) {
        const statements = splitSqlStatements(sqlText);
        for (const stmt of statements) {
          await clientOrPool.query(stmt);
        }
      },
    };
  }

  const base = makeExecutor(pool);

  return {
    dialect: 'postgres',
    isMemory: false,
    ...base,
    async withTransaction(fn) {
      const client = await pool.connect();
      const tx = makeExecutor(client);
      try {
        await client.query('BEGIN;');
        await client.query('SELECT pg_advisory_xact_lock(772026);');
        const result = await fn(tx);
        await client.query('COMMIT;');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK;');
        } catch (_) {
          // Ignore rollback error
        }
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

function createDatabase(options = {}) {
  const pgUrl =
    options.pgUrl ||
    (!options.dbPath
      ? process.env.DATABASE_URL || process.env.POSTGRES_URL || ''
      : '');

  const usePostgres = Boolean(pgUrl && !options.forceSqlite);
  const isServerless = Boolean(
    process.env.NETLIFY ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.LAMBDA_TASK_ROOT
  );
  const dbPath =
    options.dbPath ||
    process.env.DB_PATH ||
    (isServerless
      ? path.join(os.tmpdir(), 'santa.db')
      : path.join(__dirname, '..', 'data', 'santa.db'));

  const backend = usePostgres
    ? createPostgresBackend(pgUrl)
    : createSqliteBackend(dbPath);

  let initPromise = null;
  let cachedInitialSecret = null;

  async function runInit() {
    if (backend.dialect === 'sqlite') {
      await backend.exec(SQLITE_SCHEMA);
      const sessionCols = await backend.all('PRAGMA table_info(admin_sessions)');
      if (!sessionCols.some((c) => c.name === 'csrf_token')) {
        await backend.exec(
          "ALTER TABLE admin_sessions ADD COLUMN csrf_token TEXT NOT NULL DEFAULT '';"
        );
      }
      if (!sessionCols.some((c) => c.name === 'revealed_until')) {
        await backend.exec(
          "ALTER TABLE admin_sessions ADD COLUMN revealed_until TEXT NOT NULL DEFAULT '';"
        );
      }
      await backend.exec("UPDATE admins SET role = 'head_admin' WHERE role = 'founder';");
      await backend.exec("UPDATE admins SET role = 'moderator' WHERE role = 'admin';");
    } else {
      await backend.exec(POSTGRES_SCHEMA);
      await backend.exec(
        "ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS revealed_until TEXT NOT NULL DEFAULT '';"
      );
    }

    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      await backend.run(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING',
        [key, value]
      );
    }

    const envHead = process.env.ADMIN_INVITE_CODE?.trim();
    const existingInvite = await backend.get(
      "SELECT value FROM settings WHERE key = 'admin_invite_code'"
    );
    let inviteCode;
    if (existingInvite && existingInvite.value) {
      inviteCode = existingInvite.value;
    } else {
      inviteCode = envHead || generateInviteCode();
      await backend.run(
        "INSERT INTO settings (key, value) VALUES ('admin_invite_code', ?) ON CONFLICT (key) DO NOTHING",
        [inviteCode]
      );
    }

    const envSub = process.env.SUB_ADMIN_INVITE_CODE?.trim();
    const existingModInvite = await backend.get(
      "SELECT value FROM settings WHERE key = 'moderator_invite_code'"
    );
    let moderatorInviteCode;
    if (existingModInvite && existingModInvite.value) {
      moderatorInviteCode = existingModInvite.value;
    } else {
      moderatorInviteCode = envSub || generateModeratorInviteCode();
      await backend.run(
        "INSERT INTO settings (key, value) VALUES ('moderator_invite_code', ?) ON CONFLICT (key) DO NOTHING",
        [moderatorInviteCode]
      );
    }

    const envSecret = process.env.PAIRINGS_SECRET_CODE?.trim();
    const existingSecretHash = await backend.get(
      "SELECT value FROM settings WHERE key = 'pairings_secret_hash'"
    );
    if (!existingSecretHash || !existingSecretHash.value) {
      cachedInitialSecret = envSecret || generatePairingsSecretCode();
      await backend.run(
        "INSERT INTO settings (key, value) VALUES ('pairings_secret_hash', ?) ON CONFLICT (key) DO NOTHING",
        [hashSecret(cachedInitialSecret)]
      );
    } else {
      cachedInitialSecret = envSecret || null;
    }

    writeInviteFile(inviteCode, moderatorInviteCode, cachedInitialSecret);
  }

  async function ensureReady() {
    if (!initPromise) {
      initPromise = runInit().catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    await initPromise;
  }

  function writeInviteFile(
    headCode,
    modCode,
    revealSecret = cachedInitialSecret
  ) {
    if (
      backend.dialect === 'postgres' ||
      backend.isMemory ||
      options.skipInviteFile ||
      isServerless
    ) {
      return;
    }
    const dir = path.dirname(dbPath);
    const inviteFilePath = path.join(dir, 'admin-invite.txt');
    const htmlFilePath = path.join(dir, 'admin-codes-redbox.html');

    const secretText =
      revealSecret ||
      '(CUSTOMIZED IN DB — OR CHANGE IN HEAD ADMIN EVENT SETTINGS)';
    const paddedSecret = `   ${secretText}   `;
    const boxWidth = Math.max(66, paddedSecret.length + 14);
    const border = '='.repeat(boxWidth);
    const padLine = (txt) => {
      const clean = String(txt);
      const spaces = Math.max(0, boxWidth - clean.length);
      return `| ${clean}${' '.repeat(spaces)} |`;
    };

    const redBoxTxt =
      `+${border}==+\n` +
      `${padLine('[!!!] RED BOX WARNING — PRIVATE SECRET REVEAL CODE [!!!]')}\n` +
      `${padLine('ONLY FOR MAIN HEAD ADMIN TO UNLOCK ASSIGNED PAIRS.')}\n` +
      `${padLine('DO NOT SHARE OR SHOW THIS BOX TO ANYONE ELSE!')}\n` +
      `${padLine('')}\n` +
      `${padLine(`   >>> ${secretText} <<<`)}\n` +
      `${padLine('')}\n` +
      `${padLine('Visual Red Box file: data/admin-codes-redbox.html')}\n` +
      `+${border}==+\n`;

    fs.writeFileSync(
      inviteFilePath,
      `North Pole Secret Santa - Admin & Sub-Admin Access Codes\n` +
        `========================================================\n` +
        `Head Admin Setup Code (Seat 1 ONLY):   ${headCode}\n` +
        `Sub-Admin Invite Code (Seats 2-5):     ${modCode}\n` +
        `Max Total Admins: 5 (1 Head Admin + up to 4 Sub-Admins)\n` +
        `Budget: ₹500 only | Exchange Date: December 29, 2026\n\n` +
        redBoxTxt,
      'utf8'
    );

    const escapeHtml = (s) =>
      String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    fs.writeFileSync(
      htmlFilePath,
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Secret Santa Codes (Private)</title></head>` +
        `<body style="font-family:system-ui,sans-serif;background:#091711;color:#f9f3e6;padding:32px;max-width:680px;margin:0 auto;">` +
        `<h1 style="margin-top:0;color:#f2d58a;">North Pole Secret Codes (Private)</h1>` +
        `<p><strong>Head Admin Setup Code (Seat 1):</strong> <code>${escapeHtml(headCode)}</code></p>` +
        `<p><strong>Sub-Admin Invite Code (Seats 2–5):</strong> <code>${escapeHtml(modCode)}</code></p>` +
        `<div style="margin-top:24px;padding:24px;border-radius:14px;background:#78101f;border:4px solid #ff4757;color:#ffffff;box-shadow:0 12px 32px rgba(255,71,87,0.3);">` +
        `<div style="font-size:13px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#ffd0d5;">Red Box Warning — Keep Strictly Private</div>` +
        `<h2 style="margin:8px 0 6px;">Pairings Secret Reveal Code</h2>` +
        `<div style="font-size:26px;font-weight:800;font-family:monospace;letter-spacing:0.08em;padding:12px 16px;background:#470710;border-radius:8px;border:1px solid #ff8793;display:inline-block;">${escapeHtml(secretText)}</div>` +
        `<p style="margin:12px 0 0;font-size:13px;color:#ffe2e5;">Only the Main Head Admin uses this code to unlock who got whom.</p>` +
        `</div></body></html>`,
      'utf8'
    );
  }

  async function getAllSettings(executor = backend) {
    const rows = await executor.all('SELECT key, value FROM settings');
    const result = {};
    for (const row of rows) {
      result[row.key] = row.value;
    }
    return result;
  }

  async function getPublicConfig() {
    await ensureReady();
    const s = await getAllSettings();
    return {
      eventTitle: s.event_title,
      giftBudget: s.gift_budget,
      exchangeDate: s.exchange_date,
      eventNote: s.event_note,
      submissionsOpen: s.submissions_open === '1',
    };
  }

  async function setSetting(key, value, executor = backend) {
    await executor.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
      [key, String(value)]
    );
  }

  async function logAudit(
    {
      actorAdminId = null,
      actorName = 'System',
      actorRole = 'system',
      action,
      detail = '',
      ipAddress = '',
    },
    executor = backend
  ) {
    await executor.run(
      `INSERT INTO audit_logs (
        actor_admin_id, actor_name, actor_role, action, detail, ip_address, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        actorAdminId,
        String(actorName).slice(0, 80),
        String(actorRole).slice(0, 30),
        String(action).slice(0, 60),
        String(detail).slice(0, 300),
        String(ipAddress).slice(0, 80),
        new Date().toISOString(),
      ]
    );
  }

  async function getAuditLogs(limit = 40) {
    const rows = await backend.all(
      `SELECT id, actor_name, actor_role, action, detail, ip_address, created_at
       FROM audit_logs
       ORDER BY id DESC
       LIMIT ?`,
      [limit]
    );
    return rows.map((r) => ({
      id: r.id,
      actorName: r.actor_name,
      actorRole: r.actor_role,
      action: r.action,
      detail: r.detail,
      ipAddress: r.ip_address,
      createdAt: r.created_at,
    }));
  }

  return {
    dialect: backend.dialect,
    dbPath,
    ensureReady,
    getInitialPairingsSecret: () => cachedInitialSecret,
    get: (...args) => backend.get(...args),
    all: (...args) => backend.all(...args),
    run: (...args) => backend.run(...args),
    exec: (...args) => backend.exec(...args),
    withTransaction: (fn) => backend.withTransaction(fn),
    close: () => backend.close(),
    getAllSettings,
    getPublicConfig,
    setSetting,
    generateInviteCode,
    generateModeratorInviteCode,
    writeInviteFile,
    logAudit,
    getAuditLogs,
  };
}

module.exports = {
  createDatabase,
  generateInviteCode,
  generateModeratorInviteCode,
  hashSecret,
  verifySecret,
};
