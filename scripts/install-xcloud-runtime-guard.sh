#!/bin/sh
#
# Installs the xCloud runtime repair hook as a small systemd timer. The timer is
# independent of xCloud's Deployment Script field, which is not executed by
# every Dockerfile-only site type.
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this installer as root." >&2
  exit 1
fi

# The hook is downloaded from a pinned commit and checked against a sha256 before
# it is installed (docs/DEPLOY-DOCKER.md, "Pinned installer"). To move the pin,
# run scripts/update-xcloud-guard-pin.sh <commit> and review the diff; the
# installer never follows a branch name.
IMSDA_GUARD_PIN_COMMIT="48c57ce6026525cc85c712593c66ee51fc02c678"
IMSDA_GUARD_PIN_SHA256="fa296471229257f79d9afb597d0fb8a5c943728714c4c4811534cc6ff5df2722"
IMSDA_GUARD_SOURCE_URL="${IMSDA_GUARD_SOURCE_URL:-https://raw.githubusercontent.com/DurantTL/imsda-events/$IMSDA_GUARD_PIN_COMMIT/scripts/xcloud-post-deploy.sh}"
# A different source needs its own checksum; the pinned one only fits the pinned file.
if [ -n "${IMSDA_GUARD_SOURCE_URL_OVERRIDE_SHA256:-}" ]; then
  IMSDA_GUARD_EXPECTED_SHA256="$IMSDA_GUARD_SOURCE_URL_OVERRIDE_SHA256"
else
  IMSDA_GUARD_EXPECTED_SHA256="$IMSDA_GUARD_PIN_SHA256"
fi
IMSDA_GUARD_EXECUTABLE="/usr/local/sbin/imsda-xcloud-runtime-guard"
IMSDA_GUARD_ENV_FILE="/etc/default/imsda-xcloud-runtime-guard"
IMSDA_GUARD_SERVICE_FILE="/etc/systemd/system/imsda-xcloud-runtime-guard.service"
IMSDA_GUARD_TIMER_FILE="/etc/systemd/system/imsda-xcloud-runtime-guard.timer"

IMSDA_GUARD_TEMP_FILE="$(mktemp)"
trap 'rm -f "$IMSDA_GUARD_TEMP_FILE"' EXIT

curl --fail --silent --show-error --location \
  "$IMSDA_GUARD_SOURCE_URL" \
  --output "$IMSDA_GUARD_TEMP_FILE"
IMSDA_GUARD_ACTUAL_SHA256="$(sha256sum "$IMSDA_GUARD_TEMP_FILE" | cut -d' ' -f1)"
if [ "$IMSDA_GUARD_ACTUAL_SHA256" != "$IMSDA_GUARD_EXPECTED_SHA256" ]; then
  echo "The downloaded hook does not match the expected sha256; nothing was installed." >&2
  echo "  expected: $IMSDA_GUARD_EXPECTED_SHA256" >&2
  echo "  actual:   $IMSDA_GUARD_ACTUAL_SHA256" >&2
  exit 1
fi
sh -n "$IMSDA_GUARD_TEMP_FILE"
install -m 0755 "$IMSDA_GUARD_TEMP_FILE" "$IMSDA_GUARD_EXECUTABLE"

if [ ! -e "$IMSDA_GUARD_ENV_FILE" ]; then
  umask 077
  {
    echo 'IMSDA_XCLOUD_RUNTIME_DIR=/home/u_events/.xcloud'
    echo 'IMSDA_XCLOUD_SERVICE=app'
    echo 'IMSDA_XCLOUD_EXPECTED_NETWORK=postgresql_9kgaw_239292_xcloud-network'
    echo 'IMSDA_XCLOUD_CONTAINER_PATTERN=xcloud-site-239298-app-1'
  } > "$IMSDA_GUARD_ENV_FILE"
else
  [ -n "$(tail -c1 "$IMSDA_GUARD_ENV_FILE")" ] && echo >> "$IMSDA_GUARD_ENV_FILE"
  grep -q '^IMSDA_XCLOUD_CONTAINER_PATTERN=' "$IMSDA_GUARD_ENV_FILE" \
    || echo 'IMSDA_XCLOUD_CONTAINER_PATTERN=xcloud-site-239298-app-1' >> "$IMSDA_GUARD_ENV_FILE"
fi

{
  echo '[Unit]'
  echo 'Description=Restore IMSDA Events xCloud runtime override'
  echo 'After=docker.service network-online.target'
  echo 'Requires=docker.service'
  echo
  echo '[Service]'
  echo 'Type=oneshot'
  echo 'EnvironmentFile=/etc/default/imsda-xcloud-runtime-guard'
  echo "ExecStart=$IMSDA_GUARD_EXECUTABLE"
  # Reports each run to the System report (#1382) when imsda-heartbeat is installed; a no-op otherwise, and the leading
  # "-" means it can never fail the unit. $$ is systemd's escape, so the shell sees $H and $SERVICE_RESULT.
  cat <<'HEARTBEAT_LINE'
ExecStopPost=-/bin/sh -c 'H=/usr/local/bin/imsda-heartbeat; [ -x "$$H" ] || exit 0; if [ "$$SERVICE_RESULT" = success ]; then "$$H" server-runtime-guard SUCCEEDED result=ok; else "$$H" server-runtime-guard FAILED result=failed; fi'
HEARTBEAT_LINE
} > "$IMSDA_GUARD_SERVICE_FILE"

{
  echo '[Unit]'
  echo 'Description=Continuously verify the IMSDA Events xCloud runtime override'
  echo
  echo '[Timer]'
  echo 'OnBootSec=15s'
  echo 'OnUnitActiveSec=30s'
  echo 'AccuracySec=5s'
  echo 'Persistent=true'
  echo 'Unit=imsda-xcloud-runtime-guard.service'
  echo
  echo '[Install]'
  echo 'WantedBy=timers.target'
} > "$IMSDA_GUARD_TIMER_FILE"

systemctl daemon-reload
systemctl enable --now imsda-xcloud-runtime-guard.timer
systemctl start imsda-xcloud-runtime-guard.service

echo
echo "Installed the IMSDA xCloud runtime guard."
echo "Status: systemctl status imsda-xcloud-runtime-guard.timer --no-pager"
echo "Logs:   journalctl -u imsda-xcloud-runtime-guard.service -n 50 --no-pager"
