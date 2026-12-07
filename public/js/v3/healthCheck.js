/* ─── 🩺 Data Doctor (V3.0) ────────────────────────────────────────────────
   Findings grouped by severity, each one expandable to the actual rows behind
   it. The rows matter more than the count — "87 shifts have stale hours" is a
   statistic, and the list of which ones is something you can act on.
   ───────────────────────────────────────────────────────────────────────── */

V3.register('health-check', '🩺 Data Doctor', {
  data: null,
  open: {},

  async init() {
    document.getElementById('view-health-check').innerHTML = V3.loading('Reading every row…');
    try {
      this.data = await V3.api.healthCheck();
      this.render();
    } catch (e) {
      document.getElementById('view-health-check').innerHTML = V3.error(e);
    }
  },

  SEVERITY: {
    error:   { badge: 'badge-danger',  icon: '🛑', label: 'Costing you something' },
    warning: { badge: 'badge-warning', icon: '⚠️', label: 'Probably wrong' },
    info:    { badge: 'badge-muted',   icon: 'ℹ️', label: 'Worth tidying' },
  },

  /* ── Item tables ────────────────────────────────────────────────────────── */

  LABELS: {
    id: 'ID', date: 'Date', start_time: 'From', end_time: 'To', stored: 'Saved',
    expected: 'Should be', diff: 'Out by', break_scheduled_minutes: 'Break',
    worth: 'Double-time lost', rate: 'Rate',
    is_bank_holiday: 'Bank holiday', ids: 'Shift IDs', overlap_mins: 'Overlap',
    first: 'One', second: 'The other', leave_type: 'Leave type', week_start: 'Week from',
    week_end: 'to', weeks_ago: 'Weeks ago', month: 'Month', shifts: 'Shifts', hours: 'Hours',
    days_taken: 'Days', clocked_in: 'Clocked in', clocked_out: 'Clocked out',
    rostered: 'Rostered', issue: 'What', name: 'Who', count: 'How many',
    start_date: 'From', end_date: 'To',
  },

  cell(key, value) {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
    if (Array.isArray(value)) return esc(value.join(', '));
    if (key === 'worth') return fmtCurrency(value);
    if (key === 'rate') return fmtCurrency(value);
    if (key === 'overlap_mins') return value + ' min';
    if (/_minutes$/.test(key)) return value + ' min';
    if (/^date$|_date$|^week_start$|^week_end$/.test(key) && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return `${fmtDate(value)} <span class="v3-muted">${fmtDayShort(value)}</span>`;
    }
    if (key === 'month' && /^\d{4}-\d{2}$/.test(value)) return esc(fmtMonth(value));
    return esc(String(value));
  },

  /** Columns that drive buttons rather than being worth reading. */
  HIDDEN: new Set(['_key', 'paid_in']),

  rowActions(f, it) {
    const btns = [];
    if (f.code === 'month_without_payslip' && it.paid_in) {
      btns.push(`<button class="btn btn-secondary btn-sm" data-paid-next="${esc(it.month)}"
        title="Mark this month as paid on the ${esc(fmtMonth(it.paid_in))} payslip">Paid in ${esc(fmtMonth(it.paid_in))}</button>`);
    }
    btns.push(`<button class="btn btn-ghost btn-sm" data-ignore="${esc(f.code)}" data-key="${esc(it._key)}">Ignore</button>`);
    return `<div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap">${btns.join('')}</div>`;
  },

  table(f) {
    const items = f.items;
    const keys = Object.keys(items[0]).filter(k => !this.HIDDEN.has(k));
    return `<div class="table-wrapper"><table>
      <thead><tr>${keys.map(k => `<th>${esc(this.LABELS[k] || k.replace(/_/g, ' '))}</th>`).join('')}<th></th></tr></thead>
      <tbody>${items.map(it => `<tr>${keys.map(k =>
        `<td>${this.cell(k, it[k])}</td>`).join('')}<td>${this.rowActions(f, it)}</td></tr>`).join('')}</tbody>
    </table></div>`;
  },

  finding(f) {
    const sev = this.SEVERITY[f.severity] || {};
    const isOpen = !!this.open[f.code];
    return `<div class="card" style="margin-bottom:12px">
      <div class="card-body">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
          <div style="flex:1;min-width:220px">
            <div style="font-weight:700;font-size:14.5px">
              ${sev.icon} ${esc(f.title)}
              <span class="badge ${sev.badge}" style="margin-left:6px">${f.count}</span>
            </div>
            <div class="v3-muted" style="margin-top:6px;line-height:1.55">${esc(f.detail)}</div>
            ${f.fix ? `<div class="v3-chips"><span class="v3-chip plain">🔧 ${esc(f.fix)}</span></div>` : ''}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:flex-start">
            ${f.fix_label ? `<button class="btn btn-primary btn-sm" data-fix="${esc(f.code)}">🔧 ${esc(f.fix_label)}</button>` : ''}
            <button class="btn btn-ghost btn-sm" data-ignore-all="${esc(f.code)}">Ignore${f.count === 1 ? "" : " all"}</button>
            <button class="btn btn-ghost btn-sm" data-toggle="${esc(f.code)}">
              ${isOpen ? 'Hide rows' : `Show ${f.count > 50 ? 'first 50' : 'the rows'}`}
            </button>
          </div>
        </div>
        ${isOpen ? `<div style="margin-top:14px">
          ${this.table(f)}
          ${f.truncated ? `<div class="v3-muted" style="margin-top:8px">…and ${f.truncated} more.</div>` : ''}
        </div>` : ''}
      </div>
    </div>`;
  },

  render() {
    const d = this.data;
    const el = document.getElementById('view-health-check');
    const clean = !d.findings.length;

    const order = { error: 0, warning: 1, info: 2 };
    const findings = d.findings.slice().sort((a, b) =>
      order[a.severity] - order[b.severity] || b.count - a.count);

    el.innerHTML = `
      ${V3.backButton()}

      <div class="v3-hero" style="background:${clean
        ? 'linear-gradient(135deg,#10B981,#065F46)'
        : d.counts.errors
          ? 'linear-gradient(135deg,#EF4444,#7F1D1D)'
          : 'linear-gradient(135deg,#F59E0B,#7C2D12)'}">
        <div class="v3-hero-label">DATA HEALTH</div>
        <div class="v3-hero-value">${clean ? 'All clear' : d.score + '/100'}</div>
        <div class="v3-hero-sub">
          ${clean
            ? `Every check passed across ${d.checked.shifts} shifts, ${d.checked.payslips} payslips and ${d.checked.colleague_shifts} team rows.`
            : `${d.counts.groups} thing${d.counts.groups === 1 ? '' : 's'} worth looking at across
               ${d.checked.shifts} shifts, ${d.checked.leave_entries} leave entries and
               ${d.checked.clock_entries} clock records. Nothing changes until you press Fix or Ignore.`}
        </div>
        ${clean ? '' : `<div class="v3-hero-bar"><span style="width:${Math.max(0, Math.min(100, d.score))}%"></span></div>`}
      </div>

      <div class="v3-grid v3-grid-sm" style="margin-bottom:18px">
        ${V3.tile('Costing you money', d.counts.errors, 'Unflagged bank holidays, missing rates',
                  d.counts.errors ? 'danger' : 'success')}
        ${V3.tile('Probably wrong', d.counts.warnings, 'Stale figures, duplicates, gaps',
                  d.counts.warnings ? 'warning' : 'success')}
        ${V3.tile('Worth tidying', d.counts.info, 'Nothing breaks if you ignore these')}
        ${V3.tile('Checks run', d.checked.checks_run, `Over ${(d.checked.shifts + d.checked.colleague_shifts).toLocaleString()} rows`)}
      </div>

      ${clean
        ? V3.empty('✅', 'Nothing to report', 'Every check passed. Come back after the next import.')
        : `<div id="hcFindings">${findings.map(f => this.finding(f)).join('')}</div>`}

      ${d.counts.ignored ? `<div class="v3-muted" style="margin:10px 0">
        ${d.counts.ignored} row${d.counts.ignored === 1 ? '' : 's'} ignored.
        <button class="btn btn-ghost btn-sm" data-restore>Bring them back</button>
      </div>` : ''}

      <div class="v3-note">
        The score is how many rows came through clean, weighted so a bank holiday paying single
        time counts for more than a shift you forgot to tick off. It's a prompt, not a grade —
        some of these are genuinely fine, and a few will be things you did on purpose.
      </div>
    `;

    el.querySelectorAll('[data-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.toggle;
        this.open[code] = !this.open[code];
        this.render();
        // Keep the finding you just expanded under the cursor rather than
        // jumping back to the top of a long page.
        document.querySelector(`[data-toggle="${CSS.escape(code)}"]`)
          ?.scrollIntoView({ block: 'center' });
      });
    });

    el.querySelectorAll('[data-fix]').forEach(btn => btn.addEventListener('click', () =>
      this.act(btn, async () => {
        const r = await API.post(`/api/v3/health-check/fix/${encodeURIComponent(btn.dataset.fix)}`, {});
        return `Fixed ${r.fixed} shift${r.fixed === 1 ? '' : 's'} ✓`;
      })));

    el.querySelectorAll('[data-ignore-all]').forEach(btn => btn.addEventListener('click', () => {
      const f = this.data.findings.find(x => x.code === btn.dataset.ignoreAll);
      if (!f) return;
      this.act(btn, async () => {
        await API.post('/api/v3/health-check/dismiss', { code: f.code, keys: f.all_keys });
        return `Ignored ${f.count} row${f.count === 1 ? '' : 's'}`;
      });
    }));

    el.querySelectorAll('[data-ignore]').forEach(btn => btn.addEventListener('click', () =>
      this.act(btn, async () => {
        await API.post('/api/v3/health-check/dismiss', { code: btn.dataset.ignore, keys: [btn.dataset.key] });
        return 'Ignored';
      })));

    el.querySelectorAll('[data-paid-next]').forEach(btn => btn.addEventListener('click', () =>
      this.act(btn, async () => {
        await API.post('/api/v3/health-check/paid-in-next', { month: btn.dataset.paidNext });
        return `${fmtMonth(btn.dataset.paidNext)} marked as paid on the next payslip ✓`;
      })));

    el.querySelector('[data-restore]')?.addEventListener('click', e =>
      this.act(e.currentTarget, async () => {
        await API.post('/api/v3/health-check/dismiss', { restore: true });
        return 'Ignored rows are back';
      }));
  },

  /** Run one button's action, then reload — every count on the page moves. */
  async act(btn, fn) {
    btn.disabled = true;
    try {
      const msg = await fn();
      this.data = await V3.api.healthCheck();
      this.render();
      if (msg) showToast(msg, 'success');
    } catch (e) {
      btn.disabled = false;
      showToast(e.message, 'error');
    }
  },
});
