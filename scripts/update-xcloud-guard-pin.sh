#!/bin/sh
#
# Moves the pinned commit and sha256 in scripts/install-xcloud-runtime-guard.sh
# to a commit you name. Run it from a checkout that has that commit, then review
# and commit the change. Usage: scripts/update-xcloud-guard-pin.sh <40-char-commit>
set -eu

COMMIT="${1:-}"
case "$COMMIT" in
  *[!0-9a-f]*|"") echo "Usage: $0 <40-character commit sha>" >&2; exit 1 ;;
esac
if [ "${#COMMIT}" -ne 40 ]; then
  echo "Usage: $0 <40-character commit sha>" >&2
  exit 1
fi

ROOT="$(git rev-parse --show-toplevel)"
INSTALLER="$ROOT/scripts/install-xcloud-runtime-guard.sh"
if ! git -C "$ROOT" cat-file -e "$COMMIT:scripts/xcloud-post-deploy.sh" 2>/dev/null; then
  echo "Commit $COMMIT does not contain scripts/xcloud-post-deploy.sh in this checkout." >&2
  exit 1
fi
if git -C "$ROOT" rev-parse --verify --quiet refs/remotes/origin/main >/dev/null; then
  if ! git -C "$ROOT" merge-base --is-ancestor "$COMMIT" refs/remotes/origin/main; then
    echo "Commit $COMMIT is not part of origin/main. Pin a merged commit." >&2
    exit 1
  fi
fi
SUM="$(git -C "$ROOT" show "$COMMIT:scripts/xcloud-post-deploy.sh" | sha256sum | cut -d' ' -f1)"

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
sed -e "s/^IMSDA_GUARD_PIN_COMMIT=.*/IMSDA_GUARD_PIN_COMMIT=\"$COMMIT\"/" \
    -e "s/^IMSDA_GUARD_PIN_SHA256=.*/IMSDA_GUARD_PIN_SHA256=\"$SUM\"/" \
    "$INSTALLER" > "$TMP"
cat "$TMP" > "$INSTALLER"
echo "Pinned $COMMIT (sha256 $SUM). Review the diff and commit it."
