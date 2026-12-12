#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script_src="${repo_root}/scripts/build-release-assets.sh"

fail() {
  echo "test-build-release-assets: FAIL ($*)" >&2
  exit 1
}

scratch="$(mktemp -d)"
cleanup() {
  chmod -R u+rwX "${scratch}" 2>/dev/null || true
  rm -rf "${scratch}"
}
trap cleanup EXIT

# Stub npm so the test exercises the tracked-source reference assembly without a
# real (networked) install/build.
bin_dir="${scratch}/bin"
mkdir -p "${bin_dir}"
cat > "${bin_dir}/npm" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == "pack" ]]; then
  dest=""
  shift
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --pack-destination) dest="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  [[ -n "${dest}" ]] || exit 1
  version="$(node -e "console.log(require('./package.json').version)")"
  printf 'stub-package\n' > "${dest}/theory-cloud-facetheory-${version}.tgz"
fi
exit 0
SH
chmod +x "${bin_dir}/npm"

make_fixture() {
  local dir="$1"
  mkdir -p "${dir}/scripts" "${dir}/docs" "${dir}/ts/examples/example-a" \
    "${dir}/infra/apptheory-ssr-site/src" "${dir}/infra/apptheory-ssr-site/deploy"
  cp "${script_src}" "${dir}/scripts/build-release-assets.sh"
  printf '{"name":"fixture","version":"1.2.3"}\n' > "${dir}/ts/package.json"
  printf 'root readme\n' > "${dir}/README.md"
  printf 'changelog\n' > "${dir}/CHANGELOG.md"
  printf 'license\n' > "${dir}/LICENSE"
  printf 'ts readme\n' > "${dir}/ts/README.md"
  printf 'ts license\n' > "${dir}/ts/LICENSE"
  printf 'docs readme\n' > "${dir}/docs/README.md"
  printf 'tracked doc\n' > "${dir}/docs/tracked.md"
  printf 'example\n' > "${dir}/ts/examples/example-a/README.md"
  printf 'infra src\n' > "${dir}/infra/apptheory-ssr-site/src/stack.ts"
  printf 'committed deploy snapshot\n' > "${dir}/infra/apptheory-ssr-site/deploy/keep.txt"
  git -C "${dir}" init -q
  git -C "${dir}" add -A
  # Hermetic COMMIT-FREE fixture: write the index to a tree object and point the
  # fixture HEAD straight at it. `git archive HEAD` accepts any tree-ish, so the
  # real build script's tracked-source assembly is exercised without ever
  # creating a commit object or touching git signing configuration.
  local tree
  tree="$(git -C "${dir}" write-tree)"
  printf '%s\n' "${tree}" > "${dir}/.git/HEAD"
  if git -C "${dir}" rev-parse --verify --quiet 'HEAD^{commit}' >/dev/null 2>&1; then
    fail "fixture unexpectedly created a commit object"
  fi
}

run_build() {
  local dir="$1" out="$2"
  PATH="${bin_dir}:${PATH}" bash "${dir}/scripts/build-release-assets.sh" "1.2.3" "${out}"
}

# Ordinary: tracked source is bundled; committed deploy snapshots stay pruned.
clean="${scratch}/clean"
make_fixture "${clean}"
clean_out="${scratch}/clean-out"
if ! run_build "${clean}" "${clean_out}" >"${scratch}/clean.log" 2>&1; then
  cat "${scratch}/clean.log" >&2
  fail "clean reference build failed"
fi
ref="${clean_out}/facetheory-reference-1.2.3.tar.gz"
[[ -f "${ref}" ]] || fail "reference tarball was not produced"
[[ -f "${clean_out}/theory-cloud-facetheory-1.2.3.tgz" ]] || fail "package tarball was not produced"
[[ -f "${clean_out}/SHA256SUMS.txt" ]] || fail "SHA256SUMS.txt was not produced"
mapfile -t entries < <(tar -tzf "${ref}")
printf '%s\n' "${entries[@]}" | grep -qx 'facetheory-reference-1.2.3/docs/tracked.md' || fail "tracked docs file missing from bundle"
printf '%s\n' "${entries[@]}" | grep -qx 'facetheory-reference-1.2.3/ts/examples/example-a/README.md' || fail "tracked example missing from bundle"
printf '%s\n' "${entries[@]}" | grep -qx 'facetheory-reference-1.2.3/README.md' || fail "root README missing from bundle"
if printf '%s\n' "${entries[@]}" | grep -q 'infra/apptheory-ssr-site/deploy/'; then
  fail "committed deploy snapshot was not pruned from the bundle"
fi

# Negative: an untracked sensitive file under a shipped root is rejected, and it
# can never enter the reference bundle.
dirty="${scratch}/dirty"
make_fixture "${dirty}"
printf 'SECRET=leaked\n' > "${dirty}/docs/secret-untracked.env"
dirty_out="${scratch}/dirty-out"
if run_build "${dirty}" "${dirty_out}" >"${scratch}/dirty.log" 2>&1; then
  fail "untracked file under a shipped root was not rejected"
fi
grep -Fq "untracked files under shipped reference roots" "${scratch}/dirty.log" || fail "untracked rejection was not reported"
if [[ -f "${dirty_out}/facetheory-reference-1.2.3.tar.gz" ]]; then
  fail "reference bundle was produced despite an untracked sensitive file"
fi
if grep -rqs "SECRET=leaked" "${dirty_out}" 2>/dev/null; then
  fail "untracked sensitive content leaked into release assets"
fi

# Determinism: two identical builds produce identical reference bytes (GNU tar
# only; BSD tar does not honour SOURCE_DATE_EPOCH repacking).
if tar --version 2>/dev/null | grep -q 'GNU tar'; then
  det_a="${scratch}/det-a"
  det_b="${scratch}/det-b"
  SOURCE_DATE_EPOCH=1700000000 PATH="${bin_dir}:${PATH}" \
    bash "${clean}/scripts/build-release-assets.sh" "1.2.3" "${det_a}" >"${scratch}/det-a.log" 2>&1 \
    || { cat "${scratch}/det-a.log" >&2; fail "first deterministic build failed"; }
  SOURCE_DATE_EPOCH=1700000000 PATH="${bin_dir}:${PATH}" \
    bash "${clean}/scripts/build-release-assets.sh" "1.2.3" "${det_b}" >"${scratch}/det-b.log" 2>&1 \
    || { cat "${scratch}/det-b.log" >&2; fail "second deterministic build failed"; }
  cmp -s "${det_a}/facetheory-reference-1.2.3.tar.gz" "${det_b}/facetheory-reference-1.2.3.tar.gz" \
    || fail "reference bundle is not deterministic"
fi

# ---------------------------------------------------------------------------
# Output-directory safety.
#
# The build script recursively deletes its caller-supplied output directory
# (`$2`, `dist` from the Makefile target), so a destination that is not a
# bounded build root has to be refused before the first byte is removed. Every
# case below redirects HOME into the scratch sandbox and keeps a sentinel next
# to the victims, so a regression damages disposable state only: no case here
# passes the real home directory, the real checkout or `/`.
# ---------------------------------------------------------------------------
safety_root="${scratch}/safety"
mkdir -p "${safety_root}"
safety_home="${safety_root}/home"
safety_work="${safety_root}/work/deep"
mkdir -p "${safety_home}" "${safety_work}"
safety_sentinel="${safety_root}/sentinel.txt"
printf 'outside every intended deletion root\n' > "${safety_sentinel}"
printf 'home state\n' > "${safety_home}/survivor.txt"
printf 'work state\n' > "${safety_root}/work/survivor.txt"
printf 'deep state\n' > "${safety_work}/survivor.txt"

expect_output_dir_refusal() {
  local label="$1" workdir="$2" target="$3" expected="$4"
  local log="${safety_root}/$(printf '%s' "${label}" | tr ' /.' '___').log"
  if ( cd "${workdir}" && HOME="${safety_home}" bash "${script_src}" "1.2.3" "${target}" ) \
    >"${log}" 2>&1; then
    cat "${log}" >&2
    fail "${label}: an unsafe output directory was accepted"
  fi
  if ! grep -Fq -- "${expected}" "${log}"; then
    cat "${log}" >&2
    fail "${label}: the refusal did not report '${expected}'"
  fi
}

expect_survivor() {
  local label="$1" path="$2"
  if [[ ! -f "${path}" ]]; then
    fail "${label}: ${path} was deleted"
  fi
}

expect_output_dir_refusal "home directory" "${safety_work}" \
  "${safety_home}" "must not be the home, current, or checkout directory"
expect_survivor "home directory" "${safety_home}/survivor.txt"

expect_output_dir_refusal "working directory" "${safety_work}" \
  "." "must not be the home, current, or checkout directory"
expect_survivor "working directory" "${safety_work}/survivor.txt"

expect_output_dir_refusal "ancestor of the working directory" "${safety_work}" \
  ".." "must not contain"
expect_survivor "ancestor of the working directory" "${safety_root}/work/survivor.txt"

symlink_victim="${safety_root}/symlink-victim"
mkdir -p "${symlink_victim}"
printf 'victim state\n' > "${symlink_victim}/survivor.txt"
ln -s "${symlink_victim}" "${safety_root}/symlink-out"
expect_output_dir_refusal "symlinked output directory" "${safety_work}" \
  "${safety_root}/symlink-out" "is a symlink"
expect_survivor "symlinked output directory" "${symlink_victim}/survivor.txt"

# `link/`, `link//` and `link/.` resolve through the link, so `rm -rf` on any of
# those spellings deletes the physical target rather than the link. `[[ -L ]]`
# is false for all three, so the guard normalizes the raw leaf first; every
# spelling has to be refused and the target has to survive each one.
expect_output_dir_refusal "symlinked output with trailing slash" "${safety_work}" \
  "${safety_root}/symlink-out/" "is a symlink"
expect_survivor "symlinked output with trailing slash" "${symlink_victim}/survivor.txt"

expect_output_dir_refusal "symlinked output with double slash" "${safety_work}" \
  "${safety_root}/symlink-out//" "is a symlink"
expect_survivor "symlinked output with double slash" "${symlink_victim}/survivor.txt"

expect_output_dir_refusal "symlinked output with dot suffix" "${safety_work}" \
  "${safety_root}/symlink-out/." "is a symlink"
expect_survivor "symlinked output with dot suffix" "${symlink_victim}/survivor.txt"

expect_output_dir_refusal "symlinked output with slash and dot suffix" "${safety_work}" \
  "${safety_root}/symlink-out/./" "is a symlink"
expect_survivor "symlinked output with slash and dot suffix" "${symlink_victim}/survivor.txt"

printf 'not a directory\n' > "${safety_root}/plain-file"
expect_output_dir_refusal "existing non-directory" "${safety_work}" \
  "${safety_root}/plain-file" "exists and is not a directory"

expect_output_dir_refusal "blank output directory" "${safety_work}" \
  "   " "the output directory is empty"

checkout_fixture="${safety_root}/checkout"
make_fixture "${checkout_fixture}"
expect_output_dir_refusal "checkout directory" "${checkout_fixture}" \
  "${checkout_fixture}" "must not be the home, current, or checkout directory"
expect_survivor "checkout directory" "${checkout_fixture}/README.md"

# Another checkout is not this build's output directory even when it is nowhere
# near the working directory, this checkout or the home: deleting it destroys a
# repository the caller never named. Both `.git` shapes count - a directory in a
# normal checkout, a gitfile in a worktree or submodule - and the survivor inside
# has to outlive every attempt.
sibling_checkout="${safety_root}/sibling-checkout"
make_fixture "${sibling_checkout}"
printf 'sibling state\n' >"${sibling_checkout}/survivor.txt"
expect_output_dir_refusal "sibling checkout" "${safety_work}" \
  "${sibling_checkout}" "the output directory is a Git checkout"
expect_survivor "sibling checkout" "${sibling_checkout}/survivor.txt"
expect_survivor "sibling checkout" "${sibling_checkout}/README.md"

sibling_gitfile_checkout="${safety_root}/sibling-gitfile-checkout"
mkdir -p "${sibling_gitfile_checkout}"
printf 'gitdir: elsewhere\n' >"${sibling_gitfile_checkout}/.git"
printf 'sibling state\n' >"${sibling_gitfile_checkout}/survivor.txt"
expect_output_dir_refusal "sibling checkout with a gitfile" "${safety_work}" \
  "${sibling_gitfile_checkout}" "the output directory is a Git checkout"
expect_survivor "sibling checkout with a gitfile" \
  "${sibling_gitfile_checkout}/survivor.txt"

# The home directory cannot be an optional candidate. An unset or empty `HOME`
# names no home at all, so the guard cannot prove the caller-named destination is
# not one - and `${HOME:-}` used to be skipped, which deleted the destination
# instead of refusing it. Both environments fail closed before the first byte is
# removed, and the disposable target survives.
expect_output_dir_refusal_without_home() {
  local label="$1" workdir="$2" target="$3" home_mode="$4"
  local log="${safety_root}/$(printf '%s' "${label}" | tr ' /.' '___').log"
  local -a runner=(bash)
  if [[ "${home_mode}" == "unset" ]]; then
    runner=(env -u HOME bash)
  else
    runner=(env HOME= bash)
  fi
  if ( cd "${workdir}" && "${runner[@]}" "${script_src}" "1.2.3" "${target}" ) \
    >"${log}" 2>&1; then
    cat "${log}" >&2
    fail "${label}: an unsafe output directory was accepted without a determinable home"
  fi
  if ! grep -Fq -- "the home directory cannot be determined (HOME is unset or empty)" "${log}"; then
    cat "${log}" >&2
    fail "${label}: the refusal did not report the undeterminable home directory"
  fi
}

expect_output_dir_refusal_without_home "unset HOME" "${safety_work}" \
  "${safety_home}" "unset"
expect_survivor "unset HOME" "${safety_home}/survivor.txt"

expect_output_dir_refusal_without_home "empty HOME" "${safety_work}" \
  "${safety_home}" "empty"
expect_survivor "empty HOME" "${safety_home}/survivor.txt"

# A relative destination inside the build tree is the documented Makefile form
# (`build-release-assets.sh <version> dist`) and must keep working.
relative_fixture="${safety_root}/relative"
make_fixture "${relative_fixture}"
mkdir -p "${relative_fixture}/dist"
printf 'stale asset\n' > "${relative_fixture}/dist/stale.txt"
if ! ( cd "${relative_fixture}" && PATH="${bin_dir}:${PATH}" HOME="${safety_home}" \
  bash "${relative_fixture}/scripts/build-release-assets.sh" "1.2.3" dist ) \
  >"${safety_root}/relative.log" 2>&1; then
  cat "${safety_root}/relative.log" >&2
  fail "a bounded relative output directory was refused"
fi
[[ -f "${relative_fixture}/dist/theory-cloud-facetheory-1.2.3.tgz" ]] \
  || fail "the relative build produced no package tarball"
[[ ! -f "${relative_fixture}/dist/stale.txt" ]] \
  || fail "the relative build did not clean the bounded output directory"

# A trailing slash on a bounded destination is the same directory, not a
# different one: leaf normalization must not turn the documented `dist` form
# into a refusal.
printf 'stale asset\n' > "${relative_fixture}/dist/stale.txt"
if ! ( cd "${relative_fixture}" && PATH="${bin_dir}:${PATH}" HOME="${safety_home}" \
  bash "${relative_fixture}/scripts/build-release-assets.sh" "1.2.3" dist/ ) \
  >"${safety_root}/relative-slash.log" 2>&1; then
  cat "${safety_root}/relative-slash.log" >&2
  fail "a bounded relative output directory with a trailing slash was refused"
fi
[[ -f "${relative_fixture}/dist/theory-cloud-facetheory-1.2.3.tgz" ]] \
  || fail "the trailing-slash relative build produced no package tarball"
[[ ! -f "${relative_fixture}/dist/stale.txt" ]] \
  || fail "the trailing-slash relative build did not clean the bounded output directory"

if [[ "$(cat "${safety_sentinel}")" != "outside every intended deletion root" ]]; then
  fail "the sentinel outside every intended deletion root was damaged"
fi

echo "test-build-release-assets: PASS"