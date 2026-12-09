#!/usr/bin/env bash
# Purpose: verify one gate's tracked evidence record against the candidate tree.
#
# This is the CI entry point, and it verifies only. CI never executes a gate:
# gates are verified once, on the pull request into staging, from a record the
# steward produced locally. A record is applicable when the recorded input
# digests, the tracked proof profile and the gate's approved command set all
# match this exact tree. A missing, stale, mismatched or failed record fails the
# job with the command that produces one locally.
#
# A gate may declare tracked fallback profiles (for example the Linux producer
# of a platform-bound claim) and composed gates whose record fully covers its
# command set. Both are verified the same way, under their own tracked profile
# name, and the printed line names which one satisfied the job.
#
# Fork pull requests are not special-cased: a fork cannot carry a record
# produced here, so it fails closed like any other untrusted origin. External
# contributions arrive through a pre-arranged branch negotiated with
# CODEOWNERS, and a codeowner carries the change into staging with local
# evidence.
#
# The registry and this verifier are policy; the records are proof. `--root`
# names the tree the records come from and `--registry` names the policy that
# judges them, so a protected-ref verifier can judge a candidate root without
# also trusting the candidate's gate registry. Both default to this checkout.
#
# Exit codes: 0 the record applies to this tree; 1 no applicable record.
#
# Usage: scripts/evidence/verify-gate.sh --gate <gate-id> [--profile <id>] [--root DIR] [--registry FILE]
set -euo pipefail

script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
repo_root="${script_root}"
registry_path="${script_root}/scripts/evidence/validation-gates.json"

gate=""
profile=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --gate)
      gate="${2:-}"
      shift 2
      ;;
    --profile)
      profile="${2:-}"
      shift 2
      ;;
    --root)
      [[ $# -ge 2 && -n "$2" ]] || { echo "verify-gate: FAIL (--root requires a value)" >&2; exit 1; }
      repo_root="$(cd "$2" && pwd -P)"
      shift 2
      ;;
    --registry)
      [[ $# -ge 2 && -n "$2" ]] || { echo "verify-gate: FAIL (--registry requires a value)" >&2; exit 1; }
      registry_path="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
      shift 2
      ;;
    --help|-h)
      cat <<'USAGE'
usage: scripts/evidence/verify-gate.sh --gate <gate-id> [--profile <id>] [--root DIR] [--registry FILE]

Verifies the gate's reviewed evidence record for the requested tracked proof
profile, then its declared fallback profiles, then its composed gates. Nothing
is executed: when no record applies, this prints the local collection command
and exits 1. --root names the tree the records come from; --registry names the
gate registry that judges them.
USAGE
      exit 0
      ;;
    *)
      echo "verify-gate: FAIL (unknown argument: $1)" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${gate}" ]]; then
  echo "verify-gate: FAIL (--gate is required)" >&2
  exit 1
fi

if [[ ! -f "${registry_path}" ]]; then
  echo "verify-gate: FAIL (gate registry not found: ${registry_path})" >&2
  exit 1
fi

# The records describe a tree, so the root has to be one: a bare directory would
# silently verify whatever files happened to be in it.
observed_root="$(git -C "${repo_root}" rev-parse --show-toplevel 2>/dev/null || true)"
if [[ -n "${observed_root}" ]]; then
  observed_root="$(cd "${observed_root}" && pwd -P)"
fi
if [[ "${observed_root}" != "${repo_root}" ]]; then
  echo "verify-gate: FAIL (--root is not a git work tree root: ${repo_root})" >&2
  exit 1
fi
cd "${repo_root}"

profile_args=()
if [[ -n "${profile}" ]]; then
  profile_args=(--profile "${profile}")
fi

describe_target() {
  if [[ -n "${profile}" ]]; then
    printf '%s (profile %s)' "${gate}" "${profile}"
  else
    printf '%s (default profile)' "${gate}"
  fi
}

summary_line() {
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    printf '%s\n' "$1" >>"${GITHUB_STEP_SUMMARY}"
  fi
}

# Where a record for this profile is produced is a property of the profile, not a
# choice: a floor profile is a claim about a Linux environment the macOS host
# cannot satisfy, so its record only exists when it is produced inside the
# digest-pinned image the profile declares. The diagnostic has to name that
# producer, or it points the reader at a command that must refuse to run.
profile_is_container_bound() {
  REGISTRY="${registry_path}" python3 - "${requested_profile_id}" <<'PY'
import json
import os
import sys
from pathlib import Path

profile = sys.argv[1]
registry = json.loads(Path(os.environ["REGISTRY"]).read_text(encoding="utf-8"))
declaration = registry.get("proofProfiles", {}).get(profile) or {}
print("yes" if str(declaration.get("image") or "") else "no")
PY
}

produce_evidence_command() {
  if [[ "$(profile_is_container_bound)" == "yes" ]]; then
    printf 'scripts/evidence/collect-in-container.sh --gate %s --profile %s' "${gate}" "${requested_profile_id}"
  else
    printf 'scripts/evidence/collect.sh --gate %s --profile %s' "${gate}" "${requested_profile_id}"
  fi
}

produce_evidence_note() {
  if [[ "$(profile_is_container_bound)" == "yes" ]]; then
    printf 'profile %s is container-bound, so its record is produced inside that digest-pinned image and not on this host' "${requested_profile_id}"
  else
    printf 'profile %s is produced on this host, and collect.sh selects the repository Go pin from .go-version for it' "${requested_profile_id}"
  fi
}

registry_query() {
  REGISTRY="${registry_path}" python3 - "${gate}" "${profile}" <<'PY'
import json
import os
import sys
from pathlib import Path

gate, profile = sys.argv[1], sys.argv[2]
registry = json.loads(Path(os.environ["REGISTRY"]).read_text(encoding="utf-8"))
entry = registry.get("gates", {}).get(gate, {})
requested = profile or str((entry.get("profiles") or ["default"])[0])
print("requested\t" + requested)
for fallback in entry.get("fallbackProfiles", []):
    if str(fallback) != requested:
        print("fallback\t" + str(fallback))
gates = registry.get("gates", {})
for composed in entry.get("composedFrom", []):
    # A composed gate is only a candidate when it declares the requested
    # profile. Asking a default-only producer to verify a floor profile would
    # replace the real reason (no record for this tree) with a profile error.
    supported = [str(item) for item in (gates.get(str(composed)) or {}).get("profiles") or ["default"]]
    if requested in supported:
        print("composed\t" + str(composed))
PY
}

plan="$(registry_query)" || plan=""
requested_profile_id="$(printf '%s\n' "${plan}" | awk -F'\t' '$1 == "requested" { print $2 }')"
if [[ -z "${requested_profile_id}" ]]; then
  requested_profile_id="${profile:-default}"
fi

verify_stderr="$(mktemp)"
trap 'rm -f "${verify_stderr}"' EXIT

if python3 "${script_root}/scripts/evidence/validation_evidence.py" \
  --registry "${registry_path}" \
  verify --root "${repo_root}" --gate "${gate}" --profile "${requested_profile_id}" 2>"${verify_stderr}"; then
  cat "${verify_stderr}" >&2 || true
  echo "gate $(describe_target): evidence-verified (no command executed in this run)"
  summary_line "- \`${gate}\`: evidence-verified for its tracked proof profile (reused reviewed local proof; not executed in this run)"
  exit 0
fi
reason="$(tail -n 1 "${verify_stderr}" | sed -e 's/^validation-evidence: FAIL (//' -e 's/)$//')"
cat "${verify_stderr}" >&2 || true

while IFS=$'\t' read -r kind candidate; do
  [[ "${kind}" == "fallback" && -n "${candidate}" ]] || continue
  fallback_stderr="$(mktemp)"
  if python3 "${script_root}/scripts/evidence/validation_evidence.py" \
    --registry "${registry_path}" \
    verify --root "${repo_root}" --gate "${gate}" --profile "${candidate}" 2>"${fallback_stderr}"; then
    cat "${fallback_stderr}" >&2 || true
    rm -f "${fallback_stderr}"
    echo "gate ${gate} (profile ${candidate}; requested ${requested_profile_id}): evidence-verified (tracked fallback profile; no command executed in this run)"
    summary_line "- \`${gate}\`: evidence-verified via tracked fallback profile \`${candidate}\` for requested \`${requested_profile_id}\` (no command executed in this run)"
    exit 0
  fi
  cat "${fallback_stderr}" >&2 || true
  rm -f "${fallback_stderr}"
done < <(printf '%s\n' "${plan}" | awk -F'\t' '$1 == "fallback"')

while IFS=$'\t' read -r kind dependency; do
  [[ "${kind}" == "composed" && -n "${dependency}" ]] || continue
  dependency_stderr="$(mktemp)"
  if python3 "${script_root}/scripts/evidence/validation_evidence.py" \
    --registry "${registry_path}" \
    verify --root "${repo_root}" --gate "${dependency}" --profile "${requested_profile_id}" 2>"${dependency_stderr}"; then
    cat "${dependency_stderr}" >&2 || true
    rm -f "${dependency_stderr}"
    echo "gate $(describe_target): evidence-verified (composed from ${dependency}; no command executed in this run)"
    summary_line "- \`${gate}\`: evidence-verified via \`${dependency}\` (no command executed in this run)"
    exit 0
  fi
  cat "${dependency_stderr}" >&2 || true
  rm -f "${dependency_stderr}"
done < <(printf '%s\n' "${plan}" | awk -F'\t' '$1 == "composed"')

echo "gate $(describe_target): no applicable evidence record (${reason:-no applicable record})" >&2
echo "produce evidence locally: run '$(produce_evidence_command)' on this tree and commit the record it writes. $(produce_evidence_note); 'scripts/evidence/collect-all.sh --force' re-executes every gate and profile in the producer each one declares. CI verifies records and never executes a gate." >&2
summary_line "- \`${gate}\`: FAILED, no applicable evidence record for \`${requested_profile_id}\`; produce evidence locally with \`$(produce_evidence_command)\`"
exit 1
