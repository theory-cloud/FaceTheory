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
EXPECTED_CONDITION = "github.event.pull_request.base.ref == 'staging'"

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
POLICY_STAGING_DIR = ".trusted-verifier-policy"
EXPECTED_POLICY_RELOCATION = 'mv .trusted-verifier-policy "${RUNNER_TEMP}/trusted-verifier"'
EXPECTED_VERIFIER_POINTER = (
    'verifier="${RUNNER_TEMP}/trusted-verifier/scripts/evidence/verify-all.sh"'
)
# Where the protected policy tree lives once it is outside the candidate.
TRUSTED_VERIFIER_HOME = "${RUNNER_TEMP}/trusted-verifier/"

# A verifier that does not understand `--root` would ignore it and verify the
# protected lane's own records, which is green for a tree nobody asked about.
# Mentioning the flag is not understanding it: the old guard grepped for the
# string `--root` and the review kept the string while deleting the behaviour. So
# the capability is *executed* - the protected verifier is run at a candidate
# root that holds nothing, and a verifier that ignores the flag (and therefore
# re-verifies its own, valid, records) is refused.
EXPECTED_ROOT_PROBE_DIR = 'probe="${RUNNER_TEMP}/root-capability-probe"'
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


class Step:
    """One `- name:` entry of a job, read as fields, `with:`/`env:` and `run:`."""

    def __init__(self, inline: str) -> None:
        self.fields: dict[str, str] = {}
        self.blocks: dict[str, list[str]] = {}
        self.with_: dict[str, str] = {}
        self.env: dict[str, str] = {}
        if inline:
            match = re.match(r"^(?P<key>[A-Za-z0-9_.-]+)[ \t]*:[ \t]*(?P<value>.*)$", inline)
            if match:
                self.fields[match.group("key")] = match.group("value").strip()

    @property
    def name(self) -> str:
        return self.fields.get("name") or self.fields.get("uses") or self.fields.get("run", "")

    def executed(self) -> list[str]:
        """The shell lines this step really runs: comment-only lines removed.

        This is the whole fix for `ADV-680-R0-1`: a command that survives only as
        a `#` comment is not executed, so it does not satisfy a requirement.
        """
        body = self.blocks.get("run")
        raw = list(body) if body is not None else [self.fields.get("run", "")]
        executed: list[str] = []
        for line in raw:
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            executed.append(stripped)
        return executed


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
            block_key = None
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


def _executed_positions(steps: list[Step]) -> list[tuple[int, str]]:
    """Every executed shell line, tagged with the step it belongs to."""
    return [
        (index, line) for index, step in enumerate(steps) for line in step.executed()
    ]


SHELL_LIST_OPERATORS = re.compile(r"&&|\|\||;|\|")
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
        "{{",
        "}}",
        "sudo",
        "env",
        "exec",
        "command",
        "builtin",
        "nohup",
        "time",
        "xargs",
        "(", ")",
    }
)
SHELL_INTERPRETERS = frozenset(
    {"bash", "sh", "dash", "zsh", "ksh", "source", ".", "python", "python3", "node", "run"}
)
ASSIGNMENT_RE = re.compile(r"^(?P<name>[A-Za-z_][A-Za-z0-9_]*)=")


def _shell_words(segment: str) -> list[str]:
    """Split a simple command into words, honouring quotes and dropping them."""
    words: list[str] = []
    current: list[str] = []
    quote = ""
    for char in segment:
        if quote:
            if char == quote:
                quote = ""
            else:
                current.append(char)
            continue
        if char in "'\"":
            quote = char
            continue
        if char.isspace():
            if current:
                words.append("".join(current))
                current = []
            continue
        current.append(char)
    if current:
        words.append("".join(current))
    return words


def _target_path(word: str) -> str:
    """The path a word names, looking through a `NAME=value` assignment."""
    match = ASSIGNMENT_RE.match(word)
    return word[match.end() :] if match else word


def _command_invocations(line: str, path: str) -> list[str]:
    """Every simple command in this line that *runs* `path`.

    The command position decides, not a substring: `bash x`, `sh x`, `./x`, `x`,
    `exec x` and `v=x; bash "$v"` are one family, while a path named inside an
    `echo` message is not an invocation at all. That distinction is the
    difference between banning a spelling and banning the act.
    """
    invocations: list[str] = []
    for segment in SHELL_LIST_OPERATORS.split(line):
        words = _shell_words(segment)
        index = 0
        while index < len(words) and words[index] in SHELL_KEYWORDS:
            index += 1
        while index < len(words):
            word = words[index]
            target = _target_path(word)
            if target.endswith(path) and not ASSIGNMENT_RE.match(word):
                invocations.append(target)
                break
            if target.endswith(path):
                # An assignment whose value is the path is not an invocation,
                # but it is how the trusted pointer is spelled; the run that
                # uses it is judged on its own.
                break
            if word in SHELL_INTERPRETERS or target in SHELL_INTERPRETERS:
                interpreter = target
                index += 1
                while index < len(words) and words[index].startswith("-"):
                    if interpreter in ("bash", "sh", "dash", "zsh", "ksh") and words[index] == "-c":
                        return invocations
                    index += 1
                continue
            break
    return invocations


def check_ci(text: str, label: str = CI_PATH) -> list[str]:
    """Require the evidence job's executed steps to run protected policy."""
    problems: list[str] = []
    lines = job_lines(text, RUBRIC_JOB_ID)
    if lines is None:
        return [f"{label}: missing the {RUBRIC_JOB_ID!r} evidence job"]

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

    # 2. The reviewed plan, as executed shell lines, in this order.
    executed = _executed_positions(steps)
    required = (
        ("the policy relocation out of the candidate tree", lambda line: line == EXPECTED_POLICY_RELOCATION),
        ("the ancestry proof", lambda line: EXPECTED_ANCESTRY_PROOF in line),
        ("the protected verifier pointer", lambda line: line == EXPECTED_VERIFIER_POINTER),
        (
            "the executed --root capability probe",
            lambda line: line.startswith("if " + EXPECTED_ROOT_PROBE_RUN)
            or line.startswith("if ! " + EXPECTED_ROOT_PROBE_RUN),
        ),
        ("the protected verifier run at the candidate root", lambda line: line == EXPECTED_RUN),
    )
    cursor = 0
    found: dict[str, int] = {}
    for description, predicate in required:
        position = None
        for offset in range(cursor, len(executed)):
            if predicate(executed[offset][1]):
                position = offset
                break
        if position is None:
            problems.append(
                f"{label}: the {RUBRIC_JOB_ID} job does not execute {description} "
                f"({cursor and 'after the previous step, ' or ''}beyond the last required command); "
                "a step that survives only as a comment runs nothing"
            )
            continue
        found[description] = position
        cursor = position + 1

    if policy_checkout is not None and found:
        first_step = executed[min(found.values())][0]
        if first_step <= policy_checkout:
            problems.append(
                f"{label}: the {RUBRIC_JOB_ID} job verifies before it has checked out the "
                "protected policy"
            )

    # 3. The ancestry proof and the probe must be able to fail. A required command
    #    whose failure arm exits 0 is a report, not a gate.
    for description, marker in (
        ("the ancestry proof", EXPECTED_ANCESTRY_PROOF),
        ("the --root capability probe", EXPECTED_ROOT_PROBE_RUN),
    ):
        step_index = next(
            (index for index, line in executed if marker in line),
            None,
        )
        if step_index is None:
            continue
        step_body = steps[step_index].executed()
        if not any(re.match(r"^exit 1\b", line) for line in step_body):
            problems.append(
                f"{label}: the step carrying {description} has no failing arm; a check that "
                "cannot fail is a report"
            )

    # 4. No step may invoke the candidate tree's own verifier, and the rubric may
    #    not execute in CI at all. Both are judged by the path a line invokes, so
    #    `bash x`, `./x`, `sh x`, `exec x` and a bare `x` are one refusal.
    for index, line in executed:
        for invocation in _command_invocations(line, CANDIDATE_VERIFIER_PATH):
            if invocation.startswith(TRUSTED_VERIFIER_HOME):
                continue
            problems.append(
                f"{label}: step {steps[index].name!r} invokes the candidate tree's own verifier "
                f"({invocation!r}); only {TRUSTED_VERIFIER_HOME}{CANDIDATE_VERIFIER_PATH} may run"
            )
        for hostile in HOSTILE_RUBRIC_PATHS:
            for invocation in _command_invocations(line, hostile):
                problems.append(
                    f"{label}: step {steps[index].name!r} invokes {invocation!r}; the rubric does "
                    "not execute in CI"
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
        "    name: rubric\n"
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
        "          mkdir -p \"${probe}\"\n"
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
        + "    name: rubric\n"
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
