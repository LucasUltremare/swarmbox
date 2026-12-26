// Tasks (docs/tasks.md): a request the user writes, leaves, and comes back to review. Each task runs one agent in a new worktree of its
// repository, in a tab like any other; when the agent's turn ends the task waits for the user, who approves it (a local merge into the
// base), asks for changes, or discards it. At most `max` run at once; the rest wait in order.
//
//   queued -> running <-> needs_you (its agent shows a dialog) -> review -> approved | discarded
//                      \-> failed (it could not start, or its tab went away) -> queued again on retry
//
// The queue is kept in one JSON file and read again at the start. A task finds its tab by address, else by the label of its worktree: after a
// restart of the box the pinned tab comes back with another address.
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildTaskPrompt } from './agent-language.mjs';
import { readStateJson, writeJsonAtomic } from './state-file.mjs';

export const TASKS_MAX_DEFAULT = 2;
export const TASKS_MAX_LIMIT = 8;
export const PROMPT_MAX = 20000;
const KEEP_FINISHED = 100;
const TICK_MS = 1000;
// the agent is ready for its prompt once it has been idle this long; one that never says so gets a line that tells the user
const READY_MS = 1500;
const READY_WAIT_MS = 90000;
const GONE_MS = 20000; // a tab missing this long is gone (a restart brings the pinned tabs back a moment later)
const WORK_WAIT_MS = 30000;
const SETTLE_MS = 1500; // idle this long after working: the turn is over, not a pause inside it

const ACTIVE = new Set(['running', 'needs_you']);
const FINISHED = new Set(['approved', 'discarded', 'failed']);

export class TaskError extends Error {
  constructor(status, code, message, data = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

// diffFiles(text) -> [{ path, additions, deletions }] of a unified diff
export function diffFiles(text) {
  const out = [];
  let cur = null;
  let inHunk = false;
  for (const ln of String(text || '').split('\n')) {
    if (ln.startsWith('diff --git ')) {
      const m = ln.match(/ b\/(.*)$/);
      cur = { path: m ? m[1] : ln.slice(11), additions: 0, deletions: 0 };
      inHunk = false;
      out.push(cur);
    } else if (!cur) continue;
    else if (ln.startsWith('@@')) inHunk = true;
    else if (inHunk && ln.startsWith('+')) cur.additions += 1;
    else if (inHunk && ln.startsWith('-')) cur.deletions += 1;
  }
  return out;
}

const firstLine = (s) => String(s || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** swarmbox-secrets scan-worktree DIR BASE: null when clean (or the program is not in this image), else its findings. */
export function scanSecrets(dir, base, bin = process.env.SWARMBOX_TEST_SECRETS_BIN || 'swarmbox-secrets') {
  return new Promise((resolve, reject) => {
    execFile(bin, ['scan', dir, 'HEAD', '--not', base], { timeout: 120000, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      if (!err) return resolve(null);
      if (err.code === 'ENOENT') return resolve(null);
      if (err.code === 3) return resolve(String(stderr || stdout).trim() || 'secrets found');
      return reject(new TaskError(409, 'scan_failed', firstLine(stderr) || 'the secret scan did not run'));
    });
  });
}

export function createTasks({
  hc, runWt, createTab, closeTab, typePrompt, merge, remove, broadcast = () => {}, replyOf = () => '', scan = scanSecrets,
  file = '', now = Date.now, tickMs = TICK_MS, readyMs = READY_MS, settleMs = SETTLE_MS, goneMs = GONE_MS,
}) {
  let tasks = []; // newest first
  let max = TASKS_MAX_DEFAULT;
  let damaged = false;
  let sent = '';
  // what a tick remembers of each task between looks, never saved: { idleAt, goneAt, starting, busy }
  const live = new Map();
  const mem = (id) => { if (!live.has(id)) live.set(id, {}); return live.get(id); };

  if (file) {
    const r = readStateJson(file, { knownSchema: 1 });
    if (r.state === 'damaged') {
      damaged = true;
      console.error(`tasks: ${r.error.message}; tasks are kept in memory until it is moved away`);
    } else if (r.data) {
      if (Array.isArray(r.data.tasks)) tasks = r.data.tasks.filter((t) => t && typeof t.id === 'string' && typeof t.repo === 'string');
      if (Number.isInteger(r.data.max) && r.data.max >= 1 && r.data.max <= TASKS_MAX_LIMIT) max = r.data.max;
    }
  }

  const pub = ({ prompted_at: _p, worked: _w, ...t }) => t;
  const snapshot = () => ({ tasks: tasks.map(pub), tasks_max: max });

  function changed() {
    const finished = tasks.filter((t) => FINISHED.has(t.status));
    for (const t of finished.slice(KEEP_FINISHED)) tasks.splice(tasks.indexOf(t), 1);
    if (file && !damaged) {
      try { writeJsonAtomic(file, { schema: 1, max, tasks }); } catch (err) { console.error(`tasks: could not save: ${err.message}`); }
    }
    const snap = snapshot();
    const raw = JSON.stringify(snap);
    if (raw !== sent) {
      sent = raw;
      broadcast({ type: 'tasks', ...snap });
    }
  }

  function set(t, patch) {
    Object.assign(t, patch, { updated_at: now() });
    if (FINISHED.has(t.status) && !t.finished_at) t.finished_at = now();
    changed();
    return t;
  }

  function get(id) {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new TaskError(404, 'no_such_task', 'no such task');
    return t;
  }

  function tabOf(t) {
    if (!t.terminal && !t.worktree) return null;
    const byAddr = t.terminal ? hc.terminals.get(t.terminal) : null;
    if (byAddr && (!byAddr.state || byAddr.state === 'live')) return byAddr;
    if (!t.worktree) return null;
    return hc.listSnapshot().find((x) => x && (!x.state || x.state === 'live') && x.labels && x.labels['swarmbox.worktree'] === t.worktree) || null;
  }

  function add({ repo, prompt, title = '', agent = '' }) {
    const text = String(prompt || '').trim();
    const dir = String(repo || '').replace(/\/+$/, '');
    if (!text) throw new TaskError(400, 'bad_prompt', 'write what the agent should do');
    if (text.length > PROMPT_MAX) throw new TaskError(400, 'bad_prompt', `a task takes at most ${PROMPT_MAX} characters`);
    // a control character typed into an agent is a key press, not text
    if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text.replace(/\r\n/g, '\n'))) throw new TaskError(400, 'bad_prompt', 'the text has control characters');
    let isDir = false;
    try { isDir = dir.startsWith('/') && fs.statSync(dir).isDirectory(); } catch (_) {}
    if (!isDir) throw new TaskError(400, 'bad_repo', 'choose a repository of the box');
    const at = now();
    const t = {
      id: `t-${randomBytes(5).toString('hex')}`,
      title: clip(firstLine(title) || firstLine(text), 80),
      prompt: text.replace(/\r\n/g, '\n'),
      agent: String(agent || ''),
      repo: dir,
      repo_name: path.basename(dir),
      status: 'queued',
      branch: '', base: '', worktree: '', terminal: '',
      summary: '', error: '', rounds: 0,
      files: 0, additions: 0, deletions: 0, commits: 0, dirty: false,
      created_at: at, started_at: 0, finished_at: 0, updated_at: at,
      prompted_at: 0, worked: false,
    };
    tasks.unshift(t);
    changed();
    tick();
    return pub(t);
  }

  async function start(t) {
    const m = mem(t.id);
    m.starting = true;
    set(t, { status: 'running', started_at: now(), error: '' });
    try {
      const r = await createTab({ agent: t.agent, repo: t.repo, title: t.title });
      set(t, {
        terminal: r.terminal, worktree: r.worktree, branch: r.branch, base: r.base, agent: r.agent || t.agent,
        repo: r.repo || t.repo, repo_name: path.basename(r.repo || t.repo), prompted_at: 0, worked: false,
      });
    } catch (err) {
      set(t, { status: 'failed', error: err.message || 'the agent could not start' });
    } finally {
      m.starting = false;
    }
  }

  async function review(t) {
    const patch = { status: 'review', error: '' };
    const tab = tabOf(t);
    patch.summary = clip(String((tab && replyOf(tab)) || ''), 4000);
    try {
      const st = await runWt(['status', t.worktree]);
      const d = await runWt(['diff', t.worktree]);
      const files = diffFiles(d.diff);
      Object.assign(patch, {
        commits: Number(st.ahead) || 0, dirty: Boolean(st.dirty), base: st.base || t.base, files: files.length,
        additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0),
      });
    } catch (err) {
      patch.error = err.message;
    }
    set(t, patch);
  }

  async function look(t) {
    const m = mem(t.id);
    if (m.starting || m.busy) return;
    const at = now();
    const tab = tabOf(t);
    if (!tab) {
      m.goneAt = m.goneAt || at;
      if (at - m.goneAt >= goneMs) set(t, { status: 'failed', terminal: '', error: 'its tab was closed before the task ended; the worktree was kept' });
      return;
    }
    m.goneAt = 0;
    if (tab.address !== t.terminal) set(t, { terminal: tab.address });
    const st = (tab.status && tab.status.state) || '';
    if (st === 'idle' || st === 'done') m.idleAt = m.idleAt || at; else m.idleAt = 0;
    const idleFor = m.idleAt ? at - m.idleAt : 0;

    if (st === 'blocked') {
      if (t.status !== 'needs_you') set(t, { status: 'needs_you', error: '' });
      return;
    }
    if (!t.prompted_at) {
      if (m.idleAt && idleFor >= readyMs) {
        m.busy = true;
        try {
          await typePrompt(t.terminal, buildTaskPrompt(t.prompt, t.base), t.prompt);
          set(t, { status: 'running', prompted_at: now(), worked: false, error: '' });
        } finally {
          m.busy = false;
          m.idleAt = 0;
        }
      } else if (t.status === 'running' && at - t.started_at > READY_WAIT_MS) {
        set(t, { status: 'needs_you', error: 'the agent has not said it is ready: open its terminal (a login, a first question)' });
      }
      return;
    }
    if (st === 'working') {
      if (!t.worked || t.status !== 'running') set(t, { status: 'running', worked: true, error: '' });
      return;
    }
    if (t.worked && idleFor >= settleMs) {
      m.busy = true;
      try { await review(t); } finally { m.busy = false; }
    } else if (!t.worked && t.status === 'running' && at - t.prompted_at > WORK_WAIT_MS) {
      set(t, { status: 'needs_you', error: 'the agent has not started on the request: look at its terminal' });
    }
  }

  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      for (const t of tasks.filter((x) => ACTIVE.has(x.status))) await look(t).catch((err) => console.error(`tasks: ${t.id}: ${err.message}`));
      // a review whose agent the user goes on talking to in its tab is running again
      for (const t of tasks.filter((x) => x.status === 'review')) {
        const tab = tabOf(t);
        if (tab && tab.status && tab.status.state === 'working' && !mem(t.id).busy) set(t, { status: 'running', worked: true });
      }
      let room = max - tasks.filter((x) => ACTIVE.has(x.status)).length;
      for (const t of tasks.filter((x) => x.status === 'queued').reverse()) {
        if (room <= 0) break;
        room -= 1;
        await start(t);
      }
    } finally {
      ticking = false;
    }
  }

  // One action at a time per task: a second press (or another page) is refused, never run twice
  async function exclusive(t, fn) {
    const m = mem(t.id);
    if (m.busy || m.starting) throw new TaskError(409, 'task_busy', 'this task is busy: try again in a moment');
    m.busy = true;
    try { return await fn(); } finally { m.busy = false; }
  }

  const need = (t, ...states) => {
    if (!states.includes(t.status)) throw new TaskError(409, 'bad_state', `this task is ${t.status.replace('_', ' ')}`, { status: t.status });
  };

  async function approve(id) {
    const t = get(id);
    need(t, 'review');
    return exclusive(t, async () => {
      const st = await runWt(['status', t.worktree]);
      if (st.dirty) throw new TaskError(409, 'dirty', 'the agent left changes it did not commit: ask it to commit them, then approve');
      if (!(st.ahead > 0)) throw new TaskError(409, 'nothing', `nothing to merge: no commit ahead of ${st.base || t.base}`);
      const found = await scan(t.worktree, st.base || t.base);
      if (found) throw new TaskError(409, 'secrets_found', found);
      const out = await merge(t.worktree, tabOf(t));
      live.delete(t.id);
      return { task: pub(set(t, { status: 'approved', terminal: '', worktree: '', error: '' })), merge: out };
    });
  }

  async function changes(id, text) {
    const t = get(id);
    need(t, 'review', 'needs_you');
    const words = String(text || '').trim();
    if (!words || words.length > PROMPT_MAX || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(words)) throw new TaskError(400, 'bad_text', 'write what should change');
    return exclusive(t, async () => {
      const tab = tabOf(t);
      if (!tab) throw new TaskError(409, 'no_tab', 'the tab of this task is closed: open its worktree again, or discard it');
      if (tab.status && tab.status.state === 'blocked') throw new TaskError(409, 'blocked', 'the agent waits on its own question: answer it first');
      await typePrompt(tab.address, buildTaskPrompt(words, t.base), words);
      mem(t.id).idleAt = 0;
      return pub(set(t, { status: 'running', rounds: t.rounds + 1, prompted_at: now(), worked: false, error: '' }));
    });
  }

  async function discard(id) {
    const t = get(id);
    if (t.status === 'approved' || t.status === 'discarded') need(t, 'review');
    return exclusive(t, async () => {
      if (t.worktree && fs.existsSync(t.worktree)) await remove(t.worktree, tabOf(t));
      else if (tabOf(t)) await closeTab(tabOf(t).address);
      live.delete(t.id);
      return pub(set(t, { status: 'discarded', terminal: '', worktree: '', error: '' }));
    });
  }

  function retry(id) {
    const t = get(id);
    need(t, 'failed');
    live.delete(t.id);
    set(t, { status: 'queued', error: '', terminal: '', worktree: '', branch: '', prompted_at: 0, worked: false, finished_at: 0 });
    tick();
    return pub(t);
  }

  function forget(id) {
    const t = get(id);
    if (!FINISHED.has(t.status)) need(t, 'approved', 'discarded', 'failed');
    tasks = tasks.filter((x) => x !== t);
    live.delete(id);
    changed();
  }

  async function diff(id) {
    const t = get(id);
    if (!t.worktree) throw new TaskError(409, 'no_worktree', 'this task has no worktree now');
    const d = await runWt(['diff', t.worktree]);
    return { diff: d.diff, files: diffFiles(d.diff), truncated: Boolean(d.truncated), summary: t.summary };
  }

  function setMax(n) {
    if (!Number.isInteger(n) || n < 1 || n > TASKS_MAX_LIMIT) throw new TaskError(400, 'bad_max', `from 1 to ${TASKS_MAX_LIMIT}`);
    max = n;
    changed();
    tick();
    return max;
  }

  const timer = tickMs ? setInterval(tick, tickMs) : null;
  if (timer && timer.unref) timer.unref();

  return { snapshot, add, approve, changes, discard, retry, forget, diff, setMax, tick, stop: () => { if (timer) clearInterval(timer); } };
}
