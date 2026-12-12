#!/usr/bin/env bash
# Purpose: control for the TheoryCloud subtree staging root.
#
# The subtree sync stages the repository into a directory and then prunes the
# destination with `s3 sync --delete`. Two things about that directory are
# therefore load-bearing:
#
#   1. *Where it is.* It used to be a fixed path under /tmp, which on a hosted
#      runner is shared by every job on the machine. A collision there is not a
#      slow path, it is a delete of somebody else's tree. The default now prefers
#      the runner's own temp directory, then the session's, then /tmp, and always
#      in a dedicated subdirectory.
#   2. *What it is.* `require_private_dir` refuses a symlink, a foreign owner and
#      a group/world-writable directory. That guard is not weakened by the move:
#      the parent being private says nothing about the child, so the child is
#      still checked on its own.
#
# Every claim below is asserted against behaviour -- the path the helper actually
# reported, and the exit status and message it actually produced -- not against
# prose or a grep of the script.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
sync_script="${repo_root}/scripts/sync_theorycloud_facetheory_subtree.sh"
workflow="${repo_root}/.github/workflows/theorycloud-facetheory-subtree-publish.yml"

fail() {
  echo "test-sync-theorycloud-subtree-output-dir: FAIL ($*)" >&2
  exit 1
}

scratch="$(mktemp -d "${TMPDIR:-/tmp}/facetheory-subtree-outdir.XXXXXX")"
created_tmp_default=false
tmp_default="/tmp/facetheory-theorycloud-$(id -u)"
if [[ ! -e "${tmp_default}" ]]; then
  created_tmp_default=true
fi
cleanup() {
  chmod -R u+rwX "${scratch}" 2>/dev/null || true
  rm -rf "${scratch}"
  if [[ "${created_tmp_default}" == "true" ]]; then
    chmod -R u+rwX "${tmp_default}" 2>/dev/null || true
    rm -rf "${tmp_default}"
  fi
}
trap cleanup EXIT

echo "scratch: ${scratch}"

# The dry run stages for real and then prints its plan; `source=` is the staged
# subtree, so its parent is the staging root the helper computed.
staged_root_for() {
  local output
  # The gate command exports THEORYCLOUD_FACETHEORY_SUBTREE_OUTPUT_DIR, and an
  # explicit output dir legitimately wins over the default. Clearing it here is
  # what makes the default the thing under test.
  output="$(env "$@" THEORYCLOUD_FACETHEORY_SUBTREE_OUTPUT_DIR= \
    THEORYCLOUD_S3_SYNC_DRY_RUN=true bash "${sync_script}" --stage lab 2>&1)" || {
    printf '%s\n' "${output}" >&2
    return 1
  }
  printf '%s\n' "${output}" | sed -n 's|^source=\(.*\)/facetheory/$|\1|p'
}

expect_fail() {
  local label="$1"
  local needle="$2"
  shift 2
  local output status
  set +e
  output="$(env "$@" THEORYCLOUD_S3_SYNC_DRY_RUN=true bash "${sync_script}" --stage lab 2>&1)"
  status=$?
  set -e
  [[ ${status} -ne 0 ]] || fail "${label}: expected a refusal, got exit 0"
  grep -Fq -- "${needle}" <<<"${output}" || {
    printf '%s\n' "${output}" >&2
    fail "${label}: missing ${needle}"
  }
  echo "test-sync-theorycloud-subtree-output-dir: PASS ${label}"
}

# 1. RUNNER_TEMP wins, and the tree lands in its own subdirectory.
runner_temp="${scratch}/runner-temp"
mkdir -p "${runner_temp}"
got="$(staged_root_for "RUNNER_TEMP=${runner_temp}" "TMPDIR=${scratch}/session-temp" "HOME=${HOME}")" ||
  fail "the dry run failed under RUNNER_TEMP"
want="${runner_temp}/facetheory-theorycloud-$(id -u)/subtree"
[[ "${got}" == "${want}" ]] || fail "RUNNER_TEMP default is ${got:-<none>}, expected ${want}"
echo "test-sync-theorycloud-subtree-output-dir: PASS RUNNER_TEMP is preferred (${got})"

# 2. TMPDIR is next when the runner names no temp directory.
session_temp="${scratch}/session-temp"
mkdir -p "${session_temp}"
got="$(staged_root_for "RUNNER_TEMP=" "TMPDIR=${session_temp}")" ||
  fail "the dry run failed under TMPDIR"
want="${session_temp}/facetheory-theorycloud-$(id -u)/subtree"
[[ "${got}" == "${want}" ]] || fail "TMPDIR default is ${got:-<none>}, expected ${want}"
echo "test-sync-theorycloud-subtree-output-dir: PASS TMPDIR is preferred when RUNNER_TEMP is unset (${got})"

# 3. /tmp is the last resort, and it is still a dedicated subdirectory rather
#    than the bare fixed path the workflow used to pass.
got="$(staged_root_for "RUNNER_TEMP=" "TMPDIR=")" || fail "the dry run failed with both unset"
want="${tmp_default}/subtree"
[[ "${got}" == "${want}" ]] || fail "/tmp default is ${got:-<none>}, expected ${want}"
[[ "${got}" != "/tmp/facetheory-theorycloud" ]] ||
  fail "the default fell back to the shared fixed path /tmp/facetheory-theorycloud"
echo "test-sync-theorycloud-subtree-output-dir: PASS /tmp is the last resort, in a dedicated subdirectory (${got})"

# 4. A symlinked staging root still fails closed, exactly as before the move.
mkdir -p "${scratch}/real-root"
ln -sfn "${scratch}/real-root" "${scratch}/linked-root"
expect_fail "a symlinked output directory is refused" "output directory is a symlink" \
  "RUNNER_TEMP=" "TMPDIR=" "THEORYCLOUD_FACETHEORY_SUBTREE_OUTPUT_DIR=${scratch}/linked-root"

# 5. A group/world-writable staging root still fails closed.
shared="${scratch}/shared-root"
mkdir -p "${shared}"
chmod 0777 "${shared}"
expect_fail "a shared-writable output directory is refused" "group/world writable" \
  "RUNNER_TEMP=" "TMPDIR=" "THEORYCLOUD_FACETHEORY_SUBTREE_OUTPUT_DIR=${shared}"

# 6. The publisher workflow names the runner temp dir and no longer names the
#    shared fixed path. This is the half a behaviour test cannot reach: the
#    workflow is what CI actually runs.
grep -Fq -- '--output "${RUNNER_TEMP}/facetheory-theorycloud/subtree"' "${workflow}" ||
  fail "the publisher workflow does not stage under \${RUNNER_TEMP}/facetheory-theorycloud/subtree"
if grep -Fq -- '--output /tmp/facetheory-theorycloud' "${workflow}"; then
  fail "the publisher workflow still stages at the shared fixed path /tmp/facetheory-theorycloud"
fi
echo "test-sync-theorycloud-subtree-output-dir: PASS the publisher workflow stages under RUNNER_TEMP"

echo "test-sync-theorycloud-subtree-output-dir: PASS"
