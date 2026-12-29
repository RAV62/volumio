#!/bin/sh
# Remove only the system integration created by this plugin.  Active/previous
# CamillaDSP YAML, the backend installation and Volumio user preferences are
# intentionally left untouched.
set -eu

if [ "$(id -u)" -ne 0 ]; then
    echo "[dspstudio] Run as root: sudo sh $0" >&2
    exit 1
fi

rm -f -- /etc/sudoers.d/dspstudio-volumio
rm -f -- /usr/local/sbin/dspstudio-volumio-apply
rm -rf -- /opt/dspstudio-volumio
rm -rf -- /var/lib/dspstudio-volumio

echo "[dspstudio] Removed privileged helper and trusted copies."
echo "[dspstudio] Active CamillaDSP configuration, backend and user plans were not changed."
echo "pluginuninstallend"
