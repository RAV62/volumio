#!/bin/sh
# Remove only the system integration created by this plugin.  Active/previous
# CamillaDSP YAML, the backend installation and Volumio user preferences are
# intentionally left untouched.
set -eu

if [ "$(id -u)" -ne 0 ]; then
    echo "[dspstudio] Run as root: sudo sh $0" >&2
    exit 1
fi

rm -f -- /etc/systemd/system/dspstudio-apply@.service
if ! systemctl disable --now camilladsp.service >/dev/null 2>&1; then
    echo "[dspstudio] CamillaDSP was not active or already removed; continuing cleanup" >&2
fi
rm -f -- /etc/systemd/system/camilladsp.service
rm -f -- /etc/modprobe.d/dspstudio-snd-aloop.conf
rm -f -- /etc/modules-load.d/dspstudio-snd-aloop.conf
systemctl daemon-reload
# Remove integration written by releases before the systemd boundary was
# introduced.  The current installer never creates these two files.
rm -f -- /etc/sudoers.d/dspstudio-volumio
rm -f -- /etc/sudoers.d/zz-dspstudio-volumio
rm -f -- /usr/local/sbin/dspstudio-volumio-apply
rm -rf -- /opt/dspstudio-volumio
rm -rf -- /var/lib/dspstudio-volumio

echo "[dspstudio] Removed the systemd guarded-apply and CamillaDSP units, Loopback boot files, legacy sudo launcher and trusted copies."
echo "[dspstudio] Active CamillaDSP configuration, backend and user plans were not changed; Volumio will regenerate its ALSA route after removing the plugin."
echo "pluginuninstallend"
