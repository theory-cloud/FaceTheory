#!/usr/bin/env bash
set -euo pipefail

# REL guard: every generated release pull request has an automatic dispatch path
# for every required context of its base branch, bound to the pull request head.
#
# The failure this prevents is a release lane that looks wired but cannot gate
# itself. release-please creates its pull requests with the built-in
# `GITHUB_TOKEN`, and GitHub starts no `pull_request` workflow for events that
# token causes, so a required context never reports. Closing and reopening the
# pull request, or a human dispatching the workflow by hand, used to be the only
# repairs. Dispatch alone is also not enough: a required status check counts only
# for a run from an eligible event, so the lane pairs the dispatch with the
# code-owner review the release ruleset already requires. The declaration in
# `.github/release-lane.json` names, per base branch, the required contexts and
# the workflow that reports each one; this guard proves that:
#
#   1. every workflow that creates a generated release pull request declares the
#      permission to create pull requests and to dispatch workflows;
#   2. it invokes scripts/sync-release-pr-checks.sh for the exact head branch the
#      declaration names;
#   3. each required context is a job id in a workflow that has a
#      workflow_dispatch path taking the pull request number and binding the run
#      to that pull request's head, so a run can never certify a different tree;
#   4. each required context also has an eligible-event path for that base: the
#      code-owner review of the pull request starts the same workflow on the
#      reviewed head (`pull_request_review: [submitted]`), and the reporting job
#      carries no `if:` that could skip it. The `jobs:` map is resolved as YAML
#      rather than scanned as lines, so a condition spelled at a deeper
#      indentation, under a quoted key, in a block scalar or inside an inline
#      flow mapping is read too, and every job the reporting job reaches through
#      its transitive `needs` is judged as well: a condition on one of those
#      skips the reporting job just as surely, and a skipped job reports no
#      context, so skip-never-green holds across the whole closure. A dispatched
#      run never satisfies a required status check, so without this path the lane
#      would look green and gate nothing;
#   5. no workflow reintroduces a release-please token fallback: the lane runs on
#      the built-in token only.
#
# The self-test proves the guard is not vacuous: it mutates copies of the real
# workflows and declaration and requires each mutation to fail.
#
# Usage: bash scripts/verify-release-pr-check-lane.sh [--self-test] [--root DIR]

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
self_test=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --self-test)
      self_test=true
      shift
      ;;
    --root)
      [[ $# -ge 2 ]] || { echo "release-pr-check-lane: FAIL (--root requires a value)" >&2; exit 2; }
      root="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'USAGE'
Usage: bash scripts/verify-release-pr-check-lane.sh [--self-test] [--root DIR]

Fails when a generated release pull request has no head-bound dispatch path for
one of its base branch's required contexts. --self-test additionally proves the
guard rejects hostile shapes.
USAGE
      exit 0
      ;;
    *)
      echo "release-pr-check-lane: FAIL (unknown argument: $1)" >&2
      exit 2
      ;;
  esac
done

failures=0
report() {
  echo "release-pr-check-lane: $1" >&2
  failures=$((failures + 1))
}

# A required status check counts only for a run from push, pull_request,
# pull_request_review, pull_request_target, deployment or deployment_status. A
# generated release pull request produces exactly one eligible run: the
# code-owner review its release ruleset already requires. The reporting workflow
# must therefore run on that event for the reviewed base, and the reporting job
# must not carry an `if:` that can skip it -- a skipped job reports no context.
eligible_event_checks() {
  local verifier_workflow="$1"
  local base="$2"
  local context="$3"
  local job="$4"
  local path="${workflows}/${verifier_workflow}"
  local output
  local status=0
  output="$(python3 - "${path}" "${base}" "${context}" "${job}" <<'PY' 2>&1
from __future__ import annotations

import re
import sys
from pathlib import Path

path = Path(sys.argv[1])
base = sys.argv[2]
context = sys.argv[3]
job = sys.argv[4]
text = path.read_text(encoding="utf-8")
lines = text.splitlines()
problems: list[str] = []


def fail(message: str) -> None:
    problems.append(f"{path.name} {message}")


REVIEW_ACTIVITIES = {"submitted", "edited", "dismissed"}
REVIEW_EVENT_NAMES = ("pull_request_review", "pull_request_review_comment")


BLOCK_SCALAR_MARKS = "|>"
# A job id is a two-space key of `jobs:`, so a job's own keys sit at four spaces.
# That is what the messages below call the file's convention; the judgement
# itself is structural and does not depend on it.
JOB_KEY_INDENTATION = 4
# The review activity a job-level condition may name, and the ones that make a
# required context skip rather than report. `approved` is in this set because the
# head rule has to run for *every* submitted review: a context that only reports
# on approval leaves a stale green behind when the approval is later dismissed.
REVIEW_STATES = ("approved", "changes_requested", "dismissed", "commented", "pending")
PAYLOAD_CONJUNCT = re.compile(r"github\.event\.(?:review|pull_request)\.[A-Za-z_.]+")


# A job-level condition is not a line that happens to start with `if:` at four
# spaces: it is a key of the job's mapping, and YAML lets that mapping be written
# at any consistent indentation, as an inline flow mapping, with a quoted key, or
# with the expression in a block scalar. A line reader sees none of those, so it
# certified jobs that GitHub skips -- and a skipped job reports no context. The
# reader below resolves the workflow's structure instead, with no dependency
# beyond the standard library: block mappings at any consistent indentation, block
# sequences, flow mappings and sequences (including across lines), quoted keys,
# comments, and block scalars.
class ReaderError(Exception):
    """A shape this reader cannot resolve.

    A shape it cannot read is a shape it refuses: a job whose mapping cannot be
    resolved is a job whose condition cannot be proved absent, and a condition
    that cannot be proved absent is a run that can be skipped in silence.
    """


class YMap:
    """A YAML mapping, and the shape it was written in.

    `style` is `block` or `flow`; `indent` is the column a block mapping's keys
    start at. Every occurrence of a key is kept, so a job that spells a key twice
    is judged on both readings rather than the last one only.
    """

    def __init__(self, style: str, indent: int) -> None:
        self.style = style
        self.indent = indent
        self.entries: list[tuple[str, object]] = []

    def add(self, key: str, value: object) -> None:
        self.entries.append((key, value))

    def all(self, key: str) -> list[object]:
        return [value for name, value in self.entries if name == key]

    def keys(self) -> list[str]:
        return [name for name, _value in self.entries]

    def last(self, key: str) -> object:
        found = self.all(key)
        return found[-1] if found else None


class YSeq:
    """A YAML sequence: a block `- item` list, or an inline `[a, b]` list."""

    def __init__(self, style: str) -> None:
        self.style = style
        self.items: list[object] = []


def strip_comment(text: str) -> str:
    """Drop a trailing `#` comment, respecting quoted scalars."""
    quote = ""
    index = 0
    while index < len(text):
        char = text[index]
        if quote:
            if char == quote:
                quote = ""
            index += 1
            continue
        if char in "\"'":
            quote = char
        elif char == "#" and (index == 0 or text[index - 1] in " \t"):
            return text[:index].rstrip()
        index += 1
    return text.rstrip()


def unquote(text: str) -> str:
    """The scalar a quoted key or value holds."""
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        body = text[1:-1]
        if text[0] == "'":
            return body.replace("''", "'")
        return body.replace('\\"', '"').replace("\\\\", "\\")
    return text


def split_key(text: str) -> tuple[str, str] | None:
    """`key: rest`, or None when this line is not a mapping entry."""
    depth = 0
    quote = ""
    index = 0
    while index < len(text):
        char = text[index]
        if quote:
            if char == quote:
                quote = ""
            index += 1
            continue
        if char in "\"'":
            quote = char
            index += 1
            continue
        if char in "{[":
            depth += 1
        elif char in "}]":
            depth -= 1
        elif char == ":" and depth == 0:
            # A key separator is a colon followed by a space or the line end;
            # `if :` is the same key to YAML, so the key is stripped.
            if text[index + 1 : index + 2] in ("", " ", "\t"):
                return unquote(text[:index].strip()), text[index + 1 :]
        index += 1
    return None


class FlowReader:
    """A reader for one flow collection, accumulated across its lines."""

    def __init__(self, text: str, where: str) -> None:
        self.text = text
        self.pos = 0
        self.where = where

    def read(self) -> object:
        value = self.value()
        self.skip_space()
        if self.pos != len(self.text):
            raise ReaderError(f"trailing text after a flow value ({self.where})")
        return value

    def skip_space(self) -> None:
        while self.pos < len(self.text) and self.text[self.pos] in " \t":
            self.pos += 1

    def value(self) -> object:
        self.skip_space()
        if self.pos >= len(self.text):
            return ""
        char = self.text[self.pos]
        if char == "{":
            return self.mapping()
        if char == "[":
            return self.sequence()
        if char in "\"'":
            return self.quoted()
        return self.plain()

    def key(self) -> str:
        self.skip_space()
        if self.pos >= len(self.text):
            raise ReaderError(f"a flow mapping ends without a key ({self.where})")
        if self.text[self.pos] in "\"'":
            return self.quoted()
        start = self.pos
        while self.pos < len(self.text) and self.text[self.pos] not in ":,}":
            self.pos += 1
        return self.text[start : self.pos].strip()

    def plain(self) -> str:
        start = self.pos
        while self.pos < len(self.text):
            char = self.text[self.pos]
            if char in ",}]":
                break
            if char == ":" and self.text[self.pos + 1 : self.pos + 2] in ("", " ", "\t"):
                break
            if char == "#" and self.pos > start and self.text[self.pos - 1] in " \t":
                break
            self.pos += 1
        return strip_comment(self.text[start : self.pos]).strip()

    def quoted(self) -> str:
        quote = self.text[self.pos]
        self.pos += 1
        collected: list[str] = []
        while self.pos < len(self.text):
            char = self.text[self.pos]
            if quote == "'" and char == "'":
                if self.text[self.pos + 1 : self.pos + 2] == "'":
                    collected.append("'")
                    self.pos += 2
                    continue
                self.pos += 1
                return "".join(collected)
            if quote == '"' and char == "\\":
                collected.append(self.text[self.pos + 1 : self.pos + 2])
                self.pos += 2
                continue
            if quote == '"' and char == '"':
                self.pos += 1
                return "".join(collected)
            collected.append(char)
            self.pos += 1
        raise ReaderError(f"an unterminated quoted scalar ({self.where})")

    def mapping(self) -> YMap:
        self.pos += 1
        node = YMap("flow", -1)
        while True:
            self.skip_space()
            if self.pos < len(self.text) and self.text[self.pos] == "}":
                self.pos += 1
                return node
            name = self.key()
            self.skip_space()
            value: object = ""
            if self.pos < len(self.text) and self.text[self.pos] == ":":
                self.pos += 1
                value = self.value()
            node.add(name, value)
            self.skip_space()
            if self.pos >= len(self.text):
                raise ReaderError(f"a flow mapping is not closed ({self.where})")
            char = self.text[self.pos]
            if char == ",":
                self.pos += 1
                continue
            if char == "}":
                self.pos += 1
                return node
            raise ReaderError(f"a flow mapping holds unexpected text ({self.where})")

    def sequence(self) -> YSeq:
        self.pos += 1
        node = YSeq("flow")
        while True:
            self.skip_space()
            if self.pos < len(self.text) and self.text[self.pos] == "]":
                self.pos += 1
                return node
            node.items.append(self.value())
            self.skip_space()
            if self.pos >= len(self.text):
                raise ReaderError(f"a flow sequence is not closed ({self.where})")
            char = self.text[self.pos]
            if char == ",":
                self.pos += 1
                continue
            if char == "]":
                self.pos += 1
                return node
            raise ReaderError(f"a flow sequence holds unexpected text ({self.where})")


def flow_complete(text: str) -> bool:
    """Whether a flow collection has closed, counting brackets outside quotes."""
    depth = 0
    quote = ""
    index = 0
    while index < len(text):
        char = text[index]
        if quote:
            if quote == '"' and char == "\\":
                index += 2
                continue
            if char == quote:
                if quote == "'" and text[index + 1 : index + 2] == "'":
                    index += 2
                    continue
                quote = ""
            index += 1
            continue
        if char in "\"'":
            quote = char
        elif char in "{[":
            depth += 1
        elif char in "}]":
            depth -= 1
        index += 1
    return quote == "" and depth <= 0


class YamlReader:
    """A structural reader for the workflow's YAML, over its lines.

    This is not a YAML implementation: it reads exactly the shapes a GitHub
    workflow uses, and raises ReaderError on anything else, so an unreadable job
    is refused rather than skipped.
    """

    def __init__(self, text: str) -> None:
        self.lines = text.splitlines()
        self.pos = 0

    def read(self) -> object:
        head = self.peek()
        if head is None:
            raise ReaderError("the file holds no YAML content")
        return self.block(head[1])

    def peek(self) -> tuple[int, int, str] | None:
        """The next line that is not blank and not a whole-line comment."""
        index = self.pos
        while index < len(self.lines):
            stripped = self.lines[index].strip()
            if stripped and not stripped.startswith("#"):
                line = self.lines[index]
                column = len(line) - len(line.lstrip(" "))
                return index, column, line[column:].rstrip()
            index += 1
        return None

    def block(self, column: int) -> object:
        head = self.peek()
        if head is None:
            return ""
        index, col, text = head
        if text[0] in "{[":
            self.pos = index + 1
            return self.flow(text, column, index)
        if text == "-" or text.startswith("- "):
            return self.sequence(col)
        if split_key(text) is None:
            return self.plain_block(col)
        return self.mapping(col)

    def mapping(self, column: int, first: str | None = None, index: int | None = None) -> YMap:
        """The mapping whose keys start at `column`, at any indentation."""
        node = YMap("block", column)
        if first is not None:
            pair = split_key(first)
            if pair is None:
                raise ReaderError(f"no key separator on line {(index or 0) + 1}")
            node.add(pair[0], self.value(pair[1], column, index or 0))
        while True:
            head = self.peek()
            if head is None:
                return node
            index, col, text = head
            if col < column:
                return node
            if col > column:
                # Keys of one mapping share one indentation. A line that is
                # deeper than them is either something this reader cannot place
                # or a mapping YAML itself would reject, and neither may be
                # read as "this job carries no condition".
                raise ReaderError(f"unexpected indentation at line {index + 1}")
            if text == "-" or text.startswith("- "):
                return node
            pair = split_key(text)
            if pair is None:
                raise ReaderError(f"no key separator at line {index + 1}")
            self.pos = index + 1
            node.add(pair[0], self.value(pair[1], column, index))

    def sequence(self, column: int) -> YSeq:
        node = YSeq("block")
        while True:
            head = self.peek()
            if head is None:
                return node
            index, col, text = head
            if col != column or not (text == "-" or text.startswith("- ")):
                return node
            rest = text[1:]
            content = rest.lstrip(" ")
            if not content:
                self.pos = index + 1
                child = self.peek()
                if child is None or child[1] <= column:
                    node.items.append("")
                    continue
                node.items.append(self.block(child[1]))
                continue
            item_column = column + (len(text) - len(content))
            self.pos = index + 1
            if content[0] in "{[":
                node.items.append(self.flow(content, column, index))
                continue
            if content[0] in BLOCK_SCALAR_MARKS:
                node.items.append(self.block_scalar(column))
                continue
            pair = split_key(content)
            if pair is not None:
                # A mapping that starts on the `-` line and continues under it:
                # its keys share the column the first key starts at.
                node.items.append(self.mapping(item_column, content, index))
                continue
            node.items.append(self.scalar(content))

    def value(self, rest: str, column: int, index: int) -> object:
        text = rest.strip()
        # An anchor or tag token is not the value: `key: &anchor` still takes the
        # block written under it, so the token is dropped and the rest is read.
        while text[:1] in ("&", "!"):
            token = text.split(None, 1)
            text = token[1].strip() if len(token) > 1 else ""
        if text == "":
            head = self.peek()
            if head is None or head[1] <= column:
                return ""
            return self.block(head[1])
        if text[0] in BLOCK_SCALAR_MARKS:
            return self.block_scalar(column)
        if text[0] in "{[":
            return self.flow(text, column, index)
        return self.scalar(text)

    def scalar(self, text: str) -> str:
        return unquote(strip_comment(text).strip())

    def plain_block(self, column: int) -> str:
        """A plain scalar written over several lines at one indentation."""
        collected: list[str] = []
        while True:
            head = self.peek()
            if head is None or head[1] != column:
                break
            index, _col, text = head
            self.pos = index + 1
            collected.append(strip_comment(text).strip())
        return " ".join(part for part in collected if part)

    def block_scalar(self, column: int) -> str:
        """A `|` or `>` scalar: one expression, read in full as one value.

        Its body is taken verbatim, so a brace, a colon or a `#` inside a shell
        script is script text and not YAML.
        """
        collected: list[str] = []
        index = self.pos
        while index < len(self.lines):
            line = self.lines[index]
            if not line.strip():
                collected.append("")
                index += 1
                continue
            line_column = len(line) - len(line.lstrip(" "))
            if line_column <= column:
                break
            collected.append(line.strip())
            index += 1
        self.pos = index
        while collected and collected[-1] == "":
            collected.pop()
        return " ".join(part for part in collected if part)

    def flow(self, text: str, column: int, index: int) -> object:
        """An inline flow collection, followed across as many lines as it spans."""
        collected = strip_comment(text)
        while not flow_complete(collected):
            head = self.peek()
            if head is None:
                raise ReaderError(f"an unterminated flow value starts at line {index + 1}")
            self.pos = head[0] + 1
            collected = collected + " " + strip_comment(head[2])
        return FlowReader(collected, f"line {index + 1}").read()


def job_conditions(node: YMap, job_id: str) -> list[str]:
    """Every job-level `if:` on a resolved job mapping, under any spelling.

    The mapping is the job as YAML resolves it, so `if :`, a quoted key, a block
    scalar, a key indented deeper than the file's convention and a condition
    inside an inline flow mapping are all the same key and are all read here.
    """
    # A merge key pulls another mapping into this one. The merged keys are not
    # written here, so a condition among them cannot be read -- and a shape this
    # reader cannot read is refused rather than skipped.
    if node.all("<<"):
        fail(
            f"job {job_id} merges another mapping into itself with `<<`, so a job-level "
            "condition it hides there cannot be proved absent"
        )
    found: list[str] = []
    for value in node.all("if"):
        if isinstance(value, str):
            found.append(value.strip())
            continue
        fail(
            f"job {job_id} carries a job-level condition this reader cannot resolve to an "
            "expression, so it cannot be proved not to skip the job"
        )
    return found


def condition_location(node: YMap) -> str:
    """How the condition was written, so the refusal names the shape as well."""
    if node.style == "flow":
        return ", declared inline in a flow mapping"
    if node.indent != JOB_KEY_INDENTATION:
        return f", declared at {node.indent}-space indentation"
    return ""


def needs_names(node: YMap, job_id: str) -> list[str]:
    """The jobs this job waits for: a scalar, a flow list or a block list."""
    names: list[str] = []
    for value in node.all("needs"):
        if isinstance(value, str):
            if not value.strip():
                continue
            if value.strip().startswith("${{"):
                fail(
                    f"job {job_id} takes its needs from an expression, so the jobs it waits for, "
                    "and any condition on them, cannot be resolved"
                )
                continue
            names.append(value.strip())
            continue
        if isinstance(value, YSeq):
            for item in value.items:
                if not isinstance(item, str) or not item.strip():
                    fail(f"job {job_id} lists a need this reader cannot resolve to a job id")
                    continue
                names.append(item.strip())
            continue
        fail(f"job {job_id} declares its needs in a shape this reader cannot resolve")
    return names


def judge_job_conditions(wf_jobs: YMap) -> None:
    """Judge the reporting job and every job its transitive `needs` reaches.

    A condition on the reporting job skips it outright. A condition on a job it
    needs skips that job, which skips the reporting job, which reports nothing --
    so skip-never-green holds through the whole closure, not only at the job that
    happens to carry the context's name.
    """
    # A duplicate key is not a workflow GitHub will run: the file fails to parse,
    # so no job reports at all. That is a refusal, not a pass.
    names = wf_jobs.keys()
    duplicates = [name for name in dict.fromkeys(names) if names.count(name) > 1]
    if duplicates:
        fail(
            "declares a job more than once ("
            + ", ".join(duplicates)
            + "); a duplicate key is not a workflow GitHub runs, so this context would never report"
        )
        return
    if wf_jobs.all("<<"):
        fail(
            "merges another mapping into its jobs: with `<<`, so the jobs it hides there, and "
            "any condition on them, cannot be resolved"
        )
    unresolved = [name for name, value in wf_jobs.entries if not isinstance(value, YMap)]
    if unresolved:
        fail(
            "declares jobs this reader cannot resolve to a mapping ("
            + ", ".join(dict.fromkeys(unresolved))
            + "), so a job-level condition on them cannot be proved absent"
        )
    reported = wf_jobs.all(job)
    if not reported:
        fail(f"has no job {job!r} under jobs:, so no job-level condition on it can be judged")
        return
    reporting = reported[-1]
    if not isinstance(reporting, YMap):
        fail(f"job {job} is not a mapping this reader can resolve, so its conditions cannot be judged")
        return

    # The job that carries the context name.
    for condition in job_conditions(reporting, job):
        reasons = review_condition_errors(condition)
        if reasons:
            fail(
                f"job {job} carries a job-level condition `{condition}`"
                + condition_location(reporting)
                + ", which can exclude pull_request_review: "
                + "; ".join(reasons)
                + f", so the code-owner review would never report {context}"
            )

    # Every job the reporting job waits for, directly or through another job.
    pending: list[tuple[str, ...]] = [(job,)]
    seen = {job}
    while pending:
        chain_so_far = pending.pop(0)
        reached = wf_jobs.all(chain_so_far[-1])
        node = reached[-1] if reached else None
        if not isinstance(node, YMap):
            continue
        for dependency in needs_names(node, chain_so_far[-1]):
            if dependency not in wf_jobs.keys():
                fail(
                    f"job {chain_so_far[-1]} needs {dependency!r}, which is not a job in this "
                    "workflow, so the conditions that dependency could carry cannot be resolved"
                )
                continue
            if dependency in seen:
                continue
            seen.add(dependency)
            chain = chain_so_far + (dependency,)
            needed = wf_jobs.all(dependency)[-1]
            if not isinstance(needed, YMap):
                continue
            for condition in job_conditions(needed, dependency):
                reasons = review_condition_errors(condition)
                if not reasons:
                    continue
                fail(
                    f"job {job} needs {' -> '.join(chain[1:])}, and job {dependency} carries a "
                    f"job-level condition `{condition}`"
                    + condition_location(needed)
                    + ", which can exclude pull_request_review: "
                    + "; ".join(reasons)
                    + f"; a skipped dependency skips {job} too, so the code-owner review would "
                    f"never report {context}"
                )
            pending.append(chain)


def review_condition_errors(raw: str) -> list[str]:
    """Why this job-level condition is not the approved one, term by term.

    The approved plan for the promoting job carries no job-level condition at
    all: the lane decision inside the job is what scopes a run, and the job always
    reports. A condition can therefore only take work away, so each reading of it
    is refused - and the specific defect is named first, so the refusal is about
    the term that broke it rather than about the presence of a condition.
    """
    expression = raw.strip()
    if expression.startswith("${{") and expression.endswith("}}"):
        expression = expression[3:-2].strip()
    if not expression:
        return ["it is empty"]
    errors: list[str] = []
    states = re.findall(r"['\"](?P<state>" + "|".join(REVIEW_STATES) + r")['\"]", expression)
    if PAYLOAD_CONJUNCT.search(expression) and states:
        errors.append(
            "it narrows the code-owner activity set to "
            + ", ".join(sorted(set(states)))
            + ", so a submitted review that is later dismissed, or one that asks for "
            "changes, would leave this context reported or never reported at all"
        )
    if "!" in expression:
        errors.append("it negates a term")
    if re.search(r"(?<![A-Za-z0-9_-])(false|0)(?![A-Za-z0-9_-])", expression):
        errors.append("it carries a constant-false term")
    named_review = [name for name in REVIEW_EVENT_NAMES if name in expression]
    if not errors:
        if named_review:
            errors.append(
                "it is still a condition on the review event, and the approved plan carries "
                "none: the base-branch decision inside the job is what scopes a run"
            )
        else:
            errors.append(
                "a job-level condition is not part of the approved plan; it can only take "
                "work away from a job that must always report this context"
            )
    return errors


def event_block(name: str) -> list[str] | None:
    for index, line in enumerate(lines):
        if line.rstrip() == f"  {name}:":
            block: list[str] = []
            for candidate in lines[index + 1 :]:
                if candidate.strip() == "":
                    continue
                if not candidate.startswith("    "):
                    break
                block.append(candidate)
            return block
    return None


def values(block: list[str], key: str) -> list[str] | None:
    """The list under `key`, from an inline `[...]` or a block `- item` list."""
    for index, line in enumerate(block):
        match = re.match(rf"^    {re.escape(key)}:[ \t]*(.*)$", line)
        if match is None:
            continue
        inline = match.group(1).strip()
        if inline.startswith("[") and inline.endswith("]"):
            return [item.strip().strip("'\"") for item in inline[1:-1].split(",") if item.strip()]
        collected = []
        for candidate in block[index + 1 :]:
            item = re.match(r"^      -[ \t]+(.+?)[ \t]*$", candidate)
            if item is None:
                break
            collected.append(item.group(1).strip().strip("'\""))
        return collected
    return None


def block_under(heading: str) -> list[str] | None:
    """Return the lines under a two-space YAML key, blanks included.

    A blank line is part of a block (`run: |` bodies contain them), so the
    reader skips blanks instead of ending there; the previous inline scans
    stopped at the first one and could not see a job-level `if:` below it.
    """
    for index, line in enumerate(lines):
        if line.rstrip() != heading:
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


review = event_block("pull_request_review")
if review is None:
    fail(
        "has no pull_request_review trigger, so the code-owner review of a generated "
        f"release pull request cannot make {context} a required check"
    )
else:
    types = values(review, "types")
    if not types or "submitted" not in types:
        fail("does not subscribe its pull_request_review trigger to the submitted activity")
    # GitHub delivers exactly these activities for pull_request_review. A type
    # GitHub never emits is not a narrower subscription: it is an unsupported
    # filter that silently changes nothing, so a workflow gated "on approved" is
    # gated on `submitted` in practice while reading as something else.
    unsupported = [value for value in types if value not in REVIEW_ACTIVITIES]
    if unsupported:
        fail(
            "declares pull_request_review activities GitHub never delivers "
            f"({unsupported}); supported activities are {sorted(REVIEW_ACTIVITIES)}"
        )
    # `branches:` on pull_request_review is documentary: GitHub applies branch
    # filters to `pull_request`, not to this event, so a submitted review on any
    # pull request starts the workflow. The binding decision is the in-job lane
    # step, so that is what is required here. When the workflow does carry the
    # list, it must still name this base, because the two statements must agree.
    branches = values(review, "branches")
    if branches is not None and base not in branches:
        fail(
            f"documents its pull_request_review scope as {branches}, which omits this base "
            f"{base!r}; the documentary list and the served base must agree"
        )

# The event cannot be branch-filtered, so the workflow must decide the lane in
# the job and gate every check behind that decision. Without this, a submitted
# review on a staging pull request would run release checks against a
# non-release base -- or, worse, a "clean no-op" arm could be read as a pass.
lane_decision = block_under(f"  {job}:")
if lane_decision is None:
    fail(f"has no job {job!r} to carry the lane decision")
else:
    lane_body = "\n".join(lane_decision)
    if "steps.lane.outputs.release_lane" not in lane_body:
        fail(
            "does not gate its checks on a lane decision for the base branch, which is the "
            "only scoping a pull_request_review trigger supports"
        )
    if 'case "${EVENT_NAME}" in' not in lane_body:
        fail("does not read the event name when deciding the lane")

# The jobs map is resolved, not scanned. A job-level condition is judged by its
# parsed terms, and on the job that carries this context's name it is not the
# only place a condition can hide: `if:` may be spelled `if :`, quoted, written as
# a block scalar, indented deeper than the file's convention, or placed inside an
# inline flow mapping, and the reporting job may also simply wait on a job that
# carries one. Naming the event is not enough either: `!=` on the event, a
# `false &&` conjunct and a payload conjunct that narrows the activity set all
# name or hide the review event while excluding it. Every one of those used to
# pass this guard.
try:
    document = YamlReader(text).read()
    if not isinstance(document, YMap):
        fail("is not a YAML mapping at the top level, so no job-level condition can be judged absent")
        document = None
except ReaderError as exc:
    fail(
        f"cannot be resolved as YAML ({exc}), so no job-level condition on its jobs can be "
        "proved absent"
    )
    document = None

if isinstance(document, YMap):
    declared = document.all("jobs")
    resolved = [value for value in declared if isinstance(value, YMap)]
    if not resolved:
        fail(
            "has no jobs: mapping this reader can resolve, so no job-level condition on the "
            "reporting job can be proved absent"
        )
    elif len(resolved) != len(declared):
        fail(
            "declares jobs: in a shape this reader cannot resolve as a mapping, so no "
            "job-level condition on the reporting job can be proved absent"
        )
    # Every reading is judged. A workflow that declares `jobs:` twice is not a
    # workflow GitHub runs at all, and reading only the last one would certify a
    # pull request on a job that never reports.
    for wf_jobs in resolved:
        judge_job_conditions(wf_jobs)

for problem in problems:
    print(problem)
if problems:
    raise SystemExit(1)
PY
)" || status=$?
  if (( status != 0 )); then
    while IFS= read -r line; do
      [[ -n "${line}" ]] && report "${line}"
    done <<<"${output}"
  fi
}

config="${root}/.github/release-lane.json"
workflows="${root}/.github/workflows"

if [[ ! -f "${config}" ]]; then
  echo "release-pr-check-lane: FAIL (missing ${config})" >&2
  exit 1
fi

# Emit one line per (head, base, context, workflow, job) and one per producer.
# The parsing lives in one place so the guard and the lane script cannot read the
# declaration differently.
plan="$(python3 - "${config}" <<'PY'
import json
import sys

try:
    data = json.loads(open(sys.argv[1], encoding="utf-8").read())
except json.JSONDecodeError as exc:
    print(f"release-pr-check-lane: FAIL (declaration is not JSON: {exc})", file=sys.stderr)
    raise SystemExit(1)

if data.get("schemaVersion") != 1:
    print("release-pr-check-lane: FAIL (declaration schemaVersion must be 1)", file=sys.stderr)
    raise SystemExit(1)

contexts = data.get("requiredContexts") or {}
producers = data.get("generatedReleasePullRequests") or []
if not producers:
    print("release-pr-check-lane: FAIL (declaration names no generated release pull request)", file=sys.stderr)
    raise SystemExit(1)

for entry in producers:
    head = str(entry.get("head") or "")
    base = str(entry.get("base") or "")
    workflow = str(entry.get("workflow") or "")
    if not head or not base or not workflow:
        print("release-pr-check-lane: FAIL (a producer entry is missing head, base or workflow)", file=sys.stderr)
        raise SystemExit(1)
    print(f"producer\t{head}\t{base}\t{workflow}")
    required = [item for item in contexts.get(base) or [] if item.get("context")]
    if not required:
        print(
            f"release-pr-check-lane: FAIL ({base} declares no required context, so {head} has nothing to satisfy)",
            file=sys.stderr,
        )
        raise SystemExit(1)
    for item in required:
        print(
            f"context\t{base}\t{item['context']}\t{str(item.get('workflow') or '')}\t{str(item.get('job') or '')}"
        )
PY
)" || exit 1

while IFS=$'\t' read -r kind a b c d; do
  case "${kind}" in
    producer)
      head="${a}"
      producer_workflow="${c}"
      path="${workflows}/${producer_workflow}"
      if [[ ! -f "${path}" ]]; then
        report "declared producer ${producer_workflow} does not exist"
        continue
      fi
      if ! grep -Eq '^[[:space:]]+pull-requests:[[:space:]]*write[[:space:]]*$' "${path}"; then
        report "${producer_workflow} creates a pull request but does not declare pull-requests: write"
      fi
      if ! grep -Eq '^[[:space:]]+actions:[[:space:]]*write[[:space:]]*$' "${path}"; then
        report "${producer_workflow} dispatches the verifying workflow but does not declare actions: write"
      fi
      if ! grep -Fq -- "--head-branch ${head}" "${path}"; then
        report "${producer_workflow} does not run scripts/sync-release-pr-checks.sh for ${head}"
      fi
      if ! grep -Fq "scripts/sync-release-pr-checks.sh" "${path}"; then
        report "${producer_workflow} does not attach the required checks to its generated pull request"
      fi
      ;;
    context)
      context="${b}"
      verifier_workflow="${c}"
      job="${d}"
      path="${workflows}/${verifier_workflow}"
      if [[ ! -f "${path}" ]]; then
        report "required context ${context} names a missing workflow ${verifier_workflow}"
        continue
      fi
      if [[ -z "${job}" || "${job}" != "${context}" ]]; then
        report "required context ${context} must be the reporting job id, found ${job:-<empty>}"
      fi
      if ! grep -Eq '^[[:space:]]+workflow_dispatch:[[:space:]]*($|#)' "${path}"; then
        report "${verifier_workflow} reports ${context} but has no workflow_dispatch path"
      fi
      if ! grep -Eq '^[[:space:]]+release_pr_number:[[:space:]]*$' "${path}"; then
        report "${verifier_workflow} has no release_pr_number dispatch input to bind the head"
      fi
      if ! grep -Eq "^[[:space:]]{2}${job}:[[:space:]]*$" "${path}"; then
        report "${verifier_workflow} has no job named ${job}, so ${context} would never report"
      fi
      # The dispatched run must prove the pull request it was told to verify is
      # the one whose head it is running on. These markers are the binding: the
      # pull request read, the dispatched ref and SHA, and the head fields the
      # run compares them with.
      for marker in \
        'RELEASE_PR_NUMBER' \
        'DISPATCHED_REF_NAME' \
        'DISPATCHED_SHA' \
        'pulls/' \
        'head.get("sha")' \
        'base.get("ref")' \
        'head.get("repo")'; do
        if ! grep -Fq -- "${marker}" "${path}"; then
          report "${verifier_workflow} does not bind a dispatched run to the pull request head (missing ${marker})"
        fi
      done
      if grep -Eq '^[[:space:]]+(-[[:space:]]+)?uses:[[:space:]]+actions/checkout@' "${path}"; then
        report "${verifier_workflow} checks out code; the head check must need only the pull request context"
      fi
      if grep -Eq '^[[:space:]]+[a-z-]+:[[:space:]]*write[[:space:]]*$' "${path}"; then
        report "${verifier_workflow} asks for a write permission; the lane runs on read-only built-in access"
      fi
      eligible_event_checks "${verifier_workflow}" "${a}" "${context}" "${job}"
      ;;
  esac
done < <(printf '%s\n' "${plan}")

# The lane must run on the built-in token. A release-please token fallback makes
# the lane depend on an identity that does not exist, and a token identity would
# let a generated pull request authenticate as a person.
for workflow in "${workflows}"/*.yml; do
  [[ -f "${workflow}" ]] || continue
  name="$(basename "${workflow}")"
  if grep -Fq "secrets.RELEASE_PLEASE_TOKEN" "${workflow}"; then
    report "${name} reintroduces the RELEASE_PLEASE_TOKEN identity"
  fi
done

for lane_workflow in prerelease-pr.yml release-pr.yml promotion-hygiene.yml; do
  path="${workflows}/${lane_workflow}"
  [[ -f "${path}" ]] || continue
  if grep -Fq "secrets\." "${path}"; then
    report "${lane_workflow} names a repository secret; the lane uses the built-in token only"
  fi
done
if grep -Fq "secrets\." "${root}/scripts/sync-release-pr-checks.sh" 2>/dev/null; then
  report "sync-release-pr-checks.sh names a repository secret; the lane uses the built-in token only"
fi

run_self_test() {
  local scratch
  scratch="$(mktemp -d "${TMPDIR:-/tmp}/facetheory-release-pr-check-lane.XXXXXX")"
  # shellcheck disable=SC2064 # the path is expanded now; the local is gone at EXIT
  trap "rm -rf '${scratch}'" EXIT

  local guard="${root}/scripts/verify-release-pr-check-lane.sh"
  local cases=0

  expect_fixture_failure() {
    local label="$1"
    local expected="$2"
    local fixture="$3"
    local output
    cases=$((cases + 1))
    if output="$(bash "${guard}" --root "${fixture}" 2>&1)"; then
      echo "release-pr-check-lane self-test: FAIL (${label}; guard accepted the mutation)" >&2
      printf '%s\n' "${output}" >&2
      exit 1
    fi
    if ! grep -Fq -- "${expected}" <<<"${output}"; then
      echo "release-pr-check-lane self-test: FAIL (${label}; missing ${expected})" >&2
      printf '%s\n' "${output}" >&2
      exit 1
    fi
    echo "release-pr-check-lane self-test: PASS ${label}"
  }

  new_fixture() {
    local name="$1"
    local dir="${scratch}/${name}"
    mkdir -p "${dir}/.github/workflows" "${dir}/scripts"
    cp "${config}" "${dir}/.github/release-lane.json"
    cp "${workflows}"/*.yml "${dir}/.github/workflows/"
    cp "${guard}" "${dir}/scripts/verify-release-pr-check-lane.sh"
    printf '%s\n' "${dir}"
  }

  # The unmodified copy passes: the guard reads only the declaration and the
  # workflows, so a faithful copy must be accepted before mutations mean anything.
  baseline="$(new_fixture baseline)"
  cases=$((cases + 1))
  if ! bash "${guard}" --root "${baseline}" >/dev/null 2>&1; then
    echo "release-pr-check-lane self-test: FAIL (the faithful copy of the real tree must pass)" >&2
    bash "${guard}" --root "${baseline}" >&2 || true
    exit 1
  fi
  echo "release-pr-check-lane self-test: PASS a faithful copy of the real tree passes"

  # 1. A producer that stops invoking the lane.
  fixture="$(new_fixture no-lane)"
  sed -i.bak '/scripts\/sync-release-pr-checks.sh/d' "${fixture}/.github/workflows/prerelease-pr.yml"
  rm -f "${fixture}/.github/workflows/prerelease-pr.yml.bak"
  expect_fixture_failure "a producer that stops attaching the lane fails" \
    "does not attach the required checks" "${fixture}"

  # 2. A producer that dispatches without the dispatch permission.
  fixture="$(new_fixture no-actions-write)"
  python3 - "${fixture}/.github/workflows/release-pr.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(text.replace("      actions: write\n", "", 1), encoding="utf-8")
PY
  expect_fixture_failure "a producer without actions: write fails" \
    "does not declare actions: write" "${fixture}"

  # 3. A verifying workflow that loses its dispatch input, so nothing can bind a
  #    dispatched run to the pull request.
  fixture="$(new_fixture no-dispatch-input)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
out = [line for line in lines if line.strip() != "release_pr_number:"]
path.write_text("".join(out), encoding="utf-8")
PY
  expect_fixture_failure "a verifying workflow without release_pr_number fails" \
    "has no release_pr_number dispatch input" "${fixture}"

  # 4. A verifying workflow that stops binding the dispatched ref to the pull
  #    request head.
  fixture="$(new_fixture no-head-binding)"
  sed -i.bak 's|head.get("sha")|head.get("ref")|g' \
    "${fixture}/.github/workflows/promotion-hygiene.yml"
  rm -f "${fixture}/.github/workflows/promotion-hygiene.yml.bak"
  expect_fixture_failure "a verifying workflow without the head binding fails" \
    "missing head.get(\"sha\")" "${fixture}"

  # 5. A required context whose job id no longer matches the context name would
  #    never report that context.
  fixture="$(new_fixture renamed-job)"
  sed -i.bak 's|^  promotion-hygiene:$|  release-hygiene:|' \
    "${fixture}/.github/workflows/promotion-hygiene.yml"
  rm -f "${fixture}/.github/workflows/promotion-hygiene.yml.bak"
  expect_fixture_failure "a verifying job renamed away from its context fails" \
    "has no job named promotion-hygiene" "${fixture}"

  # 6. A credential fallback reintroduced anywhere in the workflow set.
  fixture="$(new_fixture token-fallback)"
  printf '\n# fallback for the record\n# token: ${{ secrets.RELEASE_PLEASE_TOKEN }}\n' \
    >>"${fixture}/.github/workflows/release.yml"
  expect_fixture_failure "a reintroduced release-please token fails" \
    "reintroduces the RELEASE_PLEASE_TOKEN identity" "${fixture}"

  # 7. A verifying workflow that checks the pull request out would run
  #    pull-request content, which the head check must never need.
  fixture="$(new_fixture with-checkout)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "    steps:\n",
        "    steps:\n"
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a verifying workflow that checks out the pull request fails" \
    "checks out code" "${fixture}"

  # 8. A verifying workflow that asks for write access would turn the release
  #    gate into a credential.
  fixture="$(new_fixture write-permission)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(text.replace("  pull-requests: read\n", "  pull-requests: write\n", 1), encoding="utf-8")
PY
  expect_fixture_failure "a verifying workflow with a write permission fails" \
    "asks for a write permission" "${fixture}"

  # 9. The eligible-event path removed: the code-owner review can no longer make
  #    the context count, so the dispatched run would gate nothing.
  fixture="$(new_fixture no-review-trigger)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
out: list[str] = []
skipping = False
for line in lines:
    if line.rstrip("\n") == "  pull_request_review:":
        skipping = True
        continue
    if skipping:
        if line.startswith("    "):
            continue
        skipping = False
    out.append(line)
path.write_text("".join(out), encoding="utf-8")
PY
  expect_fixture_failure "a verifying workflow without the review trigger fails" \
    "has no pull_request_review trigger" "${fixture}"

  # 10a. An activity GitHub never delivers for this event. It is an unsupported
  #      filter, not a narrower subscription: the workflow would still run on
  #      `submitted` while reading as if it ran on something else.
  fixture="$(new_fixture review-unsupported-activity)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
from __future__ import annotations

import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "    types: [submitted]\n",
        "    types: [submitted, approved]\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "an unsupported review activity fails" \
    "activities GitHub never delivers" "${fixture}"

  # 10b. The documentary branch list and the served base disagree, so the
  #      trigger states a scope the job does not keep.
  fixture="$(new_fixture review-documented-scope-disagrees)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
from __future__ import annotations

import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace("    branches: [premain, main]\n", "    branches: [main]\n", 1),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a documentary review scope that omits a served base fails" \
    "the documentary list and the served base must agree" "${fixture}"

  # 10c. The lane decision removed: with no branch filtering available for this
  #      event, nothing scopes the run to the release bases any more.
  fixture="$(new_fixture review-without-lane-decision)"
  sed -i.bak 's/steps\.lane\.outputs\.release_lane == .true./always()/g' \
    "${fixture}/.github/workflows/promotion-hygiene.yml"
  rm -f "${fixture}/.github/workflows/promotion-hygiene.yml.bak"
  expect_fixture_failure "a workflow without the in-job lane decision fails" \
    "does not gate its checks on a lane decision" "${fixture}"

  # 11b. A condition that names the review event and then negates the event:
  #      the review never runs the job, so the context never reports.
  fixture="$(new_fixture review-negated-by-if)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
from __future__ import annotations

import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "  promotion-hygiene:\n    name: promotion-hygiene\n",
        "  promotion-hygiene:\n    name: promotion-hygiene\n"
        "    if: github.event_name != 'pull_request_review'\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job that negates the review event fails" \
    "it negates a term" "${fixture}"

  # 11c. A condition that names the review event as a conjunct with a constant
  #      false term: the job is skipped regardless of the event.
  fixture="$(new_fixture review-short-circuited-by-if)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
from __future__ import annotations

import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "  promotion-hygiene:\n    name: promotion-hygiene\n",
        "  promotion-hygiene:\n    name: promotion-hygiene\n"
        "    if: ${{ false && github.event_name == 'pull_request_review' }}\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job short-circuited by a constant false fails" \
    "it carries a constant-false term" "${fixture}"

  # 11. A reporting job whose condition excludes the review event would be
  #     skipped there, and a skipped job reports no context.
  fixture="$(new_fixture review-excluded-by-if)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "  promotion-hygiene:\n    name: promotion-hygiene\n",
        "  promotion-hygiene:\n    name: promotion-hygiene\n    if: github.event_name == 'pull_request'\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job that excludes the review event fails" \
    "can exclude pull_request_review" "${fixture}"

  # 11d. ADV-680-R0-3. A condition can name the review event and still exclude
  #      the review that matters. A payload conjunct on the review's own state
  #      narrows the activity set, so the approval that makes this context a
  #      required check never runs the job, and a later dismissal leaves an old
  #      green behind. Each narrowing is refused by the state it names.
  add_job_condition() {
    local fixture="$1"
    local condition="$2"
    python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" "${condition}" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
condition = sys.argv[2]
text = path.read_text(encoding="utf-8")
anchor = "  promotion-hygiene:\n    name: promotion-hygiene\n"
path.write_text(
    text.replace(anchor, anchor + "    " + condition + "\n", 1), encoding="utf-8"
)
PY
  }

  for state in dismissed changes_requested approved; do
    fixture="$(new_fixture "review-state-narrowed-to-${state}")"
    add_job_condition "${fixture}" \
      "if: github.event_name == 'pull_request_review' && github.event.review.state == '${state}'"
    expect_fixture_failure \
      "a reporting job whose review condition is narrowed to ${state} fails" \
      "narrows the code-owner activity set to ${state}" "${fixture}"
  done

  # 11e. YAML spelling is not a way to hide the condition: `if :` with a space
  #      before the colon and a quoted key are the same key to YAML, and both
  #      escaped the old scan entirely, so the job was skipped in silence.
  fixture="$(new_fixture review-condition-if-space-colon)"
  add_job_condition "${fixture}" "if : github.event.review.state == 'dismissed'"
  expect_fixture_failure "a reporting job condition spelled 'if :' fails" \
    "narrows the code-owner activity set to dismissed" "${fixture}"

  fixture="$(new_fixture review-condition-quoted-key)"
  add_job_condition "${fixture}" "\"if\": github.event.review.state == 'changes_requested'"
  expect_fixture_failure "a reporting job condition under a quoted key fails" \
    "narrows the code-owner activity set to changes_requested" "${fixture}"

  # 11f. A block scalar is one expression over several lines, and the whole of it
  #      is parsed. Reading only the first line was reading a different plan.
  fixture="$(new_fixture review-condition-block-scalar)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
anchor = "  promotion-hygiene:\n    name: promotion-hygiene\n"
path.write_text(
    text.replace(
        anchor,
        anchor
        + "    if: >-\n"
        + "      github.event_name == 'pull_request_review' &&\n"
        + "      github.event.review.state == 'dismissed'\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job condition in a block scalar fails" \
    "narrows the code-owner activity set to dismissed" "${fixture}"

  # 11g. ADV-680-R1-5. A condition does not have to be written on the reporting
  #      job. A job it needs may carry one, and a skipped dependency skips the
  #      reporting job, which then reports no context at all -- so the whole
  #      transitive needs closure is judged, not only the job's own `if:`.
  fixture="$(new_fixture review-needs-gated)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
path.write_text(
    text.replace(
        "jobs:\n  promotion-hygiene:\n    name: promotion-hygiene\n",
        "jobs:\n"
        "  lane-gate:\n"
        "    name: lane-gate\n"
        "    if: false\n"
        "    runs-on: ubuntu-latest\n"
        "    steps:\n"
        "      - name: gate\n"
        "        run: echo 'gate'\n"
        "  promotion-hygiene:\n"
        "    name: promotion-hygiene\n"
        "    needs: lane-gate\n",
        1,
    ),
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job gated by a job it needs fails" \
    "a skipped dependency skips promotion-hygiene too" "${fixture}"

  # 11h. ADV-680-R1-5. The keys of one mapping may share any consistent
  #      indentation, so a job mapping written at six spaces is the same mapping
  #      to YAML and carries the same condition. A four-space scan saw neither.
  fixture="$(new_fixture review-condition-deeper-indentation)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
out: list[str] = []
in_job = False
for line in path.read_text(encoding="utf-8").splitlines(keepends=True):
    if line.rstrip("\n") == "  promotion-hygiene:":
        in_job = True
        out.append(line)
        continue
    if in_job and line.strip():
        out.append("  " + line)
        if line.rstrip("\n") == "    name: promotion-hygiene":
            out.append("      if: github.event_name == 'pull_request'\n")
        continue
    out.append(line)
path.write_text("".join(out), encoding="utf-8")
PY
  expect_fixture_failure "a reporting job condition at deeper indentation fails" \
    "declared at 6-space indentation" "${fixture}"

  # 11i. ADV-680-R1-5. A job written as an inline flow mapping: its keys, the
  #      condition among them, are inside one `{...}` that a line reader cannot
  #      enter. The lane decision and the head binding are in there too, so the
  #      only thing wrong with this workflow is the shape and the condition.
  fixture="$(new_fixture review-condition-flow-mapping)"
  python3 - "${fixture}/.github/workflows/promotion-hygiene.yml" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
head, _separator, _rest = path.read_text(encoding="utf-8").partition("jobs:\n")
path.write_text(
    head
    + "jobs:\n"
    + "  promotion-hygiene:\n"
    + "    {name: promotion-hygiene, if: false, runs-on: ubuntu-latest, timeout-minutes: 5,\n"
    + "     steps: [\n"
    + "       {name: Bind a dispatched run to the generated release pull request head,\n"
    + "        id: bound, if: \"${{ github.event_name == 'workflow_dispatch' }}\", shell: bash,\n"
    + "        env: {GH_TOKEN: \"${{ github.token }}\",\n"
    + "              RELEASE_PR_NUMBER: \"${{ inputs.release_pr_number }}\",\n"
    + "              DISPATCHED_REF_NAME: \"${{ github.ref_name }}\",\n"
    + "              DISPATCHED_SHA: \"${{ github.sha }}\",\n"
    + "              REPOSITORY: \"${{ github.repository }}\"},\n"
    + "        run: 'gh api \"repos/${REPOSITORY}/pulls/${RELEASE_PR_NUMBER}\";"
    + " read head.get(\"sha\") base.get(\"ref\") head.get(\"repo\")'},\n"
    + "       {name: Decide the promotion-hygiene lane for the base branch, id: lane,\n"
    + "        shell: bash,\n"
    + "        run: 'case \"${EVENT_NAME}\" in esac; echo \"release_lane=${release_lane}\";"
    + " steps.lane.outputs.release_lane'}\n"
    + "     ]}\n",
    encoding="utf-8",
)
PY
  expect_fixture_failure "a reporting job condition inside a flow mapping fails" \
    "declared inline in a flow mapping" "${fixture}"

  # A positive control: the approved plan carries no job-level condition, and the
  # in-job lane decision is what scopes a run, so the faithful copy must still
  # pass after every refusal above.
  cases=$((cases + 1))
  if ! bash "${guard}" --root "${baseline}" >/dev/null 2>&1; then
    echo "release-pr-check-lane self-test: FAIL (the accepted plan stopped passing)" >&2
    exit 1
  fi
  echo "release-pr-check-lane self-test: PASS the accepted plan carries no job-level condition"

  echo "release-pr-check-lane self-test: PASS (${cases} cases)"
}

if (( failures > 0 )); then
  echo "release-pr-check-lane: FAIL (${failures} problem(s))" >&2
  exit 1
fi

if [[ "${self_test}" == "true" ]]; then
  run_self_test
else
  echo "release-pr-check-lane: PASS (every generated release PR has a head-bound dispatch path for each required context)"
fi
