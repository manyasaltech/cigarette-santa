(function initAdminPage() {
  const gateSection = document.getElementById('gate-section');
  const dashboardSection = document.getElementById('dashboard-section');
  const gateError = document.getElementById('gate-error');
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  const tabLoginBtn = document.getElementById('tab-login-btn');
  const tabRegisterBtn = document.getElementById('tab-register-btn');
  const toastStack = document.getElementById('toast-stack');

  let csrfToken = '';
  let dashboardData = null;
  let revealedDraw = null;
  let currentTab = 'entries';
  let currentEntryFilter = 'active';
  let selectedEntryIds = new Set();
  let hideReceivers = false;
  let animateShuffleOnce = false;

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    toastStack.appendChild(el);
    window.setTimeout(() => el.remove(), 4200);
  }

  function setGateError(msg) {
    if (!msg) {
      gateError.classList.add('hidden');
      gateError.textContent = '';
      return;
    }
    gateError.textContent = msg;
    gateError.classList.remove('hidden');
  }

  async function apiJson(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (method !== 'GET' && method !== 'HEAD' && csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }

    const res = await fetch(url, { ...options, method, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  function switchAuthTab(mode) {
    setGateError('');
    const isRegister = mode === 'register';
    tabLoginBtn.classList.toggle('active', !isRegister);
    tabRegisterBtn.classList.toggle('active', isRegister);
    loginForm.classList.toggle('hidden', isRegister);
    registerForm.classList.toggle('hidden', !isRegister);
  }

  function renderGateState(status) {
    const seats = status.seats;
    document.getElementById('gate-seat-label').textContent =
      `${seats.seatsUsed} / ${seats.maxAdmins} Seats`;

    const pipsEl = document.getElementById('gate-seat-pips');
    pipsEl.innerHTML = '';
    for (let i = 0; i < seats.maxAdmins; i += 1) {
      const pip = document.createElement('div');
      pip.className = 'seat-pip' + (i < seats.seatsUsed ? ' occupied' : '');
      pipsEl.appendChild(pip);
    }

    tabRegisterBtn.textContent = seats.headAdminExists
      ? 'Join Sub-Mod'
      : 'Claim Head Admin';

    const regDisabledByHead = seats.headAdminExists && !status.registrationOpen;
    document.getElementById('seats-full-notice').classList.toggle('hidden', !seats.isFull);
    document
      .getElementById('reg-closed-notice')
      .classList.toggle('hidden', seats.isFull || !regDisabledByHead);
    document.getElementById('reg-submit-btn').disabled = seats.isFull || regDisabledByHead;
    document.getElementById('first-setup-hint').classList.toggle('hidden', seats.headAdminExists);
  }

  async function initGateOrDashboard() {
    try {
      const status = await apiJson('/api/admin/status');
      csrfToken = status.csrfToken || '';
      renderGateState(status);

      if (status.authenticated) {
        gateSection.classList.add('hidden');
        dashboardSection.classList.remove('hidden');
        await loadDashboard();
      } else {
        dashboardSection.classList.add('hidden');
        gateSection.classList.remove('hidden');
        if (!status.seats.headAdminExists) {
          switchAuthTab('register');
        } else {
          switchAuthTab('login');
        }
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function loadDashboard() {
    try {
      dashboardData = await apiJson('/api/admin/dashboard');
      renderDashboard();
    } catch (err) {
      if (err.status === 401) {
        csrfToken = '';
        dashboardSection.classList.add('hidden');
        gateSection.classList.remove('hidden');
        await initGateOrDashboard();
        return;
      }
      showToast(err.message, 'error');
    }
  }

  function isHeadAdmin() {
    return dashboardData?.admin?.role === 'head_admin';
  }

  function selectMainTab(tabName) {
    currentTab = tabName;
    for (const b of document.querySelectorAll('.nav-tab')) {
      b.classList.toggle('active', b.dataset.tab === currentTab);
    }
    for (const panelId of ['entries', 'draw', 'council', 'settings']) {
      document
        .getElementById(`panel-${panelId}`)
        .classList.toggle('hidden', panelId !== currentTab);
    }
  }

  function renderDashboard() {
    const d = dashboardData;
    if (!d) return;
    const head = isHeadAdmin();

    document.getElementById('dash-event-title').textContent = d.settings.eventTitle;
    document.getElementById('dash-admin-name').textContent = d.admin.name;

    const rolePill = document.getElementById('dash-role-pill');
    rolePill.textContent = head ? 'Head Admin' : 'Sub-Moderator';
    rolePill.className = head ? 'tag-badge gold' : 'tag-badge ok';

    document.getElementById('dash-seat-pill').textContent =
      `${d.seats.seatsUsed} / ${d.seats.maxAdmins} Seats`;

    document.getElementById('stat-active').textContent = String(d.stats.activeCount);
    document.getElementById('stat-active-sub').textContent =
      d.stats.activeCount >= 2
        ? 'Eligible for Secret Santa draw'
        : 'Need at least 2 active entries';
    document.getElementById('stat-total').textContent = String(d.stats.totalCount);
    document.getElementById('stat-junk-sub').textContent =
      `${d.stats.junkCount} in junk bin • ${d.stats.flaggedCount} flagged`;

    if (!head) {
      document.getElementById('stat-draw').textContent = 'Main Admin Only';
      document.getElementById('stat-draw-sub').textContent =
        'Protected by secret code';
    } else if (d.latestDraw) {
      document.getElementById('stat-draw').textContent =
        `${d.latestDraw.participantCount} Pairs`;
      document.getElementById('stat-draw-sub').textContent = d.latestDraw.stale
        ? 'Pool changed — re-randomise recommended'
        : revealedDraw && revealedDraw.id === d.latestDraw.id
          ? `Unlocked • Drawn by ${d.latestDraw.createdByName}`
          : `Sealed • Drawn by ${d.latestDraw.createdByName}`;
    } else {
      document.getElementById('stat-draw').textContent = 'Not Drawn';
      document.getElementById('stat-draw-sub').textContent =
        'Open Randomise & Pairs to draw';
    }

    document.getElementById('stat-seats').textContent =
      `${d.seats.seatsUsed} / ${d.seats.maxAdmins}`;
    document.getElementById('stat-seats-sub').textContent =
      `${d.seats.activeSessions} online • ${d.seats.seatsRemaining} slot(s) free`;

    document.getElementById('tab-badge-entries').textContent = String(d.stats.activeCount);
    document.getElementById('tab-badge-pairs').textContent = d.latestDraw
      ? String(d.latestDraw.participantCount)
      : '0';
    document.getElementById('tab-badge-seats').textContent =
      `${d.seats.seatsUsed}/${d.seats.maxAdmins}`;

    // Sub-Moderators ONLY see Entries & Junk Cleaner (draw/pairings/council/settings are Head Admin only)
    document.getElementById('nav-tab-draw').classList.toggle('hidden', !head);
    document.getElementById('nav-tab-council').classList.toggle('hidden', !head);
    document.getElementById('nav-tab-settings').classList.toggle('hidden', !head);
    if (!head && currentTab !== 'entries') {
      selectMainTab('entries');
    }

    renderEntriesPanel();
    renderDrawPanel();
    renderCouncilPanel();
    renderSettingsPanel();
  }

  function makeBadge(text, cls = '') {
    const span = document.createElement('span');
    span.className = `tag-badge ${cls}`.trim();
    span.textContent = text;
    return span;
  }

  function flagLabel(flag) {
    switch (flag) {
      case 'duplicate_contact':
        return 'Duplicate Contact';
      case 'duplicate_name':
        return 'Duplicate Name';
      case 'looks_like_junk':
        return 'Possible Test / Junk';
      case 'low_detail':
        return 'Very Low Detail';
      default:
        return flag;
    }
  }

  function getFilteredEntries() {
    const q = (document.getElementById('entries-search').value || '').trim().toLowerCase();
    return dashboardData.entries.filter((e) => {
      if (currentEntryFilter === 'active' && e.status !== 'active') return false;
      if (currentEntryFilter === 'junk' && e.status !== 'junk') return false;
      if (currentEntryFilter === 'flagged' && (e.status !== 'active' || !e.isLikelyJunk)) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        e.fullName,
        e.preferredName,
        e.contact,
        e.groupName,
        e.wishlist,
        e.extraInterests,
        e.receiptCode,
        ...(e.interests || []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  function renderEntriesPanel() {
    const listEl = document.getElementById('entries-list');
    listEl.innerHTML = '';

    const isJunkView = currentEntryFilter === 'junk';
    document.getElementById('bulk-junk-btn').classList.toggle('hidden', isJunkView);
    document.getElementById('select-flagged-btn').classList.toggle('hidden', isJunkView);
    document.getElementById('bulk-restore-btn').classList.toggle('hidden', !isJunkView);
    document.getElementById('purge-junk-btn').classList.toggle(
      'hidden',
      !isJunkView || dashboardData.stats.junkCount === 0
    );

    const filtered = getFilteredEntries();
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const h3 = document.createElement('h3');
      h3.textContent = isJunkView ? 'Junk Bin Is Clean' : 'No Matching Entries';
      const p = document.createElement('p');
      p.textContent = isJunkView
        ? 'Any spam, test, or duplicate submissions you remove will appear here.'
        : 'Share the User Page link so participants can submit their Secret Santa profiles!';
      empty.appendChild(h3);
      empty.appendChild(p);
      listEl.appendChild(empty);
      return;
    }

    for (const entry of filtered) {
      const card = document.createElement('article');
      card.className =
        'entry-card' + (entry.status === 'active' && entry.isLikelyJunk ? ' flagged' : '');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'entry-checkbox';
      cb.checked = selectedEntryIds.has(entry.id);
      cb.setAttribute('aria-label', `Select ${entry.fullName}`);
      cb.addEventListener('change', () => {
        if (cb.checked) selectedEntryIds.add(entry.id);
        else selectedEntryIds.delete(entry.id);
      });

      const body = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'entry-head';

      const nameEl = document.createElement('span');
      nameEl.className = 'entry-name';
      nameEl.textContent =
        entry.fullName + (entry.preferredName ? ` ("${entry.preferredName}")` : '');
      head.appendChild(nameEl);

      const contactEl = document.createElement('span');
      contactEl.className = 'entry-contact';
      contactEl.textContent = entry.contact;
      head.appendChild(contactEl);

      head.appendChild(makeBadge(entry.receiptCode, 'gold'));
      if (entry.groupName) head.appendChild(makeBadge(entry.groupName));
      if (entry.status === 'junk') {
        head.appendChild(makeBadge('Junk', 'crimson'));
      } else {
        for (const f of entry.flags) {
          head.appendChild(makeBadge(flagLabel(f), 'warn'));
        }
      }
      body.appendChild(head);

      const details = document.createElement('div');
      details.className = 'entry-details';

      const addLine = (label, value) => {
        if (!value) return;
        const row = document.createElement('div');
        const strong = document.createElement('strong');
        strong.textContent = `${label}: `;
        row.appendChild(strong);
        row.appendChild(document.createTextNode(value));
        details.appendChild(row);
      };

      const interestsStr = [...(entry.interests || []), entry.extraInterests]
        .filter(Boolean)
        .join(', ');
      addLine('Interests', interestsStr);
      addLine('Wish List', entry.wishlist);
      addLine('Avoid / Allergies', entry.dislikesAllergies);
      const extras = [
        entry.vibeStyle ? `Vibe: ${entry.vibeStyle}` : '',
        entry.shirtSize ? `Size: ${entry.shirtSize}` : '',
        entry.favoriteTreat ? `Treat: ${entry.favoriteTreat}` : '',
        entry.favoriteColor ? `Color: ${entry.favoriteColor}` : '',
      ]
        .filter(Boolean)
        .join(' • ');
      addLine('Preferences', extras);
      addLine('Avoid Pairing With', entry.avoidPairing);
      addLine('Secret Note', entry.santaNote);

      body.appendChild(details);

      const actions = document.createElement('div');
      actions.className = 'entry-actions';
      if (entry.status === 'active') {
        const junkBtn = document.createElement('button');
        junkBtn.type = 'button';
        junkBtn.className = 'btn btn-danger-outline btn-sm';
        junkBtn.textContent = 'Move to Junk';
        junkBtn.addEventListener('click', () => updateEntryStatus([entry.id], 'junk'));
        actions.appendChild(junkBtn);
      } else {
        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'btn btn-ghost btn-sm';
        restoreBtn.textContent = 'Restore';
        restoreBtn.addEventListener('click', () => updateEntryStatus([entry.id], 'active'));

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger-outline btn-sm';
        delBtn.textContent = 'Delete Forever';
        delBtn.addEventListener('click', () => deleteEntriesForever([entry.id]));

        actions.appendChild(restoreBtn);
        actions.appendChild(delBtn);
      }

      card.appendChild(cb);
      card.appendChild(body);
      card.appendChild(actions);
      listEl.appendChild(card);
    }
  }

  function renderDrawPanel() {
    const d = dashboardData;
    const head = isHeadAdmin();
    const activeEntries = d.entries.filter((e) => e.status === 'active');

    const exGiver = document.getElementById('ex-giver');
    const exBlocked = document.getElementById('ex-blocked');
    exGiver.innerHTML = '';
    exBlocked.innerHTML = '';
    for (const entry of activeEntries) {
      const opt1 = document.createElement('option');
      opt1.value = String(entry.id);
      opt1.textContent = entry.fullName;
      exGiver.appendChild(opt1);

      const opt2 = document.createElement('option');
      opt2.value = String(entry.id);
      opt2.textContent = entry.fullName;
      exBlocked.appendChild(opt2);
    }
    if (activeEntries.length > 1) {
      exBlocked.selectedIndex = 1;
    }

    const exListEl = document.getElementById('exclusions-list');
    exListEl.innerHTML = '';
    for (const ex of d.exclusions) {
      const chip = document.createElement('span');
      chip.className = 'tag-badge gold';
      chip.style.gap = '8px';
      chip.textContent = `${ex.giverName} ↛ ${ex.blockedName}`;
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.textContent = '×';
      rmBtn.style.cssText =
        'background:none;border:none;color:inherit;cursor:pointer;font-weight:700;font-size:1rem;padding:0;';
      rmBtn.setAttribute('aria-label', 'Remove rule');
      rmBtn.addEventListener('click', () => removeExclusion(ex.id));
      chip.appendChild(rmBtn);
      exListEl.appendChild(chip);
    }

    const lockBtn = document.getElementById('toggle-lock-btn');
    const lockReadOnly = document.getElementById('draw-lock-readonly');
    lockBtn.classList.toggle('hidden', !head);
    lockBtn.textContent = d.settings.drawLocked ? '🔒 Unlock Draw' : '🔓 Lock Draw';
    lockReadOnly.classList.toggle('hidden', head || !d.settings.drawLocked);

    document.getElementById('randomise-btn').disabled =
      d.settings.drawLocked || activeEntries.length < 2;

    const isUnlocked =
      Boolean(d.latestDraw) &&
      Boolean(revealedDraw) &&
      revealedDraw.id === d.latestDraw.id &&
      Array.isArray(revealedDraw.pairings) &&
      revealedDraw.pairings.length > 0;

    document.getElementById('hide-reveal-btn').classList.toggle('hidden', !isUnlocked);
    const blurBtn = document.getElementById('toggle-blur-btn');
    blurBtn.classList.toggle('hidden', !isUnlocked);
    blurBtn.textContent = hideReceivers
      ? '👁 Reveal Receiver Names'
      : '🙈 Hide Receiver Names';
    document.getElementById('export-csv-btn').classList.toggle('hidden', !isUnlocked);

    const revealGateCard = document.getElementById('reveal-gate-card');
    revealGateCard.classList.toggle('hidden', !d.latestDraw || isUnlocked);

    const staleBanner = document.getElementById('draw-stale-banner');
    staleBanner.classList.toggle('hidden', !(d.latestDraw && d.latestDraw.stale));

    const metaEl = document.getElementById('draw-meta-text');
    const gridEl = document.getElementById('pairings-grid');
    gridEl.innerHTML = '';

    if (!d.latestDraw) {
      metaEl.textContent =
        activeEntries.length >= 2
          ? `${activeEntries.length} active participants ready. Click Randomise & Select Pairs!`
          : 'Need at least 2 active participants before pairing.';
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.style.gridColumn = '1 / -1';
      const h3 = document.createElement('h3');
      h3.textContent = 'No Pairings Drawn Yet';
      const p = document.createElement('p');
      p.textContent =
        'Clean up any junk entries first, then click "Randomise & Select Pairs" to assign Secret Santas.';
      empty.appendChild(h3);
      empty.appendChild(p);
      gridEl.appendChild(empty);
      return;
    }

    const when = new Date(d.latestDraw.createdAt).toLocaleString();
    if (!isUnlocked) {
      metaEl.textContent = `Draw #${d.latestDraw.id} • ${d.latestDraw.participantCount} pairs (Sealed) • Drawn by ${d.latestDraw.createdByName} on ${when}`;
      return;
    }

    metaEl.textContent = `Draw #${d.latestDraw.id} • ${revealedDraw.pairings.length} pairs (Unlocked) • Drawn by ${d.latestDraw.createdByName} on ${when}`;

    for (const pair of revealedDraw.pairings) {
      const { giver, receiver } = pair;
      const card = document.createElement('article');
      card.className = 'pair-card' + (animateShuffleOnce ? ' shuffling' : '');

      const header = document.createElement('div');
      header.className = 'pair-header';

      const route = document.createElement('div');
      route.className = 'pair-route';

      const giverSpan = document.createElement('span');
      giverSpan.className = 'pair-giver';
      giverSpan.textContent = giver.fullName;

      const arrowSpan = document.createElement('span');
      arrowSpan.className = 'pair-arrow';
      arrowSpan.textContent = '➔';

      const recSpan = document.createElement('span');
      recSpan.className = 'pair-receiver' + (hideReceivers ? ' blurred' : '');
      recSpan.textContent = receiver.fullName;

      route.appendChild(giverSpan);
      route.appendChild(arrowSpan);
      route.appendChild(recSpan);
      header.appendChild(route);

      const brief = document.createElement('div');
      brief.className = 'pair-brief';

      const addBriefRow = (label, val) => {
        if (!val) return;
        const row = document.createElement('div');
        const st = document.createElement('strong');
        st.textContent = `${label}: `;
        row.appendChild(st);
        row.appendChild(document.createTextNode(val));
        brief.appendChild(row);
      };

      const interestsStr = [...(receiver.interests || []), receiver.extraInterests]
        .filter(Boolean)
        .join(', ');
      addBriefRow('Giver Contact', giver.contact);
      addBriefRow('Interests', interestsStr);
      addBriefRow('Wish List', receiver.wishlist);
      addBriefRow('Avoid / Allergies', receiver.dislikesAllergies || 'None noted');
      addBriefRow(
        'Vibe & Extras',
        [
          receiver.vibeStyle,
          receiver.shirtSize ? `Size ${receiver.shirtSize}` : '',
          receiver.favoriteTreat ? `Treat: ${receiver.favoriteTreat}` : '',
          receiver.favoriteColor ? `Color: ${receiver.favoriteColor}` : '',
        ]
          .filter(Boolean)
          .join(' • ')
      );
      addBriefRow('Secret Note', receiver.santaNote);

      const footer = document.createElement('div');
      footer.className = 'pair-footer';

      const recContact = document.createElement('span');
      recContact.style.cssText = 'font-size: 0.78rem; color: #56635b;';
      recContact.textContent = `Match: ${receiver.groupName || receiver.contact}`;

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-parchment';
      copyBtn.textContent = 'Copy Message for Giver';
      copyBtn.addEventListener('click', async () => {
        const msg = [
          `Ho Ho Ho ${giver.preferredName || giver.fullName}! 🎄`,
          `For ${d.settings.eventTitle} (Budget: ${d.settings.giftBudget || 'Flexible'}, Exchange: ${d.settings.exchangeDate || 'TBA'}), you are Secret Santa for: ${receiver.fullName}!`,
          interestsStr ? `• Interests: ${interestsStr}` : '',
          `• Wish List: ${receiver.wishlist}`,
          receiver.dislikesAllergies ? `• Please Avoid / Allergies: ${receiver.dislikesAllergies}` : '',
          receiver.shirtSize ? `• Size: ${receiver.shirtSize}` : '',
          receiver.favoriteTreat ? `• Favorite Treat: ${receiver.favoriteTreat}` : '',
          receiver.santaNote ? `• Note from them: "${receiver.santaNote}"` : '',
          'Keep it strictly secret! 🎁',
        ]
          .filter(Boolean)
          .join('\n');

        try {
          await navigator.clipboard.writeText(msg);
          showToast(`Copied Secret Santa message for ${giver.fullName}!`, 'success');
        } catch (_) {
          showToast('Clipboard blocked by browser — use Export CSV instead.', 'error');
        }
      });

      footer.appendChild(recContact);
      footer.appendChild(copyBtn);

      card.appendChild(header);
      card.appendChild(brief);
      card.appendChild(footer);
      gridEl.appendChild(card);
    }

    animateShuffleOnce = false;
  }

  function renderCouncilPanel() {
    const d = dashboardData;
    const head = isHeadAdmin();

    document.getElementById('council-count-title').textContent =
      `${d.seats.seatsUsed} / ${d.seats.maxAdmins}`;

    const seatsList = document.getElementById('seats-list');
    seatsList.innerHTML = '';

    for (const a of d.admins) {
      const card = document.createElement('div');
      card.className = 'seat-card';

      const info = document.createElement('div');
      const top = document.createElement('div');
      top.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';

      const name = document.createElement('strong');
      name.textContent = a.name + (a.id === d.admin.id ? ' (You)' : '');
      top.appendChild(name);
      top.appendChild(
        makeBadge(
          a.role === 'head_admin' ? 'Head Admin' : 'Sub-Moderator',
          a.role === 'head_admin' ? 'gold' : ''
        )
      );
      top.appendChild(makeBadge(a.isOnline ? 'Active Session' : 'Offline', a.isOnline ? 'ok' : ''));

      const sub = document.createElement('div');
      sub.style.cssText = 'font-size:0.82rem;color:var(--ink-muted);margin-top:4px;';
      sub.textContent = `${a.email} • Last seen: ${
        a.lastSeenAt ? new Date(a.lastSeenAt).toLocaleString() : 'Never'
      }`;

      info.appendChild(top);
      info.appendChild(sub);
      card.appendChild(info);

      // ONLY Head Admin sees Dismiss button for Sub-Moderators
      if (head && a.role !== 'head_admin' && a.id !== d.admin.id) {
        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'btn btn-danger-outline btn-sm';
        revokeBtn.textContent = 'Dismiss Sub-Mod';
        revokeBtn.addEventListener('click', () => revokeSeat(a.id, a.name));
        card.appendChild(revokeBtn);
      }

      seatsList.appendChild(card);
    }

    document
      .getElementById('head-admin-council-controls')
      .classList.toggle('hidden', !head);
    document
      .getElementById('moderator-council-note')
      .classList.toggle('hidden', head);
    document
      .getElementById('audit-log-section')
      .classList.toggle('hidden', !head);

    if (head) {
      document.getElementById('add-mod-submit-btn').disabled = d.seats.isFull;
      document.getElementById('invite-code-display').value = d.inviteCode || '';
      document.getElementById('toggle-invite-reg-checkbox').checked = Boolean(
        d.settings.inviteRegistrationEnabled
      );

      const auditEl = document.getElementById('audit-logs-list');
      auditEl.innerHTML = '';
      if (!d.auditLogs || d.auditLogs.length === 0) {
        const emptyAudit = document.createElement('div');
        emptyAudit.className = 'audit-row';
        emptyAudit.textContent = 'No security events recorded yet.';
        auditEl.appendChild(emptyAudit);
      } else {
        for (const item of d.auditLogs) {
          const row = document.createElement('div');
          row.className = 'audit-row';
          const title = document.createElement('div');
          title.style.cssText = 'display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;';
          const left = document.createElement('strong');
          left.style.color = '#f2d58a';
          left.textContent = `${item.action} — ${item.actorName}`;
          const right = document.createElement('span');
          right.style.color = 'var(--ink-muted)';
          right.textContent = new Date(item.createdAt).toLocaleString();
          title.appendChild(left);
          title.appendChild(right);

          const desc = document.createElement('div');
          desc.style.color = '#d6e2db';
          desc.textContent = item.detail || '';
          row.appendChild(title);
          row.appendChild(desc);
          auditEl.appendChild(row);
        }
      }
    }
  }

  function renderSettingsPanel() {
    const s = dashboardData.settings;
    document.getElementById('set-title').value = s.eventTitle || '';
    document.getElementById('set-budget').value = s.giftBudget || '';
    document.getElementById('set-date').value = s.exchangeDate || '';
    document.getElementById('set-note').value = s.eventNote || '';
    document.getElementById('set-open').checked = Boolean(s.submissionsOpen);
  }

  async function updateEntryStatus(ids, status) {
    if (!ids.length) return;
    try {
      await apiJson('/api/admin/entries/status', {
        method: 'PATCH',
        body: JSON.stringify({ ids, status }),
      });
      selectedEntryIds.clear();
      showToast(
        status === 'junk'
          ? `Moved ${ids.length} entry(s) to Junk Bin.`
          : `Restored ${ids.length} entry(s) to Active pool.`,
        'success'
      );
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function deleteEntriesForever(ids, purgeAllJunk = false) {
    const label = purgeAllJunk
      ? 'Permanently delete ALL entries in the Junk Bin?'
      : `Permanently delete ${ids.length} entry(s)? This cannot be undone.`;
    if (!window.confirm(label)) return;

    try {
      await apiJson('/api/admin/entries', {
        method: 'DELETE',
        body: JSON.stringify({ ids, purgeAllJunk }),
      });
      selectedEntryIds.clear();
      showToast('Entries permanently deleted.', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function removeExclusion(id) {
    try {
      await apiJson(`/api/admin/exclusions/${id}`, { method: 'DELETE' });
      showToast('Exclusion rule removed.', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function revokeSeat(id, name) {
    if (
      !window.confirm(
        `Dismiss Sub-Moderator ${name}? They will be signed out and blocked immediately.`
      )
    ) {
      return;
    }
    try {
      await apiJson(`/api/admin/seats/${id}`, { method: 'DELETE' });
      showToast(`Dismissed ${name}. Seat slot is now open.`, 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // --- Event Listeners ---
  tabLoginBtn.addEventListener('click', () => switchAuthTab('login'));
  tabRegisterBtn.addEventListener('click', () => switchAuthTab('register'));

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setGateError('');
    try {
      const res = await apiJson('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          email: document.getElementById('login-email').value,
          password: document.getElementById('login-password').value,
        }),
      });
      csrfToken = res.csrfToken || '';
      loginForm.reset();
      showToast('Signed in securely!', 'success');
      await initGateOrDashboard();
    } catch (err) {
      setGateError(err.message);
    }
  });

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setGateError('');
    try {
      const res = await apiJson('/api/admin/register', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('reg-name').value,
          email: document.getElementById('reg-email').value,
          password: document.getElementById('reg-password').value,
          inviteCode: document.getElementById('reg-invite').value,
        }),
      });
      csrfToken = res.csrfToken || '';
      registerForm.reset();
      showToast('Admin seat claimed!', 'success');
      await initGateOrDashboard();
    } catch (err) {
      setGateError(err.message);
      await initGateOrDashboard();
    }
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    await apiJson('/api/admin/logout', { method: 'POST' });
    csrfToken = '';
    dashboardData = null;
    revealedDraw = null;
    showToast('Signed out cleanly.', 'info');
    await initGateOrDashboard();
  });

  document.getElementById('refresh-btn').addEventListener('click', async () => {
    await loadDashboard();
    showToast('Dashboard refreshed.', 'info');
  });

  document.getElementById('copy-share-link-btn').addEventListener('click', async () => {
    const shareUrl = `${window.location.origin}/`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast(`Copied shareable user link: ${shareUrl}`, 'success');
    } catch (_) {
      showToast(`Share this URL with participants: ${shareUrl}`, 'info');
    }
  });

  for (const btn of document.querySelectorAll('.nav-tab')) {
    btn.addEventListener('click', () => selectMainTab(btn.dataset.tab));
  }

  for (const btn of document.querySelectorAll('.subfilter-btn')) {
    btn.addEventListener('click', () => {
      currentEntryFilter = btn.dataset.filter;
      selectedEntryIds.clear();
      for (const b of document.querySelectorAll('.subfilter-btn')) {
        b.classList.toggle('active', b.dataset.filter === currentEntryFilter);
      }
      renderEntriesPanel();
    });
  }

  document.getElementById('entries-search').addEventListener('input', renderEntriesPanel);

  document.getElementById('select-flagged-btn').addEventListener('click', () => {
    if (!dashboardData) return;
    selectedEntryIds.clear();
    for (const e of dashboardData.entries) {
      if (e.status === 'active' && e.isLikelyJunk) {
        selectedEntryIds.add(e.id);
      }
    }
    renderEntriesPanel();
    showToast(`Selected ${selectedEntryIds.size} flagged entry(s).`, 'info');
  });

  document.getElementById('bulk-junk-btn').addEventListener('click', () => {
    if (selectedEntryIds.size === 0) {
      showToast('Select at least one entry first.', 'error');
      return;
    }
    updateEntryStatus(Array.from(selectedEntryIds), 'junk');
  });

  document.getElementById('bulk-restore-btn').addEventListener('click', () => {
    if (selectedEntryIds.size === 0) {
      showToast('Select at least one junk entry first.', 'error');
      return;
    }
    updateEntryStatus(Array.from(selectedEntryIds), 'active');
  });

  document.getElementById('purge-junk-btn').addEventListener('click', () => {
    deleteEntriesForever([], true);
  });

  document.getElementById('randomise-btn').addEventListener('click', async () => {
    if (!dashboardData) return;
    if (
      dashboardData.latestDraw &&
      !window.confirm(
        'Generate a fresh random Secret Santa pairing for all active participants?'
      )
    ) {
      return;
    }
    const btn = document.getElementById('randomise-btn');
    btn.disabled = true;
    try {
      const avoidMutual = document.getElementById('avoid-mutual-checkbox').checked;
      const result = await apiJson('/api/admin/draw', {
        method: 'POST',
        body: JSON.stringify({ avoidMutual }),
      });
      revealedDraw = null;
      document.getElementById('reveal-error').classList.add('hidden');
      dashboardData = result.dashboard;
      renderDashboard();
      showToast(
        `Randomised ${result.participantCount} pairs! Enter your Secret Reveal Code to view them.`,
        'success'
      );
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
    }
  });

  document.getElementById('reveal-secret-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('reveal-error');
    errBox.classList.add('hidden');
    errBox.textContent = '';

    const secretInput = document.getElementById('reveal-secret-input');
    try {
      const result = await apiJson('/api/admin/draw/reveal', {
        method: 'POST',
        body: JSON.stringify({ secretCode: secretInput.value }),
      });
      secretInput.value = '';
      animateShuffleOnce = true;
      revealedDraw = result.latestDraw;
      renderDashboard();
      showToast('Assigned Secret Santa pairs unlocked!', 'success');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  document.getElementById('hide-reveal-btn').addEventListener('click', async () => {
    try {
      await apiJson('/api/admin/draw/hide', { method: 'POST' });
    } catch (_) {
      // ignore
    }
    revealedDraw = null;
    renderDashboard();
    showToast('Assigned pairs sealed again.', 'info');
  });

  document.getElementById('toggle-blur-btn').addEventListener('click', () => {
    hideReceivers = !hideReceivers;
    renderDrawPanel();
  });

  document.getElementById('toggle-lock-btn').addEventListener('click', async () => {
    if (!dashboardData) return;
    const nextLocked = !dashboardData.settings.drawLocked;
    try {
      await apiJson('/api/admin/draw/lock', {
        method: 'POST',
        body: JSON.stringify({ locked: nextLocked }),
      });
      showToast(nextLocked ? 'Draw locked.' : 'Draw unlocked.', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('export-csv-btn').addEventListener('click', () => {
    if (!revealedDraw?.pairings?.length) {
      showToast('Unlock the assigned pairs with your Secret Reveal Code first.', 'error');
      return;
    }
    window.location.href = '/api/admin/draw/export';
  });

  document.getElementById('exclusion-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiJson('/api/admin/exclusions', {
        method: 'POST',
        body: JSON.stringify({
          giverId: Number(document.getElementById('ex-giver').value),
          blockedId: Number(document.getElementById('ex-blocked').value),
          mutual: document.getElementById('ex-mutual').checked,
        }),
      });
      showToast('Exclusion rule added.', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Head Admin: Add Sub-Moderator directly
  document.getElementById('add-moderator-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiJson('/api/admin/seats', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('mod-name').value,
          email: document.getElementById('mod-email').value,
          password: document.getElementById('mod-password').value,
        }),
      });
      e.target.reset();
      showToast('Sub-Moderator seat added!', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Head Admin: Toggle invite self-registration
  document
    .getElementById('toggle-invite-reg-checkbox')
    .addEventListener('change', async (e) => {
      try {
        await apiJson('/api/admin/settings', {
          method: 'PATCH',
          body: JSON.stringify({
            inviteRegistrationEnabled: e.target.checked,
          }),
        });
        showToast(
          e.target.checked
            ? 'Invite-code registration enabled.'
            : 'Invite-code registration disabled (Head Admin direct add only).',
          'info'
        );
        await loadDashboard();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

  document.getElementById('toggle-invite-btn').addEventListener('click', () => {
    const inp = document.getElementById('invite-code-display');
    const btn = document.getElementById('toggle-invite-btn');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Hide' : 'Show';
  });

  document.getElementById('copy-invite-btn').addEventListener('click', async () => {
    if (!dashboardData?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(dashboardData.inviteCode);
      showToast('Invite code copied!', 'success');
    } catch (_) {
      showToast('Reveal and copy the invite code manually.', 'info');
    }
  });

  document.getElementById('rotate-invite-btn').addEventListener('click', async () => {
    if (
      !window.confirm(
        'Generate a new invite code? The previous code will stop working immediately.'
      )
    ) {
      return;
    }
    try {
      await apiJson('/api/admin/invite/rotate', { method: 'POST' });
      showToast('Admin invite code rotated.', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiJson('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          eventTitle: document.getElementById('set-title').value,
          giftBudget: document.getElementById('set-budget').value,
          exchangeDate: document.getElementById('set-date').value,
          eventNote: document.getElementById('set-note').value,
          submissionsOpen: document.getElementById('set-open').checked,
        }),
      });
      showToast('Event settings updated!', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document
    .getElementById('change-reveal-secret-form')
    .addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiJson('/api/admin/draw/secret', {
          method: 'POST',
          body: JSON.stringify({
            adminPassword: document.getElementById('secret-admin-password').value,
            newSecretCode: document.getElementById('secret-new-code').value,
          }),
        });
        e.target.reset();
        revealedDraw = null;
        showToast('Secret Reveal Code updated! Pairs re-sealed.', 'success');
        await loadDashboard();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

  const addModal = document.getElementById('add-entry-modal');
  document.getElementById('open-add-entry-btn').addEventListener('click', () => {
    addModal.classList.remove('hidden');
  });
  document.getElementById('close-add-modal-btn').addEventListener('click', () => {
    addModal.classList.add('hidden');
  });

  document.getElementById('admin-add-entry-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiJson('/api/admin/entries', {
        method: 'POST',
        body: JSON.stringify({
          fullName: document.getElementById('add-full-name').value,
          contact: document.getElementById('add-contact').value,
          interests: [],
          extraInterests: document.getElementById('add-interests').value,
          wishlist: document.getElementById('add-wishlist').value,
          dislikesAllergies: document.getElementById('add-allergies').value,
        }),
      });
      e.target.reset();
      addModal.classList.add('hidden');
      showToast('Participant added to pool.', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  initGateOrDashboard();
})();
