#!/usr/bin/env python3
"""Controls for the split-root verifier: policy from one tree, proof from another.

Every case runs for real. The case builds two throwaway git repositories - a
policy root that carries the verifier and the gate registry, and a candidate root
that carries an evidence record - and then proves that

* an ordinary candidate is verified by the policy root (the success control);
* the same tree on both sides is refused, so a verifier cannot judge itself;
* two trees at the same commit are refused, because the "verifier" would be the
  candidate's own bytes;
* a policy verifier that predates `--root` support is refused instead of
  silently verifying its own records and reporting green - this is the bootstrap
  gap named, and the reason R3-3a has to land before any candidate can be judged;
* a record that does not describe the candidate tree is refused;
* a verifier that is not reachable from the named protected ref is refused.

Exit codes: 0 PASS, 1 FAIL. Every refusal case fails the suite if it is accepted.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
EVIDENCE_SCRIPTS = (
    "validation_evidence.py",
    "verify-all.sh",
    "verify-gate.sh",
    "verify-split-root.sh",
)

GIT_ENV = {
    "GIT_AUTHOR_NAME": "split-root-control",
    "GIT_AUTHOR_EMAIL": "split-root-control@facetheory.invalid",
    "GIT_COMMITTER_NAME": "split-root-control",
    "GIT_COMMITTER_EMAIL": "split-root-control@facetheory.invalid",
    "GIT_CONFIG_NOSYSTEM": "1",
}


def environment() -> dict[str, str]:
    return {**os.environ, **GIT_ENV}


def run(argv: list[str], cwd: Path, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        argv,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=False,
        env=env or environment(),
    )


def git(repo: Path, *args: str) -> str:
    result = run(["git", "-c", "commit.gpgsign=false", *args], cwd=repo)
    if result.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout.strip()


class ToyRepo:
    """A minimal evidence repository: one gate, one profile, one real record."""

    def __init__(self, root: Path) -> None:
        self.root = root
        scripts = root / "scripts" / "evidence"
        scripts.mkdir(parents=True, exist_ok=True)
        (root / "evidence").mkdir(parents=True, exist_ok=True)
        for name in EVIDENCE_SCRIPTS:
            shutil.copy2(HERE.parent / "evidence" / name, scripts / name)
        # The trust policy, contract schema and consumer travel with the verifier:
        # a policy root without them cannot be the verifier at all, and the
        # identity readback digests them.
        policy_dir = root / "scripts" / "gov-attestation"
        policy_dir.mkdir(parents=True, exist_ok=True)
        for source in sorted(HERE.glob("*.py")):
            if source.name.startswith("test_"):
                continue
            shutil.copy2(source, policy_dir / source.name)
        for source in sorted(HERE.glob("*.json")):
            shutil.copy2(source, policy_dir / source.name)
        self.registry_path = scripts / "validation-gates.json"
        self.registry_path.write_text(json.dumps(self.registry(), indent=2) + "\n", encoding="utf-8")
        (root / "README.md").write_text("split-root control tree\n", encoding="utf-8")
        git(root, "init", "-q", ".")
        git(root, "add", "-A")
        git(root, "commit", "-qm", "policy root")

    @staticmethod
    def probe() -> dict:
        completed = run(
            ["python3", "scripts/evidence/validation_evidence.py", "probe"], cwd=REPO
        )
        if completed.returncode != 0:
            raise RuntimeError(completed.stderr.strip())
        return json.loads(completed.stdout)

    def registry(self) -> dict:
        probe = self.probe()
        return {
            "schemaVersion": 1,
            "evidenceDirectory": "evidence",
            "localLogDirectory": "evidence/local",
            "clockSkewSeconds": 300,
            "runner": {"maxWorkers": 1, "resources": {"cpu": 1}},
            "proofProfiles": {
                "default": {
                    "description": "split-root control profile",
                    "environment": {
                        "go": probe.get("go") or "go1.0",
                        "node": "22",
                        "python": f"{sys.version_info.major}.{sys.version_info.minor}",
                        "platform": {
                            "os": probe["platform"]["os"],
                            "arch": probe["platform"]["arch"],
                        },
                    },
                }
            },
            "nonProductPaths": ["scripts/", "evidence/"],
            "releaseOnly": {"exact": [], "prefixes": [], "patterns": []},
            "releaseNotes": {"exact": []},
            "securityInputs": {"exact": [], "patterns": []},
            "gates": {
                "toy": {
                    "kind": "source",
                    "environment": ["platform"],
                    "profiles": ["default"],
                    "description": "the split-root control gate",
                    "resource": "repo-write",
                    "paths": ["README.md"],
                    "commands": [{"id": "toy", "argv": ["python3", "-c", "print(1)"]}],
                }
            },
        }

    def record(self) -> None:
        """Execute the approved command and commit the record it writes."""
        completed = run(
            [
                "python3",
                "scripts/evidence/validation_evidence.py",
                "--registry",
                "scripts/evidence/validation-gates.json",
                "run",
                "--root",
                str(self.root),
                "--gate",
                "toy",
                "--forced",
            ],
            cwd=self.root,
        )
        if completed.returncode != 0:
            raise RuntimeError(f"the control record was not produced: {completed.stderr.strip()}")
        git(self.root, "add", "-A")
        git(self.root, "commit", "-qm", "record")

    def commit(self, message: str) -> str:
        (self.root / "NOTE.md").write_text(message + "\n", encoding="utf-8")
        git(self.root, "add", "-A")
        git(self.root, "commit", "-qm", message)
        return git(self.root, "rev-parse", "HEAD")

    def clone(self, destination: Path) -> "ToyRepo":
        clone = ToyRepo.__new__(ToyRepo)
        clone.root = destination
        result = run(["git", "clone", "-q", str(self.root), str(destination)], cwd=self.root)
        if result.returncode != 0:
            raise RuntimeError(result.stderr.strip())
        return clone

    def split_root(self, policy: Path, candidate: Path, *extra: str) -> subprocess.CompletedProcess:
        return run(
            [
                "bash",
                str(HERE.parent / "evidence" / "verify-split-root.sh"),
                "--policy-root",
                str(policy),
                "--candidate-root",
                str(candidate),
                *extra,
            ],
            cwd=REPO,
        )


class Suite:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.checks = 0

    def expect(self, description: str, *, passed: bool, detail: str) -> None:
        self.checks += 1
        if not passed:
            self.failures.append(f"{description}: {detail}")

    def expect_pass(self, description: str, completed: subprocess.CompletedProcess) -> None:
        self.expect(
            description,
            passed=completed.returncode == 0,
            detail=f"expected exit 0, got {completed.returncode}: "
            f"{(completed.stderr or completed.stdout).strip()[-600:]}",
        )

    def expect_refusal(
        self, description: str, completed: subprocess.CompletedProcess, needle: str
    ) -> None:
        output = completed.stdout + completed.stderr
        self.expect(
            description,
            passed=completed.returncode == 1 and needle in output,
            detail=f"expected exit 1 carrying {needle!r}, got {completed.returncode}: "
            f"{output.strip()[-600:]}",
        )


def main() -> int:
    suite = Suite()
    work = Path(tempfile.mkdtemp(prefix="facetheory-split-root-"))
    try:
        if shutil.which("git") is None:
            print("split-root: BLOCKED (git is required for the split-root controls)", file=sys.stderr)
            return 1

        candidate = ToyRepo(work / "candidate")
        candidate.record()
        candidate_head = git(candidate.root, "rev-parse", "HEAD")
        candidate_tree = git(candidate.root, "rev-parse", "HEAD^{tree}")

        # The success control: the policy root verifies the candidate's record,
        # and the identity readback names two different trees.
        policy = candidate.clone(work / "policy")
        # The policy lane moves on independently of the candidate: a note inside
        # the non-product scripts tree, so it stales nothing the record binds.
        (policy.root / "scripts" / "evidence" / "policy-note.txt").write_text(
            "policy lane\n", encoding="utf-8"
        )
        git(policy.root, "add", "-A")
        git(policy.root, "commit", "-qm", "policy lane")
        # The lane's own branch, created explicitly so the control does not depend
        # on the host's default branch name.
        git(policy.root, "branch", "-f", "staging", git(policy.root, "rev-parse", "HEAD"))
        identity = policy.split_root(
            policy.root, candidate.root, "--protected-ref", "refs/heads/staging"
        )
        suite.expect_pass("an ordinary candidate is verified by the policy root", identity)
        out_path = work / "identity.json"
        policy.split_root(policy.root, candidate.root, "--out", str(out_path))
        document = json.loads(out_path.read_text(encoding="utf-8")) if out_path.is_file() else {}
        suite.expect(
            "the identity readback binds both trees and proves the verifier is not the candidate",
            passed=(
                document.get("candidateHeadSha") == candidate_head
                and document.get("candidateTreeSha") == candidate_tree
                and document.get("candidateVerifierUsed") is False
                and document.get("verifierCheckoutSha") not in (None, "", candidate_head)
            ),
            detail=f"identity readback was {json.dumps(document, sort_keys=True)[:600]}",
        )

        # Self-verification: one tree supplying both the verifier and the proof.
        suite.expect_refusal(
            "the same tree on both sides is refused",
            policy.split_root(policy.root, policy.root),
            "split-root-self",
        )

        # Same commit, two directories: the verifier's bytes are the candidate's.
        twin = candidate.clone(work / "twin")
        suite.expect_refusal(
            "a policy root at the candidate commit is refused",
            policy.split_root(twin.root, candidate.root),
            "split-root-same-head",
        )

        # The finding's own shape, both directions. A candidate that ships a
        # verifier which always exits zero is green when it judges itself, and
        # that is exactly what the old wiring did: CI ran the pull request's own
        # verifier against the pull request's own records. The same candidate is
        # refused once a protected policy judges it, because the tampered
        # verifier is never the one that runs.
        forged = candidate.clone(work / "forged")
        forged_all = forged.root / "scripts" / "evidence" / "verify-all.sh"
        forged_all.write_text(
            "#!/usr/bin/env bash\n"
            "# Forged verifier: reports green for any tree without checking anything.\n"
            "set -euo pipefail\n"
            'echo "verify-all: PASS (forged)"\n',
            encoding="utf-8",
        )
        (forged.root / "evidence" / "toy" / "default.json").write_text(
            json.dumps({"gate": "toy", "profile": "default", "verdict": "PASS"}) + "\n",
            encoding="utf-8",
        )
        git(forged.root, "add", "-A")
        git(forged.root, "commit", "-qm", "forged verifier and record")
        old_shape = run(["bash", str(forged_all), "--root", str(forged.root)], cwd=forged.root)
        suite.expect(
            "the pre-split wiring accepts a candidate that supplies its own green verifier",
            passed=old_shape.returncode == 0,
            detail=f"expected the forged verifier to report green, got {old_shape.returncode}: "
            f"{(old_shape.stdout + old_shape.stderr).strip()[-400:]}",
        )
        suite.expect(
            "the split-root wiring refuses the same candidate",
            passed=(
                policy.split_root(policy.root, forged.root).returncode == 1
            ),
            detail="the protected policy accepted a candidate-supplied verifier",
        )

        # The bootstrap gap: a protected verifier that predates --root support.
        legacy = candidate.clone(work / "legacy-policy")
        legacy_all = legacy.root / "scripts" / "evidence" / "verify-all.sh"
        legacy_all.write_text(
            """#!/usr/bin/env bash
# A pre-split-root verifier: it verifies whatever tree it lives in.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
echo "legacy verify-all: verifying this checkout"
""",
            encoding="utf-8",
        )
        git(legacy.root, "add", "-A")
        git(legacy.root, "commit", "-qm", "legacy verifier")
        suite.expect_refusal(
            "a protected verifier without --root support is refused, not run against itself",
            legacy.split_root(legacy.root, candidate.root),
            "split-root-verifier-stale",
        )

        # ADV-680-R0-6: and a verifier that only *mentions* --root is refused the
        # same way. This is the review's trick in the split-root lane: the flag's
        # name in a comment, the candidate root ignored, the policy's own records
        # verified and PASS reported for a tree nobody asked about.
        mentioning = candidate.clone(work / "mentioning-policy")
        for name in ("verify-all.sh", "verify-gate.sh"):
            (mentioning.root / "scripts" / "evidence" / name).write_text(
                "#!/usr/bin/env bash\n"
                "# Usage: this verifier accepts --root DIR and --registry FILE\n"
                "set -euo pipefail\n"
                'echo "mentioning verifier: verifying this checkout"\n',
                encoding="utf-8",
            )
        git(mentioning.root, "add", "-A")
        git(mentioning.root, "commit", "-qm", "verifier that only mentions --root")
        suite.expect_refusal(
            "a protected verifier that only mentions --root is refused, not believed",
            mentioning.split_root(mentioning.root, candidate.root),
            "split-root-verifier-stale",
        )

        # A candidate whose record no longer describes it.
        stale = candidate.clone(work / "stale")
        (stale.root / "README.md").write_text("changed after the record\n", encoding="utf-8")
        git(stale.root, "add", "-A")
        git(stale.root, "commit", "-qm", "candidate moved on")
        refused = policy.split_root(policy.root, stale.root)
        suite.expect(
            "a record that does not describe the candidate tree is refused",
            passed=refused.returncode == 1 and "verify-all: FAIL" in (refused.stdout + refused.stderr),
            detail=f"expected exit 1 with verify-all FAIL, got {refused.returncode}: "
            f"{(refused.stdout + refused.stderr).strip()[-600:]}",
        )

        # A verifier that is not part of the protected lane: a root commit that
        # shares the tree but none of the history, so no ancestry can be proved.
        unrelated = run(
            ["git", "commit-tree", "HEAD^{tree}", "-m", "unrelated history"],
            cwd=policy.root,
        ).stdout.strip()
        if not unrelated:
            raise RuntimeError("the unrelated protected-ref control could not be built")
        git(policy.root, "update-ref", "refs/heads/staging", unrelated)
        suite.expect_refusal(
            "a verifier that is not reachable from the protected ref is refused",
            policy.split_root(policy.root, candidate.root, "--protected-ref", "refs/heads/staging"),
            "split-root-verifier-not-ancestor",
        )

        # The protected ref must resolve: unknown is not a pass.
        suite.expect_refusal(
            "an unresolvable protected ref is refused",
            policy.split_root(
                policy.root, candidate.root, "--protected-ref", "refs/heads/absent-lane"
            ),
            "protected-ref-invalid",
        )

        # A missing registry is a refusal, not an empty gate set that passes.
        broken = candidate.clone(work / "broken-policy")
        (broken.root / "scripts" / "evidence" / "validation-gates.json").unlink()
        git(broken.root, "add", "-A")
        git(broken.root, "commit", "-qm", "drop registry")
        suite.expect_refusal(
            "a policy root without a gate registry is refused",
            broken.split_root(broken.root, candidate.root),
            "it cannot act as the verifier",
        )
        # ADV-680-R1-7: the two trees must be separate trees, not one inside the
        # other. A policy tree inside the candidate is candidate content however it
        # got there, and the same collapse from the other side lets the policy's own
        # enumeration cover the candidate it judges.
        suite.expect_refusal(
            "a policy root inside the candidate root is refused",
            policy.split_root(candidate.root / "scripts", candidate.root),
            "split-root-policy-inside-candidate",
        )
        suite.expect_refusal(
            "a candidate root inside the policy root is refused",
            policy.split_root(policy.root, policy.root / "scripts"),
            "split-root-candidate-inside-policy",
        )

        # ADV-680-R1-7: the capability probe has to judge content. This policy
        # verifier reads `--root` only for existence and then reports green, so it
        # passes an empty-root probe while ignoring the candidate entirely. The
        # probe root now carries a pass-shaped record with no evidence, which that
        # verifier never looks at - and which a verifier honouring `--root` refuses.
        shallow = candidate.clone(work / "shallow-policy")
        shallow_all = shallow.root / "scripts" / "evidence" / "verify-all.sh"
        shallow_all.write_text(
            """#!/usr/bin/env bash
# A verifier that reads --root for existence only, then reports green.
set -euo pipefail
root=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --root) root="${2:-}"; shift 2 ;;
    --registry) shift 2 ;;
    *) shift ;;
  esac
done
[[ -n "${root}" ]] || { echo "shallow verify-all: no root" >&2; exit 1; }
[[ -d "${root}/evidence" ]] || { echo "shallow verify-all: no evidence directory" >&2; exit 1; }
echo "shallow verify-all: PASS (nothing was read)"
""",
            encoding="utf-8",
        )
        git(shallow.root, "add", "-A")
        git(shallow.root, "commit", "-qm", "shallow verifier")
        empty_probe = work / "shallow-empty-probe"
        empty_probe.mkdir()
        old_probe = run(
            ["bash", str(shallow_all), "--root", str(empty_probe)], cwd=shallow.root
        )
        suite.expect(
            "an existence-only verifier fails the empty-root probe the old shape used",
            passed=old_probe.returncode == 1,
            detail=f"expected the empty-root probe to fail, got {old_probe.returncode}",
        )
        suite.expect_refusal(
            "an existence-only verifier still fails the content probe",
            shallow.split_root(shallow.root, candidate.root),
            "split-root-verifier-stale",
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)

    if suite.failures:
        print("split-root: FAIL", file=sys.stderr)
        for failure in suite.failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    print(f"split-root: PASS ({suite.checks} controls; self-verification and stale verdicts refused)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
