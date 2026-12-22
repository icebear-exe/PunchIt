#!/usr/bin/env bash
# Install / refresh the punchit systemd units. Generic and idempotent — safe to run on EVERY redeploy.
# It NEVER touches PUNCHIT_STATE_DIR, so enrollments, cookies and leave days survive untouched ("the clock is
# not reset"). Override any of DIR / APPUSER / NODE / STATE as environment variables.
#
#   sudo DIR=/home/ubuntu/punchit APPUSER=ubuntu ./deploy/install.sh
set -euo pipefail

DIR="${DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
APPUSER="${APPUSER:-$(stat -c %U "$DIR")}"
NODE="${NODE:-$(command -v node || true)}"
STATE="${STATE:-/var/lib/punchit}"
[ -n "$NODE" ] || { echo "node not found on PATH; pass NODE=/path/to/node"; exit 1; }

echo "DIR=$DIR  USER=$APPUSER  NODE=$NODE  STATE=$STATE"

# Persistent state dir (kept across redeploys). Create only if missing; never wipe it.
install -d -o "$APPUSER" -g "$APPUSER" "$STATE"
# Make sure the app reads/writes the persistent dir.
if ! grep -q '^PUNCHIT_STATE_DIR=' "$DIR/.env" 2>/dev/null; then
  echo "PUNCHIT_STATE_DIR=$STATE" >> "$DIR/.env"
fi

UNITS="punchit-bot.service punchit-punch-in.service punchit-punch-in.timer punchit-punch-out.service punchit-punch-out.timer punchit-keepalive.service punchit-keepalive.timer"
for f in $UNITS; do
  sed -e "s#__USER__#$APPUSER#g" -e "s#__DIR__#$DIR#g" -e "s#__NODE__#$NODE#g" "$DIR/deploy/$f" > "/etc/systemd/system/$f"
done

systemctl daemon-reload
systemctl enable --now punchit-bot.service punchit-punch-in.timer punchit-punch-out.timer punchit-keepalive.timer
systemctl restart punchit-bot.service   # pick up new code; state is untouched
echo "installed. state dir: $STATE (preserved across redeploys)"
