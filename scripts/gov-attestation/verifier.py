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
import re
import subprocess
import sys
from dataclasses import dataclass, field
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

# The pinned surface: every path whose bytes decide what a passing run means.
#
# `VERIFIER_SURFACE` is the verifier itself. A merge-eligible attestation needs
# more than that: the trust policy, the contract schema, the containment profile
# and isolation harness, the producer and readback that issue the document, the
# command plan the lane executes, the lane scripts, and the workflow that runs
# them. If a candidate changes any of those, the candidate supplies the code that
# judges it, so its own run cannot be the evidence that authorizes its merge -
# it is review-only by construction, which is what `pinned_surface_errors`
# reports. A strict superset of `VERIFIER_SURFACE`, because the surface grows as
# the lane does, and a pin that silently stops covering a new file is worse than
# no pin at all.
PINNED_PATHS = VERIFIER_SURFACE + (
    "scripts/gov-attestation/attestation-policy.json",
    "scripts/gov-attestation/attestation.schema.json",
    "scripts/gov-attestation/isolation-profile.json",
    "scripts/gov-attestation/isolation.py",
    "scripts/gov-attestation/producer.py",
    "scripts/gov-attestation/run-protected-lane.sh",
    "scripts/gov-attestation/run-review-only-lane.sh",
    "scripts/gov-attestation/run_readback.py",
    "scripts/gov-attestation/verifier.py",
    "scripts/gov-attestation/plan/review-only.json",
    "scripts/verify-attestation.sh",
    ".github/workflows/ci.yml",
)

PROTECTED_REF_RE = re.compile(r"^refs/heads/(staging|premain|main)$")

# The shape of a candidate named by object id rather than by checkout. The
# protected lane has exactly one work tree - the protected ref - and names the
# commit it judges instead of materialising a second one, so this is the only
# candidate spelling that caller accepts.
COMMIT_ID_RE = re.compile(r"^[0-9a-f]{40}$")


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


def surface_digests_at(
    repo: Path, rev: str, paths: tuple[str, ...] = PINNED_PATHS
) -> dict[str, str]:
    """Digest a surface as it exists at a commit, without a work tree for it.

    A protected producer has exactly one checkout: the protected ref. The
    candidate commit is present in it as fetched objects and is deliberately
    never checked out, because materialising candidate files on disk in a
    token-bearing job is a habit worth not acquiring. Reading the blobs straight
    out of git answers the only question the pin asks - are the candidate's pinned
    bytes the protected ref's bytes - and answers it for a tree that is never
    materialised.

    A path that the commit does not carry is recorded as `absent` rather than
    refused, so the function is total: presence and absence are both comparable
    facts, and a candidate that deletes a pinned file diverges from the pin
    instead of crashing the readback that is supposed to describe it. Anything
    that is not a blob is `absent` for the same reason - the pin covers file
    bytes, and a directory or submodule at a pinned path is not the file.
    """
    if len(rev) != 40:
        raise VerifierError("source-unbound", f"{rev!r} is not a 40-character commit id")
    digests: dict[str, str] = {}
    for relative in paths:
        result = subprocess.run(
            ["git", "-C", str(repo), "cat-file", "blob", f"{rev}:{relative}"],
            capture_output=True,
            check=False,
        )
        if result.returncode != 0:
            digests[relative] = "absent"
            continue
        digests[relative] = "sha256:" + hashlib.sha256(result.stdout).hexdigest()
    return digests


def pinned_surface_errors(
    repo: Path, candidate_sha: str, verifier_sha: str
) -> list[str]:
    """Refuse to call a run merge-eligible when the candidate moved the pin.

    The candidate that changes the verifier, the trust policy, the containment
    profile, the plan or the workflow is not making a normal change: it is
    supplying the code that decides whether its own change passes. That is
    reviewable, and it is exactly what must never be *attested* as merge
    eligibility for the same pull request, so the divergence is reported by name
    and by file rather than as one opaque mismatch.
    """
    protected = surface_digests_at(repo, verifier_sha)
    candidate = surface_digests_at(repo, candidate_sha)
    moved = sorted(
        relative
        for relative in PINNED_PATHS
        if protected.get(relative) != candidate.get(relative)
    )
    if not moved:
        return []
    return [
        "pinned-surface-diverged: the candidate tree moves pinned paths ("
        + ", ".join(moved)
        + "); a change to the surface that judges a candidate is review-only for that candidate"
    ]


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
    # None when the candidate was named by commit id rather than by checkout, so
    # no candidate work tree existed to record. The facts that decide anything
    # are the head, the tree and the surface digests, and those are read from the
    # protected checkout either way.
    candidate_root: Path | None
    verifier_checkout_sha: str
    candidate_head_sha: str
    candidate_tree_sha: str
    policy_surface: dict[str, str]
    candidate_surface: dict[str, str]
    protected_ref: str | None
    protected_ref_head_sha: str | None
    verifier_checkout_ancestor: bool | None
    # The pinned surface, read from the same two work trees. `policy_surface` /
    # `candidate_surface` answer "was the verifier's own code moved"; these answer
    # the wider question a merge-eligible claim asks: "was anything that decides
    # what PASS means moved". Empty on an identity assembled by hand, which can
    # then prove no divergence in either direction - the conservative reading.
    pinned_policy_surface: dict[str, str] = field(default_factory=dict)
    pinned_candidate_surface: dict[str, str] = field(default_factory=dict)

    @property
    def candidate_verifier_used(self) -> bool:
        return self.verifier_checkout_sha == self.candidate_head_sha

    @property
    def surface_differs(self) -> bool:
        return self.policy_surface != self.candidate_surface

    @property
    def pinned_surface_differs(self) -> bool:
        return bool(self.pinned_policy_surface) and (
            self.pinned_policy_surface != self.pinned_candidate_surface
        )

    @property
    def pinned_surface_moved(self) -> list[str]:
        return sorted(
            relative
            for relative in set(self.pinned_policy_surface) | set(self.pinned_candidate_surface)
            if self.pinned_policy_surface.get(relative) != self.pinned_candidate_surface.get(relative)
        )

    def document(self) -> dict[str, Any]:
        return {
            "schemaVersion": 1,
            "policyRoot": str(self.policy_root),
            "candidateRoot": str(self.candidate_root) if self.candidate_root is not None else None,
            "verifierCheckoutSha": self.verifier_checkout_sha,
            "candidateHeadSha": self.candidate_head_sha,
            "candidateTreeSha": self.candidate_tree_sha,
            "candidateVerifierUsed": self.candidate_verifier_used,
            "policySurface": dict(sorted(self.policy_surface.items())),
            "candidateSurface": dict(sorted(self.candidate_surface.items())),
            "candidateSurfaceDiffers": self.surface_differs,
            "pinnedPolicySurface": dict(sorted(self.pinned_policy_surface.items())),
            "pinnedCandidateSurface": dict(sorted(self.pinned_candidate_surface.items())),
            "pinnedSurfaceDiffers": self.pinned_surface_differs,
            "pinnedSurfaceMoved": self.pinned_surface_moved,
            "protectedRef": self.protected_ref,
            "protectedRefHeadSha": self.protected_ref_head_sha,
            "verifierCheckoutAncestor": self.verifier_checkout_ancestor,
        }


def resolve_commit_id(repo: Path, value: str) -> str:
    """Resolve a commit id to the commit it names; a ref name is refused.

    The protected lane has exactly one work tree, and it is the protected one.
    The candidate is therefore named by object id, never by a ref: a ref is a
    moving name, and `HEAD` in the checkout that carries the verifier is the one
    tree that must never be judged.
    """
    if COMMIT_ID_RE.fullmatch(value) is None:
        raise VerifierError("source-unbound", f"{value!r} is not a 40-character commit id")
    try:
        resolved = git(repo, "rev-parse", "--verify", f"{value}^{{commit}}")
    except VerifierError as exc:
        raise VerifierError(
            "source-unbound",
            f"{value} is not present as a commit in {repo}; fetch it before it is judged",
        ) from exc
    if resolved != value:
        raise VerifierError(
            "source-unbound", f"{value} does not name the commit {resolved}"
        )
    return resolved


def _protected_ancestry(
    policy: Path,
    verifier_checkout: str,
    protected_ref: str | None,
    protected_ref_head_sha: str | None,
) -> tuple[str | None, str | None, bool | None]:
    """Prove the verifier descends from the protected ref, or refuse by name."""
    if protected_ref is None:
        return None, None, None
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
    # Ancestry is read in the tree that carries the protected ref, because that
    # is the only checkout in which both commits exist: the candidate checkout
    # has no reason to know the protected lane's history.
    ancestor = is_ancestor(policy, verifier_checkout, observed_head)
    if ancestor is not True:
        raise VerifierError(
            "split-root-verifier-not-ancestor",
            f"the verifier checkout {verifier_checkout} is not reachable from {observed_ref} "
            f"({observed_head}); the verifier is not part of the protected lane",
        )
    return observed_ref, observed_head, ancestor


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
    observed_ref, observed_head, ancestor = _protected_ancestry(
        policy, verifier_checkout, protected_ref, protected_ref_head_sha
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
        pinned_policy_surface=surface_digests_at(policy, head_sha(policy)),
        pinned_candidate_surface=surface_digests_at(candidate, head_sha(candidate)),
    )


def identity_at(
    policy_root: Path,
    candidate_sha: str,
    *,
    protected_ref: str | None = None,
    protected_ref_head_sha: str | None = None,
) -> Identity:
    """Read the same facts as `identity`, from one checkout and one commit id.

    This is the shape a protected lane can honestly offer. Its workflow
    definition comes from the protected ref, so the verifier it runs is protected
    content; the candidate arrives only as fetched objects. Materialising a
    second work tree for those objects is not required to answer any question
    here - and it is not safe to make it a habit in a job that holds a token,
    because candidate content would then be checked out next to it. Every fact
    below is read from the protected checkout: the candidate head by object id,
    its tree by `rev-parse`, its verifier surface and its pinned surface through
    `git cat-file`, and the ancestry through `merge-base`.

    The refusals `identity` makes are made here too: the same commit cannot be
    both verifier and candidate, an unproven ancestry is not a pass, and a value
    that is not a full commit id is not a candidate.
    """
    policy = work_tree_root(policy_root)
    verifier_checkout = head_sha(policy)
    candidate_head = resolve_commit_id(policy, candidate_sha)
    if verifier_checkout == candidate_head:
        raise VerifierError(
            "split-root-same-head",
            "the verifier checkout is the candidate head; the candidate cannot supply the verifier that accepts it",
        )
    candidate_tree = git(policy, "rev-parse", f"{candidate_head}^{{tree}}")
    if not COMMIT_ID_RE.fullmatch(candidate_tree):
        raise VerifierError(
            "source-unbound", f"{candidate_head} does not resolve to a tree"
        )
    observed_ref, observed_head, ancestor = _protected_ancestry(
        policy, verifier_checkout, protected_ref, protected_ref_head_sha
    )
    return Identity(
        policy_root=policy,
        candidate_root=None,
        verifier_checkout_sha=verifier_checkout,
        candidate_head_sha=candidate_head,
        candidate_tree_sha=candidate_tree,
        policy_surface=surface_digests(policy),
        candidate_surface=surface_digests_at(policy, candidate_head, VERIFIER_SURFACE),
        protected_ref=observed_ref,
        protected_ref_head_sha=observed_head,
        verifier_checkout_ancestor=ancestor,
        pinned_policy_surface=surface_digests_at(policy, verifier_checkout),
        pinned_candidate_surface=surface_digests_at(policy, candidate_head),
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
    # The pin is read back too, and only against a document that claims merge
    # eligibility: a review-only document may legitimately come from a candidate
    # that moved the pin, and that is the classification the producer gives it.
    # A document that asks to authorize a merge, though, cannot come from a
    # candidate that also rewrote what "PASS" means for itself.
    eligible = ((document.get("acceptance") or {}).get("merge_eligible")) is True
    if eligible and observed.pinned_surface_differs:
        errors.append(
            "pinned-surface-diverged: the candidate tree moves pinned paths ("
            + ", ".join(observed.pinned_surface_moved)
            + ") while claiming merge eligibility; the verifier that judged it is not the pin"
        )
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
    identity_parser.add_argument(
        "--candidate-root",
        default=None,
        help="a second work tree holding the candidate; refused when it is the policy root",
    )
    identity_parser.add_argument(
        "--candidate-rev",
        default=None,
        help=(
            "the candidate as a commit id read from the policy root, for a lane that has "
            "exactly one checkout and never materialises a second one"
        ),
    )
    identity_parser.add_argument("--protected-ref", default=None)
    identity_parser.add_argument("--protected-ref-head-sha", default=None)
    identity_parser.add_argument("--out", default=None)

    readback_parser = subparsers.add_parser("readback")
    readback_parser.add_argument("--attestation", required=True)
    readback_parser.add_argument("--policy-root", required=True)
    readback_parser.add_argument("--candidate-root", default=None)
    readback_parser.add_argument("--candidate-rev", default=None)
    readback_parser.add_argument("--protected-ref", default=None)

    args = parser.parse_args(argv)

    def observed_identity() -> Identity:
        """The one place the two candidate spellings are turned into facts."""
        if args.candidate_root and args.candidate_rev:
            raise VerifierError(
                "candidate-root-ambiguous",
                "name the candidate by --candidate-root or --candidate-rev, not both",
            )
        if not args.candidate_root and not args.candidate_rev:
            raise VerifierError(
                "candidate-root-missing",
                "name the candidate by --candidate-root or --candidate-rev; there is no default",
            )
        if args.candidate_rev:
            return identity_at(
                Path(args.policy_root),
                args.candidate_rev,
                protected_ref=args.protected_ref,
                protected_ref_head_sha=getattr(args, "protected_ref_head_sha", None),
            )
        return identity(
            Path(args.policy_root),
            Path(args.candidate_root),
            protected_ref=args.protected_ref,
            protected_ref_head_sha=getattr(args, "protected_ref_head_sha", None),
        )

    try:
        if args.command == "identity":
            document = observed_identity().document()
            _write(args.out, document)
            return 0

        attestation = json.loads(Path(args.attestation).read_text(encoding="utf-8"))
        errors = readback_errors(attestation, observed_identity())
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
