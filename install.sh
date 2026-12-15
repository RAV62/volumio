#!/bin/bash
# ============================================================
# Radio for Me — установка из GitHub на Volumio одной командой
#   bash install.sh
# Что делает:
#   1) бэкап данных плагина (если плагин уже стоит)
#   2) качает код: git clone (или архив с GitHub, если git не найден)
#   3) собирает пакет: утилиты zip в Volumio нет — собирает python3
#   4) volumio plugin install (если локальный путь не принят — через HTTP)
#   5) возвращает данные (владелец volumio:volumio) и перезапускает Volumio
# ============================================================
set -e

REPO="https://github.com/RAV62/volumio-radio-for-me.git"
SRC="/home/volumio/rfm-src"
ZIPFILE="/home/volumio/radio-for-me.zip"
PLUGDIR="/data/plugins/music_service/radio-for-me"
BACKUP="/home/volumio/rfm-data-backup"

say() { echo "==> $1"; }

cpv() { cp "$@" 2>/dev/null || sudo cp "$@"; }
rmv() { rm -rf "$@" 2>/dev/null || sudo rm -rf "$@"; }

command -v python3 >/dev/null || { echo "python3 не найден — см. путь 2 в README"; exit 1; }

# --- 1. Бэкап данных (если плагин уже стоит) ---
if [ -d "$PLUGDIR" ]; then
  say "Бэкап данных / Backing up data"
  rmv "$BACKUP"
  mkdir -p "$BACKUP"
  for f in stations.json stations-data.json native-my-web-radio.json spb.json config.json; do
    [ -f "$PLUGDIR/$f" ] && cpv "$PLUGDIR/$f" "$BACKUP/" || true
  done
  [ -d "$PLUGDIR/images" ] && cpv -r "$PLUGDIR/images" "$BACKUP/" || true
  sudo chown -R volumio:volumio "$BACKUP" 2>/dev/null || true
else
  say "Свежая установка / Fresh install — бэкап не нужен"
fi

# --- 2. Код плагина ---
say "Качаю код плагина / Fetching the code"
rmv "$SRC"
if command -v git >/dev/null; then
  git clone --depth 1 "$REPO" "$SRC"
else
  say "git не найден — скачиваю архив репозитория через python3"
  python3 - <<'PYEOF'
import os, zipfile, urllib.request
url = "https://codeload.github.com/RAV62/volumio-radio-for-me/zip/refs/heads/main"
tmp = "/home/volumio/rfm-repo.zip"
urllib.request.urlretrieve(url, tmp)
with zipfile.ZipFile(tmp) as z:
    z.extractall("/home/volumio/")
os.replace("/home/volumio/volumio-radio-for-me-main", "/home/volumio/rfm-src")
os.remove(tmp)
print("OK")
PYEOF
fi

grep -q '"plugin_type"' "$SRC/manifest.json" || {
  echo "В репозитории нет манифеста плагина (нужна версия 2.0.49+)."
  echo "Обновите репозиторий на GitHub и повторите запуск."
  exit 1
}

# --- 3. Сборка пакета и установка ---
say "Собираю пакет / Building package"
python3 "$SRC/make_zip.py" "$ZIPFILE"

say "Устанавливаю плагин / Installing plugin"
if ! volumio plugin install "$ZIPFILE"; then
  say "Установщик не принял локальный путь — раздаю пакет по HTTP"
  ( cd /home/volumio && python3 -m http.server 3000 >/dev/null 2>&1 & echo $! > /tmp/rfm-http.pid )
  sleep 2
  volumio plugin install http://localhost:3000/radio-for-me.zip
  kill "$(cat /tmp/rfm-http.pid 2>/dev/null)" 2>/dev/null || true
fi

# --- 4. Возврат данных ---
if [ -d "$BACKUP" ] && ls "$BACKUP"/*.json >/dev/null 2>&1; then
  say "Возвращаю данные / Restoring data"
  cpv "$BACKUP"/*.json "$PLUGDIR/"
  if [ -d "$BACKUP/images" ]; then
    rmv "$PLUGDIR/images"
    cpv -r "$BACKUP/images" "$PLUGDIR/"
  fi
  sudo chown -R volumio:volumio "$PLUGDIR" 2>/dev/null || true
  sudo chmod -R u+rwX,go+rX "$PLUGDIR" 2>/dev/null || true
fi

# --- 5. Уборка (в фоне: сам скрипт лежит в SRC) и перезапуск ---
( sleep 3; rmv "$SRC" "$ZIPFILE" ) &

say "Перезапускаю Volumio / Restarting Volumio"
systemctl restart volumio 2>/dev/null || sudo systemctl restart volumio

echo ""
echo "Готово / Done."
echo "Свежая установка: Настройки плагина -> «Восстановление из архива» -> источник «Volumio (папка плагина)»."
echo "Переустановка: библиотека возвращена из бэкапа автоматически."
