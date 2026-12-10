#!/usr/bin/env bash
# Purpose: let a protected-ref verifier judge a candidate root instead of itself.
#
# The gate registry and the verify scripts are *policy*; the records are *proof*.
# A pull request can change both, so running "the candidate's verifier against the
# candidate's records" proves only that the candidate agrees with itself. This
# entry point takes the two trees explicitly:
#
#   * `--policy-root`   the protected checkout the verifier and registry come from
#   * `--candidate-root` the tree whose records are being judged
#
# It refuses the shapes that would make the split collapse back into
# self-verification:
#
#   * the same tree on both sides (`split-root-self`);
#   * a verifier checkout that *is* the candidate head (`split-root-same-head`);
#   * a policy verifier that predates `--root` support, because such a verifier
#     silently verifies the policy root's own records while looking green
#     (`split-root-verifier-stale`) - this is the bootstrap gap, named;
#   * a verifier that is not reachable from the named protected ref
#     (`split-root-verifier-not-ancestor`).
#
# On success it writes the verifier identity it observed, so an attestation can
# bind the exact verifier checkout, surface digests and protected-ref ancestry
# rather than asserting them.
#
# Usage: scripts/evidence/verify-split-root.sh --policy-root DIR --candidate-root DIR
#                                                   [--protected-ref REF] [--out FILE]
set -euo pipefail

script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

policy_root=""
candidate_root=""
protected_ref=""
out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --policy-root)
      [[ $# -ge 2 && -n "$2" ]] || { echo "verify-split-root: FAIL (--policy-root requires a value)" >&2; exit 1; }
      policy_root="$2"
      shift 2
      ;;
    --candidate-root)
      [[ $# -ge 2 && -n "$2" ]] || { echo "verify-split-root: FAIL (--candidate-root requires a value)" >&2; exit 1; }
      candidate_root="$2"
      shift 2
      ;;
    --protected-ref)
      [[ $# -ge 2 && -n "$2" ]] || { echo "verify-split-root: FAIL (--protected-ref requires a value)" >&2; exit 1; }
      protected_ref="$2"
      shift 2
      ;;
    --out)
      [[ $# -ge 2 && -n "$2" ]] || { echo "verify-split-root: FAIL (--out requires a value)" >&2; exit 1; }
      out="$2"
      shift 2
      ;;
    --help|-h)
      cat <<'USAGE'
usage: scripts/evidence/verify-split-root.sh --policy-root DIR --candidate-root DIR
                                             [--protected-ref REF] [--out FILE]

Verifies the candidate root's records with the policy root's verifier and gate
registry. Refuses self-verification, a verifier checkout that is the candidate
head, a verifier that predates --root support, and a verifier that is not
reachable from the named protected ref. On success writes the observed verifier
identity as JSON.
USAGE
      exit 0
      ;;
    *)
      echo "verify-split-root: FAIL (unknown argument: $1)" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${policy_root}" || -z "${candidate_root}" ]]; then
  echo "verify-split-root: FAIL (--policy-root and --candidate-root are required)" >&2
  exit 1
fi

policy_root="$(cd "${policy_root}" && pwd -P)"
candidate_root="$(cd "${candidate_root}" && pwd -P)"

# A policy tree inside the candidate tree is candidate content, however it got
# there: the pull request can create the directory, so a "protected" verifier read
# from it is a verifier the pull request supplied. The candidate inside the policy
# tree is the same collapse from the other side - the policy's own digests and
# enumeration would then cover the candidate. Both are refused by name rather than
# compared for head equality, because two different heads can still be one tree.
if [[ "${policy_root}" == "${candidate_root}/"* ]]; then
  echo "verify-split-root: FAIL (split-root-policy-inside-candidate: the policy root ${policy_root} is inside the candidate root ${candidate_root}; a policy the candidate contains is candidate content)" >&2
  exit 1
fi
if [[ "${candidate_root}" == "${policy_root}/"* ]]; then
  echo "verify-split-root: FAIL (split-root-candidate-inside-policy: the candidate root ${candidate_root} is inside the policy root ${policy_root}; the policy tree would then cover the candidate it judges)" >&2
  exit 1
fi

verify_all="${policy_root}/scripts/evidence/verify-all.sh"
verify_gate="${policy_root}/scripts/evidence/verify-gate.sh"
registry="${policy_root}/scripts/evidence/validation-gates.json"
verifier_module="${policy_root}/scripts/gov-attestation/verifier.py"

for required in "${verify_all}" "${verify_gate}" "${registry}" "${verifier_module}"; do
  if [[ ! -f "${required}" ]]; then
    echo "verify-split-root: FAIL (the policy root has no ${required#"${policy_root}"/}; it cannot act as the verifier)" >&2
    exit 1
  fi
done

# A verifier that does not accept `--root` would ignore it and verify the policy
# root's own records while reporting PASS: green for a tree nobody asked about.
# Refuse that by name instead of letting version skew hide it - and refuse it by
# *behaviour*, because finding the flag's name in the file is satisfied by a
# comment that describes it (ADV-680-R0-1).
#
# The probe judges content, not emptiness. Failing on an empty root proves only
# that the verifier fails somewhere: a verifier that reads its argument for
# existence and then verifies its own valid records passes an empty-root probe and
# ignores the candidate entirely (ADV-680-R1-7). So the probe root carries a
# record that *looks* like a pass and has no evidence behind it, and the verifier
# has to refuse it.
probe_root="$(mktemp -d "${TMPDIR:-/tmp}/facetheory-split-root-probe.XXXXXX")"
probe_records="${probe_root}/$(python3 - "${registry}" <<'PY'
import json
import sys
from pathlib import Path

registry = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
directory = str(registry.get("evidenceDirectory") or "").strip("/")
if not directory:
    raise SystemExit("the registry declares no evidenceDirectory")
print(directory)
PY
)" || {
  rm -rf "${probe_root}"
  echo "verify-split-root: FAIL (split-root-verifier-stale: the policy registry does not declare an evidence directory, so a content probe cannot be built)" >&2
  exit 1
}
python3 - "${probe_records}" "${registry}" <<'PY' || {
import json
import sys
from pathlib import Path

records = Path(sys.argv[1])
registry = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
gates = registry.get("gates") or {}
if not gates:
    raise SystemExit("the policy registry names no gate")
gate = sorted(gates)[0]
profiles = gates[gate].get("profiles") or ["default"]
target = records / gate / f"{profiles[0]}.json"
target.parent.mkdir(parents=True, exist_ok=True)
# A pass-shaped record with no evidence behind it: a verifier that reads this
# root must refuse it, and a verifier that ignores `--root` never sees it.
target.write_text(
    json.dumps({"gate": gate, "profile": profiles[0], "verdict": "PASS"}) + "\n",
    encoding="utf-8",
)
PY
  rm -rf "${probe_root}"
  echo "verify-split-root: FAIL (split-root-verifier-stale: the content probe could not be built from the policy registry)" >&2
  exit 1
}
probe_status=0
bash "${verify_all}" --root "${probe_root}" --registry "${registry}" >/dev/null 2>&1 ||
  probe_status=$?
if (( probe_status == 0 )); then
  rm -rf "${probe_root}"
  echo "verify-split-root: FAIL (split-root-verifier-stale: scripts/evidence/verify-all.sh reported PASS for a candidate root carrying a pass-shaped record with no evidence, so it ignores --root and verifies its own records; land the split-root verifier on the protected ref before this lane can judge a candidate)" >&2
  exit 1
fi
# verify-all.sh hands both flags to verify-gate.sh, so a gate verifier that does
# not parse them would swallow the candidate root further down the chain. With no
# gate named it refuses about the gate, never about the argument.
gate_probe="$(bash "${verify_gate}" --root "${probe_root}" 2>&1 || true)"
rm -rf "${probe_root}"
if ! grep -Fq -- '--gate' <<<"${gate_probe}"; then
  echo "verify-split-root: FAIL (split-root-verifier-stale: scripts/evidence/verify-gate.sh does not accept --root, so it can only verify its own records; land the split-root verifier on the protected ref before this lane can judge a candidate)" >&2
  exit 1
fi

identity_args=(identity --policy-root "${policy_root}" --candidate-root "${candidate_root}")
if [[ -n "${protected_ref}" ]]; then
  identity_args+=(--protected-ref "${protected_ref}")
fi

identity_json=""
if ! identity_json="$(python3 "${verifier_module}" "${identity_args[@]}")"; then
  echo "verify-split-root: FAIL (the verifier identity could not be read back)" >&2
  exit 1
fi
if [[ -n "${out}" ]]; then
  printf '%s\n' "${identity_json}" >"${out}"
fi

verdict=0
if ! bash "${verify_all}" --root "${candidate_root}" --registry "${registry}"; then
  verdict=1
fi

python3 - "${identity_json}" "${verdict}" <<'PY'
import json
import sys

identity = json.loads(sys.argv[1])
verdict = int(sys.argv[2])
print(
    "verify-split-root: verifier_checkout={verifier} candidate_head={head} candidate_tree={tree} "
    "candidate_verifier_used={used} protected_ref={ref} ancestor={ancestor}".format(
        verifier=identity["verifierCheckoutSha"],
        head=identity["candidateHeadSha"],
        tree=identity["candidateTreeSha"],
        used=str(identity["candidateVerifierUsed"]).lower(),
        ref=identity["protectedRef"] or "none",
        ancestor=str(identity["verifierCheckoutAncestor"]).lower(),
    )
)
print(
    "verify-split-root: candidate_surface_differs={differs} (a differing surface is a candidate "
    "verifier change that this run did NOT use)".format(
        differs=str(identity["candidateSurfaceDiffers"]).lower()
    )
)
if verdict == 0:
    print("verify-split-root: PASS (the protected policy judged this candidate root)")
else:
    print("verify-split-root: FAIL (the protected policy refused this candidate root)")
PY

exit "${verdict}"
