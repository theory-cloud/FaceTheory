#!/usr/bin/env bash
# Purpose: prove the npm-audit security gate (a) retries only unusable registry
# results, (b) stays bounded and fails closed when the registry never answers,
# (c) still fails on a real, non-allowlisted finding without retrying, (d)
# honours a scoped, self-expiring allowlist exception ONLY for the exact
# bundled package, version, node path, advisory set, and project it names, and
# (e) lets a transitive-only parent entry inherit an allowance only when every
# dependency it names is itself allowed and it carries no advisory of its own,
# (f) refuses an aws-cdk-lib bundled minimatch carrying the retired
# GHSA-3924-r96c-gp9w against the repository's own allowlist, which carries no
# entry for that advisory, and
# (g) honours the scoped, self-expiring entries the repository's allowlist does
# carry — operator ruling 2026-12-30, SEC-2 bundled minimatch Option A, extended by
# the 2026-12-31 bundled-dependency ruling: the bundled aws-cdk-lib minimatch node
# at 11.0.12 for GHSA-p9q2-3w37-w9wr, GHSA-69rp-mmxg-f33g and GHSA-x3pc-7mcg-p4r2,
# and the bundled aws-cdk-lib @isaacs/nonrecursive-glob-match node at 1.1.0 for
# GHSA-69rp-mmxg-f33g, both until 2027-01-06 — and refuses everything outside them:
# a different version at either node, a non-bundled node, a second node, an
# advisory outside the entry's ids, a fourth project, and either entry on and
# after its own expiry date.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script_path="${repo_root}/scripts/verify-npm-audit.sh"

fail() {
  echo "test-verify-npm-audit: FAIL ($*)"
  exit 1
}

tmpdir="$(mktemp -d)"
trap 'rm -rf "${tmpdir}"' EXIT

# A scratch repository root so the gate under test scans fake lockfiles and a
# fake allowlist, never the real ones.
fake_root="${tmpdir}/root"
mkdir -p \
  "${fake_root}/scripts" \
  "${fake_root}/gov-infra/planning" \
  "${fake_root}/ts" \
  "${fake_root}/infra/apptheory-ssr-site" \
  "${fake_root}/infra/apptheory-ssg-isr-site"
cp "${script_path}" "${fake_root}/scripts/verify-npm-audit.sh"
printf '%s\n' '# no allowlist entries in this scratch root' > \
  "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt"
for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
  printf '%s\n' '{"name":"scratch","lockfileVersion":3}' > "${fake_root}/${project}/package-lock.json"
done

bin_dir="${tmpdir}/bin"
mkdir -p "${bin_dir}"
cat > "${bin_dir}/npm" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
# One counter per scanned project, keyed by the directory the gate cds into.
count_file="${FAKE_NPM_STATE}-$(basename "${PWD}")"
attempt=0
if [[ -f "${count_file}" ]]; then
  attempt="$(cat "${count_file}")"
fi
attempt=$((attempt + 1))
printf '%s\n' "${attempt}" > "${count_file}"
case "${FAKE_NPM_MODE}" in
  flaky)
    if (( attempt < 2 )); then
      printf '%s\n' 'not-json: registry unavailable'
      exit 1
    fi
    printf '%s\n' '{"vulnerabilities":{}}'
    ;;
  dead)
    printf '%s\n' 'not-json: registry unavailable'
    exit 1
    ;;
  vulnerable)
    printf '%s\n' '{"vulnerabilities":{"evil-pkg":{"severity":"high","via":[{"url":"https://github.com/advisories/GHSA-9999-9999-9999"}]}}}'
    exit 1
    ;;
  bundled-ok|bundled-version-drift|bundled-project-scope|bundled-expired)
    printf '%s\n' '{"vulnerabilities":{"brace-expansion":{"name":"brace-expansion","severity":"high","via":[{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-q2hr-2g5m-vwhr"},{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-qhr7-859c-m2p7"},{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-6j4f-fj2g-mc7p"}],"nodes":["node_modules/aws-cdk-lib/node_modules/brace-expansion"]}}}'
    exit 1
    ;;
  bundled-nonbundled-node)
    printf '%s\n' '{"vulnerabilities":{"brace-expansion":{"name":"brace-expansion","severity":"high","via":[{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-q2hr-2g5m-vwhr"}],"nodes":["node_modules/brace-expansion"]}}}'
    exit 1
    ;;
  bundled-advisory-drift)
    printf '%s\n' '{"vulnerabilities":{"brace-expansion":{"name":"brace-expansion","severity":"high","via":[{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-q2hr-2g5m-vwhr"},{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-9999-9999-9999"}],"nodes":["node_modules/aws-cdk-lib/node_modules/brace-expansion"]}}}'
    exit 1
    ;;
  bundled-other-package)
    printf '%s\n' '{"vulnerabilities":{"minimatch":{"name":"minimatch","severity":"high","via":[{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-q2hr-2g5m-vwhr"}],"nodes":["node_modules/aws-cdk-lib/node_modules/brace-expansion"]}}}'
    exit 1
    ;;
  bundled-chain)
    printf '%s\n' '{"vulnerabilities":{"brace-expansion":{"name":"brace-expansion","severity":"high","via":[{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-q2hr-2g5m-vwhr"},{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-qhr7-859c-m2p7"},{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-6j4f-fj2g-mc7p"}],"nodes":["node_modules/aws-cdk-lib/node_modules/brace-expansion"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"high","via":["brace-expansion"],"nodes":["node_modules/aws-cdk-lib"]},"@theory-cloud/apptheory-cdk":{"name":"@theory-cloud/apptheory-cdk","severity":"high","via":["aws-cdk-lib"],"nodes":["node_modules/@theory-cloud/apptheory-cdk"]}}}'
    exit 1
    ;;
  bundled-chain-own-advisory)
    printf '%s\n' '{"vulnerabilities":{"brace-expansion":{"name":"brace-expansion","severity":"high","via":[{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-q2hr-2g5m-vwhr"}],"nodes":["node_modules/aws-cdk-lib/node_modules/brace-expansion"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"high","via":[{"name":"aws-cdk-lib","url":"https://github.com/advisories/GHSA-9999-9999-9999"},"brace-expansion"],"nodes":["node_modules/aws-cdk-lib"]}}}'
    exit 1
    ;;
  bundled-chain-unallowed)
    printf '%s\n' '{"vulnerabilities":{"brace-expansion":{"name":"brace-expansion","severity":"high","via":[{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-q2hr-2g5m-vwhr"}],"nodes":["node_modules/aws-cdk-lib/node_modules/brace-expansion"]},"evil-pkg":{"name":"evil-pkg","severity":"high","via":[{"name":"evil-pkg","url":"https://github.com/advisories/GHSA-9999-9999-9999"}],"nodes":["node_modules/evil-pkg"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"high","via":["evil-pkg"],"nodes":["node_modules/aws-cdk-lib"]}}}'
    exit 1
    ;;
  bundled-chain-orphan)
    printf '%s\n' '{"vulnerabilities":{"brace-expansion":{"name":"brace-expansion","severity":"high","via":[{"name":"brace-expansion","url":"https://github.com/advisories/GHSA-q2hr-2g5m-vwhr"}],"nodes":["node_modules/aws-cdk-lib/node_modules/brace-expansion"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"high","via":["not-reported"],"nodes":["node_modules/aws-cdk-lib"]}}}'
    exit 1
    ;;
  bundled-minimatch-affected)
    printf '%s\n' '{"vulnerabilities":{"minimatch":{"name":"minimatch","severity":"high","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-3924-r96c-gp9w"}],"nodes":["node_modules/aws-cdk-lib/node_modules/minimatch"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"high","via":["minimatch"],"nodes":["node_modules/aws-cdk-lib"]},"@theory-cloud/apptheory-cdk":{"name":"@theory-cloud/apptheory-cdk","severity":"high","via":["aws-cdk-lib"],"nodes":["node_modules/@theory-cloud/apptheory-cdk"]}}}'
    exit 1
    ;;
  minimatch-bundled-ok)
    printf '%s\n' '{"vulnerabilities":{"minimatch":{"name":"minimatch","severity":"moderate","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-p9q2-3w37-w9wr"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-x3pc-7mcg-p4r2"}],"nodes":["node_modules/aws-cdk-lib/node_modules/minimatch"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"moderate","via":["minimatch"],"nodes":["node_modules/aws-cdk-lib"]},"@theory-cloud/apptheory-cdk":{"name":"@theory-cloud/apptheory-cdk","severity":"moderate","via":["aws-cdk-lib"],"nodes":["node_modules/@theory-cloud/apptheory-cdk"]}}}'
    exit 1
    ;;
  bundled-pair-ok|bundled-pair-isaacs-expired|bundled-pair-minimatch-expired)
    printf '%s\n' '{"vulnerabilities":{"@isaacs/nonrecursive-glob-match":{"name":"@isaacs/nonrecursive-glob-match","severity":"moderate","via":[{"name":"@isaacs/nonrecursive-glob-match","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"}],"nodes":["node_modules/aws-cdk-lib/node_modules/@isaacs/nonrecursive-glob-match"]},"minimatch":{"name":"minimatch","severity":"moderate","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-p9q2-3w37-w9wr"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-x3pc-7mcg-p4r2"}],"nodes":["node_modules/aws-cdk-lib/node_modules/minimatch"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"moderate","via":["minimatch"],"nodes":["node_modules/aws-cdk-lib"]},"@theory-cloud/apptheory-cdk":{"name":"@theory-cloud/apptheory-cdk","severity":"moderate","via":["aws-cdk-lib"],"nodes":["node_modules/@theory-cloud/apptheory-cdk"]}}}'
    exit 1
    ;;
  bundled-pair-isaacs-nonbundled)
    printf '%s\n' '{"vulnerabilities":{"@isaacs/nonrecursive-glob-match":{"name":"@isaacs/nonrecursive-glob-match","severity":"moderate","via":[{"name":"@isaacs/nonrecursive-glob-match","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"}],"nodes":["node_modules/@isaacs/nonrecursive-glob-match"]},"minimatch":{"name":"minimatch","severity":"moderate","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-p9q2-3w37-w9wr"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-x3pc-7mcg-p4r2"}],"nodes":["node_modules/aws-cdk-lib/node_modules/minimatch"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"moderate","via":["minimatch"],"nodes":["node_modules/aws-cdk-lib"]},"@theory-cloud/apptheory-cdk":{"name":"@theory-cloud/apptheory-cdk","severity":"moderate","via":["aws-cdk-lib"],"nodes":["node_modules/@theory-cloud/apptheory-cdk"]}}}'
    exit 1
    ;;
  bundled-pair-isaacs-version-drift)
    printf '%s\n' '{"vulnerabilities":{"@isaacs/nonrecursive-glob-match":{"name":"@isaacs/nonrecursive-glob-match","severity":"moderate","via":[{"name":"@isaacs/nonrecursive-glob-match","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"}],"nodes":["node_modules/aws-cdk-lib/node_modules/@isaacs/nonrecursive-glob-match"]},"minimatch":{"name":"minimatch","severity":"moderate","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-p9q2-3w37-w9wr"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-x3pc-7mcg-p4r2"}],"nodes":["node_modules/aws-cdk-lib/node_modules/minimatch"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"moderate","via":["minimatch"],"nodes":["node_modules/aws-cdk-lib"]},"@theory-cloud/apptheory-cdk":{"name":"@theory-cloud/apptheory-cdk","severity":"moderate","via":["aws-cdk-lib"],"nodes":["node_modules/@theory-cloud/apptheory-cdk"]}}}'
    exit 1
    ;;
  bundled-pair-isaacs-extra-advisory)
    printf '%s\n' '{"vulnerabilities":{"@isaacs/nonrecursive-glob-match":{"name":"@isaacs/nonrecursive-glob-match","severity":"moderate","via":[{"name":"@isaacs/nonrecursive-glob-match","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"},{"name":"@isaacs/nonrecursive-glob-match","url":"https://github.com/advisories/GHSA-9999-9999-9999"}],"nodes":["node_modules/aws-cdk-lib/node_modules/@isaacs/nonrecursive-glob-match"]},"minimatch":{"name":"minimatch","severity":"moderate","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-p9q2-3w37-w9wr"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-69rp-mmxg-f33g"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-x3pc-7mcg-p4r2"}],"nodes":["node_modules/aws-cdk-lib/node_modules/minimatch"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"moderate","via":["minimatch"],"nodes":["node_modules/aws-cdk-lib"]},"@theory-cloud/apptheory-cdk":{"name":"@theory-cloud/apptheory-cdk","severity":"moderate","via":["aws-cdk-lib"],"nodes":["node_modules/@theory-cloud/apptheory-cdk"]}}}'
    exit 1
    ;;
  minimatch-bundled-extra-advisory)
    printf '%s\n' '{"vulnerabilities":{"minimatch":{"name":"minimatch","severity":"moderate","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-p9q2-3w37-w9wr"},{"name":"minimatch","url":"https://github.com/advisories/GHSA-9999-9999-9999"}],"nodes":["node_modules/aws-cdk-lib/node_modules/minimatch"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"moderate","via":["minimatch"],"nodes":["node_modules/aws-cdk-lib"]}}}'
    exit 1
    ;;
  minimatch-bundled-extra-node)
    printf '%s\n' '{"vulnerabilities":{"minimatch":{"name":"minimatch","severity":"moderate","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-p9q2-3w37-w9wr"}],"nodes":["node_modules/aws-cdk-lib/node_modules/minimatch","node_modules/vite/node_modules/minimatch"]},"aws-cdk-lib":{"name":"aws-cdk-lib","severity":"moderate","via":["minimatch"],"nodes":["node_modules/aws-cdk-lib"]}}}'
    exit 1
    ;;
  minimatch-nonbundled-node)
    printf '%s\n' '{"vulnerabilities":{"minimatch":{"name":"minimatch","severity":"moderate","via":[{"name":"minimatch","url":"https://github.com/advisories/GHSA-p9q2-3w37-w9wr"}],"nodes":["node_modules/minimatch"]}}}'
    exit 1
    ;;
  split-scope-ok|split-scope-uncovered|split-scope-version-drift)
    printf '%s\n' '{"vulnerabilities":{"picomatch":{"name":"picomatch","severity":"high","via":[{"name":"picomatch","url":"https://github.com/advisories/GHSA-fc5q-39xc-vjpf"}],"nodes":["node_modules/picomatch","node_modules/vite/node_modules/picomatch","node_modules/tinyglobby/node_modules/picomatch"]}}}'
    exit 1
    ;;
  *)
    echo "unknown FAKE_NPM_MODE ${FAKE_NPM_MODE}" >&2
    exit 1
    ;;
esac
SH
chmod +x "${bin_dir}/npm"

# Overwrite the scratch allowlist and the three scratch lockfiles so a scoped
# exception can be exercised against the exact bundled finding it targets.
write_allowlist() {
  printf '%s\n' "$1" > "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt"
}

write_bundled_locks() {
  local version="$1" project
  for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
    printf '{"name":"scratch","lockfileVersion":3,"packages":{"node_modules/aws-cdk-lib/node_modules/brace-expansion":{"version":"%s","inBundle":true}}}\n' \
      "${version}" > "${fake_root}/${project}/package-lock.json"
  done
}

# Write the bundled minimatch node the affected release would install, at the
# version the retired exception used to name.
write_bundled_minimatch_locks() {
  local version="$1" project
  for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
    printf '{"name":"scratch","lockfileVersion":3,"packages":{"node_modules/aws-cdk-lib/node_modules/minimatch":{"version":"%s","inBundle":true}}}\n' \
      "${version}" > "${fake_root}/${project}/package-lock.json"
  done
}

# Write the bundled minimatch node aws-cdk-lib 2.279.0 installs, and optionally a
# second node of the same package beside it, so an unnamed copy of the ruled
# package can be shown to fail the exception.
write_minimatch_locks() {
  local version="$1" extra_node="${2:-}" extra_version="${3:-}" project packages
  for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
    packages="\"node_modules/aws-cdk-lib/node_modules/minimatch\":{\"version\":\"${version}\",\"inBundle\":true}"
    if [[ -n "${extra_node}" ]]; then
      packages="${packages},\"${extra_node}\":{\"version\":\"${extra_version}\"}"
    fi
    printf '{"name":"scratch","lockfileVersion":3,"packages":{%s}}\n' \
      "${packages}" > "${fake_root}/${project}/package-lock.json"
  done
}

# Write both bundled nodes aws-cdk-lib 2.279.0 installs — the minimatch copy and
# the @isaacs/nonrecursive-glob-match copy — at the versions given, plus any extra
# node a control needs, so the pair of reviewed entries can be exercised against
# the lockfile shape that really resolves them.
write_bundled_pair_locks() {
  local minimatch_version="$1" isaacs_version="$2" extra="${3:-}" project packages
  for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
    packages="\"node_modules/aws-cdk-lib/node_modules/minimatch\":{\"version\":\"${minimatch_version}\",\"inBundle\":true}"
    packages="${packages},\"node_modules/aws-cdk-lib/node_modules/@isaacs/nonrecursive-glob-match\":{\"version\":\"${isaacs_version}\",\"inBundle\":true}"
    if [[ -n "${extra}" ]]; then
      packages="${packages},${extra}"
    fi
    printf '{"name":"scratch","lockfileVersion":3,"packages":{%s}}\n' \
      "${packages}" > "${fake_root}/${project}/package-lock.json"
  done
}

# Write a non-bundled minimatch node — the shape ts/ resolves itself — at the
# version given, with no bundled copy in the lockfile at all.
write_nonbundled_minimatch_locks() {
  local version="$1" project
  for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
    printf '{"name":"scratch","lockfileVersion":3,"packages":{"node_modules/minimatch":{"version":"%s"}}}\n' \
      "${version}" > "${fake_root}/${project}/package-lock.json"
  done
}

# Copy the repository's own allowlist into the scratch root verbatim, so the
# controls below exercise the entry the repository actually ships rather than a
# hand-written stand-in.
copy_real_allowlist() {
  cp "${repo_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" \
    "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt"
}

run_gate() {
  local mode="$1"
  set +e
  FAKE_NPM_STATE="${tmpdir}/${mode}.count" \
  FAKE_NPM_MODE="${mode}" \
  PATH="${bin_dir}:${PATH}" \
  FACETHEORY_NPM_AUDIT_ATTEMPTS="3" \
  FACETHEORY_NPM_AUDIT_BACKOFF_SECONDS="0" \
  bash "${fake_root}/scripts/verify-npm-audit.sh" > "${tmpdir}/${mode}.out" 2> "${tmpdir}/${mode}.err"
  local status=$?
  set -e
  printf '%s\n' "${status}"
}

# (a) A registry blip is retried and the gate still passes on the retry.
status="$(run_gate flaky)"
[[ "${status}" == "0" ]] || fail "flaky registry should pass after one retry, got status ${status}"
grep -Fq 'npm-audit: PASS (ts)' "${tmpdir}/flaky.out" ||
  fail "flaky registry did not report a passing audit"
grep -Fq 'npm-audit: retry (ts)' "${tmpdir}/flaky.err" ||
  fail "flaky registry did not report a retry"
[[ "$(cat "${tmpdir}/flaky.count-ts")" == "2" ]] ||
  fail "flaky registry should take exactly 2 attempts for ts, got $(cat "${tmpdir}/flaky.count-ts")"

# (b) A registry that never answers is bounded and fails closed.
status="$(run_gate dead)"
[[ "${status}" != "0" ]] || fail "a dead registry must fail the gate closed"
grep -Fq 'npm-audit: FAIL (ts) no usable audit report after 3 attempt(s)' "${tmpdir}/dead.err" ||
  fail "dead registry did not report a bounded, failing audit"
[[ "$(cat "${tmpdir}/dead.count-ts")" == "3" ]] ||
  fail "dead registry should be attempted exactly 3 times for ts, got $(cat "${tmpdir}/dead.count-ts")"

# (c) A real finding still fails, and a usable report is never retried.
status="$(run_gate vulnerable)"
[[ "${status}" != "0" ]] || fail "a non-allowlisted finding must fail the gate"
grep -Fq 'npm-audit: FAIL (ts)' "${tmpdir}/vulnerable.err" ||
  fail "non-allowlisted finding did not report a failing audit"
grep -Fq 'evil-pkg' "${tmpdir}/vulnerable.err" ||
  fail "non-allowlisted finding was not named in the failure"
[[ "$(cat "${tmpdir}/vulnerable.count-ts")" == "1" ]] ||
  fail "a usable audit report must not be retried, got $(cat "${tmpdir}/vulnerable.count-ts") attempts"

# (d) A scoped, self-expiring exception allows ONLY the exact bundled finding.
scoped_prefix='allow ids=GHSA-q2hr-2g5m-vwhr,GHSA-qhr7-859c-m2p7,GHSA-6j4f-fj2g-mc7p package=brace-expansion version=5.0.9 nodes=node_modules/aws-cdk-lib/node_modules/brace-expansion'
all_projects='ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site'

write_allowlist "${scoped_prefix} projects=${all_projects} expires=2999-01-01"
write_bundled_locks 5.0.9
status="$(run_gate bundled-ok)"
[[ "${status}" == "0" ]] || fail "scoped exception should allow the exact bundled finding, got status ${status}"
grep -Fq 'npm-audit: ALLOW (ts) brace-expansion' "${tmpdir}/bundled-ok.out" ||
  fail "scoped pass did not report the ts allowance"
grep -Fq 'scoped exception, expires 2999-01-01' "${tmpdir}/bundled-ok.out" ||
  fail "scoped pass did not identify the scoped exception"

# (e) A bundled copy at a different installed version is NOT covered.
write_bundled_locks 5.0.11
status="$(run_gate bundled-version-drift)"
[[ "${status}" != "0" ]] || fail "a different bundled version must fail the scoped exception"
grep -Fq 'npm-audit: FAIL (ts)' "${tmpdir}/bundled-version-drift.err" ||
  fail "version drift did not fail the gate"

# (f) A non-bundled copy is NOT covered.
write_bundled_locks 5.0.9
status="$(run_gate bundled-nonbundled-node)"
[[ "${status}" != "0" ]] || fail "a non-bundled node path must fail the scoped exception"

# (g) An advisory id outside the exception's set is NOT covered.
status="$(run_gate bundled-advisory-drift)"
[[ "${status}" != "0" ]] || fail "an unlisted advisory id must fail the scoped exception"

# (h) A different package is NOT covered.
status="$(run_gate bundled-other-package)"
[[ "${status}" != "0" ]] || fail "another package must fail the scoped exception"

# (i) A project outside the exception's project list is NOT covered.
write_allowlist "${scoped_prefix} projects=ts expires=2999-01-01"
write_bundled_locks 5.0.9
status="$(run_gate bundled-project-scope)"
[[ "${status}" != "0" ]] || fail "a project outside the scoped projects must fail"
grep -Fq 'npm-audit: ALLOW (ts) brace-expansion' "${tmpdir}/bundled-project-scope.out" ||
  fail "the in-scope project should have been allowed"
grep -Fq 'npm-audit: FAIL (infra/apptheory-ssr-site)' "${tmpdir}/bundled-project-scope.err" ||
  fail "the out-of-scope project should have failed"

# (j) An expired exception is ignored.
write_allowlist "${scoped_prefix} projects=${all_projects} expires=2020-01-01"
write_bundled_locks 5.0.9
status="$(run_gate bundled-expired)"
[[ "${status}" != "0" ]] || fail "an expired scoped exception must fail the gate"
grep -Fq 'npm-audit: FAIL (ts)' "${tmpdir}/bundled-expired.err" ||
  fail "expired exception did not fail the gate"

# (k) A transitive-only parent entry inherits an already-allowed finding's
# allowance, through a chain, and the report says why.
write_allowlist "${scoped_prefix} projects=${all_projects} expires=2999-01-01"
write_bundled_locks 5.0.9
status="$(run_gate bundled-chain)"
[[ "${status}" == "0" ]] || fail "a transitive-only chain of an allowed finding should pass, got status ${status}"
grep -Fq 'npm-audit: ALLOW (ts) brace-expansion via' "${tmpdir}/bundled-chain.out" ||
  fail "the allowed leaf finding was not reported"
grep -Fq 'npm-audit: ALLOW (ts) aws-cdk-lib via brace-expansion [transitive of allowed finding]' "${tmpdir}/bundled-chain.out" ||
  fail "the parent of the allowed finding was not allowed transitively"
grep -Fq 'npm-audit: ALLOW (ts) @theory-cloud/apptheory-cdk via aws-cdk-lib [transitive of allowed finding]' "${tmpdir}/bundled-chain.out" ||
  fail "the chained parent of the allowed finding was not allowed transitively"

# (l) A parent entry carrying its own advisory is NOT covered by the chain.
status="$(run_gate bundled-chain-own-advisory)"
[[ "${status}" != "0" ]] || fail "a parent with its own advisory must fail the gate"
grep -Fq 'aws-cdk-lib: severity=' "${tmpdir}/bundled-chain-own-advisory.err" ||
  fail "the parent's own advisory was not reported as a failure"

# (m) A parent entry whose dependency is not allowed is NOT covered.
status="$(run_gate bundled-chain-unallowed)"
[[ "${status}" != "0" ]] || fail "a parent of a non-allowed finding must fail the gate"
grep -Fq 'evil-pkg: severity=' "${tmpdir}/bundled-chain-unallowed.err" ||
  fail "the non-allowed dependency was not reported as a failure"
grep -Fq 'aws-cdk-lib: severity=' "${tmpdir}/bundled-chain-unallowed.err" ||
  fail "the parent of the non-allowed finding was not reported as a failure"

# (n) A parent entry naming a dependency absent from the report is NOT covered.
status="$(run_gate bundled-chain-orphan)"
[[ "${status}" != "0" ]] || fail "a parent naming an unreported dependency must fail the gate"
grep -Fq 'aws-cdk-lib: severity=' "${tmpdir}/bundled-chain-orphan.err" ||
  fail "the parent of an unreported dependency was not reported as a failure"

# (o) One advisory that npm groups across copies at different installed versions
# is covered by exact scoped entries that together name every reported node, and
# ONLY then: an unnamed node or a version drift on any one node still fails.
write_split_locks() {
  local first="$1" second="$2" third="${3:-}"
  local packages
  packages="\"node_modules/picomatch\":{\"version\":\"${first}\"},\"node_modules/vite/node_modules/picomatch\":{\"version\":\"${second}\"}"
  if [[ -n "${third}" ]]; then
    packages="${packages},\"node_modules/tinyglobby/node_modules/picomatch\":{\"version\":\"${third}\"}"
  fi
  for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
    printf '{"name":"scratch","lockfileVersion":3,"packages":{%s}}\n' \
      "${packages}" > "${fake_root}/${project}/package-lock.json"
  done
}

split_allowlist="$(printf '%s\n%s' \
  "allow ids=GHSA-fc5q-39xc-vjpf package=picomatch version=2.3.2 nodes=node_modules/picomatch projects=${all_projects} expires=2999-01-01" \
  "allow ids=GHSA-fc5q-39xc-vjpf package=picomatch version=4.0.7 nodes=node_modules/vite/node_modules/picomatch,node_modules/tinyglobby/node_modules/picomatch projects=${all_projects} expires=2999-01-01")"
write_allowlist "${split_allowlist}"
write_split_locks 2.3.2 4.0.7 4.0.7
status="$(run_gate split-scope-ok)"
[[ "${status}" == "0" ]] || fail "exact scoped entries covering every grouped node should pass, got status ${status}"
grep -Fq 'npm-audit: ALLOW (ts) picomatch via GHSA-fc5q-39xc-vjpf [scoped exception, expires 2999-01-01]' "${tmpdir}/split-scope-ok.out" ||
  fail "the grouped-node allowance was not reported"

# (p) A node the entries do not name is NOT covered, even when the others are.
write_split_locks 2.3.2 4.0.7 ""
status="$(run_gate split-scope-uncovered)"
[[ "${status}" != "0" ]] || fail "an unnamed node at an installed version must fail the grouped finding"
grep -Fq 'picomatch: severity=' "${tmpdir}/split-scope-uncovered.err" ||
  fail "the uncovered grouped node was not reported as a failure"

# (q) One drifted version is NOT covered, even when the entries name every node.
write_split_locks 2.3.2 4.0.8 4.0.7
status="$(run_gate split-scope-version-drift)"
[[ "${status}" != "0" ]] || fail "a drifted installed version must fail the grouped finding"
grep -Fq 'picomatch: severity=' "${tmpdir}/split-scope-version-drift.err" ||
  fail "the drifted grouped node was not reported as a failure"

# (r) The retired minimatch exception stays retired. aws-cdk-lib 2.279.0 bundles
# the fixed minimatch 11.0.12, so the repository's allowlist no longer carries an
# entry for GHSA-3924-r96c-gp9w at all. Feed the gate the finding shape a
# regression would produce -- the bundled node back on an affected 11.0.9 -- with
# the repository's own allowlist copied in verbatim, and require a refusal. This
# is the control that keeps "we fixed it" from decaying into "we covered it": if
# the old entry is restored with a live expiry, this case fails because the gate
# starts passing.
cp "${repo_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" \
  "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt"
# Comments are allowed to name the retired advisory, and do (the file's own
# retirement note does). Only an entry line — a bare advisory id or an `allow`
# directive — is cover, so only an entry line fails here.
if grep -v '^[[:space:]]*#' "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" |
  grep -v '^[[:space:]]*$' | grep -Fq 'GHSA-3924-r96c-gp9w'; then
  fail "the repository allowlist still carries an entry for GHSA-3924-r96c-gp9w; it is retired, not suspended"
fi
write_bundled_minimatch_locks 11.0.9
status="$(run_gate bundled-minimatch-affected)"
[[ "${status}" != "0" ]] || fail "an affected bundled minimatch must fail the gate against the real allowlist"
grep -Fq 'npm-audit: FAIL (ts)' "${tmpdir}/bundled-minimatch-affected.err" ||
  fail "the affected bundled minimatch did not report a failing audit"
grep -Fq 'minimatch: severity=' "${tmpdir}/bundled-minimatch-affected.err" ||
  fail "the affected bundled minimatch was not named in the failure"
grep -Fq 'aws-cdk-lib: severity=' "${tmpdir}/bundled-minimatch-affected.err" ||
  fail "the parent of the affected bundled minimatch was not reported as a failure"
# The gate exits on the first audited project that reports an unallowed finding,
# so `ts` failing is the whole refusal; the lockfiles of all three projects are
# written identically by write_bundled_minimatch_locks above.
grep -Fq 'npm-audit: ALLOW' "${tmpdir}/bundled-minimatch-affected.out" &&
  fail "the gate allowed an affected bundled minimatch"

# (s) Operator ruling 2026-12-30, wave P-THE-129 security folding, SEC-2 bundled
# minimatch Option A, extended by the 2026-12-31 bundled-dependency ruling: the
# scoped, self-expiring exception in the repository's own allowlist allows the
# bundled aws-cdk-lib minimatch node at 11.0.12 for every advisory npm reports on
# it — GHSA-p9q2-3w37-w9wr plus the two published 2026-12-31, GHSA-69rp-mmxg-f33g
# and GHSA-x3pc-7mcg-p4r2 — in the three audited projects, until 2027-01-06. These
# controls run the gate against that real allowlist verbatim, with the exact
# finding shape `npm audit --package-lock-only` reports for it — the minimatch
# finding, its aws-cdk-lib parent and the @theory-cloud/apptheory-cdk grandparent —
# and prove both that the ruled finding passes and that nothing around it does.
opt_a_entry='allow ids=GHSA-p9q2-3w37-w9wr,GHSA-69rp-mmxg-f33g,GHSA-x3pc-7mcg-p4r2 package=minimatch version=11.0.12 nodes=node_modules/aws-cdk-lib/node_modules/minimatch projects=ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site expires=2027-01-06'
isaacs_entry='allow ids=GHSA-69rp-mmxg-f33g package=@isaacs/nonrecursive-glob-match version=1.1.0 nodes=node_modules/aws-cdk-lib/node_modules/@isaacs/nonrecursive-glob-match projects=ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site expires=2027-01-06'

copy_real_allowlist
grep -Fxq "${opt_a_entry}" "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" ||
  fail "the repository allowlist does not carry the amended bundled minimatch entry verbatim (${opt_a_entry}); renewing or widening it is a decision, not an edit"
grep -Fxq "${isaacs_entry}" "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" ||
  fail "the repository allowlist does not carry the ruled bundled @isaacs/nonrecursive-glob-match entry verbatim (${isaacs_entry}); renewing or widening it is a decision, not an edit"
write_minimatch_locks 11.0.12
status="$(run_gate minimatch-bundled-ok)"
[[ "${status}" == "0" ]] ||
  fail "the ruled bundled minimatch exception should allow its exact finding, got status ${status}"
for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
  grep -Fq "npm-audit: ALLOW (${project}) minimatch via GHSA-p9q2-3w37-w9wr,GHSA-69rp-mmxg-f33g,GHSA-x3pc-7mcg-p4r2 [scoped exception, expires 2027-01-06]" \
    "${tmpdir}/minimatch-bundled-ok.out" ||
    fail "the ruled exception did not print its allowance for ${project}"
  grep -Fq "npm-audit: PASS (${project})" "${tmpdir}/minimatch-bundled-ok.out" ||
    fail "the ruled exception did not carry ${project} to a passing audit"
done
[[ "$(grep -c 'ALLOW (.*) minimatch via GHSA-p9q2-3w37-w9wr,GHSA-69rp-mmxg-f33g,GHSA-x3pc-7mcg-p4r2' "${tmpdir}/minimatch-bundled-ok.out")" == "3" ]] ||
  fail "the ruled exception should print exactly one minimatch allowance per audited project"
grep -Fq 'npm-audit: ALLOW (ts) aws-cdk-lib via minimatch [transitive of allowed finding]' \
  "${tmpdir}/minimatch-bundled-ok.out" ||
  fail "the parent of the allowed bundled minimatch was not allowed transitively"

# (t) The same bundled node at a version the ruling does not name — 11.0.24 is
# still inside the affected range — is NOT covered.
copy_real_allowlist
write_minimatch_locks 11.0.24
status="$(run_gate minimatch-bundled-ok)"
[[ "${status}" != "0" ]] || fail "a bundled minimatch at 11.0.24 must fail an entry that names 11.0.12"
grep -Fq 'npm-audit: FAIL (ts)' "${tmpdir}/minimatch-bundled-ok.err" ||
  fail "the version-drifted bundled minimatch did not fail the gate"
grep -Fq 'minimatch: severity=' "${tmpdir}/minimatch-bundled-ok.err" ||
  fail "the version-drifted bundled minimatch was not named in the failure"
[[ ! -s "${tmpdir}/minimatch-bundled-ok.out" ]] ||
  fail "the version-drifted bundled minimatch printed an allowance: $(cat "${tmpdir}/minimatch-bundled-ok.out")"

# (u) A non-bundled copy — the node ts/ resolves itself — is NOT covered, even at
# the exact version the entry names.
copy_real_allowlist
write_nonbundled_minimatch_locks 11.0.12
status="$(run_gate minimatch-nonbundled-node)"
[[ "${status}" != "0" ]] ||
  fail "a non-bundled minimatch node must fail an entry scoped to the bundled node"
grep -Fq 'minimatch: severity=' "${tmpdir}/minimatch-nonbundled-node.err" ||
  fail "the non-bundled minimatch was not named in the failure"
[[ ! -s "${tmpdir}/minimatch-nonbundled-node.out" ]] ||
  fail "the non-bundled minimatch printed an allowance: $(cat "${tmpdir}/minimatch-nonbundled-node.out")"

# (v) A second copy of the ruled package at another path is NOT covered: the
# finding names both nodes at 11.0.12, and a refusal must cover every reported
# node or none of them.
copy_real_allowlist
write_minimatch_locks 11.0.12 node_modules/vite/node_modules/minimatch 11.0.12
status="$(run_gate minimatch-bundled-extra-node)"
[[ "${status}" != "0" ]] || fail "an unnamed second minimatch node must fail the ruled exception"
grep -Fq 'minimatch: severity=' "${tmpdir}/minimatch-bundled-extra-node.err" ||
  fail "the finding with an unnamed second node was not reported as a failure"
[[ ! -s "${tmpdir}/minimatch-bundled-extra-node.out" ]] ||
  fail "a partially covered minimatch finding printed an allowance: $(cat "${tmpdir}/minimatch-bundled-extra-node.out")"

# (w) A further advisory in `via` is NOT covered: the entry names three advisory
# ids and every advisory the finding carries has to be in that set.
copy_real_allowlist
write_minimatch_locks 11.0.12
status="$(run_gate minimatch-bundled-extra-advisory)"
[[ "${status}" != "0" ]] || fail "an unlisted advisory alongside the ruled one must fail the exception"
grep -Fq 'minimatch: severity=' "${tmpdir}/minimatch-bundled-extra-advisory.err" ||
  fail "the finding with an extra advisory was not reported as a failure"
[[ ! -s "${tmpdir}/minimatch-bundled-extra-advisory.out" ]] ||
  fail "a finding with an extra advisory printed an allowance: $(cat "${tmpdir}/minimatch-bundled-extra-advisory.out")"

# (x) The exception self-expires: the verifier ignores an entry from its expiry
# date (UTC) onward. Rewrite nothing but the expiry — to today's UTC date, the
# exact boundary `today >= expires` — and require the refusal the expiry exists
# to produce. The comparisons in scripts/verify-npm-audit.sh are not touched; this
# only feeds the entry a date the calendar has reached.
today_utc="$(date -u +%F)"
sed "s/expires=2027-01-06/expires=${today_utc}/" \
  "${repo_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" \
  > "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt"
grep -Fq "expires=${today_utc}" "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" ||
  fail "the expiry control did not rewrite the ruled entry's expiry to ${today_utc}"
grep -v '^[[:space:]]*#' "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" |
  grep -Fq 'expires=2027-01-06' &&
  fail "the expiry control left the ruled expiry date in place; it proves nothing then"
write_minimatch_locks 11.0.12
status="$(run_gate minimatch-bundled-ok)"
[[ "${status}" != "0" ]] ||
  fail "a scoped exception must be ignored once today has reached its expiry date"
grep -Fq 'npm-audit: FAIL (ts)' "${tmpdir}/minimatch-bundled-ok.err" ||
  fail "the expired ruled exception did not fail the gate"
[[ ! -s "${tmpdir}/minimatch-bundled-ok.out" ]] ||
  fail "the expired ruled exception printed an allowance: $(cat "${tmpdir}/minimatch-bundled-ok.out")"

# (y) Operator ruling 2026-12-31, Dependabot-134 follow-up, SEC-1 bundled
# exceptions: `npm audit --package-lock-only` reports TWO bundled findings in all
# three audited projects — the minimatch finding, whose `via` now carries a third
# advisory (GHSA-x3pc-7mcg-p4r2 on top of GHSA-p9q2-3w37-w9wr and
# GHSA-69rp-mmxg-f33g), and a second bundled package,
# @isaacs/nonrecursive-glob-match at 1.1.0, for GHSA-69rp-mmxg-f33g. Everything
# below runs against the repository's own allowlist verbatim and the exact finding
# shape that audit produces: both bundled nodes, the aws-cdk-lib parent and the
# @theory-cloud/apptheory-cdk grandparent, the latter two allowed only transitively.
copy_real_allowlist
write_bundled_pair_locks 11.0.12 1.1.0
status="$(run_gate bundled-pair-ok)"
[[ "${status}" == "0" ]] ||
  fail "the two ruled bundled exceptions should allow their exact findings, got status ${status}"
for project in ts infra/apptheory-ssr-site infra/apptheory-ssg-isr-site; do
  grep -Fq "npm-audit: ALLOW (${project}) @isaacs/nonrecursive-glob-match via GHSA-69rp-mmxg-f33g [scoped exception, expires 2027-01-06]" \
    "${tmpdir}/bundled-pair-ok.out" ||
    fail "the ruled bundled @isaacs exception did not print its allowance for ${project}"
  grep -Fq "npm-audit: ALLOW (${project}) minimatch via GHSA-p9q2-3w37-w9wr,GHSA-69rp-mmxg-f33g,GHSA-x3pc-7mcg-p4r2 [scoped exception, expires 2027-01-06]" \
    "${tmpdir}/bundled-pair-ok.out" ||
    fail "the amended bundled minimatch exception did not print its allowance for ${project}"
  grep -Fq "npm-audit: PASS (${project})" "${tmpdir}/bundled-pair-ok.out" ||
    fail "the ruled bundled exceptions did not carry ${project} to a passing audit"
done
[[ "$(grep -c 'ALLOW (.*) @isaacs/nonrecursive-glob-match via GHSA-69rp-mmxg-f33g ' "${tmpdir}/bundled-pair-ok.out")" == "3" ]] ||
  fail "the ruled @isaacs exception should print exactly one allowance per audited project"
grep -Fq 'npm-audit: ALLOW (ts) aws-cdk-lib via minimatch [transitive of allowed finding]' \
  "${tmpdir}/bundled-pair-ok.out" ||
  fail "the parent of the allowed bundled findings was not allowed transitively"

# (z) The @isaacs entry is scoped to the bundled node: ts/ resolves a non-bundled
# copy of the same package, and a finding on that node is NOT covered even at the
# exact version the entry names.
copy_real_allowlist
write_bundled_pair_locks 11.0.12 1.1.0 '"node_modules/@isaacs/nonrecursive-glob-match":{"version":"1.1.0"}'
status="$(run_gate bundled-pair-isaacs-nonbundled)"
[[ "${status}" != "0" ]] ||
  fail "a non-bundled @isaacs/nonrecursive-glob-match node must fail an entry scoped to the bundled node"
grep -Fq '@isaacs/nonrecursive-glob-match: severity=' "${tmpdir}/bundled-pair-isaacs-nonbundled.err" ||
  fail "the non-bundled @isaacs finding was not named in the failure"
[[ ! -s "${tmpdir}/bundled-pair-isaacs-nonbundled.out" ]] ||
  fail "the non-bundled @isaacs finding printed an allowance: $(cat "${tmpdir}/bundled-pair-isaacs-nonbundled.out")"

# (aa) The bundled @isaacs node at a version the ruling does not name — 1.1.10 is
# still inside the affected range — is NOT covered.
copy_real_allowlist
write_bundled_pair_locks 11.0.12 1.1.10
status="$(run_gate bundled-pair-isaacs-version-drift)"
[[ "${status}" != "0" ]] ||
  fail "a bundled @isaacs/nonrecursive-glob-match at 1.1.10 must fail an entry that names 1.1.0"
grep -Fq '@isaacs/nonrecursive-glob-match: severity=' "${tmpdir}/bundled-pair-isaacs-version-drift.err" ||
  fail "the version-drifted bundled @isaacs finding was not named in the failure"
[[ ! -s "${tmpdir}/bundled-pair-isaacs-version-drift.out" ]] ||
  fail "the version-drifted bundled @isaacs finding printed an allowance: $(cat "${tmpdir}/bundled-pair-isaacs-version-drift.out")"

# (ab) An advisory outside the @isaacs entry's ids is NOT covered.
copy_real_allowlist
write_bundled_pair_locks 11.0.12 1.1.0
status="$(run_gate bundled-pair-isaacs-extra-advisory)"
[[ "${status}" != "0" ]] || fail "an unlisted advisory on the bundled @isaacs node must fail the entry"
grep -Fq '@isaacs/nonrecursive-glob-match: severity=' "${tmpdir}/bundled-pair-isaacs-extra-advisory.err" ||
  fail "the @isaacs finding with an extra advisory was not reported as a failure"
[[ ! -s "${tmpdir}/bundled-pair-isaacs-extra-advisory.out" ]] ||
  fail "the @isaacs finding with an extra advisory printed an allowance: $(cat "${tmpdir}/bundled-pair-isaacs-extra-advisory.out")"

# (ac) Each entry self-expires on its own date, and neither is kept alive by the
# other: expire ONE entry — the @isaacs one, leaving the minimatch entry live — at
# the exact boundary `today >= expires`, and require the @isaacs finding to fail
# while it is the only thing that stopped covering it.
expire_entry() {
  # $1 names the one entry line to expire; every other line is copied verbatim.
  local pattern="$1" lineno
  lineno="$(grep -n "${pattern}" "${repo_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" | cut -d: -f1)"
  [[ -n "${lineno}" ]] || fail "the expiry control could not find the entry to expire (${pattern})"
  [[ "$(printf '%s\n' "${lineno}" | wc -l | tr -d ' ')" == "1" ]] ||
    fail "the expiry control matched more than one entry line (${pattern})"
  sed "${lineno}s/expires=2027-01-06/expires=${today_utc}/" \
    "${repo_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" \
    > "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt"
  grep -Fq "expires=${today_utc}" "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" ||
    fail "the expiry control did not rewrite the expiry of ${pattern} to ${today_utc}"
  grep -v '^[[:space:]]*#' "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" |
    grep -Fq 'expires=2027-01-06' ||
    fail "the expiry control expired every entry instead of one (${pattern}); it proves nothing then"
}

expire_entry '^allow .*package=@isaacs/nonrecursive-glob-match '
write_bundled_pair_locks 11.0.12 1.1.0
status="$(run_gate bundled-pair-isaacs-expired)"
[[ "${status}" != "0" ]] || fail "the expired @isaacs entry must be ignored by the verifier"
grep -Fq '@isaacs/nonrecursive-glob-match: severity=' "${tmpdir}/bundled-pair-isaacs-expired.err" ||
  fail "the expired @isaacs entry did not fail its finding"
[[ ! -s "${tmpdir}/bundled-pair-isaacs-expired.out" ]] ||
  fail "the expired @isaacs entry printed an allowance: $(cat "${tmpdir}/bundled-pair-isaacs-expired.out")"

expire_entry '^allow .*package=minimatch '
write_bundled_pair_locks 11.0.12 1.1.0
status="$(run_gate bundled-pair-minimatch-expired)"
[[ "${status}" != "0" ]] || fail "the expired minimatch entry must be ignored by the verifier"
grep -Fq 'minimatch: severity=' "${tmpdir}/bundled-pair-minimatch-expired.err" ||
  fail "the expired minimatch entry did not fail its finding"
[[ ! -s "${tmpdir}/bundled-pair-minimatch-expired.out" ]] ||
  fail "the expired minimatch entry printed an allowance: $(cat "${tmpdir}/bundled-pair-minimatch-expired.out")"

# (ad) The repository allowlist carries exactly the two reviewed scoped entries and
# no bare advisory-only line: the loose legacy form would allow an advisory on any
# package, any version, any node path and any project, so a fallback to it would
# widen the gate silently.
copy_real_allowlist
bash_lines="$(grep -v '^[[:space:]]*#' "${fake_root}/gov-infra/planning/facetheory-supply-chain-allowlist.txt" |
  grep -v '^[[:space:]]*$')"
[[ "$(printf '%s\n' "${bash_lines}" | grep -c '^allow ')" == "2" ]] ||
  fail "the repository allowlist should carry exactly two live scoped entries, got $(printf '%s\n' "${bash_lines}" | grep -c '^allow ')"
if printf '%s\n' "${bash_lines}" | grep -vq '^allow '; then
  fail "the repository allowlist carries a bare advisory-only entry line; the loose legacy form is not cover"
fi
[[ "$(printf '%s\n' "${bash_lines}" | grep -Fx -e "${opt_a_entry}" -e "${isaacs_entry}" | wc -l | tr -d ' ')" == "2" ]] ||
  fail "the repository allowlist's live entries are not exactly the two reviewed scoped entries"

echo "test-verify-npm-audit: PASS"
