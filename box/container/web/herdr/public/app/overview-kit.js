// What the Overview's two views share (overview.js, tasks.js): how long ago, what a blocked agent asks, and its Allow / Deny.
//
// Allow and Deny press the keys the agent itself declares (POST /api/tabs/<address>/answer). An agent that declares none answers
// 409 no_answer_keys: the buttons give way to "Open terminal", never to a guess. One answer per dialog: the buttons are off while
// the answer is on its way, for ANSWER_LOCK_MS after it whatever comes next (the second press of a double click must not answer the
// agent's next dialog), and until the dialog changes or ANSWER_RETRY_MS pass (the keys may not have reached it).

import { state } from './state.js';
import { t, errorText } from './i18n.js';
import { el } from './dom.js';
import { cleanStatusText, tabState } from './icons.js';

export const ANSWER_LOCK_MS = 1200;
export const ANSWER_RETRY_MS = 6000;

// ago(ms) -> how long ago, short ("now", "4m", "2h", "3d"); '' when the time is not known
export function ago(ms, now = Date.now()) {
  const at = Number(ms) || 0;
  if (at <= 0) return '';
  const m = Math.floor((now - at) / 60000);
  if (m < 1) return t('tabs.ago_now');
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}

export const tabByAddress = (address) => (address ? state.terminals.find((x) => x.address === address) || null : null);

// dialogQuestion(tab) -> what a blocked agent asks, when it says so (its status message, else its dialog's title); '' when unknown
export function dialogQuestion(tab) {
  if (!tab) return '';
  const dlg = state.sentinel && state.sentinel.dialogs ? state.sentinel.dialogs[tab.address] : null;
  return cleanStatusText(tab.status && tab.status.msg) || cleanStatusText(dlg && dlg.title) || '';
}

const answers = new Map(); // address -> { busy, lockedUntil, sentKey, sentAt, noKeys, error }
let onAnswerChange = () => {};

export function setAnswerListener(fn) {
  onAnswerChange = typeof fn === 'function' ? fn : () => {};
}

const dialogKey = (tab) => JSON.stringify([Number(tab && tab.status_ms) || 0, dialogQuestion(tab)]);

// answerView(tab, now) -> what the buttons of a blocked tab show: { off, sent, noKeys, error }
export function answerView(tab, now = Date.now()) {
  const a = (tab && answers.get(tab.address)) || {};
  const sent = Boolean(a.sentKey) && a.sentKey === dialogKey(tab) && now - a.sentAt < ANSWER_RETRY_MS;
  const locked = Number(a.lockedUntil) > now;
  return { off: Boolean(a.busy) || sent || locked, sent: sent || (locked && Boolean(a.sentKey)), noKeys: Boolean(a.noKeys), error: a.error || '' };
}

// forgetAnswers(): drop what is kept of the tabs that are gone or no longer wait on a dialog
export function forgetAnswers() {
  for (const address of [...answers.keys()]) {
    const tab = tabByAddress(address);
    if (!tab || tabState(tab) !== 'blocked') answers.delete(address);
  }
}

// answerDialog(address, decision): 'allow' or 'deny' to the dialog of a blocked tab, once
export async function answerDialog(address, decision, fetchFn = fetch) {
  const tab = tabByAddress(address);
  if (!tab || (decision !== 'allow' && decision !== 'deny')) return;
  if (tabState(tab) !== 'blocked' || answerView(tab).off) return;
  const key = dialogKey(tab);
  answers.set(address, { busy: true });
  onAnswerChange();
  let next;
  try {
    const r = await fetchFn(`/api/tabs/${encodeURIComponent(address)}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    const d = (await r.json().catch(() => null)) || {};
    if (r.ok) next = { sentKey: key, sentAt: Date.now(), lockedUntil: Date.now() + ANSWER_LOCK_MS };
    else if (r.status === 409 && d.error === 'no_answer_keys') next = { noKeys: true };
    else next = { error: errorText(d, t('overview.answer_failed')) };
  } catch (_) {
    next = { error: t('overview.answer_failed') };
  }
  answers.set(address, next);
  onAnswerChange();
  if (next.sentKey) {
    // the buttons come back by themselves: after the lock when the agent asks something else, after the retry time otherwise
    for (const ms of [ANSWER_LOCK_MS, ANSWER_RETRY_MS]) setTimeout(onAnswerChange, ms + 30);
  }
}

// answerControls(tab, { name, openTerminal }) -> Allow and Deny for a blocked tab, or "Open terminal" when its agent does not say
// how its dialog is answered. name: the agent's title, for the buttons' labels.
export function answerControls(tab, { name = '', openTerminal = null } = {}) {
  const a = answerView(tab);
  const wrap = el('div', { class: 'ov-answer', 'data-answer-for': tab.address });
  const open = () => { if (typeof openTerminal === 'function') openTerminal(tab.address); };
  if (a.noKeys) {
    wrap.append(
      el('p', { class: 'ov-note', text: t('overview.no_answer_keys') }),
      el('div', { class: 'ov-actions' },
        el('button', { type: 'button', class: 'ov-btn', 'data-act': 'open', onclick: open, text: t('overview.open_terminal') })),
    );
    return wrap;
  }
  const btn = (decision, cls, label, aria) => el('button', {
    type: 'button',
    class: cls,
    'data-act': decision,
    disabled: a.off ? '' : null,
    'aria-label': aria,
    onclick: () => answerDialog(tab.address, decision),
    text: label,
  });
  wrap.append(el('div', { class: 'ov-actions' },
    btn('allow', 'ov-btn ov-btn-primary', t('page.allow'), t('overview.allow_for', { name })),
    btn('deny', 'ov-btn', t('overview.deny'), t('overview.deny_for', { name })),
    el('button', { type: 'button', class: 'ov-btn ov-btn-quiet', 'data-act': 'open', onclick: open, text: t('overview.open_terminal') }),
  ));
  if (a.sent) wrap.append(el('p', { class: 'ov-note', role: 'status', text: t('overview.answer_sent') }));
  if (a.error) wrap.append(el('p', { class: 'ov-error', role: 'alert', text: a.error }));
  return wrap;
}

// focusKeyOf / restoreFocusIn: a view drawn again keeps the focus on the control that had it (by its data-fk), and its scroll
export function focusKeyOf(root) {
  const a = typeof document !== 'undefined' ? document.activeElement : null;
  if (!a || !root || !root.contains(a)) return '';
  const own = a.closest('[data-fk]');
  if (!own) return '';
  const act = a.dataset && a.dataset.act ? a.dataset.act : '';
  return JSON.stringify([own.dataset.fk, act]);
}

export function restoreFocusIn(root, key) {
  if (!key || !root) return;
  let fk = '';
  let act = '';
  try { [fk, act] = JSON.parse(key); } catch (_) { return; }
  const own = [...root.querySelectorAll('[data-fk]')].find((n) => n.dataset.fk === fk);
  if (!own) return;
  const target = (act && [...own.querySelectorAll('[data-act]')].find((n) => n.dataset.act === act && !n.disabled)) || own.querySelector('[data-main]') || own;
  if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
}
