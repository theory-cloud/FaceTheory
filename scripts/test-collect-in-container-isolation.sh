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

# 9. The readback verifies the same properties the attestation lane verifies.
#    Before ADV-680-R1-2 it checked the network *name*, the capability list and
#    the credential environment, so a non-internal NAT bridge carrying the encoded
#    name passed, and so did a host device, an `--add-host` entry and shared host
#    PID/IPC. Each control below is a real inspect document the daemon could
#    return; the positive control is the container this collector asks for.
readback="${root}/scripts/evidence/container_readback.py"
[[ -f "${readback}" ]] || fail "missing ${readback}"
readback_dir="${tmpdir}/readback"
mkdir -p "${readback_dir}"

write_readback_fixtures() {
  python3 - "${readback_dir}" "$1" <<'FIXTURES'
import json
import sys
from pathlib import Path

base = Path(sys.argv[1])
mutation = sys.argv[2]
container = [
    {
        "Name": "/facetheory-evidence-ts-floor-node22-1",
        "HostConfig": {
            "NetworkMode": "facetheory-evidence-egress",
            "Binds": [
                "/srcroot:/src:ro",
                "/srcroot/gov-infra/evidence/records:/out",
                "/srcroot/.evidence-local:/out-local",
            ],
            "Tmpfs": {"/tmp": "", "/root/.npm": ""},
            "CapDrop": ["ALL"],
            "CapAdd": ["CHOWN"],
            "SecurityOpt": ["no-new-privileges:true"],
            "PidsLimit": 2048,
            "Privileged": False,
            "Devices": [],
            "ExtraHosts": [],
            "PidMode": "",
            "IpcMode": "private",
            "UTSMode": "",
            "UsernsMode": "",
            "CgroupnsMode": "private",
            "PortBindings": {},
        },
        "Config": {"Env": ["PATH=/usr/bin", "AWS_ACCESS_KEY_ID=", "CI=1"]},
        "NetworkSettings": {
            "Networks": {"facetheory-evidence-egress": {"IPAddress": "172.20.0.2"}}
        },
    }
]
network = [
    {
        "Name": "facetheory-evidence-egress",
        "Driver": "bridge",
        "Internal": True,
        "EnableIPv6": False,
        "Attachable": False,
        "Ingress": False,
        "Options": {},
        "IPAM": {"Config": [{"Subnet": "172.20.0.0/16", "Gateway": "172.20.0.1"}]},
        "Containers": {"abc123": {"Name": "facetheory-evidence-ts-floor-node22-1"}},
    }
]
scope = {"container": container[0], "network": network[0]}
exec(mutation, {"scope": scope})  # noqa: S102 - the test supplies the expression
(base / "container.json").write_text(json.dumps(container), encoding="utf-8")
(base / "network.json").write_text(json.dumps(network), encoding="utf-8")
FIXTURES
}

readback_case() {
  # readback_case LABEL pass|refuse NEEDLE MUTATION [EGRESS]
  local label="$1"
  local expectation="$2"
  local needle="$3"
  local mutation="$4"
  local egress="${5:-restricted}"
  local output status
  cases=$((cases + 1))
  write_readback_fixtures "${mutation}"
  set +e
  output="$(python3 "${readback}" \
    --container-inspect "${readback_dir}/container.json" \
    --network-inspect "${readback_dir}/network.json" \
    --egress "${egress}" \
    --network-name facetheory-evidence-egress \
    --source-root /srcroot \
    --evidence-root /srcroot/gov-infra/evidence/records \
    --log-root /srcroot/.evidence-local \
    --scrub-env AWS_ACCESS_KEY_ID 2>&1)"
  status=$?
  set -e
  if [[ "${expectation}" == "pass" ]]; then
    [[ ${status} -eq 0 ]] || {
      printf '%s\n' "${output}" >&2
      fail "${label}: expected the readback to accept it"
    }
  else
    [[ ${status} -ne 0 ]] || fail "${label}: expected a refusal, got exit 0"
    grep -Fq -- "${needle}" <<<"${output}" || {
      printf '%s\n' "${output}" >&2
      fail "${label}: missing ${needle}"
    }
  fi
  echo "test-collect-in-container-isolation: PASS ${label}"
}

readback_case "a genuine internal egress network and the asked-for container pass" \
  pass "" 'pass'
readback_case "a non-internal bridge carrying the encoded name is refused" \
  refuse "is not internal" 'scope["network"]["Internal"] = False'
readback_case "a host device is refused" \
  refuse "declares devices" \
  'scope["container"]["HostConfig"]["Devices"] = [{"PathOnHost": "/dev/kvm", "PathInContainer": "/dev/kvm"}]'
readback_case "an added host entry is refused" \
  refuse "declares extraHosts" \
  'scope["container"]["HostConfig"]["ExtraHosts"] = ["host.docker.internal:host-gateway"]'
readback_case "sharing the host pid namespace is refused" \
  refuse "pidMode" \
  'scope["container"]["HostConfig"]["PidMode"] = "host"'
readback_case "sharing the host ipc namespace is refused" \
  refuse "ipcMode" \
  'scope["container"]["HostConfig"]["IpcMode"] = "host"'
readback_case "a NAT option on the network is refused" \
  refuse "untrusted option" \
  'scope["network"]["Options"] = {"com.docker.network.bridge.enable_ip_masquerade": "true"}'
readback_case "an undeclared peer on the network is refused" \
  refuse "outside allowedPeers" \
  'scope["network"]["Containers"]["def456"] = {"Name": "someone-else"}'
readback_case "a mount outside the reviewed set is refused" \
  refuse "mounts outside the reviewed set" \
  'scope["container"]["HostConfig"]["Binds"].append("/:/host")'
readback_case "a credential that reached the container is refused" \
  refuse "credentials reached the container" \
  'scope["container"]["Config"]["Env"].append("AWS_ACCESS_KEY_ID=leaked")'

# The collector's own profiles declare `nat`, because their commands install
# dependencies and no-egress would not be truthful for them. That declaration is
# verified from the daemon too: a user-defined bridge is accepted, and the shape
# that would make the claim false - the daemon default, an internal network, a
# host binding, disabled masquerading - is refused by name.
nat_bridge='scope["network"]["Internal"] = False'
readback_case "a declared egress network that is the user-defined bridge passes" \
  pass "" "${nat_bridge}" nat
readback_case "an egress network that is actually internal is refused" \
  refuse "a declared egress network is not internal" \
  'scope["network"]["Internal"] = True' nat
readback_case "an egress network named after the daemon default is refused" \
  refuse "is a daemon default" \
  'scope["network"]["Internal"] = False; scope["network"]["Name"] = "bridge"' nat
readback_case "an egress network that disables masquerading is refused" \
  refuse "disables masquerading" \
  'scope["network"]["Internal"] = False; scope["network"]["Options"] = {"com.docker.network.bridge.enable_ip_masquerade": "false"}' nat
readback_case "an egress network publishing a host binding is refused" \
  refuse "untrusted option" \
  'scope["network"]["Internal"] = False; scope["network"]["Options"] = {"com.docker.network.bridge.host_binding_ipv4": "0.0.0.0"}' nat

# 10. The remediation for a missing network has to produce an internal network:
#     `docker network create --driver bridge` alone creates a NAT bridge.
cases=$((cases + 1))
grep -Fq -- "docker network create --driver bridge --internal" "${subject}" ||
  fail "the missing-network remediation must tell the operator to create an --internal network"
echo "test-collect-in-container-isolation: PASS the remediation creates an internal network"

echo "test-collect-in-container-isolation: PASS (${cases} cases)"
