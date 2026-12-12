#!/usr/bin/env bash
# Purpose: fail closed when pages.yml runs its deploy-tag provenance verifier
# before any checkout has provided that verifier, or from an unverified tree.
#
# Finding FAC-FACE532-1 (round 1 of the FACESEC45-M1 release-trust milestone):
# the provenance guard `scripts/verify-pages-deploy-tag.sh` executed before this
# build job's first checkout, so on a fresh runner the script did not exist and
# the ordinary authorized Pages deploy failed before the build. Required CI
# never runs pages.yml, so a green pull request could not catch it — which is
# why this is a static workspace-order check, not a CI-exercised runtime.
#
# Invariants enforced on the pages.yml `build` job, in step order:
#   A. the step that runs the provenance verifier is preceded by a checkout step
#      that sources the verifier from a protected, constant branch ref — never
#      the unverified run/tag tree (github.sha), never an event/input-derived
#      ref — into a subdirectory whose path prefixes the verifier invocation;
#   B. the verifier is invoked from that checked-out subdirectory, never from a
#      bare repo-root path (which would run an unverified tree's own verifier);
#   C. a later checkout supplies the immutable run SHA (github.sha) as the build
#      tree, so the graded site is exactly the verified run ref;
#   D. exactly one dispatch-ref provenance step runs on workflow_dispatch and
#      invokes scripts/verify-pages-dispatch-ref.sh from the same trusted
#      subdirectory, before the run-SHA build checkout, so a bare dispatch can
#      never publish an arbitrary branch head validated against an unrelated
#      release tag;
#   E. that dispatch-ref step keeps its `github.event_name == 'workflow_dispatch'`
#      gate; a step that runs on every event would break push deploys.
set -euo pipefail

repo_root="${REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

python3 - "${repo_root}" <<'PY'
import re
import sys
from pathlib import Path

repo_root = Path(sys.argv[1])
workflow_path = repo_root / ".github/workflows/pages.yml"
verifier_name = "verify-pages-deploy-tag.sh"
errors = []

if not workflow_path.is_file():
    print(f"pages-workflow-order: FAIL (missing {workflow_path})")
    sys.exit(1)

lines = workflow_path.read_text(encoding="utf-8").splitlines()

job_start = None
for index, line in enumerate(lines):
    if line == "  build:":
        job_start = index
        break
if job_start is None:
    print("pages-workflow-order: FAIL (pages.yml has no build job)")
    sys.exit(1)

job_header_re = re.compile(r"^  [A-Za-z0-9_-]+:$")
job_end = len(lines)
for index in range(job_start + 1, len(lines)):
    if job_header_re.match(lines[index]):
        job_end = index
        break
job = lines[job_start:job_end]

steps = []
current = None
for line in job:
    if re.match(r"^      - ", line):
        if current is not None:
            steps.append(current)
        current = [line]
    elif current is not None:
        current.append(line)
if current is not None:
    steps.append(current)
step_texts = ["\n".join(step) for step in steps]

checkout_re = re.compile(r"^\s+uses:\s*actions/checkout@", re.MULTILINE)


def field(text, name):
    match = re.search(rf"^          {re.escape(name)}:\s*(.*\S)\s*$", text, re.MULTILINE)
    return match.group(1).strip() if match else None


# The branches this repository protects. A verifier sourced from anything else
# -- including a constant but unprotected feature branch -- is candidate content.
PROTECTED_REF_REFS = ("refs/heads/main", "refs/heads/premain", "refs/heads/staging")

verify_indexes = [i for i, text in enumerate(step_texts) if verifier_name in text]
verify_index = verify_indexes[0] if len(verify_indexes) == 1 else None
if len(verify_indexes) != 1:
    errors.append(
        f"expected exactly one step invoking {verifier_name}; found {len(verify_indexes)}"
    )

if verify_index is not None:
    verify_text = step_texts[verify_index]

    # B. never a bare repo-root invocation of the verifier.
    if re.search(rf"(?<![\w./-])scripts/{re.escape(verifier_name)}", verify_text):
        errors.append(
            "provenance verifier must not be invoked from the repo root "
            "(that executes the unverified run tree's own copy)"
        )

    # A. a preceding checkout sources the verifier from a protected ref, by name.
    # "Constant, not event-derived" is not the same claim as "protected": a
    # feature branch is constant too, and a candidate can write one. So the ref
    # must be one of the branches the repository treats as protected, listed
    # here rather than pattern-matched.
    trusted_predecessor = None
    for i in range(verify_index):
        text = step_texts[i]
        if not checkout_re.search(text):
            continue
        ref = field(text, "ref")
        path = field(text, "path")
        persist = field(text, "persist-credentials")
        if not ref or ref not in PROTECTED_REF_REFS:
            continue
        if not path or path in {".", "./"}:
            continue
        if persist != "false":
            continue
        if f"{path.rstrip('/')}/scripts/{verifier_name}" not in verify_text:
            continue
        trusted_predecessor = (ref, path)
        break
    if trusted_predecessor is None:
        errors.append(
            "provenance verifier has no preceding checkout sourcing it from a "
            f"protected branch ref ({', '.join(PROTECTED_REF_REFS)}) into the path "
            "it invokes; a constant but unprotected branch is candidate content"
        )

    # C. a later checkout supplies the immutable run SHA as the build tree.
    later_run_sha = False
    for i in range(verify_index + 1, len(step_texts)):
        text = step_texts[i]
        if not checkout_re.search(text):
            continue
        ref = field(text, "ref")
        if ref is not None and "${{ github.sha }}" in ref:
            later_run_sha = True
            break
    if not later_run_sha:
        errors.append(
            "no checkout after the verification supplies the immutable run SHA "
            "(${{ github.sha }}) as the build tree"
        )

# D/E. The dispatch-ref gate: one trusted-subdirectory invocation, gated on
# workflow_dispatch, running before the run-SHA build checkout.
dispatch_name = "verify-pages-dispatch-ref.sh"
dispatch_indexes = [
    i for i, text in enumerate(step_texts) if dispatch_name in text
]
if len(dispatch_indexes) != 1:
    errors.append(
        f"expected exactly one step invoking {dispatch_name}; "
        f"found {len(dispatch_indexes)}"
    )
else:
    dispatch_index = dispatch_indexes[0]
    dispatch_text = step_texts[dispatch_index]

    if re.search(rf"(?<![\w./-])scripts/{re.escape(dispatch_name)}", dispatch_text):
        errors.append(
            "dispatch-ref verifier must not be invoked from the repo root "
            "(that executes the unverified run tree's own copy)"
        )

    if "github.event_name == 'workflow_dispatch'" not in dispatch_text:
        errors.append(
            "dispatch-ref verifier must stay gated on "
            "github.event_name == 'workflow_dispatch'"
        )

    trusted_dispatch_predecessor = None
    for i in range(dispatch_index):
        text = step_texts[i]
        if not checkout_re.search(text):
            continue
        ref = field(text, "ref")
        path = field(text, "path")
        persist = field(text, "persist-credentials")
        if not ref or ref not in PROTECTED_REF_REFS:
            continue
        if not path or path in {".", "./"}:
            continue
        if persist != "false":
            continue
        if f"{path.rstrip('/')}/scripts/{dispatch_name}" not in dispatch_text:
            continue
        trusted_dispatch_predecessor = (ref, path)
        break
    if trusted_dispatch_predecessor is None:
        errors.append(
            "dispatch-ref verifier has no preceding checkout sourcing it from a "
            "constant protected branch ref into the path it invokes"
        )

    run_sha_indexes = [
        i
        for i in range(dispatch_index + 1, len(step_texts))
        if checkout_re.search(step_texts[i])
        and "${{ github.sha }}" in (field(step_texts[i], "ref") or "")
    ]
    if not run_sha_indexes:
        errors.append(
            "dispatch-ref verifier must run before the immutable run SHA "
            "(${{ github.sha }}) build checkout"
        )

if errors:
    print("pages-workflow-order: FAIL")
    for error in errors:
        print(f"- {error}")
    sys.exit(1)
print("pages-workflow-order: PASS")
PY
