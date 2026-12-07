/* ─── 🎌 Bank Holiday Tally (V3.0) ─────────────────────────────────────────
   GET /api/v3/bank-holidays[?year=YYYY|all]

   Every person on the rota side by side: how many bank holidays each of them
   worked in the year, and how many hours that came to. "all" gives the same
   per person with a breakdown for every year.

   Whose shifts:
     • you — the shifts table, paid hours (your real break, as on Shifts)
     • colleagues — colleague_shifts of type 'shift', any store (a bank holiday
       worked at another store is still one worked). They carry no break data,
       so their hours have the same break policy taken off that everyone is on
       (autoBreakMinutes), which makes the two comparable.

   Which days count: the England & Wales list from gov.uk (see bankHolidays.js),
   plus any of your shifts flagged as a bank holiday, so an older year the gov.uk
   list no longer covers still counts the ones you marked.

   A bank holiday still to come is "rostered", not "worked": the headline
   numbers count only days up to today, and what is coming up is kept apart.

   Pay is what the day earned at the bank holiday rate, double time:
     • you — the shift's own pay where it is flagged as a bank holiday (that is
       already double). One left unflagged was paid single time in the app, so
       it is priced at double here and counted in `unflagged_days`, for the
       Data Doctor to fix.
     • colleagues — paid hours × their hourly rate as of that day (the role's,
       or their own if flagged as an exception) × 2. Salaried colleagues have
       no hourly premium to count, and anyone with no rate on file can't be
       priced; both are left out of the pay figures and counted in
       `unpriced_days` instead of being guessed.
   ───────────────────────────────────────────────────────────────────────── */

const express = require('express');
const { autoBreakMinutes, rolePayForDate } = require('../db');
const { db, getSetting, localDateStr, spanMins, paidHours, shiftPay, rateForDate, round1, round2, pct } = require('./helpers');
const { bankHolidayDates, bankHolidayList } = require('./bankHolidays');

const router = express.Router();

const BH_MULTIPLIER = 2;

/** Paid hours for a colleague shift: the rostered span less the policy break. */
function colleagueHours(s) {
  return Math.max(0, spanMins(s.start_time, s.end_time) - autoBreakMinutes(s.start_time, s.end_time)) / 60;
}

/** Where a colleague's pay comes from on a date — the same choice
 *  effectiveHourlyRate() in db.js makes, kept whole here because whether they
 *  are salaried matters as much as the rate. */
function colleaguePayOn(c, date) {
  const hourlyOf = src => {
    if (!src) return null;
    if (src.pay_type === 'salaried') return { salaried: true, rate: null };
    return src.hourly_rate != null ? { salaried: false, rate: src.hourly_rate } : null;
  };
  if (c.pay_override) return hourlyOf(c) || { salaried: false, rate: null };
  return hourlyOf(rolePayForDate(c.job_tier, date)) || hourlyOf(c) || { salaried: false, rate: null };
}

/** Bank holiday pay for one of my shifts, and whether it was flagged. */
function myPay(s) {
  if (s.is_bank_holiday) return shiftPay(s);
  const rate = s.hourly_rate != null ? s.hourly_rate : rateForDate(s.date);
  return rate == null ? null : round2(paidHours(s) * rate * BH_MULTIPLIER);
}

router.get('/bank-holidays', async (req, res) => {
  try {
    const year = req.query.year && req.query.year !== 'all' ? String(req.query.year) : null;
    if (year && !/^\d{4}$/.test(year)) return res.status(400).json({ error: 'year must be YYYY or all' });
    const today = localDateStr();

    // ── The bank holidays themselves ────────────────────────────────────
    const govDates = await bankHolidayDates();
    const titles = Object.fromEntries((await bankHolidayList()).map(e => [e.date, e.title]));
    const flagged = db.prepare('SELECT DISTINCT date FROM shifts WHERE is_bank_holiday = 1').all().map(r => r.date);
    const allDates = [...new Set([...govDates, ...flagged])].sort();

    // Only the years someone was on the rota — gov.uk lists years before
    // anyone's first shift and a year or so ahead of anyone's last.
    const span = db.prepare(`
      SELECT MIN(d) AS first, MAX(d) AS last FROM (
        SELECT date AS d FROM shifts
        UNION ALL SELECT date AS d FROM colleague_shifts WHERE shift_type = 'shift'
      )`).get();
    const firstYear = span.first ? span.first.slice(0, 4) : today.slice(0, 4);
    const lastYear = span.last && span.last.slice(0, 4) > today.slice(0, 4) ? span.last.slice(0, 4) : today.slice(0, 4);
    const inRange = d => d.slice(0, 4) >= firstYear && d.slice(0, 4) <= lastYear;

    const dates = allDates.filter(d => (year ? d.startsWith(year + '-') : inRange(d)));
    const dateSet = new Set(dates);
    const years = [...new Set(allDates.filter(inRange).map(d => d.slice(0, 4)))].sort();

    const holidays = dates.map(d => ({
      date: d,
      title: titles[d] || 'Bank holiday',
      past: d <= today,
    }));

    // ── Shifts on those days, per person ────────────────────────────────
    // person key -> date -> { hours, pay, unpriced, unflagged } (a split day
    // adds both shifts together; pay is null if any part of it can't be priced)
    const hoursByPerson = new Map();
    const add = (key, date, hours, pay, extra = {}) => {
      if (!dateSet.has(date)) return;
      if (!hoursByPerson.has(key)) hoursByPerson.set(key, {});
      const m = hoursByPerson.get(key);
      const cell = m[date] ||= { hours: 0, pay: 0, salaried: false, unflagged: false };
      cell.hours += hours;
      cell.pay = cell.pay == null || pay == null ? null : cell.pay + pay;
      if (extra.salaried) cell.salaried = true;
      if (extra.unflagged) cell.unflagged = true;
    };

    if (dates.length) {
      const ph = dates.map(() => '?').join(',');
      for (const s of db.prepare(`SELECT * FROM shifts WHERE date IN (${ph})`).all(...dates)) {
        add('me', s.date, paidHours(s), myPay(s), { unflagged: !s.is_bank_holiday });
      }
      const colleagueById = new Map(db.prepare('SELECT * FROM colleagues').all().map(c => [c.id, c]));
      for (const s of db.prepare(`
        SELECT colleague_id, date, start_time, end_time FROM colleague_shifts
        WHERE shift_type = 'shift' AND date IN (${ph})
      `).all(...dates)) {
        const hours = colleagueHours(s);
        const how = colleaguePayOn(colleagueById.get(s.colleague_id) || {}, s.date);
        const pay = how.rate != null ? round2(hours * how.rate * BH_MULTIPLIER) : null;
        add(String(s.colleague_id), s.date, hours, pay, { salaried: how.salaried });
      }
    }

    // ── Who to list ─────────────────────────────────────────────────────
    // Everyone who worked one, plus anyone employed in the period (so a person
    // who worked none shows as a 0 rather than vanishing from the comparison).
    const periodFrom = year ? `${year}-01-01` : `${firstYear}-01-01`;
    const periodTo = year ? `${year}-12-31` : `${lastYear}-12-31`;
    const myName = (getSetting('your_name', '') || '').trim();

    const people = [{ key: 'me', name: myName ? `${myName} (you)` : 'You', is_me: true, left_date: null }];
    for (const c of db.prepare('SELECT id, name, start_date, left_date FROM colleagues ORDER BY sort_order ASC, name ASC').all()) {
      const key = String(c.id);
      const employed = (!c.start_date || c.start_date <= periodTo) && (!c.left_date || c.left_date >= periodFrom);
      if (!employed && !hoursByPerson.has(key)) continue;
      people.push({ key, name: c.name, is_me: false, left_date: c.left_date || null });
    }

    const pastCount = holidays.filter(h => h.past).length;
    const upcomingCount = holidays.length - pastCount;

    const rows = people.map(p => {
      const m = hoursByPerson.get(p.key) || {};
      let workedDays = 0, workedHours = 0, workedPay = 0, upcomingDays = 0, upcomingHours = 0, upcomingPay = 0;
      let unpricedDays = 0, unflaggedDays = 0, salaried = false;
      const byYear = {};
      for (const [date, cell] of Object.entries(m)) {
        const y = date.slice(0, 4);
        byYear[y] ||= { days: 0, hours: 0, pay: 0, upcoming_days: 0, upcoming_hours: 0, upcoming_pay: 0 };
        if (cell.salaried) salaried = true;
        if (date <= today) {
          workedDays++; workedHours += cell.hours; workedPay += cell.pay || 0;
          byYear[y].days++; byYear[y].hours += cell.hours; byYear[y].pay += cell.pay || 0;
          if (cell.pay == null) unpricedDays++;
          if (cell.unflagged) unflaggedDays++;
        } else {
          upcomingDays++; upcomingHours += cell.hours; upcomingPay += cell.pay || 0;
          byYear[y].upcoming_days++; byYear[y].upcoming_hours += cell.hours; byYear[y].upcoming_pay += cell.pay || 0;
        }
      }
      for (const y of Object.values(byYear)) {
        for (const k of ['hours', 'pay', 'upcoming_hours', 'upcoming_pay']) y[k] = round2(y[k]);
      }
      return {
        ...p,
        worked_days: workedDays,
        worked_hours: round2(workedHours),
        avg_hours: workedDays ? round1(workedHours / workedDays) : 0,
        worked_pct: pct(workedDays, pastCount),
        worked_pay: round2(workedPay),
        // The double-time half of it: what working the bank holiday added on
        // top of an ordinary day's pay for the same hours.
        worked_premium: round2(workedPay / BH_MULTIPLIER),
        unpriced_days: unpricedDays,
        unflagged_days: unflaggedDays,
        salaried,
        upcoming_days: upcomingDays,
        upcoming_hours: round2(upcomingHours),
        upcoming_pay: round2(upcomingPay),
        by_date: Object.fromEntries(Object.entries(m).map(([d, c]) => [d, {
          hours: round2(c.hours), pay: c.pay == null ? null : round2(c.pay),
        }])),
        by_year: byYear,
      };
    });

    // Most bank holidays worked first, then most hours; you stay in the list
    // wherever you land so you can see where you sit.
    rows.sort((a, b) => b.worked_days - a.worked_days || b.worked_hours - a.worked_hours
      || b.upcoming_days - a.upcoming_days || a.name.localeCompare(b.name));

    const worked = rows.filter(r => r.worked_days > 0);
    const teamDays = rows.reduce((n, r) => n + r.worked_days, 0);
    const teamHours = rows.reduce((n, r) => n + r.worked_hours, 0);
    const teamPay = rows.reduce((n, r) => n + r.worked_pay, 0);

    res.json({
      year: year || 'all',
      years,
      today,
      holidays,
      totals: {
        holidays: holidays.length,
        holidays_past: pastCount,
        holidays_upcoming: upcomingCount,
        people: rows.length,
        people_worked: worked.length,
        team_days: teamDays,
        team_hours: round2(teamHours),
        avg_days: rows.length ? round1(teamDays / rows.length) : 0,
        avg_hours: rows.length ? round1(teamHours / rows.length) : 0,
        team_pay: round2(teamPay),
        team_premium: round2(teamPay / BH_MULTIPLIER),
        avg_pay: rows.length ? round2(teamPay / rows.length) : 0,
        unpriced_days: rows.reduce((n, r) => n + r.unpriced_days, 0),
        multiplier: BH_MULTIPLIER,
      },
      people: rows,
    });
  } catch (e) {
    console.error('[v3/bank-holidays]', e);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
