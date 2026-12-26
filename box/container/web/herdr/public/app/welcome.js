// The Compact theme's extras (index.html .compact-only, #stage-welcome; app.css under :root[data-theme="compact"]): the Quick actions row
// of the sidebar, which opens the command palette, and the welcome of the empty stage. Its box adds a task to the queue of the chosen
// project (POST /api/tasks, as the Overview's form does) and its cards start what the Studio already has: New agent, a shell, the
// Overview. In every other theme the markup is hidden and nothing here runs unless clicked.

import { state, actions } from './state.js';
import { boxFetch } from './box-call.js';
import { t, errorText } from './i18n.js';
import { showTermToast } from './ui-chrome.js';
import { tasksSupported } from './tasks.js';
import { openOverview } from './overview.js';
import { openCommandPalette } from './palette.js';
import { formatChord } from './shortcuts.js';

let bound = false;
let projects = null;
let loading = false;
let sending = false;

const byId = (id) => document.getElementById(id);
const shown = () => {
  const w = byId('stage-welcome');
  return Boolean(w && w.offsetParent !== null);
};

function note(text, tone = '') {
  const n = byId('welcome-note');
  if (!n) return;
  n.textContent = text;
  n.dataset.tone = tone;
}

function paintProjects() {
  const sel = byId('welcome-project');
  if (!sel) return;
  const keep = sel.value;
  sel.replaceChildren();
  const list = projects || [];
  if (!list.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = t(projects ? 'overview.form_no_repos' : 'overview.loading');
    sel.append(o);
  }
  for (const p of list) {
    const o = document.createElement('option');
    o.value = p.path;
    o.textContent = p.name;
    o.title = p.path;
    if (p.path === keep) o.selected = true;
    sel.append(o);
  }
  sel.disabled = list.length === 0;
  if (projects) note(t(list.length && tasksSupported() ? 'page.welcome_hint' : 'page.welcome_no_queue'));
}

async function loadProjects() {
  if (loading) return;
  loading = true;
  try {
    const r = await boxFetch('/api/projects', { cache: 'no-store' });
    const d = r.ok ? await r.json() : null;
    const seen = new Set();
    const list = [];
    for (const p of (d && Array.isArray(d.projects) ? d.projects : [])) {
      if (!p || typeof p.path !== 'string' || seen.has(p.path)) continue;
      seen.add(p.path);
      list.push({ path: p.path, name: p.name || p.path.split('/').pop() || p.path });
    }
    if (d) projects = list;
  } catch (_) { /* the next time the welcome shows it is read again */ }
  loading = false;
  paintProjects();
}

let hooks = {};
const newAgent = () => { if (typeof hooks.newAgent === 'function') hooks.newAgent(); };

async function send() {
  if (sending) return;
  const input = byId('welcome-input');
  const sel = byId('welcome-project');
  const repo = sel ? sel.value : '';
  // nothing to queue in (no repository, or a box without the task queue): the New agent box is where a first project is chosen
  if (!repo || !tasksSupported()) { newAgent(); return; }
  if (!input.value.trim()) { note(t('page.welcome_need_prompt'), 'error'); input.focus(); return; }
  sending = true;
  byId('welcome-send').disabled = true;
  try {
    const r = await boxFetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo, prompt: input.value }),
    });
    const d = (await r.json().catch(() => null)) || {};
    if (r.ok && d.task) {
      if (Array.isArray(state.tasks) && !state.tasks.some((x) => x && x.id === d.task.id)) state.tasks = [d.task, ...state.tasks];
      input.value = '';
      note(t('page.welcome_hint'));
      showTermToast(t('overview.form_sent'), 'ok', 3200);
      openOverview('tasks');
    } else {
      note(errorText(d, t('overview.form_failed')), 'error');
    }
  } catch (_) {
    note(t('overview.form_failed'), 'error');
  }
  sending = false;
  byId('welcome-send').disabled = false;
}

export function initWelcome(given = {}) {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  hooks = given;
  for (const b of document.querySelectorAll('[data-open-palette]')) b.addEventListener('click', () => openCommandPalette());
  const kbd = byId('quick-actions-kbd');
  if (kbd) kbd.textContent = formatChord(['Mod', 'K']); // the first of the palette's two chords: the row has room for one
  const form = byId('welcome-form');
  const input = byId('welcome-input');
  if (!form || !input) return;
  form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  input.addEventListener('input', () => { if (byId('welcome-note')?.dataset.tone === 'error') paintProjects(); });
  input.addEventListener('focus', () => { if (!projects) loadProjects(); });
  byId('welcome-project')?.addEventListener('pointerdown', () => { if (!projects || !projects.length) loadProjects(); });
  byId('welcome-new-agent')?.addEventListener('click', newAgent);
  for (const c of document.querySelectorAll('[data-welcome]')) {
    c.addEventListener('click', () => {
      const what = c.dataset.welcome;
      if (what === 'agent') newAgent();
      else if (what === 'shell') { if (typeof actions.spawnTab === 'function') actions.spawnTab('shell'); }
      else if (what === 'overview') openOverview(tasksSupported() ? 'tasks' : '');
    });
  }
  paintProjects();
  // read the projects once the welcome is on screen (the Compact theme, no tab open), and again when the page shows again
  const look = () => { if (shown() && !(projects && projects.length)) loadProjects(); };
  setTimeout(look, 600);
  const empty = byId('stage-empty');
  if (empty && typeof MutationObserver !== 'undefined') new MutationObserver(look).observe(empty, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); });
}
