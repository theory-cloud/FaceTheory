#!/usr/bin/env bash
# Purpose: prove the release-recovery lookup is a fact lookup.
#
# The lane used to recover a missing tag by matching the merged release PR's
# exact title through the search API, which answers nothing minutes after a merge
# (THE-3892). This test drives the shipped script against a stubbed `gh` whose
# search path answers nothing while its REST pulls list holds the merged pull
# request, so the two behaviours are compared on identical inputs:
#
#   1. the shipped lookup finds the merged pull request with zero search calls,
#      zero title reads and zero `--label`/`--search` flags;
#   2. the base lane's recorded pipeline, run verbatim against the same stub,
#      finds nothing and refuses a release whose release PR merged;
#   3. a merged pull request whose merge commit is absent from the checkout is
#      refused by name;
#   4. a merged pull request whose merge commit records a different version is
#      refused by name;
#   5. no merged pull request carrying the label prints nothing and exits 0, so
#      the caller keeps deciding what that means.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

fail() {
  echo "test-release-recovery-pr: FAIL ($*)" >&2
  exit 1
}

work_dir="$(mktemp -d)"
trap 'rm -rf "${work_dir}"' EXIT

stub_dir="${work_dir}/stub"
mkdir -p "${stub_dir}"
stub_log="${work_dir}/gh-invocations.log"
: >"${stub_log}"
export STUB_LOG="${stub_log}"

cat >"${stub_dir}/gh" <<'STUB'
#!/usr/bin/env bash
# A stubbed `gh`: the search path answers nothing (GitHub's index has not caught
# up), and the REST pulls list answers with a recorded payload.
printf '%s\n' "$*" >>"${STUB_LOG}"
case "$*" in
  *"pr list"*) exit 0 ;;
  *"pr view"*) exit 0 ;;
  *"api "*"pulls?state=closed"*) cat "${STUB_PAYLOAD}"; exit 0 ;;
esac
printf '[]\n'
STUB
chmod +x "${stub_dir}/gh"

# --- fixture repository ----------------------------------------------------
# A linear history with two release commits, so both a matching and a
# non-matching merge commit are present in the checkout.
fixture="${work_dir}/fixture"
git init --quiet "${fixture}"
(
  cd "${fixture}"
  git config user.email self-test@example.invalid
  git config user.name "FaceTheory Release Self Test"
  export GIT_AUTHOR_DATE="2026-06-19T00:00:00Z" GIT_COMMITTER_DATE="2026-06-19T00:00:00Z"

  printf 'seed\n' >"seed.txt"
  git add seed.txt
  git commit --quiet -m 'chore: seed release baseline'

  write_release_tree() {
    local version="$1"
    printf '%s # x-release-please-version\n' "${version}" >VERSION
    printf '{".\": "%s"}\n' "${version}" >.release-please-manifest.json
    git add VERSION .release-please-manifest.json
    git commit --quiet -m "chore(main): release ${version}"
    git rev-parse HEAD
  }

  write_release_tree 6.0.0 >/dev/null
  write_release_tree 6.0.1 >"${work_dir}/sha-6.0.1"
  write_release_tree 6.1.0 >"${work_dir}/sha-6.1.0"
  git checkout --quiet --detach
  git rev-parse HEAD >"${work_dir}/sha-head"
)
match_sha="$(cat "${work_dir}/sha-6.0.1")"
other_sha="$(cat "${work_dir}/sha-6.1.0")"
absent_sha="0123456789abcdef0123456789abcdef01234567"

write_payload() {
  local path="$1"
  shift
  python3 - "${path}" "$@" <<'PY'
import json
import sys

path = sys.argv[1]
entries = []
for spec in sys.argv[2:]:
    number, merged_at, label, sha = spec.split("|")
    entries.append(
        {
            "number": int(number),
            "merged_at": merged_at,
            "merge_commit_sha": sha,
            "title": "a title the lane must never read",
            "labels": [{"name": label}],
        }
    )
with open(path, "w", encoding="utf-8") as handle:
    json.dump(entries, handle)
PY
}

run_lookup() {
  local payload="$1"
  local version="$2"
  shift 2

  STUB_PAYLOAD="${payload}" \
  GH_BIN="${stub_dir}/gh" \
  REPO_ROOT="${fixture}" \
    bash "${repo_root}/scripts/release-recovery-pr.sh" \
      --branch main \
      --label "autorelease: tagged" \
      --manifest .release-please-manifest.json \
      --version "${version}" \
      --repository theory-cloud/FaceTheory \
      "$@"
}

payload="${work_dir}/pulls.json"
write_payload "${payload}" \
  "101|2026-12-10T00:00:00Z|autorelease: tagged|$(git -C "${fixture}" rev-parse HEAD~2)" \
  "102|2026-12-16T16:33:42Z|autorelease: tagged|${match_sha}" \
  "103|2026-12-17T00:00:00Z|unrelated-label|${other_sha}"

: >"${stub_log}"
found="$(run_lookup "${payload}" 6.0.1)"
[[ "${found}" == "102" ]] ||
  fail "the fact lookup must select the newest merged pull request carrying the label and recording 6.0.1, got '${found}'"
echo "test-release-recovery-pr: PASS (the merged release PR is found by label and merge-commit version)"

if grep -Eq 'pr list|--search|in:title' "${stub_log}"; then
  cat "${stub_log}" >&2
  fail "the lookup must not use the search path or read a title"
fi
echo "test-release-recovery-pr: PASS (zero search-path calls, zero title reads)"

if grep -Eq 'number,title|\.title|EXPECTED_TITLE' "${stub_log}"; then
  cat "${stub_log}" >&2
  fail "the lookup must never ask GitHub for a title"
fi
echo "test-release-recovery-pr: PASS (no title field is requested from GitHub)"

# --- control: the base lane's recorded pipeline on the same inputs ----------
# The base release lane's lookup, verbatim: `gh pr list --state merged --base
# <branch> --label <label> --json number,title --jq 'map(select(.title ==
# env.EXPECTED_TITLE)) | .[0].number // ""'`. Against the same stub it finds
# nothing, so the base lane refused a release whose release PR had merged.
base_lookup() {
  local label="$1"
  local expected_title="$2"

  EXPECTED_TITLE="${expected_title}" PATH="${stub_dir}:${PATH}" "${stub_dir}/gh" pr list \
    --state merged \
    --base main \
    --label "${label}" \
    --limit 50 \
    --json number,title \
    --jq 'map(select(.title == env.EXPECTED_TITLE)) | .[0].number // ""'
}

base_found="$(base_lookup "autorelease: tagged" "chore(main): release 6.0.1")"
[[ -z "${base_found}" ]] ||
  fail "the control must model the base lookup finding nothing through the search path, got '${base_found}'"
echo "test-release-recovery-pr: PASS (control: the base title lookup finds nothing while the REST list holds the merged PR)"

# --- refusals --------------------------------------------------------------
absent_payload="${work_dir}/pulls-absent.json"
write_payload "${absent_payload}" "104|2026-12-16T16:33:42Z|autorelease: tagged|${absent_sha}"
if output="$(run_lookup "${absent_payload}" 6.0.1 2>&1)"; then
  fail "a merge commit absent from the checkout must be refused, got '${output}'"
fi
[[ "${output}" == *"is not in this checkout"* ]] ||
  fail "a merge commit absent from the checkout must be refused by name, got '${output}'"
echo "test-release-recovery-pr: PASS (a merge commit absent from the checkout is refused by name)"

mismatch_payload="${work_dir}/pulls-mismatch.json"
write_payload "${mismatch_payload}" "105|2026-12-17T00:00:00Z|autorelease: tagged|${other_sha}"
if output="$(run_lookup "${mismatch_payload}" 6.0.1 2>&1)"; then
  fail "a merge commit recording a different version must be refused, got '${output}'"
fi
[[ "${output}" == *"records 6.1.0, not 6.0.1"* ]] ||
  fail "a merge commit recording a different version must be refused by name, got '${output}'"
echo "test-release-recovery-pr: PASS (a merge commit recording a different version is refused by name)"

empty_payload="${work_dir}/pulls-empty.json"
write_payload "${empty_payload}" "106|2026-12-17T00:00:00Z|autorelease: pending|${match_sha}"
empty_found="$(run_lookup "${empty_payload}" 6.0.1)"
[[ -z "${empty_found}" ]] ||
  fail "no merged pull request carrying the label must print nothing, got '${empty_found}'"
echo "test-release-recovery-pr: PASS (no merged pull request carrying the label prints nothing and exits 0)"

# --- control: two merged pull requests recording the same version -----------
# FT3894-ADV-2: the lane used to silently take the newest match and reset the
# label. With two merged release pull requests recording the same version the
# target is ambiguous, so it must refuse by name and name both candidates.
amb_fixture="${work_dir}/fixture-ambiguous"
git init --quiet "${amb_fixture}"
(
  cd "${amb_fixture}"
  git config user.email self-test@example.invalid
  git config user.name "FaceTheory Release Self Test"
  export GIT_AUTHOR_DATE="2026-06-20T00:00:00Z" GIT_COMMITTER_DATE="2026-06-20T00:00:00Z"

  printf 'seed\n' >seed.txt
  git add seed.txt
  git commit --quiet -m 'chore: seed ambiguous baseline'

  printf '6.0.1 # x-release-please-version\n' >VERSION
  printf '{".\": "6.0.1"}\n' >.release-please-manifest.json
  git add VERSION .release-please-manifest.json
  git commit --quiet -m 'chore(main): release 6.0.1'
  git rev-parse HEAD >"${work_dir}/amb-first"

  printf '6.0.1 # x-release-please-version\n' >VERSION
  printf '{".\": "6.0.1"}\n' >.release-please-manifest.json
  printf 'second\n' >second.txt
  git add VERSION .release-please-manifest.json second.txt
  git commit --quiet -m 'chore(main): release 6.0.1 (re-covered)'
  git rev-parse HEAD >"${work_dir}/amb-second"
)
amb_first="$(cat "${work_dir}/amb-first")"
amb_second="$(cat "${work_dir}/amb-second")"

ambiguous_payload="${work_dir}/pulls-ambiguous.json"
write_payload "${ambiguous_payload}" \
  "201|2026-12-10T00:00:00Z|autorelease: tagged|${amb_first}" \
  "202|2026-12-16T00:00:00Z|autorelease: tagged|${amb_second}"

if output="$(
  STUB_PAYLOAD="${ambiguous_payload}" \
  GH_BIN="${stub_dir}/gh" \
  REPO_ROOT="${amb_fixture}" \
    bash "${repo_root}/scripts/release-recovery-pr.sh" \
      --branch main \
      --label "autorelease: tagged" \
      --manifest .release-please-manifest.json \
      --version 6.0.1 \
      --repository theory-cloud/FaceTheory \
      2>&1
)"; then
  fail "two merged pull requests recording the same version must be refused, got '${output}'"
fi
[[ "${output}" == *"more than one merged pull request"* ]] ||
  fail "two merged pull requests recording the same version must be refused by name, got '${output}'"
[[ "${output}" == *"#201"* && "${output}" == *"#202"* ]] ||
  fail "the ambiguity refusal must name both candidate pull requests, got '${output}'"
echo "test-release-recovery-pr: PASS (two merged pull requests recording the same version are refused by name)"

# --- control: an exhausted closed-PR window (FT3894-ADV-3) ------------------
# A window of one page of one pull request that comes back full means there may
# be older matches outside the window; the lane must refuse by name instead of
# reporting "no merged release PR".
short_payload="${work_dir}/pulls-short.json"
write_payload "${short_payload}" "301|2026-12-16T00:00:00Z|unrelated-label|${match_sha}"
if output="$(
  STUB_PAYLOAD="${short_payload}" \
  GH_BIN="${stub_dir}/gh" \
  REPO_ROOT="${fixture}" \
    bash "${repo_root}/scripts/release-recovery-pr.sh" \
      --branch main \
      --label "autorelease: tagged" \
      --manifest .release-please-manifest.json \
      --version 6.0.1 \
      --repository theory-cloud/FaceTheory \
      --per-page 1 \
      --max-pages 1 \
      2>&1
)"; then
  fail "an exhausted closed-PR window must be refused, got '${output}'"
fi
[[ "${output}" == *"window"*"is exhausted"* ]] ||
  fail "an exhausted closed-PR window must be refused by name, got '${output}'"
echo "test-release-recovery-pr: PASS (an exhausted closed-PR window is refused by name)"

# --- the shipped release lanes carry no lookup at all ----------------------
for workflow in .github/workflows/release.yml .github/workflows/prerelease.yml; do
  if grep -Eq 'gh pr list|--search|in:title|select\(\.title' "${workflow}"; then
    fail "${workflow} must not look a merged release PR up through the search path or by title"
  fi
done
echo "test-release-recovery-pr: PASS (neither release lane carries a title or search lookup)"

# --- control: an unreadable ambiguity candidate (ADV-FT703-R0-F8) -----------
# 202 records 6.0.1 and is readable. 203 carries the same label but reports a
# merge commit this checkout does not have, so whether 203 also records 6.0.1
# cannot be read. Before the fix the lane `continue`d past 203 as if it were a
# non-match and printed 202; a fact this lane cannot read is never read as
# absence, so it must refuse by name and say why.
unreadable_payload="${work_dir}/pulls-ambiguity-unreadable.json"
write_payload "${unreadable_payload}" \
  "202|2026-12-16T00:00:00Z|autorelease: tagged|${amb_second}" \
  "203|2026-12-10T00:00:00Z|autorelease: tagged|${absent_sha}"

if output="$(
  STUB_PAYLOAD="${unreadable_payload}" \
  GH_BIN="${stub_dir}/gh" \
  REPO_ROOT="${amb_fixture}" \
    bash "${repo_root}/scripts/release-recovery-pr.sh" \
      --branch main \
      --label "autorelease: tagged" \
      --manifest .release-please-manifest.json \
      --version 6.0.1 \
      --repository theory-cloud/FaceTheory \
      2>&1
)"; then
  fail "a labelled candidate whose merge commit is absent from the checkout must be refused, got '${output}'"
fi
[[ "${output}" == *"#203"* ]] ||
  fail "the refusal must name the unreadable candidate pull request, got '${output}'"
[[ "${output}" == *"cannot be read"* ]] ||
  fail "the refusal must say the candidate's version cannot be read, got '${output}'"
[[ "${output}" == *"rather than treating an unreadable candidate as a non-matching one"* ]] ||
  fail "the refusal must state the fail-closed rule, got '${output}'"
echo "test-release-recovery-pr: PASS (an unreadable ambiguity candidate is refused, never skipped)"

echo "test-release-recovery-pr: PASS"

