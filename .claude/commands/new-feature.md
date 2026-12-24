---
description: Feature workflow - agree the design, TDD, review, docs, release
---

Implement a new feature: $ARGUMENTS

1. **Design first.** Read the code and docs it touches. Then give a short
   design: what changes, the options, a recommendation, open decisions
   numbered. Wait for approval before writing code. A larger design goes to
   `docs/superpowers/specs/`, deleted by the commit that finishes the work;
   code comments point to the feature page, never to it.

2. **Implement test first.** A failing test, the smallest code that passes it,
   then tidy up. Follow existing patterns; functions <50 lines; type hints
   (Python) / strict TS; pull magic values from `config.{ts,py}` and
   `constants.{ts,py}`.

3. **Test.** Backend unit → `tests/unit/`, integration → `tests/integration/`,
   UI → `web/tests/e2e/`. E2E runs the last `make build`, so rebuild before
   Playwright. Visual change? see `/regen-baselines`.

4. **Review.** After a significant change, get one independent review of the
   diff (a fresh subagent that gets the requirements and the diff, not your
   conclusions) and fix what it finds.

5. **Docs.** Run the `docs-updater` agent. Keep infra details (hostnames,
   server topology) OUT of repo docs — that knowledge lives in private memory.
   A change users can see needs an announcement (A7).

6. **Release** with `/ship` when the user asks for it. It runs the checks the
   change needs, so don't run the full suite separately first.
