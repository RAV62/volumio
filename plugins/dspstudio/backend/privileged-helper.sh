#!/bin/sh
# Root-owned, fixed-path launcher for the single live operation exposed to Volumio.
# It is installed by install.sh and may be invoked without a password only as
# root.  Trusted Python code, templates, profiles and the CamillaDSP binary are
# copied into /opt/dspstudio-volumio at install time and are not user-writable.
set -eu

HELPER_ROOT=/opt/dspstudio-volumio
STATE_ROOT=/home/volumio/dsp-studio
EVIDENCE_DIR=/var/lib/dspstudio-volumio/evidence

if [ "$#" -ne 2 ]; then
    echo "usage: dspstudio-volumio-apply PROFILE_ID TEMPLATE_ID" >&2
    exit 64
fi

case "$1" in
    [a-z0-9]*) ;;
    *) exit 64 ;;
esac
case "$1" in
    *[!a-z0-9._-]*) exit 64 ;;
esac
case "$2" in
    [a-z0-9]*) ;;
    *) exit 64 ;;
esac
case "$2" in
    *[!a-z0-9_]*) exit 64 ;;
esac

umask 077
evidence="$EVIDENCE_DIR/$(date -u +%Y%m%dT%H%M%SZ)-$$.json"
exec /usr/bin/python3 -B "$HELPER_ROOT/backend/bridge.py" apply \
    --root "$HELPER_ROOT" --state-root "$STATE_ROOT" \
    --profile "$1" --template "$2" --evidence "$evidence"
