#!/usr/bin/env python3
"""Derive the execution's runner kind from the run API, not from a label.

A document label is not evidence. `--runner-kind fresh_ci_container` is a claim a
caller can make about any execution, including one that ran on a developer's
laptop, and a reviewer reading the finished attestation cannot tell the two apart.
The one party that cannot be edited by the candidate is GitHub's own record of the
run, so the runner kind is derived here from that record and handed to the producer
as facts; the producer refuses a claimed kind that disagrees with them
(`runner-kind-forged`) and refuses a protected kind with no facts at all
(`runner-kind-unproven`).

What is read back, and why each field matters:

* the run's `path` -- a run cannot claim a runner kind on behalf of a workflow it
  was not produced by, and only the encoded protected producer workflow can
  produce the protected kind;
* `event` and `head_sha` -- the evidence must bind a pull request at the exact
  head the attestation names, so a fact read from a different attempt cannot
  answer for this one;
* the run's `run_attempt` -- an older attempt's facts cannot certify a re-run;
* the job's runner labels -- a GitHub-hosted image is the only thing that makes a
  fresh container runner "fresh"; a self-hosted label is not.

Every mismatch, and every API read failure, exits non-zero by name. There is no
fallback label and no default: a lane that cannot read the run does not run.

Exit codes: 0 facts written, 1 refusal, 2 BLOCKED (the `gh` CLI is absent).

Usage:
  scripts/gov-attestation/run_readback.py --repo OWNER/NAME --run-id ID \\
      --attempt N --head-sha SHA --job-id JOB [--out FILE]
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

EXIT_PASS = 0
EXIT_FAIL = 1
EXIT_BLOCKED = 2

# The only runner class this repository calls "fresh" is a GitHub-hosted runner:
# the label set is not readable from the candidate's tree, and a self-hosted
# label means state the framework cannot claim was discarded.
GITHUB_HOSTED_LABEL_PREFIXES = ("ubuntu-", "windows-", "macos-")

DERIVED_FROM = "run-api:v0.1"

# The events whose candidate head this lane may bind. Both name a pull request, so
# both can carry evidence about one; they differ in something that matters more.
CANDIDATE_EVENTS = ("pull_request", "pull_request_target")
# The protected class is not a job name. GitHub runs a `pull_request` workflow from
# the *pull request head*, so a job called `evidence-attestation-protected` in a
# candidate's own diff is a job the candidate wrote: its name is candidate content,
# exactly like its steps. `pull_request_target` is the only candidate-binding event
# whose workflow definition comes from the base ref, so it - and the run's own head
# being that protected ref's commit - is what makes the class mean anything.
PROTECTED_WORKFLOW_EVENTS = ("pull_request_target",)
# The ref a protected producer must be produced from, and read back to prove it.
DEFAULT_PROTECTED_REF = "refs/heads/staging"

# A run's `event` is the trigger; a document's `source.event_name` is what the
# evidence is *about*. For a protected producer those are deliberately different
# words for one relationship: the run is triggered by `pull_request_target`
# (because that is the only candidate-binding event whose workflow definition
# comes from the protected ref) while the candidate it attests is a
# `pull_request`. Comparing the two as one string - which is what a plain
# equality check did - makes the protected producer unrunnable, and "fixing" it
# by letting the document call itself `pull_request_target` would put a value in
# the contract that the schema does not admit. The pairing is encoded here
# instead, so a `pull_request` run still cannot bind a `push` source and a
# protected run still cannot claim to be about itself.
SOURCE_EVENT_FOR_RUN_EVENT = {
    "pull_request": ("pull_request",),
    "pull_request_target": ("pull_request",),
}


def source_event_errors(run_event: str, source_event: str) -> list[str]:
    """Refuse a run event and a source event that do not describe one candidate."""
    allowed = SOURCE_EVENT_FOR_RUN_EVENT.get(run_event)
    if allowed is None:
        return [
            f"run-event-unsupported: the run's event is {run_event or '<absent>'!r}; only "
            f"{', '.join(CANDIDATE_EVENTS)} can carry candidate evidence"
        ]
    if source_event not in allowed:
        return [
            f"source-event-mismatch: a {run_event} run binds a {allowed[0]!r} candidate source, "
            f"while the evidence names {source_event or '<absent>'!r}"
        ]
    return []


def candidate_ref_for(facts: dict[str, Any] | None) -> str | None:
    """The ref the reviewed pull request occupies, or None when it is not knowable.

    One pull request per candidate run is the shape a merge decision needs; a run
    that names none, or several, does not identify the source ref this evidence is
    about, and the caller is told so by getting None rather than a guess.
    """
    numbers = (facts or {}).get("pull_request_numbers") or []
    if len(numbers) != 1:
        return None
    return f"refs/pull/{int(numbers[0])}/head"


class ReadbackError(Exception):
    """A named refusal, with the reason a reviewer needs."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def gh_json(gh_bin: str, path: str, *, expected: type = dict) -> Any:
    try:
        result = subprocess.run(
            [gh_bin, "api", path],
            capture_output=True,
            text=True,
            check=False,
            env=None,
        )
    except OSError as exc:
        # A missing binary is a refused read, not a traceback: the lane's documented
        # answer to "there is no `gh`" is BLOCKED, and any caller that swallowed the
        # exception could not tell an absent tool from an absent run.
        raise ReadbackError(
            "run-api-unavailable",
            f"{gh_bin} could not be executed ({exc.strerror or exc}); the run cannot be "
            "read back, and an unread run is not evidence",
        ) from exc
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip().splitlines()[:3]
        raise ReadbackError(
            "run-api-unreadable",
            f"`gh api {path}` exited {result.returncode}: {' / '.join(detail) or 'no output'}",
        )
    try:
        payload = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise ReadbackError(
            "run-api-unreadable", f"`gh api {path}` returned non-JSON ({exc})"
        ) from exc
    if not isinstance(payload, expected):
        raise ReadbackError(
            "run-api-unreadable",
            f"`gh api {path}` returned {type(payload).__name__}, expected {expected.__name__}",
        )
    return payload


def split_workflow(spec: str) -> tuple[str, str]:
    path, _, job = spec.partition("#")
    if not path or not job:
        raise ReadbackError(
            "workflow-spec-invalid", f"{spec!r} is not <workflow path>#<job id>"
        )
    return path, job


def read_protected_ref(gh_bin: str, repo: str, protected_ref: str) -> tuple[str, str]:
    """The protected ref's head, read from the API, or a named reason it is unknown.

    A facts file can name any sha it likes; the run API's record of the ref is the
    only statement about it the candidate cannot write. Reading it here is what
    turns "this run is from the protected lane" into a fact instead of a claim.
    """
    branch = protected_ref.removeprefix("refs/heads/")
    if not branch or branch == protected_ref and not protected_ref.startswith("refs/heads/"):
        branch = protected_ref
    try:
        payload = gh_json(gh_bin, f"repos/{repo}/commits/{branch}")
    except ReadbackError as exc:
        return "", f"{exc.code}: {exc.message}"
    sha = str(payload.get("sha") or "")
    if not sha:
        return "", f"run-api-unreadable: the protected ref {protected_ref!r} reported no sha"
    return sha, ""


def derive(
    *,
    gh_bin: str,
    repo: str,
    run_id: str,
    attempt: int,
    head_sha: str,
    job_id: str,
    job_name: str,
    protected_workflow: str,
    protected_ref: str = DEFAULT_PROTECTED_REF,
) -> dict[str, Any]:
    protected_path, protected_job = split_workflow(protected_workflow)

    run = gh_json(gh_bin, f"repos/{repo}/actions/runs/{run_id}/attempts/{attempt}")
    observed_attempt = run.get("run_attempt")
    if int(observed_attempt or 0) != attempt:
        raise ReadbackError(
            "run-attempt-mismatch",
            f"attempt {attempt} was asked for and the API returned attempt "
            f"{observed_attempt!r}; facts from another attempt cannot certify this one",
        )
    # A pull_request run's own `head_sha` is the ephemeral merge commit GitHub
    # builds for the check, so the candidate head arrives through the run's
    # `pull_requests` entry. Both spellings are accepted and both are recorded, so
    # a reader can see which one identified the head.
    observed_head = str(run.get("head_sha") or "")
    pull_request_heads = [
        str((item.get("head") or {}).get("sha") or "")
        for item in run.get("pull_requests") or []
        if isinstance(item, dict)
    ]
    # The pull request *number* is what turns a head sha into the ref the review
    # looked at: `refs/pull/<n>/head`. Recording it here is what lets a producer
    # bind the document's source ref to the pull request whose run it is, instead
    # of to a ref string the caller supplied.
    pull_request_numbers = [
        int(item["number"])
        for item in run.get("pull_requests") or []
        if isinstance(item, dict)
        and isinstance(item.get("number"), int)
        and not isinstance(item.get("number"), bool)
        and item["number"] > 0
    ]
    if head_sha != observed_head and head_sha not in pull_request_heads:
        raise ReadbackError(
            "run-head-mismatch",
            f"the run's head is {observed_head or '<absent>'} and its pull requests name "
            f"{pull_request_heads or '<none>'}, while the evidence names {head_sha}",
        )
    observed_path = str(run.get("path") or "")
    event = str(run.get("event") or "")
    if event not in CANDIDATE_EVENTS:
        raise ReadbackError(
            "run-event-unsupported",
            f"the run's event is {event or '<absent>'!r}; only "
            f"{', '.join(CANDIDATE_EVENTS)} can carry candidate evidence",
        )

    jobs_payload = gh_json(
        gh_bin, f"repos/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100"
    )
    jobs = jobs_payload.get("jobs") or []
    if not isinstance(jobs, list):
        raise ReadbackError("run-api-unreadable", "the jobs listing carries no jobs array")
    total = jobs_payload.get("total_count")
    # `total_count` is how a page says whether it is the whole answer. Treating a
    # missing count as "one page is enough" is a silent truncation: the job whose
    # runner carried this execution could simply not be in the page read.
    if not isinstance(total, int) or isinstance(total, bool):
        raise ReadbackError(
            "run-jobs-unpaginated",
            f"the jobs listing carries no integer total_count ({total!r}), so this readback "
            "cannot prove it saw every job of the attempt",
        )
    if total > len(jobs):
        raise ReadbackError(
            "run-jobs-truncated",
            f"the jobs listing is truncated ({len(jobs)} of {total}); the runner this job "
            "ran on is not among the pages read",
        )
    # The API names a job by its display name, not by the workflow's yaml key, so
    # both are carried: the key identifies the job in the workflow file, the
    # display name identifies it in the run. A job the run does not contain is a
    # refusal, because the runner facts would then belong to something else.
    job = next(
        (
            item
            for item in jobs
            if str(item.get("name") or "") in {job_name, job_id}
        ),
        None,
    )
    if job is None:
        names = sorted(str(item.get("name") or "") for item in jobs)
        raise ReadbackError(
            "run-job-absent",
            f"the run has no job named {job_name!r} or {job_id!r} (jobs: {names})",
        )
    labels = [str(label) for label in job.get("labels") or []]
    github_hosted = any(
        label.startswith(prefix)
        for label in labels
        for prefix in GITHUB_HOSTED_LABEL_PREFIXES
    )
    job_workflow = str(job.get("workflow_name") or "")

    # The protected class is judged on three facts that are not the candidate's to
    # write: the workflow path and job id the encoded policy names, an event whose
    # workflow definition comes from the protected ref, and the run's own head being
    # the protected ref's head. `ADV-680-R1-4` demonstrated the gap: a candidate job
    # named `evidence-attestation-protected` in a `pull_request` run satisfied the
    # first two, because both were arguments to this function and the run's job list
    # only matches a display name.
    protected_ref_sha, protected_ref_problem = read_protected_ref(gh_bin, repo, protected_ref)
    protected_event = event in PROTECTED_WORKFLOW_EVENTS
    protected_checkout = bool(protected_ref_sha) and observed_head == protected_ref_sha
    protected_spec = observed_path == protected_path and job_id == protected_job
    protected = protected_spec and protected_event and protected_checkout
    # A fresh runner kind is claimable only by the encoded protected producer
    # workflow, produced from the protected lane, on a GitHub-hosted runner: the
    # kind names an authority, so the facts that establish it have to be the facts
    # that establish the workflow, the event and the checkout.
    runner_kind = (
        "fresh_ci_container"
        if protected and github_hosted
        else "isolated_local_container"
    )

    return {
        "derived_from": DERIVED_FROM,
        "repo": repo,
        "run_id": str(run.get("id") or run_id),
        "run_attempt": attempt,
        "event": event,
        # The confirmed candidate head, plus the API's own run head, so the two
        # cannot be confused when a reviewer compares them with the evidence.
        "head_sha": head_sha,
        "run_head_sha": observed_head,
        "pull_request_head_shas": pull_request_heads,
        # The pull requests this run belongs to, so the source ref can be bound
        # to the reviewed one instead of to a caller-supplied string.
        "pull_request_numbers": pull_request_numbers,
        "workflow_path": observed_path,
        "workflow_name": job_workflow,
        "job_id": job_id,
        "job_name": str(job.get("name") or ""),
        "requested_job_name": job_name,
        "runner_name": str(job.get("runner_name") or ""),
        "runner_group": str(job.get("runner_group_name") or ""),
        "runner_labels": labels,
        "github_hosted_runner": github_hosted,
        "protected_workflow_spec": protected_workflow,
        "protected_ref": protected_ref,
        "protected_ref_sha": protected_ref_sha,
        "protected_ref_readback": ("ok" if protected_ref_sha else protected_ref_problem),
        "protected_event": protected_event,
        "protected_checkout": protected_checkout,
        "protected_spec_match": protected_spec,
        "protected_workflow": protected,
        "runner_kind": runner_kind,
    }


# The facts a document may not paraphrase. `derived_from` is a string a caller
# can type, so it is not evidence of anything on its own: what makes a facts file
# worth reading is that the same values can be read back from the run now. These
# are the fields the re-read compares, and the fields a protected claim cannot be
# made without.
REVALIDATED_FIELDS = (
    "repo",
    "run_id",
    "run_attempt",
    "event",
    "head_sha",
    "run_head_sha",
    "pull_request_head_shas",
    "pull_request_numbers",
    "workflow_path",
    "job_id",
    "job_name",
    "runner_name",
    "runner_labels",
    "github_hosted_runner",
    "protected_ref",
    "protected_ref_sha",
    "protected_event",
    "protected_checkout",
    "protected_spec_match",
    "protected_workflow",
    "runner_kind",
)
PROTECTED_KINDS = ("fresh_ci_container",)
FACT_FIELDS = ("repo", "run_id", "run_attempt", "head_sha", "job_id", "runner_kind") + (
    "protected_workflow_spec",
)


def revalidate(facts: dict[str, Any], *, gh_bin: str = "gh") -> list[str]:
    """Re-read the run and require the facts to be what the run still says.

    This is the difference between a fact and a label. `ADV-680-R0-4` showed the
    difference: a hand-written file carrying `derived_from: run-api:v0.1` and
    `runner_kind: fresh_ci_container` was accepted as facts and produced the
    protected trust class, because `derived_from` is a string anybody can type.
    Nothing in a file can prove it came from the API, so the only proof is asking
    again - with the same run, attempt, head and job - and comparing every
    immutable field, including the kind.
    """
    missing = [field for field in FACT_FIELDS if field not in facts]
    if missing:
        return [
            f"run-facts-incomplete: the facts carry no {', '.join(missing)}, so there is "
            "nothing to re-read the run with"
        ]
    try:
        attempt = int(str(facts["run_attempt"]))
    except (TypeError, ValueError):
        return [f"run-facts-incomplete: run_attempt {facts['run_attempt']!r} is not an integer"]
    try:
        fresh = derive(
            gh_bin=gh_bin,
            repo=str(facts["repo"]),
            run_id=str(facts["run_id"]),
            attempt=attempt,
            head_sha=str(facts["head_sha"]),
            job_id=str(facts["job_id"]),
            job_name=str(facts.get("job_name") or facts["job_id"]),
            protected_workflow=str(facts["protected_workflow_spec"]),
            protected_ref=str(facts.get("protected_ref") or DEFAULT_PROTECTED_REF),
        )
    except ReadbackError as exc:
        return [f"run-facts-unrevalidated: {exc.code}: {exc.message}"]
    problems: list[str] = []
    for field in REVALIDATED_FIELDS:
        if facts.get(field) != fresh.get(field):
            problems.append(
                f"run-facts-forged: {field} is {facts.get(field)!r} in the facts file but "
                f"{fresh.get(field)!r} in the run"
            )
    return problems


def load_facts(
    path: Path, *, revalidate_with=None
) -> dict[str, Any]:
    """Read facts a producer was handed, refusing anything it cannot vouch for.

    A facts file that claims a protected runner kind is accepted only when
    `revalidate_with` is supplied and the run it names agrees: the caller passes
    the re-reader, which is `run_readback.derive` against the run API. Everything
    else is a label, and a label cannot upgrade an execution.
    """
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ReadbackError("run-facts-unreadable", f"{path} cannot be read ({exc})") from exc
    except json.JSONDecodeError as exc:
        raise ReadbackError("run-facts-unreadable", f"{path} is not JSON ({exc})") from exc
    if not isinstance(payload, dict):
        raise ReadbackError("run-facts-unreadable", f"{path} is not a JSON object")
    if payload.get("derived_from") != DERIVED_FROM:
        raise ReadbackError(
            "run-facts-unproven",
            f"{path} does not come from {DERIVED_FROM}; a hand-written facts file is a label",
        )
    if payload.get("runner_kind") not in ("fresh_ci_container", "isolated_local_container"):
        raise ReadbackError(
            "run-facts-unproven", f"{path} carries no recognised runner kind"
        )
    if payload.get("runner_kind") in PROTECTED_KINDS:
        if revalidate_with is None:
            raise ReadbackError(
                "run-facts-unrevalidated",
                f"{path} claims the protected runner kind {payload.get('runner_kind')!r}, and a "
                "protected claim has to be read back from the run API; a facts file alone is a "
                "string a caller can type",
            )
        problems = revalidate_with(payload)
        if problems:
            raise ReadbackError("run-facts-unrevalidated", "; ".join(problems))
    return payload


def resolve_claim(
    run_facts: dict[str, Any] | None, claimed_kind: str | None
) -> tuple[str, str, list[str]]:
    """Return (runner_kind, trust_class, problems) for an execution.

    This is the whole point of the readback, expressed as one decision that a
    control can drive without executing anything: without facts only the local
    kind exists, a claimed protected kind without facts is unproven, and a claim
    that disagrees with the facts is forged. The trust class follows the facts
    too, so an execution can only name the protected class when the run API said
    it was the protected producer workflow on a GitHub-hosted runner.
    """
    problems: list[str] = []
    if run_facts is None:
        if claimed_kind == "fresh_ci_container":
            problems.append(
                "runner-kind-unproven: a fresh_ci_container run requires --run-facts read back "
                "from the run API; a label is not evidence of the runner an execution had"
            )
        return "isolated_local_container", "isolated_local", problems

    derived_kind = str(run_facts.get("runner_kind"))
    if claimed_kind is not None and claimed_kind != derived_kind:
        problems.append(
            f"runner-kind-forged: the claimed runner kind {claimed_kind!r} is not what the run "
            f"API records ({derived_kind!r}); a document label cannot upgrade an execution"
        )
    trust_class = (
        "protected_attestation_workflow"
        if derived_kind == "fresh_ci_container" and bool(run_facts.get("protected_workflow"))
        else "isolated_local"
    )
    return derived_kind, trust_class, problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--repo", required=True, help="OWNER/NAME")
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--attempt", required=True, type=int)
    parser.add_argument("--head-sha", required=True)
    parser.add_argument("--job-id", required=True, help="the job's workflow key")
    parser.add_argument(
        "--job-name",
        default=None,
        help="the job's display name in the run (defaults to the workflow key)",
    )
    parser.add_argument(
        "--protected-workflow",
        default=".github/workflows/ci.yml#evidence-attestation-protected",
        help="the workflow#job the encoded policy names as the protected producer",
    )
    parser.add_argument(
        "--protected-ref",
        default=DEFAULT_PROTECTED_REF,
        help="the ref a protected producer must be produced from",
    )
    parser.add_argument("--gh", default="gh", help="gh binary (a test seam)")
    parser.add_argument("--out", default=None, help="facts file (default: stdout)")
    args = parser.parse_args(argv)

    gh_bin = args.gh
    if shutil.which(gh_bin) is None:
        print(
            f"run-readback: BLOCKED ({gh_bin} is not on PATH, so the run cannot be read back)",
            file=sys.stderr,
        )
        return EXIT_BLOCKED

    try:
        facts = derive(
            gh_bin=gh_bin,
            repo=args.repo,
            run_id=args.run_id,
            attempt=args.attempt,
            head_sha=args.head_sha,
            job_id=args.job_id,
            job_name=args.job_name or args.job_id,
            protected_workflow=args.protected_workflow,
            protected_ref=args.protected_ref,
        )
    except ReadbackError as exc:
        if exc.code == "run-api-unavailable":
            print(f"run-readback: BLOCKED ({exc})", file=sys.stderr)
            return EXIT_BLOCKED
        print(f"run-readback: FAIL ({exc})", file=sys.stderr)
        return EXIT_FAIL

    payload = json.dumps(facts, indent=2, sort_keys=True) + "\n"
    if args.out:
        Path(args.out).write_text(payload, encoding="utf-8")
    else:
        sys.stdout.write(payload)
    print(
        "run-readback: PASS (runner kind "
        f"{facts['runner_kind']} derived from run {facts['run_id']} attempt "
        f"{facts['run_attempt']} path {facts['workflow_path']} labels {facts['runner_labels']})",
        file=sys.stderr,
    )
    return EXIT_PASS


if __name__ == "__main__":
    sys.exit(main())
