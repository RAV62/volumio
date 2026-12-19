#!/bin/sh
# Bluetooth Audio plugin installer for Volumio 4 / Bookworm.
# Volumio runs this script as root. It is also safe to run manually.
set -u

NAME="Bluetooth Audio"
PLUGIN_DIR="${BLUETOOTH_AUDIO_PLUGIN_DIR:-/data/plugins/music_service/bluetooth-audio}"
CONFIG_DIR="/data/configuration/music_service/bluetooth-audio"
BLUEALSA_DROPIN_DIR="/etc/systemd/system/bluealsa.service.d"
BLUEALSA_DROPIN="$BLUEALSA_DROPIN_DIR/60-bluetooth-audio-codecs.conf"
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

for command_name in bluealsa bluealsa-cli bluealsa-aplay bluetoothctl systemctl python3; do
    if ! command -v "$command_name" >/dev/null 2>&1; then
        say "Required command is missing: $command_name"
        exit 1
    fi
done

if ! python3 -c 'import dbus_fast' >/dev/null 2>&1; then
    say "python3-dbus-fast is missing; Volumio 4 image expected"
    exit 1
fi

if ! ls /sys/class/bluetooth/hci* >/dev/null 2>&1; then
    say "No Bluetooth adapter found"
    exit 1
fi

if [ ! -f "$PLUGIN_DIR/bin/bt-audio-hub" ]; then
    say "Plugin files are not installed at $PLUGIN_DIR"
    exit 1
fi

say "Installing helper and systemd units from $PLUGIN_DIR"

$SUDO mkdir -p "$CONFIG_DIR" "$CONFIG_DIR/asound"
$SUDO chown -R volumio:volumio "$CONFIG_DIR" 2>/dev/null || true
if [ ! -f "$CONFIG_DIR/config.json" ]; then
    $SUDO cp "$PLUGIN_DIR/config.json" "$CONFIG_DIR/config.json"
    $SUDO chown volumio:volumio "$CONFIG_DIR/config.json" 2>/dev/null || true
fi
$SUDO chmod 755 "$PLUGIN_DIR/bin/bt-audio-hub"

hub_tmp="$(mktemp)"
sed "s|@PLUGIN_DIR@|$PLUGIN_DIR|g" "$PLUGIN_DIR/systemd/bluetooth-audio-hub.service.in" > "$hub_tmp"
$SUDO install -m 0644 "$hub_tmp" "$HUB_UNIT"
rm -f "$hub_tmp"
$SUDO install -m 0644 "$PLUGIN_DIR/systemd/bluetooth-audio-aplay.service" "$APLAY_UNIT"
$SUDO systemctl daemon-reload

# ---------------------------------------------------------------------------
# Enable optional BlueALSA codecs without replacing the stock service command.
# The drop-in preserves the effective ExecStart and only appends -c NAME flags.
# ---------------------------------------------------------------------------
bluealsa_help="$(bluealsa --help 2>&1 || true)"
source_line="$(printf '%s\n' "$bluealsa_help" | sed -n 's/^[[:space:]]*a2dp-source:[[:space:]]*//p' | head -n 1)"
sink_line="$(printf '%s\n' "$bluealsa_help" | sed -n 's/^[[:space:]]*a2dp-sink:[[:space:]]*//p' | head -n 1)"
source_list="$(printf '%s' "$source_line" | tr ',' ' ')"
sink_list="$(printf '%s' "$sink_line" | tr ',' ' ')"

need_source=""
need_sink=""
need_flags=""
for codec_name in LDAC aptX-HD aptX; do
    case " $source_list " in
        *" $codec_name "*) need_source="$need_source $codec_name" ;;
    esac
    case " $sink_list " in
        *" $codec_name "*) need_sink="$need_sink $codec_name" ;;
    esac
done
for codec_name in LDAC aptX-HD aptX; do
    present=0
    case " $source_list " in *" $codec_name "*) present=1 ;; esac
    case " $sink_list " in *" $codec_name "*) present=1 ;; esac
    if [ "$present" -eq 1 ]; then
        need_flags="$need_flags -c $codec_name"
    fi
done

codecs_ready() {
    active_status="$(bluealsa-cli status 2>/dev/null || true)"
    active_source="$(printf '%s\n' "$active_status" | sed -n 's/^[[:space:]]*A2DP-source[[:space:]]*:[[:space:]]*//p' | head -n 1 | tr ',' ' ')"
    active_sink="$(printf '%s\n' "$active_status" | sed -n 's/^[[:space:]]*A2DP-sink[[:space:]]*:[[:space:]]*//p' | head -n 1 | tr ',' ' ')"
    for codec_name in $need_source; do
        case " $active_source " in
            *" $codec_name "*) ;;
            *) return 1 ;;
        esac
    done
    for codec_name in $need_sink; do
        case " $active_sink " in
            *" $codec_name "*) ;;
            *) return 1 ;;
        esac
    done
    return 0
}

if codecs_ready; then
    say "BlueALSA optional codecs are already active"
elif [ -z "$need_flags" ]; then
    say "Installed BlueALSA does not provide optional codec encoders"
else
    say "Enabling BlueALSA optional codecs:$need_flags"
    dropin_backup=""
    if [ -f "$BLUEALSA_DROPIN" ]; then
        dropin_backup="$(mktemp)"
        $SUDO cp -p "$BLUEALSA_DROPIN" "$dropin_backup"
        $SUDO rm -f "$BLUEALSA_DROPIN"
        $SUDO systemctl daemon-reload
    fi
    base_exec="$($SUDO systemctl cat bluealsa --no-pager 2>/dev/null | sed -n 's/^[[:space:]]*ExecStart=//p' | sed '/^[[:space:]]*$/d' | tail -n 1)"
    case "$base_exec" in
        */bluealsa*)
            add_flags=""
            for codec_name in LDAC aptX-HD aptX; do
                present=0
                case " $source_list " in *" $codec_name "*) present=1 ;; esac
                case " $sink_list " in *" $codec_name "*) present=1 ;; esac
                if [ "$present" -eq 0 ]; then
                    continue
                fi
                case " $base_exec " in
                    *" -c $codec_name "*|*" --codec=$codec_name "*|*" --codec $codec_name "*) ;;
                    *) add_flags="$add_flags -c $codec_name" ;;
                esac
            done
            dropin_tmp="$(mktemp)"
            {
                echo "# Managed by Volumio Bluetooth Audio plugin."
                echo "# Preserves the existing BlueALSA command and enables available optional codecs."
                echo "[Service]"
                echo "ExecStart="
                printf 'ExecStart=%s%s\n' "$base_exec" "$add_flags"
            } > "$dropin_tmp"
            $SUDO install -d -m 0755 "$BLUEALSA_DROPIN_DIR"
            $SUDO install -m 0644 "$dropin_tmp" "$BLUEALSA_DROPIN"
            rm -f "$dropin_tmp"
            $SUDO systemctl daemon-reload
            $SUDO systemctl restart bluealsa
            ready=0
            attempt=0
            while [ "$attempt" -lt 8 ]; do
                if codecs_ready; then
                    ready=1
                    break
                fi
                attempt=$((attempt + 1))
                sleep 1
            done
            if [ "$ready" -eq 1 ]; then
                say "BlueALSA optional codecs verified"
                if [ -n "$dropin_backup" ]; then
                    rm -f "$dropin_backup"
                fi
            else
                say "Codec verification failed; restoring the previous BlueALSA configuration"
                if [ -n "$dropin_backup" ]; then
                    $SUDO install -m 0644 "$dropin_backup" "$BLUEALSA_DROPIN"
                    rm -f "$dropin_backup"
                else
                    $SUDO rm -f "$BLUEALSA_DROPIN"
                fi
                $SUDO systemctl daemon-reload
                $SUDO systemctl restart bluealsa || true
            fi
            ;;
        *)
            say "Could not safely determine the existing BlueALSA command; codecs were not changed"
            if [ -n "$dropin_backup" ]; then
                $SUDO install -m 0644 "$dropin_backup" "$BLUEALSA_DROPIN"
                rm -f "$dropin_backup"
                $SUDO systemctl daemon-reload
            fi
            ;;
    esac
fi

$SUDO systemctl enable bluetooth-audio-hub.service >/dev/null 2>&1 || true
if ! $SUDO systemctl restart bluetooth-audio-hub.service; then
    say "Failed to start bluetooth-audio-hub.service"
    $SUDO systemctl status bluetooth-audio-hub.service --no-pager || true
    exit 1
fi

sleep 1
if ! $SUDO systemctl is-active --quiet bluetooth-audio-hub.service; then
    say "bluetooth-audio-hub.service is not active"
    $SUDO journalctl -u bluetooth-audio-hub.service -n 30 --no-pager || true
    exit 1
fi

say "Installed. Bluetooth pairings and Volumio audio settings were not changed."
echo "plugininstallend"
exit 0
