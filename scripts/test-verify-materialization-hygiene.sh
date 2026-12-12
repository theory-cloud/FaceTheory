#!/usr/bin/env bash
# Purpose: prove the materialization-hygiene item distinguishes a rule violation
# from a git that could not answer.
#
# The rubric used to collapse both into FAIL: `git check-ignore` exits 1 when a
# path is not ignored and 128 when git refuses the repository outright (euid 0
# over a host-owned checkout says "dubious ownership"), and the inline check read
# every non-zero status as "must be covered by .gitignore". Running the rubric as
# root therefore failed on an environment condition and pointed the reader at a
# .gitignore rule that was already correct.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
subject="${repo_root}/scripts/verify-materialization-hygiene.sh"

fail() {
  echo "test-verify-materialization-hygiene: FAIL ($*)" >&2
  exit 1
}

[[ -f "${subject}" ]] || fail "missing ${subject}"

tmpdir="$(mktemp -d)"
trap 'rm -rf "${tmpdir}"' EXIT

cases=0

# expect MODE EXPECTED_EXIT LABEL: run the subject with a fake git whose
# behaviour is MODE, and require the subject's exit status to be EXPECTED_EXIT.
expect() {
  local mode="$1"
  local expected="$2"
  local label="$3"
  local output status
  cases=$((cases + 1))
  cat >"${tmpdir}/git" <<FAKE
#!/usr/bin/env bash
# A fake git: the materialization checks only need ls-files and check-ignore.
case "\$1" in
  -c) shift 2 ;;
esac
root_arg=""
case "\$1" in
  -C) root_arg="\$2"; shift 2 ;;
esac
case "\$1" in
  rev-parse)
    case "${mode}" in
      clean|not-ignored|tracked|refuses) printf '%s\\n' "\${root_arg}"; exit 0 ;;
      not-a-repository) exit 128 ;;
      subdirectory) printf '%s\\n' "\${root_arg}/.."; exit 0 ;;
      *) echo "fake git: unexpected rev-parse in mode ${mode}" >&2; exit 1 ;;
    esac
    ;;
  ls-files)
    case "${mode}" in
      clean|not-ignored) exit 1 ;;
      refuses) exit 128 ;;
      tracked) exit 0 ;;
      *) echo "fake git: unexpected ls-files in mode ${mode}" >&2; exit 1 ;;
    esac
    ;;
  check-ignore)
    case "${mode}" in
      clean) exit 0 ;;
      not-ignored) exit 1 ;;
      refuses) exit 128 ;;
      tracked) exit 0 ;;
      *) echo "fake git: unexpected check-ignore in mode ${mode}" >&2; exit 1 ;;
    esac
    ;;
  *)
    echo "fake git: unexpected command \$*" >&2
    exit 1
    ;;
esac
FAKE
  chmod +x "${tmpdir}/git"
  set +e
  output="$(GIT_BIN="${tmpdir}/git" bash "${subject}" --root "${repo_root}" 2>&1)"
  status=$?
  set -e
  [[ ${status} -eq ${expected} ]] || {
    printf '%s\n' "${output}" >&2
    fail "${label}: expected exit ${expected}, got ${status}"
  }
  echo "test-verify-materialization-hygiene: PASS ${label}"
}

expect_with_needle() {
  # expect_with_needle MODE EXPECTED_EXIT NEEDLE LABEL
  local mode="$1"
  local expected="$2"
  local needle="$3"
  local label="$4"
  local output status
  cases=$((cases + 1))
  cat >"${tmpdir}/git" <<FAKE
#!/usr/bin/env bash
case "\$1" in
  -c) shift 2 ;;
esac
root_arg=""
case "\$1" in
  -C) root_arg="\$2"; shift 2 ;;
esac
case "\$1" in
  rev-parse)
    case "${mode}" in
      not-a-repository) exit 128 ;;
      subdirectory) printf '%s\\n' "\${root_arg}/.."; exit 0 ;;
      *) printf '%s\\n' "\${root_arg}"; exit 0 ;;
    esac
    ;;
  ls-files)
    case "${mode}" in
      clean|not-ignored|not-a-repository|subdirectory) exit 1 ;;
      refuses) exit 128 ;;
      tracked) exit 0 ;;
    esac
    ;;
  check-ignore)
    case "${mode}" in
      clean|not-a-repository|subdirectory) exit 0 ;;
      not-ignored) exit 1 ;;
      refuses) exit 128 ;;
      tracked) exit 0 ;;
    esac
    ;;
  *)
    echo "fake git: unexpected command \$*" >&2
    exit 1
    ;;
esac
FAKE
  chmod +x "${tmpdir}/git"
  set +e
  output="$(GIT_BIN="${tmpdir}/git" bash "${subject}" --root "${repo_root}" 2>&1)"
  status=$?
  set -e
  [[ ${status} -eq ${expected} ]] || {
    printf '%s\n' "${output}" >&2
    fail "${label}: expected exit ${expected}, got ${status}"
  }
  grep -Fq -- "${needle}" <<<"${output}" || {
    printf '%s\n' "${output}" >&2
    fail "${label}: missing ${needle}"
  }
  echo "test-verify-materialization-hygiene: PASS ${label}"
}

expect clean 0 "untracked and gitignored surfaces pass"
expect not-ignored 1 "a surface outside .gitignore fails"
expect tracked 1 "a tracked materialization fails"
expect refuses 2 "a git that refuses the repository is BLOCKED, not FAIL"

# ADV-680-R1-7: a root that is not a repository has no verdict to report, and a
# subdirectory of another repository would report that repository's verdict. Both
# are BLOCKED, so neither a stray directory nor an inherited answer can pass.
expect_with_needle not-a-repository 2 "is not a git work tree" \
  "a root that is not a repository is BLOCKED"
expect_with_needle subdirectory 2 "would be inherited from the enclosing repository" \
  "a root inside another repository is BLOCKED, not inherited"

# The refusal must say what it is, or a reader repeats the root failure by
# editing a correct .gitignore rule.
cat >"${tmpdir}/git-refuses" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  -c) shift 2 ;;
esac
case "$1" in
  -C) shift 2 ;;
esac
exit 128
FAKE
chmod +x "${tmpdir}/git-refuses"
refusal_output="$(GIT_BIN="${tmpdir}/git-refuses" bash "${subject}" --root "${repo_root}" 2>&1 || true)"
cases=$((cases + 1))
grep -Fq 'BLOCKED' <<<"${refusal_output}" ||
  fail "a git refusal did not report BLOCKED"

# ADV-680-R0-6: a git that is not there at all is the environment failing to
# answer, exactly like a git that refuses. It used to land in the "not ignored"
# branch - the shell reports 1 for a missing binary - so the rubric failed and
# named a .gitignore rule that was correct.
missing_output="$(GIT_BIN="${tmpdir}/no-such-git" bash "${subject}" --root "${repo_root}" 2>&1 || true)"
cases=$((cases + 1))
grep -Fq 'BLOCKED' <<<"${missing_output}" ||
  fail "a missing git binary did not report BLOCKED"
grep -Fq 'no-such-git' <<<"${missing_output}" ||
  fail "a missing git binary was not named"
if grep -Fq 'must be covered by .gitignore' <<<"${missing_output}"; then
  fail "a missing git binary was reported as a .gitignore rule violation"
fi

# And the real repository must pass, which is the ordinary non-root success path.
cases=$((cases + 1))
real_output="$(bash "${subject}" --root "${repo_root}" 2>&1)" || {
  printf '%s\n' "${real_output}" >&2
  fail "the shipped repository does not satisfy its own materialization rule"
}
grep -Fq 'PASS' <<<"${real_output}" || fail "the real repository did not report PASS"

echo "test-verify-materialization-hygiene: PASS (${cases} cases)"
