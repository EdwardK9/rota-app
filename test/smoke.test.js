/* ─── Browser smoke test: every page opens on a phone without errors ────────
   Run: npm run test:smoke
   (needs the dev dependencies and a Chromium for Playwright:
    `npm install && npx playwright install chromium`)

   Starts the real server on a throwaway database, waits for the minified
   bundle (what phones actually get), then opens every view at phone size and
   fails on: a JavaScript error, a view showing its "couldn't load" card, or
   the page scrolling sideways.
   ───────────────────────────────────────────────────────────────────────── */
const { chromium, devices } = require('playwright');
const { startServer } = require('./helpers/server');

(async () => {
  const server = await startServer();
  // Set a name so the first-run tutorial (shown only when no name is set yet)
  // doesn't cover the UI and swallow the tab-bar / menu / search clicks below.
  await fetch(server.base + '/api/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ your_name: 'Smoke Test' }),
  });
  // The server minifies in the background; test what a phone would get.
  const deadline = Date.now() + 60000;
  // (one "[bundle] core minified" / "[bundle] rest minified" line each)
  const bothMinified = () => /\[bundle\] core minified/.test(server.log()) && /\[bundle\] rest minified/.test(server.log());
  while (!bothMinified() && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
  }
  const minified = bothMinified();
  console.log(minified ? '\nUsing the minified bundle.' : '\n(minified bundle not ready — testing the plain one)');

  let failures = 0;
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ ...devices['Pixel 7'], timezoneId: 'Europe/London' })).newPage();
    let errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      // External CDNs (xlsx, leaflet, jszip) may be unreachable in CI — not our failure.
      if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text());
    });
    page.on('dialog', d => d.dismiss());

    await page.goto(server.base + '/', { waitUntil: 'networkidle' });
    const views = await page.evaluate(() => {
      const fromDom = [...document.querySelectorAll('.view')].map(v => v.id.replace('view-', ''));
      const registered = [...Object.keys(window.V3 ? V3.views : {}), ...Object.keys(window.V5 ? V5.views : {})];
      return [...new Set([...fromDom, ...registered])];
    });
    console.log(`Opening ${views.length} views at phone size:\n`);

    for (const view of views) {
      errors = [];
      await page.evaluate(v => App.navigate(v), view).catch(e => errors.push('navigate: ' + e.message));
      await page.waitForTimeout(400);
      const state = await page.evaluate(v => ({
        broken: !!document.querySelector(`#view-${v} .view-error`),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }), view);
      const problems = [...errors];
      if (state.broken) problems.push('showed its "couldn\'t load" card');
      if (state.overflow > 1) problems.push(`page scrolls sideways by ${state.overflow}px`);
      if (problems.length) failures++;
      console.log(`  ${problems.length ? 'FAIL' : 'PASS'}  ${view}${problems.length ? '\n        ' + problems.join('\n        ') : ''}`);
    }
    // The phone tab bar and the quick-search palette.
    console.log('\nTab bar and quick search:\n');
    const ui = async (label, fn) => {
      let problem = '';
      try { problem = (await fn()) || ''; } catch (e) { problem = e.message; }
      if (problem) failures++;
      console.log(`  ${problem ? 'FAIL' : 'PASS'}  ${label}${problem ? '\n        ' + problem : ''}`);
    };
    await ui('tab bar switches page and marks the tab', async () => {
      await page.click('.tabbar-btn[data-view="calendar"]');
      await page.waitForTimeout(400);
      const s = await page.evaluate(() => ({ view: App.currentView, active: document.querySelector('.tabbar-btn.active')?.dataset.view }));
      return s.view === 'calendar' && s.active === 'calendar' ? '' : JSON.stringify(s);
    });
    await ui('search finds a hub-only page and opens it', async () => {
      await page.click('#topbarSearch');
      await page.fill('#qsInput', 'money clock');
      await page.waitForTimeout(300);
      const first = await page.evaluate(() => document.querySelector('.qs-item.active .qs-name')?.textContent);
      if (first !== 'Money Clock') return 'top result was ' + first;
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
      const s = await page.evaluate(() => ({ view: App.currentView, closed: document.getElementById('qsOverlay').classList.contains('hidden') }));
      return s.view === 'money-clock' && s.closed ? '' : JSON.stringify(s);
    });
    await ui('the menu opens from the tab bar, short, with one group open at a time', async () => {
      await page.click('.tabbar-btn[data-action="menu"]');
      await page.waitForTimeout(300);
      if (!(await page.evaluate(() => document.getElementById('sidebar').classList.contains('open')))) return 'menu did not open';
      const rows = await page.evaluate(() => document.querySelectorAll('.nav-links > li').length);
      if (rows > 9) return `default menu has ${rows} top-level rows`;
      for (const g of ['team', 'tools']) await page.click(`.nav-group[data-group="${g}"] .nav-group-header`);
      const open = await page.evaluate(() => [...document.querySelectorAll('.nav-group.open')].map(g => g.dataset.group));
      await page.click('.side-btn[data-goto="settings"]');
      await page.waitForTimeout(400);
      const s = await page.evaluate(() => ({ view: App.currentView, menuOpen: document.getElementById('sidebar').classList.contains('open') }));
      return open.join() === 'tools' && s.view === 'settings' && !s.menuOpen ? '' : JSON.stringify({ open, ...s });
    });
    await ui('→ and T step the Shifts month', async () => {
      await page.evaluate(() => App.navigate('shifts'));
      await page.waitForTimeout(400);
      const month = () => page.evaluate(() => ShiftsView.currentMonth);
      const start = await month();
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
      const next = await month();
      await page.keyboard.press('t');
      await page.waitForTimeout(300);
      return next !== start && (await month()) === start ? '' : JSON.stringify({ start, next, back: await month() });
    });
    await ui('date boxes keep their calendar icon inside the box', async () => {
      await page.evaluate(() => App.navigate('export'));
      await page.waitForTimeout(500);
      const r = await page.evaluate(() => {
        const el = [...document.querySelectorAll('#view-export input.date-ui')].find(e => e.offsetParent);
        if (!el) return 'no date box found';
        const stray = el.nextElementSibling && el.nextElementSibling.tagName === 'BUTTON';
        return stray ? 'a separate calendar button is back' : (getComputedStyle(el).backgroundImage.includes('svg') ? '' : 'no icon drawn in the box');
      });
      return r;
    });
    await ui('stat squares all fit on screen (no sideways strip)', async () => {
      await page.evaluate(() => App.navigate('shifts'));
      await page.waitForTimeout(500);
      return page.evaluate(() => {
        const g = document.getElementById('shiftStats');
        const off = [...g.children].filter(c => c.offsetParent && c.getBoundingClientRect().right > window.innerWidth + 1).length;
        return g.scrollWidth > g.clientWidth + 1 || off ? `${off} card(s) off screen` : '';
      });
    });
    await ui('team calendar: day chips jump to a day', async () => {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
      await fetch(server.base + '/api/colleagues', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Chip Tester' }) });
      await fetch(server.base + '/api/team-shifts/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shifts: [{ name: 'Chip Tester', date: today, start_time: '09:00', end_time: '17:00' }] }) });
      await page.evaluate(() => App.navigate('team-calendar'));
      await page.waitForTimeout(700);
      const n = await page.evaluate(() => ({ chips: document.querySelectorAll('.tc-m-daychip').length, rows: document.querySelectorAll('.tc-m-row').length,
        over: document.documentElement.scrollWidth - window.innerWidth }));
      return n.chips === 7 && n.rows >= 1 && n.over <= 1 ? '' : JSON.stringify(n);
    });
    await ui('Esc closes a dialog', async () => {
      await page.evaluate(() => Modal.open('Test', '<p>hello</p>'));
      await page.keyboard.press('Escape');
      return (await page.evaluate(() => Modal.isOpen())) ? 'dialog still open' : '';
    });

    await ui('an old link to a removed page lands on Features', async () => {
      await page.evaluate(() => App.navigate('bingo'));
      await page.waitForTimeout(400);
      const s = await page.evaluate(() => ({ view: App.currentView, cards: document.querySelectorAll('#view-v3-hub .v3-hub-card').length }));
      return s.view === 'v3-hub' && s.cards === 22 ? '' : JSON.stringify(s);
    });
    await ui('every Features card opens a page that exists', async () => {
      const views = await page.evaluate(() => [...document.querySelectorAll('#view-v3-hub .v3-hub-card')].map(c => c.dataset.goto));
      const missing = await page.evaluate(vs => vs.filter(v => !document.getElementById('view-' + v)), views);
      return missing.length ? 'no page for: ' + missing.join(', ') : '';
    });

    // Opening a page other than the dashboard directly (a bookmark, a link, or
    // the back button after a reload): its code is in the second bundle, which
    // has to be fetched before the page can draw.
    console.log('\nOpening pages directly, on a fresh load:\n');
    for (const view of ['shifts', 'clock', 'money-clock', 'v3-hub', 'v5-locations']) {
      const fresh = await (await browser.newContext({ ...devices['Pixel 7'], timezoneId: 'Europe/London' })).newPage();
      const errs = [];
      fresh.on('pageerror', e => errs.push(e.message));
      await fresh.goto(`${server.base}/#${view}`, { waitUntil: 'networkidle' });
      await fresh.waitForTimeout(400);
      const state = await fresh.evaluate(v => {
        const el = document.getElementById('view-' + v);
        return { visible: !!el && !el.classList.contains('hidden'), filled: !!el && el.innerText.trim().length > 20,
                 broken: !!(el && el.querySelector('.view-error')) };
      }, view);
      const problems = [...errs];
      if (!state.visible || !state.filled) problems.push('page did not draw');
      if (state.broken) problems.push('showed its "couldn\'t load" card');
      if (problems.length) failures++;
      console.log(`  ${problems.length ? 'FAIL' : 'PASS'}  #${view}${problems.length ? '\n        ' + problems.join('\n        ') : ''}`);
      await fresh.context().close();
    }
    // Wide-screen check for pages with their own charts: nothing inside them
    // may scroll sideways (Who's In used to show a sliver of horizontal scroll).
    console.log('\nNo sideways scrolling inside pages on a wide screen:\n');
    // A realistic day of team shifts first, so there's a chart to check.
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const day = [['Harper Quinn', '06:45', '12:15'], ['Noah Bell', '10:15', '18:15'],
                 ['Omar Vance', '10:45', '15:15'], ['Fern Vale', '15:15', '18:15']];
    const post = (path, body) => fetch(server.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    for (const [name] of day) await post('/api/colleagues', { name });
    await post('/api/team-shifts/import', { shifts: day.map(([name, start_time, end_time]) => ({ name, date: today, start_time, end_time })) });
    const wide = await (await browser.newContext({ viewport: { width: 1880, height: 906 }, timezoneId: 'Europe/London' })).newPage();
    await wide.goto(server.base + '/', { waitUntil: 'networkidle' });
    for (const view of ['whos-in', 'team-calendar', 'dashboard']) {
      await wide.evaluate(v => App.navigate(v), view);
      await wide.waitForTimeout(400);
      const scrollers = await wide.evaluate(v => [...document.querySelectorAll(`#view-${v} *`)]
        .filter(e => e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)
          && !e.closest('.table-wrapper'))   // wide data tables scroll on purpose
        .map(e => e.className || e.tagName).slice(0, 3), view);
      if (scrollers.length) failures++;
      console.log(`  ${scrollers.length ? 'FAIL' : 'PASS'}  ${view}${scrollers.length ? '\n        scrolls sideways: ' + scrollers.join(', ') : ''}`);
    }
    await wide.context().close();
  } catch (e) {
    failures++;
    console.log('  FAIL  ' + e.stack);
  } finally {
    await browser.close();
    server.stop();
  }
  console.log(failures ? `\n${failures} view(s) FAILED.\n` : '\nAll views passed.\n');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
