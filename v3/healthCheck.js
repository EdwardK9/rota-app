/* ─── 🩺 Data Doctor (V3.0) ────────────────────────────────────────────────
   GET /api/v3/health-check

   Everything else in this app is only as good as what's in the database, and a
   lot of what's in the database arrived by OCR, a bookmarklet or a Rotageek
   sync. Those go wrong quietly: a shift lands twice, a week never imports at
   all, a rate change doesn't reach the rows it should have, a bank holiday sits
   there unflagged and paying single time. None of that announces itself — it
   just makes a number somewhere slightly wrong.

   This runs every check in one pass and reports what it finds with the actual
   rows attached, so a problem can be looked at rather than just counted.

   Looking is read-only. Fixing is a separate, explicit POST per finding, and
   only for the ones where the right answer isn't a judgement call: a shift on
   a bank holiday IS a bank holiday, a past shift that's still "planned" was
   worked, and stored hours that don't match their own times and break are just
   arithmetic that went stale. Everything else (a shift on a leave day, a short
   week, an odd clock-in) can only be pointed at, or ignored once you've looked
   — the ignore list lives in settings and survives a restart.
   ───────────────────────────────────────────────────────────────────────── */

const express = require('express');
const {
  db, getSetting, setSetting, localDateStr, addDays, daysBetween, mondayOf,
  toMins, spanMins, overlapMins, paidHours, rateForDate, contractHoursForDate, round1, round2,
} = require('./helpers');
const { calcHoursWorked } = require('../db');
const { bankHolidayDates } = require('./bankHolidays');
const { spreadEntry, leaveDayHours } = require('../leaveHours');

const router = express.Router();

/* Tolerances. Money is stored to the penny and hours to two decimals, so these
   are just float-noise guards rather than judgement calls. */
const PAY_TOLERANCE = 0.05;
const HOURS_TOLERANCE = 0.02;
/* How far a clock-in can sit from the rostered start before it's worth a look.
   Fifteen minutes early is normal; an hour out usually means the shift record
   and the day that actually happened have diverged. */
const CLOCK_TOLERANCE_MINS = 60;

/** One finding, with every row in it — the route trims to 50 for display, but
 *  a fix has to reach all of them, not just the ones on screen. */
function finding(code, severity, title, detail, items, fix) {
  return { code, severity, title, detail, items, fix };
}

/* ── Ignoring a row ────────────────────────────────────────────────────────
   Some findings are true and fine — a week that really was short, a clock-in
   that really was early. Once looked at, they shouldn't keep dragging the score
   down, so each row has a stable key and an ignored one is dropped before
   anything is counted. Stored as { code: [key, …] } in one setting. */
const DISMISS_KEY = 'v3_health_dismissed';

function itemKey(code, it) {
  if (it.week_start) return it.week_start;
  if (it.month) return it.month;
  if (Array.isArray(it.ids)) return it.ids.join('-');
  if (code === 'clock_mismatch') return it.date;
  if (code === 'team_orphans') return 'all';
  if (it.id != null) return String(it.id);
  return JSON.stringify(it);
}

function readDismissed() {
  try {
    const v = JSON.parse(getSetting(DISMISS_KEY, '{}'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) { return {}; }
}

/* A month's pay can land on the NEXT month's payslip — the first month of a
   job always does, and the Payslips tab has a "paid in next month" toggle for
   any other. Either way that month isn't missing a payslip. */
function paidInNext(month) {
  return getSetting(`paid_in_next_${month}`, '0') === '1';
}
function nextMonth(m) {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
}

async function runChecks() {
  const today = localDateStr();
  const shifts = db.prepare('SELECT * FROM shifts ORDER BY date ASC, start_time ASC').all();
  const leave = db.prepare('SELECT * FROM leave_entries').all();
  const payslips = db.prepare('SELECT month FROM payslips').all();
  const clocks = db.prepare('SELECT * FROM clock_entries').all();
  const bhDates = await bankHolidayDates();

  const findings = [];
  const label = s => ({ id: s.id, date: s.date, start_time: s.start_time, end_time: s.end_time });

  /* ── Shift arithmetic ──────────────────────────────────────────────────── */
  const staleHours = [], stalePay = [], missingRate = [];
  for (const s of shifts) {
    const expectedHours = round2(
      Math.max(0, spanMins(s.start_time, s.end_time) - (s.break_scheduled_minutes || 0)) / 60);

    // PAID hours against times minus the scheduled break. This used to read
    // hours_worked, which is a different number on purpose: it takes off the
    // break you actually TOOK, so a skipped break (worked 06:45–14:30 straight
    // through) or a long one leaves it legitimately different from paid hours.
    // Comparing that against the paid formula flagged well over a hundred
    // perfectly good shifts. Pay and every total use hours_paid; that's the
    // one that has to agree with the times.
    const stored = s.hours_paid != null ? s.hours_paid : s.hours_worked;
    if (stored != null && Math.abs(stored - expectedHours) > HOURS_TOLERANCE) {
      staleHours.push({ ...label(s), break_scheduled_minutes: s.break_scheduled_minutes || 0,
                        stored: round2(stored), expected: expectedHours,
                        diff: round2(expectedHours - stored) });
    }

    const rate = s.hourly_rate != null ? s.hourly_rate : rateForDate(s.date);
    if (rate == null) {
      missingRate.push(label(s));
    } else if (s.calculated_pay != null) {
      const expectedPay = round2(expectedHours * rate * (s.is_bank_holiday ? 2 : 1));
      if (Math.abs(s.calculated_pay - expectedPay) > PAY_TOLERANCE) {
        stalePay.push({ ...label(s), stored: round2(s.calculated_pay), expected: expectedPay,
                        diff: round2(expectedPay - s.calculated_pay), rate,
                        is_bank_holiday: !!s.is_bank_holiday });
      }
    }
  }

  if (staleHours.length) findings.push(finding('stale_hours', 'warning',
    'Paid hours don\'t match the times',
    'The paid hours saved on these shifts aren\'t start to end minus the break — e.g. 09:00–17:00 with a 30 min break should be 7.5. Usually left behind by an edit. Fixing rebuilds the hours and pay from the times and break shown; it doesn\'t change either.',
    staleHours, 'Press Fix to recalculate them.'));

  if (stalePay.length) findings.push(finding('stale_pay', 'warning',
    'Stored pay doesn\'t match hours × rate',
    'Calculated pay on these shifts isn\'t hours × rate (doubled on a bank holiday). Most often a backdated pay rise that never reached rows already in the table.',
    stalePay, 'Press Fix to rebuild the pay from hours × rate.'));

  if (missingRate.length) findings.push(finding('missing_rate', 'error',
    'No pay rate covers these shifts',
    'These shifts have no rate of their own and no entry in Pay Rates effective on or before their date, so they count as £0 everywhere in the app.',
    missingRate, 'Add a Pay Rates entry starting on or before the earliest date listed.'));

  /* ── Bank holidays ─────────────────────────────────────────────────────── */
  const unflagged = shifts
    .filter(s => bhDates.has(s.date) && !s.is_bank_holiday)
    .map(s => ({ ...label(s), worth: round2(paidHours(s) * (s.hourly_rate || rateForDate(s.date) || 0)) }));
  if (unflagged.length) findings.push(finding('unflagged_bank_holiday', 'error',
    'Bank holidays not flagged',
    'These shifts fall on an England & Wales bank holiday but aren\'t marked as one, so they\'re being paid at single time in every calculation here. The figure shown is what the missing double-time half is worth.',
    unflagged, 'Press Fix to flag them all and re-work their pay at double time. New shifts on a bank holiday are flagged automatically from now on.'));

  /* ── Duplicates and overlaps ───────────────────────────────────────────── */
  const byDate = new Map();
  for (const s of shifts) {
    if (!byDate.has(s.date)) byDate.set(s.date, []);
    byDate.get(s.date).push(s);
  }
  const duplicates = [], overlaps = [];
  for (const [date, list] of byDate) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (a.start_time === b.start_time && a.end_time === b.end_time) {
          duplicates.push({ date, ids: [a.id, b.id], start_time: a.start_time, end_time: a.end_time });
        } else if (overlapMins(a.start_time, a.end_time, b.start_time, b.end_time) > 0) {
          overlaps.push({ date, ids: [a.id, b.id],
                          first: `${a.start_time}–${a.end_time}`, second: `${b.start_time}–${b.end_time}`,
                          overlap_mins: overlapMins(a.start_time, a.end_time, b.start_time, b.end_time) });
        }
      }
    }
  }
  if (duplicates.length) findings.push(finding('duplicate_shifts', 'error',
    'The same shift logged twice',
    'Identical date and times on two rows. An import that ran twice is the usual cause, and it inflates hours and pay everywhere.',
    duplicates, 'Delete one of each pair from the Shifts tab.'));

  if (overlaps.length) findings.push(finding('overlapping_shifts', 'warning',
    'Two shifts overlapping on one day',
    'Different times, but they overlap — so the hours are being counted twice for the period they share. A split shift entered as two rows is fine; anything else probably isn\'t.',
    overlaps, 'Check the day in Shifts and merge or correct the times.'));

  /* ── Shifts against leave ──────────────────────────────────────────────── */
  const leaveDates = new Map();
  // Hours per day too, spread across every day the entry covers — the same rule
  // as leaveHours.js. Needed by the under-contract check below, where counting a
  // zero-hour 'day_off' as if it were a full day would hide a real shortfall.
  const leaveHoursByDay = new Map();
  for (const l of leave) {
    for (let d = l.start_date; d <= l.end_date; d = addDays(d, 1)) leaveDates.set(d, l.leave_type);
    for (const [d, h] of Object.entries(spreadEntry(l, leaveDayHours(l.start_date)))) {
      leaveHoursByDay.set(d, (leaveHoursByDay.get(d) || 0) + h);
    }
  }
  const onLeave = shifts.filter(s => leaveDates.has(s.date))
    .map(s => ({ ...label(s), leave_type: leaveDates.get(s.date) }));
  if (onLeave.length) findings.push(finding('shift_on_leave', 'warning',
    'A shift on a day booked as leave',
    'You were rostered and booked off on the same date. Either the leave entry covers a day you actually worked, or the shift should have come off the rota — and whichever it is, the day is currently being counted as both.',
    onLeave, 'Correct whichever of the two is wrong in Shifts or Leave.'));

  /* ── Past shifts never completed ───────────────────────────────────────── */
  // A day off sick can't be completed (it wasn't worked), so it's not one to nag about.
  const incomplete = shifts.filter(s => s.date < today && !s.completed && !s.absence_type).map(label);
  if (incomplete.length) findings.push(finding('past_incomplete', 'info',
    'Past shifts not marked complete',
    'These are in the past but still count as planned rather than worked, so they sit outside anything measuring what you actually did — records, trophies, break debt and the monthly worked-hours totals.',
    incomplete, 'Press Fix to mark them all complete, with the break they were scheduled.'));

  /* ── Gaps in the rota ──────────────────────────────────────────────────── */
  // A week with nothing in it, sitting between two weeks that do have shifts,
  // is far more likely to be an import that failed than a week you had off —
  // a real week off normally has leave booked against it.
  const gaps = [];
  if (shifts.length) {
    const weeks = new Set(shifts.map(s => mondayOf(s.date)));
    const first = mondayOf(shifts[0].date);
    const last = mondayOf(shifts[shifts.length - 1].date);
    for (let w = addDays(first, 7); w < last; w = addDays(w, 7)) {
      if (weeks.has(w)) continue;
      const covered = [...Array(7)].some((_, k) => leaveDates.has(addDays(w, k)));
      if (covered) continue;
      gaps.push({ week_start: w, week_end: addDays(w, 6),
                  weeks_ago: Math.round(daysBetween(w, today) / 7) });
    }
  }
  if (gaps.length) findings.push(finding('rota_gap', 'warning',
    'Weeks with no shifts and no leave',
    'Nothing rostered and nothing booked off — between two weeks that do have shifts. Occasionally that\'s a genuine unpaid week, but far more often it\'s a week that never imported, which quietly drags down every average and streak in the app.',
    gaps, 'Re-import that week, or add a leave entry if you really were off.'));

  /* ── Weeks that came out under the weekly contract ─────────────────────── */
  // Ed is rostered at or above his contract essentially always, and payroll
  // never docks for a short week — only for sickness, which it then pays back.
  // So a completed week that lands under contract is a reliable sign the data
  // is wrong, not that he under-worked: a shift that never imported, or a break
  // deducted that wasn't taken. This is the check that would have caught the
  // 4h30 break bug and the phantom break on 14 Feb without anyone eyeballing
  // Rotageek. Leave and sickness both count towards the contract, so a week
  // covered by either is not short.
  const shortWeeks = [];
  {
    const byWeek = new Map();
    for (const s of shifts) {
      const wk = mondayOf(s.date);
      const e = byWeek.get(wk) || { hours: 0, sick: 0, ids: [] };
      e.hours += paidHours(s);
      if (s.absence_type === 'sick') e.sick += paidHours(s);
      e.ids.push(s.id);
      byWeek.set(wk, e);
    }
    const thisWeek = mondayOf(today);
    for (const [wk, e] of [...byWeek].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (wk >= thisWeek) continue;                       // still in progress
      const contract = contractHoursForDate(wk);
      if (!contract) continue;
      // Leave booked in this week also counts towards the contract, by its real
      // hours — a 'day_off' carries none and so must not paper over a shortfall.
      let leaveH = 0;
      for (let k = 0; k < 7; k++) leaveH += leaveHoursByDay.get(addDays(wk, k)) || 0;
      const covered = e.hours + leaveH;
      const short = round2(contract - covered);
      if (short > 0.01) {
        shortWeeks.push({ week_start: wk, week_end: addDays(wk, 6),
                          contracted: contract, covered: round2(covered),
                          short, sick_hours: round2(e.sick), shifts: e.ids.length });
      }
    }
  }
  if (shortWeeks.length) findings.push(finding('week_under_contract', 'warning',
    'Weeks that came out under the weekly contract',
    'Your shifts plus leave in these weeks add up to less than your contracted hours. Normally you work at least your contract, so a short week usually means a shift is missing from the app. If the week really was short, ignore it.',
    shortWeeks, 'Check the week against Rotageek (Import → Compare), or press Ignore.'));

  /* ── Months with shifts but no payslip ─────────────────────────────────── */
  const paidMonths = new Set(payslips.map(p => p.month));
  const firstSlip = payslips.map(p => p.month).sort()[0] || null;
  const thisMonth = today.slice(0, 7);
  const shiftMonths = [...new Set(shifts.filter(s => s.completed).map(s => s.date.slice(0, 7)))];
  const unpaidMonths = shiftMonths
    .filter(m => m < thisMonth && !paidMonths.has(m))
    // Paid on the next month's slip: flagged as such on the Payslips tab, or
    // it's the month before your first payslip — a first part-month always
    // rolls into the first full one.
    .filter(m => !(paidMonths.has(nextMonth(m)) && (paidInNext(m) || (firstSlip && m < firstSlip))))
    .map(m => {
      const rows = shifts.filter(s => s.completed && s.date.startsWith(m));
      return { month: m, shifts: rows.length,
               hours: round1(rows.reduce((t, s) => t + paidHours(s), 0)),
               paid_in: paidMonths.has(nextMonth(m)) ? nextMonth(m) : null };
    });
  if (unpaidMonths.length) findings.push(finding('month_without_payslip', 'info',
    'Months worked with no payslip recorded',
    'You have completed shifts in these months but no payslip on file, so there is nothing to check the pay against — and they\'re missing from the yearly gross, tax and net totals.',
    unpaidMonths, 'Add the payslip from the Payslips tab — or if it was paid on the next month\'s slip, press "Paid in …".'));

  /* ── Leave without hours ───────────────────────────────────────────────── */
  const leaveNoHours = leave.filter(l => l.hours_taken == null)
    .map(l => ({ id: l.id, start_date: l.start_date, end_date: l.end_date,
                 days_taken: l.days_taken, leave_type: l.leave_type }));
  if (leaveNoHours.length) findings.push(finding('leave_missing_hours', 'info',
    'Leave entries with no hours recorded',
    'Entitlement is tracked in hours. These only have days, so anything reading them has to fall back to converting with your hours-per-day setting rather than what was really booked.',
    leaveNoHours, 'Open the entry in Leave and set the hours.'));

  /* ── Clock entries vs the rota ─────────────────────────────────────────── */
  const shiftByDate = new Map(shifts.map(s => [s.date, s]));
  const clockOddities = [];
  for (const c of clocks) {
    const s = shiftByDate.get(c.date);
    if (!s) {
      if (c.clocked_in) clockOddities.push({ date: c.date, issue: 'no shift on this date',
                                             clocked_in: c.clocked_in, clocked_out: c.clocked_out });
      continue;
    }
    if (!c.clocked_in) continue;
    const inDiff = Math.abs(toMins(c.clocked_in) - toMins(s.start_time));
    if (inDiff > CLOCK_TOLERANCE_MINS) {
      clockOddities.push({ date: c.date, issue: `clocked in ${Math.round(inDiff)} min from the rostered start`,
                           clocked_in: c.clocked_in, rostered: s.start_time });
    }
  }
  if (clockOddities.length) findings.push(finding('clock_mismatch', 'info',
    'Clock records that don\'t match the rota',
    'A clock-in an hour or more from the rostered start, or on a day with no shift at all. Sometimes it\'s a genuine early start; sometimes the shift record was never updated to what actually happened.',
    clockOddities, 'Compare the day in Clock In/Out against Shifts.'));

  /* ── Team data ─────────────────────────────────────────────────────────── */
  const teamZero = db.prepare(
    "SELECT cs.id, cs.date, cs.start_time, cs.end_time, c.name FROM colleague_shifts cs " +
    "JOIN colleagues c ON c.id = cs.colleague_id " +
    "WHERE cs.shift_type = 'shift' AND cs.start_time = cs.end_time"
  ).all();
  if (teamZero.length) findings.push(finding('team_zero_length', 'warning',
    'Team shifts with no length',
    'Start and end are the same, so these count as zero hours in team coverage and store-spend figures. Usually an all-day or leave row that came in from OCR typed as a normal shift.',
    teamZero, 'Fix the times, or change the type, in the Team Calendar.'));

  const teamOrphan = db.prepare(
    'SELECT COUNT(*) AS c FROM colleague_shifts WHERE colleague_id NOT IN (SELECT id FROM colleagues)'
  ).get();
  if (teamOrphan && teamOrphan.c > 0) findings.push(finding('team_orphans', 'warning',
    'Team shifts belonging to nobody',
    'Rows pointing at a colleague that no longer exists. They are invisible everywhere but still counted in raw totals.',
    [{ count: teamOrphan.c }], 'Delete them, or re-add the colleague.'));

  return { today, shifts, leave, clocks, payslips, findings };
}

/** What each fixable finding's button says. Anything not here can only be ignored. */
const FIXES = {
  unflagged_bank_holiday: n => `Flag ${n === 1 ? 'it' : `all ${n}`} as bank holiday`,
  stale_hours:            n => `Recalculate ${n === 1 ? 'it' : `all ${n}`}`,
  stale_pay:              n => `Recalculate ${n === 1 ? 'it' : `all ${n}`}`,
  past_incomplete:        n => `Mark ${n === 1 ? 'it' : `all ${n}`} complete`,
};

router.get('/health-check', async (req, res) => {
  const { today, shifts, leave, clocks, payslips, findings: all } = await runChecks();
  const dismissed = readDismissed();

  let ignored = 0;
  const findings = [];
  for (const f of all) {
    const skip = new Set(dismissed[f.code] || []);
    const items = f.items.map(it => ({ ...it, _key: itemKey(f.code, it) }));
    const kept = items.filter(it => !skip.has(it._key));
    ignored += items.length - kept.length;
    if (!kept.length) continue;
    findings.push({
      code: f.code, severity: f.severity, title: f.title, detail: f.detail, fix: f.fix,
      count: kept.length, items: kept.slice(0, 50), truncated: Math.max(0, kept.length - 50),
      fix_label: FIXES[f.code] ? FIXES[f.code](kept.length) : null,
      // Every key, not just the 50 shown, so "Ignore all" really is all
      all_keys: kept.map(it => it._key),
    });
  }

  /* ── Score ─────────────────────────────────────────────────────────────── */
  const errors = findings.filter(f => f.severity === 'error');
  const warnings = findings.filter(f => f.severity === 'warning');
  const infos = findings.filter(f => f.severity === 'info');

  // Weighted against how much data there is, so ten bad rows out of a few
  // hundred doesn't read the same as ten out of twelve.
  const rows = shifts.length + leave.length + clocks.length || 1;
  const affected = findings.reduce((t, f) =>
    t + f.count * (f.severity === 'error' ? 3 : f.severity === 'warning' ? 2 : 1), 0);
  const score = Math.max(0, Math.min(100, Math.round(100 - (affected / rows) * 100)));

  res.json({
    today,
    checked: {
      shifts: shifts.length,
      leave_entries: leave.length,
      clock_entries: clocks.length,
      payslips: payslips.length,
      colleague_shifts: db.prepare('SELECT COUNT(*) AS c FROM colleague_shifts').get().c,
      checks_run: 13,
    },
    score,
    verdict: errors.length ? 'needs attention' : warnings.length ? 'a few things to look at' : 'clean',
    counts: {
      errors: errors.reduce((t, f) => t + f.count, 0),
      warnings: warnings.reduce((t, f) => t + f.count, 0),
      info: infos.reduce((t, f) => t + f.count, 0),
      groups: findings.length,
      ignored,
    },
    findings,
  });
});

/* ── Fixing ────────────────────────────────────────────────────────────── */

function audit(shift_id, action, old_values, new_values) {
  try {
    db.prepare(`INSERT INTO shift_audit_log (shift_id, action, changed_fields, old_values, new_values, source, note)
                VALUES (?, ?, ?, ?, ?, 'data_doctor', ?)`)
      .run(shift_id, action, JSON.stringify(Object.keys(new_values)),
           JSON.stringify(old_values), JSON.stringify(new_values), 'Fixed from Data Doctor');
  } catch (_) { /* the fix matters more than its log line */ }
}

/** Same rule as server.js: a 'none' break is 0, 'partial' uses what was given,
 *  anything else the scheduled length. */
function actualBreak(s) {
  const sched = s.break_scheduled_minutes || 0;
  if (!s.completed) return sched;
  if (s.break_taken === 'none') return 0;
  if (s.break_taken === 'partial' && s.break_taken_minutes != null) return parseInt(s.break_taken_minutes, 10) || 0;
  return sched;
}

/** Rebuild one shift's hours and pay from its own times, break, rate and flag. */
function rebuildShift(s, { isBankHoliday = s.is_bank_holiday ? 1 : 0, completed = s.completed ? 1 : 0 } = {}) {
  const row = { ...s, completed };
  const hours_paid = calcHoursWorked(s.start_time, s.end_time, s.break_scheduled_minutes || 0);
  const hours_worked = calcHoursWorked(s.start_time, s.end_time, actualBreak(row));
  const rate = s.hourly_rate != null ? s.hourly_rate : rateForDate(s.date);
  const calculated_pay = rate != null ? round2(hours_paid * rate * (isBankHoliday ? 2 : 1)) : s.calculated_pay;
  const break_taken_minutes = completed && !s.completed ? actualBreak(row) : s.break_taken_minutes;
  const next = { hours_paid, hours_worked, calculated_pay, is_bank_holiday: isBankHoliday, completed, break_taken_minutes };
  db.prepare(`UPDATE shifts SET hours_paid=?, hours_worked=?, calculated_pay=?, is_bank_holiday=?, completed=?,
              break_taken_minutes=?, updated_at=datetime('now') WHERE id=?`)
    .run(hours_paid, hours_worked, calculated_pay, isBankHoliday, completed, break_taken_minutes, s.id);
  return next;
}

/** Flag every shift on a bank holiday date (optionally only rows newer than
 *  `afterId`) and re-work its pay at double time. Only ever adds the flag. */
async function flagBankHolidayShifts(afterId = 0) {
  const bh = await bankHolidayDates();
  const rows = db.prepare('SELECT * FROM shifts WHERE id > ? AND (is_bank_holiday IS NULL OR is_bank_holiday = 0)')
    .all(afterId).filter(s => bh.has(s.date));
  db.transaction(() => {
    for (const s of rows) {
      const next = rebuildShift(s, { isBankHoliday: 1 });
      audit(s.id, 'bank_holiday_flagged',
            { is_bank_holiday: 0, calculated_pay: s.calculated_pay },
            { is_bank_holiday: 1, calculated_pay: next.calculated_pay });
    }
  })();
  return rows.length;
}

router.post('/health-check/fix/:code', async (req, res) => {
  try {
    const code = req.params.code;
    if (!FIXES[code]) return res.status(400).json({ error: 'That one can\'t be fixed automatically.' });

    if (code === 'unflagged_bank_holiday') {
      return res.json({ fixed: await flagBankHolidayShifts(0) });
    }

    // Re-run the check so the fix reaches exactly the rows it reports — every
    // one, not just the 50 on screen — minus any you chose to ignore.
    const { findings } = await runChecks();
    const f = findings.find(x => x.code === code);
    if (!f) return res.json({ fixed: 0 });
    const skip = new Set(readDismissed()[code] || []);
    const ids = f.items.filter(it => !skip.has(itemKey(code, it))).map(it => it.id);
    const get = db.prepare('SELECT * FROM shifts WHERE id = ?');

    let fixed = 0;
    db.transaction(() => {
      for (const id of ids) {
        const s = get.get(id);
        if (!s) continue;
        if (code === 'past_incomplete') {
          if (s.absence_type) continue;
          const next = rebuildShift(s, { completed: 1 });
          audit(s.id, 'bulk_completed', { completed: 0 }, { completed: 1, hours_worked: next.hours_worked });
        } else {
          const next = rebuildShift(s);
          audit(s.id, 'recalculated',
                { hours_paid: s.hours_paid, hours_worked: s.hours_worked, calculated_pay: s.calculated_pay },
                { hours_paid: next.hours_paid, hours_worked: next.hours_worked, calculated_pay: next.calculated_pay });
        }
        fixed++;
      }
    })();
    res.json({ fixed });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** "It was paid on next month's slip" — the same flag the Payslips tab sets. */
router.post('/health-check/paid-in-next', (req, res) => {
  const month = String(req.body.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'month must be YYYY-MM' });
  setSetting(`paid_in_next_${month}`, '1');
  res.json({ ok: true });
});

/** Ignore (or stop ignoring) rows. Body: { code, keys: [...] } to ignore,
 *  { restore: true } to bring every ignored row back. */
router.post('/health-check/dismiss', (req, res) => {
  if (req.body.restore) {
    setSetting(DISMISS_KEY, '{}');
    return res.json({ ok: true });
  }
  const { code, keys } = req.body;
  if (!code || !Array.isArray(keys)) return res.status(400).json({ error: 'code and keys required' });
  const d = readDismissed();
  d[code] = [...new Set([...(d[code] || []), ...keys.map(String)])];
  setSetting(DISMISS_KEY, JSON.stringify(d));
  res.json({ ok: true });
});

module.exports = router;
module.exports.flagBankHolidayShifts = flagBankHolidayShifts;
