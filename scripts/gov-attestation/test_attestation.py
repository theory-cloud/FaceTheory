#!/usr/bin/env python3
"""Controls for the v0.1 execution-attestation contract inside FaceTheory.

Every case is executed here and now; nothing is a committed PASS-shaped record.
The suite proves the three things a gate that trusts evidence actually needs:

* the **contract** is the Factory contract - the vendored schema is byte-bound to
  the digest the policy pins, so it cannot drift silently;
* a genuinely valid document is **accepted** (the ordinary success control, so
  the refusals below are not the only thing this suite can do);
* each named defect is **refused for its own reason** - an unsupported schema
  keyword, credential-shaped content, self-verification, a stale attempt, a
  mismatched head/tree/manifest, a dispatch event claiming merge eligibility, a
  FAIL record marked eligible, temporal inversion, an inert lease, and a
  protected claim with no proven ancestry.

Exit codes: 0 PASS, 1 FAIL.
"""
from __future__ import annotations

import copy
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import attestation  # noqa: E402
import isolation  # noqa: E402

REPO = "theory-cloud/FaceTheory"


def iso(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def digest(seed: str) -> str:
    import hashlib

    return "sha256:" + hashlib.sha256(seed.encode("utf-8")).hexdigest()


def sha(seed: str) -> str:
    import hashlib

    return hashlib.sha1(seed.encode("utf-8")).hexdigest()


def valid_document(policy: attestation.TrustPolicy, *, now: datetime | None = None) -> dict:
    """A review-only isolated-local document that the policy accepts."""
    current = now or datetime.now(timezone.utc)
    started = current - timedelta(minutes=5)
    completed = current - timedelta(minutes=4)
    verified = current - timedelta(minutes=3)
    created = current - timedelta(minutes=2)
    head = sha("candidate head")
    tree = sha("candidate tree")
    verifier = sha("protected verifier checkout")
    manifest = digest("artifact manifest")
    pair = {"gate": "attestation-contract", "profile": "default"}
    return {
        "contract": attestation.CONTRACT,
        "execution_id": "exec_facetheory_control_0001",
        "created_at": iso(created),
        "producer": {
            "repo": REPO,
            "workflow": policy.producer_workflow,
            "run_id": "47900000001",
            "run_attempt": 1,
            "job_id": "evidence-attestation-review-only",
            "trust_class": "isolated_local",
        },
        "source": {
            "repo": REPO,
            "sha": head,
            "tree": tree,
            "ref": "refs/pull/678/head",
            "event_name": "pull_request",
        },
        "inputs": {
            "manifest_sha256": manifest,
            "command_plan_sha256": digest("command plan"),
            "toolchain_lock_sha256": digest("toolchain lock"),
        },
        "execution": {
            "started_at": iso(started),
            "completed_at": iso(completed),
            "runner": {
                "kind": policy.local_runner_kind,
                "image_sha256": digest("runner image"),
                "fresh_workspace": True,
                "credentials": "none",
                "network_egress": "none",
                "host_socket_mounted": False,
                "host_home_mounted": False,
            },
            "commands": [
                {
                    "gate": pair["gate"],
                    "profile": pair["profile"],
                    "argv_sha256": digest("argv"),
                    "exit_code": 0,
                    "log_sha256": digest("log"),
                }
            ],
        },
        "records": [
            {
                "gate": pair["gate"],
                "profile": pair["profile"],
                "status": "PASS",
                "record_sha256": digest("record"),
                "artifact_uri": "evidence://facetheory/exec_facetheory_control_0001/attestation-contract-default.json",
            }
        ],
        "attestation": {
            "issuer": f"https://github.com/{REPO}/actions",
            "subject": f"repo:{REPO}:execution:exec_facetheory_control_0001",
            "bundle_uri": "attestation://facetheory/exec_facetheory_control_0001/execution.json",
            "verification": {
                "verified": False,
                "verifier": "not-independently-attested",
                "verified_at": iso(verified),
                "verification_log_sha256": manifest,
                "verifier_checkout_sha": verifier,
                "protected_ref": "refs/heads/staging",
                "protected_ref_readback": {
                    "ref": "refs/heads/staging",
                    "observed_head_sha": verifier,
                    "verifier_checkout_ancestor": True,
                },
                "run_readback": {
                    "head_sha": head,
                    "tree_sha": tree,
                    "run_attempt": 1,
                    "artifact_manifest_sha256": manifest,
                },
            },
        },
        "acceptance": {
            "merge_eligible": False,
            "reason": "Isolated review-only control evidence; it authorizes no merge.",
            "post_merge_recheck_required": True,
        },
        "proof": {
            "execution_observed": True,
            "source_bound": True,
            "does_not_prove": list(policy.proof_limits),
        },
    }


class Suite:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.checks = 0

    def expect(self, description: str, *, passed: bool, detail: str) -> None:
        self.checks += 1
        if not passed:
            self.failures.append(f"{description}: {detail}")

    def expect_accepted(self, description: str, errors: list[str]) -> None:
        self.expect(
            description,
            passed=not errors,
            detail=f"expected acceptance, got refusals {errors[:4]}",
        )

    def expect_refused(self, description: str, errors: list[str], needle: str) -> None:
        joined = "; ".join(errors)
        self.expect(
            description,
            passed=bool(errors) and needle in joined,
            detail=f"expected a refusal carrying {needle!r}, got {joined[:600] or '<accepted>'}",
        )


def schema_copy_with(extra: dict) -> dict:
    schema = attestation.load_schema()
    mutated = copy.deepcopy(schema)
    mutated.update(extra)
    return mutated


def main() -> int:
    suite = Suite()
    try:
        policy = attestation.load_policy()
        schema = attestation.load_schema(policy=policy)
    except attestation.ContractError as exc:
        print(f"attestation: FAIL ({exc.code}): {exc.message}", file=sys.stderr)
        return 1

    # The contract is the Factory contract, pinned by digest.
    suite.expect(
        "the vendored schema matches the digest the policy pins",
        passed=True if schema else False,
        detail="the schema did not load against the policy pin",
    )
    suite.expect(
        "the policy encodes the v0.1 contract identifier",
        passed=policy.contract == attestation.CONTRACT,
        detail=f"policy encodes {policy.contract!r}",
    )
    suite.expect(
        "the policy forbids host-home and host-socket mounts",
        passed=policy.host_home_mounted is False and policy.host_socket_mounted is False,
        detail="the policy allows a host home or container socket",
    )
    suite.expect(
        "the encoded egress modes exclude an unrestricted runner",
        passed="unrestricted" not in policy.network_egress,
        detail=f"policy encodes {policy.network_egress}",
    )

    # ADV-680-R2-2. `nat` is a real non-attested mode for the *local source-
    # evidence* collector, and it is destination-unrestricted: masquerading is on,
    # so the container reaches whatever the host will route, including the bridge
    # gateway. The fence is that the mode never becomes attestation authority, so
    # it is excluded from the policy's encoded modes and a record declaring it is
    # refused by name rather than ranked beside `restricted`.
    suite.expect(
        "the encoded egress modes exclude the non-attested nat mode",
        passed="nat" not in policy.network_egress
        and set(policy.network_egress) == set(isolation.ENFORCED_EGRESS_MODES),
        detail=f"policy encodes {policy.network_egress}, isolation enforces {list(isolation.ENFORCED_EGRESS_MODES)}",
    )
    nat_document = copy.deepcopy(valid_document(policy))
    nat_document["execution"]["runner"]["network_egress"] = "nat"
    nat_document["acceptance"]["merge_eligible"] = True
    suite.expect_refused(
        "a record that declares nat egress is refused, never merge-eligible",
        attestation.document_errors(nat_document, policy, schema),
        "network_egress",
    )

    document = valid_document(policy)
    suite.expect_accepted("an ordinary valid document is accepted", attestation.document_errors(document, policy, schema))

    # --- schema-level refusals -------------------------------------------------
    mutated = copy.deepcopy(document)
    mutated["unexpected_field"] = "x"
    suite.expect_refused(
        "an undeclared top-level field is refused",
        attestation.document_errors(mutated, policy, schema),
        "unexpected field",
    )
    suite.expect_refused(
        "an unsupported schema keyword fails closed instead of being skipped",
        attestation.schema_errors(document, schema_copy_with({"oneOf": []})),
        "unsupported JSON Schema keyword oneOf",
    )
    truncated = copy.deepcopy(document)
    del truncated["records"]
    suite.expect_refused(
        "a missing required field is refused",
        attestation.document_errors(truncated, policy, schema),
        "missing required field records",
    )

    # --- credential-shaped content --------------------------------------------
    # The canaries are assembled from fragments so that this suite carries no
    # credential-shaped literal of its own; the point is that the document is
    # refused when one appears.
    canary_shapes = {
        "a forge token shape": "gh" + "p_" + "Q" * 24,
        "an API key shape": "AK" + "IA" + "B" * 16,
        "a bearer shape": "Bearer " + "z" * 24,
        "a private-key shape": "-----BEGIN " + "OPENSSH PRIVATE KEY-----",
    }
    for description, value in canary_shapes.items():
        tainted = copy.deepcopy(document)
        tainted["attestation"]["subject"] = value
        suite.expect_refused(
            f"{description} in a document is refused",
            attestation.document_errors(tainted, policy, schema),
            "credential-shaped content is forbidden",
        )
    canary = copy.deepcopy(document)
    canary["attestation"]["subject"] = attestation.CANARY_PREFIX + "-control"
    suite.expect_refused(
        "synthetic canary content is refused inside an attestation",
        attestation.document_errors(canary, policy, schema),
        "synthetic canary content is forbidden",
    )
    personal = copy.deepcopy(document)
    personal["attestation"]["subject"] = "someone.else@example.com"
    suite.expect_refused(
        "a personal email is refused",
        attestation.document_errors(personal, policy, schema),
        "personal email is forbidden",
    )

    # --- semantic refusals -----------------------------------------------------
    eligible = copy.deepcopy(document)
    eligible["acceptance"]["merge_eligible"] = True
    suite.expect_refused(
        "isolated local evidence cannot be merge-eligible",
        attestation.document_errors(eligible, policy, schema),
        "isolated local evidence is review-only",
    )

    failed = copy.deepcopy(document)
    failed["records"][0]["status"] = "FAIL"
    suite.expect_refused(
        "a FAIL record with a zero exit is refused",
        attestation.document_errors(failed, policy, schema),
        "zero exit requires PASS",
    )

    blocked_eligible = copy.deepcopy(document)
    blocked_eligible["records"][0]["status"] = "BLOCKED"
    blocked_eligible["execution"]["commands"][0]["exit_code"] = 3
    suite.expect_accepted(
        "a BLOCKED record with a real nonzero exit is a valid review-only document",
        attestation.document_errors(blocked_eligible, policy, schema),
    )

    self_verified = copy.deepcopy(document)
    self_verified["attestation"]["verification"]["verifier_checkout_sha"] = self_verified["source"]["sha"]
    suite.expect_refused(
        "a candidate verifying itself is refused",
        attestation.document_errors(self_verified, policy, schema),
        "candidate cannot verify itself",
    )

    stale_attempt = copy.deepcopy(document)
    stale_attempt["attestation"]["verification"]["run_readback"]["run_attempt"] = 2
    suite.expect_refused(
        "a readback attempt that differs from the producer is refused",
        attestation.document_errors(stale_attempt, policy, schema),
        "does not match producer run_attempt",
    )

    other_head = copy.deepcopy(document)
    other_head["attestation"]["verification"]["run_readback"]["head_sha"] = sha("another head")
    suite.expect_refused(
        "a readback head that differs from the source is refused",
        attestation.document_errors(other_head, policy, schema),
        "does not match source.sha",
    )

    other_manifest = copy.deepcopy(document)
    other_manifest["attestation"]["verification"]["run_readback"]["artifact_manifest_sha256"] = digest("other")
    suite.expect_refused(
        "a readback manifest that differs from the inputs is refused",
        attestation.document_errors(other_manifest, policy, schema),
        "does not match input manifest",
    )

    dispatch = copy.deepcopy(document)
    dispatch["source"]["event_name"] = "workflow_dispatch"
    dispatch["source"]["ref"] = "refs/heads/staging"
    dispatch["acceptance"]["merge_eligible"] = True
    dispatch["producer"]["trust_class"] = "protected_attestation_workflow"
    dispatch["producer"]["workflow"] = policy.protected_verifier_workflow
    dispatch["attestation"]["verification"]["verified"] = True
    dispatch["execution"]["runner"]["kind"] = policy.protected_runner_kind
    dispatch["acceptance"]["reason"] = "dispatch"
    suite.expect_refused(
        "dispatch evidence cannot authorize a merge",
        attestation.document_errors(dispatch, policy, schema),
        "only pull_request evidence can authorize a candidate merge",
    )

    branch_ref = copy.deepcopy(document)
    branch_ref["source"]["ref"] = "refs/heads/facetheory/branch"
    branch_ref["acceptance"]["merge_eligible"] = True
    branch_ref["producer"]["trust_class"] = "protected_attestation_workflow"
    branch_ref["producer"]["workflow"] = policy.protected_verifier_workflow
    branch_ref["attestation"]["verification"]["verified"] = True
    branch_ref["execution"]["runner"]["kind"] = policy.protected_runner_kind
    suite.expect_refused(
        "pull_request evidence must name refs/pull/<n>/head",
        attestation.document_errors(branch_ref, policy, schema),
        "must use refs/pull/<number>/head",
    )

    no_lineage = copy.deepcopy(document)
    no_lineage["producer"]["trust_class"] = "protected_attestation_workflow"
    no_lineage["producer"]["workflow"] = policy.protected_verifier_workflow
    no_lineage["attestation"]["verification"]["verified"] = True
    del no_lineage["attestation"]["verification"]["protected_ref_readback"]
    suite.expect_refused(
        "a verified protected producer without a lineage readback is refused",
        attestation.document_errors(no_lineage, policy, schema),
        "required for every verified protected producer",
    )

    inverted = copy.deepcopy(document)
    inverted["execution"]["completed_at"] = iso(datetime.now(timezone.utc) + timedelta(minutes=30))
    suite.expect_refused(
        "a completion after the attestation is refused",
        attestation.document_errors(inverted, policy, schema),
        "must not precede execution completion",
    )

    zero_run = copy.deepcopy(document)
    zero_run["producer"]["run_id"] = "0"
    suite.expect_refused(
        "a zero run identity is refused",
        attestation.document_errors(zero_run, policy, schema),
        "must be a positive integer string",
    )

    inert_lease = copy.deepcopy(document)
    inert_lease["execution"]["runner"]["lease_ref"] = "lease://facetheory/unused"
    suite.expect_refused(
        "an inert lease reference is refused when credentials are none",
        attestation.document_errors(inert_lease, policy, schema),
        "inert lease references are forbidden",
    )

    host_home = copy.deepcopy(document)
    host_home["execution"]["runner"]["host_home_mounted"] = True
    suite.expect_refused(
        "a mounted host home is refused",
        attestation.document_errors(host_home, policy, schema),
        "host_home_mounted",
    )

    missing_limits = copy.deepcopy(document)
    missing_limits["proof"]["does_not_prove"] = [
        "deployment",
        "customer_workload",
        "live_github_enforcement",
        "red_team_result",
    ]
    suite.expect_refused(
        "a document that drops its proof limits is refused",
        attestation.document_errors(missing_limits, policy, schema),
        "required proof limits are missing",
    )

    # --- binding to an expected candidate -------------------------------------
    good = attestation.ExpectedCandidate(
        repo=REPO,
        head_sha=document["source"]["sha"],
        tree_sha=document["source"]["tree"],
        run_id=document["producer"]["run_id"],
        run_attempt=document["producer"]["run_attempt"],
        manifest_sha256=document["inputs"]["manifest_sha256"],
        verifier_checkout_sha=document["attestation"]["verification"]["verifier_checkout_sha"],
        protected_ref=document["attestation"]["verification"]["protected_ref"],
    )
    suite.expect_accepted(
        "a document bound to the values an observer read is accepted",
        attestation.binding_errors(document, good, policy),
    )
    for field, value, needle in (
        ("head_sha", sha("other candidate"), "head-mismatch"),
        ("tree_sha", sha("other tree"), "tree-mismatch"),
        ("run_id", "47900000002", "run-mismatch"),
        ("run_attempt", 2, "attempt-mismatch"),
        ("manifest_sha256", digest("other manifest"), "manifest-mismatch"),
        ("verifier_checkout_sha", sha("other verifier"), "verifier-pin-mismatch"),
        ("protected_ref", "refs/heads/main", "protected-ref-mismatch"),
    ):
        expected = attestation.ExpectedCandidate(**{**good.__dict__, field: value})
        suite.expect_refused(
            f"a document that does not bind the observer's {field} is refused",
            attestation.binding_errors(document, expected, policy),
            needle,
        )

    # --- freshness -------------------------------------------------------------
    suite.expect_accepted("a fresh attestation is accepted", attestation.age_errors(document, policy))
    suite.expect_refused(
        "a stale attestation is refused",
        attestation.age_errors(
            document, policy, now=datetime.now(timezone.utc) + timedelta(days=30)
        ),
        "stale-attestation",
    )
    suite.expect_refused(
        "a future-dated attestation is refused",
        attestation.age_errors(
            document, policy, now=datetime.now(timezone.utc) - timedelta(days=1)
        ),
        "temporal-future",
    )

    # --- the encoded policy fails closed on its own drift ---------------------
    try:
        attestation.require_valid(document, policy, schema_copy_with({"unevaluatedProperties": False}))
    except attestation.ContractError as exc:
        suite.expect(
            "a schema the evaluator cannot fully evaluate is refused",
            passed="unsupported JSON Schema keyword" in exc.message,
            detail=exc.message,
        )
    else:
        suite.expect(
            "a schema the evaluator cannot fully evaluate is refused",
            passed=False,
            detail="the document was accepted against an unsupported schema keyword",
        )

    if suite.failures:
        print("attestation: FAIL", file=sys.stderr)
        for failure in suite.failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    print(f"attestation: PASS ({suite.checks} contract controls)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
