#!/usr/bin/env bash
# Purpose: produce one gate's evidence record inside the digest-pinned Linux
# container its proof profile declares.
#
# A floor profile is a claim about a Linux environment that the macOS producing
# host cannot satisfy, so the collector runs inside the container that profile
# names. The image is pinned by digest in scripts/evidence/validation-gates.json
# and is selected from there, never from an argument: the record and the image
# that produced it cannot drift apart.
#
# The container gets a read-only mount of this checkout and copies it to a
# writable tree of its own, so nothing but the finished record reaches the host
# worktree. The copy is byte-faithful for every tracked input; the excluded
# paths (node_modules, dist, coverage) are ignored build state, so the record
# produced here verifies against the host checkout.
#
# Collection inside the container is incremental: an applicable record copied in
# with the checkout is reused and the gate's commands do not run. `--force`
# re-executes them, which is what makes a container run a fresh reproduction
# rather than a re-verification of the record the tree already carries.
#
# Usage: scripts/evidence/collect-in-container.sh --gate <gate-id> --profile <profile-id> [--force]
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${repo_root}"

gate=""
profile=""
force=false
print_command=false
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
    --force)
      force=true
      shift
      ;;
    --print-command)
      print_command=true
      shift
      ;;
    --help|-h)
      cat <<'USAGE'
usage: scripts/evidence/collect-in-container.sh --gate <gate-id> --profile <profile-id> [--force] [--print-command]

Produces the named gate's record for a container-bound proof profile. The image
digest, platform and profile declarations come from
scripts/evidence/validation-gates.json. An applicable record copied in with the
checkout is reused; --force re-executes the gate's commands.
USAGE
      exit 0
      ;;
    *)
      echo "collect-in-container: FAIL (unknown argument: $1)" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${gate}" || -z "${profile}" ]]; then
  echo "collect-in-container: FAIL (--gate and --profile are required)" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "collect-in-container: BLOCKED (docker is not on PATH)" >&2
  exit 2
fi

read -r image container_platform evidence_directory local_log_directory network_egress network_name <<EOF
$(python3 - "${gate}" "${profile}" <<'PY'
import json
import sys
from pathlib import Path

gate, profile = sys.argv[1], sys.argv[2]
registry = json.loads(Path("scripts/evidence/validation-gates.json").read_text(encoding="utf-8"))
entry = registry.get("gates", {}).get(gate)
if entry is None:
    raise SystemExit(f"collect-in-container: FAIL (unknown gate {gate!r})")
if profile not in (entry.get("profiles") or ["default"]):
    raise SystemExit(f"collect-in-container: FAIL (gate {gate!r} does not declare profile {profile!r})")
declaration = registry.get("proofProfiles", {}).get(profile) or {}
image = str(declaration.get("image") or "")
platform = str(declaration.get("containerPlatform") or "")
if not image.startswith("sha256:") and "@sha256:" not in image:
    raise SystemExit(f"collect-in-container: FAIL (profile {profile!r} has no digest-pinned image)")
if not platform:
    raise SystemExit(f"collect-in-container: FAIL (profile {profile!r} has no containerPlatform)")

# The egress policy is encoded, not implied: a profile must say whether its
# commands run with no network at all or on a named, restricted network. An
# absent declaration is refused rather than defaulted, because a silent default
# is how a container ends up with whatever egress the host happened to have.
isolation = declaration.get("isolation") or {}
egress = str(isolation.get("networkEgress") or "")
if egress not in ("none", "restricted"):
    raise SystemExit(
        f"collect-in-container: FAIL (profile {profile!r} must declare isolation.networkEgress "
        "as 'none' or 'restricted'; no default is assumed)"
    )
network = str(isolation.get("networkName") or "")
if egress == "restricted" and not network:
    raise SystemExit(
        f"collect-in-container: FAIL (profile {profile!r} declares restricted egress without "
        "isolation.networkName, so the network it runs on is not encoded"
    )
if egress == "none" and network:
    raise SystemExit(
        f"collect-in-container: FAIL (profile {profile!r} declares networkEgress 'none' with a "
        "networkName; the two declarations contradict each other)"
    )
print(
    image,
    platform,
    registry["evidenceDirectory"].strip("/"),
    registry["localLogDirectory"].strip("/"),
    egress,
    network or "-",
)
PY
)
EOF

if [[ -z "${image}" || -z "${container_platform}" || -z "${evidence_directory}" ]]; then
  echo "collect-in-container: FAIL (could not resolve the profile's image from the registry)" >&2
  exit 1
fi
[[ -n "${network_egress}" ]] || {
  echo "collect-in-container: FAIL (could not resolve the profile's encoded egress policy)" >&2
  exit 1
}

mkdir -p "${repo_root}/${evidence_directory}" "${repo_root}/${local_log_directory}"

# The container runs as root. Hand the finished records back with the checkout's
# ownership so the host worktree stays writable and the records commit cleanly.
host_uid="$(id -u)"
host_gid="$(id -g)"

echo "collect-in-container: gate=${gate} profile=${profile} image=${image} platform=${container_platform} egress=${network_egress}${network_name:+ network=${network_name}}" >&2

# Isolation, spelled out rather than assumed:
#
#   --network none|NAME   the encoded egress policy; nothing is inherited
#   --cap-drop ALL        no capabilities to spend
#   --security-opt no-new-privileges
#                         setuid binaries inside the image cannot gain any
#   --pids-limit          a fork bomb cannot exhaust the host
#   no host home          the npm cache is a container tmpfs, and no host
#                         directory other than the checkout and the two output
#                         directories is mounted
#   credential scrub      ambient cloud/CI credentials are passed as empty
#                         values, never inherited, and the run refuses to start
#                         if any of them is set on the host
#   sentinels             the container proves absence of a host home, an ssh
#                         directory, cloud credential files and a container
#                         socket before a single gate command runs
#
# The trade-off is deliberate: the collector executes repository content, so the
# authority it can reach is the authority a reviewer has to trust.
credential_sentinels=(
  AWS_ACCESS_KEY_ID
  AWS_SECRET_ACCESS_KEY
  AWS_SESSION_TOKEN
  AWS_SECURITY_TOKEN
  AWS_PROFILE
  AWS_CONFIG_FILE
  AWS_SHARED_CREDENTIALS_FILE
  AWS_CONTAINER_CREDENTIALS_RELATIVE_URI
  AWS_CONTAINER_CREDENTIALS_FULL_URI
  AWS_WEB_IDENTITY_TOKEN_FILE
  AWS_ROLE_ARN
  GITHUB_TOKEN
  GH_TOKEN
  NPM_TOKEN
  GOOGLE_APPLICATION_CREDENTIALS
  AZURE_CLIENT_SECRET
)

leaked=()
for name in "${credential_sentinels[@]}"; do
  if [[ -n "${!name:-}" ]]; then
    leaked+=("${name}")
  fi
done
if (( ${#leaked[@]} > 0 )); then
  echo "collect-in-container: FAIL (refusing to run untrusted gate commands with ambient credentials set: ${leaked[*]}; unset them, or use a lease once a governed bounded lease is declared)" >&2
  exit 1
fi

container_env_args=()
for name in "${credential_sentinels[@]}"; do
  container_env_args+=(-e "${name}=")
done

network_args=(--network none)
if [[ "${network_egress}" == "restricted" ]]; then
  network_args=(--network "${network_name}")
fi

docker_args=(
  create
  --platform "${container_platform}"
  "${network_args[@]}"
  --cap-drop ALL
  # The one capability granted, and the one use for it: the finished records are
  # handed back with the checkout's ownership so the host worktree stays writable.
  # Everything else -- raw sockets, mounts, module loading, ptrace -- stays
  # dropped. `linux-root` is the profile that genuinely needs privilege, so
  # running the collector as the invoking uid is not an option for every profile.
  --cap-add CHOWN
  --security-opt no-new-privileges
  --pids-limit 2048
  -e CI=1
  -e "EVIDENCE_FORCE=${force}"
  -e "EVIDENCE_GATE=${gate}"
  -e "EVIDENCE_PROFILE=${profile}"
  -e "EVIDENCE_DIRECTORY=${evidence_directory}"
  -e "EVIDENCE_LOCAL_LOGS=${local_log_directory}"
  -e "HOST_UID=${host_uid}"
  -e "HOST_GID=${host_gid}"
  "${container_env_args[@]}"
  --tmpfs /tmp:rw,size=2g
  --tmpfs /root/.npm:rw,size=4g
  -v "${repo_root}:/src:ro"
  -v "${repo_root}/${evidence_directory}:/out"
  -v "${repo_root}/${local_log_directory}:/out-local"
)

if [[ "${print_command}" == "true" ]]; then
  printf 'docker'
  for argument in "${docker_args[@]}" "${image}"; do
    printf ' %q' "${argument}"
  done
  printf ' bash -lc <isolation script>\n'
  exit 0
fi

# A declared network that does not exist would otherwise surface as a daemon
# error mid-collection; name the encoded policy and how to satisfy it instead.
if [[ "${network_egress}" == "restricted" ]]; then
  if ! docker network inspect "${network_name}" >/dev/null 2>&1; then
    echo "collect-in-container: FAIL (the profile's encoded egress network '${network_name}' does not exist on this container runtime; create it with 'docker network create --driver bridge ${network_name}' or change the profile's isolation declaration)" >&2
    exit 1
  fi
fi

isolation_script='
    set -euo pipefail

    # Sentinels: prove the isolation the record will claim. Any hit is a hard
    # failure, because a gate that ran with host authority did not run isolated.
    violations=()
    if [[ -n "${HOME:-}" && -d "${HOME}" ]]; then
      for probe in .ssh .aws .config/gcloud .config/gh .docker; do
        [[ -e "${HOME}/${probe}" ]] && violations+=("host home contains ${probe}")
      done
    fi
    # `/src` is the read-only checkout the collector copies from, so its `.git`
    # is part of the reviewed input and is not copied into the work tree (see the
    # tar excludes). A container socket or a mounted host home is not.
    for probe in /var/run/docker.sock /run/docker.sock /var/run/podman/podman.sock; do
      [[ -e "${probe}" ]] && violations+=("${probe} is visible")
    done
    for name in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN GITHUB_TOKEN GH_TOKEN NPM_TOKEN GOOGLE_APPLICATION_CREDENTIALS; do
      [[ -n "${!name:-}" ]] && violations+=("${name} is set")
    done
    if (( ${#violations[@]} > 0 )); then
      printf "collect-in-container: FAIL (isolation violated: %s)\n" "${violations[*]}" >&2
      exit 1
    fi
    echo "collect-in-container: isolation verified (no host home, no socket, no ambient credentials)"

    work=/work
    rm -rf "${work}"
    mkdir -p "${work}"

    # Byte-faithful copy of every tracked input; ignored build state is skipped
    # so the copy stays small and the host tree is never written.
    tar -C /src -cf - \
      --exclude=./node_modules \
      --exclude=./ts/node_modules \
      --exclude=./infra/apptheory-ssr-site/node_modules \
      --exclude=./infra/apptheory-ssg-isr-site/node_modules \
      --exclude=./ts/coverage \
      --exclude=./ts/dist \
      --exclude=./dist \
      --exclude=./docs/_site \
      --exclude=./.git \
      . | tar -C "${work}" -xf -

    cd "${work}"

    # Temporary space stays off the work tree (an untracked directory would make
    # the tree dirty and the collector refuses a dirty tree) and off the small
    # /tmp tmpfs, which cannot hold a packed tarball with coverage output.
    export TMPDIR=/var/tmp/facetheory-collector
    mkdir -p "${TMPDIR}"

    # The checkout is a git worktree whose .git file points at the parent
    # repository, which is not mounted here. A local repository over the same
    # file set gives the collector its git-backed input enumeration and a clean
    # tree; the record binds content digests, not commits.
    git init -q .
    git -c user.email=evidence@facetheory.invalid -c user.name=evidence \
      -c commit.gpgsign=false add -A
    git -c user.email=evidence@facetheory.invalid -c user.name=evidence \
      -c commit.gpgsign=false commit -qm "evidence snapshot"

    collect_args=(--gate "${EVIDENCE_GATE}" --profile "${EVIDENCE_PROFILE}")
    if [[ "${EVIDENCE_FORCE:-false}" == "true" ]]; then
      collect_args+=(--force)
    fi
    # A failing gate still leaves its log and its record behind: the log is what
    # a reader needs in order to see why the gate failed, and dropping it here
    # would turn a diagnosable failure into a digest with no content.
    collect_status=0
    bash scripts/evidence/collect.sh "${collect_args[@]}" || collect_status=$?

    cp -a "${work}/${EVIDENCE_DIRECTORY}/." /out/

    # The record references its command log by digest. Keep the log where the
    # record points at it, so a reviewer can read what actually ran instead of
    # trusting a digest alone. Ignored by git; never part of a records commit.
    if [[ -d "${work}/${EVIDENCE_LOCAL_LOGS}" ]]; then
      cp -a "${work}/${EVIDENCE_LOCAL_LOGS}/." /out-local/
    fi

    chown -R "${HOST_UID:-0}:${HOST_GID:-0}" /out /out-local

    exit "${collect_status}"
  '

# Create, then read the daemon's own view back, then start. The isolation a
# record will claim is not assumed from the argument list: a flag the daemon
# ignored, a mount it added, a capability that survived the drop or a credential
# it inherited is refused before a single gate command runs. What was observed is
# printed, and the collection log the record points at by digest carries it into
# review.
container_id="$(docker "${docker_args[@]}" "${image}" bash -lc "${isolation_script}")"
cleanup_container() {
  docker rm -f "${container_id}" >/dev/null 2>&1 || true
}
trap cleanup_container EXIT

inspect_json="$(mktemp)"
docker inspect --type container "${container_id}" >"${inspect_json}"
facts_status=0
python3 - "${inspect_json}" "${network_egress}" "${network_name}" \
  "${repo_root}" "${repo_root}/${evidence_directory}" "${repo_root}/${local_log_directory}" <<'PY' || facts_status=$?
import json
import sys

(
    inspect_path,
    egress,
    network_name,
    source_root,
    evidence_root,
    log_root,
) = sys.argv[1:7]

with open(inspect_path, encoding="utf-8") as handle:
    data = json.load(handle)
entry = data[0] if isinstance(data, list) else data
host = entry.get("HostConfig") or {}
config = entry.get("Config") or {}

problems: list[str] = []

expected_mode = "none" if egress == "none" else network_name
observed_mode = str(host.get("NetworkMode") or "")
if observed_mode != expected_mode:
    problems.append(
        f"network mode is {observed_mode!r}, the profile declares {expected_mode!r}"
    )

if host.get("Privileged"):
    problems.append("the container is privileged")

cap_drop = {str(value).upper() for value in host.get("CapDrop") or []}
if "ALL" not in cap_drop:
    problems.append(f"no capability was dropped (CapDrop={sorted(cap_drop)})")

# The daemon normalises capability names to their CAP_ form, so compare the
# normalised name rather than one spelling of it.
cap_add = sorted(
    str(value).upper().removeprefix("CAP_") for value in host.get("CapAdd") or []
)
if cap_add != ["CHOWN"]:
    problems.append(f"capabilities were added beyond CHOWN: {cap_add}")

security = [str(value) for value in host.get("SecurityOpt") or []]
if not any(value.startswith("no-new-privileges") for value in security):
    problems.append("no-new-privileges is absent")

pids_limit = host.get("PidsLimit")
if pids_limit is None or int(pids_limit) != 2048:
    problems.append(f"the process limit is {pids_limit!r}, not 2048")

allowed_binds = {
    f"{source_root}:/src:ro",
    f"{evidence_root}:/out",
    f"{log_root}:/out-local",
}
binds = [str(value) for value in host.get("Binds") or []]
unexpected_binds = [value for value in binds if value not in allowed_binds]
if unexpected_binds:
    problems.append(f"mounts outside the reviewed set: {unexpected_binds}")
for required_bind in allowed_binds:
    if required_bind not in binds:
        problems.append(f"missing reviewed mount: {required_bind}")

tmpfs = sorted(str(key) for key in (host.get("Tmpfs") or {}))
if tmpfs != ["/root/.npm", "/tmp"]:
    problems.append(f"tmpfs mounts are {tmpfs}, not the reviewed set")

credential_names = {
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_SECURITY_TOKEN",
    "AWS_PROFILE",
    "AWS_CONFIG_FILE",
    "AWS_SHARED_CREDENTIALS_FILE",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_ROLE_ARN",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "NPM_TOKEN",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "AZURE_CLIENT_SECRET",
}
inherited = []
for item in config.get("Env") or []:
    name, _, value = str(item).partition("=")
    if name in credential_names and value:
        inherited.append(name)
if inherited:
    problems.append(f"credentials reached the container: {sorted(inherited)}")

observation = (
    f"network={observed_mode} privileged={bool(host.get('Privileged'))} "
    f"capDrop={sorted(cap_drop)} capAdd={cap_add} "
    f"securityOpt={security} pidsLimit={pids_limit} "
    f"binds={binds} tmpfs={tmpfs} credentialEnv={sorted(inherited)}"
)

if problems:
    print("collect-in-container: FAIL (isolation readback)", file=sys.stderr)
    print(f"observed: {observation}", file=sys.stderr)
    for problem in problems:
        print(f"- {problem}", file=sys.stderr)
    raise SystemExit(1)

print(f"collect-in-container: isolation readback verified ({observation})", file=sys.stderr)
PY
rm -f "${inspect_json}"

if (( facts_status != 0 )); then
  echo "collect-in-container: FAIL (the container the daemon built is not the container the profile declared; nothing ran)" >&2
  exit 1
fi

collector_status=0
docker start -a "${container_id}" || collector_status=$?

if (( collector_status != 0 )); then
  echo "collect-in-container: FAIL (the gate exited ${collector_status} under isolation; its log is in ${local_log_directory}/)" >&2
  exit "${collector_status}"
fi

echo "collect-in-container: wrote ${evidence_directory}/${gate}/${profile}.json" >&2
