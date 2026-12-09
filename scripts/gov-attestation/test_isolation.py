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
