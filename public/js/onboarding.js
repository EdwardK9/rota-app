// First-run tutorial.
//
// Shown once, on a fresh install, when no name has been set yet (so existing
// self-hosted users who already have data never see it). It is a short, skippable
// walk-through: what the app is, enter your details, and — the fiddly bit — how
// to get your rota in from Rotageek. It is fully self-contained (injects its own
// styles, builds its own overlay) so it needs no CSS-bundle or markup changes.
//
// App.start() calls Onboarding.maybeShow(settings) once settings have loaded.

const Onboarding = {
  DONE_KEY: 'onboardingComplete_v1',
  step: 0,

  // Decide whether this is a genuine first run. We treat an unset name — or the
  // out-of-the-box placeholder — as "new", and remember once it's been seen.
  maybeShow(settings) {
    try { if (localStorage.getItem(this.DONE_KEY)) return; } catch (e) { /* ignore */ }
    // The settings API exposes the user's name as `your_name` (employee_name is
    // kept as a fallback in case that ever changes). No name set — or the
    // out-of-the-box placeholder — means a fresh install.
    const name = ((settings && (settings.your_name || settings.employee_name)) || '').trim();
    const fresh = !name || name.toLowerCase() === 'your name';
    if (!fresh) { this._markDone(); return; }   // existing setup — never show it
    this.open();
  },

  _markDone() { try { localStorage.setItem(this.DONE_KEY, '1'); } catch (e) { /* ignore */ } },

  steps() {
    return [
      {
        icon: '👋',
        title: 'Welcome to the Rota App',
        body: `
          <p>This app keeps track of your <strong>shifts, pay, leave and colleagues</strong> —
          and works out what you should be paid so you can check it against your payslips.</p>
          <p class="ob-note">Everything stays <strong>on this computer</strong>. Nothing is uploaded
          anywhere, and only you can see it.</p>
          <p>Let's get you set up — it only takes a minute. You can skip this and do it later.</p>`,
      },
      {
        icon: '🧍',
        title: 'Step 1 — Your details',
        body: `
          <p>First, tell the app a few things about you in <strong>Settings</strong>:</p>
          <ul>
            <li>Your <strong>name</strong> (so it can tell your shifts apart from colleagues')</li>
            <li>Your <strong>pay rate</strong> and <strong>contracted hours</strong>, under <em>Pay Rates</em></li>
          </ul>
          <p>You can come straight back here afterwards.</p>`,
        action: { label: 'Open Settings', view: 'settings' },
      },
      {
        icon: '📅',
        title: 'Step 2 — Get your rota in',
        body: `
          <p>Your shifts come from <strong>Rotageek</strong>. There are two ways to bring them in,
          both on the <strong>Import</strong> page:</p>
          <p><strong>Easiest — a screenshot.</strong> Open your rota in Rotageek, take a screenshot of
          the week, and drop it onto the Import page. The app reads the shifts off the picture.
          (This uses a free Google&nbsp;AI key — the Import page explains how to get one, it takes a
          couple of minutes and is a one-off.)</p>
          <p><strong>Or — connect it directly.</strong> This pulls every week automatically. You sign
          in to Rotageek in your browser and hand the app your session. The Import page walks you
          through it (it involves opening your browser's developer tools with <strong>F12</strong> and
          copying a couple of values — don't worry, there are step-by-step instructions there).</p>
          <p class="ob-note">Not sure? Start with the screenshot — it's the simplest.</p>`,
        action: { label: 'Open Import', view: 'import' },
      },
      {
        icon: '✅',
        title: "You're all set",
        body: `
          <p>That's it. A few things worth knowing:</p>
          <ul>
            <li>Tap the <strong>🔑 Key</strong> in the menu any time for what the icons and colours mean.</li>
            <li>Your data can be backed up and restored from <strong>Settings → Backup &amp; Restore</strong>.</li>
            <li>This works on your phone too — open the app's address on your phone's browser while on the same Wi‑Fi.</li>
          </ul>
          <p>Enjoy!</p>`,
      },
    ];
  },

  open() {
    if (document.getElementById('obOverlay')) return;
    this._injectStyles();
    const overlay = document.createElement('div');
    overlay.className = 'ob-overlay';
    overlay.id = 'obOverlay';
    overlay.innerHTML = `
      <div class="ob-card" role="dialog" aria-modal="true" aria-label="Welcome">
        <button class="ob-skip" type="button" aria-label="Skip the tutorial">Skip &times;</button>
        <div class="ob-icon" id="obIcon"></div>
        <h2 class="ob-title" id="obTitle"></h2>
        <div class="ob-body" id="obBody"></div>
        <div class="ob-footer">
          <div class="ob-dots" id="obDots"></div>
          <div class="ob-actions">
            <button class="ob-btn ob-ghost" id="obBack" type="button">Back</button>
            <button class="ob-btn ob-primary" id="obNext" type="button">Next</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    overlay.querySelector('.ob-skip').addEventListener('click', () => this.finish());
    overlay.querySelector('#obBack').addEventListener('click', () => this.go(this.step - 1));
    overlay.querySelector('#obNext').addEventListener('click', () => {
      if (this.step >= this.steps().length - 1) return this.finish();
      this.go(this.step + 1);
    });
    overlay.addEventListener('keydown', e => { if (e.key === 'Escape') this.finish(); });

    this.step = 0;
    this.render();
    overlay.querySelector('#obNext').focus();
  },

  go(i) {
    const n = this.steps().length;
    this.step = Math.max(0, Math.min(n - 1, i));
    this.render();
  },

  render() {
    const steps = this.steps();
    const s = steps[this.step];
    const o = document.getElementById('obOverlay');
    if (!o) return;
    o.querySelector('#obIcon').textContent = s.icon;
    o.querySelector('#obTitle').textContent = s.title;

    let bodyHtml = s.body;
    if (s.action) {
      bodyHtml += `<div class="ob-cta"><button class="ob-btn ob-primary ob-cta-btn" type="button"
        data-view="${s.action.view}">${s.action.label} →</button></div>`;
    }
    const body = o.querySelector('#obBody');
    body.innerHTML = bodyHtml;
    const cta = body.querySelector('.ob-cta-btn');
    if (cta) cta.addEventListener('click', () => {
      const view = cta.getAttribute('data-view');
      this.finish();
      if (window.App && typeof App.navigate === 'function') App.navigate(view);
    });

    o.querySelector('#obDots').innerHTML = steps
      .map((_, i) => `<span class="ob-dot${i === this.step ? ' on' : ''}"></span>`).join('');
    o.querySelector('#obBack').style.visibility = this.step === 0 ? 'hidden' : 'visible';
    o.querySelector('#obNext').textContent = this.step === steps.length - 1 ? 'Finish' : 'Next';
  },

  finish() {
    this._markDone();
    const o = document.getElementById('obOverlay');
    if (o) o.remove();
  },

  _injectStyles() {
    if (document.getElementById('obStyles')) return;
    const css = `
.ob-overlay{position:fixed;inset:0;z-index:4000;display:flex;align-items:center;justify-content:center;
  padding:18px;background:rgba(10,12,22,.55);backdrop-filter:blur(3px);animation:obFade .18s ease}
.ob-card{position:relative;width:100%;max-width:560px;max-height:92vh;overflow:auto;
  background:var(--surface,#fff);color:var(--text,#1a1d29);border-radius:18px;
  box-shadow:0 24px 70px rgba(0,0,0,.35);padding:30px 30px 20px;animation:obPop .2s ease}
[data-theme="dark"] .ob-card{background:var(--surface,#1a1d2b)}
.ob-skip{position:absolute;top:14px;right:14px;border:0;background:transparent;cursor:pointer;
  font-size:13px;font-weight:600;color:var(--text-muted,#7a8194);padding:6px 8px;border-radius:8px}
.ob-skip:hover{background:var(--surface-2,#f2f4f8);color:var(--text,#1a1d29)}
.ob-icon{font-size:42px;line-height:1;margin-bottom:10px}
.ob-title{margin:0 0 12px;font-size:23px;font-weight:800;letter-spacing:-.02em}
.ob-body{font-size:15px;line-height:1.6}
.ob-body p{margin:0 0 12px}
.ob-body ul{margin:0 0 12px;padding-left:22px}
.ob-body li{margin:0 0 7px}
.ob-note{background:var(--surface-2,#f4f6fa);border-left:3px solid var(--primary,#6366f1);
  padding:10px 12px;border-radius:0 8px 8px 0;font-size:14px}
[data-theme="dark"] .ob-note{background:rgba(255,255,255,.05)}
.ob-cta{margin:16px 0 4px}
.ob-footer{display:flex;align-items:center;justify-content:space-between;gap:14px;
  margin-top:20px;padding-top:16px;border-top:1px solid var(--border,#e6e9f0)}
.ob-dots{display:flex;gap:7px}
.ob-dot{width:8px;height:8px;border-radius:50%;background:var(--border,#d2d7e2)}
.ob-dot.on{background:var(--primary,#6366f1);transform:scale(1.15)}
.ob-actions{display:flex;gap:10px}
.ob-btn{border:0;border-radius:10px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer}
.ob-primary{background:var(--primary,#6366f1);color:#fff}
.ob-primary:hover{filter:brightness(1.05)}
.ob-ghost{background:var(--surface-2,#eef0f5);color:var(--text,#1a1d29)}
.ob-ghost:hover{filter:brightness(.97)}
@keyframes obFade{from{opacity:0}to{opacity:1}}
@keyframes obPop{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}
@media(max-width:600px){.ob-card{padding:24px 20px 16px}.ob-title{font-size:20px}}
`;
    const style = document.createElement('style');
    style.id = 'obStyles';
    style.textContent = css;
    document.head.appendChild(style);
  },
};

window.Onboarding = Onboarding;
