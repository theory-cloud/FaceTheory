#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_DIR="$ROOT_DIR/ts"

if [[ $# -ge 1 && -n "${1}" ]]; then
  VERSION="${1}"
elif [[ -x "$ROOT_DIR/scripts/read-version.sh" ]] || [[ -f "$ROOT_DIR/VERSION" ]]; then
  VERSION="$("$ROOT_DIR/scripts/read-version.sh")"
else
  VERSION="$(cd "$PACKAGE_DIR" && npm pkg get version | tr -d '\"')"
fi

OUTPUT_DIR="${2:-/tmp/facetheory-release-v${VERSION}}"
RESOLVED_OUTPUT_DIR=""

fail() {
  echo "build-release-assets: FAIL ($*)" >&2
  exit 1
}

# Resolve a path to its physical absolute form without requiring the path itself
# to exist: walk up to the deepest existing ancestor, normalise that, then
# re-append the components that do not exist yet. `..` and symlinked ancestors
# resolve the way the filesystem would resolve them, which is what the delete
# below acts on.
physical_path() {
  local target="$1" tail=""
  while [[ ! -d "${target}" ]]; do
    tail="/$(basename -- "${target}")${tail}"
    target="$(dirname -- "${target}")"
    if [[ -z "${target}" || "${target}" == "/" ]]; then
      break
    fi
  done
  (
    cd -- "${target}" || exit 1
    printf '%s%s\n' "$(pwd -P)" "${tail}"
  )
}

# Strip the spellings of "this same directory" that hide a symlinked leaf from
# `[[ -L ]]`: trailing slashes and trailing `/.` segments. `rm -rf link`,
# `rm -rf link/`, `rm -rf link//` and `rm -rf link/.` all resolve through the
# link, so the symlink check has to look at the same leaf the delete acts on.
# The root is returned unchanged, because stripping it would leave an empty
# value that resolves to the root again by a different route.
normalize_leaf() {
  local leaf="$1"
  while [[ "${leaf}" != "/" ]]; do
    case "${leaf}" in
      */)
        leaf="${leaf%/}"
        ;;
      */.)
        leaf="${leaf%/.}"
        ;;
      *)
        break
        ;;
    esac
  done
  printf '%s\n' "${leaf}"
}

# The home directory this environment names, resolved physically: a home reached
# through a symlink and the same home spelled by its physical path are one
# directory, and a `HOME` that does not exist resolves to nothing rather than
# silently becoming the working directory.
home_from_environment() {
  local home="${HOME:-}"
  if [[ -z "${home//[[:space:]]/}" ]]; then
    return 0
  fi
  (
    cd -- "${home}" 2>/dev/null || exit 0
    pwd -P
  )
}

# The account's home directory from the account database, which is independent
# of `$HOME`. Bash's own `~` expansion falls back to that entry, so this reports
# the real home when `HOME` is redirected, and nothing when the entry cannot be
# read.
home_from_account_database() {
  env -u HOME bash -c 'cd -- ~ 2>/dev/null && pwd -P' 2>/dev/null || true
}

# The `rm -rf "${OUTPUT_DIR}"` below is this script's only destructive step and
# the directory is caller-supplied (the Makefile passes `dist`). Refuse, before
# the first byte is removed, anything a clean build must not recursively delete:
# an empty value, a symlink (in any spelling), the filesystem root, the home
# directory, the current directory or this checkout, an ancestor of either, a
# Git checkout of its own, and an existing non-directory.
#
# The home directory is not optional. This guard's whole reason to exist is the
# caller-named destination a wrapper built from `$HOME`, so an environment that
# does not name a home - `HOME` unset or empty - cannot be proven to exclude it:
# `${HOME:-}` used to be skipped when empty, which turned the home refusal into a
# no-op and let `rm -rf "$HOME"` through. It fails closed instead, and the
# account database home is protected on top of the configured one.
guard_output_dir() {
  local raw="$1" leaf resolved candidate environment_home account_home
  if [[ -z "${raw//[[:space:]]/}" ]]; then
    fail "the output directory is empty"
  fi
  leaf="$(normalize_leaf "${raw}")"
  if [[ -z "${leaf}" ]]; then
    fail "the output directory is empty"
  fi
  if [[ -L "${leaf}" ]]; then
    fail "the output directory is a symlink: ${raw}"
  fi
  resolved="$(physical_path "${leaf}")"
  if [[ -z "${resolved}" ]]; then
    fail "the output directory could not be resolved: ${raw}"
  fi
  if [[ "${resolved}" == "/" ]]; then
    fail "the filesystem root cannot be the output directory"
  fi
  environment_home="$(home_from_environment)"
  if [[ -z "${environment_home}" ]]; then
    fail "the home directory cannot be determined (HOME is unset or empty): ${raw}"
  fi
  account_home="$(home_from_account_database)"
  for candidate in "${environment_home}" "${account_home}" "$(pwd)" "${ROOT_DIR}"; do
    if [[ -z "${candidate}" ]]; then
      continue
    fi
    candidate="$(physical_path "${candidate}")"
    if [[ "${resolved}" == "${candidate}" ]]; then
      fail "the output directory must not be the home, current, or checkout directory: ${resolved}"
    fi
    case "${candidate}/" in
      "${resolved}/"*)
        fail "the output directory must not contain ${candidate}: ${resolved}"
        ;;
    esac
  done
  # Another checkout is not this build's output directory: `.git` is a directory
  # in a normal checkout and a gitfile in a worktree or submodule, and `-e`/`-L`
  # cover both without following anything the delete would not follow.
  if [[ -e "${resolved}/.git" || -L "${resolved}/.git" ]]; then
    fail "the output directory is a Git checkout: ${resolved}"
  fi
  if [[ -e "${resolved}" && ! -d "${resolved}" ]]; then
    fail "the output path exists and is not a directory: ${resolved}"
  fi
  RESOLVED_OUTPUT_DIR="${resolved}"
}

guard_output_dir "${OUTPUT_DIR}"
OUTPUT_DIR="${RESOLVED_OUTPUT_DIR}"
REFERENCE_DIR="$OUTPUT_DIR/facetheory-reference-$VERSION"

rm -rf "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd "$OUTPUT_DIR" && pwd)"
REFERENCE_DIR="$OUTPUT_DIR/facetheory-reference-$VERSION"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

tmp_package_dir="${tmp_dir}/ts"
cp -a "$PACKAGE_DIR" "$tmp_package_dir"

rm -rf "$tmp_package_dir/node_modules"
rm -rf "$tmp_package_dir/dist"

(
  cd "$tmp_package_dir"
  npm ci --ignore-scripts >/dev/null
  npm run build >/dev/null
)

if [[ -n "${SOURCE_DATE_EPOCH:-}" ]]; then
  SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH}" TMP_PACKAGE_DIR="${tmp_package_dir}" python3 - <<'PY'
import os
from pathlib import Path

epoch = int(os.environ["SOURCE_DATE_EPOCH"])
root = Path(os.environ["TMP_PACKAGE_DIR"])

targets = [
    root / "LICENSE",
    root / "README.md",
    root / "package.json",
]

dist = root / "dist"
if dist.is_dir():
    targets.extend(dist.rglob("*"))

for path in targets:
    if path.exists():
        os.utime(path, (epoch, epoch))
PY
fi

(
  cd "$tmp_package_dir"
  npm pack --pack-destination "$OUTPUT_DIR"
)

# Assemble the reference bundle from tracked source only. `git archive` emits the
# committed blobs at HEAD, so untracked files (including sensitive or generated
# files accidentally left under docs/, infra/, or ts/examples/) can never enter a
# shipped release asset.
if ! command -v git >/dev/null 2>&1 || ! git -C "$ROOT_DIR" rev-parse --git-dir >/dev/null 2>&1; then
  echo "build-release-assets: FAIL (a git checkout is required to assemble the reference bundle from tracked source)" >&2
  exit 1
fi

untracked="$(git -C "$ROOT_DIR" ls-files --others --exclude-standard -- docs infra ts/examples)"
if [[ -n "${untracked}" ]]; then
  echo "build-release-assets: FAIL (untracked files under shipped reference roots):" >&2
  printf '%s\n' "${untracked}" >&2
  exit 1
fi

mkdir -p "$REFERENCE_DIR"
git -C "$ROOT_DIR" archive --format=tar HEAD -- \
  README.md CHANGELOG.md LICENSE \
  docs infra ts/README.md ts/LICENSE ts/examples \
  | tar -x -C "$REFERENCE_DIR"

# Keep the reference bundle focused on source docs and examples, not workspace artifacts.
find "$REFERENCE_DIR/infra" "$REFERENCE_DIR/ts/examples" \
  \( -type d \( -name node_modules -o -name deploy -o -name dist -o -name dist-static \) \) \
  -prune -exec rm -rf {} +

if [[ -n "${SOURCE_DATE_EPOCH:-}" ]]; then
  SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH}" REFERENCE_DIR="${REFERENCE_DIR}" python3 - <<'PY'
import os
from pathlib import Path

epoch = int(os.environ["SOURCE_DATE_EPOCH"])
root = Path(os.environ["REFERENCE_DIR"])

for path in [root, *root.rglob("*")]:
    if path.exists():
        os.utime(path, (epoch, epoch))
PY
fi

reference_tarball="$OUTPUT_DIR/facetheory-reference-$VERSION.tar.gz"
if [[ -n "${SOURCE_DATE_EPOCH:-}" ]] && tar --version 2>/dev/null | grep -q 'GNU tar'; then
  GZIP=-n tar \
    --sort=name \
    --mtime="@${SOURCE_DATE_EPOCH}" \
    --owner=0 \
    --group=0 \
    --numeric-owner \
    -czf "$reference_tarball" \
    -C "$OUTPUT_DIR" \
    "facetheory-reference-$VERSION"
else
  tar -czf "$reference_tarball" -C "$OUTPUT_DIR" "facetheory-reference-$VERSION"
fi

(
  cd "$OUTPUT_DIR"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum ./*.tgz ./*.tar.gz > SHA256SUMS.txt
  else
    shasum -a 256 ./*.tgz ./*.tar.gz > SHA256SUMS.txt
  fi
)

printf '%s\n' "$OUTPUT_DIR"
