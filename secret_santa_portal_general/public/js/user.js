(function initUserPage() {
  const formView = document.getElementById('form-view');
  const closedView = document.getElementById('closed-view');
  const receiptView = document.getElementById('receipt-view');
  const form = document.getElementById('santa-form');
  const submitBtn = document.getElementById('submit-btn');
  const errorBox = document.getElementById('form-error');
  const interestChipsContainer = document.getElementById('interest-chips');
  const vibeGrid = document.getElementById('vibe-grid');
  const progressFill = document.getElementById('progress-fill');
  const progressPercent = document.getElementById('progress-percent');
  const toastStack = document.getElementById('toast-stack');

  const selectedInterests = new Set();
  let selectedVibe = 'Surprise Me';

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    toastStack.appendChild(el);
    window.setTimeout(() => el.remove(), 4200);
  }

  function setFormError(message) {
    if (!message) {
      errorBox.classList.add('hidden');
      errorBox.textContent = '';
      return;
    }
    errorBox.textContent = message;
    errorBox.classList.remove('hidden');
  }

  function renderInterestChips(options) {
    interestChipsContainer.innerHTML = '';
    for (const label of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'interest-chip';
      btn.textContent = label;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        if (selectedInterests.has(label)) {
          selectedInterests.delete(label);
          btn.classList.remove('selected');
          btn.setAttribute('aria-pressed', 'false');
        } else {
          selectedInterests.add(label);
          btn.classList.add('selected');
          btn.setAttribute('aria-pressed', 'true');
        }
        updateProgress();
      });
      interestChipsContainer.appendChild(btn);
    }
  }

  function renderVibeOptions(options) {
    vibeGrid.innerHTML = '';
    for (const label of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'vibe-card' + (label === selectedVibe ? ' selected' : '');
      btn.textContent = label;
      btn.addEventListener('click', () => {
        selectedVibe = label;
        for (const sibling of vibeGrid.querySelectorAll('.vibe-card')) {
          sibling.classList.toggle('selected', sibling.textContent === label);
        }
        updateProgress();
      });
      vibeGrid.appendChild(btn);
    }
  }

  function updateProgress() {
    let score = 0;
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    if (val('fullName').length >= 2) score += 20;
    if (val('contact').length >= 3) score += 20;
    if (selectedInterests.size > 0 || val('extraInterests').length >= 2) score += 20;
    if (val('wishlist').length >= 3) score += 20;
    if (val('dislikesAllergies') || val('favoriteTreat') || val('shirtSize') || val('santaNote')) {
      score += 20;
    }
    progressFill.style.width = `${score}%`;
    progressPercent.textContent = `${score}%`;
  }

  function renderReceipt(data) {
    document.getElementById('receipt-code').textContent = data.receiptCode;
    const dl = document.getElementById('receipt-details');
    dl.innerHTML = '';

    const rows = [
      ['Name', data.summary.fullName + (data.summary.preferredName ? ` (${data.summary.preferredName})` : '')],
      ['Group / Team', data.summary.groupName || '—'],
      [
        'Interests',
        [...(data.summary.interests || []), data.summary.extraInterests].filter(Boolean).join(', ') || '—',
      ],
      ['Gift Vibe', data.summary.vibeStyle || 'Surprise Me'],
      ['Wish List', data.summary.wishlist || '—'],
      ['Avoid / Allergies', data.summary.dislikesAllergies || 'None noted'],
    ];

    for (const [term, desc] of rows) {
      const dt = document.createElement('dt');
      dt.textContent = term;
      const dd = document.createElement('dd');
      dd.textContent = desc;
      dl.appendChild(dt);
      dl.appendChild(dd);
    }

    formView.classList.add('hidden');
    receiptView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function loadConfig() {
    try {
      const res = await fetch('/api/public/config');
      const cfg = await res.json();
      if (!res.ok) throw new Error(cfg.error || 'Failed to load event config.');

      document.getElementById('event-title').textContent = cfg.eventTitle;
      document.title = `${cfg.eventTitle} — Gift Profile`;
      document.getElementById('event-note').textContent = cfg.eventNote;
      document.getElementById('meta-budget').textContent = cfg.giftBudget || 'Flexible';
      document.getElementById('meta-date').textContent = cfg.exchangeDate || 'TBA';

      renderInterestChips(cfg.interestOptions || []);
      renderVibeOptions(cfg.vibeOptions || ['Surprise Me']);

      if (!cfg.submissionsOpen) {
        formView.classList.add('hidden');
        closedView.classList.remove('hidden');
      } else {
        closedView.classList.add('hidden');
        formView.classList.remove('hidden');
      }
      updateProgress();
    } catch (err) {
      showToast(err.message || 'Unable to reach server.', 'error');
    }
  }

  form.addEventListener('input', updateProgress);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setFormError('');

    const payload = {
      fullName: document.getElementById('fullName').value,
      preferredName: document.getElementById('preferredName').value,
      contact: document.getElementById('contact').value,
      groupName: document.getElementById('groupName').value,
      interests: Array.from(selectedInterests),
      extraInterests: document.getElementById('extraInterests').value,
      vibeStyle: selectedVibe,
      wishlist: document.getElementById('wishlist').value,
      dislikesAllergies: document.getElementById('dislikesAllergies').value,
      shirtSize: document.getElementById('shirtSize').value,
      favoriteTreat: document.getElementById('favoriteTreat').value,
      favoriteColor: document.getElementById('favoriteColor').value,
      avoidPairing: document.getElementById('avoidPairing').value,
      santaNote: document.getElementById('santaNote').value,
    };

    submitBtn.disabled = true;
    const prevText = submitBtn.textContent;
    submitBtn.textContent = 'Sealing Profile...';

    try {
      const res = await fetch('/api/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not submit your profile.');
      }
      showToast('Profile sealed into the North Pole list!', 'success');
      renderReceipt(data);
    } catch (err) {
      setFormError(err.message);
      showToast(err.message, 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  });

  document.getElementById('submit-another-btn').addEventListener('click', () => {
    form.reset();
    selectedInterests.clear();
    for (const chip of interestChipsContainer.querySelectorAll('.interest-chip')) {
      chip.classList.remove('selected');
      chip.setAttribute('aria-pressed', 'false');
    }
    selectedVibe = 'Surprise Me';
    for (const card of vibeGrid.querySelectorAll('.vibe-card')) {
      card.classList.toggle('selected', card.textContent === selectedVibe);
    }
    setFormError('');
    updateProgress();
    receiptView.classList.add('hidden');
    formView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  loadConfig();
})();
