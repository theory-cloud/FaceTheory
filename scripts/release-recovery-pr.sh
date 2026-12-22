#!/usr/bin/env bash
# Purpose: find the merged Release Please pull request that records a given
# version on a release branch, from recorded facts only.
#
# Why this exists. The release lanes used to recover a missing tag by looking the
# merged release PR up by its exact title through `gh pr list --label … --jq
# 'select(.title == …)'`, which goes through GitHub's eventually-consistent search
# API. A search index that has not caught up minutes after a merge answers
# nothing, so the lane refused a release whose release PR had in fact merged
# (AppTheory run 49819372796, THE-3892). A title also proves nothing: it is text
# a human could have edited, and matching it makes the lane fail on a cosmetic
# difference while succeeding on the wrong commit.
#
# What it does instead. It reads the REST pulls list (never the search path, and
# never a title) and selects the newest merged pull request on the branch that
# carries release-please's own label. It then binds that pull request to facts it
# can verify in this checkout:
#
#   1. the merge commit it reports is an immutable 40-hex commit;
#   2. that commit is present in the checkout (the release lanes check out with
#      full history);
#   3. the release-please manifest at that commit records the version under
#      recovery; and
#   4. VERSION at that commit records the same version.
#
# A pull request that fails any of 1-4 is refused by name, because resetting the
# label of a pull request whose merge commit this tree cannot prove is exactly
# the kind of unproven state the lane exists to stop. The same rule holds for
# every OTHER candidate in the ambiguity check: when a candidate's merge commit
# or its manifest/VERSION cannot be read, the lane refuses instead of silently
# treating that candidate as a non-match. When no merged pull request
# on the branch carries the label at all, the script prints nothing and exits 0:
# the caller decides what that means for the version it is recovering.
#
# Usage:
#   scripts/release-recovery-pr.sh --branch main \
#     --label "autorelease: tagged" \
#     --manifest .release-please-manifest.json \
#     --version 6.0.1 [--repository owner/name] [--per-page 100] [--max-pages 10]
#
# Output: the pull request number on stdout, or nothing when no merged pull
# request on the branch carries the label.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="${REPO_ROOT:-$(cd "${script_dir}/.." && pwd -P)}"

usage() {
  cat <<'USAGE'
usage: scripts/release-recovery-pr.sh --branch <branch> --label <label> --manifest <path> --version <version> [--repository owner/name] [--per-page N] [--max-pages N]
USAGE
}

fail() {
  echo "release-recovery-pr: FAIL ($1)" >&2
  exit 1
}

branch=""
label=""
manifest=""
version=""
repository="${GITHUB_REPOSITORY:-}"
per_page="100"
max_pages="10"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --branch) branch="${2:-}"; shift 2 ;;
    --label) label="${2:-}"; shift 2 ;;
    --manifest) manifest="${2:-}"; shift 2 ;;
    --version) version="${2:-}"; shift 2 ;;
    --repository) repository="${2:-}"; shift 2 ;;
    --per-page) per_page="${2:-}"; shift 2 ;;
    --max-pages) max_pages="${2:-}"; shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "release-recovery-pr: FAIL (unknown argument $1)" >&2; usage >&2; exit 1 ;;
  esac
done

[[ -n "${branch}" ]] || { usage >&2; fail "--branch is required"; }
[[ -n "${label}" ]] || { usage >&2; fail "--label is required"; }
[[ -n "${manifest}" ]] || { usage >&2; fail "--manifest is required"; }
[[ -n "${version}" ]] || { usage >&2; fail "--version is required"; }
[[ "${per_page}" =~ ^[1-9][0-9]*$ ]] || fail "--per-page must be a positive integer"
[[ "${max_pages}" =~ ^[1-9][0-9]*$ ]] || fail "--max-pages must be a positive integer"

gh_bin="${GH_BIN:-gh}"
if ! command -v "${gh_bin}" >/dev/null 2>&1; then
  fail "${gh_bin} not found"
fi

if [[ -z "${repository}" ]]; then
  repository="$("${gh_bin}" repo view --json nameWithOwner --jq '.nameWithOwner')"
fi
[[ "${repository}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "GitHub repository must be owner/name, got ${repository}"

cd "${repo_root}"

list_dir="$(mktemp -d)"
cleanup() {
  rm -rf "${list_dir}"
}
trap cleanup EXIT

# The REST pulls list, newest update first. `sort=updated` is the only ordering
# the endpoint offers; the selection below orders by `merged_at`, which is the
# fact the lane needs. The loop ends when a page is short, so this costs one
# request in the ordinary case.
page=1
window_exhausted="0"
while [[ "${page}" -le "${max_pages}" ]]; do
  out="${list_dir}/page-${page}.json"
  if ! "${gh_bin}" api \
    "repos/${repository}/pulls?state=closed&base=${branch}&sort=updated&direction=desc&per_page=${per_page}&page=${page}" \
    >"${out}"; then
    fail "could not read the closed pull request list for ${branch} from the REST pulls API"
  fi
  count="$(python3 - "${out}" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    data = json.load(handle)
print(len(data) if isinstance(data, list) else 0)
PY
)" || fail "could not read the closed pull request list for ${branch}"
  if [[ "${count}" -lt "${per_page}" ]]; then
    break
  fi
  if [[ "${page}" -eq "${max_pages}" ]]; then
    # Every page in the window came back full: there may be more closed pull
    # requests than the ${max_pages} x ${per_page} most-recently-updated window
    # holds, so the oldest matching release PR may be outside it.
    window_exhausted="1"
  fi
  page=$((page + 1))
done

if [[ "${window_exhausted}" == "1" ]]; then
  fail "the closed pull request window for ${branch} is exhausted: ${max_pages} pages of ${per_page} most-recently-updated closed pull requests all came back full, so a merged release pull request older than the $((max_pages * per_page)) most recently updated ones cannot be seen; re-run with --max-pages higher than ${max_pages}"
fi

selection="$(LABEL="${label}" LIST_DIR="${list_dir}" python3 - <<'PY'
import json
import os
from pathlib import Path

label = os.environ["LABEL"]
candidates = []
for path in sorted(Path(os.environ["LIST_DIR"]).glob("page-*.json"), key=lambda p: int(p.stem.split("-")[1])):
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        continue
    for pull in data:
        if not isinstance(pull, dict) or not pull.get("merged_at"):
            continue
        names = [entry.get("name") for entry in (pull.get("labels") or [])]
        if label not in names:
            continue
        candidates.append(pull)

if not candidates:
    raise SystemExit(0)

candidates.sort(key=lambda pull: (pull.get("merged_at") or "", pull.get("number") or 0), reverse=True)
for pull in candidates:
    print(int(pull["number"]), pull.get("merge_commit_sha") or "")
PY
)" || fail "could not select a merged pull request from the closed ${branch} list"

if [[ -z "${selection}" ]]; then
  exit 0
fi

# Every merged pull request carrying the label, newest first. The newest one is
# the candidate the lane has always read; the rest are kept so the lane can
# refuse rather than silently pick when a SECOND merged release pull request
# records the same version (FT3894-ADV-2).
candidate_numbers=()
candidate_shas=()
while read -r candidate_number candidate_sha; do
  [[ -n "${candidate_number}" ]] || continue
  candidate_numbers+=("${candidate_number}")
  candidate_shas+=("${candidate_sha}")
done <<<"${selection}"

# `read` rather than `mapfile`: the release lanes run this on bash 5, and a
# producing host may hand it bash 3.2, where `mapfile` does not exist.
pr_number="${candidate_numbers[0]}"
merge_commit_sha="${candidate_shas[0]}"

if [[ ! "${pr_number}" =~ ^[0-9]+$ ]]; then
  fail "the closed pull request list for ${branch} did not yield a pull request number"
fi
if [[ ! "${merge_commit_sha}" =~ ^[0-9a-f]{40}$ ]]; then
  fail "merged PR #${pr_number} (label ${label}) reports merge commit ${merge_commit_sha:-<empty>}, which is not an immutable commit"
fi
if ! git cat-file -e "${merge_commit_sha}^{commit}" 2>/dev/null; then
  fail "merged PR #${pr_number} (label ${label}) merge commit ${merge_commit_sha} is not in this checkout, so its version cannot be proven"
fi

git_show_version() {
  local path="$1"
  local commit="${2:-${merge_commit_sha}}"

  git show "${commit}:${path}" 2>/dev/null
}

manifest_text="$(git_show_version "${manifest}")" \
  || fail "merged PR #${pr_number} (label ${label}) merge commit ${merge_commit_sha} has no readable ${manifest}"
recorded_version="$(MANIFEST_TEXT="${manifest_text}" python3 - <<'PY'
import json
import os

try:
    data = json.loads(os.environ["MANIFEST_TEXT"])
except json.JSONDecodeError:
    raise SystemExit(1)
print(str(data.get(".", "")).strip())
PY
)" || fail "merged PR #${pr_number} (label ${label}) merge commit ${merge_commit_sha} has an unreadable ${manifest}"
if [[ -z "${recorded_version}" ]]; then
  fail "merged PR #${pr_number} (label ${label}) merge commit ${merge_commit_sha} has no root version in ${manifest}"
fi
if [[ "${recorded_version}" != "${version}" ]]; then
  fail "merged PR #${pr_number} (label ${label}) merge commit ${merge_commit_sha} records ${recorded_version}, not ${version}"
fi

version_text="$(git_show_version VERSION)" \
  || fail "merged PR #${pr_number} (label ${label}) merge commit ${merge_commit_sha} has no readable VERSION"
recorded_version_file="$(VERSION_TEXT="${version_text}" python3 - <<'PY'
import os

line = os.environ["VERSION_TEXT"].splitlines()[0] if os.environ["VERSION_TEXT"] else ""
print(line.split("#", 1)[0].strip())
PY
)"
if [[ "${recorded_version_file}" != "${version}" ]]; then
  fail "merged PR #${pr_number} (label ${label}) merge commit ${merge_commit_sha} records VERSION ${recorded_version_file:-<empty>}, not ${version}"
fi

# --- ambiguity (FT3894-ADV-2) ----------------------------------------------
# A SECOND merged pull request carrying the label that also records this version
# makes the recovery target ambiguous. Picking the newest one would let the lane
# hang a release tag on a guess, so refuse and name every candidate instead.
matching_prs=("${pr_number}")
candidate_index=1
while [[ "${candidate_index}" -lt "${#candidate_numbers[@]}" ]]; do
  other_number="${candidate_numbers[${candidate_index}]}"
  other_sha="${candidate_shas[${candidate_index}]}"
  candidate_index=$((candidate_index + 1))
  # Every fact needed to decide whether this candidate ALSO records the version
  # is read, or the lane refuses by name. A fact this lane cannot read is never
  # read as absence: skipping an unreadable candidate would let the lane
  # conclude "only one pull request records this version" when it simply could
  # not see the other one, which is how an ambiguous recovery becomes a guessed
  # one (ADV-FT703-R0-F8).
  if [[ ! "${other_sha}" =~ ^[0-9a-f]{40}$ ]]; then
    fail "merged pull request #${other_number} carrying label ${label} reports merge commit ${other_sha:-<empty>}, which is not an immutable commit, so whether it records version ${version} cannot be read; refusing rather than treating an unreadable candidate as a non-matching one"
  fi
  if ! git cat-file -e "${other_sha}^{commit}" 2>/dev/null; then
    fail "merged pull request #${other_number} carrying label ${label} reports merge commit ${other_sha}, which is not in this checkout, so whether it records version ${version} cannot be read; refusing rather than treating an unreadable candidate as a non-matching one"
  fi
  other_manifest="$(git_show_version "${manifest}" "${other_sha}")" \
    || fail "merged pull request #${other_number} carrying label ${label} merge commit ${other_sha} has no readable ${manifest}, so whether it records version ${version} cannot be read; refusing rather than treating an unreadable candidate as a non-matching one"
  other_manifest_version="$(MANIFEST_TEXT="${other_manifest}" python3 - <<'PY'
import json
import os

try:
    data = json.loads(os.environ["MANIFEST_TEXT"])
except json.JSONDecodeError:
    raise SystemExit(1)
print(str(data.get(".", "")).strip())
PY
)" || fail "merged pull request #${other_number} carrying label ${label} merge commit ${other_sha} has an unreadable ${manifest}, so whether it records version ${version} cannot be read; refusing rather than treating an unreadable candidate as a non-matching one"
  other_version_text="$(git_show_version VERSION "${other_sha}")" \
    || fail "merged pull request #${other_number} carrying label ${label} merge commit ${other_sha} has no readable VERSION, so whether it records version ${version} cannot be read; refusing rather than treating an unreadable candidate as a non-matching one"
  other_version="$(VERSION_TEXT="${other_version_text}" python3 - <<'PY'
import os

line = os.environ["VERSION_TEXT"].splitlines()[0] if os.environ["VERSION_TEXT"] else ""
print(line.split("#", 1)[0].strip())
PY
)" || fail "merged pull request #${other_number} carrying label ${label} merge commit ${other_sha} has an unreadable VERSION, so whether it records version ${version} cannot be read; refusing rather than treating an unreadable candidate as a non-matching one"
  if [[ "${other_manifest_version}" == "${version}" && "${other_version}" == "${version}" ]]; then
    matching_prs+=("${other_number}")
  fi
done

if [[ "${#matching_prs[@]}" -gt 1 ]]; then
  joined=""
  for matching in "${matching_prs[@]}"; do
    joined="${joined:+${joined}, }#${matching}"
  done
  fail "more than one merged pull request carrying label ${label} records version ${version} (${joined}); refusing to reset a label on an ambiguous candidate"
fi

printf '%s\n' "${pr_number}"
