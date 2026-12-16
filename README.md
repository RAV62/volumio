# Volumio plugins by RAV62

Монорепозиторий плагинов Volumio и общего кода самообновления.

```text
plugins/
├── radio-for-me/    — «Радио для меня» (музыкальный сервис)
├── sberzvuk/        — «Звук» (музыкальный сервис)
└── plugin-update/   — общий код обновления (GitHub raw + SHA + откат)
scripts/
└── sync-plugin-update.js
```

## Установка

Готовые установочные архивы публикуются в GitHub Releases. Скачайте только
нужный плагин; клонировать монорепозиторий для установки не нужно.

Встроенный обновлятор работает без `.git`, поэтому после установки исходники
плагина на устройстве не нужны.

### Radio for Me

```bash
cd /home/volumio
python3 - <<'PY'
import urllib.request, zipfile
url = "https://github.com/RAV62/volumio/releases/download/radio-for-me-latest/radio-for-me.zip"
urllib.request.urlretrieve(url, "radio-for-me.zip")
zipfile.ZipFile("radio-for-me.zip").extractall(".")
PY
cd radio-for-me
volumio plugin install
```

### Звук (SberZvuk)

```bash
cd /home/volumio
python3 - <<'PY'
import urllib.request, zipfile
url = "https://github.com/RAV62/volumio/releases/download/sberzvuk-latest/sberzvuk.zip"
urllib.request.urlretrieve(url, "sberzvuk.zip")
zipfile.ZipFile("sberzvuk.zip").extractall(".")
PY
cd sberzvuk
volumio plugin install
```

`volumio plugin install` запускайте из папки плагина, без аргумента и без
`sudo`. Скрипт использует только `python3`, который есть в Volumio; `unzip`
не требуется. Архив с суффиксом `-latest` всегда содержит последнюю версию;
рядом есть версионные релизы. Подробности и обновление — в README
соответствующего плагина.

### Для разработки

Исходники обоих плагинов лежат в одном репозитории:

```bash
git clone https://github.com/RAV62/volumio.git
```

Если нужен только один плагин:

```bash
git clone --filter=blob:none --sparse https://github.com/RAV62/volumio.git
cd volumio
git sparse-checkout set plugins/radio-for-me
```

`plugins/plugin-update` — канонический исходник общего обновлятора; копии
внутри плагинов синхронизируются скриптом.

## Обновление

Оба плагина используют общий модуль `plugins/plugin-update`. Обновление
работает без `.git`: список файлов берётся из GitHub API, файлы — из raw,
проверяются git-blob SHA-1, JS-синтаксис и JSON, при ошибке файлы
откатываются. Для каждого плагина задана своя политика: пользовательские
данные и логотипы не перезаписываются.

Общий модуль — исходник в `plugins/plugin-update`. В папки плагинов он
копируется скриптом:

```bash
node scripts/sync-plugin-update.js
node scripts/sync-plugin-update.js --check
```

## Проверки

Локально и в CI:

```bash
node scripts/sync-plugin-update.js --check
node --check plugins/radio-for-me/index.js
node --check plugins/sberzvuk/index.js
node --test tests/*.test.js
```

GitHub Actions запускает эти проверки при каждом push в `main` и при pull
request: `.github/workflows/ci.yml`. Тесты покрывают `plugin-update`,
`update_guard`, ZIP-валидацию, проверку живости, атомарную запись и
согласованность версий/копий модуля.

## Старые репозитории

Репозитории `RAV62/volumio-radio-for-me` и `RAV62/SberZvuk` оставлены как
архив с переходным релизом. Он устанавливает обновлятор, который уже
смотрит в этот монорепозиторий. После перехода новые версии выходят здесь.

## English

This is the RAV62 monorepo for Volumio plugins. Users install one plugin only,
from the ZIP attached to GitHub Releases (`radio-for-me-latest` or
`sberzvuk-latest`), then run `volumio plugin install` from the extracted
folder. Cloning the monorepo is only needed for development. Both plugins use
the shared `plugins/plugin-update` module, which fetches the GitHub tree and
raw files, verifies SHA-1/syntax and rolls back on failure. The old
repositories remain as archives with a bridge release that points here.
