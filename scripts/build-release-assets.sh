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

# The `rm -rf "${OUTPUT_DIR}"` below is this script's only destructive step and
# the directory is caller-supplied (the Makefile passes `dist`). Refuse, before
# the first byte is removed, anything a clean build must not recursively delete:
# an empty value, a symlink (in any spelling), the filesystem root, the home
# directory, the current directory or this checkout, an ancestor of either, and
# an existing non-directory.
guard_output_dir() {
  local raw="$1" leaf resolved candidate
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
  for candidate in "${HOME:-}" "$(pwd)" "${ROOT_DIR}"; do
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
