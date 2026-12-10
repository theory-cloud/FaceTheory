#!/usr/bin/env python3
"""Read a collector container back from the daemon and refuse anything unexpected.

The collector executes repository content inside a container, so what it claims
about that container has to come from what the daemon says the container *is*, not
from the flags the collector passed: a flag the daemon ignored, a device it added,
a host namespace that stayed shared, or a network that is merely *named* like the
encoded one are all refusals before a single gate command runs.

The property set is the one `scripts/gov-attestation/isolation.py` enforces for the
execution-attestation lane, imported rather than restated. `ADV-680-R1-2` found the
two readbacks disagreeing: the collector accepted a non-internal NAT bridge that
carried the encoded name, a `--device`, an `--add-host` entry and host PID/IPC
sharing, while the attestation lane refused all four. One implementation, two
callers.

What stays here is what only the collector has: its reviewed mounts (expected, so
they cannot go to the shared check, which refuses every mount), its one added
capability, its pids limit, the credential names it scrubs, and the network it
declares for restricted egress.

Exit codes: 0 the container is the declared containment, 1 a refusal, 2 the
documents could not be read.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "gov-attestation"))

import isolation  # noqa: E402

EXIT_PASS = 0
EXIT_FAIL = 1
EXIT_BLOCKED = 2


def load_document(path: str, label: str) -> dict:
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
    except OSError as exc:
        raise SystemExit(f"container-readback: BLOCKED ({label} {path} cannot be read: {exc})")
    except json.JSONDecodeError as exc:
        raise SystemExit(f"container-readback: BLOCKED ({label} {path} is not JSON: {exc})")
    document = payload[0] if isinstance(payload, list) and payload else payload
    if not isinstance(document, dict):
        raise SystemExit(f"container-readback: BLOCKED ({label} {path} is not a JSON object)")
    return document


def normalize_security_options(values: list) -> list[str]:
    """`no-new-privileges:true` and `no-new-privileges` are one property."""
    normalized = set()
    for value in values:
        text = str(value)
        normalized.add(
            "no-new-privileges" if text.startswith("no-new-privileges") else text
        )
    return sorted(normalized)


def container_facts(document: dict) -> dict:
    """The container's own topology, in the shape the shared checks read."""
    host = document.get("HostConfig") or {}
    networks = (document.get("NetworkSettings") or {}).get("Networks") or {}
    endpoints: list[str] = []
    for key, value in sorted(networks.items()):
        for field in ("IPAddress", "GlobalIPv6Address", "Gateway"):
            if (value or {}).get(field):
                endpoints.append(f"{key}.{field}={value[field]}")
    return {
        "name": str(document.get("Name") or "").lstrip("/"),
        "networkMode": host.get("NetworkMode"),
        "networks": sorted(networks),
        # Host authority that survives a correct-looking network mode.
        "devices": sorted(
            f"{(item or {}).get('PathOnHost')}->{(item or {}).get('PathInContainer')}"
            for item in (host.get("Devices") or [])
        ),
        "extraHosts": sorted(
            str((item or {}).get("HostIp", "")) + ":" + str((item or {}).get("Hostname", ""))
            if isinstance(item, dict)
            else str(item)
            for item in (host.get("ExtraHosts") or [])
        ),
        "pidMode": host.get("PidMode") or "",
        "ipcMode": host.get("IpcMode") or "",
        "utsMode": host.get("UTSMode") or "",
        "usernsMode": host.get("UsernsMode") or "",
        "cgroupnsMode": host.get("CgroupnsMode") or "",
        "networkEndpoints": endpoints,
        "portBindings": sorted(host.get("PortBindings") or {}),
        "privileged": bool(host.get("Privileged")),
        "capDrop": sorted(str(value).upper() for value in host.get("CapDrop") or []),
        "securityOptions": normalize_security_options(host.get("SecurityOpt") or []),
        # The collector's mounts are reviewed below; the shared check refuses every
        # mount, so it is handed none and the judgement stays in one place.
        "mounts": [],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--container-inspect", required=True)
    parser.add_argument("--network-inspect", default=None)
    parser.add_argument("--egress", required=True, choices=["none", "restricted", "nat"])
    parser.add_argument("--network-name", default="")
    parser.add_argument("--source-root", required=True)
    parser.add_argument("--evidence-root", required=True)
    parser.add_argument("--log-root", required=True)
    parser.add_argument("--pids-limit", type=int, default=2048)
    parser.add_argument(
        "--scrub-env",
        action="append",
        default=[],
        help="a credential variable name the collector passes empty; a value here is a leak",
    )
    args = parser.parse_args(argv)

    if args.egress != "none" and not args.network_name:
        print(
            "container-readback: FAIL (a profile that declares egress names no network, so the "
            "container cannot be on an encoded one)",
            file=sys.stderr,
        )
        return EXIT_FAIL

    document = load_document(args.container_inspect, "container inspect")
    facts = container_facts(document)
    host = document.get("HostConfig") or {}
    config = document.get("Config") or {}

    expected_mode = "none" if args.egress == "none" else args.network_name
    problems: list[str] = []

    # The shared topology check: network mode, endpoints, published ports, host
    # devices, extra hosts and every shared namespace.
    problems.extend(
        isolation.container_topology_errors(
            facts,
            network_mode=expected_mode,
            network_name=args.network_name if args.egress == "restricted" else "",
        )
    )

    cap_drop = {str(value).upper() for value in host.get("CapDrop") or []}
    if "ALL" not in cap_drop:
        problems.append(f"no capability was dropped (CapDrop={sorted(cap_drop)})")
    cap_add = sorted(str(value).upper().removeprefix("CAP_") for value in host.get("CapAdd") or [])
    if cap_add != ["CHOWN"]:
        problems.append(f"capabilities were added beyond CHOWN: {cap_add}")

    pids_limit = host.get("PidsLimit")
    try:
        observed_pids = int(pids_limit) if pids_limit is not None else None
    except (TypeError, ValueError):
        observed_pids = None
    if observed_pids != args.pids_limit:
        problems.append(f"the process limit is {pids_limit!r}, not {args.pids_limit}")

    allowed_binds = {
        f"{args.source_root}:/src:ro",
        f"{args.evidence_root}:/out",
        f"{args.log_root}:/out-local",
    }
    binds = [str(value) for value in host.get("Binds") or []]
    unexpected_binds = [value for value in binds if value not in allowed_binds]
    if unexpected_binds:
        problems.append(f"mounts outside the reviewed set: {unexpected_binds}")
    for required_bind in sorted(allowed_binds):
        if required_bind not in binds:
            problems.append(f"missing reviewed mount: {required_bind}")
    tmpfs = sorted(str(key) for key in (host.get("Tmpfs") or {}))
    if tmpfs != ["/root/.npm", "/tmp"]:
        problems.append(f"tmpfs mounts are {tmpfs}, not the reviewed set")

    inherited: list[str] = []
    for item in config.get("Env") or []:
        name, _, value = str(item).partition("=")
        if name in args.scrub_env and value:
            inherited.append(name)
    if inherited:
        problems.append(f"credentials reached the container: {sorted(inherited)}")

    observation = (
        f"network={facts['networkMode']} networks={facts['networks']} "
        f"privileged={bool(host.get('Privileged'))} capDrop={sorted(cap_drop)} capAdd={cap_add} "
        f"securityOpt={facts['securityOptions']} pidsLimit={pids_limit} "
        f"binds={binds} tmpfs={tmpfs} credentialEnv={sorted(inherited)}"
    )

    # The encoded egress network, read from the daemon: `Internal`, the driver, no
    # option that puts NAT or a host binding back, a declared subnet, and no peer
    # but this container. A real non-internal NAT bridge carrying the encoded name
    # fails on the properties rather than on the name.
    if args.egress != "none":
        if not args.network_inspect:
            problems.append(
                "the profile restricts egress but no network inspect was read, so the network "
                "the container joined is unproven"
            )
        else:
            network = load_document(args.network_inspect, "network inspect")
            check = (
                isolation.network_inspect_errors
                if args.egress == "restricted"
                else isolation.network_nat_errors
            )
            problems.extend(check(network, owner=facts["name"], allowed_peers=()))
            ipam = ((network.get("IPAM") or {}).get("Config") or [{}])
            observation += (
                f" networkName={args.network_name} internal={network.get('Internal')!r} "
                f"driver={network.get('Driver')!r} "
                f"gateway={[entry.get('Gateway') for entry in ipam if isinstance(entry, dict)]}"
            )

    if problems:
        print("isolation readback FAILED", file=sys.stderr)
        print(f"observed: {observation}", file=sys.stderr)
        for problem in problems:
            print(f"- {problem}", file=sys.stderr)
        return EXIT_FAIL
    print(f"isolation readback verified ({observation})", file=sys.stderr)
    return EXIT_PASS


if __name__ == "__main__":
    raise SystemExit(main())
