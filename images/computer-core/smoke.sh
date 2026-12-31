#!/usr/bin/env bash
# smoke.sh IMAGE [browser|stagehand]: the tools the image promises run, as a computer's commands do, and what
# an agent installs lands under /workspace and comes first on PATH. With browser or stagehand, Chromium opens a page;
# with stagehand, Stagehand opens one too.
set -euo pipefail
image=${1:?usage: smoke.sh IMAGE [browser|stagehand]}
docker run --rm -e HOME=/workspace "$image" bash -c '
  set -euo pipefail
  [ "$PWD" = /workspace ]
  python3 --version | grep -q "Python 3.13"
  node --version | grep -q "^v24\."
  npm --version; npx --version; uv --version
  git --version; curl --version | head -1; jq --version; rg --version | head -1
  find --version | head -1; timeout --version | head -1
  uv venv /workspace/.venv >/dev/null
  [ "$(command -v python)" = /workspace/.venv/bin/python ]
  [ "$(npm prefix -g)" = /workspace/.local ]
'
if [ "${2:-}" = browser ] || [ "${2:-}" = stagehand ]; then
  docker run --rm -e HOME=/workspace "$image" python3 -c '
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.set_content("<p>ok</p>")
    assert pg.inner_text("p") == "ok"; assert len(pg.screenshot()) > 0; b.close()
'
fi
if [ "${2:-}" = stagehand ]; then
  docker run --rm -e HOME=/workspace "$image" node --input-type=module -e '
const { localBrowser, Stagehand } = await import("/opt/tools/node_modules/@browserbasehq/stagehand/dist/index.mjs");
const browser = await localBrowser.launch({ headless: true, executablePath: "/usr/local/bin/chrome", chromiumSandbox: false });
await Stagehand.create({ browser, logging: { level: "off" } });
const page = await browser.context.activePage();
await page.goto("data:text/html,<button>ok</button>");
if (!(await page.snapshot()).formattedTree.includes("button: ok")) throw new Error("Stagehand did not see the button");
await browser.close();
'
fi
echo "smoke ok: $image"
