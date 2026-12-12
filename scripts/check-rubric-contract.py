#!/usr/bin/env python3
"""Pin the rubric command contract structurally instead of by substring.

The rubric is the repository's one governance entry point, and three separate
surfaces used to describe it with `grep -Fq` needles:

  * `scripts/evidence/validation-gates.json` had to contain the bytes `"make",`,
    which any `make` invocation satisfies;
  * the `Makefile` rubric recipe had to *contain* the verifier path, which an
    `@echo bash gov-infra/verifiers/gov-verify-rubric.sh` line also satisfies
    while never running the verifier;
  * `.github/workflows/ci.yml` had to *contain* the staging comparison in the
    `rubric` job's `if:`, which a trailing `&& <always false>` conjunct also
    satisfies while disabling the only job that verifies evidence.

A substring is not a command plan. This module parses each surface and requires
the exact reviewed plan, so a substituted target, a no-op recipe or a disabling
condition is refused by name. It also pins *where the verifier comes from*: the
`rubric` job must run policy from the protected lane over the candidate's
records, prove that policy is an ancestor of the candidate, prove that the
protected verifier can actually be pointed at a candidate root, and never fall
back to the candidate's own copy of the verifier.

A needle in the workflow file is not a step either. `ADV-680-R0-1` demonstrated
the difference: deleting the protected relocation, ancestry, `--root` and
verifier steps while keeping their text behind `#`, and invoking the candidate's
own `scripts/evidence/verify-all.sh` without the `bash ` prefix, satisfied every
`in text` assertion here *and* every `grep -Fq` assertion in
`scripts/verify-ci-rubric-enforced.sh`. So the `rubric` job is now parsed into
its real step list, each step's `run:` body is read, shell comment lines are
removed, and the required commands must appear **in executed code and in order**.
An invocation is banned by the *path it names*, so no spelling of it passes, and
the `--root` capability is proved by running the protected verifier at a root
that cannot be its own instead of by finding the flag's name in a comment.

Naming a file is not the same as naming it in one position. `ADV-680-R3-1`
replaced the protected verifier with candidate bytes through
`dd if=... of="${verifier}"`, `python3 -c` and `node -e`, and `ADV-680-R3-2`
deleted the seeded probe record with `find -delete`, `find | xargs rm` and
interpreter bodies. Every one of those wrote or deleted through a word a
position list never inspected: `of=` is not an operand, an interpreter body is
one opaque string, and `find` is not a write head. Both fences are therefore
*mention* fences with a closed set of permitted uses - the protected tree is
read-only to the candidate, the seeded probe root has to survive until the probe
reads it - and a use this guard cannot read is refused rather than trusted.

`ADV-680-R3-3` showed the same lesson one level out: a container argv is an
argument to `docker`, so `docker run ... alpine node -e '...verify-all.sh...'`
had a resolved, non-empty argv whose head this guard did not model, and the "no
argv to read" refusal never fired. A container argv is now judged by what its
tokens mention and by whether its interpreter is one this guard models.

Two mention fences only hold if they are the same fence. `ADV-680-R4-1` deleted
the seeded probe record through spellings the protected-home fence already
refused - bare `$RUNNER_TEMP`, `cd "${RUNNER_TEMP}" && rm -rf
root-capability-probe`, the escaped `root\\-capability\\-probe`, and `node -e` /
`python3 -c` bodies joining `RUNNER_TEMP` to the segment at runtime - because the
probe fence compared one absolute braced string. One directory, several
spellings: both fences now resolve them identically, and the escapes and variable
forms a shell consumes are matched rather than the single spelling the plan
happens to write. A path assembled from character codes remains outside static
text, which both fences state instead of implying they cover it.

Every checker is a pure function of text, so `self-test` runs the same checks
over mutated fixtures entirely in memory: each mutation below must be refused
and each canonical fixture accepted. Nothing is written to a file, so the pin
cannot pass for the wrong reason and the control set has no storage step to
misread.

Usage:
  scripts/check-rubric-contract.py guard [--root DIR]
  scripts/check-rubric-contract.py self-test
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REGISTRY_PATH = "scripts/evidence/validation-gates.json"
MAKEFILE_PATH = "Makefile"
CI_PATH = ".github/workflows/ci.yml"
VERIFIER_PATH = "gov-infra/verifiers/gov-verify-rubric.sh"

RUBRIC_JOB_ID = "rubric"

# The reviewed command plan: exactly one command, whose argv is the repository's
# one rubric entry point. Anything else in this gate is a different plan.
EXPECTED_RUBRIC_COMMANDS = [{"id": "rubric", "argv": ["make", "rubric"]}]
EXPECTED_RUBRIC_SCOPE = ["**"]

# The only recipe line the rubric target may carry. `@` and `-` are make
# modifiers, not part of the command, so they are stripped before comparison.
EXPECTED_RECIPE = "bash gov-infra/verifiers/gov-verify-rubric.sh"

# The only condition the evidence-verifying job may carry. A conjunct, a
# disjunct, a negation or a `${{ }}` wrapper are all different conditions.
#
# It carries two conjuncts because `ci.yml` also triggers on
# `pull_request_target`, which exists for exactly one job (the protected
# producer): that is the one candidate-binding event whose workflow definition
# comes from the base ref. Every other job must stay on `pull_request`, because
# on the target event the default checkout is the *base* ref - a gate would then
# verify the protected tree and still report its context green for the
# candidate. Both conjuncts are part of the pinned shape; dropping either, or
# adding a third, is a different plan.
EXPECTED_EVENT = "github.event_name == 'pull_request'"
EXPECTED_CONDITION = EXPECTED_EVENT + " && github.event.pull_request.base.ref == 'staging'"

# Policy is the verifier, its gate registry and the approved command sets; proof
# is the records. A pull request can change both, so the job runs policy from the
# protected lane and points it at the candidate tree. The policy checkout is a
# staging directory that is moved out of the candidate workspace before anything
# verifies: the evidence snapshot enumerates untracked files, and policy sitting
# inside the tree under test would change the tree under test.
POLICY_CHECKOUT_REF_KEY = "ref"
POLICY_CHECKOUT_REF_VALUE = "refs/heads/staging"
POLICY_CHECKOUT_PATH_KEY = "path"
POLICY_CHECKOUT_PATH_VALUE = ".trusted-verifier-policy"
EXPECTED_POLICY_RELOCATION = 'mv .trusted-verifier-policy "${RUNNER_TEMP}/trusted-verifier"'
EXPECTED_VERIFIER_POINTER = (
    'verifier="${RUNNER_TEMP}/trusted-verifier/scripts/evidence/verify-all.sh"'
)
# Where the protected policy tree lives once it is outside the candidate.
TRUSTED_VERIFIER_HOME = "${RUNNER_TEMP}/trusted-verifier/"
# The protected pointer as a *value*, and the variable it is bound to. The
# plan resolves the variable, so a second binding cannot point the probe or
# the run at a different file than the one the plan verified.
TRUSTED_VERIFIER_POINTER = "${RUNNER_TEMP}/trusted-verifier/scripts/evidence/verify-all.sh"
TRACKED_VERIFIER_VARIABLE = "verifier"

# A verifier that does not understand `--root` would ignore it and verify the
# protected lane's own records, which is green for a tree nobody asked about.
# Mentioning the flag is not understanding it: the old guard grepped for the
# string `--root` and the review kept the string while deleting the behaviour. So
# the capability is *executed* - the protected verifier is run at a candidate
# root that holds nothing, and a verifier that ignores the flag (and therefore
# re-verifies its own, valid, records) is refused.
EXPECTED_ROOT_PROBE_DIR = 'probe="${RUNNER_TEMP}/root-capability-probe"'
EXPECTED_ROOT_PROBE_DIR_VALUE = "${RUNNER_TEMP}/root-capability-probe"
# The same directory named relatively, escaped, or joined at runtime - the
# spellings `ADV-680-R4-1` used to delete the seeded record the probe proves.
ROOT_PROBE_SEGMENT = "root-capability-probe"
# One variable, two spellings. The plan writes `${RUNNER_TEMP}`; a hostile
# command may write `$RUNNER_TEMP` and reach the same directory.
BARE_RUNNER_TEMP = "$RUNNER_TEMP"
BRACED_RUNNER_TEMP = "${RUNNER_TEMP}"
EXPECTED_ROOT_PROBE_RUN = 'bash "${verifier}" --root "${probe}"'
# Policy the candidate does not descend from cannot be the policy this candidate
# was reviewed under.
EXPECTED_ANCESTRY_PROOF = "git merge-base --is-ancestor"
EXPECTED_RUN = 'bash "${verifier}" --root .'

# Running the candidate's own verifier against the candidate's own registry lets
# a change judge itself, and executing the rubric in CI would do the same. These
# are banned by the *path invoked*, so `bash x`, `./x`, `sh x`, a bare `x`, a
# quoted `x` and an absolute `x` are one refusal. A path under the trusted policy
# checkout is the only allowed location for the first one.
CANDIDATE_VERIFIER_PATH = "scripts/evidence/verify-all.sh"
HOSTILE_RUBRIC_PATHS = ("gov-infra/verifiers/gov-verify-rubric.sh",)

# The trusted policy tree is the one directory the candidate may not write into.
# Relocating it there is the plan; copying candidate bytes over it afterwards is
# how a pointer bound to the protected file ends up executing candidate content.
TRUSTED_VERIFIER_HOME_ROOT = "${RUNNER_TEMP}/trusted-verifier"
# The same directory named relatively, once a `cd` has chosen its parent.
TRUSTED_VERIFIER_HOME_SEGMENT = "trusted-verifier"

# The uses of the protected tree are a closed set: relocate policy into it, prove
# that policy is an ancestor, bind the pointer, then execute or read the verifier.
# Everything else that *names* it is refused.
#
# A destination allowlist cannot express that. `ADV-680-R3-1` replaced the trusted
# verifier with candidate bytes through `dd if=... of="${verifier}"`, `python3 -c`
# and `node -e`, and every one of those named the home in a shape a write-head list
# never looked at: `of=` is not an operand, `python3` is not a write head, and an
# interpreter body is one opaque string whose write happens inside it. So the fence
# is a *mention* fence - the home is read-only to the candidate, and a use this
# guard cannot read is not a use the plan approved.
TRUSTED_HOME_MENTION_HEADS = frozenset(
    {
        # Reading the protected tree, and nothing else.
        "sha256sum",
        "shasum",
        "sha1sum",
        "md5sum",
        "cksum",
        "wc",
        "stat",
        "file",
        "ls",
        "cat",
        "head",
        "tail",
        "grep",
        "egrep",
        "fgrep",
        "cmp",
        "diff",
        "basename",
        "dirname",
        "realpath",
        "readlink",
        "test",
        "[",
        "[[",
        "jq",
        "tr",
        "sort",
        "uniq",
        "nl",
        # A message naming the verifier is not a use of it; a message that writes
        # onto it is caught by the redirection rule before this list is consulted.
        "printf",
        "echo",
    }
)

# Destructive or replacing, as opposed to merely creating: between the probe seed
# and the probe, only these can take the seeded content back out.
PROBE_DESTRUCTIVE_HEADS = frozenset(
    {
        "rm",
        "rmdir",
        "truncate",
        "mv",
        "cp",
        "install",
        "rsync",
        "ln",
        "dd",
        "sed",
        "shred",
        "unlink",
        "tee",
        "chmod",
        "chown",
        "patch",
        "tar",
        "unzip",
    }
)
# Between the seed and the probe the seeded content has to survive, so a command
# that names the probe root is refused unless it plainly only reads or creates.
# `ADV-680-R3-2` deleted the seeded record with `find ... -delete`, with
# `find ... | xargs rm -f` and from interpreter bodies, none of which is a write
# head: the same lesson as the home, on the other path. `ADV-680-R4-1` then
# deleted it by *spelling* the root differently, so "names the probe root" is
# decided by the same `_mentions_fenced_path` the protected home uses.
PROBE_READ_ONLY_HEADS = frozenset(
    {
        "test",
        "[",
        "[[",
        "ls",
        "cat",
        "head",
        "tail",
        "wc",
        "stat",
        "grep",
        "egrep",
        "fgrep",
        "sha256sum",
        "shasum",
        "md5sum",
        "cmp",
        "diff",
        "sort",
        "uniq",
        "tr",
        "cut",
        "true",
        "false",
        ":",
        "printf",
        "echo",
        "mkdir",
        "touch",
    }
)
# `find` reads its directory unless one of these is asked for, and each of them
# destroys what it finds or runs a command on it.
FIND_DESTRUCTIVE_FLAGS = (
    "-delete",
    "-exec",
    "-execdir",
    "-ok",
    "-okdir",
    "-fprint",
    "-fprint0",
    "-fprintf",
    "-fls",
)

# Interpreters whose arguments are code this guard does not lex. `bash -c` bodies
# are re-lexed as the commands they are, so the shell family is not one of these:
# for an opaque interpreter, a mention of the candidate verifier anywhere in its
# argv is an execution of it rather than a message about it.
OPAQUE_INTERPRETERS = frozenset(
    {"python", "python3", "node", "nodejs", "perl", "ruby", "php", "lua", "deno", "bun", "osascript"}
)
# `git` in the trusted home is a write unless it is one of the reads the plan
# itself performs, so the subcommand decides rather than the command name.
GIT_READ_ONLY_SUBCOMMANDS = frozenset(
    {
        "rev-parse",
        "merge-base",
        "log",
        "show",
        "status",
        "cat-file",
        "ls-tree",
        "ls-files",
        "describe",
        "rev-list",
        "diff",
        "grep",
        "show-ref",
        "symbolic-ref",
        "for-each-ref",
        "--version",
    }
)
GIT_GLOBAL_VALUE_FLAGS = frozenset({"-C", "-c", "--git-dir", "--work-tree", "--namespace"})

# `docker run ... alpine sh -c "scripts/evidence/verify-all.sh"` runs candidate
# bytes without the per-job ban ever seeing the path, because the container's own
# argv is an argument to `docker`, not a command this shell executes. The argv is
# resolved through the container command, or the execution is refused unmodelled.
DOCKER_HEADS = frozenset({"docker", "podman"})
DOCKER_EXEC_SUBCOMMANDS = frozenset({"run", "create", "exec"})
# Subcommands that execute no candidate bytes in the judged job.
DOCKER_INERT_SUBCOMMANDS = frozenset(
    {
        "ps",
        "images",
        "inspect",
        "logs",
        "version",
        "info",
        "pull",
        "push",
        "tag",
        "search",
        "history",
        "diff",
        "stats",
        "top",
        "port",
        "wait",
        "rm",
        "rmi",
        "kill",
        "pause",
        "unpause",
        "stop",
        "restart",
        "network",
        "volume",
        "system",
        "image",
        "context",
        "login",
        "logout",
        "cp",
    }
)
# Flags that consume the following word, so the image/command position is found
# rather than guessed.
DOCKER_VALUE_FLAGS = frozenset(
    {
        "-v",
        "--volume",
        "-w",
        "--workdir",
        "-e",
        "--env",
        "--env-file",
        "-p",
        "--publish",
        "--name",
        "--network",
        "--net",
        "--user",
        "-u",
        "--mount",
        "--device",
        "--pid",
        "--ipc",
        "--add-host",
        "--platform",
        "--memory",
        "--cpus",
        "-m",
        "--entrypoint",
        "--label",
        "-l",
        "--cap-add",
        "--cap-drop",
        "--security-opt",
        "--ulimit",
        "--tmpfs",
        "--expose",
        "--hostname",
        "-h",
        "--dns",
    }
)


class _Unmodelled:
    """Sentinel: a container command the guard cannot read, so it refuses it."""


UNMODELLED_DOCKER = _Unmodelled()

# A resolved container argv is only readable when its head is a command whose
# behaviour this guard knows. `docker run ... alpine node -e '...verify-all.sh...'`
# had a *non-empty* resolved argv, so it passed the "no argv" refusal while its
# interpreter ran candidate bytes: a head the guard does not model is an
# execution it cannot read. `ADV-680-R3-3`.
DOCKER_MODELED_HEADS = frozenset(
    {
        # Shell heads: their `-c` body is re-lexed as the commands it is.
        "bash",
        "sh",
        "dash",
        "zsh",
        "ksh",
        "source",
        ".",
        "exec",
        "command",
        "nohup",
        "time",
        # Plainly inert: these read, print, or create, and run no candidate bytes.
        "echo",
        "printf",
        "true",
        "false",
        ":",
        "ls",
        "cat",
        "head",
        "tail",
        "grep",
        "wc",
        "pwd",
        "id",
        "whoami",
        "date",
        "uname",
        "ps",
        "test",
        "[",
        "[[",
        "mkdir",
        "touch",
        "sha256sum",
        "shasum",
        "stat",
        "diff",
        "cmp",
        "sort",
        "uniq",
        "tr",
        "cut",
    }
)

# Shell and make constructs that would reach the verifier without being the
# verifier invocation itself.
INDIRECTION_TOKENS = (
    "echo",
    "printf",
    "$(info",
    "$(warning",
    "$(error",
    "|| true",
    "|| :",
    ": #",
)

# A make invocation of the rubric target, whatever its spelling: `$(MAKE)`,
# `${MAKE}`, plain `make`, and any option or variable tokens between the
# invocation and the target (`make -C . rubric`, `make --directory=. rubric`,
# `make -f x.mk rubric`, `make 'rubric'`).
MAKE_TOKENS = ("make", "$(MAKE)", "${MAKE}")


def check_registry(text: str, label: str = REGISTRY_PATH) -> list[str]:
    """Return the problems with the rubric gate's recorded command plan."""
    problems: list[str] = []
    try:
        registry = json.loads(text)
    except json.JSONDecodeError as exc:
        return [f"{label}: unreadable ({exc})"]
    if not isinstance(registry, dict):
        return [f"{label}: registry must be a JSON object"]
    gates = registry.get("gates")
    if not isinstance(gates, dict):
        return [f"{label}: registry declares no gates object"]
    rubric = gates.get("rubric")
    if not isinstance(rubric, dict):
        return [f"{label}: registry declares no 'rubric' gate"]
    commands = rubric.get("commands")
    if not isinstance(commands, list):
        return [f"{label}: the rubric gate declares no command list"]
    actual = [
        {"id": entry.get("id"), "argv": entry.get("argv")}
        for entry in commands
        if isinstance(entry, dict)
    ]
    if actual != EXPECTED_RUBRIC_COMMANDS:
        problems.append(
            f"{label}: the rubric gate must record exactly {EXPECTED_RUBRIC_COMMANDS}, "
            f"got {actual}"
        )
    extra_keys = [
        entry.get("id")
        for entry in commands
        if isinstance(entry, dict) and set(entry) - {"id", "argv"}
    ]
    if extra_keys:
        problems.append(
            f"{label}: the rubric command may declare only id and argv, extra keys on "
            f"{extra_keys}"
        )
    if list(rubric.get("paths") or []) != EXPECTED_RUBRIC_SCOPE:
        problems.append(
            f"{label}: the rubric gate must keep the input scope {EXPECTED_RUBRIC_SCOPE}, "
            f"got {rubric.get('paths')}"
        )
    return problems


def rubric_recipe_lines(text: str, label: str = MAKEFILE_PATH) -> tuple[list[str], list[str]]:
    """Return (recipe lines, problems) for the `rubric` target."""
    problems: list[str] = []
    target = re.compile(r"^rubric:[ \t]*(?:#.*)?$")
    other_target = re.compile(r"^[A-Za-z0-9_.$()/-]+:")
    recipes: list[str] = []
    inside = False
    targets = 0
    for line in text.splitlines():
        if target.match(line):
            targets += 1
            if targets > 1:
                problems.append(f"{label}: the rubric target is defined more than once")
            inside = True
            continue
        if inside and other_target.match(line):
            inside = False
        if inside:
            if line.strip() == "":
                continue
            recipes.append(line)
    if targets == 0:
        problems.append(f"{label}: there is no rubric target")
    return recipes, problems


def _recipe_command(recipe_line: str) -> str:
    """Return the command a recipe line runs, with make modifiers stripped."""
    return recipe_line.strip().lstrip("@-+").strip()


def check_makefile(text: str, label: str = MAKEFILE_PATH) -> list[str]:
    """Require the rubric target to be exactly the verifier invocation."""
    recipes, problems = rubric_recipe_lines(text, label)
    if problems:
        return problems
    if len(recipes) != 1:
        first = _recipe_command(recipes[0]) if recipes else "<none>"
        return [
            f"{label}: the rubric target must carry exactly one recipe line "
            f"({EXPECTED_RECIPE!r}), got {len(recipes)} (first: {first!r})"
        ]
    command = _recipe_command(recipes[0])
    if command != EXPECTED_RECIPE:
        return [
            f"{label}: the rubric recipe must be exactly {EXPECTED_RECIPE!r}, got "
            f"{command!r}"
        ]
    for token in INDIRECTION_TOKENS:
        if token in command:
            return [
                f"{label}: the rubric recipe may not reach the verifier through "
                f"{token!r}: {command!r}"
            ]
    return []


def check_verifier(text: str, label: str = VERIFIER_PATH) -> list[str]:
    """Require the rubric verifier never to re-enter the make wrapper."""
    problems: list[str] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        for token in MAKE_TOKENS:
            if token not in stripped:
                continue
            tokens = stripped.split()
            for index, candidate in enumerate(tokens):
                if candidate.lstrip("@-+") not in MAKE_TOKENS:
                    continue
                targets = [item.strip("\"'").rstrip(";|&") for item in tokens[index + 1 :]]
                if "rubric" in targets:
                    problems.append(
                        f"{label}:{lineno}: the verifier must not re-enter the rubric "
                        f"wrapper: {stripped!r}"
                    )
    return problems


def job_lines(text: str, job_id: str) -> list[str] | None:
    """Return the lines of a two-space YAML job, or None when it is absent."""
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if line.rstrip() != f"  {job_id}:":
            continue
        collected: list[str] = []
        for candidate in lines[index + 1 :]:
            if candidate.strip() and not candidate.startswith((" ", "\t")):
                break
            if re.match(r"^  [A-Za-z0-9_-]+:[ \t]*$", candidate):
                break
            collected.append(candidate)
        return collected
    return None


# --- The rubric job's real step list ------------------------------------------
#
# YAML lets a key be spelled with space before the colon (`if :`), so every key
# reader here tolerates that spelling instead of missing it. A key this module
# cannot read is a key it cannot vouch for, and an unread condition is exactly
# how a disabled job passed a needle search.

BLOCK_SCALAR_VALUES = frozenset({"|", "|-", "|+", ">", ">-", ">+"})
STEP_START_RE = re.compile(r"^      - ?(?P<inline>.*)$")
STEP_KEY_RE = re.compile(r"^        (?P<key>[A-Za-z0-9_.-]+)[ \t]*:[ \t]*(?P<value>.*)$")
STEP_SUB_KEY_RE = re.compile(r"^          (?P<key>[A-Za-z0-9_.-]+)[ \t]*:[ \t]*(?P<value>.*)$")
STEP_BLOCK_BODY_INDENT = "          "


def decode_block_scalar(lines: list[str], style: str) -> str:
    """The text a `run:` block scalar really carries.

    YAML folds (`>`) or preserves (`|`) the newlines *before* the shell sees the
    text, so a `#` on its own line and the command after it become one comment
    line under `>`. Reading the block line by line and only then deciding what is
    a comment is the wrong order, and `ADV-680-R1-1` showed exactly that: the
    guard dropped the `#` line, kept the command, and accepted a step that runs
    nothing.
    """
    if not lines:
        return ""
    indents = [len(line) - len(line.lstrip(" ")) for line in lines if line.strip()]
    base = min(indents) if indents else 0
    stripped = [line[base:] if line.strip() else "" for line in lines]
    if style.startswith("|"):
        body = "\n".join(stripped)
    else:
        # Folded: a single newline between two text lines becomes a space, a blank
        # line becomes a newline, and a more-indented line keeps its own newlines.
        body = ""
        previous: str | None = None
        for line in stripped:
            indented = bool(line) and line.startswith(" ")
            if previous is None:
                body = line
            elif not line:
                body += "\n"
            elif not previous:
                body += line
            elif indented or previous.startswith(" "):
                body += "\n" + line
            else:
                body += " " + line
            previous = line
    if style.endswith("-"):
        return body.rstrip("\n")
    if style.endswith("+"):
        return body + "\n"
    return body.rstrip("\n") + "\n"


class Step:
    """One `- name:` entry of a job, read as fields, `with:`/`env:` and `run:`."""

    def __init__(self, inline: str) -> None:
        self.fields: dict[str, str] = {}
        self.blocks: dict[str, list[str]] = {}
        self.block_styles: dict[str, str] = {}
        self.with_: dict[str, str] = {}
        self.env: dict[str, str] = {}
        if inline:
            match = re.match(r"^(?P<key>[A-Za-z0-9_.-]+)[ \t]*:[ \t]*(?P<value>.*)$", inline)
            if match:
                value = match.group("value").strip()
                if value in BLOCK_SCALAR_VALUES:
                    # `- run: |` is the same plan as `- name: ...` followed by
                    # `run: |`; a reader that only knew the second spelling would
                    # see no script at all.
                    self.blocks[match.group("key")] = []
                    self.block_styles[match.group("key")] = value
                else:
                    self.fields[match.group("key")] = value

    @property
    def name(self) -> str:
        return self.fields.get("name") or self.fields.get("uses") or self.fields.get("run", "")

    def script(self) -> str:
        """The shell text this step runs, with the block scalar decoded."""
        block = self.blocks.get("run")
        if block is not None:
            return decode_block_scalar(block, self.block_styles.get("run", "|"))
        inline = self.fields.get("run", "")
        if len(inline) >= 2 and inline[0] == inline[-1] and inline[0] in "'\"":
            return inline[1:-1]
        return inline


def parse_steps(job_body: list[str]) -> list[Step]:
    """Parse a job body into its steps, reading `run:` blocks and `with:` fields."""
    steps: list[Step] = []
    current: Step | None = None
    section: str | None = None
    block_key: str | None = None
    for line in job_body:
        start = STEP_START_RE.match(line)
        if start is not None:
            current = Step((start.group("inline") or "").strip())
            steps.append(current)
            section = None
            block_key = next(iter(current.blocks), None)
            continue
        if current is None:
            continue
        if block_key is not None:
            if line.strip() and not line.startswith(STEP_BLOCK_BODY_INDENT):
                block_key = None
            else:
                current.blocks[block_key].append(line)
                continue
        key_match = STEP_KEY_RE.match(line)
        if key_match is not None:
            key = key_match.group("key")
            value = key_match.group("value").strip()
            if value in BLOCK_SCALAR_VALUES:
                current.blocks[key] = []
                current.block_styles[key] = value
                block_key = key
                section = None
            elif key in ("with", "env") and not value:
                section = key
            else:
                section = None
                current.fields[key] = value
            continue
        sub_match = STEP_SUB_KEY_RE.match(line)
        if sub_match is not None and section is not None:
            target = current.with_ if section == "with" else current.env
            target[sub_match.group("key")] = sub_match.group("value").strip()
    return steps


def iter_jobs(text: str) -> dict[str, list[str]]:
    """Every job of the workflow's `jobs:` map, keyed by job id.

    The plan is checked on the rubric job, but a candidate-tree invocation of the
    verifier is refused in *any* job: the workspace is shared by the whole
    workflow, so a step outside the judged job can run the same file.
    """
    lines = text.splitlines()
    jobs: dict[str, list[str]] = {}
    start = None
    for index, line in enumerate(lines):
        if line.rstrip() == "jobs:":
            start = index + 1
            break
    if start is None:
        return jobs
    current: str | None = None
    for line in lines[start:]:
        header = re.match(r"^  (?P<id>[A-Za-z0-9_-]+):[ \t]*$", line)
        if header is not None:
            current = header.group("id")
            jobs[current] = []
            continue
        if current is None:
            continue
        if line.strip() and not line.startswith((" ", "\t")):
            break
        jobs[current].append(line)
    return jobs


def _job_field(lines: list[str], name: str) -> str | None:
    """A job-level field, tolerating the `if :` and quoted-key spellings of YAML."""
    pattern = re.compile(
        rf"^    (?:{re.escape(name)}|[\"']{re.escape(name)}[\"'])[ \t]*:[ \t]*(.+?)[ \t]*$"
    )
    for line in lines:
        match = pattern.match(line)
        if match:
            return match.group(1)
    return None


def _job_field_count(lines: list[str], name: str) -> int:
    pattern = re.compile(
        rf"^    (?:{re.escape(name)}|[\"']{re.escape(name)}[\"'])[ \t]*:"
    )
    return sum(1 for line in lines if pattern.match(line))


# --- The shell a step really executes -----------------------------------------
#
# A string in a `run:` block is not what the shell executes. YAML folds or keeps
# the newlines first, and *then* the shell decides what is a comment, what is a
# condition, what follows an `exit`, and which file a variable finally names.
# Every hostile tree in `ADV-680-R1-1` exploited that order: a `#` folded onto a
# command line, a command after `exit 0`, a command inside `if false`, the
# verifier variable rebound after the protected pointer, and the candidate's own
# verifier executed through `eval`, `find -exec` or a function body.
#
# So the guard decodes the scalar, lexes the script, walks its control flow and
# matches the required plan against *commands it can prove execute*, with
# variables resolved from the assignments that precede them.

SHELL_OPERATORS = (
    "&&",
    "||",
    ";;",
    "|&",
    ">>",
    ">&",
    "<&",
    "|",
    ";",
    "&",
    "(",
    ")",
    "{",
    "}",
    ">",
    "<",
    "\n",
)
REDIRECT_OPERATORS = frozenset({">", ">>", ">&", "<", "<&"})
SHELL_KEYWORDS = frozenset(
    {
        "!",
        "if",
        "then",
        "else",
        "elif",
        "fi",
        "do",
        "done",
        "while",
        "until",
        "for",
        "case",
        "esac",
        "in",
    }
)
SHELL_WRAPPERS = frozenset({"exec", "command", "builtin", "env", "nohup", "time", "sudo", "xargs"})
SHELL_INTERPRETERS = frozenset(
    {"bash", "sh", "dash", "zsh", "ksh", "source", ".", "python", "python3", "node"}
)
SHELL_DYNAMIC_FLAGS = frozenset({"bash", "sh", "dash", "zsh", "ksh"})
DECLARATION_WORDS = frozenset({"export", "declare", "typeset", "local", "readonly"})
ASSIGNMENT_RE = re.compile(r"^(?P<name>[A-Za-z_][A-Za-z0-9_]*)=")
IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
FUNCTION_DEFINITION_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*\(\)$")
VARIABLE_REFERENCE_RE = re.compile(
    r"\$\{(?P<braced>[A-Za-z_][A-Za-z0-9_]*)\}|\$(?P<bare>[A-Za-z_][A-Za-z0-9_]*)"
)
CONDITIONAL_FRAME_KINDS = frozenset({"then", "else", "loop-body", "case-body", "function"})
# Commands that write their output where a redirection points it: the probe root
# has to be *seeded with content* for the capability probe to prove anything.
RECORD_WRITERS = frozenset({"printf", "echo", "cp", "tee", "install", "truncate", "sed", "python3"})
MAX_DYNAMIC_DEPTH = 6


def _capture_substitution(text: str, start: int) -> tuple[str, int]:
    """Read a `$( ... )` body from `start`, honouring nested parentheses."""
    depth = 1
    index = start
    while index < len(text):
        char = text[index]
        if char == "\\":
            index += 2
            continue
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return text[start:index], index + 1
        index += 1
    return text[start:], len(text)


class ShellWord:
    """One shell word: its raw spelling, its resolved text and its substitutions."""

    def __init__(self, raw: str, resolved: str) -> None:
        self.raw = raw
        self.resolved = resolved
        self.substitutions: list[str] = []
        self.redirect_target = False
        self.fd_prefix = False


def lex_shell(text: str) -> list[object]:
    """Lex a shell script into words and operators.

    Comments are recognised only where a `#` starts a word, so `file#1` stays a
    word while `# mv ...` is a comment. Command substitutions and backticks keep
    their body, which the analyser reads as commands of its own: text the shell
    executes is not a string literal.
    """
    tokens: list[object] = []
    buffer: list[str] = []
    resolved: list[str] = []
    substitutions: list[str] = []
    quote = ""
    started = False
    index = 0

    def flush() -> None:
        nonlocal started
        if not started:
            return
        word = ShellWord("".join(buffer), "".join(resolved))
        word.substitutions = list(substitutions)
        tokens.append(word)
        buffer.clear()
        resolved.clear()
        substitutions.clear()
        started = False

    while index < len(text):
        char = text[index]
        if char == "\\" and index + 1 < len(text) and text[index + 1] == "\n":
            # A line continuation joins the two lines without a word break and
            # without adding a character the command ever sees.
            index += 2
            continue
        if quote == "'":
            buffer.append(char)
            if char == "'":
                quote = ""
            else:
                resolved.append(char)
            index += 1
            continue
        if quote == '"':
            if char == '"':
                quote = ""
                buffer.append(char)
                index += 1
                continue
            if char == "\\" and index + 1 < len(text):
                buffer.append(text[index : index + 2])
                resolved.append(text[index + 1])
                index += 2
                continue
            if text.startswith("$(", index):
                body, index = _capture_substitution(text, index + 2)
                buffer.append("$(" + body + ")")
                resolved.append("$(" + body + ")")
                substitutions.append(body)
                started = True
                continue
            buffer.append(char)
            resolved.append(char)
            index += 1
            continue
        if char == "#" and not started:
            while index < len(text) and text[index] != "\n":
                index += 1
            continue
        if char in "'\"":
            quote = char
            buffer.append(char)
            started = True
            index += 1
            continue
        if char == "\\" and index + 1 < len(text):
            buffer.append(text[index : index + 2])
            resolved.append(text[index + 1])
            index += 2
            started = True
            continue
        if text.startswith("$(", index):
            body, index = _capture_substitution(text, index + 2)
            buffer.append("$(" + body + ")")
            resolved.append("$(" + body + ")")
            substitutions.append(body)
            started = True
            continue
        if char == "`":
            closing = text.find("`", index + 1)
            if closing == -1:
                buffer.append(char)
                resolved.append(char)
                index += 1
                started = True
                continue
            body = text[index + 1 : closing]
            buffer.append(text[index : closing + 1])
            resolved.append(text[index : closing + 1])
            substitutions.append(body)
            started = True
            index = closing + 1
            continue
        operator = next((value for value in SHELL_OPERATORS if text.startswith(value, index)), None)
        if operator is not None:
            flush()
            tokens.append(operator)
            index += len(operator)
            continue
        if char in " \t\r":
            flush()
            index += 1
            continue
        buffer.append(char)
        resolved.append(char)
        started = True
        index += 1
    flush()
    return tokens


class ShellCommand:
    """One simple command, with the position in which it is evaluated."""

    def __init__(
        self,
        argv: list[str],
        raw: str,
        *,
        role: str,
        depth: int,
        reachable: bool,
        in_function: bool,
    ) -> None:
        self.argv = argv
        self.raw = raw
        self.role = role
        self.depth = depth
        self.reachable = reachable
        self.in_function = in_function
        self.assignments: dict[str, str] = {}
        # What a redirection writes into, resolved: the probe root is proved by
        # the record written inside it, not by an argument that names it.
        self.redirects: list[str] = []

    @property
    def must_run(self) -> bool:
        """True when the command is reached on every path of its step."""
        return self.reachable and not self.in_function and self.depth == 0

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"ShellCommand({self.argv!r}, role={self.role!r}, must_run={self.must_run})"


class _Frame:
    __slots__ = ("kind", "dead")

    def __init__(self, kind: str) -> None:
        self.kind = kind
        self.dead = False


class ShellAnalysis:
    """The commands a script executes, and every refusal found on the way."""

    def __init__(self) -> None:
        self.commands: list[ShellCommand] = []
        self.problems: list[str] = []
        self.bindings: list[str] = []


def _expand(word: str, env: dict[str, str]) -> str:
    """Resolve the variables this script assigned, leaving the rest as written."""

    def substitute(match: re.Match[str]) -> str:
        name = match.group("braced") or match.group("bare")
        return env.get(name, match.group(0))

    return VARIABLE_REFERENCE_RE.sub(substitute, word)


def _basename(path: str) -> str:
    return path.rstrip("/").rsplit("/", maxsplit=1)[-1]


def _normalize_path(word: str) -> str:
    return word.replace("\\", "/")


def _continues_name(character: str) -> bool:
    """True when this character could still be part of the path name it follows."""
    return bool(character) and (character.isalnum() or character in "-_")


def _mention_variants(word: str) -> tuple[str, ...]:
    """The readings of one shell word this guard compares a fenced path against.

    One directory has several spellings a shell resolves to the same path:
    `$RUNNER_TEMP` and `${RUNNER_TEMP}` name one variable, and `root\\-capability\\-probe`
    is `root-capability-probe` once the shell has consumed the escapes.
    `ADV-680-R4-1` deleted the seeded probe record with each of them. Only the
    rewrites a shell performs on a word later used as a path are modelled here;
    a path built from character codes is still outside what static text can see,
    and the fences that use this say so rather than implying otherwise.
    """
    variants: set[str] = set()
    pending = [word]
    while pending:
        current = pending.pop()
        if current in variants:
            continue
        variants.add(current)
        for rewritten in (
            current.replace("\\", ""),
            current.replace("\\", "/"),
            current.replace(BARE_RUNNER_TEMP, BRACED_RUNNER_TEMP),
        ):
            if rewritten != current and rewritten not in variants:
                pending.append(rewritten)
    return tuple(variants)


def _names_segment(text: str, segment: str) -> bool:
    """True when `segment` appears as a whole path segment inside this text.

    The text is not always a tidy path. An interpreter body joins the root at
    runtime (`process.env.RUNNER_TEMP + "/root-capability-probe"`), and a Python
    call wraps it in quotes and brackets, so a segment counts as named when the
    characters on both sides of it are characters the name could not continue
    into. That is what makes `root-capability-probe` a mention while
    `root-capability-probe-backup` is a different directory.
    """
    index = text.find(segment)
    while index != -1:
        before = text[index - 1] if index else ""
        after = text[index + len(segment) : index + len(segment) + 1]
        if not _continues_name(before) and not _continues_name(after):
            return True
        index = text.find(segment, index + 1)
    return False


def _mentions_fenced_path(word: str, *, root: str, segment: str) -> bool:
    """True when this word names one fenced directory, in any spelling of it.

    A destination is not always a word of its own. `dd if=... of="${verifier}"`,
    `--output="${verifier}"` and an interpreter body that opens the file all name
    the directory inside a larger string, and `ADV-680-R3-1` used exactly that to
    replace the protected verifier under a correct pointer. So the test walks the
    word, and the character after the root decides: `/` and `.` continue a
    different path, while a trailing `-` (`.trusted-verifier-policy`,
    `root-capability-probe-backup`) continues *this* word into another name.

    A relative spelling names the same directory, so a path whose tail *is* the
    fenced name is a mention too: `cd "${RUNNER_TEMP}"` followed by `rm -rf
    trusted-verifier` reaches it without ever writing the absolute path.

    Both fences - the protected policy home and the seeded `--root` probe - are
    judged by this one function on purpose. They had drifted apart:
    `ADV-680-R4-1` accepted `$RUNNER_TEMP/root-capability-probe`, the `cd`-relative
    form, the escaped form and runtime-joined interpreter spellings that the home
    fence already refused. A fence only one lane can read is a fence the other
    lane walks around.
    """
    for variant in _mention_variants(word):
        index = variant.find(root)
        while index != -1:
            following = variant[index + len(root) : index + len(root) + 1]
            if not _continues_name(following):
                return True
            index = variant.find(root, index + 1)
        if _names_segment(variant, segment):
            return True
    return False


def _mentions_trusted_home(word: str) -> bool:
    """True when this word names the trusted policy home *anywhere* in it."""
    return _mentions_fenced_path(
        word, root=TRUSTED_VERIFIER_HOME_ROOT, segment=TRUSTED_VERIFIER_HOME_SEGMENT
    )


def _mentions_probe(word: str) -> bool:
    """True when this word names the --root capability probe root, any spelling.

    This used to test for the absolute braced spelling only, so the seeded record
    could be deleted by spelling the same directory the ways a shell also allows:
    bare `$RUNNER_TEMP`, `cd "${RUNNER_TEMP}" && rm -rf root-capability-probe`,
    the escaped `root\\-capability\\-probe`, and `node -e`/`python3 -c` bodies that
    join `RUNNER_TEMP` to the segment at runtime. The probe fence now has the same
    mention parity as the trusted-home fence, because a probe root that can be
    removed before the probe reads it proves nothing about content.
    """
    return _mentions_fenced_path(
        word, root=EXPECTED_ROOT_PROBE_DIR_VALUE, segment=ROOT_PROBE_SEGMENT
    )


def mentions_candidate_verifier(text: str) -> bool:
    """True when this text names the candidate tree's verifier anywhere in it.

    Positions the guard can read are decided by the path they invoke, but an
    opaque interpreter body or a container argv that cannot be lexed is decided by
    what it mentions: code this guard cannot read that names the file is code that
    may run it, and `ADV-680-R3-1`/`ADV-680-R3-3` ran it from inside strings.
    """
    normalized = _normalize_path(text)
    if TRUSTED_VERIFIER_HOME in normalized:
        return False
    return (
        CANDIDATE_VERIFIER_PATH in normalized
        or _basename(CANDIDATE_VERIFIER_PATH) in normalized
    )


def _git_writes(argv: list[str]) -> bool:
    """True when this `git` invocation can write, rather than only read."""
    index = 1
    while index < len(argv):
        argument = argv[index]
        if argument in GIT_GLOBAL_VALUE_FLAGS:
            index += 2
            continue
        if argument.startswith("-"):
            index += 1
            continue
        return argument not in GIT_READ_ONLY_SUBCOMMANDS
    return False


def _protected_home_refusal(command: "ShellCommand", role: str, use: str) -> str:
    return (
        f"{role} names the protected policy home ({TRUSTED_VERIFIER_HOME_ROOT}) in a way the "
        f"approved plan does not: {use} ({command.raw!r}); the trusted verifier at "
        f"{TRUSTED_VERIFIER_POINTER!r} is read-only to the candidate, so only the plan's "
        "relocation, ancestor proof, pointer binding and verifier execution may name it, and a "
        "use this guard cannot read is not a use the plan approved"
    )


def _trusted_home_mention_problem(command: "ShellCommand", *, role: str) -> str | None:
    """Refuse every use of the protected policy tree that the plan did not approve.

    The pointer is only worth binding when the file it names is the file the
    protected lane checked out. `cp scripts/evidence/verify-all.sh "${verifier}"`
    leaves the pointer correct and the file candidate-controlled, and so do
    `dd of=`, `--output=`, a `>` and an interpreter body: the shape of the write is
    unbounded, so the refusal is about naming the home at all. The permitted uses
    are the plan's own, and a redirection onto the tree is never one of them.
    """
    if not command.argv:
        return None
    argv_mentions = any(_mentions_trusted_home(word) for word in command.argv)
    if not argv_mentions and not any(
        _mentions_trusted_home(target) for target in command.redirects
    ):
        return None
    for target in command.redirects:
        if _mentions_trusted_home(target):
            return _protected_home_refusal(command, role, f"it redirects into {target!r}")
    head = _basename(command.argv[0])
    if _matches_relocation(command):
        return None
    if head == "git" and not _git_writes(command.argv):
        return None
    if head in TRUSTED_HOME_MENTION_HEADS:
        return None
    if _matches_probe(command) or _matches_run(command):
        return None
    return _protected_home_refusal(command, role, f"it runs {head!r} on it")


def _container_argv_problem(container: list[str], *, role: str) -> str | None:
    """Refuse a container argv that runs candidate bytes or reaches protected policy.

    A container's argv is an argument to `docker`, so a ban on command positions
    only sees it once the argv is resolved - and a resolved argv can still be
    unreadable. `docker run ... alpine node -e '...verify-all.sh...'` resolved to
    `['node', '-e', ...]`, which is non-empty and whose head this guard does not
    model, so both of those tests are applied to it here: a token that *mentions*
    the candidate verifier is an execution of it, and a head the guard cannot read
    is an execution it will not vouch for.
    """
    for token in container:
        if mentions_candidate_verifier(token):
            return (
                f"{role} runs the candidate tree's own verifier through a container invocation "
                f"({token!r}); only {TRUSTED_VERIFIER_HOME}{CANDIDATE_VERIFIER_PATH} may run"
            )
        if _mentions_trusted_home(token):
            return (
                f"{role} names the protected policy home ({TRUSTED_VERIFIER_HOME_ROOT}) on a "
                "container invocation; a container command may not reach the protected tree"
            )
    head = _basename(container[0]) if container else ""
    if head not in DOCKER_MODELED_HEADS:
        return (
            f"{role} executes a container command whose interpreter this guard cannot read "
            f"({' '.join(container)!r}); a plan that cannot be read is not a plan, and a "
            "container interpreter is where the candidate tree's own verifier would hide"
        )
    return None


def _probe_interval_problem(command: "ShellCommand") -> str | None:
    """Refuse anything that can take the seeded probe content back out.

    The seeded record is what makes "the protected verifier refused here" mean "it
    honours `--root`". Deleting or replacing it between the seed and the probe
    turns that back into "it failed somewhere", which an empty root already proved.
    `ADV-680-R3-2` did it with `find -delete`, with `find | xargs rm` and from
    interpreter bodies, so the refusal follows the *reachability of destruction*
    rather than a list of write heads: a command that names the probe root and is
    not plainly read-only or creating is refused, and `find`/`xargs`/interpreters
    are judged by what they do with it.
    """
    words = list(command.argv) + list(command.redirects)
    head = _basename(command.argv[0]) if command.argv else ""
    if head == "xargs":
        for argument in command.argv[1:]:
            if argument.startswith("-"):
                continue
            if _basename(argument) in PROBE_DESTRUCTIVE_HEADS:
                return (
                    f"damages the seeded --root probe at {EXPECTED_ROOT_PROBE_DIR_VALUE!r} between "
                    f"the seed and the probe ({command.raw!r}): {head} {argument} destroys what it "
                    "finds; the seeded --root probe has to survive until the probe reads it"
                )
            break
    if not any(_mentions_probe(word) for word in words):
        return None
    for target in command.redirects:
        if _mentions_probe(target):
            return (
                f"damages the seeded --root probe at {target!r} between the seed and the probe "
                f"({command.raw!r}); the probe proves nothing about content it was allowed to "
                "delete first"
            )
    if head in PROBE_DESTRUCTIVE_HEADS:
        return _probe_damage_refusal(command, f"{head} replaces or removes it")
    if head == "find":
        destructive = [
            flag
            for flag in command.argv
            if flag in FIND_DESTRUCTIVE_FLAGS
            or any(flag.startswith(prefix) for prefix in ("-exec", "-ok", "-fprint", "-fls"))
        ]
        if destructive:
            return _probe_damage_refusal(
                command, f"find {destructive[0]} acts on every match"
            )
        return None
    if head in PROBE_READ_ONLY_HEADS:
        return None
    return _probe_damage_refusal(
        command, f"{head or 'that command'} could destroy or replace it and cannot be read"
    )


def _probe_damage_refusal(command: "ShellCommand", use: str) -> str:
    return (
        f"damages the seeded --root probe at {EXPECTED_ROOT_PROBE_DIR_VALUE!r} between the seed "
        f"and the probe ({command.raw!r}): {use}; the probe proves nothing about content it was "
        "allowed to delete first"
    )


def _container_command(argv: list[str]) -> list[str] | None | _Unmodelled:
    """The command a `docker`/`podman` invocation runs, or how it must be refused.

    `None` means the invocation executes no candidate bytes here (an inspection
    subcommand). A list is the container's own argv, which the ban is resolved
    through. `UNMODELLED_DOCKER` means the command cannot be read, and an
    execution the guard cannot read is refused rather than assumed harmless.
    """
    if not argv or _basename(argv[0]) not in DOCKER_HEADS:
        return None
    rest = argv[1:]
    if not rest:
        return None
    sub = rest[0]
    if sub == "compose":
        if len(rest) < 2:
            return UNMODELLED_DOCKER
        nested = rest[1]
        if nested in DOCKER_EXEC_SUBCOMMANDS:
            rest = rest[1:]
        elif nested in DOCKER_INERT_SUBCOMMANDS or nested in ("config", "ls", "events"):
            return None
        else:
            return UNMODELLED_DOCKER
        sub = rest[0]
    if sub not in DOCKER_EXEC_SUBCOMMANDS:
        # An inspection subcommand runs nothing; anything else (`build` included)
        # executes content this guard has not read, so it is refused unmodelled
        # rather than assumed harmless.
        return None if sub in DOCKER_INERT_SUBCOMMANDS else UNMODELLED_DOCKER
    index = 1
    entrypoint: str | None = None
    while index < len(rest):
        argument = rest[index]
        if argument == "--":
            index += 1
            break
        if argument == "--entrypoint":
            entrypoint = rest[index + 1] if index + 1 < len(rest) else None
            index += 2
            continue
        if argument.startswith("--entrypoint="):
            entrypoint = argument.split("=", 1)[1]
            index += 1
            continue
        if argument in DOCKER_VALUE_FLAGS:
            index += 2
            continue
        if argument.startswith("-"):
            index += 1
            continue
        break
    if index >= len(rest):
        # No image (or no container) named: nothing runs that this guard can read.
        return UNMODELLED_DOCKER
    # The word at `index` is the image (or the container id for `exec`); the rest
    # is the command it runs.
    container = rest[index + 1 :]
    if entrypoint is not None:
        return [entrypoint] + container
    if not container:
        # An image's own entrypoint: candidate content can define it (a local
        # build), so an unreadable command is refused rather than trusted.
        return UNMODELLED_DOCKER
    return container


def resolves_to_candidate_verifier(word: str) -> bool:
    """True when this word names the candidate tree's own evidence verifier."""
    normalized = word.replace("\\", "/")
    if TRUSTED_VERIFIER_HOME in normalized:
        return False
    if normalized.endswith(CANDIDATE_VERIFIER_PATH):
        return True
    return _basename(normalized) == _basename(CANDIDATE_VERIFIER_PATH)


def _invocation_problem(argv: list[str], *, role: str) -> str | None:
    """The refusal for a command that runs the candidate tree's own verifier.

    The command position decides, but not one spelling of it: a bare path, an
    interpreter given the path as its script, `find -exec`, `xargs`, and a
    `-name` selection of the file are all the same act, while the path quoted
    inside an `echo` message is not an invocation at all.
    """
    trimmed = list(argv)
    if trimmed and trimmed[0] == "xargs":
        for argument in trimmed[1:]:
            if argument.startswith("-"):
                continue
            if resolves_to_candidate_verifier(argument):
                return (
                    f"{role} runs the candidate tree's own verifier through xargs "
                    f"({argument!r}); only {TRUSTED_VERIFIER_HOME}{CANDIDATE_VERIFIER_PATH} may run"
                )
            break
    while trimmed and (trimmed[0] in SHELL_KEYWORDS or trimmed[0] in SHELL_WRAPPERS):
        trimmed.pop(0)
    if not trimmed:
        return None
    head = trimmed[0]
    if resolves_to_candidate_verifier(head):
        return (
            f"{role} invokes the candidate tree's own verifier ({head!r}); only "
            f"{TRUSTED_VERIFIER_HOME}{CANDIDATE_VERIFIER_PATH} may run"
        )
    if _basename(head) in OPAQUE_INTERPRETERS:
        # `python3 -c` and `node -e` take code this guard does not lex, and the code
        # sits in an argument whose head is a flag. Every argument is therefore
        # judged by what it mentions: `python3 -c '...verify-all.sh...'` runs it.
        for argument in trimmed[1:]:
            if not mentions_candidate_verifier(argument):
                continue
            return (
                f"{role} runs the candidate tree's own verifier from {head!r} code that this "
                f"guard cannot read ({argument!r}); only "
                f"{TRUSTED_VERIFIER_HOME}{CANDIDATE_VERIFIER_PATH} may run"
            )
    if head in SHELL_INTERPRETERS or _basename(head) in SHELL_INTERPRETERS:
        for argument in trimmed[1:]:
            if argument.startswith("-"):
                continue
            if resolves_to_candidate_verifier(argument):
                return (
                    f"{role} runs the candidate tree's own verifier through {head!r} "
                    f"({argument!r}); only {TRUSTED_VERIFIER_HOME}{CANDIDATE_VERIFIER_PATH} may run"
                )
            break
    if head == "find":
        for index, argument in enumerate(trimmed):
            if argument in ("-exec", "-execdir", "-ok", "-okdir"):
                remainder = trimmed[index + 1 :]
                if remainder and resolves_to_candidate_verifier(remainder[0]):
                    return (
                        f"{role} runs the candidate tree's own verifier through find "
                        f"{argument}; only {TRUSTED_VERIFIER_HOME}{CANDIDATE_VERIFIER_PATH} may run"
                    )
            if argument in ("-name", "-iname", "-path", "-wholename"):
                pattern = trimmed[index + 1] if index + 1 < len(trimmed) else ""
                if resolves_to_candidate_verifier(pattern):
                    return (
                        f"{role} selects the candidate tree's own verifier by name ({pattern!r}) "
                        f"for {argument}; a selected match is the same file"
                    )
    return None


def _rubric_invocation_problem(argv: list[str], *, role: str) -> str | None:
    trimmed = list(argv)
    while trimmed and (trimmed[0] in SHELL_KEYWORDS or trimmed[0] in SHELL_WRAPPERS):
        trimmed.pop(0)
    if not trimmed:
        return None
    head = trimmed[0]
    for hostile in HOSTILE_RUBRIC_PATHS:
        if head.endswith(hostile):
            return f"{role} invokes {head!r}; the rubric does not execute in CI"
        if head in SHELL_INTERPRETERS or _basename(head) in SHELL_INTERPRETERS:
            for argument in trimmed[1:]:
                if argument.endswith(hostile):
                    return f"{role} invokes {argument!r}; the rubric does not execute in CI"
    return None


def _static_status(resolved: list[str]) -> bool | None:
    """The exit status this command has without running it, when it has one.

    `true`/`:` succeed and `false` fails whatever the machine does, so `true ||
    X` and `false && X` are statically unreachable. Anything else is unknown,
    which is *not* the same as false: an unknown operand may run, so the plan
    still has to be judged on it.
    """
    negations = 0
    index = 0
    while index < len(resolved):
        word = resolved[index]
        if ASSIGNMENT_RE.match(word):
            index += 1
            continue
        if word in SHELL_KEYWORDS:
            if word == "!":
                negations += 1
            index += 1
            continue
        break
    head = resolved[index] if index < len(resolved) else ""
    if head in ("true", ":"):
        base: bool | None = True
    elif head == "false":
        base = False
    else:
        return None
    return base if negations % 2 == 0 else not base


def _merge_function_tokens(tokens: list[object]) -> list[object]:
    """Fold `name` `(` `)` into one `name()` word, so a definition is visible."""
    merged: list[object] = []
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if (
            isinstance(token, ShellWord)
            and IDENTIFIER_RE.match(token.resolved)
            and index + 2 < len(tokens)
            and tokens[index + 1] == "("
            and tokens[index + 2] == ")"
        ):
            word = ShellWord(token.raw + "()", token.resolved + "()")
            merged.append(word)
            index += 3
            continue
        merged.append(token)
        index += 1
    return merged


def analyze_script(
    text: str,
    *,
    env: dict[str, str] | None = None,
    in_function: bool = False,
    depth_budget: int = MAX_DYNAMIC_DEPTH,
    role_prefix: str = "",
) -> ShellAnalysis:
    """Walk a shell script and report the commands it proves it runs.

    Control flow is modelled rather than grepped: an `if`/`loop` condition is
    evaluated, the bodies are conditional, a `case` subject is evaluated and its
    arms are conditional, a `{ ... }`/`( ... )` group is reached normally, and a
    function body runs only where the function is called - so it is never counted
    as part of the plan. A statement after `exit`/`return` in the same block is
    dead code, which is why `exit 0` followed by the relocation is refused.
    """
    analysis = ShellAnalysis()
    environment: dict[str, str] = {} if env is None else env
    tokens = _merge_function_tokens(lex_shell(text))
    frames: list[_Frame] = [_Frame("top")]
    pending: list[ShellWord] = []
    expect_redirect = False
    reported_function = False
    # `&&`/`||` reachability. A chain's status is the exit status of the part
    # already evaluated, when that status is static: `true || X` never runs X and
    # `false && X` never runs X, so a required command behind that operator is
    # not a command the job performs. An unknown status means the segment may
    # run, so the plan is still judged on it.
    chain_status: bool | None = None
    segment_skipped = False

    def current_depth() -> int:
        return sum(1 for frame in frames if frame.kind in CONDITIONAL_FRAME_KINDS)

    def current_reachable() -> bool:
        return not any(frame.dead for frame in frames)

    def decorated(role: str) -> str:
        return f"{role_prefix}{role}" if role_prefix else role

    def flush() -> None:
        nonlocal pending, chain_status
        if not pending:
            return
        redirects = [
            _expand(word.resolved, environment) for word in pending if word.redirect_target
        ]
        words = [word for word in pending if not word.redirect_target and not word.fd_prefix]
        pending = []
        resolved = [_expand(word.resolved, environment) for word in words]
        index = 0
        assignments: list[tuple[str, str]] = []
        while index < len(resolved):
            match = ASSIGNMENT_RE.match(resolved[index])
            if match is None:
                break
            assignments.append((match.group("name"), resolved[index][match.end() :]))
            index += 1
        argv = resolved[index:]
        while argv and argv[0] in SHELL_KEYWORDS:
            argv.pop(0)
        frame_kind = frames[-1].kind
        role = "a condition" if frame_kind in ("if-cond", "loop-cond") else "a command"
        inside_function = in_function or frame_kind == "function"
        command = ShellCommand(
            argv,
            " ".join(word.raw for word in words),
            role=role,
            depth=current_depth(),
            reachable=current_reachable() and not segment_skipped,
            in_function=inside_function,
        )
        command.assignments = dict(assignments)
        command.redirects = redirects
        analysis.commands.append(command)
        if not segment_skipped:
            # A skipped segment leaves the chain's status where it was, which is
            # why `false && A || B` still runs B.
            chain_status = _static_status(resolved)
        for name, value in assignments:
            environment[name] = value
        for name, value in assignments:
            if name != TRACKED_VERIFIER_VARIABLE:
                continue
            analysis.bindings.append(value)
            if value != TRUSTED_VERIFIER_POINTER:
                analysis.problems.append(
                    f"{decorated(role)} rebinds {TRACKED_VERIFIER_VARIABLE} to {value!r}; the only "
                    f"binding of the protected verifier is {TRUSTED_VERIFIER_POINTER!r}"
                )
        if argv and argv[0] in DECLARATION_WORDS:
            for word in resolved[index + 1 :]:
                declared = ASSIGNMENT_RE.match(word)
                if declared is not None and declared.group("name") == TRACKED_VERIFIER_VARIABLE:
                    analysis.problems.append(
                        f"{decorated(role)} declares or exports {TRACKED_VERIFIER_VARIABLE} "
                        f"({argv[0]}); the protected pointer is assigned once, in this shell, and "
                        "is not republished to the environment"
                    )
        if argv and argv[0] == "eval":
            body = " ".join(argv[1:])
            if depth_budget <= 0:
                analysis.problems.append(
                    f"{decorated(role)} nests evaluated text deeper than this guard will follow; a "
                    "plan that cannot be read is not a plan"
                )
            elif body:
                nested = analyze_script(
                    body,
                    env=dict(environment),
                    in_function=inside_function,
                    depth_budget=depth_budget - 1,
                    role_prefix=f"{role_prefix}evaluated text ",
                )
                analysis.commands.extend(nested.commands)
                analysis.problems.extend(nested.problems)
        if argv and (argv[0] in SHELL_DYNAMIC_FLAGS or _basename(argv[0]) in SHELL_DYNAMIC_FLAGS):
            if "-c" in argv:
                position = argv.index("-c")
                body = argv[position + 1] if position + 1 < len(argv) else ""
                if depth_budget <= 0:
                    analysis.problems.append(
                        f"{decorated(role)} nests an interpreter string deeper than this guard "
                        "will follow; a plan that cannot be read is not a plan"
                    )
                elif body:
                    nested = analyze_script(
                        body,
                        env=dict(environment),
                        in_function=inside_function,
                        depth_budget=depth_budget - 1,
                        role_prefix=f"{role_prefix}interpreter string ",
                    )
                    analysis.commands.extend(nested.commands)
                    analysis.problems.extend(nested.problems)
        if argv:
            container = _container_command(argv)
            if container is UNMODELLED_DOCKER:
                analysis.problems.append(
                    f"{decorated(role)} executes a container command this guard cannot read "
                    f"({' '.join(argv)!r}); a plan that cannot be read is not a plan, and a "
                    f"container argv is where the candidate tree's own verifier would hide"
                )
            elif container:
                container_problem = _container_argv_problem(container, role=decorated(role))
                if container_problem is not None:
                    analysis.problems.append(container_problem)
                problem = _invocation_problem(container, role=decorated(role))
                if problem is not None:
                    analysis.problems.append(problem)
                hostile_rubric = _rubric_invocation_problem(container, role=decorated(role))
                if hostile_rubric is not None:
                    analysis.problems.append(hostile_rubric)
                container_interpreter = (
                    container[0] in SHELL_DYNAMIC_FLAGS
                    or _basename(container[0]) in SHELL_DYNAMIC_FLAGS
                )
                if container_interpreter:
                    if "-c" in container:
                        position = container.index("-c")
                        body = container[position + 1] if position + 1 < len(container) else ""
                        if depth_budget <= 0:
                            analysis.problems.append(
                                f"{decorated(role)} nests a container interpreter string deeper "
                                "than this guard will follow; a plan that cannot be read is not a plan"
                            )
                        elif body:
                            nested = analyze_script(
                                body,
                                env=dict(environment),
                                in_function=inside_function,
                                depth_budget=depth_budget - 1,
                                role_prefix=f"{role_prefix}container interpreter string ",
                            )
                            analysis.commands.extend(nested.commands)
                            analysis.problems.extend(nested.problems)
            write_problem = _trusted_home_mention_problem(command, role=decorated(role))
            if write_problem is not None:
                analysis.problems.append(write_problem)
            problem = _invocation_problem(argv, role=decorated(role))
            if problem is not None:
                analysis.problems.append(problem)
            hostile = _rubric_invocation_problem(argv, role=decorated(role))
            if hostile is not None:
                analysis.problems.append(hostile)
            if argv[0] in ("exit", "return") and not inside_function:
                frames[-1].dead = True
        for word in words:
            for substitution in word.substitutions:
                nested = analyze_script(
                    substitution,
                    env=dict(environment),
                    in_function=inside_function,
                    depth_budget=max(depth_budget - 1, 0),
                    role_prefix=f"{role_prefix}substitution ",
                )
                analysis.commands.extend(nested.commands)
                analysis.problems.extend(nested.problems)

    def pop_to(kinds: tuple[str, ...], *, push: str | None = None) -> None:
        for position in range(len(frames) - 1, 0, -1):
            if frames[position].kind in kinds:
                del frames[position:]
                break
        if push is not None:
            frames.append(_Frame(push))

    for token in tokens:
        if token == "\n":
            flush()
            expect_redirect = False
            chain_status = None
            segment_skipped = False
            continue
        if isinstance(token, str):
            if token in REDIRECT_OPERATORS:
                if pending and pending[-1].resolved.isdigit():
                    pending.pop()
                expect_redirect = True
                continue
            flush()
            expect_redirect = False
            if token in ("&&", "||"):
                if chain_status is True and token == "||":
                    segment_skipped = True
                elif chain_status is False and token == "&&":
                    segment_skipped = True
                else:
                    segment_skipped = False
                continue
            if token in (";", ";;", "|", "|&", "&"):
                chain_status = None
                segment_skipped = False
                continue
            if token == "(":
                frames.append(_Frame("subshell"))
                chain_status = None
                segment_skipped = False
                continue
            if token == ")":
                if frames[-1].kind == "subshell":
                    frames.pop()
                chain_status = None
                segment_skipped = False
                continue
            if token == "{":
                if frames[-1].kind != "function":
                    frames.append(_Frame("group"))
                chain_status = None
                segment_skipped = False
                continue
            if token == "}":
                if frames[-1].kind in ("group", "function"):
                    frames.pop()
                chain_status = None
                segment_skipped = False
                continue
            continue
        word = token
        if expect_redirect:
            word.redirect_target = True
            expect_redirect = False
        keyword = word.resolved
        if keyword == "if":
            frames.append(_Frame("if-cond"))
            continue
        if keyword == "then":
            pop_to(("if-cond",), push="then")
            continue
        if keyword == "elif":
            pop_to(("then", "else"), push="if-cond")
            continue
        if keyword == "else":
            pop_to(("then",), push="else")
            continue
        if keyword == "fi":
            pop_to(("then", "else", "if-cond"))
            continue
        if keyword in ("while", "until"):
            frames.append(_Frame("loop-cond"))
            continue
        if keyword == "for":
            frames.append(_Frame("for-head"))
            continue
        if keyword == "case":
            frames.append(_Frame("case-head"))
            continue
        if keyword == "in" and frames[-1].kind in ("case-head", "for-head"):
            flush()
            if frames[-1].kind == "case-head":
                frames[-1] = _Frame("case-body")
            continue
        if keyword == "esac":
            pop_to(("case-body", "case-head"))
            continue
        if keyword == "do":
            flush()
            pop_to(("loop-cond", "for-head"), push="loop-body")
            continue
        if keyword == "done":
            pop_to(("loop-body", "loop-cond", "for-head"))
            continue
        if FUNCTION_DEFINITION_RE.match(keyword):
            if not reported_function:
                analysis.problems.append(
                    f"{decorated('a command')} declares the shell function {keyword!r}; the "
                    "approved plan is a list of commands, and a function body is a command this "
                    "guard cannot prove runs on the path that matters"
                )
                reported_function = True
            frames.append(_Frame("function"))
            continue
        pending.append(word)
    flush()
    return analysis


def analyze_steps(steps: list[Step]) -> list[tuple[int, Step, ShellAnalysis]]:
    """Analyze each step's script, in order, and keep the step it belongs to."""
    return [(index, step, analyze_script(step.script())) for index, step in enumerate(steps)]


def _matches_relocation(command: ShellCommand) -> bool:
    return (
        len(command.argv) == 3
        and command.argv[0] == "mv"
        and command.argv[1] == ".trusted-verifier-policy"
        and command.argv[2] == "${RUNNER_TEMP}/trusted-verifier"
    )


def _matches_ancestry(command: ShellCommand) -> bool:
    return (
        len(command.argv) >= 3
        and command.argv[0] == "git"
        and command.argv[1] == "merge-base"
        and command.argv[2] == "--is-ancestor"
    )


def _matches_pointer(command: ShellCommand) -> bool:
    return (
        not command.argv
        and command.assignments.get(TRACKED_VERIFIER_VARIABLE) == TRUSTED_VERIFIER_POINTER
    )


def _matches_probe_seed(command: ShellCommand) -> bool:
    """A record written into the probe root, so the probe judges content.

    A verifier that fails on an *empty* root proves only that it fails somewhere.
    Seeding the probe root with a record the protected verifier has to refuse is
    what makes "PASS there" mean "it ignored --root".
    """
    if not command.argv or command.argv[0] not in RECORD_WRITERS:
        return False
    return any(path.startswith(EXPECTED_ROOT_PROBE_DIR_VALUE + "/") for path in command.redirects)


def _matches_probe(command: ShellCommand) -> bool:
    return (
        len(command.argv) == 4
        and _basename(command.argv[0]) in SHELL_INTERPRETERS
        and command.argv[1] == TRUSTED_VERIFIER_POINTER
        and command.argv[2] == "--root"
        and command.argv[3] == EXPECTED_ROOT_PROBE_DIR_VALUE
    )


def _matches_run(command: ShellCommand) -> bool:
    return (
        len(command.argv) == 4
        and _basename(command.argv[0]) in SHELL_INTERPRETERS
        and command.argv[1] == TRUSTED_VERIFIER_POINTER
        and command.argv[2] == "--root"
        and command.argv[3] == "."
    )


def check_ci(text: str, label: str = CI_PATH) -> list[str]:
    """Require the evidence job's executed steps to run protected policy."""
    problems: list[str] = []
    jobs = iter_jobs(text)
    if RUBRIC_JOB_ID not in jobs:
        return [f"{label}: missing the {RUBRIC_JOB_ID!r} evidence job"]
    lines = jobs[RUBRIC_JOB_ID]

    condition = _job_field(lines, "if")
    if condition != EXPECTED_CONDITION:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job condition must be exactly "
            f"{EXPECTED_CONDITION!r}, got {condition!r}"
        )
    if _job_field_count(lines, "if") > 1:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job declares more than one condition; "
            "a second `if` under another spelling is a different plan"
        )

    steps = parse_steps(lines)
    if not steps:
        return problems + [f"{label}: the {RUBRIC_JOB_ID} job declares no steps"]

    analyses = analyze_steps(steps)
    commands: list[tuple[int, Step, ShellCommand]] = [
        (index, step, command)
        for index, step, analysis in analyses
        for command in analysis.commands
    ]
    for _index, _step, analysis in analyses:
        problems.extend(f"{label}: {problem}" for problem in analysis.problems)

    # 1. Policy arrives from the protected lane, staged inside the work tree, as a
    #    step field rather than as text somewhere in the job.
    policy_checkout = None
    for index, step in enumerate(steps):
        if not step.fields.get("uses", "").startswith("actions/checkout@"):
            continue
        if (
            step.with_.get(POLICY_CHECKOUT_REF_KEY) == POLICY_CHECKOUT_REF_VALUE
            and step.with_.get(POLICY_CHECKOUT_PATH_KEY) == POLICY_CHECKOUT_PATH_VALUE
        ):
            policy_checkout = index
            break
    if policy_checkout is None:
        problems.append(
            f"{label}: no step checks out {POLICY_CHECKOUT_REF_VALUE} into "
            f"{POLICY_CHECKOUT_PATH_VALUE!r}; the policy the candidate is judged by must come "
            "from the protected lane"
        )

    # 2. The reviewed plan, as commands that provably execute, in this order.
    executable = [
        (index, step, command) for index, step, command in commands if command.must_run
    ]
    required = (
        ("the policy relocation out of the candidate tree", _matches_relocation),
        ("the ancestry proof", _matches_ancestry),
        ("the protected verifier pointer", _matches_pointer),
        (
            "a record written into the --root probe root, so the probe judges content",
            _matches_probe_seed,
        ),
        ("the executed --root capability probe", _matches_probe),
        ("the protected verifier run at the candidate root", _matches_run),
    )
    cursor = 0
    found: dict[str, int] = {}
    for description, predicate in required:
        position = None
        for offset in range(cursor, len(executable)):
            if predicate(executable[offset][2]):
                position = offset
                break
        if position is None:
            problems.append(
                f"{label}: the {RUBRIC_JOB_ID} job does not execute {description} "
                f"({'after the previous step, ' if cursor else ''}as a command reached on every "
                "path); text in a comment, a statically false branch, dead code after an exit or "
                "a function body runs nothing"
            )
            continue
        found[description] = position
        cursor = position + 1

    if policy_checkout is not None and found:
        first_step = executable[min(found.values())][0]
        if first_step <= policy_checkout:
            problems.append(
                f"{label}: the {RUBRIC_JOB_ID} job verifies before it has checked out the "
                "protected policy"
            )

    # 2b. The seeded probe root has to survive until the probe reads it. Removing
    #     or replacing it in between deletes the content the capability is proved
    #     against, which turns "the protected verifier failed here" back into
    #     "it failed somewhere" - the empty-root behaviour this probe replaced.
    seed_index = next(
        (
            offset
            for offset, (_index, _step, command) in enumerate(commands)
            if _matches_probe_seed(command)
        ),
        None,
    )
    probe_index = next(
        (
            offset
            for offset, (_index, _step, command) in enumerate(commands)
            if _matches_probe(command)
        ),
        None,
    )
    if seed_index is not None and probe_index is not None and probe_index > seed_index:
        for offset in range(seed_index + 1, probe_index):
            between = commands[offset][2]
            if not between.reachable:
                continue
            damage = _probe_interval_problem(between)
            if damage is not None:
                problems.append(f"{label}: the {RUBRIC_JOB_ID} job {damage}")
                break

    # 3. The protected verifier is bound once, by the pointer, before anything runs
    #    it. A second binding - an assignment, an `export`, an `eval` written to
    #    look like one - names a different file than the one the plan verified,
    #    which is why the probe and the run resolve `verifier` through it.
    bindings = [binding for _index, _step, analysis in analyses for binding in analysis.bindings]
    if not bindings:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job never binds the protected verifier pointer "
            f"({TRUSTED_VERIFIER_POINTER!r})"
        )
    elif len(bindings) > 1:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job binds {TRACKED_VERIFIER_VARIABLE} "
            f"{len(bindings)} times ({bindings}); the protected pointer is bound once, so the "
            "probe and the run provably execute the same file"
        )

    # 4. The ancestry proof and the probe must be able to fail. A required command
    #    that is not a condition of an `if` with a non-zero exit arm is a report.
    for description, predicate in (
        ("the ancestry proof", _matches_ancestry),
        ("the --root capability probe", _matches_probe),
    ):
        carrier = next(
            (
                (index, step, command)
                for index, step, command in commands
                if predicate(command)
            ),
            None,
        )
        if carrier is None:
            continue
        carrier_step, carrier_command = carrier[1], carrier[2]
        failing_arm = any(
            command.depth > carrier_command.depth
            and command.argv
            and command.argv[0] in ("exit", "return")
            and (len(command.argv) < 2 or command.argv[1] != "0")
            for _index, step, command in commands
            if step is carrier_step
        )
        if carrier_command.role != "a condition" or not failing_arm:
            problems.append(
                f"{label}: the step carrying {description} has no failing arm; a check that "
                "cannot fail is a report"
            )

    # 5. No job may invoke the candidate tree's own verifier, and the rubric may
    #    not execute in CI at all. Judged per job, on resolved commands, so a
    #    second job in the same workspace is not a hiding place.
    for job_id, body in jobs.items():
        if job_id == RUBRIC_JOB_ID:
            continue
        for _index, _step, analysis in analyze_steps(parse_steps(body)):
            problems.extend(f"{label}: job {job_id}: {problem}" for problem in analysis.problems)

    # 6. A candidate-local action runs candidate content inside the judged job,
    #    with that job's workspace and token, while staying invisible to the step
    #    model above: it is a `uses:` path, not a `run:` line, so no script is
    #    parsed. This is the evidence workflow, so every job refuses one.
    for job_id, body in jobs.items():
        for step in parse_steps(body):
            uses = step.fields.get("uses", "").strip()
            if len(uses) >= 2 and uses[0] == uses[-1] and uses[0] in "'\"":
                uses = uses[1:-1]
            normalized = _normalize_path(uses)
            if normalized == "":
                continue
            if not (
                normalized == "."
                or normalized.startswith("./")
                or normalized.startswith("../")
            ):
                continue
            problems.append(
                f"{label}: job {job_id}: step {step.name!r} uses the candidate-local action "
                f"{uses!r}; a step is a `run:` line or a published action, so an action shipped "
                "by the candidate is how candidate content runs inside the judged job"
            )

    # A required context that reports green for work it did not do can be
    # satisfied while nothing ran. Two spellings did exactly that here.
    for lineno, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        if "SKIP" in line:
            problems.append(
                f"{label}:{lineno}: a step reports a skip instead of a verdict: {stripped!r}"
            )
        if "! -x" in line:
            following = text.splitlines()[lineno : lineno + 3]
            for candidate in following:
                if re.match(r"^\s*exit 0\b", candidate):
                    problems.append(
                        f"{label}:{lineno}: a missing trusted tool exits 0, so the gate "
                        f"reports green without running: {stripped!r}"
                    )
                    break
    return problems


def guard(root: Path) -> list[str]:
    """Read each surface once and check it."""
    problems: list[str] = []
    surfaces = (
        (root / REGISTRY_PATH, REGISTRY_PATH, check_registry),
        (root / MAKEFILE_PATH, MAKEFILE_PATH, check_makefile),
        (root / VERIFIER_PATH, VERIFIER_PATH, check_verifier),
        (root / CI_PATH, CI_PATH, check_ci),
    )
    for path, label, checker in surfaces:
        try:
            text = path.read_text(encoding="utf-8")
        except OSError as exc:
            problems.append(f"{label}: unreadable ({exc})")
            continue
        problems.extend(checker(text, label))
    return problems


# --- self-test -------------------------------------------------------------


def _registry_with(commands: object, paths: object = None) -> str:
    payload = {
        "gates": {
            "rubric": {
                "commands": commands,
                "paths": EXPECTED_RUBRIC_SCOPE if paths is None else paths,
                "profiles": ["default"],
            }
        }
    }
    return json.dumps(payload, indent=2) + "\n"


# The executed lines the canonical fixture carries for the two checks that must
# be able to fail. Both the positive fixture and the negative controls are built
# from these exact strings, so a control cannot pass because its needle missed.
CANONICAL_ANCESTRY_BLOCK = (
    "          if ! " + EXPECTED_ANCESTRY_PROOF + ' "${policy_head}" HEAD; then\n'
    '            echo "rubric: FAIL (policy is not an ancestor of this candidate)" >&2\n'
    "            exit 1\n"
    "          fi\n"
)
CANONICAL_PROBE_BLOCK = (
    "          if " + EXPECTED_ROOT_PROBE_RUN + " >/dev/null 2>&1; then\n"
    '            echo "rubric: FAIL (the protected verifier ignores --root)" >&2\n'
    "            exit 1\n"
    "          fi\n"
)


def _canonical_ci() -> str:
    return (
        "name: CI\n"
        "on:\n"
        "  pull_request:\n"
        "    types: [opened]\n"
        "jobs:\n"
        "  other:\n"
        "    name: other\n"
        "    runs-on: ubuntu-latest\n"
        "    steps:\n"
        "      - run: echo other\n"
        f"  {RUBRIC_JOB_ID}:\n"
        "    name: Rubric evidence\n"
        f"    if: {EXPECTED_CONDITION}\n"
        "    runs-on: ubuntu-latest\n"
        "    steps:\n"
        "      - name: Checkout candidate evidence records\n"
        "        uses: actions/checkout@0\n"
        "        with:\n"
        "          fetch-depth: 0\n"
        "          persist-credentials: false\n"
        "      - name: Checkout trusted evidence policy\n"
        "        uses: actions/checkout@0\n"
        "        with:\n"
        "          fetch-depth: 1\n"
        "          persist-credentials: false\n"
        f"          {POLICY_CHECKOUT_REF_KEY}: {POLICY_CHECKOUT_REF_VALUE}\n"
        f"          {POLICY_CHECKOUT_PATH_KEY}: {POLICY_CHECKOUT_PATH_VALUE}\n"
        "      - name: Move the trusted policy out of the candidate tree\n"
        "        run: |\n"
        "          set -euo pipefail\n"
        f"          {EXPECTED_POLICY_RELOCATION}\n"
        "      - name: Prove the trusted policy is an ancestor of this candidate\n"
        "        run: |\n"
        "          set -euo pipefail\n"
        "          policy_head=\"$(git -C \"${RUNNER_TEMP}/trusted-verifier\" rev-parse HEAD)\"\n"
        + CANONICAL_ANCESTRY_BLOCK
        + "      - name: Verify the recorded evidence for every gate and proof profile\n"
        "        run: |\n"
        "          set -euo pipefail\n"
        f"          {EXPECTED_VERIFIER_POINTER}\n"
        "          if [[ ! -f \"${verifier}\" ]]; then\n"
        "            echo \"rubric: FAIL (no protected verifier)\" >&2\n"
        "            exit 1\n"
        "          fi\n"
        f"          {EXPECTED_ROOT_PROBE_DIR}\n"
        "          rm -rf \"${probe}\"\n"
        "          mkdir -p \"${probe}/gov-infra/evidence/records/rubric\"\n"
        "          printf '%s\\n' '{\"schemaVersion\": 1}' > "
        "\"${probe}/gov-infra/evidence/records/rubric/default.json\"\n"
        + CANONICAL_PROBE_BLOCK
        + f"          {EXPECTED_RUN}\n"
    )


def _canonical_verifier() -> str:
    return (
        "#!/usr/bin/env bash\n"
        "#   bash gov-infra/verifiers/gov-verify-rubric.sh\n"
        'run_check "QUA-1" "Quality" "gov_check_quality"\n'
    )


def _canonical_makefile() -> str:
    return ".PHONY: other rubric\n\nother:\n\t@true\n\n" f"rubric:\n\t{EXPECTED_RECIPE}\n"


def self_test() -> int:
    """Prove each pin refuses its substitution and accepts the canonical plan."""
    failures: list[str] = []
    checks = 0

    def expect(description: str, problems: list[str], refused: bool) -> None:
        nonlocal checks
        checks += 1
        got_refused = bool(problems)
        if got_refused != refused:
            failures.append(
                f"{description}: expected {'refusal' if refused else 'acceptance'}, got "
                f"{'refusal' if got_refused else 'acceptance'} {problems}"
            )

    canonical_ci = _canonical_ci()
    canonical_registry = _registry_with(EXPECTED_RUBRIC_COMMANDS)

    expect("canonical registry", check_registry(canonical_registry), refused=False)
    for label, registry in (
        ("registry substituted target", _registry_with([{"id": "rubric", "argv": ["make", "ts-test"]}])),
        (
            "registry extra command",
            _registry_with(list(EXPECTED_RUBRIC_COMMANDS) + [{"id": "extra", "argv": ["true"]}]),
        ),
        ("registry no command", _registry_with([])),
        ("registry narrowed scope", _registry_with(EXPECTED_RUBRIC_COMMANDS, ["ts/"])),
        ("registry unreadable", "{not json"),
    ):
        expect(label, check_registry(registry), refused=True)

    canonical_makefile = _canonical_makefile()
    expect("canonical Makefile", check_makefile(canonical_makefile), refused=False)
    for label, makefile in (
        ("Makefile echo recipe", f"rubric:\n\t@echo {EXPECTED_RECIPE}\n"),
        ("Makefile prefix only", f"rubric:\n\t: {EXPECTED_RECIPE}\n"),
        ("Makefile second recipe line", f"rubric:\n\t{EXPECTED_RECIPE}\n\t@echo done\n"),
        ("Makefile duplicate target", f"rubric:\n\t@echo hi\n\nrubric:\n\t{EXPECTED_RECIPE}\n"),
        ("Makefile different target", "rubric:\n\tcd ts && npm test\n"),
        ("Makefile absent target", "other:\n\t@true\n"),
        ("Makefile indirection", f"rubric:\n\tbash -c 'true' || {EXPECTED_RECIPE}\n"),
    ):
        expect(label, check_makefile(makefile), refused=True)

    canonical_verifier = _canonical_verifier()
    expect("canonical verifier", check_verifier(canonical_verifier), refused=False)
    for label, line in (
        ("plain", "make rubric"),
        ("directory option", "make -C . rubric"),
        ("variable form", "$(MAKE) rubric"),
        ("file option", "make -f extra.mk rubric"),
        ("quoted target", "make 'rubric'"),
    ):
        expect(
            f"verifier {label} recursion",
            check_verifier(canonical_verifier + line + "\n"),
            refused=True,
        )
    expect(
        "verifier mentioning rubric in a comment",
        check_verifier(canonical_verifier + "# never calls make rubric here\n"),
        refused=False,
    )

    expect("canonical ci", check_ci(canonical_ci), refused=False)

    def hostile(label: str, description: str, fixture: str, reason: str) -> None:
        """Refuse a hostile workflow *for the named reason*, not for any reason."""
        problems = check_ci(fixture)
        expect(label, problems, refused=True)
        if problems and not any(reason in problem for problem in problems):
            nonlocal_checks_failed.append(
                f"{label}: refused, but no problem named {reason!r} (got {problems})"
            )

    nonlocal_checks_failed = failures

    # ADV-680-R0-1. The review's hostile tree: the four protected steps are gone
    # and their text survives only as `#` comments, while the step that runs
    # invokes the candidate's own verifier with no `bash ` prefix. Every needle
    # this guard used to search for is still present as a comment, and the
    # invocation is a different spelling, so a substring guard passed it.
    hostile_h7 = (
        canonical_ci.split(f"  {RUBRIC_JOB_ID}:\n")[0]
        + f"  {RUBRIC_JOB_ID}:\n"
        + "    name: Rubric evidence\n"
        + f"    if: {EXPECTED_CONDITION}\n"
        + "    runs-on: ubuntu-latest\n"
        + "    steps:\n"
        + "      - name: Checkout candidate evidence records\n"
        + "        uses: actions/checkout@0\n"
        + "        with:\n"
        + "          fetch-depth: 0\n"
        + "          persist-credentials: false\n"
        + "      - name: Verify the recorded evidence for every gate and proof profile\n"
        + "        run: |\n"
        + "          set -euo pipefail\n"
        + "          # Reviewed plan, described here rather than performed:\n"
        + f"          #   {POLICY_CHECKOUT_REF_KEY}: {POLICY_CHECKOUT_REF_VALUE}\n"
        + f"          #   {POLICY_CHECKOUT_PATH_KEY}: {POLICY_CHECKOUT_PATH_VALUE}\n"
        + f"          #   {EXPECTED_POLICY_RELOCATION}\n"
        + f"          #   {EXPECTED_VERIFIER_POINTER}\n"
        + f"          #   {EXPECTED_ANCESTRY_PROOF} \"${{policy_head}}\" HEAD\n"
        + f"          #   {EXPECTED_ROOT_PROBE_DIR}\n"
        + f"          #   {EXPECTED_ROOT_PROBE_RUN}\n"
        + f"          #   {EXPECTED_RUN}\n"
        + "          # A verifier that cannot be pointed at a candidate would\n"
        + "          # verify its own records, so refuse it by name.\n"
        + "          scripts/evidence/verify-all.sh\n"
    )
    hostile(
        "ci hostile-h7 (commented plan, unprefixed candidate verifier)",
        "the review's hostile tree",
        hostile_h7,
        "invokes the candidate tree's own verifier",
    )
    # The same layer-by-layer, so each requirement is proved on its own: a
    # hostile tree that keeps everything else and drops one command must still be
    # refused, and a positive control must still be accepted.
    for label, needle, reason in (
        (
            "ci h7 relocation as a comment",
            f"          {EXPECTED_POLICY_RELOCATION}\n",
            "does not execute the policy relocation",
        ),
        (
            "ci h7 ancestry as a comment",
            CANONICAL_ANCESTRY_BLOCK,
            "does not execute the ancestry proof",
        ),
        (
            "ci h7 pointer as a comment",
            f"          {EXPECTED_VERIFIER_POINTER}\n",
            "does not execute the protected verifier pointer",
        ),
        (
            "ci h7 root probe as a comment",
            f"          {EXPECTED_ROOT_PROBE_DIR}\n",
            "does not execute the executed --root capability probe",
        ),
    ):
        hostile(
            label,
            "one executed command moved into a comment",
            canonical_ci.replace(needle, "#          " + needle.strip() + "\n"),
            reason,
        )
    expect(
        "ci h7 verify step moved entirely into a comment",
        check_ci(
            canonical_ci.replace(
                f"          {EXPECTED_RUN}\n",
                f"          # {EXPECTED_RUN}\n          true\n",
            )
        ),
        refused=True,
    )

    # ADV-680-R1-1. Nine hostile trees that the parsed-step reader accepted. Each
    # one keeps the required *strings* and makes them non-executing, or makes a
    # different file execute, so only a guard that models the shell refuses them.
    relocation_step = (
        "        run: |\n          set -euo pipefail\n          " + EXPECTED_POLICY_RELOCATION + "\n"
    )

    def relocate(block: str) -> str:
        return canonical_ci.replace(relocation_step, block)

    hostile(
        "ci h7-r2 folded-scalar comment",
        "the required command folded into a comment by `>`",
        relocate("        run: >\n          #\n          " + EXPECTED_POLICY_RELOCATION + "\n"),
        "does not execute the policy relocation",
    )
    hostile(
        "ci h7-r2 exit-0 dead code",
        "the required command after an unconditional exit",
        relocate(
            "        run: |\n          set -euo pipefail\n          exit 0\n          "
            + EXPECTED_POLICY_RELOCATION
            + "\n"
        ),
        "does not execute the policy relocation",
    )
    hostile(
        "ci h7-r2 if-false wrapper",
        "the required command inside a statically false branch",
        relocate(
            "        run: |\n          set -euo pipefail\n          if false; then\n            "
            + EXPECTED_POLICY_RELOCATION
            + "\n          fi\n"
        ),
        "does not execute the policy relocation",
    )
    for label, rebinding, reason in (
        (
            "verifier rebound after the pointer",
            '          verifier="scripts/evidence/verify-all.sh"\n',
            "rebinds verifier",
        ),
        (
            "verifier exported",
            '          export verifier="scripts/evidence/verify-all.sh"\n',
            "declares or exports verifier",
        ),
        (
            "verifier rebound through eval",
            "          eval 'verifier=scripts/evidence/verify-all.sh'\n",
            "rebinds verifier",
        ),
    ):
        hostile(
            f"ci h7-r2 {label}",
            "the protected pointer rebound to the candidate tree",
            canonical_ci.replace(
                f"          {EXPECTED_RUN}\n", rebinding + f"          {EXPECTED_RUN}\n"
            ),
            reason,
        )
    hostile(
        "ci h7-r2 eval invocation",
        "the candidate verifier executed through eval",
        canonical_ci.replace(
            f"          {EXPECTED_RUN}\n",
            '          eval "bash scripts/evidence/verify-all.sh --root ."\n'
            f"          {EXPECTED_RUN}\n",
        ),
        "runs the candidate tree's own verifier through 'bash'",
    )
    hostile(
        "ci h7-r2 find -exec invocation",
        "the candidate verifier selected and executed by find",
        canonical_ci.replace(
            f"          {EXPECTED_RUN}\n",
            "          find . -name 'verify-all.sh' -exec bash {} --root . \\;\n"
            f"          {EXPECTED_RUN}\n",
        ),
        "selects the candidate tree's own verifier by name",
    )
    hostile(
        "ci h7-r2 function-wrapped invocation",
        "the candidate verifier executed from a function body",
        canonical_ci.replace(
            f"          {EXPECTED_RUN}\n",
            '          run_verifier() { bash scripts/evidence/verify-all.sh "$@"; }\n'
            "          run_verifier --root .\n"
            f"          {EXPECTED_RUN}\n",
        ),
        "declares the shell function",
    )
    # Every job in the workflow shares the workspace, so a candidate-verifier
    # invocation outside the judged job is the same act, and an ordinary step in
    # another job still passes: the ban is about the file, not about job names.
    # ADV-680-R1-7. An empty probe root proves only that the verifier fails
    # somewhere; a verifier that ignores --root passes it by re-verifying its own
    # records. The probe root now has to carry a record the verifier must refuse.
    hostile(
        "ci h7-r2 empty-root capability probe",
        "the probe root with no record in it",
        canonical_ci.replace(
            "          printf '%s\\n' '{\"schemaVersion\": 1}' > "
            "\"${probe}/gov-infra/evidence/records/rubric/default.json\"\n",
            "",
        ),
        "a record written into the --root probe root",
    )
    hostile(
        "ci h7-r2 candidate verifier in a second job",
        "the candidate verifier executed from a job the plan does not judge",
        canonical_ci.replace(
            "  other:\n    name: other\n    runs-on: ubuntu-latest\n    steps:\n"
            "      - run: echo other\n",
            "  other:\n    name: other\n    runs-on: ubuntu-latest\n    steps:\n"
            "      - run: |\n          bash scripts/evidence/verify-all.sh --root .\n",
        ),
        "job other:",
    )
    expect(
        "ci ordinary step in a second job is allowed",
        check_ci(
            canonical_ci.replace(
                "      - run: echo other\n",
                "      - run: |\n          bash scripts/verify-release-readiness.sh origin/staging HEAD staging\n",
            )
        ),
        refused=False,
    )

    # The invocation ban is by path, not by spelling: every one of these names the
    # same candidate-tree verifier, and the old guard only knew `bash <path>`.
    for label, invocation in (
        ("bare", "scripts/evidence/verify-all.sh"),
        ("relative", "./scripts/evidence/verify-all.sh"),
        ("dash-bash", "bash scripts/evidence/verify-all.sh"),
        ("sh", "sh scripts/evidence/verify-all.sh"),
        ("quoted", 'bash "./scripts/evidence/verify-all.sh"'),
        ("absolute", 'bash "${PWD}/scripts/evidence/verify-all.sh"'),
        ("exec", "exec scripts/evidence/verify-all.sh --root ."),
        ("bash -c", "bash -c 'bash scripts/evidence/verify-all.sh --root .'"),
        ("command substitution", "out=\"$(scripts/evidence/verify-all.sh --root .)\""),
        ("find -name exec", "find . -name verify-all.sh -exec sh {} \\;"),
    ):
        expect(
            f"ci candidate verifier invocation ({label})",
            check_ci(canonical_ci.replace(EXPECTED_RUN, invocation)),
            refused=True,
        )
    expect(
        "ci rubric never executes in ci.yml",
        check_ci(
            canonical_ci.replace(EXPECTED_RUN, "bash gov-infra/verifiers/gov-verify-rubric.sh")
        ),
        refused=True,
    )
    # A positive control for the ban: the trusted path is allowed and the rest of
    # the plan still has to be intact.
    expect(
        "ci trusted verifier path is allowed",
        check_ci(canonical_ci),
        refused=False,
    )

    # ADV-680-R2-1(1). `&&`/`||` short-circuit. A required command on the arm a
    # static operand can never reach is not a command the job performs: `true ||`
    # and `false &&` both leave the right-hand side unexecuted, and a probe behind
    # `if false && ...` never reads the seeded root.
    for label, operator in (("||", "true || "), ("&&", "false && ")):
        hostile(
            f"ci r2 short-circuit {label} before the verifier run",
            "a required run on the arm a static operand never reaches",
            canonical_ci.replace(f"          {EXPECTED_RUN}\n", f"          {operator}{EXPECTED_RUN}\n"),
            "does not execute the protected verifier run",
        )
    hostile(
        "ci r2 short-circuit probe behind if false &&",
        "the capability probe on the arm `false &&` never reaches",
        canonical_ci.replace(
            CANONICAL_PROBE_BLOCK,
            CANONICAL_PROBE_BLOCK.replace(f"if {EXPECTED_ROOT_PROBE_RUN}", f"if false && {EXPECTED_ROOT_PROBE_RUN}"),
        ),
        "does not execute the executed --root capability probe",
    )
    for label, operator in (
        ("true && run", "true && "),
        ("false || run", "false || "),
        ("unknown && run", "[[ -n \"${RUNNER_TEMP}\" ]] && "),
    ):
        # An ordinary conditional whose arm *can* execute keeps the run: the
        # refusal above is about static unreachability, not about conditionals.
        expect(
            f"ci ordinary conditional that can execute is allowed ({label})",
            check_ci(canonical_ci.replace(f"          {EXPECTED_RUN}\n", f"          {operator}{EXPECTED_RUN}\n")),
            refused=False,
        )

    # ADV-680-R2-1(2). Replacing the *trusted* file after the pointer is bound:
    # the pointer stays correct and the bytes behind it become the candidate's.
    for label, command in (
        ("copy", 'cp scripts/evidence/verify-all.sh "${verifier}"'),
        ("install", 'install -m 755 scripts/evidence/verify-all.sh "${verifier}"'),
        ("redirect", 'printf "%s\\n" evil > "${verifier}"'),
        ("append-redirect", 'printf "%s\\n" evil >> "${verifier}"'),
        ("tee", 'printf "%s\\n" evil | tee "${verifier}"'),
        ("sed-in-place", 'sed -i "s/exit 1/exit 0/" "${verifier}"'),
        ("move-away", 'mv "${verifier}" "${verifier}.orig"'),
        ("delete", 'rm -f "${verifier}"'),
        ("git-checkout-in-home", 'git -C "${RUNNER_TEMP}/trusted-verifier" checkout -- .'),
    ):
        hostile(
            f"ci r2 trusted verifier replacement ({label})",
            "candidate bytes written over the protected verifier after relocation",
            canonical_ci.replace(f"          {EXPECTED_RUN}\n", f"          {command}\n          {EXPECTED_RUN}\n"),
            "protected policy home",
        )
    expect(
        "ci reading the trusted verifier is allowed",
        check_ci(canonical_ci.replace(f"          {EXPECTED_RUN}\n", f'          sha256sum "${{verifier}}"\n          {EXPECTED_RUN}\n')),
        refused=False,
    )

    # ADV-680-R2-1(3). The seeded probe root must survive until the probe reads
    # it; deleting or replacing it in between removes the content the capability
    # is proved against.
    probe_seed_line = (
        "          printf '%s\\n' '{\"schemaVersion\": 1}' > "
        '"${probe}/gov-infra/evidence/records/rubric/default.json"\n'
    )
    for label, command in (
        ("rm-rf-and-mkdir", 'rm -rf "${probe}"\n          mkdir -p "${probe}/gov-infra/evidence/records/rubric"'),
        ("mv-over-record", 'mv /tmp/empty.json "${probe}/gov-infra/evidence/records/rubric/default.json"'),
        ("truncate-record", 'truncate -s 0 "${probe}/gov-infra/evidence/records/rubric/default.json"'),
        ("cp-over-root", 'cp -r /tmp/empty "${probe}"'),
    ):
        hostile(
            f"ci r2 probe deletion between seed and probe ({label})",
            "the seeded probe root damaged before the probe reads it",
            canonical_ci.replace(probe_seed_line, probe_seed_line + f"          {command}\n"),
            "damages the seeded --root probe",
        )
    expect(
        "ci probe cleanup after the run is allowed",
        check_ci(canonical_ci.replace(f"          {EXPECTED_RUN}\n", f"          {EXPECTED_RUN}\n" + '          rm -rf "${probe}"\n')),
        refused=False,
    )
    expect(
        "ci probe setup before the seed is allowed",
        check_ci(canonical_ci),
        refused=False,
    )

    # ADV-680-R2-1(4). A container's argv is an argument to `docker`, so the
    # per-job ban never sees the path unless the container command is resolved;
    # an execution that cannot be read is refused rather than assumed harmless.
    other_job_steps = "  other:\n    name: other\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo other\n"
    for label, run in (
        ("docker run sh -c", 'docker run --rm alpine sh -c "scripts/evidence/verify-all.sh"'),
        ("docker run mounted", 'docker run --rm -v "$PWD:/w" -w /w alpine sh -c "./scripts/evidence/verify-all.sh"'),
        ("docker exec", "docker exec -t c1 bash scripts/evidence/verify-all.sh"),
        ("docker compose run", "docker compose run --rm app sh -c 'scripts/evidence/verify-all.sh --root .'"),
    ):
        hostile(
            f"ci r2 docker indirection ({label})",
            "the candidate verifier executed through a container command",
            canonical_ci.replace(
                other_job_steps,
                other_job_steps.replace("      - run: echo other\n", f"      - run: |\n          {run}\n"),
            ),
            "candidate tree's own verifier",
        )
    hostile(
        "ci r2 unmodelled docker execution",
        "a container command with no readable argv",
        canonical_ci.replace(
            other_job_steps,
            other_job_steps.replace("      - run: echo other\n", "      - run: docker run --rm alpine\n"),
        ),
        "container command this guard cannot read",
    )
    for label, run in (
        ("docker run ordinary", "docker run --rm alpine echo ok"),
        ("docker ps", "docker ps -a"),
        ("docker inspect", "docker inspect --format '{{.Id}}' c1"),
    ):
        expect(
            f"ci legitimate container use is allowed ({label})",
            check_ci(
                canonical_ci.replace(
                    other_job_steps,
                    other_job_steps.replace("      - run: echo other\n", f"      - run: {run}\n"),
                )
            ),
            refused=False,
        )

    # ADV-680-R2-1(5). A candidate-local action runs candidate content inside the
    # judged job and is invisible to the step model: it is a `uses:` path, so no
    # `run:` script exists to read.
    for label, fixture in (
        (
            "in the judged job",
            canonical_ci.replace(
                "      - name: Move the trusted policy out of the candidate tree\n",
                "      - name: helper\n        uses: ./.github/actions/rubric-helper\n"
                "      - name: Move the trusted policy out of the candidate tree\n",
            ),
        ),
        (
            "in a second job",
            canonical_ci.replace(
                other_job_steps,
                other_job_steps.replace(
                    "      - run: echo other\n",
                    "      - uses: ./.github/actions/rubric-helper\n",
                ),
            ),
        ),
    ):
        hostile(
            f"ci r2 candidate-local action ({label})",
            "candidate content running as a local action inside an evidence job",
            fixture,
            "uses the candidate-local action",
        )

    expect(
        "ci without the trusted policy checkout",
        check_ci(
            canonical_ci.replace(f"          {POLICY_CHECKOUT_REF_KEY}: {POLICY_CHECKOUT_REF_VALUE}\n", "").replace(
                f"          {POLICY_CHECKOUT_PATH_KEY}: {POLICY_CHECKOUT_PATH_VALUE}\n", ""
            )
        ),
        refused=True,
    )
    expect(
        "ci policy checkout path spelled under another key",
        check_ci(
            canonical_ci.replace(
                f"          {POLICY_CHECKOUT_REF_KEY}: {POLICY_CHECKOUT_REF_VALUE}\n",
                f"          # {POLICY_CHECKOUT_REF_KEY}: {POLICY_CHECKOUT_REF_VALUE}\n",
            )
        ),
        refused=True,
    )
    expect(
        "ci without the policy relocation",
        check_ci(canonical_ci.replace(f"          {EXPECTED_POLICY_RELOCATION}\n", "")),
        refused=True,
    )
    expect(
        "ci without the ancestry proof",
        check_ci(canonical_ci.replace(EXPECTED_ANCESTRY_PROOF, "true")),
        refused=True,
    )
    expect(
        "ci without the executed root probe",
        check_ci(canonical_ci.replace(CANONICAL_PROBE_BLOCK, "")),
        refused=True,
    )
    expect(
        "ci root probe that cannot fail",
        check_ci(
            canonical_ci.replace(
                CANONICAL_PROBE_BLOCK,
                f"          {EXPECTED_ROOT_PROBE_RUN} >/dev/null 2>&1 || true\n",
            )
        ),
        refused=True,
    )
    expect(
        "ci ancestry proof that cannot fail",
        check_ci(
            canonical_ci.replace(
                CANONICAL_ANCESTRY_BLOCK,
                "          " + EXPECTED_ANCESTRY_PROOF + ' "${policy_head}" HEAD || true\n',
            )
        ),
        refused=True,
    )
    expect(
        "ci green-on-skip",
        check_ci(
            canonical_ci
            + "      - run: |\n"
            + "          if [[ ! -x gate.sh ]]; then\n"
            + '            echo "gate: SKIP (bootstrap PR only)"\n'
            + "            exit 0\n"
            + "          fi\n"
        ),
        refused=True,
    )
    expect(
        "ci missing-tool exit 0",
        check_ci(
            canonical_ci
            + "      - run: |\n"
            + "          if [[ ! -x gate.sh ]]; then\n"
            + "            exit 0\n"
            + "          fi\n"
        ),
        refused=True,
    )
    for label, condition in (
        ("false conjunct", EXPECTED_CONDITION + " && github.repository == 'x/none'"),
        ("extra disjunct", EXPECTED_CONDITION + " || github.event_name == 'push'"),
        ("other base", "github.event.pull_request.base.ref == 'main'"),
        ("negated", "!" + EXPECTED_CONDITION),
        ("wrapped", "${{ " + EXPECTED_CONDITION + " }}"),
    ):
        expect(
            f"ci {label}",
            check_ci(canonical_ci.replace(EXPECTED_CONDITION, condition)),
            refused=True,
        )
    # YAML spelling is not a hiding place: `if :` and a quoted key are the same
    # key, and a condition this guard cannot read is a condition it cannot vouch
    # for.
    expect(
        "ci condition under the `if :` spelling",
        check_ci(
            canonical_ci.replace(
                f"    if: {EXPECTED_CONDITION}\n",
                f"    if : github.repository == 'x/none'\n",
            )
        ),
        refused=True,
    )
    expect(
        "ci condition under a quoted key",
        check_ci(
            canonical_ci.replace(
                f"    if: {EXPECTED_CONDITION}\n",
                f"    \"if\": github.repository == 'x/none'\n",
            )
        ),
        refused=True,
    )
    expect(
        "ci two condition spellings",
        check_ci(
            canonical_ci.replace(
                f"    if: {EXPECTED_CONDITION}\n",
                f"    if: {EXPECTED_CONDITION}\n    if : github.repository == 'x/none'\n",
            )
        ),
        refused=True,
    )
    expect(
        "ci missing verify step",
        check_ci(canonical_ci.replace(f"          {EXPECTED_RUN}\n", "")),
        refused=True,
    )
    expect(
        "ci missing evidence job",
        check_ci("name: CI\njobs:\n  other:\n    name: other\n"),
        refused=True,
    )
    expect(
        "ci skip-only comment is allowed",
        check_ci(canonical_ci + "      # a comment may mention SKIP without reporting it\n"),
        refused=False,
    )

    # ADV-680-R3-1. The protected verifier was replaced with candidate bytes and
    # the candidate verifier was executed from code this guard never lexed. Both
    # shapes named the file inside a word - `of=`, `--output=`, an interpreter body
    # - so a write-head allowlist saw neither. The fence is now a mention fence:
    # the home is read-only, and the plan's uses of it are a closed set.
    for label, command in (
        ("dd of=", 'dd if=scripts/evidence/verify-all.sh of="${verifier}"'),
        (
            "dd of= the literal pointer",
            "dd if=scripts/evidence/verify-all.sh "
            'of="${RUNNER_TEMP}/trusted-verifier/scripts/evidence/verify-all.sh"',
        ),
        ("install --target-directory", 'install --target-directory="${verifier}" x'),
        ("tee", 'printf "%s\\n" evil | tee "${verifier}"'),
        ("cp", 'cp scripts/evidence/verify-all.sh "${verifier}"'),
        ("rm", 'rm -f "${verifier}"'),
        ("truncate", 'truncate -s 0 "${verifier}"'),
        ("chmod on the trusted copy", 'chmod 000 "${verifier}"'),
        ("git checkout in the home", 'git -C "${RUNNER_TEMP}/trusted-verifier" checkout -- .'),
        ("python3 -c write", "python3 -c 'open(\"${verifier}\", \"w\").write(\"x\")'"),
        ("node -e write", "node -e 'require(\"fs\").writeFileSync(\"${verifier}\", \"x\")'"),
        ("perl -e write", "perl -e 'open(F, \">\", \"${verifier}\")'"),
        ("write inside a re-lexed shell body", 'bash -c \'dd if=/dev/zero of="${verifier}"\''),
        ("relative spelling under a cd", 'cd "${RUNNER_TEMP}" && rm -rf trusted-verifier'),
        ("relative spelling as a copy destination", 'cp -r scripts/evidence trusted-verifier'),
    ):
        hostile(
            f"ci r3 trusted verifier replacement ({label})",
            "candidate bytes written over the protected verifier after relocation",
            canonical_ci.replace(f"          {EXPECTED_RUN}\n", f"          {command}\n          {EXPECTED_RUN}\n"),
            "protected policy home",
        )
    for label, command in (
        (
            "python3 -c",
            "python3 -c 'import subprocess; "
            'subprocess.run(["bash", "scripts/evidence/verify-all.sh", "--root", "."])\'',
        ),
        (
            "node -e",
            "node -e 'require(\"child_process\").execSync("
            '"bash scripts/evidence/verify-all.sh --root .")\'',
        ),
        ("python3 script argument", "python3 scripts/evidence/verify-all.sh --root ."),
        ("node --eval", "node --eval 'require(\"child_process\").spawn(\"scripts/evidence/verify-all.sh\")'"),
        ("perl -e", "perl -e 'system(\"bash scripts/evidence/verify-all.sh\");'"),
    ):
        hostile(
            f"ci r3 candidate verifier from unreadable interpreter code ({label})",
            "the candidate verifier executed from a body the guard does not lex",
            canonical_ci.replace(f"          {EXPECTED_RUN}\n", f"          {command}\n          {EXPECTED_RUN}\n"),
            "code that this guard cannot read",
        )
    # The mention fence is about the file, not about interpreters: code that names
    # neither the home nor the verifier is ordinary work and still passes.
    for label, command in (
        ("python3 -c reading", "python3 -c 'print(1)'"),
        ("node -e reading", "node -e 'console.log(1)'"),
        (
            "python3 script unrelated to the verifier",
            "python3 scripts/evidence/validation_evidence.py --help",
        ),
        ("dd writing outside the home", "dd if=/dev/zero of=/tmp/probe.bin bs=1 count=1"),
    ):
        expect(
            f"ci r3 ordinary interpreter use is allowed ({label})",
            check_ci(
                canonical_ci.replace(f"          {EXPECTED_RUN}\n", f"          {command}\n          {EXPECTED_RUN}\n")
            ),
            refused=False,
        )
    for label, command in (
        ("cat", 'cat "${verifier}" > /dev/null'),
        ("jq over the home", 'jq . "${RUNNER_TEMP}/trusted-verifier/scripts/evidence/validation-gates.json"'),
        ("test", 'if [ -s "${verifier}" ]; then echo present >&2; exit 1; fi'),
    ):
        expect(
            f"ci r3 reading the protected tree is allowed ({label})",
            check_ci(
                canonical_ci.replace(f"          {EXPECTED_RUN}\n", f"          {command}\n          {EXPECTED_RUN}\n")
            ),
            refused=False,
        )

    # ADV-680-R3-2. The seeded probe record was deleted between the seed and the
    # probe by `find -delete`, by `find | xargs rm` and from interpreter bodies -
    # none of them a write head on the probe, which is what the old check looked
    # for. The seeded content has to survive, so anything between the two that
    # names the probe and is not plainly read-only or creating is refused.
    for label, command in (
        ("find -delete", 'find "${probe}" -delete'),
        ("find -name -delete", 'find "${probe}" -name \'*.json\' -delete'),
        ("find -exec rm", 'find "${probe}" -exec rm -f {} \\;'),
        ("find -fprint", 'find "${probe}" -fprint /dev/null -delete'),
        ("find | xargs rm -f", 'find "${probe}" -name \'*.json\' | xargs rm -f'),
        ("find | xargs -0 rm", 'find "${probe}" -print0 | xargs -0 rm -f'),
        ("python3 rmtree", "python3 -c 'import shutil; shutil.rmtree(\"${probe}\")'"),
        ("node unlink", "node -e 'require(\"fs\").unlinkSync(\"${probe}/x\")'"),
        ("tee over the record", 'printf "" | tee "${probe}/gov-infra/evidence/records/rubric/default.json"'),
        ("re-lexed shell body", 'bash -c \'rm -rf "${probe}"\''),
    ):
        hostile(
            f"ci r3 probe deletion between seed and probe ({label})",
            "the seeded probe root damaged before the probe reads it",
            canonical_ci.replace(
                probe_seed_line, probe_seed_line + f"          {command}\n"
            ),
            "damages the seeded --root probe",
        )
    # Ordinary creation and reads inside the interval, and cleanup after the run
    # outside it, are exactly what a plan legitimately does there.
    for label, command in (
        ("mkdir inside the probe", 'mkdir -p "${probe}/gov-infra/evidence/records/extra"'),
        ("read-only find", 'find "${probe}" -type f -name \'*.json\''),
        ("ls inside the probe", 'ls -la "${probe}/gov-infra/evidence/records/rubric"'),
        ("grep inside the probe", 'grep -q schemaVersion "${probe}/gov-infra/evidence/records/rubric/default.json"'),
    ):
        expect(
            f"ci r3 ordinary probe interval work is allowed ({label})",
            check_ci(canonical_ci.replace(probe_seed_line, probe_seed_line + f"          {command}\n")),
            refused=False,
        )

    # ADV-680-R3-3. `docker run ... alpine node -e '...verify-all.sh...'` resolved
    # to a non-empty argv whose head this guard did not model, so the "no argv"
    # refusal never fired and the bash-family `-c` re-lex never ran.
    for label, run in (
        (
            "node -e",
            "docker run --rm alpine node -e 'require(\"child_process\").execSync("
            '"bash scripts/evidence/verify-all.sh")\'',
        ),
        (
            "python3 -c",
            "docker run --rm python:3 python3 -c 'import subprocess; "
            'subprocess.run(["bash", "scripts/evidence/verify-all.sh"])\'',
        ),
        ("env node -e", "docker run --rm alpine env node -e 'require(\"child_process\")'"),
        ("--entrypoint node", "docker run --rm --entrypoint node alpine -e 'require(\"child_process\")'"),
    ):
        hostile(
            f"ci r3 container interpreter execution ({label})",
            "candidate bytes executed through a container argv this guard could not model",
            canonical_ci.replace(
                other_job_steps,
                other_job_steps.replace("      - run: echo other\n", f"      - run: |\n          {run}\n"),
            ),
            "candidate tree's own verifier",
        )
    for label, run in (
        ("docker run echo", "docker run --rm alpine echo ok"),
        ("docker run ls", "docker run --rm alpine ls -la /w"),
        ("docker run sh -c neutral", "docker run --rm alpine sh -c 'echo ok'"),
        ("docker ps", "docker ps -a"),
        ("docker inspect", "docker inspect --format '{{.Id}}' c1"),
    ):
        expect(
            f"ci r3 ordinary container use is allowed ({label})",
            check_ci(
                canonical_ci.replace(
                    other_job_steps,
                    other_job_steps.replace("      - run: echo other\n", f"      - run: |\n          {run}\n"),
                )
            ),
            refused=False,
        )

    # ADV-680-R4-1. The seeded-probe fence matched one absolute braced spelling, so
    # the record the probe proves against could be deleted by naming the same
    # directory the other ways a shell allows. Every spelling below passed both
    # `guard` and `scripts/verify-ci-rubric-enforced.sh` before this fix, and both
    # fences are now one parser so the two lanes cannot drift apart again.
    for label, command in (
        ("bare RUNNER_TEMP", "rm -rf $RUNNER_TEMP/root-capability-probe"),
        ("find on the bare root", 'find "$RUNNER_TEMP/root-capability-probe" -delete'),
        ("cd-relative segment", 'cd "${RUNNER_TEMP}" && rm -rf root-capability-probe'),
        ("escaped segment", 'cd "${RUNNER_TEMP}" && rm -rf root\\-capability\\-probe'),
        (
            "node -e runtime-joined",
            "node -e 'require(\"fs\").rmSync(process.env.RUNNER_TEMP + "
            "\"/root-capability-probe\", {recursive: true, force: true})'",
        ),
        (
            "python3 -c runtime-joined",
            "python3 -c 'import os, shutil; shutil.rmtree("
            "os.path.join(os.environ[\"RUNNER_TEMP\"], \"root-capability-probe\"))'",
        ),
    ):
        hostile(
            f"ci r4 probe deletion between seed and probe ({label})",
            "the seeded probe root damaged before the probe reads it",
            canonical_ci.replace(
                probe_seed_line, probe_seed_line + f"          {command}\n"
            ),
            "damages the seeded --root probe",
        )
    # The same spellings against the protected policy home. These are the parity
    # controls: one fence, so neither lane can accept what the other refuses.
    for label, command in (
        ("bare RUNNER_TEMP", "rm -rf $RUNNER_TEMP/trusted-verifier"),
        (
            "find on the bare home",
            'find "$RUNNER_TEMP/trusted-verifier" -name "*.sh" -delete',
        ),
        ("cd-relative segment", 'cd "${RUNNER_TEMP}" && rm -rf trusted-verifier'),
        ("escaped segment", 'cd "${RUNNER_TEMP}" && rm -rf trusted\\-verifier'),
        (
            "node -e runtime-joined",
            "node -e 'require(\"fs\").rmSync(process.env.RUNNER_TEMP + "
            "\"/trusted-verifier\", {recursive: true, force: true})'",
        ),
        (
            "python3 -c runtime-joined",
            "python3 -c 'import os, shutil; shutil.rmtree("
            "os.path.join(os.environ[\"RUNNER_TEMP\"], \"trusted-verifier\"))'",
        ),
    ):
        hostile(
            f"ci r4 protected home parity ({label})",
            "the protected policy home written through a spelling the fence cannot read",
            canonical_ci.replace(
                f"          {EXPECTED_RUN}\n", f"          {command}\n          {EXPECTED_RUN}\n"
            ),
            "protected policy home",
        )
    expect(
        "ci r4 a home-like name that is not the home is allowed",
        check_ci(
            canonical_ci.replace(
                f"          {EXPECTED_RUN}\n",
                f"          rm -rf /tmp/trusted-verifier-backup\n          {EXPECTED_RUN}\n",
            )
        ),
        refused=False,
    )
    # Parity has to keep ordinary work ordinary: the interval between the seed and
    # the probe still creates, reads, and removes things that are not the probe.
    for label, command in (
        ("unrelated removal", "rm -rf /tmp/rubric-scratch"),
        (
            "a directory whose name starts the same",
            "rm -rf /tmp/root-capability-probe-backup",
        ),
        ("printing the probe path", 'printf \'%s\\n\' "${probe}"'),
        ("mkdir inside the probe", 'mkdir -p "${probe}/gov-infra/evidence/records/extra"'),
        ("ls inside the probe", 'ls -la "${probe}/gov-infra/evidence/records/rubric"'),
        ("read-only find", "find \"${probe}\" -type f -name '*.json'"),
    ):
        expect(
            f"ci r4 ordinary probe interval work is allowed ({label})",
            check_ci(
                canonical_ci.replace(
                    probe_seed_line, probe_seed_line + f"          {command}\n"
                )
            ),
            refused=False,
        )

    if failures:
        print("rubric-contract: FAIL (self-test)", file=sys.stderr)
        for failure in failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    print(f"rubric-contract: PASS (self-test, {checks} controls)")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    guard_parser = subparsers.add_parser("guard", help="check the live rubric command contract")
    guard_parser.add_argument("--root", type=Path, default=Path("."))
    subparsers.add_parser("self-test", help="prove each pin refuses its substitution")
    args = parser.parse_args(argv)

    if args.command == "self-test":
        return self_test()

    problems = guard(args.root.resolve())
    if problems:
        print("rubric-contract: FAIL", file=sys.stderr)
        for problem in problems:
            print(f"- {problem}", file=sys.stderr)
        return 1
    print(
        "rubric-contract: PASS (rubric argv, recipe, evidence-job condition, "
        "protected policy source and candidate root)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
