#!/usr/bin/env python3
"""Controls for the fail-closed consumer: what it accepts, and what it refuses.

The consumer is the refusal path, so this suite is mostly refusals: a review-only
attestation is accepted only when the caller asked for review-only, a review-only
attestation never satisfies a merge requirement, the pending-policy bootstrap
state is a BLOCKED exit and never a pass, a forged protected claim is refused
because no protected producer exists in this tree, and a document that does not
bind the observer's head, or that outlived the encoded maximum age, is refused.

Exit codes: 0 PASS, 1 FAIL.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import attestation  # noqa: E402
import verifier  # noqa: E402
from test_attestation import REPO, valid_document  # noqa: E402

CONSUMER = HERE / "consumer.py"


class Suite:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.checks = 0

    def expect(
        self, description: str, completed: subprocess.CompletedProcess, *, code: int, needle: str
    ) -> None:
        self.checks += 1
        output = completed.stdout + completed.stderr
        if completed.returncode != code or needle not in output:
            self.failures.append(
                f"{description}: expected exit {code} carrying {needle!r}, got "
                f"{completed.returncode}: {output.strip()[-600:] or '<no output>'}"
            )


def invoke(document: dict, work: Path, *extra: str, name: str = "attestation.json") -> subprocess.CompletedProcess:
    path = work / name
    path.write_text(json.dumps(document, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    argv = [
        "python3",
        str(CONSUMER),
        "--attestation",
        str(path),
        "--expect-head",
        document.get("source", {}).get("sha", ""),
        "--expect-tree",
        document.get("source", {}).get("tree", ""),
        "--expect-run",
        str(document.get("producer", {}).get("run_id", "")),
        "--expect-attempt",
        str(document.get("producer", {}).get("run_attempt", 1)),
        "--expect-manifest",
        document.get("inputs", {}).get("manifest_sha256", ""),
        "--expect-verifier",
        document.get("attestation", {}).get("verification", {}).get("verifier_checkout_sha", ""),
        "--expect-protected-ref",
        document.get("attestation", {}).get("verification", {}).get("protected_ref", ""),
        *extra,
    ]
    return subprocess.run(argv, capture_output=True, text=True, check=False, cwd=str(HERE.parent.parent))


def main() -> int:
    suite = Suite()
    policy = attestation.load_policy()
    document = valid_document(policy)
    work = Path(tempfile.mkdtemp(prefix="facetheory-consumer-"))
    try:
        # The ordinary success control: review-only evidence, reviewed as
        # review-only, is accepted - and says out loud that it authorizes nothing.
        suite.expect(
            "review-only evidence is accepted when the caller asked for review-only",
            invoke(document, work, "--require", "review-only"),
            code=0,
            needle="authorizes no merge",
        )

        # The same document cannot satisfy a merge requirement.
        suite.expect(
            "review-only evidence never satisfies a merge requirement",
            invoke(document, work, "--require", "merge-eligible"),
            code=1,
            needle="not-merge-eligible",
        )

        # The bootstrap state is a BLOCKED exit, never a pass.
        suite.expect(
            "the pending-protected-policy bootstrap state is BLOCKED, never a pass",
            invoke(
                document,
                work,
                "--require",
                "merge-eligible",
                "--bootstrap-ref",
                "refs/heads/staging",
                "--protected-path-present",
                "no",
            ),
            code=2,
            needle="protected-policy-pending",
        )
        suite.expect(
            "the bootstrap tolerance closes as soon as the protected ref carries the policy",
            invoke(
                document,
                work,
                "--require",
                "merge-eligible",
                "--bootstrap-ref",
                "refs/heads/staging",
                "--protected-path-present",
                "yes",
            ),
            code=1,
            needle="bootstrap-closed",
        )

        # A forged protected claim. The question "does the protected producer
        # exist?" is answered by the *protected* tree, so the control points at a
        # protected root that does not carry it: the claim is refused on the tree
        # rather than believed.
        forged = valid_document(policy)
        forged["producer"]["trust_class"] = "protected_attestation_workflow"
        forged["producer"]["workflow"] = policy.protected_verifier_workflow
        forged["producer"]["job_id"] = "evidence-attestation-protected"
        forged["attestation"]["verification"]["verified"] = True
        forged["attestation"]["verification"]["verifier"] = "protected-evidence-attestor"
        forged["acceptance"]["reason"] = "forged protected claim"

        # ADV-680-R0-4: with no protected root named there is no tree to judge the
        # claim against, and the consumer refuses instead of defaulting to the
        # caller's own directory - which used to be the candidate.
        suite.expect(
            "a protected claim with no protected root named is refused",
            invoke(forged, work, "--require", "review-only", name="forged.json"),
            code=1,
            needle="protected-root-missing",
        )

        # ...and naming the candidate as that root is refused by name, because a
        # candidate that answers this question can add the producer to its diff.
        suite.expect(
            "a protected root that is the candidate is refused",
            invoke(
                forged,
                work,
                "--require",
                "review-only",
                "--protected-root",
                str(HERE.parent.parent),
                "--repo",
                str(HERE.parent.parent),
                name="forged-self.json",
            ),
            code=1,
            needle="protected-root-is-candidate",
        )

        suite.expect(
            "a protected claim with no protected producer in the protected tree is refused",
            invoke(
                forged,
                work,
                "--require",
                "review-only",
                "--protected-root",
                str(work),
                name="forged.json",
            ),
            code=1,
            needle="protected-workflow-absent",
        )

        # A document that binds another head is refused even when it is valid.
        suite.expect(
            "a document that does not bind the observer's head is refused",
            invoke(
                document,
                work,
                "--require",
                "review-only",
                "--expect-head",
                "0" * 40,
                name="head-mismatch.json",
            ),
            code=1,
            needle="head-mismatch",
        )

        # Eligibility claimed by the wrong class.
        tainted = valid_document(policy)
        tainted["acceptance"]["merge_eligible"] = True
        suite.expect(
            "a document that claims eligibility from the review-only class is refused",
            invoke(tainted, work, "--require", "review-only", name="tainted.json"),
            code=1,
            needle="attestation-invalid",
        )

        # Staleness beyond the encoded maximum age.
        stale = valid_document(policy, now=datetime.now(timezone.utc) - timedelta(days=30))
        suite.expect(
            "an attestation older than the encoded maximum age is refused",
            invoke(stale, work, "--require", "review-only", name="stale.json"),
            code=1,
            needle="stale-attestation",
        )

        # Missing and malformed documents are refused, not skipped.
        missing = subprocess.run(
            [
                "python3",
                str(CONSUMER),
                "--attestation",
                str(work / "absent.json"),
                "--expect-head",
                document["source"]["sha"],
                "--expect-tree",
                document["source"]["tree"],
                "--expect-run",
                document["producer"]["run_id"],
                "--expect-attempt",
                "1",
                "--expect-manifest",
                document["inputs"]["manifest_sha256"],
                "--expect-verifier",
                document["attestation"]["verification"]["verifier_checkout_sha"],
                "--expect-protected-ref",
                document["attestation"]["verification"]["protected_ref"],
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        suite.checks += 1
        if missing.returncode != 1 or "attestation-missing" not in (missing.stdout + missing.stderr):
            suite.failures.append(
                f"a missing attestation is refused: got {missing.returncode}: "
                f"{(missing.stdout + missing.stderr).strip()[-400:]}"
            )
        (work / "broken.json").write_text("{not json", encoding="utf-8")
        broken = subprocess.run(
            [
                "python3",
                str(CONSUMER),
                "--attestation",
                str(work / "broken.json"),
                "--expect-head",
                document["source"]["sha"],
                "--expect-tree",
                document["source"]["tree"],
                "--expect-run",
                document["producer"]["run_id"],
                "--expect-attempt",
                "1",
                "--expect-manifest",
                document["inputs"]["manifest_sha256"],
                "--expect-verifier",
                document["attestation"]["verification"]["verifier_checkout_sha"],
                "--expect-protected-ref",
                document["attestation"]["verification"]["protected_ref"],
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        suite.checks += 1
        if broken.returncode != 1 or "attestation-invalid" not in (broken.stdout + broken.stderr):
            suite.failures.append(
                f"a malformed attestation is refused: got {broken.returncode}: "
                f"{(broken.stdout + broken.stderr).strip()[-400:]}"
            )

        # The contract pin is live: the same schema bytes with one added space is
        # a different contract, and the policy refuses it.
        drifted = work / "attestation.schema.json"
        shutil.copy2(HERE / "attestation.schema.json", drifted)
        drifted.write_text(drifted.read_text(encoding="utf-8") + "\n", encoding="utf-8")
        drift = invoke(
            document, work, "--require", "review-only", "--schema", str(drifted), name="drift.json"
        )
        suite.checks += 1
        if drift.returncode != 1 or "schema-digest-mismatch" not in (drift.stdout + drift.stderr):
            suite.failures.append(
                f"a schema that drifts from the policy pin is refused: got {drift.returncode}: "
                f"{(drift.stdout + drift.stderr).strip()[-400:]}"
            )

        # Verifier readback: the attestation's lineage claim is compared with the
        # identity this lane can prove, field by field.
        observed = verifier.Identity(
            policy_root=Path("/policy"),
            candidate_root=Path("/candidate"),
            verifier_checkout_sha="a" * 40,
            candidate_head_sha="b" * 40,
            candidate_tree_sha="c" * 40,
            policy_surface={"scripts/evidence/verify-all.sh": "sha256:" + "1" * 64},
            candidate_surface={"scripts/evidence/verify-all.sh": "sha256:" + "1" * 64},
            protected_ref="refs/heads/staging",
            protected_ref_head_sha="a" * 40,
            verifier_checkout_ancestor=True,
        )
        claimed = valid_document(policy)
        claimed["attestation"]["verification"]["verifier_checkout_sha"] = "a" * 40
        claimed["attestation"]["verification"]["protected_ref_readback"]["observed_head_sha"] = "a" * 40
        claimed["attestation"]["verification"]["run_readback"]["head_sha"] = claimed["source"]["sha"]
        lineage = verifier.readback_errors(claimed, observed)
        suite.checks += 1
        if lineage:
            suite.failures.append(f"a matching lineage readback is accepted: {lineage}")

        other = verifier.Identity(
            **{**observed.__dict__, "verifier_checkout_sha": "d" * 40}
        )
        mismatched = verifier.readback_errors(claimed, other)
        suite.checks += 1
        if not any("verifier-pin-mismatch" in item for item in mismatched):
            suite.failures.append(
                f"a readback naming another verifier is refused: {mismatched or '<accepted>'}"
            )

        unproven = verifier.Identity(**{**observed.__dict__, "verifier_checkout_ancestor": False})
        suite.checks += 1
        if not any("verifier-lineage-invalid" in item for item in verifier.readback_errors(claimed, unproven)):
            suite.failures.append("an unproven verifier ancestry is refused")

        # ADV-680-R0-6: behavioural readback negatives. Each one moves a single
        # field of the *observed* identity and requires the refusal to name that
        # field, so a readback that agreed with everything would still fail.
        for label, override, needle in (
            (
                "another protected ref",
                {"protected_ref": "refs/heads/premain"},
                "verifier-lineage-mismatch",
            ),
            (
                "another observed protected head",
                {"protected_ref_head_sha": "e" * 40},
                "verifier-lineage-mismatch",
            ),
            (
                "a readback that claims ancestry without proving it",
                {"verifier_checkout_ancestor": False},
                "verifier-lineage-invalid",
            ),
        ):
            drifted = verifier.Identity(**{**observed.__dict__, **override})
            problems = verifier.readback_errors(claimed, drifted)
            suite.checks += 1
            if not any(needle in item for item in problems):
                suite.failures.append(
                    f"a readback naming {label} is refused by name: {problems or '<accepted>'}"
                )

        # And the claim side: a document that reports ancestry it was never given
        # is refused even when the lane proved it.
        dishonest = json.loads(json.dumps(claimed))
        dishonest["attestation"]["verification"]["protected_ref_readback"][
            "verifier_checkout_ancestor"
        ] = False
        suite.checks += 1
        if not any(
            "verifier-lineage-invalid" in item
            for item in verifier.readback_errors(dishonest, observed)
        ):
            suite.failures.append(
                "a document that does not claim the proven ancestry is refused"
            )

        # A document with no readback at all is refused rather than defaulted.
        bare = json.loads(json.dumps(claimed))
        bare["attestation"]["verification"].pop("protected_ref_readback", None)
        suite.checks += 1
        if not any(
            "verifier-lineage-missing" in item
            for item in verifier.readback_errors(bare, observed)
        ):
            suite.failures.append("a document with no protected-ref readback is refused")
    finally:
        shutil.rmtree(work, ignore_errors=True)

    if suite.failures:
        print("consumer: FAIL", file=sys.stderr)
        for failure in suite.failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    print(f"consumer: PASS ({suite.checks} fail-closed controls)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
