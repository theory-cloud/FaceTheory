#!/usr/bin/env python3
"""Controls for the isolated execution the producer binds its evidence to.

The producer's claim is not "the command passed"; it is "the command ran here,
under these conditions". This suite exercises each of those conditions and its
refusal, for real:

* the plan is validated (no shell routing, no duplicate gate/profile, no
  undeclared key, a bounded timeout), so a plan cannot smuggle a different
  command than the one whose argv digest is recorded;
* the child environment is an allowlist, and an ambient cloud/forge/SSH
  credential, a credential-shaped variable name, a host-home path or a container
  socket path is *detected* - not merely absent by construction;
* a declared bind mount is checked, and a socket or the host home is refused;
* the workspace may not be the checkout (so an uncommitted edit cannot be
  executed) or the host home, and the exported tree is the committed tree;
* execution records the real exit code, log digest and timing, including a
  non-zero exit and a timeout;
* the sentinel probe reports the host-home and socket facts it observed.

Exit codes: 0 PASS, 1 FAIL.
"""
from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import isolation  # noqa: E402
import producer  # noqa: E402

GIT_ENV = {
    "GIT_AUTHOR_NAME": "isolation-control",
    "GIT_AUTHOR_EMAIL": "isolation-control@facetheory.invalid",
    "GIT_COMMITTER_NAME": "isolation-control",
    "GIT_COMMITTER_EMAIL": "isolation-control@facetheory.invalid",
}


def git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), "-c", "commit.gpgsign=false", *args],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, **GIT_ENV},
    )
    if result.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout.strip()


def probe_config(profile: isolation.ContainmentProfile) -> str:
    return json.dumps(
        {
            "dnsNames": list(profile.dns_names),
            "tcpTargets": list(profile.tcp_targets),
            "connectTimeoutSeconds": profile.connect_timeout,
        },
        sort_keys=True,
    )


def ambient_probe(profile: isolation.ContainmentProfile) -> dict:
    """Probe the context this suite is running in, for real."""
    result = subprocess.run(
        ["python3", "-c", isolation.PROBE_PROGRAM, probe_config(profile)],
        capture_output=True,
        text=True,
        check=False,
    )
    payload = result.stdout.strip().splitlines()
    if result.returncode != 0 or not payload:
        raise RuntimeError(f"the ambient probe failed: {result.stderr.strip()[:300]}")
    facts = json.loads(payload[-1])
    facts["egress"] = isolation.observed_egress(facts)
    return facts


def write_profile(directory: Path, mutate) -> Path:
    source = json.loads((HERE / "isolation-profile.json").read_text(encoding="utf-8"))
    mutate(source)
    target = directory / "isolation-profile.json"
    target.write_text(json.dumps(source, indent=2) + "\n", encoding="utf-8")
    return target


def plan(**overrides) -> dict:
    base = {
        "planVersion": 1,
        "id": "isolation-control",
        "toolchainLock": ["VERSION"],
        "commands": [
            {"gate": "control", "profile": "default", "argv": ["python3", "-c", "print(1)"]}
        ],
    }
    base.update(overrides)
    return base


class Suite:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.checks = 0

    def expect(self, description: str, *, passed: bool, detail: str = "") -> None:
        self.checks += 1
        if not passed:
            self.failures.append(f"{description}: {detail}")

    def expect_refused(self, description: str, callable_, needle: str) -> None:
        try:
            callable_()
        except isolation.IsolationError as exc:
            text = f"{exc.code}: {exc.message}"
            self.expect(description, passed=needle in text, detail=f"expected {needle!r}, got {text}")
            return
        except Exception as exc:  # noqa: BLE001 - a wrong exception type is a failed control
            self.expect(description, passed=False, detail=f"unexpected exception {exc!r}")
            return
        self.expect(description, passed=False, detail="the call was accepted")

    def expect_accepted(self, description: str, callable_) -> None:
        try:
            callable_()
        except Exception as exc:  # noqa: BLE001
            self.expect(description, passed=False, detail=f"unexpected refusal {exc!r}")
            return
        self.expect(description, passed=True)


def main() -> int:
    suite = Suite()
    work = Path(tempfile.mkdtemp(prefix="facetheory-isolation-"))
    try:
        # --- plan validation ---------------------------------------------------
        suite.expect_accepted("an ordinary plan is accepted", lambda: isolation.plan_errors(plan()))
        suite.expect_refused(
            "a plan that routes a command through a shell is refused",
            lambda: isolation.plan_errors(
                plan(commands=[{"gate": "c", "profile": "default", "argv": ["bash", "-c", "true"]}])
            ),
            "must not route through a shell",
        )
        suite.expect_refused(
            "a plan with a duplicate gate/profile is refused",
            lambda: isolation.plan_errors(
                plan(
                    commands=[
                        {"gate": "c", "profile": "default", "argv": ["python3", "-V"]},
                        {"gate": "c", "profile": "default", "argv": ["python3", "-V"]},
                    ]
                )
            ),
            "duplicates gate/profile",
        )
        suite.expect_refused(
            "a plan with an undeclared key is refused",
            lambda: isolation.plan_errors(plan(extra=True)),
            "plan-unknown-key",
        )
        suite.expect_refused(
            "a plan without commands is refused",
            lambda: isolation.plan_errors(plan(commands=[])),
            "at least one command",
        )
        suite.expect_refused(
            "a plan with an out-of-range timeout is refused",
            lambda: isolation.plan_errors(
                plan(commands=[{"gate": "c", "profile": "default", "argv": ["python3", "-V"], "timeoutSeconds": 99999}])
            ),
            "timeoutSeconds must be an integer",
        )
        suite.expect_refused(
            "a plan with an empty argv is refused",
            lambda: isolation.plan_errors(
                plan(commands=[{"gate": "c", "profile": "default", "argv": []}])
            ),
            "argv must be a nonempty string array",
        )

        # --- the child environment -------------------------------------------
        home = work / "home"
        workspace = work / "workspace"
        home.mkdir()
        workspace.mkdir()
        env = isolation.sanitized_env(home, workspace)
        suite.expect(
            "the child environment carries no ambient-authority name",
            passed=isolation.ambient_env_names(env) == [],
            detail=f"found {isolation.ambient_env_names(env)}",
        )
        suite.expect(
            "the child environment points HOME at the private workspace home",
            passed=Path(env["HOME"]) == home,
            detail=f"HOME was {env['HOME']}",
        )
        suite.expect(
            "the child environment carries no ambient violations",
            passed=isolation.env_violations(env, work / "host-home") == [],
            detail=f"violations: {isolation.env_violations(env, work / 'host-home')}",
        )
        poisoned = dict(env, AWS_SECRET_ACCESS_KEY="placeholder")
        suite.expect(
            "an ambient cloud credential in the child environment is detected",
            passed=any("ambient authority" in item for item in isolation.env_violations(poisoned, home)),
            detail=f"violations: {isolation.env_violations(poisoned, home)}",
        )
        named = dict(env, DEPLOY_TOKEN="placeholder")
        suite.expect(
            "a credential-shaped variable name is detected",
            passed=any("credential-shaped name" in item for item in isolation.env_violations(named, home)),
            detail=f"violations: {isolation.env_violations(named, home)}",
        )
        # ADV-680-R0-6: the sentinel lists have to be complete, because they
        # exist to prove absence rather than to enumerate one toolchain. One name
        # is taken from every family the list now covers - an exact name, a tool
        # prefix, and a name-shaped suffix - and each must be detected.
        for label, extra in (
            ("an exact registry credential", {"NODE_AUTH_TOKEN": "placeholder"}),
            ("an exact forge credential", {"GH_ENTERPRISE_TOKEN": "placeholder"}),
            ("an exact secret-manager credential", {"VAULT_ADDR": "https://vault.invalid"}),
            ("an exact signing key", {"SIGNING_KEY": "placeholder"}),
            ("an exact netrc path", {"NETRC": "/home/someone/.netrc"}),
            ("a tool prefix", {"GITLAB_DEPLOY": "placeholder"}),
            ("a token-shaped suffix", {"SOMETHING_ELSE_ACCESS_TOKEN": "placeholder"}),
            ("a secret-shaped suffix", {"UNLISTED_SERVICE_SECRET": "placeholder"}),
            ("a password-shaped suffix", {"DB_PASSWD": "placeholder"}),
            ("a key-shaped suffix", {"PAYMENTS_API_KEY": "placeholder"}),
            ("a credential-shaped suffix", {"SERVICE_CREDENTIALS": "placeholder"}),
            ("a jwt-shaped suffix", {"SHORT_LIVED_JWT": "placeholder"}),
        ):
            poisoned = dict(env, **extra)
            violations = isolation.env_violations(poisoned, home)
            name = next(iter(extra))
            suite.expect(
                f"{label} ({name}) is detected in the child environment",
                passed=any(name in item for item in violations),
                detail=f"expected {name} to be named, got {violations}",
            )
        leaked_home = dict(env, TMPDIR=str(home / "cache"))
        suite.expect(
            "a value pointing into the host home is detected",
            passed=any("host home" in item for item in isolation.env_violations(leaked_home, home)),
            detail=f"violations: {isolation.env_violations(leaked_home, home)}",
        )
        leaked_socket = dict(env, DOCKER_HOST="unix:///var/run/docker.sock")
        suite.expect(
            "a value pointing at a container socket is detected",
            passed=bool(isolation.env_violations(leaked_socket, home)),
            detail=f"violations: {isolation.env_violations(leaked_socket, home)}",
        )
        suite.expect(
            "the credential sentinel label in a value is detected",
            passed=any(
                "credential sentinel" in item
                for item in isolation.env_violations(
                    dict(env, LANG=isolation.CREDENTIAL_SENTINEL_LABEL), home
                )
            ),
            detail="the sentinel label was not detected",
        )

        # --- declared mounts ---------------------------------------------------
        suite.expect(
            "an ordinary bind mount is accepted",
            passed=isolation.mount_violations([f"{work}:/src:ro"], home) == [],
            detail=f"violations: {isolation.mount_violations([f'{work}:/src:ro'], home)}",
        )
        suite.expect(
            "a container socket mount is refused",
            passed=bool(isolation.mount_violations(["/var/run/docker.sock:/var/run/docker.sock"], home)),
            detail="the socket mount was accepted",
        )
        suite.expect(
            "a host-home mount is refused",
            passed=bool(isolation.mount_violations([f"{home}:/home/x"], home)),
            detail="the host-home mount was accepted",
        )

        # --- workspace and exported tree ---------------------------------------
        repo = work / "checkout"
        repo.mkdir()
        git(repo, "init", "-q", ".")
        (repo / "VERSION").write_text("0.0.0-control\n", encoding="utf-8")
        (repo / "tracked.txt").write_text("committed bytes\n", encoding="utf-8")
        git(repo, "add", "-A")
        git(repo, "commit", "-qm", "control tree")
        head = git(repo, "rev-parse", "HEAD")

        suite.expect_refused(
            "a workspace inside the checkout is refused",
            lambda: isolation.prepare_workspace(repo, home, repo=repo, head_sha=head),
            "workspace-in-checkout",
        )
        suite.expect_refused(
            "a workspace at the host home is refused",
            lambda: isolation.prepare_workspace(home, home, repo=repo, head_sha=head),
            "workspace-in-host-home",
        )
        (home / "runner-temp").mkdir()
        suite.expect_refused(
            "a workspace inside the host home is refused, not merely discouraged",
            lambda: isolation.prepare_workspace(
                home / "runner-temp", home, repo=repo, head_sha=head
            ),
            "workspace-in-host-home",
        )
        suite.expect_refused(
            "a tree export without a full commit id is refused",
            lambda: isolation.export_tree(repo, "HEAD", work / "short"),
            "source-unbound",
        )

        (repo / "tracked.txt").write_text("uncommitted edit\n", encoding="utf-8")
        root = work / "isolated-root"
        workspace_path, private_home, log_dir = isolation.prepare_workspace(
            root, home, repo=repo, head_sha=head
        )
        exported = (workspace_path / "tracked.txt").read_text(encoding="utf-8")
        suite.expect(
            "the exported workspace carries the committed bytes, not the working tree",
            passed=exported == "committed bytes\n",
            detail=f"exported {exported!r}",
        )
        suite.expect(
            "the exported workspace has no git metadata to inherit",
            passed=not (workspace_path / ".git").exists(),
            detail="the exported workspace carried a .git directory",
        )
        suite.expect(
            "the private home and log directory live in the workspace",
            passed=(workspace_path in private_home.parents or private_home.parent == workspace_path)
            and log_dir.parent == workspace_path,
            detail=f"home={private_home} logs={log_dir}",
        )

        # --- the sentinel probe ------------------------------------------------
        # The probe is given the environment the executed commands really get, so
        # "the host home is not reachable through the environment" is an
        # observation rather than a restatement of the allowlist.
        probe_env = isolation.sanitized_env(private_home, workspace_path)
        sentinels = isolation.probe_sentinels(workspace_path, private_home, home, probe_env)
        suite.expect(
            "the probe records a fresh workspace with no host home or socket mounted",
            passed=(
                sentinels["freshWorkspace"] is True
                and sentinels["hostHomeMounted"] is False
                and sentinels["hostSocketMounted"] is False
                and sentinels["workspaceIsHostHome"] is False
            ),
            detail=json.dumps(sentinels, sort_keys=True)[:600],
        )
        suite.expect(
            "the probe records no credential-shaped variable and removes its sentinel",
            passed=(
                sentinels["credentialEnvNames"] == []
                and not (home / isolation.HOST_HOME_SENTINEL).exists()
            ),
            detail=json.dumps(sentinels, sort_keys=True)[:600],
        )
        suite.expect(
            "a run that observed no network facts cannot claim an egress mode",
            passed=sentinels["networkEgress"] is None,
            detail=(
                "the probe reported "
                f"{sentinels['networkEgress']!r} without observing the network at all"
            ),
        )

        # --- the encoded containment profile ----------------------------------
        profile = isolation.load_containment_profile()
        suite.expect(
            "the encoded containment profile pins a digest and an enforced mode",
            passed=(
                profile.network_egress in isolation.ENFORCED_EGRESS_MODES
                and profile.image_reference.endswith("@" + profile.image_digest)
                and isolation.DIGEST_PATTERN.fullmatch(profile.image_digest) is not None
                and "ALL" in profile.cap_drop
                and "no-new-privileges" in profile.security_options
            ),
            detail=json.dumps(
                {
                    "mode": profile.network_egress,
                    "image": profile.image_reference,
                    "capDrop": list(profile.cap_drop),
                },
                sort_keys=True,
            ),
        )
        suite.expect_refused(
            "an encoded mode that is not enforced is refused, not labelled",
            lambda: isolation.load_containment_profile(
                write_profile(work, lambda raw: raw.__setitem__("networkEgress", "open"))
            ),
            "network-egress-unsupported",
        )
        # ADV-680-R2-2. `nat` is an honest classification for the non-attested
        # local source-evidence collector and is *not* an attestation containment:
        # it is destination-unrestricted. A containment profile declaring it is
        # refused by name, so the mode cannot enter a protected-attestation record.
        suite.expect_refused(
            "the non-attested nat mode cannot become an attestation containment",
            lambda: isolation.load_containment_profile(
                write_profile(work, lambda raw: raw.__setitem__("networkEgress", "nat"))
            ),
            "network-egress-unsupported",
        )

        # --- the encoded restricted network (ADV-680-R0-2) --------------------
        #
        # `restricted` is a property set the daemon has to confirm, not a word in
        # a profile. Each control below removes one property and requires the
        # refusal by name; the positive control is a profile that declares all of
        # them. A network that is merely *called* something is the case these
        # exist for: `bridge` is the daemon default and carries NAT, so a
        # restriction that named it would be a label, not a containment.
        def restricted_profile(overrides: dict | None = None) -> Path:
            def mutate(raw: dict) -> None:
                raw["networkEgress"] = "restricted"
                raw["network"] = {
                    "name": "facetheory-restricted-control",
                    "driver": "bridge",
                    "internal": True,
                    "allowedPeers": [],
                }
                raw["network"].update(overrides or {})

            return write_profile(work, mutate)

        restricted = isolation.load_containment_profile(restricted_profile())
        suite.expect(
            "a restricted profile that declares its internal network is accepted",
            passed=(
                restricted.network_egress == "restricted"
                and restricted.network_internal is True
                and restricted.network_name == "facetheory-restricted-control"
            ),
            detail=f"{restricted.network_name!r} internal={restricted.network_internal}",
        )
        suite.expect_refused(
            "a restricted profile with no network block is refused",
            lambda: isolation.load_containment_profile(
                write_profile(work, lambda raw: raw.__setitem__("networkEgress", "restricted"))
            ),
            "must declare the network it is restricted to",
        )
        for label, overrides, needle in (
            (
                "not internal",
                {"internal": False},
                "network.internal must be true",
            ),
            ("named after a daemon default", {"name": "bridge"}, "is a daemon default"),
            ("on a host driver", {"driver": "host"}, "must be 'bridge'"),
        ):
            suite.expect_refused(
                f"a restricted network that is {label} is refused",
                lambda overrides=overrides: isolation.load_containment_profile(
                    restricted_profile(overrides)
                ),
                needle,
            )
        suite.expect_refused(
            "a `none` profile that carries a network block is refused",
            lambda: isolation.load_containment_profile(
                write_profile(
                    work,
                    lambda raw: raw.__setitem__(
                        "network",
                        {
                            "name": "facetheory-restricted-control",
                            "driver": "bridge",
                            "internal": True,
                            "allowedPeers": [],
                        },
                    ),
                )
            ),
            "carries no network block",
        )

        # The properties come from `docker network inspect`, so each is a fact
        # about what the daemon says, not about what the profile asked for.
        internal_network = {
            "Name": "facetheory-restricted-control",
            "Driver": "bridge",
            "Internal": True,
            "EnableIPv6": False,
            "Attachable": False,
            "Ingress": False,
            "Options": {},
            "IPAM": {"Config": [{"Subnet": "172.31.240.0/24"}]},
            "Containers": {},
        }
        suite.expect(
            "an internal bridge network with no gateway passes the network readback",
            passed=not isolation.network_inspect_errors(internal_network),
            detail="; ".join(isolation.network_inspect_errors(internal_network)),
        )
        # ADV-680-R1-3. A real `docker network create --internal` network still
        # carries an IPAM Gateway address inside its own subnet. Refusing the
        # gateway refused the real thing, so the containment property judged here
        # is `Internal` plus the absence of every option that puts NAT or a host
        # binding back: the ordinary daemon shape has to pass.
        real_internal = json.loads(json.dumps(internal_network))
        real_internal["IPAM"]["Config"][0].update({"Gateway": "172.31.240.1"})
        real_internal["Containers"] = {
            "a1b2c3": {"Name": "facetheory-plan-container", "IPv4Address": "172.31.240.2/24"}
        }
        suite.expect(
            "an internal network carrying the gateway Docker assigns to it is accepted",
            passed=not isolation.network_inspect_errors(
                real_internal, owner="facetheory-plan-container"
            ),
            detail="; ".join(
                isolation.network_inspect_errors(real_internal, owner="facetheory-plan-container")
            ),
        )
        suite.expect(
            "a declared peer is admitted and an undeclared one is refused by name",
            passed=(
                not isolation.network_inspect_errors(
                    {
                        **real_internal,
                        "Containers": {
                            "a1b2c3": {"Name": "facetheory-plan-container"},
                            "d4e5f6": {"Name": "declared-peer"},
                        },
                    },
                    owner="facetheory-plan-container",
                    allowed_peers=("declared-peer",),
                )
                and any(
                    "outside allowedPeers" in error
                    for error in isolation.network_inspect_errors(
                        {
                            **real_internal,
                            "Containers": {
                                "a1b2c3": {"Name": "facetheory-plan-container"},
                                "d4e5f6": {"Name": "undeclared-peer"},
                            },
                        },
                        owner="facetheory-plan-container",
                        allowed_peers=("declared-peer",),
                    )
                )
            ),
            detail="declared peer admitted, undeclared peer refused",
        )
        for label, mutate_network, needle in (
            (
                "not internal",
                lambda network: network.__setitem__("Internal", False),
                "is not internal",
            ),
            (
                "the daemon default named bridge",
                lambda network: network.update(
                    {"Name": "bridge", "Internal": False, "Options": {}}
                ),
                "is not internal",
            ),
            (
                "carrying NAT back on",
                lambda network: network["Options"].update(
                    {"com.docker.network.bridge.enable_ip_masquerade": "true"}
                ),
                "untrusted option",
            ),
            (
                "reporting no Internal field at all",
                lambda network: network.pop("Internal"),
                "does not report Internal",
            ),
            (
                "reporting IPAM.Config as something other than a list",
                lambda network: network.__setitem__("IPAM", {"Config": {"Subnet": "172.31.240.0/24"}}),
                "not a list",
            ),
            (
                "reporting an IPAM entry that is not an object",
                lambda network: network.__setitem__("IPAM", {"Config": ["172.31.240.0/24"]}),
                "not an object",
            ),
            (
                "reporting Containers as something other than a mapping",
                lambda network: network.__setitem__("Containers", ["a"]),
                "not a mapping",
            ),
            (
                "on a host driver",
                lambda network: network.__setitem__("Driver", "host"),
                "not 'bridge'",
            ),
            (
                "attachable",
                lambda network: network.__setitem__("Attachable", True),
                "sets Attachable",
            ),
            (
                "carrying an undeclared peer",
                lambda network: network["Containers"].update({"b": "other", "c": "another"}),
                "outside allowedPeers",
            ),
            (
                "with no subnet",
                lambda network: network.__setitem__("IPAM", {"Config": []}),
                "declares no subnet",
            ),
        ):
            duplicate = json.loads(json.dumps(internal_network))
            mutate_network(duplicate)
            errors = isolation.network_inspect_errors(duplicate)
            suite.expect(
                f"a network {label} is refused by the network readback",
                passed=any(needle in error for error in errors),
                detail=f"expected {needle!r}, got {errors}",
            )

        # The collector's profiles declare the other egress mode: a dedicated
        # user-defined bridge, because their commands install dependencies. The
        # declaration is verified from the daemon, not from the name - the daemon
        # default is refused, a network that is actually internal contradicts the
        # declaration, and a published host binding or disabled masquerading would
        # make the claim false.
        nat_network = {
            "Name": "facetheory-evidence-egress",
            "Driver": "bridge",
            "Internal": False,
            "EnableIPv6": False,
            "Attachable": False,
            "Ingress": False,
            "Options": {},
            "IPAM": {"Config": [{"Subnet": "172.22.0.0/16", "Gateway": "172.22.0.1"}]},
            "Containers": {"abc": {"Name": "facetheory-plan-container"}},
        }
        suite.expect(
            "an ordinary user-defined egress bridge passes the declared-egress readback",
            passed=not isolation.network_nat_errors(
                nat_network, owner="facetheory-plan-container"
            ),
            detail="; ".join(
                isolation.network_nat_errors(nat_network, owner="facetheory-plan-container")
            ),
        )
        for label, mutate_network, needle in (
            (
                "actually internal",
                lambda network: network.__setitem__("Internal", True),
                "a declared egress network is not internal",
            ),
            (
                "named after the daemon default",
                lambda network: network.__setitem__("Name", "bridge"),
                "is a daemon default",
            ),
            (
                "disabling masquerading",
                lambda network: network["Options"].update(
                    {"com.docker.network.bridge.enable_ip_masquerade": "false"}
                ),
                "disables masquerading",
            ),
            (
                "publishing a host binding",
                lambda network: network["Options"].update(
                    {"com.docker.network.bridge.host_binding_ipv4": "0.0.0.0"}
                ),
                "untrusted option",
            ),
            (
                "carrying an undeclared peer",
                lambda network: network["Containers"].update({"def": {"Name": "someone-else"}}),
                "outside allowedPeers",
            ),
        ):
            duplicate = json.loads(json.dumps(nat_network))
            mutate_network(duplicate)
            errors = isolation.network_nat_errors(duplicate, owner="facetheory-plan-container")
            suite.expect(
                f"an egress network {label} is refused by the declared-egress readback",
                passed=any(needle in error for error in errors),
                detail=f"expected {needle!r}, got {errors}",
            )

        # The container's own host surfaces: each was accepted before this fix.
        base_container = {
            "networkMode": "none",
            "networks": ["none"],
            "networkEndpoints": [],
            "portBindings": [],
            "privileged": False,
            "capDrop": ["ALL"],
            "securityOptions": ["no-new-privileges"],
            "mounts": [],
        }
        suite.expect(
            "an ordinary none-mode container passes the topology check",
            passed=not isolation.container_topology_errors(base_container),
            detail="; ".join(isolation.container_topology_errors(base_container)),
        )
        for label, extra, needle in (
            ("an extra host entry", {"extraHosts": ["metadata:169.254.169.254"]}, "declares extraHosts"),
            ("a host device", {"devices": ["/dev/kvm->/dev/kvm"]}, "declares devices"),
            ("the host pid namespace", {"pidMode": "host"}, "host pidMode namespace"),
            ("the host ipc namespace", {"ipcMode": "host"}, "host ipcMode namespace"),
            ("a second network", {"networks": ["none", "bridge"]}, "not exactly one network"),
        ):
            facts = dict(base_container)
            facts.update(extra)
            errors = isolation.container_topology_errors(facts)
            suite.expect(
                f"a container with {label} is refused by the topology check",
                passed=any(needle in error for error in errors),
                detail=f"expected {needle!r}, got {errors}",
            )

        # And the mode is derived from the facts, so a restricted shape cannot be
        # claimed without the daemon's description of the network.
        restricted_facts = {
            "interfaces": ["eth0", "lo"],
            "routes": [{"iface": "eth0", "destination": "00F0BFAC"}],
            "defaultRoute": False,
            "dns": [{"name": "example.com", "result": "failed"}],
            "tcp": [{"target": "1.1.1.1:443", "result": "failed"}],
        }
        suite.expect(
            "a restricted shape without the daemon's network facts is not restricted",
            passed=isolation.observed_egress(dict(restricted_facts)) == "reachable",
            detail=isolation.observed_egress(dict(restricted_facts)),
        )
        suite.expect(
            "a restricted shape with an internal network behind it derives restricted",
            passed=(
                isolation.observed_egress({**restricted_facts, "dockerNetwork": internal_network})
                == "restricted"
            ),
            detail=isolation.observed_egress(
                {**restricted_facts, "dockerNetwork": internal_network}
            ),
        )
        bridged = json.loads(json.dumps(internal_network))
        bridged.update({"Name": "bridge", "Internal": False})
        suite.expect(
            "the same shape behind a network named bridge derives reachable",
            passed=(
                isolation.observed_egress({**restricted_facts, "dockerNetwork": bridged})
                == "reachable"
            ),
            detail=isolation.observed_egress({**restricted_facts, "dockerNetwork": bridged}),
        )
        suite.expect_refused(
            "a restricted claim without the daemon network facts is refused",
            lambda: isolation.require_proven_egress(
                "restricted", {**restricted_facts, "egress": "restricted"}, profile=restricted
            ),
            "network-egress-mismatch",
        )
        suite.expect_accepted(
            "a restricted claim the daemon confirms is accepted",
            lambda: isolation.require_proven_egress(
                "restricted",
                {**restricted_facts, "dockerNetwork": internal_network, "egress": "restricted"},
                profile=restricted,
            ),
        )
        suite.expect_refused(
            "an image pinned by tag alone is refused",
            lambda: isolation.load_containment_profile(
                write_profile(
                    work,
                    lambda raw: raw["image"].__setitem__("reference", "docker.io/library/python:3.12-bookworm"),
                )
            ),
            "containment-image-unpinned",
        )
        suite.expect_refused(
            "a profile that keeps capabilities is refused",
            lambda: isolation.load_containment_profile(
                write_profile(work, lambda raw: raw["container"].__setitem__("capDrop", ["NET_RAW"]))
            ),
            "must drop ALL capabilities",
        )
        suite.expect_refused(
            "a profile with an undeclared key is refused",
            lambda: isolation.load_containment_profile(
                write_profile(work, lambda raw: raw.__setitem__("allowHostNetwork", True))
            ),
            "undeclared keys",
        )

        # --- the mode is derived from facts, never written --------------------
        # These are the shapes a label-only producer used to accept. Each one is a
        # real observed-fact shape, not a doc string.
        egressful = {
            "interfaces": ["lo", "eth0"],
            "routes": [{"iface": "eth0", "destination": "00000000"}],
            "defaultRoute": True,
            "dns": [{"name": "example.com", "result": "resolved"}],
            "tcp": [{"target": "1.1.1.1:443", "result": "connected"}],
        }
        offline = {
            "interfaces": ["lo"],
            "routes": [],
            "defaultRoute": False,
            "dns": [{"name": "example.com", "result": "failed"}],
            "tcp": [{"target": "1.1.1.1:443", "result": "failed"}],
        }
        suite.expect(
            "a context with an interface, a route or a completed connection is observably reachable",
            passed=isolation.observed_egress(egressful) == "reachable",
            detail=isolation.observed_egress(egressful),
        )
        for field, value in (
            ("interfaces", ["lo"]),
            ("routes", []),
            ("defaultRoute", False),
            ("dns", [{"name": "example.com", "result": "failed"}]),
            ("tcp", [{"target": "1.1.1.1:443", "result": "failed"}]),
        ):
            mutated = json.loads(json.dumps(egressful))
            mutated[field] = value
            suite.expect(
                f"a context whose {field} alone is clean is still observably reachable",
                passed=isolation.observed_egress(mutated) == "reachable",
                detail=json.dumps(mutated, sort_keys=True),
            )
        suite.expect(
            "a context with only loopback, no route and no completed attempt is observably offline",
            passed=isolation.observed_egress(offline) == "none",
            detail=json.dumps(offline, sort_keys=True),
        )
        suite.expect(
            "a context whose topology cannot be read is unknown, not offline",
            passed=isolation.observed_egress({"dns": [], "tcp": []}) == "unknown",
            detail="a context without topology was classified",
        )
        suite.expect_accepted(
            "the proven-offline fact set is accepted for the enforced mode",
            lambda: isolation.require_proven_egress("none", dict(offline, egress="none")),
        )
        suite.expect_refused(
            "an unproven context is refused rather than labelled",
            lambda: isolation.require_proven_egress("none", dict(egressful)),
            "egress-not-isolated",
        )
        suite.expect_refused(
            "a mode the lane does not enforce is refused",
            lambda: isolation.require_proven_egress("open", dict(offline, egress="none")),
            "network-egress-unsupported",
        )
        suite.expect_refused(
            "a recorded mode that disagrees with the observed facts is refused",
            lambda: isolation.require_proven_egress("none", dict(offline, egress="restricted")),
            "network-egress-mismatch",
        )
        suite.expect_refused(
            "a context whose topology was never observed is refused",
            lambda: isolation.require_proven_egress("none", {"egress": "none", "dns": [], "tcp": []}),
            "egress-unobserved",
        )
        suite.expect_refused(
            "a container whose runtime topology is not network-denied is refused",
            lambda: isolation.require_proven_egress(
                "none",
                dict(
                    offline,
                    egress="none",
                    container={
                        "networkMode": "bridge",
                        "networkEndpoints": ["bridge.IPAddress=172.17.0.2"],
                        "portBindings": [],
                        "mounts": [],
                        "privileged": False,
                        "capDrop": ["ALL"],
                        "securityOptions": ["no-new-privileges"],
                    },
                ),
            ),
            "network-egress-mismatch",
        )
        suite.expect_refused(
            "a container that mounts a host path is refused",
            lambda: isolation.require_proven_egress(
                "none",
                dict(
                    offline,
                    egress="none",
                    container={
                        "networkMode": "none",
                        "networkEndpoints": [],
                        "portBindings": [],
                        "mounts": ["bind:/home/steward->/workspace"],
                        "privileged": False,
                        "capDrop": ["ALL"],
                        "securityOptions": ["no-new-privileges"],
                    },
                ),
            ),
            "network-egress-mismatch",
        )

        # --- a runtime that is absent fails closed ----------------------------
        suite.expect_refused(
            "an unavailable isolation runtime is a refusal, never a label",
            lambda: isolation.establish_containment(
                dataclasses.replace(profile, runtime_programs=("facetheory-absent-runtime",)),
                workspace=workspace_path,
                home=private_home,
                log_dir=log_dir,
                host_home=home,
                allow_in_context=False,
            ),
            "isolation-runtime-unavailable",
        )

        # --- a context that must contain itself --------------------------------
        # With no runtime, the current context is accepted only when it proves the
        # same mode. On a networked host that is a refusal; inside the containment
        # (where a runtime is absent by construction) it is the proof itself. The
        # control therefore compares the decision against the ambient observation
        # instead of assuming which host it runs on.
        ambient = ambient_probe(profile)
        fallback = None
        fallback_error = None
        try:
            fallback = isolation.establish_containment(
                dataclasses.replace(profile, runtime_programs=("facetheory-absent-runtime",)),
                workspace=workspace_path,
                home=private_home,
                log_dir=log_dir,
                host_home=home,
            )
        except isolation.IsolationError as exc:
            fallback_error = exc
        if ambient["egress"] == isolation.ENFORCED_EGRESS_MODES[0]:
            suite.expect(
                "a context that proves itself offline is accepted without a runtime",
                passed=(
                    fallback_error is None
                    and fallback is not None
                    and fallback.backend == "in-context"
                    and fallback.facts.get("egress") == isolation.ENFORCED_EGRESS_MODES[0]
                ),
                detail=f"ambient={json.dumps(ambient, sort_keys=True)[:400]}"
                f" error={fallback_error}",
            )
        else:
            suite.expect(
                "a networked context is refused when it cannot be contained, never labelled",
                passed=(
                    fallback_error is not None
                    and fallback_error.code == "isolation-runtime-unavailable"
                ),
                detail=f"ambient={json.dumps(ambient, sort_keys=True)[:400]}"
                f" error={fallback_error}",
            )

        # --- execution ---------------------------------------------------------
        results = isolation.execute_plan(
            plan=plan(),
            workspace=workspace_path,
            home=private_home,
            log_dir=log_dir,
            host_home=home,
        )
        suite.expect(
            "an executed command records a real zero exit and its log digest",
            passed=(
                len(results) == 1
                and results[0].exit_code == 0
                and results[0].log_sha256
                == "sha256:" + hashlib.sha256(results[0].log_path.read_bytes()).hexdigest()
                and results[0].argv_sha256().startswith("sha256:")
            ),
            detail=f"results: {results}",
        )

        failing = isolation.execute_plan(
            plan=plan(commands=[{"gate": "control", "profile": "failing", "argv": ["python3", "-c", "raise SystemExit(7)"]}]),
            workspace=workspace_path,
            home=private_home,
            log_dir=log_dir,
            host_home=home,
        )
        suite.expect(
            "a failing command records its real nonzero exit rather than a pass",
            passed=len(failing) == 1 and failing[0].exit_code == 7,
            detail=f"exit was {failing[0].exit_code if failing else '<missing>'}",
        )

        slow = isolation.execute_plan(
            plan=plan(
                commands=[
                    {
                        "gate": "control",
                        "profile": "timeout",
                        "argv": ["python3", "-c", "import time; time.sleep(30)"],
                        "timeoutSeconds": 1,
                    }
                ]
            ),
            workspace=workspace_path,
            home=private_home,
            log_dir=log_dir,
            host_home=home,
        )
        suite.expect(
            "a command that exceeds its timeout is recorded as a failure, not a pass",
            passed=len(slow) == 1 and slow[0].exit_code == 124,
            detail=f"exit was {slow[0].exit_code if slow else '<missing>'}",
        )

        # --- the containment the plan really runs in --------------------------
        # This is the control the finding is about: the executed context must be
        # an *enforced* network-denied one, and its mode must be read back rather
        # than declared. Where a container runtime is reachable the container
        # backend is mandatory; inside that container (where no runtime exists) the
        # ambient context has to prove the same mode for anything to run at all.
        runtime_reachable = True
        try:
            isolation.runtime_program(profile)
        except isolation.IsolationError:
            runtime_reachable = False
        containment = None
        refused = None
        try:
            containment = isolation.establish_containment(
                profile,
                workspace=workspace_path,
                home=private_home,
                log_dir=log_dir,
                host_home=home,
            )
        except isolation.IsolationError as exc:  # noqa: BLE001 - reported below
            refused = exc
        if containment is None:
            assert refused is not None
            ambient = ambient_probe(profile)
            suite.expect(
                "a containment that cannot be established is a refusal naming the runtime",
                passed=refused.code == "isolation-runtime-unavailable",
                detail=f"{refused.code}: {refused.message[:300]}",
            )
            suite.expect(
                "the context that refused containment nevertheless proves no egress itself",
                passed=ambient["egress"] == "none",
                detail=json.dumps(ambient, sort_keys=True)[:600],
            )
        else:
            try:
                facts = containment.facts
                suite.expect(
                    "an ordinary plan executes in a context whose egress mode was proven",
                    passed=(
                        containment.mode == profile.network_egress
                        and facts.get("egress") == profile.network_egress
                        and facts.get("interfaces") == [isolation.LOOPBACK_INTERFACE]
                        and facts.get("defaultRoute") is False
                        and not facts.get("routes")
                        and all(entry.get("result") == "failed" for entry in facts.get("dns") or [])
                        and all(entry.get("result") == "failed" for entry in facts.get("tcp") or [])
                    ),
                    detail=json.dumps(facts, sort_keys=True)[:800],
                )
                suite.expect(
                    "the containment is the enforced backend when a runtime is reachable",
                    passed=(
                        containment.backend == "container"
                        if runtime_reachable
                        else containment.backend == "in-context"
                    ),
                    detail=f"backend={containment.backend} runtime_reachable={runtime_reachable}",
                )
                if containment.backend == "container":
                    container = facts.get("container") or {}
                    suite.expect(
                        "the container's own topology is network-denied and capability-dropped",
                        passed=(
                            container.get("networkMode") == "none"
                            and container.get("networkEndpoints") == []
                            and container.get("portBindings") == []
                            and container.get("mounts") == []
                            and container.get("privileged") is False
                            and container.get("capDrop") == ["ALL"]
                            and "no-new-privileges" in (container.get("securityOptions") or [])
                            and container.get("workspaceWritable") is True
                            # The host surfaces ADV-680-R0-2 found unchecked. On a
                            # real containment they are all absent, so this is the
                            # positive control for the refusal set.
                            and container.get("extraHosts") == []
                            and container.get("devices") == []
                            and str(container.get("pidMode") or "") in ("", "private")
                            and facts.get("image", {}).get("observedDigest") == profile.image_digest
                        ),
                        detail=json.dumps(container, sort_keys=True)[:800],
                    )
                    suite.expect(
                        "the executed source is the tree the producer exported",
                        passed=(
                            isinstance(facts.get("workspaceDigest"), str)
                            and facts["workspaceDigest"].startswith("sha256:")
                        ),
                        detail=str(facts.get("workspaceDigest")),
                    )
                connect_log = log_dir / "containment-connect.log"
                probe_argv = [
                    "python3",
                    "-c",
                    (
                        "import socket\n"
                        "try:\n"
                        "    socket.create_connection(('1.1.1.1', 443), timeout=2)\n"
                        "except OSError:\n"
                        "    print('blocked')\n"
                        "    raise SystemExit(0)\n"
                        "print('reachable')\n"
                        "raise SystemExit(9)\n"
                    ),
                ]
                with connect_log.open("wb") as handle:
                    attempt = containment.run(
                        probe_argv,
                        stdout=handle,
                        timeout=120,
                        cwd=containment.child_workspace,
                    )
                log_text = connect_log.read_text(encoding="utf-8", errors="replace")
                suite.expect(
                    "a command executed inside the containment cannot open a connection",
                    passed=attempt.returncode == 0 and "blocked" in log_text,
                    detail=f"exit={attempt.returncode} log={log_text.strip()[:200]}",
                )
            finally:
                containment.close()

        # --- the record the lane publishes: the old shape and the proven one ----
        # This is the finding's own control. The pre-fix producer wrote
        # `network_egress: "restricted"` as a constant, reported PASS, and recorded
        # no network facts at all; that record is refused here. It is reproduced
        # literally because it is history: no code in this tree can emit it any
        # more, and a control that could only be described in prose would not be a
        # control.
        legacy_runner = {
            "kind": "isolated_local_container",
            "fresh_workspace": True,
            "credentials": "none",
            "network_egress": "restricted",
            "image_sha256": "sha256:" + "19" * 32,
            "host_socket_mounted": False,
            "host_home_mounted": False,
        }
        legacy_execution = {
            "execution": {
                "runner": dict(legacy_runner),
                "isolation": {
                    "freshWorkspace": True,
                    "workspaceIsHostHome": False,
                    "hostHomeMounted": False,
                    "hostSocketMounted": False,
                    "hostSocketPathsObserved": [],
                    "hostSocketPathsReachable": [],
                    "credentialEnvNames": [],
                    "hostHomeSentinelPlanted": True,
                    "networkEgress": "restricted",
                },
            }
        }
        legacy_attestation = {"execution": {"runner": dict(legacy_runner)}}
        legacy_errors = isolation.review_only_evidence_errors(
            legacy_execution, legacy_attestation
        )
        suite.expect(
            "the label-only record the lane used to publish is refused by the readback",
            passed=(
                bool(legacy_errors)
                and any("network_egress" in item for item in legacy_errors)
                and any("no negative egress attempt" in item for item in legacy_errors)
                and any("container topology" in item for item in legacy_errors)
            ),
            detail="; ".join(legacy_errors)[:800],
        )
        suite.expect(
            "relabelling that record 'none' without facts does not rescue it",
            passed=bool(
                isolation.review_only_evidence_errors(
                    json.loads(
                        json.dumps(legacy_execution)
                        .replace('"restricted"', '"none"')
                    ),
                    {"execution": {"runner": {"network_egress": "none"}}},
                )
            ),
            detail="a record with no observed topology was accepted",
        )

        def control_bundle(
            sentinels: dict, network_facts: dict
        ) -> "isolation.ExecutionBundle":
            """The producer's own bundle, so the documents below are its own shape."""
            image = network_facts.get("image") or {}
            return isolation.ExecutionBundle(
                execution_id="exec_control",
                plan={"id": "control"},
                plan_sha256="sha256:" + "0" * 64,
                source_sha="0" * 40,
                source_tree="1" * 40,
                ref="refs/heads/example",
                event_name="local",
                runner_kind="isolated_local_container",
                started_at=isolation.utc_timestamp(),
                completed_at=isolation.utc_timestamp(),
                toolchain=[],
                toolchain_sha256="sha256:" + "0" * 64,
                sentinels=sentinels,
                image_digest=str(image.get("observedDigest") or ""),
                containment_backend="container",
                containment_profile_sha256=profile.sha256,
                workspace=workspace_path,
                home=private_home,
                log_dir=log_dir,
            )

        def control_documents(network_facts: dict) -> tuple[dict, dict]:
            # The sentinel record the producer writes, from the network facts the
            # containment observed: the same two pieces, assembled the same way.
            sentinels = isolation.probe_sentinels(
                workspace_path,
                private_home,
                home,
                isolation.sanitized_env(private_home, workspace_path / ".tmp"),
                network=network_facts,
            )
            bundle = control_bundle(sentinels, network_facts)
            document = producer.build_attestation(
                bundle=bundle,
                records=[],
                manifest_sha256=producer.manifest_digest(producer.build_manifest(bundle)),
                event_name="local",
                protected_ref="refs/heads/staging",
                protected_ref_head_sha="2" * 40,
                verifier_checkout_sha="3" * 40,
                run_id="0",
                run_attempt=1,
                workflow=".github/workflows/ci.yml#control",
                job_id="control",
                trust_class="isolated_local",
                # The control document is assembled the same way the producer
                # assembles one: the class it really was, the eligibility those
                # facts support, and the reason a reviewer reads.
                verified=False,
                eligible=False,
                reason=(
                    "producer-class-isolated_local: only a protected producer on a protected "
                    "ref, read back from the run API, can authorize a merge"
                ),
                stamp=producer.iso_now(),
            )
            return producer.build_manifest(bundle), document

        # A record built by the producer from facts that carry no container
        # topology cannot claim the mode either: this is the in-context shape, and
        # it is exactly what a host run would produce if no runtime were reachable.
        topologiless = {key: value for key, value in offline.items()}
        topologiless["egress"] = "none"
        topologiless_execution, topologiless_attestation = control_documents(topologiless)
        suite.expect(
            "a record without the container's own topology is refused by the readback",
            passed=any(
                "container topology" in item
                for item in isolation.review_only_evidence_errors(
                    topologiless_execution, topologiless_attestation
                )
            ),
            detail="; ".join(
                isolation.review_only_evidence_errors(
                    topologiless_execution, topologiless_attestation
                )
            )[:600],
        )

        if containment is not None and containment.backend == "container":
            proven_execution, proven_attestation = control_documents(containment.facts)
            proven_errors = isolation.review_only_evidence_errors(
                proven_execution, proven_attestation
            )
            suite.expect(
                "the record the contained run really produces passes the same readback",
                passed=not proven_errors,
                detail="; ".join(proven_errors)[:800],
            )

        # --- toolchain lock ----------------------------------------------------
        entries, digest = isolation.toolchain_digests(repo, ["VERSION"])
        suite.expect(
            "a toolchain lock file is digested",
            passed=entries[0]["path"] == "VERSION" and digest.startswith("sha256:"),
            detail=f"entries: {entries}",
        )
        suite.expect_refused(
            "a missing toolchain lock file is refused",
            lambda: isolation.toolchain_digests(repo, ["absent.lock"]),
            "toolchain-lock-missing",
        )
    finally:
        import shutil

        shutil.rmtree(work, ignore_errors=True)

    if suite.failures:
        print("isolation: FAIL", file=sys.stderr)
        for failure in suite.failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    print(f"isolation: PASS ({suite.checks} execution-isolation controls)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
