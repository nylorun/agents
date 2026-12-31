# Container images

[`computer-core/`](./computer-core) builds `ghcr.io/nylorun/computer-core`, `computer-browser` and `computer-stagehand`,
the small computers an agent's `environment.json` names: a shell, Git, Python with uv and Node; `browser`
adds Playwright with headless Chromium, and `stagehand` adds the full Chromium and Stagehand's library, in `/opt/tools`. Its `smoke.sh` runs in CI against the built image.
