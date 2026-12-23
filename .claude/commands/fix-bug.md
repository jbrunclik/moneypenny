---
description: Bug-fix workflow - root cause, failing test first, release
---

Fix a bug: $ARGUMENTS

1. **Root cause first (no fixes yet).** Read the error fully, reproduce it, trace the bad value to its source. Do NOT
   propose a fix before the root cause is understood — symptom patches regress.

2. **Failing test first.** Write a
   test that reproduces the bug and watch it fail for the *expected* reason:
   - backend logic → `tests/unit/`
   - API behavior → `tests/integration/`
   - UI → `web/tests/e2e/` (rebuild first; E2E runs the last `make build`)

3. **Minimal fix.** Smallest change that makes the test pass. No "while I'm here."

4. **Verify.** The test passes, and so do its neighbours; no new warnings.

5. **Docs.** A new pitfall goes into the relevant `docs/` page; a flake fixed
   comes out of TODO.md.

6. **Release** with `/ship` and a `fix(scope): ...` message when the user asks
   for it. It runs the checks the change needs.
