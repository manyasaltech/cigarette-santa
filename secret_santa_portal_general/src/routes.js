'use strict';

const {
  INTEREST_OPTIONS,
  VIBE_OPTIONS,
  ValidationError,
  generateReceiptCode,
  normalizeEntryInput,
  analyzeEntriesForFlags,
  generateSecretSantaPairings,
  buildPairingsCsv,
} = require('./santa');

function createRateLimiter(windowMs, maxHits) {
  const buckets = new Map();

  return function checkLimit(key) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const hits = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (hits.length >= maxHits) {
      return false;
    }
    hits.push(now);
    buckets.set(key, hits);

    if (buckets.size > 5000) {
      for (const [k, list] of buckets.entries()) {
        if (list.every((ts) => ts <= cutoff)) {
          buckets.delete(k);
        }
      }
    }
    return true;
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function isTrustedProxyPeer(req) {
  const addr = String(req.socket?.remoteAddress || '');
  if (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1') {
    return true;
  }
  const trustProxy =
    process.env.TRUST_PROXY === '1' ||
    process.env.TRUST_PROXY === 'true' ||
    Boolean(process.env.RENDER) ||
    Boolean(process.env.NETLIFY);
  if (!trustProxy) return false;
  const ipv4 = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  return (
    ipv4.startsWith('10.') ||
    ipv4.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ipv4) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ipv4) ||
    addr.startsWith('fc') ||
    addr.startsWith('fd')
  );
}

function getClientIp(req) {
  if (isTrustedProxyPeer(req)) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isSameOriginRequest(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin) return true;
  if (!host) return false;
  try {
    const originHost = new URL(origin).host;
    if (originHost === host) return true;
    if (isTrustedProxyPeer(req)) {
      const fwdHost = String(req.headers['x-forwarded-host'] || '')
        .split(',')[0]
        .trim();
      if (fwdHost && originHost === fwdHost) return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

function createApiRouter(dbCtx, auth, options = {}) {
  const {
    ensureReady,
    get,
    all,
    run,
    withTransaction,
    getAllSettings,
    getPublicConfig,
    setSetting,
    logAudit,
    getAuditLogs,
  } = dbCtx;

  const disableRateLimit = Boolean(options.disableRateLimit);
  const entryRateLimiter = createRateLimiter(15 * 60 * 1000, 30);
  const authRateLimiter = createRateLimiter(15 * 60 * 1000, 25);

  async function markLatestDrawStale(executor = { run }) {
    await executor.run(
      `UPDATE draws
       SET stale = 1
       WHERE id = (SELECT id FROM draws ORDER BY id DESC LIMIT 1)`
    );
  }

  async function insertEntryRecord(input) {
    const nowIso = new Date().toISOString();
    let receiptCode = generateReceiptCode();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const exists = await get('SELECT id FROM entries WHERE receipt_code = ?', [
        receiptCode,
      ]);
      if (!exists) break;
      receiptCode = generateReceiptCode();
    }

    return withTransaction(async (tx) => {
      const info = await tx.run(
        `INSERT INTO entries (
          receipt_code, full_name, preferred_name, contact, group_name,
          interests_json, extra_interests, wishlist, dislikes_allergies,
          vibe_style, shirt_size, favorite_treat, favorite_color,
          avoid_pairing, santa_note, status, junk_reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?) RETURNING id`,
        [
          receiptCode,
          input.fullName,
          input.preferredName,
          input.contact,
          input.groupName,
          JSON.stringify(input.interests),
          input.extraInterests,
          input.wishlist,
          input.dislikesAllergies,
          input.vibeStyle,
          input.shirtSize,
          input.favoriteTreat,
          input.favoriteColor,
          input.avoidPairing,
          input.santaNote,
          nowIso,
        ]
      );

      await markLatestDrawStale(tx);

      return {
        id: Number(info.lastInsertRowid),
        receiptCode,
        createdAt: nowIso,
      };
    });
  }

  async function getRichLatestDraw(entryById) {
    const drawRow = await get('SELECT * FROM draws ORDER BY id DESC LIMIT 1');
    if (!drawRow) return null;

    const pairRows = await all(
      'SELECT giver_entry_id, receiver_entry_id FROM pairings WHERE draw_id = ? ORDER BY id ASC',
      [drawRow.id]
    );

    const pairings = pairRows
      .map((pr) => {
        const giver = entryById.get(Number(pr.giver_entry_id));
        const receiver = entryById.get(Number(pr.receiver_entry_id));
        if (!giver || !receiver) return null;
        return { giver, receiver };
      })
      .filter(Boolean);

    return {
      id: Number(drawRow.id),
      createdByName: drawRow.created_by_name,
      participantCount: Number(drawRow.participant_count),
      avoidMutual: Number(drawRow.avoid_mutual) === 1,
      stale: Number(drawRow.stale) === 1,
      createdAt: drawRow.created_at,
      pairings,
    };
  }

  async function buildDashboardPayload(currentAdmin) {
    const rawEntries = await all('SELECT * FROM entries ORDER BY id DESC');
    const entries = analyzeEntriesForFlags(rawEntries);
    const entryById = new Map(entries.map((e) => [e.id, e]));

    const activeEntries = entries.filter((e) => e.status === 'active');
    const junkEntries = entries.filter((e) => e.status === 'junk');
    const flaggedCount = activeEntries.filter((e) => e.isLikelyJunk).length;

    const interestCounts = new Map();
    for (const entry of activeEntries) {
      for (const tag of entry.interests) {
        interestCounts.set(tag, (interestCounts.get(tag) || 0) + 1);
      }
    }
    const interestBreakdown = Array.from(interestCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    const s = await getAllSettings();
    const isHeadAdmin = currentAdmin.role === 'head_admin';

    let exclusions = [];
    let latestDraw = null;

    if (isHeadAdmin) {
      const exclusionsRaw = await all('SELECT * FROM exclusions ORDER BY id DESC');
      exclusions = exclusionsRaw
        .map((ex) => {
          const giver = entryById.get(Number(ex.giver_entry_id));
          const blocked = entryById.get(Number(ex.blocked_entry_id));
          if (!giver || !blocked) return null;
          return {
            id: Number(ex.id),
            giverId: Number(ex.giver_entry_id),
            blockedId: Number(ex.blocked_entry_id),
            giverName: giver.fullName,
            blockedName: blocked.fullName,
          };
        })
        .filter(Boolean);

      const drawRow = await get('SELECT * FROM draws ORDER BY id DESC LIMIT 1');
      if (drawRow) {
        // Pairings stay sealed on the server until Head Admin enters the Secret Reveal Code
        latestDraw = {
          id: Number(drawRow.id),
          createdByName: drawRow.created_by_name,
          participantCount: Number(drawRow.participant_count),
          avoidMutual: Number(drawRow.avoid_mutual) === 1,
          stale: Number(drawRow.stale) === 1,
          createdAt: drawRow.created_at,
          sealed: true,
          pairings: [],
        };
      }
    }

    return {
      admin: currentAdmin,
      seats: await auth.getSeatSummary(true),
      admins: isHeadAdmin ? await auth.listAdmins() : [],
      inviteCode: isHeadAdmin ? await auth.getInviteCode() : null,
      auditLogs: isHeadAdmin ? await getAuditLogs(35) : [],
      settings: {
        eventTitle: s.event_title,
        giftBudget: s.gift_budget,
        exchangeDate: s.exchange_date,
        eventNote: s.event_note,
        submissionsOpen: s.submissions_open === '1',
        drawLocked: s.draw_locked === '1',
        inviteRegistrationEnabled: s.invite_registration_enabled === '1',
      },
      stats: {
        totalCount: entries.length,
        activeCount: activeEntries.length,
        junkCount: junkEntries.length,
        flaggedCount,
        interestBreakdown,
      },
      entries,
      exclusions,
      latestDraw,
    };
  }

  async function requireAdmin(req, res, requireCsrfCheck = false) {
    const authCtx = await auth.authenticateRequest(req);
    if (!authCtx) {
      sendJson(res, 401, {
        error: 'Authentication required. Please sign in to an admin seat.',
        code: 'UNAUTHORIZED',
      });
      return null;
    }

    if (requireCsrfCheck) {
      if (!isSameOriginRequest(req)) {
        sendJson(res, 403, {
          error: 'Cross-origin request blocked.',
          code: 'CSRF_ORIGIN_MISMATCH',
        });
        return null;
      }
      if (!auth.verifyCsrf(req, authCtx)) {
        sendJson(res, 403, {
          error: 'Security token missing or invalid. Please refresh the page.',
          code: 'INVALID_CSRF_TOKEN',
        });
        return null;
      }
    }

    return authCtx;
  }

  function requireHeadAdmin(authCtx, res) {
    if (authCtx.admin.role !== 'head_admin') {
      sendJson(res, 403, {
        error: 'Only the Head Admin can perform this action.',
        code: 'FORBIDDEN_ROLE',
      });
      return false;
    }
    return true;
  }

  async function handleApiRequest(req, res, pathname, readJsonBody) {
    const method = req.method || 'GET';
    const ipAddress = getClientIp(req);

    try {
      await ensureReady();

      // --- PUBLIC ROUTES ---
      if (method === 'GET' && pathname === '/api/public/config') {
        const cfg = await getPublicConfig();
        return sendJson(res, 200, {
          ...cfg,
          interestOptions: INTEREST_OPTIONS,
          vibeOptions: VIBE_OPTIONS,
        });
      }

      if (method === 'POST' && pathname === '/api/entries') {
        if (!isSameOriginRequest(req)) {
          return sendJson(res, 403, { error: 'Cross-origin submission blocked.' });
        }
        if (!disableRateLimit && !entryRateLimiter(ipAddress)) {
          return sendJson(res, 429, {
            error:
              'Too many submissions from this network. Please wait a bit and try again.',
          });
        }

        const cfg = await getPublicConfig();
        if (!cfg.submissionsOpen) {
          return sendJson(res, 403, {
            error: 'Submissions are currently closed by the Secret Santa organizers.',
          });
        }

        const body = await readJsonBody();
        const input = normalizeEntryInput(body);
        const created = await insertEntryRecord(input);

        return sendJson(res, 201, {
          ok: true,
          receiptCode: created.receiptCode,
          createdAt: created.createdAt,
          summary: {
            fullName: input.fullName,
            preferredName: input.preferredName,
            groupName: input.groupName,
            interests: input.interests,
            extraInterests: input.extraInterests,
            wishlist: input.wishlist,
            dislikesAllergies: input.dislikesAllergies,
            vibeStyle: input.vibeStyle,
          },
        });
      }

      // --- ADMIN AUTH GATE ROUTES ---
      if (method === 'GET' && pathname === '/api/admin/status') {
        const authCtx = await auth.authenticateRequest(req);
        const settings = await getAllSettings();
        return sendJson(res, 200, {
          authenticated: Boolean(authCtx),
          admin: authCtx ? authCtx.admin : null,
          csrfToken: authCtx ? authCtx.csrfToken : null,
          registrationOpen: settings.invite_registration_enabled === '1',
          seats: await auth.getSeatSummary(Boolean(authCtx)),
        });
      }

      if (method === 'POST' && pathname === '/api/admin/register') {
        if (!isSameOriginRequest(req)) {
          return sendJson(res, 403, { error: 'Cross-origin request blocked.' });
        }
        if (!disableRateLimit && !authRateLimiter(ipAddress)) {
          return sendJson(res, 429, {
            error: 'Too many authentication attempts. Please wait a few minutes.',
          });
        }
        const body = await readJsonBody();
        const result = await auth.registerAdmin({
          name: body?.name,
          email: body?.email,
          password: body?.password,
          inviteCode: body?.inviteCode,
          userAgent: req.headers['user-agent'],
          ipAddress,
        });
        return sendJson(
          res,
          201,
          {
            ok: true,
            admin: result.admin,
            csrfToken: result.csrfToken,
            seats: await auth.getSeatSummary(true),
          },
          { 'Set-Cookie': auth.buildSessionCookie(result.token, req) }
        );
      }

      if (method === 'POST' && pathname === '/api/admin/login') {
        if (!isSameOriginRequest(req)) {
          return sendJson(res, 403, { error: 'Cross-origin request blocked.' });
        }
        if (!disableRateLimit && !authRateLimiter(ipAddress)) {
          return sendJson(res, 429, {
            error: 'Too many login attempts. Please wait a few minutes.',
          });
        }
        const body = await readJsonBody();
        const result = await auth.loginAdmin({
          email: body?.email,
          password: body?.password,
          userAgent: req.headers['user-agent'],
          ipAddress,
        });
        return sendJson(
          res,
          200,
          {
            ok: true,
            admin: result.admin,
            csrfToken: result.csrfToken,
            seats: await auth.getSeatSummary(true),
          },
          { 'Set-Cookie': auth.buildSessionCookie(result.token, req) }
        );
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        await auth.logoutByRequest(req, ipAddress);
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': auth.buildClearSessionCookie() }
        );
      }

      // --- PROTECTED ADMIN ROUTES ---
      if (pathname.startsWith('/api/admin/')) {
        const isMutating = method !== 'GET' && method !== 'HEAD';
        const authCtx = await requireAdmin(req, res, isMutating);
        if (!authCtx) return;

        if (method === 'GET' && pathname === '/api/admin/dashboard') {
          return sendJson(res, 200, await buildDashboardPayload(authCtx.admin));
        }

        // Entries (Head Admin + Sub-Moderators)
        if (method === 'POST' && pathname === '/api/admin/entries') {
          const body = await readJsonBody();
          const input = normalizeEntryInput(body);
          const created = await insertEntryRecord(input);
          await logAudit({
            actorAdminId: authCtx.admin.id,
            actorName: authCtx.admin.name,
            actorRole: authCtx.admin.role,
            action: 'ENTRY_ADDED',
            detail: `Manually added participant ${input.fullName}`,
            ipAddress,
          });
          return sendJson(res, 201, {
            ok: true,
            id: created.id,
            receiptCode: created.receiptCode,
          });
        }

        if (method === 'PATCH' && pathname === '/api/admin/entries/status') {
          const body = await readJsonBody();
          const ids = Array.isArray(body?.ids)
            ? body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
            : [];
          const nextStatus = body?.status;
          const junkReason = String(body?.junkReason || '').trim().slice(0, 120);

          if (ids.length === 0) {
            throw new ValidationError('Select at least one entry.');
          }
          if (nextStatus !== 'active' && nextStatus !== 'junk') {
            throw new ValidationError("Status must be 'active' or 'junk'.");
          }

          const updatedCount = await withTransaction(async (tx) => {
            let changes = 0;
            for (const id of ids) {
              const info = await tx.run(
                'UPDATE entries SET status = ?, junk_reason = ? WHERE id = ?',
                [
                  nextStatus,
                  nextStatus === 'junk'
                    ? junkReason || `Removed by ${authCtx.admin.name}`
                    : '',
                  id,
                ]
              );
              changes += info.changes;
            }
            if (changes > 0) {
              await markLatestDrawStale(tx);
            }
            return changes;
          });

          if (updatedCount > 0) {
            await logAudit({
              actorAdminId: authCtx.admin.id,
              actorName: authCtx.admin.name,
              actorRole: authCtx.admin.role,
              action: nextStatus === 'junk' ? 'ENTRIES_JUNKED' : 'ENTRIES_RESTORED',
              detail: `${updatedCount} entry(s) set to ${nextStatus}`,
              ipAddress,
            });
          }

          return sendJson(res, 200, { ok: true, updatedCount });
        }

        if (method === 'DELETE' && pathname === '/api/admin/entries') {
          const body = await readJsonBody();
          const purgeAllJunk = Boolean(body?.purgeAllJunk);
          const ids = Array.isArray(body?.ids)
            ? body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
            : [];

          const deletedCount = await withTransaction(async (tx) => {
            if (purgeAllJunk) {
              const info = await tx.run("DELETE FROM entries WHERE status = 'junk'");
              return info.changes;
            }
            if (ids.length === 0) {
              throw new ValidationError('Specify entry IDs or purgeAllJunk.');
            }
            let count = 0;
            let affectedActive = false;
            for (const id of ids) {
              const row = await tx.get('SELECT status FROM entries WHERE id = ?', [
                id,
              ]);
              if (row && row.status === 'active') affectedActive = true;
              const resDel = await tx.run('DELETE FROM entries WHERE id = ?', [id]);
              count += resDel.changes;
            }
            if (affectedActive) {
              await markLatestDrawStale(tx);
            }
            return count;
          });

          if (deletedCount > 0) {
            await logAudit({
              actorAdminId: authCtx.admin.id,
              actorName: authCtx.admin.name,
              actorRole: authCtx.admin.role,
              action: 'ENTRIES_DELETED',
              detail: purgeAllJunk
                ? `Purged ${deletedCount} junk entry(s)`
                : `Deleted ${deletedCount} entry(s)`,
              ipAddress,
            });
          }

          return sendJson(res, 200, { ok: true, deletedCount });
        }

        // --- HEAD ADMIN ONLY: EXCLUSIONS, RANDOMISE & SECRET-GATED PAIRINGS ---
        if (method === 'POST' && pathname === '/api/admin/exclusions') {
          if (!requireHeadAdmin(authCtx, res)) return;
          const body = await readJsonBody();
          const giverId = Number(body?.giverId);
          const blockedId = Number(body?.blockedId);
          const mutual = Boolean(body?.mutual);

          if (
            !Number.isInteger(giverId) ||
            !Number.isInteger(blockedId) ||
            giverId <= 0 ||
            blockedId <= 0 ||
            giverId === blockedId
          ) {
            throw new ValidationError('Pick two different active participants.');
          }

          const gRow = await get(
            "SELECT id FROM entries WHERE id = ? AND status = 'active'",
            [giverId]
          );
          const bRow = await get(
            "SELECT id FROM entries WHERE id = ? AND status = 'active'",
            [blockedId]
          );
          if (!gRow || !bRow) {
            throw new ValidationError('Both participants must be active entries.');
          }

          const nowIso = new Date().toISOString();
          await withTransaction(async (tx) => {
            await tx.run(
              'INSERT INTO exclusions (giver_entry_id, blocked_entry_id, created_at) VALUES (?, ?, ?) ON CONFLICT (giver_entry_id, blocked_entry_id) DO NOTHING',
              [giverId, blockedId, nowIso]
            );
            if (mutual) {
              await tx.run(
                'INSERT INTO exclusions (giver_entry_id, blocked_entry_id, created_at) VALUES (?, ?, ?) ON CONFLICT (giver_entry_id, blocked_entry_id) DO NOTHING',
                [blockedId, giverId, nowIso]
              );
            }
            await markLatestDrawStale(tx);
          });

          return sendJson(res, 201, { ok: true });
        }

        const exclusionMatch = pathname.match(/^\/api\/admin\/exclusions\/(\d+)$/);
        if (method === 'DELETE' && exclusionMatch) {
          if (!requireHeadAdmin(authCtx, res)) return;
          const exId = Number(exclusionMatch[1]);
          await run('DELETE FROM exclusions WHERE id = ?', [exId]);
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'POST' && pathname === '/api/admin/draw') {
          if (!requireHeadAdmin(authCtx, res)) return;
          const settings = await getAllSettings();
          if (settings.draw_locked === '1') {
            return sendJson(res, 409, {
              error:
                'The current Secret Santa draw is locked. Unlock it first before re-randomising.',
            });
          }

          const body = await readJsonBody();
          const avoidMutual =
            body?.avoidMutual !== undefined ? Boolean(body.avoidMutual) : true;

          const activeRows = await all(
            "SELECT * FROM entries WHERE status = 'active' ORDER BY id ASC"
          );
          const exclusionsRows = await all(
            'SELECT giver_entry_id, blocked_entry_id FROM exclusions'
          );

          const { pairs, mutualAvoided } = generateSecretSantaPairings(
            activeRows.map((r) => ({ ...r, id: Number(r.id) })),
            {
              exclusions: exclusionsRows.map((r) => ({
                giverId: Number(r.giver_entry_id),
                blockedId: Number(r.blocked_entry_id),
              })),
              avoidMutual,
            }
          );

          const nowIso = new Date().toISOString();
          const drawId = await withTransaction(async (tx) => {
            const drawInfo = await tx.run(
              `INSERT INTO draws (
                created_by_admin_id, created_by_name, participant_count,
                avoid_mutual, stale, created_at
              ) VALUES (?, ?, ?, ?, 0, ?) RETURNING id`,
              [
                authCtx.admin.id,
                authCtx.admin.name,
                activeRows.length,
                mutualAvoided ? 1 : 0,
                nowIso,
              ]
            );

            const newDrawId = Number(drawInfo.lastInsertRowid);
            for (const p of pairs) {
              await tx.run(
                'INSERT INTO pairings (draw_id, giver_entry_id, receiver_entry_id) VALUES (?, ?, ?)',
                [newDrawId, p.giverId, p.receiverId]
              );
            }
            return newDrawId;
          });

          await auth.hidePairingsReveal(authCtx.sessionId);

          await logAudit({
            actorAdminId: authCtx.admin.id,
            actorName: authCtx.admin.name,
            actorRole: authCtx.admin.role,
            action: 'DRAW_CREATED',
            detail: `Draw #${drawId} generated (${activeRows.length} participants) — sealed behind secret code`,
            ipAddress,
          });

          return sendJson(res, 201, {
            ok: true,
            drawId,
            participantCount: activeRows.length,
            mutualAvoided,
            requiresSecretCode: true,
            dashboard: await buildDashboardPayload(authCtx.admin),
          });
        }

        if (method === 'POST' && pathname === '/api/admin/draw/reveal') {
          if (!requireHeadAdmin(authCtx, res)) return;
          const body = await readJsonBody();
          const revealState = await auth.verifyPairingsRevealSecret(
            authCtx.admin,
            authCtx.sessionId,
            body?.secretCode,
            ipAddress
          );

          const rawEntries = await all('SELECT * FROM entries ORDER BY id DESC');
          const entries = analyzeEntriesForFlags(rawEntries);
          const entryById = new Map(entries.map((e) => [e.id, e]));
          const richDraw = await getRichLatestDraw(entryById);

          if (!richDraw) {
            return sendJson(res, 404, {
              error: 'No Secret Santa draw exists yet. Click Randomise & Select Pairs first.',
            });
          }

          return sendJson(res, 200, {
            ok: true,
            revealedUntil: revealState.revealedUntil,
            latestDraw: {
              ...richDraw,
              sealed: false,
            },
          });
        }

        if (method === 'POST' && pathname === '/api/admin/draw/hide') {
          if (!requireHeadAdmin(authCtx, res)) return;
          await auth.hidePairingsReveal(authCtx.sessionId);
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'POST' && pathname === '/api/admin/draw/secret') {
          if (!requireHeadAdmin(authCtx, res)) return;
          const body = await readJsonBody();
          await auth.updatePairingsSecret(authCtx.admin, {
            currentSecretCode: body?.currentSecretCode,
            adminPassword: body?.adminPassword,
            newSecretCode: body?.newSecretCode,
            ipAddress,
          });
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'GET' && pathname === '/api/admin/draw/export') {
          if (!requireHeadAdmin(authCtx, res)) return;
          if (!(await auth.isPairingsRevealed(authCtx.sessionId))) {
            return sendJson(res, 403, {
              error: 'Enter your Secret Reveal Code first to unlock pairings before exporting CSV.',
              code: 'SECRET_CODE_REQUIRED',
            });
          }
          const rawEntries = await all('SELECT * FROM entries ORDER BY id DESC');
          const entries = analyzeEntriesForFlags(rawEntries);
          const entryById = new Map(entries.map((e) => [e.id, e]));
          const richDraw = await getRichLatestDraw(entryById);

          if (!richDraw || richDraw.pairings.length === 0) {
            return sendJson(res, 404, {
              error: 'No Secret Santa draw exists yet to export.',
            });
          }
          const csv = buildPairingsCsv(richDraw.pairings);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition':
              'attachment; filename="secret-santa-pairings.csv"',
            'Cache-Control': 'no-store',
          });
          res.end(csv);
          return;
        }

        // --- HEAD ADMIN ONLY ROUTES ---
        if (method === 'POST' && pathname === '/api/admin/draw/lock') {
          if (!requireHeadAdmin(authCtx, res)) return;
          const body = await readJsonBody();
          const locked = Boolean(body?.locked);
          await setSetting('draw_locked', locked ? '1' : '0');
          await logAudit({
            actorAdminId: authCtx.admin.id,
            actorName: authCtx.admin.name,
            actorRole: authCtx.admin.role,
            action: locked ? 'DRAW_LOCKED' : 'DRAW_UNLOCKED',
            detail: locked ? 'Draw locked' : 'Draw unlocked',
            ipAddress,
          });
          return sendJson(res, 200, { ok: true, drawLocked: locked });
        }

        if (method === 'PATCH' && pathname === '/api/admin/settings') {
          if (!requireHeadAdmin(authCtx, res)) return;
          const body = await readJsonBody();
          if (typeof body?.eventTitle === 'string' && body.eventTitle.trim()) {
            await setSetting('event_title', body.eventTitle.trim().slice(0, 120));
          }
          if (typeof body?.giftBudget === 'string') {
            await setSetting('gift_budget', body.giftBudget.trim().slice(0, 60));
          }
          if (typeof body?.exchangeDate === 'string') {
            await setSetting('exchange_date', body.exchangeDate.trim().slice(0, 60));
          }
          if (typeof body?.eventNote === 'string') {
            await setSetting('event_note', body.eventNote.trim().slice(0, 500));
          }
          if (typeof body?.submissionsOpen === 'boolean') {
            await setSetting('submissions_open', body.submissionsOpen ? '1' : '0');
          }
          if (typeof body?.inviteRegistrationEnabled === 'boolean') {
            await setSetting(
              'invite_registration_enabled',
              body.inviteRegistrationEnabled ? '1' : '0'
            );
          }
          await logAudit({
            actorAdminId: authCtx.admin.id,
            actorName: authCtx.admin.name,
            actorRole: authCtx.admin.role,
            action: 'SETTINGS_UPDATED',
            detail: 'Updated event or council settings',
            ipAddress,
          });
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'POST' && pathname === '/api/admin/invite/rotate') {
          if (!requireHeadAdmin(authCtx, res)) return;
          const nextCode = await auth.rotateInviteCode(authCtx.admin, ipAddress);
          return sendJson(res, 200, { ok: true, inviteCode: nextCode });
        }

        if (method === 'POST' && pathname === '/api/admin/seats') {
          if (!requireHeadAdmin(authCtx, res)) return;
          const body = await readJsonBody();
          const created = await auth.createModeratorByHeadAdmin(authCtx.admin, {
            name: body?.name,
            email: body?.email,
            password: body?.password,
            ipAddress,
          });
          return sendJson(res, 201, {
            ok: true,
            moderator: created,
            seats: await auth.getSeatSummary(true),
          });
        }

        const seatMatch = pathname.match(/^\/api\/admin\/seats\/(\d+)$/);
        if (method === 'DELETE' && seatMatch) {
          if (!requireHeadAdmin(authCtx, res)) return;
          const revoked = await auth.revokeAdminSeat(
            authCtx.admin,
            seatMatch[1],
            ipAddress
          );
          return sendJson(res, 200, {
            ok: true,
            revoked,
            seats: await auth.getSeatSummary(true),
          });
        }
      }

      return sendJson(res, 404, { error: 'API endpoint not found.' });
    } catch (err) {
      if (err instanceof auth.AuthError || err instanceof ValidationError) {
        return sendJson(res, err.statusCode, {
          error: err.message,
          code: err.code || 'VALIDATION_ERROR',
        });
      }
      if (err && err.code === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: 'Request payload too large.' });
      }
      if (err && err.code === 'INVALID_JSON') {
        return sendJson(res, 400, { error: 'Invalid JSON request body.' });
      }
      console.error('Unhandled API error:', err);
      return sendJson(res, 500, { error: 'Internal server error.' });
    }
  }

  return {
    handleApiRequest,
  };
}

module.exports = {
  createApiRouter,
};
