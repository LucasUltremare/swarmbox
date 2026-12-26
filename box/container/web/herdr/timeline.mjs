// The timeline (GET /api/timeline, public/app/timeline.js): what happened in the box, newest first, read from what the box already
// keeps. Nothing is written and nothing new is recorded:
// - the task queue (tasks.mjs): a task added, started, finished (to review, approved, discarded, failed);
// - the open tabs (herdr-core's list): when each agent or shell session started;
// - the prompts sent to each open agent tab (prompt-store.mjs);
// - the commits of the box's repositories (git log --all of each project of repo-discovery.mjs, so a worktree's branch counts);
// - what the sysop did by itself (sysop-store.mjs readSystemEvents), when it is installed.
// An item is { id, at (ms), kind, verb, title, repo, agent, tab, task, branch, sha }: the page writes the sentence in its language.
import { execFile } from 'node:child_process';
import path from 'node:path';

export const TIMELINE_DAYS = 180;
export const TIMELINE_MAX = 600;
const COMMITS_PER_REPO = 120;
const GIT_CACHE_MS = 20000;
const DAY_MS = 86400000;

const oneLine = (s, max = 160) => {
  const line = String(s || '').replace(/^\[UI action\]\s*/, '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const label = (term, key) => String((term && term.labels && term.labels[key]) || '');

/** The task queue's moments: added, started, and how it ended. */
export function taskItems(tasks) {
  const out = [];
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || !t.id) continue;
    const base = { kind: 'task', title: oneLine(t.title || t.prompt), repo: t.repo_name || '', agent: t.agent || '', task: t.id, tab: t.terminal || '', branch: t.branch || '' };
    if (t.created_at) out.push({ ...base, id: `${t.id}:queued`, at: t.created_at, verb: 'queued' });
    if (t.started_at) out.push({ ...base, id: `${t.id}:started`, at: t.started_at, verb: 'started' });
    const ended = { review: 'review', approved: 'approved', discarded: 'discarded', failed: 'failed' }[t.status];
    const at = t.finished_at || (ended ? t.updated_at : 0);
    if (ended && at) out.push({ ...base, id: `${t.id}:${ended}`, at, verb: ended, files: t.files || 0, commits: t.commits || 0 });
    else if (t.status === 'needs_you' && t.updated_at) out.push({ ...base, id: `${t.id}:needs_you`, at: t.updated_at, verb: 'needs_you' });
  }
  return out;
}

/** The open tabs: when each started, and the prompts sent to each agent. */
export function sessionItems(terminals, promptsOf = () => []) {
  const out = [];
  for (const term of Array.isArray(terminals) ? terminals : []) {
    if (!term || !term.address) continue;
    const agent = label(term, 'swarmbox.agent');
    const cwd = (term.foreground && term.foreground.cwd) || term.cwd || '';
    const repo = (term.repo && term.repo.name) || label(term, 'swarmbox.repo_name') || path.basename(cwd);
    const base = { tab: term.address, agent, repo, branch: label(term, 'swarmbox.branch'), title: oneLine(label(term, 'swarmbox.title') || term.title || '') };
    const created = Number(term.created_ms) || 0;
    if (created) out.push({ ...base, id: `${term.address}:${created}`, at: created, kind: 'session', verb: agent ? 'agent' : 'shell' });
    if (!agent) continue;
    for (const p of promptsOf(term) || []) {
      if (!p || !p.at || !p.text) continue;
      out.push({ ...base, id: `${term.address}:p${p.at}`, at: p.at, kind: 'prompt', verb: p.src || 'terminal', title: oneLine(p.text) });
    }
  }
  return out;
}

/** What the sysop did by itself and says in words: a notification, an automation's run, a session it oriented. */
export function sysopItems(events) {
  const out = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || !ev.ts || !['notify', 'automation', 'autoname'].includes(ev.kind)) continue;
    const title = ev.kind === 'autoname' ? oneLine(ev.new_title) : oneLine(ev.text);
    if (title) out.push({ id: `sysop:${ev.id}`, at: ev.ts, kind: 'sysop', verb: ev.kind, title, tab: ev.tab || '', agent: ev.agent || '', repo: '' });
  }
  return out;
}

function gitLog(dir, days) {
  return new Promise((resolve) => {
    const args = ['-C', dir, 'log', '--all', '--no-merges', `--since=${days}.days`, `--max-count=${COMMITS_PER_REPO}`, '--format=%H%x1f%ct%x1f%an%x1f%s%x1f%D'];
    execFile('git', args, { timeout: 5000, maxBuffer: 2 << 20 }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
  });
}

/** The commits of `git log` (the format above) of one repository. */
export function commitItems(text, repo) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const [sha, ct, author, subject, refs] = line.split('\x1f');
    if (!sha || !Number(ct)) continue;
    const branch = String(refs || '').split(',').map((r) => r.trim().replace(/^HEAD -> /, '')).find((r) => r && r !== 'HEAD' && !r.startsWith('tag:')) || '';
    out.push({ id: `commit:${repo}:${sha.slice(0, 12)}`, at: Number(ct) * 1000, kind: 'commit', verb: 'commit', title: oneLine(subject), repo, branch, sha: sha.slice(0, 7), agent: '', author: author || '', tab: '' });
  }
  return out;
}

/** Newest first, the last `days`, at most `max`. */
export function mergeTimeline(lists, { now = Date.now(), days = TIMELINE_DAYS, max = TIMELINE_MAX } = {}) {
  const from = now - days * DAY_MS;
  const seen = new Set();
  const items = [];
  for (const it of lists.flat()) {
    if (!it || !it.id || seen.has(it.id) || !(it.at >= from) || it.at > now + 60000) continue;
    seen.add(it.id);
    items.push(it);
  }
  items.sort((a, b) => b.at - a.at);
  return items.slice(0, max);
}

/** createTimeline(sources) -> { read() }: every source is a function, read when the page asks. */
export function createTimeline({ tasks = () => [], terminals = () => [], promptsOf = () => [], projects = () => [], sysop = () => [], log = gitLog, now = () => Date.now() } = {}) {
  let gitAt = 0;
  let gitItems = [];
  async function commits() {
    if (now() - gitAt < GIT_CACHE_MS) return gitItems;
    const repos = (projects() || []).filter((p) => p && p.is_git && typeof p.path === 'string').slice(0, 30);
    const logs = await Promise.all(repos.map((p) => log(p.path, TIMELINE_DAYS).then((text) => commitItems(text, p.name || path.basename(p.path)))));
    gitItems = logs.flat();
    gitAt = now();
    return gitItems;
  }
  async function read() {
    const safe = (fn) => { try { return fn() || []; } catch (_) { return []; } };
    const live = safe(terminals);
    const items = mergeTimeline([taskItems(safe(tasks)), sessionItems(live, promptsOf), sysopItems(safe(sysop)), await commits()], { now: now() });
    return { items, now: now(), days: TIMELINE_DAYS };
  }
  return { read };
}
