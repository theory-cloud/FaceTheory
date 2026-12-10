#!/usr/bin/env bash
# Purpose: verify the FaceTheory isolated-execution / protected-attestation lane.
#
# Runs the lane's own controls offline: the contract implementation, the
# fail-closed consumer, the execution isolation (including the enforced
# `network_egress: none` containment the plan really executes in) and the
# split-root verifier.
# Nothing here reads the network, a cloud API or a home-directory credential; the
# lane's protected producer (which reads a run back from the run API) is not
# enabled in this tree, and the consumer refuses that trust class for exactly
# that reason.
#
# Exit codes: 0 PASS, 1 FAIL, 2 BLOCKED (a required tool could not run).
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if ! command -v python3 >/dev/null 2>&1; then
  echo "attestation: BLOCKED (python3 is required for the attestation controls)" >&2
  exit 2
fi

suites=(
  "scripts/gov-attestation/test_attestation.py"
  "scripts/gov-attestation/test_consumer.py"
  "scripts/gov-attestation/test_isolation.py"
  "scripts/gov-attestation/test_split_root.py"
  # The runner kind comes from the run API, and a claim that disagrees with it
  # is refused. This suite is where the forged-label control lives.
  "scripts/gov-attestation/test_runner_kind.py"
  # The protected producer: one work tree, a candidate named by commit id, a
  # bounded cleanup, and the pinned-change and producer-presence controls.
  "scripts/gov-attestation/test_protected_lane.py"
)

for suite in "${suites[@]}"; do
  if ! PYTHONDONTWRITEBYTECODE=1 python3 "${suite}" >/dev/null 2>&1; then
    echo "attestation: FAIL (${suite})" >&2
    PYTHONDONTWRITEBYTECODE=1 python3 "${suite}" 2>&1 | tail -n 40 >&2 || true
    exit 1
  fi
done

# The encoded policy must accept exactly the tracked plan, and the encoded
# containment profile must pin the image it runs in and name a mode the lane can
# actually enforce. A plan the policy does not cover, a policy the plan outgrows, a
# schema that changed without the policy changing, or a profile that asks for a mode
# nothing enforces, all fail loudly here.
if ! PYTHONDONTWRITEBYTECODE=1 python3 - <<'PY'
import sys
from pathlib import Path

sys.path.insert(0, "scripts/gov-attestation")
import attestation
import isolation

policy = attestation.load_policy()
attestation.load_schema(policy=policy)
plan = isolation.load_plan(Path("scripts/gov-attestation/plan/review-only.json"))
profile = isolation.load_containment_profile()
if profile.network_egress not in isolation.ENFORCED_EGRESS_MODES:
    raise SystemExit(
        f"attestation: FAIL (the containment profile asks for {profile.network_egress!r}, "
        "which this lane does not enforce)"
    )
if not profile.image_reference.endswith("@" + profile.image_digest):
    raise SystemExit("attestation: FAIL (the containment image is not pinned by digest)")
for command in plan["commands"]:
    target = Path(command["argv"][1]) if len(command["argv"]) > 1 else Path(command["argv"][0])
    if not target.is_file():
        raise SystemExit(f"attestation: FAIL (the plan runs {target}, which is not tracked)")
print(
    "attestation: plan "
    + plan["id"]
    + " covers "
    + ", ".join(sorted({command["gate"] for command in plan["commands"]}))
    + "; containment "
    + profile.id
    + " enforces network_egress="
    + profile.network_egress
    + " in "
    + profile.image_reference
)
PY
then
  echo "attestation: FAIL (the encoded policy, the tracked plan or the containment profile is not consistent)" >&2
  exit 1
fi

# The producer the policy names has to be a producer that exists. This was the
# decisive blocker for the phase that preceded this one: the consumer re-derived
# the protected trust class from a run of a job no tree declared, so the class was
# unreachable no matter what a candidate did. Naming it here means the next such
# gap fails at the controls instead of at review time.
if ! PYTHONDONTWRITEBYTECODE=1 python3 - <<'PY'
import sys

sys.path.insert(0, "scripts/gov-attestation")
import attestation
import consumer

policy = attestation.load_policy()
path, _, job = policy.protected_verifier_workflow.partition("#")
problems = consumer.protected_workflow_errors(policy.protected_verifier_workflow, __import__("pathlib").Path("."))
if problems:
    raise SystemExit("attestation: FAIL (" + "; ".join(problems) + ")")
print(f"attestation: the encoded policy names {path}#{job}, which this tree declares")
PY
then
  echo "attestation: FAIL (the encoded policy names a protected producer this tree does not declare)" >&2
  exit 1
fi

# No lane may check the candidate out. The protected lane has exactly one work
# tree, and this backstop reads the *executable* lines of every lane script with
# the same predicate the controls use - so a comment, a docstring or a job-summary
# sentence that says a worktree is not used is not mistaken for one that is.
if ! PYTHONDONTWRITEBYTECODE=1 python3 - <<'PY'
import sys
from pathlib import Path

sys.path.insert(0, "scripts/gov-attestation")
from test_protected_lane import executable_lines, worktree_static_violations

problems = []
for lane in sorted(Path("scripts/gov-attestation").glob("*.sh")):
    code = "\n".join(executable_lines(lane))
    found = worktree_static_violations(code)
    if found:
        problems.append(f"{lane}: {', '.join(found)}")
if problems:
    raise SystemExit(
        "attestation: FAIL (a lane script checks the candidate out: " + "; ".join(problems) + ")"
    )
print("attestation: no lane script adds a worktree, a clone, a recursive removal or a candidate root")
PY
then
  echo "attestation: FAIL (a lane script violates the one-work-tree rule)" >&2
  exit 1
fi

echo "attestation: PASS (contract, consumer, isolation, split-root, runner-kind and protected-producer controls; review-only and protected lanes)"
