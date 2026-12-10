---
"@nylorun/runtime": patch
---

`computer-default` tag 2: the default computer image now carries Node 24, mise, the GitHub CLI, build tools, document and media tools (pandoc, poppler, LibreOffice, ImageMagick, ffmpeg, tesseract), common Python libraries and Playwright's Chromium, with a workspace's own installs under `/workspace` first on `PATH`. The docs say why a workspace's disk should stay small on Agent Substrate.
