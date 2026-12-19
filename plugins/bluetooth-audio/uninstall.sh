#!/bin/sh
# Remove only plugin-owned system integration. Bluetooth pairings, BlueZ and
# Volumio's own audio configuration are preserved.
set -u

NAME="Bluetooth Audio"
CONFIG_DIR="/data/configuration/music_service/bluetooth-audio"
BLUEALSA_DROPIN="/etc/systemd/system/bluealsa.service.d/60-bluetooth-audio-codecs.conf"
HUB_UNIT="/etc/systemd/system/bluetooth-audio-hub.service"
APLAY_UNIT="/etc/systemd/system/bluetooth-audio-aplay.service"

if [ "$(id -u)" -eq 0 ]; then
    SUDO=""
else
    SUDO="sudo"
fi

say() {
    printf '[%s] %s\n' "$NAME" "$*"
}

say "Stopping plugin services"
$SUDO systemctl stop bluetooth-audio-aplay.service 2>/dev/null || true
$SUDO systemctl stop bluetooth-audio-hub.service 2>/dev/null || true
$SUDO systemctl disable bluetooth-audio-hub.service 2>/dev/null || true
$SUDO rm -f "$HUB_UNIT" "$APLAY_UNIT" /run/bluetooth-audio/state.json /run/bluetooth-audio/pairing-until
$SUDO rmdir /run/bluetooth-audio 2>/dev/null || true

if [ -f "$BLUEALSA_DROPIN" ]; then
    $SUDO rm -f "$BLUEALSA_DROPIN"
    $SUDO systemctl daemon-reload
    $SUDO systemctl restart bluealsa 2>/dev/null || true
fi

# Remove only our generated ALSA contribution. A rebuild is left to Volumio's
# plugin lifecycle, which removes the plugin from AAMPP.
$SUDO rm -f "$CONFIG_DIR/asound/volumioBt.volumioBtOut.-1.conf" 2>/dev/null || true
$SUDO systemctl daemon-reload

say "Removed plugin services and ALSA contribution. Bluetooth pairings were kept."
echo "pluginuninstallend"
exit 0
