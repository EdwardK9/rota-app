/* ─── Working streak — days in a row ────────────────────────────────────────
   Pure date maths (no database) so it can be tested directly.

   A "worked day" is a calendar date with at least one completed shift.

   Leave keeps a streak alive but is counted separately: a holiday in the
   middle of a run doesn't break it, yet its days are never added to the
   worked-day figure. Two leave inputs, because they answer different questions:

     bridgeDates — every date covered by a leave entry's range. These join
                   the run so a holiday that spans a weekend isn't cut in two.
     leaveDates  — the days leave was actually taken (a subset of the above,
                   without the weekend/days-off inside a range). These are the
                   ones tallied as "leave days".

   Leave never starts or ends a past run — a run is trimmed back to its first
   and last worked day — and a run of leave with no worked day isn't a streak.
   Only the current run keeps trailing leave: you're on holiday right now and
   the streak is still going.

     current  — the run that is still alive: it reaches today or yesterday.
     longest  — the run with the most worked days on record.
   ───────────────────────────────────────────────────────────────────────── */

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00Z');   // noon UTC: immune to DST shifts
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const EMPTY = {
  current: 0, current_leave: 0, current_start: null,
  longest: 0, longest_leave: 0, longest_start: null, longest_end: null,
};

function computeStreak(workedDates, today, bridgeDates = [], leaveDates = bridgeDates) {
  const worked = new Set((workedDates || []).filter(Boolean));
  if (!worked.size) return { ...EMPTY };
  // Leave later than today hasn't happened yet, so it can't keep anything alive.
  const bridge = new Set((bridgeDates || []).filter(d => d && (!today || d <= today)));
  const leave = new Set((leaveDates || []).filter(d => d && (!today || d <= today)));

  const alive = [...new Set([...worked, ...bridge])].sort();

  // Split into runs of consecutive alive days.
  const runs = [];
  let start = alive[0], prev = alive[0];
  for (let i = 1; i < alive.length; i++) {
    if (addDays(prev, 1) !== alive[i]) { runs.push([start, prev]); start = alive[i]; }
    prev = alive[i];
  }
  runs.push([start, prev]);

  const leaveIn = (from, to) => {
    let n = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) if (leave.has(d) && !worked.has(d)) n++;
    return n;
  };
  const workedIn = (from, to) => {
    let n = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) if (worked.has(d)) n++;
    return n;
  };
  const firstWorked = (from, to) => { for (let d = from; d <= to; d = addDays(d, 1)) if (worked.has(d)) return d; return null; };
  const lastWorked  = (from, to) => { for (let d = to; d >= from; d = addDays(d, -1)) if (worked.has(d)) return d; return null; };

  const out = { ...EMPTY };
  runs.forEach(([from, to], i) => {
    const first = firstWorked(from, to);
    if (!first) return;                       // all leave — not a streak
    const last = lastWorked(from, to);
    // The run is current if it reaches today or yesterday (trailing leave included).
    const isCurrent = i === runs.length - 1 && today && (to === today || to === addDays(today, -1));
    const end = isCurrent ? to : last;

    const days = workedIn(first, end);
    if (days > out.longest) {
      out.longest = days; out.longest_leave = leaveIn(first, end);
      out.longest_start = first; out.longest_end = end;
    }
    if (isCurrent) {
      out.current = days; out.current_leave = leaveIn(first, end); out.current_start = first;
    }
  });
  return out;
}

module.exports = { computeStreak, addDays };
