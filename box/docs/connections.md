# Connections: GitHub and Tailscale in Settings

Settings › Connections shows the accounts the box talks to the outside with: GitHub, the repositories of that account, and Tailscale.

## GitHub

The sign-in is the `gh` CLI's own, run in the box. `gh` is not in the image: the page offers to install it, as the package `gh`
(`stacks.md`, "Programs for the whole box"). *Connect GitHub* then runs `gh auth login --web`, and the page shows what it prints: a
one-time code and the address `https://github.com/login/device`. You open that address in your own browser, sign in to GitHub there and
type the code; the page notices by itself when it is done. The code lasts 15 minutes and *Cancel* stops the wait.

The Studio never sees the token: `gh` keeps it in its own config in the box (`~/.config/gh`), `gh auth setup-git` makes `git` use it
for `https` remotes, and nothing is saved in the browser. *Disconnect* (a second click confirms) runs `gh auth logout`.

The SSH key of the box is on the same page, for whoever prefers to add it to GitHub.

## Repositories

With GitHub connected, the page lists the repositories the account can clone (`gh api user/repos`, the most recently pushed first, up
to 300), with a filter and marks for private, fork and archived ones. One whose `origin` a project of the box already has is marked
*in the box*. *Clone* runs `gh repo clone` into the home (`~/<name>`), where the Studio finds projects; a folder of that name already
there is refused.

## Tailscale

`swarmbox remote tailscale` runs on the computer that runs the box (`tailscale.md`), so the box cannot turn it on or off. The page shows
what the box knows: who may come in (`tailscale-access.json`), and, when you came in through Tailscale, your login and the address; and
it gives the commands to copy and run there.

## API

- `GET /api/connections`: `{ github: { gh, connected, login, scopes, protocol, flow }, ssh: { pubkey }, tailscale: { on, allow, via, login, address }, clone_root, clones }`
- `POST /api/connections/github/login | cancel | logout`
- `GET /api/connections/github/repos` (`?refresh=1`), `POST /api/connections/github/clone` with `{ "repo": "owner/name" }`
