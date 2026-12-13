#!/usr/bin/env bash
# Emit both decisions together. A release check is part of the full tier and
# runs in smoke-starter on the same candidate as the other queue checks.
set -euo pipefail
full=true
release=false

compare_plan() {
  if [[ ! "$1" =~ ^[0-9a-f]{40}$ || "$1" =~ ^0+$ ]]; then
    echo "Missing or invalid base SHA" >&2
    exit 1
  fi
  git fetch --no-tags --depth=1 origin "$1"
  # A failed diff must not look like an unchanged plan.
  changed=$(git diff --name-only "$1" HEAD -- .release/plan.json) || {
    echo "Could not diff the release plan" >&2
    exit 1
  }
  if [[ -n "$changed" ]]; then release=true; fi
}

case "$GITHUB_EVENT_NAME" in
  pull_request)
    full=false
    ;;
  merge_group)
    compare_plan "$BASE_SHA"
    full=$release
    ;;
  push)
    if [[ -n "$BEFORE" && ! "$BEFORE" =~ ^0+$ ]]; then
      compare_plan "$BEFORE"
      if [[ "$release" == true ]]; then
        queue=$(gh api --method GET \
          "repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/check-runs" \
          -f check_name=ci -f filter=latest \
          --jq '[.check_runs[] | select(.app.slug == "github-actions") | .conclusion] | first')
        if [[ "$queue" == success ]]; then
          full=false
          release=false
        fi
      fi
    fi
    ;;
  workflow_dispatch)
    if [[ "${VALIDATE_RELEASE:-}" == true ]]; then release=true; fi
    ;;
  *) echo "Unknown CI event" >&2; exit 1 ;;
esac
printf 'full=%s\nrelease=%s\n' "$full" "$release" | tee -a "$GITHUB_OUTPUT"
