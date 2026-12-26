#!/usr/bin/env python3
"""The timeline (timeline.mjs, docs/tasks.md): its items from a task queue, tabs, prompts, sysop events and a `git log` the test writes,
then the whole reading with a clock the test moves. No git, no network.

Run: python3 tests/fast/test_timeline_web.py
"""
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "support"))
from helpers import stage_herdr_web  # noqa: E402

SCRIPT = r"""
import assert from 'node:assert/strict';
import { taskItems, sessionItems, sysopItems, commitItems, mergeTimeline, createTimeline, TIMELINE_DAYS } from './timeline.mjs';

const DAY = 86400000;
const NOW = 1800000000000;

// a task: queued, started, and how it ended; one that waits on the person
const tasks = [
  { id: 'k1', title: 'Fix the login\nsecond line', repo_name: 'shop', agent: 'demo', terminal: 't1', branch: 'sb/wt-1', status: 'review',
    created_at: NOW - 5000, started_at: NOW - 4000, finished_at: NOW - 1000, files: 3, commits: 2 },
  { id: 'k2', prompt: 'Write the docs', status: 'needs_you', created_at: NOW - 900, updated_at: NOW - 800 },
  { title: 'no id' },
];
const ti = taskItems(tasks);
assert.deepEqual(ti.map((x) => x.id), ['k1:queued', 'k1:started', 'k1:review', 'k2:queued', 'k2:needs_you']);
assert.equal(ti[0].title, 'Fix the login');
assert.deepEqual([ti[2].files, ti[2].commits, ti[2].tab, ti[2].repo], [3, 2, 't1', 'shop']);
assert.deepEqual(taskItems(null), []);

// the tabs: when each started; prompts only of an agent's tab
const terms = [
  { address: 't1', created_ms: NOW - 7000, labels: { 'swarmbox.agent': 'demo', 'swarmbox.branch': 'sb/wt-1', 'swarmbox.title': 'login' }, repo: { name: 'shop' } },
  { address: 't2', created_ms: NOW - 6000, cwd: '/home/agent/site' },
  { created_ms: 1 },
];
const prompts = (term) => (term.address === 't1' ? [{ at: NOW - 3000, text: '[UI action] Commit\nplease', src: 'studio' }, { at: 0, text: 'x' }] : [{ at: NOW, text: 'never' }]);
const si = sessionItems(terms, prompts);
assert.deepEqual(si.map((x) => [x.kind, x.verb, x.tab]), [['session', 'agent', 't1'], ['prompt', 'studio', 't1'], ['session', 'shell', 't2']]);
assert.equal(si[1].title, 'Commit');
assert.equal(si[2].repo, 'site');

// the sysop: only what it says in words
const sy = sysopItems([{ id: 1, ts: NOW - 100, kind: 'notify', text: 'disk is filling up' }, { id: 2, ts: NOW - 90, kind: 'autoname', new_title: 'login fix', tab: 't1' },
  { id: 3, ts: NOW - 80, kind: 'tick', text: 'x' }, { id: 4, ts: NOW - 70, kind: 'notify', text: '' }]);
assert.deepEqual(sy.map((x) => [x.id, x.verb, x.title]), [['sysop:1', 'notify', 'disk is filling up'], ['sysop:2', 'autoname', 'login fix']]);

// git log, in the format the module asks for
const sha = 'a'.repeat(40);
const log = [`${sha}\x1f${(NOW - 2 * DAY) / 1000}\x1fAna\x1fFix the footer\x1fHEAD -> main, tag: v1, origin/main`,
  `${'b'.repeat(40)}\x1f${(NOW - 3 * DAY) / 1000}\x1fAna\x1fOlder\x1f`, 'not a line', ''].join('\n');
const ci = commitItems(log, 'shop');
assert.equal(ci.length, 2);
assert.deepEqual([ci[0].id, ci[0].sha, ci[0].branch, ci[0].title, ci[0].author], [`commit:shop:${'a'.repeat(12)}`, 'aaaaaaa', 'main', 'Fix the footer', 'Ana']);
assert.equal(ci[1].branch, '');

// newest first, no id twice, nothing older than the window or from the future
const merged = mergeTimeline([[{ id: 'a', at: NOW - 10 }, { id: 'b', at: NOW - 5 }], [{ id: 'a', at: NOW - 1 }, { id: 'old', at: NOW - 3 * DAY },
  { id: 'future', at: NOW + 3600000 }, null]], { now: NOW, days: 2 });
assert.deepEqual(merged.map((x) => x.id), ['b', 'a']);
assert.equal(mergeTimeline([[{ id: 'a', at: NOW }, { id: 'b', at: NOW - 1 }, { id: 'c', at: NOW - 2 }]], { now: NOW, max: 2 }).length, 2);

// the whole reading: every source is asked each time, git at most every 20 seconds, and a source that throws is an empty one
let clock = NOW;
let logs = 0;
const tl = createTimeline({
  tasks: () => tasks, terminals: () => terms, promptsOf: prompts, sysop: () => { throw new Error('no sysop'); },
  projects: () => [{ path: '/home/agent/shop', name: 'shop', is_git: true }, { path: '/home/agent/notes', is_git: false }],
  log: async (dir, days) => { logs += 1; assert.equal(dir, '/home/agent/shop'); assert.equal(days, TIMELINE_DAYS); return log; },
  now: () => clock,
});
const first = await tl.read();
assert.equal(first.days, TIMELINE_DAYS);
assert.equal(first.items.length, 5 + 3 + 2);
assert.deepEqual(first.items.map((x) => x.at), first.items.map((x) => x.at).slice().sort((a, b) => b - a));
assert.equal(first.items[0].id, 'k2:needs_you');
clock += 5000;
await tl.read();
assert.equal(logs, 1);
clock += 20000;
await tl.read();
assert.equal(logs, 2);
"""


class Timeline(unittest.TestCase):
    def test_the_items_and_the_reading(self):
        d = tempfile.mkdtemp(prefix="sb-timeline-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d])
        stage_herdr_web(d)
        f = os.path.join(d, "timeline-test.mjs")
        with open(f, "w") as fh:
            fh.write(SCRIPT)
        r = subprocess.run(["node", f], env=dict(os.environ, HOME=d), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stdout[-3000:])


if __name__ == "__main__":
    unittest.main()
