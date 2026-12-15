#!/bin/bash
# Установка плагина radio-for-me из GitHub на Volumio.
# Запуск: bash install.sh  (или bash rfm-src/install.sh после git clone)
set -u
PLUGIN_DIR="/data/plugins/music_service/radio-for-me"
REPO_URL="https://github.com/RAV62/volumio-radio-for-me"
BACKUP="/home/volumio/rfm-data-backup"
ZIPFILE="/home/volumio/radio-for-me.zip"

echo "==> radio-for-me installer"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$SCRIPT_DIR/index.js" ] && [ -f "$SCRIPT_DIR/make_zip.py" ]; then
  WORK="$SCRIPT_DIR"
  echo "    исходники: текущая папка ($WORK)"
else
  WORK="/home/volumio/rfm-install"
  rm -rf "$WORK"; mkdir -p "$WORK"
  if command -v git >/dev/null 2>&1 && git clone --depth 1 "$REPO_URL" "$WORK" 2>/dev/null; then
    echo "    исходники: git clone"
  else
    echo "    git недоступен — скачиваю tarball"
    rm -rf "$WORK"; mkdir -p "$WORK"
    if ! curl -fsSL "$REPO_URL/archive/main.tar.gz" -o /tmp/rfm.tar.gz \
       && ! wget -qO /tmp/rfm.tar.gz "$REPO_URL/archive/main.tar.gz"; then
      echo "ОШИБКА: не удалось скачать репозиторий"; exit 1
    fi
    tar -xzf /tmp/rfm.tar.gz -C "$WORK" --strip-components=1
  fi
fi

if [ -d "$PLUGIN_DIR" ]; then
  mkdir -p "$BACKUP"
  cp "$PLUGIN_DIR"/*.json "$BACKUP"/ 2>/dev/null
  chown -R volumio:volumio "$BACKUP" 2>/dev/null || true
  echo "    данные сохранены в $BACKUP"
else
  echo "    предыдущая установка не найдена — чистая установка"
fi

MIRROR="/data/rfm-mirror"
if [ -d "$PLUGIN_DIR" ]; then
  mkdir -p "$MIRROR" 2>/dev/null || sudo mkdir -p "$MIRROR"
  for mf in stations.json stations-data.json config.json native-my-web-radio.json spb.json; do
    cp "$PLUGIN_DIR/$mf" "$MIRROR/$mf" 2>/dev/null || sudo cp "$PLUGIN_DIR/$mf" "$MIRROR/$mf"
  done
  rm -rf "$MIRROR/images" 2>/dev/null
  cp -r "$PLUGIN_DIR/images" "$MIRROR/images" 2>/dev/null || sudo cp -r "$PLUGIN_DIR/images" "$MIRROR/images"
  chown -R volumio:volumio "$MIRROR" 2>/dev/null || sudo chown -R volumio:volumio "$MIRROR"
  echo "    зеркало данных обновлено: $MIRROR"
fi

( cd "$WORK" && python3 make_zip.py "$ZIPFILE" ) || { echo "ОШИБКА: не удалось собрать пакет"; exit 1; }

if volumio plugin install "$ZIPFILE" 2>/dev/null; then
  echo "    установлено штатным установщиком"
else
  echo "    локальный путь не принят — раздаю по HTTP"
  ( cd /home/volumio && python3 -m http.server 3000 >/dev/null 2>&1 & echo $! > /tmp/rfm-http.pid )
  sleep 1
  volumio plugin install http://localhost:3000/radio-for-me.zip
  kill "$(cat /tmp/rfm-http.pid)" 2>/dev/null || true
fi

if [ -d "$BACKUP" ] && ls "$BACKUP"/*.json >/dev/null 2>&1; then
  mkdir -p "$PLUGIN_DIR"
  cp "$BACKUP"/*.json "$PLUGIN_DIR"/ 2>/dev/null
  chown volumio:volumio "$PLUGIN_DIR"/*.json 2>/dev/null || true
  chmod u+rwX,go+rX "$PLUGIN_DIR"/*.json 2>/dev/null || true
  echo "    данные возвращены (копия осталась в $BACKUP)"
fi

# v2.0.51: логотипы из зеркала, если после установки их нет
if [ -d "$MIRROR/images" ] && [ ! -d "$PLUGIN_DIR/images" ]; then
  cp -r "$MIRROR/images" "$PLUGIN_DIR/images" 2>/dev/null || sudo cp -r "$MIRROR/images" "$PLUGIN_DIR/images"
  chown -R volumio:volumio "$PLUGIN_DIR/images" 2>/dev/null || sudo chown -R volumio:volumio "$PLUGIN_DIR/images"
  echo "    логотипы восстановлены из зеркала"
fi

if [ "$WORK" != "$SCRIPT_DIR" ]; then rm -rf "$WORK"; fi
rm -f "$ZIPFILE" /tmp/rfm.tar.gz /tmp/rfm-http.pid
systemctl restart volumio 2>/dev/null || sudo systemctl restart volumio
echo "==> Готово."
