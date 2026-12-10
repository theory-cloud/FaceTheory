#!/usr/bin/env bash
# Purpose: prove the release-lane check-run reader binds the verdict to the run
# that reported it, and fails closed on everything it cannot prove.
#
# The reader had no behavioural test: only textual greps proved that call sites
# existed. This drives the shipped script against a fake `gh` through the
# GH_BIN seam it already exposes, so every case below is an executed control:
#
#   - a green check run reported by github-actions from the declared workflow at
#     this head passes, and the lane marks the pull request ready;
#   - `skipped` and `neutral` conclusions fail instead of counting as green;
#   - a same-named check from another app fails;
#   - a check whose details_url names a run that is not in the run listing at
#     this head fails;
#   - a truncated check-run listing fails closed instead of reporting absence;
#   - an unreadable workflow-run listing fails closed instead of being read as
#     "no run in flight";
#   - a green check that started before this lane's dispatch does not answer for
#     the dispatched attempt.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
subject="${repo_root}/scripts/sync-release-pr-checks.sh"

fail() {
  echo "test-sync-release-pr-checks: FAIL ($*)" >&2
  exit 1
}

[[ -f "${subject}" ]] || fail "missing ${subject}"

tmpdir="$(mktemp -d)"
trap 'rm -rf "${tmpdir}"' EXIT

head_sha="8d1ade0c4ff4a15b6c2ba4bdd2f4d0f5bbd6dcbb"
other_sha="0f2b3c4d5e6f708192a3b4c5d6e7f809a1b2c3d4"
pr_number="4242"
workflow="promotion-hygiene.yml"
context="promotion-hygiene"

# --- the fake gh ------------------------------------------------------------
gh_bin="${tmpdir}/gh"
cat >"${gh_bin}" <<'FAKE'
#!/usr/bin/env bash
set -euo pipefail

state="${FAKE_STATE:?}"
head_sha="${FAKE_HEAD:?}"
workflow="${FAKE_WORKFLOW:?}"

payload() {
  local name="$1"
  local path="${FAKE_DIR}/${name}"
  if [[ -f "${path}" ]]; then
    cat "${path}"
  else
    printf '%s' "$2"
  fi
}

case "$1" in
  api)
    path="$2"
    case "${path}" in
      */pulls/*)
        draft=true
        [[ -f "${state}/ready" ]] && draft=false
        printf '{"number":%s,"state":"open","draft":%s,"head":{"sha":"%s"}}\n' \
          "${FAKE_PR:-4242}" "${draft}" "${head_sha}"
        ;;
      */check-runs*|*/actions/runs*)
        # GitHub returns an empty page past the end of a listing; the fake must
        # too, or the reader's pagination guard fires instead of the case under
        # test.
        page=1
        if [[ "${path}" =~ [\?\&]page=([0-9]+) ]]; then
          page="${BASH_REMATCH[1]}"
        fi
        if [[ "${path}" == *"/check-runs"* ]]; then
          if [[ -f "${state}/dispatched" && -f "${FAKE_DIR}/checks-after.json" ]]; then
            source_json="${FAKE_DIR}/checks-after.json"
          else
            source_json="${FAKE_DIR}/checks.json"
          fi
          key="check_runs"
        else
          if [[ -f "${state}/runs-unreadable" ]]; then
            echo "gh: HTTP 502: Bad Gateway" >&2
            exit 1
          fi
          source_json="${FAKE_DIR}/runs.json"
          key="workflow_runs"
        fi
        PAGE="${page}" SOURCE_JSON="${source_json}" KEY="${key}" python3 - <<'PY'
import json
import os

page = int(os.environ["PAGE"])
with open(os.environ["SOURCE_JSON"], encoding="utf-8") as handle:
    data = json.load(handle)
entries = data.get(os.environ["KEY"]) or []
if page > 1:
    entries = []
print(json.dumps({"total_count": data.get("total_count", len(entries)), os.environ["KEY"]: entries}))
PY
        ;;
      *)
        echo "gh: unexpected api path ${path}" >&2
        exit 1
        ;;
    esac
    ;;
  workflow)
    [[ "$2" == "run" ]] || { echo "gh: unexpected workflow call" >&2; exit 1; }
    touch "${state}/dispatched"
    echo "dispatched"
    ;;
  pr)
    case "$2" in
      ready)
        if [[ "${3:-}" == *"--undo"* || "${4:-}" == "--undo" || "${5:-}" == "--undo" ]]; then
          rm -f "${state}/ready"
        else
          touch "${state}/ready"
        fi
        ;;
      view)
        payload rollup.json '{"statusCheckRollup":null}'
        ;;
      list)
        echo "1"
        ;;
      *)
        echo "gh: unexpected pr call $2" >&2
        exit 1
        ;;
    esac
    ;;
  *)
    echo "gh: unexpected command $1" >&2
    exit 1
    ;;
esac
FAKE
chmod +x "${gh_bin}"

# The lane declaration the subject reads: one required context, the shipped one.
config="${tmpdir}/release-lane.json"
cat >"${config}" <<JSON
{
  "schemaVersion": 1,
  "requiredContexts": {
    "premain": [{"context": "${context}", "workflow": "${workflow}", "job": "${context}"}]
  },
  "generatedReleasePullRequests": [
    {"workflow": "prerelease-pr.yml", "base": "premain", "head": "release-please--branches--premain"}
  ]
}
JSON

cases=0

# run_case LABEL EXPECTED(pass|fail) [MESSAGE]
run_case() {
  local label="$1"
  local expected="$2"
  local expected_message="${3:-}"
  local output status
  cases=$((cases + 1))
  set +e
  output="$(
    PATH="${PATH}" \
      GH_BIN="${gh_bin}" \
      FAKE_DIR="${fixture}" \
      FAKE_STATE="${state}" \
      FAKE_HEAD="${head_sha}" \
      FAKE_WORKFLOW="${workflow}" \
      FAKE_PR="${pr_number}" \
      RELEASE_PR_CHECK_INTERVAL_SECONDS=0 \
      RELEASE_PR_DISPATCH_ATTEMPTS=1 \
      RELEASE_PR_DISPATCH_SKEW_SECONDS=0 \
      RELEASE_PR_CHECK_TIMEOUT_SECONDS=2 \
      bash "${subject}" \
        --repo theory-cloud/FaceTheory \
        --head-branch release-please--branches--premain \
        --pr "${pr_number}" \
        --config "${config}" 2>&1
  )"
  status=$?
  set -e
  if [[ "${expected}" == "pass" ]]; then
    [[ ${status} -eq 0 ]] || {
      printf '%s\n' "${output}" >&2
      fail "${label}: expected the lane to pass, got exit ${status}"
    }
    grep -Fq "green at ${head_sha}" <<<"${output}" ||
      fail "${label}: the lane passed without naming the green head"
  else
    [[ ${status} -ne 0 ]] || {
      printf '%s\n' "${output}" >&2
      fail "${label}: expected the lane to fail, got exit 0"
    }
    if [[ -n "${expected_message}" ]]; then
      grep -Fq -- "${expected_message}" <<<"${output}" || {
        printf '%s\n' "${output}" >&2
        fail "${label}: missing ${expected_message}"
      }
    fi
  fi
  echo "test-sync-release-pr-checks: PASS ${label}"
}

new_fixture() {
  fixture="${tmpdir}/$1"
  state="${fixture}/state"
  mkdir -p "${fixture}" "${state}"
}

write_runs() {
  # write_runs SHA PATH STATUS
  cat >"${fixture}/runs.json" <<JSON
{"total_count": 1, "workflow_runs": [
  {"id": 9911, "path": ".github/workflows/$2", "head_sha": "$1", "status": "$3", "run_attempt": 1}
]}
JSON
}

write_check() {
  # write_check NAME APP_JSON DETAILS_URL CONCLUSION STARTED_AT [FILE]
  local file="${6:-checks.json}"
  cat >"${fixture}/${file}" <<JSON
{"total_count": 1, "check_runs": [
  {"name": "$1", "app": $2, "details_url": "$3", "status": "completed",
   "conclusion": "$4", "started_at": "$5"}
]}
JSON
}

app_actions='{"slug":"github-actions"}'
app_foreign='{"slug":"some-other-ci"}'
green_url="https://github.com/theory-cloud/FaceTheory/actions/runs/9911/job/5501"

# 1. An honest green check from the declared workflow at this head.
new_fixture green
write_runs "${head_sha}" "${workflow}" completed
write_check "${context}" "${app_actions}" "${green_url}" success "2026-12-09T10:00:00Z"
run_case "a green check from the declared workflow at this head passes" pass

# 2. A skipped check run is not a green context.
new_fixture skipped
write_runs "${head_sha}" "${workflow}" completed
write_check "${context}" "${app_actions}" "${green_url}" skipped "2026-12-09T10:00:00Z"
run_case "a skipped check run fails instead of counting as green" fail \
  "certifies no run"

# 3. Neither is a neutral one.
new_fixture neutral
write_runs "${head_sha}" "${workflow}" completed
write_check "${context}" "${app_actions}" "${green_url}" neutral "2026-12-09T10:00:00Z"
run_case "a neutral check run fails instead of counting as green" fail \
  "certifies no run"

# 4. Another app reporting the same context name is not this lane's context.
new_fixture foreign-app
write_runs "${head_sha}" "${workflow}" completed
write_check "${context}" "${app_foreign}" "${green_url}" success "2026-12-09T10:00:00Z"
run_case "a same-named check from another app fails" fail \
  "no .github/workflows/${workflow} run at this head"

# 5. A check whose run is not in the listing at this head is not bound.
new_fixture unbound-run
write_runs "${other_sha}" "${workflow}" completed
write_check "${context}" "${app_actions}" "${green_url}" success "2026-12-09T10:00:00Z"
run_case "a check bound to no run at this head fails" fail \
  "no .github/workflows/${workflow} run at this head"

# 6. A truncated check-run listing is not an absent context.
new_fixture truncated
write_runs "${head_sha}" "${workflow}" completed
cat >"${fixture}/checks.json" <<JSON
{"total_count": 101, "check_runs": [
  {"name": "some-unrelated-context", "app": ${app_actions},
   "details_url": "${green_url}", "status": "completed",
   "conclusion": "success", "started_at": "2026-12-09T10:00:00Z"}
]}
JSON
run_case "a truncated check-run listing fails closed" fail "listing is truncated"

# 7. An unreadable run listing is not "no run in flight".
new_fixture runs-unreadable
mkdir -p "${state}"
touch "${state}/runs-unreadable"
write_check "${context}" "${app_actions}" "${green_url}" success "2026-12-09T10:00:00Z"
run_case "an unreadable run listing fails closed" fail "cannot read the check-run or workflow-run listing"

# 8. A green check that predates this lane's dispatch does not answer for the
#    dispatched attempt: the first read has no check, the lane dispatches, and
#    the only green check it can then see started before that dispatch.
new_fixture stale-attempt
write_runs "${head_sha}" "${workflow}" completed
cat >"${fixture}/checks.json" <<JSON
{"total_count": 0, "check_runs": []}
JSON
write_check "${context}" "${app_actions}" "${green_url}" success "2020-01-01T00:00:00Z" checks-after.json
run_case "a pre-dispatch attempt does not certify the dispatched one" fail \
  "only a pre-dispatch attempt is green"

echo "test-sync-release-pr-checks: PASS (${cases} cases)"
