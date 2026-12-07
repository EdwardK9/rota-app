/* Run: node test/pay-audit-leave.test.js
   Pay Audit's two leave checks (v3/payAudit.js): which leave rule the payslips
   support, and the average week behind the annual leave adjustment. DB stubbed. */
const Module = require('module');
const origLoad = Module._load;
Module._load = function (req, ...a) {
  return /(^|\/)db$/.test(req) ? { db: { prepare: () => ({ get: () => null, all: () => [] }) } } : origLoad.call(this, req, ...a);
};
const { leaveRuleEvidence, averageWeek, excessOf, nextMonthOf } = require('../v3/payAudit')._test;

let failed = 0;
const check = (name, ok) => { console.log((ok ? '  ok   ' : '  FAIL ') + name); if (!ok) failed++; };
const W = (week_start, worked, leave = 0, contract = 20) => ({ week_start, month: week_start.slice(0, 7), worked, leave, contract });
const byMonth = weeks => { const m = new Map(); for (const w of weeks) { if (!m.has(w.month)) m.set(w.month, []); m.get(w.month).push(w); } return m; };
const slips = o => new Map(Object.entries(o).map(([k, v]) => [k, { additional_hours_qty: v, addt_hours_prev_qty: 0 }]));

check('4h leave + 18.5h shifts on 20h: 2.5h if leave counts', excessOf(W('2026-11-23', 18.5, 4), true) === 2.5);
check('…and nothing if it doesn\'t', excessOf(W('2026-11-23', 18.5, 4), false) === 0);
check('December rolls into January', nextMonthOf('2026-12') === '2027-01');

const weeks = [W('2026-09-07', 20, 4), W('2026-09-14', 25), W('2026-10-12', 25, 4), W('2026-10-19', 25)];
let ev = leaveRuleEvidence(slips({ '2026-09': 9, '2026-10': 14, '2026-11': 0 }), byMonth(weeks));
check('paid as if leave counts → "counting"', ev.verdict === 'counting' && ev.months.length === 2);
ev = leaveRuleEvidence(slips({ '2026-09': 5, '2026-10': 10, '2026-11': 0 }), byMonth(weeks));
check('paid on shifts only → "excluding"', ev.verdict === 'excluding');
ev = leaveRuleEvidence(slips({ '2026-09': 7, '2026-10': 12, '2026-11': 0 }), byMonth(weeks));
check('paid halfway between → "unclear"', ev.verdict === 'unclear');
ev = leaveRuleEvidence(slips({ '2026-09': 9, '2026-10': 14 }), byMonth(weeks));
check('a month without its next payslip is not evidence', ev.months.length === 1 && ev.months[0].month === '2026-09');
ev = leaveRuleEvidence(slips({ '2026-09': 5, '2026-10': 5 }), byMonth([W('2026-09-14', 25), W('2026-09-21', 10, 10)]));
check('no week where the rules differ → no evidence', ev.verdict === 'unclear' && ev.months.length === 0);

const hist = [];
for (let i = 0; i < 60; i++) {
  const d = new Date(2025, 9, 6 + 7 * i);
  const ws = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  hist.push(W(ws, i === 50 ? 10 : 25, i === 50 ? 12 : 0));
}
const avg = averageWeek(hist, hist[59].week_start);
check('average skips leave weeks and uses at most 52', avg && avg.hours === 25 && avg.weeks === 52);
check('too little history → no average', averageWeek(hist, hist[2].week_start) === null);

process.exit(failed ? 1 : 0);
