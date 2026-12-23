---
description: Regenerate the Linux visual-regression baselines and look at them
---

Regenerate the Playwright **Linux** visual baselines after an intentional UI
change (see `docs/testing/visual.md`).

1. **Locally, in Docker:** start Docker, then `make test-fe-visual-linux-update`.
   It builds the frontend first and takes a few minutes; check its exit code.
2. **Review honestly.** `git status web/tests/visual/` shows what changed.
   **Open the changed PNGs** and confirm that each change is intended, not
   corruption or unrelated drift. A name/logo/chrome change legitimately shifts
   *dozens* of baselines because full-page snapshots include the sidebar/header;
   then look at one of each kind.
3. **Release them with the UI change:** add the PNGs to the file list of `/ship`.
   It compares every screenshot again before the push.
4. Quit Docker if nothing else uses it.

**Without Docker,** CI can render them. This pushes a temporary branch, so ask
the user first:

1. Push the change to a branch, then
   `gh workflow run update-visual-baselines.yml --ref <branch>`.
2. Wait until it is `completed`:
   `gh run list --workflow update-visual-baselines.yml --limit 1 --json databaseId,status,conclusion`
3. Apply them from a fresh temp dir:
   `D=$(mktemp -d) && gh run download <run-id> -n linux-baselines -D "$D" && cp -R "$D"/* web/tests/visual/ && rm -rf "$D"`
4. Go on with step 2 above, and delete the temporary branch.

Baselines are Git LFS objects; the push uploads them.
