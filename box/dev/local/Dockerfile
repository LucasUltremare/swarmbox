# A quick local image: the published one with this checkout's web server, scripts and gitleaks on top (dev/local/up.sh). The real build is
# ../../Dockerfile.
# BASE: up.sh gives it, from container/host/DEFAULTS
ARG BASE
FROM ${BASE}
USER root
ARG GITLEAKS_VERSION=8.30.1
ARG GITLEAKS_SHA256_AMD64=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
ARG GITLEAKS_SHA256_ARM64=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080
RUN case "$(dpkg --print-architecture)" in \
        amd64) T=gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz; SHA256=$GITLEAKS_SHA256_AMD64 ;; \
        arm64) T=gitleaks_${GITLEAKS_VERSION}_linux_arm64.tar.gz; SHA256=$GITLEAKS_SHA256_ARM64 ;; \
    esac && \
    curl -fsSL -o "/tmp/$T" "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/$T" && \
    echo "$SHA256  /tmp/$T" | sha256sum -c - && \
    tar -xzf "/tmp/$T" -C /usr/local/bin gitleaks && chmod 755 /usr/local/bin/gitleaks && rm -f "/tmp/$T"
RUN cd /usr/local/share/swarmbox/herdr-web && NPM_CONFIG_CACHE=/tmp/npm npm install --no-save --no-audit --no-fund esbuild@0.28.2 && rm -rf /tmp/npm
COPY container/scripts/swarmbox-secrets.py /usr/local/bin/swarmbox-secrets
COPY container/scripts/swarmbox-worktree.py /usr/local/bin/swarmbox-worktree
COPY container/scripts/swarmbox-git.sh /usr/local/bin/git
COPY container/web/herdr/*.mjs /usr/local/share/swarmbox/herdr-web/
COPY container/web/herdr/public/ /usr/local/share/swarmbox/herdr-web/public/
# The base image's pre-compressed files are of the old page: the server would go on sending them
RUN chmod 755 /usr/local/bin/git /usr/local/bin/swarmbox-secrets /usr/local/bin/swarmbox-worktree && \
    cd /usr/local/share/swarmbox/herdr-web && find public -name '*.br' -delete -o -name '*.gz' -delete && \
    PATH=$PWD/node_modules/.bin:$PATH npm run build && chmod -R a+rX .
USER agent
