#!/usr/bin/env bash
# smoke.sh IMAGE: the tools the default computer image promises run, as a computer's commands do,
# and a workspace's own installs land under /workspace and come first on PATH.
set -euo pipefail
image=${1:?usage: smoke.sh IMAGE}
docker run --rm --entrypoint /bin/bash -e HOME=/workspace "$image" -c '
  set -euo pipefail
  mkdir -p /workspace && cd /workspace
  python3 --version | grep -q "Python 3.13"
  python3 -c "import numpy, pandas, matplotlib, openpyxl, docx, pptx, pypdf"
  node --version | grep -q "^v24\."
  npm --version; pnpm --version; yarn --version
  uv --version; mise --version; gh --version | head -1
  git --version; curl --version | head -1; jq --version; rg --version | head -1; fd --version
  pandoc --version | head -1; pdftotext -v 2>&1 | head -1; qpdf --version | head -1
  convert -version | head -1; ffmpeg -version | head -1; tesseract --version 2>&1 | head -1
  soffice --version
  python3 -c "
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.set_content(\"<p>ok</p>\")
    assert pg.inner_text(\"p\") == \"ok\"; b.close()
"
  # A workspace venv sees the image libraries and wins on PATH.
  uv venv --system-site-packages --allow-existing /workspace/.venv >/dev/null
  [ "$(command -v python)" = /workspace/.venv/bin/python ]
  python -c "import pandas"
  # npm -g installs under /workspace/.local.
  [ "$(npm prefix -g)" = /workspace/.local ]
'
echo "smoke ok: $image"
