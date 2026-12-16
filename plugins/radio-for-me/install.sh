#!/bin/bash
# radio-for-me: post-install script for the stock Volumio plugin installer.
# It is executed by `volumio plugin install`, not by the user directly.
set -u

PLUGIN_DIR="$(cd "$(dirname "$0")" && pwd)"
CONFIG_DIR="/data/configuration/music_service/radio-for-me"
MIRROR_DIR="/data/rfm-mirror"

# The installer runs this script through sudo. Even if a later step fails,
# give the files back to volumio; otherwise the next install/update or the
# plugin itself can hit root-owned files.
fix_ownership() {
  if id volumio >/dev/null 2>&1; then
    chown -R volumio:volumio "$PLUGIN_DIR" 2>/dev/null || true
    chmod -R u+rwX "$PLUGIN_DIR" 2>/dev/null || true

    if [ -d "$CONFIG_DIR" ]; then
      chown -R volumio:volumio "$CONFIG_DIR" 2>/dev/null || true
      chmod -R u+rwX "$CONFIG_DIR" 2>/dev/null || true
    fi

    if [ -d "$MIRROR_DIR" ]; then
      chown -R volumio:volumio "$MIRROR_DIR" 2>/dev/null || true
      chmod -R u+rwX "$MIRROR_DIR" 2>/dev/null || true
    fi
  fi
}
if id volumio >/dev/null 2>&1; then
  trap fix_ownership EXIT
fi

echo "radio-for-me: проверяем зависимости..."
# The plugin imports kew from Volumio core. There are no npm packages to build.
if [ ! -d /volumio/node_modules/kew ]; then
  echo "radio-for-me: не найден /volumio/node_modules/kew — установка остановлена" >&2
  exit 1
fi
echo "radio-for-me: зависимости Volumio на месте"

fix_ownership

echo "radio-for-me: install.sh завершён"
echo "plugininstallend"
exit 0
