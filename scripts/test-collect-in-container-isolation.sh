#!/usr/bin/env bash
# Purpose: prove the container collector's isolation is encoded, complete and
# refused rather than assumed.
#
# The collector runs repository content, so the authority it can reach is
# authority a reviewer has to trust. Before this change it inherited whatever the
# host had: no network restriction, a bind mount of a host-home npm cache, no
# capability drop, no run identifier and no check that a host home, a container
# socket or ambient cloud credentials were visible to the gate commands.
#
# `--print-command` prints the argv the collector would execute, so every claim
# below is asserted against the real argument list rather than against prose.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fail() {
  echo "test-collect-in-container-isolation: FAIL ($*)" >&2
  exit 1
}

tmpdir="$(mktemp -d)"
trap 'rm -rf "${tmpdir}"' EXIT

root="${tmpdir}/root"
mkdir -p "${root}"
rsync -a "${repo_root}/scripts" "${root}/" || cp -R "${repo_root}/scripts" "${root}/"
subject="${root}/scripts/evidence/collect-in-container.sh"
registry="${root}/scripts/evidence/validation-gates.json"
[[ -f "${subject}" ]] || fail "missing ${subject}"
[[ -f "${registry}" ]] || fail "missing ${registry}"

reset_registry() {
  cp "${repo_root}/scripts/evidence/validation-gates.json" "${registry}"
}

mutate_profile() {
  # mutate_profile PROFILE PYTHON_ASSIGNMENT
  python3 - "${registry}" "$1" "$2" <<'PY'
import json
import sys
from pathlib import Path

path = Path(sys.argv[1])
profile = sys.argv[2]
assignment = sys.argv[3]
registry = json.loads(path.read_text(encoding="utf-8"))
entry = registry["proofProfiles"][profile]
exec(assignment, {"entry": entry})  # noqa: S102 - the test supplies the expression
path.write_text(json.dumps(registry, indent=2) + "\n", encoding="utf-8")
PY
}

print_command() {
  bash "${subject}" --gate ts --profile floor-node22 --print-command 2>&1
}

cases=0

expect_refusal() {
  local label="$1"
  local needle="$2"
  local output status
  cases=$((cases + 1))
  set +e
  output="$(print_command)"
  status=$?
  set -e
  [[ ${status} -ne 0 ]] || fail "${label}: expected a refusal, got exit 0"
  grep -Fq -- "${needle}" <<<"${output}" || {
    printf '%s\n' "${output}" >&2
    fail "${label}: missing ${needle}"
  }
  echo "test-collect-in-container-isolation: PASS ${label}"
}

# 1. The shipped profile's argv carries the whole isolation set.
reset_registry
cases=$((cases + 1))
argv="$(print_command)" || fail "the shipped profile must print an argv"
for required in \
  '--cap-drop ALL' \
  '--security-opt no-new-privileges' \
  '--pids-limit' \
  '--tmpfs /root/.npm' \
  '-e GITHUB_TOKEN=' \
  '-e AWS_SECRET_ACCESS_KEY='; do
  grep -Fq -- "${required}" <<<"${argv}" ||
    fail "the shipped argv is missing ${required}"
done
grep -Fq -- '--network facetheory-evidence-egress' <<<"${argv}" ||
  fail "the shipped argv must bind egress to the encoded network"
grep -Fq -- "${HOME}" <<<"${argv}" && fail "the argv mounts the host home"
grep -Fq -- '.ssh' <<<"${argv}" && fail "the argv references the host ssh directory"
echo "test-collect-in-container-isolation: PASS the shipped argv carries the isolation set"

# 2. A profile that declares no egress policy is refused, not defaulted.
reset_registry
mutate_profile floor-node22 'entry.pop("isolation", None)'
expect_refusal "a profile without an egress policy is refused" "networkEgress"

# 3. Contradictory declarations are refused.
reset_registry
mutate_profile floor-node22 'entry["isolation"]["networkEgress"] = "none"'
expect_refusal "a no-egress profile that names a network is refused" "contradict"

# 4. Restricted egress without an encoded network is refused.
reset_registry
mutate_profile floor-node22 'entry["isolation"].pop("networkName", None)'
expect_refusal "restricted egress without a network name is refused" "networkName"

# 5. A no-egress profile runs with no network at all.
reset_registry
mutate_profile floor-node22 'entry["isolation"] = {"networkEgress": "none"}'
cases=$((cases + 1))
argv="$(print_command)" || fail "a no-egress profile must still print an argv"
grep -Fq -- '--network none' <<<"${argv}" ||
  fail "a no-egress profile must run with --network none"
grep -Fq -- 'facetheory-evidence-egress' <<<"${argv}" &&
  fail "a no-egress profile must not name a network"
echo "test-collect-in-container-isolation: PASS a no-egress profile runs with --network none"

# 6. Ambient credentials are refused instead of inherited.
reset_registry
cases=$((cases + 1))
set +e
output="$(AWS_ACCESS_KEY_ID=leak print_command)"
status=$?
set -e
[[ ${status} -ne 0 ]] || fail "an ambient cloud credential must be refused"
grep -Fq 'AWS_ACCESS_KEY_ID' <<<"${output}" ||
  fail "the refusal must name the credential that was set"
echo "test-collect-in-container-isolation: PASS an ambient credential is refused by name"

# 7. The container is created before it runs. `docker run` starts the container
#    and the isolation script with it, so nothing can inspect what the daemon
#    actually applied; the collector must therefore drive create, then read back,
#    then start.
reset_registry
cases=$((cases + 1))
argv="$(print_command)" || fail "the shipped profile must print an argv"
grep -Eq '^docker create ' <<<"${argv}" ||
  fail "the collector must create the container before starting it, not docker run it"
grep -Eq '^docker run ' <<<"${argv}" && fail "the collector must not docker run the isolation script"
echo "test-collect-in-container-isolation: PASS the container is created before it runs"

# 8. The readback is a gate, not a log line: the collector inspects the container
#    it built and refuses before starting it.
reset_registry
cases=$((cases + 1))
readback_line="$(grep -n 'docker inspect --type container' "${subject}" | head -n 1 | cut -d: -f1)"
start_line="$(grep -n 'docker start -a' "${subject}" | head -n 1 | cut -d: -f1)"
[[ -n "${readback_line}" ]] || fail "the collector never inspects the container it built"
[[ -n "${start_line}" ]] || fail "the collector never starts the container"
(( readback_line < start_line )) ||
  fail "the collector starts the container before reading the isolation back"
grep -Fq 'isolation readback' "${subject}" ||
  fail "the collector must refuse on an isolation readback mismatch"
grep -Fq 'nothing ran' "${subject}" ||
  fail "the readback refusal must say that no gate command ran"
echo "test-collect-in-container-isolation: PASS the isolation readback gates the start"

echo "test-collect-in-container-isolation: PASS (${cases} cases)"
