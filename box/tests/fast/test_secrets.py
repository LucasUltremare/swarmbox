#!/usr/bin/env python3
"""The secret scan before a push (swarmbox-secrets and the box's git, docs/secrets.md): real git on throwaway repositories and a fake gitleaks
that finds the word LEAK in the commits it is given. What it must never do: let such a push through, stop a clean one, or take a scan
that did not run for a clean one.

Run: python3 tests/fast/test_secrets.py
"""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "support"))
from helpers import ROOT  # noqa: E402

SCRIPTS = os.path.join(ROOT, "container", "scripts")
GIT = shutil.which("git")
GITLEAKS = r"""#!/bin/sh
[ -z "$BROKEN" ] || { echo "it broke" >&2; exit 1; }
while [ $# -gt 0 ]; do case $1 in --log-opts) revs=$2; shift ;; *) dir=$1 ;; esac; shift; done
REAL_GIT -C "$dir" log -p $revs | grep -q '^+.*LEAK' || { echo '[]'; exit 0; }
echo '[{"RuleID":"a-rule","File":"k.txt","StartLine":3,"Commit":"abcdef0123456789","Secret":"LEAK"}]'
exit 3
"""


class Secrets(unittest.TestCase):
    def setUp(self):
        self.d = os.path.realpath(tempfile.mkdtemp(prefix="sb-secrets-"))
        self.addCleanup(shutil.rmtree, self.d, True)
        b = os.path.join(self.d, "bin")
        os.mkdir(b)
        self.put(os.path.join(b, "gitleaks"), GITLEAKS.replace("REAL_GIT", GIT))
        shutil.copy(os.path.join(SCRIPTS, "swarmbox-secrets.py"), os.path.join(b, "swarmbox-secrets"))
        with open(os.path.join(SCRIPTS, "swarmbox-git.sh")) as f:
            self.put(os.path.join(b, "git"), f.read().replace("real=/usr/bin/git", "real=" + GIT))
        self.env = {"PATH": b + os.pathsep + os.environ["PATH"], "HOME": self.d, "SWARMBOX_REAL_GIT": GIT, "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_AUTHOR_NAME": "a", "GIT_AUTHOR_EMAIL": "a@b", "GIT_COMMITTER_NAME": "a", "GIT_COMMITTER_EMAIL": "a@b"}
        self.w = os.path.join(self.d, "w")
        self.ok("init", "-q", "--bare", "origin.git", cwd=self.d)
        self.ok("init", "-q", "-b", "main", self.w, cwd=self.d)
        self.ok("remote", "add", "origin", os.path.join(self.d, "origin.git"))
        self.commit("a.txt", "fine")

    @staticmethod
    def put(path, text):
        with open(path, "w") as f:
            f.write(text)
        os.chmod(path, 0o755)

    def git(self, *a, cwd=None, **env):
        return subprocess.run(["git", *a], cwd=cwd or self.w, env=dict(self.env, **env), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def ok(self, *a, cwd=None):
        r = self.git(*a, cwd=cwd)
        self.assertEqual(r.returncode, 0, (a, r.stdout))
        return r.stdout

    def commit(self, name, text):
        with open(os.path.join(self.w, name), "w") as f:
            f.write(text + "\n")
        self.ok("add", "-A")
        self.ok("commit", "-qm", name)

    def remote(self):
        return self.ok("ls-remote", "origin")

    def test_a_clean_push_goes_and_every_form_of_a_push_with_a_secret_is_refused(self):
        self.ok("push", "-q", "-u", "origin", "main")
        before = self.remote()
        self.commit("k.txt", "LEAK")
        self.ok("rm", "-q", "k.txt")
        self.ok("commit", "-qm", "taken out on top")       # it is still in the history
        self.ok("config", "alias.p", "push origin")
        for a in (["push"], ["push", "origin", "main"], ["push", "origin", "+HEAD:refs/heads/x"], ["push", "--all"], ["push", "--mirror"],
                  ["push", "origin", "refs/heads/*:refs/heads/*"], ["-c", "core.pager=cat", "push"], ["-C", self.w, "push", "-o", "x", "origin", "main"],
                  ["push", "--repo", "origin"], ["p", "main"]):
            r = self.git(*a)
            self.assertNotEqual(r.returncode, 0, (a, r.stdout))
            self.assertIn("k.txt:3", r.stdout, a)
            self.assertNotIn("LEAK", r.stdout, "the secret is never shown")
        self.assertEqual(self.remote(), before)

    def test_a_deletion_and_what_a_remote_already_has_are_not_scanned(self):
        self.commit("k.txt", "LEAK")
        self.assertEqual(self.git("push", "-q", "-u", "origin", "main", "main:old", SWARMBOX_SECRETS_SCAN="0").returncode, 0, "the way out")
        self.ok("push", "-q", "origin", ":old")
        self.commit("b.txt", "fine")
        self.ok("push", "-q", "origin", "main")

    def test_a_scan_that_did_not_run_refuses_the_push(self):
        r = self.git("push", "origin", "main", BROKEN="1")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("did not run", r.stdout)
        self.assertEqual(self.remote(), "")

    def test_the_push_button_says_secrets_found(self):
        self.ok("push", "-q", "-u", "origin", "main")
        self.commit("k.txt", "LEAK")
        r = subprocess.run([sys.executable, os.path.join(SCRIPTS, "swarmbox-worktree.py"), "push", self.w], env=self.env, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("secrets_found", r.stdout)


if __name__ == "__main__":
    unittest.main()
