/* ─── 🎌 Bank Holiday Tally (V3.0) ─────────────────────────────────────────
   Everyone on the rota compared on the bank holidays they worked: days and
   hours, for one year (with a day-by-day grid) or every year side by side.
   ───────────────────────────────────────────────────────────────────────── */

V3.register('bank-holidays', '🎌 Bank Holiday Tally', {
  year: getCurrentYear(),
  sort: 'days',     // 'days' | 'hours' | 'name'
  data: null,

  async init() {
    document.getElementById('view-bank-holidays').innerHTML = V3.loading('Checking who worked the bank holidays…');
    await this.load();
  },

  async load() {
    try {
      this.data = await V3.api.bankHolidays(this.year);
      this.render();
    } catch (e) {
      document.getElementById('view-bank-holidays').innerHTML = V3.error(e);
    }
  },

  /** 7.75 → "7.75h", 7.5 → "7.5h", 8 → "8h" */
  h(n) {
    return `${Number(n || 0).toFixed(2).replace(/\.?0+$/, '')}h`;
  },

  sorted(people) {
    const by = {
      days:  (a, b) => b.worked_days - a.worked_days || b.worked_hours - a.worked_hours || a.name.localeCompare(b.name),
      hours: (a, b) => b.worked_hours - a.worked_hours || b.worked_days - a.worked_days || a.name.localeCompare(b.name),
      name:  (a, b) => a.name.localeCompare(b.name),
    }[this.sort];
    return people.slice().sort(by);
  },

  nameCell(p) {
    return `<strong>${esc(p.name)}</strong>${p.left_date
      ? ` <span class="v3-muted" title="Left ${esc(fmtDate(p.left_date))}">(left)</span>` : ''}`;
  },

  rowStyle(p) {
    return p.is_me ? ' style="background:rgba(59,130,246,0.08)"' : '';
  },

  render() {
    const d = this.data;
    const el = document.getElementById('view-bank-holidays');
    const picker = V3.yearPicker('bhtYear', this.year, true);
    const all = d.year === 'all';
    const t = d.totals;

    if (!t.holidays) {
      el.innerHTML = V3.backButton() + picker + V3.empty('🎌', 'No bank holidays in this period',
        'Pick another year. The list comes from gov.uk, so it can also be empty if that has never loaded.');
      this.wire();
      return;
    }

    const people = this.sorted(d.people);
    const me = d.people.find(p => p.is_me);
    const rank = me ? d.people.filter(p => p.worked_days > me.worked_days).length + 1 : null;
    const tied = me && d.people.filter(p => p.worked_days === me.worked_days).length > 1;
    const topDays = Math.max(0, ...d.people.map(p => p.worked_days));
    const top = d.people.filter(p => p.worked_days === topDays);
    const maxDays = Math.max(1, topDays);
    const maxHours = Math.max(1, ...d.people.map(p => p.worked_hours));
    const period = all ? 'across every year' : `in ${d.year}`;
    const anyUpcoming = d.people.some(p => p.upcoming_days);
    const sortBtn = (key, label) =>
      `<button class="btn btn-sm ${this.sort === key ? 'btn-primary' : 'btn-ghost'}" data-sort="${key}">${label}</button>`;

    el.innerHTML = `
      ${V3.backButton()}
      ${picker}

      <div class="v3-hero" style="background:linear-gradient(135deg,#6366F1,#312E81)">
        <div class="v3-hero-label">BANK HOLIDAYS WORKED BY THE TEAM</div>
        <div class="v3-hero-value">${t.team_days} day${t.team_days === 1 ? '' : 's'} · ${this.h(t.team_hours)}</div>
        <div class="v3-hero-sub">
          ${t.holidays_past} bank holiday${t.holidays_past === 1 ? '' : 's'} ${t.holidays_upcoming ? 'so far ' : ''}${period},
          worked by ${t.people_worked} of the ${t.people} people listed.
          ${t.holidays_upcoming ? ` ${t.holidays_upcoming} still to come.` : ''}
        </div>
      </div>

      <div class="v3-grid v3-grid-sm" style="margin-bottom:18px">
        ${me ? V3.tile('You', `${me.worked_days} of ${t.holidays_past}`,
          `${this.h(me.worked_hours)} worked · ${tied ? 'joint ' : ''}#${rank} of ${t.people}`) : ''}
        ${V3.tile('Team average', `${t.avg_days} days`, `${this.h(t.avg_hours)} per person`)}
        ${V3.tile('Most worked', `${topDays} day${topDays === 1 ? '' : 's'}`,
          topDays ? esc(top.slice(0, 3).map(p => p.name).join(', ') + (top.length > 3 ? ` +${top.length - 3}` : '')) : 'nobody yet')}
        ${V3.tile('Bank holidays', t.holidays, t.holidays_upcoming ? `${t.holidays_past} past · ${t.holidays_upcoming} to come` : 'all past')}
      </div>

      <div class="card" style="margin-bottom:18px">
        <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <h2>🏆 Who worked the most ${all ? '(every year)' : 'in ' + esc(d.year)}</h2>
          <div style="display:flex;gap:6px">${sortBtn('days', 'Days')}${sortBtn('hours', 'Hours')}${sortBtn('name', 'A–Z')}</div>
        </div>
        <div class="card-body" style="padding:0">
          <div class="table-wrapper">
            <table>
              <thead><tr>
                <th>Person</th><th>Days worked</th><th>Hours worked</th><th>Avg per day</th>
                ${anyUpcoming ? '<th>Rostered to come</th>' : ''}
              </tr></thead>
              <tbody>
                ${people.map(p => `
                  <tr${this.rowStyle(p)}>
                    <td>${this.nameCell(p)}</td>
                    <td style="min-width:150px">
                      <strong>${p.worked_days}</strong> <span class="v3-muted">of ${t.holidays_past} · ${p.worked_pct}%</span>
                      ${V3.bar(p.worked_days / maxDays * 100, 'info')}
                    </td>
                    <td style="min-width:120px">
                      <strong>${this.h(p.worked_hours)}</strong>
                      ${V3.bar(p.worked_hours / maxHours * 100, 'success')}
                    </td>
                    <td>${p.worked_days ? this.h(p.avg_hours) : '—'}</td>
                    ${anyUpcoming ? `<td>${p.upcoming_days ? `${p.upcoming_days} · ${this.h(p.upcoming_hours)}` : '—'}</td>` : ''}
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      ${all ? this.yearGrid(d, people) : this.dayGrid(d, people)}

      <div class="v3-note">
        Bank holidays are the England &amp; Wales list from gov.uk, plus any of your own shifts
        marked as a bank holiday. A day counts as worked if the person had a shift on it, at any
        store; one still to come is shown as rostered and left out of the worked totals.
        <br><br>
        <strong>Hours are paid hours.</strong> Yours are your shifts as logged, break taken off, the
        same figure as on Shifts. Colleagues' rota has no break information, so theirs are the
        rostered span less the standard break for that length of shift (15, 30 or 45 minutes) —
        the same rule your own shifts are on, so the two compare like for like.
        <br><br>
        Everyone employed during the period is listed, including anyone who worked none, so a 0
        means they were here and off, not missing. Colleagues' shifts only exist for the weeks that
        were imported, so a gap in the team rota reads as a bank holiday not worked.
      </div>
    `;

    this.wire();
  },

  /** One year: every bank holiday across the top, a row per person. */
  dayGrid(d, people) {
    const cols = d.holidays;
    return `
      <div class="card" style="margin-bottom:18px">
        <div class="card-header"><h2>📅 Day by day</h2></div>
        <div class="card-body" style="padding:0">
          <div class="table-wrapper">
            <table>
              <thead><tr>
                <th>Person</th>
                ${cols.map(c => `
                  <th title="${esc(c.title)} — ${esc(fmtDate(c.date))}${c.past ? '' : ' (still to come)'}"
                      style="text-align:center;white-space:nowrap${c.past ? '' : ';opacity:0.6'}">
                    ${esc(fmtDayMonth(c.date))}<br>
                    <span class="v3-muted" style="font-weight:400">${esc(this.shortTitle(c.title))}</span>
                  </th>`).join('')}
                <th style="text-align:center">Total</th>
              </tr></thead>
              <tbody>
                ${people.map(p => `
                  <tr${this.rowStyle(p)}>
                    <td>${this.nameCell(p)}</td>
                    ${cols.map(c => {
                      const hrs = p.by_date[c.date];
                      if (hrs == null) return `<td style="text-align:center" class="v3-muted">—</td>`;
                      return `<td style="text-align:center;white-space:nowrap${c.past ? '' : ';opacity:0.6'}"
                                  title="${esc(p.name)}: ${this.h(hrs)} on ${esc(c.title)}${c.past ? '' : ' (rostered)'}">
                                ${c.past ? '✅' : '🗓️'} ${this.h(hrs)}</td>`;
                    }).join('')}
                    <td style="text-align:center;white-space:nowrap"><strong>${p.worked_days}</strong> · ${this.h(p.worked_hours)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
          <div class="v3-note" style="margin:10px 14px">✅ worked · 🗓️ rostered, still to come · — not working</div>
        </div>
      </div>`;
  },

  /** Every year: a column per year, a row per person. */
  yearGrid(d, people) {
    const years = d.years;
    return `
      <div class="card" style="margin-bottom:18px">
        <div class="card-header"><h2>📆 Year by year</h2></div>
        <div class="card-body" style="padding:0">
          <div class="table-wrapper">
            <table>
              <thead><tr>
                <th>Person</th>
                ${years.map(y => `<th style="text-align:center">${esc(y)}</th>`).join('')}
                <th style="text-align:center">Total</th>
              </tr></thead>
              <tbody>
                ${people.map(p => `
                  <tr${this.rowStyle(p)}>
                    <td>${this.nameCell(p)}</td>
                    ${years.map(y => {
                      const v = p.by_year[y];
                      if (!v || (!v.days && !v.upcoming_days)) return `<td style="text-align:center" class="v3-muted">—</td>`;
                      return `<td style="text-align:center;white-space:nowrap">
                        ${v.days ? `<strong>${v.days}</strong> · ${this.h(v.hours)}` : ''}
                        ${v.upcoming_days ? `<br><span class="v3-muted">+${v.upcoming_days} rostered</span>` : ''}
                      </td>`;
                    }).join('')}
                    <td style="text-align:center;white-space:nowrap"><strong>${p.worked_days}</strong> · ${this.h(p.worked_hours)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
          <div class="v3-note" style="margin:10px 14px">Each cell is bank holidays worked · hours worked that year. Pick a year above for the day-by-day view.</div>
        </div>
      </div>`;
  },

  /** "Spring bank holiday" → "Spring", "Christmas Day" → "Christmas" */
  shortTitle(title) {
    const t = String(title || '');
    if (/new year/i.test(t)) return 'New Year';
    if (/good friday/i.test(t)) return 'Good Fri';
    if (/easter/i.test(t)) return 'Easter Mon';
    if (/early may/i.test(t)) return 'Early May';
    if (/spring/i.test(t)) return 'Spring';
    if (/summer/i.test(t)) return 'Summer';
    if (/christmas/i.test(t)) return 'Christmas';
    if (/boxing/i.test(t)) return 'Boxing Day';
    return t.length > 14 ? t.slice(0, 13) + '…' : t;
  },

  wire() {
    const sel = document.getElementById('bhtYear');
    if (sel) sel.addEventListener('change', e => { this.year = e.target.value; this.load(); });
    document.querySelectorAll('#view-bank-holidays [data-sort]').forEach(btn => {
      btn.addEventListener('click', () => { this.sort = btn.dataset.sort; this.render(); });
    });
  },
});
