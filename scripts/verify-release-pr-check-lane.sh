#!/usr/bin/env bash
set -euo pipefail

# REL guard: every generated release pull request has an automatic dispatch path
# for every required context of its base branch, bound to the pull request head.
#
# The failure this prevents is a release lane that looks wired but cannot gate
# itself. release-please creates its pull requests with the built-in
# `GITHUB_TOKEN`, and GitHub starts no `pull_request` workflow for events that
# token causes, so a required context never reports. Closing and reopening the
# pull request, or a human dispatching the workflow by hand, used to be the only
# repairs. Dispatch alone is also not enough: a required status check counts only
# for a run from an eligible event, so the lane pairs the dispatch with the
# code-owner review the release ruleset already requires. The declaration in
# `.github/release-lane.json` names, per base branch, the required contexts and
# the workflow that reports each one; this guard proves that:
#
#   1. every workflow that creates a generated release pull request declares the
#      permission to create pull requests and to dispatch workflows;
#   2. it invokes scripts/sync-release-pr-checks.sh for the exact head branch the
#      declaration names;
#   3. each required context is a job id in a workflow that has a
#      workflow_dispatch path taking the pull request number and binding the run
#      to that pull request's head, so a run can never certify a different tree;
#   4. each required context also has an eligible-event path for that base: the
#      code-owner review of the pull request starts the same workflow on the
#      reviewed head (`pull_request_review: [submitted]`), and the reporting job
#      carries no `if:` that could skip it. A dispatched run never satisfies a
#      required status check, so without this path the lane would look green and
#      gate nothing;
#   5. no workflow reintroduces a release-please token fallback: the lane runs on
#      the built-in token only.
#
# The self-test proves the guard is not vacuous: it mutates copies of the real
# workflows and declaration and requires each mutation to fail.
#
# Usage: bash scripts/verify-release-pr-check-lane.sh [--self-test] [--root DIR]

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
self_test=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --self-test)
      self_test=true
      shift
      ;;
    --root)
      [[ $# -ge 2 ]] || { echo "release-pr-check-lane: FAIL (--root requires a value)" >&2; exit 2; }
      root="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'USAGE'
Usage: bash scripts/verify-release-pr-check-lane.sh [--self-test] [--root DIR]

Fails when a generated release pull request has no head-bound dispatch path for
one of its base branch's required contexts. --self-test additionally proves the
guard rejects hostile shapes.
USAGE
      exit 0
      ;;
    *)
      echo "release-pr-check-lane: FAIL (unknown argument: $1)" >&2
      exit 2
      ;;
  esac
done

failures=0
report() {
  echo "release-pr-check-lane: $1" >&2
  failures=$((failures + 1))
}

# A required status check counts only for a run from push, pull_request,
# pull_request_review, pull_request_target, deployment or deployment_status. A
# generated release pull request produces exactly one eligible run: the
# code-owner review its release ruleset already requires. The reporting workflow
# must therefore run on that event for the reviewed base, and the reporting job
# must not carry an `if:` that can skip it -- a skipped job reports no context.
eligible_event_checks() {
  local verifier_workflow="$1"
  local base="$2"
  local context="$3"
  local job="$4"
  local path="${workflows}/${verifier_workflow}"
  local output
  local status=0
  output="$(python3 - "${path}" "${base}" "${context}" "${job}" <<'PY' 2>&1
from __future__ import annotations

import re
import sys
from pathlib import Path

path = Path(sys.argv[1])
base = sys.argv[2]
context = sys.argv[3]
job = sys.argv[4]
lines = path.read_text(encoding="utf-8").splitlines()
problems: list[str] = []


def fail(message: str) -> None:
    problems.append(f"{path.name} {message}")


REVIEW_ACTIVITIES = {"submitted", "edited", "dismissed"}
REVIEW_EVENT_NAMES = ("pull_request_review", "pull_request_review_comment")


BLOCK_SCALAR_VALUES = frozenset({"|", "|-", "|+", ">", ">-", ">+"})
# The review activity a job-level condition may name, and the ones that make a
# required context skip rather than report. `approved` is in this set because the
# head rule has to run for *every* submitted review: a context that only reports
# on approval leaves a stale green behind when the approval is later dismissed.
REVIEW_STATES = ("approved", "changes_requested", "dismissed", "commented", "pending")
PAYLOAD_CONJUNCT = re.compile(r"github\.event\.(?:review|pull_request)\.[A-Za-z_.]+")


def job_level_conditions(body: list[str]) -> list[str]:
    """Every job-level `if:` on a job, under any YAML spelling.

    `if :` (a space before the colon), a quoted key and a block scalar are all
    the same key to YAML, so they are all read here. A key this reader could not
    see is a condition it could not refuse, which is how a disjunction that
    excluded the code-owner review used to pass.
    """
    found: list[str] = []
    index = 0
    while index < len(body):
        line = body[index]
        match = re.match(r"^    (?:if|[\"']if[\"'])[ \t]*:[ \t]*(?P<value>.*)$", line)
        index += 1
        if match is None:
            continue
        value = match.group("value").strip()
        if value not in BLOCK_SCALAR_VALUES:
            found.append(value)
            continue
        collected: list[str] = []
        while index < len(body):
            candidate = body[index]
            if candidate.strip() and not candidate.startswith("      "):
                break
            if candidate.strip():
                collected.append(candidate.strip())
            index += 1
        found.append(" ".join(collected))
    return found


def review_condition_errors(raw: str) -> list[str]:
    """Why this job-level condition is not the approved one, term by term.

    The approved plan for the promoting job carries no job-level condition at
    all: the lane decision inside the job is what scopes a run, and the job always
    reports. A condition can therefore only take work away, so each reading of it
    is refused - and the specific defect is named first, so the refusal is about
    the term that broke it rather than about the presence of a condition.
    """
    expression = raw.strip()
    if expression.startswith("${{") and expression.endswith("}}"):
        expression = expression[3:-2].strip()
    if not expression:
        return ["it is empty"]
    errors: list[str] = []
    states = re.findall(r"['\"](?P<state>" + "|".join(REVIEW_STATES) + r")['\"]", expression)
    if PAYLOAD_CONJUNCT.search(expression) and states:
        errors.append(
            "it narrows the code-owner activity set to "
            + ", ".join(sorted(set(states)))
            + ", so a submitted review that is later dismissed, or one that asks for "
            "changes, would leave this context reported or never reported at all"
        )
    if "!" in expression:
        errors.append("it negates a term")
    if re.search(r"(?<![A-Za-z0-9_-])(false|0)(?![A-Za-z0-9_-])", expression):
        errors.append("it carries a constant-false term")
    named_review = [name for name in REVIEW_EVENT_NAMES if name in expression]
    if not errors:
        if named_review:
            errors.append(
                "it is still a condition on the review event, and the approved plan carries "
                "none: the base-branch decision inside the job is what scopes a run"
            )
        else:
            errors.append(
                "a job-level condition is not part of the approved plan; it can only take "
                "work away from a job that must always report this context"
            )
    return errors


def event_block(name: str) -> list[str] | None:
    for index, line in enumerate(lines):
        if line.rstrip() == f"  {name}:":
            block: list[str] = []
            for candidate in lines[index + 1 :]:
                if candidate.strip() == "":
                    continue
                if not candidate.startswith("    "):
                    break
                block.append(candidate)
            return block
    return None


def values(block: list[str], key: str) -> list[str] | None:
    """The list under `key`, from an inline `[...]` or a block `- item` list."""
    for index, line in enumerate(block):
        match = re.match(rf"^    {re.escape(key)}:[ \t]*(.*)$", line)
        if match is None:
            continue
        inline = match.group(1).strip()
        if inline.startswith("[") and inline.endswith("]"):
            return [item.strip().strip("'\"") for item in inline[1:-1].split(",") if item.strip()]
        collected = []
        for candidate in block[index + 1 :]:
            item = re.match(r"^      -[ \t]+(.+?)[ \t]*$", candidate)
            if item is None:
                break
            collected.append(item.group(1).strip().strip("'\""))
        return collected
    return None


def block_under(heading: str) -> list[str] | None:
    """Return the lines under a two-space YAML key, blanks included.

    A blank line is part of a block (`run: |` bodies contain them), so the
    reader skips blanks instead of ending there; the previous inline scans
    stopped at the first one and could not see a job-level `if:` below it.
    """
    for index, line in enumerate(lines):
        if line.rstrip() != heading:
            continue
        collected: list[str] = []
        for candidate in lines[index + 1 :]:
            if candidate.strip() and not candidate.startswith((" ", "\t")):
                break
            if re.match(r"^  [A-Za-z0-9_-]+:[ \t]*$", candidate):
                break
            collected.append(candidate)
        return collected
    return None


review = event_block("pull_request_review")
if review is None:
    fail(
        "has no pull_request_review trigger, so the code-owner review of a generated "
        f"release pull request cannot make {context} a required check"
    )
else:
    types = values(review, "types")
    if not types or "submitted" not in types:
        fail("does not subscribe its pull_request_review trigger to the submitted activity")
    # GitHub delivers exactly these activities for pull_request_review. A type
    # GitHub never emits is not a narrower subscription: it is an unsupported
    # filter that silently changes nothing, so a workflow gated "on approved" is
    # gated on `submitted` in practice while reading as something else.
    unsupported = [value for value in types if value not in REVIEW_ACTIVITIES]
    if unsupported:
        fail(
            "declares pull_request_review activities GitHub never delivers "
            f"({unsupported}); supported activities are {sorted(REVIEW_ACTIVITIES)}"
        )
    # `branches:` on pull_request_review is documentary: GitHub applies branch
    # filters to `pull_request`, not to this event, so a submitted review on any
    # pull request starts the workflow. The binding decision is the in-job lane
    # step, so that is what is required here. When the workflow does carry the
    # list, it must still name this base, because the two statements must agree.
    branches = values(review, "branches")
    if branches is not None and base not in branches:
        fail(
            f"documents its pull_request_review scope as {branches}, which omits this base "
            f"{base!r}; the documentary list and the served base must agree"
        )

# The event cannot be branch-filtered, so the workflow must decide the lane in
# the job and gate every check behind that decision. Without this, a submitted
# review on a staging pull request would run release checks against a
# non-release base -- or, worse, a "clean no-op" arm could be read as a pass.
lane_decision = block_under(f"  {job}:")
if lane_decision is None:
    fail(f"has no job {job!r} to carry the lane decision")
else:
    lane_body = "\n".join(lane_decision)
    if "steps.lane.outputs.release_lane" not in lane_body:
        fail(
            "does not gate its checks on a lane decision for the base branch, which is the "
            "only scoping a pull_request_review trigger supports"
        )
    if 'case "${EVENT_NAME}" in' not in lane_body:
        fail("does not read the event name when deciding the lane")

job_block: list[str] | None = block_under(f"  {job}:")

if job_block is not None:
    # A job-level condition is read under every YAML spelling and judged by its
    # parsed terms. Naming the event is not enough: `!=` on the event, a `false &&`
    # conjunct, a payload conjunct that narrows the activity set, and a key
    # spelled `if :` all name or hide the review event while excluding it, and
    # each of those used to pass this guard.
    for condition in job_level_conditions(job_block):
        reasons = review_condition_errors(condition)
        if reasons:
            fail(
                f"job {job} carries a job-level condition `{condition}`, which can exclude "
                f"pull_request_review: " + "; ".join(reasons) + f", so the code-owner review "
                f"would never report {context}"
            )

for problem in problems:
    print(problem)
if problems:
    raise SystemExit(1)
PY
)" || status=$?
  if (( status != 0 )); then
    while IFS= read -r line; do
      [[ -n "${line}" ]] && report "${line}"
    done <<<"${output}"
  fi
}

config="${root}/.github/release-lane.json"
workflows="${root}/.github/workflows"

if [[ ! -f "${config}" ]]; then
  echo "release-pr-check-lane: FAIL (missing ${config})" >&2
  exit 1
fi

# Emit one line per (head, base, context, workflow, job) and one per producer.
# The parsing lives in one place so the guard and the lane script cannot read the
# declaration differently.
plan="$(python3 - "${config}" <<'PY'
import json
import sys

try:
    data = json.loads(open(sys.argv[1], encoding="utf-8").read())
except json.JSONDecodeError as exc:
    print(f"release-pr-check-lane: FAIL (declaration is not JSON: {exc})", file=sys.stderr)
    raise SystemExit(1)

if data.get("schemaVersion") != 1:
    print("release-pr-check-lane: FAIL (declaration schemaVersion must be 1)", file=sys.stderr)
    raise SystemExit(1)

contexts = data.get("requiredContexts") or {}
producers = data.get("generatedReleasePullRequests") or []
if not producers:
    print("release-pr-check-lane: FAIL (declaration names no generated release pull request)", file=sys.stderr)
    raise SystemExit(1)

for entry in producers:
    head = str(entry.get("head") or "")
    base = str(entry.get("base") or "")
    workflow = str(entry.get("workflow") or "")
    if not head or not base or not workflow:
        print("release-pr-check-lane: FAIL (a producer entry is missing head, base or workflow)", file=sys.stderr)
        raise SystemExit(1)
    print(f"producer\t{head}\t{base}\t{workflow}")
    required = [item for item in contexts.get(base) or [] if item.get("context")]
    if not required:
        print(
            f"release-pr-check-lane: FAIL ({base} declares no required context, so {head} has nothing to satisfy)",
            file=sys.stderr,
        )
        raise SystemExit(1)
    for item in required:
        print(
            f"context\t{base}\t{item['context']}\t{str(item.get('workflow') or '')}\t{str(item.get('job') or '')}"
        )
PY
)" || exit 1

while IFS=$'\t' read -r kind a b c d; do
  case "${kind}" in
    producer)
      head="${a}"
      producer_workflow="${c}"
      path="${workflows}/${producer_workflow}"
      if [[ ! -f "${path}" ]]; then
        report "declared producer ${producer_workflow} does not exist"
        continue
      fi
      if ! grep -Eq '^[[:space:]]+pull-requests:[[:space:]]*write[[:space:]]*$' "${path}"; then
        report "${producer_workflow} creates a pull request but does not declare pull-requests: write"
      fi
      if ! grep -Eq '^[[:space:]]+actions:[[:space:]]*write[[:space:]]*$' "${path}"; then
        report "${producer_workflow} dispatches the verifying workflow but does not declare actions: write"
      fi
      if ! grep -Fq -- "--head-branch ${head}" "${path}"; then
        report "${producer_workflow} does not run scripts/sync-release-pr-checks.sh for ${head}"
      fi
      if ! grep -Fq "scripts/sync-release-pr-checks.sh" "${path}"; then
        report "${producer_workflow} does not attach the required checks to its generated pull request"
      fi
      ;;
    context)
      context="${b}"
      verifier_workflow="${c}"
      job="${d}"
      path="${workflows}/${verifier_workflow}"
      if [[ ! -f "${path}" ]]; then
        report "required context ${context} names a missing workflow ${verifier_workflow}"
        continue
      fi
      if [[ -z "${job}" || "${job}" != "${context}" ]]; then
        report "required context ${context} must be the reporting job id, found ${job:-<empty>}"
      fi
      if ! grep -Eq '^[[:space:]]+workflow_dispatch:[[:space:]]*($|#)' "${path}"; then
        report "${verifier_workflow} reports ${context} but has no workflow_dispatch path"
      fi
      if ! grep -Eq '^[[:space:]]+release_pr_number:[[:space:]]*$' "${path}"; then
        report "${verifier_workflow} has no release_pr_number dispatch input to bind the head"
      fi
      if ! grep -Eq "^[[:space:]]{2}${job}:[[:space:]]*$" "${path}"; then
        report "${verifier_workflow} has no job named ${job}, so ${context} would never report"
      fi
      # The dispatched run must prove the pull request it was told to verify is
      # the one whose head it is running on. These markers are the binding: the
      # pull request read, the dispatched ref and SHA, and the head fields the
      # run compares them with.
      for marker in \
        'RELEASE_PR_NUMBER' \
        'DISPATCHED_REF_NAME' \
        'DISPATCHED_SHA' \
        'pulls/' \
        'head.get("sha")' \
        'base.get("ref")' \
        'head.get("repo")'; do
        if ! grep -Fq -- "${marker}" "${path}"; then
          report "${verifier_workflow} does not bind a dispatched run to the pull request head (missing ${marker})"
        fi
      done
      if grep -Eq '^[[:space:]]+(-[[:space:]]+)?uses:[[:space:]]+actions/checkout@' "${path}"; then
        report "${verifier_workflow} checks out code; the head check must need only the pull request context"
      fi
      if grep -Eq '^[[:space:]]+[a-z-]+:[[:space:]]*write[[:space:]]*$' "${path}"; then
        report "${verifier_workflow} asks for a write permission; the lane runs on read-only built-in access"
      fi
      eligible_event_checks "${verifier_workflow}" "${a}" "${context}" "${job}"
      ;;
  esac
done < <(printf '%s\n' "${plan}")

# The lane must run on the built-in token. A release-please token fallback makes
# the lane depend on an identity that does not exist, and a token identity would
# let a generated pull request authenticate as a person.
for workflow in "${workflows}"/*.yml; do
  [[ -f "${workflow}" ]] || continue
  name="$(basename "${workflow}")"
  if grep -Fq "secrets.RELEASE_PLEASE_TOKEN" "${workflow}"; then
    report "${name} reintroduces the RELEASE_PLEASE_TOKEN identity"
  fi
done

for lane_workflow in prerelease-pr.yml release-pr.yml promotion-hygiene.yml; do
  path="${workflows}/${lane_workflow}"
  [[ -f "${path}" ]] || continue
  if grep -Fq "secrets\." "${path}"; then
    report "${lane_workflow} names a repository secret; the lane uses the built-in token only"
  fi
done
if grep -Fq "secrets\." "${root}/scripts/sync-release-pr-checks.sh" 2>/dev/null; then
  report "sync-release-pr-checks.sh names a repository secret; the lane uses the built-in token only"
fi

run_self_test() {
  local scratch
  scratch="$(mktemp -d "${TMPDIR:-/tmp}/facetheory-release-pr-check-lane.XXXXXX")"
  # shellcheck disable=SC2064 # the path is expanded now; the local is gone at EXIT
  trap "rm -rf '${scratch}'" EXIT

  local guard="${root}/scripts/verify-release-pr-check-lane.sh"
  local cases=0

  expect_fixture_failure() {
    local label="$1"
    local expected="$2"
    local fixture="$3"
    local output
    cases=$((cases + 1))
    if output="$(bash "${guard}" --root "${fixture}" 2>&1)"; then
      echo "release-pr-check-lane self-test: FAIL (${label}; guard accepted the mutation)" >&2
      printf '%s\n' "${output}" >&2
      exit 1
    fi
    if ! grep -Fq -- "${expected}" <<<"${output}"; then
      echo "release-pr-check-lane self-test: FAIL (${label}; missing ${expected})" >&2
      printf '%s\n' "${output}" >&2
      exit 1
    fi
    echo "release-pr-check-lane self-test: PASS ${label}"
  }

  new_fixture() {
    local name="$1"
    local dir="${scratch}/${name}"
    mkdir -p "${dir}/.github/workflows" "${dir}/scripts"
    cp "${config}" "${dir}/.github/release-lane.json"
    cp "${workflows}"/*.yml "${dir}/.github/workflows/"
    cp "${guard}" "${dir}/scripts/verify-release-pr-check-lane.sh"
    printf '%s\n' "${dir}"
  }

  # The unmodified copy passes: the guard reads only the declaration and the
  # workflows, so a faithful copy must be accepted before mutations mean anything.
  baseline="$(new_fixture baseline)"
  cases=$((cases + 1))
  if ! bash "${guard}" --root "${baseline}" >/dev/null 2>&1; then
    echo "release-pr-check-lane self-test: FAIL (the faithful copy of the real tree must pass)" >&2
    bash "${guard}" --root "${baseline}" >&2 || true
    exit 1
  fi
  echo "release-pr-check-lane self-test: PASS a faithful copy of the real tree passes"

  # 1. A producer that stops invoking the lane.
  fixture="$(new_fixture no-lane)"
  sed -i.bak '/scripts\/sync-release-pr-checks.sh/d' "${fixture}/.github/workflows/prerelease-pr.yml"
  rm -f "${fixture}/.github/workflows/prerelease-pr.yml.bak"
  expect_fixture_failure "a producer that stops attaching the lane fails" \
    "does not attach the required checks" "${fixture}"

  # 2. A producer that dispatches without the dispatch permission.
  fixture="$(new_fixture no-actions-write)"
  python3 - "${fixture}/.github/workflows/release-pr.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(text.replace("      actions: write\n", "", 1), encoding="utf-8")
PY
  expect_fixture_failure "a producer without actions: write fails" \
    "does not declare actions: write" "${fixture}"

  # 3. A verifying workflow that loses its dispatch input, so nothing can bind a
  #    dispatched run to the pull request.
  fixture="$(new_fixture no-dispatch-input)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
out = [line for line in lines if line.strip() != "release_pr_number:"]
path.write_text("".join(out), encoding="utf-8")
PY
  expect_fixture_failure "a verifying workflow without release_pr_number fails" \
    "has no release_pr_number dispatch input" "${fixture}"

  # 4. A verifying workflow that stops binding the dispatched ref to the pull
  #    request head.
  fixture="$(new_fixture no-head-binding)"
  sed -i.bak 's|head.get("sha")|head.get("ref")|g' \
    "${fixture}/.github/workflows/promotion-hygiene.yml"
  rm -f "${fixture}/.github/workflows/promotion-hygiene.yml.bak"
  expect_fixture_failure "a verifying workflow without the head binding fails" \
    "missing head.get(\"sha\")" "${fixture}"

  # 5. A required context whose job id no longer matches the context name would
  #    never report that context.
  fixture="$(new_fixture renamed-job)"
  sed -i.bak 's|^  promotion-hygiene:$|  release-hygiene:|' \
    "${fixture}/.github/workflows/promotion-hygiene.yml"
  rm -f "${fixture}/.github/workflows/promotion-hygiene.yml.bak"
  expect_fixture_failure "a verifying job renamed away from its context fails" \
    "has no job named promotion-hygiene" "${fixture}"

  # 6. A credential fallback reintroduced anywhere in the workflow set.
  fixture="$(new_fixture token-fallback)"
  printf '\n# fallback for the record\n# token: ${{ secrets.RELEASE_PLEASE_TOKEN }}\n' \
    >>"${fixture}/.github/workflows/release.yml"
  expect_fixture_failure "a reintroduced release-please token fails" \
    "reintroduces the RELEASE_PLEASE_TOKEN identity" "${fixture}"

  # 7. A verifying workflow that checks the pull request out would run
  #    pull-request content, which the head check must never need.
  fixture="$(new_fixture with-checkout)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "    steps:\n",
        "    steps:\n"
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a verifying workflow that checks out the pull request fails" \
    "checks out code" "${fixture}"

  # 8. A verifying workflow that asks for write access would turn the release
  #    gate into a credential.
  fixture="$(new_fixture write-permission)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(text.replace("  pull-requests: read\n", "  pull-requests: write\n", 1), encoding="utf-8")
PY
  expect_fixture_failure "a verifying workflow with a write permission fails" \
    "asks for a write permission" "${fixture}"

  # 9. The eligible-event path removed: the code-owner review can no longer make
  #    the context count, so the dispatched run would gate nothing.
  fixture="$(new_fixture no-review-trigger)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
out: list[str] = []
skipping = False
for line in lines:
    if line.rstrip("\n") == "  pull_request_review:":
        skipping = True
        continue
    if skipping:
        if line.startswith("    "):
            continue
        skipping = False
    out.append(line)
path.write_text("".join(out), encoding="utf-8")
PY
  expect_fixture_failure "a verifying workflow without the review trigger fails" \
    "has no pull_request_review trigger" "${fixture}"

  # 10a. An activity GitHub never delivers for this event. It is an unsupported
  #      filter, not a narrower subscription: the workflow would still run on
  #      `submitted` while reading as if it ran on something else.
  fixture="$(new_fixture review-unsupported-activity)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
from __future__ import annotations

import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "    types: [submitted]\n",
        "    types: [submitted, approved]\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "an unsupported review activity fails" \
    "activities GitHub never delivers" "${fixture}"

  # 10b. The documentary branch list and the served base disagree, so the
  #      trigger states a scope the job does not keep.
  fixture="$(new_fixture review-documented-scope-disagrees)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
from __future__ import annotations

import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace("    branches: [premain, main]\n", "    branches: [main]\n", 1),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a documentary review scope that omits a served base fails" \
    "the documentary list and the served base must agree" "${fixture}"

  # 10c. The lane decision removed: with no branch filtering available for this
  #      event, nothing scopes the run to the release bases any more.
  fixture="$(new_fixture review-without-lane-decision)"
  sed -i.bak 's/steps\.lane\.outputs\.release_lane == .true./always()/g' \
    "${fixture}/.github/workflows/promotion-hygiene.yml"
  rm -f "${fixture}/.github/workflows/promotion-hygiene.yml.bak"
  expect_fixture_failure "a workflow without the in-job lane decision fails" \
    "does not gate its checks on a lane decision" "${fixture}"

  # 11b. A condition that names the review event and then negates the event:
  #      the review never runs the job, so the context never reports.
  fixture="$(new_fixture review-negated-by-if)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
from __future__ import annotations

import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "  promotion-hygiene:\n    name: promotion-hygiene\n",
        "  promotion-hygiene:\n    name: promotion-hygiene\n"
        "    if: github.event_name != 'pull_request_review'\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job that negates the review event fails" \
    "it negates a term" "${fixture}"

  # 11c. A condition that names the review event as a conjunct with a constant
  #      false term: the job is skipped regardless of the event.
  fixture="$(new_fixture review-short-circuited-by-if)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
from __future__ import annotations

import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "  promotion-hygiene:\n    name: promotion-hygiene\n",
        "  promotion-hygiene:\n    name: promotion-hygiene\n"
        "    if: ${{ false && github.event_name == 'pull_request_review' }}\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job short-circuited by a constant false fails" \
    "it carries a constant-false term" "${fixture}"

  # 11. A reporting job whose condition excludes the review event would be
  #     skipped there, and a skipped job reports no context.
  fixture="$(new_fixture review-excluded-by-if)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "  promotion-hygiene:\n    name: promotion-hygiene\n",
        "  promotion-hygiene:\n    name: promotion-hygiene\n    if: github.event_name == 'pull_request'\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job that excludes the review event fails" \
    "can exclude pull_request_review" "${fixture}"

  # 11d. ADV-680-R0-3. A condition can name the review event and still exclude
  #      the review that matters. A payload conjunct on the review's own state
  #      narrows the activity set, so the approval that makes this context a
  #      required check never runs the job, and a later dismissal leaves an old
  #      green behind. Each narrowing is refused by the state it names.
  add_job_condition() {
    local fixture="$1"
    local condition="$2"
    python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" "${condition}" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
condition = sys.argv[2]
text = path.read_text(encoding="utf-8")
anchor = "  promotion-hygiene:\n    name: promotion-hygiene\n"
path.write_text(
    text.replace(anchor, anchor + "    " + condition + "\n", 1), encoding="utf-8"
)
PY
  }

  for state in dismissed changes_requested approved; do
    fixture="$(new_fixture "review-state-narrowed-to-${state}")"
    add_job_condition "${fixture}" \
      "if: github.event_name == 'pull_request_review' && github.event.review.state == '${state}'"
    expect_fixture_failure \
      "a reporting job whose review condition is narrowed to ${state} fails" \
      "narrows the code-owner activity set to ${state}" "${fixture}"
  done

  # 11e. YAML spelling is not a way to hide the condition: `if :` with a space
  #      before the colon and a quoted key are the same key to YAML, and both
  #      escaped the old scan entirely, so the job was skipped in silence.
  fixture="$(new_fixture review-condition-if-space-colon)"
  add_job_condition "${fixture}" "if : github.event.review.state == 'dismissed'"
  expect_fixture_failure "a reporting job condition spelled 'if :' fails" \
    "narrows the code-owner activity set to dismissed" "${fixture}"

  fixture="$(new_fixture review-condition-quoted-key)"
  add_job_condition "${fixture}" "\"if\": github.event.review.state == 'changes_requested'"
  expect_fixture_failure "a reporting job condition under a quoted key fails" \
    "narrows the code-owner activity set to changes_requested" "${fixture}"

  # 11f. A block scalar is one expression over several lines, and the whole of it
  #      is parsed. Reading only the first line was reading a different plan.
  fixture="$(new_fixture review-condition-block-scalar)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
anchor = "  promotion-hygiene:\n    name: promotion-hygiene\n"
path.write_text(
    text.replace(
        anchor,
        anchor
        + "    if: >-\n"
        + "      github.event_name == 'pull_request_review' &&\n"
        + "      github.event.review.state == 'dismissed'\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job condition in a block scalar fails" \
    "narrows the code-owner activity set to dismissed" "${fixture}"

  # A positive control: the approved plan carries no job-level condition, and the
  # in-job lane decision is what scopes a run, so the faithful copy must still
  # pass after every refusal above.
  cases=$((cases + 1))
  if ! bash "${guard}" --root "${baseline}" >/dev/null 2>&1; then
    echo "release-pr-check-lane self-test: FAIL (the accepted plan stopped passing)" >&2
    exit 1
  fi
  echo "release-pr-check-lane self-test: PASS the accepted plan carries no job-level condition"

  echo "release-pr-check-lane self-test: PASS (${cases} cases)"
}

if (( failures > 0 )); then
  echo "release-pr-check-lane: FAIL (${failures} problem(s))" >&2
  exit 1
fi

if [[ "${self_test}" == "true" ]]; then
  run_self_test
else
  echo "release-pr-check-lane: PASS (every generated release PR has a head-bound dispatch path for each required context)"
fi
