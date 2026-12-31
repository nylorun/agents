# ghcr.io/nylorun/computer-core: the small computer an agent gets when its environment.json names no
# image: a shell, Git, Python and Node, with uv and npm to install more. It has no compiler.
#
# Both stages build for amd64 and arm64, so a laptop and the cloud run the same image.
ARG BASE_IMAGE=python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
ARG NODE_IMAGE=node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7

FROM ${NODE_IMAGE} AS node

FROM ${BASE_IMAGE} AS core
ARG UV_VERSION=0.13.13
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl git less file libatomic1 procps jq ripgrep unzip xz-utils \
 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && pip install --no-cache-dir "uv==${UV_VERSION}" \
 && mkdir -p /workspace /skills
# What an agent installs lands under /workspace, which is what a session keeps.
ENV NPM_CONFIG_PREFIX=/workspace/.local \
    PATH=/workspace/.venv/bin:/workspace/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /workspace
CMD ["sleep", "infinity"]

# ghcr.io/nylorun/computer-browser: the core image with Playwright and its headless Chromium.
FROM core AS browser
ARG PLAYWRIGHT_VERSION=1.65.3
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers
RUN pip install --no-cache-dir "playwright==${PLAYWRIGHT_VERSION}" \
 && playwright install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.cache

# ghcr.io/nylorun/computer-stagehand: the browser image with Stagehand's library and the full Chromium,
# since Stagehand loads an extension, which the headless shell can't. The library is in
# /opt/tools/node_modules, where code imports it by its path, and the browser is `chrome`.
FROM browser AS stagehand
ARG STAGEHAND_VERSION=4.5.0
RUN playwright install --no-shell chromium \
 && ln -s "$(find "$PLAYWRIGHT_BROWSERS_PATH" -path '*/chromium-*' -name chrome -type f)" /usr/local/bin/chrome \
 && npm install --prefix /opt/tools --no-audit --no-fund "@browserbasehq/stagehand@${STAGEHAND_VERSION}" \
 && rm -rf /root/.cache /root/.npm
