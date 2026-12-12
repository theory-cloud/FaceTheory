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
condition is refused by name.

The `Rubric evidence` job is one checkout that verifies records and executes
nothing. That is the shape AppTheory and TableTheory run, and it is the shape
FaceTheory now runs: a candidate verifies its own committed evidence with the
verifier it carries, and the tampering control is review of the change - the
paired adversary and sanity passes on the pull request - not a second tree.

The R3 split-root lane that preceded it judged candidate records against the
protected `staging` lane's gate registry. That made the check self-referential in
the wrong direction: a candidate that legitimately moved a declared environment
(the Go patch pin) was measured against the older lane's declaration and reported
red while its own records were honest. The lane was removed for consistency with
the rest of the Theory Cloud stack (operator ruling): "Code review, not
cryptographic bookkeeping"; "we want a consistent model across all of our
systems ... this drift from that is what we cannot allow".

What is left to pin is the *plan*, and a needle cannot pin a plan. `ADV-680-R0-1`
showed the difference: deleting steps while keeping their text behind `#`, and
invoking a different file without the `bash ` prefix, satisfied every `in text`
assertion here *and* every `grep -Fq` assertion in
`scripts/verify-ci-rubric-enforced.sh`. So the `rubric` job is parsed into its
real step list, each step's `run:` body is decoded and stripped of shell
comments, and the executed lines must be exactly the reviewed ones.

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

# --- The evidence job's plan ---------------------------------------------------
#
# One job, one checkout of the candidate, one verify run, and a ten-minute
# ceiling. Every constant below is a part of that plan: the job the ruleset binds
# its required context to, the condition that scopes it to a pull request into
# `staging`, the action pinned to a commit, the one command it may execute, and
# the absence of everything a verify-only job must not carry.

# The target lane. The evidence job is scoped to a pull request into `staging`,
# and no other base ref runs it.
STAGING = "staging"

# The only condition the evidence job may carry. A conjunct, a disjunct, a
# negation or a `${{ }}` wrapper are all different conditions.
EXPECTED_EVENT = "github.event_name == 'pull_request'"
EXPECTED_CONDITION = EXPECTED_EVENT + f" && github.event.pull_request.base.ref == '{STAGING}'"

# The required check context. The job *id* stays `rubric` because the evidence
# registry and the ruleset are keyed by it; the display name is what a required
# status check binds to.
EXPECTED_JOB_NAME = "Rubric evidence"

EXPECTED_RUNNER = "ubuntu-latest"
EXPECTED_TIMEOUT_MINUTES = "10"

# `actions/checkout` pinned to a commit, never a tag or a branch: a moving ref is
# unreviewed code in the one step every later step trusts.
CHECKOUT_ACTION = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"
PINNED_ACTION_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+@[0-9a-f]{40}$")
EXPECTED_CHECKOUT_WITH = {"persist-credentials": "false"}
EXPECTED_CHECKOUT_WITH_KEYS = frozenset(EXPECTED_CHECKOUT_WITH)

# The one command the job executes: the verify path, over the candidate's own
# committed records. Nothing here runs a gate, so a stale record is the only way
# this can be red.
EXPECTED_VERIFY_RUN = "bash scripts/evidence/verify-all.sh"

# A verify-only job provisions no toolchain, uploads no artifact and runs no
# gate. These are the spellings that would do it.
PROVISIONING_TOKENS = (
    "actions/setup-node",
    "actions/setup-go",
    "npm ci",
    "actions/upload-artifact",
)
GATE_EXECUTION_TOKENS = (
    "make rubric",
    "gov-infra/verifiers/gov-verify-rubric.sh",
    "scripts/evidence/collect.sh",
    "scripts/evidence/collect-all.sh",
    "scripts/evidence/collect-in-container.sh",
)

# The workflow's job set, pinned. A new job is a reviewed change to this list, and
# it is how an attestation or producer job - the lane this repository removed -
# cannot reappear beside the evidence job without being named here first.
EXPECTED_JOB_IDS = (
    "release-train-promotion",
    "prerelease-readiness",
    "release-readiness",
    "staging-readiness",
    "version-alignment",
    "rubric",
)

# The one trigger this workflow may carry. `pull_request_target` runs a workflow
# definition from the base ref against candidate content, which is what a
# producer needs and what a verifier must never be.
FORBIDDEN_TRIGGER = "pull_request_target"


def _strip_yaml_comment(value: str) -> str:
    """Drop a trailing YAML comment from a scalar value."""
    return re.sub(r"\s+#.*$", "", value).strip()


def _executed_lines(script: str) -> list[str]:
    """The lines a `run:` body executes, with shell comments and blanks removed."""
    executed: list[str] = []
    for line in script.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        executed.append(stripped)
    return executed


def _uncommented_lines(text: str) -> list[tuple[int, str]]:
    """Every line that carries something other than a YAML comment."""
    return [
        (lineno, line)
        for lineno, line in enumerate(text.splitlines(), start=1)
        if line.strip() and not line.strip().startswith("#")
    ]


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


def check_ci(text: str, label: str = CI_PATH) -> list[str]:
    """Require the `Rubric evidence` job's reviewed plan, and refuse the rest.

    The plan is one checkout of the candidate, one verify run, and a ten-minute
    ceiling. Anything that turns the job into an execution lane, points it at a
    second tree, unpins its action or disables its condition is a different plan.
    """
    problems: list[str] = []

    # A workflow definition taken from the base ref runs against candidate
    # content: that is a producer's event, never a verifier's. Comments are
    # stripped first, because the rule is about the trigger and this repository
    # documents the trigger it does not use.
    for lineno, line in _uncommented_lines(text):
        if FORBIDDEN_TRIGGER in line:
            problems.append(
                f"{label}:{lineno}: the workflow must not carry {FORBIDDEN_TRIGGER!r}; "
                "the evidence job runs on the pull request it judges"
            )

    jobs = iter_jobs(text)
    if not jobs:
        problems.append(f"{label}: the workflow declares no jobs")
        return problems

    expected_ids = set(EXPECTED_JOB_IDS)
    for job_id in sorted(set(jobs) - expected_ids):
        problems.append(
            f"{label}: unexpected job {job_id!r}. The job set is pinned, so a new job "
            "- an attestation or producer lane in particular - is a reviewed change to "
            "EXPECTED_JOB_IDS in scripts/check-rubric-contract.py"
        )
    for job_id in sorted(expected_ids - set(jobs)):
        problems.append(f"{label}: missing the {job_id!r} job")

    body = jobs.get(RUBRIC_JOB_ID)
    if body is None:
        problems.append(f"{label}: missing the '{RUBRIC_JOB_ID}' verify job")
        return problems

    # The display name is the required check context; the id is what the evidence
    # registry and the ruleset are keyed by. Both are pinned, and each may be
    # spelled once so a later duplicate cannot shadow the reviewed value.
    if _job_field_count(body, "name") != 1:
        problems.append(
            f"{label}: the '{RUBRIC_JOB_ID}' job must declare its name exactly once"
        )
    if _job_field(body, "name") != EXPECTED_JOB_NAME:
        problems.append(
            f"{label}: the '{RUBRIC_JOB_ID}' job must be named {EXPECTED_JOB_NAME!r} "
            f"(the required check context); got {_job_field(body, 'name')!r}"
        )

    if _job_field_count(body, "if") != 1:
        problems.append(
            f"{label}: the '{RUBRIC_JOB_ID}' job must carry exactly one condition"
        )
    condition = _job_field(body, "if") or ""
    if condition != EXPECTED_CONDITION:
        problems.append(
            f"{label}: the '{RUBRIC_JOB_ID}' job condition must be exactly "
            f"{EXPECTED_CONDITION!r} (pull requests targeting {STAGING!r}); "
            f"got if: {condition!r}"
        )

    if _job_field_count(body, "timeout-minutes") != 1:
        problems.append(
            f"{label}: the '{RUBRIC_JOB_ID}' job must carry exactly one "
            "timeout-minutes ceiling"
        )
    timeout = _job_field(body, "timeout-minutes")
    if timeout != EXPECTED_TIMEOUT_MINUTES:
        problems.append(
            f"{label}: the '{RUBRIC_JOB_ID}' job must keep its "
            f"{EXPECTED_TIMEOUT_MINUTES}-minute ceiling; got {timeout!r}"
        )

    if _job_field(body, "runs-on") != EXPECTED_RUNNER:
        problems.append(
            f"{label}: the '{RUBRIC_JOB_ID}' job must run on {EXPECTED_RUNNER!r}; "
            f"got {_job_field(body, 'runs-on')!r}"
        )

    # `continue-on-error` anywhere in the job makes a red verify green.
    for line in body:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if "continue-on-error" in stripped:
            problems.append(
                f"{label}: the '{RUBRIC_JOB_ID}' job must not carry "
                f"continue-on-error: {stripped!r}"
            )

    steps = parse_steps(body)
    if len(steps) != 2:
        problems.append(
            f"{label}: the '{RUBRIC_JOB_ID}' job must carry exactly two steps - one "
            "pinned checkout of the candidate and one verify run; got "
            f"{len(steps)}: {[step.name for step in steps]}"
        )
        return _check_workflow_actions(jobs, problems, label)

    checkout, verify = steps

    checkout_uses = _strip_yaml_comment(checkout.fields.get("uses", ""))
    if checkout_uses != CHECKOUT_ACTION:
        problems.append(
            f"{label}: the first step must be the pinned checkout "
            f"{CHECKOUT_ACTION!r}; got {checkout_uses or '<no uses>'!r}"
        )
    if "run" in checkout.fields or "run" in checkout.blocks:
        problems.append(
            f"{label}: the checkout step must only check out; it must not also run "
            "a command"
        )
    declared_with = {
        key: _strip_yaml_comment(value) for key, value in checkout.with_.items()
    }
    if declared_with != dict(EXPECTED_CHECKOUT_WITH):
        problems.append(
            f"{label}: the checkout step must carry exactly "
            f"{dict(EXPECTED_CHECKOUT_WITH)!r} under with: - one checkout of the "
            "candidate, no credentials persisted, no second tree and no relocated "
            f"policy; got {declared_with!r}"
        )

    verify_uses = _strip_yaml_comment(verify.fields.get("uses", ""))
    if verify_uses:
        problems.append(
            f"{label}: the verify step must run a command rather than an action; got "
            f"uses: {verify_uses!r}"
        )
    executed = _executed_lines(verify.script())
    if executed != [EXPECTED_VERIFY_RUN]:
        problems.append(
            f"{label}: the verify step must execute exactly [{EXPECTED_VERIFY_RUN!r}] "
            f"and nothing else; got {executed!r}"
        )

    return _check_workflow_actions(jobs, problems, label)


def _check_workflow_actions(
    jobs: dict[str, list[str]], problems: list[str], label: str
) -> list[str]:
    """Refuse an unpinned action or a gate execution anywhere in the workflow.

    The workspace is shared by every job, and a step outside the judged job runs
    the same files: an action that is not pinned to a commit is unreviewed code in
    the same tree, and a gate executed anywhere in CI makes the records that CI
    verifies a restatement of what CI just did.
    """
    for job_id, job_body in jobs.items():
        for step in parse_steps(job_body):
            step_uses = _strip_yaml_comment(step.fields.get("uses", ""))
            if step_uses and not PINNED_ACTION_RE.match(step_uses):
                problems.append(
                    f"{label}: job {job_id!r} step {step.name!r} uses {step_uses!r}, "
                    "which is not an action pinned to a commit SHA"
                )
            for line in _executed_lines(step.script()):
                for token in GATE_EXECUTION_TOKENS:
                    if token in line:
                        problems.append(
                            f"{label}: job {job_id!r} step {step.name!r} executes a gate "
                            f"({token!r}); CI verifies committed records and runs no gate"
                        )
            if job_id != RUBRIC_JOB_ID:
                continue
            for token in PROVISIONING_TOKENS:
                if token in step_uses or token in step.script():
                    problems.append(
                        f"{label}: job {job_id!r} step {step.name!r} provisions a "
                        f"toolchain or uploads an artifact ({token!r}); the evidence "
                        "job verifies records and provisions nothing"
                    )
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


# --- self-test -----------------------------------------------------------------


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


CANONICAL_CHECKOUT_STEP = (
    "      - name: Checkout the candidate\n"
    f"        uses: {CHECKOUT_ACTION} # v7.0.1\n"
    "        with:\n"
    "          persist-credentials: false\n"
)
CANONICAL_VERIFY_STEP = (
    "      - name: Verify the recorded evidence for every gate and proof profile\n"
    f"        run: {EXPECTED_VERIFY_RUN}\n"
)


def _canonical_ci() -> str:
    """A workflow carrying exactly the reviewed plan, and nothing else."""
    parts = ["name: CI\n", "on:\n", "  pull_request:\n", "    types: [opened]\n", "jobs:\n"]
    for job_id in EXPECTED_JOB_IDS:
        if job_id == RUBRIC_JOB_ID:
            parts.append(
                f"  {RUBRIC_JOB_ID}:\n"
                f"    name: {EXPECTED_JOB_NAME}\n"
                f"    if: {EXPECTED_CONDITION}\n"
                f"    runs-on: {EXPECTED_RUNNER}\n"
                f"    timeout-minutes: {EXPECTED_TIMEOUT_MINUTES}\n"
                "    steps:\n" + CANONICAL_CHECKOUT_STEP + CANONICAL_VERIFY_STEP
            )
            continue
        parts.append(
            f"  {job_id}:\n"
            f"    name: {job_id}\n"
            f"    runs-on: {EXPECTED_RUNNER}\n"
            f"    timeout-minutes: {EXPECTED_TIMEOUT_MINUTES}\n"
            "    steps:\n"
            f"      - run: echo {job_id}\n"
        )
    return "".join(parts)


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
        (
            "registry substituted target",
            _registry_with([{"id": "rubric", "argv": ["make", "ts-test"]}]),
        ),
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
        (
            "Makefile duplicate target",
            f"rubric:\n\t@echo hi\n\nrubric:\n\t{EXPECTED_RECIPE}\n",
        ),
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

    # Every other job in the fixture carries the same runner and ceiling, so a
    # control about *this* job must be spelled inside this job: a mutation that
    # lands on the first match would prove something about another job and call it
    # a proof about the evidence job.
    rubric_start = canonical_ci.index(f"  {RUBRIC_JOB_ID}:\n")

    def mutate(needle: str, replacement: str) -> str:
        """The canonical workflow with one reviewed line inside the job replaced.

        A needle that no longer exists means the fixture drifted away from the
        plan, and a control proved on a missing needle proves nothing: it is a
        hard error, not a silent pass.
        """
        block = canonical_ci[rubric_start:]
        if needle not in block:
            raise SystemExit(
                f"self-test fixture needle not found in the {RUBRIC_JOB_ID} job: {needle!r}"
            )
        return canonical_ci[:rubric_start] + block.replace(needle, replacement, 1)

    def mutate_workflow(needle: str, replacement: str) -> str:
        """The canonical workflow with one line replaced anywhere in it."""
        if needle not in canonical_ci:
            raise SystemExit(f"self-test fixture needle not found: {needle!r}")
        return canonical_ci.replace(needle, replacement, 1)

    def hostile(label: str, fixture: str, reason: str) -> None:
        """Refuse a hostile workflow *for the named reason*, not for any reason."""
        nonlocal checks
        problems = check_ci(fixture)
        expect(label, problems, refused=True)
        if problems and not any(reason in problem for problem in problems):
            failures.append(
                f"{label}: refused, but no problem named {reason!r} (got {problems})"
            )

    def accepted(label: str, fixture: str) -> None:
        expect(label, check_ci(fixture), refused=False)

    expect("canonical ci", check_ci(canonical_ci), refused=False)

    # --- the evidence job's condition -------------------------------------
    # A condition that still *contains* the staging comparison while never being
    # true disables the only evidence-verifying job, and substring presence cannot
    # see that, so the guard compares the whole condition.
    hostile(
        "ci condition widened onto a release branch",
        mutate(
            f"    if: {EXPECTED_CONDITION}\n",
            "    if: " + EXPECTED_CONDITION + " || github.event.pull_request.base.ref == 'premain'\n",
        ),
        "condition must be exactly",
    )
    hostile(
        "ci condition gained an always-false conjunct",
        mutate(
            f"    if: {EXPECTED_CONDITION}\n",
            "    if: " + EXPECTED_CONDITION + " && github.repository == 'x/none'\n",
        ),
        "condition must be exactly",
    )
    hostile(
        "ci condition inverted its staging scope",
        mutate("base.ref == 'staging'", "base.ref != 'staging'"),
        "condition must be exactly",
    )
    hostile(
        "ci condition removed",
        mutate(f"    if: {EXPECTED_CONDITION}\n", ""),
        "exactly one condition",
    )
    hostile(
        "ci condition duplicated",
        mutate(
            f"    if: {EXPECTED_CONDITION}\n",
            f"    if: {EXPECTED_CONDITION}\n    if: {EXPECTED_CONDITION}\n",
        ),
        "exactly one condition",
    )

    # --- the reviewed identity and the ceiling ----------------------------
    hostile(
        "ci job renamed away from the required context",
        mutate(f"    name: {EXPECTED_JOB_NAME}\n", "    name: rubric\n"),
        "must be named 'Rubric evidence'",
    )
    hostile(
        "ci job ceiling raised",
        mutate(
            f"    timeout-minutes: {EXPECTED_TIMEOUT_MINUTES}\n",
            "    timeout-minutes: 30\n",
        ),
        "minute ceiling",
    )
    hostile(
        "ci job ceiling removed",
        mutate(f"    timeout-minutes: {EXPECTED_TIMEOUT_MINUTES}\n", ""),
        "exactly one timeout-minutes",
    )
    hostile(
        "ci job runs on an unknown runner",
        mutate(f"    runs-on: {EXPECTED_RUNNER}\n", "    runs-on: self-hosted\n"),
        "must run on 'ubuntu-latest'",
    )

    # --- verify-only, over one checkout -----------------------------------
    hostile(
        "ci job carries continue-on-error",
        mutate(
            CANONICAL_VERIFY_STEP,
            CANONICAL_VERIFY_STEP.rstrip("\n") + "\n        continue-on-error: true\n",
        ),
        "continue-on-error",
    )
    hostile(
        "ci checkout moved to a tag",
        mutate(f"{CHECKOUT_ACTION} # v7.0.1", "actions/checkout@v7.0.1"),
        "pinned checkout",
    )
    hostile(
        "ci checkout moved to a branch",
        mutate(f"{CHECKOUT_ACTION} # v7.0.1", "actions/checkout@main"),
        "not an action pinned to a commit SHA",
    )
    hostile(
        "ci checkout persisted credentials",
        mutate("          persist-credentials: false\n", "          persist-credentials: true\n"),
        "persist-credentials",
    )
    hostile(
        "ci checkout dropped persist-credentials",
        mutate(CANONICAL_CHECKOUT_STEP, "      - name: Checkout the candidate\n        uses: "
               f"{CHECKOUT_ACTION} # v7.0.1\n"),
        "must carry exactly",
    )
    hostile(
        "ci second checkout restored the split-root lane",
        mutate(
            CANONICAL_VERIFY_STEP,
            "      - name: Checkout trusted evidence policy\n"
            f"        uses: {CHECKOUT_ACTION} # v7.0.1\n"
            "        with:\n"
            "          ref: refs/heads/staging\n"
            "          path: .trusted-verifier-policy\n" + CANONICAL_VERIFY_STEP,
        ),
        "exactly two steps",
    )
    hostile(
        "ci checkout named a second tree",
        mutate(
            "          persist-credentials: false\n",
            "          persist-credentials: false\n          path: .trusted-verifier-policy\n",
        ),
        "no second tree",
    )
    hostile(
        "ci checkout named a protected ref",
        mutate(
            "          persist-credentials: false\n",
            "          persist-credentials: false\n          ref: refs/heads/staging\n",
        ),
        "no second tree",
    )
    hostile(
        "ci verify step executed the gate wrapper",
        mutate(CANONICAL_VERIFY_STEP, CANONICAL_VERIFY_STEP.replace(EXPECTED_VERIFY_RUN, "make rubric")),
        "must execute exactly",
    )
    hostile(
        "ci verify step ran the gate verifier",
        mutate(
            CANONICAL_VERIFY_STEP,
            CANONICAL_VERIFY_STEP.replace(
                EXPECTED_VERIFY_RUN,
                "bash scripts/evidence/verify-gate.sh --gate rubric --profile default",
            ),
        ),
        "must execute exactly",
    )
    hostile(
        "ci verify step appended a command",
        mutate(
            CANONICAL_VERIFY_STEP,
            "      - name: Verify the recorded evidence for every gate and proof profile\n"
            "        run: |\n"
            f"          {EXPECTED_VERIFY_RUN}\n"
            "          bash scripts/evidence/collect-all.sh --force\n",
        ),
        "must execute exactly",
    )
    hostile(
        "ci verify step ran nothing",
        mutate(
            CANONICAL_VERIFY_STEP,
            "      - name: Verify the recorded evidence for every gate and proof profile\n"
            "        run: |\n"
            f"          # {EXPECTED_VERIFY_RUN}\n",
        ),
        "must execute exactly",
    )
    hostile(
        "ci verify step became an action",
        mutate(
            CANONICAL_VERIFY_STEP,
            "      - name: Verify the recorded evidence for every gate and proof profile\n"
            f"        uses: {CHECKOUT_ACTION} # v7.0.1\n",
        ),
        "must run a command rather than an action",
    )

    # --- the shape of the workflow around it ------------------------------
    hostile(
        "ci regained an attestation job",
        mutate_workflow(
            "jobs:\n",
            "jobs:\n"
            "  attestation:\n"
            "    name: attestation\n"
            f"    runs-on: {EXPECTED_RUNNER}\n"
            "    steps:\n"
            "      - run: echo attestation\n",
        ),
        "unexpected job 'attestation'",
    )
    hostile(
        "ci regained a pull_request_target trigger",
        mutate_workflow(
            "on:\n  pull_request:\n",
            "on:\n  pull_request_target:\n    types: [opened]\n  pull_request:\n",
        ),
        "must not carry 'pull_request_target'",
    )
    hostile(
        "ci executed a gate in another job",
        mutate_workflow("      - run: echo version-alignment\n", "      - run: make rubric\n"),
        "executes a gate",
    )
    hostile(
        "ci gained an unpinned action in another job",
        mutate_workflow(
            "      - run: echo version-alignment\n", "      - uses: actions/setup-node@v4\n"
        ),
        "not an action pinned to a commit SHA",
    )
    hostile(
        "ci evidence job provisioned a toolchain",
        mutate(
            CANONICAL_VERIFY_STEP,
            CANONICAL_VERIFY_STEP
            + "      - uses: actions/setup-node@3d3c42e5aac5ba805825da76410c181273ba90b1\n",
        ),
        "exactly two steps",
    )

    # --- what must still be accepted -------------------------------------
    # The plan is one command, not one flat script: a `run:` block whose only
    # executed line is the verify run is the same plan, and a comment naming the
    # things this workflow deliberately does not do is not a use of them.
    accepted(
        "ci verify step as a run block with a leading comment",
        mutate(
            CANONICAL_VERIFY_STEP,
            "      - name: Verify the recorded evidence for every gate and proof profile\n"
            "        run: |\n"
            "          # CI verifies committed records and executes no gate.\n"
            f"          {EXPECTED_VERIFY_RUN}\n",
        ),
    )
    accepted(
        "ci comment naming the removed trigger and the gate wrapper",
        mutate_workflow(
            "jobs:\n",
            "jobs:\n"
            "  # There is no pull_request_target trigger here, and CI never runs\n"
            "  # make rubric: the rubric is executed locally and its record committed.\n",
        ),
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
        "rubric-contract: PASS (rubric argv, recipe, evidence-job name, condition, "
        "ceiling and verify-only pin, and one pinned candidate checkout)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
