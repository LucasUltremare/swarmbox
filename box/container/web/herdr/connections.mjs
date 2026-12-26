// Settings > Connections: the accounts the box talks to the outside with.
//
// GitHub is the `gh` CLI's own sign-in, in the box: `gh auth login --web` prints a one-time code and the address
// github.com/login/device, the page shows both, and the PERSON signs in there, in their own browser. The token never passes through
// the Studio: gh keeps it in its own config in the box (~/.config/gh), and `gh auth setup-git` makes git use it for https remotes.
// gh is not in the image: it is a package of the box (Settings > Packages, `gh`), found here on the PATH or in the box's own profile.
//
// The repositories are what that account can clone (`gh api user/repos`, the newest first, a few pages), each one marked when a
// project of the box already has it as its origin; cloning is `gh repo clone` into the home, where the projects are found
// (repo-discovery.mjs scans the home two levels deep).
//
// Tailscale is the host's (docs/tailscale.md: `swarmbox remote tailscale` runs on the computer that runs the box), so the box only
// reads what it knows: who may come in (tailscale-access.json) and whether this very request came through it.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HOME } from './hc-client.mjs';
import { readStateJson } from './state-file.mjs';
import { ACCESS_FILE, whoami } from './tailscale-access.mjs';

const GH_DIRS = ['/nix/var/swarmbox/global/bin', path.join(HOME, '.nix-profile', 'bin'), path.join(HOME, '.local', 'bin')];
const HOST = 'github.com';
const DEVICE_URL = 'https://github.com/login/device';
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const LOGIN_TIMEOUT_MS = 15 * 60 * 1000;   // GitHub's device codes last 15 minutes
const REPOS_TTL_MS = 60 * 1000;
const REPO_PAGES = 3;                       // 100 a page

export class ConnectionError extends Error {
  constructor(code, message, status = 409) { super(message); this.code = code; this.status = status; }
}

export function findGh(env = process.env, dirs = GH_DIRS) {
  const all = String(env.PATH || '').split(path.delimiter).filter(Boolean).concat(dirs);
  for (const dir of all) {
    const file = path.join(dir, 'gh');
    try { fs.accessSync(file, fs.constants.X_OK); return file; } catch (_) {}
  }
  return '';
}

function run(file, args, { timeout = 20000, cwd = HOME } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(file, args, { cwd, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { resolve({ code: 127, out: '', err: String(e && e.message) }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, timeout);
    child.stdout.on('data', (d) => { if (out.length < 8 * 1024 * 1024) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 64 * 1024) err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 127, out, err: String(e && e.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code == null ? 1 : code, out, err }); });
  });
}

/** What `gh auth status` says of github.com: { connected, login, scopes, protocol }. */
export function parseAuthStatus(text) {
  const s = String(text || '');
  const login = (s.match(/Logged in to github\.com (?:account|as) (\S+)/) || [])[1] || '';
  const scopes = ((s.match(/Token scopes:\s*(.+)/) || [])[1] || '').split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  const protocol = (s.match(/Git operations protocol:\s*(\S+)/) || [])[1] || '';
  return { connected: Boolean(login), login: login.replace(/[^A-Za-z0-9-]/g, ''), scopes, protocol };
}

/** The one-time code of `gh auth login --web`, from what it printed so far ('' until it shows). */
export function parseDeviceCode(text) {
  return (String(text || '').match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i) || [])[1] || '';
}

/** owner/name of a github.com remote (https or ssh), lower case; '' for any other address. */
export function githubSlug(remote) {
  const m = String(remote || '').trim().match(/github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : '';
}

function originOf(repoPath) {
  try {
    const cfg = fs.readFileSync(path.join(repoPath, '.git', 'config'), 'utf8');
    const m = cfg.match(/\[remote "origin"\][^[]*?url\s*=\s*(.+)/);
    return m ? githubSlug(m[1]) : '';
  } catch (_) { return ''; }
}

export function shapeRepo(r) {
  return {
    full_name: String(r.full_name || ''), description: String(r.description || ''), private: Boolean(r.private), fork: Boolean(r.fork),
    archived: Boolean(r.archived), pushed_at: r.pushed_at || r.updated_at || '', owner: String((r.owner && r.owner.login) || ''),
    language: String(r.language || ''),
  };
}

export function createConnections({ projects = () => [], home = HOME } = {}) {
  let login = null;        // { child, code, url, state: 'starting'|'waiting'|'done'|'failed'|'cancelled', message, started }
  let reposCache = null;   // { at, repos }
  const clones = new Map(); // full_name -> { state: 'cloning'|'done'|'failed', message, path }

  async function githubStatus() {
    const gh = findGh();
    const flow = login ? { state: login.state, code: login.code, url: login.url, message: login.message } : null;
    if (!gh) return { gh: false, connected: false, login: '', scopes: [], protocol: '', flow };
    const r = await run(gh, ['auth', 'status', '--hostname', HOST]);
    return { gh: true, ...parseAuthStatus(`${r.out}\n${r.err}`), flow };
  }

  function tailscaleStatus(req) {
    const { data } = readStateJson(ACCESS_FILE);
    const allow = data && Array.isArray(data.allow) ? data.allow.map((x) => String(x).trim()).filter(Boolean) : [];
    const who = whoami(req);
    const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '').replace(/:\d+$/, '');
    return { on: allow.length > 0, allow, via: who.via, login: who.via === 'tailscale' ? who.login : '', address: /\.ts\.net$/i.test(host) ? `https://${host}` : '' };
  }

  async function status(req) {
    let pubkey = '';
    try { pubkey = fs.readFileSync(path.join(home, '.ssh', 'id_ed25519.pub'), 'utf8').trim(); } catch (_) {}
    return { github: await githubStatus(), ssh: { pubkey }, tailscale: tailscaleStatus(req), clone_root: home, clones: Object.fromEntries(clones) };
  }

  function startLogin() {
    const gh = findGh();
    if (!gh) throw new ConnectionError('gh_missing', 'the gh program is not installed in the box');
    if (login && (login.state === 'starting' || login.state === 'waiting')) return login;
    const flow = { child: null, code: '', url: DEVICE_URL, state: 'starting', message: '', started: Date.now() };
    let text = '';
    // --web: the device flow, with no question asked here; the browser it tries to open does not exist in the box, the person opens
    // the address themselves. BROWSER=false keeps gh from waiting on one.
    const child = spawn(gh, ['auth', 'login', '--hostname', HOST, '--git-protocol', 'https', '--web'], {
      cwd: home, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', BROWSER: 'false' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    flow.child = child;
    const onData = (d) => {
      if (text.length < 16384) text += d;
      const code = parseDeviceCode(text);
      if (code && !flow.code) { flow.code = code; flow.state = 'waiting'; }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch (_) {} }, LOGIN_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); if (flow.state !== 'cancelled') { flow.state = 'failed'; flow.message = String(e && e.message); } flow.child = null; });
    child.on('close', async (code) => {
      clearTimeout(timer);
      flow.child = null;
      flow.code = '';
      if (flow.state === 'cancelled') return;
      if (code === 0) {
        flow.state = 'done';
        reposCache = null;
        await run(gh, ['auth', 'setup-git', '--hostname', HOST]);
      } else {
        flow.state = 'failed';
        // never the whole output: only its last line, with nothing that looks like a token
        flow.message = (text.trim().split('\n').pop() || '').replace(/gh[opsu]_[A-Za-z0-9_]+/g, '***').slice(0, 300);
      }
    });
    login = flow;
    return flow;
  }

  function cancelLogin() {
    if (!login) return;
    if (login.child) { login.state = 'cancelled'; try { login.child.kill('SIGTERM'); } catch (_) {} }
    login = null;
  }

  async function logout() {
    const gh = findGh();
    if (!gh) throw new ConnectionError('gh_missing', 'the gh program is not installed in the box');
    cancelLogin();
    const st = await githubStatus();
    if (!st.connected) return;
    const r = await run(gh, ['auth', 'logout', '--hostname', HOST, '--user', st.login]);
    if (r.code !== 0) throw new ConnectionError('github_failed', (r.err || r.out).trim().split('\n').pop() || 'gh auth logout failed', 502);
    reposCache = null;
  }

  function clonedSlugs() {
    const map = new Map();
    for (const p of projects() || []) {
      const slug = p && p.path ? originOf(p.path) : '';
      if (slug && !map.has(slug)) map.set(slug, p.path);
    }
    return map;
  }

  async function repos({ refresh = false } = {}) {
    const gh = findGh();
    if (!gh) throw new ConnectionError('gh_missing', 'the gh program is not installed in the box');
    if (refresh || !reposCache || Date.now() - reposCache.at > REPOS_TTL_MS) {
      const list = [];
      let more = false;
      for (let page = 1; page <= REPO_PAGES; page++) {
        const r = await run(gh, ['api', '--hostname', HOST, `user/repos?per_page=100&sort=pushed&page=${page}`], { timeout: 30000 });
        if (r.code !== 0) {
          const why = (r.err || r.out).trim().split('\n').pop() || 'gh api failed';
          throw new ConnectionError(/auth|login|401/i.test(why) ? 'github_not_connected' : 'github_failed', why, 502);
        }
        let rows = [];
        try { rows = JSON.parse(r.out); } catch (_) {}
        if (!Array.isArray(rows)) break;
        list.push(...rows.map(shapeRepo).filter((x) => REPO_RE.test(x.full_name)));
        if (rows.length < 100) break;
        if (page === REPO_PAGES) more = true;
      }
      reposCache = { at: Date.now(), repos: list, more };
    }
    const here = clonedSlugs();
    return {
      more: reposCache.more,
      repos: reposCache.repos.map((r) => {
        const job = clones.get(r.full_name);
        return { ...r, cloned: here.get(r.full_name.toLowerCase()) || '', clone: job ? { state: job.state, message: job.message } : null };
      }),
    };
  }

  function clone(fullName) {
    const name = String(fullName || '').trim();
    if (!REPO_RE.test(name) || name.includes('..')) throw new ConnectionError('bad_repo', 'not a repository name (owner/name)', 400);
    const gh = findGh();
    if (!gh) throw new ConnectionError('gh_missing', 'the gh program is not installed in the box');
    const running = clones.get(name);
    if (running && running.state === 'cloning') return running;
    const dest = path.join(home, name.split('/')[1]);
    if (fs.existsSync(dest)) throw new ConnectionError('folder_exists', `there is already a folder ${dest}`);
    const job = { state: 'cloning', message: '', path: dest };
    clones.set(name, job);
    run(gh, ['repo', 'clone', name, dest], { timeout: 15 * 60 * 1000, cwd: home }).then((r) => {
      if (r.code === 0) { job.state = 'done'; return; }
      job.state = 'failed';
      job.message = (r.err || r.out).trim().split('\n').pop().slice(0, 300);
    });
    return job;
  }

  return { status, startLogin, cancelLogin, logout, repos, clone };
}
