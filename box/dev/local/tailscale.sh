#!/bin/sh
# `swarmbox remote tailscale` for the local box of up.sh: its state folder is in a volume, so the list of who may come in is copied into it.
#   sh dev/local/tailscale.sh [--allow EMAIL | --status | --off]
set -eu
cd "$(dirname "$0")/../.."
NAME=${NAME:-swarmbox-local} S=.local/state/swarmbox F=tailscale-access.json
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/w/$S" "$T/c"
docker exec "$NAME" cat "/home/agent/$S/$F" > "$T/w/$S/$F" 2>/dev/null || rm -f "$T/w/$S/$F"
# in the box first: the door opens after it (remote tailscale writes the list before it serves, so an answer meanwhile is a 403)
XDG_CONFIG_HOME="$T/c" SWARMBOX_WORKSPACE="$T/w" SWARMBOX_WEB_PORT="${PORT:-7681}" sh container/host/swarmbox-host remote tailscale "$@"
if [ -f "$T/w/$S/$F" ]; then
    docker exec -i "$NAME" sh -c "umask 077; cat > /home/agent/$S/$F.new && mv /home/agent/$S/$F.new /home/agent/$S/$F" < "$T/w/$S/$F"
else
    docker exec "$NAME" rm -f "/home/agent/$S/$F"
fi
