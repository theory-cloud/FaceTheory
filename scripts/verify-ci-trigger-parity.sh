#!/usr/bin/env bash
# Purpose: fail closed when the committed CI shape stops matching the
# verified-once standard (TMS served MAI-4 / REL-1).
#
# What is enforced, in the served definitions' terms:
#   MAI-4  the repository has an evidence registry and a verify entry point; CI
#          verifies the record on pull requests to the integration branch; no
#          workflow executes a gate; no workflow has a gate-class push trigger;
#          no gate runs on a release-branch pull request.
#   REL-1  release-branch pull requests carry the head-branch check, which needs
#          only the pull request context: no checkout, no credential, and a
#          head-repository equality condition so a fork branch cannot pass by
#          name. Its accepted heads name the integration branch and the release
#          automation branches this repository actually generates. It also runs
#          on the eligible `pull_request_review` event, because a dispatched
#          check run never satisfies a required status check; the per-base
#          eligible path is proved by scripts/verify-release-pr-check-lane.sh.
#          GitHub does not branch-filter that event, so the base branch decides
#          inside the job whether the run is in the release lane at all. That
#          decision is not checked by reading the file: the shipped step is
#          extracted and executed against event/base fixtures, and every step
#          after it must gate on its output, so a non-release base is a clean
#          no-op instead of the red run a review on a staging pull request used
#          to produce, while an unreadable base and an unknown event stay
#          fail-closed.
#
# A shape this checker does not model fails closed rather than passing by
# omission: an unlisted push-triggered workflow, an unknown verify entry point,
# a workflow that runs a gate command, or a `run:` body that interpolates
# `${{ }}` is a failure.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if ! command -v python3 >/dev/null 2>&1; then
  echo "ci-trigger-parity: BLOCKED (python3 not found)" >&2
  exit 2
fi

python3 <<'PY'
import json
import os
import re
import subprocess
import sys
import tempfile
import textwrap
from pathlib import Path

CI_PATH = ".github/workflows/ci.yml"
HYGIENE_PATH = ".github/workflows/promotion-hygiene.yml"
REGISTRY_PATH = "scripts/evidence/validation-gates.json"
VERIFY_ALL = "scripts/evidence/verify-all.sh"
VERIFY_GATE = "scripts/evidence/verify-gate.sh"
STAGING = "staging"
RELEASE_BRANCH = "premain"
MAIN_BRANCH = "main"
# `pull_request_target` exists for exactly one job: the protected producer,
# because it is the one candidate-binding event whose workflow definition comes
# from the base ref. Every other job in ci.yml must stay on `pull_request`.
PULL_REQUEST_EVENT = "github.event_name == 'pull_request'"
PROTECTED_TARGET_EVENT = "github.event_name == 'pull_request_target'"
PROTECTED_JOB = "evidence-attestation-protected"
RELEASE_PLEASE_PREMAIN = "release-please--branches--premain"
RELEASE_PLEASE_MAIN = "release-please--branches--main"

# Workflows allowed to keep a push trigger: publish, release-please and release
# mechanics. None of them may run a gate, which the gate-command scan enforces
# for every workflow below.
PUSH_ALLOWED = {
    ".github/workflows/pages.yml",
    ".github/workflows/prerelease-pr.yml",
    ".github/workflows/prerelease.yml",
    ".github/workflows/release-pr.yml",
    ".github/workflows/release.yml",
    ".github/workflows/release-branch-bootstrap.yml",
    ".github/workflows/theorycloud-facetheory-subtree-publish.yml",
}

# The command set that belongs to the evidence record. A workflow that runs one
# of these is executing a gate in CI.
GATE_COMMANDS = (
    "make rubric",
    "gov-verify-rubric.sh",
    "scripts/evidence/collect.sh",
    "scripts/evidence/collect-all.sh",
    "scripts/evidence/collect-in-container.sh",
    "scripts/verify-ts-suite.sh",
    "scripts/verify-ts-pack.sh",
    "scripts/verify-deterministic-builds.sh",
    "scripts/verify-examples-local.sh",
    "scripts/verify-theorycloud-subtree-path.sh",
    "scripts/verify-node-engines-floor.sh",
    "scripts/verify-lambda-runtime-deprecations.sh",
    "scripts/local/run-examples-local.mjs",
    "make ts-typecheck",
    "make ts-lint",
    "make ts-test",
    "make ts-coverage",
    "make examples-local",
    "make infra-snapshot-test",
)

# Release mechanics keep their own build steps (`npm ci`, asset assembly). Those
# are not gates: a gate is a proof of the candidate, not the construction of the
# artifact that ships from it.

failures = []


def fail(message):
    failures.append(message)


def parse_workflow(path):
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines()
    events = []
    push_branches = []
    event_branches = {}
    section = None
    current_event = None
    jobs = {}
    job_name = None
    buffer = []
    in_jobs = False

    def flush_job():
        nonlocal job_name, buffer
        if job_name is not None:
            jobs[job_name] = "\n".join(buffer)
        job_name = None
        buffer = []

    for line in lines:
        if re.match(r"^on:\s*$", line):
            section = "on"
            current_event = None
            flush_job() if in_jobs else None
            in_jobs = False
            continue
        if re.match(r"^jobs:\s*$", line):
            section = "jobs"
            in_jobs = True
            continue
        if re.match(r"^[A-Za-z0-9_.-]+:\s*", line) and not line.startswith((" ", "\t")):
            if section == "jobs":
                flush_job()
            section = None
            in_jobs = False
            continue
        if section == "on":
            match = re.match(r"^  ([A-Za-z0-9_-]+):", line)
            if match:
                current_event = match.group(1)
                events.append(current_event)
                continue
            inline = re.match(r'^    branches:\s*\[(.*)\]\s*$', line)
            if inline and current_event:
                for item in inline.group(1).split(","):
                    value = item.strip().strip("'\"")
                    if value:
                        event_branches.setdefault(current_event, []).append(value)
                continue
            branch = re.match(r'^\s+-\s*"?([A-Za-z0-9_.*-]+)"?\s*$', line)
            if branch and current_event:
                event_branches.setdefault(current_event, []).append(branch.group(1))
                if current_event == "push":
                    push_branches.append(branch.group(1))
            continue
        if in_jobs:
            match = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
            if match:
                flush_job()
                job_name = match.group(1)
                buffer = []
                continue
            if job_name is not None:
                buffer.append(line)
    if in_jobs:
        flush_job()

    return {
        "path": path,
        "text": text,
        "events": events,
        "push_branches": push_branches,
        "event_branches": event_branches,
        "jobs": jobs,
    }


def job_field(body, field):
    match = re.search(r"^    " + field + r":\s*(.+?)\s*$", body, re.MULTILINE)
    if match is None:
        return None
    value = match.group(1).strip()
    # A folded or literal block scalar (`if: >-` followed by indented lines) is
    # how a multi-conjunct condition is written. Reading only the marker would
    # compare `'>-'` and so report every such condition as absent; the scalar is
    # unfolded here the way YAML folds it, lines joined by a single space.
    if value in (">", ">-", ">+", "|", "|-", "|+"):
        collected = []
        for line in body[match.end() + 1 :].splitlines():
            if line.strip() == "":
                continue
            if len(line) - len(line.lstrip(" ")) <= 4:
                break
            collected.append(line.strip())
        value = " ".join(collected)
    if value.startswith("${{") and value.endswith("}}"):
        value = value[3:-2].strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        value = value[1:-1]
    return value


def run_bodies(body):
    """Every `run:` scalar in a job body, including block scalars."""
    bodies = []
    lines = body.splitlines()
    index = 0
    while index < len(lines):
        line = lines[index]
        match = re.match(r"^\s*(-\s+)?run:\s*(.*)$", line)
        if match is None:
            index += 1
            continue
        inline = match.group(2).strip()
        indent = len(line) - len(line.lstrip(" "))
        collected = []
        if inline in ("|", ">", "|-", ">-", "|+", ">+"):
            index += 1
            while index < len(lines):
                candidate = lines[index]
                if candidate.strip() == "":
                    collected.append("")
                    index += 1
                    continue
                candidate_indent = len(candidate) - len(candidate.lstrip(" "))
                if candidate_indent <= indent:
                    break
                collected.append(candidate)
                index += 1
        else:
            collected.append(inline)
            index += 1
        bodies.append("\n".join(collected))
    return bodies


def check_no_interpolation_in_run(workflow, job_id, body):
    for run in run_bodies(body):
        if "${{" in run:
            fail(
                f"{workflow['path']}: job {job_id!r} interpolates a workflow expression "
                "inside a run body; pass it through env: instead"
            )


def check_no_gate_execution(workflow):
    for job_id, body in workflow["jobs"].items():
        for run in run_bodies(body):
            for command in GATE_COMMANDS:
                if command in run:
                    fail(
                        f"{workflow['path']}: job {job_id!r} executes a gate command "
                        f"({command!r}); gates are produced locally and CI verifies the record"
                    )


def load_workflow(path_text):
    path = Path(path_text)
    if not path.is_file():
        return None
    return parse_workflow(path)


# --- registry and verify entry point (MAI-4 step 1) -------------------------
registry_path = Path(REGISTRY_PATH)
if not registry_path.is_file():
    fail(f"missing evidence registry at {REGISTRY_PATH}; the rubric gate's input scope and profiles are declared there")
    registry = None
else:
    try:
        registry = json.loads(registry_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        fail(f"{REGISTRY_PATH} is not valid JSON ({error})")
        registry = None

for entry_point in (VERIFY_ALL, VERIFY_GATE):
    if not Path(entry_point).is_file():
        fail(f"missing evidence verify entry point at {entry_point}")

if registry is not None:
    rubric = (registry.get("gates") or {}).get("rubric")
    if rubric is None:
        fail(f"{REGISTRY_PATH}: the catch-all 'rubric' gate is missing")
    else:
        if "**" not in (rubric.get("paths") or []):
            fail(
                f"{REGISTRY_PATH}: the 'rubric' gate must keep a '**' input scope, so a tooling, "
                "workflow or guard edit stales it"
            )
        if not (rubric.get("profiles") or []):
            fail(f"{REGISTRY_PATH}: the 'rubric' gate must declare at least one proof profile")
    profiles = registry.get("proofProfiles") or {}
    for gate_id, gate in (registry.get("gates") or {}).items():
        for profile in gate.get("profiles") or []:
            declaration = profiles.get(profile)
            if declaration is None:
                fail(f"{REGISTRY_PATH}: gate {gate_id!r} names undeclared proof profile {profile!r}")
                continue
            image = str(declaration.get("image") or "")
            environment = declaration.get("environment") or {}
            platform = (environment.get("platform") or {}).get("os")
            if platform == "linux":
                if "@sha256:" not in image:
                    fail(
                        f"{REGISTRY_PATH}: Linux proof profile {profile!r} must pin its container image "
                        "by digest"
                    )
                if not declaration.get("containerPlatform"):
                    fail(f"{REGISTRY_PATH}: Linux proof profile {profile!r} must declare containerPlatform")
                # The collector refuses an undeclared egress policy, so the
                # registry cannot add a container-bound profile whose network is
                # left to whatever the host happens to provide.
                isolation = declaration.get("isolation") or {}
                egress = isolation.get("networkEgress")
                if egress not in ("none", "restricted", "nat"):
                    fail(
                        f"{REGISTRY_PATH}: Linux proof profile {profile!r} must declare "
                        "isolation.networkEgress as 'none', 'restricted' or 'nat'; no default is "
                        "assumed"
                    )
                if egress in ("restricted", "nat") and not isolation.get("networkName"):
                    fail(
                        f"{REGISTRY_PATH}: Linux proof profile {profile!r} declares {egress} "
                        "egress without isolation.networkName, so its network is not encoded"
                    )
                if egress == "none" and isolation.get("networkName"):
                    fail(
                        f"{REGISTRY_PATH}: Linux proof profile {profile!r} declares no egress "
                        "and names a network; the two declarations contradict each other"
                    )

# --- workflows -------------------------------------------------------------
workflow_paths = sorted(str(path) for path in Path(".github/workflows").glob("*.y*ml"))
workflows = {}
for path_text in workflow_paths:
    workflow = load_workflow(path_text)
    if workflow is None:
        continue
    workflows[path_text] = workflow
    check_no_gate_execution(workflow)
    if path_text == HYGIENE_PATH:
        for job_id, body in workflow["jobs"].items():
            check_no_interpolation_in_run(workflow, job_id, body)
    if "push" in workflow["events"] and path_text not in PUSH_ALLOWED:
        fail(
            f"{path_text}: has a push trigger but is not an allowed publish/release workflow; "
            "a merge publishes, it does not re-run a gate"
        )

ci = workflows.get(CI_PATH)
if ci is None:
    fail(f"missing {CI_PATH}")
else:
    if "push" in ci["events"]:
        fail(f"{CI_PATH}: must not trigger on push; the merged tree is the tree the pull request verified")
    if "pull_request" not in ci["events"]:
        fail(f"{CI_PATH}: must trigger on pull_request")
    if "workflow_dispatch" in ci["events"]:
        fail(
            f"{CI_PATH}: a manual dispatch would offer an execution path with no record; "
            "remove it or model why it cannot run a gate"
        )

    rubric_body = ci["jobs"].get("rubric")
    if rubric_body is None:
        fail(f"{CI_PATH}: missing the 'rubric' verify job")
    else:
        # The condition must *be* the staging scope, not merely contain it: a
        # trailing `&& <always false>` conjunct, a widened disjunct or a negation
        # all contain the staging comparison while disabling the only job that
        # verifies evidence. Equality is the only pin that discriminates, so
        # scripts/check-rubric-contract.py owns the exact comparison for this
        # guard and for the rubric verifier alike.
        condition = (job_field(rubric_body, "if") or "")
        expected_condition = (
            f"{PULL_REQUEST_EVENT} && github.event.pull_request.base.ref == '{STAGING}'"
        )
        if condition != expected_condition:
            fail(
                f"{CI_PATH}: the 'rubric' job condition must be exactly "
                f"{expected_condition!r} (pull requests targeting {STAGING!r}); "
                f"got if: {condition!r}"
            )
        runs = "\n".join(run_bodies(rubric_body))
        if VERIFY_ALL not in runs and VERIFY_GATE not in runs:
            fail(
                f"{CI_PATH}: the 'rubric' job must run {VERIFY_ALL} (or {VERIFY_GATE}); "
                "it verifies the record and executes nothing"
            )
        # Policy and proof are separate: the verifier that judges a candidate must
        # come from the protected lane, not from the candidate it judges.
        if f"ref: refs/heads/{STAGING}" not in rubric_body:
            fail(
                f"{CI_PATH}: the 'rubric' job must check out the protected "
                f"{STAGING!r} lane for the verifier and gate registry"
            )
        if "path: .trusted-verifier-policy" not in rubric_body:
            fail(
                f"{CI_PATH}: the 'rubric' job must check the protected lane out into "
                "'path: .trusted-verifier-policy' so it can be moved out of the "
                "candidate tree before verifying"
            )
        # The candidate's own copy of the verifier is the one thing this job must
        # never execute: it would judge its own change.
        if "run: bash scripts/evidence/verify-all.sh" in rubric_body:
            fail(
                f"{CI_PATH}: the 'rubric' job must not execute the candidate's own "
                "scripts/evidence/verify-all.sh; the verifier comes from the protected lane"
            )
        # Policy a candidate does not descend from cannot be the policy it was
        # reviewed under.
        if "git merge-base --is-ancestor" not in rubric_body:
            fail(
                f"{CI_PATH}: the 'rubric' job must prove the protected policy is an "
                "ancestor of the candidate head"
            )
        for provisioning in ("actions/setup-node", "actions/setup-go", "npm ci", "actions/upload-artifact"):
            if provisioning in rubric_body:
                fail(
                    f"{CI_PATH}: the 'rubric' job must provision no toolchain and upload no artifact "
                    f"(found {provisioning!r}); it only verifies records"
                )

    alignment = ci["jobs"].get("version-alignment")
    if alignment is None:
        fail(f"{CI_PATH}: missing the fast 'Version alignment' job")
    else:
        if "scripts/verify-version-alignment.sh" not in alignment:
            fail(f"{CI_PATH}: 'Version alignment' must run scripts/verify-version-alignment.sh")
        # Exactly the event gate, so the job still reports on every pull request
        # and does not also run on `pull_request_target`. A branch scope here
        # would narrow it; any other conjunct would disable it.
        condition = job_field(alignment, "if") or ""
        if condition != PULL_REQUEST_EVENT:
            fail(
                f"{CI_PATH}: 'Version alignment' must report on every pull request and carry "
                f"exactly if: {PULL_REQUEST_EVENT!r}; it currently carries if: {condition!r}"
            )

    train = ci["jobs"].get("release-train-promotion")
    if train is None:
        fail(f"{CI_PATH}: missing the trusted 'Release train promotion gate' job")
    elif "scripts/verify-release-train-promotion.sh" not in train:
        fail(f"{CI_PATH}: the release-train promotion gate must run scripts/verify-release-train-promotion.sh")

    for required_job, expected in (
        ("prerelease-readiness", f"github.event.pull_request.base.ref == '{RELEASE_BRANCH}'"),
        ("release-readiness", f"github.event.pull_request.base.ref == '{MAIN_BRANCH}'"),
        ("staging-readiness", f"github.event.pull_request.base.ref == '{STAGING}'"),
    ):
        body = ci["jobs"].get(required_job)
        if body is None:
            fail(f"{CI_PATH}: missing the release-hygiene job {required_job!r}")
            continue
        condition = job_field(body, "if") or ""
        if expected not in condition:
            fail(
                f"{CI_PATH}: release-hygiene job {required_job!r} must keep its branch scope; "
                f"got if: {condition!r}"
            )
        # The branch scope is necessary and not sufficient: without the event
        # conjunct the job also runs on `pull_request_target`, where the default
        # checkout is the base ref, so its context would report green having
        # reviewed the protected tree instead of the candidate.
        if PULL_REQUEST_EVENT not in condition:
            fail(
                f"{CI_PATH}: release-hygiene job {required_job!r} must stay on the "
                f"`pull_request` event; got if: {condition!r}"
            )

    # --- the target event belongs to exactly one job ----------------------
    #
    # `pull_request_target` is in the trigger list for one job: the protected
    # producer, which needs the event whose workflow definition comes from the
    # base ref. It is safe only while that stays true. On this event
    # `actions/checkout` defaults to the *base* ref, so any other job that also
    # ran there would verify the protected tree and still report its own context
    # name green for the candidate - a required check satisfied by evidence about
    # a different tree. Every job that is not the protected producer must
    # therefore name the `pull_request` event in its condition, and the protected
    # job must name the target event and not the plain one.
    target_branches = ci["event_branches"].get("pull_request_target") or []
    if "pull_request_target" not in ci["events"]:
        fail(
            f"{CI_PATH}: the protected producer {PROTECTED_JOB!r} needs the "
            "`pull_request_target` trigger; without it the job the encoded policy names "
            "can never run, which is the gap this migration exists to close"
        )
    if sorted(target_branches) != [STAGING]:
        fail(
            f"{CI_PATH}: `pull_request_target` must be branch-scoped to {STAGING!r} alone, "
            f"because the protected producer attests pull requests into it; got {target_branches}"
        )
    protecting = []
    for job_id, body in ci["jobs"].items():
        condition = job_field(body, "if") or ""
        if job_id == PROTECTED_JOB:
            if PROTECTED_TARGET_EVENT not in condition:
                fail(
                    f"{CI_PATH}: the protected producer {PROTECTED_JOB!r} must run on "
                    f"`pull_request_target`; got if: {condition!r}"
                )
            if PULL_REQUEST_EVENT in condition:
                fail(
                    f"{CI_PATH}: the protected producer {PROTECTED_JOB!r} must not also run on "
                    f"`pull_request`, where the candidate's own copy of the job would be the code "
                    f"that judges the candidate; got if: {condition!r}"
                )
            protecting.append(job_id)
            continue
        if PROTECTED_TARGET_EVENT in condition:
            fail(
                f"{CI_PATH}: job {job_id!r} runs on `pull_request_target`, which belongs to the "
                f"protected producer alone; on that event it would verify the base ref and still "
                f"report its context for the candidate"
            )
        if PULL_REQUEST_EVENT not in condition:
            fail(
                f"{CI_PATH}: job {job_id!r} does not name the `pull_request` event, so it would "
                f"also run on `pull_request_target`; got if: {condition!r}"
            )
    if protecting != [PROTECTED_JOB]:
        fail(
            f"{CI_PATH}: exactly one job may run on `pull_request_target`; got {protecting}"
        )
    # The candidate is fetched as objects and never checked out. That is the
    # difference between an attestation about a candidate's real source and the
    # pattern `actions/untrusted-checkout` warns about, so the two halves are
    # pinned together: the fetch is required (an attestation that never sees the
    # candidate is not about the candidate) and a checkout naming the candidate is
    # refused. Removing the fetch to silence the warning would leave a producer
    # that certifies a tree it never read.
    protected_body = ci["jobs"].get(PROTECTED_JOB) or ""
    if protected_body:
        # A bare `refs/pull/` anywhere would also be satisfied by the ref *name* the
        # lane passes to the producer, so the fetch is required as a fetch: a real
        # `git fetch` carrying the pull request head. Without it the producer would
        # certify a candidate whose objects it never read.
        if not re.search(r"git\s+fetch[^\n]*refs/pull/", protected_body):
            fail(
                f"{CI_PATH}: the protected producer must fetch the pull request head it "
                "attests with `git fetch ... refs/pull/<number>/head`; naming the ref without "
                "fetching it means the candidate's objects are not in the checkout"
            )
        for match in re.finditer(r"^\s*ref:\s*(.+?)\s*$", protected_body, re.MULTILINE):
            value = match.group(1)
            if "refs/pull/" in value or "pull_request.head" in value:
                fail(
                    f"{CI_PATH}: the protected producer must not check the candidate out "
                    f"(found ref: {value!r}); fetch it as objects and read it with git cat-file, "
                    "or candidate content lands next to a token"
                )
        checkouts = protected_body.count("actions/checkout")
        credentials = protected_body.count("persist-credentials: false")
        if checkouts == 0 or checkouts != credentials:
            fail(
                f"{CI_PATH}: every checkout in the protected producer must set "
                f"persist-credentials: false; got {checkouts} checkout(s) and {credentials} "
                "such setting(s)"
            )

# --- REL-1: promotion hygiene ---------------------------------------------
hygiene = workflows.get(HYGIENE_PATH)
if hygiene is None:
    fail(f"missing the head-branch check at {HYGIENE_PATH}")
else:
    if sorted(hygiene["events"]) != ["pull_request", "pull_request_review", "workflow_dispatch"]:
        fail(
            f"{HYGIENE_PATH}: must trigger on pull_request, pull_request_review and workflow_dispatch; "
            f"got {hygiene['events']}. The dispatch path is the lane's early verdict; the code-owner "
            "review is the eligible event that makes the context a required check"
        )
    branches = hygiene["event_branches"].get("pull_request") or []
    if not branches:
        fail(f"{HYGIENE_PATH}: must restrict its pull_request trigger to {RELEASE_BRANCH}/{MAIN_BRANCH}")
    for branch in (RELEASE_BRANCH, MAIN_BRANCH):
        if branch not in branches:
            fail(f"{HYGIENE_PATH}: must report on pull requests into {branch!r}; got {branches}")
    if not re.search(r"^permissions:\n(?:  [a-z-]+: [a-z]+\n)+", hygiene["text"], re.MULTILINE):
        fail(f"{HYGIENE_PATH}: must declare its read-only permissions explicitly")
    for permission in re.findall(r"^  ([a-z-]+): ([a-z]+)$", hygiene["text"], re.MULTILINE):
        name, level = permission
        if level != "read":
            fail(
                f"{HYGIENE_PATH}: permission {name!r} is {level!r}; the head check needs read-only "
                "built-in access and must never hold a write credential"
            )
    if not re.search(r"^  pull-requests: read$", hygiene["text"], re.MULTILINE):
        fail(
            f"{HYGIENE_PATH}: must declare `pull-requests: read`; the dispatch path reads the generated "
            "pull request by number to bind the run to its head"
        )
    if "release_pr_number:" not in hygiene["text"]:
        fail(f"{HYGIENE_PATH}: the dispatch path must take the generated release pull request number")
    if "actions/checkout" in hygiene["text"]:
        fail(f"{HYGIENE_PATH}: must not check out the pull request; it needs only the pull request context")
    if "github.event.pull_request.head.repo.full_name" not in hygiene["text"]:
        fail(
            f"{HYGIENE_PATH}: must compare github.event.pull_request.head.repo.full_name with github.repository, "
            "so a fork branch named like an accepted head cannot pass by name"
        )
    if "PR_HEAD_REPOSITORY:" not in hygiene["text"] or "BASE_REPOSITORY:" not in hygiene["text"]:
        fail(f"{HYGIENE_PATH}: must pass the head and base repositories through env: to the run body")
    for head in (STAGING, RELEASE_PLEASE_PREMAIN, RELEASE_PLEASE_MAIN):
        if head not in hygiene["text"]:
            fail(
                f"{HYGIENE_PATH}: does not name the accepted head {head!r}. Accept exactly "
                f"{STAGING!r} into {RELEASE_BRANCH}, {RELEASE_BRANCH!r} into {MAIN_BRANCH}, plus the "
                "release-please branch each of them generates"
            )
    # A dispatched run must prove the pull request it names is the branch and
    # commit it is running on, or it would certify a different tree than the one
    # the ruleset gates.
    for marker in ("RELEASE_PR_NUMBER", "DISPATCHED_REF_NAME", "DISPATCHED_SHA", 'head.get("sha")'):
        if marker not in hygiene["text"]:
            fail(
                f"{HYGIENE_PATH}: the dispatch path must bind the run to the pull request head "
                f"(missing {marker})"
            )

    def hygiene_steps(text):
        steps = []
        current = None
        for line in text.splitlines():
            if re.match(r"^      - ", line):
                if current is not None:
                    steps.append(current)
                current = [line]
                continue
            if current is not None and (
                re.match(r"^  [A-Za-z0-9_-]+:\s*$", line) or re.match(r"^[A-Za-z0-9_.-]+:\s*", line)
            ):
                steps.append(current)
                current = None
                continue
            if current is not None:
                current.append(line)
        if current is not None:
            steps.append(current)
        return ["\n".join(step) for step in steps]

    dispatch_gate = "if: github.event_name == 'workflow_dispatch'"
    gh_steps = 0
    for step in hygiene_steps(hygiene["text"]):
        for run in run_bodies(step):
            if "git " in run:
                fail(
                    f"{HYGIENE_PATH}: a step runs a git command; the head check needs only the "
                    "pull request context"
                )
            if "gh " in run:
                gh_steps += 1
                if dispatch_gate not in step:
                    fail(
                        f"{HYGIENE_PATH}: a step outside the workflow_dispatch binding runs gh; the "
                        "pull_request path must stay context-only"
                    )
    if gh_steps != 1:
        fail(
            f"{HYGIENE_PATH}: exactly one step (the dispatch binding) may call gh, found {gh_steps}"
        )

    # --- REL-1: the base-branch decision, executed --------------------------
    # Everything above judges this workflow by reading it, and every one of those
    # checks passes on the shape that failed: GitHub applies a `branches:` filter
    # to `pull_request` but not to `pull_request_review`, so a submitted review on
    # a staging pull request started this workflow, ran the head rule and failed
    # on "unexpected base branch 'staging'". That is a control-flow defect, so the
    # shipped decision step is extracted from this file and executed against
    # event/base fixtures, and every step after it must gate on its output.
    lane_step_name = "Decide the promotion-hygiene lane for the base branch"
    lane_gate = "steps.lane.outputs.release_lane == 'true'"
    hygiene_step_list = hygiene_steps(hygiene["text"])
    lane_index = None
    for index, step in enumerate(hygiene_step_list):
        if re.match(r"^      - name:\s*" + re.escape(lane_step_name) + r"\s*$", step.splitlines()[0]):
            lane_index = index
            break

    if lane_index is None:
        fail(
            f"{HYGIENE_PATH}: has no {lane_step_name!r} step. Without it a review on a pull "
            "request whose base is not a release base runs the head rule and fails on a base "
            "this gate does not serve"
        )
    else:
        lane_step = hygiene_step_list[lane_index]
        if not re.search(r"^        id:\s*lane\s*$", lane_step, re.MULTILINE):
            fail(
                f"{HYGIENE_PATH}: the {lane_step_name!r} step must declare `id: lane`, because "
                "every step after it gates on that step's release_lane output"
            )
        # Nothing that can judge a base may run before the decision: the only
        # step that belongs ahead of it is the dispatch binding, which cannot run
        # on a pull_request-family event at all. A decision placed after the head
        # rule would leave the false failure exactly where it was.
        for step in hygiene_step_list[:lane_index]:
            if not re.search(
                r"^        if:\s*github\.event_name == 'workflow_dispatch'\s*$", step, re.MULTILINE
            ):
                fail(
                    f"{HYGIENE_PATH}: step {step.splitlines()[0].strip()!r} runs before the "
                    "base-branch decision and is not the workflow_dispatch binding; only that "
                    "binding may precede the decision that makes a non-release base a no-op"
                )
        for step in hygiene_step_list[lane_index + 1 :]:
            if not re.search(r"^        if:.*" + re.escape(lane_gate), step, re.MULTILINE):
                fail(
                    f"{HYGIENE_PATH}: step {step.splitlines()[0].strip()!r} runs after the "
                    f"base-branch decision without gating on `{lane_gate}`; an ungated step "
                    "reintroduces the false failure on a base this gate does not serve"
                )

        lane_bodies = run_bodies(lane_step)
        if len(lane_bodies) != 1:
            fail(
                f"{HYGIENE_PATH}: the {lane_step_name!r} step must be exactly one run body, "
                f"found {len(lane_bodies)}"
            )
        else:
            lane_script = textwrap.dedent(lane_bodies[0])

            def run_lane_decision(event_name, base_ref, bound_base_ref):
                """Execute the shipped decision step, exactly as CI would."""
                with tempfile.TemporaryDirectory() as scratch:
                    script = Path(scratch) / "lane.sh"
                    script.write_text(lane_script + "\n", encoding="utf-8")
                    step_output = Path(scratch) / "github-output"
                    step_output.write_text("", encoding="utf-8")
                    environment = {
                        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                        "EVENT_NAME": event_name,
                        "PR_BASE_BRANCH": base_ref,
                        "BOUND_BASE_BRANCH": bound_base_ref,
                        "GITHUB_OUTPUT": str(step_output),
                    }
                    completed = subprocess.run(
                        ["bash", str(script)],
                        env=environment,
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    lane = ""
                    for line in step_output.read_text(encoding="utf-8").splitlines():
                        if line.startswith("release_lane="):
                            lane = line.split("=", 1)[1].strip()
                    return completed.returncode, lane, completed.stdout + completed.stderr

            # event, base, dispatched binding, expected release_lane, expected notice
            #
            # The staging review and the feature-branch review are the reported
            # defect: a base this gate does not serve is a clean no-op that names
            # the base it declined. A release base and a dispatched run keep the
            # lane and say nothing about declining work. An unreadable base and an
            # unknown event keep the lane, because the absence of a base is not
            # evidence of being outside the lane; the head rule below then fails
            # closed on both.
            lane_probes = (
                ("pull_request_review", STAGING, "", "false", f"base branch '{STAGING}' is not a release base (premain, main)"),
                ("pull_request_review", "fix/ci-gates-20261128", "", "false", "is not a release base (premain, main)"),
                ("pull_request", STAGING, "", "false", "is not a release base (premain, main)"),
                ("pull_request_review", RELEASE_BRANCH, "", "true", ""),
                ("pull_request_review", MAIN_BRANCH, "", "true", ""),
                ("pull_request", RELEASE_BRANCH, "", "true", ""),
                ("pull_request", MAIN_BRANCH, "", "true", ""),
                ("workflow_dispatch", "", RELEASE_BRANCH, "true", ""),
                ("workflow_dispatch", "", MAIN_BRANCH, "true", ""),
                ("pull_request_review", "", "", "true", "no base branch is readable"),
                ("", "", "", "true", "no base branch is readable"),
            )
            for event_name, base_ref, bound_base_ref, expected_lane, expected_notice in lane_probes:
                label = (
                    f"{HYGIENE_PATH}: the base-branch decision for event "
                    f"{event_name or '<empty>'} on base {base_ref or '<empty>'}"
                    + (f" (dispatched as {bound_base_ref})" if bound_base_ref else "")
                )
                status, lane, output = run_lane_decision(event_name, base_ref, bound_base_ref)
                if status != 0:
                    fail(
                        f"{label} failed the run (exit {status}); the decision may only ever "
                        f"take work away, never fail: {output.strip()}"
                    )
                    continue
                if lane != expected_lane:
                    fail(
                        f"{label} reported release_lane={lane or '<empty>'}, expected "
                        f"{expected_lane}: {output.strip()}"
                    )
                    continue
                if expected_notice:
                    if expected_notice not in output:
                        fail(f"{label} must report {expected_notice!r}; got: {output.strip()}")
                elif "no-op" in output:
                    fail(
                        f"{label} must keep the release lane and decline nothing; got: "
                        f"{output.strip()}"
                    )


if failures:
    print("ci-trigger-parity: FAIL")
    for failure in failures:
        print(f"- {failure}")
    sys.exit(1)

print("ci-trigger-parity: PASS (verify-only CI, no gate-class push trigger, release heads gated)")
PY
