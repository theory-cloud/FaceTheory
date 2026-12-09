#!/usr/bin/env bash
# Purpose: one rubric item, callable on its own, that decides whether the
# TheoryCloud materialized surfaces stay untracked and gitignored.
#
# It exists as a separate entry point because the rubric's inline version could
# not tell three states apart, and conflated two of them:
#
#   exit 0  every surface is untracked AND covered by .gitignore
#   exit 1  a surface is tracked, or is not covered by .gitignore (a real FAIL)
#   exit 2  git could not answer at all -- for example euid 0 over a host-owned
#           checkout, where git refuses with "dubious ownership" (BLOCKED)
#
# Treating "git refused" as "not ignored" made the rubric fail as root for a
# reason that had nothing to do with the repository, and told the reader to fix a
# .gitignore rule that was already correct. `safe.directory` is passed explicitly
# so a root run over a checkout it does not own can still answer the question,
# and any remaining git error stays BLOCKED rather than becoming FAIL.
#
# Usage: scripts/verify-materialization-hygiene.sh [--root DIR]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --root)
      [[ $# -ge 2 ]] || { echo "materialization-hygiene: FAIL (--root requires a value)" >&2; exit 1; }
      root="$2"
      shift 2
      ;;
    --help|-h)
      cat <<'USAGE'
usage: scripts/verify-materialization-hygiene.sh [--root DIR]

Exit 0 when every TheoryCloud materialized surface is untracked and covered by
.gitignore, 1 when one is not, 2 when git could not answer (BLOCKED).
USAGE
      exit 0
      ;;
    *)
      echo "materialization-hygiene: FAIL (unknown argument: $1)" >&2
      exit 1
      ;;
  esac
done

root="$(cd "${root}" && pwd)"
git_bin="${GIT_BIN:-git}"
surfaces=(".codex/steward.md" ".codex/theorymcp/" ".theorymcp/")

# A git that cannot be executed is the environment failing to answer, not the
# repository violating the rule. Without this the shell reports exit 1 for a
# missing binary, which this script classified as "not ignored" and turned into a
# FAIL naming a .gitignore rule that was already correct.
if ! command -v "${git_bin}" >/dev/null 2>&1; then
  echo "materialization-hygiene: BLOCKED (${git_bin} is not executable, so git cannot answer; no rule verdict was reached)" >&2
  exit 2
fi

# The root has to be the work tree it claims to be. A directory that is not a
# repository has no tracked/ignored state to report, and a *sub*directory of some
# other repository would report that repository's answer as if it were this root's:
# a verdict inherited from a tree nobody asked about (ADV-680-R1-7). Both are
# BLOCKED - the environment failing to answer - never PASS and never FAIL.
toplevel_status=0
toplevel="$("${git_bin}" -c safe.directory="${root}" -C "${root}" rev-parse --show-toplevel 2>/dev/null)" ||
  toplevel_status=$?
if (( toplevel_status != 0 )) || [[ -z "${toplevel}" ]]; then
  echo "materialization-hygiene: BLOCKED (${root} is not a git work tree, so no tracked/ignored state can be read there; no rule verdict was reached)" >&2
  exit 2
fi
toplevel="$(cd "${toplevel}" && pwd)"
if [[ "${toplevel}" != "${root}" ]]; then
  echo "materialization-hygiene: BLOCKED (${root} is not the work tree root of ${toplevel}; a verdict read there would be inherited from the enclosing repository, not reached about ${root})" >&2
  exit 2
fi

# Every git call goes through this wrapper: `safe.directory` makes a root run over
# a checkout owned by another uid answerable instead of a hard error.
git_repo() {
  "${git_bin}" -c safe.directory="${root}" -C "${root}" "$@"
}

failures=0
blocked=0

for surface in "${surfaces[@]}"; do
  tracked_status=0
  git_repo ls-files --error-unmatch -- "${surface}" >/dev/null 2>&1 || tracked_status=$?
  case "${tracked_status}" in
    0)
      echo "FAIL: TheoryCloud materialization must not be tracked: ${surface}" >&2
      failures=$((failures + 1))
      ;;
    1)
      ;;
    128)
      echo "FAIL: git refused to answer for ${surface}: ${root} is not a repository git will read" >&2
      blocked=$((blocked + 1))
      ;;
    *)
      echo "FAIL: git could not enumerate tracked files (exit ${tracked_status})" >&2
      blocked=$((blocked + 1))
      ;;
  esac

  ignore_status=0
  git_repo check-ignore -q -- "${surface}" || ignore_status=$?
  case "${ignore_status}" in
    0)
      ;;
    1)
      echo "FAIL: TheoryCloud materialization must be covered by .gitignore: ${surface}" >&2
      failures=$((failures + 1))
      ;;
    128)
      # git refused (dubious ownership before safe.directory, a broken
      # repository, a missing index). That is an environment answer, not a
      # statement about .gitignore, so it must not become a FAIL for the wrong
      # reason.
      echo "FAIL: git refused to evaluate .gitignore for ${surface} (exit 128); this is BLOCKED, not a missing rule" >&2
      blocked=$((blocked + 1))
      ;;
    *)
      echo "FAIL: git could not evaluate .gitignore for ${surface} (exit ${ignore_status})" >&2
      blocked=$((blocked + 1))
      ;;
  esac
done

if (( failures > 0 )); then
  echo "materialization-hygiene: FAIL (${failures} surface(s) violate the untracked-and-ignored rule)" >&2
  exit 1
fi
if (( blocked > 0 )); then
  echo "materialization-hygiene: BLOCKED (git could not answer; no rule verdict was reached)" >&2
  exit 2
fi

echo "materialization-hygiene: PASS (every materialized surface is untracked and gitignored)"
