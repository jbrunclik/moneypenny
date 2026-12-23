# Releasing

One path from changed files to production: `scripts/ship.py`, or `/ship` in a
Claude Code session. It replaced hand-assembled command chains, in which a
rejected push or a failed check could go unnoticed (Dec 2026).

Claude Code has its own `/ship`, which opens a pull request; `skillOverrides` in
`.claude/settings.json` turns it off here so that this one runs.

```bash
.venv/bin/python scripts/ship.py --dry-run -F message.txt src/a.py tests/unit/test_a.py
.venv/bin/python scripts/ship.py -F message.txt src/a.py tests/unit/test_a.py
.venv/bin/python scripts/ship.py               # the branch's commits, or resume
.venv/bin/python scripts/ship.py deploy <sha>  # a commit an earlier release checked and pushed
.venv/bin/python scripts/ship.py ci <sha>      # follow CI, in the background
.venv/bin/python scripts/ship.py cause <run> "<why it failed>"
```

## What it does

1. Fetches, and stops when the branch is behind `main` or the checkout holds a
   change that isn't in the file list. In the shared checkout, every unpushed
   commit must be named (`--commit <sha>`); a worktree's commits are its own.
2. Formats the listed files, scans them and the messages for production
   details, and runs the checks of the [gate table](conventions.md#the-gate-table),
   cheap ones first. Each check's own exit code decides.
3. Commits exactly the listed files. The commit's git tree must be the one the
   checks ran on, or nothing is pushed.
4. Pushes, and asks the remote whether it has that full SHA. When `main` moved
   during the checks, it rebases and checks the new tree, at most twice.
5. Deploys exactly that commit (`make update SHA=...`, see
   [deployment.md](deployment.md#deploying-and-rolling-back)), then looks at
   production twice: the running commit, the health check, the service and the
   log's error lines.
6. Prints the report: committed, pushed, local checks, CI, production, what
   needs a person. It is printed after a failure too. The exit code is 0 when
   done, 1 when stopped, 3 when done but something needs a person.

**Resuming:** run the same command again. A check that passed on the same tree
is not repeated, and a pushed commit goes straight to its deploy, even when
`main` has moved on since. That works only in the checkout that released it; a
commit released with `--no-deploy` always needs `ship.py deploy <sha>`. Once HEAD is another commit, use `ship.py deploy <sha>`. The frontend is rebuilt for every browser run: the build is not part of the tree.

## Settings

Where production is stays outside the repo (S9): `~/.config/moneypenny/ship.toml`,
in the format shown in `scripts/shipping/config.py`. Results, logs, traces and
CI evidence are kept in `~/.local/state/moneypenny/`.

## Locks

One release, one deploy and one heavy test run at a time on a machine. The
heavy lock also covers `make test`, `make test-fe-e2e` and the visual targets
run by hand: a second run waits and says who holds the lock. Single test files
run directly (`pytest <file>`) don't take it. The locks belong to the kernel, so
a killed process never leaves one behind.

## When something fails

- **An E2E test:** the traces are kept and only the failed tests run once more.
  Up to three that then pass don't stop the release, but the report names them;
  the same test in a second release asks for a TODO or quarantine entry (T6). A
  failing test that the change itself edits is never rerun.
- **A screenshot:** stops. A bug gets fixed; an intended change needs new
  baselines (`/regen-baselines`), looked at before they are committed. The gate
  compares the Linux Chromium baselines, like CI.
- **The deploy or the look at production:** the report says what is running or
  that it's unknown. Look before starting another deploy; going back is
  `make rollback`.
- **CI:** `ship.py ci` saves the logs, traces and screenshots first. Record the
  cause with `ship.py cause`; the failed run is deleted once a newer run
  containing the same commit is green.

A deploy doesn't install changed systemd units, add settings to `.env` files or
rebuild the sandbox image. The report names those steps when a change needs them.
