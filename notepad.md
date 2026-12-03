# Overview
Add Pi `--terms` JSON-array startup terms ahead of `.ntaboutrc` terms.

# Work
- [x] Register and validate `--terms`; prepend and deduplicate terms.
- [x] Test absent/empty values, CLI-only bootstrap, invalid input, and lifecycle behavior.
- [x] Document usage in README.md.

# Journal
- Work isolated on `dev-terms` from `main`: old `dev` diverges and lacks the current bootstrap. Attempted merge was aborted cleanly; neither original branch changed.
- CLI terms are trimmed; blank entries are ignored. Invalid JSON/non-string entries report a bootstrap error without executing nt.
- Existing empty-config error and bootstrap lifecycle behavior retained.
- `node --test specs/pi-input.tests.mjs specs/pi-terms.tests.mjs`: 11 passed. Virtual config files and mocked execution avoid note-store side effects. `git diff --check` passed.
