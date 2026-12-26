#!/bin/sh
# Runs this checkout as a box on a computer with Docker instead of Podman: for trying a change to the Studio, not a replacement of
# `swarmbox` (no nested containers, no warden, no `swarmbox update`). The workspace is the volume <name>-home and survives.
#   sh dev/local/up.sh [--demo]     build the image and (re)create the container
#   sh dev/local/up.sh --down       stop and remove the container; the volume stays
# NAME (swarmbox-local), PORT (7681), MEMORY (1536m) and SWARMBOX_AGENT come from the environment.
set -eu
cd "$(dirname "$0")/../.."
NAME=${NAME:-swarmbox-local} PORT=${PORT:-7681} MEMORY=${MEMORY:-1536m}
if [ "${1:-}" = --down ]; then docker rm -f "$NAME" >/dev/null && echo "$NAME removed; its files are in the volume $NAME-home"; exit 0; fi
# shellcheck source=/dev/null
. ./container/host/DEFAULTS
docker build -q --build-arg "BASE=${BASE:-$SWARMBOX_DEFAULT_IMAGE_REPO:latest}" -f dev/local/Dockerfile -t swarmbox-local:dev . >/dev/null 2>&1 || { echo "the image did not build: docker build -f dev/local/Dockerfile ." >&2; exit 1; }
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --hostname "$NAME" --init --restart unless-stopped --memory "$MEMORY" --pids-limit 2048 \
    -p "127.0.0.1:$PORT:7681" -v "$NAME-home:/home/agent" --tmpfs /tmp/swarmbox:mode=1777 \
    -e "SWARMBOX_NAME=$NAME" -e SWARMBOX_WEB=1 -e SWARMBOX_YOLO=0 -e SWARMBOX_TEST_NO_NESTED=1 ${SWARMBOX_AGENT:+-e "SWARMBOX_AGENT=$SWARMBOX_AGENT"} \
    swarmbox-local:dev serve >/dev/null
i=0
until curl -fsS -m 3 -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; do
    i=$((i + 1))
    # a box that stopped is restarted by Docker: it will not come up by waiting
    if [ $i -ge 40 ] || [ "$(docker inspect -f '{{.RestartCount}}' "$NAME")" != 0 ]; then
        docker logs --tail 15 "$NAME" >&2; docker rm -f "$NAME" >/dev/null; exit 1
    fi
    sleep 1
done
if [ "${1:-}" = --demo ]; then
    docker cp dev/local/demo "$NAME:/tmp/demo" >/dev/null
    docker exec "$NAME" bash /tmp/demo/seed.sh
fi
echo "http://127.0.0.1:$PORT"
