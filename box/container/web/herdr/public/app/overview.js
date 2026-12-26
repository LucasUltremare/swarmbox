// The Overview: every agent of the box as a card, and the task queue (tasks.js), over the centre stage in place of the terminal.
//
// It opens from the sidebar's Overview button (the status bar's and the sessions sheet's on a phone), Alt+O and the command palette;
// Esc, its close button, opening a card or switching tab closes it. The terminal under it stays mounted and keeps its size: the
// Overview is laid over the terminal's own box (its height is measured, never the terminal's changed), so no agent redraws its
// screen (docs/web-terminal.md, "Terminal sizes").
//
// Agents: the ones that wait on the user come first and stand out; chips filter by what an agent does (all, waiting for you, working,
// done, idle) and a switch groups the cards by repository. A card says who (the sprite, the title, the agent), where (repository,
// branch), what (what it asks, what it is doing, its last answer, the last prompt) and since when; a press opens its tab. An agent
// blocked on its own dialog gets Allow and Deny on its card (overview-kit.js). The state of a card is the sidebar's: tabState,
// tabStuck and agentAxis, never derived again here.
//
// The buttons that open it carry a badge: what waits on the user (the agents that ask, the tasks to review).

import { state, actions, agentLabel, applyAgentColor } from './state.js';
import { boxFetch } from './box-call.js';
import { tabState, tabStuck, tabTitleParts, tabAgentKind, tabSubtitle, makeMiniPixelIcon, REPO_GROUP_ACCENTS, ICO_BRANCH_SVG, ICO_FOLDER_SVG, ICO_CLOCK_SVG } from './icons.js';
import { agentAxis, AGENT_GLYPH } from './card-status.js';
import { orderTabs, repoGroupInfo, accentOf, isQuiet } from './sidebar-order.js';
import { t } from './i18n.js';
import { el } from './dom.js';
import { ago, dialogQuestion, answerControls, answerView, setAnswerListener, forgetAnswers, focusKeyOf, restoreFocusIn } from './overview-kit.js';
import { initTasks, renderTasks, tasksEscape, tasksWaiting, tasksSupported, tasksList, noteTasks, focusTasks } from './tasks.js';

export const FILTERS = ['all', 'waiting', 'working', 'done', 'idle'];
const AXIS_RANK = { blocked: 0, error: 1, stuck: 2, working: 3, starting: 4, done: 5, idle: 6 };
const TICK_MS = 30000;
const GROUPED_KEY = 'swarmbox.overview.grouped';

// ---- pure parts ------------------------------------------------------------------------------------------------------------------------

// bucketOf(axis) -> the filter chip an agent counts under
export function bucketOf(axis) {
  if (axis === 'blocked' || axis === 'error') return 'waiting';
  if (axis === 'working' || axis === 'starting' || axis === 'stuck') return 'working';
  return axis === 'done' ? 'done' : 'idle';
}

// sortCards(cards) -> what waits on the user first, then what works, then what is done or idle; the sidebar's order inside each
export function sortCards(cards) {
  return cards.map((c, i) => [c, i]).sort((a, b) => (AXIS_RANK[a[0].axis] - AXIS_RANK[b[0].axis]) || (a[1] - b[1])).map(([c]) => c);
}

export function countBuckets(cards) {
  const n = { all: cards.length, waiting: 0, working: 0, done: 0, idle: 0 };
  for (const c of cards) n[c.bucket] += 1;
  return n;
}

const firstLine = (text) => String(text || '').split('\n').find((l) => l.trim()) || '';

function axisOf(tab) {
  const stackLoad = (state.stackLoading && state.stackLoading[tab.address]) || null;
  const ctx = typeof actions.ctxSessionFor === 'function' ? actions.ctxSessionFor(tab) : null;
  return agentAxis(tabState(tab), { stuck: Boolean(tabStuck(tab)), starting: Boolean(stackLoad || (ctx && ctx.waiting)) });
}

function sinceOf(tab, axis) {
  if (axis === 'stuck') {
    const s = tabStuck(tab);
    if (s) return s.since_ms;
    const st = state.sentinel && state.sentinel.stalled && state.sentinel.stalled[tab.address];
    if (st && typeof st.since === 'number') return st.since * 1000;
  }
  return Number(tab.status_ms) || 0;
}

// agentCards() -> what each agent tab's card says, in the sidebar's order
export function agentCards() {
  const tasksByTab = new Map(tasksList().filter((x) => x && x.terminal).map((x) => [x.terminal, x]));
  const out = [];
  for (const tab of orderTabs(state.terminals, state.layout, (x) => Boolean(tabAgentKind(x)))) {
    const kind = tabAgentKind(tab);
    if (!kind) continue;
    const axis = axisOf(tab);
    const group = repoGroupInfo(tab);
    const labels = tab.labels || {};
    const reply = isQuiet(axis) && state.replies ? state.replies[tab.address] : null;
    const prompt = state.prompts ? state.prompts[tab.address] : null;
    out.push({
      address: tab.address,
      kind,
      title: tabTitleParts(tab).title,
      agent: agentLabel(kind),
      axis,
      bucket: bucketOf(axis),
      repo: group.name,
      repoKey: group.key,
      isGit: group.isGit,
      accent: accentOf(group.key, REPO_GROUP_ACCENTS, state.layout),
      branch: labels['swarmbox.worktree'] ? (labels['swarmbox.branch'] || 'worktree') : ((tab.repo && tab.repo.branch) || ''),
      since: sinceOf(tab, axis),
      question: axis === 'blocked' ? dialogQuestion(tab) : '',
      line: axis === 'blocked' ? '' : (reply && firstLine(reply.text)) || tabSubtitle(tab),
      isAnswer: Boolean(reply && firstLine(reply.text)),
      prompt: firstLine(prompt && prompt.text),
      task: tasksByTab.has(tab.address),
      answer: axis === 'blocked' ? answerView(tab) : null,
    });
  }
  return out;
}

// waitingCount() -> how many things wait on the user: the agents that ask, the tasks to review, and the tasks that ask whose tab
// is not one of those agents (a tab not listed yet)
export function waitingCount(cards = agentCards()) {
  const asking = new Set(cards.filter((c) => c.axis === 'blocked').map((c) => c.address));
  const w = tasksWaiting();
  return asking.size + w.review + w.asking.filter((addr) => !asking.has(addr)).length;
}

// ---- the surface -----------------------------------------------------------------------------------------------------------------------

const byId = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);
let isOpen = false;
let view = 'agents';
let filter = 'all';
let grouped = false;
let returnTo = null;
let hooks = { newAgent: () => {} };
let sizer = null;
let ticker = 0;
let lastCardsKey = '';
let lastWaiting = -1;
let bound = false;
const firstSnapshot = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

export const isOverviewOpen = () => isOpen;
export const overviewView = () => view;

function announce(text) {
  const live = byId('ov-live');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { live.textContent = text; }, 30);
}

// The Overview takes the box of the last-prompt bar and the terminal, whatever their size is now
function size() {
  const anchor = byId('overview-anchor');
  const wrap = byId('term-wrap');
  const sec = byId('overview');
  if (!anchor || !wrap || !sec) return;
  const h = wrap.getBoundingClientRect().bottom - anchor.getBoundingClientRect().top;
  if (h > 0) sec.style.setProperty('--ov-h', `${Math.round(h)}px`);
}

function markButtons() {
  for (const b of document.querySelectorAll('[data-open-overview]')) {
    b.classList.toggle('active', isOpen);
    b.setAttribute('aria-pressed', isOpen ? 'true' : 'false');
  }
}

function paintBadge(cards) {
  const n = waitingCount(cards);
  if (n === lastWaiting) return;
  lastWaiting = n;
  for (const b of document.querySelectorAll('[data-overview-waiting]')) {
    b.textContent = n > 99 ? '99+' : String(n);
    b.classList.toggle('hidden', n === 0);
    const btn = b.closest('[data-open-overview]');
    if (btn) {
      if (n > 0) btn.setAttribute('aria-label', t('overview.open_waiting', { n }));
      else btn.removeAttribute('aria-label');
    }
  }
}

function paintTabs(cards) {
  const hasTasks = tasksSupported();
  if (!hasTasks && view === 'tasks') view = 'agents';
  const w = tasksWaiting();
  const counts = { agents: cards.length, tasks: w.review + w.asking.length };
  for (const name of ['agents', 'tasks']) {
    const tab = byId(`ov-tab-${name}`);
    const pane = byId(`ov-${name}`);
    if (!tab || !pane) continue;
    const on = view === name;
    tab.classList.toggle('is-on', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
    tab.tabIndex = on ? 0 : -1;
    pane.hidden = !on;
    if (name === 'tasks') tab.hidden = !hasTasks;
    const count = byId(`ov-count-${name}`);
    if (count) {
      count.textContent = counts[name] > 0 ? String(counts[name]) : '';
      count.classList.toggle('hidden', counts[name] === 0);
      if (name === 'tasks') count.title = counts.tasks > 0 ? t('overview.tasks_wait_title', { n: counts.tasks }) : '';
    }
  }
}

export function setOverviewView(name, { focus = false } = {}) {
  view = name === 'tasks' && tasksSupported() ? 'tasks' : 'agents';
  lastCardsKey = '';
  renderOverview();
  if (focus) byId(`ov-tab-${view}`)?.focus({ preventScroll: true });
}

// ---- the agents ------------------------------------------------------------------------------------------------------------------------

// goToTab(address): the tab of a card, and the Overview out of the way
function goToTab(address) {
  if (!address || !state.terminals.some((x) => x.address === address)) return;
  closeOverview({ focus: false });
  if (typeof actions.revealTab === 'function') actions.revealTab(address);
  if (typeof actions.exitSysopFocus === 'function') actions.exitSysopFocus();
  if (state.activeId !== address && typeof actions.connectPty === 'function') actions.connectPty(address);
  if (typeof actions.focusTerminalIfDesktop === 'function') actions.focusTerminalIfDesktop({ user: true });
}

function ico(svg) {
  const s = el('span', { class: 'ov-ico', 'aria-hidden': 'true' });
  s.innerHTML = svg; // one of icons.js's own drawings
  return s;
}

function pill(axis) {
  return el('span', { class: 'ov-pill', 'data-tone': axis },
    el('span', { class: 'ov-pill-glyph', 'aria-hidden': 'true', text: AGENT_GLYPH[axis] || '' }),
    // i18n-keys: blocked error stuck working starting done idle
    el('span', { text: t(`overview.state_${axis}`) }));
}

function cardEl(c) {
  const face = makeMiniPixelIcon(c.kind);
  face.classList.add('ov-face');
  face.setAttribute('aria-hidden', 'true');
  const when = ago(c.since);
  const stateWord = t(`overview.state_${c.axis}`);
  const where = el('span', { class: 'ov-card-where' },
    el('span', { class: 'ov-where-bit' }, ico(ICO_FOLDER_SVG), el('span', { class: 'ov-where-text', text: c.repo })),
    c.branch ? el('span', { class: 'ov-where-bit' }, ico(ICO_BRANCH_SVG), el('span', { class: 'ov-where-text', text: c.branch })) : null,
    when ? el('span', { class: 'ov-where-bit ov-when', title: t('overview.since_title', { state: stateWord, ago: when }) }, ico(ICO_CLOCK_SVG), el('span', { text: when })) : null);
  const main = el('button', {
    type: 'button',
    class: 'ov-card-main',
    'data-main': '',
    'aria-label': t('overview.card_open', { title: c.title, agent: c.agent, state: stateWord, repo: c.repo }),
    onclick: () => goToTab(c.address),
  },
  el('span', { class: 'ov-card-head' },
    face,
    el('span', { class: 'ov-card-names' },
      el('span', { class: 'ov-card-title', text: c.title }),
      el('span', { class: 'ov-card-agent', text: c.task ? `${c.agent} · ${t('overview.card_task')}` : c.agent })),
    pill(c.axis)),
  where,
  c.prompt ? el('span', { class: 'ov-card-prompt' }, el('span', { class: 'ov-prompt-mark', 'aria-hidden': 'true', text: '❯' }), el('span', { class: 'ov-clip', text: c.prompt })) : null,
  c.line ? el('span', { class: 'ov-card-line', 'data-answer': c.isAnswer ? '1' : '0', text: c.line }) : null);
  const card = el('article', { class: 'ov-card', 'data-axis': c.axis, 'data-fk': `card:${c.address}` }, main);
  applyAgentColor(card, c.kind);
  if (c.axis === 'blocked') {
    const tab = state.terminals.find((x) => x.address === c.address);
    card.append(el('p', { class: 'ov-ask', text: c.question || t('overview.asks_unknown') }));
    if (tab) card.append(answerControls(tab, { name: c.title, openTerminal: goToTab }));
  }
  return card;
}

function toolbarEl(counts) {
  const chips = el('div', { class: 'ov-chips', role: 'group', 'aria-label': t('overview.filter_label') }, FILTERS.map((f) => el('button', {
    type: 'button',
    class: f === filter ? 'ov-chip is-on' : 'ov-chip',
    'data-act': `filter:${f}`,
    'data-filter': f,
    'aria-pressed': f === filter ? 'true' : 'false',
    onclick: () => { filter = f; lastCardsKey = ''; renderOverview(); },
  },
  // i18n-keys: all waiting working done idle
  el('span', { text: t(`overview.filter_${f}`) }),
  el('span', { class: 'ov-chip-n', text: String(counts[f]) }))));
  const group = el('button', {
    type: 'button',
    class: grouped ? 'ov-chip ov-chip-toggle is-on' : 'ov-chip ov-chip-toggle',
    'data-act': 'group',
    'aria-pressed': grouped ? 'true' : 'false',
    onclick: () => {
      grouped = !grouped;
      try { localStorage.setItem(GROUPED_KEY, grouped ? '1' : '0'); } catch (_) { /* a private window */ }
      lastCardsKey = '';
      renderOverview();
    },
  }, ico(ICO_FOLDER_SVG), el('span', { text: t('overview.group_by_repo') }));
  return el('div', { class: 'ov-toolbar', 'data-fk': 'toolbar' }, chips, group);
}

function emptyEl(total) {
  if (total === 0) {
    return el('div', { class: 'ov-empty', 'data-fk': 'empty' },
      el('p', { class: 'ov-empty-title', text: t('overview.agents_empty') }),
      el('p', { class: 'ov-empty-sub', text: t('overview.agents_empty_sub') }),
      el('button', { type: 'button', class: 'ov-btn ov-btn-primary', 'data-act': 'new', onclick: () => { closeOverview({ focus: false }); hooks.newAgent(); }, text: t('page.new_agent') }));
  }
  return el('div', { class: 'ov-empty', 'data-fk': 'empty' },
    // i18n-keys: waiting working done idle
    el('p', { class: 'ov-empty-title', text: t(`overview.none_${filter === 'all' ? 'idle' : filter}`) }),
    el('button', { type: 'button', class: 'ov-btn', 'data-act': 'all', onclick: () => { filter = 'all'; lastCardsKey = ''; renderOverview(); }, text: t('overview.show_all') }));
}

function renderAgents(cards) {
  const pane = byId('ov-agents');
  if (!pane) return;
  const key = JSON.stringify([cards, filter, grouped, Math.floor(Date.now() / 60000)]);
  if (key === lastCardsKey && pane.childElementCount > 0) return;
  lastCardsKey = key;
  const focus = focusKeyOf(pane);
  const scroll = pane.scrollTop;
  const shown = sortCards(filter === 'all' ? cards : cards.filter((c) => c.bucket === filter));
  const kids = [toolbarEl(countBuckets(cards))];
  if (!shown.length) {
    kids.push(emptyEl(cards.length));
  } else if (grouped) {
    const groups = new Map();
    for (const c of cards) if (!groups.has(c.repoKey)) groups.set(c.repoKey, []); // the sidebar's order of the repositories
    for (const c of shown) groups.get(c.repoKey).push(c);
    let i = 0;
    for (const list of groups.values()) {
      if (!list.length) continue;
      const hid = `ov-rg-${i += 1}`;
      const dot = el('span', { class: 'ov-group-dot', 'aria-hidden': 'true' });
      if (list[0].accent) dot.style.setProperty('--ov-dot', list[0].accent);
      kids.push(el('section', { class: 'ov-group', 'aria-labelledby': hid },
        el('h3', { class: 'ov-group-h', id: hid }, dot, el('span', { text: list[0].repo }), el('span', { class: 'ov-group-n', text: String(list.length) })),
        el('div', { class: 'ov-grid' }, list.map(cardEl))));
    }
  } else {
    kids.push(el('div', { class: 'ov-grid' }, shown.map(cardEl)));
  }
  pane.replaceChildren(...kids);
  pane.scrollTop = scroll;
  restoreFocusIn(pane, focus);
}

// ---- open, close, draw -----------------------------------------------------------------------------------------------------------------

// renderOverview(): the badge always; the open view when the Overview shows. Called on every change of the tabs or the tasks.
export function renderOverview() {
  if (typeof document === 'undefined') return;
  forgetAnswers();
  const cards = agentCards();
  paintBadge(cards);
  if (!isOpen) return;
  paintTabs(cards);
  if (view === 'tasks') renderTasks();
  else renderAgents(cards);
}

export function openOverview(which = '') {
  const sec = byId('overview');
  const app = byId('app');
  if (!sec || !app) return;
  if (which) view = which === 'tasks' && tasksSupported() ? 'tasks' : 'agents';
  if (!isOpen) {
    const a = document.activeElement;
    returnTo = a && a !== document.body && !(a.classList && a.classList.contains('xterm-helper-textarea')) ? a : null;
    if (typeof actions.exitSysopFocus === 'function') actions.exitSysopFocus();
    if (typeof actions.setMobileSessions === 'function' && app.dataset.mobileSessions === '1') { actions.setMobileSessions(false); returnTo = null; }
    isOpen = true;
    app.dataset.overview = '1';
    sec.hidden = false;
    const term = byId('terminal');
    if (term) term.inert = true; // under the Overview: out of the Tab order, its size untouched
    size();
    if (typeof ResizeObserver !== 'undefined' && !sizer) {
      sizer = new ResizeObserver(size);
      for (const id of ['term-wrap', 'ask-bar']) { const n = byId(id); if (n) sizer.observe(n); }
    }
    window.addEventListener('resize', size);
    ticker = setInterval(renderOverview, TICK_MS);
    markButtons();
  }
  lastCardsKey = '';
  renderOverview();
  if (view === 'tasks' && which === 'tasks' && window.innerWidth > 860) focusTasks();
  else byId(`ov-tab-${view}`)?.focus({ preventScroll: true });
}

export function closeOverview({ focus = true } = {}) {
  if (!isOpen) return;
  const sec = byId('overview');
  const app = byId('app');
  const had = sec && sec.contains(document.activeElement);
  isOpen = false;
  if (app) delete app.dataset.overview;
  if (sec) sec.hidden = true;
  const term = byId('terminal');
  if (term) term.inert = false;
  if (sizer) { sizer.disconnect(); sizer = null; }
  window.removeEventListener('resize', size);
  clearInterval(ticker);
  markButtons();
  const back = returnTo;
  returnTo = null;
  if (!focus) return;
  if (back && back.isConnected && typeof back.focus === 'function' && back.getClientRects().length > 0) back.focus({ preventScroll: true });
  else if (had && typeof actions.focusTerminalIfDesktop === 'function') actions.focusTerminalIfDesktop({ user: true });
}

// toggleOverview(which): the shortcut and the buttons; with a view named, an Overview open on the other view changes view instead
export function toggleOverview(which = '') {
  if (isOpen && (!which || which === view)) closeOverview();
  else openOverview(which);
}

// overviewEscape(): Esc steps back inside the Tasks view first (an armed Discard, the review view), then closes the Overview
export function overviewEscape() {
  if (!isOpen) return false;
  if (view === 'tasks' && tasksEscape()) return true;
  closeOverview();
  return true;
}

// overviewOwnsKey(e): whether a key pressed now is the Overview's: the focus is in it, on a button that opens it, or nowhere
export function overviewOwnsKey(e) {
  if (!isOpen) return false;
  const target = e && e.target;
  const sec = byId('overview');
  if (!target || target === document.body || target === document.documentElement) return true;
  return Boolean((sec && sec.contains(target)) || (target.closest && target.closest('[data-open-overview]')));
}

// tabOpened(opts): a tab was opened here by the user (a card of the sidebar, Alt+1..9, the palette, a new agent): the Overview closes
export function tabOpened(opts = {}) {
  if (isOpen && !(opts && (opts.passive || opts.silent))) closeOverview({ focus: false });
}

// noteOverviewMessage(msg, ws): a message of /ws/events. A snapshot (it lists the terminals) carries the tasks, or the server has no
// queue; a `tasks` message carries them alone. Whether the message was only about the tasks.
export function noteOverviewMessage(msg, ws) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'tasks') {
    if (noteTasks(msg)) renderOverview();
    return true;
  }
  if (Array.isArray(msg.terminals)) {
    const first = Boolean(firstSnapshot && ws && !firstSnapshot.has(ws));
    if (first) firstSnapshot.add(ws);
    noteTasks(msg, first);
  }
  return false;
}

async function loadWhoami() {
  const box = byId('whoami');
  if (!box) return;
  try {
    const r = await boxFetch('/api/whoami', { cache: 'no-store' });
    const d = r.ok ? await r.json() : null;
    if (!d || (d.via !== 'tailscale' && d.via !== 'cloudflare')) return;
    const who = String(d.name || d.login || '').trim();
    if (!who) return;
    state.whoami = d;
    const via = t(d.via === 'tailscale' ? 'overview.via_tailscale' : 'overview.via_cloudflare');
    const mark = byId('whoami-mark');
    if (mark) {
      mark.replaceChildren();
      if (typeof d.picture === 'string' && /^https:\/\//.test(d.picture)) {
        mark.append(el('img', { src: d.picture, alt: '', width: '16', height: '16', referrerpolicy: 'no-referrer', loading: 'lazy' }));
      } else {
        mark.textContent = Array.from(who)[0].toUpperCase();
      }
    }
    const name = byId('whoami-name');
    if (name) name.textContent = who;
    const viaEl = byId('whoami-via');
    if (viaEl) viaEl.textContent = via;
    const login = d.login && d.login !== who ? ` (${d.login})` : '';
    box.title = t('overview.who_title', { who: `${who}${login}`, via });
    box.setAttribute('aria-label', box.title);
    box.classList.remove('hidden');
  } catch (_) { /* nobody to name */ }
}

// The tabs of the Overview: the arrows move between them (a tablist)
function onTabsKeydown(e) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
  const names = tasksSupported() ? ['agents', 'tasks'] : ['agents'];
  const i = names.indexOf(view);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? names.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : names.length - 1)) % names.length;
  e.preventDefault();
  setOverviewView(names[next], { focus: true });
}

export function initOverview(given = {}) {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  hooks = { ...hooks, ...given };
  try { grouped = localStorage.getItem(GROUPED_KEY) === '1'; } catch (_) { grouped = false; }
  for (const b of document.querySelectorAll('[data-open-overview]')) b.addEventListener('click', () => toggleOverview());
  byId('btn-overview-close')?.addEventListener('click', () => closeOverview());
  byId('ov-tab-agents')?.addEventListener('click', () => setOverviewView('agents'));
  byId('ov-tab-tasks')?.addEventListener('click', () => setOverviewView('tasks'));
  document.querySelector('.ov-tabs')?.addEventListener('keydown', onTabsKeydown);
  // a press on a tab's row (the sidebar, the top tabs, the sessions sheet) shows its terminal, the open one too
  for (const id of ['sidebar-agents', 'sidebar-tabs', 'sidebar-parked', 'topbar-tabs', 'sessions-sheet-body']) {
    byId(id)?.addEventListener('click', (e) => {
      const row = e.target && e.target.closest ? e.target.closest('[data-row-for]') : null;
      if (!isOpen || !row || (e.target.closest('button') && e.target.closest('button') !== row)) return;
      setTimeout(() => { if (isOpen && state.activeId === row.dataset.rowFor) closeOverview({ focus: false }); }, 0);
    });
  }
  setAnswerListener(renderOverview);
  initTasks(byId('ov-tasks'), { openTerminal: goToTab, announce, changed: renderOverview });
  loadWhoami();
  renderOverview();
}
