#!/usr/bin/env bash
# smoke.sh IMAGE: the tools the default computer image promises run, as a computer's commands do.
set -euo pipefail
image=${1:?usage: smoke.sh IMAGE}
docker run --rm --entrypoint /bin/sh "$image" -c '
  set -e
  python3 --version
  git --version
  curl --version | head -1
  jq --version
  unzip -v | head -1
  uv --version
'
echo "smoke ok: $image"
