#!/usr/bin/env python3
"""Controls for the protected producer lane: one checkout, named by commit id.

The protected lane is the only producer that may authorize a merge, so what it
*must never do* is the whole subject of this suite:

* it never materialises the candidate. The lane has exactly one work tree - the
  protected ref - and names the candidate by commit id, so no `git worktree`, no
  clone and no sibling checkout exists in it, in its controls or in its
  documentation examples. This is checked twice: statically, against the
  executable lines of the lane, and at runtime, with a `git` shim that records
  every argv the lane's judgement really issues;
* it never deletes a path it did not create. Cleanup is limited to named artifact
  files under a validated owned root, and `remove_workspace` refuses a filesystem
  root, the host home, a checkout and any directory this harness did not create;
* a candidate that moves the pinned surface is review-only for that candidate.
  The old verifier - one that compares only the narrow verifier surface, and only
  when a checkout was materialised for it - accepted the forged document; the
  current one refuses it by file name;
* a candidate that moves nothing can only be merge-eligible once the protected
  producer exists on the protected ref. Until then the consumer refuses the
  claim as `protected-workflow-absent`, which is the structural gap this phase
  closes, not a bypass;
* every mismatch fails closed: head, tree, attempt, artifact manifest, verifier
  pin, observed protected head, candidate-as-verifier, a non-commit-id candidate
  and an absent candidate.

Exit codes: 0 PASS, 1 FAIL. Every refusal case fails the suite if it is accepted.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(HERE))

import attestation  # noqa: E402
import isolation  # noqa: E402
import verifier  # noqa: E402
from test_attestation import digest, sha, valid_document  # noqa: E402

LANE = HERE / "run-protected-lane.sh"
REVIEW_LANE = HERE / "run-review-only-lane.sh"
CONSUMER = HERE / "consumer.py"

PROTECTED_JOB = "evidence-attestation-protected"

GIT_ENV = {
    "GIT_AUTHOR_NAME": "protected-lane-control",
    "GIT_AUTHOR_EMAIL": "protected-lane-control@facetheory.invalid",
    "GIT_COMMITTER_NAME": "protected-lane-control",
    "GIT_COMMITTER_EMAIL": "protected-lane-control@facetheory.invalid",
    "GIT_CONFIG_NOSYSTEM": "1",
}


def environment(**extra: str) -> dict[str, str]:
    return {**os.environ, **GIT_ENV, **extra}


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


def executable_lines(path: Path) -> list[str]:
    """The lines a shell or interpreter would actually run.

    Comments and heredoc bodies are prose, not behaviour: a lane may document that
    it does not use `git worktree` without that sentence being a use of it. What
    is left is the command surface, and that is what the static controls read.
    """
    lines = path.read_text(encoding="utf-8").splitlines()
    kept: list[str] = []
    heredoc_end: str | None = None
    for line in lines:
        if heredoc_end is not None:
            if line.strip() == heredoc_end:
                heredoc_end = None
            continue
        if line.strip().startswith("#"):
            continue
        kept.append(line)
        match = re.search(r"<<-?\s*['\"]?([A-Za-z_][A-Za-z0-9_]*)['\"]?", line)
        if match:
            heredoc_end = match.group(1)
    return kept


class Fixture:
    """A throwaway repository that carries the pinned surface and two commits.

    `staging` is the protected ref head and is what the lane's verifier would be.
    The candidate is a real child commit, present in the same repository as an
    object, exactly the shape a `pull_request_target` run has after fetching the
    pull request head: no work tree of its own, and nothing checked out for it.
    """

    def __init__(self, root: Path, *, protected_job: bool = True, move_pin: bool = False) -> None:
        self.root = root
        root.mkdir(parents=True, exist_ok=True)
        for relative in verifier.PINNED_PATHS:
            target = root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if relative == ".github/workflows/ci.yml":
                target.write_text(self.workflow(protected_job), encoding="utf-8")
                continue
            shutil.copy2(REPO / relative, target)
        (root / "README.md").write_text("protected-lane control tree\n", encoding="utf-8")
        git(root, "init", "-q", "-b", "staging", ".")
        git(root, "add", "-A")
        git(root, "commit", "-qm", "staging")
        self.staging = git(root, "rev-parse", "HEAD")
        self.candidate = self.commit_candidate(move_pin=move_pin)

    @staticmethod
    def workflow(protected_job: bool) -> str:
        jobs = [
            "  evidence-attestation-review-only:",
            "    runs-on: ubuntu-latest",
            "    steps:",
            "      - run: echo review-only",
        ]
        if protected_job:
            jobs += [
                f"  {PROTECTED_JOB}:",
                "    runs-on: ubuntu-latest",
                "    steps:",
                "      - run: echo protected",
            ]
        return "\n".join(["name: CI", "on:", "  pull_request:", "jobs:", *jobs]) + "\n"

    def commit_candidate(self, *, move_pin: bool) -> str:
        git(self.root, "checkout", "-q", "-b", "candidate")
        (self.root / "NOTE.md").write_text("a normal candidate change\n", encoding="utf-8")
        if move_pin:
            pinned = self.root / "scripts/gov-attestation/verifier.py"
            pinned.write_text(
                pinned.read_text(encoding="utf-8") + "\n# a candidate edit to the verifier\n",
                encoding="utf-8",
            )
        git(self.root, "add", "-A")
        git(self.root, "commit", "-qm", "candidate")
        candidate = git(self.root, "rev-parse", "HEAD")
        # Back to the protected ref: HEAD is the protected head, and the candidate
        # exists only as an object. That is the lane's real shape.
        git(self.root, "checkout", "-q", "staging")
        return candidate

    def tree(self, commit: str) -> str:
        return git(self.root, "rev-parse", f"{commit}^{{tree}}")


def protected_document(
    policy: attestation.TrustPolicy,
    fixture: Fixture,
    *,
    eligible: bool,
    candidate: str | None = None,
    verifier_checkout: str | None = None,
    observed_head: str | None = None,
    attempt: int = 1,
    manifest: str | None = None,
) -> dict:
    """A contract-valid protected document, truthful unless a case says otherwise."""
    document = valid_document(policy)
    candidate = candidate or fixture.candidate
    verifier_checkout = verifier_checkout or fixture.staging
    observed_head = observed_head or fixture.staging
    manifest = manifest or digest("protected artifact manifest")
    current = datetime.now(timezone.utc)
    document["created_at"] = (current - timedelta(minutes=1)).isoformat().replace("+00:00", "Z")
    document["producer"] = {
        **document["producer"],
        "workflow": policy.protected_verifier_workflow,
        "job_id": PROTECTED_JOB,
        "trust_class": "protected_attestation_workflow",
        "run_attempt": attempt,
        "run_id": "48000000001",
    }
    document["source"] = {
        "repo": document["source"]["repo"],
        "sha": candidate,
        "tree": fixture.tree(candidate),
        "ref": "refs/pull/999/head",
        "event_name": "pull_request",
    }
    document["inputs"]["manifest_sha256"] = manifest
    document["execution"]["runner"] = {
        **document["execution"]["runner"],
        "kind": policy.protected_runner_kind,
        "credentials": policy.merge_eligible_credential_mode,
        "network_egress": "none",
    }
    document["attestation"]["verification"] = {
        **document["attestation"]["verification"],
        "verified": True,
        "verifier": "run-readback+split-root:v0.1",
        # Ordered the way the contract requires: execution completes, then the
        # independent verification happens, then the document is created.
        "verified_at": (current - timedelta(seconds=90)).isoformat().replace("+00:00", "Z"),
        "verifier_checkout_sha": verifier_checkout,
        "protected_ref": "refs/heads/staging",
        "protected_ref_readback": {
            "ref": "refs/heads/staging",
            "observed_head_sha": observed_head,
            "verifier_checkout_ancestor": True,
        },
        "run_readback": {
            "head_sha": candidate,
            "tree_sha": fixture.tree(candidate),
            "run_attempt": attempt,
            "artifact_manifest_sha256": manifest,
        },
    }
    document["acceptance"] = {
        "merge_eligible": eligible,
        "reason": (
            "Protected producer read run, attempt, head, tree and artifact manifest back from the "
            "run API, proved the verifier checkout is the protected ref head, and the candidate "
            "moves no pinned path."
            if eligible
            else "pinned-surface-diverged: the candidate tree moves pinned paths"
        ),
        "post_merge_required": True,
        "post_merge_recheck_required": True,
    }
    document["acceptance"].pop("post_merge_required", None)
    return document


def invoke(
    document: dict,
    work: Path,
    fixture: Fixture,
    *,
    require: str,
    candidate: str | None = None,
    expect: dict[str, str] | None = None,
    extra: list[str] | None = None,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess:
    path = work / "attestation.json"
    path.write_text(json.dumps(document, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    overrides = expect or {}
    argv = [
        "python3",
        str(CONSUMER),
        "--attestation",
        str(path),
        "--expect-head",
        overrides.get("head", document["source"]["sha"]),
        "--expect-tree",
        overrides.get("tree", document["source"]["tree"]),
        "--expect-run",
        overrides.get("run", str(document["producer"]["run_id"])),
        "--expect-attempt",
        overrides.get("attempt", str(document["producer"]["run_attempt"])),
        "--expect-manifest",
        overrides.get("manifest", document["inputs"]["manifest_sha256"]),
        "--expect-verifier",
        overrides.get("verifier", document["attestation"]["verification"]["verifier_checkout_sha"]),
        "--expect-protected-ref",
        "refs/heads/staging",
        "--protected-root",
        str(fixture.root),
        "--candidate-rev",
        candidate or document["source"]["sha"],
        "--require",
        require,
        *(extra or []),
    ]
    return run(argv, cwd=REPO, env=env)


def worktree_static_violations(code: str) -> list[str]:
    """What the lane's command surface must never contain.

    One function, applied to the real lane and to synthetic lanes below, so
    "the lane carries none of these" is a statement about a predicate that has
    been shown to fire. A predicate that only ever returns `[]` proves nothing.
    """
    problems: list[str] = []
    if re.search(r"worktree", code):
        problems.append("worktree")
    if re.search(r"\bgit\b[^\n]*\bclone\b", code):
        problems.append("clone")
    if re.search(r"\brm\s+-[a-z]*r", code):
        problems.append("recursive-removal")
    if "--candidate-root" in code or "candidate_root" in code:
        problems.append("candidate-root")
    return problems


# Subcommands that move, replace or discard the checkout's own working tree.
# Fetching the candidate's objects is the job; materialising them next to the
# token is not. `git cat-file` reads a blob, `git archive` streams a tree into a
# scratch directory the producer owns, and neither writes into the repository, so
# none of these may appear in a lane or in the argv a judgement really issues.
MATERIALISING_SUBCOMMANDS = (
    "checkout",
    "switch",
    "restore",
    "reset",
    "stash",
    "read-tree",
    "merge",
    "rebase",
    "cherry-pick",
    "apply",
)


def candidate_materialisation_violations(code: str) -> list[str]:
    """Work-tree mutations a lane must never perform on the protected checkout."""
    problems: list[str] = []
    for subcommand in MATERIALISING_SUBCOMMANDS:
        # `(?!-)` so `git merge-base` is not read as `git merge`: the ancestor
        # proof is a read, and the predicate is about mutations.
        if re.search(r"\bgit\b[^\n]*\b" + re.escape(subcommand) + r"\b(?!-)", code):
            problems.append(subcommand)
    return problems


def materialising_invocations(log: Path) -> list[str]:
    """Recorded `git` argv whose command position mutates the working tree."""
    if not log.is_file():
        return []
    valued = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}
    found = []
    for line in log.read_text(encoding="utf-8").splitlines():
        tokens = line.split()
        index = 0
        while index < len(tokens) and tokens[index].startswith("-"):
            index += 2 if tokens[index] in valued else 1
        if index < len(tokens) and tokens[index] in MATERIALISING_SUBCOMMANDS:
            found.append(line)
    return found


def candidate_binding_violations(code: str) -> list[str]:
    """The lane must name one checkout and one commit id, and nothing else."""
    problems: list[str] = []
    if "--candidate-rev" not in code:
        problems.append("candidate-rev-absent")
    if "--protected-root" not in code:
        problems.append("protected-root-absent")
    return problems


class Suite:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.checks = 0

    def expect(self, description: str, *, passed: bool, detail: str) -> None:
        self.checks += 1
        if not passed:
            self.failures.append(f"{description}: {detail}")

    def expect_refusal(
        self, description: str, completed: subprocess.CompletedProcess, needle: str
    ) -> None:
        output = completed.stdout + completed.stderr
        self.expect(
            description,
            passed=completed.returncode == 1 and needle in output,
            detail=f"expected exit 1 carrying {needle!r}, got {completed.returncode}: "
            f"{output.strip()[-600:] or '<no output>'}",
        )

    def expect_pass(self, description: str, completed: subprocess.CompletedProcess) -> None:
        self.expect(
            description,
            passed=completed.returncode == 0,
            detail=f"expected exit 0, got {completed.returncode}: "
            f"{(completed.stderr or completed.stdout).strip()[-600:]}",
        )


def git_shim(work: Path) -> tuple[Path, Path]:
    """A `git` on PATH that records every argv, then runs the real git."""
    log = work / "git-argv.log"
    bin_dir = work / "shim-bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    real = shutil.which("git")
    if real is None:  # pragma: no cover - the suite cannot run without git
        raise RuntimeError("git is not on PATH")
    script = bin_dir / "git"
    script.write_text(
        "#!/usr/bin/env bash\n"
        f'printf "%s\\n" "$*" >> {json.dumps(str(log))}\n'
        f"exec {json.dumps(real)} \"$@\"\n",
        encoding="utf-8",
    )
    script.chmod(0o755)
    return bin_dir, log


def worktree_invocations(log: Path) -> list[str]:
    """Every recorded argv whose *command position* is the worktree subcommand.

    The recorded line carries the arguments only, so the check has to skip the
    global options a caller may pass before the subcommand (`-C <path>`,
    `-c <name=value>`, `--git-dir <path>`, ...) and then read the next token. A
    path that happens to contain the word `worktree` is not a worktree command,
    which is why this is a command-position check and not a substring search.
    """
    if not log.is_file():
        return []
    valued = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}
    found = []
    for line in log.read_text(encoding="utf-8").splitlines():
        tokens = line.split()
        index = 0
        while index < len(tokens) and tokens[index].startswith("-"):
            index += 2 if tokens[index] in valued else 1
        if index < len(tokens) and tokens[index] == "worktree":
            found.append(line)
    return found


def main() -> int:
    suite = Suite()
    policy = attestation.load_policy()
    schema = attestation.load_schema(policy=policy)
    work = Path(tempfile.mkdtemp(prefix="facetheory-protected-lane-"))
    try:
        # --- the candidate is never checked out ------------------------------
        lane_code = "\n".join(executable_lines(LANE))
        suite.expect(
            "the protected lane carries no worktree, clone, recursive removal or candidate root",
            passed=worktree_static_violations(lane_code) == [],
            detail=f"violations: {worktree_static_violations(lane_code)}",
        )
        # The same predicate, on lanes that do the thing it forbids. If these
        # three controls ever pass without a violation, the control above is
        # vacuous and this suite is lying about the lane.
        for description, synthetic, expected in (
            (
                "a lane that would add a worktree",
                'git -C "${repo}" worktree add --detach "${root}" "${sha}"',
                "worktree",
            ),
            ("a lane that would clone", 'git clone "${repo}" "${root}"', "clone"),
            ("a lane that would delete recursively", 'rm -rf "${root}"', "recursive-removal"),
            (
                "a lane that would name a candidate root",
                'consumer.py --repo "${candidate_root}"',
                "candidate-root",
            ),
        ):
            suite.expect(
                f"the static predicate flags {description}",
                passed=expected in worktree_static_violations(synthetic),
                detail=f"{description} was not flagged: {worktree_static_violations(synthetic)}",
            )
        suite.expect(
            "the protected lane names the candidate by commit id and the protected root",
            passed=candidate_binding_violations(lane_code) == [],
            detail=f"missing: {candidate_binding_violations(lane_code)}",
        )
        suite.expect(
            "the binding predicate flags a lane that names neither",
            passed="candidate-rev-absent" in candidate_binding_violations("consumer.py --require review-only"),
            detail="a lane with no candidate spelling was accepted",
        )
        suite.expect(
            "the protected lane clears only the three named artifacts",
            passed=lane_code.count('rm -f "${bundle}/') == 1
            and lane_code.count("rm -f ") == 1,
            detail="clearing is not limited to the named artifact files",
        )
        review_code = "\n".join(executable_lines(REVIEW_LANE))
        suite.expect(
            "the review-only lane issues no `git worktree` either",
            passed="worktree" not in review_code,
            detail="the review-only lane names a worktree",
        )
        for name in ("verifier.py", "consumer.py", "run_readback.py", "producer.py"):
            code = "\n".join(
                line
                for line in (HERE / name).read_text(encoding="utf-8").splitlines()
                if not line.strip().startswith("#")
            )
            suite.expect(
                f"{name} carries no worktree call",
                passed=re.search(r"[\"']worktree[\"']|\bworktree\s+add\b", code) is None,
                detail=f"{name} still invokes a worktree",
            )

        # --- and at runtime, with the git argv recorded ----------------------
        shim_bin, shim_log = git_shim(work / "shim")
        shim_env = environment(PATH=f"{shim_bin}{os.pathsep}{os.environ['PATH']}")
        # The detector's own positive control: a deliberate worktree call must be
        # seen, or "no worktree entries" would be a statement about a dead shim.
        run(["git", "worktree", "list"], cwd=REPO, env=shim_env)
        suite.expect(
            "the argv recorder sees a worktree call when one is made",
            passed=bool(worktree_invocations(shim_log)),
            detail="the shim recorded no worktree invocation for a deliberate one",
        )
        shim_log.unlink()

        fixture = Fixture(work / "repo")
        ordinary = protected_document(policy, fixture, eligible=True)
        suite.expect(
            "the control document is valid under the contract before it is judged",
            passed=not attestation.document_errors(ordinary, policy, schema),
            detail="; ".join(attestation.document_errors(ordinary, policy, schema))[:600],
        )
        completed = invoke(ordinary, work, fixture, require="merge-eligible", env=shim_env)
        suite.expect_pass("an ordinary authorized protected attestation is accepted", completed)
        recorded = shim_log.read_text(encoding="utf-8") if shim_log.is_file() else ""
        suite.expect(
            "the protected judgement really read the repository through git",
            passed="cat-file" in recorded and "rev-parse" in recorded and "merge-base" in recorded,
            detail=f"the recorded git argv did not show the readback: {recorded[-400:]!r}",
        )
        suite.expect(
            "the protected judgement issued no `git worktree` while it judged",
            passed=not worktree_invocations(shim_log),
            detail=f"worktree invocations: {worktree_invocations(shim_log)}",
        )
        suite.expect(
            "no worktree was registered in the repository that was judged",
            passed=run(["git", "worktree", "list", "--porcelain"], cwd=fixture.root).stdout.strip()
            .startswith("worktree"),
            detail="git could not list the repository's worktrees",
        )
        listed = run(["git", "worktree", "list", "--porcelain"], cwd=fixture.root).stdout
        suite.expect(
            "the repository has exactly its own one work tree after the judgement",
            passed=len([line for line in listed.splitlines() if line.startswith("worktree ")]) == 1,
            detail=f"the judgement left another work tree behind: {listed}",
        )

        # --- the fetched candidate is never materialised ---------------------
        #
        # `git fetch refs/pull/<n>/head` puts the candidate in the object database
        # of the protected checkout. That is what makes the attestation about the
        # candidate's real source, and it is also what
        # `actions/untrusted-checkout` warns about - correctly, for a workflow that
        # then checks the ref out and runs it. This lane never does: the pinned
        # surface is read with `git cat-file`, the candidate tree is exported with
        # `git archive` into a directory the producer owns, and nothing mutates the
        # protected working tree. These controls hold the line at the command
        # surface and in the argv a real judgement issued.
        suite.expect(
            "the protected lane materialises no candidate into the checkout",
            passed=candidate_materialisation_violations(lane_code) == [],
            detail=f"violations: {candidate_materialisation_violations(lane_code)}",
        )
        for description, synthetic, expected in (
            ("a lane that would check the candidate out", 'git -C "${repo}" checkout "${sha}"', "checkout"),
            ("a lane that would switch branches", 'git -C "${repo}" switch --detach "${sha}"', "switch"),
            ("a lane that would discard the tree", 'git -C "${repo}" reset --hard "${sha}"', "reset"),
            ("a lane that would restore files", 'git -C "${repo}" restore --source "${sha}" .', "restore"),
        ):
            found = candidate_materialisation_violations(synthetic)
            suite.expect(
                f"the materialisation predicate flags {description}",
                passed=expected in found,
                detail=f"{description} was not flagged: {found}",
            )
        for name in ("run-review-only-lane.sh", "producer.py", "consumer.py", "verifier.py", "run_readback.py"):
            code = "\n".join(
                line
                for line in (HERE / name).read_text(encoding="utf-8").splitlines()
                if not line.strip().startswith("#")
            )
            suite.expect(
                f"{name} materialises no candidate into the checkout",
                passed=candidate_materialisation_violations(code) == [],
                detail=f"violations: {candidate_materialisation_violations(code)}",
            )
        # The recorder's own positive control: a real mutation in the fixture must
        # be seen, or "the judgement issued none" would describe a dead shim.
        run(["git", "checkout", "-q", "staging"], cwd=fixture.root, env=shim_env)
        suite.expect(
            "the argv recorder sees a materialising command when one is made",
            passed=bool(materialising_invocations(shim_log)),
            detail="the shim recorded no materialising invocation for a deliberate one",
        )
        shim_log.unlink()
        invoke(ordinary, work, fixture, require="merge-eligible", env=shim_env)
        suite.expect(
            "the protected judgement issued no working-tree mutation while it judged",
            passed=materialising_invocations(shim_log) == [],
            detail=f"materialising invocations: {materialising_invocations(shim_log)}",
        )
        suite.expect(
            "the protected checkout is still on its own branch after the judgement",
            passed=git(fixture.root, "rev-parse", "--abbrev-ref", "HEAD") == "staging",
            detail=git(fixture.root, "rev-parse", "--abbrev-ref", "HEAD"),
        )

        # --- a pinned-changing candidate is review-only ---------------------
        moving = Fixture(work / "repo-moving", move_pin=True)
        suite.expect(
            "the pinned surface really moved in the moving candidate",
            passed=bool(verifier.pinned_surface_errors(moving.root, moving.candidate, moving.staging)),
            detail="the control candidate did not move a pinned path, so the case proves nothing",
        )
        pinned_errors = verifier.pinned_surface_errors(moving.root, moving.candidate, moving.staging)
        suite.expect(
            "the pin refusal names the file the candidate moved",
            passed=any("scripts/gov-attestation/verifier.py" in item for item in pinned_errors),
            detail=f"refusals: {pinned_errors}",
        )

        forged = protected_document(policy, moving, eligible=True)
        # The old verifier's reading: an identity assembled without the pinned
        # surface compares nothing, and accepts a candidate that rewrote the code
        # judging it. That is the defect this control preserves by name.
        blind = verifier.Identity(
            policy_root=moving.root,
            candidate_root=None,
            verifier_checkout_sha=moving.staging,
            candidate_head_sha=moving.candidate,
            candidate_tree_sha=moving.tree(moving.candidate),
            policy_surface={},
            candidate_surface={},
            protected_ref="refs/heads/staging",
            protected_ref_head_sha=moving.staging,
            verifier_checkout_ancestor=True,
        )
        suite.expect(
            "an old verifier that never compares the pin accepts the forged eligibility claim",
            passed=verifier.readback_errors(forged, blind) == [],
            detail=str(verifier.readback_errors(forged, blind)),
        )
        observed = verifier.identity_at(moving.root, moving.candidate, protected_ref="refs/heads/staging")
        suite.expect(
            "the current verifier refuses the same claim by name",
            passed=any(
                "pinned-surface-diverged" in item
                for item in verifier.readback_errors(forged, observed)
            ),
            detail=str(verifier.readback_errors(forged, observed)),
        )
        suite.expect_refusal(
            "a pinned-changing candidate cannot be attested merge-eligible",
            invoke(forged, work, moving, require="merge-eligible"),
            "pinned-surface-diverged",
        )
        review_only = protected_document(policy, moving, eligible=False)
        suite.expect_pass(
            "the same protected run is accepted as review-only, which is its truthful class",
            invoke(review_only, work, moving, require="review-only"),
        )

        # --- the producer has to exist on the protected ref -----------------
        without_producer = Fixture(work / "repo-no-producer", protected_job=False)
        absence = protected_document(policy, without_producer, eligible=True)
        suite.expect_refusal(
            "an unchanged candidate is not merge-eligible while the protected producer is absent",
            invoke(absence, work, without_producer, require="merge-eligible"),
            "protected-workflow-absent",
        )
        policy_path = policy.bootstrap_requires_missing_path
        suite.expect(
            "the bootstrap tolerance is closed, because the policy is present on the ref",
            passed=(without_producer.root / policy_path).is_file(),
            detail=f"{policy_path} is not in the protected tree, so bootstrap would apply",
        )
        suite.expect_refusal(
            "the bootstrap path cannot rescue the absent producer into a pass",
            invoke(
                absence,
                work,
                without_producer,
                require="merge-eligible",
                extra=["--bootstrap-ref", "refs/heads/staging"],
            ),
            "protected-workflow-absent",
        )
        suite.expect_pass(
            "the same candidate is merge-eligible once the producer is on the protected ref",
            invoke(ordinary, work, fixture, require="merge-eligible"),
        )

        # --- every mismatch fails closed -----------------------------------
        truthful = protected_document(policy, fixture, eligible=True)
        mismatch_cases = [
            ("a head that is not the candidate", {"head": sha("another head")}, "head-mismatch"),
            ("a tree that is not the candidate's", {"tree": sha("another tree")}, "tree-mismatch"),
            ("an attempt that is not this run's", {"attempt": "7"}, "attempt-mismatch"),
            (
                "an artifact manifest that is not this run's",
                {"manifest": digest("another manifest")},
                "manifest-mismatch",
            ),
            (
                "a verifier pin that is not this lane's",
                {"verifier": sha("another verifier")},
                "verifier-pin-mismatch",
            ),
        ]
        for description, override, needle in mismatch_cases:
            suite.expect_refusal(
                f"{description} is refused",
                invoke(truthful, work, fixture, require="merge-eligible", expect=override),
                needle,
            )

        suite.expect_refusal(
            "a document naming another observed protected head is refused",
            invoke(
                protected_document(policy, fixture, eligible=True, observed_head=sha("other head")),
                work,
                fixture,
                require="merge-eligible",
            ),
            "verifier-lineage-mismatch",
        )
        suite.expect_refusal(
            "a document naming another verifier checkout is refused",
            invoke(
                protected_document(policy, fixture, eligible=True, verifier_checkout=sha("other checkout")),
                work,
                fixture,
                require="merge-eligible",
            ),
            "verifier-pin-mismatch",
        )
        suite.expect_refusal(
            "a candidate that is the protected head itself is refused as its own verifier",
            invoke(truthful, work, fixture, require="merge-eligible", candidate=fixture.staging),
            "split-root-same-head",
        )
        suite.expect_refusal(
            "a candidate named by a ref instead of a commit id is refused",
            invoke(truthful, work, fixture, require="merge-eligible", candidate="HEAD"),
            "source-unbound",
        )
        suite.expect_refusal(
            "a candidate that is not in the checkout is refused",
            invoke(truthful, work, fixture, require="merge-eligible", candidate=sha("absent commit")),
            "source-unbound",
        )
        suite.expect_refusal(
            "a candidate and a candidate root together are refused as ambiguous",
            run(
                [
                    "python3",
                    str(CONSUMER),
                    "--attestation",
                    str(work / "attestation.json"),
                    "--expect-head",
                    truthful["source"]["sha"],
                    "--expect-tree",
                    truthful["source"]["tree"],
                    "--expect-run",
                    truthful["producer"]["run_id"],
                    "--expect-attempt",
                    str(truthful["producer"]["run_attempt"]),
                    "--expect-manifest",
                    truthful["inputs"]["manifest_sha256"],
                    "--expect-verifier",
                    truthful["attestation"]["verification"]["verifier_checkout_sha"],
                    "--expect-protected-ref",
                    "refs/heads/staging",
                    "--protected-root",
                    str(fixture.root),
                    "--candidate-rev",
                    fixture.candidate,
                    "--repo",
                    str(fixture.root),
                    "--require",
                    "merge-eligible",
                ],
                cwd=REPO,
            ),
            "candidate-name-ambiguous",
        )

        # --- cleanup is bounded to what the harness created -----------------
        def refused(description: str, target: Path, *needles: str) -> None:
            try:
                isolation.remove_workspace(target)
            except isolation.IsolationError as exc:
                suite.expect(
                    description,
                    passed=exc.code == "workspace-removal-refused",
                    detail=f"refused with {exc.code}, expected workspace-removal-refused",
                )
                return
            suite.expect(description, passed=False, detail=f"{target} was removed")

        refused("a filesystem root is never removed", Path("/"))
        refused("the host home is never removed", isolation.host_home())
        refused("a checkout is never removed", REPO)
        stranger = Path(tempfile.mkdtemp(prefix="facetheory-stranger-"))
        (stranger / "keep").write_text("keep\n", encoding="utf-8")
        refused("a directory this harness did not create is never removed", stranger)
        suite.expect(
            "the refused directory is still there, with its content",
            passed=(stranger / "keep").read_text(encoding="utf-8") == "keep\n",
            detail="a refused removal still deleted something",
        )
        owned = Path(tempfile.mkdtemp(prefix=isolation.WORKSPACE_PREFIX))
        (owned / "artifact").write_text("artifact\n", encoding="utf-8")
        isolation.remove_workspace(owned)
        suite.expect(
            "a workspace this harness created is removed",
            passed=not owned.exists(),
            detail=f"{owned} survived its own cleanup",
        )
        shutil.rmtree(stranger, ignore_errors=True)

        # --- the lane refuses an unowned root before it creates anything ----
        facts = work / "run-facts.json"
        facts.write_text(
            json.dumps(
                {
                    "derived_from": "run-api:v0.1",
                    "runner_kind": "fresh_ci_container",
                    "protected_workflow": True,
                    "job_id": PROTECTED_JOB,
                    "event": "pull_request_target",
                    "head_sha": fixture.staging,
                }
            )
            + "\n",
            encoding="utf-8",
        )
        lane_base = [
            "bash",
            str(LANE),
            "--repo",
            str(fixture.root),
            "--run-facts",
            str(facts),
            "--source-sha",
            fixture.candidate,
            "--source-ref",
            "refs/pull/999/head",
        ]
        unowned = Path(tempfile.gettempdir()) / "facetheory-not-owned-by-this-lane"
        for description, root_path, needle in (
            ("the host home", Path.home(), "owned-root-host-home"),
            ("the filesystem root", Path("/"), "owned-root-filesystem"),
            ("the checkout", fixture.root, "owned-root-checkout"),
            ("a directory this lane does not own", unowned, "owned-root-unowned"),
        ):
            completed = run(
                lane_base,
                cwd=REPO,
                env=environment(FACETHEORY_PROTECTED_ROOT=str(root_path)),
            )
            suite.expect_refusal(f"the lane refuses {description} as its root", completed, needle)
        suite.expect(
            "the refused unowned root was never created",
            passed=not unowned.exists(),
            detail=f"{unowned} exists, so the lane created a root it had refused",
        )

        # --- the run facts are facts, not labels ---------------------------
        #
        # Each case is a facts file that is wrong in one way, against an owned
        # root the lane would otherwise accept: the refusal has to come from the
        # facts gate, and the root must not have been created, so the lane stops
        # before it executes anything.
        owned_root = Path(tempfile.gettempdir()) / f"facetheory-attestation-protected-control-{os.getpid()}"
        truth = json.loads(facts.read_text(encoding="utf-8"))
        fact_cases = [
            (
                "facts that were not derived from the run API",
                {**truth, "derived_from": "document-label:v1"},
                "run-facts-unproven",
            ),
            (
                "facts that do not prove the protected workflow",
                {**truth, "protected_workflow": False},
                "protected-workflow-unproven",
            ),
            (
                "facts from a self-hosted runner",
                {**truth, "runner_kind": "isolated_local_container"},
                "runner-kind-isolated_local_container",
            ),
            (
                "facts naming another job",
                {**truth, "job_id": "evidence-attestation-review-only"},
                "run-job-mismatch",
            ),
        ]
        for description, payload, needle in fact_cases:
            case_facts = work / f"facts-{needle}.json"
            case_facts.write_text(json.dumps(payload) + "\n", encoding="utf-8")
            completed = run(
                [
                    "bash",
                    str(LANE),
                    "--repo",
                    str(fixture.root),
                    "--run-facts",
                    str(case_facts),
                    "--source-sha",
                    fixture.candidate,
                    "--source-ref",
                    "refs/pull/999/head",
                ],
                cwd=REPO,
                env=environment(FACETHEORY_PROTECTED_ROOT=str(owned_root)),
            )
            suite.expect_refusal(f"the lane refuses {description}", completed, needle)
            suite.expect(
                f"the lane creates nothing when it refuses {description}",
                passed=not owned_root.exists(),
                detail=f"{owned_root} exists, so the lane started before the facts were proven",
            )

        for description, override, needle in (
            ("a source ref that is not a pull request head", ["--source-ref", "refs/heads/candidate"], "source-ref-invalid"),
            ("a candidate that is not in the checkout", ["--source-sha", sha("absent candidate")], "source-sha-unavailable"),
            ("no run facts at all", ["--run-facts", "/nonexistent/run-facts.json"], "run-facts-unreadable"),
        ):
            argv = [
                "bash",
                str(LANE),
                "--repo",
                str(fixture.root),
                "--run-facts",
                str(facts),
                "--source-sha",
                fixture.candidate,
                "--source-ref",
                "refs/pull/999/head",
            ]
            for index in range(0, len(override), 2):
                key = override[index]
                value = override[index + 1]
                if key in argv:
                    argv[argv.index(key) + 1] = value
            completed = run(
                argv, cwd=REPO, env=environment(FACETHEORY_PROTECTED_ROOT=str(owned_root))
            )
            suite.expect_refusal(f"the lane refuses {description}", completed, needle)
        suite.expect(
            "no refusing case left an attestation root behind",
            passed=not owned_root.exists(),
            detail=f"{owned_root} exists after the refusing cases",
        )

        # The pre-existing worktree this assignment must leave alone is not
        # something this suite can see; what it can prove is that its own runs
        # registered none, which the listing above already did.
    finally:
        shutil.rmtree(work, ignore_errors=True)

    if suite.failures:
        print("protected-lane: FAIL", file=sys.stderr)
        for failure in suite.failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    print(f"protected-lane: PASS ({suite.checks} protected-producer controls)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
