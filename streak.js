/* ─── Working streak — days in a row ────────────────────────────────────────
   Pure date maths (no database) so it can be tested directly.

   A "worked day" is a calendar date with at least one completed shift.
   Leave and days off do NOT count as worked, so they end a streak.

     current  — the run of consecutive worked days that is still alive:
                it must include today, or end yesterday (today's shift just
                hasn't been completed yet, so the streak isn't lost).
     longest  — the longest such run on record.
   ───────────────────────────────────────────────────────────────────────── */

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00Z');   // noon UTC: immune to DST shifts
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function computeStreak(dates, today) {
  const days = [...new Set(dates)].filter(Boolean).sort();
  if (!days.length) return { current: 0, current_start: null, longest: 0, longest_start: null, longest_end: null };

  let longest = 0, longestStart = null, longestEnd = null;
  let runStart = days[0], runLen = 1;
  const closeRun = (end) => {
    if (runLen > longest) { longest = runLen; longestStart = runStart; longestEnd = end; }
  };
  for (let i = 1; i < days.length; i++) {
    if (addDays(days[i - 1], 1) === days[i]) runLen++;
    else { closeRun(days[i - 1]); runStart = days[i]; runLen = 1; }
  }
  closeRun(days[days.length - 1]);

  // The final run is "current" only if it reaches today or yesterday.
  const last = days[days.length - 1];
  let current = 0, currentStart = null;
  if (today && (last === today || last === addDays(today, -1))) {
    current = runLen;
    currentStart = runStart;
  }
  return { current, current_start: currentStart, longest, longest_start: longestStart, longest_end: longestEnd };
}

module.exports = { computeStreak, addDays };
