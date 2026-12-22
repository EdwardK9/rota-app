/* ─── API smoke test against a real server ──────────────────────────────────
   Run: npm run test:api   (needs `npm install` — this one uses the real
   better-sqlite3 database, unlike the pure-helper tests in this folder)

   Starts server.js on a spare port with a throwaway DATA_DIR, then exercises
   the paths that matter most day to day: pages and assets are served (and
   bundled), shifts can be created and completed, clocking in/out works and is
   safe to retry, and a team import lands where it should.
   ───────────────────────────────────────────────────────────────────────── */
const { startServer } = require('./helpers/server');

let BASE;
let failures = 0;
function check(label, ok, detail) {
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== undefined ? `\n        got ${JSON.stringify(detail)}` : ''}`);
}

async function req(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() };
}

// A stand-in for the Gemini API, so the screenshot queue can be tested end to
// end without a key or network. `mode` picks how it behaves.
const http = require('http');
const fake = { mode: 'ok', modelsUsed: [], models: ['gemini-main', 'gemini-fallback'] };
const fakeSchedule = { date_range: 'Oct 12, 2026 – Oct 18, 2026', schedule: [
  { date: 'Mon 12', shifts: [{ name: 'Fern Vale', time: '09:00 - 17:00' }] },
  { date: 'Tue 13', shifts: [{ name: 'Gary Alton', time: '12:00 - 20:00' }] },
] };
const fakeGemini = http.createServer((rq, rs) => {
  let body = '';
  rq.on('data', d => { body += d; });
  rq.on('end', () => {
    const send = (code, obj) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(obj)); };
    if (rq.method === 'GET') {   // model list
      return send(200, { models: fake.models.map(n => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent'] })) });
    }
    const model = (rq.url.match(/models\/([^:]+):/) || [])[1];
    fake.modelsUsed.push(model);
    const reply = text => send(200, { candidates: [{ content: { parts: [{ text }] } }] });
    if (fake.mode === 'array-wrapped') return reply(JSON.stringify([fakeSchedule]));
    if (fake.mode === 'quota-then-fallback' && model === 'gemini-main') {
      return send(429, { error: { code: 429, message: 'You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 0', status: 'RESOURCE_EXHAUSTED' } });
    }
    fake.lastPrompt = body;
    if (fake.mode === 'text-only-main' && model === 'gemini-main') {
      return send(400, { error: { code: 400, message: 'Image input modality is not enabled for models/gemini-main', status: 'INVALID_ARGUMENT' } });
    }
    if (fake.mode === 'nonsense') return reply("Sorry, I can't read this image clearly.");
    return reply(JSON.stringify(fakeSchedule));
  });
});

(async () => {
  await new Promise(r => fakeGemini.listen(0, '127.0.0.1', r));
  const server = await startServer({ env: { MINIFY: '0', GEMINI_API_BASE: `http://127.0.0.1:${fakeGemini.address().port}` } });
  BASE = server.base;
  try {
    console.log('\nPage and assets:');
    const page = await req('GET', '/');
    check('index.html is served', page.status === 200 && page.body.includes('<title>'));
    const coreSrc = (page.body.match(/src="(\/js\/app\.core\.js\?v=[^"]+)"/) || [])[1];
    const restSrc = (page.body.match(/name="app-rest-bundle" content="(\/js\/app\.rest\.js\?v=[^"]+)"/) || [])[1];
    check('scripts are served as a core bundle plus a rest bundle', !!coreSrc && !!restSrc && (page.body.match(/<script src=/g) || []).length === 1, page.body.match(/<script src="[^"]+"/g));
    for (const [label, src, marker] of [['core', coreSrc, 'const App'], ['rest', restSrc, 'const ShiftsView']]) {
      if (!src) continue;
      const b = await req('GET', src);
      check(`${label} bundle loads`, b.status === 200 && b.body.includes(marker));
      check(`${label} bundle is cached as immutable`, /immutable/.test(b.headers.get('cache-control') || ''));
    }
    const css = (page.body.match(/href="(\/css\/app\.css\?v=[^"]+)"/) || [])[1];
    check('stylesheets are served as one bundle with a content-hash token',
      !!css && /\?v=[\w.]+-[0-9a-f]{8}$/.test(css) && (page.body.match(/rel="stylesheet"/g) || []).length === 1, css);
    if (css) {
      const sheet = await req('GET', css);
      check('css bundle loads, base rules first and the theme last',
        sheet.status === 200 && /text\/css/.test(sheet.headers.get('content-type') || '')
        && sheet.body.indexOf('/* /css/style.css */') === 0 && sheet.body.indexOf('/* /css/theme.css */') > sheet.body.indexOf('/* /css/mobile.css */'));
      check('css bundle is cached as immutable', /immutable/.test(sheet.headers.get('cache-control') || ''));
    }
    check('security headers set', page.headers.get('x-content-type-options') === 'nosniff');

    console.log('\nErrors come back as JSON:');
    const missing = await req('GET', '/api/does-not-exist');
    check('unknown endpoint → JSON 404', missing.status === 404 && missing.body.error);
    const badJson = await fetch(BASE + '/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    check('malformed JSON → JSON 400', badJson.status === 400 && (await badJson.json()).error);

    console.log('\nSecrets stay on the server:');
    await req('POST', '/api/settings', { gemini_api_key: 'AIza-real-test-key', your_name: 'Rob Hale' });
    const st = await req('GET', '/api/settings');
    check('a saved API key is not sent to the page', st.body.gemini_api_key && !JSON.stringify(st.body).includes('AIza-real-test-key'), st.body.gemini_api_key);
    check('ordinary settings still are', st.body.your_name === 'Rob Hale', st.body.your_name);
    await req('POST', '/api/settings', { ...st.body, your_name: 'Rob H' });   // a form saving everything back
    const stored = new (require('better-sqlite3'))(require('path').join(server.dataDir, 'rota.db'), { readonly: true })
      .prepare("SELECT value FROM settings WHERE key = 'gemini_api_key'").get();
    check('saving the placeholder back keeps the real key', stored && stored.value === 'AIza-real-test-key', stored);

    console.log('\nFeatures:');
    const feats = (await req('GET', '/api/v3/features')).body.features.map(f => f.view);
    check('the feature list is the trimmed set', feats.length === 16 && feats.includes('money-clock') && !feats.includes('bingo') && !feats.includes('did-you-know'), feats);
    for (const f of feats) {
      const api = { 'year-numbers': 'year-in-numbers' }[f] || f;
      const r = await req('GET', '/api/v3/' + api);
      check(`${f} still answers`, r.status === 200, { status: r.status, body: r.body });
    }
    for (const gone of ['/api/v3/did-you-know', '/api/v3/bingo', '/api/v3/trophies', '/api/streaks', '/api/wrapped', '/api/v5/usage']) {
      check(`${gone} is gone`, (await req('GET', gone)).status === 404);
    }
    check('the Clock Map and privacy endpoints remain', (await req('GET', '/api/v5/locations')).status === 200 && (await req('GET', '/api/v5/privacy')).status === 200);

    console.log('\nShifts:');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const created = await req('POST', '/api/shifts', { date: today, start_time: '09:00', end_time: '17:30' });
    check('create a shift', created.status < 300 && created.body.id, created.body);
    const list = await req('GET', `/api/shifts?from=${today}&to=${today}`);
    check('it is listed for its date', list.body.length === 1 && list.body[0].start_time === '09:00', list.body);
    check('pay is calculated', list.body[0].calculated_pay > 0, list.body[0]);
    const week = await req('GET', '/api/rota-history/week?start=' + today);
    const log = await req('GET', '/api/rota-history/log');
    const expected = Math.round(list.body[0].calculated_pay * 100);
    check('Past Rota matches shift pay and break', week.body.versions?.[0]?.impact?.pence === expected &&
      week.body.versions[0].impact.minutes === list.body[0].break_scheduled_minutes, week.body);
    check('history log includes shift pay', log.body.items?.[0]?.new?.impact?.pence === expected, log.body);

    console.log('\nClock in / out:');
    const cin = await req('POST', '/api/clock/in', { time: '08:58', client_id: 'test-in-1' });
    check('clock in', cin.status === 200 && cin.body.clocked_in === '08:58', cin.body);
    const cinAgain = await req('POST', '/api/clock/in', { time: '08:58', client_id: 'test-in-1' });
    check('re-sending the same clock-in is recognised as a repeat', cinAgain.body.replayed === true && cinAgain.body.id === cin.body.id, cinAgain.body);
    const cout = await req('POST', '/api/clock/out', { time: '17:31', client_id: 'test-out-1' });
    check('clock out completes today\'s shift', cout.body.completed_shift && cout.body.completed_shift.id === created.body.id, cout.body);
    const coutAgain = await req('POST', '/api/clock/out', { time: '17:31', client_id: 'test-out-1' });
    check('re-sending the clock-out changes nothing', coutAgain.body.replayed === true, coutAgain.body);
    const yest = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const old2 = new Date(Date.now() - 2 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    // Yesterday's and the day before's shifts were never ticked off; there's also a future shift.
    await req('POST', '/api/shifts', { date: yest, start_time: '09:00', end_time: '17:30' });
    await req('POST', '/api/shifts', { date: tomorrow, start_time: '09:00', end_time: '17:30' });
    await req('POST', '/api/shifts', { date: old2, start_time: '09:00', end_time: '17:30' });
    const streak = await req('GET', '/api/streak');
    check('a shift that has happened counts even if it was never ticked off', streak.status === 200 && streak.body.current === 3 && streak.body.current_start === old2, streak.body);
    check('a future shift does not count', streak.body.longest === 3 && streak.body.longest_end === today, streak.body);
    check('with no leave, the streak reports no leave days', streak.body.current_leave === 0 && streak.body.longest_leave === 0, streak.body);

    const todayClock = await req('GET', '/api/clock/today');
    check('exactly one clock entry for the day', todayClock.body.entries.length === 1, todayClock.body.entries);
    const badTime = await req('POST', '/api/clock/in', { time: '8am' });
    check('a malformed time is rejected', badTime.status === 400);
    const tap = await req('POST', '/api/clock/tap', { time: '18:00', client_id: 'test-tap-1' });
    check('a replayed NFC tap toggles (clocks back in)', tap.body.action === 'in', tap.body);

    console.log('\nTeam import:');
    for (const name of ['Gary Alton', 'Fern Vale']) await req('POST', '/api/colleagues', { name });
    const imp = await req('POST', '/api/colleagues/import-json', { schedule_data: {
      date_range: 'Oct 5 – Oct 11',
      schedule: [
        { date: 'Mon 05', shifts: [{ name: 'Fern Vale', time: '9.00 - 17.00' }, { name: 'Tara Quinn', time: '09:00-17:00' }] },
        { date: 'Tue 06', shifts: [{ name: 'Gary A', time: '1-8pm' }] },
        { date: 'Wed 07', shifts: [{ name: 'Fern Vael', time: '9am - 5pm' }] },
        { date: 'Thu 08', shifts: [] }, { date: 'Fri 09', shifts: [] }, { date: 'Sat 10', shifts: [] }, { date: 'Sun 11', shifts: [] },
      ],
    } });
    check('imports what it can match', imp.body.inserted === 3, imp.body);
    check('reports the name it did not know', JSON.stringify(imp.body.unknownNames) === '["Tara Quinn"]', imp.body.unknownNames);
    const batches = await req('GET', '/api/colleagues/import-batches?limit=5');
    check('the unknown name is shown in Recent Imports', batches.body.batches[0].unknown_names.includes('Tara Quinn'), batches.body.batches[0]);
    await req('POST', '/api/colleagues', { name: 'Tara Quinn' });
    const rerun = await req('POST', `/api/colleagues/import-batches/${imp.body.batchId}/rerun`, {});
    check('re-running after adding them imports their shift', rerun.body.inserted === 1 && !rerun.body.unknownNames.length, rerun.body);

    console.log('\nTeam import — nicknames and saved aliases:');
    await req('POST', '/api/colleagues', { name: 'Thomas Frost' });
    await req('POST', '/api/colleagues', { name: 'Dana Webb' });
    await req('POST', '/api/settings', { your_name: 'Rob Hale' });
    const nick = await req('POST', '/api/colleagues/import-json', { schedule_data: {
      date_range: 'Nov 23 – Nov 29',
      schedule: [
        { date: 'Mon 23', shifts: [{ name: 'Tom Frost', time: '09:00 - 17:00' }, { name: 'Robert Hale', time: '09:00 - 17:00' }, { name: 'Jo Clark-Webb', time: '09:00 - 17:00' }] },
        { date: 'Tue 24', shifts: [] }, { date: 'Wed 25', shifts: [] }, { date: 'Thu 26', shifts: [] }, { date: 'Fri 27', shifts: [] }, { date: 'Sat 28', shifts: [] }, { date: 'Sun 29', shifts: [] },
      ],
    } });
    check('"Tom" is read as the existing "Thomas" and "Robert Hale" as you', nick.body.inserted === 1 && JSON.stringify(nick.body.unknownNames) === '["Jo Clark-Webb"]', nick.body);
    const dana = (await req('GET', '/api/colleagues')).body.find(c => c.name === 'Dana Webb');
    check('a name can be saved as an alias of an existing colleague', (await req('POST', '/api/colleagues/import-aliases', { name: 'Jo Clark-Webb', colleague_id: dana.id })).body.ok);
    const aliased = await req('POST', `/api/colleagues/import-batches/${nick.body.batchId}/rerun`, {});
    check('re-running imports the aliased person under the existing colleague', aliased.body.inserted === 1 && !aliased.body.unknownNames.length, aliased.body);
    const listed = (await req('GET', '/api/colleagues/import-batches?scope=all')).body.batches.find(b => b.id === nick.body.batchId);
    check('after re-run the name is listed as resolved (editable), not unknown', !listed.unknown_names.length && listed.resolved_names.some(r => r.name === 'Jo Clark-Webb' && r.colleague.id === dana.id) && !listed.needs_attention, listed);
    await req('DELETE', '/api/colleagues/import-aliases?name=' + encodeURIComponent('Jo Clark-Webb'));
    check('resetting a name\'s alias is remembered as removed', !(await req('GET', '/api/colleagues/import-batches?scope=all')).body.batches.find(b => b.id === nick.body.batchId).resolved_names.some(r => r.alias));
    await req('POST', '/api/colleagues/import-aliases', { name: 'Someone Else', ignore: true });
    const ign = await req('POST', '/api/colleagues/import-json', { schedule_data: {
      date_range: 'Nov 30 – Dec 6',
      schedule: [{ date: 'Mon 30', shifts: [{ name: 'Someone Else', time: '09:00 - 17:00' }] },
        { date: 'Tue 01', shifts: [] }, { date: 'Wed 02', shifts: [] }, { date: 'Thu 03', shifts: [] }, { date: 'Fri 04', shifts: [] }, { date: 'Sat 05', shifts: [] }, { date: 'Sun 06', shifts: [] }],
    } });
    check('an ignored name is skipped without being reported as unknown', !ign.body.unknownNames.length && ign.body.inserted === 0, ign.body);

    console.log('\nTeam import — a shift that moved to another store:');
    const amelia = (await req('POST', '/api/colleagues', { name: 'Molly Fenwick' })).body;
    const weekOf = (tue) => ({ date_range: 'Oct 19 – Oct 25', schedule: [
      { date: 'Mon 19', shifts: [{ name: 'Fern Vale', time: '09:00 - 17:00' }] },
      { date: 'Tue 20', shifts: [{ name: 'Fern Vale', time: '09:00 - 17:00' }, ...tue] },
      { date: 'Wed 21', shifts: [{ name: 'Fern Vale', time: '09:00 - 17:00' }] },
      { date: 'Thu 22', shifts: [] }, { date: 'Fri 23', shifts: [] }, { date: 'Sat 24', shifts: [] }, { date: 'Sun 25', shifts: [] },
    ] });
    await req('POST', '/api/colleagues/import-json', { schedule_data: weekOf([{ name: 'Molly Fenwick', time: '07:00 - 14:30', store: 'Branch One' }]) });
    const tueShifts = async () => (await req('GET', `/api/working-with/team-calendar?colleagueId=${amelia.id}&from=2026-10-20&to=2026-10-20`)).body.shifts;
    check('the Branch One shift is saved with its store', (await tueShifts()).map(x => x.store).join() === 'Branch One', await tueShifts());
    const moved = await req('POST', '/api/colleagues/import-json', { schedule_data: weekOf([{ name: 'Molly Fenwick', time: '08:00 - 16:00', store: 'Branch Two' }]) });
    const after = await tueShifts();
    check('moving her to another store replaces the old shift', after.length === 1 && after[0].store === 'Branch Two', after);
    check('the clean-up is counted', moved.body.reconciled >= 1, moved.body);
    await req('POST', '/api/colleagues/import-json', { schedule_data: weekOf([]) });
    check('a different-store shift missing from a full day is cleared too', (await tueShifts()).length === 0, await tueShifts());

    console.log('\nClock map — only clock-ins and outs count as "where you clock from":');
    await req('POST', '/api/settings', { commute_work_lat: '51.5', commute_work_lon: '-0.1', commute_home_lat: '51.8', commute_home_lon: '0.2',
      v5_location_enabled: '1', v5_location_on_open: '1' });
    const fix = (kind, lat, lon) => req('POST', '/api/v5/ingest', { session_id: 'map-test', location: { kind, lat, lon, accuracy_m: 10 } });
    await fix('clock_in', 51.5001, -0.1001);
    await fix('clock_out', 51.5002, -0.1002);
    for (let i = 0; i < 4; i++) await fix('app_open', 51.8, 0.2);   // opening the app at home
    const loc = (await req('GET', '/api/v5/locations?days=30')).body;
    const placeCount = n => (loc.by_place.find(p => p.name === n) || {}).count || 0;
    check('app opens at home are not counted as clocking in from home', placeCount('Home') === 0, loc.by_place);
    check('both clock fixes count as Work', placeCount('Work') === 2, loc.by_place);
    const clockOnly = (await req('GET', '/api/v5/locations?days=30&kind=clock')).body;
    check('kind=clock returns clock-ins and outs only', clockOnly.points.length === 2 && clockOnly.points.every(p => p.kind.startsWith('clock')), clockOnly.points.map(p => p.kind));

    console.log('\nScreenshot queue (with a stand-in Gemini):');
    await req('POST', '/api/settings', { gemini_api_key: 'test-key', gemini_model: 'gemini-main' });
    // Each test screenshot's file name shows up in its batch note.
    const queueOne = async (name) => {
      const fd = new FormData();
      fd.append('screenshots', new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }), name + '.jpg');
      const r = await fetch(BASE + '/api/colleagues/screenshot-queue', { method: 'POST', body: fd });
      return (await r.json()).fileIds[0];
    };
    const waitFor = async (fn, ms = 15000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 300)); }
      return null;
    };
    const queueState = async () => (await req('GET', '/api/colleagues/screenshot-queue')).body;
    const doneBatch = async note => (await req('GET', '/api/colleagues/import-batches?limit=20')).body.batches.find(b => (b.note || '').includes(note));

    fake.mode = 'array-wrapped';
    await queueOne('array-wrapped');
    check('a reply wrapped in an array is still imported', await waitFor(() => doneBatch('array-wrapped')), await queueState());

    fake.mode = 'quota-then-fallback';
    fake.modelsUsed = [];
    const fbId = await queueOne('quota-fallback');
    const inQueue = q => [...q.pending, ...q.waiting, ...q.failed].some(x => x.id === fbId);
    const fbDone = await waitFor(async () => !inQueue(await queueState()));
    check('when the main model is out of quota, another model reads it', fbDone && fake.modelsUsed.includes('gemini-fallback'), { state: await queueState(), used: fake.modelsUsed });

    // Auto-pick: the best everyday model for the key, not a text-only or pro one.
    fake.models = ['gemini-2.0-flash', 'gemini-3.1-pro', 'gemini-3.0-flash', 'gemini-3.0-flash-lite', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-image'];
    const gm = (await req('GET', '/api/colleagues/gemini-models')).body;
    check('suggests the newest flash model as the all-rounder', gm.suggestions && gm.suggestions.auto === 'gemini-3.0-flash' && gm.recommended === 'gemini-3.0-flash', gm.suggestions);
    check('…flash-lite as fastest and pro as most accurate', gm.suggestions.fast === 'gemini-3.0-flash-lite' && gm.suggestions.accurate === 'gemini-3.1-pro', gm.suggestions);
    check('text-to-speech and image-output models are not offered', !gm.models.some(m => /tts|image/.test(m)), gm.models);
    await req('POST', '/api/settings', { gemini_model: 'auto' });
    fake.mode = 'ok';
    fake.modelsUsed = [];
    const autoId = await queueOne('auto-pick');
    await waitFor(async () => (await queueState()).pending.every(x => x.id !== autoId));
    check('with the model set to Auto, the best model is the one used', fake.modelsUsed[0] === 'gemini-3.0-flash', fake.modelsUsed);
    await req('POST', '/api/settings', { gemini_model: 'gemini-main' });
    fake.models = ['gemini-main', 'gemini-fallback'];

    fake.mode = 'text-only-main';
    fake.modelsUsed = [];
    const voId = await queueOne('text-only-main');
    const voDone = await waitFor(async () => !(await queueState()).pending.concat((await queueState()).waiting, (await queueState()).failed).some(x => x.id === voId));
    check('a model that can\'t read images is skipped for one that can', voDone && fake.modelsUsed.includes('gemini-fallback'), { used: fake.modelsUsed });
    fake.modelsUsed = [];
    const voId2 = await queueOne('text-only-again');
    await waitFor(async () => (await queueState()).pending.every(x => x.id !== voId2));
    check('…and isn\'t asked again for the next photo', !fake.modelsUsed.includes('gemini-main'), fake.modelsUsed);

    fake.mode = 'nonsense';
    const badId = await queueOne('nonsense');
    const qs = await waitFor(async () => { const q = await queueState(); return [...q.waiting, ...q.failed].some(x => x.id === badId) && q; });
    const bad = qs && [...qs.waiting, ...qs.failed].find(x => x.id === badId);
    check('after one failed try it shows as "will retry", not "failed"', bad && qs.waiting.some(x => x.id === badId), qs);
    check('…with the reason, including what Gemini actually said', bad && /Sorry, I can't read/.test(bad.process_error), bad);

    console.log('\nData Doctor:');
    const sql = new (require('better-sqlite3'))(require('path').join(server.dataDir, 'rota.db'));
    sql.prepare("INSERT INTO settings(key,value) VALUES('v3_bank_holidays_cache',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify({ at: Date.now(), dates: ['2025-12-25', '2025-04-18'] }));
    // 09:00–17:00 with a 30m break, worked straight through: hours_worked is 8,
    // paid is 7.5. Both are right, and this used to be reported as "wrong".
    const straight = (await req('POST', '/api/shifts', { date: '2025-03-03', start_time: '09:00', end_time: '17:00',
      break_scheduled_minutes: 30, break_taken: 'none', completed: true })).body;
    const xmas = (await req('POST', '/api/shifts', { date: '2025-12-25', start_time: '10:00', end_time: '14:00', break_scheduled_minutes: 0 })).body;
    // Flagged just after the response goes out, so give it a moment
    const flagged = await waitFor(async () => sql.prepare('SELECT is_bank_holiday FROM shifts WHERE id = ?').get(xmas.id)?.is_bank_holiday === 1);
    check('a shift created on a bank holiday is flagged as one', flagged, xmas);
    // An old import: on a bank holiday, unflagged, and with paid hours gone stale
    const old = sql.prepare(`INSERT INTO shifts (date, start_time, end_time, break_scheduled_minutes, hourly_rate,
      hours_worked, hours_paid, calculated_pay, completed, is_bank_holiday) VALUES ('2025-04-18','09:00','17:00',30,12,7.25,7.25,87,0,0)`).run().lastInsertRowid;
    const hc1 = (await req('GET', '/api/v3/health-check')).body;
    const codesFor = id => hc1.findings.filter(f => f.items.some(it => it.id === id)).map(f => f.code);
    check('a skipped break is not reported as stale hours', !codesFor(straight.id).includes('stale_hours'), codesFor(straight.id));
    check('stale paid hours, an unflagged bank holiday and an incomplete shift are all reported',
      ['stale_hours', 'unflagged_bank_holiday', 'past_incomplete'].every(c => codesFor(Number(old)).includes(c)), codesFor(Number(old)));
    for (const code of ['stale_hours', 'unflagged_bank_holiday', 'past_incomplete']) {
      const r = await req('POST', `/api/v3/health-check/fix/${code}`, {});
      check(`Fix ${code} reports what it changed`, r.status === 200 && r.body.fixed >= 1, r.body);
    }
    const fixed = sql.prepare('SELECT * FROM shifts WHERE id = ?').get(old);
    check('…and the shift is flagged, recalculated at double time and completed',
      fixed.is_bank_holiday === 1 && fixed.hours_paid === 7.5 && fixed.calculated_pay === 180 && fixed.completed === 1, fixed);
    const hc2 = (await req('GET', '/api/v3/health-check')).body;
    const left = hc2.findings.find(f => f.items.length);
    if (left) {
      await req('POST', '/api/v3/health-check/dismiss', { code: left.code, keys: left.all_keys });
      const hc3 = (await req('GET', '/api/v3/health-check')).body;
      check('ignoring a finding hides it and counts it as ignored',
        !hc3.findings.some(f => f.code === left.code) && hc3.counts.ignored >= left.count, hc3.counts);
    }
    sql.close();
  } catch (e) {
    failures++;
    console.log('  FAIL  ' + e.stack);
  } finally {
    server.stop();
    fakeGemini.close();
  }
  if (failures && process.env.SHOW_SERVER_LOG) console.log(server.log());
  console.log(failures ? `\n${failures} check(s) FAILED.\n` : '\nAll checks passed.\n');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
