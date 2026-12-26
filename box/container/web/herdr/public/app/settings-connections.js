// Settings > Connections (connections.mjs, /api/connections): the accounts the box talks to the outside with, in one place.
//
// GitHub: the gh CLI's own sign-in. Connect starts it in the box and the page shows its one-time code and the address
// github.com/login/device; the person opens it in their own browser and types the code there. The page never sees a token (gh keeps
// it in the box) and keeps nothing in the browser. The SSH key of the box is here too, for whoever prefers it.
// Repositories: what the connected account can clone, filtered here, each one cloned into the home with one click.
// Tailscale: the host's (`swarmbox remote tailscale`, docs/tailscale.md); the box shows who may come in and the commands to run there.

import { state } from './state.js';
import { boxFetch } from './box-call.js';
import { t, errorText, relativeTime } from './i18n.js';
import { startJob } from './jobs.js';
import {
  el, copyTextWithFeedback, flashSettingsFeedback, makeBusyBtn, makeGroup, makeSkeleton, renderSettingsBody,
} from './settings.js';
import { followPackagesJob } from './settings-packages.js';

const SHOWN_MAX = 60;
let data = null;         // GET /api/connections
let loadError = '';
let repos = null;        // { repos, more }
let reposError = '';
let reposLoading = false;
let filter = '';
let only = 'all';        // all | missing | private
let pollTimer = null;
let busy = '';           // 'login' | 'logout' | 'gh' while a call is on its way
let logoutArmed = null;
let ghError = '';       // why gh could not be installed: it stays in the card until the next try

const shown = () => state.settingsOpen && state.settingsSection === 'connections';
const rerender = () => { if (shown()) renderSettingsBody(); };

async function call(path, body) {
  const r = await boxFetch(path, {
    method: body === undefined ? 'GET' : 'POST', cache: 'no-store',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(d, t('settings.conn_failed')));
  return d;
}

function flowWaits() {
  const f = data && data.github && data.github.flow;
  return Boolean(f && (f.state === 'starting' || f.state === 'waiting'));
}
function cloning() {
  return Boolean(repos && repos.repos.some((r) => r.clone && r.clone.state === 'cloning'));
}

// while a sign-in waits for the person, or a clone runs, the page reads again every couple of seconds
function schedule() {
  clearTimeout(pollTimer);
  if (!shown() || !(flowWaits() || cloning())) return;
  pollTimer = setTimeout(async () => {
    const wasConnected = Boolean(data && data.github && data.github.connected);
    const wasCloning = cloning();
    await loadConnections({ quiet: true });
    if (wasCloning || (!wasConnected && data && data.github && data.github.connected)) await loadRepos({ quiet: true });
    if (!wasConnected && data && data.github && data.github.connected) flashSettingsFeedback(t('settings.conn_github_done'));
  }, 2000);
}

export async function loadConnections({ quiet = false } = {}) {
  try {
    data = await call('/api/connections');
    loadError = '';
  } catch (err) {
    if (!quiet) loadError = err.message || String(err);
  }
  rerender();
  if (data && data.github && data.github.connected && !repos && !reposLoading) loadRepos();
  schedule();
}

async function loadRepos({ refresh = false, quiet = false } = {}) {
  if (reposLoading) return;
  reposLoading = !quiet;
  if (!quiet) rerender();
  try {
    repos = await call(`/api/connections/github/repos${refresh ? '?refresh=1' : ''}`);
    reposError = '';
  } catch (err) {
    if (!quiet) reposError = err.message || String(err);
  }
  reposLoading = false;
  rerender();
  schedule();
}

async function act(what, path, body = {}) {
  if (busy) return;
  busy = what;
  rerender();
  try {
    await call(path, body);
  } catch (err) {
    flashSettingsFeedback(err.message || String(err), 'warn');
  }
  busy = '';
  if (what === 'logout') repos = null;
  await loadConnections();
}

// gh is a package of the box: the same job Settings > Packages starts
async function installGh() {
  if (busy || state.packagesBusy) return;
  busy = 'gh';
  ghError = '';
  rerender();
  try {
    const s = await startJob('/api/packages/add', { packages: ['gh'] });
    if (s.job) await followPackagesJob({ ...s.job, names: s.job.names || ['gh'] });
    else ghError = errorText(s.error, t('settings.packages_failed'));
  } catch (err) {
    ghError = err.message || t('settings.network_error');
  }
  busy = '';
  await loadConnections();
  // the job's own words (followPackagesJob keeps them for the Packages page) say why it is still missing
  if (data && data.github && !data.github.gh && !ghError) ghError = state.packagesSearchMsg || t('settings.packages_failed');
  rerender();
}

function armLogout() {
  if (logoutArmed) {
    clearTimeout(logoutArmed);
    logoutArmed = null;
    act('logout', '/api/connections/github/logout');
    return;
  }
  logoutArmed = setTimeout(() => { logoutArmed = null; rerender(); }, 4000);
  rerender();
}

async function cloneRepo(name) {
  try {
    await call('/api/connections/github/clone', { repo: name });
  } catch (err) {
    flashSettingsFeedback(err.message || String(err), 'warn');
  }
  await loadRepos({ quiet: true });
}

const mark = (state_) => el('span', { class: 'status-dot', 'data-state': state_ });
const head = (dot, title, desc, right) => el('div', { class: 's-row conn-row' }, [
  el('div', { class: 's-row-info' }, [
    el('div', { class: 's-row-title' }, [mark(dot), el('span', { text: title })]),
    desc ? el('div', { class: 's-row-desc', text: desc }) : null,
  ]),
  right ? el('div', { class: 's-row-actions' }, right) : null,
]);

function renderGithub() {
  const g = data.github;
  const card = el('div', { class: 's-card', 'data-setting': 'conn-github' });
  const flow = g.flow;
  if (!g.gh) {
    const installing = busy === 'gh' || Boolean(state.packagesBusy);
    card.appendChild(head('off', t('settings.conn_gh_missing'), installing && state.packagesProgress ? state.packagesProgress : t('settings.conn_gh_missing_desc'), [
      installing ? makeBusyBtn(t('settings.packages_installing'), 'sbtn-primary')
        : el('button', { type: 'button', class: 'sbtn-primary', id: 'conn-gh-install', text: t('settings.conn_gh_install'), onClick: () => installGh() }),
    ]));
    if (ghError && !installing) card.appendChild(el('div', { class: 's-row' }, [el('div', { class: 's-row-desc', 'data-tone': 'warn', role: 'status', text: ghError })]));
  } else if (g.connected) {
    card.appendChild(head('done', t('settings.conn_github_as', { login: g.login }),
      [g.protocol ? t('settings.conn_github_protocol', { protocol: g.protocol }) : '', g.scopes.length ? t('settings.conn_github_scopes', { scopes: g.scopes.join(', ') }) : '']
        .filter(Boolean).join(' · '), [
        busy === 'logout' ? makeBusyBtn(t('settings.working'))
          : el('button', {
            type: 'button', id: 'conn-github-logout', class: logoutArmed ? 'sbtn-ghost sbtn-danger' : 'sbtn-ghost s-quiet',
            text: logoutArmed ? t('settings.confirm') : t('settings.conn_disconnect'), onClick: () => armLogout(),
          }),
      ]));
  } else if (flow && (flow.state === 'starting' || flow.state === 'waiting')) {
    card.appendChild(head('working', t('settings.conn_github_waiting'), t('settings.conn_github_waiting_desc'), [
      el('button', { type: 'button', class: 'sbtn-ghost', id: 'conn-github-cancel', text: t('settings.conn_cancel'), onClick: () => act('cancel', '/api/connections/github/cancel') }),
    ]));
    card.appendChild(el('div', { class: 's-row conn-device' }, [
      el('div', { class: 'conn-step' }, [
        el('span', { class: 'conn-step-n', text: '1' }),
        el('div', { class: 'conn-step-body' }, [
          el('div', { class: 's-row-desc', text: t('settings.conn_step_copy') }),
          el('div', { class: 'conn-code-line' }, [
            el('code', { class: 'conn-code', 'aria-live': 'polite', text: flow.code || '····-····' }),
            flow.code ? el('button', {
              type: 'button', class: 'sbtn-ghost', id: 'conn-code-copy', text: t('settings.conn_copy_code'),
              onClick: (e) => copyTextWithFeedback(flow.code, e.currentTarget, t('settings.conn_copy_code')),
            }) : null,
          ]),
        ]),
      ]),
      el('div', { class: 'conn-step' }, [
        el('span', { class: 'conn-step-n', text: '2' }),
        el('div', { class: 'conn-step-body' }, [
          el('div', { class: 's-row-desc', text: t('settings.conn_step_open') }),
          el('a', { class: 'sbtn-primary conn-open', href: flow.url, target: '_blank', rel: 'noopener noreferrer', text: t('settings.conn_open_github') }),
        ]),
      ]),
    ]));
  } else {
    const failed = flow && flow.state === 'failed';
    card.appendChild(head(failed ? 'error' : 'off', t('settings.conn_github_off'),
      failed ? t('settings.conn_github_failed', { why: flow.message || '' }) : t('settings.conn_github_off_desc'), [
        busy === 'login' ? makeBusyBtn(t('settings.working'), 'sbtn-primary')
          : el('button', { type: 'button', class: 'sbtn-primary', id: 'conn-github-login', text: t('settings.conn_github_connect'), onClick: () => act('login', '/api/connections/github/login') }),
      ]));
  }
  // the SSH key of the box: the other way git signs in
  const key = data.ssh && data.ssh.pubkey;
  const sshCard = el('details', { class: 's-adv', 'data-setting': 'conn-ssh' }, [
    el('summary', { class: 's-adv-summary' }, [el('span', { class: 's-adv-title', text: t('settings.ssh_identity') })]),
    el('div', { class: 's-adv-body' }, [el('div', { class: 's-card' }, [
      el('div', { class: 's-row s-row-col' }, [
        el('div', { class: 's-row-desc', text: key ? t('settings.ssh_key_desc') : t('settings.ssh_no_key') }),
        key ? el('pre', { class: 'code-box', text: key }) : null,
        key ? el('div', { class: 's-row-actions' }, [el('button', {
          type: 'button', class: 'sbtn-ghost', text: t('settings.ssh_copy_key'),
          onClick: (e) => copyTextWithFeedback(key, e.currentTarget, t('settings.ssh_copy_key')),
        })]) : null,
      ]),
    ])]),
  ]);
  const frag = document.createDocumentFragment();
  frag.appendChild(makeGroup('GitHub', el('span', { class: `s-badge ${g.connected ? 'ok' : 'muted'}`, text: g.connected ? t('settings.conn_on') : t('settings.conn_off') }), card));
  frag.appendChild(sshCard);
  return frag;
}

function repoMatches(r) {
  if (only === 'missing' && r.cloned) return false;
  if (only === 'private' && !r.private) return false;
  const q = filter.trim().toLowerCase();
  return !q || q.split(/\s+/).every((p) => `${r.full_name} ${r.description} ${r.language}`.toLowerCase().includes(p));
}

function renderRepos() {
  const g = data.github;
  const card = el('div', { class: 's-card', 'data-setting': 'conn-repos' });
  if (!g.connected) {
    card.appendChild(el('div', { class: 's-row conn-empty' }, [
      el('div', { class: 's-row-desc', text: t('settings.conn_repos_need') }),
    ]));
    return makeGroup(t('settings.conn_repos'), null, card);
  }
  const chip = (id, label) => el('button', {
    type: 'button', class: `pkg-chip${only === id ? ' active' : ''}`, role: 'radio', 'aria-checked': only === id ? 'true' : 'false', text: label,
    onClick: () => { only = id; rerender(); },
  });
  card.appendChild(el('div', { class: 's-row s-row-col' }, [
    el('div', { class: 's-search-bar' }, [
      el('input', {
        id: 'conn-repos-filter', class: 's-input wide', type: 'search', value: filter, placeholder: t('settings.conn_repos_filter'),
        'aria-label': t('settings.conn_repos_filter'), onInput: (e) => { filter = e.target.value; rerender(); },
      }),
      el('div', { class: 's-search-bar-actions' }, [
        reposLoading ? makeBusyBtn(t('settings.conn_repos_reading'))
          : el('button', { type: 'button', class: 'sbtn-ghost', text: t('settings.conn_repos_refresh'), onClick: () => loadRepos({ refresh: true }) }),
      ]),
    ]),
    el('div', { class: 'pkg-chips', role: 'radiogroup', 'aria-label': t('settings.conn_repos') }, [
      chip('all', t('settings.pkg_cat_all')), chip('missing', t('settings.conn_repos_missing')), chip('private', t('settings.conn_repos_private')),
    ]),
  ]));
  if (reposError) {
    card.appendChild(el('div', { class: 's-row' }, [el('div', { class: 's-row-desc', 'data-tone': 'warn', text: reposError })]));
  } else if (!repos) {
    card.appendChild(el('div', { class: 's-row' }, [el('div', { class: 's-row-desc job-progress', text: t('settings.conn_repos_reading') })]));
  } else {
    const list = repos.repos.filter(repoMatches);
    if (!list.length) card.appendChild(el('div', { class: 's-row' }, [el('div', { class: 's-row-desc', text: repos.repos.length ? t('settings.conn_repos_no_match') : t('settings.conn_repos_none') })]));
    const dest = (data.clone_root || '').replace(/^\/home\/[^/]+/, '~');
    for (const r of list.slice(0, SHOWN_MAX)) {
      const job = r.clone;
      const isCloning = job && job.state === 'cloning';
      const when = r.pushed_at ? relativeTime(Date.parse(r.pushed_at) / 1000) : '';
      const sub = job && job.state === 'failed' ? t('settings.conn_clone_failed', { why: job.message })
        : [r.description, r.language, when ? t('settings.conn_repo_updated', { when }) : ''].filter(Boolean).join(' · ');
      card.appendChild(el('div', { class: `s-row conn-repo${isCloning ? ' is-working' : ''}`, 'data-repo': r.full_name }, [
        el('div', { class: 's-row-info' }, [
          el('div', { class: 's-row-title' }, [
            el('span', { class: 'addon-name', text: r.full_name }),
            r.private ? el('span', { class: 's-badge muted', text: t('settings.conn_badge_private') }) : null,
            r.fork ? el('span', { class: 's-badge muted', text: t('settings.conn_badge_fork') }) : null,
            r.archived ? el('span', { class: 's-badge warn', text: t('settings.conn_badge_archived') }) : null,
          ]),
          sub ? el('div', { class: 's-row-desc', 'data-tone': job && job.state === 'failed' ? 'warn' : null, text: sub }) : null,
        ]),
        el('div', { class: 'addon-actions' }, [
          r.cloned ? el('span', { class: 's-badge ok', title: r.cloned, text: t('settings.conn_in_box') })
            : isCloning ? makeBusyBtn(t('settings.conn_cloning'))
              : el('button', {
                type: 'button', class: 'sbtn-ghost', text: t('settings.conn_clone'), title: t('settings.conn_clone_title', { path: `${dest}/${r.full_name.split('/')[1]}` }),
                'aria-label': t('settings.conn_clone_named', { name: r.full_name }), onClick: () => cloneRepo(r.full_name),
              }),
        ]),
      ]));
    }
    if (list.length > SHOWN_MAX || repos.more) {
      card.appendChild(el('div', { class: 's-row' }, [el('div', { class: 's-row-desc', text: t('settings.conn_repos_more', { shown: Math.min(list.length, SHOWN_MAX), total: list.length }) })]));
    }
  }
  return makeGroup(t('settings.conn_repos'), repos ? el('span', { class: 's-badge muted', text: `${repos.repos.length}` }) : null, card);
}

function renderTailscale() {
  const ts = data.tailscale || {};
  const card = el('div', { class: 's-card', 'data-setting': 'conn-tailscale' });
  const desc = ts.on ? t('settings.conn_ts_allow', { who: ts.allow.join(', ') }) : t('settings.conn_ts_off_desc');
  card.appendChild(head(ts.on ? 'done' : 'off', ts.on ? t('settings.conn_ts_on') : t('settings.conn_ts_off'), desc));
  if (ts.via === 'tailscale') {
    card.appendChild(el('div', { class: 's-row' }, [
      el('div', { class: 's-row-info' }, [
        el('div', { class: 's-row-title', text: t('settings.conn_ts_you', { login: ts.login || '?' }) }),
        ts.address ? el('div', { class: 's-row-desc', text: ts.address }) : null,
      ]),
      ts.address ? el('button', { type: 'button', class: 'sbtn-ghost', text: t('settings.conn_copy_address'), onClick: (e) => copyTextWithFeedback(ts.address, e.currentTarget, t('settings.conn_copy_address')) }) : null,
    ]));
  }
  // connecting, allowing somebody and turning it off are the host's commands: shown to be copied, since the box cannot run them
  const cmd = (line, what) => el('div', { class: 's-row conn-cmd' }, [
    el('div', { class: 's-row-info' }, [
      el('div', { class: 's-row-desc', text: what }),
      el('code', { class: 'conn-cmd-line', text: line }),
    ]),
    el('button', { type: 'button', class: 'sbtn-ghost', text: t('settings.conn_copy'), onClick: (e) => copyTextWithFeedback(line, e.currentTarget, t('settings.conn_copy')) }),
  ]);
  card.appendChild(el('div', { class: 's-row' }, [el('div', { class: 's-row-desc', text: t('settings.conn_ts_host_note') })]));
  card.appendChild(cmd('swarmbox remote tailscale', ts.on ? t('settings.conn_ts_cmd_again') : t('settings.conn_ts_cmd_on')));
  card.appendChild(cmd('swarmbox remote tailscale --allow EMAIL', t('settings.conn_ts_cmd_allow')));
  card.appendChild(cmd('swarmbox remote tailscale --status', t('settings.conn_ts_cmd_status')));
  if (ts.on) card.appendChild(cmd('swarmbox remote tailscale --off', t('settings.conn_ts_cmd_off')));
  return makeGroup('Tailscale', el('span', { class: `s-badge ${ts.on ? 'ok' : 'muted'}`, text: ts.on ? t('settings.conn_on') : t('settings.conn_off') }), card);
}

export function renderConnectionsSection() {
  if (!data) {
    if (loadError) {
      return el('div', { class: 's-note', 'data-tone': 'error' }, [
        el('span', { class: 'status-dot', 'data-state': 'error' }),
        el('span', { text: loadError }),
        el('button', { type: 'button', class: 'sbtn-ghost', text: t('settings.retry'), onClick: () => loadConnections() }),
      ]);
    }
    return makeSkeleton(t('settings.conn_reading'), [1, 2, 3]);
  }
  const frag = document.createDocumentFragment();
  frag.appendChild(renderGithub());
  frag.appendChild(renderRepos());
  frag.appendChild(renderTailscale());
  return frag;
}
