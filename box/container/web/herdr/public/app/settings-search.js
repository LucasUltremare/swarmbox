// The search of Settings: a field at the top of the nav (a magnifier that moves while it looks), and its results in place of the
// section while a query is on. It knows every setting by the same words its row prints (app/settings-index.js), in the interface
// language and in English, plus what the box only knows as it runs: the sections, the themes, the agents, the keyboard shortcuts,
// the installed packages. A result jumps to its row (settings.js revealSetting), which is marked for a moment.
//
// Keys: Ctrl/Cmd+K or "/" focus the field while Settings is open (app.js), ↑/↓ walk the results, Enter opens one, Esc clears the query
// (and only closes Settings when there is none).

import { state, dom, registerActions, applyAgentColor } from './state.js';
import { t, tIn, DEFAULT_LOCALE } from './i18n.js';
import { el } from './dom.js';
import { fuzzyMatch } from './palette-match.js';
import { SECTION_META, goToSection, revealSetting, renderSettingsBody, setSettingsSearchView } from './settings.js';
import { SETTINGS_INDEX, SECTION_WORDS } from './settings-index.js';
import { THEMES, THEME_KEYS } from './themes.js';
import { SHORTCUTS, formatShortcut, formatChord } from './shortcuts.js';
import { pixelIconHtml } from './icons.js';
import { scrollWithin } from './ui-chrome.js';

const MAX_RESULTS = 30;
let query = '';
let results = [];
let active = 0;
let timer = null;
let lensTimer = null;
let inputEl = null;
let boxEl = null;

const fold = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const sectionOrder = () => (dom.settingsNavEl ? [...dom.settingsNavEl.querySelectorAll('.snav-item[data-section]')].map((b) => b.dataset.section) : Object.keys(SECTION_META));
const sectionTitle = (section) => (SECTION_META[section] ? SECTION_META[section].title : section);

// Everything that can be found now: { section, title, desc, key, words, anchor, kind, agent, keys }
function entries() {
  const out = [];
  for (const section of Object.keys(SECTION_META)) {
    const extra = SECTION_WORDS[section] ? `${t(SECTION_WORDS[section])} ${tIn(DEFAULT_LOCALE, SECTION_WORDS[section])}` : '';
    out.push({ section, title: SECTION_META[section].title, desc: SECTION_META[section].sub, words: extra, kind: 'section' });
  }
  for (const [section, titleKey, descKey, key, anchor] of SETTINGS_INDEX) {
    const title = t(titleKey);
    out.push({
      section, title, desc: descKey ? t(descKey) : '', key: key || '',
      words: `${tIn(DEFAULT_LOCALE, titleKey)} ${key || ''}`,
      anchor: anchor || (key ? key.toLowerCase() : ''), kind: 'setting',
    });
  }
  for (const key of THEME_KEYS) {
    const th = THEMES[key];
    if (!th) continue;
    const name = (th.labelKey && t(th.labelKey)) || th.label || key;
    out.push({ section: 'appearance', title: name, desc: t('settings.search_theme'), words: `${th.label || ''} ${key} ${t('settings.kw_appearance')}`, kind: 'setting' });
  }
  for (const a of state.agentReg.list) {
    out.push({
      section: 'agents', title: a.label || a.id, desc: t('settings.search_agent'), key: a.id,
      words: `${a.id} ${a.addon || ''} ${(a.aliases || []).join(' ')}`, anchor: `addon-${a.addon || a.id}`, kind: 'agent', agent: a.id,
    });
  }
  for (const sc of SHORTCUTS) {
    out.push({ section: 'shortcuts', title: t(sc.label), desc: '', words: tIn(DEFAULT_LOCALE, sc.label), anchor: `kbd-${sc.id}`, kind: 'shortcut', keys: formatShortcut(sc.id) });
  }
  const pkgs = state.packages && Array.isArray(state.packages.packages) ? state.packages.packages : [];
  for (const p of pkgs) {
    out.push({ section: 'packages', title: p.attr, desc: p.description || t('settings.packages_installed'), words: '', key: p.version || '', kind: 'setting' });
  }
  return out;
}

// One part of the query against one entry: the title counts most (its letters in order, as the command palette matches), then a word
// of the key, the other words or the description that starts with the part, then the part anywhere in those. 0: no match.
function scorePart(part, e, marks) {
  const p = fold(part);
  const inTitle = fuzzyMatch(part, e.title);
  // letters scattered over a long title are noise: the title only counts when the match is tight
  const tight = inTitle && (fold(e.title).includes(p) || inTitle.score >= p.length * 6);
  let best = 0;
  if (tight) {
    best = inTitle.score * 2 + (fold(e.title).startsWith(p) ? 12 : 0);
    inTitle.indices.forEach((i) => marks.add(i));
  }
  const rest = fold(`${e.key || ''} ${e.words || ''}`);
  const desc = fold(e.desc);
  const starts = (text) => text.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(p));
  let other = 0;
  if (p.length >= 2) {
    if (starts(rest)) other = 9 + p.length;
    else if (starts(desc)) other = 6 + p.length;
    else if (p.length >= 3 && (rest.includes(p) || desc.includes(p))) other = 3 + p.length;
  }
  return Math.max(best, other);
}

export function searchSettings(text) {
  const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  const order = sectionOrder();
  const seen = new Set();
  const found = [];
  for (const e of entries()) {
    const marks = new Set();
    let score = 0;
    let ok = true;
    for (const part of parts) {
      const s = scorePart(part, e, marks);
      if (!s) { ok = false; break; }
      score += s;
    }
    if (!ok) continue;
    const id = `${e.section}|${fold(e.title)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (e.kind === 'section') score += 4;
    found.push({ ...e, score, indices: [...marks].sort((a, b) => a - b) });
  }
  found.sort((a, b) => b.score - a.score);
  const top = found.slice(0, MAX_RESULTS);
  // shown by section, in the nav's order; the best section first would move the groups at each key
  top.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section) || b.score - a.score);
  return top;
}

function marked(text, indices) {
  const span = el('span', { class: 'sr-title' });
  const set = new Set(indices);
  let run = '';
  let on = false;
  const flush = () => {
    if (!run) return;
    span.appendChild(on ? el('mark', { text: run }) : document.createTextNode(run));
    run = '';
  };
  [...String(text)].forEach((ch, i) => {
    const hit = set.has(i);
    if (hit !== on) { flush(); on = hit; }
    run += ch;
  });
  flush();
  return span;
}

function open(r) {
  const section = r.section;
  const target = r.kind === 'section' ? null : { anchor: r.anchor || '', title: r.title };
  clear({ render: false });
  if (target) revealSetting(section, target);
  else goToSection(section);
}

function lens(mode) {
  if (!boxEl) return;
  boxEl.classList.toggle('is-scanning', mode === 'scan');
  boxEl.classList.toggle('is-empty', mode === 'empty');
  boxEl.classList.toggle('has-results', mode === 'found');
  boxEl.classList.toggle('has-query', Boolean(query));
}

function syncNav() {
  if (!dom.settingsNavEl) return;
  const counts = new Map();
  for (const r of results) counts.set(r.section, (counts.get(r.section) || 0) + 1);
  dom.settingsNavEl.classList.toggle('is-searching', Boolean(query));
  for (const btn of dom.settingsNavEl.querySelectorAll('.snav-item[data-section]')) {
    const n = counts.get(btn.dataset.section) || 0;
    // the count is drawn by the style sheet (::after): the button's own words stay its section's name
    if (query && n) btn.dataset.hits = String(n); else delete btn.dataset.hits;
    btn.classList.toggle('no-hits', Boolean(query) && !n);
  }
}

function setActive(i, { scroll = true } = {}) {
  if (!results.length) return;
  active = (i + results.length) % results.length;
  const rows = dom.settingsBodyEl ? dom.settingsBodyEl.querySelectorAll('.sr-row') : [];
  rows.forEach((row, n) => {
    row.classList.toggle('active', n === active);
    row.setAttribute('aria-selected', n === active ? 'true' : 'false');
  });
  const cur = rows[active];
  if (inputEl) { if (cur) inputEl.setAttribute('aria-activedescendant', cur.id); else inputEl.removeAttribute('aria-activedescendant'); }
  if (cur && scroll) scrollWithin(dom.settingsBodyEl, cur);
}

// The results, in the body of Settings (settings.js renderSettingsBody calls this first: true = a query is on, the body is ours)
function view(body) {
  if (!query) return false;
  if (dom.settingsTitleEl) dom.settingsTitleEl.textContent = t('settings.search_results');
  if (dom.settingsSubEl) dom.settingsSubEl.textContent = t('settings.search_count', { n: results.length, q: query });
  const ico = document.getElementById('settings-head-ico');
  if (ico && boxEl) { const svg = boxEl.querySelector('svg'); ico.replaceChildren(...(svg ? [svg.cloneNode(true)] : [])); }
  if (dom.settingsNavEl) dom.settingsNavEl.querySelectorAll('.snav-item.active').forEach((b) => { b.classList.remove('active'); b.removeAttribute('aria-current'); });
  if (!results.length) {
    const jump = (section, fill) => () => { const q = query; clear({ render: false }); if (fill) fill(q); goToSection(section); };
    body.appendChild(el('div', { class: 'sr-empty' }, [
      el('div', { class: 'sr-empty-title', text: t('settings.search_none', { q: query }) }),
      el('div', { class: 'sr-empty-sub', text: t('settings.search_none_sub') }),
      el('div', { class: 'sr-empty-actions' }, [
        el('button', { type: 'button', class: 'sbtn-ghost', text: t('settings.search_in_packages', { q: query }), onClick: jump('packages', (q) => { state.packagesQuery = q; }) }),
        el('button', { type: 'button', class: 'sbtn-ghost', text: t('settings.search_in_mcp'), onClick: jump('mcp') }),
      ]),
    ]));
    return true;
  }
  const list = el('div', { class: 'sr-list', role: 'listbox', id: 'settings-results', 'aria-label': t('settings.search_results') });
  let last = '';
  let group = null;
  results.forEach((r, i) => {
    if (r.section !== last) {
      last = r.section;
      list.appendChild(el('div', { class: 'sr-group', role: 'presentation', text: sectionTitle(r.section) }));
      group = el('div', { class: 's-card sr-card', role: 'presentation' });
      list.appendChild(group);
    }
    let lead = null;
    if (r.kind === 'agent') {
      lead = el('span', { class: 'agent-face', 'aria-hidden': 'true' });
      lead.innerHTML = pixelIconHtml(r.agent);
    }
    const right = r.kind === 'shortcut' ? el('kbd', { class: 'sr-kbd', text: r.keys })
      : r.kind === 'section' ? el('span', { class: 'sr-kind', text: t('settings.search_section') })
      : r.key ? el('span', { class: 's-row-key', text: r.key }) : null;
    const row = el('button', {
      type: 'button', class: `sr-row${i === active ? ' active' : ''}`, role: 'option', id: `sr-${i}`, tabindex: '-1',
      'aria-selected': i === active ? 'true' : 'false',
      onClick: () => open(r),
      onMousemove: () => { if (active !== i) setActive(i, { scroll: false }); },
    }, [
      lead,
      el('span', { class: 'sr-text' }, [
        marked(r.title, r.indices),
        r.desc ? el('span', { class: 'sr-desc', text: r.desc }) : null,
      ]),
      right,
      el('span', { class: 'sr-go', 'aria-hidden': 'true', text: '›' }),
    ]);
    if (r.kind === 'agent') applyAgentColor(row, r.agent);
    group.appendChild(row);
  });
  body.appendChild(list);
  return true;
}

function run() {
  results = searchSettings(query);
  active = 0;
  syncNav();
  // the magnifier keeps looking for a moment after the last key, then says what it found
  clearTimeout(lensTimer);
  if (!query) lens('');
  else lensTimer = setTimeout(() => lens(!query ? '' : results.length ? 'found' : 'empty'), 420);
  if (inputEl) inputEl.setAttribute('aria-expanded', query ? 'true' : 'false');
  if (dom.settingsBodyEl) dom.settingsBodyEl.scrollTop = 0;
  // on a phone the results take the section's place (the index stays one tap back)
  const dlg = dom.settingsDialogEl || document.getElementById('settings-dialog');
  if (dlg) dlg.classList.toggle('is-searching', Boolean(query));
  renderSettingsBody();
  if (results.length) setActive(0, { scroll: false });
}

function clear({ render = true } = {}) {
  clearTimeout(timer);
  clearTimeout(lensTimer);
  const had = Boolean(query);
  query = '';
  results = [];
  if (inputEl) { inputEl.value = ''; inputEl.removeAttribute('aria-activedescendant'); inputEl.setAttribute('aria-expanded', 'false'); }
  syncNav();
  lens('');
  const dlg = dom.settingsDialogEl || document.getElementById('settings-dialog');
  if (dlg) dlg.classList.remove('is-searching');
  if (had && render) renderSettingsBody();
}

export function initSettingsSearch() {
  inputEl = document.getElementById('settings-search');
  boxEl = document.getElementById('settings-search-box');
  if (!inputEl || !boxEl) return;
  const kbd = document.getElementById('settings-search-kbd');
  if (kbd) kbd.textContent = formatChord(['Mod', 'K']);
  setSettingsSearchView(view);
  inputEl.addEventListener('input', () => {
    query = inputEl.value.trim();
    clearTimeout(timer);
    if (!query) { clear(); renderSettingsBody(); return; }
    clearTimeout(lensTimer);
    lens('scan');
    timer = setTimeout(run, 70);
  });
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return;
      e.preventDefault();
      setActive(active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      if (timer) { clearTimeout(timer); timer = null; query = inputEl.value.trim(); if (query) run(); }
      if (results[active]) { e.preventDefault(); open(results[active]); }
    }
  });
  // the magnifier peeks once as Settings opens
  if (dom.settingsOverlayEl && typeof MutationObserver === 'function') {
    let was = false;
    new MutationObserver(() => {
      const isOpen = dom.settingsOverlayEl.classList.contains('open');
      if (isOpen && !was) {
        boxEl.classList.remove('is-peeking');
        void boxEl.offsetWidth;
        boxEl.classList.add('is-peeking');
      }
      if (!isOpen && was) clear({ render: false });
      was = isOpen;
    }).observe(dom.settingsOverlayEl, { attributes: true, attributeFilter: ['class'] });
  }
  registerActions({
    focusSettingsSearch: () => { inputEl.focus(); inputEl.select(); },
    clearSettingsSearch: () => clear({ render: false }),
    settingsSearchEscape: () => {
      if (!query && !(inputEl.value && document.activeElement === inputEl)) return false;
      clear();
      inputEl.focus();
      return true;
    },
  });
}
