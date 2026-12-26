// The timeline (index.html #timeline, over the stage): what happened in the box, grouped by day, week or month, from GET /api/timeline
// (timeline.mjs: the task queue, the open sessions, the prompts sent, the commits of the repositories, the sysop's own doings). A row
// opens what it tells of: its tab when it is still open, else its task in the Overview. Opened from the Compact theme's sidebar and
// from the command palette; Esc closes it.

import { scrollWithin } from './ui-chrome.js';
import { state, actions, agentLabel } from './state.js';
import { boxFetch } from './box-call.js';
import { t, locale } from './i18n.js';
import { el } from './dom.js';
import { openOverview, closeOverview, isOverviewOpen } from './overview.js';
import { openTask, tasksList } from './tasks.js';

const DAY_MS = 86400000;
// how far back each grouping looks, and how many rows it shows at most
export const RANGES = { day: { days: 7, max: 150 }, week: { days: 35, max: 250 }, month: { days: 180, max: 400 } };
const REFRESH_MS = 30000;

let bound = false;
let open = false;
let range = 'day';
let data = null;
let failed = false;
let loading = false;
let timer = null;
let returnTo = null;
let lastKey = '';

const byId = (id) => document.getElementById(id);
const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
// Monday starts the week
const startOfWeek = (ms) => { const d = new Date(startOfDay(ms)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
const startOfMonth = (ms) => { const d = new Date(startOfDay(ms)); d.setDate(1); return d.getTime(); };
const fmt = (ms, opts) => new Intl.DateTimeFormat(locale(), opts).format(new Date(ms));

/** The group an instant belongs to, for a grouping: { key, label }. */
export function groupOf(at, by, now = Date.now()) {
  if (by === 'week') {
    const key = startOfWeek(at);
    const cur = startOfWeek(now);
    if (key === cur) return { key, label: t('timeline.this_week') };
    if (key === startOfWeek(cur - DAY_MS)) return { key, label: t('timeline.last_week') };
    return { key, label: t('timeline.week_of', { date: fmt(key, { month: 'short', day: 'numeric', year: 'numeric' }) }) };
  }
  if (by === 'month') {
    const key = startOfMonth(at);
    if (key === startOfMonth(now)) return { key, label: t('timeline.this_month') };
    const label = fmt(key, { month: 'long', year: 'numeric' });
    return { key, label: label.charAt(0).toUpperCase() + label.slice(1) };
  }
  const key = startOfDay(at);
  const today = startOfDay(now);
  if (key === today) return { key, label: t('timeline.today') };
  if (key === startOfDay(today - DAY_MS / 2)) return { key, label: t('timeline.yesterday') };
  return { key, label: fmt(key, { month: 'short', day: 'numeric', year: 'numeric' }) };
}

/** The rows of a grouping: the items of its range, newest first, under their groups. */
export function groupItems(items, by, now = Date.now()) {
  const r = RANGES[by] || RANGES.day;
  const from = startOfDay(now - (r.days - 1) * DAY_MS);
  const groups = [];
  let n = 0;
  for (const it of items || []) {
    if (!it || it.at < from) continue;
    if (n >= r.max) break;
    n += 1;
    const g = groupOf(it.at, by, now);
    let last = groups[groups.length - 1];
    if (!last || last.key !== g.key) { last = { ...g, items: [] }; groups.push(last); }
    last.items.push(it);
  }
  return groups;
}

/** One line for an item, in the page's language. */
export function sentence(it) {
  const agent = it.agent ? agentLabel(it.agent) : t('timeline.an_agent');
  const vars = { title: it.title || '', agent, repo: it.repo || '', sha: it.sha || '' };
  if (it.kind === 'task') return t(`timeline.task_${it.verb}`, vars);
  if (it.kind === 'session') return it.verb === 'shell' ? t('timeline.session_shell') : t('timeline.session_agent', { ...vars, title: it.title || it.repo || '' });
  if (it.kind === 'prompt') return t('timeline.prompt', vars);
  if (it.kind === 'commit') return t('timeline.commit', vars);
  if (it.kind === 'sysop') return t(`timeline.sysop_${it.verb}`, vars);
  return it.title || '';
}

// what a row opens: its tab while it is open, else its task
function targetOf(it) {
  if (it.tab && state.terminals.some((x) => x.address === it.tab)) return { tab: it.tab };
  if (it.task) {
    const task = tasksList().find((x) => x && x.id === it.task);
    if (task && task.terminal && state.terminals.some((x) => x.address === task.terminal) && it.kind !== 'task') return { tab: task.terminal };
    if (task) return { task: it.task };
  }
  return null;
}

function go(it) {
  const to = targetOf(it);
  if (!to) return;
  closeTimeline({ focus: false });
  if (to.task) { openOverview('tasks'); openTask(to.task); return; }
  if (isOverviewOpen()) closeOverview({ focus: false });
  if (typeof actions.revealTab === 'function') actions.revealTab(to.tab);
  if (typeof actions.exitSysopFocus === 'function') actions.exitSysopFocus();
  if (state.activeId !== to.tab && typeof actions.connectPty === 'function') actions.connectPty(to.tab);
  if (typeof actions.focusTerminalIfDesktop === 'function') actions.focusTerminalIfDesktop({ user: true });
}

function rowEl(it, by) {
  const when = by === 'day' ? fmt(it.at, { hour: '2-digit', minute: '2-digit' }) : fmt(it.at, { month: 'short', day: 'numeric' });
  const meta = [it.kind !== 'commit' && it.kind !== 'session' ? '' : it.branch, it.repo ? t('timeline.in_repo', { repo: it.repo }) : '', when].filter(Boolean).join(' · ');
  const can = Boolean(targetOf(it));
  return el('li', { class: 'tl-item', 'data-kind': it.kind, 'data-verb': it.verb },
    el(can ? 'button' : 'div', { class: 'tl-row', ...(can ? { type: 'button' } : {}), 'data-id': it.id, onClick: can ? () => go(it) : null },
      el('i', { class: 'tl-dot', 'aria-hidden': 'true' }),
      el('span', { class: 'tl-text', text: sentence(it) }),
      el('span', { class: 'tl-meta', text: meta })));
}

function render() {
  const body = byId('tl-body');
  if (!body) return;
  for (const b of document.querySelectorAll('#timeline [data-range]')) b.setAttribute('aria-pressed', b.dataset.range === range ? 'true' : 'false');
  if (!data) {
    lastKey = '';
    body.replaceChildren(el('div', { class: 'tl-empty' },
      el('p', { class: 'tl-empty-title', text: t(failed ? 'timeline.failed' : 'timeline.loading') }),
      failed ? el('button', { type: 'button', class: 'tl-retry', text: t('timeline.retry'), onClick: () => load() }) : null));
    return;
  }
  const now = Date.now();
  const groups = groupItems(data.items, range, now);
  // the same rows on the same day: nothing to redraw (a poll must not take the focus or the scroll)
  const key = JSON.stringify([range, locale(), startOfDay(now), groups.map((g) => [g.key, g.items.map((i) => i.id)]), state.terminals.map((x) => x.address)]);
  if (key === lastKey) return;
  lastKey = key;
  if (!groups.length) {
    body.replaceChildren(el('div', { class: 'tl-empty' },
      el('p', { class: 'tl-empty-title', text: t('timeline.empty') }),
      el('p', { class: 'tl-empty-sub', text: t('timeline.empty_sub') })));
    return;
  }
  const focused = document.activeElement && body.contains(document.activeElement) ? document.activeElement.dataset.id : '';
  body.replaceChildren(...groups.map((g) => el('section', { class: 'tl-group' },
    el('h3', { class: 'tl-group-head' }, el('i', { class: 'tl-dot', 'aria-hidden': 'true' }), el('span', { text: g.label })),
    el('ol', { class: 'tl-items' }, ...g.items.map((it) => rowEl(it, range))))),
  range !== 'month' ? el('p', { class: 'tl-more', text: t('timeline.more') }) : null);
  if (focused) [...body.querySelectorAll('[data-id]')].find((n) => n.dataset.id === focused)?.focus({ preventScroll: true });
}

async function load() {
  if (loading) return;
  loading = true;
  if (!data) { failed = false; render(); }
  try {
    const r = await boxFetch('/api/timeline', { cache: 'no-store' });
    const d = r.ok ? await r.json() : null;
    if (d && Array.isArray(d.items)) { data = d; failed = false; } else if (!data) failed = true;
  } catch (_) {
    if (!data) failed = true;
  }
  loading = false;
  if (open) render();
}

function mark() {
  for (const b of document.querySelectorAll('[data-open-timeline]')) {
    b.classList.toggle('active', open);
    b.setAttribute('aria-pressed', open ? 'true' : 'false');
  }
}

export const isTimelineOpen = () => open;

export function openTimeline() {
  const sec = byId('timeline');
  if (!sec || open) return;
  const a = document.activeElement;
  returnTo = a && a !== document.body && !(a.classList && a.classList.contains('xterm-helper-textarea')) ? a : null;
  if (isOverviewOpen()) closeOverview({ focus: false });
  if (typeof actions.setMobileSessions === 'function' && byId('app')?.dataset.mobileSessions === '1') { actions.setMobileSessions(false); returnTo = null; }
  open = true;
  sec.hidden = false;
  const term = byId('terminal');
  if (term) term.inert = true;
  mark();
  render();
  load();
  timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
  sec.querySelector(`[data-range="${range}"]`)?.focus({ preventScroll: true });
}

export function closeTimeline({ focus = true } = {}) {
  const sec = byId('timeline');
  if (!sec || !open) return;
  open = false;
  sec.hidden = true;
  const term = byId('terminal');
  if (term && !isOverviewOpen()) term.inert = false;
  clearInterval(timer);
  timer = null;
  mark();
  if (!focus) { returnTo = null; return; }
  if (returnTo && returnTo.isConnected) returnTo.focus({ preventScroll: true });
  else if (typeof actions.focusTerminalIfDesktop === 'function') actions.focusTerminalIfDesktop();
  returnTo = null;
}

export function toggleTimeline() {
  if (open) closeTimeline(); else openTimeline();
}

export function initTimeline() {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  const sec = byId('timeline');
  if (!sec) return;
  actions.openTimeline = openTimeline;
  for (const b of document.querySelectorAll('[data-open-timeline]')) b.addEventListener('click', () => toggleTimeline());
  for (const b of sec.querySelectorAll('[data-range]')) {
    b.addEventListener('click', () => {
      range = RANGES[b.dataset.range] ? b.dataset.range : 'day';
      try { localStorage.setItem('swarmbox.timeline.range', range); } catch (_) { /* a private window */ }
      render();
      byId('tl-body').scrollTop = 0;
    });
  }
  try { const kept = localStorage.getItem('swarmbox.timeline.range'); if (RANGES[kept]) range = kept; } catch (_) { /* a private window */ }
  byId('tl-close')?.addEventListener('click', () => closeTimeline());
  sec.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTimeline(); return; }
    // ↑ ↓ between the rows
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...sec.querySelectorAll('button.tl-row')];
    const i = rows.indexOf(document.activeElement);
    if (i < 0 && e.key === 'ArrowUp') return;
    const next = rows[i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) { e.preventDefault(); next.focus({ preventScroll: true }); scrollWithin(document.getElementById('timeline'), next); }
  });
  // going elsewhere closes it: a tab picked in the sidebar or the top bar, the Overview, a new tab
  document.addEventListener('click', (e) => {
    if (!open || !e.target.closest) return;
    if (e.target.closest('.sidebar [data-row-for], #topbar-tabs [data-row-for], [data-open-overview], #btn-new-shell, .ms-row')) closeTimeline({ focus: false });
  }, true);
}
