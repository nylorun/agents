# ghcr.io/nylorun/computer-default: the image a computer with no image of its own runs, as the
# image map's `default` (chart computer.images). Kept small: Python 3.13 and the tools agents reach
# for first. A toolchain an agent needs is installed by its setup or comes as another image.
# The computer agent is not in it: a computer's template mounts it at /nylo.
FROM python:3.13-slim@sha256:e48f59cdba69a3cbd9ed2cf0f348d90d45a8d350d98134cf1070bc106ee9ed90

ARG UV_VERSION=0.13.13

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git jq unzip less procps \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir "uv==${UV_VERSION}"

LABEL org.opencontainers.image.description="The Nylorun default computer image: Python 3.13 with git, curl, jq, unzip and uv"
