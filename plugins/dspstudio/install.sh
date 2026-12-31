#!/bin/sh
# Raspberry DSP Studio installer for Volumio 4 / Bookworm.
#
# Volumio runs this script as root after copying the plugin directory.  The
# script prepares a root-owned copy of the trusted live-apply backend and its
# fixed systemd templates. Runtime code, profiles, templates, Loopback routing
# and the CamillaDSP binary come from this package, not from a hand-prepared
# home directory. An existing non-empty active.yml is never overwritten.
# Volumio itself performs the controlled restart after installation; this
# script never restarts the Volumio process that invoked it.
set -eu

PLUGIN_SOURCE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PLUGIN_DEST=/data/plugins/audio_interface/dspstudio
CONFIG_DIR=/data/configuration/audio_interface/dspstudio
BACKEND_ROOT=/home/volumio/dsp-studio
HELPER_ROOT=/opt/dspstudio-volumio
STAGE_DIR=/opt/.dspstudio-volumio.stage.$$
UNIT_NAME=dspstudio-apply@.service
UNIT_TARGET=/etc/systemd/system/$UNIT_NAME
CAMILLA_UNIT=camilladsp.service
CAMILLA_TARGET=/etc/systemd/system/$CAMILLA_UNIT
LOOPBACK_MODPROBE=/etc/modprobe.d/dspstudio-snd-aloop.conf
LOOPBACK_MODULES=/etc/modules-load.d/dspstudio-snd-aloop.conf
OLD_LAUNCHER=/usr/local/sbin/dspstudio-volumio-apply
EVIDENCE_DIR=/var/lib/dspstudio-volumio/evidence
RESPONSE_DIR=/var/lib/dspstudio-volumio/responses

say() {
    printf '[dspstudio] %s\n' "$*"
}

fail() {
    printf '[dspstudio] ERROR: %s\n' "$*" >&2
    exit 1
}

# The shared Volumio updater runs install.sh as the unprivileged plugin user.
# Re-enter as root before touching the trusted snapshot or systemd units. A
# normal manual install via sudo is already root and does not take this path.
if [ "$(id -u)" -ne 0 ]; then
    command -v sudo >/dev/null 2>&1 || fail "install as root (sudo is not installed)"
    say "Installing Raspberry DSP Studio; administrator rights are required"
    exec sudo -n -- /bin/sh "$0" "$@"
fi

cleanup() {
    rm -rf -- "$STAGE_DIR"
}
trap cleanup EXIT HUP INT TERM

if [ "$(id -u)" -ne 0 ]; then
    fail "install as root (for example: sudo sh $PLUGIN_SOURCE/install.sh)"
fi

for required in \
    "$PLUGIN_SOURCE/index.js" \
    "$PLUGIN_SOURCE/personal-ui.js" \
    "$PLUGIN_SOURCE/workbench-server.js" \
    "$PLUGIN_SOURCE/workbench/index.html" \
    "$PLUGIN_SOURCE/workbench/workbench.css" \
    "$PLUGIN_SOURCE/workbench/workbench.js" \
    "$PLUGIN_SOURCE/workbench/favicon.svg" \
    "$PLUGIN_SOURCE/plugin-update/index.js" \
    "$PLUGIN_SOURCE/plugin-update/update_guard.js" \
    "$PLUGIN_SOURCE/backend/bridge.py" \
    "$PLUGIN_SOURCE/backend/privileged-helper.sh" \
    "$PLUGIN_SOURCE/backend/bin/camilladsp" \
    "$PLUGIN_SOURCE/backend/dspstudio/cli.py" \
    "$PLUGIN_SOURCE/backend/dspstudio/render.py" \
    "$PLUGIN_SOURCE/backend/dspstudio/user_schemes.py" \
    "$PLUGIN_SOURCE/backend/dspstudio/scheme_store.py" \
    "$PLUGIN_SOURCE/backend/dspstudio/scheme_draft.py" \
    "$PLUGIN_SOURCE/backend/configs/stage5d_car_6_0_reference.json" \
    "$PLUGIN_SOURCE/backend/configs/stage5d_car_6_0_reference_2to8.json" \
    "$PLUGIN_SOURCE/backend/baseline/stereo_2_0.yml" \
    "$PLUGIN_SOURCE/backend/profiles/u7-prime-super.json" \
    "$PLUGIN_SOURCE/systemd/$UNIT_NAME" \
    "$PLUGIN_SOURCE/systemd/$CAMILLA_UNIT" \
    "$PLUGIN_SOURCE/systemd/snd-aloop.conf" \
    "$PLUGIN_SOURCE/systemd/dspstudio-snd-aloop.modules-load.conf" \
    "$PLUGIN_SOURCE/asound/dspstudioSink.dspstudioPost.-10.conf" \
    "$PLUGIN_SOURCE/templates/stereo_2_0.json" \
    "$PLUGIN_SOURCE/templates/four_way_4_0.json"; do
    [ -f "$required" ] || fail "required file is missing: $required"
done
command -v python3 >/dev/null 2>&1 || fail "python3 is required"
command -v systemctl >/dev/null 2>&1 || fail "systemctl is required"
command -v modprobe >/dev/null 2>&1 || fail "modprobe is required"
[ -d /etc/systemd/system ] || fail "/etc/systemd/system is missing"

# Plugin files are normally already copied here by Volumio.  This also makes a
# direct "sudo sh install.sh" from an uploaded package work as documented.
if [ "$PLUGIN_SOURCE" != "$PLUGIN_DEST" ]; then
    say "Copying plugin files to $PLUGIN_DEST"
    rm -rf -- "$PLUGIN_DEST/backend" "$PLUGIN_DEST/templates" "$PLUGIN_DEST/i18n" "$PLUGIN_DEST/systemd" "$PLUGIN_DEST/asound" "$PLUGIN_DEST/workbench" "$PLUGIN_DEST/plugin-update"
    install -d -m 0755 "$PLUGIN_DEST"
    cp "$PLUGIN_SOURCE/index.js" "$PLUGIN_SOURCE/personal-ui.js" "$PLUGIN_SOURCE/workbench-server.js" "$PLUGIN_SOURCE/config.json" "$PLUGIN_SOURCE/package.json" \
        "$PLUGIN_SOURCE/package-lock.json" "$PLUGIN_SOURCE/volumio-plugin.json" "$PLUGIN_SOURCE/LICENSE" \
        "$PLUGIN_SOURCE/install.sh" "$PLUGIN_SOURCE/uninstall.sh" "$PLUGIN_SOURCE/README.md" \
        "$PLUGIN_SOURCE/USER-GUIDE.en.md" "$PLUGIN_SOURCE/USER-GUIDE.ru.md" "$PLUGIN_DEST/"
    cp -R "$PLUGIN_SOURCE/backend" "$PLUGIN_SOURCE/templates" "$PLUGIN_SOURCE/i18n" \
        "$PLUGIN_SOURCE/systemd" "$PLUGIN_SOURCE/asound" "$PLUGIN_SOURCE/workbench" \
        "$PLUGIN_SOURCE/plugin-update" "$PLUGIN_DEST/"
    if [ -d "$PLUGIN_SOURCE/node_modules" ]; then
        rm -rf -- "$PLUGIN_DEST/node_modules"
        cp -R "$PLUGIN_SOURCE/node_modules" "$PLUGIN_DEST/node_modules"
    fi
fi
chown -R volumio:volumio "$PLUGIN_DEST"
chmod 0644 "$PLUGIN_DEST/index.js" "$PLUGIN_DEST/personal-ui.js" "$PLUGIN_DEST/config.json" \
    "$PLUGIN_DEST/package.json" "$PLUGIN_DEST/package-lock.json" "$PLUGIN_DEST/volumio-plugin.json" \
    "$PLUGIN_DEST/LICENSE" "$PLUGIN_DEST/README.md" "$PLUGIN_DEST/USER-GUIDE.en.md" \
    "$PLUGIN_DEST/USER-GUIDE.ru.md" "$PLUGIN_DEST/backend/bridge.py"
chmod 0755 "$PLUGIN_DEST/backend/privileged-helper.sh"
chmod 0755 "$PLUGIN_DEST/backend/bin/camilladsp"
find "$PLUGIN_DEST/asound" -type f -name '*.conf' -exec chmod 0644 {} +
chmod 0644 "$PLUGIN_DEST/workbench-server.js"
find "$PLUGIN_DEST/workbench" -type f -exec chmod 0644 {} +
find "$PLUGIN_DEST/plugin-update" -type f -exec chmod 0644 {} +

install -d -m 0755 "$CONFIG_DIR"
chown volumio:volumio "$CONFIG_DIR"
if [ ! -f "$CONFIG_DIR/config.json" ]; then
    install -o volumio -g volumio -m 0600 "$PLUGIN_DEST/config.json" "$CONFIG_DIR/config.json"
fi

# The trusted assets above are read-only package content.  These are only the
# writable locations used for live state and user-owned personal schemes.
# Preserve existing directories and their permissions on an installed system.
if [ ! -d "$BACKEND_ROOT" ]; then
    install -d -o volumio -g volumio -m 0755 "$BACKEND_ROOT"
fi
if [ ! -d "$BACKEND_ROOT/configs" ]; then
    install -d -o volumio -g volumio -m 0755 "$BACKEND_ROOT/configs"
fi
for runtime_dir in logs run; do
    if [ ! -d "$BACKEND_ROOT/$runtime_dir" ]; then
        install -d -o volumio -g volumio -m 0755 "$BACKEND_ROOT/$runtime_dir"
    fi
done
if [ ! -d /home/volumio/dsp-studio-data ]; then
    install -d -o volumio -g volumio -m 0755 /home/volumio/dsp-studio-data
fi

# Assemble a fresh trusted snapshot.  The live process runs Volumio and backend
# code as "volumio"; the code and binary executed through sudo must not be
# writable by that account.
rm -rf -- "$STAGE_DIR"
install -d -m 0755 "$STAGE_DIR/dspstudio" "$STAGE_DIR/profiles" "$STAGE_DIR/configs" \
    "$STAGE_DIR/bin" "$STAGE_DIR/backend" "$STAGE_DIR/templates" "$STAGE_DIR/licenses" "$STAGE_DIR/baseline"
cp -R "$PLUGIN_DEST/backend/dspstudio/." "$STAGE_DIR/dspstudio/"
find "$STAGE_DIR/dspstudio" -type d -name __pycache__ -prune -exec rm -rf -- {} +
cp "$PLUGIN_DEST/backend/bin/camilladsp" "$STAGE_DIR/bin/camilladsp"
cp "$PLUGIN_DEST/backend/profiles/"*.json "$STAGE_DIR/profiles/"
cp "$PLUGIN_DEST/backend/configs/"*.json "$STAGE_DIR/configs/"
cp "$PLUGIN_DEST/backend/licenses/"* "$STAGE_DIR/licenses/"
cp "$PLUGIN_DEST/backend/THIRD_PARTY.md" "$STAGE_DIR/licenses/THIRD_PARTY.md"
cp "$PLUGIN_DEST/backend/bridge.py" "$STAGE_DIR/backend/bridge.py"
cp "$PLUGIN_DEST/backend/privileged-helper.sh" "$STAGE_DIR/backend/privileged-helper.sh"
cp "$PLUGIN_DEST/templates/"*.json "$STAGE_DIR/templates/"
cp "$PLUGIN_DEST/backend/baseline/"*.yml "$STAGE_DIR/baseline/"
chown -R root:root "$STAGE_DIR"
chmod -R u=rwX,go=rX "$STAGE_DIR"
chmod 0755 "$STAGE_DIR/bin/camilladsp"
rm -rf -- "$HELPER_ROOT"
mv -- "$STAGE_DIR" "$HELPER_ROOT"

install -d -m 0755 /var/lib/dspstudio-volumio
install -d -o root -g root -m 0700 "$EVIDENCE_DIR"
install -d -o root -g root -m 0711 "$RESPONSE_DIR"

# A previous release exposed a separate passwordless launcher.  With that launcher
# gone, an old rule left by an in-place upgrade no longer matches a file.  The
# uninstall script removes the obsolete rule; upgrades should use Volumio's
# normal uninstall/install sequence.
rm -f -- "$OLD_LAUNCHER"
install -o root -g root -m 0644 "$PLUGIN_DEST/systemd/$UNIT_NAME" "$UNIT_TARGET"

# The ALSA card number is referenced by CamillaDSP's capture device. Refuse to
# continue when an already loaded Loopback landed on another index, rather than
# generating a route that silently targets the wrong card.
install -o root -g root -m 0644 "$PLUGIN_DEST/systemd/snd-aloop.conf" "$LOOPBACK_MODPROBE"
install -o root -g root -m 0644 "$PLUGIN_DEST/systemd/dspstudio-snd-aloop.modules-load.conf" "$LOOPBACK_MODULES"
if ! modprobe snd-aloop || ! grep -Eq '^[[:space:]]*3[[:space:]]*\[Loopback[[:space:]]*\]' /proc/asound/cards; then
    rm -f -- "$LOOPBACK_MODPROBE" "$LOOPBACK_MODULES"
    fail "snd-aloop could not be loaded at ALSA index 3; no audio route was changed"
fi

# A plugin update must never replace the active tuning. Seed only a fresh or
# empty live state with the packaged transparent 2.0/48 kHz baseline.
if [ ! -s "$BACKEND_ROOT/configs/active.yml" ]; then
    install -o volumio -g volumio -m 0644 "$HELPER_ROOT/baseline/stereo_2_0.yml" \
        "$BACKEND_ROOT/configs/.active.initial.$$"
    mv -f -- "$BACKEND_ROOT/configs/.active.initial.$$" "$BACKEND_ROOT/configs/active.yml"
fi

if ! "$HELPER_ROOT/bin/camilladsp" -c "$BACKEND_ROOT/configs/active.yml"; then
    fail "CamillaDSP rejected the initial configuration; no audio route was changed"
fi

install -o root -g root -m 0644 "$PLUGIN_DEST/systemd/$CAMILLA_UNIT" "$CAMILLA_TARGET"
systemctl daemon-reload
systemctl enable "$CAMILLA_UNIT" >/dev/null
if ! systemctl is-active --quiet "$CAMILLA_UNIT"; then
    # U7 can briefly still be held by the stock output while Volumio is running.
    # The unit retries; after Volumio reloads the new ALSA chain it captures Loopback.
    if ! systemctl start "$CAMILLA_UNIT" >/dev/null 2>&1; then
        say "CamillaDSP did not start immediately; its unit will retry after Volumio reloads ALSA"
    fi
fi

say "Installed plugin at $PLUGIN_DEST"
say "Root-owned guarded apply unit installed at $UNIT_TARGET (assets: $HELPER_ROOT)"
say "Loopback pinned to ALSA index 3; $CAMILLA_UNIT enabled for the packaged CamillaDSP"
if systemctl is-active --quiet "$CAMILLA_UNIT"; then
    say "$CAMILLA_UNIT is active"
else
    say "$CAMILLA_UNIT is waiting for Volumio to reload the ALSA chain (will retry automatically)"
fi
echo "plugininstallend"
