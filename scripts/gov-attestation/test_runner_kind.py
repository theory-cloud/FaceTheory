#!/usr/bin/env python3
"""Controls for the runner-kind readback, including the forged-label refusal.

The finding this closes: the review-only lane took its runner kind from an
argument (`--runner-kind fresh_ci_container`), so any execution could describe
itself as a fresh protected CI runner while running anywhere, and nothing in the
pipeline could tell. The runner kind is now derived from GitHub's own record of
the run, and a claim is only accepted when that record agrees with it.

Every control below drives the shipped code:

* `run_readback.derive` against a fake `gh` (that is the `--gh` seam, so no
  network and no cloud call is involved), covering the facts it refuses;
* `run_readback.load_facts` for a facts file that no readback produced;
* `run_readback.resolve_claim` for the three claim states -- no facts, facts that
  disagree with the claim, facts that agree with it.

The suite runs inside the isolated execution (no network, no credentials), which
is exactly the point: the refusal path is proven where the dangerous code would
run.
"""

from __future__ import annotations

import json
import os
import stat
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import run_readback  # noqa: E402

HEAD = "1" * 40
MERGE = "2" * 40
# The commit the protected ref is at, which a protected run's own head must be.
PROTECTED_HEAD = "4" * 40
PROTECTED_WORKFLOW = ".github/workflows/ci.yml#evidence-attestation-protected"

failures: list[str] = []
checks = 0


def check(description: str, condition: bool, detail: str = "") -> None:
    global checks
    checks += 1
    if not condition:
        failures.append(f"{description}{(': ' + detail) if detail else ''}")


def fake_gh(
    root: Path,
    *,
    run: dict,
    jobs: dict,
    run_exit: int = 0,
    protected_sha: str | None = PROTECTED_HEAD,
    protected_exit: int = 0,
) -> Path:
    """Write a `gh` that answers the three API paths the readback uses."""
    payload_dir = root / "payloads"
    payload_dir.mkdir(exist_ok=True)
    (payload_dir / "run.json").write_text(json.dumps(run), encoding="utf-8")
    (payload_dir / "jobs.json").write_text(json.dumps(jobs), encoding="utf-8")
    (payload_dir / "protected.json").write_text(
        json.dumps({"sha": protected_sha or ""}), encoding="utf-8"
    )
    script = root / "gh"
    script.write_text(
        "#!/usr/bin/env python3\n"
        "import pathlib, sys\n"
        "here = pathlib.Path(__file__).resolve().parent / 'payloads'\n"
        "path = sys.argv[2]\n"
        "if path.endswith('jobs?per_page=100'):\n"
        "    sys.stdout.write((here / 'jobs.json').read_text(encoding='utf-8'))\n"
        "    sys.exit(0)\n"
        "if path.endswith('/commits/staging'):\n"
        f"    if {int(protected_exit)}:\n"
        f"        sys.exit({int(protected_exit)})\n"
        "    sys.stdout.write((here / 'protected.json').read_text(encoding='utf-8'))\n"
        "    sys.exit(0)\n"
        "if 'actions/runs' in path:\n"
        f"    if {int(run_exit)}:\n"
        f"        sys.exit({int(run_exit)})\n"
        "    sys.stdout.write((here / 'run.json').read_text(encoding='utf-8'))\n"
        "    sys.exit(0)\n"
        "sys.exit(1)\n",
        encoding="utf-8",
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)
    return script


def run_record(**overrides: object) -> dict:
    record = {
        "id": 4242,
        "run_attempt": 1,
        "event": "pull_request",
        "head_sha": MERGE,
        "path": ".github/workflows/ci.yml",
        "pull_requests": [{"head": {"sha": HEAD}}],
    }
    record.update(overrides)
    return record


def jobs_record(*, labels: list[str], name: str = "Evidence attestation (review-only)") -> dict:
    return {
        "total_count": 1,
        "jobs": [
            {
                "name": name,
                "labels": labels,
                "runner_name": "GitHub Actions 7",
                "runner_group_name": "GitHub Actions",
                "workflow_name": "CI",
            }
        ],
    }


def derive(tmp: Path, *, run: dict, jobs: dict, job_id: str, job_name: str | None = None,
           head: str = HEAD, attempt: int = 1, run_exit: int = 0,
           protected_sha: str | None = PROTECTED_HEAD, protected_exit: int = 0):
    gh = fake_gh(
        tmp,
        run=run,
        jobs=jobs,
        run_exit=run_exit,
        protected_sha=protected_sha,
        protected_exit=protected_exit,
    )
    return run_readback.derive(
        gh_bin=str(gh),
        repo="theory-cloud/FaceTheory",
        run_id="4242",
        attempt=attempt,
        head_sha=head,
        job_id=job_id,
        job_name=job_name or job_id,
        protected_workflow=PROTECTED_WORKFLOW,
    )


def expect_refusal(description: str, call) -> None:
    try:
        call()
    except run_readback.ReadbackError as exc:
        check(description, True)
        return
    check(description, False, "the readback accepted what it had to refuse")


def main() -> int:
    with tempfile.TemporaryDirectory() as raw:
        tmp = Path(raw)

        # --- accepted facts ---------------------------------------------------
        facts = derive(
            tmp,
            run=run_record(),
            jobs=jobs_record(labels=["ubuntu-24.04", "X64"]),
            job_id="evidence-attestation-review-only",
            job_name="Evidence attestation (review-only)",
        )
        check(
            "a review-only job derives the local runner kind",
            facts["runner_kind"] == "isolated_local_container",
            facts["runner_kind"],
        )
        check(
            "the review-only facts name the run's own workflow path",
            facts["workflow_path"] == ".github/workflows/ci.yml",
        )
        check(
            "the facts record the API's run head separately from the candidate head",
            facts["run_head_sha"] == MERGE and facts["head_sha"] == HEAD,
        )
        check("the facts are marked as derived from the API", facts["derived_from"] == run_readback.DERIVED_FROM)

        # ADV-680-R1-4. A job *name* is candidate content: on a `pull_request` run
        # GitHub executes the workflow file from the pull request head, so a job
        # called `evidence-attestation-protected` in a candidate's own diff is a job
        # the candidate wrote. The class therefore needs an event whose workflow
        # definition comes from the protected ref, and a run head that is that ref's
        # head - both read back from the API.
        protected = derive(
            tmp,
            run=run_record(event="pull_request_target", head_sha=PROTECTED_HEAD),
            jobs=jobs_record(labels=["ubuntu-24.04"], name="Evidence attestation (protected)"),
            job_id="evidence-attestation-protected",
            job_name="Evidence attestation (protected)",
        )
        check(
            "a protected producer run from the protected ref derives the fresh kind",
            protected["runner_kind"] == "fresh_ci_container",
            protected["runner_kind"],
        )
        check("the protected facts say so", protected["protected_workflow"] is True)
        check(
            "the protected facts record the ref and its read-back head",
            protected["protected_ref"] == run_readback.DEFAULT_PROTECTED_REF
            and protected["protected_ref_sha"] == PROTECTED_HEAD
            and protected["protected_ref_readback"] == "ok",
            f"{protected['protected_ref']} {protected['protected_ref_sha']}",
        )

        # The review's hostile tree: the named job, on a candidate-authored
        # `pull_request` run. It is the same job id and the same display name, and
        # it must not upgrade anything.
        forged_name = derive(
            tmp,
            run=run_record(),
            jobs=jobs_record(labels=["ubuntu-24.04"], name="Evidence attestation (protected)"),
            job_id="evidence-attestation-protected",
            job_name="Evidence attestation (protected)",
        )
        check(
            "a candidate job named like the protected producer never derives the fresh kind",
            forged_name["runner_kind"] == "isolated_local_container",
            forged_name["runner_kind"],
        )
        check(
            "the forged-name facts say the protected class did not hold",
            forged_name["protected_workflow"] is False
            and forged_name["protected_spec_match"] is True
            and forged_name["protected_event"] is False,
            str(
                {
                    "protected_workflow": forged_name["protected_workflow"],
                    "spec": forged_name["protected_spec_match"],
                    "event": forged_name["protected_event"],
                }
            ),
        )

        # A protected event whose run head is not the protected ref's head is a run
        # of the protected workflow *file* from somewhere else.
        elsewhere = derive(
            tmp,
            run=run_record(event="pull_request_target", head_sha=MERGE),
            jobs=jobs_record(labels=["ubuntu-24.04"], name="Evidence attestation (protected)"),
            job_id="evidence-attestation-protected",
            job_name="Evidence attestation (protected)",
        )
        check(
            "a protected event whose head is not the protected ref is not the protected class",
            elsewhere["runner_kind"] == "isolated_local_container"
            and elsewhere["protected_event"] is True
            and elsewhere["protected_checkout"] is False,
            elsewhere["runner_kind"],
        )

        # A lane that cannot read the protected ref keeps the honest local class
        # instead of crashing or guessing.
        unread = derive(
            tmp,
            run=run_record(event="pull_request_target", head_sha=PROTECTED_HEAD),
            jobs=jobs_record(labels=["ubuntu-24.04"], name="Evidence attestation (protected)"),
            job_id="evidence-attestation-protected",
            job_name="Evidence attestation (protected)",
            protected_exit=1,
        )
        check(
            "an unreadable protected ref keeps the local class and names the reason",
            unread["runner_kind"] == "isolated_local_container"
            and unread["protected_workflow"] is False
            and unread["protected_ref_readback"].startswith("run-api-unreadable"),
            unread["protected_ref_readback"],
        )

        self_hosted = derive(
            tmp,
            run=run_record(),
            jobs=jobs_record(labels=["self-hosted", "linux"], name="Evidence attestation (protected)"),
            job_id="evidence-attestation-protected",
            job_name="Evidence attestation (protected)",
        )
        check(
            "a self-hosted runner never derives the fresh kind, even for the protected workflow",
            self_hosted["runner_kind"] == "isolated_local_container",
            self_hosted["runner_kind"],
        )

        # --- refusals ---------------------------------------------------------
        expect_refusal(
            "a re-run's facts do not answer for this attempt",
            lambda: derive(
                tmp,
                run=run_record(run_attempt=2),
                jobs=jobs_record(labels=["ubuntu-24.04"]),
                job_id="evidence-attestation-review-only",
                job_name="Evidence attestation (review-only)",
            ),
        )
        expect_refusal(
            "a run at another head is refused",
            lambda: derive(
                tmp,
                run=run_record(pull_requests=[{"head": {"sha": "3" * 40}}]),
                jobs=jobs_record(labels=["ubuntu-24.04"]),
                job_id="evidence-attestation-review-only",
                job_name="Evidence attestation (review-only)",
            ),
        )
        expect_refusal(
            "a run that is not a pull_request run is refused",
            lambda: derive(
                tmp,
                run=run_record(event="push"),
                jobs=jobs_record(labels=["ubuntu-24.04"]),
                job_id="evidence-attestation-review-only",
                job_name="Evidence attestation (review-only)",
            ),
        )
        expect_refusal(
            "a job that is not in the run is refused",
            lambda: derive(
                tmp,
                run=run_record(),
                jobs=jobs_record(labels=["ubuntu-24.04"], name="Some other job"),
                job_id="evidence-attestation-review-only",
            ),
        )
        expect_refusal(
            "a jobs page that does not say how many jobs it holds is refused",
            lambda: derive(
                tmp,
                run=run_record(),
                jobs={key: value for key, value in jobs_record(labels=["ubuntu-24.04"]).items() if key != "total_count"},
                job_id="evidence-attestation-review-only",
                job_name="Evidence attestation (review-only)",
            ),
        )
        expect_refusal(
            "a truncated jobs listing is refused",
            lambda: derive(
                tmp,
                run=run_record(),
                jobs={**jobs_record(labels=["ubuntu-24.04"]), "total_count": 5},
                job_id="evidence-attestation-review-only",
                job_name="Evidence attestation (review-only)",
            ),
        )
        expect_refusal(
            "an unreadable run is refused, never defaulted",
            lambda: derive(
                tmp,
                run=run_record(),
                jobs=jobs_record(labels=["ubuntu-24.04"]),
                job_id="evidence-attestation-review-only",
                job_name="Evidence attestation (review-only)",
                run_exit=1,
            ),
        )

        # --- facts a producer is handed --------------------------------------
        handwritten = tmp / "handwritten.json"
        handwritten.write_text(
            json.dumps({"runner_kind": "fresh_ci_container", "derived_from": "a-note"}),
            encoding="utf-8",
        )
        expect_refusal(
            "a facts file no readback produced is refused",
            lambda: run_readback.load_facts(handwritten),
        )
        good_facts = tmp / "facts.json"
        good_facts.write_text(json.dumps(facts), encoding="utf-8")
        loaded = run_readback.load_facts(good_facts)
        check("a readback facts file loads", loaded["run_id"] == "4242")

        # --- ADV-680-R0-4: a protected claim is read back, not typed ----------
        #
        # `derived_from` is a string, so a file that carries it is a file that
        # copied it. The review demonstrated the consequence: a hand-written facts
        # file claiming `fresh_ci_container` produced the protected trust class.
        # A protected claim now has to be re-read from the run API, and the re-read
        # has to agree field by field.
        asserted = tmp / "asserted-protected.json"
        asserted.write_text(json.dumps(protected), encoding="utf-8")
        expect_refusal(
            "a protected facts file with no re-read of the run is refused",
            lambda: run_readback.load_facts(asserted),
        )

        revalidating_gh = fake_gh(
            tmp,
            run=run_record(event="pull_request_target", head_sha=PROTECTED_HEAD),
            jobs=jobs_record(
                labels=["ubuntu-24.04"], name="Evidence attestation (protected)"
            ),
        )
        reloaded = run_readback.load_facts(
            asserted,
            revalidate_with=lambda payload: run_readback.revalidate(
                payload, gh_bin=str(revalidating_gh)
            ),
        )
        check(
            "a protected facts file the run still confirms loads",
            reloaded["runner_kind"] == "fresh_ci_container",
            reloaded["runner_kind"],
        )

        # Every field the facts claim is compared with the run, so a file that
        # edited one of them - a hosted runner label, the protected workflow flag,
        # the job - is refused by the field it changed.
        for field, value in (
            ("github_hosted_runner", False),
            ("protected_workflow", False),
            ("runner_name", "someones-laptop"),
            ("run_attempt", 2),
            ("protected_ref_sha", MERGE),
            ("protected_checkout", False),
            ("protected_event", False),
            ("protected_ref", "refs/heads/facetheory/r3-3b-attested-adoption-20261209"),
        ):
            forged = dict(protected, **{field: value})
            forged_path = tmp / f"forged-{field}.json"
            forged_path.write_text(json.dumps(forged), encoding="utf-8")
            expect_refusal(
                f"a protected facts file that rewrites {field} is refused",
                lambda forged_path=forged_path: run_readback.load_facts(
                    forged_path,
                    revalidate_with=lambda payload: run_readback.revalidate(
                        payload, gh_bin=str(revalidating_gh)
                    ),
                ),
            )

        problems = run_readback.revalidate(
            dict(protected, runner_name="someones-laptop"), gh_bin=str(revalidating_gh)
        )
        check(
            "the re-read names the field that disagreed",
            any("run-facts-forged" in item and "runner_name" in item for item in problems),
            str(problems),
        )
        unreadable = run_readback.revalidate(
            protected, gh_bin=str(tmp / "absent-gh")
        )
        check(
            "a re-read that cannot read the run refuses instead of passing",
            any("run-facts-unrevalidated" in item for item in unreadable),
            str(unreadable),
        )

        # --- the claim decision ----------------------------------------------
        kind, trust, problems = run_readback.resolve_claim(None, None)
        check("without facts the kind is local", kind == "isolated_local_container" and not problems)
        check("without facts the trust class is local", trust == "isolated_local")

        kind, trust, problems = run_readback.resolve_claim(None, "fresh_ci_container")
        check(
            "a protected kind claimed without facts is refused as unproven",
            any("runner-kind-unproven" in item for item in problems),
            str(problems),
        )

        kind, trust, problems = run_readback.resolve_claim(facts, "fresh_ci_container")
        check(
            "a protected kind claimed against local facts is refused as forged",
            any("runner-kind-forged" in item for item in problems),
            str(problems),
        )

        kind, trust, problems = run_readback.resolve_claim(protected, "isolated_local_container")
        check(
            "a local kind claimed against fresh facts is refused as forged",
            any("runner-kind-forged" in item for item in problems),
            str(problems),
        )

        kind, trust, problems = run_readback.resolve_claim(protected, "fresh_ci_container")
        check(
            "a claim that agrees with the facts is accepted",
            not problems and kind == "fresh_ci_container" and trust == "protected_attestation_workflow",
            f"{kind} {trust} {problems}",
        )

        kind, trust, problems = run_readback.resolve_claim(
            {**protected, "protected_workflow": False}, None
        )
        check(
            "the protected trust class needs the protected workflow fact, not just a hosted runner",
            trust == "isolated_local",
            trust,
        )

    if failures:
        print("runner-kind: FAIL", file=sys.stderr)
        for failure in failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    print(f"runner-kind: PASS ({checks} controls)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
