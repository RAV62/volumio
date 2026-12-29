#!/bin/sh
# Raspberry DSP Studio installer for Volumio 4 / Bookworm.
#
# Volumio runs this script as root after copying the plugin directory.  The
# script prepares a small root-owned copy of the trusted live-apply backend and
# permits the nopasswd sudo helper to execute only that fixed launcher.  It does
# not stop CamillaDSP, probe ALSA, rewrite active.yml or restart audio services.
set -eu

PLUGIN_SOURCE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PLUGIN_DEST=/data/plugins/audio_interface/dspstudio
CONFIG_DIR=/data/configuration/audio_interface/dspstudio
BACKEND_ROOT=/home/volumio/dsp-studio
HELPER_ROOT=/opt/dspstudio-volumio
STAGE_DIR=/opt/.dspstudio-volumio.stage.$$
LAUNCHER=/usr/local/sbin/dspstudio-volumio-apply
SUDOERS=/etc/sudoers.d/dspstudio-volumio
EVIDENCE_DIR=/var/lib/dspstudio-volumio/evidence
SUDO_TMP=

say() {
    printf '[dspstudio] %s\n' "$*"
}

fail() {
    printf '[dspstudio] ERROR: %s\n' "$*" >&2
    exit 1
}

cleanup() {
    rm -rf -- "$STAGE_DIR"
    if [ -n "$SUDO_TMP" ]; then rm -f -- "$SUDO_TMP"; fi
}
trap cleanup EXIT HUP INT TERM

if [ "$(id -u)" -ne 0 ]; then
    fail "install as root (for example: sudo sh $PLUGIN_SOURCE/install.sh)"
fi

for required in \
    "$PLUGIN_SOURCE/index.js" \
    "$PLUGIN_SOURCE/backend/bridge.py" \
    "$PLUGIN_SOURCE/backend/privileged-helper.sh" \
    "$PLUGIN_SOURCE/templates/stereo_2_0.json" \
    "$PLUGIN_SOURCE/templates/four_way_4_0.json" \
    "$BACKEND_ROOT/dspstudio/cli.py" \
    "$BACKEND_ROOT/dspstudio/render.py" \
    "$BACKEND_ROOT/bin/camilladsp" \
    "$BACKEND_ROOT/profiles/u7-prime-super.json"; do
    [ -f "$required" ] || fail "required file is missing: $required"
done
command -v python3 >/dev/null 2>&1 || fail "python3 is required"
command -v visudo >/dev/null 2>&1 || fail "visudo is required"
[ -d /etc/sudoers.d ] || fail "/etc/sudoers.d is missing"

# Plugin files are normally already copied here by Volumio.  This also makes a
# direct "sudo sh install.sh" from an uploaded package work as documented.
if [ "$PLUGIN_SOURCE" != "$PLUGIN_DEST" ]; then
    say "Copying plugin files to $PLUGIN_DEST"
    install -d -m 0755 "$PLUGIN_DEST/backend" "$PLUGIN_DEST/templates" "$PLUGIN_DEST/i18n"
    cp "$PLUGIN_SOURCE/index.js" "$PLUGIN_SOURCE/config.json" "$PLUGIN_SOURCE/package.json" \
        "$PLUGIN_SOURCE/install.sh" "$PLUGIN_SOURCE/uninstall.sh" "$PLUGIN_SOURCE/README.md" "$PLUGIN_DEST/"
    cp "$PLUGIN_SOURCE/backend/bridge.py" "$PLUGIN_SOURCE/backend/privileged-helper.sh" "$PLUGIN_DEST/backend/"
    cp "$PLUGIN_SOURCE/templates/"*.json "$PLUGIN_DEST/templates/"
    cp "$PLUGIN_SOURCE/i18n/"*.json "$PLUGIN_DEST/i18n/"
fi
chown -R volumio:volumio "$PLUGIN_DEST"
chmod 0644 "$PLUGIN_SOURCE/index.js" "$PLUGIN_SOURCE/config.json" "$PLUGIN_SOURCE/package.json" "$PLUGIN_DEST/backend/bridge.py" 2>/dev/null || true
chmod 0755 "$PLUGIN_DEST/backend/privileged-helper.sh"

install -d -m 0755 "$CONFIG_DIR"
chown volumio:volumio "$CONFIG_DIR"
if [ ! -f "$CONFIG_DIR/config.json" ]; then
    install -o volumio -g volumio -m 0600 "$PLUGIN_DEST/config.json" "$CONFIG_DIR/config.json"
fi

# Assemble a fresh trusted snapshot.  The live process runs Volumio and backend
# code as "volumio"; the code and binary executed through sudo must not be
# writable by that account.
rm -rf -- "$STAGE_DIR"
install -d -m 0755 "$STAGE_DIR/dspstudio" "$STAGE_DIR/profiles" "$STAGE_DIR/configs" \
    "$STAGE_DIR/bin" "$STAGE_DIR/backend" "$STAGE_DIR/templates"
cp -R "$BACKEND_ROOT/dspstudio/." "$STAGE_DIR/dspstudio/"
find "$STAGE_DIR/dspstudio" -type d -name __pycache__ -prune -exec rm -rf -- {} +
cp "$BACKEND_ROOT/bin/camilladsp" "$STAGE_DIR/bin/camilladsp"
cp "$BACKEND_ROOT/profiles/"*.json "$STAGE_DIR/profiles/"
cp "$BACKEND_ROOT/configs/"*.json "$STAGE_DIR/configs/"
cp "$PLUGIN_DEST/backend/bridge.py" "$STAGE_DIR/backend/bridge.py"
cp "$PLUGIN_DEST/templates/"*.json "$STAGE_DIR/templates/"
chown -R root:root "$STAGE_DIR"
chmod -R u=rwX,go=rX "$STAGE_DIR"
chmod 0755 "$STAGE_DIR/bin/camilladsp"
rm -rf -- "$HELPER_ROOT"
mv -- "$STAGE_DIR" "$HELPER_ROOT"

install -d -m 0755 /usr/local/sbin
install -o root -g root -m 0755 "$PLUGIN_DEST/backend/privileged-helper.sh" "$LAUNCHER"
install -d -m 0755 /var/lib/dspstudio-volumio
install -d -o root -g root -m 0700 "$EVIDENCE_DIR"

SUDO_TMP=$(mktemp /etc/sudoers.d/.dspstudio-volumio.XXXXXX)
printf '%s\n' \
    '# Raspberry DSP Studio: only the fixed, root-owned audit launcher.' \
    'volumio ALL=(root) NOPASSWD: /usr/local/sbin/dspstudio-volumio-apply' \
    > "$SUDO_TMP"
chmod 0440 "$SUDO_TMP"
visudo -cf "$SUDO_TMP" >/dev/null || fail "generated sudoers rule did not validate"
mv -f -- "$SUDO_TMP" "$SUDOERS"
SUDO_TMP=
chown root:root "$SUDOERS"
chmod 0440 "$SUDOERS"

say "Installed plugin at $PLUGIN_DEST"
say "Trusted apply helper installed at $LAUNCHER (assets: $HELPER_ROOT)"
say "The CamillaDSP configuration and running services were not changed."
echo "plugininstallend"
