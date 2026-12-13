#!/usr/bin/env bash
# Pull separately so that only a transient registry failure gets retried.
# Never retry a failed health check or a test.
set -euo pipefail
compose=(docker compose -f runtime/server/test/stack/compose.yaml)
export COMPOSE_PROFILES="${NYLORUN_TEST_PROFILES:-}"
mode=$1
case "$mode" in
  postgres) set -- postgres ;;
  full) set -- ;;
  *) echo "Expected postgres or full" >&2; exit 2 ;;
esac

log=$(mktemp)
trap 'rm -f "$log"' EXIT
for attempt in 1 2 3; do
  if "${compose[@]}" pull --quiet --policy missing "$@" 2>"$log"; then
    break
  fi
  cat "$log" >&2
  if [[ "$attempt" == 3 ]] || ! grep -Eqi 'TLS handshake timeout|connection (reset by peer|timed out)|i/o timeout|unexpected EOF' "$log"; then
    exit 1
  fi
  echo "Transient image pull failure, retrying in $((attempt * 5)) seconds" >&2
  sleep "$((attempt * 5))"
done

if [[ "$mode" == postgres ]]; then
  "${compose[@]}" up --detach --wait --wait-timeout 120 postgres
else
  npm run test:stack:up --workspace @nylorun/runtime
fi
