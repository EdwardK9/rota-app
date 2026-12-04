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
