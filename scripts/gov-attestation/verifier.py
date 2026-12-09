#!/usr/bin/env python3
"""Verifier identity and protected-ref ancestry for the FaceTheory evidence lane.

Two questions decide whether an attestation may be trusted, and neither of them
is answered by the document itself:

1. *Which verifier code judged this candidate?* It has to be a checkout that is
   **not** the candidate. A pull request can edit the verifier, the gate
   registry and the records in one change, so a verifier that came out of the
   candidate tree can always be made to agree with it. This module reads that
   fact from git rather than from a claim: the policy root's head, the
   candidate's head and tree, and the digests of the verifier surface that
   actually runs.
2. *Where does that verifier come from?* It has to descend from a protected
   ref, with an explicit ancestry readback, so a candidate cannot introduce its
   own verifier for its own acceptance.

The module fails closed on every unanswerable question: an unresolvable ref, an
unreadable surface file or an unprovable ancestry is a refusal, never a pass.
Nothing here reads the network; the caller supplies the refs to resolve.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# The verifier surface: the files whose bytes decide what "verified" means.
# A protected-ref readback records these from the policy root, so a reviewer can
# see that the candidate's copies were not the ones that ran.
VERIFIER_SURFACE = (
    "scripts/evidence/verify-all.sh",
    "scripts/evidence/verify-gate.sh",
    "scripts/evidence/validation_evidence.py",
    "scripts/evidence/validation-gates.json",
    "scripts/gov-attestation/attestation.py",
    "scripts/gov-attestation/consumer.py",
)

PROTECTED_REF_RE = __import__("re").compile(r"^refs/heads/(staging|premain|main)$")


class VerifierError(Exception):
    """A refused identity or ancestry claim, carrying a stable reason code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        raise VerifierError("git-failed", f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout.strip()


def work_tree_root(path: Path) -> Path:
    """The git work-tree root of a path, or a refusal: evidence describes a tree."""
    candidate = Path(path).resolve()
    try:
        root = Path(git(candidate, "rev-parse", "--show-toplevel")).resolve()
    except VerifierError as exc:
        raise VerifierError("not-a-work-tree", f"{candidate} is not inside a git work tree") from exc
    if root != candidate:
        raise VerifierError(
            "not-a-work-tree-root",
            f"{candidate} is not the work tree root ({root}); point at the checkout itself",
        )
    return root


def head_sha(repo: Path) -> str:
    value = git(repo, "rev-parse", "HEAD")
    if len(value) != 40:
        raise VerifierError("source-unbound", f"{repo}: HEAD is not a 40-character commit id")
    return value


def tree_sha(repo: Path) -> str:
    value = git(repo, "rev-parse", "HEAD^{tree}")
    if len(value) != 40:
        raise VerifierError("source-unbound", f"{repo}: HEAD^{{tree}} is not a 40-character tree id")
    return value


def sha256_file(path: Path) -> str:
    try:
        data = path.read_bytes()
    except FileNotFoundError as exc:
        raise VerifierError("surface-missing", f"the verifier surface file {path} is missing") from exc
    return "sha256:" + hashlib.sha256(data).hexdigest()


def surface_digests(root: Path) -> dict[str, str]:
    """Digest the encoded verifier surface of one tree; a missing file is refused."""
    return {relative: sha256_file(Path(root) / relative) for relative in VERIFIER_SURFACE}


def resolve_commit(repo: Path, ref: str) -> str:
    """Resolve a protected ref to a commit, or refuse. No defaulting to HEAD.

    A protected lane checkout may carry the branch locally or only as a fetched
    remote-tracking ref. Both name the same protected branch, so both are
    accepted; anything else is refused rather than guessed.
    """
    candidates = [ref]
    if ref.startswith("refs/heads/"):
        candidates.append("refs/remotes/origin/" + ref[len("refs/heads/") :])
    for candidate in candidates:
        try:
            value = git(repo, "rev-parse", "--verify", f"{candidate}^{{commit}}")
        except VerifierError:
            continue
        if len(value) == 40:
            return value
    raise VerifierError("ref-unresolvable", f"{ref} is not resolvable in {repo}")


def is_ancestor(repo: Path, ancestor: str, descendant: str) -> bool:
    """True when `ancestor` is reachable from `descendant`; errors are not a pass."""
    result = subprocess.run(
        ["git", "-C", str(repo), "merge-base", "--is-ancestor", ancestor, descendant],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode == 0:
        return True
    if result.returncode == 1:
        return False
    raise VerifierError(
        "ancestry-unprovable",
        f"git merge-base --is-ancestor failed for {ancestor}..{descendant}: {result.stderr.strip()}",
    )


@dataclass(frozen=True)
class Identity:
    """The observed facts about who verified which tree."""

    policy_root: Path
    candidate_root: Path
    verifier_checkout_sha: str
    candidate_head_sha: str
    candidate_tree_sha: str
    policy_surface: dict[str, str]
    candidate_surface: dict[str, str]
    protected_ref: str | None
    protected_ref_head_sha: str | None
    verifier_checkout_ancestor: bool | None

    @property
    def candidate_verifier_used(self) -> bool:
        return self.verifier_checkout_sha == self.candidate_head_sha

    @property
    def surface_differs(self) -> bool:
        return self.policy_surface != self.candidate_surface

    def document(self) -> dict[str, Any]:
        return {
            "schemaVersion": 1,
            "policyRoot": str(self.policy_root),
            "candidateRoot": str(self.candidate_root),
            "verifierCheckoutSha": self.verifier_checkout_sha,
            "candidateHeadSha": self.candidate_head_sha,
            "candidateTreeSha": self.candidate_tree_sha,
            "candidateVerifierUsed": self.candidate_verifier_used,
            "policySurface": dict(sorted(self.policy_surface.items())),
            "candidateSurface": dict(sorted(self.candidate_surface.items())),
            "candidateSurfaceDiffers": self.surface_differs,
            "protectedRef": self.protected_ref,
            "protectedRefHeadSha": self.protected_ref_head_sha,
            "verifierCheckoutAncestor": self.verifier_checkout_ancestor,
        }


def identity(
    policy_root: Path,
    candidate_root: Path,
    *,
    protected_ref: str | None = None,
    protected_ref_head_sha: str | None = None,
) -> Identity:
    """Read back which verifier judges which candidate, refusing every shortcut.

    A verifier that resolves to the candidate's own head is the defect this lane
    exists to remove, so it is refused here instead of being reported and left
    for a reader to notice.
    """
    policy = work_tree_root(policy_root)
    candidate = work_tree_root(candidate_root)
    if policy == candidate:
        raise VerifierError(
            "split-root-self",
            "the policy root and the candidate root are the same tree; a verifier cannot judge itself",
        )
    verifier_checkout = head_sha(policy)
    candidate_head = head_sha(candidate)
    candidate_tree = tree_sha(candidate)
    if verifier_checkout == candidate_head:
        raise VerifierError(
            "split-root-same-head",
            "the verifier checkout is the candidate head; the candidate cannot supply the verifier that accepts it",
        )
    observed_ref: str | None = None
    observed_head: str | None = None
    ancestor: bool | None = None
    if protected_ref is not None:
        if not PROTECTED_REF_RE.fullmatch(protected_ref):
            raise VerifierError(
                "protected-ref-invalid", f"{protected_ref} is not a protected branch ref"
            )
        observed_ref = protected_ref
        observed_head = (
            protected_ref_head_sha
            if protected_ref_head_sha is not None
            else resolve_commit(policy, protected_ref)
        )
        if len(observed_head) != 40:
            raise VerifierError(
                "protected-ref-unresolvable", f"{protected_ref} did not resolve to a commit"
            )
        # Ancestry is read in the tree that carries the protected ref, because
        # that is the only checkout in which both commits exist: the candidate
        # checkout has no reason to know the protected lane's history.
        ancestor = is_ancestor(policy, verifier_checkout, observed_head)
        if ancestor is not True:
            raise VerifierError(
                "split-root-verifier-not-ancestor",
                f"the verifier checkout {verifier_checkout} is not reachable from {observed_ref} "
                f"({observed_head}); the verifier is not part of the protected lane",
            )
    return Identity(
        policy_root=policy,
        candidate_root=candidate,
        verifier_checkout_sha=verifier_checkout,
        candidate_head_sha=candidate_head,
        candidate_tree_sha=candidate_tree,
        policy_surface=surface_digests(policy),
        candidate_surface=surface_digests(candidate),
        protected_ref=observed_ref,
        protected_ref_head_sha=observed_head,
        verifier_checkout_ancestor=ancestor,
    )


def readback_errors(document: dict[str, Any], observed: Identity) -> list[str]:
    """Compare a claimed attestation readback with what this checkout proves."""
    errors: list[str] = []
    verification = (document.get("attestation") or {}).get("verification") or {}
    readback = verification.get("protected_ref_readback") or {}
    # An absent readback is *missing*, not merely mismatched: `or {}` used to turn
    # a document with no readback at all into one that failed field-by-field, which
    # reported the wrong defect for the wrong reason.
    if not isinstance(readback, dict) or not readback:
        return ["verifier-lineage-missing: the attestation carries no protected-ref readback"]
    if verification.get("verifier_checkout_sha") != observed.verifier_checkout_sha:
        errors.append(
            "verifier-pin-mismatch: the attestation names a verifier checkout this lane did not "
            f"observe ({verification.get('verifier_checkout_sha')!r})"
        )
    if observed.protected_ref is not None:
        if readback.get("ref") != observed.protected_ref:
            errors.append(
                "verifier-lineage-mismatch: the readback names another protected ref than "
                f"{observed.protected_ref}"
            )
        if readback.get("observed_head_sha") != observed.protected_ref_head_sha:
            errors.append(
                "verifier-lineage-mismatch: the readback names another observed head than "
                f"{observed.protected_ref_head_sha}"
            )
    if readback.get("verifier_checkout_ancestor") is not True:
        errors.append("verifier-lineage-invalid: the readback does not claim proven ancestry")
    if observed.verifier_checkout_ancestor is not True:
        errors.append("verifier-lineage-invalid: this lane could not prove the verifier ancestry")
    return errors


def _write(out: str | None, document: dict[str, Any]) -> None:
    encoded = json.dumps(document, indent=2, sort_keys=True) + "\n"
    if out:
        Path(out).write_text(encoded, encoding="utf-8")
    sys.stdout.write(encoded)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Read back which verifier judges which candidate, or refuse."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    identity_parser = subparsers.add_parser("identity")
    identity_parser.add_argument("--policy-root", required=True)
    identity_parser.add_argument("--candidate-root", required=True)
    identity_parser.add_argument("--protected-ref", default=None)
    identity_parser.add_argument("--protected-ref-head-sha", default=None)
    identity_parser.add_argument("--out", default=None)

    readback_parser = subparsers.add_parser("readback")
    readback_parser.add_argument("--attestation", required=True)
    readback_parser.add_argument("--policy-root", required=True)
    readback_parser.add_argument("--candidate-root", required=True)
    readback_parser.add_argument("--protected-ref", default=None)

    args = parser.parse_args(argv)
    try:
        if args.command == "identity":
            document = identity(
                Path(args.policy_root),
                Path(args.candidate_root),
                protected_ref=args.protected_ref,
                protected_ref_head_sha=args.protected_ref_head_sha,
            ).document()
            _write(args.out, document)
            return 0

        attestation = json.loads(Path(args.attestation).read_text(encoding="utf-8"))
        observed = identity(
            Path(args.policy_root),
            Path(args.candidate_root),
            protected_ref=args.protected_ref,
        )
        errors = readback_errors(attestation, observed)
    except VerifierError as exc:
        print(f"verifier: FAIL ({exc.code}): {exc.message}", file=sys.stderr)
        return 1
    except json.JSONDecodeError as exc:
        print(f"verifier: FAIL (attestation-invalid): {exc}", file=sys.stderr)
        return 1
    if errors:
        print("verifier: FAIL (" + "; ".join(errors) + ")", file=sys.stderr)
        return 1
    print("verifier: PASS (the protected-ref readback matches this lane)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
