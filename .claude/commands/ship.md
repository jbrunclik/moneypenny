---
description: Release this session's changes - checks, commit, push, deploy, verify, CI
---

Release: $ARGUMENTS

`scripts/ship.py` does the work; `docs/releasing.md` explains it. Don't run its
steps by hand, and don't open a pull request.

1. List this session's changed files, one by one. Leave out anything you didn't
   change. Write the commit message to a file in the scratchpad.
2. Preview, and check that the list is yours:
   `.venv/bin/python scripts/ship.py --dry-run -F <message file> <files>`
   Invoking `/ship` authorises this release. If only a preview was asked for, stop here.
3. Run the same command without `--dry-run`, as a background task. Its exit code
   is the result: 0 done, 1 stopped, 3 done but something needs a person. Don't
   pipe it.
4. When it stops, fix the cause and run the same command again: checks that
   passed on the same tree are not repeated. If production's state is unknown,
   look before anything else, and tell the user.
5. Once pushed, start `.venv/bin/python scripts/ship.py ci <full sha>` as
   another background task and carry on. On a red run, read the saved evidence,
   fix the cause, and record it: `scripts/ship.py cause <run> "<why>"`.
6. Give the user the script's report as it is: committed, pushed, local checks,
   CI, production, what needs them.
