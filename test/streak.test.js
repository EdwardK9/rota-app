/* ─── Working streak ────────────────────────────────────────────────────────
   Run: node test/streak.test.js
   ───────────────────────────────────────────────────────────────────────── */
const { computeStreak, addDays } = require('../streak');

let pass = true;
function check(label, ok, detail) {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : (detail ? '  -> ' + detail : '')}`);
  if (!ok) pass = false;
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log('\nNo shifts:');
check('everything is zero', computeStreak([], '2026-12-04').current === 0 && computeStreak([], '2026-12-04').longest === 0);

console.log('\nCurrent streak:');
let r = computeStreak(['2026-12-02', '2026-12-03', '2026-12-04'], '2026-12-04');
check('run ending today counts', r.current === 3 && r.current_start === '2026-12-02', JSON.stringify(r));
r = computeStreak(['2026-12-02', '2026-12-03'], '2026-12-04');
check('run ending yesterday is still alive', r.current === 2, JSON.stringify(r));
r = computeStreak(['2026-12-01', '2026-12-02'], '2026-12-04');
check('run that ended two days ago is broken', r.current === 0 && r.longest === 2, JSON.stringify(r));
r = computeStreak(['2026-12-04', '2026-12-04', '2026-12-03'], '2026-12-04');
check('two shifts on one day count once', r.current === 2, JSON.stringify(r));

console.log('\nLongest streak:');
r = computeStreak(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-02-10', '2026-02-11'], '2026-02-11');
check('longest is the older, longer run', r.longest === 4 && r.longest_start === '2026-01-01' && r.longest_end === '2026-01-04', JSON.stringify(r));
check('current is the newer, shorter run', r.current === 2, JSON.stringify(r));
r = computeStreak(['2026-12-04', '2026-12-02'], '2026-12-04');
check('unsorted input and a gap day', r.current === 1 && r.longest === 1, JSON.stringify(r));

console.log('\nLeave keeps a streak alive, counted separately:');
// Worked Mon 23 – Wed 25, leave Thu 26 – Fri 27, worked Mon 30 Nov (Sat/Sun off), today Mon 30 Nov.
const wk = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-30'];
r = computeStreak(wk, '2026-11-30', ['2026-11-26', '2026-11-27'], ['2026-11-26', '2026-11-27']);
check('leave days do not break the run (but a plain weekend does)', r.current === 1 && r.current_start === '2026-11-30', JSON.stringify(r));
r = computeStreak(wk, '2026-11-30', ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'], ['2026-11-26', '2026-11-27']);
check('a leave range spanning the weekend bridges it', r.current === 4 && r.current_start === '2026-11-23', JSON.stringify(r));
check('leave is tallied separately from worked days', r.current_leave === 2 && r.longest === 4 && r.longest_leave === 2, JSON.stringify(r));
check('weekend inside the range is not counted as leave', r.current_leave === 2, JSON.stringify(r));
r = computeStreak(['2026-11-23', '2026-11-24'], '2026-11-30', ['2026-11-25', '2026-11-26'], ['2026-11-25', '2026-11-26']);
check('trailing leave ends a past run at its last worked day', r.longest === 2 && r.longest_end === '2026-11-24' && r.longest_leave === 0, JSON.stringify(r));
r = computeStreak(['2026-11-23', '2026-11-24'], '2026-11-26', ['2026-11-25', '2026-11-26'], ['2026-11-25', '2026-11-26']);
check('on holiday right now: the current run is alive and shows its leave', r.current === 2 && r.current_leave === 2, JSON.stringify(r));
r = computeStreak(['2026-11-23', '2026-11-24'], '2026-11-24', ['2026-11-25', '2026-11-26'], ['2026-11-25', '2026-11-26']);
check('leave booked in the future does not count yet', r.current === 2 && r.current_leave === 0, JSON.stringify(r));
r = computeStreak(['2026-11-30'], '2026-11-30', ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'], ['2026-11-26', '2026-11-27']);
check('leave before the first shift does not start a run', r.current === 1 && r.current_start === '2026-11-30' && r.current_leave === 0, JSON.stringify(r));
r = computeStreak([], '2026-11-30', ['2026-11-26'], ['2026-11-26']);
check('leave alone is not a streak', r.current === 0 && r.longest === 0, JSON.stringify(r));
r = computeStreak(['2026-11-30', '2026-11-26'], '2026-11-30', ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'], ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30']);
check('a shift worked on a leave day counts once, as worked', r.current === 2 && r.current_leave === 3, JSON.stringify(r));

console.log('\nDate edges:');
check('rolls over a month end', addDays('2026-01-31', 1) === '2026-02-01');
check('rolls over a year end', addDays('2026-12-31', 1) === '2027-01-01');
check('goes back across the clocks changing', addDays('2026-03-29', -1) === '2026-03-28');
r = computeStreak(['2026-12-30', '2026-12-31', '2027-01-01'], '2027-01-01');
check('streak survives a year boundary', r.current === 3, JSON.stringify(r));
r = computeStreak(['2026-03-28', '2026-03-29', '2026-03-30'], '2026-03-30');
check('streak survives the March clock change', r.current === 3, JSON.stringify(r));

console.log(pass ? '\nAll streak checks passed.\n' : '\nSome streak checks FAILED.\n');
process.exit(pass ? 0 : 1);
