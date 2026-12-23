#!/usr/bin/env bash
# Purpose: the `infra-sites` gate command. Runs both reference infrastructure
# projects' snapshot/synth suites and nothing else, so a pin move's "the
# templates are byte-identical" claim has an executed record of its own instead of
# riding inside `make rubric`.
#
# Why it exists. `make rubric` does run these suites (its compliance item calls
# `make infra-snapshot-test`), but the rubric gate's command is `make rubric` over
# a `**` scope, so the record that proves the two site templates did not move is
# the same record that proves forty other things. A reviewer asking "did a pin
# move really leave the synthesized templates alone?" had no per-claim record to
# read. This gate is that record: its declared input scope is the two projects
# (plus the FaceTheory sources the suites build and bundle), its command is the two
# suites, and its record names their exit codes.
#
# It calls npm directly rather than `make`, so the same command works on the
# macOS producing host and inside the digest-pinned Linux floor container, and it
# owns its dependency install for the platform it runs on (the same lock-hash
# stamp trick the `ts` gate uses, so a repeat run is a no-op).
#
# `ts/dist` is deliberately absent here: each suite's own `ensureFaceTheoryDist()`
# builds it from `ts/` before anything synthesizes, because a synthesis that
# bundles a stale or missing `dist` fails in a way that has nothing to do with the
# template under test.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

site_projects=(
  infra/apptheory-ssr-site
  infra/apptheory-ssg-isr-site
)

sha256_of() {
  local path="$1"

  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${path}" | awk '{print $1}'
    return 0
  fi
  shasum -a 256 "${path}" | awk '{print $1}'
}

install_dependencies() {
  local project="$1"
  local lock_hash stamp

  lock_hash="$(sha256_of "${project}/package-lock.json" 2>/dev/null || true)"
  if [[ -z "${lock_hash}" ]]; then
    lock_hash="$(sha256_of "${project}/package-lock.json")"
  fi
  stamp="${project}/node_modules/.facetheory-evidence-lock"
  if [[ -d "${project}/node_modules" ]] && [[ -f "${stamp}" ]] && [[ "$(cat "${stamp}")" == "${lock_hash}" ]]; then
    return 0
  fi
  echo "infra-sites: installing ${project} dependencies from its lockfile"
  (
    cd "${project}"
    npm ci --ignore-scripts --no-audit --no-fund
  )
  printf '%s\n' "${lock_hash}" >"${stamp}"
}

# The suites build `ts/dist` themselves, and that build needs the TypeScript
# dependencies present.
install_dependencies ts

for project in "${site_projects[@]}"; do
  install_dependencies "${project}"
done

for project in "${site_projects[@]}"; do
  echo "infra-sites: ${project} snapshot/synth suite"
  (
    cd "${project}"
    npm test
  )
done

echo "infra-sites: PASS (both reference infrastructure snapshot/synth suites)"
