#!/usr/bin/env python3
"""The tasks (tasks.mjs, docs/tasks.md) and the Tailscale sign-in (tailscale-access.mjs): the queue against a fake terminal client, a fake
worktree program and a clock the test moves; then the routes and the gate, for pages and sockets, through the real gateway on 127.0.0.1:0.

Run: python3 tests/fast/test_tasks_web.py
"""
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "support"))
from helpers import stage_herdr_web  # noqa: E402

QUEUE = r"""
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createTasks, diffFiles } from './tasks.mjs';

const dir = process.env.WORK;
const file = path.join(dir, 'tasks.json');
let clock = 1000000;
const tabs = new Map();
const hc = { terminals: tabs, listSnapshot: () => [...tabs.values()] };
const typed = [];
const did = [];
let status = { dirty: false, ahead: 1, base: 'main' };
let secret = null;
let n = 0;
const deps = {
  hc, file, tickMs: 0, now: () => clock,
  runWt: async ([cmd]) => (cmd === 'status' ? status : { diff: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n-a\n+b\n+++c\n', truncated: false }),
  createTab: async ({ agent, repo }) => {
    if (agent === 'broken') throw new Error('no such agent');
    n += 1;
    const wt = path.join(dir, `wt${n}`);
    fs.mkdirSync(wt);
    tabs.set(`t${n}`, { address: `t${n}`, state: 'live', labels: { 'swarmbox.worktree': wt }, status: { state: 'idle' } });
    return { terminal: `t${n}`, worktree: wt, branch: `sb/wt-${n}`, base: 'main', repo, agent };
  },
  closeTab: async (id) => did.push(['close', id]),
  typePrompt: async (id, text, shown) => typed.push([id, text, shown]),
  merge: async (wt) => { did.push(['merge', wt]); return { ok: true }; },
  remove: async (wt) => { did.push(['remove', wt]); },
  replyOf: () => 'all done',
  scan: async () => secret,
};
let tasks = createTasks(deps);
const by = (id) => tasks.snapshot().tasks.find((t) => t.id === id);
const say = (tab, state) => { tabs.get(tab).status = { state }; };
// two looks: the state is seen, then it has lasted
const pass = async (ms = 2000) => { await tasks.tick(); clock += ms; await tasks.tick(); };
const refused = (p, code) => assert.rejects(async () => p(), (e) => e.code === code, code);
const settle = () => new Promise((r) => setTimeout(r, 5));

await refused(() => tasks.add({ repo: '/nope', prompt: 'x' }), 'bad_repo');
await refused(() => tasks.add({ repo: dir, prompt: ' ' }), 'bad_prompt');
await refused(() => tasks.add({ repo: dir, prompt: 'a\x1bb' }), 'bad_prompt');

const a = tasks.add({ repo: dir, prompt: 'First line\nmore', agent: 'x' }).id;
const b = tasks.add({ repo: dir, prompt: 'two', agent: 'x' }).id;
const c = tasks.add({ repo: dir, prompt: 'three', agent: 'x' }).id;
await settle();
await tasks.tick();
assert.equal(by(a).title, 'First line');
assert.deepEqual([a, b, c].map((i) => by(i).status), ['running', 'running', 'queued'], 'two at once, in order');

await pass();
assert.equal(typed.length, 2, 'the prompt goes once the agent is idle');
const [, sent, shown] = typed.find((x) => x[0] === 't1');
assert.ok(sent.includes('First line\nmore') && sent.length > shown.length);
assert.equal(shown, 'First line\nmore', 'the last-prompt bar keeps the words of the user');
await pass();
assert.equal(by(a).status, 'running', 'idle before it worked is not the end of a turn');

say('t1', 'working'); await tasks.tick();
say('t1', 'blocked'); await tasks.tick();
assert.equal(by(a).status, 'needs_you');
say('t1', 'working'); await tasks.tick();
assert.equal(by(a).status, 'running');
say('t1', 'done'); await tasks.tick();
assert.equal(by(a).status, 'running', 'a pause is not the end');
clock += 2000; await tasks.tick();
const ra = by(a);
assert.deepEqual([ra.status, ra.summary, ra.files, ra.additions, ra.deletions, ra.commits], ['review', 'all done', 1, 2, 1, 1]);
assert.equal(by(c).status, 'running', 'a review leaves its place to the next');

status = { dirty: true, ahead: 1, base: 'main' };
await refused(() => tasks.approve(a), 'dirty');
status = { dirty: false, ahead: 0, base: 'main' };
await refused(() => tasks.approve(a), 'nothing');
status = { dirty: false, ahead: 1, base: 'main' };
secret = 'secrets found';
await refused(() => tasks.approve(a), 'secrets_found');
assert.deepEqual(did, [], 'nothing was merged');
secret = null;

await tasks.changes(a, 'again');
assert.deepEqual([by(a).status, by(a).rounds, typed.at(-1)[2]], ['running', 1, 'again']);
say('t1', 'working'); await tasks.tick();
say('t1', 'idle'); await pass();
assert.equal(by(a).status, 'review');
const twice = await Promise.allSettled([tasks.approve(a), tasks.approve(a)]);
assert.deepEqual(twice.map((r) => r.status), ['fulfilled', 'rejected'], 'a second press merges nothing');
assert.equal(did.filter((x) => x[0] === 'merge').length, 1);
assert.equal(by(a).status, 'approved');
await refused(() => tasks.discard(a), 'bad_state');

await tasks.discard(b);
assert.deepEqual([by(b).status, did.at(-1)[0]], ['discarded', 'remove']);

// the box starts again: the queue is read from the file, and the tab, back with another address, is found by its worktree
tasks.stop();
const t3 = tabs.get('t3');
tabs.clear();
tabs.set('t9', { ...t3, address: 't9' });
tasks = createTasks(deps);
await tasks.tick();
assert.deepEqual([by(c).status, by(c).terminal], ['running', 't9']);
tabs.clear();
await tasks.tick();
assert.equal(by(c).status, 'running', 'a tab gone for a moment');
clock += 30000; await tasks.tick();
assert.equal(by(c).status, 'failed');
tasks.retry(c); await settle();
assert.equal(by(c).status, 'running');

const d = tasks.add({ repo: dir, prompt: 'x', agent: 'broken' }).id;
await settle(); await tasks.tick();
assert.deepEqual([by(d).status, by(d).error], ['failed', 'no such agent']);
tasks.forget(d);
assert.equal(by(d), undefined);
await refused(() => tasks.setMax(9), 'bad_max');
assert.deepEqual(diffFiles('diff --git a/a b/b c\nnew file\n@@ -0,0 +1 @@\n+x\n'), [{ path: 'b c', additions: 1, deletions: 0 }]);
"""

ROUTES = r"""
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createGateway } from './server.mjs';

class FakeHc extends EventEmitter {
  constructor() { super(); this.proc = {}; this.terminals = new Map(); }
  listSnapshot() { return []; }
  async call() { return { terminals: [] }; }
  close() {}
}
const tailscaleFile = path.join(process.env.WORK, 'access.json');
const gw = createGateway({ hc: new FakeHc(), tasksFile: '', tailscaleFile, tasks: { tickMs: 0, createTab: async () => { throw new Error('no agent here'); } } });
await new Promise((resolve) => gw.server.listen(0, '127.0.0.1', resolve));
const { port } = gw.server.address();
const local = `127.0.0.1:${port}`;
function api(method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'Content-Type': 'application/json', Host: local, Origin: `http://${local}`, ...headers } }, (res) => {
      let s = '';
      res.on('data', (x) => { s += x; });
      res.on('end', () => { let d = s; try { d = JSON.parse(s); } catch (_) {} resolve({ status: res.statusCode, data: d }); });
    });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve({ status: 101 }); });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
const code = async (...a) => { const r = await api(...a); return [r.status, r.data.error]; };
try {
  assert.deepEqual((await api('GET', '/api/tasks')).data, { tasks: [], tasks_max: 2 });
  assert.deepEqual(await code('POST', '/api/tasks', { body: { repo: 'x', prompt: 'x' } }), [400, 'bad_repo']);
  assert.equal((await api('POST', '/api/tasks', { body: { repo: process.env.WORK, prompt: 'x' }, headers: { Origin: 'http://evil.test' } })).status, 403);
  const made = await api('POST', '/api/tasks', { body: { repo: process.env.WORK, prompt: 'x' } });
  assert.equal(made.status, 201);
  const { id } = made.data.task;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(await code('POST', `/api/tasks/${id}/approve`, { body: {} }), [409, 'bad_state']);
  assert.deepEqual((await api('PATCH', '/api/tasks', { body: { tasks_max: 3 } })).data, { tasks_max: 3 });
  assert.equal((await api('DELETE', `/api/tasks/${id}`)).status, 200);
  assert.deepEqual(await code('GET', '/api/tasks/t-0000000000/diff'), [404, 'no_such_task']);
  assert.equal((await api('GET', '/api/whoami')).data.via, 'local');

  // the door of Tailscale: closed while nobody is allowed, then only for who is
  const Host = 'box.tail1.ts.net';
  const ana = { Host, 'Tailscale-User-Login': 'Ana@example.com', 'Tailscale-User-Name': '=?utf-8?q?Ana_Concei=C3=A7=C3=A3o?=' };
  const get = async (p, headers) => (await api('GET', p, { headers })).status;
  assert.equal(await get('/api/tasks', ana), 403, 'no list, nobody');
  fs.writeFileSync(tailscaleFile, JSON.stringify({ schema: 1, allow: ['ana@example.com'] }));
  assert.equal(await get('/api/tasks', ana), 200);
  assert.deepEqual((await api('GET', '/api/whoami', { headers: ana })).data, { via: 'tailscale', login: 'Ana@example.com', name: 'Ana Conceição', picture: '' });
  assert.equal(await get('/', { ...ana, 'Tailscale-User-Login': 'eve@example.com' }), 403);
  assert.equal(await get('/', { Host }), 403, 'a tagged machine has no login');
  assert.equal(await get('/', { Host: `${Host}.:443` }), 403);
  assert.equal(await get('/', { 'Tailscale-User-Login': 'eve@example.com' }), 403, 'whatever the name it came by');
  const ws = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' };
  assert.equal(await get('/ws/events', { ...ws, Host, Origin: `https://${Host}` }), 403);
  assert.equal(await get('/ws/events', { ...ws, ...ana, Origin: `https://${Host}` }), 101);
} finally {
  await gw.shutdown();
}
process.exit(0);
"""

WS = """
import { EventEmitter } from 'node:events';
export class WebSocketServer extends EventEmitter {
  constructor() { super(); this.clients = new Set(); }
  handleUpgrade(req, socket) { socket.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n'); }
  close() {}
}
export class WebSocket extends EventEmitter {}
export default WebSocket;
"""


class Tasks(unittest.TestCase):
    def node(self, script):
        d = tempfile.mkdtemp(prefix="sb-tasks-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d])
        stage_herdr_web(d)
        ws = os.path.join(d, "node_modules", "ws")      # the package is not here: enough of it to take a socket
        os.makedirs(ws)
        with open(os.path.join(ws, "package.json"), "w") as fh:
            fh.write('{"name": "ws", "type": "module", "main": "index.js"}')
        with open(os.path.join(ws, "index.js"), "w") as fh:
            fh.write(WS)
        work = os.path.join(d, "work")
        os.mkdir(work)
        f = os.path.join(d, "tasks-test.mjs")
        with open(f, "w") as fh:
            fh.write(script)
        env = dict(os.environ, WORK=work, HOME=work, SB_STATE_DIR=work, SB_RUN_DIR=work)
        r = subprocess.run(["node", f], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stdout[-3000:])

    def test_the_queue(self):
        self.node(QUEUE)

    def test_the_routes_and_the_tailscale_gate(self):
        self.node(ROUTES)


if __name__ == "__main__":
    unittest.main()
