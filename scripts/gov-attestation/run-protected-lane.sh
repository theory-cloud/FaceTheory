#!/usr/bin/env bash
# Purpose: run the FaceTheory protected evidence lane end to end.
#
# This lane is the producer the encoded policy names
# (`.github/workflows/ci.yml#evidence-attestation-protected`). It runs from the
# protected ref - the workflow definition comes from the base ref because the job
# is triggered by `pull_request_target` - and it attests the *candidate* head the
# pull request proposes. Those two trees are different on purpose: the code that
# judges and the code that is judged must not be the same code.
#
# What the lane does:
#
#   * requires run facts read back from the run API, and refuses without them -
#     the runner kind and the trust class are facts about the run, not labels;
#   * executes the digest-bound control plan against the committed candidate tree
#     in a fresh containment with no credentials and no egress;
#   * derives merge eligibility from facts only: protected class from the run
#     record, the verifier checkout being the protected ref head, proven ancestry,
#     the candidate moving no pinned path, and every record PASS;
#   * verifies the document it produced with the fail-closed consumer - as
#     merge-eligible with the protected checkout named as the policy root, or as
#     review-only when the candidate moved the pin;
#   * prints, and writes to the job summary, which of the two it was and why.
#
# What it does not do:
#
#   * it does not decide by being asked. There is no argument that makes a run
#     merge-eligible, and no argument that makes a pinned-changing candidate
#     eligible either;
#   * it does not enable itself as a merge authority. This job is not a required
#     check and no ruleset names it. The candidate that lands this producer still
#     reports review-only evidence, because a candidate cannot install the producer
#     that authorizes it;
#   * it does not check the candidate out. The lane has exactly one work tree, the
#     protected one, and names the candidate by commit id: the producer exports the
#     committed candidate tree with `git archive` into a scratch workspace it owns,
#     and the consumer digests the candidate's pinned surface with `git cat-file`.
#     `git worktree`, `git clone` and a second checkout are never used here, in the
#     controls or in the documentation, so candidate content is never written next
#     to a token the job holds;
#   * it does not delete anything it did not create. Every directory below is
#     validated as an owned attestation-run directory before it is created or
#     cleared, and clearing is limited to named artifact files. There is no
#     recursive removal of a caller-supplied, ref-derived, home or repository path.
#
# Exit codes: 0 PASS, 1 FAIL, 2 BLOCKED (a required tool is absent).
set -euo pipefail

script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"

run_attempt="${GITHUB_RUN_ATTEMPT:-1}"
run_id="${GITHUB_RUN_ID:-}"
source_sha="${FACETHEORY_PROTECTED_SOURCE_SHA:-}"
source_ref="${FACETHEORY_PROTECTED_SOURCE_REF:-}"

# TMPDIR rather than RUNNER_TEMP for the same reason the review-only lane uses it:
# the runner's temp directory lives under the runner home, and a workspace inside
# the host home cannot prove it kept the host home away from the executed command.
# The run id and attempt are part of the default path so two runs never share a
# root, and therefore never clear each other's artifacts.
attestation_root="${FACETHEORY_PROTECTED_ROOT:-${TMPDIR:-/tmp}/facetheory-attestation-protected-${run_id:-local}-${run_attempt}}"
bundle="${FACETHEORY_PROTECTED_BUNDLE:-${attestation_root}/bundle}"
work_root="${FACETHEORY_PROTECTED_WORKSPACE_ROOT:-${attestation_root}/work}"
plan="${FACETHEORY_PROTECTED_PLAN:-scripts/gov-attestation/plan/review-only.json}"
repo="${FACETHEORY_PROTECTED_REPO:-${script_root}}"
protected_ref="${FACETHEORY_PROTECTED_REF:-refs/heads/staging}"
job_id="evidence-attestation-protected"
run_facts="${FACETHEORY_PROTECTED_RUN_FACTS:-}"
bundle_explicit=0
work_root_explicit=0
[[ -n "${FACETHEORY_PROTECTED_BUNDLE:-}" ]] && bundle_explicit=1
[[ -n "${FACETHEORY_PROTECTED_WORKSPACE_ROOT:-}" ]] && work_root_explicit=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --plan) plan="$2"; shift 2 ;;
    --bundle) bundle="$2"; bundle_explicit=1; shift 2 ;;
    --workspace-root) work_root="$2"; work_root_explicit=1; shift 2 ;;
    --repo) repo="$2"; shift 2 ;;
    --protected-ref) protected_ref="$2"; shift 2 ;;
    --run-facts) run_facts="$2"; shift 2 ;;
    --run-attempt) run_attempt="$2"; shift 2 ;;
    --run-id) run_id="$2"; shift 2 ;;
    --source-sha) source_sha="$2"; shift 2 ;;
    --source-ref) source_ref="$2"; shift 2 ;;
    *) echo "protected-lane: FAIL (unknown argument $1)" >&2; exit 1 ;;
  esac
done

if ! command -v python3 >/dev/null 2>&1; then
  echo "protected-lane: BLOCKED (python3 is required for the protected evidence lane)" >&2
  exit 2
fi

fail() {
  echo "protected-lane: FAIL ($1)" >&2
  exit 1
}

repo="$(cd "${repo}" && pwd -P)"

# --- owned-directory discipline ---------------------------------------------
#
# The prior incident that produced this rule was a recursive delete whose path
# came from an argument. These checks are the reason that cannot recur: an owned
# root is an absolute, traversal-free directory whose last segment names this
# lane's run, it is never the filesystem root, the host home or above it, and
# never the repository root or above it. Anything else is refused before a single
# byte is created or cleared.
require_owned_root() {
  local path="$1"
  [[ -n "${path}" ]] || fail "owned-root-empty: an attestation root must be named"
  [[ "${path}" == /* ]] || fail "owned-root-relative: ${path} is not an absolute path"
  case "/${path}/" in
    */../*) fail "owned-root-traversal: ${path} carries a '..' segment" ;;
  esac
  local trimmed="${path%/}"
  [[ "${trimmed}" != "" ]] || fail "owned-root-filesystem: ${path} is the filesystem root"
  if [[ -n "${HOME:-}" ]]; then
    local home="${HOME%/}"
    [[ "${trimmed}" != "${home}" ]] \
      || fail "owned-root-host-home: ${path} is the host home"
    case "${trimmed}/" in
      "${home}"/*) fail "owned-root-host-home: ${path} is the host home" ;;
    esac
    case "${home}/" in
      "${trimmed}"/*) fail "owned-root-contains-home: ${path} contains the host home" ;;
    esac
  fi
  [[ "${trimmed}" != "${repo}" ]] || fail "owned-root-checkout: ${path} is the checkout"
  case "${repo}/" in
    "${trimmed}"/*) fail "owned-root-contains-checkout: ${path} contains the checkout" ;;
  esac
  [[ "$(basename "${trimmed}")" == facetheory-attestation-protected* ]] \
    || fail "owned-root-unowned: ${path} does not name an attestation-protected run"
}

require_owned_child() {
  local path="$1" root="$2"
  [[ "${path}" == "${root}/"?* ]] \
    || fail "owned-child-escaped: ${path} is not a subdirectory of ${root}"
  case "/${path#/}/" in
    */../*) fail "owned-child-traversal: ${path} carries a '..' segment" ;;
  esac
}

[[ -n "${run_facts}" ]] || fail "run-facts-absent: the protected lane cannot attest a run it did not read back (pass --run-facts)"
[[ -f "${run_facts}" ]] || fail "run-facts-unreadable: ${run_facts} does not exist"
[[ -n "${source_sha}" ]] || fail "source-sha-absent: the candidate head this evidence binds must be named explicitly"
case "${source_sha}" in
  ????????????????????????????????????????) ;;
  *) fail "source-sha-invalid: --source-sha must be a 40-character commit id" ;;
esac
if ! git -C "${repo}" cat-file -e "${source_sha}^{commit}" 2>/dev/null; then
  fail "source-sha-unavailable: ${source_sha} is not in this checkout; fetch the pull request head before running the lane"
fi
[[ -n "${source_ref}" ]] || fail "source-ref-absent: the source ref (refs/pull/<n>/head) must be named explicitly"
case "${source_ref}" in
  refs/pull/*/head) ;;
  *) fail "source-ref-invalid: ${source_ref} is not a pull request head ref" ;;
esac

# The root is validated before anything is created: a wrong root is refused while
# the run directory still does not exist, so a refusal cannot leave a tree behind
# for a later step to mistake for this run's own.
require_owned_root "${attestation_root}"

# The class is a fact about the run, and the lane refuses to run outside it. A
# `pull_request` run of a job that happens to carry this name is candidate
# content, so the facts - which the producer re-reads from the API anyway - say
# so here, before anything executes. Two independent statements of the same fact
# is the point: the lane does not start, and the producer would refuse it later.
PYTHONDONTWRITEBYTECODE=1 python3 - "${run_facts}" "${job_id}" <<'PY' || fail "protected-class-unproven: the run facts do not describe a protected producer run"
import json
import sys

facts = json.load(open(sys.argv[1], encoding="utf-8"))
problems = []
if facts.get("derived_from") != "run-api:v0.1":
    problems.append("run-facts-unproven: the facts were not derived from the run API")
if facts.get("runner_kind") != "fresh_ci_container":
    problems.append(
        f"runner-kind-{facts.get('runner_kind')}: only a fresh CI container on the protected ref "
        "can produce protected evidence"
    )
if facts.get("protected_workflow") is not True:
    problems.append(
        "protected-workflow-unproven: the run's workflow, event and head do not make it the "
        "protected producer on the protected ref"
    )
if str(facts.get("job_id")) != sys.argv[2]:
    problems.append(
        f"run-job-mismatch: the facts name job {facts.get('job_id')!r}, this lane is {sys.argv[2]!r}"
    )
if problems:
    print("protected-lane: " + "; ".join(problems), file=sys.stderr)
    raise SystemExit(1)
PY

tree_sha="$(git -C "${repo}" rev-parse "${source_sha}^{tree}")"

# The protected commit the verifier descends from, read from git through the same
# resolver the consumer uses and never assumed.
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

# Everything above is a refusal that costs nothing. Only now, with the root owned
# and the run proven, is the run directory created: its canonical path is
# resolved once, the two directories the lane writes are derived from it (unless a
# caller named its own, in which case they are validated against it), and only
# then are the named artifacts of an earlier attempt cleared.
mkdir -p "${attestation_root}"
attestation_root="$(cd "${attestation_root}" && pwd -P)"
if [[ "${bundle_explicit}" == "0" ]]; then
  bundle="${attestation_root}/bundle"
fi
if [[ "${work_root_explicit}" == "0" ]]; then
  work_root="${attestation_root}/work"
fi
require_owned_child "${bundle}" "${attestation_root}"
require_owned_child "${work_root}" "${attestation_root}"
[[ "${bundle}" != "${work_root}" ]] || fail "owned-child-ambiguous: the bundle and the workspace root are the same directory"

mkdir -p "${bundle}" "${work_root}"
# Named artifacts from an earlier attempt, one file at a time. Never a recursive
# delete: the only thing attributed to a previous run is a file this lane writes.
rm -f "${bundle}/attestation.json" "${bundle}/manifest.json" "${bundle}/execution.json"

producer_args=(
  --plan "${plan}"
  --out "${bundle}"
  --workspace-root "${work_root}"
  --repo "${repo}"
  --source-sha "${source_sha}"
  --ref "${source_ref}"
  --event pull_request
  --protected-ref "${protected_ref}"
  --verifier-checkout "${protected_head}"
  --run-attempt "${run_attempt}"
  --run-facts "${run_facts}"
  --job-id "${job_id}"
)
if [[ -n "${run_id}" ]]; then
  producer_args+=(--run-id "${run_id}")
fi

python3 "${script_root}/scripts/gov-attestation/producer.py" "${producer_args[@]}" \
  || fail "execution-plan-failed: see the producer output above"

manifest_sha256="$(python3 - "${bundle}/manifest.json" <<'PY'
import json
import sys

print(json.load(open(sys.argv[1], encoding="utf-8"))["manifest_sha256"])
PY
)"

# The lane is green only if the run proved an enforced egress mode, exactly as the
# review-only lane requires: a protected attestation that cannot prove no-egress
# is not protected evidence.
PYTHONDONTWRITEBYTECODE=1 python3 - "${script_root}/scripts/gov-attestation" "${bundle}/execution.json" "${bundle}/attestation.json" <<'PY' || fail "network-isolation-unproven: the run did not prove an enforced network_egress"
import json
import sys

sys.path.insert(0, sys.argv[1])
import isolation  # noqa: E402 - imported from the verifier checkout

execution = json.load(open(sys.argv[2], encoding="utf-8"))
attestation_document = json.load(open(sys.argv[3], encoding="utf-8"))
problems = isolation.review_only_evidence_errors(execution, attestation_document)
if problems:
    print("protected-lane: " + "; ".join(problems), file=sys.stderr)
    raise SystemExit(1)
PY

eligible="$(python3 - "${bundle}/attestation.json" <<'PY'
import json
import sys

document = json.load(open(sys.argv[1], encoding="utf-8"))
print("true" if document["acceptance"]["merge_eligible"] is True else "false")
PY
)"
reason="$(python3 - "${bundle}/attestation.json" <<'PY'
import json
import sys

print(json.load(open(sys.argv[1], encoding="utf-8"))["acceptance"]["reason"])
PY
)"
attested_run="$(python3 - "${bundle}/attestation.json" <<'PY'
import json
import sys

print(json.load(open(sys.argv[1], encoding="utf-8"))["producer"]["run_id"])
PY
)"

consumer_args=(
  --attestation "${bundle}/attestation.json"
  --expect-head "${source_sha}"
  --expect-tree "${tree_sha}"
  --expect-run "${attested_run}"
  --expect-attempt "${run_attempt}"
  --expect-manifest "${manifest_sha256}"
  --expect-verifier "${protected_head}"
  --expect-protected-ref "${protected_ref}"
)

# One call shape for both classifications. `--protected-root` is the lane's own
# checkout - the tree that carries the verifier and the trust policy - and the
# candidate is named by commit id inside it, so the consumer never needs a second
# work tree and never sees candidate bytes on disk. A merge-eligible document is
# refused if anything about it does not bind this candidate; a review-only one is
# refused the moment it claims eligibility, which is what makes the pinned-change
# classification a claim the lane cannot shed.
if [[ "${eligible}" == "true" ]]; then
  requirement="merge-eligible"
else
  requirement="review-only"
fi

python3 "${script_root}/scripts/gov-attestation/consumer.py" \
  "${consumer_args[@]}" \
  --protected-root "${repo}" \
  --candidate-rev "${source_sha}" \
  --require "${requirement}" \
  || fail "attestation-not-accepted: the protected attestation was refused as ${requirement}"

PYTHONDONTWRITEBYTECODE=1 python3 - "${bundle}/attestation.json" "${bundle}/execution.json" "${GITHUB_STEP_SUMMARY:-}" <<'PY'
import json
import sys

attestation = json.load(open(sys.argv[1], encoding="utf-8"))
execution = json.load(open(sys.argv[2], encoding="utf-8"))
summary_path = sys.argv[3]
runner = execution["execution"]["runner"]
verification = attestation["attestation"]["verification"]
records = ", ".join(f"{item['gate']}/{item['profile']}={item['status']}" for item in attestation["records"])
lines = [
    "### Protected execution attestation (`theorycloud_execution_attestation.v0.1`)",
    "",
    f"- trust class: `{attestation['producer']['trust_class']}`",
    f"- merge eligible: `{str(attestation['acceptance']['merge_eligible']).lower()}`",
    f"- acceptance reason: {attestation['acceptance']['reason']}",
    f"- source: `{attestation['source']['sha']}` tree `{attestation['source']['tree']}` ref `{attestation['source']['ref']}`",
    f"- run: `{attestation['producer']['run_id']}` attempt `{attestation['producer']['run_attempt']}` job `{attestation['producer']['job_id']}`",
    f"- verifier checkout: `{verification['verifier_checkout_sha']}` ({verification['protected_ref']}), "
    f"protected head `{verification['protected_ref_readback']['observed_head_sha']}`, "
    f"ancestry `{str(verification['protected_ref_readback']['verifier_checkout_ancestor']).lower()}`",
    f"- artifact manifest: `{attestation['inputs']['manifest_sha256']}`",
    f"- records: {records}",
    f"- runner: kind `{runner['kind']}`, credentials `{runner['credentials']}`, egress "
    f"`{runner['network_egress']}`, host home mounted `{str(runner['host_home_mounted']).lower()}`, "
    f"host socket mounted `{str(runner['host_socket_mounted']).lower()}`",
    "- the candidate was named by commit id and never checked out: this lane has one work tree, "
    "the protected one, and uses no `git worktree`, clone or second checkout",
    "- this job is not a required check and no ruleset names it: it produces evidence, it does not "
    "enforce a merge",
]
print("\n".join(lines))
if summary_path:
    with open(summary_path, "a", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
PY

echo "protected-lane: PASS (${source_sha}; merge_eligible=${eligible})"
if [[ "${eligible}" != "true" ]]; then
  echo "protected-lane: review-only (${reason})"
fi
