#!/usr/bin/env python3
"""swarmbox-secrets: looks for keys and passwords in commits before they leave the box (docs/secrets.md).

  swarmbox-secrets scan DIR REV...        scan the commits `git rev-list REV...` lists in DIR
  swarmbox-secrets check-push ARGS...     what the box's `git` runs before `git ARGS...` when that is a push: the commits no remote has yet

The scanner is gitleaks, with the repository's own .gitleaks.toml and .gitleaksignore when it has them. A secret is never printed: only its
rule, file, line and commit. Exit codes: 0 clean, 2 usage, 3 secrets found, 4 the scan did not run (a push is refused then too).
SWARMBOX_SECRETS_SCAN=0 turns the check of pushes off.
"""
# Standard library only.
import json
import os
import subprocess
import sys

GIT = os.environ.get("SWARMBOX_REAL_GIT") or "/usr/bin/git"
GITLEAKS = os.environ.get("SWARMBOX_TEST_GITLEAKS_BIN") or "gitleaks"
SHOWN = 10
# options of git itself, and of git push, that take their value in the next argument
GIT_VALUED = ("-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--exec-path", "--attr-source")
PUSH_VALUED = ("-o", "--push-option", "--receive-pack", "--exec", "--repo")


class ScanError(Exception):
    pass


def git(pre, *args):
    return subprocess.run([GIT, *pre, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace")


def scan(pre, revs):
    """The findings in the commits of `git rev-list revs`: [{rule, file, line, commit}]."""
    r = git(pre, "rev-list", *revs, "--")
    if r.returncode != 0:
        # gitleaks takes a log it could not read for a clean one, so the list is asked for first
        raise ScanError((r.stderr.strip().splitlines() or ["git rev-list failed"])[-1])
    if not r.stdout.strip():
        return []
    top = git(pre, "rev-parse", "--show-toplevel").stdout.strip() or git(pre, "rev-parse", "--absolute-git-dir").stdout.strip()
    try:
        p = subprocess.run([GITLEAKS, "git", "--no-banner", "--no-color", "--redact", "--log-level", "error", "--exit-code", "3", "--report-format", "json",
                            "--report-path", "/dev/stdout", "--log-opts", " ".join(revs), top],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace", timeout=300)
    except FileNotFoundError:
        raise ScanError("gitleaks is not installed")
    except subprocess.TimeoutExpired:
        raise ScanError("gitleaks took more than 5 minutes")
    if p.returncode == 0:
        return []
    if p.returncode != 3:
        raise ScanError((p.stderr.strip().splitlines() or ["gitleaks exit %d" % p.returncode])[-1])
    try:
        found = json.loads(p.stdout)
    except ValueError:
        found = [{}]
    return [{"rule": f.get("RuleID", "secret"), "file": f.get("File", "?"), "line": f.get("StartLine", 0), "commit": str(f.get("Commit", ""))[:8]}
            for f in found]


def report(found, pushing):
    lines = ["secrets found in %d place%s, nothing was %s:" % (len(found), "" if len(found) == 1 else "s", "sent" if pushing else "merged")]
    lines += ["  %(file)s:%(line)s  %(rule)s  (commit %(commit)s)" % f for f in found[:SHOWN]]
    if len(found) > SHOWN:
        lines.append("  and %d more" % (len(found) - SHOWN))
    lines.append("Take them out of the commits (a new commit on top does not remove them) and replace the exposed keys. "
                 "A false alarm: a `gitleaks:allow` comment on that line, or its fingerprint in .gitleaksignore.")
    return "\n".join(lines)


def split_push(args, depth=0):
    """(options of git, arguments of push) when `git args` is a push, also through an alias; else None."""
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] in GIT_VALUED else 1
    if i >= len(args):
        return None
    if args[i] == "push":
        return args[:i], args[i + 1:]
    if depth < 5:
        a = git(args[:i], "config", "--get", "alias." + args[i])
        words = a.stdout.split() if a.returncode == 0 else []
        if words and not words[0].startswith("!"):
            return split_push(args[:i] + words + args[i + 1:], depth + 1)
    return None


def push_revs(pre, args):
    """What a push sends, as rev-list arguments: the named sources (HEAD when none), without what a remote already has."""
    revs, pos, i = [], [], 0
    while i < len(args):
        a = args[i]
        if a in ("--all", "--branches"):
            revs.append("--branches")
        elif a == "--tags":
            revs.append("--tags")
        elif a == "--mirror":
            revs.append("--all")
        elif a in PUSH_VALUED:
            i += 1
        elif a == "--":
            pos += args[i + 1:]
            break
        elif not a.startswith("-"):
            pos.append(a)
        i += 1
    if "--delete" in args or "-d" in args:
        return []
    refs = [r for r in pos[1:] if r != "tag"]
    for ref in refs:
        src = ref.lstrip("+").split(":", 1)[0]
        if not src:
            if ref.lstrip("+") == ":":
                revs.append("--branches")
            continue            # ":branch" deletes it: nothing is sent
        r = git(pre, "rev-parse", "--verify", "--quiet", src + "^{commit}")
        revs.append(r.stdout.strip() if r.returncode == 0 else "--all")    # a pattern (refs/heads/*) or a name git explains itself
    if not refs and not revs:
        if git(pre, "rev-parse", "--verify", "--quiet", "HEAD").returncode != 0:
            return []           # no commit yet: git says so itself
        revs.append("HEAD")
    return revs + ["--not", "--remotes"] if revs else []


def main(argv):
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__.strip())
        return 0 if argv else 2
    try:
        if argv[0] == "scan" and len(argv) >= 3:
            found = scan(["-C", argv[1]], argv[2:])
        elif argv[0] == "check-push":
            if os.environ.get("SWARMBOX_SECRETS_SCAN") == "0":
                return 0
            p = split_push(argv[1:])
            revs = push_revs(*p) if p else []
            found = scan(p[0], revs) if revs else []
        else:
            print("usage: swarmbox-secrets scan DIR REV... | check-push ARGS...   (swarmbox-secrets --help)", file=sys.stderr)
            return 2
    except ScanError as e:
        print("the secret scan did not run (%s), so nothing went on" % e, file=sys.stderr)
        return 4
    if found:
        print(report(found, argv[0] == "check-push"), file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
