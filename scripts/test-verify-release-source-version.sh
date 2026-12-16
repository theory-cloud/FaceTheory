#!/usr/bin/env bash
# Purpose: prove `scripts/verify-release-source-version.sh` refuses a released
# commit that records a different version than the tag it publishes, and accepts
# the commits real releases point at.
#
# The dispatch recovery lane used to normalize the workspace VERSION to the
# requested tag before verifying anything, so nothing asked the commit which
# version it records. This test drives the shipped script against fixture commits
# that model the shapes a release actually has:
#
#   1. a stable commit whose VERSION and stable manifest both record the version
#      is accepted, and so is an RC commit whose premain manifest records the RC
#      while its stable manifest still names the previous stable;
#   2. a commit whose VERSION records a different version is refused by name;
#   3. a commit whose VERSION agrees but whose channel manifest disagrees is
#      refused by name;
#   4. a commit that records no VERSION is refused by name;
#   5. a commit that predates the channel manifest is accepted and says why;
#   6. a target that is not a commit, and a tag that is not a release tag, are
#      refused by name.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script_path="${repo_root}/scripts/verify-release-source-version.sh"

fail() {
  echo "test-verify-release-source-version: FAIL ($*)" >&2
  exit 1
}

work_dir="$(mktemp -d)"
trap 'rm -rf "${work_dir}"' EXIT

repo="${work_dir}/repo"
git init --quiet "${repo}"
(
  cd "${repo}"
  git config user.email self-test@example.invalid
  git config user.name "FaceTheory Release Self Test"
  export GIT_AUTHOR_DATE="2026-06-19T00:00:00Z" GIT_COMMITTER_DATE="2026-06-19T00:00:00Z"

  printf 'seed\n' >seed.txt
  git add seed.txt
  git commit --quiet -m 'chore: seed'

  write_tree() {
    local version="$1" stable="$2" premain="$3"

    printf '%s # x-release-please-version\n' "${version}" >VERSION
    printf '{".": "%s"}\n' "${stable}" >.release-please-manifest.json
    printf '{".": "%s"}\n' "${premain}" >.release-please-manifest.premain.json
    git add VERSION .release-please-manifest.json .release-please-manifest.premain.json
    git commit --quiet -m "chore: release ${version}"
    git rev-parse HEAD
  }

  write_tree 6.0.0 6.0.0 5.3.1-rc >"${work_dir}/sha-6.0.0"
  write_tree 6.0.1 6.0.1 6.0.1 >"${work_dir}/sha-6.0.1"
  write_tree 6.1.0-rc 6.0.1 6.1.0-rc >"${work_dir}/sha-6.1.0-rc"

  # VERSION and the channel manifest disagree: a dispatch would publish 6.1.0
  # from a tree whose stable manifest still records 6.0.1.
  write_tree 6.1.0 6.0.1 6.1.0 >"${work_dir}/sha-manifest-mismatch"

  # A commit that predates manifest synchronization entirely.
  printf '7.0.0 # x-release-please-version\n' >VERSION
  git rm --quiet .release-please-manifest.json .release-please-manifest.premain.json
  git add VERSION
  git commit --quiet -m 'chore: release 7.0.0 without manifests'
  git rev-parse HEAD >"${work_dir}/sha-no-manifest"

  # A commit that records no VERSION at all.
  git rm --quiet VERSION
  git commit --quiet -m 'chore: drop VERSION'
  git rev-parse HEAD >"${work_dir}/sha-no-version"
)

run() {
  REPO_ROOT="${repo}" bash "${script_path}" "$@"
}

expect_pass() {
  local label="$1"
  shift

  local output
  if ! output="$(run "$@" 2>&1)"; then
    printf '%s\n' "${output}" >&2
    fail "${label} must pass"
  fi
  printf '%s\n' "${output}" | sed 's/^/  /'
  echo "test-verify-release-source-version: PASS (${label})"
}

expect_refusal() {
  local label="$1"
  local expected="$2"
  shift 2

  local output
  if output="$(run "$@" 2>&1)"; then
    printf '%s\n' "${output}" >&2
    fail "${label} must be refused"
  fi
  if [[ "${output}" != *"${expected}"* ]]; then
    printf '%s\n' "${output}" >&2
    fail "${label} must be refused by name (expected '${expected}')"
  fi
  printf '%s\n' "${output}" | sed 's/^/  /'
  echo "test-verify-release-source-version: PASS (${label} refused by name)"
}

expect_pass "stable commit recording its own version" \
  v6.0.1 "$(cat "${work_dir}/sha-6.0.1")"
expect_pass "RC commit recording its own version" \
  v6.1.0-rc "$(cat "${work_dir}/sha-6.1.0-rc")"
expect_pass "commit predating the channel manifest" \
  v7.0.0 "$(cat "${work_dir}/sha-no-manifest")"

expect_refusal "a commit recording a different VERSION" \
  "records VERSION 6.0.0, not 6.0.1" \
  v6.0.1 "$(cat "${work_dir}/sha-6.0.0")"
expect_refusal "a commit whose channel manifest disagrees" \
  "records .release-please-manifest.json 6.0.1, not 6.1.0" \
  v6.1.0 "$(cat "${work_dir}/sha-manifest-mismatch")"
expect_refusal "a commit recording no VERSION" \
  "records no VERSION" \
  v7.0.0 "$(cat "${work_dir}/sha-no-version")"
expect_refusal "a target that is not a commit" \
  "does not resolve to a commit" \
  v6.0.1 "0123456789abcdef0123456789abcdef01234567"
expect_refusal "a tag that is not a release tag" \
  "is not a release tag" \
  "release-2026-12-16" "$(cat "${work_dir}/sha-6.0.1")"

echo "test-verify-release-source-version: PASS"
