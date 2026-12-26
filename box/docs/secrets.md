# Secrets before a push

Before a `git push` leaves the box, `swarmbox-secrets` runs [gitleaks](https://github.com/gitleaks/gitleaks) on the commits no remote has
yet. A key or a password stops the push and shows its file, line, rule and commit, never the value. It covers the Studio's push button, a push
typed in a terminal, one an agent runs, and the approval of a task (`tasks.md`).

**When it finds something**, take it out of the commits themselves (`git commit --amend`, `git rebase -i`): a new commit that deletes the line
leaves it in the history. A key that was ever pushed must be replaced.

**A false alarm**: end the line with `gitleaks:allow`, or put the finding's fingerprint in `.gitleaksignore`. A `.gitleaks.toml` in the
repository is followed. `SWARMBOX_SECRETS_SCAN=0 git push` skips it once.

If the scan cannot run, the push is refused too.

## What it is not

It guards against a mistake, not against somebody who wants around it: the box's `git` is a small program in front of `/usr/bin/git`, and
calling that one, or a program with its own git inside, skips it. It is not a git hook because a global `core.hooksPath` would turn off the
hooks of your repositories.
