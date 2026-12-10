#!/usr/bin/env node
// Checks that a packaged desktop build actually contains every production
// dependency it needs, at a version that satisfies what each package asked for.
//
//   node scripts/verify-packaged-deps.js dist/win-unpacked/resources
//
// Why this exists: electron-builder 25.1.8 silently left some hoisted modules
// (call-bind-apply-helpers, side-channel-*, googleapis-common, …) out of
// app.asar. The installer built and installed fine, then the app died on launch
// with "Cannot find module 'call-bind-apply-helpers'". Nothing in the build
// failed, so this walks the packaged tree the way Node's require() would and
// fails the build if anything is missing or the wrong version.

const fs = require('fs');
const os = require('os');
const path = require('path');
const asar = require('@electron/asar');
const semver = require('semver');

const resourcesDir = path.resolve(process.argv[2] || 'dist/win-unpacked/resources');
const asarFile = path.join(resourcesDir, 'app.asar');
const unpackedDir = path.join(resourcesDir, 'app.asar.unpacked');
if (!fs.existsSync(asarFile)) {
  console.error(`No app.asar at ${asarFile}`);
  process.exit(2);
}

// Rebuild the app tree as the running app sees it: app.asar plus the files
// kept outside it in app.asar.unpacked (better-sqlite3's native binary).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rota-packaged-'));
asar.extractAll(asarFile, root);
if (fs.existsSync(unpackedDir)) fs.cpSync(unpackedDir, root, { recursive: true });

// Same lookup as require(): node_modules of this dir, then each parent's.
function findDep(fromDir, name) {
  for (let d = fromDir; ; d = path.dirname(d)) {
    const p = path.join(d, 'node_modules', name, 'package.json');
    if (fs.existsSync(p)) return p;
    if (d === root || d === path.dirname(d)) return null;
  }
}

const packageDirs = [];
(function walk(dir) {
  const nm = path.join(dir, 'node_modules');
  if (!fs.existsSync(nm)) return;
  for (const entry of fs.readdirSync(nm)) {
    if (entry.startsWith('.')) continue;
    const full = path.join(nm, entry);
    const dirs = entry.startsWith('@') ? fs.readdirSync(full).map(s => path.join(full, s)) : [full];
    for (const d of dirs) { packageDirs.push(d); walk(d); }
  }
})(root);

const problems = [];
for (const dir of [root, ...packageDirs]) {
  const pjPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pjPath)) continue;
  const pkg = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
  const where = path.relative(root, dir).replace(/\\/g, '/') || 'the app';
  for (const [name, range] of Object.entries(pkg.dependencies || {})) {
    if (pkg.optionalDependencies && name in pkg.optionalDependencies) continue;
    const found = findDep(dir, name);
    if (!found) { problems.push(`missing ${name}@${range} (needed by ${where})`); continue; }
    const version = JSON.parse(fs.readFileSync(found, 'utf8')).version;
    if (semver.validRange(range) && !semver.satisfies(version, range, { includePrerelease: true })) {
      problems.push(`wrong ${name}: packaged ${version}, ${where} needs ${range}`);
    }
  }
}

fs.rmSync(root, { recursive: true, force: true });

if (problems.length) {
  console.error(`Packaged app is missing dependencies (${problems.length} problem(s)):`);
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(`Packaged app OK: ${packageDirs.length} modules, every dependency resolves.`);
