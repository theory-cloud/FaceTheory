#!/usr/bin/env python3
"""Pin the rubric command contract structurally instead of by substring.

The rubric is the repository's one governance entry point, and three separate
places used to describe it with `grep -Fq` needles:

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
condition is refused by name. `self-test` runs the same checks over mutated
fixtures: every mutation below must be refused and the canonical inputs must be
accepted, so the pin itself cannot pass for the wrong reason.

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

# The reviewed command plan: exactly one command, whose argv is the repository's
# one rubric entry point. Anything else in this gate is a different plan.
EXPECTED_RUBRIC_COMMANDS = [{"id": "rubric", "argv": ["make", "rubric"]}]
EXPECTED_RUBRIC_SCOPE = ["**"]

# The only recipe line the rubric target may carry. `@` and `-` are make
# modifiers, not part of the command, so they are stripped before comparison.
EXPECTED_RECIPE = "bash gov-infra/verifiers/gov-verify-rubric.sh"

# The only condition the evidence-verifying job may carry. A conjunct, a
# disjunct, a negation or a `${{ }}` wrapper are all different conditions.
EXPECTED_RUBRIC_CONDITION = "github.event.pull_request.base.ref == 'staging'"

# The evidence verifier and the gate registry are policy; the records are proof.
# Policy comes from the protected lane, proof from the candidate.
EXPECTED_RUBRIC_RUN = 'bash "${verifier}" --root .'
EXPECTED_RUBRIC_ROOT_GUARD = "grep -q -- '--root' \"${verifier}\""
EXPECTED_TRUSTED_CHECKOUT_REF = "ref: refs/heads/staging"
EXPECTED_TRUSTED_CHECKOUT_PATH = "path: .trusted-verifier"

# Shell and make constructs that would reach the verifier without being the
# verifier invocation itself.
INDIRECTION_TOKENS = ("echo", "printf", "$(info", "$(warning", "$(error)", "|| true", "|| :", ": #")

# A make invocation of the rubric target, whatever its spelling: `$(MAKE)`,
# `${MAKE}`, plain `make`, and any option or variable tokens between the
# invocation and the target (`make -C . rubric`, `make --directory=. rubric`,
# `make -f x.mk rubric`, `make 'rubric'`).
MAKE_TOKENS = ("make", "$(MAKE)", "${MAKE}")


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def check_registry(registry_path: Path) -> list[str]:
    """Return the problems with the rubric gate's recorded command plan."""
    problems: list[str] = []
    try:
        registry = json.loads(_read(registry_path))
    except (OSError, json.JSONDecodeError) as exc:
        return [f"{registry_path}: unreadable ({exc})"]
    gates = registry.get("gates")
    if not isinstance(gates, dict):
        return [f"{registry_path}: registry declares no gates object"]
    rubric = gates.get("rubric")
    if not isinstance(rubric, dict):
        return [f"{registry_path}: registry declares no 'rubric' gate"]
    commands = rubric.get("commands")
    if not isinstance(commands, list):
        return [f"{registry_path}: the rubric gate declares no command list"]
    actual = [
        {"id": entry.get("id"), "argv": entry.get("argv")}
        for entry in commands
        if isinstance(entry, dict)
    ]
    if actual != EXPECTED_RUBRIC_COMMANDS:
        problems.append(
            f"{registry_path}: the rubric gate must record exactly {EXPECTED_RUBRIC_COMMANDS}, got {actual}"
        )
    extra_keys = [
        entry.get("id")
        for entry in commands
        if isinstance(entry, dict) and set(entry) - {"id", "argv"}
    ]
    if extra_keys:
        problems.append(
            f"{registry_path}: the rubric command may declare only id and argv, extra keys on {extra_keys}"
        )
    if list(rubric.get("paths") or []) != EXPECTED_RUBRIC_SCOPE:
        problems.append(
            f"{registry_path}: the rubric gate must keep the input scope {EXPECTED_RUBRIC_SCOPE}, "
            f"got {rubric.get('paths')}"
        )
    return problems


def rubric_recipe_lines(makefile_text: str) -> list[str]:
    """Return the recipe lines belonging to the `rubric` target."""
    lines = makefile_text.splitlines()
    recipes: list[str] = []
    inside = False
    for line in lines:
        if re.match(r"^rubric:[ \t]*$", line):
            inside = True
            continue
        if inside and line and not line.startswith(("\t", " ")):
            break
        if inside and line.strip():
            recipes.append(line)
    return recipes


def count_rubric_targets(makefile_text: str) -> int:
    return len(re.findall(r"^rubric:[ \t]*$", makefile_text, re.MULTILINE))


def check_makefile(makefile_path: Path) -> list[str]:
    """Return the problems with the `rubric` recipe."""
    try:
        text = _read(makefile_path)
    except OSError as exc:
        return [f"{makefile_path}: unreadable ({exc})"]
    problems: list[str] = []
    definitions = count_rubric_targets(text)
    if definitions != 1:
        problems.append(f"{makefile_path}: the rubric target must be defined exactly once, found {definitions}")
    recipes = rubric_recipe_lines(text)
    commands = []
    for line in recipes:
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        commands.append(stripped.lstrip("@-+").strip())
    if commands != [EXPECTED_RECIPE]:
        problems.append(
            f"{makefile_path}: the rubric recipe must be exactly one line '{EXPECTED_RECIPE}', got {commands}"
        )
    for command in commands:
        for token in INDIRECTION_TOKENS:
            if token in command and command != EXPECTED_RECIPE:
                problems.append(
                    f"{makefile_path}: the rubric recipe may not reach the verifier through {token!r}: {command}"
                )
                break
    return problems


def check_verifier(verifier_path: Path) -> list[str]:
    """Return the problems where the verifier would call the rubric wrapper."""
    try:
        text = _read(verifier_path)
    except OSError as exc:
        return [f"{verifier_path}: unreadable ({exc})"]
    problems: list[str] = []
    if make_rubric_matches(text):
        problems.append(
            f"{verifier_path}: the verifier must not invoke the rubric wrapper "
            f"(matched {make_rubric_matches(text)!r})"
        )
    return problems


def make_rubric_matches(text: str) -> list[str]:
    """Return the lines of `text` that invoke `make rubric` in any spelling."""
    matches: list[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        tokens = stripped.split()
        for index, token in enumerate(tokens):
            if token.lstrip("@-+") not in MAKE_TOKENS:
                continue
            targets = [item.strip("\"'").rstrip(";|&") for item in tokens[index + 1 :]]
            if "rubric" in targets:
                matches.append(stripped)
                break
    return matches


def rubric_job_condition(ci_text: str) -> tuple[bool, str]:
    """Return (job found, its `if:` expression or '')."""
    lines = ci_text.splitlines()
    for index, line in enumerate(lines):
        if line.rstrip() != "  rubric:":
            continue
        for candidate in lines[index + 1 :]:
            if candidate and not candidate.startswith((" ", "\t")):
                break
            if re.match(r"^  [A-Za-z0-9_-]+:[ \t]*$", candidate):
                break
            match = re.match(r"^    if:[ \t]*(.+?)[ \t]*$", candidate)
            if match:
                return True, match.group(1)
        return True, ""
    return False, ""


def check_ci(ci_path: Path) -> list[str]:
    """Return the problems with the evidence-verifying job's condition."""
    try:
        text = _read(ci_path)
    except OSError as exc:
        return [f"{ci_path}: unreadable ({exc})"]
    problems: list[str] = []
    if "  rubric:" not in text:
        problems.append(f"{ci_path}: the evidence-verifying 'rubric' job is gone")
    found, condition = rubric_job_condition(text)
    if not found:
        return problems
    if condition != EXPECTED_RUBRIC_CONDITION:
        problems.append(
            f"{ci_path}: the rubric job condition must be exactly {EXPECTED_RUBRIC_CONDITION!r}, got {condition!r}"
        )
    if EXPECTED_RUBRIC_RUN not in text:
        problems.append(
            f"{ci_path}: the rubric job must run {EXPECTED_RUBRIC_RUN!r} so the verifier and registry "
            "come from the protected lane and only the records come from the candidate"
        )
    if EXPECTED_RUBRIC_ROOT_GUARD not in text:
        problems.append(
            f"{ci_path}: the rubric job must prove the protected verifier understands --root "
            "before trusting it, or an older verifier silently verifies its own tree"
        )
    if EXPECTED_TRUSTED_CHECKOUT_REF not in text or EXPECTED_TRUSTED_CHECKOUT_PATH not in text:
        problems.append(
            f"{ci_path}: the rubric job must check out {EXPECTED_TRUSTED_CHECKOUT_REF!r} into "
            f"{EXPECTED_TRUSTED_CHECKOUT_PATH!r} before running it"
        )
    # A required context that reports green when its own verifier is absent can be
    # satisfied while nothing ran.
    for line in text.splitlines():
        if "bootstrap PR only" in line or ("SKIP" in line and "exit 0" in line):
            problems.append(
                f"{ci_path}: a step reports green for a gate it skipped: {line.strip()!r}"
            )
    if re.search(r"verify-release-train-promotion\.sh; then\n(?:.*\n){0,3}?\s*exit 0", text):
        problems.append(
            f"{ci_path}: the release-train job exits 0 when its verifier is absent"
        )
    return problems


def guard(root: Path) -> list[str]:
    problems = []
    problems += check_registry(root / REGISTRY_PATH)
    problems += check_makefile(root / MAKEFILE_PATH)
    problems += check_verifier(root / VERIFIER_PATH)
    problems += check_ci(root / CI_PATH)
    return problems


# --- self-test -------------------------------------------------------------

def _registry_with(commands: object, paths: object = None) -> dict:
    payload = {
        "gates": {
            "rubric": {
                "commands": commands,
                "paths": EXPECTED_RUBRIC_SCOPE if paths is None else paths,
                "profiles": ["default"],
            }
        }
    }
    return payload


def self_test() -> int:
    """Prove each pin refuses its substitution and accepts the canonical plan."""
    import tempfile

    failures: list[str] = []
    checks = 0

    def write(directory: Path, name: str, body: object) -> Path:
        path = directory / name
        if isinstance(body, str):
            path.write_text(body, encoding="utf-8")
        else:
            path.write_text(json.dumps(body), encoding="utf-8")
        return path

    def expect(description: str, problems: list[str], refused: bool) -> None:
        nonlocal checks
        checks += 1
        got_refused = bool(problems)
        if got_refused != refused:
            failures.append(
                f"{description}: expected {'refusal' if refused else 'acceptance'}, got "
                f"{'refusal' if got_refused else 'acceptance'} {problems}"
            )

    canonical_makefile = (
        ".PHONY: rubric\n"
        "\n"
        "rubric:\n"
        f"\t{EXPECTED_RECIPE}\n"
    )
    canonical_ci = (
        "name: CI\n"
        "jobs:\n"
        "  rubric:\n"
        "    name: rubric\n"
        f"    if: {EXPECTED_RUBRIC_CONDITION}\n"
        "    runs-on: ubuntu-latest\n"
        "    steps:\n"
        "      - uses: actions/checkout@0\n"
        "        with:\n"
        "          persist-credentials: false\n"
        "      - uses: actions/checkout@0\n"
        "        with:\n"
        f"          {EXPECTED_TRUSTED_CHECKOUT_REF}\n"
        f"          {EXPECTED_TRUSTED_CHECKOUT_PATH}\n"
        "      - run: |\n"
        "          set -euo pipefail\n"
        "          verifier=.trusted-verifier/scripts/evidence/verify-all.sh\n"
        + f"          {EXPECTED_RUBRIC_ROOT_GUARD}\n"
        + "          " + EXPECTED_RUBRIC_RUN + "\n"
    )
    canonical_verifier = (
        "#!/usr/bin/env bash\n"
        "#   bash gov-infra/verifiers/gov-verify-rubric.sh\n"
        'run_check "QUA-1" "Quality" "gov_check_quality"\n'
    )

    with tempfile.TemporaryDirectory() as raw:
        directory = Path(raw)

        registry = write(directory, "registry.json", _registry_with(list(EXPECTED_RUBRIC_COMMANDS)))
        expect("canonical registry", check_registry(registry), refused=False)
        expect(
            "registry substituted target",
            check_registry(
                write(
                    directory,
                    "registry-mut.json",
                    _registry_with([{"id": "rubric", "argv": ["make", "ts-test"]}]),
                )
            ),
            refused=True,
        )
        expect(
            "registry extra command",
            check_registry(
                write(
                    directory,
                    "registry-extra.json",
                    _registry_with(list(EXPECTED_RUBRIC_COMMANDS) + [{"id": "extra", "argv": ["true"]}]),
                )
            ),
            refused=True,
        )
        expect(
            "registry no command",
            check_registry(write(directory, "registry-empty.json", _registry_with([]))),
            refused=True,
        )
        expect(
            "registry narrowed scope",
            check_registry(
                write(directory, "registry-scope.json", _registry_with(list(EXPECTED_RUBRIC_COMMANDS), ["ts/"])),
            ),
            refused=True,
        )

        expect(
            "canonical Makefile",
            check_makefile(write(directory, "Makefile", canonical_makefile)),
            refused=False,
        )
        expect(
            "Makefile echo recipe",
            check_makefile(
                write(
                    directory,
                    "Makefile-echo",
                    "rubric:\n"
                    f"\t@echo {EXPECTED_RECIPE}\n",
                )
            ),
            refused=True,
        )
        expect(
            "Makefile recipe prefix only",
            check_makefile(
                write(directory, "Makefile-prefix", "rubric:\n\t: " + EXPECTED_RECIPE + "\n")
            ),
            refused=True,
        )
        expect(
            "Makefile second recipe line",
            check_makefile(
                write(
                    directory,
                    "Makefile-two",
                    f"rubric:\n\t{EXPECTED_RECIPE}\n\t@echo done\n",
                )
            ),
            refused=True,
        )
        expect(
            "Makefile duplicate target",
            check_makefile(
                write(
                    directory,
                    "Makefile-dup",
                    f"rubric:\n\t@echo hi\n\nrubric:\n\t{EXPECTED_RECIPE}\n",
                )
            ),
            refused=True,
        )
        expect(
            "Makefile different target",
            check_makefile(write(directory, "Makefile-other", "rubric:\n\tcd ts && npm test\n")),
            refused=True,
        )

        expect(
            "canonical verifier",
            check_verifier(write(directory, "verifier.sh", canonical_verifier)),
            refused=False,
        )
        for label, line in (
            ("plain", "make rubric"),
            ("directory option", "make -C . rubric"),
            ("variable form", "$(MAKE) rubric"),
            ("file option", "make -f extra.mk rubric"),
            ("quoted target", "make 'rubric'"),
        ):
            expect(
                f"verifier {label} recursion",
                check_verifier(
                    write(directory, "verifier-mut.sh", canonical_verifier + line + "\n")
                ),
                refused=True,
            )

        expect("canonical ci", check_ci(write(directory, "ci.yml", canonical_ci)), refused=False)
        expect(
            "ci candidate-controlled verifier",
            check_ci(
                write(
                    directory,
                    "ci-candidate-verifier.yml",
                    canonical_ci.replace(
                        EXPECTED_RUBRIC_RUN, "run: bash scripts/evidence/verify-all.sh"
                    ),
                )
            ),
            refused=True,
        )
        expect(
            "ci without the trusted policy checkout",
            check_ci(
                write(
                    directory,
                    "ci-no-trusted.yml",
                    canonical_ci.replace(f"          {EXPECTED_TRUSTED_CHECKOUT_REF}\n", "")
                    .replace(f"          {EXPECTED_TRUSTED_CHECKOUT_PATH}\n", ""),
                )
            ),
            refused=True,
        )
        expect(
            "ci green-on-skip",
            check_ci(
                write(
                    directory,
                    "ci-skip.yml",
                    canonical_ci
                    + "      - run: |\n"
                    + "          if [[ ! -x gate.sh ]]; then\n"
                    + "            echo \"gate: SKIP (bootstrap PR only)\"\n"
                    + "            exit 0\n"
                    + "          fi\n",
                )
            ),
            refused=True,
        )
        for label, condition in (
            ("false conjunct", EXPECTED_RUBRIC_CONDITION + " && github.repository == 'x/none'"),
            ("extra disjunct", EXPECTED_RUBRIC_CONDITION + " || github.event_name == 'push'"),
            ("other base", "github.event.pull_request.base.ref == 'main'"),
            ("negated", "!" + EXPECTED_RUBRIC_CONDITION),
        ):
            expect(
                f"ci {label}",
                check_ci(
                    write(
                        directory,
                        "ci-mut.yml",
                        canonical_ci.replace(EXPECTED_RUBRIC_CONDITION, condition),
                    )
                ),
                refused=True,
            )
        expect(
            "ci missing verify step",
            check_ci(
                write(
                    directory,
                    "ci-noverify.yml",
                    canonical_ci.replace(EXPECTED_RUBRIC_RUN + "\n", ""),
                )
            ),
            refused=True,
        )

    if failures:
        print("rubric-contract: FAIL (self-test)", file=sys.stderr)
        for failure in failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    print(f"rubric-contract: PASS (self-test, {checks} controls)")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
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
        "rubric-contract: PASS (rubric argv, recipe and evidence-job condition are the reviewed plan)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
