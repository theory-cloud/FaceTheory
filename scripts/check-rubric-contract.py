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
records, prove that policy is an ancestor of the candidate, and never fall back
to the candidate's own copy of the verifier.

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
POLICY_CHECKOUT_REF = "ref: refs/heads/staging"
POLICY_CHECKOUT_PATH = "path: .trusted-verifier-policy"
POLICY_STAGING_DIR = ".trusted-verifier-policy"
EXPECTED_POLICY_RELOCATION = 'mv .trusted-verifier-policy "${RUNNER_TEMP}/trusted-verifier"'
EXPECTED_VERIFIER_POINTER = (
    'verifier="${RUNNER_TEMP}/trusted-verifier/scripts/evidence/verify-all.sh"'
)
# A verifier that does not understand `--root` would ignore it and verify the
# protected lane's own records, which is green for a tree nobody asked about.
EXPECTED_ROOT_GUARD = "grep -q -- '--root' \"${verifier}\""
# Policy the candidate does not descend from cannot be the policy this candidate
# was reviewed under.
EXPECTED_ANCESTRY_PROOF = "git merge-base --is-ancestor"
EXPECTED_RUN = 'bash "${verifier}" --root .'

# Running the candidate's own verifier against the candidate's own registry lets
# a change judge itself.
CANDIDATE_VERIFIER_INVOCATION = "run: bash scripts/evidence/verify-all.sh"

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


def _job_field(lines: list[str], name: str) -> str | None:
    pattern = re.compile(rf"^    {re.escape(name)}:[ \t]*(.+?)[ \t]*$")
    for line in lines:
        match = pattern.match(line)
        if match:
            return match.group(1)
    return None


def check_ci(text: str, label: str = CI_PATH) -> list[str]:
    """Require the evidence job to run protected policy over the candidate."""
    problems: list[str] = []
    lines = job_lines(text, RUBRIC_JOB_ID)
    if lines is None:
        return [f"{label}: missing the {RUBRIC_JOB_ID!r} evidence job"]
    body = "\n".join(lines)

    condition = _job_field(lines, "if")
    if condition != EXPECTED_CONDITION:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job condition must be exactly "
            f"{EXPECTED_CONDITION!r}, got {condition!r}"
        )
    if POLICY_CHECKOUT_REF not in body or POLICY_CHECKOUT_PATH not in body:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job must check out the protected lane "
            f"({POLICY_CHECKOUT_REF}) into {POLICY_CHECKOUT_PATH} before running it"
        )
    if EXPECTED_POLICY_RELOCATION not in body:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job must move the policy checkout out of the "
            "candidate workspace before verifying (a policy tree inside the tree under "
            "test changes the tree under test)"
        )
    if EXPECTED_ANCESTRY_PROOF not in body:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job must prove the protected policy is an "
            "ancestor of the candidate head"
        )
    if EXPECTED_VERIFIER_POINTER not in body:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job must name the protected verifier at "
            f"{EXPECTED_VERIFIER_POINTER!r}"
        )
    if EXPECTED_ROOT_GUARD not in body:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job must prove the protected verifier "
            "understands --root before trusting it"
        )
    if EXPECTED_RUN not in body:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job must point the protected verifier at the "
            f"candidate tree: {EXPECTED_RUN!r}"
        )
    if CANDIDATE_VERIFIER_INVOCATION in text:
        problems.append(
            f"{label}: the {RUBRIC_JOB_ID} job must not run the candidate's own verifier "
            f"({CANDIDATE_VERIFIER_INVOCATION!r})"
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
        f"          {POLICY_CHECKOUT_REF}\n"
        f"          {POLICY_CHECKOUT_PATH}\n"
        "      - name: Move the trusted policy out of the candidate tree\n"
        "        run: |\n"
        "          set -euo pipefail\n"
        f"          {EXPECTED_POLICY_RELOCATION}\n"
        "      - name: Prove the trusted policy is an ancestor of this candidate\n"
        "        run: |\n"
        "          set -euo pipefail\n"
        "          policy_head=\"$(git -C \"${RUNNER_TEMP}/trusted-verifier\" rev-parse HEAD)\"\n"
        "          if ! " + EXPECTED_ANCESTRY_PROOF + " \"${policy_head}\" HEAD; then\n"
        "            echo \"rubric: FAIL (policy is not an ancestor of this candidate)\" >&2\n"
        "            exit 1\n"
        "          fi\n"
        "      - name: Verify the recorded evidence for every gate and proof profile\n"
        "        run: |\n"
        "          set -euo pipefail\n"
        f"          {EXPECTED_VERIFIER_POINTER}\n"
        "          # A verifier that cannot be pointed at a candidate would verify\n"
        "          # its own records, so refuse it by name.\n"
        "          if ! " + EXPECTED_ROOT_GUARD + "; then\n"
        "            echo \"rubric: FAIL (the protected verifier predates --root)\" >&2\n"
        "            exit 1\n"
        "          fi\n"
        f"          {EXPECTED_RUN}\n"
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
    expect(
        "ci candidate-controlled verifier",
        check_ci(canonical_ci.replace(EXPECTED_RUN, "run: bash scripts/evidence/verify-all.sh")),
        refused=True,
    )
    expect(
        "ci without the trusted policy checkout",
        check_ci(
            canonical_ci.replace(f"          {POLICY_CHECKOUT_REF}\n", "").replace(
                f"          {POLICY_CHECKOUT_PATH}\n", ""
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
        "ci without the root guard",
        check_ci(canonical_ci.replace(f"if ! {EXPECTED_ROOT_GUARD}; then", "if false; then")),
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
    expect(
        "ci missing verify step",
        check_ci(canonical_ci.replace(EXPECTED_RUN + "\n", "")),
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
