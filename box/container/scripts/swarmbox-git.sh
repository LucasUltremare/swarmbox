#!/bin/sh
# The box's `git` (installed as /usr/local/bin/git, before /usr/bin on the PATH): the real one, with one step before a push: swarmbox-secrets
# looks for keys and passwords in the commits it would send, and a finding stops it (docs/secrets.md). Not a git hook on purpose: a global
# core.hooksPath turns off the hooks of every repository and stops the pre-commit framework from installing its own, and a repository
# that sets its own (husky) would turn ours off. It guards against a mistake, not against somebody who calls /usr/bin/git.
real=/usr/bin/git
skip=0
for a in "$@"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case $a in
        -C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--exec-path|--attr-source) skip=1 ;;
        -*) ;;
        # the commands run all the time leave here, without a process more
        add|blame|branch|cat-file|checkout|clean|clone|commit|config|describe|diff|diff-tree|fetch|for-each-ref|grep|init|log|ls-files|ls-remote|ls-tree|merge|merge-base|merge-tree|mv|pull|rebase|reflog|remote|reset|restore|rev-list|rev-parse|rm|show|show-ref|stash|status|switch|symbolic-ref|tag|update-index|update-ref|worktree) break ;;
        *) swarmbox-secrets check-push "$@" || exit 1; break ;;
    esac
done
exec "$real" "$@"
