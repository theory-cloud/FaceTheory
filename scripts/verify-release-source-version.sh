#!/usr/bin/env bash
# Purpose: prove the tree a release points at records the version that release
# publishes, from git objects rather than from the workspace copy.
#
# Why this exists. The stable and prerelease publish lanes prove the draft's
# target by facts: the push path requires `targetCommitish` to be the run's own
# commit, whose `VERSION` the lane reads from the checkout, and the branch proof
# requires that commit to be an ancestor of the protected branch. The dispatch
# recovery path (`workflow_dispatch` with a `tag_name`) had no equivalent version
# fact: it normalized the workspace `VERSION` and manifests to the requested tag
# before verifying anything, so a draft released from a commit that records a
# different version published assets labeled with the dispatched version and
# nobody asked the commit. A release is a claim about a commit; this script reads
# that claim out of the commit itself.
#
# What it proves:
#
#   1. the target resolves to an immutable commit in this checkout;
#   2. `VERSION` recorded at that commit equals the tag's version;
#   3. the channel's release-please manifest recorded at that commit, when the
#      commit carries it, records the same version (`.release-please-manifest.json`
#      for a stable tag, `.release-please-manifest.premain.json` for an RC tag --
#      an RC commit's stable manifest deliberately still names the previous
#      stable).
#
# A commit that predates manifest synchronization is tolerated and said so: the
# recorded `VERSION` is the fact that decides, and a manifest that is not there
# cannot disagree. A commit that records a *different* version is refused by name.
#
# Usage:
#   scripts/verify-release-source-version.sh <tag> [<commit>]
#
# <commit> defaults to HEAD. REPO_ROOT selects the checkout under test.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="${REPO_ROOT:-$(cd "${script_dir}/.." && pwd -P)}"
cd "${repo_root}"

tag="${1:-${GITHUB_REF_NAME:-}}"
target="${2:-HEAD}"

if [[ -z "${tag}" ]]; then
  echo "release-source-version: FAIL (missing tag name)" >&2
  exit 1
fi

if [[ ! "${tag}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc(\.[0-9]+)?)?$ ]]; then
  echo "release-source-version: FAIL (${tag} is not a release tag: expected v<major>.<minor>.<patch>[-rc[.<n>]])" >&2
  exit 1
fi

version="${tag#v}"

if [[ "${version}" =~ -rc(\.|$) ]]; then
  manifest=".release-please-manifest.premain.json"
else
  manifest=".release-please-manifest.json"
fi

commit="$(git rev-parse --verify --quiet "${target}^{commit}" 2>/dev/null || true)"
if [[ -z "${commit}" ]]; then
  echo "release-source-version: FAIL (${tag} target ${target} does not resolve to a commit in this checkout)" >&2
  exit 1
fi

parse_version_line() {
  VERSION_TEXT="$1" python3 - <<'PY'
import os

text = os.environ.get("VERSION_TEXT", "")
line = text.splitlines()[0] if text else ""
print(line.split("#", 1)[0].strip())
PY
}

version_text="$(git show "${commit}:VERSION" 2>/dev/null || true)"
if [[ -z "${version_text}" ]]; then
  echo "release-source-version: FAIL (${tag} target ${commit} records no VERSION, so the version it publishes cannot be proven)" >&2
  exit 1
fi
recorded_version="$(parse_version_line "${version_text}")"
if [[ "${recorded_version}" != "${version}" ]]; then
  echo "release-source-version: FAIL (${tag} target ${commit} records VERSION ${recorded_version:-<empty>}, not ${version})" >&2
  exit 1
fi

if git cat-file -e "${commit}:${manifest}" 2>/dev/null; then
  manifest_text="$(git show "${commit}:${manifest}" 2>/dev/null || true)"
  recorded_manifest_version="$(
    MANIFEST_TEXT="${manifest_text}" python3 - <<'PY' || exit 1
import json
import os

print(str(json.loads(os.environ["MANIFEST_TEXT"]).get(".", "")).strip())
PY
  )" || {
    echo "release-source-version: FAIL (${tag} target ${commit} has an unreadable ${manifest})" >&2
    exit 1
  }
  if [[ "${recorded_manifest_version}" != "${version}" ]]; then
    echo "release-source-version: FAIL (${tag} target ${commit} records ${manifest} ${recorded_manifest_version:-<empty>}, not ${version})" >&2
    exit 1
  fi
  echo "release-source-version: PASS (${tag} target ${commit} records VERSION and ${manifest} ${version})"
  exit 0
fi

echo "release-source-version: PASS (${tag} target ${commit} records VERSION ${version}; it predates ${manifest}, which records nothing to disagree with)"
