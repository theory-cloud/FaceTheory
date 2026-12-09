#!/usr/bin/env bash
set -euo pipefail

# Attach the required release-branch check to a generated release pull request
# and hold the verdict to one head.
#
# release-please opens and updates its pull request with the repository's
# built-in `GITHUB_TOKEN`, and GitHub does not start `pull_request` workflows for
# events caused by that token. `workflow_dispatch` is the documented exception,
# so this lane dispatches the verifying workflow against the release branch and
# holds it to the exact pull request head.
#
# A dispatched check run is an early verdict, never the ruleset. GitHub counts a
# required status check only for runs triggered by push, pull_request,
# pull_request_review, pull_request_target, deployment or deployment_status: a
# dispatched run's checks do not appear in the pull request's checks section and
# do not satisfy a required status check even when they pass at the head. The
# eligible event for a generated release pull request is the code-owner approval
# the premain/main ruleset already requires -- `promotion-hygiene.yml` runs on
# `pull_request_review: [submitted]` and reports the same context for the
# reviewed pull request. The lane therefore states that remedy whenever it marks
# a pull request ready, and it never treats its own dispatch as satisfying the
# ruleset.
#
# The lane is deliberately conservative:
#
#   - idempotent: a green context at the head is reused and nothing is
#     re-dispatched; a red context stops the lane instead of being re-run until
#     it happens to pass;
#   - head-checked: every decision is taken against the pull request's current
#     head, and a head that moves during the wait sends the lane back to verify
#     the new head;
#   - draft-locked: the pull request stays a draft until the required contexts
#     are green at one head, and it is marked ready only after a final head read
#     proves that head has not moved.
#
# It never merges, never commits, never rewrites a branch, and never creates a
# credential. Reads and the dispatch use the built-in token.

usage() {
  cat <<'USAGE'
Usage: bash scripts/sync-release-pr-checks.sh --head-branch BRANCH [options]

Options:
  --repo OWNER/REPO        Repository. Defaults to $GITHUB_REPOSITORY or theory-cloud/FaceTheory.
  --head-branch BRANCH     Generated release branch this run updated (required).
  --pr NUMBER              Pull request number; discovered from the branch when omitted.
  --config FILE            Release-lane declaration. Defaults to .github/release-lane.json.
  -h, --help               Show this help.

Environment:
  RELEASE_PR_CHECK_TIMEOUT_SECONDS   Overall wait budget (default 2700).
  RELEASE_PR_CHECK_INTERVAL_SECONDS  Poll interval (default 20).
  RELEASE_PR_DISPATCH_ATTEMPTS       Maximum dispatches per head (default 2).
  RELEASE_PR_DISPATCH_SKEW_SECONDS   Clock skew allowed when comparing a check's
                                     start time with this lane's dispatch (default 60).
  GH_BIN                             gh binary to use (default gh); a test seam.
USAGE
}

repo="${GITHUB_REPOSITORY:-theory-cloud/FaceTheory}"
head_branch=""
pr_number=""
config=".github/release-lane.json"
gh_bin="${GH_BIN:-gh}"
timeout_seconds="${RELEASE_PR_CHECK_TIMEOUT_SECONDS:-2700}"
interval_seconds="${RELEASE_PR_CHECK_INTERVAL_SECONDS:-20}"
max_dispatch_attempts="${RELEASE_PR_DISPATCH_ATTEMPTS:-2}"
dispatch_skew_seconds="${RELEASE_PR_DISPATCH_SKEW_SECONDS:-60}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo)
      [[ $# -ge 2 ]] || { echo "sync-release-pr-checks: FAIL (--repo requires a value)" >&2; exit 2; }
      repo="$2"
      shift 2
      ;;
    --head-branch)
      [[ $# -ge 2 ]] || { echo "sync-release-pr-checks: FAIL (--head-branch requires a value)" >&2; exit 2; }
      head_branch="$2"
      shift 2
      ;;
    --pr)
      [[ $# -ge 2 ]] || { echo "sync-release-pr-checks: FAIL (--pr requires a value)" >&2; exit 2; }
      pr_number="$2"
      shift 2
      ;;
    --config)
      [[ $# -ge 2 ]] || { echo "sync-release-pr-checks: FAIL (--config requires a value)" >&2; exit 2; }
      config="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "sync-release-pr-checks: FAIL (unknown argument: $1)" >&2
      exit 2
      ;;
  esac
done

fail() {
  echo "sync-release-pr-checks: FAIL ($1)" >&2
  exit 1
}

[[ -n "${head_branch}" ]] || fail "--head-branch is required"

# The declaration is the single source of truth: the same file drives the static
# guard in scripts/verify-release-pr-check-lane.sh, so a workflow and its policy
# cannot drift apart.
lane="$(LANE_HEAD_BRANCH="${head_branch}" python3 - "${config}" <<'PY'
import json
import os
import sys

path = sys.argv[1]
head_branch = os.environ["LANE_HEAD_BRANCH"]
try:
    data = json.loads(open(path, encoding="utf-8").read())
except FileNotFoundError:
    print(f"sync-release-pr-checks: FAIL (missing release-lane declaration {path})", file=sys.stderr)
    raise SystemExit(1)

entries = [item for item in data.get("generatedReleasePullRequests") or [] if item.get("head") == head_branch]
if len(entries) != 1:
    print(
        f"sync-release-pr-checks: FAIL ({path} declares {len(entries)} generated release pull requests for {head_branch})",
        file=sys.stderr,
    )
    raise SystemExit(1)
entry = entries[0]
base = str(entry.get("base") or "")
if not base:
    print(f"sync-release-pr-checks: FAIL ({head_branch} entry declares no base)", file=sys.stderr)
    raise SystemExit(1)
required = [item for item in (data.get("requiredContexts") or {}).get(base) or [] if item.get("context")]
if not required:
    print(f"sync-release-pr-checks: FAIL ({path} declares no required context for {base})", file=sys.stderr)
    raise SystemExit(1)
print(f"base={base}")
for item in required:
    print(f"context\t{item['context']}\t{item['workflow']}\t{item.get('job') or ''}")
PY
)" || exit 1

base="$(printf '%s\n' "${lane}" | awk -F= '$1 == "base" { print $2 }')"
context_rows=()
while IFS= read -r row; do
  [[ -n "${row}" ]] && context_rows+=("${row}")
done < <(printf '%s\n' "${lane}" | awk -F'\t' '$1 == "context"')

[[ -n "${base}" ]] || fail "could not resolve the release branch for ${head_branch}"
(( ${#context_rows[@]} > 0 )) || fail "could not resolve the required contexts for ${base}"

# One pull-request read, projected to the fields every decision below uses.
read_pr() {
  "${gh_bin}" api "repos/${repo}/pulls/${pr_number}" || fail "cannot read pull request #${pr_number}"
}

project_pr() {
  PR_JSON="${1}" python3 - <<'PY'
import json
import os

data = json.loads(os.environ["PR_JSON"])
head = data.get("head") or {}
print(f"state={str(data.get('state') or '')}")
print(f"draft={'true' if data.get('draft') else 'false'}")
print(f"head_sha={str(head.get('sha') or '')}")
PY
}

discover_pr() {
  local discovered count
  discovered="$("${gh_bin}" pr list \
    --repo "${repo}" \
    --state open \
    --base "${base}" \
    --head "${head_branch}" \
    --json number \
    --jq '.[].number' 2>/dev/null || true)"
  count="$(printf '%s' "${discovered}" | grep -c . || true)"
  case "${count}" in
    1)
      printf '%s\n' "${discovered}" | head -n 1
      ;;
    0)
      return 1
      ;;
    *)
      fail "more than one open ${head_branch} pull request targets ${base}"
      ;;
  esac
}

if [[ -z "${pr_number}" ]]; then
  pr_number="$(discover_pr)" || {
    echo "sync-release-pr-checks: no open ${head_branch} pull request targets ${base}; nothing to check" >&2
    exit 0
  }
fi
[[ "${pr_number}" =~ ^[0-9]+$ ]] || fail "pull request number must be numeric, got ${pr_number}"

ensure_draft() {
  local projected state draft
  projected="$(project_pr "$(read_pr)")"
  state="$(awk -F= '$1 == "state" { print $2 }' <<<"${projected}")"
  case "${state}" in
    open) ;;
    merged|closed)
      echo "sync-release-pr-checks: PR #${pr_number} is ${state}; the lane has nothing left to gate" >&2
      exit 0
      ;;
    *)
      fail "PR #${pr_number} is ${state:-unknown}"
      ;;
  esac
  draft="$(awk -F= '$1 == "draft" { print $2 }' <<<"${projected}")"
  if [[ "${draft}" != "true" ]]; then
    echo "sync-release-pr-checks: draft-locking PR #${pr_number} before the required checks run" >&2
    "${gh_bin}" pr ready "${pr_number}" --repo "${repo}" --undo >/dev/null
    draft="$(project_pr "$(read_pr)" | awk -F= '$1 == "draft" { print $2 }')"
    [[ "${draft}" == "true" ]] || fail "PR #${pr_number} could not be draft-locked"
  fi
}

# Report pass|fail|pending|none for every required context at one head, bound to
# the run that reported it. A context counts only when all of these hold:
#
#   - the check run's `name` is the required context, its `app.slug` is
#     `github-actions`, and its `details_url` resolves to a run id present in the
#     run listing *at this head*, so a same-named check from another app, another
#     workflow or another attempt cannot certify it;
#   - that run's `path` is the workflow the lane declaration requires, and its
#     `head_sha` is this head;
#   - the conclusion is `success`. `neutral` and `skipped` are not green: a job
#     skipped by an `if:` still creates a check run that certifies nothing;
#   - on a head this lane dispatched, the check started no earlier than the
#     dispatch, so an older attempt cannot answer for this one.
#
# Listings are read page by page and their totals are asserted. An API or parse
# failure is `unknown`, which the caller fails on, never "no run in flight":
# reading an unreadable listing as absence is how a queued run becomes a
# re-dispatch, and how a re-dispatch becomes a green lane.
fetch_pages() {
  # $1: API path; $2: directory for the page payloads.
  local path="$1"
  local out_dir="$2"
  local page=1
  while :; do
    local payload count
    payload="$("${gh_bin}" api "${path}&per_page=100&page=${page}")" || return 1
    printf '%s' "${payload}" >"${out_dir}/page-${page}.json"
    count="$(PAGE_FILE="${out_dir}/page-${page}.json" python3 - <<'PY'
from __future__ import annotations

import json
import os

with open(os.environ["PAGE_FILE"], encoding="utf-8") as handle:
    data = json.load(handle)
if not isinstance(data, dict):
    raise SystemExit(1)
entries = data.get("check_runs")
if entries is None:
    entries = data.get("workflow_runs")
print(len(entries or []))
PY
)" || return 1
    if [[ "${count}" == "0" ]]; then
      break
    fi
    page=$((page + 1))
    if (( page > 20 )); then
      echo "sync-release-pr-checks: FAIL (listing ${path} did not terminate after 20 pages)" >&2
      return 1
    fi
  done
}

classify_at_head() {
  local head_sha="$1"
  local dispatched_at="${2:-}"
  local listings
  listings="$(mktemp -d)"
  mkdir -p "${listings}/checks" "${listings}/runs"
  local status=0
  fetch_pages "repos/${repo}/commits/${head_sha}/check-runs?filter=latest" "${listings}/checks" || status=1
  fetch_pages "repos/${repo}/actions/runs?head_sha=${head_sha}" "${listings}/runs" || status=1

  CHECKS_DIR="${listings}/checks" \
    RUNS_DIR="${listings}/runs" \
    READ_FAILED="${status}" \
    HEAD_SHA="${head_sha}" \
    DISPATCHED_AT="${dispatched_at}" \
    DISPATCH_SKEW_SECONDS="${dispatch_skew_seconds}" \
    python3 - "${context_rows[@]}" <<'PY'
from __future__ import annotations

import datetime
import glob
import json
import os
import re
import sys

head_sha = os.environ["HEAD_SHA"]
dispatched_at = os.environ.get("DISPATCHED_AT") or ""
skew = int(os.environ.get("DISPATCH_SKEW_SECONDS") or 0)


def load_pages(directory: str, key: str) -> tuple[list, int | None]:
    merged: list = []
    total = None
    for path in sorted(glob.glob(os.path.join(directory, "page-*.json"))):
        with open(path, encoding="utf-8") as handle:
            payload = json.load(handle)
        if total is None and isinstance(payload.get("total_count"), int):
            total = payload["total_count"]
        merged.extend(payload.get(key) or [])
    return merged, total


def unknown(reason: str) -> None:
    print("unknown")
    print(f"details: {reason}")
    raise SystemExit(0)


if os.environ.get("READ_FAILED") == "1":
    unknown(f"cannot read the check-run or workflow-run listing at {head_sha}")

try:
    check_runs, check_total = load_pages(os.environ["CHECKS_DIR"], "check_runs")
    workflow_runs, run_total = load_pages(os.environ["RUNS_DIR"], "workflow_runs")
except (OSError, json.JSONDecodeError) as exc:
    unknown(f"unreadable listing at {head_sha} ({exc})")

for label, total, entries in (
    ("check runs", check_total, check_runs),
    ("workflow runs", run_total, workflow_runs),
):
    if isinstance(total, int) and total > len(entries):
        unknown(f"{label} listing is truncated ({len(entries)} of {total})")

PASS = {"success"}
FAIL = {"failure", "cancelled", "timed_out", "action_required", "stale", "startup_failure"}
RUN_URL_RE = re.compile(r"/actions/runs/([0-9]+)")

runs_by_id = {str(run.get("id") or ""): run for run in workflow_runs}
by_name: dict[str, list] = {}
for check in check_runs:
    by_name.setdefault(str(check.get("name") or ""), []).append(check)

dispatch_epoch = None
if dispatched_at:
    try:
        dispatch_epoch = (
            datetime.datetime.fromisoformat(dispatched_at.replace("Z", "+00:00")).timestamp() - skew
        )
    except ValueError:
        unknown(f"unreadable dispatch time {dispatched_at!r}")


def started_epoch(check: dict) -> float | None:
    raw = str(check.get("started_at") or "")
    try:
        return datetime.datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


failed: list[str] = []
pending: list[str] = []
missing: list[str] = []

for row in sys.argv[1:]:
    _, context, workflow, _job = row.split("\t")
    wanted_path = f".github/workflows/{workflow}"
    in_flight = [
        run
        for run in workflow_runs
        if str(run.get("path") or "") == wanted_path
        and str(run.get("head_sha") or "") == head_sha
        and str(run.get("status") or "") != "completed"
    ]

    matched: list[dict] = []
    rejected: list[str] = []
    for check in by_name.get(context) or []:
        slug = str((check.get("app") or {}).get("slug") or "")
        if slug != "github-actions":
            rejected.append(f"app={slug or '<none>'}")
            continue
        run_match = RUN_URL_RE.search(str(check.get("details_url") or ""))
        if run_match is None:
            rejected.append("details_url carries no run id")
            continue
        run = runs_by_id.get(run_match.group(1))
        if run is None:
            rejected.append(f"run {run_match.group(1)} is not a run at this head")
            continue
        if str(run.get("path") or "") != wanted_path:
            rejected.append(f"run {run_match.group(1)} is {run.get('path')}")
            continue
        if str(run.get("head_sha") or "") != head_sha:
            rejected.append(f"run {run_match.group(1)} is at {str(run.get('head_sha') or '')[:12]}")
            continue
        matched.append(check)

    if not matched:
        if in_flight:
            pending.append(context)
        elif rejected:
            missing.append(
                f"{context} (no {wanted_path} run at this head reported it; saw "
                f"{', '.join(sorted(set(rejected)))})"
            )
        else:
            missing.append(context)
        continue

    conclusions = {str(check.get("conclusion") or "") for check in matched}
    statuses = {str(check.get("status") or "") for check in matched}
    bad = {value for value in conclusions if value in FAIL}
    if bad:
        failed.append(f"{context}={'+'.join(sorted(bad))}")
        continue
    if statuses - {"completed"}:
        pending.append(context)
        continue
    if conclusions - PASS:
        failed.append(
            f"{context}={','.join(sorted(conclusions))} (this conclusion certifies no run)"
        )
        continue
    if dispatch_epoch is not None:
        starts = [value for value in (started_epoch(check) for check in matched) if value is not None]
        if not starts:
            pending.append(f"{context} (no readable start time)")
            continue
        if max(starts) < dispatch_epoch:
            pending.append(f"{context} (only a pre-dispatch attempt is green)")
            continue
    continue

if failed:
    print("fail")
    print("failed: " + ", ".join(failed))
elif missing:
    print("none")
    print("missing: " + ", ".join(missing))
elif pending:
    print("pending")
    print("pending: " + ", ".join(pending))
else:
    print("pass")
PY
  rm -rf "${listings}"
}

dispatch_contexts() {
  local row context workflow
  for row in "${context_rows[@]}"; do
    IFS=$'\t' read -r _ context workflow _job <<<"${row}"
    echo "sync-release-pr-checks: dispatching ${workflow} for ${head_branch} to verify ${context} on PR #${pr_number}" >&2
    "${gh_bin}" workflow run "${workflow}" \
      --repo "${repo}" \
      --ref "${head_branch}" \
      -f "release_pr_number=${pr_number}" || {
      fail "could not dispatch ${workflow} for ${head_branch}"
    }
  done
}

rollup_reports_context() {
  local rollup_json
  rollup_json="$("${gh_bin}" pr view "${pr_number}" --repo "${repo}" --json statusCheckRollup 2>/dev/null || echo '{"statusCheckRollup":null}')"
  ROLLUP_JSON="${rollup_json}" python3 - "${context_rows[@]}" <<'PY'
import json
import os
import sys

data = json.loads(os.environ["ROLLUP_JSON"]).get("statusCheckRollup")
if data is None:
    print("absent")
    raise SystemExit(0)
entries = {}
for item in data:
    name = str(item.get("name") or item.get("context") or "")
    entries.setdefault(name, []).append(item)
wanted = [row.split("\t")[1] for row in sys.argv[1:]]
green = all(
    any(
        str(item.get("conclusion") or "") == "success"
        or str(item.get("state") or "") == "SUCCESS"
        for item in entries.get(name) or []
    )
    for name in wanted
)
print("present" if green else "absent")
PY
}

deadline=$((SECONDS + timeout_seconds))
dispatch_attempts=0
dispatched_head=""
dispatched_at=""
ensure_draft

while :; do
  projected="$(project_pr "$(read_pr)")"
  state="$(awk -F= '$1 == "state" { print $2 }' <<<"${projected}")"
  case "${state}" in
    open) ;;
    merged|closed)
      echo "sync-release-pr-checks: PR #${pr_number} is ${state}; the lane has nothing left to gate" >&2
      exit 0
      ;;
    *)
      fail "PR #${pr_number} is ${state:-unknown}"
      ;;
  esac
  head_sha="$(awk -F= '$1 == "head_sha" { print $2 }' <<<"${projected}")"
  [[ "${head_sha}" =~ ^[0-9a-f]{40}$ ]] || fail "PR #${pr_number} head is not a commit SHA"

  status_file="$(mktemp)"
  same_head_dispatch_at=""
  if [[ "${head_sha}" == "${dispatched_head}" ]]; then
    same_head_dispatch_at="${dispatched_at}"
  fi
  classify_at_head "${head_sha}" "${same_head_dispatch_at}" >"${status_file}" || true
  status="$(head -n 1 "${status_file}")"
  details="$(tail -n +2 "${status_file}")"
  rm -f "${status_file}"

  if [[ "${head_sha}" != "${dispatched_head}" ]]; then
    dispatch_attempts=0
    dispatched_head="${head_sha}"
    dispatched_at=""
  fi

  case "${status}" in
    pass)
      # The head that passed is the head that gets marked ready. A head that
      # moved since the check ran is re-read here and verified again by the next
      # iteration instead of being certified on stale proof.
      if [[ "$(project_pr "$(read_pr)" | awk -F= '$1 == "head_sha" { print $2 }')" != "${head_sha}" ]]; then
        echo "sync-release-pr-checks: head moved while ${head_sha} was green; verifying the new head" >&2
        continue
      fi
      echo "sync-release-pr-checks: required checks are green at ${head_sha}"
      break
      ;;
    fail)
      echo "sync-release-pr-checks: FAIL (required checks already failed at ${head_sha}; the lane never re-dispatches around a red check)" >&2
      [[ -n "${details}" ]] && echo "${details}" >&2
      exit 1
      ;;
    none)
      if (( dispatch_attempts >= max_dispatch_attempts )); then
        echo "sync-release-pr-checks: FAIL (dispatched ${dispatch_attempts} times and still no required check at ${head_sha})" >&2
        [[ -n "${details}" ]] && echo "${details}" >&2
        exit 1
      fi
      dispatch_attempts=$((dispatch_attempts + 1))
      dispatched_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      dispatch_contexts
      sleep "${interval_seconds}"
      ;;
    pending)
      if (( SECONDS >= deadline )); then
        echo "sync-release-pr-checks: FAIL (timed out waiting for required checks at ${head_sha})" >&2
        [[ -n "${details}" ]] && echo "${details}" >&2
        exit 1
      fi
      echo "sync-release-pr-checks: waiting for required checks at ${head_sha} (${details:-pending})"
      sleep "${interval_seconds}"
      ;;
    *)
      echo "${details}" >&2 || true
      fail "could not read required check status at ${head_sha}"
      ;;
  esac
done

if [[ "$(project_pr "$(read_pr)" | awk -F= '$1 == "draft" { print $2 }')" != "true" ]]; then
  ensure_draft
fi

echo "sync-release-pr-checks: marking PR #${pr_number} ready at ${head_sha}"
"${gh_bin}" pr ready "${pr_number}" --repo "${repo}" >/dev/null

ready_head="$(project_pr "$(read_pr)" | awk -F= '$1 == "head_sha" { print $2 }')"
if [[ "${ready_head}" != "${head_sha}" ]]; then
  "${gh_bin}" pr ready "${pr_number}" --repo "${repo}" --undo >/dev/null || true
  fail "PR #${pr_number} head changed while marking ready; restored the draft lock"
fi
if [[ "$(project_pr "$(read_pr)" | awk -F= '$1 == "draft" { print $2 }')" != "false" ]]; then
  fail "PR #${pr_number} could not be marked ready"
fi

# The dispatch above is this lane's early, head-bound verdict; it is not the
# ruleset. GitHub counts a required status check only for runs from an eligible
# event, so the required context is reported by the code-owner approval this
# pull request needs at this head, which runs promotion-hygiene.yml on
# pull_request_review: [submitted].
echo "sync-release-pr-checks: WARN (PR #${pr_number} is ready at ${head_sha}; the dispatched check runs above never satisfy the ruleset, because the required context is reported by the code-owner approval of this pull request at ${head_sha}, which runs promotion-hygiene.yml on pull_request_review: [submitted])" >&2

# The pull request rollup is where the eligible-event difference shows: a
# dispatched check run never appears there, so an absent entry is the expected
# state until that approval lands, not a missing check.
if [[ "$(rollup_reports_context)" != "present" ]]; then
  echo "sync-release-pr-checks: WARN (PR #${pr_number} does not list every required context in its pull request rollup at ${head_sha}; the code-owner approval named above is what adds it)" >&2
fi

echo "sync-release-pr-checks: PASS (PR #${pr_number} ready at ${head_sha} with green required checks)"
