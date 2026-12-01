# Notes for Claude

## Git
- Push finished work straight to `main` — that is the branch the app is pulled
  and deployed from. A working branch is fine while working, but always get the
  result onto `main` (fast-forward when possible) before saying it's done.
- Version bumps: update `version` in package.json, commit, then run
  `node scripts/generate-changelog.js` and commit changelog.json.
