# Container images

The container images built from this folder. The default computer image is published here; an agent or a session may name its own ([Computer images](../docs/self-hosting/computer-images.md)). The Runtime's and Studio's images are built from
their own packages ([`runtime/server`](../runtime/server), [`studio`](../studio)); see
[docs/reference/packages.md](../docs/reference/packages.md) for every image.

| Folder | Image | What it is |
| --- | --- | --- |
| [`computer/`](./computer) | `ghcr.io/nylorun/computer` | The computer agent: one static binary that serves a sandbox's commands and files |
| [`computer-default/`](./computer-default) | `ghcr.io/nylorun/computer-default` | What a computer with no image runs (the image map's `default`): Python 3.13 with uv, Node 24, mise, gh, build tools, document and media tools (pandoc, poppler, LibreOffice, ImageMagick, ffmpeg, tesseract) and Playwright's Chromium |
| [`computer-core/`](./computer-core) | `ghcr.io/nylorun/computer-core`, `ghcr.io/nylorun/computer-browser` | The small computers `environment.json` names: a shell, Git, Python with uv and Node; `browser` adds Playwright with headless Chromium |

Each folder has a `smoke.sh` that CI runs against the built image.
