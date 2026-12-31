#!/bin/sh
# Root-owned implementation behind dspstudio-apply@.service.
#
# systemctl passes the single, systemd-unescaped instance name as %I.  The
# request is data only: a fixed verb, validated opaque identifiers and a
# one-time response token.  Paths, YAML, commands and file contents are never
# accepted from the unprivileged caller.
set -eu
set -f

HELPER_ROOT=/opt/dspstudio-volumio
STATE_ROOT=/home/volumio/dsp-studio
EVIDENCE_DIR=/var/lib/dspstudio-volumio/evidence
USER_DATA=/home/volumio/dsp-studio-data
HISTORY_DIR=/var/lib/dspstudio-volumio/history
RESPONSE_DIR=/var/lib/dspstudio-volumio/responses

if [ "$#" -ne 1 ]; then
    echo "dspstudio helper expects one systemd instance name" >&2
    exit 64
fi

request=$1
case "$request" in
    ''|*[!a-zA-Z0-9:._-]*)
        echo "dspstudio helper rejected malformed request" >&2
        exit 64
        ;;
esac

old_ifs=$IFS
IFS=:
# The character whitelist above makes field splitting here data-only.
# shellcheck disable=SC2086
set -- $request
IFS=$old_ifs

valid_profile() {
    case "$1" in [a-z0-9]*) ;; *) return 1 ;; esac
    case "$1" in *[!a-z0-9._-]*) return 1 ;; esac
    return 0
}

valid_template() {
    case "$1" in [a-z0-9]*) ;; *) return 1 ;; esac
    case "$1" in *[!a-z0-9_]*) return 1 ;; esac
    return 0
}

valid_nonce() {
    case "$1" in [0-9a-f]*) ;; *) return 1 ;; esac
    case "$1" in *[!0-9a-f]*) return 1 ;; esac
    [ "${#1}" -eq 32 ] || return 1
    return 0
}

valid_quality() {
    case "$1" in auto|44100|48000|96000|192000) ;; *) return 1 ;; esac
    case "$2" in auto|S16_LE|S24_3_LE|S32_LE) ;; *) return 1 ;; esac
    case "$3" in Balanced|Accurate|Fast) ;; *) return 1 ;; esac
    return 0
}

case "${1-}:${#}" in
    apply:7)
        profile=${2-}; template=${3-}; output_rate=${4-}; output_format=${5-}; resampler_profile=${6-}; nonce=${7-}
        valid_profile "$profile" || exit 64
        valid_template "$template" || exit 64
        valid_quality "$output_rate" "$output_format" "$resampler_profile" || exit 64
        valid_nonce "$nonce" || exit 64
        ;;
    scheme-apply:9)
        scheme_id=${2-}; revision=${3-}; fingerprint=${4-}; profile=${5-}
        output_rate=${6-}; output_format=${7-}; resampler_profile=${8-}; nonce=${9-}
        valid_profile "$profile" || exit 64
        case "$scheme_id" in sch_[a-z0-9]*) ;; *) exit 64 ;; esac
        case "$scheme_id" in *[!a-z0-9_]*) exit 64 ;; esac
        case "$revision" in ''|0*|*[!0-9]*) exit 64 ;; esac
        case "$fingerprint" in *[!0-9a-f]*) exit 64 ;; esac
        [ "${#fingerprint}" -eq 64 ] || exit 64
        valid_quality "$output_rate" "$output_format" "$resampler_profile" || exit 64
        valid_nonce "$nonce" || exit 64
        ;;
    *)
        echo "dspstudio helper rejected unknown request" >&2
        exit 64
        ;;
esac
response_path=$RESPONSE_DIR/$nonce.json
temp_response=
cleanup() {
    if [ -n "$temp_response" ]; then
        rm -f -- "$temp_response"
    fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

umask 077

# Responses are delivered through this root-owned directory, never through a
# caller-writable path.  Keep a day of completed replies for diagnostics.
if ! find "$RESPONSE_DIR" -mindepth 1 -maxdepth 1 -type f -name '*.json' -mmin +1440 -delete; then
    echo "dspstudio helper could not prune old responses" >&2
fi
temp_response=$(mktemp "$RESPONSE_DIR/.response.XXXXXXXXXX")

if [ "$1" = "apply" ]; then
    evidence="$EVIDENCE_DIR/$(date -u +%Y%m%dT%H%M%SZ)-$$.json"
    if /usr/bin/python3 -B "$HELPER_ROOT/backend/bridge.py" apply \
        --root "$HELPER_ROOT" --state-root "$STATE_ROOT" \
        --profile "$profile" --template "$template" --evidence "$evidence" \
        --output-rate "$output_rate" --output-format "$output_format" --resampler-profile "$resampler_profile" \
        > "$temp_response"; then
        response_code=0
    else
        response_code=$?
    fi
else
    if /usr/bin/python3 -B "$HELPER_ROOT/backend/bridge.py" scheme-apply \
        --root "$HELPER_ROOT" --state-root "$STATE_ROOT" --data-root "$USER_DATA" \
        --history-root "$HISTORY_DIR" --profile "$profile" \
        --scheme-id "$scheme_id" --revision "$revision" --expected-fingerprint "$fingerprint" \
        --output-rate "$output_rate" --output-format "$output_format" --resampler-profile "$resampler_profile" \
        > "$temp_response"; then
        response_code=0
    else
        response_code=$?
    fi
fi

if [ ! -s "$temp_response" ]; then
    printf '%s\n' '{"ok":false,"error":{"code":"BACKEND_IO_ERROR","message":"privileged helper exited without a result"}}' > "$temp_response"
fi
chown volumio:volumio "$temp_response"
chmod 0600 "$temp_response"
mv -f -- "$temp_response" "$response_path"
temp_response=
exit "$response_code"
