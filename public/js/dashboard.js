/* ─── Dashboard View (Next Shift) ─────────────────────────────────────────── */

const DashboardView = {
  _refreshTimer: null,

  async init(settings) {
    this.settings = settings || {};
    await this.render();
    // Refresh countdown every minute
    clearInterval(this._refreshTimer);
    this._refreshTimer = setInterval(() => this.updateCountdown(), 1000);
  },

  destroy() {
    clearInterval(this._refreshTimer);
    this._refreshTimer = null;
  },

  // Rollover cutoff for the "Next In" card: once the store's effectively done for the
  // day, treat the roster as showing FROM tomorrow rather than today. 19:30 weekdays,
  // 18:30 Saturday, 16:30 Sunday. Independent of the physical store-closing time used
  // elsewhere (Team Calendar coverage gaps) — this is purely about when the dashboard
  // stops dwelling on a day that's already over.
  _nextInAnchorDate(today) {
    const pad = n => String(n).padStart(2, '0');
    const currentTime = `${pad(today.getHours())}:${pad(today.getMinutes())}`;
    const dow = today.getDay(); // 0=Sun … 6=Sat
    const cutoff = dow === 6 ? '18:30' : dow === 0 ? '16:30' : '19:30';
    if (currentTime < cutoff) return _fmtDateDash(today);
    const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);
    return _fmtDateDash(tomorrow);
  },

  // Kick off the dashboard's data requests. App.start() calls this before it
  // has finished loading settings, so on a cold open the two run in parallel
  // instead of back to back; render() picks the in-flight promise up if it's
  // still fresh.
  prefetch() {
    const today = new Date();
    const todayStr = _fmtDateDash(today);
    const future = new Date(today); future.setDate(future.getDate() + 60);
    const nextInAnchor = this._nextInAnchorDate(today);
    // One shifts request covering both the month summary (from the 1st) and
    // the 60-day upcoming list, split client-side.
    const monthStart = `${todayStr.slice(0, 7)}-01`;
    const monthEnd = _fmtDateDash(new Date(today.getFullYear(), today.getMonth() + 1, 0));
    const rangeEnd = _fmtDateDash(future) > monthEnd ? _fmtDateDash(future) : monthEnd;
    this._prefetched = {
      at: Date.now(), todayStr, nextInAnchor, monthStart, monthEnd,
      data: Promise.all([
        API.get(`/api/shifts?from=${monthStart}&to=${rangeEnd}`),
        API.get(`/api/colleagues/next-shifts?from=${nextInAnchor}&days=2&lite=1`).catch(() => null),
        API.get('/api/clock/today').catch(() => null),
      ]),
    };
    this._prefetched.data.catch(() => {});   // handled when render() awaits it
    return this._prefetched;
  },

  async render() {
    const el = document.getElementById('view-dashboard');
    if (!el.querySelector('.dash-wrap')) el.innerHTML = `<div class="dash-loading">Loading…</div>`;

    let pf = this._prefetched;
    if (!pf || Date.now() - pf.at > 5000 || pf.todayStr !== _fmtDateDash(new Date())) pf = this.prefetch();
    this._prefetched = null;   // one use only — later renders (after clocking in, etc.) fetch fresh
    const { todayStr, nextInAnchor, monthStart, monthEnd } = pf;

    let allShifts = [], nextIn = null, clockToday = null;
    try {
      [allShifts, nextIn, clockToday] = await pf.data;
    } catch (e) {
      // No data at all (no signal, nothing saved on the phone yet). Clocking in
      // or out must still work here — it's the one thing that can't wait.
      const queued = typeof ClockQueue !== 'undefined' ? await ClockQueue.all() : [];
      const ct = typeof ClockQueue !== 'undefined' ? ClockQueue.applyPending(null, queued, todayStr) : {};
      this._clockToday = ct;
      el.innerHTML = `
        <div class="dash-error">
          <div>📴 Couldn't load your rota — ${esc(e.message)}.</div>
          <div style="margin-top:6px;font-size:13px">You can still clock in and out; it'll be saved on your phone and sent when there's signal.</div>
          <div class="dash-clock-status" style="max-width:360px;margin:16px auto 0">
            ${ct.entry
              ? `<span class="dash-clock-in-time">🟢 Clocked in at ${ct.entry.clocked_in}${ct.entry.pending ? ' ⏳' : ''}</span>
                 <button class="btn btn-clock-out" onclick="DashboardView.clockOut()">Clock Out</button>`
              : `${ct.lastEntry ? `<span class="dash-clock-done">✓ Last clocked out at ${ct.lastEntry.clocked_out}${ct.lastEntry.pending ? ' ⏳' : ''}</span>` : ''}
                 <button class="btn btn-clock-in" onclick="DashboardView.clockIn()">Clock In</button>`}
          </div>
          <button class="dash-link" style="margin-top:14px" onclick="DashboardView.render()">Try again</button>
        </div>`;
      return;
    }
    // Clock actions saved on the phone with no signal show as already done.
    if (typeof ClockQueue !== 'undefined') {
      const queued = await ClockQueue.all();
      if (queued.length) clockToday = ClockQueue.applyPending(clockToday, queued, todayStr);
    }
    const shifts = allShifts.filter(s => s.date >= todayStr);
    const monthShifts = allShifts.filter(s => s.date >= monthStart && s.date <= monthEnd);
    this._clockToday = clockToday;

    const now = new Date();
    const ce  = clockToday?.entry || null;
    const clockedInNotOut = !!(ce && ce.clocked_in && !ce.clocked_out);

    // Normal upcoming: shifts that haven't ended yet
    let upcoming = shifts.filter(s => new Date(`${s.date}T${s.end_time}`) > now);

    // If clocked in but not out, keep TODAY's shift as the hero even after it ends,
    // so the dashboard shows a live timer instead of jumping to tomorrow's shift.
    const todayShift = shifts.find(s => s.date === todayStr);
    if (clockedInNotOut && todayShift && !upcoming.some(s => s.id === todayShift.id)) {
      upcoming = [todayShift, ...upcoming];
    }

    el.innerHTML = `
      <div class="dash-status-row">
        <span id="dash-rg-status"></span>
        <span id="dash-midnight-sync"></span>
      </div>
      ${this._jsonReminderBanner()}
      <div class="dash-wrap">
        <div class="dash-left-col">
          <div id="dash-hero"></div>
          <div id="dash-upcoming"></div>
        </div>
        <div class="dash-right-col">
          <div id="dash-month-summary"></div>
          <div id="dash-streak"></div>
          <div id="dash-payday"></div>
          <div id="dash-next-in"></div>
        </div>
      </div>
    `;
    const jrDismiss = document.getElementById('dashJsonReminderDismiss');
    if (jrDismiss) jrDismiss.addEventListener('click', () => this._dismissJsonReminder());

    if (upcoming.length === 0) {
      document.getElementById('dash-hero').innerHTML = `
        <div class="dash-no-shift">
          <div class="dash-no-shift-icon">☀️</div>
          <div class="dash-no-shift-msg">No upcoming shifts in the next 60 days</div>
          <button class="dash-link" onclick="App.navigate('shifts')">View all shifts →</button>
        </div>
      `;
    } else {
      await this.renderHero(upcoming[0], clockToday);
      this.renderUpcoming(upcoming.slice(1));
    }

    this.renderMonthSummary(monthShifts, todayStr);
    this.renderNextIn(nextIn, nextInAnchor, todayStr);
    this.renderStreak();          // fire-and-forget — own data fetch
    this.renderPaydayPredictor(); // fire-and-forget — non-critical widget, own data fetch
    this.renderRotageekStatus();  // likewise
    this.renderMidnightSync();    // likewise
  },

  // Small pill showing whether the app is connected to Rotageek right now.
  // Click it to go to the Import page, where the session is (re)connected.
  async renderRotageekStatus() {
    const el = document.getElementById('dash-rg-status');
    if (!el) return;
    try {
      const st = await API.rotageekStatus();
      const fmt = iso => {
        const d = new Date(iso);
        if (isNaN(d)) return '';
        const isToday = _fmtDateDash(d) === _fmtDateDash(new Date());
        const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        return isToday ? 'today ' + time
          : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + time;
      };
      let state, text, tip;
      if (st.connected && st.auth_fail_count > 0) {
        state = 'warn';
        text = 'Rotageek: retrying';
        tip = `Rotageek turned the session down ${st.auth_fail_count} time(s) in a row; the app keeps trying before it disconnects`;
      } else if (st.connected) {
        state = 'ok';
        text = 'Rotageek connected';
        tip = st.last_ok_at ? 'Last reached Rotageek ' + fmt(st.last_ok_at)
          : st.connected_at ? 'Connected since ' + fmt(st.connected_at)
          : 'Session stored';
        if (st.session_expires_at) tip += ' · session expires ' + fmt(new Date(st.session_expires_at).toISOString());
      } else if (st.session_expired) {
        state = 'err';
        text = 'Rotageek disconnected';
        tip = 'The Rotageek session expired' + (st.disconnected_at ? ' (' + fmt(st.disconnected_at) + ')' : '') + '. Log in again on the Import page';
      } else {
        state = 'off';
        text = 'Rotageek not connected';
        tip = 'Connect Rotageek on the Import page';
      }
      el.innerHTML = `
        <button class="dash-sync-pill dash-rg-pill dash-rg-${state}" title="${esc(tip)} — click to open Import" onclick="App.navigate('import')">
          <span class="dash-rg-dot"></span>
          <span>${esc(text)}</span>
        </button>`;
    } catch (e) { /* non-critical — no pill */ }
  },

  // Small status pill for the automatic midnight sync (the server sends no push for it).
  // Always shows the latest run and updates in place each time; click it for the audit log.
  async renderMidnightSync() {
    const el = document.getElementById('dash-midnight-sync');
    if (!el) return;
    try {
      const { last } = await API.get('/api/rotageek/midnight-sync-status');
      if (!last || !last.at) return;
      const at = new Date(last.at);
      const isToday = _fmtDateDash(at) === _fmtDateDash(new Date());
      const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      const day = isToday ? 'today' : at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
      const bits = [];
      if (last.imported) bits.push(last.imported + ' new');
      if (last.changed)  bits.push(last.changed + ' changed');
      if (last.removed)  bits.push(last.removed + ' removed');
      const text = !last.ok ? 'Midnight sync failed'
        : bits.length ? 'Midnight sync: ' + bits.join(', ')
        : 'Midnight sync: no changes';
      const tip = !last.ok ? (last.error || 'Unknown error') : 'Automatic daily sync with Rotageek';
      el.innerHTML = `
        <button class="dash-sync-pill${last.ok ? '' : ' dash-sync-fail'}" title="${esc(tip)} — click for the audit log" onclick="App.navigate('audit')">
          <span>${last.ok ? '🌙' : '⚠️'}</span>
          <span>${esc(text)}</span>
          <span class="dash-sync-when">${esc(day)} ${esc(time)}</span>
        </button>`;
    } catch (e) { /* non-critical — no pill */ }
  },

  // Countdown to the next predicted payday + an estimate of what it'll be, derived
  // from the gap between your last couple of logged payment dates and the current
  // month's Shifts Est. (same math Payslips uses). Best-effort — silently no-ops
  // if there isn't enough payslip history to extrapolate from yet.
  async renderPaydayPredictor() {
    const el = document.getElementById('dash-payday');
    if (!el) return;
    try {
      const payslips = (await API.getPayslips({}))
        .filter(p => p.payment_date)
        .sort((a, b) => b.payment_date.localeCompare(a.payment_date));
      if (!payslips.length) { el.innerHTML = ''; return; }

      const latest = payslips[0];
      const prev   = payslips[1];
      const latestDate = new Date(latest.payment_date + 'T00:00:00');

      let gapDays = 30;
      if (prev) {
        const prevDate = new Date(prev.payment_date + 'T00:00:00');
        const gap = Math.round((latestDate - prevDate) / 86400000);
        if (gap >= 20 && gap <= 40) gapDays = gap; // sanity guard against odd/duplicate data
      }

      const today = new Date(); today.setHours(0, 0, 0, 0);
      let nextPayDate = new Date(latestDate);
      nextPayDate.setDate(nextPayDate.getDate() + gapDays);
      while (nextPayDate <= today) nextPayDate.setDate(nextPayDate.getDate() + gapDays);

      const daysUntil = Math.round((nextPayDate - today) / 86400000);
      const nextPayDateStr = nextPayDate.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

      // Best guess at which pay period this next payday covers: the month after
      // the latest payslip already on file, if that period hasn't been added yet.
      const [ly, lm] = latest.month.split('-').map(Number);
      const targetDate  = new Date(ly, lm, 1); // lm is 1-indexed, so this lands on next month
      const targetMonth = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, '0')}`;
      const hasPayslipAlready = payslips.some(p => p.month === targetMonth);

      let predictedGross = null;
      if (!hasPayslipAlready) {
        const monthly = await API.getMonthlyReport({ year: targetDate.getFullYear().toString() });
        const m = monthly.find(x => x.month === targetMonth);
        if (m) predictedGross = (m.scheduled_pay || 0) + (m.leave_pay || 0);
      }

      el.innerHTML = `
        <div class="dash-card">
          <div class="dash-section-title">💰 Next Payday</div>
          <div class="dash-payday-main">
            <span class="dash-payday-days">${daysUntil <= 0 ? 'Today' : daysUntil + ' day' + (daysUntil !== 1 ? 's' : '')}</span>
            <span class="dash-payday-date">${nextPayDateStr}</span>
          </div>
          ${predictedGross != null ? `
            <div class="dash-kv">
              <span>Predicted gross</span>
              <strong class="money">£${predictedGross.toFixed(2)}</strong>
            </div>
            <div class="dash-footnote">From logged shifts so far — not a guarantee</div>
          ` : ''}
        </div>`;
    } catch (e) {
      el.innerHTML = ''; // non-critical — fail silently rather than showing a broken card
    }
  },

  // Days-in-a-row card: current run of consecutive worked days (completed shifts)
  // and the best run on record. Alive if it includes today or ended yesterday.
  // Leave days don't break a run; they're shown as a separate figure.
  async renderStreak() {
    const el = document.getElementById('dash-streak');
    if (!el) return;
    try {
      const s = await API.getStreak();
      if (!s || !s.longest) { el.innerHTML = ''; return; }
      const days = n => `${n} day${n !== 1 ? 's' : ''}`;
      const fmt = d => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
      // Leave keeps the run going but is its own figure, never added to worked days.
      const leave = n => n ? ` + ${n} leave` : '';
      const sub = s.current ? `since ${fmt(s.current_start)}` : 'no run going right now';
      el.innerHTML = `
        <div class="dash-card">
          <div class="dash-section-title">🔥 Days in a row</div>
          <div class="dash-payday-main">
            <span class="dash-payday-days">${s.current ? days(s.current) : '—'}</span>
            <span class="dash-payday-date">${esc(sub)}</span>
          </div>
          ${s.current_leave ? `<div class="dash-kv"><span>Leave days (kept it going)</span><strong>${s.current_leave}</strong></div>` : ''}
          <div class="dash-kv">
            <span>Best ever</span>
            <strong>${days(s.longest)}${leave(s.longest_leave)}${s.longest_start ? ` · ${fmt(s.longest_start)}` : ''}</strong>
          </div>
        </div>`;
    } catch (e) {
      el.innerHTML = ''; // non-critical
    }
  },

  // Compact month-at-a-glance card: worked/pay so far vs the full scheduled month
  renderMonthSummary(monthShifts, todayStr) {
    const el = document.getElementById('dash-month-summary');
    if (!el) return;
    if (!monthShifts || !monthShifts.length) { el.innerHTML = ''; return; }

    const done = monthShifts.filter(s => s.completed);
    const workedHours = done.reduce((t, s) => t + (s.hours_worked || 0), 0);
    const paySoFar    = done.reduce((t, s) => t + (s.calculated_pay || 0), 0);
    const schedHours  = monthShifts.reduce((t, s) => t + (s.hours_worked || 0), 0);
    const schedPay    = monthShifts.reduce((t, s) => t + (s.calculated_pay || 0), 0);
    const shiftsLeft  = monthShifts.filter(s => !s.completed && s.date >= todayStr).length;

    const monthName = new Date(todayStr + 'T12:00:00').toLocaleDateString('en-GB', { month: 'long' });
    const fmtH = h => (Math.round(h * 10) / 10) + 'h';
    // Whole pounds: three tiles share a narrow column, and pence don't help at a glance.
    const fmtP = p => `<span class="money">£${Math.round(p).toLocaleString('en-GB')}</span>`;

    const tile = (label, value, sub) => `
      <div class="dash-tile">
        <div class="dash-tile-label">${label}</div>
        <div class="dash-tile-value">${value}</div>
        ${sub ? `<div class="dash-tile-sub">${sub}</div>` : ''}
      </div>`;

    el.innerHTML = `
      <div class="dash-card">
        <div class="dash-section-title">📅 ${monthName}</div>
        <div class="dash-tiles">
          ${tile('Worked', fmtP(paySoFar), fmtH(workedHours))}
          ${tile('Month est.', fmtP(schedPay), fmtH(schedHours))}
          ${tile('Shifts left', shiftsLeft)}
        </div>
      </div>
    `;
  },

  // Monday date (YYYY-MM-DD) of the current week -- used as the dismiss key so the
  // banner reappears fresh each week rather than staying hidden forever.
  _currentMondayKey() {
    const d = new Date();
    const dow = (d.getDay() + 6) % 7; // Mon=0..Sun=6
    d.setDate(d.getDate() - dow);
    return _fmtDateDash(d);
  },

  // Reminder card: nudge to upload last week's team JSON early in the week, when it's
  // still useful. Dismissible for the current week only (localStorage), shows Mon-Wed.
  _jsonReminderBanner() {
    const dow = new Date().getDay(); // 0=Sun..6=Sat
    if (dow !== 1 && dow !== 2 && dow !== 3) return '';
    const weekKey = this._currentMondayKey();
    if (localStorage.getItem('jsonReminderDismissed') === weekKey) return '';
    return `
      <div id="dashJsonReminder" class="dash-banner">
        <span class="dash-banner-icon">📸</span>
        <div class="dash-banner-text">
          <div class="dash-banner-title">Upload last week's team JSON</div>
          <div class="dash-banner-sub">Keeps everyone's Team Calendar accurate — screenshot last week's Rotageek team schedule and run it through Team Upload.</div>
        </div>
        <div class="dash-banner-actions">
          <button class="btn btn-primary btn-sm" onclick="App.navigate('team-upload')">Upload now</button>
        </div>
        <button class="dash-banner-close" id="dashJsonReminderDismiss" title="Hide for this week" aria-label="Hide for this week">✕</button>
      </div>`;
  },

  _dismissJsonReminder() {
    localStorage.setItem('jsonReminderDismissed', this._currentMondayKey());
    const el = document.getElementById('dashJsonReminder');
    if (el) el.remove();
  },

  async renderHero(shift, clockToday) {
    // Fetch colleagues working the same shift (clock state passed in from render).
    // Weather is deliberately NOT awaited here — it's a live call to Open-Meteo,
    // an external API with no guaranteed response time, and awaiting it here
    // meant a slow/flaky Open-Meteo response stalled the whole hero card (and
    // by extension the rest of the dashboard, since render() awaits this).
    // It's now fetched in the background after the hero paints and dropped
    // into its own slot once (if) it resolves.
    if (clockToday === undefined) clockToday = this._clockToday || null;
    // Colleagues are filled in the same way once their request lands, so the
    // hero paints on the first round trip rather than the second.
    const colleaguesP = API.get(`/api/working-with/${shift.date}?start_time=${shift.start_time}&end_time=${shift.end_time}`).catch(() => []);

    const el = document.getElementById('dash-hero');
    const isToday  = shift.date === _fmtDateDash(new Date());
    const isTomorrow = shift.date === _fmtDateDash(new Date(Date.now() + 86400000));
    const ceLive     = !!(clockToday?.entry && clockToday.entry.clocked_in && !clockToday.entry.clocked_out);
    const isOngoing  = this._isOngoing(shift.date, shift.start_time, shift.end_time) || ceLive;

    const dayFull      = this._fullDay(shift.date);
    const dateFormatted = this._longDate(shift.date);
    const duration     = this._duration(shift.start_time, shift.end_time);
    const countdown    = this._countdown(shift.date, shift.start_time, shift.end_time);

    let badgeClass, badgeText;
    if (isOngoing)       { badgeClass = 'dash-status-live';     badgeText = '● ON SHIFT'; }
    else if (isToday)    { badgeClass = 'dash-status-today';    badgeText = 'TODAY'; }
    else if (isTomorrow) { badgeClass = 'dash-status-tomorrow'; badgeText = 'TOMORROW'; }
    else {
      const d = new Date(shift.date + 'T12:00:00');
      const diffDays = Math.round((d - new Date(_fmtDateDash(new Date()) + 'T12:00:00')) / 86400000);
      badgeClass = 'dash-status-future';
      badgeText  = diffDays < 7
        ? d.toLocaleDateString('en-GB', { weekday: 'long' }).toUpperCase()
        : `IN ${diffDays} DAYS`;
    }

    const colleagueHtml = colleagues => colleagues.length > 0
      ? `<div class="dash-colleagues-label">👥 Working with</div>
         <div class="dash-colleagues-list">
           ${colleagues.map(c => `<span class="dash-colleague-chip${c.relation === 'crossover' ? ' dash-colleague-chip-crossover' : ''}"${c.note ? ` title="${esc(c.note)}"` : ''}>${c.relation === 'crossover' ? '🔄 ' : ''}${esc(c.name)}</span>`).join('')}
         </div>`
      : `<div class="dash-colleagues-label dash-colleagues-none">👤 No colleagues recorded for this shift</div>`;

    el.innerHTML = `
      <div class="dash-hero-card${isOngoing ? ' dash-hero-live' : ''}">
        <div class="dash-hero-top">
          <div>
            <div class="dash-hero-label">${ceLive ? 'Current Shift' : 'Next Shift'}</div>
            <div class="dash-hero-day">${dayFull}</div>
            <div class="dash-hero-date">${dateFormatted}</div>
          </div>
          <span class="dash-status ${badgeClass}">${badgeText}</span>
        </div>
        <div class="dash-hero-body">

        <div class="dash-hero-time">${shift.start_time} <span class="dash-arrow">→</span> ${shift.end_time}</div>

        <div class="dash-hero-meta">
          <span class="dash-meta-pill">⏱ ${duration}</span>
          ${(() => {
            const sched = shift.break_scheduled_minutes || 0;
            const bt = shift.break_taken;
            const actual = bt === 'none' ? 0 : bt === 'half' ? Math.round(sched / 2) : sched;
            return actual > 0 ? `<span class="dash-meta-pill">☕ ${actual}m break</span>` : '';
          })()}
          ${shift.is_bank_holiday ? `<span class="dash-meta-pill dash-meta-bh">🏦 Bank Holiday</span>` : ''}
        </div>

        <div id="dashWeatherSlot"></div>

        ${(() => {
          const ce = clockToday?.entry || null;
          const live = !!(ce && ce.clocked_in && !ce.clocked_out);
          const t = this._timerState(shift, ce, live);
          if (!t.text) return '';
          const payHtml = isOngoing ? this._renderPayCounter(shift) : '';
          return `<div class="dash-countdown${t.over ? ' dash-countdown-over' : ''}" id="dashCountdown"
            data-date="${shift.date}" data-start="${shift.start_time}" data-end="${shift.end_time}"
            data-live="${live ? '1' : '0'}" data-clockin="${ce?.clocked_in || ''}">
            ${t.text}
          </div>${payHtml}`;
        })()}

        <div class="dash-colleagues dash-colleagues-clickable" id="dashColleagues" title="Tap to see who you're working with">
          <div class="dash-colleagues-label">👥 Working with</div>
          <div class="dash-colleagues-list"><span class="dash-colleague-chip dash-chip-loading">…</span></div>
        </div>

        ${shift.notes ? `<div class="dash-notes"><span class="dash-notes-icon">📝</span>${esc(shift.notes)}</div>` : ''}

        ${(() => {
          // `entry` is the OPEN clock entry (clocked in, not out) — null between
          // shifts on a split-shift day, not just before the first one.
          const ce = clockToday?.entry || null;
          const last = clockToday?.lastEntry || null;
          const waiting = e => e && e.pending ? ' <span class="dash-clock-pending">⏳ waiting to send</span>' : '';
          // On a phone the button sits at the bottom of a card that grows during a
          // shift (weather, pay counter, colleagues, notes), so it could end up below
          // the fold. When it matters — clocked in, or the shift is today — it is
          // pinned above the tab bar instead (see .dash-clock-float in theme.css).
          const float = ce || isToday ? ' dash-clock-float' : '';
          if (ce) {
            return `<div class="dash-clock-status${float}">
              <span class="dash-clock-in-time">🟢 Clocked in at ${ce.clocked_in}${waiting(ce)}</span>
              <button class="btn btn-clock-out" onclick="DashboardView.clockOut()">Clock Out</button>
            </div>`;
          } else if (last && last.clocked_out) {
            return `<div class="dash-clock-status${float}">
              <span class="dash-clock-done">✓ Last clocked out at ${last.clocked_out}${waiting(last)}</span>
              <button class="btn btn-clock-in" onclick="DashboardView.clockIn()">Start Next Shift</button>
            </div>`;
          } else {
            return `<div class="dash-clock-status${float}">
              <button class="btn btn-clock-in" onclick="DashboardView.clockIn()">Clock In</button>
            </div>`;
          }
        })()}
        </div>
      </div>
    `;

    const colleaguesEl = el.querySelector('#dashColleagues');
    colleaguesEl.addEventListener('click', () => this.showWorkingWithModal(shift));
    colleaguesP.then(colleagues => { if (colleaguesEl.isConnected) colleaguesEl.innerHTML = colleagueHtml(colleagues); });

    // Background-fill the weather slot — see the comment above on why this
    // isn't awaited before the hero renders. If the user's already navigated
    // away by the time this resolves, the slot just won't exist any more.
    API.getCommuteWeather(shift.date, shift.start_time, shift.end_time).catch(() => null).then(weather => {
      const slot = document.getElementById('dashWeatherSlot');
      if (slot) slot.outerHTML = this._renderWeatherBadges(weather) || '<div id="dashWeatherSlot"></div>';
    });
  },

  // Commute weather badges (V2.0 Phase 2.1) — shown on the hero card when a
  // home postcode is configured in Settings and the shift is within the
  // forecast horizon (~15 days).
  _renderWeatherBadges(weather) {
    if (!weather || !weather.available) return '';
    const leg = (icon, label, point) => {
      if (!point) return '';
      const alertsHtml = point.alerts && point.alerts.length
        ? point.alerts.map(a => ` <span class="dash-weather-alert">${a.icon} ${a.text}</span>`).join('')
        : '';
      return `<div class="dash-weather-chip" title="${label} at ${point.time}">
        <span class="dash-weather-leg">${icon} ${label}</span>
        <span class="dash-weather-val">${point.icon} ${Math.round(point.temp)}°C <span class="dash-weather-time">${point.time}</span></span>${alertsHtml}
      </div>`;
    };
    const rows = leg('🚗', 'Commute To', weather.commute_to)
      + leg('🚶', 'Commute Home', weather.commute_home)
      // Delivery weather only appears on delivery days — the server decides
      // that from the delivery schedule, so there's nothing to check here.
      + leg('📦', 'Delivery', weather.delivery);
    if (!rows) return '';
    return `<div class="dash-weather-box">${rows}</div>`;
  },

  _thr(dir, kind) {
    const st = window.App?.settings || {};
    const v = st[`clock_${dir}_${kind}_threshold`]
      ?? st[`clock_${kind}_threshold`]
      ?? 5;
    return parseInt(v, 10) || 0;
  },

  // Clocking in a little early is normal (getting changed, a coffee), so the
  // "why are you early?" question waits until you're more than 15 minutes
  // early — or more than the Settings threshold, if that's set higher. Under
  // that it still counts as early in the stats; it just doesn't ask.
  // (Shared with the Clock In/Out page, which loads later.)
  EARLY_IN_ASK_MINS: 15,
  earlyInAskMins() { return Math.max(this._thr('in', 'early'), this.EARLY_IN_ASK_MINS); },

  _timeDiffMins(actualHHMM, scheduledHHMM) {
    if (!actualHHMM || !scheduledHHMM) return 0;
    const [ah, am] = actualHHMM.split(':').map(Number);
    const [sh, sm] = scheduledHHMM.split(':').map(Number);
    return (ah * 60 + am) - (sh * 60 + sm);
  },

  _promptReason(diff, isClockOut = false) {
    return new Promise(resolve => {
      const direction = diff > 0 ? 'late' : 'early';
      const absMins   = Math.abs(diff);
      const lateInReasons   = ['🚌 Transport / traffic', '😴 Overslept', '🏥 Personal matter', '📋 Manager approved', '✏️ Other…'];
      const earlyInReasons  = ['⚡ Arrived early', '📋 Agreed with manager', '🏃 Beat the traffic', '✏️ Other…'];
      const lateOutReasons  = ['💼 Required to work', '🙋 Manager asked to stay', '🏪 Busy / couldn\'t leave', '📋 Manager approved', '✏️ Other…'];
      const earlyOutReasons = ['✅ Shift ended early', '📋 Manager agreed', '🏥 Personal matter', '✏️ Other…'];
      const reasons = isClockOut
        ? (diff > 0 ? lateOutReasons : earlyOutReasons)
        : (diff > 0 ? lateInReasons  : earlyInReasons);
      const opts = reasons.map((r, i) =>
        `<label style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;cursor:pointer;border:1px solid var(--border)">
          <input type="radio" name="dashReason" value="${r}" style="accent-color:var(--primary)" ${i===0?'checked':''} />
          <span style="font-size:14px">${r}</span>
        </label>`
      ).join('');
      const html = `
        <p style="color:var(--text-muted);font-size:13px;margin:0 0 14px">
          You're clocking ${direction} by <strong>${absMins} min</strong>. Please select a reason:
        </p>
        <div style="display:flex;flex-direction:column;gap:6px">${opts}</div>
        <div id="dashOtherWrap" style="display:none;margin-top:10px">
          <input type="text" id="dashOtherText" class="form-control" placeholder="Describe reason…" maxlength="120" />
        </div>
        <div style="display:flex;gap:8px;margin-top:18px">
          <button class="btn btn-primary" id="dashReasonConfirm" style="flex:1">Confirm</button>
          <button class="btn btn-ghost" id="dashReasonSkip">Skip</button>
        </div>`;
      Modal.open('Reason for clocking ' + direction, html);
      document.querySelectorAll('input[name="dashReason"]').forEach(r =>
        r.addEventListener('change', () => {
          const isOther = r.value.startsWith('✏️');
          document.getElementById('dashOtherWrap').style.display = isOther ? '' : 'none';
          if (isOther) document.getElementById('dashOtherText').focus();
        })
      );
      document.getElementById('dashReasonSkip').addEventListener('click', () => { Modal.close(); resolve(null); });
      document.getElementById('dashReasonConfirm').addEventListener('click', () => {
        const selected = document.querySelector('input[name="dashReason"]:checked')?.value || '';
        const note = selected.startsWith('✏️')
          ? (document.getElementById('dashOtherText').value.trim() || 'Other')
          : selected;
        Modal.close(); resolve(note);
      });
    });
  },

  // Current clock state for the reason/break prompts. A short timeout and the
  // copy loaded with the page as fallback: with weak signal at work, waiting
  // on this must never hold up clocking in.
  async _clockState() {
    return API.get('/api/clock/today', { timeout: 4000 }).catch(() => this._clockToday || null);
  },

  // Send a clock action, or save it on the phone if there's no signal.
  async _submitClock(kind, extra) {
    try {
      const r = await ClockQueue.submit(kind, extra);
      if (r.queued) {
        showToast(`📶 No signal — clock-${kind} at ${extra.time} saved on your phone. It'll send by itself once you have signal.`, 'warning');
        NetStatus.refreshPending();
      }
      return r;
    } catch (e) {
      showToast(`Clock ${kind} failed: ${e.message}`, 'error');
      return null;
    }
  },

  async clockIn() {
    const now  = new Date();
    const hhmm = String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    const clockData = await this._clockState();
    const schedStart = clockData?.shift?.start_time || null;
    const diff = this._timeDiffMins(hhmm, schedStart);
    let note = null;
    if (diff > this._thr('in','late') || diff < -this.earlyInAskMins()) note = await this._promptReason(diff);
    // Same as the dedicated Clock In/Out page: fire in parallel with the clock-in
    // itself so a slow/refused GPS fix never delays it.
    const fix = typeof V5Tracker !== 'undefined' ? V5Tracker.clockLocation('in') : null;
    const r = await this._submitClock('in', { time: hhmm, note });
    if (r) await this.render();
    fix?.then(pos => { if (pos) V5Tracker.event({ type: 'clock_in', detail: hhmm }); });
  },

  async clockOut() {
    const now  = new Date();
    const hhmm = String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    const clockData = await this._clockState();
    const schedEnd = clockData?.shift?.end_time || null;
    const diff = this._timeDiffMins(hhmm, schedEnd);
    // Prompt when clocking out early or late beyond the configured leeway window
    let note = null;
    if (diff < -this._thr('out','early') || diff > this._thr('out','late')) note = await this._promptReason(diff, true);
    const fix = typeof V5Tracker !== 'undefined' ? V5Tracker.clockLocation('out') : null;
    fix?.then(pos => { if (pos) V5Tracker.event({ type: 'clock_out', detail: hhmm }); });
    const r = await this._submitClock('out', { time: hhmm, note });
    if (!r) return;

    if (r.queued) {
      // Offline: still ask about the break now, while it's fresh, and send the
      // answer along with the clock-out when it goes.
      const breakResult = await this._promptBreak(clockData?.shift?.break_scheduled_minutes || 0);
      if (breakResult) await ClockQueue.update({ ...r.item, breakResult });
      await this.render();
      return;
    }

    // Ask about the break and mark the linked shift complete (same as the Clock In/Out page).
    // Every way this can fall through says so out loud — a shift quietly staying
    // incomplete is worse than a noisy toast, since you only notice weeks later.
    // The server has already completed the shift this clock-out belongs to and
    // says which in its response. Never re-derive it from "nearest to now": on a
    // split day that can be the NEXT shift, which then got marked complete
    // before it had even started.
    const clockOutRes = r.data;
    const shift = clockOutRes?.completed_shift || clockData?.shift;
    if (!shift?.id) {
      showToast("Clocked out ✓ — no shift on today's rota to mark complete", 'warning');
    } else {
      const breakResult = await this._promptBreak(shift.break_scheduled_minutes || 0);
      if (breakResult === null) {
        showToast('Clocked out ✓ — shift NOT marked complete (break question cancelled)', 'warning');
      } else {
        try {
          await API.patch('/api/shifts/bulk-complete', {
            ids: [shift.id],
            completed: true,
            break_taken: breakResult.break_taken,
            break_taken_minutes: breakResult.break_taken_minutes,
          });
          showToast('Shift marked complete ✓', 'success');
        } catch (e) {
          showToast('Clocked out, but marking the shift complete failed: ' + e.message, 'error');
        }
      }
    }
    await this.render();
  },

  // Break prompt on clock-out (mirrors the Clock In/Out page)
  _promptBreak(scheduledMins) {
    // No break on the rota for this shift: nothing to ask, it's "no break taken".
    if (!scheduledMins) return Promise.resolve({ break_taken: 'none', break_taken_minutes: 0 });
    return new Promise(resolve => {
      const schedLabel = scheduledMins ? `${scheduledMins} min` : 'none scheduled';
      const html = `
        <p style="color:var(--text-muted);font-size:13px;margin:0 0 16px">
          Scheduled break: <strong>${schedLabel}</strong>. How much break did you take?
        </p>
        <div style="display:flex;flex-direction:column;gap:8px" id="dashBreakOpts">
          ${scheduledMins ? `
          <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;cursor:pointer;border:1px solid var(--border)">
            <input type="radio" name="dashBreak" value="full" style="accent-color:var(--primary)" />
            <span style="font-size:14px">Full break (${scheduledMins} min)</span>
          </label>
          <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;cursor:pointer;border:1px solid var(--border)">
            <input type="radio" name="dashBreak" value="partial" style="accent-color:var(--primary)" />
            <span style="font-size:14px">Shorter break…</span>
          </label>` : ''}
          <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;cursor:pointer;border:1px solid var(--border)">
            <input type="radio" name="dashBreak" value="none" style="accent-color:var(--primary)" checked />
            <span style="font-size:14px">No break taken</span>
          </label>
        </div>
        <div id="dashPartialWrap" style="display:none;margin-top:10px">
          <label style="font-size:13px;color:var(--text-muted);margin-bottom:4px;display:block">Minutes taken:</label>
          <input type="number" id="dashPartialMins" class="form-control" min="1" max="${scheduledMins - 1 || 60}"
            value="${Math.floor(scheduledMins / 2) || 15}" style="width:120px" />
        </div>
        <div style="display:flex;gap:8px;margin-top:18px">
          <button class="btn btn-primary" id="dashBreakConfirm" style="flex:1">Confirm</button>
          <button class="btn btn-ghost" id="dashBreakSkip">Skip</button>
        </div>`;
      Modal.open('Break taken', html);
      document.querySelectorAll('input[name="dashBreak"]').forEach(r =>
        r.addEventListener('change', () => {
          document.getElementById('dashPartialWrap').style.display = r.value === 'partial' ? '' : 'none';
        })
      );
      document.getElementById('dashBreakSkip').addEventListener('click', () => { Modal.close(); resolve(null); });
      document.getElementById('dashBreakConfirm').addEventListener('click', () => {
        const selected = document.querySelector('input[name="dashBreak"]:checked')?.value || 'none';
        let break_taken = selected, break_taken_minutes;
        if (selected === 'full')         break_taken_minutes = scheduledMins;
        else if (selected === 'partial') break_taken_minutes = parseInt(document.getElementById('dashPartialMins').value, 10) || Math.floor(scheduledMins / 2);
        else                             break_taken_minutes = 0;
        Modal.close();
        resolve({ break_taken, break_taken_minutes });
      });
    });
  },

  renderUpcoming(shifts) {
    const el = document.getElementById('dash-upcoming');
    if (!shifts.length) { el.innerHTML = ''; return; }

    this._upcomingById = {};
    const rows = shifts.slice(0, 7).map((s, i) => {
      this._upcomingById[s.id ?? i] = s;
      const d = new Date(s.date + 'T12:00:00');
      const dayShort = d.toLocaleDateString('en-GB', { weekday: 'short' });
      const dateStr  = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
      const dur = this._duration(s.start_time, s.end_time);
      return `
        <button type="button" class="dash-upcoming-row dash-upcoming-clickable" data-shift-id="${s.id ?? i}" title="Tap to see who you're working with">
          <span class="dash-date-badge st-${shiftType(s.start_time)}"><span class="dash-date-badge-dow">${dayShort}</span><span class="dash-date-badge-num">${d.getDate()}</span></span>
          <span class="dash-upcoming-main">
            <span class="dash-upcoming-time">${s.start_time} – ${s.end_time}</span>
            <span class="dash-upcoming-date">${dateStr} · ${dur} ${shiftTypePill(s.start_time)}</span>
          </span>
          <span class="dash-upcoming-who" aria-hidden="true">👥 ›</span>
        </button>
      `;
    }).join('');

    el.innerHTML = `
      <div class="dash-card">
        <div class="dash-card-head">
          <div class="dash-section-title">Coming Up</div>
          <button class="dash-link" onclick="App.navigate('shifts')">All shifts →</button>
        </div>
        <div class="dash-upcoming-list">${rows}</div>
        <div class="dash-footnote">Tap a shift to see who you're working with</div>
      </div>
    `;

    el.querySelectorAll('.dash-upcoming-clickable').forEach(row => {
      row.addEventListener('click', () => {
        const s = this._upcomingById[row.getAttribute('data-shift-id')];
        if (s) this.showWorkingWithModal(s);
      });
    });
  },

  // Modal: who's working the same shift, and their times
  async showWorkingWithModal(shift) {
    const d = new Date(shift.date + 'T12:00:00');
    const dayFull = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    Modal.open(`Working with — ${dayFull}`, `<p style="color:var(--text-muted)">Loading…</p>`);

    let colleagues = [];
    try {
      colleagues = await API.get(`/api/working-with/${shift.date}?start_time=${shift.start_time}&end_time=${shift.end_time}`);
    } catch (_) {}

    const overlapC   = colleagues.filter(c => c.relation !== 'crossover');
    const crossoverC = colleagues.filter(c => c.relation === 'crossover');

    const rowHtml = (c, isCrossover) => `
      <div style="padding:10px 12px;border:1px solid var(--border);border-left:3px solid ${isCrossover ? 'var(--warning, #f59e0b)' : 'var(--primary)'};border-radius:8px">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="font-weight:600">${esc(c.name)}</span>
          <span style="color:var(--text-muted);font-size:13.5px">
            ${c.shift_type === 'leave' ? 'Annual Leave' : `${c.start_time || '?'} – ${c.end_time || '?'}`}
          </span>
        </div>
        ${c.note ? `<div style="font-size:11.5px;color:var(--warning, #f59e0b);margin-top:4px">🔄 ${esc(c.note)}</div>` : ''}
      </div>
    `;

    const body = colleagues.length > 0
      ? `
        <div style="margin-bottom:14px;color:var(--text-muted);font-size:13.5px">
          Your shift: <strong>${shift.start_time} – ${shift.end_time}</strong>
        </div>
        ${overlapC.length ? `
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:8px">👥 Working with you</div>
          <div style="display:flex;flex-direction:column;gap:8px${crossoverC.length ? ';margin-bottom:18px' : ''}">
            ${overlapC.map(c => rowHtml(c, false)).join('')}
          </div>
        ` : ''}
        ${crossoverC.length ? `
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--warning, #f59e0b);margin-bottom:8px">🔄 Crossing over (within 15 min)</div>
          <div style="display:flex;flex-direction:column;gap:8px">
            ${crossoverC.map(c => rowHtml(c, true)).join('')}
          </div>
        ` : ''}
      `
      : `
        <div style="margin-bottom:8px;color:var(--text-muted);font-size:13.5px">
          Your shift: <strong>${shift.start_time} – ${shift.end_time}</strong>
        </div>
        <p style="color:var(--text-muted)">No colleague shifts recorded for this day yet.</p>
      `;

    Modal.open(`Working with — ${dayFull}`, body);
  },

  // anchorStr = first day of the roster window (already rolled over to tomorrow after
  // the evening cutoff); todayStr = the real calendar date, used only for the labels.
  renderNextIn(data, anchorStr, todayStr) {
    const el = document.getElementById('dash-next-in');
    if (!el) return;
    if (!data || !data.days?.length) {
      el.innerHTML = '';
      return;
    }

    const nextDay = (dateStr) => _fmtDateDash(new Date(new Date(dateStr + 'T12:00:00').getTime() + 86400000));
    const tomorrowStr = nextDay(todayStr);
    const isLeave = (r) => r.shift_type === 'leave' || r.start_time === '00:00' || r.start_time === '00:00:00';

    const dayLabel = (dateStr) => {
      if (dateStr === todayStr) return 'Today';
      if (dateStr === tomorrowStr) return 'Tomorrow';
      const d = new Date(dateStr + 'T12:00:00');
      const diffDays = Math.round((d - new Date(todayStr + 'T12:00:00')) / 86400000);
      return diffDays < 7
        ? d.toLocaleDateString('en-GB', { weekday: 'long' })
        : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    };

    // Group window shifts by date (server sends them date/time sorted; put leave last per day)
    const byDate = new Map();
    for (const r of (data.days || [])) {
      if (!byDate.has(r.date)) byDate.set(r.date, []);
      byDate.get(r.date).push(r);
    }
    // Always show both days of the window, even when a day is empty
    for (const d of [anchorStr, nextDay(anchorStr)]) if (!byDate.has(d)) byDate.set(d, []);

    const daySections = [...byDate.keys()].sort().map(dateStr => {
      // Working shifts only — annual leave isn't shown here (Ed: "doesn't need to show holiday")
      const shifts = byDate.get(dateStr).filter(r => !isLeave(r)).slice().sort((a, b) =>
        a.start_time < b.start_time ? -1 : a.start_time > b.start_time ? 1 : a.name.localeCompare(b.name));
      const rows = shifts.length ? shifts.map(r => `
        <div class="dash-nextin-row">
          <span class="dash-nextin-name">${esc(r.name)}</span>
          <span class="dash-nextin-date${dateStr === anchorStr ? ' dash-nextin-today' : ''}">
            ${r.start_time} – ${r.end_time}
          </span>
        </div>`).join('')
        : `<div class="dash-nextin-row"><span class="dash-nextin-date" style="color:var(--text-muted)">No one scheduled</span></div>`;
      return `
        <div class="dash-nextin-day">${dayLabel(dateStr)}</div>
        ${rows}`;
    }).join('');

    el.innerHTML = `
      <div class="dash-card">
        <div class="dash-section-title">👥 Next In</div>
        ${daySections}
      </div>
    `;
  },

  updateCountdown() {
    const el = document.getElementById('dashCountdown');
    if (!el) return;
    if (el.dataset.live === '1') {
      const r = this._liveTimer(el.dataset.clockin, el.dataset.end, el.dataset.date);
      el.textContent = r.text;
      el.classList.toggle('dash-countdown-over', r.over);
      this._updatePayCounter();
      return;
    }
    el.textContent = this._countdown(el.dataset.date, el.dataset.start, el.dataset.end);
    this._updatePayCounter();
  },

  // Decide what the hero timer should show right now
  _timerState(shift, ce, live) {
    if (live) return this._liveTimer(ce.clocked_in, shift.end_time, shift.date);
    return { text: this._countdown(shift.date, shift.start_time, shift.end_time), over: false };
  },

  // ── Live pay counter (shown alongside the shift timer while a shift is in progress) ──

  // Work out how much has been "earned" so far into the shift. Break time doesn't count
  // towards pay, and since we don't know exactly when the break was/will be taken until
  // the shift is completed, we assume it falls in the middle of the shift (paid time
  // split evenly either side of it) — matches how autoBreakMinutes/pay is calculated
  // server-side, just spread across the clock instead of applied as a lump deduction.
  _payState(shift) {
    const rate = shift.hourly_rate ? shift.hourly_rate * (shift.is_bank_holiday ? 2 : 1) : null;
    if (!rate) return null;

    let shiftStart = new Date(`${shift.date}T${shift.start_time}`);
    let shiftEnd   = new Date(`${shift.date}T${shift.end_time}`);
    if (shiftEnd <= shiftStart) shiftEnd = new Date(shiftEnd.getTime() + 86400000); // overnight

    const grossMin  = (shiftEnd - shiftStart) / 60000;
    const breakMin  = Math.max(0, Math.min(shift.break_scheduled_minutes || 0, grossMin));
    const paidMin   = grossMin - breakMin;
    const totalPay  = (shift.calculated_pay != null) ? shift.calculated_pay : Math.round((paidMin / 60) * rate * 100) / 100;

    // Break centred in the shift
    const breakStart = new Date(shiftStart.getTime() + ((grossMin - breakMin) / 2) * 60000);
    const breakEnd    = new Date(breakStart.getTime() + breakMin * 60000);

    const now = new Date();
    const nowClamped = now < shiftStart ? shiftStart : (now > shiftEnd ? shiftEnd : now);
    const elapsedMin  = (nowClamped - shiftStart) / 60000;
    const breakOverlapMin = Math.max(0, Math.min(nowClamped, breakEnd) - breakStart) / 60000;
    let paidElapsedMin = Math.max(0, elapsedMin - breakOverlapMin);
    paidElapsedMin = Math.min(paidElapsedMin, paidMin);

    const pay = paidMin > 0 ? Math.min(totalPay, (paidElapsedMin / paidMin) * totalPay) : 0;
    const onBreak = breakMin > 0 && now >= breakStart && now < breakEnd;
    return { pay, totalPay, onBreak, complete: paidElapsedMin >= paidMin };
  },

  _renderPayCounter(shift) {
    const p = this._payState(shift);
    if (!p) return '';
    return `<div class="dash-pay-counter" id="dashPayCounter"
      data-date="${shift.date}" data-start="${shift.start_time}" data-end="${shift.end_time}"
      data-rate="${shift.hourly_rate || ''}" data-bh="${shift.is_bank_holiday ? '1' : '0'}"
      data-break="${shift.break_scheduled_minutes || 0}" data-calcpay="${shift.calculated_pay ?? ''}">
      ${this._payCounterText(p)}
    </div>`;
  },

  _payCounterText(p) {
    const amt = `<span class="money">£${p.pay.toFixed(2)}</span>`;
    if (p.onBreak) return `☕ ${amt} <span class="dash-pay-note">earned so far · paused for unpaid break</span>`;
    if (p.complete) return `💷 ${amt} <span class="dash-pay-note">full shift pay reached</span>`;
    return `💷 ${amt} <span class="dash-pay-note">earned so far</span>`;
  },

  _updatePayCounter() {
    const el = document.getElementById('dashPayCounter');
    if (!el) return;
    const shift = {
      date: el.dataset.date, start_time: el.dataset.start, end_time: el.dataset.end,
      hourly_rate: parseFloat(el.dataset.rate) || null,
      is_bank_holiday: el.dataset.bh === '1',
      break_scheduled_minutes: parseInt(el.dataset.break, 10) || 0,
      calculated_pay: el.dataset.calcpay !== '' ? parseFloat(el.dataset.calcpay) : null,
    };
    const p = this._payState(shift);
    if (p) el.innerHTML = this._payCounterText(p);
  },

  // Live timer while clocked in and not yet clocked out.
  // Before scheduled end → green countdown to end. After end → red count-UP "overtime".
  _liveTimer(clockIn, end, dateStr) {
    const now = new Date();
    const shiftEnd = new Date(`${dateStr}T${end}`);
    if (now <= shiftEnd) {
      return { text: this._countdownToEnd(dateStr, end), over: false };
    }
    const startT = clockIn ? new Date(`${dateStr}T${clockIn}`) : shiftEnd;
    let secs = Math.round((now - startT) / 1000);
    if (secs < 0) secs = 0;
    const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), sc = secs % 60;
    const elapsed = (h > 0 ? `${h}h ` : '') + `${m}m ${sc}s`;
    return { text: `🔴 Still clocked in · ${elapsed} on shift`, over: true };
  },

  // Countdown to a given end time (used by live timer before shift end)
  _countdownToEnd(dateStr, end) {
    const now = new Date();
    const shiftEnd = new Date(`${dateStr}T${end}`);
    const secs = Math.round((shiftEnd - now) / 1000);
    if (secs <= 0) return '';
    const m = Math.floor(secs / 60), sc = secs % 60;
    if (m < 60) return `⏳ ${m}m ${sc}s left`;
    const h = Math.floor(m / 60), rm = m % 60;
    return `⏳ ${h}h ${rm}m ${sc}s left`;
  },

  // ── Private helpers ──────────────────────────────────────────────────────────────────────────────────

  _fullDay(dateStr) {
    return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long' });
  },

  _longDate(dateStr) {
    return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  },

  _duration(start, end) {
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    let mins = (eh * 60 + em) - (sh * 60 + sm);
    if (mins < 0) mins += 1440;
    const h = Math.floor(mins / 60), m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  },

  _isOngoing(dateStr, start, end) {
    const now = new Date();
    return now >= new Date(`${dateStr}T${start}`) && now <= new Date(`${dateStr}T${end}`);
  },

  _countdown(dateStr, start, end) {
    const now        = new Date();
    const shiftStart = new Date(`${dateStr}T${start}`);
    const shiftEnd   = new Date(`${dateStr}T${end}`);

    if (now >= shiftStart && now <= shiftEnd) {
      const totalSecs = Math.round((shiftEnd - now) / 1000);
      if (totalSecs < 60) return `⏳ ${totalSecs}s left`;
      const totalMins = Math.floor(totalSecs / 60);
      const s = totalSecs % 60;
      if (totalMins < 60) return `⏳ ${totalMins}m ${s}s left`;
      const h = Math.floor(totalMins / 60), rm = totalMins % 60;
      return rm > 0 ? `⏳ ${h}h ${rm}m ${s}s left` : `⏳ ${h}h ${s}s left`;
    }

    const totalSecs = Math.round((shiftStart - now) / 1000);
    if (totalSecs <= 0) return '';
    if (totalSecs < 60) return `Starts in ${totalSecs}s`;
    const totalMins = Math.floor(totalSecs / 60);
    const s = totalSecs % 60;
    if (totalMins < 60) return `Starts in ${totalMins}m ${s}s`;
    const h = Math.floor(totalMins / 60), rm = totalMins % 60;
    if (totalMins < 1440) return rm > 0 ? `Starts in ${h}h ${rm}m ${s}s` : `Starts in ${h}h ${s}s`;
    const days = Math.floor(totalMins / 1440), remH = Math.floor((totalMins % 1440) / 60);
    return remH > 0 ? `Starts in ${days}d ${remH}h` : `Starts in ${days}d`;
  }
};

function _fmtDateDash(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
