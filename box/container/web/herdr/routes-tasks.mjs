// The tasks API (/api/tasks, docs/tasks.md) and who is signed in (/api/whoami, tailscale-access.mjs). The Origin check of every
// mutating call is the dispatcher's (http-routes.mjs).
import { readBody, sendJson } from './http-utils.mjs';
import { TaskError } from './tasks.mjs';
import { whoami } from './tailscale-access.mjs';
import { createTimeline } from './timeline.mjs';
import { isHiddenTerminal } from './hc-client.mjs';
import { discoverProjects, enrichTerminalsWithRepo } from './repo-discovery.mjs';
import { readPins } from './pins-store.mjs';
import { SYSOP_STATE_DIR, readSystemEvents } from './sysop-store.mjs';

let timeline = null;
function timelineOf({ tasks, hc, promptStore }) {
  if (!timeline) {
    const live = () => enrichTerminalsWithRepo(((hc && hc.listSnapshot()) || []).filter((t) => t.state === 'live' && !isHiddenTerminal(t)));
    timeline = createTimeline({
      tasks: () => (tasks ? tasks.snapshot().tasks : []),
      terminals: live,
      promptsOf: (term) => (promptStore ? promptStore.list(term) : []),
      projects: () => discoverProjects((hc && hc.listSnapshot()) || [], readPins()),
      sysop: () => readSystemEvents(SYSOP_STATE_DIR, 200),
    });
  }
  return timeline;
}

export async function handleTaskRoutes(req, res, url, pathname, { tasks, hc, promptStore }) {
  if (pathname === '/api/whoami' && req.method === 'GET') {
    sendJson(res, 200, whoami(req));
    return true;
  }
  // The timeline (timeline.mjs): read-only, what the box already keeps about its tasks, sessions, prompts and commits
  if (pathname === '/api/timeline' && req.method === 'GET') {
    sendJson(res, 200, await timelineOf({ tasks, hc, promptStore }).read());
    return true;
  }
  const m = pathname.match(/^\/api\/tasks(?:\/(t-[0-9a-f]{10})(?:\/(diff|approve|changes|discard|retry))?)?$/);
  if (!m || !tasks) return false;
  const [, id, action] = m;
  try {
    if (!id) {
      if (req.method === 'GET') { sendJson(res, 200, tasks.snapshot()); return true; }
      if (req.method === 'POST') { sendJson(res, 201, { task: tasks.add((await readBody(req)) || {}) }); return true; }
      if (req.method === 'PATCH') { sendJson(res, 200, { tasks_max: tasks.setMax(((await readBody(req)) || {}).tasks_max) }); return true; }
      return false;
    }
    if (!action) {
      if (req.method !== 'DELETE') return false;
      tasks.forget(id);
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (action === 'diff') {
      if (req.method !== 'GET') return false;
      sendJson(res, 200, await tasks.diff(id));
      return true;
    }
    if (req.method !== 'POST') return false;
    const body = (await readBody(req)) || {};
    if (action === 'approve') sendJson(res, 200, await tasks.approve(id));
    else if (action === 'changes') sendJson(res, 200, { task: await tasks.changes(id, body.text) });
    else if (action === 'discard') sendJson(res, 200, { task: await tasks.discard(id) });
    else sendJson(res, 200, { task: tasks.retry(id) });
  } catch (err) {
    if (err instanceof TaskError) sendJson(res, err.status, { error: err.code, message: err.message, ...err.data });
    // a refusal of swarmbox-worktree (merge_conflict, dirty_base, ...) keeps its code and words
    else if (err && err.code && err.name !== 'TypeError') sendJson(res, 409, { error: String(err.code).replace(/^merge_conflict$/, 'conflict'), message: err.message });
    else throw err;
  }
  return true;
}
