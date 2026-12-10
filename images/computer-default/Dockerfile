# ghcr.io/nylorun/computer-default: the image a computer with no image of its own runs, as the
# image map's `default` (chart computer.images). It carries what most agents need, so their
# workspaces install little: a workspace's /workspace disk is written whole at every suspend and
# read back at every wake, while these layers are pulled once per node and shared by every computer.
#
# Python stays 3.13 (the same minor as tag 1), so packages already installed on a workspace's disk
# keep working. Commands run as root with HOME=/workspace; installers write under /workspace, the
# only path that survives a suspend. The computer agent is not in it: a computer's template mounts
# it at /nylo.
ARG BASE_IMAGE=python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
ARG NODE_IMAGE=node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7
ARG MISE_IMAGE=jdxcode/mise:2026.12.5@sha256:afb28a46627138fce24ecdb91bf0747ace1f2b23285c2fa3a4d1c2d537036b50

FROM ${NODE_IMAGE} AS node
FROM ${MISE_IMAGE} AS mise

FROM ${BASE_IMAGE}

ARG UV_VERSION=0.13.13
ARG GH_VERSION=2.105.0
ARG PLAYWRIGHT_VERSION=1.65.3

# 1. The OS layer: a toolchain, build headers, and document and media tools.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl wget gnupg openssh-client \
      git git-lfs \
      less file procps tree jq ripgrep fd-find \
      unzip zip xz-utils zstd bzip2 \
      build-essential pkg-config libssl-dev libffi-dev zlib1g-dev \
      sqlite3 tzdata locales \
      pandoc poppler-utils qpdf imagemagick ffmpeg tesseract-ocr tesseract-ocr-eng \
      libreoffice-nogui fonts-dejavu fonts-liberation \
 && ln -s /usr/bin/fdfind /usr/local/bin/fd \
 && rm -rf /var/lib/apt/lists/*

# 2. Node 24 LTS with npm and corepack (pnpm, yarn), from Node's own image.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
 && corepack enable --install-directory /usr/local/bin pnpm yarn

# 3. The installers: uv for Python, mise for other runtimes and CLIs. The GitHub CLI comes through
#    mise at build time (checksums from its registry) into /opt/mise, then onto PATH as a plain link.
COPY --from=mise /usr/local/bin/mise /usr/local/bin/mise
RUN pip install --no-cache-dir "uv==${UV_VERSION}" \
 && MISE_DATA_DIR=/opt/mise MISE_CONFIG_DIR=/opt/mise/config MISE_CACHE_DIR=/tmp/mise-cache MISE_YES=1 \
      mise install "gh@${GH_VERSION}" \
 && ln -s "$(find /opt/mise/installs/gh -type f -name gh -perm -u+x | head -1)" /usr/local/bin/gh \
 && gh --version \
 && rm -rf /tmp/mise-cache

# 4. Python libraries agents reach for first, and Playwright with Chromium under /opt/pw-browsers.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers
RUN uv pip install --system --no-cache \
      numpy==2.5.5 pandas==3.1.2 matplotlib==3.11.2 openpyxl==3.1.5 \
      python-docx==1.2.0 python-pptx==1.0.2 pypdf==7.3.1 \
      "playwright==${PLAYWRIGHT_VERSION}" \
 && playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/*

# 5. Where a workspace's own installs go, all under /workspace: an environment's pip packages in
#    /workspace/.venv (made with --system-site-packages, so the libraries above stay importable),
#    npm -g into /workspace/.local, and mise's tools and shims under /workspace/.local/share/mise.
#    These paths come first, so what a workspace installs wins over the image's own copy.
ENV NPM_CONFIG_PREFIX=/workspace/.local \
    MISE_DATA_DIR=/workspace/.local/share/mise \
    MISE_DISABLE_BACKENDS=asdf,vfox \
    GH_NO_UPDATE_NOTIFIER=1 \
    GH_PROMPT_DISABLED=1 \
    PATH=/workspace/.venv/bin:/workspace/.local/bin:/workspace/.local/share/mise/shims:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

LABEL org.opencontainers.image.description="The Nylorun default computer image: Python 3.13 with uv, Node 24, mise, gh, build tools, document and media tools, and Playwright's Chromium"
