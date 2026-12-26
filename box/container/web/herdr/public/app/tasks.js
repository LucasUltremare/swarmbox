// The Overview's Tasks view (overview.js hosts it): a queue the user writes a request into, leaves, and comes back to review.
//
// The list: a form (repository, agent, an optional title, the prompt; Ctrl/Cmd+Enter sends; how many run at once) and the tasks by
// what they wait for: the user (needs_you: the agent's own dialog; review: its turn ended), running, queued, finished. A task opens
// in the review view: its summary, the files with their +/- counts, the unified diff (a section per file that folds, line numbers,
// wide lines scroll inside the section and never the page), and Approve (merges into the base), Ask for changes (a text typed to the
// agent) and Discard (a second press: it deletes the branch). A refused action says why in place, with the server's own words when
// they carry the detail (the secrets found, the files in conflict).
//
// The tasks come with every snapshot of /ws/events and in its `tasks` messages (noteTasks); a server that sends none has no queue,
// and overview.js hides the view. Everything an agent, a repository or a diff wrote is set as text, never as markup.

import { state, agentLabel } from './state.js';
import { boxFetch } from './box-call.js';
import { t, errorText } from './i18n.js';
import { el } from './dom.js';
import { formatChord } from './shortcuts.js';
import { shortDisplayPath, tabState } from './icons.js';
import { ago, tabByAddress, dialogQuestion, answerControls, answerView, focusKeyOf, restoreFocusIn } from './overview-kit.js';

export const DISCARD_ARM_MS = 4000;
// a diff opens with its first files unfolded, up to this many lines in all; a longer file shows this many lines and a way to the rest
export const DIFF_OPEN_LINES = 800;
export const DIFF_FILE_LINES = 1500;
export const TASKS_MAX_LIMIT = 8;

const WAITING = new Set(['needs_you', 'review']);
const FINISHED = new Set(['approved', 'discarded', 'failed']);
const GLYPH = { queued: '…', running: '⚡', needs_you: '!', review: '◇', approved: '✓', discarded: '–', failed: '✕' };
const CHEVRON = '<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3.5l3 3 3-3"/></svg>';
const BACK = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>';

// ---- pure parts (tests run them under Node) ---------------------------------------------------------------------------------------

export const tasksList = () => (Array.isArray(state.tasks) ? state.tasks : []);
export const tasksSupported = () => Array.isArray(state.tasks);

// groupTasks(tasks) -> [[group, tasks]] in the order of the list: waiting, running, queued, finished (the empty ones left out)
export function groupTasks(tasks) {
  const out = { waiting: [], running: [], queued: [], finished: [] };
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || !task.id) continue;
    if (WAITING.has(task.status)) out.waiting.push(task);
    else if (task.status === 'running') out.running.push(task);
    else if (task.status === 'queued') out.queued.push(task);
    else out.finished.push(task);
  }
  // what asks a question comes before what only waits to be read
  out.waiting.sort((a, b) => Number(b.status === 'needs_you') - Number(a.status === 'needs_you'));
  return Object.entries(out).filter(([, list]) => list.length > 0);
}

// tasksWaiting(tasks) -> what of the queue waits on the user: the tasks to review, and the tabs of the tasks whose agent asks
export function tasksWaiting(tasks = tasksList()) {
  const list = Array.isArray(tasks) ? tasks : [];
  return {
    review: list.filter((x) => x && x.status === 'review').length,
    asking: list.filter((x) => x && x.status === 'needs_you').map((x) => x.terminal || ''),
  };
}

export function taskTitle(task) {
  const title = String((task && task.title) || '').trim();
  if (title) return title;
  return String((task && task.prompt) || '').split('\n').find((l) => l.trim()) || (task && task.id) || '';
}

// taskWhen(task) -> since when the task is as it is (ms)
export function taskWhen(task) {
  if (!task) return 0;
  if (task.status === 'queued') return task.created_at || 0;
  if (task.status === 'running') return task.started_at || task.updated_at || 0;
  if (FINISHED.has(task.status)) return task.finished_at || task.updated_at || 0;
  return task.updated_at || 0;
}

// A path as git prints it in a diff header: quoted when it has special characters, after its a/ or b/ prefix
function gitPath(raw) {
  let s = String(raw || '').trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length > 1) {
    try { s = JSON.parse(s); } catch (_) { s = s.slice(1, -1); }
  }
  if (s === '/dev/null') return '';
  return s.replace(/^[ab]\//, '');
}

// parseDiff(text) -> the files of a unified diff: [{ path, status ('' | new | deleted | renamed | binary), additions, deletions,
// lines: [{ kind: hunk | add | del | ctx | note, o, n, text }] }]. o and n are the line's numbers in the old and the new file.
export function parseDiff(text) {
  const files = [];
  let cur = null;
  let inHunk = false;
  let o = 0;
  let n = 0;
  const start = (path) => {
    cur = { path, status: '', additions: 0, deletions: 0, lines: [] };
    files.push(cur);
    inHunk = false;
  };
  const rows = String(text || '').split('\n');
  if (rows.length && rows[rows.length - 1] === '') rows.pop();
  for (const raw of rows) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (?:"a\/.*"|a\/.*?) ("b\/.*"|b\/.*)$/.exec(line);
      start(m ? gitPath(m[1]) : line.slice('diff --git '.length));
      continue;
    }
    if (!cur) start('');
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      o = Number(hunk[1]);
      n = Number(hunk[2]);
      cur.lines.push({ kind: 'hunk', text: line });
      continue;
    }
    if (!inHunk) {
      if (line.startsWith('+++ ')) { const p = gitPath(line.slice(4)); if (p) cur.path = p; }
      else if (line.startsWith('--- ')) { const p = gitPath(line.slice(4)); if (p && !cur.path) cur.path = p; }
      else if (line.startsWith('new file mode')) cur.status = 'new';
      else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
      else if (line.startsWith('rename to ')) { cur.status = 'renamed'; cur.path = gitPath(line.slice('rename to '.length)) || cur.path; }
      else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) cur.status = cur.status || 'binary';
      continue;
    }
    const c = line[0];
    if (c === '+') { cur.additions += 1; cur.lines.push({ kind: 'add', n, text: line.slice(1) }); n += 1; }
    else if (c === '-') { cur.deletions += 1; cur.lines.push({ kind: 'del', o, text: line.slice(1) }); o += 1; }
    else if (c === '\\') cur.lines.push({ kind: 'note', text: line.slice(1).trim() });
    else { cur.lines.push({ kind: 'ctx', o, n, text: line.slice(1) }); o += 1; n += 1; }
  }
  return files;
}

// taskProblem(d, fallback) -> { text, detail } of a refused action: the page's words for the codes it knows, and the server's own
// message under them when it carries what matters (which secrets, which files); any other code shows as errorText gives it
const KNOWN = new Set(['dirty', 'conflict', 'secrets_found', 'nothing', 'task_busy', 'bad_state', 'no_tab', 'blocked', 'no_worktree', 'scan_failed']);
const DETAILED = new Set(['conflict', 'secrets_found', 'scan_failed']);
export function taskProblem(d, fallback) {
  const code = d && typeof d.error === 'string' ? d.error : '';
  const message = d && typeof d.message === 'string' ? d.message.trim() : '';
  if (KNOWN.has(code)) return { text: t(`overview.err_${code}`), detail: DETAILED.has(code) ? message : '' };
  return { text: errorText(d, fallback) || fallback, detail: '' };
}

// ---- the view's state --------------------------------------------------------------------------------------------------------------

let host = null;
let hooks = { openTerminal: () => {}, announce: () => {}, changed: () => {} };
let openId = '';          // the task in the review view; '' for the list
let projects = null;      // GET /api/projects' repositories ([{ path, name }]); null until read
let projectsError = false;
let projectsAsked = false;
const draft = { repo: '', agent: '', title: '', prompt: '' };
let sending = false;
let formNote = null;      // { tone, text } under the form
let maxBusy = false;
const busy = new Map();   // task id -> the action on its way
const problems = new Map(); // task id -> { text, detail } of its last refused action
let armed = { id: '', until: 0, timer: null }; // the Discard pressed once
const diffs = new Map();  // task id -> { key, loading, data, error }
const unfolded = new Map(); // task id -> Set of the paths shown
const allLines = new Set(); // `${id}\n${path}` of the long files shown whole
let changesFor = '';      // the task whose "ask for changes" box is open
const changesText = new Map();
let formEls = null;
let lastListKey = '';
let lastReviewKey = '';
let selectsKey = '';

const taskById = (id) => tasksList().find((x) => x && x.id === id) || null;
const agentIds = () => (Array.isArray(state.installedAgents) ? state.installedAgents : [])
  .map((a) => (typeof a === 'string' ? a : a && a.id)).filter(Boolean);
const remember = (key, value) => { try { localStorage.setItem(`swarmbox.tasks.${key}`, value); } catch (_) { /* a private window */ } };
const recall = (key) => { try { return localStorage.getItem(`swarmbox.tasks.${key}`) || ''; } catch (_) { return ''; } };

const postJson = (url, body, method = 'POST') => boxFetch(url, {
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {}),
});

function refresh() {
  renderTasks();
  hooks.changed();
}

// noteTasks(msg, first): the queue as a snapshot or a `tasks` message of /ws/events gives it. A socket's first snapshot without
// `tasks` is a server that has no queue.
export function noteTasks(msg, first = false) {
  if (!msg || typeof msg !== 'object') return false;
  if (Array.isArray(msg.tasks)) {
    state.tasks = msg.tasks;
    if (Number.isInteger(msg.tasks_max)) state.tasksMax = msg.tasks_max;
    return true;
  }
  if (first && state.tasks !== null) { state.tasks = null; return true; }
  return false;
}

async function loadProjects() {
  if (projectsAsked) return;
  projectsAsked = true;
  try {
    const r = await boxFetch('/api/projects', { cache: 'no-store' });
    const d = r.ok ? await r.json() : null;
    if (!d) throw new Error('projects');
    const seen = new Set();
    projects = [];
    for (const p of [...(Array.isArray(d.projects) ? d.projects : [])]) {
      if (!p || typeof p.path !== 'string' || seen.has(p.path)) continue;
      seen.add(p.path);
      projects.push({ path: p.path, name: p.name || p.path.split('/').pop() || p.path });
    }
    projectsError = false;
  } catch (_) {
    projectsError = true;
    projectsAsked = false; // the next time the view shows it is read again
  }
  renderTasks();
}

// ---- the form -----------------------------------------------------------------------------------------------------------------------

function buildForm() {
  const repo = el('select', { class: 'ov-input', id: 'ov-task-repo', required: '' });
  const agent = el('select', { class: 'ov-input', id: 'ov-task-agent' });
  const title = el('input', { class: 'ov-input', id: 'ov-task-title', type: 'text', maxlength: '120', autocomplete: 'off', placeholder: t('overview.form_title_ph') });
  const prompt = el('textarea', { class: 'ov-input ov-textarea', id: 'ov-task-prompt', rows: '5', required: '', placeholder: t('overview.form_prompt_ph') });
  const note = el('p', { class: 'ov-form-note', role: 'status', 'aria-live': 'polite' });
  const send = el('button', { type: 'submit', class: 'ov-btn ov-btn-primary ov-form-send' },
    el('span', { text: t('overview.form_send') }),
    el('kbd', { class: 'ov-kbd', 'aria-hidden': 'true', text: formatChord(['Mod', 'Enter']) }));
  const less = el('button', { type: 'button', class: 'ov-step', 'aria-label': t('overview.max_less'), text: '−' });
  const more = el('button', { type: 'button', class: 'ov-step', 'aria-label': t('overview.max_more'), text: '+' });
  const maxVal = el('output', { class: 'ov-max-val', id: 'ov-task-max', 'aria-live': 'polite' });
  const field = (label, control, hint) => el('label', { class: 'ov-field' },
    el('span', { class: 'ov-label' }, el('span', { text: label }), hint ? el('span', { class: 'ov-label-hint', text: hint }) : null),
    control);
  const form = el('form', { class: 'ov-form', 'aria-labelledby': 'ov-form-h', novalidate: '' },
    el('h3', { class: 'ov-h', id: 'ov-form-h', text: t('overview.form_heading') }),
    el('p', { class: 'ov-sub', text: t('overview.form_sub') }),
    el('div', { class: 'ov-form-row' }, field(t('overview.form_repo'), repo), field(t('overview.form_agent'), agent)),
    field(t('overview.form_prompt'), prompt),
    field(t('overview.form_title'), title, t('overview.form_optional')),
    el('div', { class: 'ov-form-foot' },
      el('div', { class: 'ov-max', role: 'group', 'aria-label': t('overview.max_label') },
        el('span', { class: 'ov-label', text: t('overview.max_label') }), less, maxVal, more),
      send),
    note);
  repo.addEventListener('change', () => { draft.repo = repo.value; remember('repo', repo.value); });
  agent.addEventListener('change', () => { draft.agent = agent.value; remember('agent', agent.value); });
  title.addEventListener('input', () => { draft.title = title.value; });
  prompt.addEventListener('input', () => { draft.prompt = prompt.value; if (formNote && formNote.tone === 'error') { formNote = null; paintForm(); } });
  prompt.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) { e.preventDefault(); sendTask(); }
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); sendTask(); });
  less.addEventListener('click', () => setMax(-1));
  more.addEventListener('click', () => setMax(1));
  formEls = { form, repo, agent, title, prompt, note, send, less, more, maxVal };
  return form;
}

function fillSelects() {
  const e = formEls;
  const ids = agentIds();
  const key = JSON.stringify([projects, projectsError, ids, state.agentReg && state.agentReg.list.length]);
  if (key === selectsKey) return;
  selectsKey = key;
  const list = projects || [];
  if (!draft.repo || !list.some((p) => p.path === draft.repo)) {
    const kept = recall('repo');
    draft.repo = list.some((p) => p.path === kept) ? kept : (list[0] ? list[0].path : '');
  }
  e.repo.replaceChildren();
  if (!list.length) {
    e.repo.append(el('option', { value: '', text: projects ? t('overview.form_no_repos') : projectsError ? t('overview.form_repos_failed') : t('overview.loading') }));
  }
  for (const p of list) {
    const opt = el('option', { value: p.path, text: `${p.name}  ·  ${shortDisplayPath(p.path)}` });
    if (p.path === draft.repo) opt.selected = true;
    e.repo.append(opt);
  }
  e.repo.disabled = list.length === 0;
  if (!draft.agent || !ids.includes(draft.agent)) {
    const kept = recall('agent');
    draft.agent = ids.includes(kept) ? kept : (ids[0] || '');
  }
  e.agent.replaceChildren();
  if (!ids.length) e.agent.append(el('option', { value: '', text: t('overview.form_no_agents') }));
  for (const id of ids) {
    const opt = el('option', { value: id, text: agentLabel(id) });
    if (id === draft.agent) opt.selected = true;
    e.agent.append(opt);
  }
  e.agent.disabled = ids.length === 0;
}

function paintForm() {
  const e = formEls;
  if (!e) return;
  fillSelects();
  const max = Number.isInteger(state.tasksMax) ? state.tasksMax : 1;
  e.maxVal.textContent = String(max);
  e.less.disabled = maxBusy || max <= 1;
  e.more.disabled = maxBusy || max >= TASKS_MAX_LIMIT;
  e.send.disabled = sending || !draft.repo;
  e.note.textContent = formNote ? formNote.text : '';
  e.note.dataset.tone = formNote ? formNote.tone : '';
}

async function setMax(delta) {
  const cur = Number.isInteger(state.tasksMax) ? state.tasksMax : 1;
  const want = Math.max(1, Math.min(TASKS_MAX_LIMIT, cur + delta));
  if (want === cur || maxBusy) return;
  maxBusy = true;
  paintForm();
  try {
    const r = await postJson('/api/tasks', { tasks_max: want }, 'PATCH');
    const d = (await r.json().catch(() => null)) || {};
    if (r.ok && Number.isInteger(d.tasks_max)) { state.tasksMax = d.tasks_max; formNote = null; }
    else formNote = { tone: 'error', text: errorText(d, t('overview.max_failed')) };
  } catch (_) {
    formNote = { tone: 'error', text: t('overview.max_failed') };
  }
  maxBusy = false;
  refresh();
}

async function sendTask() {
  if (sending) return;
  const text = draft.prompt.trim();
  if (!draft.repo) { formNote = { tone: 'error', text: t('overview.form_need_repo') }; paintForm(); formEls.repo.focus(); return; }
  if (!text) { formNote = { tone: 'error', text: t('overview.form_need_prompt') }; paintForm(); formEls.prompt.focus(); return; }
  sending = true;
  formNote = null;
  paintForm();
  const body = { repo: draft.repo, prompt: draft.prompt };
  if (draft.title.trim()) body.title = draft.title.trim();
  if (draft.agent) body.agent = draft.agent;
  try {
    const r = await postJson('/api/tasks', body);
    const d = (await r.json().catch(() => null)) || {};
    if (r.ok && d.task) {
      // shown at once: the socket's `tasks` message brings the same list a moment later
      if (Array.isArray(state.tasks) && !state.tasks.some((x) => x && x.id === d.task.id)) state.tasks = [d.task, ...state.tasks];
      draft.prompt = '';
      draft.title = '';
      formEls.prompt.value = '';
      formEls.title.value = '';
      formNote = { tone: 'ok', text: t('overview.form_sent') };
      hooks.announce(formNote.text);
    } else {
      formNote = { tone: 'error', text: errorText(d, t('overview.form_failed')) };
    }
  } catch (_) {
    formNote = { tone: 'error', text: t('overview.form_failed') };
  }
  sending = false;
  refresh();
}

// ---- the actions on a task ----------------------------------------------------------------------------------------------------------

function disarm() {
  if (armed.timer) clearTimeout(armed.timer);
  armed = { id: '', until: 0, timer: null };
}

// act(task, action, body): approve | changes | discard | retry (POST) or forget (DELETE); whether it worked
async function act(id, action, body = {}) {
  if (busy.has(id)) return false;
  busy.set(id, action);
  problems.delete(id);
  renderTasks();
  let ok = false;
  try {
    const url = `/api/tasks/${encodeURIComponent(id)}`;
    const r = action === 'forget' ? await boxFetch(url, { method: 'DELETE' }) : await postJson(`${url}/${action}`, body);
    const d = (await r.json().catch(() => null)) || {};
    ok = r.ok;
    if (ok) {
      const cur = tasksList();
      if (action === 'forget') state.tasks = cur.filter((x) => x && x.id !== id);
      else if (d.task && d.task.id) state.tasks = cur.map((x) => (x && x.id === d.task.id ? d.task : x));
    } else {
      // i18n-keys: approve changes discard retry forget
      problems.set(id, taskProblem(d, t(`overview.failed_${action}`)));
    }
  } catch (_) {
    problems.set(id, { text: t(`overview.failed_${action}`), detail: '' });
  }
  busy.delete(id);
  return ok;
}

async function approve(task) {
  const title = taskTitle(task);
  if (await act(task.id, 'approve')) {
    hooks.announce(t('overview.approved_note', { title, base: task.base || '' }));
    if (openId === task.id) openId = '';
  }
  refresh();
}

async function sendChanges(task) {
  const text = (changesText.get(task.id) || '').trim();
  if (!text) return;
  if (await act(task.id, 'changes', { text })) {
    changesText.delete(task.id);
    changesFor = '';
    hooks.announce(t('overview.changes_note', { title: taskTitle(task) }));
    if (openId === task.id) openId = '';
  }
  refresh();
}

// Discard takes two presses: the first arms it for DISCARD_ARM_MS (the button says what it deletes), the second does it
async function discard(task) {
  if (armed.id !== task.id || Date.now() > armed.until) {
    disarm();
    armed = { id: task.id, until: Date.now() + DISCARD_ARM_MS, timer: setTimeout(() => { disarm(); renderTasks(); }, DISCARD_ARM_MS) };
    renderTasks();
    return;
  }
  disarm();
  if (await act(task.id, 'discard')) {
    hooks.announce(t('overview.discarded_note', { title: taskTitle(task) }));
    if (openId === task.id) openId = '';
  }
  refresh();
}

async function simple(task, action) {
  await act(task.id, action);
  refresh();
}

// ---- small pieces -------------------------------------------------------------------------------------------------------------------

function statusPill(task) {
  return el('span', { class: 'ov-pill', 'data-tone': task.status },
    el('span', { class: 'ov-pill-glyph', 'aria-hidden': 'true', text: GLYPH[task.status] || '·' }),
    // i18n-keys: queued running needs_you review approved discarded failed
    el('span', { text: t(`overview.task_${GLYPH[task.status] ? task.status : 'queued'}`) }));
}

function statEl(task) {
  const files = Number(task.files) || 0;
  if (!files && !task.additions && !task.deletions) return null;
  return el('span', { class: 'ov-stat' },
    el('span', { class: 'ov-add', text: `+${Number(task.additions) || 0}` }),
    el('span', { class: 'ov-del', text: `−${Number(task.deletions) || 0}` }),
    el('span', { class: 'ov-stat-files', text: t('overview.n_files', { n: files }) }));
}

function metaText(task) {
  const when = ago(taskWhen(task));
  return [task.repo_name || shortDisplayPath(task.repo), task.agent ? agentLabel(task.agent) : '', task.branch || '', when].filter(Boolean).join(' · ');
}

function problemEl(id) {
  const p = problems.get(id);
  if (!p) return null;
  return el('div', { class: 'ov-error', role: 'alert' },
    el('p', { class: 'ov-error-text', text: p.text }),
    p.detail ? el('pre', { class: 'ov-error-detail', text: p.detail }) : null);
}

function actBtn(task, act_, label, cls, onClick, { disabled = false, aria = '' } = {}) {
  return el('button', {
    type: 'button',
    class: cls,
    'data-act': act_,
    disabled: disabled || busy.has(task.id) ? '' : null,
    'aria-label': aria || null,
    onclick: onClick,
    text: label,
  });
}

function discardBtn(task) {
  const on = armed.id === task.id && Date.now() <= armed.until;
  const b = actBtn(task, 'discard', on ? t('overview.discard_confirm') : t('overview.discard'), on ? 'ov-btn ov-btn-danger is-armed' : 'ov-btn ov-btn-danger',
    () => discard(task), { aria: t(on ? 'overview.discard_confirm_for' : 'overview.discard_for', { title: taskTitle(task) }) });
  return b;
}

// the tab of a task, when it is open; its Allow / Deny when its agent waits on a dialog
function terminalBits(task) {
  const tab = tabByAddress(task.terminal);
  const blocked = Boolean(tab) && task.status === 'needs_you' && tabState(tab) === 'blocked';
  return { tab, blocked, question: blocked ? dialogQuestion(tab) : '' };
}

function openTerminalBtn(task, cls = 'ov-btn') {
  return actBtn(task, 'open', t('overview.open_terminal'), cls, () => hooks.openTerminal(task.terminal), { aria: t('overview.open_terminal_for', { title: taskTitle(task) }) });
}

// ---- the list ------------------------------------------------------------------------------------------------------------------------

function taskRow(task) {
  const title = taskTitle(task);
  const { tab, blocked, question } = terminalBits(task);
  const main = el('button', { type: 'button', class: 'ov-task-main', 'data-main': '', 'aria-label': t('overview.task_open', { title, status: t(`overview.task_${GLYPH[task.status] ? task.status : 'queued'}`) }), onclick: () => openTask(task.id) },
    el('span', { class: 'ov-task-top' }, statusPill(task), el('span', { class: 'ov-task-title', text: title })),
    el('span', { class: 'ov-task-meta' }, el('span', { class: 'ov-task-meta-text', text: metaText(task) }), task.status === 'review' ? statEl(task) : null));
  const row = el('article', { class: 'ov-task', 'data-status': task.status, 'data-fk': `task:${task.id}` }, main);
  if (task.status === 'needs_you') {
    row.append(el('p', { class: 'ov-ask', text: question || t('overview.asks_unknown') }));
    if (blocked) row.append(answerControls(tab, { name: title, openTerminal: hooks.openTerminal }));
    else if (tab) row.append(el('div', { class: 'ov-actions' }, openTerminalBtn(task)));
  } else if (task.status === 'review') {
    row.append(el('div', { class: 'ov-actions' },
      actBtn(task, 'review', t('overview.review'), 'ov-btn ov-btn-primary', () => openTask(task.id), { aria: t('overview.review_for', { title }) })));
  } else if (task.status === 'failed') {
    if (task.error) row.append(el('p', { class: 'ov-ask', 'data-tone': 'error', text: task.error }));
    row.append(el('div', { class: 'ov-actions' },
      actBtn(task, 'retry', t('overview.retry'), 'ov-btn', () => simple(task, 'retry')),
      actBtn(task, 'forget', t('overview.forget'), 'ov-btn ov-btn-quiet', () => simple(task, 'forget'), { aria: t('overview.forget_for', { title }) })));
  } else if (FINISHED.has(task.status)) {
    row.append(el('div', { class: 'ov-actions' },
      actBtn(task, 'forget', t('overview.forget'), 'ov-btn ov-btn-quiet', () => simple(task, 'forget'), { aria: t('overview.forget_for', { title }) })));
  } else if (task.status === 'running' && tab) {
    row.append(el('div', { class: 'ov-actions' }, openTerminalBtn(task, 'ov-btn ov-btn-quiet')));
  }
  const problem = problemEl(task.id);
  if (problem) row.append(problem);
  return row;
}

function listKey() {
  const now = Math.floor(Date.now() / 60000);
  return JSON.stringify([
    tasksList(), now, [...busy], [...problems], armed.id,
    tasksList().filter((x) => x && x.status === 'needs_you').map((x) => { const b = terminalBits(x); return [Boolean(b.tab), b.blocked, b.question, b.tab ? answerKey(b.tab) : '']; }),
  ]);
}

// what of a tab's answer buttons a redraw must follow (their state is kept by overview-kit.js)
const answerKey = (tab) => JSON.stringify(answerView(tab));

function renderList(listEl) {
  const key = listKey();
  if (key === lastListKey && listEl.childElementCount > 0) return;
  lastListKey = key;
  const focus = focusKeyOf(listEl);
  const groups = groupTasks(tasksList());
  const kids = [];
  if (!groups.length) {
    kids.push(el('div', { class: 'ov-empty' },
      el('p', { class: 'ov-empty-title', text: t('overview.tasks_empty') }),
      el('p', { class: 'ov-empty-sub', text: t('overview.tasks_empty_sub') })));
  }
  for (const [group, list] of groups) {
    const hid = `ov-tg-${group}`;
    kids.push(el('section', { class: 'ov-group', 'data-group': group, 'aria-labelledby': hid },
      // i18n-keys: waiting running queued finished
      el('h3', { class: 'ov-group-h', id: hid }, el('span', { text: t(`overview.tasks_${group}`) }), el('span', { class: 'ov-group-n', text: String(list.length) })),
      el('div', { class: 'ov-task-list' }, list.map(taskRow))));
  }
  listEl.replaceChildren(...kids);
  restoreFocusIn(listEl, focus);
}

// ---- the review view -----------------------------------------------------------------------------------------------------------------

function diffNeeded(task) {
  return Boolean(task && task.worktree) && !FINISHED.has(task.status) && task.status !== 'queued';
}

async function loadDiff(task) {
  const key = `${task.status}|${task.updated_at}`;
  const cur = diffs.get(task.id);
  if (cur && cur.key === key) return;
  diffs.set(task.id, { key, loading: true, data: cur ? cur.data : null, error: '' });
  let next;
  try {
    const r = await boxFetch(`/api/tasks/${encodeURIComponent(task.id)}/diff`, { cache: 'no-store' });
    const d = (await r.json().catch(() => null)) || {};
    next = r.ok ? { key, loading: false, data: { ...d, parsed: parseDiff(d.diff) }, error: '' }
      : { key, loading: false, data: null, error: taskProblem(d, t('overview.diff_failed')).text };
  } catch (_) {
    next = { key, loading: false, data: null, error: t('overview.diff_failed') };
  }
  const now = diffs.get(task.id);
  if (!now || now.key !== key) return; // a newer read is on its way
  diffs.set(task.id, next);
  if (next.data && !unfolded.has(task.id)) {
    // the first files open, while they fit; the rest fold (a press opens one)
    const open = new Set();
    let total = 0;
    for (const f of next.data.parsed) {
      total += f.lines.length;
      if (open.size > 0 && total > DIFF_OPEN_LINES) break;
      open.add(f.path);
    }
    unfolded.set(task.id, open);
  }
  lastReviewKey = '';
  renderTasks();
}

function diffRow(line) {
  if (line.kind === 'hunk' || line.kind === 'note') {
    return el('tr', { class: 'ov-dl', 'data-kind': line.kind },
      el('td', { class: 'ov-ln', colspan: '2' }), el('td', { class: 'ov-sign' }), el('td', { class: 'ov-code', text: line.text }));
  }
  const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : '';
  return el('tr', { class: 'ov-dl', 'data-kind': line.kind },
    el('td', { class: 'ov-ln', text: line.kind === 'add' ? '' : String(line.o) }),
    el('td', { class: 'ov-ln', text: line.kind === 'del' ? '' : String(line.n) }),
    el('td', { class: 'ov-sign', text: sign }),
    el('td', { class: 'ov-code', text: line.text }));
}

function fileSection(task, file, index, counts) {
  const open = (unfolded.get(task.id) || new Set()).has(file.path);
  const bodyId = `ov-file-${index}`;
  const c = counts.get(file.path) || file;
  const head = el('button', {
    type: 'button',
    class: 'ov-file-head',
    'data-act': 'fold',
    'aria-expanded': open ? 'true' : 'false',
    'aria-controls': bodyId,
    onclick: () => {
      const set = unfolded.get(task.id) || new Set();
      if (set.has(file.path)) set.delete(file.path); else set.add(file.path);
      unfolded.set(task.id, set);
      lastReviewKey = '';
      renderTasks();
    },
  });
  const chev = el('span', { class: 'ov-chev', 'aria-hidden': 'true' });
  chev.innerHTML = CHEVRON;
  head.append(chev, el('span', { class: 'ov-file-path', text: file.path || t('overview.file_unnamed') }));
  // i18n-keys: new deleted renamed binary
  if (file.status) head.append(el('span', { class: 'ov-file-tag', text: t(`overview.file_${file.status}`) }));
  head.append(
    el('span', { class: 'ov-stat' },
      el('span', { class: 'ov-add', text: `+${Number(c.additions) || 0}` }),
      el('span', { class: 'ov-del', text: `−${Number(c.deletions) || 0}` })));
  const sec = el('section', { class: 'ov-file', 'data-open': open ? '1' : '0', 'data-fk': `file:${file.path}`, 'aria-label': file.path }, el('h4', { class: 'ov-file-h' }, head));
  if (!open) return sec;
  const body = el('div', { class: 'ov-file-body', id: bodyId, tabindex: '0', role: 'group', 'aria-label': t('overview.diff_of', { path: file.path }) });
  if (!file.lines.length) {
    body.append(el('p', { class: 'ov-file-none', text: t(file.status === 'binary' ? 'overview.file_binary_note' : 'overview.file_no_lines') }));
  } else {
    const whole = allLines.has(`${task.id}\n${file.path}`);
    const shown = whole ? file.lines : file.lines.slice(0, DIFF_FILE_LINES);
    body.append(el('table', { class: 'ov-diff' }, el('tbody', null, shown.map(diffRow))));
    if (shown.length < file.lines.length) {
      body.append(el('button', {
        type: 'button',
        class: 'ov-btn ov-btn-quiet ov-file-more',
        'data-act': 'more',
        onclick: () => { allLines.add(`${task.id}\n${file.path}`); lastReviewKey = ''; renderTasks(); },
        text: t('overview.diff_more', { n: file.lines.length - shown.length }),
      }));
    }
  }
  sec.append(body);
  return sec;
}

function reviewActions(task) {
  const title = taskTitle(task);
  const { tab, blocked, question } = terminalBits(task);
  const out = [];
  if (task.status === 'review') {
    const askOpen = changesFor === task.id;
    out.push(el('div', { class: 'ov-actions ov-review-actions' },
      actBtn(task, 'approve', busy.get(task.id) === 'approve' ? t('overview.approving') : t('overview.approve', { base: task.base || 'main' }), 'ov-btn ov-btn-primary', () => approve(task),
        { aria: t('overview.approve_for', { title, base: task.base || 'main' }) }),
      actBtn(task, 'ask', t('overview.ask_changes'), 'ov-btn', () => {
        changesFor = askOpen ? '' : task.id;
        lastReviewKey = '';
        renderTasks();
        if (!askOpen) host.querySelector('#ov-changes-text')?.focus();
      }),
      discardBtn(task)));
    if (armed.id === task.id) out.push(el('p', { class: 'ov-note', 'data-tone': 'warn', role: 'status', text: t('overview.discard_warn', { branch: task.branch || '' }) }));
    if (askOpen) {
      const ta = el('textarea', { class: 'ov-input ov-textarea', id: 'ov-changes-text', rows: '3', 'aria-label': t('overview.ask_changes'), placeholder: t('overview.changes_ph') });
      ta.value = changesText.get(task.id) || '';
      const send = actBtn(task, 'send-changes', t('overview.changes_send'), 'ov-btn ov-btn-primary', () => sendChanges(task), { disabled: !ta.value.trim() });
      ta.addEventListener('input', () => { changesText.set(task.id, ta.value); send.disabled = !ta.value.trim() || busy.has(task.id); });
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) { e.preventDefault(); sendChanges(task); }
      });
      out.push(el('div', { class: 'ov-changes', 'data-fk': 'changes' }, ta, el('div', { class: 'ov-actions' }, send,
        el('span', { class: 'ov-label-hint', text: t('overview.changes_hint') }))));
    }
  } else if (task.status === 'needs_you') {
    out.push(el('p', { class: 'ov-ask', text: question || t('overview.asks_unknown') }));
    if (blocked) out.push(answerControls(tab, { name: title, openTerminal: hooks.openTerminal }));
    else if (tab) out.push(el('div', { class: 'ov-actions' }, openTerminalBtn(task)));
    out.push(el('div', { class: 'ov-actions' }, discardBtn(task)));
  } else if (task.status === 'running' || task.status === 'queued') {
    out.push(el('div', { class: 'ov-actions' }, tab ? openTerminalBtn(task) : null, discardBtn(task)));
  } else if (task.status === 'failed') {
    out.push(el('div', { class: 'ov-actions' },
      actBtn(task, 'retry', t('overview.retry'), 'ov-btn ov-btn-primary', () => simple(task, 'retry')),
      actBtn(task, 'forget', t('overview.forget'), 'ov-btn ov-btn-quiet', async () => { await act(task.id, 'forget'); if (!taskById(task.id)) openId = ''; refresh(); })));
  } else {
    out.push(el('div', { class: 'ov-actions' },
      actBtn(task, 'forget', t('overview.forget'), 'ov-btn ov-btn-quiet', async () => { await act(task.id, 'forget'); if (!taskById(task.id)) openId = ''; refresh(); })));
  }
  if (armed.id === task.id && task.status !== 'review') out.push(el('p', { class: 'ov-note', 'data-tone': 'warn', role: 'status', text: t('overview.discard_warn', { branch: task.branch || '' }) }));
  const problem = problemEl(task.id);
  if (problem) out.push(problem);
  return out;
}

function reviewKey(task) {
  const d = diffs.get(task.id);
  const b = terminalBits(task);
  return JSON.stringify([task, d && [d.key, d.loading, d.error, Boolean(d.data)], busy.get(task.id), problems.get(task.id), armed.id, changesFor,
    [...(unfolded.get(task.id) || [])], allLines.size, b.blocked, b.question, b.tab ? answerKey(b.tab) : '']);
}

function renderReview(pane, task) {
  if (diffNeeded(task)) loadDiff(task);
  const key = reviewKey(task);
  if (key === lastReviewKey && pane.childElementCount > 0) return;
  lastReviewKey = key;
  const focus = focusKeyOf(pane);
  const scroll = host.scrollTop;
  const d = diffs.get(task.id);
  const data = d && d.data;
  const title = taskTitle(task);
  const back = el('button', { type: 'button', class: 'ov-btn ov-btn-quiet ov-back', 'data-act': 'back', onclick: () => openTask('') });
  const backIco = el('span', { 'aria-hidden': 'true' });
  backIco.innerHTML = BACK;
  back.append(backIco, el('span', { text: t('overview.back_to_tasks') }));
  const branchLine = [task.repo_name || shortDisplayPath(task.repo), task.branch && task.base ? `${task.branch} → ${task.base}` : task.branch || '',
    task.agent ? agentLabel(task.agent) : '', task.rounds > 0 ? t('overview.rounds', { n: task.rounds }) : '', ago(taskWhen(task))].filter(Boolean).join(' · ');
  const kids = [
    el('div', { class: 'ov-review-head', 'data-fk': 'review-head' }, back,
      el('div', { class: 'ov-review-title' }, statusPill(task), el('h3', { class: 'ov-h', id: 'ov-review-h', tabindex: '-1', text: title })),
      el('p', { class: 'ov-task-meta', text: branchLine })),
  ];
  const summary = String((data && data.summary) || task.summary || '').trim();
  const block = (label, text, cls) => el('section', { class: 'ov-block' }, el('h4', { class: 'ov-block-h', text: label }), el('div', { class: cls, tabindex: '0', role: 'group', 'aria-label': label, text }));
  if (task.status === 'failed' && task.error) kids.push(el('div', { class: 'ov-error' }, el('p', { class: 'ov-error-text', text: task.error })));
  if (summary) kids.push(block(t('overview.summary'), summary, 'ov-prose'));
  else if (task.status === 'review') kids.push(el('p', { class: 'ov-note', text: t('overview.no_summary') }));
  kids.push(block(t('overview.request'), String(task.prompt || ''), 'ov-prose ov-prose-dim'));
  if (task.status === 'review' && task.dirty) kids.push(el('p', { class: 'ov-note', 'data-tone': 'warn', text: t('overview.dirty_note') }));
  kids.push(el('div', { class: 'ov-review-bar', 'data-fk': 'review-bar' }, reviewActions(task)));

  if (diffNeeded(task)) {
    const files = data ? data.parsed : [];
    const counts = new Map((data && Array.isArray(data.files) ? data.files : []).filter((f) => f && f.path).map((f) => [f.path, f]));
    const adds = Number(task.additions) || files.reduce((s, f) => s + f.additions, 0);
    const dels = Number(task.deletions) || files.reduce((s, f) => s + f.deletions, 0);
    const headKids = [el('span', { text: t('overview.changes_heading') })];
    if (data) {
      headKids.push(el('span', { class: 'ov-stat' },
        el('span', { class: 'ov-add', text: `+${adds}` }), el('span', { class: 'ov-del', text: `−${dels}` }),
        el('span', { class: 'ov-stat-files', text: t('overview.n_files', { n: files.length || counts.size }) })));
    }
    const sec = el('section', { class: 'ov-files', 'aria-labelledby': 'ov-files-h' }, el('h4', { class: 'ov-block-h', id: 'ov-files-h' }, headKids));
    if (d && d.loading && !data) sec.append(el('p', { class: 'ov-note', role: 'status', text: t('overview.diff_loading') }));
    else if (d && d.error) sec.append(el('p', { class: 'ov-error', role: 'alert', text: d.error }));
    else if (data && !files.length) sec.append(el('p', { class: 'ov-note', text: t('overview.diff_empty') }));
    else if (data) {
      if (data.truncated) sec.append(el('p', { class: 'ov-note', 'data-tone': 'warn', text: t('overview.diff_truncated') }));
      if (files.length > 1) {
        const set = unfolded.get(task.id) || new Set();
        const allOpen = files.every((f) => set.has(f.path));
        sec.append(el('div', { class: 'ov-actions ov-files-actions', 'data-fk': 'files-actions' },
          el('button', {
            type: 'button',
            class: 'ov-btn ov-btn-quiet',
            'data-act': 'fold-all',
            onclick: () => { unfolded.set(task.id, allOpen ? new Set() : new Set(files.map((f) => f.path))); lastReviewKey = ''; renderTasks(); },
            text: t(allOpen ? 'overview.fold_all' : 'overview.unfold_all'),
          })));
      }
      files.forEach((f, i) => sec.append(fileSection(task, f, i, counts)));
    }
    kids.push(sec);
  }
  pane.replaceChildren(...kids);
  host.scrollTop = scroll;
  restoreFocusIn(pane, focus);
}

// ---- the view ------------------------------------------------------------------------------------------------------------------------

export function initTasks(hostEl, given = {}) {
  host = hostEl || null;
  hooks = { ...hooks, ...given };
}

export function openTask(id) {
  const was = openId;
  openId = id && taskById(id) ? id : '';
  disarm();
  changesFor = '';
  lastReviewKey = '';
  lastListKey = '';
  renderTasks();
  if (!host) return;
  if (openId) {
    host.scrollTop = 0;
    host.querySelector('#ov-review-h')?.focus({ preventScroll: true });
  } else if (was) {
    const row = [...host.querySelectorAll('[data-fk]')].find((n) => n.dataset.fk === `task:${was}`);
    (row ? row.querySelector('[data-main]') : formEls && formEls.prompt)?.focus({ preventScroll: true });
  }
}

export const taskShown = () => openId;

// tasksEscape() -> whether Esc was for this view: an armed Discard, the changes box, the review view (back to the list)
export function tasksEscape() {
  if (armed.id) { disarm(); lastListKey = ''; lastReviewKey = ''; renderTasks(); return true; }
  if (changesFor) { changesFor = ''; lastReviewKey = ''; renderTasks(); return true; }
  if (openId) { openTask(''); return true; }
  return false;
}

export function focusTasks() {
  if (!host) return;
  if (openId) host.querySelector('#ov-review-h')?.focus({ preventScroll: true });
  else if (formEls) formEls.prompt.focus({ preventScroll: true });
}

export function renderTasks() {
  if (!host || !tasksSupported() || host.hidden) return;
  loadProjects();
  let listPane = host.querySelector('.ov-tasks-list');
  let reviewPane = host.querySelector('.ov-review');
  if (!listPane) {
    listPane = el('div', { class: 'ov-tasks-list' }, buildForm(), el('div', { class: 'ov-queue' }));
    reviewPane = el('div', { class: 'ov-review', hidden: '' });
    host.replaceChildren(listPane, reviewPane);
  }
  const task = openId ? taskById(openId) : null;
  if (openId && !task) openId = ''; // forgotten elsewhere
  listPane.hidden = Boolean(task);
  reviewPane.hidden = !task;
  if (task) {
    renderReview(reviewPane, task);
  } else {
    paintForm();
    renderList(listPane.querySelector('.ov-queue'));
  }
}
