# Container images

[`computer-core/`](./computer-core) builds `ghcr.io/nylorun/computer-core` and `ghcr.io/nylorun/computer-browser`,
the small computers an agent's `environment.json` names: a shell, Git, Python with uv and Node; `browser`
adds Playwright with headless Chromium. Its `smoke.sh` runs in CI against the built image.
