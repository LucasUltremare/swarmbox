#!/usr/bin/env python3
"""Settings > Connections (connections.mjs, docs/connections.md) against a pretend `gh`: what it reads of `gh auth status`, the one-time
code of the sign-in, the repositories and the clone, and what the box knows of Tailscale. No network and no GitHub account: the `gh` here
is a shell script of the test, first on the PATH.

Run: python3 tests/fast/test_connections_web.py
"""
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "support"))
from helpers import stage_herdr_web  # noqa: E402

GH = r"""#!/bin/sh
# a pretend gh: signed in when $WORK/authed is there
echo "$*" >> "$WORK/calls"
case "$1 $2" in
"auth status")
    if [ -f "$WORK/authed" ]; then
        printf 'github.com\n  ✓ Logged in to github.com account octo-cat (/home/agent/.config/gh/hosts.yml)\n  - Git operations protocol: https\n'
        printf "  - Token scopes: 'gist', 'read:org', 'repo'\n"
        exit 0
    fi
    echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2; exit 1 ;;
"auth login")
    [ -f "$WORK/refuse" ] && { echo "error: ghp_abcdefghij0123456789 was refused" >&2; exit 1; }
    echo "! First copy your one-time code: AB12-CD34" >&2
    echo "Open this URL to continue in your web browser: https://github.com/login/device" >&2
    i=0
    while [ ! -f "$WORK/signed" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
    [ -f "$WORK/signed" ] || exit 1
    : > "$WORK/authed"; exit 0 ;;
"auth setup-git") : > "$WORK/setup-git"; exit 0 ;;
"auth logout") rm -f "$WORK/authed"; exit 0 ;;
"api --hostname")
    [ -f "$WORK/authed" ] || { echo "gh: To get started with GitHub CLI, please run: gh auth login" >&2; exit 4; }
    cat "$WORK/repos.json"; exit 0 ;;
"repo clone")
    [ "$3" = octo-cat/broken ] && { echo "fatal: repository not found" >&2; exit 1; }
    mkdir -p "$4/.git"; exit 0 ;;
esac
exit 2
"""

SCRIPT = r"""
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ConnectionError, createConnections, findGh, githubSlug, parseAuthStatus, parseDeviceCode, shapeRepo } from './connections.mjs';
import { ACCESS_FILE } from './tailscale-access.mjs';

const work = process.env.WORK;
const home = path.join(work, 'home');
const until = async (fn, what) => {
  for (let i = 0; i < 200; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail(`never: ${what}`);
};
const refused = async (fn, code) => {
  try { await fn(); } catch (e) { assert.ok(e instanceof ConnectionError, String(e)); assert.equal(e.code, code); return; }
  assert.fail(`not refused: ${code}`);
};

// what gh prints, old and new wording
assert.deepEqual(parseAuthStatus("  ✓ Logged in to github.com account octo-cat (keyring)\n  - Git operations protocol: ssh\n  - Token scopes: 'repo', \"gist\""),
  { connected: true, login: 'octo-cat', scopes: ['repo', 'gist'], protocol: 'ssh' });
assert.equal(parseAuthStatus('✓ Logged in to github.com as old-style (oauth_token)').login, 'old-style');
assert.deepEqual(parseAuthStatus('You are not logged into any GitHub hosts.'), { connected: false, login: '', scopes: [], protocol: '' });
assert.equal(parseDeviceCode('! First copy your one-time code: 12AB-34CD\nPress Enter'), '12AB-34CD');
assert.equal(parseDeviceCode('Opening github.com'), '');
assert.equal(githubSlug('https://github.com/Octo-Cat/Hello.git'), 'octo-cat/hello');
assert.equal(githubSlug('git@github.com:octo-cat/hello'), 'octo-cat/hello');
assert.equal(githubSlug('https://gitlab.com/octo-cat/hello.git'), '');
assert.deepEqual(shapeRepo({ full_name: 'a/b', private: 1, owner: { login: 'a' }, updated_at: '2026-01-02', token: 'never' }),
  { full_name: 'a/b', description: '', private: true, fork: false, archived: false, pushed_at: '2026-01-02', owner: 'a', language: '' });
assert.equal(findGh({ PATH: '' }, []), '');
assert.equal(findGh({ PATH: path.join(work, 'bin') }, []), path.join(work, 'bin', 'gh'));

// a project of the box whose origin is one of the account's repositories
const site = path.join(home, 'site');
fs.mkdirSync(path.join(site, '.git'), { recursive: true });
fs.writeFileSync(path.join(site, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:Octo-Cat/Site.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n');
fs.mkdirSync(path.join(home, '.ssh'));
fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519.pub'), 'ssh-ed25519 AAAA box\n');
fs.writeFileSync(path.join(work, 'repos.json'), JSON.stringify([
  { full_name: 'octo-cat/site', private: true, owner: { login: 'octo-cat' }, pushed_at: '2026-12-01T00:00:00Z', language: 'HTML' },
  { full_name: 'octo-cat/api', fork: true, owner: { login: 'octo-cat' } },
  { full_name: 'octo-cat/broken', owner: { login: 'octo-cat' } },
  { full_name: '../etc/passwd' },
]));

const conn = createConnections({ projects: () => [{ path: site }], home });
const local = { headers: { host: '127.0.0.1:7681' } };

// not signed in: the status says so, and the repositories are refused with a code the page has words for
let st = await conn.status(local);
assert.deepEqual(st.github, { gh: true, connected: false, login: '', scopes: [], protocol: '', flow: null });
assert.equal(st.ssh.pubkey, 'ssh-ed25519 AAAA box');
assert.equal(st.clone_root, home);
assert.deepEqual(st.tailscale, { on: false, allow: [], via: 'local', login: '', address: '' });
await refused(() => conn.repos(), 'github_not_connected');

// a sign-in gh refuses: its last line, with nothing that looks like a token
fs.writeFileSync(path.join(work, 'refuse'), '');
conn.startLogin();
await until(async () => (await conn.status(local)).github.flow.state === 'failed', 'the refused sign-in');
st = await conn.status(local);
assert.match(st.github.flow.message, /was refused/);
assert.doesNotMatch(st.github.flow.message, /ghp_/);
fs.rmSync(path.join(work, 'refuse'));
conn.cancelLogin();

// the sign-in: the code shows, a second click starts no second gh, and it ends when the person signs in on github.com
const flow = conn.startLogin();
assert.equal(conn.startLogin(), flow);
await until(() => flow.state === 'waiting', 'the one-time code');
st = await conn.status(local);
assert.deepEqual(st.github.flow, { state: 'waiting', code: 'AB12-CD34', url: 'https://github.com/login/device', message: '' });
assert.equal(JSON.stringify(st).includes('child'), false);
fs.writeFileSync(path.join(work, 'signed'), '');
await until(() => fs.existsSync(path.join(work, 'setup-git')), 'gh auth setup-git');
st = await conn.status(local);
assert.deepEqual([st.github.connected, st.github.login, st.github.protocol, st.github.flow.state, st.github.flow.code], [true, 'octo-cat', 'https', 'done', '']);
assert.deepEqual(st.github.scopes, ['gist', 'read:org', 'repo']);
assert.match(fs.readFileSync(path.join(work, 'calls'), 'utf8'), /^auth login --hostname github\.com --git-protocol https --web$/m);

// the repositories: only real names, the one a project has is marked
let list = await conn.repos();
assert.deepEqual(list.repos.map((r) => [r.full_name, r.cloned, r.private, r.fork]),
  [['octo-cat/site', site, true, false], ['octo-cat/api', '', false, true], ['octo-cat/broken', '', false, false]]);
assert.equal(list.more, false);

// a clone goes to the home; a name that is no repository, and a folder that is already there, are refused
await refused(async () => conn.clone('octo-cat/../x'), 'bad_repo');
await refused(async () => conn.clone('-x/y; rm -rf'), 'bad_repo');
await refused(async () => conn.clone('octo-cat/site'), 'folder_exists');
const job = conn.clone('octo-cat/api');
assert.equal(job.path, path.join(home, 'api'));
assert.equal(conn.clone('octo-cat/api'), job);
await until(() => job.state === 'done', 'the clone');
assert.ok(fs.existsSync(path.join(home, 'api', '.git')));
const bad = conn.clone('octo-cat/broken');
await until(() => bad.state === 'failed', 'the failed clone');
assert.equal(bad.message, 'fatal: repository not found');
list = await conn.repos();
assert.deepEqual(list.repos.map((r) => r.clone && r.clone.state), [null, 'done', 'failed']);
assert.deepEqual(Object.keys((await conn.status(local)).clones).sort(), ['octo-cat/api', 'octo-cat/broken']);

// Tailscale: who may come in, and whether this request came through it
fs.mkdirSync(path.dirname(ACCESS_FILE), { recursive: true });
fs.writeFileSync(ACCESS_FILE, JSON.stringify({ allow: ['ana@example.com', ' '] }));
st = await conn.status({ headers: { host: 'box.tail1234.ts.net', 'tailscale-user-login': 'ana@example.com' } });
assert.deepEqual(st.tailscale, { on: true, allow: ['ana@example.com'], via: 'tailscale', login: 'ana@example.com', address: 'https://box.tail1234.ts.net' });
assert.deepEqual((await conn.status(local)).tailscale, { on: true, allow: ['ana@example.com'], via: 'local', login: '', address: '' });

// disconnect
await conn.logout();
assert.equal((await conn.status(local)).github.connected, false);
await refused(() => conn.repos({ refresh: true }), 'github_not_connected');
"""


class Connections(unittest.TestCase):
    def test_github_and_tailscale_with_a_pretend_gh(self):
        d = tempfile.mkdtemp(prefix="sb-connections-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d])
        stage_herdr_web(d)
        work = os.path.join(d, "work")
        os.makedirs(os.path.join(work, "bin"))
        os.mkdir(os.path.join(work, "home"))
        gh = os.path.join(work, "bin", "gh")
        with open(gh, "w") as fh:
            fh.write(GH)
        os.chmod(gh, 0o755)
        f = os.path.join(d, "connections-test.mjs")
        with open(f, "w") as fh:
            fh.write(SCRIPT)
        env = dict(os.environ, WORK=work, HOME=os.path.join(work, "home"), XDG_STATE_HOME=os.path.join(work, "state"),
                   XDG_CONFIG_HOME=os.path.join(work, "config"), PATH=os.path.join(work, "bin") + os.pathsep + os.environ.get("PATH", ""))
        for k in ("SB_STATE_DIR", "SB_RUN_DIR"):
            env.pop(k, None)
        r = subprocess.run(["node", f], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=90)
        self.assertEqual(r.returncode, 0, r.stdout[-3000:])


if __name__ == "__main__":
    unittest.main()
