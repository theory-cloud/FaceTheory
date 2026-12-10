#!/usr/bin/env python3
"""Isolated-execution producer for the FaceTheory evidence lane.

The producer runs a digest-bound command plan against the **committed** candidate
tree inside a fresh workspace with an allowlisted environment, then writes:

* `execution.json` — the artifact manifest (source, plan and toolchain digests,
  per-command argv/exit/log digests, and the isolation facts it observed);
* `records/` — one record per gate/profile, carrying the real exit code;
* `logs/` — the captured command output each record digest points at;
* `attestation.json` — a `theorycloud_execution_attestation.v0.1` document.

The class of the document is not chosen here. It is derived from the run the
execution belongs to, read back from the run API: a run of the review-only lane
is `isolated_local`, and a run of the protected producer workflow, triggered by
`pull_request_target` from the protected ref, is
`protected_attestation_workflow`. Merge eligibility follows from that class plus
the facts the producer proves for itself — the verifier checkout is the protected
ref head, its ancestry is proven, the candidate moves no pinned path, and every
record is PASS. There is no flag that asks for eligibility, because a producer
that can be *asked* is a producer a candidate can ask.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import attestation  # noqa: E402
import isolation  # noqa: E402
import run_readback  # noqa: E402
import verifier  # noqa: E402

CONTRACT = attestation.CONTRACT
REPO = "theory-cloud/FaceTheory"
# `acceptance.reason` is a bounded field in the contract schema; a refusal list
# longer than that is truncated by name rather than silently dropped.
REASON_LIMIT = 256


def git(repo: Path, *args: str) -> str:
    import subprocess

    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, check=False)
    if result.returncode != 0:
        raise isolation.IsolationError(
            "source-unbound",
            f"git {' '.join(args)} failed: {result.stderr.decode('utf-8', 'replace').strip()}",
        )
    return result.stdout.decode("utf-8").strip()


def record_status(exit_code: int) -> str:
    return "PASS" if exit_code == 0 else "FAIL"


def build_manifest(bundle: isolation.ExecutionBundle) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "execution_id": bundle.execution_id,
        "source": {
            "repo": REPO,
            "sha": bundle.source_sha,
            "tree": bundle.source_tree,
            "ref": bundle.ref,
            "event_name": bundle.event_name,
        },
        "plan": {"id": bundle.plan["id"], "sha256": bundle.plan_sha256},
        "toolchain": {"files": bundle.toolchain, "sha256": bundle.toolchain_sha256},
        "execution": {
            "started_at": bundle.started_at,
            "completed_at": bundle.completed_at,
            "runner": {
                "kind": bundle.runner_kind,
                "fresh_workspace": True,
                "credentials": "none",
                # Derived from the containment's observed facts, never written as
                # a preference: the producer refused the run if the facts did not
                # prove the mode.
                "network_egress": bundle.sentinels.get("networkEgress"),
                "image_sha256": bundle.image_digest,
                "containment": bundle.containment_backend,
                "containment_profile_sha256": bundle.containment_profile_sha256,
                "host_socket_mounted": bool(bundle.sentinels.get("hostSocketMounted")),
                "host_home_mounted": bool(bundle.sentinels.get("hostHomeMounted")),
            },
            "isolation": bundle.sentinels,
        },
        "commands": [
            {
                "gate": command.gate,
                "profile": command.profile,
                "argv": list(command.argv),
                "argv_sha256": command.argv_sha256(),
                "exit_code": command.exit_code,
                "started_at": command.started_at,
                "completed_at": command.completed_at,
                "log_sha256": command.log_sha256,
                "log_bytes": command.log_bytes,
                "log_ref": f"logs/{command.gate}-{command.profile}.log",
            }
            for command in bundle.commands
        ],
    }


def manifest_digest(manifest: dict[str, Any]) -> str:
    return isolation.digest_bytes(isolation.canonical_json(manifest))


def write_records(bundle: isolation.ExecutionBundle, out_dir: Path) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    records_dir = out_dir / "records"
    records_dir.mkdir(parents=True, exist_ok=True)
    for command in bundle.commands:
        record = {
            "schemaVersion": 1,
            "gate": command.gate,
            "profile": command.profile,
            "status": record_status(command.exit_code),
            "argv": list(command.argv),
            "argv_sha256": command.argv_sha256(),
            "exitCode": command.exit_code,
            "startedAt": command.started_at,
            "finishedAt": command.completed_at,
            "logDigest": command.log_sha256,
            "source": {"sha": bundle.source_sha, "tree": bundle.source_tree},
            "executionId": bundle.execution_id,
        }
        record["recordDigest"] = isolation.digest_bytes(isolation.canonical_json(record))
        path = records_dir / f"{command.gate}-{command.profile}.json"
        path.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        records.append(
            {
                "gate": command.gate,
                "profile": command.profile,
                "status": record["status"],
                "record_sha256": record["recordDigest"],
                "artifact_uri": f"evidence://facetheory/{bundle.execution_id}/"
                f"{command.gate}-{command.profile}.json",
            }
        )
    return records


def eligibility_problems(
    *,
    trust_class: str,
    run_facts: dict[str, Any] | None,
    verifier_checkout: str,
    protected_head: str,
    pinned_problems: list[str],
    commands: list[Any],
    source_event: str,
    source_ref: str,
    policy: attestation.TrustPolicy,
) -> list[str]:
    """Everything that must hold before a run may authorize a candidate merge.

    Each condition is a fact this producer proved for itself or read back from the
    run API; none of them is an argument. The class comes from the run record, the
    verifier and the pin from git, the exit codes from the execution, and the
    source shape from the encoded policy, so "eligible" cannot be claimed into
    existence by a caller, a candidate, or a document.
    """
    problems: list[str] = []
    if trust_class != "protected_attestation_workflow":
        problems.append(
            f"producer-class-{trust_class}: only a protected producer on a protected ref, read "
            "back from the run API, can authorize a merge"
        )
    elif run_facts is None:
        problems.append("run-facts-absent: no run facts were read back for this execution")
    if verifier_checkout != protected_head:
        problems.append(
            f"verifier-pin-stale: the verifier checkout {verifier_checkout} is not the "
            f"protected ref head {protected_head}"
        )
    problems.extend(pinned_problems)
    failed = sorted({f"{item.gate}/{item.profile}" for item in commands if item.exit_code != 0})
    if failed:
        problems.append("records-not-pass: " + ", ".join(failed))
    if source_event != policy.candidate_event:
        problems.append(
            f"source-event-{source_event}: only {policy.candidate_event!r} can authorize a merge"
        )
    if not re.fullmatch(policy.candidate_ref_pattern, source_ref):
        problems.append(
            f"source-ref-{source_ref}: pull_request evidence must use the encoded ref shape"
        )
    return problems


def bounded_reason(problems: list[str]) -> str:
    """Join refusals into the bounded reason field without losing the first one."""
    text = "; ".join(problems)
    if len(text) <= REASON_LIMIT:
        return text
    return text[: REASON_LIMIT - 3] + "..."


def build_attestation(
    *,
    bundle: isolation.ExecutionBundle,
    records: list[dict[str, Any]],
    manifest_sha256: str,
    event_name: str,
    protected_ref: str,
    protected_ref_head_sha: str,
    verifier_checkout_sha: str,
    run_id: str,
    run_attempt: int,
    workflow: str,
    job_id: str,
    trust_class: str,
    verified: bool,
    eligible: bool,
    reason: str,
    stamp: str,
) -> dict[str, Any]:
    # An execution producer never authorizes its own merge on its own word:
    # eligibility is derived in `eligibility_problems` from facts, and the class
    # is derived from the run API. What is written here is the conclusion those
    # facts support, and `attestation.require_valid` then re-checks the whole
    # document against the contract before anything is published.
    verifier_label = (
        "run-readback+split-root:v0.1" if verified else "not-independently-attested"
    )
    return {
        "contract": CONTRACT,
        "execution_id": bundle.execution_id,
        "created_at": stamp,
        "producer": {
            "repo": REPO,
            "workflow": workflow,
            "run_id": run_id,
            "run_attempt": run_attempt,
            "job_id": job_id,
            "trust_class": trust_class,
        },
        "source": {
            "repo": REPO,
            "sha": bundle.source_sha,
            "tree": bundle.source_tree,
            "ref": bundle.ref,
            "event_name": event_name,
        },
        "inputs": {
            "manifest_sha256": manifest_sha256,
            "command_plan_sha256": bundle.plan_sha256,
            "toolchain_lock_sha256": bundle.toolchain_sha256,
        },
        "execution": {
            "started_at": bundle.started_at,
            "completed_at": bundle.completed_at,
            "runner": {
                "kind": bundle.runner_kind,
                # The image digest the runtime actually resolved against the pin.
                "image_sha256": bundle.image_digest,
                "fresh_workspace": True,
                "credentials": "none",
                # Proven by the containment, not asserted by the producer.
                "network_egress": bundle.sentinels.get("networkEgress"),
                "host_socket_mounted": bool(bundle.sentinels.get("hostSocketMounted")),
                "host_home_mounted": bool(bundle.sentinels.get("hostHomeMounted")),
            },
            "commands": [
                {
                    "gate": command.gate,
                    "profile": command.profile,
                    "argv_sha256": command.argv_sha256(),
                    "exit_code": command.exit_code,
                    "log_sha256": command.log_sha256,
                }
                for command in bundle.commands
            ],
        },
        "records": records,
        "attestation": {
            "issuer": f"https://github.com/{REPO}/actions",
            "subject": f"repo:{REPO}:execution:{bundle.execution_id}",
            "bundle_uri": f"attestation://facetheory/{bundle.execution_id}/execution.json",
            "verification": {
                "verified": verified,
                "verifier": verifier_label,
                "verified_at": stamp,
                "verification_log_sha256": manifest_sha256,
                "verifier_checkout_sha": verifier_checkout_sha,
                "protected_ref": protected_ref,
                # Observed, not asserted: the producer resolved the protected
                # ref and proved the verifier commit is reachable from it before
                # it wrote this document, and refuses instead of guessing.
                "protected_ref_readback": {
                    "ref": protected_ref,
                    "observed_head_sha": protected_ref_head_sha,
                    "verifier_checkout_ancestor": True,
                },
                "run_readback": {
                    "head_sha": bundle.source_sha,
                    "tree_sha": bundle.source_tree,
                    # The attempt this execution really was, not a constant: a
                    # re-run's facts cannot be answered with attempt 1's.
                    "run_attempt": run_attempt,
                    "artifact_manifest_sha256": manifest_sha256,
                },
            },
        },
        "acceptance": {
            "merge_eligible": eligible,
            "reason": reason,
            "post_merge_recheck_required": True,
        },
        "proof": {
            "execution_observed": True,
            "source_bound": True,
            "does_not_prove": [
                "deployment",
                "customer_workload",
                "live_github_enforcement",
                "cloud_configuration",
                "red_team_result",
            ],
        },
    }


def iso_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run the isolated review-only execution plan.")
    parser.add_argument("--plan", required=True, help="path to the digest-bound command plan")
    parser.add_argument("--out", required=True, help="directory for the execution bundle")
    parser.add_argument("--repo", default=None, help="repository checkout (defaults to cwd)")
    parser.add_argument(
        "--workspace-root",
        default=None,
        help="fresh-workspace root; defaults to a new system temporary directory",
    )
    parser.add_argument(
        "--source-sha",
        default=None,
        help=(
            "the exact commit this execution attests (defaults to HEAD). CI checks out the "
            "pull-request merge ref and names the candidate head here, so the evidence binds the "
            "head commit rather than the merge commit the checkout happened to produce"
        ),
    )
    parser.add_argument(
        "--ref", default=None, help="source ref this execution names (defaults to HEAD's ref)"
    )
    parser.add_argument(
        "--event",
        default=None,
        choices=["pull_request", "workflow_dispatch", "push", "local"],
        help="source event (defaults to pull_request when a PR ref is named, else local)",
    )
    parser.add_argument("--protected-ref", default="refs/heads/staging")
    parser.add_argument(
        "--verifier-checkout",
        default=None,
        help="the protected-ref commit this producer was invoked from",
    )
    parser.add_argument("--run-id", default=None, help="positive integer run identity")
    parser.add_argument("--job-id", default="evidence-attestation-review-only")
    parser.add_argument(
        "--gh",
        default="gh",
        help=(
            "gh binary used to re-read a protected run-facts claim; a claim that cannot be "
            "re-read is refused rather than believed (a test seam)"
        ),
    )
    parser.add_argument(
        "--run-facts",
        default=None,
        help=(
            "the run facts scripts/gov-attestation/run_readback.py derived from the run API; the "
            "runner kind and the trust class come from these, never from a claim"
        ),
    )
    parser.add_argument(
        "--run-attempt",
        default=1,
        type=int,
        help="the run attempt this execution is (must match the run facts when they are given)",
    )
    parser.add_argument(
        "--runner-kind",
        default=None,
        choices=["isolated_local_container", "fresh_ci_container"],
        help=(
            "a claim about the runner kind, accepted only when the run facts agree with it; "
            "without --run-facts only isolated_local_container is claimable"
        ),
    )
    parser.add_argument("--keep-workspace", action="store_true")
    args = parser.parse_args(argv)

    repo = Path(args.repo).resolve() if args.repo else Path.cwd().resolve()
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    home_dir = isolation.host_home()

    try:
        policy = attestation.load_policy()
        schema = attestation.load_schema(policy=policy)
        plan = isolation.load_plan(Path(args.plan))
        head = args.source_sha or git(repo, "rev-parse", "HEAD")
        isolation.require(
            len(head) == 40,
            "source-unbound",
            f"--source-sha must be a 40-character commit id, got {head!r}",
        )
        tree = git(repo, "rev-parse", f"{head}^{{tree}}")
        ref = args.ref or git(repo, "rev-parse", "--symbolic-full-name", "HEAD") or "HEAD"
        event_name = args.event or ("pull_request" if ref.startswith("refs/pull/") else "local")
        try:
            protected_head = verifier.resolve_commit(repo, args.protected_ref)
        except verifier.VerifierError as exc:
            raise isolation.IsolationError(
                "protected-ref-unresolvable",
                f"{args.protected_ref} is not resolvable in this checkout, so the run cannot "
                "name the protected verifier it descends from",
            ) from exc
        verifier_checkout = args.verifier_checkout or protected_head
        isolation.require(
            verifier_checkout != head,
            "verifier-self",
            "the producer cannot name its own head as the verifier checkout; pass "
            "--verifier-checkout with the protected-ref commit it was invoked from",
        )
        try:
            ancestry = verifier.is_ancestor(repo, verifier_checkout, protected_head)
        except verifier.VerifierError as exc:
            raise isolation.IsolationError(
                "verifier-lineage-unproven", f"the verifier ancestry could not be read: {exc.message}"
            ) from exc
        isolation.require(
            ancestry is True,
            "verifier-lineage-unproven",
            f"the verifier checkout {verifier_checkout} is not reachable from "
            f"{args.protected_ref} ({protected_head}); the evidence cannot claim that lane",
        )
        run_id = args.run_id or str(int(time.time()))
        isolation.require(
            str(run_id).isdigit() and int(run_id) > 0,
            "run-id-invalid",
            "the run identity must be a positive integer string",
        )
        # The runner kind is a claim about authority, so it is derived from the
        # run API's own record of this execution and from nothing else. Without
        # facts, only the local kind is available: a caller may not label a run
        # into the protected class, and the label a caller does pass has to agree
        # with what the API said.
        run_facts: dict[str, Any] | None = None
        if args.run_facts:
            try:
                # A facts file only describes a run while the run still says the
                # same thing. `derived_from` is a string any caller can type, so a
                # protected claim is re-read from the run API here and every
                # immutable field is compared, including the runner kind.
                run_facts = run_readback.load_facts(
                    Path(args.run_facts),
                    revalidate_with=lambda payload: run_readback.revalidate(
                        payload, gh_bin=args.gh
                    ),
                )
            except run_readback.ReadbackError as exc:
                raise isolation.IsolationError(
                    "run-facts-unproven", f"{exc.code}: {exc.message}"
                ) from exc
            isolation.require(
                str(run_facts.get("run_id")) == str(run_id),
                "run-facts-mismatch",
                f"the run facts name run {run_facts.get('run_id')!r}, this execution is {run_id}",
            )
            isolation.require(
                int(run_facts.get("run_attempt") or 0) == int(args.run_attempt),
                "run-facts-mismatch",
                f"the run facts are attempt {run_facts.get('run_attempt')!r}, this execution is "
                f"attempt {args.run_attempt}",
            )
            isolation.require(
                str(run_facts.get("head_sha")) == head,
                "run-facts-mismatch",
                f"the run facts name head {run_facts.get('head_sha')!r}, the evidence names {head}",
            )
            # The run's trigger and the document's source event are two different
            # words for one relationship: a protected producer is triggered by
            # `pull_request_target` and attests a `pull_request` candidate, so the
            # pair is judged by the encoded pairing rather than by string equality.
            event_problems = run_readback.source_event_errors(
                str(run_facts.get("event") or ""), event_name
            )
            isolation.require(
                not event_problems,
                "run-facts-mismatch",
                "; ".join(event_problems)
                or f"the run facts name event {run_facts.get('event')!r}, the evidence names "
                f"{event_name!r}",
            )
            # The source ref the document names has to be the ref the run resolved
            # the head from: the pull request the run belongs to. Checking it here
            # keeps a document from describing a different pull request than the
            # one whose run facts are attached.
            expected_ref = run_readback.candidate_ref_for(run_facts)
            if expected_ref is not None:
                isolation.require(
                    ref == expected_ref,
                    "run-facts-mismatch",
                    f"the run binds {expected_ref}, while the evidence names ref {ref!r}",
                )
        derived_kind, trust_class, kind_problems = run_readback.resolve_claim(
            run_facts, args.runner_kind
        )
        if kind_problems:
            raise isolation.IsolationError(
                "runner-kind-refused", "; ".join(kind_problems)
            )
        root = (
            Path(args.workspace_root).resolve()
            if args.workspace_root
            else Path(tempfile.mkdtemp(prefix="facetheory-attestation-root-"))
        )
        workspace, home, log_dir = isolation.prepare_workspace(
            root, home_dir, repo=repo, head_sha=head
        )
        # The containment is established before anything executes, and it is
        # required here: an attestation describes a run whose egress mode was
        # enforced and observed, so the producer refuses rather than accepting a
        # context that merely lacks a pointer to the network.
        profile = isolation.load_containment_profile()
        containment = isolation.establish_containment(
            profile,
            workspace=workspace,
            home=home,
            log_dir=log_dir,
            host_home=home_dir,
            allow_in_context=False,
        )
    except (isolation.IsolationError, attestation.ContractError) as exc:
        print(f"producer: FAIL ({exc})", file=sys.stderr)
        return 1

    started = isolation.utc_timestamp()
    bundle = isolation.ExecutionBundle(
        execution_id=f"exec_facetheory_{int(time.time())}_{head[:12]}",
        plan=plan,
        plan_sha256=isolation.digest_bytes(Path(args.plan).read_bytes()),
        source_sha=head,
        source_tree=tree,
        ref=ref,
        event_name=event_name,
        runner_kind=derived_kind,
        started_at=started,
        completed_at=started,
        toolchain=[],
        toolchain_sha256="",
        image_digest=containment.image_digest,
        containment_backend=containment.backend,
        containment_profile_sha256=profile.sha256,
        workspace=workspace,
        home=home,
        log_dir=log_dir,
    )
    exit_code = 0
    try:
        bundle.toolchain, bundle.toolchain_sha256 = isolation.toolchain_digests(
            repo, [str(item) for item in plan["toolchainLock"]]
        )
        env = containment.child_env()
        bundle.sentinels = isolation.probe_sentinels(
            workspace, home, home_dir, env, network=containment.facts
        )
        isolation.require_proven_egress(profile.network_egress, containment.facts)
        isolation.require(
            bundle.sentinels.get("networkEgress") == profile.network_egress,
            "network-egress-mismatch",
            f"the recorded mode {bundle.sentinels.get('networkEgress')!r} is not the proven "
            f"mode {profile.network_egress!r}",
        )
        bundle.commands = isolation.execute_plan(
            plan={
                "id": plan["id"],
                "commands": [
                    {
                        "gate": command["gate"],
                        "profile": command["profile"],
                        "argv": [str(item) for item in command["argv"]],
                        "timeoutSeconds": command.get("timeoutSeconds", 1800),
                    }
                    for command in plan["commands"]
                ],
            },
            workspace=workspace,
            home=home,
            log_dir=log_dir,
            host_home=home_dir,
            containment=containment,
            profile=profile,
        )
        bundle.completed_at = isolation.utc_timestamp()
        manifest = build_manifest(bundle)
        manifest_sha256 = manifest_digest(manifest)
        records = write_records(bundle, out_dir)
        # Eligibility is derived, never requested: the class comes from the run
        # API, the pin from git, the exit codes from the execution and the source
        # shape from the encoded policy. A pinned-path change is not a failure -
        # it is a review-only classification for that candidate, which is exactly
        # what the pull request that lands a new pinned file must get.
        pinned_problems = (
            verifier.pinned_surface_errors(repo, head, protected_head)
            if trust_class == "protected_attestation_workflow"
            else []
        )
        problems = eligibility_problems(
            trust_class=trust_class,
            run_facts=run_facts,
            verifier_checkout=verifier_checkout,
            protected_head=protected_head,
            pinned_problems=pinned_problems,
            commands=bundle.commands,
            source_event=event_name,
            source_ref=ref,
            policy=policy,
        )
        eligible = not problems
        # `verified` describes the run, not the candidate: the facts were read back
        # from the run API and the verifier ancestry was proven in git, which is
        # true of a pinned-changing protected run too. What that run may *authorize*
        # is a separate question, and `acceptance.reason` carries the answer.
        verified = trust_class == "protected_attestation_workflow"
        reason = (
            "Protected producer read run, attempt, head, tree and artifact manifest back from "
            "the run API, proved the verifier checkout is the protected ref head, and the "
            "candidate moves no pinned path."
            if eligible
            else bounded_reason(problems)
        )
        stamp = iso_now()
        document = build_attestation(
            bundle=bundle,
            records=records,
            manifest_sha256=manifest_sha256,
            event_name=event_name,
            protected_ref=args.protected_ref,
            protected_ref_head_sha=protected_head,
            verifier_checkout_sha=verifier_checkout,
            run_id=str(run_id),
            run_attempt=int(args.run_attempt),
            workflow=f".github/workflows/ci.yml#{args.job_id}",
            job_id=args.job_id,
            trust_class=trust_class,
            verified=verified,
            eligible=eligible,
            reason=reason,
            stamp=stamp,
        )
        attestation.require_valid(document, policy, schema)
    except (isolation.IsolationError, attestation.ContractError) as exc:
        print(f"producer: FAIL ({exc})", file=sys.stderr)
        containment.close()
        if not args.keep_workspace:
            isolation.remove_workspace(workspace)
        return 1

    logs_dir = out_dir / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    for command in bundle.commands:
        target = logs_dir / f"{command.gate}-{command.profile}.log"
        if command.log_path.exists():
            target.write_bytes(command.log_path.read_bytes())
    manifest["artifact"] = {
        "manifest_sha256": manifest_sha256,
        "attestation": "attestation.json",
        "records": "records",
        "logs": "logs",
    }
    (out_dir / "execution.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    (out_dir / "manifest.json").write_text(
        json.dumps(
            {"manifest_sha256": manifest_sha256, "artifact": manifest["artifact"]},
            indent=2,
            sort_keys=True,
        )
        + "\n",
        encoding="utf-8",
    )
    (out_dir / "attestation.json").write_text(
        json.dumps(document, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    containment.close()
    if not args.keep_workspace:
        isolation.remove_workspace(workspace)
    failed = [command for command in bundle.commands if command.exit_code != 0]
    summary = {
        "execution_id": bundle.execution_id,
        "head": bundle.source_sha,
        "tree": bundle.source_tree,
        "manifest_sha256": manifest_sha256,
        "trust_class": document["producer"]["trust_class"],
        "merge_eligible": document["acceptance"]["merge_eligible"],
        "acceptance_reason": document["acceptance"]["reason"],
        "commands": [
            {"gate": c.gate, "profile": c.profile, "exit_code": c.exit_code} for c in bundle.commands
        ],
        "isolation": {
            key: bundle.sentinels.get(key)
            for key in (
                "freshWorkspace",
                "hostHomeMounted",
                "hostSocketMounted",
                "credentialEnvNames",
                "networkEgress",
            )
        },
        # The observed network topology, so the lane prints what was proven rather
        # than the mode it hoped for.
        "network": {
            "backend": bundle.containment_backend,
            "mode": bundle.sentinels.get("networkEgress"),
            "image": bundle.image_digest,
            "interfaces": (bundle.sentinels.get("network") or {}).get("interfaces"),
            "defaultRoute": (bundle.sentinels.get("network") or {}).get("defaultRoute"),
            "routes": (bundle.sentinels.get("network") or {}).get("routes"),
            "dns": (bundle.sentinels.get("network") or {}).get("dns"),
            "tcp": (bundle.sentinels.get("network") or {}).get("tcp"),
            "container": (bundle.sentinels.get("network") or {}).get("container"),
        },
    }
    print("producer: " + json.dumps(summary, sort_keys=True))
    if failed:
        for command in failed:
            print(
                f"producer: FAIL ({command.gate}/{command.profile}) exit {command.exit_code}; "
                f"log {command.log_path}",
                file=sys.stderr,
            )
        exit_code = 1
    elif document["acceptance"]["merge_eligible"]:
        print(
            "producer: PASS (every plan command exited zero; protected attestation, "
            "merge_eligible=true)"
        )
    else:
        print(
            "producer: PASS (every plan command exited zero; merge_eligible=false; "
            f"{document['acceptance']['reason']})"
        )
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
