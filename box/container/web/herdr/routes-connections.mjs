// Settings > Connections (connections.mjs): GitHub by the gh CLI's device sign-in, the repositories its account can clone, and what the
// box knows of the host's Tailscale. The Origin check of every mutating call is the dispatcher's (http-routes.mjs).
//   GET  /api/connections                     { github, ssh, tailscale, clone_root, clones }
//   POST /api/connections/github/login        starts the sign-in: { flow: { state, code, url } } (the code shows a moment later: read again)
//   POST /api/connections/github/cancel       stops a sign-in that waits
//   POST /api/connections/github/logout       forgets the account in the box
//   GET  /api/connections/github/repos        { repos: [{ full_name, private, fork, archived, pushed_at, cloned, clone }], more }  (?refresh=1)
//   POST /api/connections/github/clone        { repo: "owner/name" } into the home
import { readBody, sendJson } from './http-utils.mjs';
import { ConnectionError, createConnections } from './connections.mjs';
import { discoverProjects } from './repo-discovery.mjs';
import { readPins } from './pins-store.mjs';

let connections = null;
function connectionsOf(hc) {
  if (!connections) connections = createConnections({ projects: () => discoverProjects((hc && hc.listSnapshot()) || [], readPins()) });
  return connections;
}

export async function handleConnectionRoutes(req, res, url, pathname, { hc }) {
  if (!pathname.startsWith('/api/connections')) return false;
  const c = connectionsOf(hc);
  const flowOf = (f) => ({ state: f.state, code: f.code, url: f.url, message: f.message });
  try {
    if (pathname === '/api/connections' && req.method === 'GET') { sendJson(res, 200, await c.status(req)); return true; }
    if (pathname === '/api/connections/github/repos' && req.method === 'GET') {
      sendJson(res, 200, await c.repos({ refresh: url.searchParams.get('refresh') === '1' }));
      return true;
    }
    if (req.method !== 'POST') return false;
    if (pathname === '/api/connections/github/login') { sendJson(res, 202, { flow: flowOf(c.startLogin()) }); return true; }
    if (pathname === '/api/connections/github/cancel') { c.cancelLogin(); sendJson(res, 200, { ok: true }); return true; }
    if (pathname === '/api/connections/github/logout') { await c.logout(); sendJson(res, 200, { ok: true }); return true; }
    if (pathname === '/api/connections/github/clone') {
      const body = (await readBody(req)) || {};
      const job = c.clone(body.repo);
      sendJson(res, 202, { clone: { state: job.state, message: job.message, path: job.path } });
      return true;
    }
    return false;
  } catch (err) {
    if (!(err instanceof ConnectionError)) throw err;
    sendJson(res, err.status, { error: err.code, message: err.message });
    return true;
  }
}
