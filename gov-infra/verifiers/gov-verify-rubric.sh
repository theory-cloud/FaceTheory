#!/usr/bin/env bash
# FaceTheory gov-infra Rubric Verifier (Single Entrypoint)
# Applied from namespace-managed govern lifecycle profile:
# theorycloud_governance_profile.v0.1 / software_repo_gov_infra
#
# Usage from repository root:
#   bash gov-infra/verifiers/gov-verify-rubric.sh
#
# Exit codes:
#   0 - All rubric items PASS
#   1 - One or more rubric items FAIL or BLOCKED
#   2 - Script error (missing dependencies, invalid config, etc.)
#
# Provenance note: git_head is emitted only when this repository is the resolved
# Git worktree root and HEAD is a 40-hex SHA-1 object ID. It is omitted when
# git/the intended Git tree is unavailable and in SHA-256 object-format
# repositories, whose longer object IDs are not yet in the schema.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
GOV_INFRA="${REPO_ROOT}/gov-infra"
PLANNING_DIR="${GOV_INFRA}/planning"
EVIDENCE_DIR="${GOV_INFRA}/evidence"
REPORT_PATH="${EVIDENCE_DIR}/gov-rubric-report.json"
REPORT_SCHEMA_URI="theorymcp://namespaces/theorycloud/governance-profiles/theorycloud_governance_profile.v0.1/schemas/gov_rubric_report.v1"
REPORT_SCHEMA_VERSION="gov_rubric_report.v1"

cd "${REPO_ROOT}"
mkdir -p "${EVIDENCE_DIR}"

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  printf '%s' "${s}"
}

repo_relative_path() {
  local path="$1"
  if [[ "${path}" == "${REPO_ROOT}/"* ]]; then
    printf '%s' "${path#"${REPO_ROOT}/"}"
  else
    printf '%s' "${path}"
  fi
}

read_pack_field() {
  local field="$1"
  python3 - "${GOV_INFRA}/pack.json" "${field}" <<'PY'
import json
import sys
from pathlib import Path
path = Path(sys.argv[1])
field = sys.argv[2]
try:
    data = json.loads(path.read_text(encoding="utf-8"))
except Exception:
    print("unknown")
    raise SystemExit(0)
print(str(data.get(field, "unknown")))
PY
}

require_cmd_or_blocked() {
  local name="$1"
  if ! command -v "${name}" >/dev/null 2>&1; then
    echo "BLOCKED: missing required tool: ${name}" >&2
    return 2
  fi
}

require_intended_git_worktree_or_blocked() {
  require_cmd_or_blocked git || return $?

  local git_toplevel
  # `safe.directory` so a root run over a checkout it does not own gets an answer
  # instead of git's "dubious ownership" refusal.
  git_toplevel="$(git -c safe.directory="${REPO_ROOT}" -C "${REPO_ROOT}" rev-parse --show-toplevel 2>/dev/null || true)"
  if [[ -z "${git_toplevel}" || "${git_toplevel}" != "${REPO_ROOT}" ]]; then
    echo "BLOCKED: repository root is not the intended Git worktree root" >&2
    return 2
  fi
}

file_sha256() {
  local file_path="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${file_path}" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "${file_path}" | awk '{print $1}'
  else
    echo "BLOCKED: missing sha256sum/shasum" >&2
    return 2
  fi
}

ensure_ts_deps_installed() {
  require_cmd_or_blocked node || return $?
  require_cmd_or_blocked npm || return $?
  [[ -f ts/package.json ]] || { echo "FAIL: missing ts/package.json" >&2; return 1; }
  [[ -f ts/package-lock.json ]] || { echo "FAIL: missing ts/package-lock.json" >&2; return 1; }

  local lock_hash stamp
  lock_hash="$(file_sha256 ts/package-lock.json)" || return $?
  stamp="ts/node_modules/.gov-ts-deps.sha256"
  if [[ -d ts/node_modules && -f "${stamp}" ]] && grep -Fxq "${lock_hash}" "${stamp}" 2>/dev/null; then
    echo "TypeScript dependencies already match ts/package-lock.json"
    return 0
  fi

  echo "Installing TypeScript dependencies from ts/package-lock.json"
  (cd ts && npm ci --no-audit --no-fund --ignore-scripts)
  printf '%s\n' "${lock_hash}" > "${stamp}"
}

run_with_pinned_go_toolchain() {
  local pin
  pin="$(tr -d '[:space:]' < .go-version)"
  GOTOOLCHAIN="go${pin}" "$@"
}

check_actions_pinned_to_sha() {
  require_cmd_or_blocked python3 || return $?
  python3 <<'PY'
from pathlib import Path
import re
import sys

failures = []
workflow_dir = Path(".github/workflows")
if not workflow_dir.is_dir():
    print("FAIL: missing .github/workflows")
    sys.exit(1)

uses_re = re.compile(r"^\s*uses:\s*([^\s#]+)")
sha_re = re.compile(r"^[0-9a-f]{40}$")
for path in sorted(workflow_dir.glob("*.y*ml")):
    for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        match = uses_re.match(line)
        if not match:
            continue
        value = match.group(1).strip().strip('"\'')
        if value.startswith("./"):
            continue
        if value.startswith("docker://"):
            failures.append(f"{path}:{lineno}: docker action is not pinned to a git SHA: {value}")
            continue
        if "@" not in value:
            failures.append(f"{path}:{lineno}: action missing @ref: {value}")
            continue
        ref = value.rsplit("@", 1)[1]
        if not sha_re.fullmatch(ref):
            failures.append(f"{path}:{lineno}: action ref must be a 40-character SHA, got {ref!r}")

if failures:
    print("FAIL: workflow action pinning drift")
    for failure in failures:
        print(f"- {failure}")
    sys.exit(1)

print("workflow-action-pins: PASS")
PY
}

validate_profile_descriptor() {
  require_cmd_or_blocked python3 || return $?
  python3 <<'PY'
import json
import re
import subprocess
import sys
from pathlib import Path

required_planning = [
    "gov-infra/planning/facetheory-threat-model.md",
    "gov-infra/planning/facetheory-controls-matrix.md",
    "gov-infra/planning/facetheory-10of10-rubric.md",
    "gov-infra/planning/facetheory-10of10-roadmap.md",
    "gov-infra/planning/facetheory-evidence-plan.md",
    "gov-infra/planning/facetheory-ai-drift-recovery.md",
    "gov-infra/planning/facetheory-supply-chain-allowlist.txt",
]
required_files = [
    "gov-infra/README.md",
    "gov-infra/AGENTS.md",
    "gov-infra/pack.json",
    "gov-infra/prompts/README.md",
    "gov-infra/governance-profile.json",
    "gov-infra/verifiers/gov-verify-rubric.sh",
    *required_planning,
]
missing = [path for path in required_files if not Path(path).is_file()]
if missing:
    print("FAIL: missing governed artifacts")
    for path in missing:
        print(f"- {path}")
    sys.exit(1)

profile = json.loads(Path("gov-infra/governance-profile.json").read_text(encoding="utf-8"))
if profile.get("contract_id") != "theorycloud_governance_profile.v0.1":
    raise SystemExit("FAIL: descriptor contract_id mismatch")
if profile.get("profile_id") != "software_repo_gov_infra":
    raise SystemExit("FAIL: descriptor profile_id mismatch")
gov = profile.get("gov_infra") or {}
for key, value in {
    "verifier_entrypoint": "gov-infra/verifiers/gov-verify-rubric.sh",
    "evidence_path": "gov-infra/evidence/",
    "report_path": "gov-infra/evidence/gov-rubric-report.json",
}.items():
    if gov.get(key) != value:
        raise SystemExit(f"FAIL: descriptor {key} must be {value!r}, got {gov.get(key)!r}")

g3 = ((profile.get("invariants") or {}).get("G3") or {})
for key in ("verifier_entrypoint", "evidence_path", "report_path"):
    if not g3.get(key):
        raise SystemExit(f"FAIL: descriptor invariant G3 missing {key}")

# The rubric command contract is parsed, not grepped: the recorded command plan,
# the Makefile recipe, the evidence job's condition and the provenance of the
# verifier that judges a candidate must equal the reviewed plan, so a substituted
# make target, a no-op recipe, a disabling conjunct or a candidate-controlled
# verifier is refused by name. One implementation serves this verifier and
# scripts/verify-ci-rubric-enforced.sh, and its own self-test proves each pin
# refuses its substitution instead of passing for the wrong reason.
subprocess.run([sys.executable, "scripts/check-rubric-contract.py", "guard"], check=True)
subprocess.run([sys.executable, "scripts/check-rubric-contract.py", "self-test"], check=True)

ci = Path(".github/workflows/ci.yml").read_text(encoding="utf-8")
# An item passes when its result sits in a locally produced, input-bound evidence
# record that CI verifies. CI therefore runs the verify entry point; it does not
# execute the rubric, and it uploads nothing.
if "scripts/evidence/verify-all.sh" not in ci and "scripts/evidence/verify.sh" not in ci:
    raise SystemExit(
        "FAIL: the CI rubric job must verify the evidence record "
        "(scripts/evidence/verify-all.sh or scripts/evidence/verify.sh)"
    )
if "bash gov-infra/verifiers/gov-verify-rubric.sh" in ci:
    raise SystemExit(
        "FAIL: CI must not execute the rubric; record it locally and verify the record"
    )
if "actions/upload-artifact@" in ci:
    raise SystemExit("FAIL: the verify job must upload no artifact")

print("profile-descriptor: PASS")
print("no-recursion: PASS")
print("scaffold-inventory: PASS")
PY
}

check_gov_docs() {
  require_cmd_or_blocked python3 || return $?
  python3 <<'PY'
from pathlib import Path
import subprocess
import sys

failures = []
checks = {
    "gov-infra/README.md": [
        "repo-local, executable governance surface",
        "guide-only documentation is never treated as CI proof",
        "Signing is retired",
    ],
    "gov-infra/prompts/README.md": [
        "does not vendor",
        "govern_lifecycle_turn",
        "bc41187efb6f5b3c3bfb4d9295836d4e071941d7",
    ],
}
for path, needles in checks.items():
    file_path = Path(path)
    if not file_path.is_file():
        failures.append(f"missing {path}")
        continue
    text = file_path.read_text(encoding="utf-8")
    for needle in needles:
        if needle not in text:
            failures.append(f"{path}: missing {needle!r}")

# TACTICAL (replaced-by-wave): materialization fidelity, see factory docs/049
# AGENTS.md and GEMINI.md are materialized content, not tracked state. A CI
# checkout contains only tracked files, so on-disk-existence assertions on
# materialized paths are not merge-order independent: an untracked gitignored
# AGENTS.md is always absent in CI post-untrack, and a locally materialized
# GEMINI.md is always present locally. The rules below keep the committed-state
# decisions while passing in either state:
# - AGENTS.md: PASS when it exists on disk (local materialization or pre-untrack
#   tracked state; content claims are then verified) OR a .gitignore rule covers
#   it. FAIL only when neither holds.
# - GEMINI.md: PASS when absent on disk (CI / not materialized) OR present only
#   as untracked, gitignored materialization. FAIL when tracked, or present
#   without a .gitignore rule covering it.
gitignore_lines = [
    line.strip()
    for line in Path(".gitignore").read_text(encoding="utf-8").splitlines()
]

def gitignore_covers(name):
    return name in gitignore_lines or f"/{name}" in gitignore_lines

def git_tracked(name):
    return (
        subprocess.run(
            ["git", "ls-files", "--error-unmatch", "--", name],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ).returncode
        == 0
    )

agents_md = Path("AGENTS.md")
agents_md_needles = [
    "GEMINI.md is intentionally absent",
    "theorycloud_governance_profile.v0.1",
    "software_repo_gov_infra",
]
if agents_md.is_file():
    text = agents_md.read_text(encoding="utf-8")
    for needle in agents_md_needles:
        if needle not in text:
            failures.append(f"AGENTS.md: missing {needle!r}")
elif not gitignore_covers("AGENTS.md"):
    failures.append("missing AGENTS.md and no .gitignore rule covers AGENTS.md")
else:
    print(
        "SKIP (replaced-by-wave): AGENTS.md materialized/absent in CI; "
        "content claims pending relocation to a tracked gov-infra surface"
    )

gemini_md = Path("GEMINI.md")
if git_tracked("GEMINI.md"):
    failures.append("GEMINI.md must remain untracked; the absence from tracked state is the documented decision")
elif gemini_md.exists() and not gitignore_covers("GEMINI.md"):
    failures.append("GEMINI.md present on disk without a .gitignore rule covering it")
if "GEMINI.md" not in Path(".gitignore").read_text(encoding="utf-8"):
    failures.append(".gitignore must continue to ignore local GEMINI.md materialization")

for path in [Path("gov-infra/governance-profile.json"), Path("AGENTS.md")]:
    if path.is_file():
        text = path.read_text(encoding="utf-8").lower()
        if "mcp replaces repo-local ci" in text or "gov-infra retired" in text:
            failures.append(f"{path}: contains forbidden retirement/replacement claim")

if failures:
    print("FAIL: docs/profile consistency drift")
    for failure in failures:
        print(f"- {failure}")
    sys.exit(1)

print("docs-profile: PASS")
print("gemini-absence: PASS")
PY
}

check_infra_snapshot_templates() {
  local started_at=${SECONDS}
  require_cmd_or_blocked make || return $?
  require_cmd_or_blocked node || return $?
  require_cmd_or_blocked npm || return $?

  echo "infra-synth-snapshots: running"
  if ! make infra-snapshot-test; then
    echo "infra-synth-snapshots: FAIL ($((SECONDS - started_at))s)" >&2
    echo "Remediation: run make ts-build, then npm run test:update in each affected infra package and commit the regenerated snapshots." >&2
    return 1
  fi
  echo "infra-synth-snapshots: PASS ($((SECONDS - started_at))s)"
}

# --- Evidence composition ---
#
# Four rubric items used to re-execute commands that the evidence record already
# proves at both Node floors, so one staging change ran the TypeScript suite and
# the pack three times each. A recorded proof that still applies to this exact
# tree is now verified instead of re-executed; when no record applies (a bare
# rubric run before collection, or a changed floor) the item runs its real
# command exactly as before, so nothing is skipped and nothing is weakened.
compose_recorded_gate() {
  local gate="$1"
  shift
  local profile
  for profile in "$@"; do
    if ! bash scripts/evidence/verify-gate.sh --gate "${gate}" --profile "${profile}" >/dev/null 2>&1; then
      return 1
    fi
  done
  echo "${gate}: PASS (composed from the recorded proofs for profiles: $*)"
  return 0
}

# --- Rubric verifier functions ---

gov_check_quality() {
  # The TypeScript suite is the `ts` gate's command set, recorded at both Node
  # floors. Composing its record removes the duplicate that made the suite run
  # three times per change; the infra synth snapshots remain rubric-unique.
  if compose_recorded_gate ts floor-node22 floor-node24; then
    ensure_ts_deps_installed || return $?
  else
    ensure_ts_deps_installed || return $?
    make ts-typecheck
    make ts-lint
    make ts-test
  fi
  check_infra_snapshot_templates
}

gov_check_consistency() {
  require_intended_git_worktree_or_blocked || return $?
  require_cmd_or_blocked python3 || return $?
  # Version alignment is not re-checked here: it is the fast `Version alignment`
  # context on every pull request, so a second copy in the rubric only adds a
  # redundant execution to the same change.
  run_with_pinned_go_toolchain scripts/verify-go-version-pin.sh

  # The materialization rule is its own callable item: it distinguishes a real
  # violation (exit 1, FAIL) from git refusing to answer (exit 2, BLOCKED). The
  # inline version read every non-zero `git check-ignore` status as "not ignored",
  # so euid 0 over a host-owned checkout -- where git answers "dubious ownership"
  # with 128 -- failed the rubric as root for a reason that had nothing to do with
  # .gitignore, and told the reader to fix a rule that was already correct.
  #
  # Run through bash: governance scripts are not marked executable (gov-infra
  # AGENTS.md), so a plain invocation exits 126 -- BLOCKED rather than a verdict.
  bash scripts/verify-materialization-hygiene.sh --root "${REPO_ROOT}" || return $?
}

gov_check_completeness() {
  validate_profile_descriptor
}

gov_check_security() {
  require_cmd_or_blocked node || return $?
  require_cmd_or_blocked npm || return $?
  scripts/verify-npm-audit.sh
  # Both checks are commands of the `ts` gate and are recorded at both Node
  # floors; compose the record instead of running them a third time.
  if ! compose_recorded_gate ts floor-node22 floor-node24; then
    scripts/verify-node-engines-floor.sh
    scripts/verify-lambda-runtime-deprecations.sh
  fi
  scripts/verify-ci-install-hardening.sh
  scripts/verify-theorycloud-publish-install.sh
  check_actions_pinned_to_sha
}

gov_check_compliance() {
  require_cmd_or_blocked bash || return $?
  scripts/verify-ci-rubric-enforced.sh
  scripts/verify-ci-trigger-parity.sh
  # The release lane: every generated release pull request gets its required
  # release-branch context from the workflow alone, on the eligible code-owner
  # review event. --self-test proves the guard rejects a lane that stops
  # dispatching, loses the head binding, loses the review path for a base, is
  # given a write permission, or whose job can skip the review event.
  scripts/verify-release-pr-check-lane.sh --self-test
  scripts/test-ensure-release-branches.sh
  scripts/test-verify-release-draft-target.sh
  # The dispatch recovery path proves the version from the commit it releases
  # from, not from the workspace copy the build normalizes afterwards: a commit
  # recording a different version, no version, or a disagreeing channel manifest
  # is refused by name (THE-3894).
  scripts/test-verify-release-source-version.sh
  # The recovery lookup is a fact lookup: the merged Release Please PR is bound by
  # release-please's label and by the version its merge commit records, through the
  # REST pulls list, with no search-path call and no title read. The self-test
  # drives the shipped script against a stubbed gh whose search path answers
  # nothing while the REST list holds the merged PR, and runs the base lane's
  # title lookup on the same inputs as the control (THE-3892).
  scripts/test-release-recovery-pr.sh
  scripts/test-check-release-baseline-ready.sh
  scripts/test-resolve-release-source-ref.sh
  scripts/test-publish-draft-release-assets.sh
  scripts/test-verify-release-readiness.sh
  scripts/test-release-workflow-changelog-preservation.sh
  scripts/test-verify-npm-audit.sh
  scripts/test-verify-ci-install-hardening.sh
  scripts/test-verify-ci-trigger-parity.sh
  scripts/test-verify-theorycloud-publish-install.sh
  scripts/verify-release-python-isolation.sh
  scripts/test-verify-release-python-isolation.sh
  scripts/test-verify-pages-deploy-tag.sh
  scripts/verify-pages-workflow-order.sh
  scripts/test-verify-pages-workflow-order.sh
  scripts/verify-release-publish-binding.sh
  scripts/test-verify-release-publish-binding.sh
  # The container collector's isolation is encoded and refused, not assumed: the
  # argv carries the whole isolation set, an undeclared or contradictory egress
  # policy is refused, and the daemon's own view of the container it built is
  # read back before any gate command runs.
  bash scripts/test-collect-in-container-isolation.sh
  # The check-run reader that decides a generated release pull request is green.
  # Its controls drive the shipped script against a fake gh, so a conclusion that
  # certifies nothing, a same-named check from another app, a truncated listing or
  # an unreadable listing is red instead of green.
  bash scripts/test-sync-release-pr-checks.sh
  # One rubric item, callable on its own, that decides whether the TheoryCloud
  # materialized surfaces stay untracked and gitignored -- and that says BLOCKED
  # when git cannot answer instead of blaming .gitignore.
  bash scripts/verify-materialization-hygiene.sh --root "$(pwd)"
  bash scripts/test-verify-materialization-hygiene.sh
}

gov_check_maintainability() {
  require_cmd_or_blocked node || return $?
  require_cmd_or_blocked npm || return $?
  require_cmd_or_blocked tar || return $?
  # The pack is the `ts-pack` gate's command set, recorded at both Node floors.
  if compose_recorded_gate ts-pack floor-node22 floor-node24; then
    return 0
  fi
  scripts/verify-ts-pack.sh
}

gov_check_docs() {
  require_intended_git_worktree_or_blocked || return $?
  check_gov_docs
}

PASS_COUNT=0
FAIL_COUNT=0
BLOCKED_COUNT=0
PACK_VERSION="$(read_pack_field packVersion)"
PACK_DIGEST="$(read_pack_field packDigest)"
REPORT_TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
REPORT_GIT_HEAD=""
if command -v git >/dev/null 2>&1; then
  REPORT_GIT_HEAD_CANDIDATE="$(git rev-parse --verify HEAD 2>/dev/null || true)"
  REPORT_GIT_TOPLEVEL="$(git rev-parse --show-toplevel 2>/dev/null || true)"
  if [[ "${REPORT_GIT_TOPLEVEL}" == "${REPO_ROOT}" && "${REPORT_GIT_HEAD_CANDIDATE}" =~ ^[0-9a-fA-F]{40}$ ]]; then
    REPORT_GIT_HEAD="${REPORT_GIT_HEAD_CANDIDATE}"
  fi
fi
REPORT_GIT_HEAD_JSON=""
if [[ -n "${REPORT_GIT_HEAD}" ]]; then
  printf -v REPORT_GIT_HEAD_JSON '  "git_head": "%s",\n' "${REPORT_GIT_HEAD}"
fi
declare -a RESULTS=()

record_result() {
  local id="$1"
  local category="$2"
  local status="$3"
  local message="$4"
  local evidence_path="$5"
  local report_evidence_path
  report_evidence_path="$(repo_relative_path "${evidence_path}")"

  case "${status}" in
    PASS) ((PASS_COUNT++)) || true ;;
    FAIL) ((FAIL_COUNT++)) || true ;;
    BLOCKED) ((BLOCKED_COUNT++)) || true ;;
    *) echo "Internal error: invalid status ${status}" >&2; exit 2 ;;
  esac

  RESULTS+=("{\"id\":\"$(json_escape "${id}")\",\"category\":\"$(json_escape "${category}")\",\"status\":\"$(json_escape "${status}")\",\"message\":\"$(json_escape "${message}")\",\"evidencePath\":\"$(json_escape "${report_evidence_path}")\"}")
}

run_check() {
  local id="$1"
  local category="$2"
  local verifier="$3"
  local output_file="${EVIDENCE_DIR}/${id}-output.log"

  if ! declare -F "${verifier}" >/dev/null 2>&1; then
    {
      echo "Verifier: ${verifier}"
      echo "BLOCKED: verifier function is not defined"
    } > "${output_file}"
    record_result "${id}" "${category}" "BLOCKED" "Verifier ${verifier} is not defined" "${output_file}"
    return 0
  fi

  set +e
  (
    set -euo pipefail
    echo "Verifier: ${verifier}"
    echo "Repository: ${REPO_ROOT}"
    echo "Rubric ID: ${id}"
    echo
    "${verifier}"
  ) > "${output_file}" 2>&1
  local ec=$?
  set -e

  if [[ ${ec} -eq 0 ]]; then
    record_result "${id}" "${category}" "PASS" "${verifier} succeeded" "${output_file}"
  elif [[ ${ec} -eq 2 || ${ec} -eq 126 || ${ec} -eq 127 ]]; then
    record_result "${id}" "${category}" "BLOCKED" "${verifier} blocked with exit code ${ec}" "${output_file}"
  else
    record_result "${id}" "${category}" "FAIL" "${verifier} failed with exit code ${ec}" "${output_file}"
  fi
}

write_report() {
  local status="PASS"
  if [[ ${FAIL_COUNT} -gt 0 ]]; then
    status="FAIL"
  elif [[ ${BLOCKED_COUNT} -gt 0 ]]; then
    status="BLOCKED"
  fi

  {
    printf '{\n'
    printf '  "$schema": "%s",\n' "$(json_escape "${REPORT_SCHEMA_URI}")"
    printf '  "schemaVersion": "%s",\n' "$(json_escape "${REPORT_SCHEMA_VERSION}")"
    printf '  "timestamp": "%s",\n' "$(json_escape "${REPORT_TIMESTAMP}")"
    printf '%s' "${REPORT_GIT_HEAD_JSON}"
    printf '  "pack": {"version": "%s", "digest": "%s"},\n' "$(json_escape "${PACK_VERSION}")" "$(json_escape "${PACK_DIGEST}")"
    printf '  "project": {"name": "FaceTheory", "slug": "facetheory"},\n'
    printf '  "summary": {"status": "%s", "pass": %d, "fail": %d, "blocked": %d},\n' "${status}" "${PASS_COUNT}" "${FAIL_COUNT}" "${BLOCKED_COUNT}"
    printf '  "results": [\n'
    local i
    for i in "${!RESULTS[@]}"; do
      if [[ ${i} -gt 0 ]]; then
        printf ',\n'
      fi
      printf '    %s' "${RESULTS[${i}]}"
    done
    printf '\n  ]\n'
    printf '}\n'
  } > "${REPORT_PATH}"
}

validate_gov_rubric_report_v1() {
  require_cmd_or_blocked python3 || return $?
  python3 - "${REPORT_PATH}" "${REPORT_SCHEMA_URI}" <<'PY'
import json
import os
import re
import sys
from pathlib import Path

report_path = Path(sys.argv[1])
schema_uri = sys.argv[2]
report = json.loads(report_path.read_text(encoding="utf-8"))
errors = []

required_top = {"$schema", "schemaVersion", "timestamp", "pack", "project", "summary", "results"}
allowed_top = required_top | {"git_head"}
allowed_result = {"id", "category", "status", "message", "evidencePath"}
allowed_categories = {
    "Quality", "Consistency", "Completeness", "Security", "Compliance", "Maintainability", "Docs"
}
expected_ids = ["QUA-1", "CON-1", "COM-1", "SEC-1", "CMP-1", "MAI-1", "DOC-1"]
if not required_top.issubset(report) or not set(report).issubset(allowed_top):
    errors.append(
        f"top-level keys must include {sorted(required_top)} and may include git_head; got {sorted(report)}"
    )
if report.get("$schema") != schema_uri:
    errors.append("$schema mismatch")
if report.get("schemaVersion") != "gov_rubric_report.v1":
    errors.append("schemaVersion must be gov_rubric_report.v1")
if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", str(report.get("timestamp", ""))):
    errors.append("timestamp must be UTC seconds precision")
if "git_head" in report and not re.fullmatch(r"[0-9a-fA-F]{40}", str(report["git_head"])):
    errors.append("git_head must be a 40-hex SHA-1 object ID when present")
pack = report.get("pack")
if not isinstance(pack, dict) or set(pack) != {"version", "digest"}:
    errors.append("pack must contain exactly version and digest")
project = report.get("project")
if project != {"name": "FaceTheory", "slug": "facetheory"}:
    errors.append("project must identify FaceTheory/facetheory")
summary = report.get("summary")
if not isinstance(summary, dict) or set(summary) != {"status", "pass", "fail", "blocked"}:
    errors.append("summary must contain exactly status/pass/fail/blocked")
results = report.get("results")
if not isinstance(results, list):
    errors.append("results must be a list")
else:
    ids = [result.get("id") for result in results if isinstance(result, dict)]
    if ids != expected_ids:
        errors.append(f"results IDs must be stable and ordered: {expected_ids}, got {ids}")
    counts = {"PASS": 0, "FAIL": 0, "BLOCKED": 0}
    for index, result in enumerate(results):
        if not isinstance(result, dict):
            errors.append(f"results[{index}] must be an object")
            continue
        if set(result) != allowed_result:
            errors.append(f"results[{index}] keys must be exactly {sorted(allowed_result)}")
        if result.get("category") not in allowed_categories:
            errors.append(f"results[{index}].category is invalid")
        status = result.get("status")
        if status not in counts:
            errors.append(f"results[{index}].status is invalid")
        else:
            counts[status] += 1
        evidence = result.get("evidencePath")
        if not isinstance(evidence, str) or not evidence.startswith("gov-infra/evidence/") or os.path.isabs(evidence):
            errors.append(f"results[{index}].evidencePath must be repo-relative under gov-infra/evidence/")
        elif not Path(evidence).is_file():
            errors.append(f"results[{index}].evidencePath does not exist: {evidence}")
    if isinstance(summary, dict):
        if summary.get("pass") != counts["PASS"]:
            errors.append("summary.pass count mismatch")
        if summary.get("fail") != counts["FAIL"]:
            errors.append("summary.fail count mismatch")
        if summary.get("blocked") != counts["BLOCKED"]:
            errors.append("summary.blocked count mismatch")
        expected_status = "FAIL" if counts["FAIL"] else "BLOCKED" if counts["BLOCKED"] else "PASS"
        if summary.get("status") != expected_status:
            errors.append("summary.status does not match result counts")

if errors:
    print("FAIL: gov_rubric_report.v1 validation failed", file=sys.stderr)
    for error in errors:
        print(f"- {error}", file=sys.stderr)
    sys.exit(1)
print("gov-rubric-report: schema-valid")
PY
}

rm -f "${REPORT_PATH}" "${EVIDENCE_DIR}/"*-output.log

run_check "QUA-1" "Quality" "gov_check_quality"
run_check "CON-1" "Consistency" "gov_check_consistency"
run_check "COM-1" "Completeness" "gov_check_completeness"
run_check "SEC-1" "Security" "gov_check_security"
run_check "CMP-1" "Compliance" "gov_check_compliance"
run_check "MAI-1" "Maintainability" "gov_check_maintainability"
run_check "DOC-1" "Docs" "gov_check_docs"

if ! grep -E '^infra-synth-snapshots: (PASS|FAIL)|^Remediation:' "${EVIDENCE_DIR}/QUA-1-output.log"; then
  echo "infra-synth-snapshots: NOT RUN (QUA-1 stopped before the snapshot gate)"
fi

write_report
validate_gov_rubric_report_v1

summary_status="$(python3 - "${REPORT_PATH}" <<'PY'
import json
import sys
from pathlib import Path
print(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))["summary"]["status"])
PY
)"

echo "gov-rubric: ${summary_status} (${REPORT_PATH})"

if [[ "${summary_status}" != "PASS" ]]; then
  exit 1
fi
