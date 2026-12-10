#!/usr/bin/env bash
# Purpose: run the FaceTheory review-only evidence lane end to end.
#
# The lane is deliberately explicit about what it can and cannot authorize:
#
#   * it executes the digest-bound control plan against the *committed* candidate
#     tree in a fresh isolated workspace, with an allowlisted environment;
#   * it emits a `theorycloud_execution_attestation.v0.1` document in the
#     `isolated_local` class, which the contract says is never merge-eligible;
#   * it then verifies that document with the fail-closed consumer in
#     `--require review-only` mode, so the lane is green only while it reports
#     `merge_eligible: false` truthfully.
#
# What it does not do: it does not attest a run it cannot read back, it does not
# claim the protected class, and it does not make anything merge-eligible. A
# merge-eligible attestation needs a protected-ref producer that reads the run,
# attempt, head, tree and artifact manifest back from the run API, and that
# producer is not enabled in this tree.
#
# Exit codes: 0 PASS (review-only), 1 FAIL, 2 BLOCKED (a required tool is absent).
set -euo pipefail

script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"

# TMPDIR, not RUNNER_TEMP: GitHub's runner temp directory lives under the runner
# home, and a workspace inside the host home cannot prove it kept the host home
# away from the executed command. TMPDIR is outside it on both macOS and Linux
# runners, and the producer refuses an inside-home root if someone points it back.
attestation_root="${FACETHEORY_ATTESTATION_ROOT:-${TMPDIR:-/tmp}/facetheory-attestation}"
bundle="${FACETHEORY_ATTESTATION_BUNDLE:-${attestation_root}/bundle}"
work_root="${FACETHEORY_ATTESTATION_WORKSPACE_ROOT:-${attestation_root}/work}"
plan="${FACETHEORY_ATTESTATION_PLAN:-scripts/gov-attestation/plan/review-only.json}"
repo="${FACETHEORY_ATTESTATION_REPO:-${script_root}}"
protected_ref="${FACETHEORY_ATTESTATION_PROTECTED_REF:-refs/heads/staging}"
runner_kind="${FACETHEORY_ATTESTATION_RUNNER_KIND:-}"
# The runner kind is not a label this lane may choose. It comes from facts the
# run API read back, and without those facts the producer will only ever name
# the local kind.
run_facts="${FACETHEORY_ATTESTATION_RUN_FACTS:-}"
run_attempt="${GITHUB_RUN_ATTEMPT:-1}"
source_ref="${FACETHEORY_ATTESTATION_REF:-}"
source_event="${FACETHEORY_ATTESTATION_EVENT:-}"
run_id="${GITHUB_RUN_ID:-}"
source_sha="${FACETHEORY_ATTESTATION_SOURCE_SHA:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --plan) plan="$2"; shift 2 ;;
    --bundle) bundle="$2"; shift 2 ;;
    --workspace-root) work_root="$2"; shift 2 ;;
    --repo) repo="$2"; shift 2 ;;
    --protected-ref) protected_ref="$2"; shift 2 ;;
    --runner-kind) runner_kind="$2"; shift 2 ;;
    --run-facts) run_facts="$2"; shift 2 ;;
    --run-attempt) run_attempt="$2"; shift 2 ;;
    --source-sha) source_sha="$2"; shift 2 ;;
    --ref) source_ref="$2"; shift 2 ;;
    --event) source_event="$2"; shift 2 ;;
    --run-id) run_id="$2"; shift 2 ;;
    *) echo "lane: FAIL (unknown argument $1)" >&2; exit 1 ;;
  esac
done

if ! command -v python3 >/dev/null 2>&1; then
  echo "lane: BLOCKED (python3 is required for the review-only evidence lane)" >&2
  exit 2
fi

fail() {
  echo "lane: FAIL ($1)" >&2
  exit 1
}

repo="$(cd "${repo}" && pwd -P)"

# The candidate head this evidence binds. CI names it explicitly because the job
# checks out the pull-request merge ref (as every job here does) while the
# evidence must bind the head commit the pull request proposes.
if [[ -z "${source_sha}" ]]; then
  source_sha="$(git -C "${repo}" rev-parse HEAD)"
fi
case "${source_sha}" in
  ????????????????????????????????????????) ;;
  *) fail "source-sha-invalid: --source-sha must be a 40-character commit id" ;;
esac
if ! git -C "${repo}" cat-file -e "${source_sha}^{commit}" 2>/dev/null; then
  fail "source-sha-unavailable: ${source_sha} is not in this checkout; the checkout must be deep enough to carry the candidate head commit (CI checks out with fetch-depth: 2, which brings the merge commit's parents)"
fi
head_sha="${source_sha}"
tree_sha="$(git -C "${repo}" rev-parse "${source_sha}^{tree}")"

# The source this execution names. A pull request names its own head ref; a
# local run names the branch it is on and is classified `local`, which the
# contract refuses for merge eligibility no matter what a producer claims.
if [[ -z "${source_ref}" ]]; then
  if [[ -n "${GITHUB_EVENT_PATH:-}" && -f "${GITHUB_EVENT_PATH}" ]]; then
    source_ref="$(python3 - "${GITHUB_EVENT_PATH}" <<'PY'
import json
import sys

event = json.load(open(sys.argv[1], encoding="utf-8"))
number = (event.get("pull_request") or {}).get("number")
print(f"refs/pull/{number}/head" if number else "")
PY
)"
  fi
fi
if [[ -z "${source_ref}" ]]; then
  source_ref="$(git -C "${repo}" rev-parse --symbolic-full-name HEAD)"
fi
[[ -n "${source_ref}" ]] || fail "source-ref-unknown: pass --ref, or run from a pull request"

if [[ -z "${source_event}" ]]; then
  case "${source_ref}" in
    refs/pull/*) source_event="pull_request" ;;
    refs/heads/*) source_event="local" ;;
    *) source_event="local" ;;
  esac
fi

# The protected commit the verifier descends from. It is read from git through
# the same resolver the consumer uses, never assumed, and the producer refuses
# when the ancestry cannot be proved.
protected_head="$(python3 - "${script_root}/scripts/gov-attestation" "${repo}" "${protected_ref}" <<'PY'
import sys
from pathlib import Path

sys.path.insert(0, sys.argv[1])
import verifier  # noqa: E402

try:
    print(verifier.resolve_commit(Path(sys.argv[2]), sys.argv[3]))
except verifier.VerifierError as exc:
    print(f"{exc.code}: {exc.message}", file=sys.stderr)
    raise SystemExit(1)
PY
)" || fail "protected-ref-unresolvable: ${protected_ref} is not observable in this checkout; fetch it before running the lane"

mkdir -p "${bundle}" "${work_root}"
# Named artifacts from an earlier attempt, one file at a time and without a
# recursive flag: the only thing attributed to a previous run is a file this lane
# writes, so a cleanup step can never become the deletion of a directory.
rm -f "${bundle:?}/attestation.json" "${bundle:?}/manifest.json" "${bundle:?}/execution.json"

producer_args=(
  --plan "${plan}"
  --out "${bundle}"
  --workspace-root "${work_root}"
  --repo "${repo}"
  --source-sha "${source_sha}"
  --ref "${source_ref}"
  --event "${source_event}"
  --protected-ref "${protected_ref}"
  --verifier-checkout "${protected_head}"
  --run-attempt "${run_attempt}"
)
if [[ -n "${run_id}" ]]; then
  producer_args+=(--run-id "${run_id}")
fi
if [[ -n "${run_facts}" ]]; then
  producer_args+=(--run-facts "${run_facts}")
fi
if [[ -n "${runner_kind}" ]]; then
  producer_args+=(--runner-kind "${runner_kind}")
fi

python3 "${script_root}/scripts/gov-attestation/producer.py" "${producer_args[@]}" \
  || fail "execution-plan-failed: see the producer output above"

manifest_sha256="$(python3 - "${bundle}/manifest.json" <<'PY'
import json
import sys

print(json.load(open(sys.argv[1], encoding="utf-8"))["manifest_sha256"])
PY
)"

# The lane is green only if the run proved the enforced egress mode. A record that
# says anything else - a label, a fallback, an unobserved context - fails here,
# rather than being something a reviewer has to notice further down. The check is
# `isolation.review_only_evidence_errors`, the same function the isolation controls
# run against the label-only record shape this lane replaced, so the old shape
# failing here is a tested fact and not a story about history.
PYTHONDONTWRITEBYTECODE=1 python3 - "${script_root}/scripts/gov-attestation" "${bundle}/execution.json" "${bundle}/attestation.json" <<'PY' || fail "network-isolation-unproven: the run did not prove an enforced network_egress"
import json
import sys

sys.path.insert(0, sys.argv[1])
import isolation  # noqa: E402 - imported from the verifier checkout

execution = json.load(open(sys.argv[2], encoding="utf-8"))
attestation_document = json.load(open(sys.argv[3], encoding="utf-8"))
problems = isolation.review_only_evidence_errors(execution, attestation_document)
if problems:
    print("lane: " + "; ".join(problems), file=sys.stderr)
    raise SystemExit(1)
network = execution["execution"]["isolation"]["network"]
container = network.get("container") or {}
print(
    "lane: network isolation proven (egress none, interfaces "
    f"{network.get('interfaces')}, no route, no completed attempt, network mode "
    f"{container.get('networkMode')}, mounts {container.get('mounts')}, image "
    f"{network.get('image', {}).get('observedDigest')})"
)
PY

# Review-only verification: the consumer must agree that this document is not a
# merge authority. A document that somehow claimed eligibility fails here.
#
# No policy root is named, because this lane makes no protected claim and the
# consumer refuses to judge one without the protected lane's own checkout. Naming
# the candidate here - which is what this call used to do - is exactly the shape
# ADV-680-R0-4 refused: the candidate would answer whether it may certify itself.
python3 "${script_root}/scripts/gov-attestation/consumer.py" \
  --attestation "${bundle}/attestation.json" \
  --expect-head "${head_sha}" \
  --expect-tree "${tree_sha}" \
  --expect-run "$(python3 - "${bundle}/attestation.json" <<'PY'
import json
import sys

print(json.load(open(sys.argv[1], encoding="utf-8"))["producer"]["run_id"])
PY
)" \
  --expect-attempt "${run_attempt}" \
  --expect-manifest "${manifest_sha256}" \
  --expect-verifier "${protected_head}" \
  --expect-protected-ref "${protected_ref}" \
  --repo "${repo}" \
  --require review-only \
  || fail "attestation-not-accepted: the review-only attestation was refused"

python3 - "${bundle}/attestation.json" "${bundle}/execution.json" "${GITHUB_STEP_SUMMARY:-}" "${run_facts:+api}" <<'PY'
import json
import re
import sys
from pathlib import Path

attestation = json.load(open(sys.argv[1], encoding="utf-8"))
execution = json.load(open(sys.argv[2], encoding="utf-8"))
summary_path = sys.argv[3]
run_readback_derived = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else "no-facts"

# How many controls actually executed *here* is an environment fact, not a
# constant: the isolation suite runs three more controls when a container runtime
# is reachable than when it is contained itself, because the container-topology
# checks have nothing to inspect without a runtime. The count is therefore read
# from the log of each record this execution produced, so the number in the
# summary is the number that ran in this containment.
log_dir = Path(sys.argv[1]).parent / "logs"
control_counts = []
for record in attestation.get("records") or []:
    log_path = log_dir / f"{record['gate']}-{record['profile']}.log"
    try:
        text = log_path.read_text(encoding="utf-8")
    except OSError:
        continue
    match = re.search(r"PASS \((\d+) ", text)
    if match:
        control_counts.append(f"{record['gate']}={match.group(1)}")
controls_line = (
    "- controls executed in this containment: " + ", ".join(control_counts)
    if control_counts
    else "- controls executed in this containment: not reported"
)
runner = execution["execution"]["runner"]
network = execution["execution"]["isolation"].get("network") or {}
records = ", ".join(f"{item['gate']}/{item['profile']}={item['status']}" for item in attestation["records"])
lines = [
    "### Review-only execution attestation (`theorycloud_execution_attestation.v0.1`)",
    "",
    f"- trust class: `{attestation['producer']['trust_class']}` (never merge-eligible)",
    f"- merge eligible: `{str(attestation['acceptance']['merge_eligible']).lower()}`",
    f"- source: `{attestation['source']['sha']}` tree `{attestation['source']['tree']}` ref `{attestation['source']['ref']}`",
    f"- run: `{attestation['producer']['run_id']}` attempt `{attestation['producer']['run_attempt']}`",
    f"- verifier checkout: `{attestation['attestation']['verification']['verifier_checkout_sha']}` "
    f"({attestation['attestation']['verification']['protected_ref']})",
    f"- verifier ancestry observed: `{str(attestation['attestation']['verification']['protected_ref_readback']['verifier_checkout_ancestor']).lower()}`",
    f"- artifact manifest: `{attestation['inputs']['manifest_sha256']}`",
    f"- records: {records}",
    controls_line,
    f"- isolation observed: host home mounted "
    f"`{str(execution['execution']['isolation']['hostHomeMounted']).lower()}`, host socket mounted "
    f"`{str(execution['execution']['isolation']['hostSocketMounted']).lower()}`, credential variables "
    f"`{execution['execution']['isolation']['credentialEnvNames']}`, egress "
    f"`{execution['execution']['isolation']['networkEgress']}` (derived from the facts below, not declared)",
    f"- containment: backend `{runner.get('containment')}`, profile "
    f"`{runner.get('containment_profile_sha256')}`, image `{runner.get('image_sha256')}`",
    f"- network topology read back: interfaces `{network.get('interfaces')}`, default route "
    f"`{network.get('defaultRoute')}`, routes `{network.get('routes')}`, "
    f"dns `{[(item.get('name'), item.get('result')) for item in network.get('dns') or []]}`, "
    f"tcp `{[(item.get('target'), item.get('result')) for item in network.get('tcp') or []]}`",
    f"- container read back: network mode `{(network.get('container') or {}).get('networkMode')}`, "
    f"endpoints `{(network.get('container') or {}).get('networkEndpoints')}`, "
    f"port bindings `{(network.get('container') or {}).get('portBindings')}`, "
    f"mounts `{(network.get('container') or {}).get('mounts')}`, "
    f"cap drop `{(network.get('container') or {}).get('capDrop')}`, "
    f"security `{(network.get('container') or {}).get('securityOptions')}`",
    f"- runner kind: `{attestation['execution']['runner']['kind']}` "
    f"(derived from run facts, not a label: `{run_readback_derived}`)",
    "- this lane authorizes no merge: eligibility is an independent verification step, and the "
    "producer never sets it",
]
print("\n".join(lines))
if summary_path:
    with open(summary_path, "a", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
PY

echo "lane: PASS (review-only attestation verified for ${head_sha}; merge_eligible=false)"
