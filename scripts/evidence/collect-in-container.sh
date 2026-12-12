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
# Which container daemon runs the container is selected per command by the
# released `apptheory-local docker-profile` the manifest pins, and applied as an
# exported DOCKER_HOST with DOCKER_CONTEXT, DOCKER_TLS_VERIFY and DOCKER_CERT_PATH
# removed from every child. No docker context is switched and no colima profile
# is started or stopped, so the host's docker configuration is never modified.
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
if egress not in ("none", "restricted", "nat"):
    raise SystemExit(
        f"collect-in-container: FAIL (profile {profile!r} must declare isolation.networkEgress "
        "as 'none', 'restricted' or 'nat'; no default is assumed)"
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
if egress != "none" and not network:
    raise SystemExit(
        f"collect-in-container: FAIL (profile {profile!r} declares networkEgress {egress!r} "
        "without isolation.networkName, so the network it runs on is not encoded"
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
if [[ "${network_egress}" != "none" ]]; then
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

# Every docker command below reaches the daemon this selection names, and no
# other. The selection is the released runner's -- `apptheory-local
# docker-profile`, pinned by the manifest -- so this collector, the Node harness
# and every other Theory Cloud consumer choose a daemon the same way, by the
# architecture the proof profile declares.
#
# DOCKER_HOST is *exported*, not assigned: a plain assignment would stay in this
# shell and each child `docker` would fall back to whatever context happens to
# be current, which is how a proof silently lands on the wrong daemon. The three
# steering variables are removed for the same reason in reverse -- an inherited
# DOCKER_CONTEXT overrides DOCKER_HOST outright, and a stale DOCKER_TLS_VERIFY
# or DOCKER_CERT_PATH makes the child fail against a unix socket (TableTheory
# SAN-937-01 / ADV-937-04: the fix is the exported selection, not a wrapper).
#
# Nothing here switches a docker context or starts or stops a colima profile, so
# the host's ~/.docker/config.json and every colima profile stay exactly as the
# operator left them.
if ! command -v node >/dev/null 2>&1; then
  echo "collect-in-container: BLOCKED (node is not on PATH; the pinned apptheory-local makes the container daemon selection)" >&2
  exit 2
fi

if ! docker_profile_env="$(node scripts/local/docker-profile.mjs --format env)"; then
  echo "collect-in-container: BLOCKED (the pinned apptheory-local selected no container daemon for this profile's platform '${container_platform}'; see the selection error above)" >&2
  exit 2
fi
selection_note="$(grep -m1 '^# container daemon:' <<<"${docker_profile_env}" || true)"
eval "${docker_profile_env}"
# Defensive, and deliberately not redundant: the selection has to be exported
# and the steering variables absent no matter what the emitter prints, so the
# invariant is asserted here rather than trusted to one line of output.
export DOCKER_HOST
unset DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH
echo "collect-in-container: ${selection_note#\# }"

# Read the selection back from a real client. The profile names an image
# platform; a daemon that serves a different architecture would fail later,
# mid-collection, with an exec-format error instead of naming the mismatch.
if ! observed_arch="$(docker version --format '{{.Server.Arch}}')"; then
  echo "collect-in-container: BLOCKED (the selected daemon at ${DOCKER_HOST} did not answer 'docker version')" >&2
  exit 2
fi
if [[ "${observed_arch}" != "${container_platform#linux/}" ]]; then
  echo "collect-in-container: FAIL (the selected daemon at ${DOCKER_HOST} serves ${observed_arch}, but this profile's containerPlatform is '${container_platform}'; select a daemon of that architecture rather than creating a container the daemon cannot execute)" >&2
  exit 1
fi

# A declared network that does not exist would otherwise surface as a daemon
# error mid-collection; name the encoded policy and how to satisfy it instead.
if [[ "${network_egress}" != "none" ]]; then
  if ! docker network inspect "${network_name}" >/dev/null 2>&1; then
    if [[ "${network_egress}" == "restricted" ]]; then
      echo "collect-in-container: FAIL (the profile's encoded egress network '${network_name}' does not exist on this container runtime; create it with 'docker network create --driver bridge --internal ${network_name}', which is what makes it internal, or change the profile's isolation declaration)" >&2
    else
      echo "collect-in-container: FAIL (the profile's encoded egress network '${network_name}' does not exist on this container runtime; create it with 'docker network create --driver bridge ${network_name}', which is a user-defined bridge rather than the daemon default 'bridge', or change the profile's isolation declaration)" >&2
    fi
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

# The network the container joined is read from the daemon too, in restricted
# mode: the encoded name is not the property. A non-internal bridge of the same
# name carries NAT, and a name-only check accepted it before ADV-680-R1-2.
network_json=""
if [[ "${network_egress}" != "none" ]]; then
  network_json="$(mktemp)"
  docker network inspect "${network_name}" >"${network_json}"
fi

# The credential names this collector scrubs are the names the readback checks:
# one list, so "the container got no credential" is a statement about the names
# this script actually stripped.
scrub_env_args=()
for name in "${credential_sentinels[@]}"; do
  scrub_env_args+=(--scrub-env "${name}")
done

readback_args=(
  --container-inspect "${inspect_json}"
  --egress "${network_egress}"
  --source-root "${repo_root}"
  --evidence-root "${repo_root}/${evidence_directory}"
  --log-root "${repo_root}/${local_log_directory}"
  "${scrub_env_args[@]}"
)
if [[ "${network_egress}" != "none" ]]; then
  readback_args+=(--network-name "${network_name}" --network-inspect "${network_json}")
fi

facts_status=0
python3 "${repo_root}/scripts/evidence/container_readback.py" "${readback_args[@]}" ||
  facts_status=$?
rm -f "${inspect_json}"
if [[ -n "${network_json}" ]]; then
  rm -f "${network_json}"
fi

if (( facts_status != 0 )); then
  echo "collect-in-container: FAIL (isolation readback: the container the daemon built is not the container the profile declared; nothing ran)" >&2
  exit 1
fi

collector_status=0
docker start -a "${container_id}" || collector_status=$?

if (( collector_status != 0 )); then
  echo "collect-in-container: FAIL (the gate exited ${collector_status} under isolation; its log is in ${local_log_directory}/)" >&2
  exit "${collector_status}"
fi

echo "collect-in-container: wrote ${evidence_directory}/${gate}/${profile}.json" >&2
