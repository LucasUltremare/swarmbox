// The sign-in by Tailscale (docs/tailscale.md). `swarmbox remote tailscale` puts `tailscale serve` of the host before the web port: it ends
// the HTTPS of <machine>.<tailnet>.ts.net and says who is calling in Tailscale-User-Login, a header it takes out of what the caller sent
// and fills from the tailnet's own identity. There is no password: a device signed in to the tailnet as an allowed person is in.
//
// Closed by default: a request that came by a .ts.net name, or with any Tailscale-User-* header, passes only when its login is in
// `allow` of <state>/tailscale-access.json. A tagged machine and a shared node of somebody else have no login there, or another one.
// The port on 127.0.0.1 has no login, with or without this (docs/web-terminal.md), so a header made up there gains nothing.
import path from 'node:path';
import { SB_STATE_DIR } from './hc-client.mjs';
import { readStateJson } from './state-file.mjs';

export const ACCESS_FILE = path.join(SB_STATE_DIR, 'tailscale-access.json');

const one = (v) => String(Array.isArray(v) ? v[0] : v || '').trim();
const hostName = (v) => one(v).toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');

export function isTailscaleRequest(req) {
  const h = req.headers || {};
  return hostName(h.host).endsWith('.ts.net') || hostName(h['x-forwarded-host']).endsWith('.ts.net')
    || Object.keys(h).some((k) => k.startsWith('tailscale-user-'));
}

/** { ok, login }: whether a request that came through Tailscale may pass; any other request is not this module's to judge (ok). */
export function tailscaleGate(req, file = ACCESS_FILE) {
  if (!isTailscaleRequest(req)) return { ok: true, login: '' };
  const login = one(req.headers['tailscale-user-login']).toLowerCase();
  const { data } = readStateJson(file);
  const allow = data && Array.isArray(data.allow) ? data.allow.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : [];
  return { ok: Boolean(login) && allow.includes(login), login };
}

// Tailscale sends a name with letters outside ASCII as an RFC 2047 word (=?utf-8?q?Jos=C3=A9?=)
function decodeName(v) {
  return v.replace(/=\?utf-8\?q\?([^?]*)\?=/gi, (whole, s) => {
    try { return decodeURIComponent(s.replace(/_/g, ' ').replace(/%/g, '%25').replace(/=([0-9A-F]{2})/gi, '%$1')); } catch (_) { return whole; }
  });
}

export function whoami(req) {
  const h = req.headers || {};
  if (isTailscaleRequest(req)) {
    return { via: 'tailscale', login: one(h['tailscale-user-login']), name: decodeName(one(h['tailscale-user-name'])), picture: '' };
  }
  if (h['cf-access-jwt-assertion']) return { via: 'cloudflare', login: one(h['cf-access-authenticated-user-email']), name: '', picture: '' };
  return { via: 'local', login: '', name: '', picture: '' };
}

const PAGE = (login) => `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SwarmBox</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#11111b;color:#cdd6f4;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:30rem;padding:1.5rem}h1{font-size:1.25rem;margin:0 0 .5rem}code{font:14px ui-monospace,monospace}</style>
<main><h1>This SwarmBox is not shared with you</h1><p>${login ? `Tailscale says you are <code>${login}</code>.` : 'Tailscale did not say who you are (a tagged machine has no person).'}</p>
<p>On the computer that runs it: <code>swarmbox remote tailscale --allow EMAIL</code></p></main></html>`;

export function refuse(req, res, login) {
  const safe = login.replace(/[^A-Za-z0-9@._+-]/g, '');
  const html = /\btext\/html\b/i.test(one(req.headers.accept));
  const body = html ? PAGE(safe) : JSON.stringify({ error: 'not_allowed', message: 'this Tailscale user may not open this SwarmBox' });
  res.writeHead(403, {
    'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}
