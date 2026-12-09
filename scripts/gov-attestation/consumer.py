#!/usr/bin/env python3
"""Fail-closed consumer for FaceTheory execution attestations.

A gate that trusts a committed record is only as strong as its refusal path, and
this verifier is that refusal path. It accepts an attestation only when

* the document is valid under the v0.1 contract and FaceTheory's encoded policy;
* it is fresh, and its own fields are internally ordered;
* it binds the **expected** candidate - repo, head, tree, run, attempt, artifact
  manifest, verifier pin and protected ref - with no substitution;
* the class of producer it claims is the class that may authorize a merge for
  this source event, and the protected verifier workflow that class names
  actually exists in the policy root.

Exit codes: 0 PASS, 1 FAIL, 2 BLOCKED. BLOCKED is returned for exactly one
state: a caller asked for merge eligibility while the protected ref genuinely
does not carry the trust policy yet, which is contract invariant 6 - a candidate
cannot certify its own new policy. That tolerance is opt-in (`--bootstrap-ref`),
self-removing (it closes the moment the protected ref carries the policy) and
never a pass. Default behaviour is to refuse.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import attestation  # noqa: E402
import verifier  # noqa: E402

EXIT_PASS = 0
EXIT_FAIL = 1
EXIT_BLOCKED = 2

WORKFLOW_PATH_RE = re.compile(r"^(?P<path>[^#]+)#(?P<job>[A-Za-z0-9_-]+)$")


def protected_path_present(repo: Path, ref: str, path: str) -> bool | None:
    """Observe, in git, whether the protected ref carries a path. Unknown is None."""
    commit = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--verify", f"{ref}^{{commit}}"],
        capture_output=True,
        check=False,
    )
    if commit.returncode != 0:
        return None
    probe = subprocess.run(
        ["git", "-C", str(repo), "cat-file", "-e", f"{ref}:{path}"],
        capture_output=True,
        check=False,
    )
    return probe.returncode == 0


def protected_workflow_errors(spec: str, policy_root: Path) -> list[str]:
    """The workflow a protected attestation must come from has to exist.

    Naming a workflow that no tree carries would let a document claim a trust
    class this repository cannot produce. Reading the job id out of the encoded
    workflow file turns "not enabled yet" into a refusal instead of an assertion.
    """
    match = WORKFLOW_PATH_RE.match(spec)
    if match is None:
        return [f"protected-workflow-invalid: the policy names {spec!r}, not path#job"]
    workflow = policy_root / match.group("path")
    if not workflow.is_file():
        return [f"protected-workflow-absent: {match.group('path')} is not in the policy root"]
    job = match.group("job")
    for line in workflow.read_text(encoding="utf-8").splitlines():
        if line == f"  {job}:":
            return []
    return [
        f"protected-workflow-absent: {match.group('path')} declares no {job!r} job, so no "
        "protected attestation producer exists in this tree yet"
    ]


def evaluate(args: argparse.Namespace) -> tuple[int, str]:
    policy = attestation.load_policy(Path(args.policy) if args.policy else None)
    schema = attestation.load_schema(Path(args.schema) if args.schema else None, policy)
    try:
        document = json.loads(Path(args.attestation).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return EXIT_FAIL, "attestation-missing: no attestation document to verify"
    except json.JSONDecodeError as exc:
        return EXIT_FAIL, f"attestation-invalid: {exc}"

    errors = attestation.document_errors(document, policy, schema)
    if errors:
        return EXIT_FAIL, "attestation-invalid: " + "; ".join(errors)

    expected = attestation.ExpectedCandidate(
        repo=args.expect_repo,
        head_sha=args.expect_head,
        tree_sha=args.expect_tree,
        run_id=str(args.expect_run),
        run_attempt=args.expect_attempt,
        manifest_sha256=args.expect_manifest,
        verifier_checkout_sha=args.expect_verifier,
        protected_ref=args.expect_protected_ref,
    )
    mismatches = attestation.binding_errors(document, expected, policy)
    if mismatches:
        return EXIT_FAIL, "; ".join(mismatches)

    stale = attestation.age_errors(document, policy)
    if stale:
        return EXIT_FAIL, "; ".join(stale)

    trust_class = document["producer"]["trust_class"]
    eligible = document["acceptance"]["merge_eligible"] is True

    if trust_class == "protected_attestation_workflow" or eligible:
        # A protected claim is checked against the tree that would have produced
        # it - the protected lane's own checkout - and against the ancestry this
        # lane can prove, never against the document's own word for either.
        #
        # That tree is named, not assumed. `ADV-680-R0-4` found this asking the
        # *candidate* whether the protected producer exists, which a candidate can
        # answer by adding the job to its own diff. There is no default root for
        # this question: a caller that cannot name the protected checkout gets a
        # refusal, and naming the candidate is refused by name.
        if not args.protected_root:
            return EXIT_FAIL, (
                "protected-root-missing: a protected claim has to be judged against the "
                "protected lane's own checkout; no --protected-root was named"
            )
        protected_root = Path(args.protected_root).resolve()
        candidate_root = Path(args.repo).resolve() if args.repo else Path.cwd()
        if protected_root == candidate_root.resolve():
            return EXIT_FAIL, (
                "protected-root-is-candidate: the policy root and the candidate root are the "
                "same tree, so the candidate would answer whether it may certify itself"
            )
        absent = protected_workflow_errors(policy.protected_verifier_workflow, protected_root)
        if absent:
            return EXIT_FAIL, "; ".join(absent)
        try:
            observed = verifier.identity(
                protected_root,
                candidate_root,
                protected_ref=expected.protected_ref,
            )
        except verifier.VerifierError as exc:
            return EXIT_FAIL, f"{exc.code}: {exc.message}"
        lineage = verifier.readback_errors(document, observed)
        if lineage:
            return EXIT_FAIL, "; ".join(lineage)

    if args.require == "merge-eligible":
        if eligible:
            return EXIT_PASS, "protected attestation binds this candidate and is merge-eligible"
        if args.bootstrap_ref:
            present = (
                args.protected_path_present == "yes"
                if args.protected_path_present in {"yes", "no"}
                else protected_path_present(
                    Path(args.repo).resolve() if args.repo else Path.cwd(),
                    args.bootstrap_ref,
                    policy.bootstrap_requires_missing_path,
                )
            )
            blocked = attestation.bootstrap_errors(
                document, policy, ref=args.bootstrap_ref, protected_path_present=present
            )
            if not blocked:
                return (
                    EXIT_BLOCKED,
                    "protected-policy-pending: the protected ref does not yet carry "
                    f"{policy.bootstrap_requires_missing_path}; this lane is review-only and not "
                    "merge-eligible until the trust policy is independently reviewed and merged",
                )
            return EXIT_FAIL, "; ".join(blocked)
        return EXIT_FAIL, (
            "not-merge-eligible: "
            + str(document["acceptance"].get("reason", "no reason recorded"))
        )

    if args.require == "review-only":
        if eligible:
            return (
                EXIT_FAIL,
                "unexpected-eligibility: review-only verification received a merge-eligible "
                "attestation, so this lane is not the authority it claims to be",
            )
        return (
            EXIT_PASS,
            "review-only attestation accepted for reviewer reproduction; it authorizes no merge",
        )
    return EXIT_FAIL, f"unknown-requirement: {args.require}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify an execution attestation fail-closed.")
    parser.add_argument("--attestation", required=True)
    parser.add_argument("--expect-repo", default="theory-cloud/FaceTheory")
    parser.add_argument("--expect-head", required=True)
    parser.add_argument("--expect-tree", required=True)
    parser.add_argument("--expect-run", required=True)
    parser.add_argument("--expect-attempt", required=True, type=int)
    parser.add_argument("--expect-manifest", required=True)
    parser.add_argument("--expect-verifier", required=True)
    parser.add_argument("--expect-protected-ref", required=True)
    parser.add_argument("--require", default="merge-eligible", choices=["merge-eligible", "review-only"])
    parser.add_argument("--policy", default=None)
    parser.add_argument("--schema", default=None)
    parser.add_argument(
        "--protected-root",
        default=None,
        help=(
            "the protected lane's own checkout; required to judge a protected claim, and "
            "refused when it is the candidate"
        ),
    )
    parser.add_argument("--repo", default=None)
    parser.add_argument(
        "--bootstrap-ref",
        default=None,
        help="protected ref whose pending trust policy may be reported as BLOCKED",
    )
    parser.add_argument(
        "--protected-path-present",
        default="",
        choices=["", "yes", "no"],
        help="pre-observed state of the policy path on the bootstrap ref (skips git)",
    )
    args = parser.parse_args(argv)
    try:
        code, message = evaluate(args)
    except attestation.ContractError as exc:
        print(f"attestation: FAIL ({exc.code}): {exc.message}", file=sys.stderr)
        return EXIT_FAIL
    stream = sys.stdout if code == EXIT_PASS else sys.stderr
    label = {EXIT_PASS: "PASS", EXIT_FAIL: "FAIL", EXIT_BLOCKED: "BLOCKED"}[code]
    print(f"attestation: {label} ({message})", file=stream)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
