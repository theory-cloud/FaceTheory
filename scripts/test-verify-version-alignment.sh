#!/usr/bin/env bash
# Controls for `scripts/verify-version-alignment.sh`.
#
# Two things are pinned here, because the script failed both:
#
# 1. The shell contract. The script is the alignment gate a contributor, an agent
#    and CI all run before a staging PR, and `#!/usr/bin/env bash` resolves to
#    `/bin/bash` 3.2.57 on a macOS host. A Bash-4-only array read made that run
#    exit 127 with an unhelpful "command not found" and no verdict line, so the
#    last check in the file was unreachable on the host that runs it most. The
#    cases below execute the whole script — including the tag check that sits at
#    the end — under every Bash this host has, and assert the source stays inside
#    the Bash 3.2 floor.
# 2. The version/manifest semantics. Every check still fails on the drift it
#    describes, with the message it printed before; aligning the manifests is not
#    a way to make a real drift pass.
#
# This script keeps the same floor it checks for, because the Makefile target runs
# it with the host `bash`.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script_path="${repo_root}/scripts/verify-version-alignment.sh"
current_case="startup"
tmp_root=""

fail() {
  echo "test-verify-version-alignment: FAIL ($*)"
  exit 1
}

cleanup() {
  if [[ -n "${tmp_root}" ]] && [[ -d "${tmp_root}" ]]; then
    rm -rf "${tmp_root}"
  fi
}

trap 'fail "${current_case}: command failed at line ${LINENO}: ${BASH_COMMAND}"' ERR
trap cleanup EXIT

assert_contains() {
  local haystack="$1"
  local needle="$2"
  local label="$3"

  if [[ "${haystack}" != *"${needle}"* ]]; then
    fail "${label} missing '${needle}'; output was: ${haystack}"
  fi
}

assert_not_contains() {
  local haystack="$1"
  local needle="$2"
  local label="$3"

  if [[ "${haystack}" == *"${needle}"* ]]; then
    fail "${label} unexpectedly contains '${needle}'; output was: ${haystack}"
  fi
}

run_case() {
  local label="$1"
  local bash_bin="$2"
  local work_dir="$3"
  local expected_status="$4"
  local expected_text="$5"

  current_case="${label}"
  local output=""
  local status=0
  output="$(cd "${work_dir}" && "${bash_bin}" scripts/verify-version-alignment.sh 2>&1)" || status=$?

  if [[ "${expected_status}" == "pass" ]]; then
    if [[ "${status}" -ne 0 ]]; then
      fail "${label} must pass under ${bash_bin}, but exited ${status}: ${output}"
    fi
    assert_contains "${output}" "version-alignment: PASS" "${label}"
  else
    if [[ "${status}" -eq 0 ]]; then
      fail "${label} must fail under ${bash_bin}, but exited 0: ${output}"
    fi
    assert_contains "${output}" "${expected_text}" "${label}"
  fi

  # No shell may reach the check through a missing builtin: that was the failure.
  assert_not_contains "${output}" "command not found" "${label}"
}

bash_major() {
  "$1" -c 'printf "%s" "${BASH_VERSINFO[0]}"' 2>/dev/null || printf ""
}

set_json_version() {
  local work_dir="$1"
  local relative_path="$2"
  local version="$3"

  VERSION_TO_SET="${version}" python3 - "${work_dir}/${relative_path}" <<'PY'
import json
import os
import sys

path = sys.argv[1]
data = json.loads(open(path, encoding="utf-8").read())
data["version"] = os.environ["VERSION_TO_SET"]
packages = data.get("packages")
if isinstance(packages, dict) and isinstance(packages.get(""), dict):
    packages[""]["version"] = os.environ["VERSION_TO_SET"]
open(path, "w", encoding="utf-8").write(json.dumps(data, indent=2) + "\n")
PY
}

set_manifest_version() {
  local work_dir="$1"
  local relative_path="$2"
  local version="$3"

  VERSION_TO_SET="${version}" python3 - "${work_dir}/${relative_path}" <<'PY'
import json
import os
import sys

path = sys.argv[1]
data = json.loads(open(path, encoding="utf-8").read())
data["."] = os.environ["VERSION_TO_SET"]
open(path, "w", encoding="utf-8").write(json.dumps(data, indent=2) + "\n")
PY
}

git_identity() {
  git -C "$1" \
    -c user.name="FaceTheory version-alignment controls" \
    -c user.email="controls@facetheory.invalid" \
    -c commit.gpgSign=false \
    -c tag.gpgSign=false \
    -c core.hooksPath=/dev/null \
    "${@:2}"
}

# A fixture tree holding exactly the files the script reads. The real files are
# copied, so the docs snippets this check greps for match the tree's own version.
setup_fixture() {
  local work_dir="$1"

  mkdir -p "${work_dir}/scripts" "${work_dir}/docs" "${work_dir}/ts"
  cp "${repo_root}/VERSION" "${work_dir}/VERSION"
  cp "${repo_root}/README.md" "${work_dir}/README.md"
  cp "${repo_root}/ts/package.json" "${work_dir}/ts/package.json"
  cp "${repo_root}/ts/package-lock.json" "${work_dir}/ts/package-lock.json"
  cp "${repo_root}/ts/README.md" "${work_dir}/ts/README.md"
  cp "${repo_root}/.release-please-manifest.json" "${work_dir}/.release-please-manifest.json"
  cp "${repo_root}/.release-please-manifest.premain.json" "${work_dir}/.release-please-manifest.premain.json"
  cp "${repo_root}/docs/README.md" "${work_dir}/docs/README.md"
  cp "${repo_root}/docs/api-reference.md" "${work_dir}/docs/api-reference.md"
  cp "${repo_root}/docs/getting-started.md" "${work_dir}/docs/getting-started.md"
  cp "${repo_root}/scripts/read-version.sh" "${work_dir}/scripts/read-version.sh"
  cp "${script_path}" "${work_dir}/scripts/verify-version-alignment.sh"
  chmod +x "${work_dir}/scripts/read-version.sh" "${work_dir}/scripts/verify-version-alignment.sh"

  git -C "${work_dir}" init -q
  git_identity "${work_dir}" add --all
  git_identity "${work_dir}" commit -m "fixture" >/dev/null
}

# ------------------------------------------------------------------- fixtures

current_case="shell contract"
assert_contains "$(head -n 1 "${script_path}")" '#!/usr/bin/env bash' "shebang"

version="$(cd "${repo_root}" && ./scripts/read-version.sh)"
if [[ -z "${version}" ]]; then
  fail "could not read VERSION"
fi
expected_version="${version}"

tmp_root="$(mktemp -d "${TMPDIR:-/tmp}/facetheory-version-alignment.XXXXXX")"

# ------------------------------------------------------------------- shell matrix

# Every Bash on this host runs the whole script. `/bin/bash` is the 3.2 the macOS
# floor is about; a 4/5 install is the CI-shaped shell. At least one must exist.
shells_ran=0
shells_seen=""
for candidate in /bin/bash /usr/local/bin/bash /opt/homebrew/bin/bash "$(command -v bash || true)"; do
  if [[ -z "${candidate}" ]] || [[ ! -x "${candidate}" ]]; then
    continue
  fi
  major="$(bash_major "${candidate}")"
  if [[ -z "${major}" ]]; then
    continue
  fi
  resolved="$(cd "$(dirname "${candidate}")" && pwd)/$(basename "${candidate}")"
  case " ${shells_seen} " in
    *" ${resolved} "*)
      continue
      ;;
  esac
  shells_seen="${shells_seen} ${resolved}"

  shells_ran=$((shells_ran + 1))
  aligned="${tmp_root}/aligned-${shells_ran}"
  setup_fixture "${aligned}"

  run_case "aligned fixture under ${resolved} (bash ${major})" "${resolved}" "${aligned}" pass ""

  # The tag check is the last thing the script does, so exercising it under this
  # shell proves the whole body was reachable — the regression was exactly this
  # check being unreachable after an earlier exit 127.
  git_identity "${aligned}" tag "v${expected_version}" >/dev/null
  run_case "matching tag under ${resolved} (bash ${major})" "${resolved}" "${aligned}" pass ""

  git_identity "${aligned}" tag "v0.0.0-stale" >/dev/null
  run_case "mismatched tag under ${resolved} (bash ${major})" "${resolved}" "${aligned}" fail \
    "version-alignment: FAIL (tag v0.0.0-stale != v${expected_version})"
done

if [[ "${shells_ran}" -eq 0 ]]; then
  fail "no usable bash found to run the alignment check"
fi

host_bash_major="$(bash_major /bin/bash)"
if [[ "${host_bash_major}" != "3" ]]; then
  echo "test-verify-version-alignment: note (/bin/bash is ${host_bash_major}.x here, so the Bash 3.2 execution case did not run; the source-floor controls above still hold)"
fi

# ---------------------------------------------------------------------- semantics

work="${tmp_root}/semantics"
setup_fixture "${work}"
bash_bin="/bin/bash"
if [[ ! -x "${bash_bin}" ]]; then
  bash_bin="$(command -v bash)"
fi

set_json_version "${work}" "ts/package.json" "9.9.9"
run_case "ts/package.json drift" "${bash_bin}" "${work}" fail \
  "version-alignment: FAIL (ts/package.json 9.9.9 != ${expected_version})"
cp "${repo_root}/ts/package.json" "${work}/ts/package.json"

set_manifest_version "${work}" ".release-please-manifest.json" "0.0.1"
run_case "stable manifest behind VERSION" "${bash_bin}" "${work}" fail \
  "version-alignment: FAIL (.release-please-manifest.json 0.0.1 != stable VERSION ${expected_version})"
cp "${repo_root}/.release-please-manifest.json" "${work}/.release-please-manifest.json"

set_manifest_version "${work}" ".release-please-manifest.premain.json" "0.0.1"
run_case "premain manifest drift" "${bash_bin}" "${work}" fail \
  "version-alignment: FAIL (.release-please-manifest.premain.json 0.0.1 must align to release-candidate base ${expected_version})"
cp "${repo_root}/.release-please-manifest.premain.json" "${work}/.release-please-manifest.premain.json"

set_json_version "${work}" "ts/package-lock.json" "0.0.1"
run_case "package-lock drift" "${bash_bin}" "${work}" fail \
  "version-alignment: FAIL (ts/package-lock.json 0.0.1 != ${expected_version})"
cp "${repo_root}/ts/package-lock.json" "${work}/ts/package-lock.json"

sed -i.bak "s/## Install v${expected_version}/## Install v0.0.0/" "${work}/README.md"
rm -f "${work}/README.md.bak"
run_case "docs install snippet drift" "${bash_bin}" "${work}" fail \
  "README.md missing ## Install v${expected_version}"
cp "${repo_root}/README.md" "${work}/README.md"

printf "5.3\n" > "${work}/VERSION"
run_case "malformed VERSION" "${bash_bin}" "${work}" fail \
  "version-alignment: FAIL (VERSION '5.3' must match X.Y.Z, X.Y.Z-rc, or X.Y.Z-rc.N)"
cp "${repo_root}/VERSION" "${work}/VERSION"

run_case "aligned fixture after every repair" "${bash_bin}" "${work}" pass ""

# ------------------------------------------------------------------ floor controls

# Behaviour first (the shell matrix above), then the source reading, so a
# reintroduced Bash-4-only builtin is reported as the unreachable check it becomes
# and not only as a string in the file.
current_case="shell floor"

# Strip whole-line comments: the script's own shell-contract note names the
# builtins it refuses to use, and a source scan must read code, not prose.
script_code="$(sed -e 's/[[:space:]]*#.*$//' "${script_path}" | tr '\n' ' ')"
for bash4_only in 'mapfile' 'readarray' 'declare -A' 'declare -a' '${var^^}' '${var,,}'; do
  if [[ "${script_code}" == *"${bash4_only}"* ]]; then
    fail "${script_path} uses the Bash-4-only ${bash4_only}; this check must run on the Bash 3.2 a macOS host resolves"
  fi
done

echo "test-verify-version-alignment: PASS (${shells_ran} bash binaries, ${expected_version})"
