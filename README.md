# Rota App

A simple app for tracking your **shifts, pay, leave and colleagues** — it works
out what you should be paid so you can check it against your payslips, and keeps
your team's rota in one place.

Built for staff who get their rota from **Rotageek**. All your data stays on your
own device — nothing is uploaded anywhere.

---

## Download it (Windows)

The easiest way to use the app is to install it on your PC:

1. Go to the [**Releases**](../../releases/latest) page.
2. Download the installer (`Rota App Setup ....exe`) and run it.
3. The first time you open it, a short tutorial walks you through getting set up.

> **Windows warning on first run:** because the app isn't code-signed, Windows
> may show a blue *"Windows protected your PC"* box. Click **More info →
> Run anyway**. This is normal for small free apps.

Your data is stored privately on your PC and is kept when the app updates.

---

## First run — what to do

The built-in tutorial covers this, but in short:

1. **Enter your details** in *Settings* — your name, pay rate and contracted hours.
2. **Bring your rota in**, on the *Import* page. Two ways:
   - **Screenshot (easiest):** screenshot your week in Rotageek and drop it in —
     the app reads the shifts off the picture. (Uses a free Google AI key; the
     Import page shows how to get one.)
   - **Connect directly:** signs you in so it pulls every week automatically.
     The Import page has step-by-step instructions (it uses your browser's
     developer tools — press **F12** — to copy a couple of values).

That's it — your shifts, pay and team calendar fill in from there.

---

## Other ways to run it

Prefer to self-host? The app also runs in **Docker** (e.g. on a NAS) and is then
reachable from any device on your network. See the
[**Full Guide**](docs/FULL-GUIDE.md) for Docker/TrueNAS setup, backups, the API
reference, the database schema and troubleshooting.

---

## For maintainers — building the Windows installer

The installer is built by GitHub Actions (`.github/workflows/build-windows.yml`):

- **Manually:** Actions tab → *Build Windows app* → *Run workflow*. The installer
  is uploaded as a downloadable artifact.
- **On a release:** push a version tag (`vX.Y.Z`) and the installer is built and
  attached to that GitHub Release automatically.

Locally (on Windows, with dependencies installed): `npm run dist:win`.

---

*Built for Screwfix / Rotageek. See the [Full Guide](docs/FULL-GUIDE.md) for everything else.*
