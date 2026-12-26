#!/bin/sh
# Puts this checkout's web files into the running local box (up.sh) and bundles them there: reload the page after it.
# A change to a server file (.mjs) also needs a restart of the web server: --server.
set -eu
cd "$(dirname "$0")/../.."
NAME=${NAME:-swarmbox-local} D=/usr/local/share/swarmbox/herdr-web
(cd container/web/herdr && tar --exclude node_modules --exclude public/dist --exclude public/vendor -cf - public ./*.mjs) |
    docker exec -i -u 0 "$NAME" sh -c "tar --no-same-owner -C $D -xf - 2>/dev/null; cd $D && PATH=$D/node_modules/.bin:\$PATH npm run build >/dev/null && chmod -R a+rX public"
[ "${1:-}" != --server ] || docker restart "$NAME" >/dev/null
echo "web files updated in $NAME"
