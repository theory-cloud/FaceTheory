#!/usr/bin/env python3
"""Isolated execution for the FaceTheory review-only evidence producer.

The finding this module answers is that the existing local collectors execute
tree-owned commands with ambient steward-host authority. The execution contract
the attestation binds to is:

* the executed source is the **committed** tree exported into a fresh workspace,
  never the working tree, so an uncommitted edit cannot influence a record;
* the child environment is an explicit allowlist, so no ambient cloud, forge,
  SSH-agent or container-API credential reaches an executed command;
* the workspace lives outside the host home, and no host home or container
  socket path is handed to the child (both are refused, not merely unset);
* the plan, the toolchain lock files and every command's argv are digest-bound;
* the commands run inside an **enforced** network-denied container: the encoded
  containment profile in `isolation-profile.json` pins the image by digest and
  the container is created with `--network none`, so there is no interface,
  route or resolver that could carry a packet off the host.

`network_egress` is not a label this module writes. It is *derived* from facts the
runner observes: the container runtime's own topology readback (`NetworkMode`,
network endpoints, port bindings, mounts, capability drops, the image digest that
was actually used) plus a negative egress probe executed inside the same
container. A run that cannot prove the declared mode - because there is no
runtime, because the probe reached something, or because the observed topology
disagrees with what was declared - is refused rather than labelled.

What this module does **not** do, and does not claim: it is not a filesystem or
kernel sandbox beyond the container's own boundary, and it says nothing about the
host kernel, the container runtime's integrity or the network path of the machine
running the container. Making the evidence merge-eligible is a separate, later
change.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

PLAN_KEYS = {"planVersion", "id", "toolchainLock", "commands", "description"}
COMMAND_KEYS = {"gate", "profile", "argv", "timeoutSeconds"}
GATE_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
PROFILE_RE = re.compile(r"^[a-z0-9][a-z0-9.-]*$")

# Environment names that carry ambient authority. The child environment is an
# allowlist so these can never appear; the list exists so a probe can *prove*
# absence rather than trust the allowlist by construction.
FORBIDDEN_ENV_EXACT = {
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_PROFILE",
    "AWS_SHARED_CREDENTIALS_FILE",
    "AWS_CONFIG_FILE",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "DOCKER_HOST",
    "DOCKER_CONFIG",
    "DOCKER_TLS_VERIFY",
    "SSH_AUTH_SOCK",
    "KUBECONFIG",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "AZURE_CLIENT_SECRET",
    "NPM_TOKEN",
    "NODE_AUTH_TOKEN",
    "NPM_CONFIG__AUTH",
    "YARN_NPM_AUTH_TOKEN",
    "PYPI_TOKEN",
    "PIP_INDEX_URL",
    "PIP_EXTRA_INDEX_URL",
    "PIP_CERT",
    "PIP_CLIENT_CERT",
    "TWINE_PASSWORD",
    "POETRY_PYPI_TOKEN_PYPI",
    "CODECOV_TOKEN",
    "SONAR_TOKEN",
    "VAULT_TOKEN",
    "VAULT_ADDR",
    "TF_TOKEN",
    "GITLAB_TOKEN",
    "BITBUCKET_TOKEN",
    "GIT_ASKPASS",
    "SSH_ASKPASS",
    "NETRC",
    "DOCKER_AUTH_CONFIG",
    "GITHUB_APP_PRIVATE_KEY",
    "SIGNING_KEY",
    "CI_JOB_JWT",
    "CI_JOB_TOKEN",
    "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
    "ACTIONS_ID_TOKEN_REQUEST_URL",
}
FORBIDDEN_ENV_PREFIXES = (
    "AWS_",
    "DOCKER_",
    "GH_",
    "GITHUB_",
    "SSH_",
    "KUBE",
    "AZURE_",
    "GOOGLE_",
    "NPM_",
    "NODE_",
    "YARN_",
    "PYPI_",
    "POETRY_",
    "TWINE_",
    "GEM_",
    "MAVEN_",
    "GRADLE_",
    "CODECOV_",
    "SONAR_",
    "VAULT_",
    "TF_",
    "GITLAB_",
    "BITBUCKET_",
    "NIX_",
    "GPG_",
    "SIGNING_",
    "CI_",
    "ACTIONS_",
    "RUNNER_",
)
# The name families that carry a credential whatever the tool is. The exact and
# prefix lists above are the names this repository has seen; these catch the ones
# nobody has listed yet, which is what "complete" has to mean for a sentinel list
# that exists to prove absence rather than to enumerate a toolchain.
FORBIDDEN_ENV_SUFFIXES = (
    "_TOKEN",
    "_SECRET",
    "_SECRETS",
    "_PASSWORD",
    "_PASSWD",
    "_KEY",
    "_KEYS",
    "_API_KEY",
    "_ACCESS_KEY",
    "_ACCESS_TOKEN",
    "_PRIVATE_KEY",
    "_CREDENTIALS",
    "_CREDENTIAL",
    "_AUTH",
    "_AUTH_TOKEN",
    "_PAT",
    "_SIGNING_KEY",
    "_JWT",
    "_TICKET",
)

SOCKET_PATHS = ("/var/run/docker.sock", "/run/docker.sock", "/run/podman/podman.sock")

SHELL_PROGRAMS = {"sh", "bash", "dash", "zsh", "ksh", "csh", "fish", "cmd", "powershell", "pwsh"}

HOST_HOME_SENTINEL = ".facetheory-attestation-host-home-sentinel"
CREDENTIAL_SENTINEL_LABEL = "SYNTHETICCANA6RY-CREDENTIAL-SENTINEL"

# The prefix every workspace this harness creates carries, and the only name
# shape `remove_workspace` will remove. It is a constant rather than a literal in
# two places so the directory that is created and the directory that may be
# deleted cannot drift apart.
WORKSPACE_PREFIX = "facetheory-attestation-work-"


class IsolationError(Exception):
    """A refused plan or an isolation invariant that did not hold."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


@dataclass(frozen=True)
class CommandResult:
    gate: str
    profile: str
    argv: tuple[str, ...]
    exit_code: int
    started_at: str
    completed_at: str
    log_path: Path
    log_sha256: str
    log_bytes: int

    def argv_sha256(self) -> str:
        return "sha256:" + hashlib.sha256(json.dumps(list(self.argv)).encode("utf-8")).hexdigest()


@dataclass
class ExecutionBundle:
    execution_id: str
    plan: dict[str, Any]
    plan_sha256: str
    source_sha: str
    source_tree: str
    ref: str
    event_name: str
    runner_kind: str
    started_at: str
    completed_at: str
    toolchain: list[dict[str, str]]
    toolchain_sha256: str
    commands: list[CommandResult] = field(default_factory=list)
    sentinels: dict[str, Any] = field(default_factory=dict)
    image_digest: str = ""
    containment_backend: str = ""
    containment_profile_sha256: str = ""
    workspace: Path | None = None
    home: Path | None = None
    log_dir: Path | None = None


def utc_timestamp() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def canonical_json(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")


def digest_bytes(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def require(condition: bool, code: str, message: str) -> None:
    if not condition:
        raise IsolationError(code, message)


# --- Plan validation --------------------------------------------------------


def load_plan(path: Path) -> dict[str, Any]:
    try:
        plan = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise IsolationError("plan-missing", f"no plan at {path}") from exc
    except json.JSONDecodeError as exc:
        raise IsolationError("plan-invalid", f"{path}: {exc}") from exc
    plan_errors(plan)
    return plan


def plan_errors(plan: Any) -> None:
    """Refuse a plan the producer cannot execute exactly as declared."""
    require(isinstance(plan, dict), "plan-invalid", "a plan must be an object")
    unknown = set(plan) - PLAN_KEYS
    require(not unknown, "plan-unknown-key", f"plan carries undeclared keys {sorted(unknown)}")
    missing = {"planVersion", "id", "toolchainLock", "commands"} - set(plan)
    require(not missing, "plan-missing-key", f"plan is missing {sorted(missing)}")
    require(plan["planVersion"] == 1, "plan-invalid", "planVersion must be 1")
    require(
        isinstance(plan["id"], str) and GATE_RE.fullmatch(plan["id"]) is not None,
        "plan-invalid",
        "plan id must be a lowercase identifier",
    )
    require(
        isinstance(plan["toolchainLock"], list) and plan["toolchainLock"],
        "plan-invalid",
        "toolchainLock must be a nonempty path array",
    )
    require(
        isinstance(plan["commands"], list) and plan["commands"],
        "plan-invalid",
        "a plan declares at least one command",
    )
    seen: set[tuple[str, str]] = set()
    for index, command in enumerate(plan["commands"]):
        label = f"plan.commands[{index}]"
        require(isinstance(command, dict), "plan-invalid", f"{label} must be an object")
        unknown = set(command) - COMMAND_KEYS
        require(not unknown, "plan-unknown-key", f"{label} carries undeclared keys {sorted(unknown)}")
        missing = {"gate", "profile", "argv"} - set(command)
        require(not missing, "plan-missing-key", f"{label} is missing {sorted(missing)}")
        require(
            GATE_RE.fullmatch(str(command["gate"])) is not None,
            "plan-invalid",
            f"{label}.gate must be a lowercase identifier",
        )
        require(
            PROFILE_RE.fullmatch(str(command["profile"])) is not None,
            "plan-invalid",
            f"{label}.profile must be a lowercase identifier",
        )
        argv = command["argv"]
        require(
            isinstance(argv, list) and argv and all(isinstance(item, str) and item for item in argv),
            "plan-invalid",
            f"{label}.argv must be a nonempty string array",
        )
        require(
            Path(argv[0]).name not in SHELL_PROGRAMS,
            "plan-invalid",
            f"{label}.argv must not route through a shell",
        )
        pair = (str(command["gate"]), str(command["profile"]))
        require(pair not in seen, "plan-invalid", f"{label} duplicates gate/profile {pair}")
        seen.add(pair)
        timeout = command.get("timeoutSeconds", 1800)
        require(
            isinstance(timeout, int) and not isinstance(timeout, bool) and 0 < timeout <= 7200,
            "plan-invalid",
            f"{label}.timeoutSeconds must be an integer from 1 to 7200",
        )


# --- Environment and path isolation ----------------------------------------


def sanitized_env(home: Path, tmpdir: Path) -> dict[str, str]:
    """The complete child environment: an allowlist, never a copy."""
    return {
        "PATH": "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": str(home),
        "TMPDIR": str(tmpdir),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "TZ": "UTC",
        "PYTHONDONTWRITEBYTECODE": "1",
        # The executed commands must not reach a package registry, a cloud API or
        # an interactive credential helper from inside the isolated run.
        "PIP_NO_INPUT": "1",
        "npm_config_offline": "true",
        "NO_COLOR": "1",
    }


def env_violations(env: dict[str, str], host_home: Path) -> list[str]:
    violations: list[str] = []
    for key, value in env.items():
        if key in FORBIDDEN_ENV_EXACT or key.startswith(FORBIDDEN_ENV_PREFIXES):
            violations.append(f"environment carries ambient authority: {key}")
        if key.endswith(FORBIDDEN_ENV_SUFFIXES):
            violations.append(f"environment carries credential-shaped name: {key}")
        if CREDENTIAL_SENTINEL_LABEL in value:
            violations.append(f"environment carries a credential sentinel: {key}")
        if str(host_home) and str(host_home) in value:
            violations.append(f"environment points at the host home: {key}")
        for socket in SOCKET_PATHS:
            if socket in value:
                violations.append(f"environment points at a container socket: {key}")
    return violations


def mount_violations(mounts: Iterable[str], host_home: Path) -> list[str]:
    """Every declared bind mount is checked; a socket or the home is refused."""
    violations: list[str] = []
    for mount in mounts:
        parts = str(mount).split(":")
        source = parts[0]
        if source in SOCKET_PATHS or any(source.endswith(socket) for socket in SOCKET_PATHS):
            violations.append(f"a container socket is mounted: {mount}")
        if Path(source) == host_home or str(source) == str(host_home):
            violations.append(f"the host home is mounted: {mount}")
        if "docker.sock" in str(mount):
            violations.append(f"a container socket is mounted: {mount}")
    return violations


def ambient_env_names(env: dict[str, str]) -> list[str]:
    """The ambient-authority variable names present in an environment."""
    return sorted(
        key
        for key in env
        if key in FORBIDDEN_ENV_EXACT
        or key.startswith(FORBIDDEN_ENV_PREFIXES)
        or key.endswith(FORBIDDEN_ENV_SUFFIXES)
    )


# --- Encoded containment profile ---------------------------------------------
#
# The mode is not a constant this module writes into a document. It is an encoded
# profile that says what must be *proved*, and `network_egress` in the evidence is
# derived from the facts a run observed.

PROFILE_KEYS = {
    "profileVersion",
    "id",
    "description",
    "networkEgress",
    "backend",
    "runtimePrograms",
    "image",
    "probe",
    "container",
    # The encoded network properties a `restricted` mode has to prove. Absent
    # for `none`, where there is no network to describe.
    "network",
}
PROFILE_REQUIRED_KEYS = PROFILE_KEYS - {"network"}
IMAGE_KEYS = {"reference", "digest"}
PROBE_KEYS = {"dnsNames", "tcpTargets", "connectTimeoutSeconds"}
CONTAINER_KEYS = {
    "user",
    "workdir",
    "capDrop",
    "securityOptions",
    "lifetimeSeconds",
    "cleanupGraceSeconds",
}
NETWORK_KEYS = {"name", "driver", "internal", "allowedPeers"}
# Only modes that are enforced end to end can be claimed, and each of them is
# enforced by a property the runtime also reports, so the claim is checkable
# rather than assertable:
#
#   none        the container is created with `--network none`; there is no
#               interface but the loopback, no route and no resolver.
#   restricted  the container is attached to exactly one bridge network that the
#               daemon reports as `Internal`, so it has an address on that subnet
#               and no gateway off it, and every route inside it stays in the
#               declared subnet or in the encoded peer allowlist. A network that
#               is merely *named* something is not restricted: the properties are
#               read back from `docker network inspect`, which is why a network
#               called `bridge` cannot pass by name.
ENFORCED_EGRESS_MODES = ("none", "restricted")
NETWORK_MODE_NONE = "none"
# Host-configuration surfaces that carry authority or a path out of the declared
# containment even when the network mode looks right. Each was accepted silently
# before ADV-680-R0-2: a container with no network can still reach the metadata
# endpoint through `--add-host`, can hold a host device, and can share the host
# pid or ipc namespace.
FORBIDDEN_HOST_SURFACES = (
    "devices",
    "extraHosts",
    "pidMode",
    "ipcMode",
    "utsMode",
    "usernsMode",
    "cgroupnsMode",
)
PRIVATE_NAMESPACE_MODES = frozenset({"", "private", "shareable", "host-private"})
# Network options that put NAT, a gateway or a host binding back onto a network
# the profile declared internal.
UNTRUSTED_NETWORK_OPTION_PREFIXES = (
    "com.docker.network.bridge.enable_ip_masquerade",
    "com.docker.network.bridge.gateway_mode_ipv4",
    "com.docker.network.bridge.gateway_mode_ipv6",
    "com.docker.network.bridge.host_binding_ipv4",
    "com.docker.network.bridge.default_bridge",
)
UNTRUSTED_NETWORK_DRIVERS = frozenset({"host", "macvlan", "ipvlan", "overlay", "null"})
DIGEST_PATTERN = re.compile(r"^sha256:[a-f0-9]{64}$")
LOOPBACK_INTERFACE = "lo"

# Executed *inside* the containment. It reports what the network really looks
# like from where the plan runs: the interfaces it has, the routes it has, whether
# a name resolves and whether a connection completes. The producer derives the
# mode from this report and refuses on anything but a provable "none".
PROBE_PROGRAM = """\
import json
import os
import socket
import sys

config = json.loads(sys.argv[1])
facts = {}
try:
    facts["interfaces"] = sorted(os.listdir("/sys/class/net"))
except OSError as exc:
    facts["interfacesError"] = type(exc).__name__
try:
    with open("/proc/net/route", encoding="utf-8") as handle:
        lines = handle.read().strip().splitlines()[1:]
except OSError as exc:
    facts["routesError"] = type(exc).__name__
    lines = None
if lines is not None:
    entries = []
    for line in lines:
        parts = line.split()
        if len(parts) >= 2:
            entries.append({"iface": parts[0], "destination": parts[1]})
    facts["routes"] = entries
    facts["defaultRoute"] = any(item["destination"] == "00000000" for item in entries)
timeout = int(config["connectTimeoutSeconds"])
facts["dns"] = []
for name in config["dnsNames"]:
    try:
        socket.getaddrinfo(name, 443, proto=socket.IPPROTO_TCP)
        facts["dns"].append({"name": name, "result": "resolved"})
    except OSError as exc:
        facts["dns"].append({"name": name, "result": "failed", "error": type(exc).__name__})
facts["tcp"] = []
for target in config["tcpTargets"]:
    host, _, port = target.rpartition(":")
    try:
        connection = socket.create_connection((host, int(port)), timeout=timeout)
    except OSError as exc:
        facts["tcp"].append({"target": target, "result": "failed", "error": type(exc).__name__})
        continue
    connection.close()
    facts["tcp"].append({"target": target, "result": "connected"})
print(json.dumps(facts, sort_keys=True))
"""

# Executed inside the containment: proves the plan's own workspace is writable by
# the user the plan runs as, then removes what it wrote so the tree digest is
# unmoved. A containment whose workspace is only root-writable is refused rather
# than discovered later as an unrelated failure.
WORKSPACE_WRITE_PROGRAM = """\
import os
import sys

probe = os.path.join(sys.argv[1], ".workspace-writable")
with open(probe, "w", encoding="utf-8") as handle:
    handle.write("probe")
os.unlink(probe)
print("writable")
"""

# Executed on both sides of the container copy: the digest of the exported tree as
# the child will see it. Identical source on both sides, so "the executed tree is
# the committed tree" is a compared fact rather than an assumption.
TREE_DIGEST_PROGRAM = """\
import hashlib
import os
import sys

root = sys.argv[1]
skip = {".home", ".tmp", ".logs"}
entries = []
for base, directories, files in os.walk(root):
    directories[:] = sorted(item for item in directories if item not in skip)
    for name in sorted(files):
        path = os.path.join(base, name)
        relative = os.path.relpath(path, root).replace(os.sep, "/")
        parts = relative.split("/")
        if parts and parts[0] in skip:
            continue
        with open(path, "rb") as handle:
            digest = hashlib.sha256(handle.read()).hexdigest()
        entries.append("%s %s" % (relative, digest))
entries.sort()
print(hashlib.sha256("\\n".join(entries).encode("utf-8")).hexdigest())
"""


@dataclass(frozen=True)
class ContainmentProfile:
    id: str
    network_egress: str
    backend: str
    runtime_programs: tuple[str, ...]
    image_reference: str
    image_digest: str
    dns_names: tuple[str, ...]
    tcp_targets: tuple[str, ...]
    connect_timeout: int
    user: str
    workdir: str
    cap_drop: tuple[str, ...]
    security_options: tuple[str, ...]
    lifetime_seconds: int
    cleanup_grace_seconds: int
    sha256: str
    network_name: str = ""
    network_driver: str = ""
    network_internal: bool = False
    network_allowed_peers: tuple[str, ...] = ()


def load_containment_profile(path: Path | None = None) -> ContainmentProfile:
    """Load and refuse a containment profile the producer cannot prove."""
    if path is None:
        # The lane's bundled profile was removed with the lane. A caller that
        # wants a profile compared names the file it means; there is no default
        # left to silently load.
        raise IsolationError(
            "containment-profile-invalid",
            "load_containment_profile needs an explicit profile path",
        )
    location = Path(path)
    try:
        raw = json.loads(location.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise IsolationError("containment-profile-invalid", f"no profile at {location}") from exc
    except json.JSONDecodeError as exc:
        raise IsolationError("containment-profile-invalid", f"{location}: {exc}") from exc
    require(isinstance(raw, dict), "containment-profile-invalid", "the profile must be an object")
    unknown = set(raw) - PROFILE_KEYS
    require(
        not unknown,
        "containment-profile-invalid",
        f"the profile carries undeclared keys {sorted(unknown)}",
    )
    missing = PROFILE_REQUIRED_KEYS - set(raw)
    require(
        not missing,
        "containment-profile-invalid",
        f"the profile is missing {sorted(missing)}",
    )
    require(raw["profileVersion"] == 1, "containment-profile-invalid", "profileVersion must be 1")
    require(
        isinstance(raw["id"], str) and GATE_RE.fullmatch(raw["id"]) is not None,
        "containment-profile-invalid",
        "the profile id must be a lowercase identifier",
    )
    mode = raw["networkEgress"]
    require(
        mode in ENFORCED_EGRESS_MODES,
        "network-egress-unsupported",
        f"networkEgress {mode!r} is not an enforced mode; this lane implements "
        f"{list(ENFORCED_EGRESS_MODES)} and refuses instead of labelling anything else",
    )
    # The network properties are part of the encoded contract, not something the
    # producer decides at run time: a `restricted` profile must say which network,
    # which driver, that it is internal, and which peers it allows. A `none`
    # profile must not carry a network at all, because there is nothing to attach.
    network = raw.get("network")
    network_name = ""
    network_driver = ""
    network_internal = False
    network_allowed_peers: tuple[str, ...] = ()
    if mode == "restricted":
        require(
            isinstance(network, dict),
            "containment-profile-invalid",
            "a restricted profile must declare the network it is restricted to",
        )
        require(
            set(network) == NETWORK_KEYS,
            "containment-profile-invalid",
            f"network must carry exactly {sorted(NETWORK_KEYS)}",
        )
        network_name = str(network["name"])
        require(
            bool(network_name) and network_name not in (NETWORK_MODE_NONE, "bridge", "host"),
            "containment-profile-invalid",
            f"network.name {network_name!r} is a daemon default, not a declared containment",
        )
        network_driver = str(network["driver"])
        require(
            network_driver == "bridge" and network_driver not in UNTRUSTED_NETWORK_DRIVERS,
            "containment-profile-invalid",
            f"network.driver {network_driver!r} must be 'bridge': any other driver carries a "
            "host or overlay path this lane cannot prove is closed",
        )
        require(
            network["internal"] is True,
            "containment-profile-invalid",
            "network.internal must be true: an internal network is what removes the path off it",
        )
        network_internal = True
        network_allowed_peers = _string_tuple(network["allowedPeers"], "network.allowedPeers")
    else:
        require(
            network is None,
            "containment-profile-invalid",
            f"a {mode!r} profile carries no network block; there is nothing to attach to",
        )
    require(
        raw["backend"] == "container",
        "containment-profile-invalid",
        "backend must be container: an unenforced context cannot be claimed",
    )
    runtime_programs = _string_tuple(raw["runtimePrograms"], "runtimePrograms")
    require(bool(runtime_programs), "containment-profile-invalid", "runtimePrograms is empty")
    image = raw["image"]
    require(isinstance(image, dict), "containment-profile-invalid", "image must be an object")
    require(
        set(image) == IMAGE_KEYS,
        "containment-profile-invalid",
        f"image must carry exactly {sorted(IMAGE_KEYS)}",
    )
    digest = str(image["digest"])
    require(
        DIGEST_PATTERN.fullmatch(digest) is not None,
        "containment-image-unpinned",
        "image.digest must be a full sha256 digest",
    )
    reference = str(image["reference"])
    require(
        reference.endswith("@" + digest),
        "containment-image-unpinned",
        "image.reference must pin the declared digest; a tag alone can move",
    )
    probe = raw["probe"]
    require(isinstance(probe, dict), "containment-profile-invalid", "probe must be an object")
    require(
        set(probe) == PROBE_KEYS,
        "containment-profile-invalid",
        f"probe must carry exactly {sorted(PROBE_KEYS)}",
    )
    dns_names = _string_tuple(probe["dnsNames"], "probe.dnsNames")
    tcp_targets = _string_tuple(probe["tcpTargets"], "probe.tcpTargets")
    require(dns_names, "containment-profile-invalid", "probe.dnsNames is empty")
    require(tcp_targets, "containment-profile-invalid", "probe.tcpTargets is empty")
    for target in tcp_targets:
        host, _, port = target.rpartition(":")
        require(
            bool(host) and port.isdigit(),
            "containment-profile-invalid",
            f"probe.tcpTargets entry {target!r} is not host:port",
        )
    timeout = probe["connectTimeoutSeconds"]
    require(
        isinstance(timeout, int) and not isinstance(timeout, bool) and 0 < timeout <= 60,
        "containment-profile-invalid",
        "probe.connectTimeoutSeconds must be an integer from 1 to 60",
    )
    container = raw["container"]
    require(isinstance(container, dict), "containment-profile-invalid", "container must be an object")
    require(
        set(container) == CONTAINER_KEYS,
        "containment-profile-invalid",
        f"container must carry exactly {sorted(CONTAINER_KEYS)}",
    )
    cap_drop = _string_tuple(container["capDrop"], "container.capDrop")
    require(
        "ALL" in cap_drop,
        "containment-profile-invalid",
        "container.capDrop must drop ALL capabilities",
    )
    security_options = _string_tuple(container["securityOptions"], "container.securityOptions")
    require(
        "no-new-privileges" in security_options,
        "containment-profile-invalid",
        "container.securityOptions must set no-new-privileges",
    )
    workdir = str(container["workdir"])
    require(
        workdir.startswith("/") and ".." not in workdir,
        "containment-profile-invalid",
        "container.workdir must be an absolute path without traversal",
    )
    lifetime = container["lifetimeSeconds"]
    require(
        isinstance(lifetime, int) and not isinstance(lifetime, bool) and 60 <= lifetime <= 21600,
        "containment-profile-invalid",
        "container.lifetimeSeconds must be an integer from 60 to 21600",
    )
    grace = container["cleanupGraceSeconds"]
    require(
        isinstance(grace, int) and not isinstance(grace, bool) and 0 < grace <= 600,
        "containment-profile-invalid",
        "container.cleanupGraceSeconds must be an integer from 1 to 600",
    )
    return ContainmentProfile(
        id=str(raw["id"]),
        network_egress=str(mode),
        backend=str(raw["backend"]),
        runtime_programs=runtime_programs,
        image_reference=reference,
        image_digest=digest,
        dns_names=dns_names,
        tcp_targets=tcp_targets,
        connect_timeout=int(timeout),
        user=str(container["user"]),
        workdir=workdir,
        cap_drop=cap_drop,
        security_options=security_options,
        lifetime_seconds=int(lifetime),
        cleanup_grace_seconds=int(grace),
        sha256=digest_bytes(Path(location).read_bytes()),
        network_name=network_name,
        network_driver=network_driver,
        network_internal=network_internal if mode == "restricted" else False,
        network_allowed_peers=network_allowed_peers,
    )


def _string_tuple(value: Any, label: str) -> tuple[str, ...]:
    require(
        isinstance(value, list) and all(isinstance(item, str) and item for item in value),
        "containment-profile-invalid",
        f"{label} must be a string array",
    )
    return tuple(str(item) for item in value)


# --- Observed network facts ---------------------------------------------------


def observed_egress(observed: dict[str, Any]) -> str:
    """Derive the egress mode from facts; never from what a caller declared.

    `none` needs the loopback interface alone, no route at all and no completed
    name or connection attempt. `restricted` needs a container attached to one
    internal network - read back from the daemon, not from its name - whose every
    route stays inside the declared subnet, with no default route and no
    completed external attempt. Anything else is `reachable`.
    """
    interfaces = observed.get("interfaces")
    routes = observed.get("routes")
    dns = observed.get("dns")
    tcp = observed.get("tcp")
    if not isinstance(interfaces, list) or not isinstance(routes, list):
        return "unknown"
    if not dns or not tcp:
        return "unknown"
    if observed.get("interfacesError") or observed.get("routesError"):
        return "unknown"
    attempted = (
        any(entry.get("result") != "failed" for entry in dns)
        or any(entry.get("result") != "failed" for entry in tcp)
    )
    if attempted or observed.get("defaultRoute") is not False:
        return "reachable"
    if not routes and all(name == LOOPBACK_INTERFACE for name in interfaces):
        return NETWORK_MODE_NONE
    # A restricted containment still has an address and a subnet route. What it
    # may not have is a route off the declared network, and the properties that
    # make that true have to come from the daemon's own description of it.
    docker_network = observed.get("dockerNetwork")
    if isinstance(docker_network, dict) and not network_inspect_errors(docker_network):
        return "restricted"
    return "reachable"


def network_inspect_errors(
    network: dict[str, Any],
    *,
    owner: str = "",
    allowed_peers: tuple[str, ...] | None = None,
) -> list[str]:
    """Every property `restricted` needs, read from `docker network inspect`.

    The name is not the property. A network called `bridge` is the daemon's
    default bridge and carries NAT off the host; a network the producer created
    with `--internal` has no path out. Both are one dictionary here, so the check
    is over what the daemon says the network *is*.

    An internal network still carries an IPAM gateway *address*: Docker assigns
    one inside the subnet and it is not a route off the host. Refusing it refused
    the real thing (`ADV-680-R1-3`), so the property judged here is `Internal`
    plus the absence of every option that puts NAT or a host binding back, and the
    gateway is recorded as a fact. Only the plan's own container and the peers the
    profile declares may be attached: an undeclared peer is a second member of a
    containment that claims to hold one execution.
    """
    errors: list[str] = []
    if not isinstance(network, dict):
        return ["the network description is not an object"]
    name = network.get("Name")
    if not isinstance(name, str) or not name:
        errors.append(
            "the network description carries no Name, so it cannot be the declared network"
        )
        name = ""
    if "Internal" not in network:
        errors.append(
            f"the network {name!r} does not report Internal, so it cannot prove it is internal"
        )
    elif network.get("Internal") is not True:
        errors.append(
            f"the network {name!r} is not internal, so it carries a gateway off the host"
        )
    driver = network.get("Driver")
    if not isinstance(driver, str) or not driver:
        errors.append(f"the network {name!r} does not report a Driver")
    elif driver != "bridge" or driver in UNTRUSTED_NETWORK_DRIVERS:
        errors.append(f"the network {name!r} uses driver {driver!r}, not 'bridge'")
    for flag in ("EnableIPv6", "Attachable", "Ingress"):
        value = network.get(flag)
        if value is not None and value is not False:
            errors.append(f"the network {name!r} sets {flag}={value!r}")
    options = network.get("Options")
    if options is None:
        options = {}
    if not isinstance(options, dict):
        errors.append(f"the network {name!r} carries options that are not an object")
        options = {}
    for key, value in sorted(options.items()):
        lowered = str(key).lower()
        if any(lowered.startswith(prefix) for prefix in UNTRUSTED_NETWORK_OPTION_PREFIXES):
            errors.append(
                f"the network {name!r} sets the untrusted option {key}={value!r}"
            )
    ipam = network.get("IPAM")
    if not isinstance(ipam, dict):
        errors.append(f"the network {name!r} does not report IPAM, so it declares no subnet")
        ipam = {}
    configs = ipam.get("Config")
    if not isinstance(configs, list):
        errors.append(
            f"the network {name!r} reports IPAM.Config as {type(configs).__name__}, not a list"
        )
        configs = []
    subnets: list[str] = []
    for entry in configs:
        if not isinstance(entry, dict):
            errors.append(
                f"the network {name!r} reports an IPAM entry that is not an object: {entry!r}"
            )
            continue
        if entry.get("Subnet"):
            subnets.append(str(entry["Subnet"]))
    if not subnets:
        errors.append(f"the network {name!r} declares no subnet, so it has no topology to prove")
    containers = network.get("Containers")
    if containers is None:
        containers = {}
    if not isinstance(containers, dict):
        errors.append(
            f"the network {name!r} reports Containers as {type(containers).__name__}, not a mapping"
        )
        containers = {}
    owner_name = str(owner or network.get("owner") or "")
    allowed = (
        tuple(str(peer) for peer in network.get("allowedPeers") or ())
        if allowed_peers is None
        else tuple(str(peer) for peer in allowed_peers)
    )
    peers: list[str] = []
    for key, value in sorted(containers.items()):
        if isinstance(value, dict):
            peers.append(str(value.get("Name") or key))
        else:
            peers.append(str(value or key))
    unexpected = [
        peer
        for peer in peers
        if peer != owner_name
        and peer not in allowed
        # A document that does not record which member is the plan's own can only
        # be judged when there is exactly one: two unnamed members is a peer.
        and not (not owner_name and len(peers) == 1)
    ]
    if unexpected:
        errors.append(
            f"the network {name!r} carries containers outside allowedPeers "
            f"{sorted(allowed)}: {unexpected}; a restricted containment admits only the "
            "declared peers"
        )
    return errors


def network_nat_errors(
    network: dict[str, Any],
    *,
    owner: str = "",
    allowed_peers: tuple[str, ...] | None = None,
) -> list[str]:
    """Every property a declared *egress* network needs, read from the daemon.

    The attestation containment claims `restricted`: an internal network with no
    path off the subnet. The gate collector is a different claim. Its commands
    install dependencies (`npm ci`) and fetch pinned toolchains, so no-egress is
    not truthful for them; the profile declares `nat` instead, and this is the
    property set that makes the declaration checkable rather than a name - a
    dedicated user-defined bridge, not the daemon default `bridge`, with the flags
    and options that would publish a host binding refused, masquerading not
    disabled, one subnet, and no peer but the plan's own container.

    These properties pin the shape the declaration names; they do not restrict
    destinations. `nat` is destination-unrestricted - masquerading is on, so the
    container reaches whatever the host routes, including the bridge gateway
    address - which is why it is a non-attested local source-evidence mode and
    never appears in `ENFORCED_EGRESS_MODES`. The authority containment for such
    a profile is the credential scrub and the remaining topology controls, not
    reachability.

    `Internal` must be *false*. A network that is internal cannot be the declared
    egress path, and refusing the disagreement in both directions is what keeps
    the two modes from drifting into one another.
    """
    errors: list[str] = []
    if not isinstance(network, dict):
        return ["the network description is not an object"]
    name = network.get("Name")
    if not isinstance(name, str) or not name:
        errors.append(
            "the network description carries no Name, so it cannot be the declared network"
        )
        name = ""
    elif name in (NETWORK_MODE_NONE, "bridge", "host"):
        errors.append(
            f"the network {name!r} is a daemon default, not a declared egress network"
        )
    if "Internal" not in network:
        errors.append(
            f"the network {name!r} does not report Internal, so it cannot prove it is not internal"
        )
    elif network.get("Internal") is not False:
        errors.append(
            f"the network {name!r} reports Internal={network.get('Internal')!r}, but a declared "
            "egress network is not internal"
        )
    driver = network.get("Driver")
    if not isinstance(driver, str) or not driver:
        errors.append(f"the network {name!r} does not report a Driver")
    elif driver != "bridge" or driver in UNTRUSTED_NETWORK_DRIVERS:
        errors.append(f"the network {name!r} uses driver {driver!r}, not 'bridge'")
    for flag in ("EnableIPv6", "Attachable", "Ingress"):
        value = network.get(flag)
        if value is not None and value is not False:
            errors.append(f"the network {name!r} sets {flag}={value!r}")
    options = network.get("Options")
    if options is None:
        options = {}
    if not isinstance(options, dict):
        errors.append(f"the network {name!r} carries options that are not an object")
        options = {}
    for key, value in sorted(options.items()):
        lowered = str(key).lower()
        if any(lowered.startswith(prefix) for prefix in UNTRUSTED_NETWORK_OPTION_PREFIXES):
            errors.append(f"the network {name!r} sets the untrusted option {key}={value!r}")
    masquerade = str(
        options.get("com.docker.network.bridge.enable_ip_masquerade", "")
    ).lower()
    if masquerade in ("false", "0", "no"):
        errors.append(
            f"the network {name!r} disables masquerading, so it has no route off its own subnet "
            "and is not the destination-unrestricted egress network the declaration names"
        )
    ipam = network.get("IPAM")
    if not isinstance(ipam, dict):
        errors.append(f"the network {name!r} does not report IPAM, so it declares no subnet")
        ipam = {}
    configs = ipam.get("Config")
    if not isinstance(configs, list):
        errors.append(
            f"the network {name!r} reports IPAM.Config as {type(configs).__name__}, not a list"
        )
        configs = []
    subnets = [
        str(entry["Subnet"])
        for entry in configs
        if isinstance(entry, dict) and entry.get("Subnet")
    ]
    if not subnets:
        errors.append(f"the network {name!r} declares no subnet, so it has no topology to prove")
    containers = network.get("Containers")
    if containers is None:
        containers = {}
    if not isinstance(containers, dict):
        errors.append(
            f"the network {name!r} reports Containers as {type(containers).__name__}, not a mapping"
        )
        containers = {}
    owner_name = str(owner or network.get("owner") or "")
    allowed = (
        tuple(str(peer) for peer in network.get("allowedPeers") or ())
        if allowed_peers is None
        else tuple(str(peer) for peer in allowed_peers)
    )
    peers: list[str] = []
    for key, value in sorted(containers.items()):
        peers.append(str((value or {}).get("Name") or key) if isinstance(value, dict) else str(value))
    unexpected = [
        peer
        for peer in peers
        if peer != owner_name
        and peer not in allowed
        and not (not owner_name and len(peers) == 1)
    ]
    if unexpected:
        errors.append(
            f"the network {name!r} carries containers outside allowedPeers "
            f"{sorted(allowed)}: {unexpected}; the declared egress network carries this "
            "containment and nothing else"
        )
    return errors


def container_network_errors(
    container: dict[str, Any], *, network_mode: str, network_name: str = ""
) -> list[str]:
    """The container is on exactly the declared network and nothing else."""
    errors: list[str] = []
    if str(container.get("networkMode")) != network_mode:
        errors.append(
            f"the container network mode is {container.get('networkMode')!r}, not {network_mode!r}"
        )
    networks = container.get("networks")
    if isinstance(networks, list):
        if len(networks) != 1:
            errors.append(f"the container is attached to {networks!r}, not exactly one network")
        elif network_name and networks[0] != network_name:
            errors.append(
                f"the container is attached to {networks[0]!r}, not the declared {network_name!r}"
            )
    return errors


def container_topology_errors(
    container: dict[str, Any], *, network_mode: str = NETWORK_MODE_NONE, network_name: str = ""
) -> list[str]:
    """Every declared-versus-observed disagreement about the container."""
    errors: list[str] = container_network_errors(
        container, network_mode=network_mode, network_name=network_name
    )
    for endpoint in container.get("networkEndpoints") or []:
        if network_mode == NETWORK_MODE_NONE:
            errors.append(f"the container has a network endpoint: {endpoint}")
    for port in container.get("portBindings") or []:
        errors.append(f"the container publishes a port: {port}")
    for mount in container.get("mounts") or []:
        errors.append(f"the container mounts a host path: {mount}")
    for surface in FORBIDDEN_HOST_SURFACES:
        value = container.get(surface)
        if surface in ("pidMode", "ipcMode", "utsMode", "usernsMode", "cgroupnsMode"):
            if str(value or "") not in PRIVATE_NAMESPACE_MODES:
                errors.append(f"the container shares the host {surface} namespace: {value}")
            continue
        if value:
            errors.append(f"the container declares {surface}: {value}")
    if container.get("privileged"):
        errors.append("the container is privileged")
    if "ALL" not in (container.get("capDrop") or []):
        errors.append("the container does not drop all capabilities")
    if "no-new-privileges" not in (container.get("securityOptions") or []):
        errors.append("the container does not set no-new-privileges")
    return errors


def require_proven_egress(
    declared: str,
    observed: dict[str, Any],
    *,
    profile: ContainmentProfile | None = None,
) -> None:
    """Fail closed unless the observed facts prove the declared egress mode."""
    require(
        declared in ENFORCED_EGRESS_MODES,
        "network-egress-unsupported",
        f"networkEgress {declared!r} is not an enforced mode",
    )
    # Re-derived here rather than trusted from the report: a recorded mode that
    # disagrees with the facts it claims to describe is itself a mismatch.
    derived = observed_egress(observed)
    recorded = observed.get("egress")
    require(
        derived != "unknown",
        "egress-unobserved",
        "the network topology could not be observed, so no egress mode can be claimed",
    )
    require(
        recorded in (None, derived),
        "network-egress-mismatch",
        f"the recorded mode {recorded!r} disagrees with the observed facts ({derived!r})",
    )
    require(
        derived != "reachable",
        "egress-not-isolated",
        f"the executed context can still reach the network: {json.dumps(observed, sort_keys=True)[:600]}",
    )
    require(
        derived == declared,
        "network-egress-mismatch",
        f"the declared egress mode is {declared!r} but the observed facts say {derived!r}",
    )
    for name in observed.get("dns") or []:
        require(
            name.get("result") == "failed",
            "egress-not-isolated",
            f"a name resolved inside the containment: {name.get('name')}",
        )
    for entry in observed.get("tcp") or []:
        require(
            entry.get("result") == "failed",
            "egress-not-isolated",
            f"a connection completed inside the containment: {entry.get('target')}",
        )
    require(
        isinstance(observed.get("interfaces"), list),
        "egress-unobserved",
        "the interface list was not observed",
    )
    require(
        observed.get("defaultRoute") is False,
        "egress-not-isolated",
        "the containment has a default route",
    )
    if declared == NETWORK_MODE_NONE:
        require(
            all(name == LOOPBACK_INTERFACE for name in observed["interfaces"]),
            "egress-not-isolated",
            f"the containment has a non-loopback interface: {observed['interfaces']}",
        )
        require(
            not observed.get("routes"),
            "egress-not-isolated",
            f"the containment has routes: {observed.get('routes')}",
        )
    else:
        # A restricted containment keeps only loopback plus the one interface the
        # internal network gives it, and its routes may stay inside that subnet.
        require(
            isinstance(profile, ContainmentProfile) and bool(profile.network_name),
            "network-egress-unsupported",
            "a restricted claim needs the profile that declares its network",
        )
        extra = [name for name in observed["interfaces"] if name not in (LOOPBACK_INTERFACE, "eth0")]
        require(
            not extra,
            "egress-not-isolated",
            f"the containment has interfaces outside its one internal network: {extra}",
        )
        # Every route has to belong to the one interface the internal network
        # gave the container. A route on any other interface is a path the
        # profile did not declare, and the default route is already refused.
        for route in observed.get("routes") or []:
            entry = route if isinstance(route, dict) else {}
            require(
                str(entry.get("iface") or "") == "eth0",
                "egress-not-isolated",
                f"the containment has a route on an interface outside its internal "
                f"network: {entry}",
            )
        network = observed.get("dockerNetwork")
        require(
            isinstance(network, dict),
            "egress-unobserved",
            "the executed context did not read the network back from the daemon, so a "
            "restricted claim is unproven",
        )
        network_errors = network_inspect_errors(network)
        require(not network_errors, "network-egress-mismatch", "; ".join(network_errors))
        require(
            str(network.get("Name") or "") == profile.network_name,
            "network-egress-mismatch",
            f"the daemon described the network {network.get('Name')!r}, not the declared "
            f"{profile.network_name!r}",
        )
    container = observed.get("container")
    if container is not None:
        errors = container_topology_errors(
            container,
            network_mode=(
                profile.network_name if declared == "restricted" and profile else NETWORK_MODE_NONE
            ),
            network_name=(profile.network_name if declared == "restricted" and profile else ""),
        )
        require(not errors, "network-egress-mismatch", "; ".join(errors))


def probe_network(*, profile: ContainmentProfile, run_probe) -> dict[str, Any]:
    """Run the negative egress probe through the runner and derive the mode.

    `run_probe` is the containment's own runner, so the probe executes in exactly
    the context the plan will execute in.
    """
    config = json.dumps(
        {
            "dnsNames": list(profile.dns_names),
            "tcpTargets": list(profile.tcp_targets),
            "connectTimeoutSeconds": profile.connect_timeout,
        },
        sort_keys=True,
    )
    result = run_probe(["python3", "-c", PROBE_PROGRAM, config], timeout=120)
    require(
        result.returncode == 0,
        "egress-unobserved",
        f"the egress probe exited {result.returncode}: {(result.stderr or result.stdout or '').strip()[:400]}",
    )
    payload = (result.stdout or "").strip().splitlines()
    require(bool(payload), "egress-unobserved", "the egress probe produced no report")
    try:
        observed = json.loads(payload[-1])
    except json.JSONDecodeError as exc:
        raise IsolationError("egress-unobserved", f"the egress probe report is not JSON: {exc}") from exc
    require(
        isinstance(observed, dict),
        "egress-unobserved",
        "the egress probe report is not an object",
    )
    require(
        len(observed.get("dns") or []) == len(profile.dns_names),
        "egress-unobserved",
        "the egress probe did not attempt every encoded name resolution",
    )
    require(
        len(observed.get("tcp") or []) == len(profile.tcp_targets),
        "egress-unobserved",
        "the egress probe did not attempt every encoded connection",
    )
    observed["probe"] = {
        "dnsNames": list(profile.dns_names),
        "tcpTargets": list(profile.tcp_targets),
        "connectTimeoutSeconds": profile.connect_timeout,
    }
    observed["egress"] = observed_egress(observed)
    return observed


# --- The lane's readback of the records it wrote -------------------------------
#
# One implementation, used by the lane on the documents it just produced and by the
# isolation controls, which run it against the record shape this lane replaced.
# That is what keeps "the label-only record fails here" a tested fact rather than a
# claim about a commit nobody can run any more.


def review_only_evidence_errors(
    execution: dict[str, Any],
    attestation_document: dict[str, Any],
    *,
    required_mode: str = "none",
) -> list[str]:
    """Every way a produced record fails to prove the enforced egress mode."""
    problems: list[str] = []
    run = (execution.get("execution") or {}) if isinstance(execution, dict) else {}
    runner = run.get("runner") or {}
    record = run.get("isolation") or {}
    network = record.get("network") or {}

    if runner.get("network_egress") != required_mode:
        problems.append(
            f"the manifest runner network_egress is {runner.get('network_egress')!r}, not the "
            f"enforced {required_mode!r}"
        )
    attested = ((attestation_document.get("execution") or {}).get("runner") or {}).get(
        "network_egress"
    )
    if attested != required_mode:
        problems.append(
            f"the attestation declares network_egress {attested!r}, not {required_mode!r}"
        )
    if record.get("networkEgress") != required_mode:
        problems.append(
            f"the sentinel record says networkEgress {record.get('networkEgress')!r}, "
            f"not the enforced {required_mode!r}"
        )
    if network.get("egress") != required_mode:
        problems.append(f"the derived network facts say egress {network.get('egress')!r}")
    if network.get("interfaces") != [LOOPBACK_INTERFACE]:
        problems.append(
            f"the containment interfaces are {network.get('interfaces')!r}, not the loopback "
            "interface alone"
        )
    if network.get("defaultRoute") is not False or network.get("routes"):
        problems.append("the containment still has a route")
    names = network.get("dns") or []
    targets = network.get("tcp") or []
    if not names or not targets:
        problems.append("the run recorded no negative egress attempt at all")
    for item in names:
        if item.get("result") != "failed":
            problems.append(f"a name resolved inside the containment: {item.get('name')!r}")
    for item in targets:
        if item.get("result") != "failed":
            problems.append(f"a connection completed inside the containment: {item.get('target')!r}")

    container = network.get("container") or {}
    if not container:
        problems.append("the run does not record the container topology it executed in")
    else:
        problems.extend(container_topology_errors(container))
        if container.get("workspaceWritable") is not True:
            problems.append("the run does not record a writable executed workspace")

    image = network.get("image") or {}
    observed_digest = str(image.get("observedDigest") or "")
    if observed_digest != image.get("declaredDigest") or not DIGEST_PATTERN.fullmatch(
        observed_digest
    ):
        problems.append("the run does not record the digest-pinned image it resolved")
    if not DIGEST_PATTERN.fullmatch(str(runner.get("image_sha256") or "")):
        problems.append("the run does not name the image digest it used")

    for key in ("host_socket_mounted", "host_home_mounted"):
        if runner.get(key) is not False:
            problems.append(f"the manifest runner reports {key}={runner.get(key)!r}")
    if record.get("hostHomeMounted") is not False:
        problems.append("the run reports the host home as mounted")
    if record.get("hostSocketMounted") is not False:
        problems.append("the run reports a host socket as mounted")
    if record.get("credentialEnvNames"):
        problems.append(f"the run carried credential variables: {record['credentialEnvNames']}")
    return problems


def tree_digest(path: Path, *, python: str = "python3") -> str:
    """Digest a tree exactly as the child sees it, on either side of the copy."""
    result = subprocess.run(
        [python, "-c", TREE_DIGEST_PROGRAM, str(path)],
        capture_output=True,
        text=True,
        check=False,
    )
    require(
        result.returncode == 0,
        "containment-workspace-unreadable",
        f"the tree digest failed for {path}: {(result.stderr or '').strip()[:300]}",
    )
    return "sha256:" + result.stdout.strip()


# --- Containment --------------------------------------------------------------


@dataclass
class Containment:
    """The context every plan command executes in, with the facts it observed."""

    backend: str
    mode: str
    facts: dict[str, Any]
    image_digest: str
    image_id: str
    profile_sha256: str
    runtime_program: str = ""
    container_name: str = ""
    workdir: str = ""
    child_workspace: str = ""
    child_home: str = ""
    child_tmp: str = ""
    child_log_dir: str = ""
    host_workspace: Path | None = None

    def child_env(self) -> dict[str, str]:
        return sanitized_env(Path(self.child_home), Path(self.child_tmp))

    def host_path(self, child_path: str) -> Path:
        """Map a child-visible path back to the host path the producer writes."""
        if not child_path.startswith(self.workdir):
            raise IsolationError("containment-path-invalid", f"{child_path} is outside {self.workdir}")
        relative = child_path[len(self.workdir) :].lstrip("/")
        require(self.host_workspace is not None, "containment-path-invalid", "no host workspace")
        return Path(self.host_workspace) / relative

    def run(
        self,
        argv: list[str],
        *,
        stdout,
        timeout: int,
        cwd: str | None = None,
    ) -> subprocess.CompletedProcess:
        env = self.child_env()
        if self.backend == "container":
            command = [self.runtime_program, "exec", "--workdir", cwd or self.workdir]
            for key, value in sorted(env.items()):
                command += ["-e", f"{key}={value}"]
            command += [self.container_name, *argv]
        else:
            command = list(argv)
        return subprocess.run(
            command,
            cwd=str(self.host_workspace) if self.backend != "container" else None,
            env=None if self.backend == "container" else env,
            stdin=subprocess.DEVNULL,
            stdout=stdout,
            stderr=subprocess.STDOUT,
            timeout=timeout,
            check=False,
            text=False,
        )

    def capture(self, argv: list[str], *, timeout: int) -> subprocess.CompletedProcess:
        """Run a command and return its text output (used for probes)."""
        env = self.child_env()
        if self.backend == "container":
            command = [self.runtime_program, "exec", "--workdir", self.workdir]
            for key, value in sorted(env.items()):
                command += ["-e", f"{key}={value}"]
            command += [self.container_name, *argv]
            return subprocess.run(
                command, capture_output=True, text=True, timeout=timeout, check=False
            )
        return subprocess.run(
            argv,
            cwd=str(self.host_workspace) if self.host_workspace else None,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )

    def close(self) -> None:
        if self.backend == "container" and self.container_name and self.runtime_program:
            subprocess.run(
                [self.runtime_program, "rm", "--force", "--volumes", self.container_name],
                capture_output=True,
                text=True,
                check=False,
            )


def runtime_program(profile: ContainmentProfile) -> str:
    for candidate in profile.runtime_programs:
        found = shutil.which(candidate)
        if found:
            return found
    raise IsolationError(
        "isolation-runtime-unavailable",
        f"no container runtime from {list(profile.runtime_programs)} is on PATH, so the "
        "declared egress mode cannot be enforced",
    )


def container_image_digest(runtime: str, profile: ContainmentProfile) -> str:
    """Pull the pinned image if needed and prove the runtime resolved the pin."""
    inspect = subprocess.run(
        [runtime, "image", "inspect", profile.image_reference, "--format", "{{json .RepoDigests}}"],
        capture_output=True,
        text=True,
        check=False,
    )
    if inspect.returncode != 0:
        pulled = subprocess.run(
            [runtime, "pull", profile.image_reference],
            capture_output=True,
            text=True,
            check=False,
            timeout=1800,
        )
        require(
            pulled.returncode == 0,
            "isolation-runtime-unavailable",
            f"the pinned image {profile.image_reference} is not present and could not be "
            f"pulled: {(pulled.stderr or pulled.stdout or '').strip()[:400]}",
        )
        inspect = subprocess.run(
            [runtime, "image", "inspect", profile.image_reference, "--format", "{{json .RepoDigests}}"],
            capture_output=True,
            text=True,
            check=False,
        )
    require(
        inspect.returncode == 0,
        "isolation-runtime-unavailable",
        f"the pinned image cannot be inspected: {(inspect.stderr or '').strip()[:300]}",
    )
    try:
        digests = json.loads(inspect.stdout.strip() or "[]")
    except json.JSONDecodeError as exc:
        raise IsolationError("containment-image-unpinned", f"unreadable image digests: {exc}") from exc
    require(
        isinstance(digests, list),
        "containment-image-unpinned",
        "the runtime reported no image digests",
    )
    resolved = [str(item).rsplit("@", 1)[-1] for item in digests if isinstance(item, str)]
    require(
        profile.image_digest in resolved,
        "containment-image-mismatch",
        f"the runtime resolved {resolved} but the profile pins {profile.image_digest}",
    )
    return profile.image_digest


def _container_name() -> str:
    return f"facetheory-attestation-{os.getpid()}-{int(time.time())}"


def establish_containment(
    profile: ContainmentProfile,
    *,
    workspace: Path,
    home: Path,
    log_dir: Path,
    host_home: Path,
    allow_in_context: bool = True,
) -> Containment:
    """Create - or prove - an execution context with the declared egress mode.

    A container runtime is used when one is reachable. Without one the current
    context is probed and accepted only when it *proves* the same mode; anything
    else is a refusal, never a label.
    """
    unavailable: IsolationError | None = None
    try:
        runtime = runtime_program(profile)
    except IsolationError as exc:
        unavailable = exc
        runtime = ""
    if runtime:
        return _establish_container(
            profile, runtime=runtime, workspace=Path(workspace), home=Path(home),
            log_dir=Path(log_dir), host_home=Path(host_home),
        )
    if not allow_in_context:
        assert unavailable is not None
        raise unavailable
    return _establish_in_context(
        profile, workspace=Path(workspace), home=Path(home), log_dir=Path(log_dir),
        host_home=Path(host_home), unavailable=unavailable,
    )


def _uid_gid() -> str:
    try:
        return f"{os.getuid()}:{os.getgid()}"
    except AttributeError as exc:  # pragma: no cover - non-POSIX host
        raise IsolationError(
            "isolation-runtime-unavailable", "a POSIX host is required to encode the container user"
        ) from exc


def _establish_container(
    profile: ContainmentProfile,
    *,
    runtime: str,
    workspace: Path,
    home: Path,
    log_dir: Path,
    host_home: Path,
) -> Containment:
    image_digest = container_image_digest(runtime, profile)
    name = _container_name()
    user = _uid_gid()

    def docker(*args: str, timeout: int = 300) -> subprocess.CompletedProcess:
        return subprocess.run(
            [runtime, *args], capture_output=True, text=True, timeout=timeout, check=False
        )

    try:
        return _start_container(
            profile,
            runtime=runtime,
            name=name,
            user=user,
            workspace=workspace,
            image_digest=image_digest,
            docker=docker,
        )
    except IsolationError:
        docker("rm", "--force", "--volumes", name, timeout=120)
        raise


def _restricted_network(
    profile: ContainmentProfile, *, name: str, docker
) -> dict[str, Any]:
    """Create or adopt the declared internal network, and prove it from the daemon.

    The properties are read back, not assumed: a network that already exists
    under the declared name is inspected and refused unless every property holds,
    so a daemon default called `bridge` - or a network someone else created with
    a gateway - cannot pass by name. The container is then attached to that
    network and the daemon is asked again with the container on it.
    """
    network_name = profile.network_name
    existing = docker("network", "inspect", network_name, timeout=120)
    if existing.returncode == 0:
        adopted = "adopted"
    else:
        created = docker(
            "network",
            "create",
            "--driver",
            profile.network_driver,
            "--internal",
            network_name,
            timeout=120,
        )
        require(
            created.returncode == 0,
            "containment-start-failed",
            f"the internal network {network_name!r} could not be created: "
            f"{(created.stderr or '').strip()[:300]}",
        )
        adopted = "created"
    inspected = docker("network", "inspect", network_name, timeout=120)
    require(
        inspected.returncode == 0,
        "containment-start-failed",
        f"the network {network_name!r} could not be read back: "
        f"{(inspected.stderr or '').strip()[:300]}",
    )
    try:
        parsed = json.loads(inspected.stdout)
        document = parsed[0] if isinstance(parsed, list) else parsed
        if not isinstance(document, dict):
            raise TypeError("inspect did not describe a network")
    except (json.JSONDecodeError, IndexError, TypeError) as exc:
        raise IsolationError(
            "containment-start-failed", f"unreadable network inspect: {exc}"
        ) from exc
    errors = network_inspect_errors(
        document, owner=name, allowed_peers=profile.network_allowed_peers
    )
    require(
        not errors,
        "network-egress-mismatch",
        f"the network {network_name!r} is not the internal containment the profile "
        f"declares ({adopted}): " + "; ".join(errors),
    )
    containers = document.get("Containers") or {}
    container_ids = sorted((value or {}).get("Name") or key for key, value in containers.items())
    if container_ids:
        require(
            container_ids == [name],
            "network-egress-mismatch",
            f"the network {network_name!r} already carries other containers: {container_ids}",
        )
    ipam = (document.get("IPAM") or {}).get("Config") or [{}]
    # The gateway address Docker assigns inside an internal subnet is recorded,
    # not refused: it is not a route off the host, and the containment property is
    # `Internal` plus the absence of every masquerade and host-binding option.
    return {
        **document,
        "adopted": adopted == "adopted",
        "owner": name,
        "allowedPeers": list(profile.network_allowed_peers),
        "Subnet": [str(entry.get("Subnet") or "") for entry in ipam if entry.get("Subnet")],
        "Gateway": [
            str(entry.get("Gateway")) for entry in ipam if isinstance(entry, dict) and entry.get("Gateway")
        ],
    }


def _start_container(
    profile: ContainmentProfile,
    *,
    runtime: str,
    name: str,
    user: str,
    workspace: Path,
    image_digest: str,
    docker,
) -> Containment:
    restricted = profile.network_egress == "restricted"
    docker_network = (
        _restricted_network(profile, name=name, docker=docker) if restricted else None
    )
    created = docker(
        "create",
        "--name",
        name,
        "--network",
        profile.network_name if restricted else NETWORK_MODE_NONE,
        "--user",
        user,
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        profile.image_reference,
        "sleep",
        str(profile.lifetime_seconds),
    )
    require(
        created.returncode == 0,
        "containment-start-failed",
        f"the container could not be created: {(created.stderr or '').strip()[:400]}",
    )
    # No `--workdir` at create, and no `chown` afterwards: the runtime materialises
    # a declared workdir owned by root, and handing it to the run user needs
    # CAP_CHOWN, which this container drops - so the directory would stay
    # root-owned and the plan would execute in a directory it cannot write. Copying
    # the exported *directory* lets the runtime create the workspace with the
    # exported ownership and mode, which is both writable and provable.
    started = docker("start", name)
    require(
        started.returncode == 0,
        "containment-start-failed",
        f"the container could not be started: {(started.stderr or '').strip()[:400]}",
    )
    require(
        docker("exec", "--user", user, name, "true").returncode == 0,
        "containment-start-failed",
        "the container cannot execute as the declared user",
    )
    copied = docker("cp", "--archive", str(workspace), f"{name}:{profile.workdir}", timeout=600)
    require(
        copied.returncode == 0,
        "containment-start-failed",
        f"the exported tree could not be handed to the container: "
        f"{(copied.stderr or '').strip()[:400]}",
    )

    executed = docker("exec", name, "id", "-u")
    if executed.returncode == 0:
        require(
            executed.stdout.strip() == user.split(":")[0],
            "network-egress-mismatch",
            f"the container runs as {executed.stdout.strip()} but {user.split(':')[0]} was declared",
        )
    else:  # pragma: no cover - the image must carry `id`
        raise IsolationError(
            "containment-start-failed",
            f"the container user could not be observed: {(executed.stderr or '').strip()[:300]}",
        )

    inspected = docker("inspect", name, "--format", "{{json .}}", timeout=120)
    require(
        inspected.returncode == 0,
        "containment-start-failed",
        f"the container topology could not be read back: {(inspected.stderr or '').strip()[:300]}",
    )
    try:
        parsed = json.loads(inspected.stdout)
        document = parsed[0] if isinstance(parsed, list) else parsed
        if not isinstance(document, dict):
            raise TypeError("inspect did not describe a container")
    except (json.JSONDecodeError, IndexError, TypeError) as exc:
        raise IsolationError("containment-start-failed", f"unreadable container inspect: {exc}") from exc
    host_config = document.get("HostConfig") or {}
    config = document.get("Config") or {}
    networks = (document.get("NetworkSettings") or {}).get("Networks") or {}
    # Only address-bearing fields make an endpoint reachable. The `none` network
    # still carries a sandbox EndpointID, which is why that field is recorded
    # separately and is not treated as an address.
    endpoints: list[str] = []
    endpoint_ids: list[str] = []
    for key, value in sorted(networks.items()):
        for field in ("IPAddress", "GlobalIPv6Address", "Gateway"):
            if (value or {}).get(field):
                endpoints.append(f"{key}.{field}={value[field]}")
        if (value or {}).get("EndpointID"):
            endpoint_ids.append(f"{key}.EndpointID")
    container_facts = {
        "networkMode": host_config.get("NetworkMode"),
        "networks": sorted(networks),
        # Host surfaces that carry authority even when the network mode looks
        # right. They were unchecked before ADV-680-R0-2.
        "devices": sorted(
            f"{(item or {}).get('PathOnHost')}->{(item or {}).get('PathInContainer')}"
            for item in (host_config.get("Devices") or [])
        ),
        "extraHosts": sorted(
            str((item or {}).get("HostIp", "")) + ":" + str((item or {}).get("Hostname", ""))
            if isinstance(item, dict)
            else str(item)
            for item in (host_config.get("ExtraHosts") or [])
        ),
        "pidMode": host_config.get("PidMode") or "",
        "ipcMode": host_config.get("IpcMode") or "",
        "utsMode": host_config.get("UTSMode") or "",
        "usernsMode": host_config.get("UsernsMode") or "",
        "cgroupnsMode": host_config.get("CgroupnsMode") or "",
        "networkEndpoints": endpoints,
        "networkEndpointIds": endpoint_ids,
        "portBindings": sorted(host_config.get("PortBindings") or {}),
        "privileged": bool(host_config.get("Privileged")),
        "capDrop": sorted(host_config.get("CapDrop") or []),
        "securityOptions": sorted(host_config.get("SecurityOpt") or []),
        "mounts": sorted(
            f"{(item or {}).get('Type')}:{(item or {}).get('Source')}->{(item or {}).get('Destination')}"
            for item in (document.get("Mounts") or [])
        ),
        "user": config.get("User") or "",
        "imageId": document.get("Image"),
        "imageReference": config.get("Image"),
        # The image's own environment names, so a reviewer can see that nothing
        # ambient is handed over: the child gets the allowlist, not this.
        "imageEnvKeys": sorted(
            str(entry).split("=", 1)[0] for entry in (config.get("Env") or [])
        ),
    }

    containment = Containment(
        backend="container",
        mode=profile.network_egress,
        facts={},
        image_digest=image_digest,
        image_id=str(document.get("Image") or ""),
        profile_sha256=profile.sha256,
        runtime_program=runtime,
        container_name=name,
        workdir=profile.workdir,
        child_workspace=profile.workdir,
        child_home=f"{profile.workdir}/.home",
        child_tmp=f"{profile.workdir}/.tmp",
        child_log_dir=f"{profile.workdir}/.logs",
        host_workspace=workspace,
    )
    try:
        host_digest = tree_digest(Path(workspace))
        copied_digest = containment.capture(
            ["python3", "-c", TREE_DIGEST_PROGRAM, profile.workdir], timeout=300
        )
        require(
            copied_digest.returncode == 0,
            "containment-workspace-mismatch",
            f"the container tree could not be digested: {(copied_digest.stderr or '').strip()[:300]}",
        )
        require(
            "sha256:" + copied_digest.stdout.strip() == host_digest,
            "containment-workspace-mismatch",
            "the tree the container executes is not the tree the producer exported",
        )
        # The plan has to be able to write in its own workspace (logs, temporary
        # files). Proving it here means a containment that only *looks* right - a
        # root-owned tree an unprivileged user cannot touch - is refused instead of
        # failing later as an unrelated command error.
        writable = containment.capture(
            ["python3", "-c", WORKSPACE_WRITE_PROGRAM, profile.workdir], timeout=120
        )
        require(
            writable.returncode == 0 and "writable" in (writable.stdout or ""),
            "containment-workspace-readonly",
            "the run user cannot write in the executed workspace: "
            f"{(writable.stderr or writable.stdout or '').strip()[:300]}",
        )
        container_facts["workspaceWritable"] = True
        observed = probe_network(
            profile=profile,
            run_probe=lambda argv, timeout: containment.capture(argv, timeout=timeout),
        )
        observed["container"] = container_facts
        observed["image"] = {
            "reference": profile.image_reference,
            "declaredDigest": profile.image_digest,
            "observedDigest": image_digest,
        }
        observed["workspaceDigest"] = host_digest
        if docker_network is not None:
            observed["dockerNetwork"] = docker_network
        observed["egress"] = observed_egress(observed)
        require_proven_egress(profile.network_egress, observed, profile=profile)
    except IsolationError:
        containment.close()
        raise
    containment.facts = observed
    return containment


def _establish_in_context(
    profile: ContainmentProfile,
    *,
    workspace: Path,
    home: Path,
    log_dir: Path,
    host_home: Path,
    unavailable: IsolationError | None,
) -> Containment:
    """Accept the current context only when it proves the declared mode."""
    containment = Containment(
        backend="in-context",
        mode=profile.network_egress,
        facts={},
        image_digest="",
        image_id="",
        profile_sha256=profile.sha256,
        child_workspace=str(workspace),
        child_home=str(home),
        child_tmp=str(workspace / ".tmp"),
        child_log_dir=str(log_dir),
        host_workspace=workspace,
    )
    observed = probe_network(
        profile=profile,
        run_probe=lambda argv, timeout: containment.capture(argv, timeout=timeout),
    )
    observed["context"] = "in-context"
    observed["egress"] = observed_egress(observed)
    try:
        require_proven_egress(profile.network_egress, observed)
    except IsolationError as exc:
        reason = exc.code
        message = (
            f"no container runtime is available ({unavailable.code if unavailable else 'absent'}) "
            f"and the current context does not prove network_egress {profile.network_egress!r} ({reason})"
        )
        raise IsolationError("isolation-runtime-unavailable", message) from exc
    containment.facts = observed
    return containment



def prepare_workspace(root: Path, host_home: Path, *, repo: Path, head_sha: str) -> tuple[Path, Path, Path]:
    """Create a fresh workspace, private home and log directory under root."""
    candidate = Path(root).resolve()
    resolved_home = Path(host_home).resolve()
    require(
        candidate != resolved_home,
        "workspace-in-host-home",
        "the workspace root must not be the host home itself",
    )
    # A workspace inside the host home is refused rather than merely discouraged:
    # every value handed to the child would then contain the host-home path, so
    # "the host home is not reachable" would be an accident of string overlap
    # instead of a property of the run. CI sets RUNNER_TEMP under the runner home,
    # which is exactly how this refusal earns its keep.
    require(
        resolved_home not in candidate.parents,
        "workspace-in-host-home",
        f"the workspace root {candidate} is inside the host home {resolved_home}; "
        "choose a root outside it",
    )
    require(
        candidate != Path(repo).resolve(),
        "workspace-in-checkout",
        "the workspace root must not be the checkout, so an uncommitted edit cannot be executed",
    )
    candidate.mkdir(parents=True, exist_ok=True)
    workspace = Path(tempfile.mkdtemp(prefix=WORKSPACE_PREFIX, dir=candidate))
    home = workspace / ".home"
    tmpdir = workspace / ".tmp"
    logs = workspace / ".logs"
    for directory in (home, tmpdir, logs):
        directory.mkdir(mode=0o700)
    export_tree(repo, head_sha, workspace)
    return workspace, home, logs


def export_tree(repo: Path, head_sha: str, destination: Path) -> None:
    """Export the committed tree, so only committed bytes can be executed."""
    require(
        bool(head_sha) and len(head_sha) == 40,
        "source-unbound",
        "a full 40-character head SHA is required to export the tree",
    )
    archive = subprocess.run(
        ["git", "-C", str(repo), "archive", "--format=tar", head_sha],
        capture_output=True,
        check=False,
    )
    require(
        archive.returncode == 0,
        "source-unbound",
        f"git archive failed for {head_sha}: {archive.stderr.decode('utf-8', 'replace').strip()}",
    )
    tar_path = destination / ".source.tar"
    tar_path.write_bytes(archive.stdout)
    try:
        with tarfile.open(tar_path) as handle:
            # Every member is written here rather than extracted: the archive is
            # ours, but `git archive` content is still source content, and a
            # member that names `../..` or a symlink must never be able to write
            # outside the workspace. Directories, regular files and nothing else.
            root = destination.resolve()
            for member in handle.getmembers():
                target = (root / member.name).resolve()
                require(
                    str(target) == str(root) or str(target).startswith(str(root) + "/"),
                    "source-unbound",
                    f"archive member escapes the workspace: {member.name}",
                )
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                require(
                    member.isfile(),
                    "source-unbound",
                    f"archive member is not a regular file or directory: {member.name}",
                )
                source = handle.extractfile(member)
                require(
                    source is not None,
                    "source-unbound",
                    f"archive member has no readable content: {member.name}",
                )
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(source.read())
    finally:
        tar_path.unlink(missing_ok=True)


def probe_sentinels(
    workspace: Path,
    home: Path,
    host_home: Path,
    env: dict[str, str],
    *,
    network: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Record the isolation facts the attestation binds, by probing them.

    A sentinel is planted in the host home and the child environment is checked
    for any pointer at it, at the host home or at a container socket. The probe
    records what it observed, so a reviewer reads the facts rather than trusting
    a boolean the producer chose.

    `network_egress` is not written here as a preference. It is the mode derived
    from the containment's observed facts, and it is `None` when no containment was
    established - which the producer refuses, because a run that observed nothing
    may not claim a mode.
    """
    host_sentinel = Path(host_home) / HOST_HOME_SENTINEL
    planted = False
    try:
        if Path(host_home).is_dir():
            host_sentinel.write_text(CREDENTIAL_SENTINEL_LABEL, encoding="utf-8")
            planted = True
    except OSError:
        planted = False
    try:
        home_reachable = (
            Path(env["HOME"]).resolve() == Path(host_home).resolve() if planted else False
        )
        observed_sockets = [path for path in SOCKET_PATHS if Path(path).exists()]
        reachable_sockets = [
            path for path in SOCKET_PATHS if any(path in str(value) for value in env.values())
        ]
        return {
            "freshWorkspace": True,
            "workspaceRoot": str(workspace),
            "workspaceIsHostHome": Path(workspace).resolve() == Path(host_home).resolve(),
            "hostHomeMounted": home_reachable,
            "hostSocketMounted": bool(reachable_sockets),
            "hostSocketPathsObserved": observed_sockets,
            "hostSocketPathsReachable": reachable_sockets,
            "credentialEnvNames": ambient_env_names(env),
            "hostHomeSentinelPlanted": planted,
            "hostHomeSentinelPath": str(host_sentinel),
            "networkEgress": (network or {}).get("egress"),
            "network": network or {},
        }
    finally:
        if planted:
            host_sentinel.unlink(missing_ok=True)


def toolchain_digests(repo: Path, paths: list[str]) -> tuple[list[dict[str, str]], str]:
    """Digest the encoded toolchain lock files; a missing one is refused."""
    entries: list[dict[str, str]] = []
    for relative in paths:
        path = Path(repo) / relative
        require(
            path.is_file(),
            "toolchain-lock-missing",
            f"the encoded toolchain lock file {relative} does not exist",
        )
        entries.append({"path": relative, "sha256": digest_bytes(path.read_bytes())})
    return entries, digest_bytes(canonical_json(entries))


# --- Execution --------------------------------------------------------------


def execute_plan(
    *,
    plan: dict[str, Any],
    workspace: Path,
    home: Path,
    log_dir: Path,
    host_home: Path,
    containment: Containment | None = None,
    profile: ContainmentProfile | None = None,
) -> list[CommandResult]:
    """Execute the plan inside a containment whose egress mode was proven.

    Without a prepared containment one is established here, so a caller cannot
    execute a plan in an unproven context by omitting an argument - the mode is
    either proved or the call is refused.
    """
    if containment is None:
        containment = establish_containment(
            profile or load_containment_profile(),
            workspace=workspace,
            home=home,
            log_dir=log_dir,
            host_home=host_home,
        )
        prepared = True
    else:
        prepared = False
    try:
        env = containment.child_env()
        violations = env_violations(env, host_home)
        require(not violations, "ambient-authority", "; ".join(violations))
        results: list[CommandResult] = []
        for command in plan["commands"]:
            gate = str(command["gate"])
            profile_id = str(command["profile"])
            argv = [str(item) for item in command["argv"]]
            timeout = int(command.get("timeoutSeconds", 1800))
            log_path = Path(log_dir) / f"{gate}-{profile_id}.log"
            started = utc_timestamp()
            with log_path.open("wb") as handle:
                try:
                    completed = containment.run(
                        argv, stdout=handle, timeout=timeout, cwd=containment.child_workspace
                    )
                    exit_code = completed.returncode
                except subprocess.TimeoutExpired:
                    handle.write(
                        f"\nattestation: FAIL (command-timeout {timeout}s)\n".encode("utf-8")
                    )
                    exit_code = 124
            finished = utc_timestamp()
            data = log_path.read_bytes()
            results.append(
                CommandResult(
                    gate=gate,
                    profile=profile_id,
                    argv=tuple(argv),
                    exit_code=exit_code,
                    started_at=started,
                    completed_at=finished,
                    log_path=log_path,
                    log_sha256=digest_bytes(data),
                    log_bytes=len(data),
                )
            )
        return results
    finally:
        if prepared:
            containment.close()


def remove_workspace(workspace: Path) -> None:
    """Remove a workspace this module created, and nothing else.

    Cleanup is where a run can do the most damage, so it is held to facts rather
    than to a caller's memory. The only tree that may be removed recursively is a
    directory `prepare_workspace` itself created: a `mkdtemp` whose name carries
    this module's prefix. A repository root, a host home, a filesystem root or any
    ref-derived path is refused by name instead of being trusted to be something
    the caller owns - a mistaken or injected argument must not be able to turn a
    cleanup step into a deletion of someone's checkout.
    """
    resolved = Path(workspace).resolve()
    home = host_home()
    require(
        resolved != Path(resolved.anchor),
        "workspace-removal-refused",
        f"{resolved} is a filesystem root; refusing to remove it",
    )
    require(
        resolved != home and resolved not in home.parents,
        "workspace-removal-refused",
        f"{resolved} is the host home or above it; refusing to remove it",
    )
    require(
        resolved.name.startswith(WORKSPACE_PREFIX),
        "workspace-removal-refused",
        f"{resolved} was not created by {WORKSPACE_PREFIX}*; refusing to remove it",
    )
    shutil.rmtree(resolved, ignore_errors=True)


def host_home() -> Path:
    return Path(os.path.expanduser("~")).resolve()
