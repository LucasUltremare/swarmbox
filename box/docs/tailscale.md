# The Web Studio through Tailscale

With Tailscale on the computer that runs the box and on your phone, one command opens the Studio there, over HTTPS, with no password:

```
swarmbox remote tailscale                       # you only
swarmbox remote tailscale --allow ana@example.com   # you and Ana
swarmbox remote tailscale --status
swarmbox remote tailscale --off
```

It prints the address, `https://<machine>.<tailnet>.ts.net`. HTTPS certificates must be on in the tailnet (Tailscale says so and gives the link).

## Who gets in

`tailscale serve` tells the box which Tailscale login is calling, and the box answers only the logins in
`~/.local/state/swarmbox/tailscale-access.json`: the owner of the computer and each `--allow`. Anyone else of the tailnet, a tagged machine and
a request without a login get a 403, for pages, the API, terminals and previews alike. Running the command again replaces the list.

It is never public: the command does not use Funnel, and refuses an address Funnel already opened. Whoever gets in can do what you can in the
box, so allow only people you would give its terminal to.

The port on `127.0.0.1` keeps having no login (`web-terminal.md`).

## Limits

- Previews at their own name (`3000.<host>`) do not work on a `.ts.net` address, which has no names under it; use `remote setup` for those.
- The address works while the computer is awake and connected.
