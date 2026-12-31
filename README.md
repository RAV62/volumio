# Volumio plugins by RAV62

Монорепозиторий плагинов Volumio и общего кода самообновления.

```text
plugins/
├── radio-for-me/    — «Радио для меня» (музыкальный сервис)
├── sberzvuk/        — «Звук» (музыкальный сервис)
├── yandex_music/    — Яндекс Музыка (улучшенный форк плагина Chaa)
├── boot-tuner/      — тюнер загрузки и сети
├── bluetooth-audio/ — приём и передача Bluetooth-аудио
├── bookworm-catalog/ — каталог плагинов Bookworm: официальные и RAV62, установка и обновление
├── dspstudio/        — Raspberry DSP Studio: настройка звука и Workbench (Bookworm, armhf)
└── plugin-update/   — общий код обновления (GitHub raw + SHA + откат)
scripts/
└── sync-plugin-update.js
volumio-browser/      — Android-оболочка WebUI Volumio (голосовой поиск)
```

## Установка

Готовые установочные архивы публикуются в GitHub Releases. Скачайте только
нужный плагин; клонировать монорепозиторий для установки не нужно.

Встроенный обновлятор работает без `.git`, поэтому после установки исходники
плагина на устройстве не нужны.

### Radio for Me

```bash
cd /home/volumio
PLUGIN=radio-for-me node -e "fetch('https://raw.githubusercontent.com/RAV62/volumio/main/scripts/install-release.js').then(r=>r.ok?r.text():Promise.reject(new Error('HTTP '+r.status))).then(t=>eval(t))"
cd radio-for-me
volumio plugin install
```

### Звук (SberZvuk)

```bash
cd /home/volumio
PLUGIN=sberzvuk node -e "fetch('https://raw.githubusercontent.com/RAV62/volumio/main/scripts/install-release.js').then(r=>r.ok?r.text():Promise.reject(new Error('HTTP '+r.status))).then(t=>eval(t))"
cd sberzvuk
volumio plugin install
```

### Яндекс Музыка (форк RAV62)

Оригинальный плагин написал **Chaa**:
[achechulin/volumio-plugins-sources → yandex_music](https://github.com/achechulin/volumio-plugins-sources/tree/master/yandex_music).
Это чужой проект; RAV62 только улучшил его и упаковал в свои релизы.

```bash
cd /home/volumio
PLUGIN=yandex_music node -e "fetch('https://raw.githubusercontent.com/RAV62/volumio/main/scripts/install-release.js').then(r=>r.ok?r.text():Promise.reject(new Error('HTTP '+r.status))).then(t=>eval(t))"
cd yandex_music
volumio plugin install
```

В форке: «Авто» (FLAC → MP3 320), MP3 320 и «Экономия»; локальный прокси для
lossless, замер характеристик через `ffprobe`, скрытый токен в WebUI и
самообновление. Подробности и ограничения — в
[plugins/yandex_music/README.md](plugins/yandex_music/README.md).

### Каталог плагинов Bookworm

```bash
cd /home/volumio
PLUGIN=bookworm-catalog node -e "fetch('https://raw.githubusercontent.com/RAV62/volumio/main/scripts/install-release.js').then(r=>r.ok?r.text():Promise.reject(new Error('HTTP '+r.status))).then(t=>eval(t))"
cd bookworm-catalog
volumio plugin install
```

После установки включите **«Каталог плагинов Bookworm»** в Installed Plugins и
откройте его настройки. Можно выбрать источник — официальный
`volumio/volumio-plugins-sources-bookworm` или наши плагины из `RAV62/volumio`,
отметить несколько переключателей и установить или обновить их одной кнопкой.
Установленные актуальные версии не имеют переключателя; для старых версий
показывается «обновить: старая → новая». После успешных действий Volumio
перезапускается через 5 секунд, новые плагины остаётся включить вручную. Каталог
работает без `plugins.volumio.workers.dev` и MyVolumio и сам обновляется через
`plugin-update`.

### Тюнер загрузки (boot-tuner)

```bash
cd /home/volumio
PLUGIN=boot-tuner node -e "fetch('https://raw.githubusercontent.com/RAV62/volumio/main/scripts/install-release.js').then(r=>r.ok?r.text():Promise.reject(new Error('HTTP '+r.status))).then(t=>eval(t))"
cd boot-tuner
volumio plugin install
```

Плагин показывает диагностику и замеры загрузки, перезагружает для теста,
включает и откатывает твики, повторяет их после обновления Volumio и
обновляет себя через общий `plugin-update`.

### Raspberry DSP Studio

DSP Studio входит в наш каталог **«Каталог плагинов Bookworm»** (версия 0.2.4+):
установите и включите каталог, откройте его настройки, выберите источник
**«RAV62 — наши плагины»**, нажмите **«Показать плагины»**, отметьте
**«[Аудиоинтерфейсы] Raspberry DSP Studio»** и нажмите **«Установить выбранные»**.
После перезапуска включите **Raspberry DSP Studio** в **Installed Plugins**.
Если карточки нет, нажмите **«Обновить список»**. Нужен Volumio 4 / Bookworm на
Raspberry Pi (`armhf`); в официальном каталоге Volumio этого плагина нет.
Подробности — в [руководстве пользователя](plugins/dspstudio/USER-GUIDE.ru.md) и
[README плагина](plugins/dspstudio/README.md).

`volumio plugin install` запускайте из папки плагина, без аргумента и без
`sudo`. Установка использует только `node`, который уже есть в Volumio;
`unzip`, `curl` и `python3` не требуются. Архив с суффиксом `-latest` всегда
содержит последнюю версию; рядом есть версионные релизы. Подробности и
обновление — в README соответствующего плагина.

### Bluetooth Audio

```bash
cd /home/volumio
PLUGIN=bluetooth-audio node -e "fetch('https://raw.githubusercontent.com/RAV62/volumio/main/scripts/install-release.js').then(r=>r.ok?r.text():Promise.reject(new Error('HTTP '+r.status))).then(t=>eval(t))"
cd bluetooth-audio
volumio plugin install
```

Плагин принимает звук с телефона по A2DP через BlueALSA и передаёт звук
Volumio на Bluetooth-наушники. Ежедневное управление — плитка **Bluetooth
Audio** в Volumio и кнопка Bluetooth в Volumio Browser 0.1.33+. Требуется
Volumio 4 / Bookworm. iPhone должен работать через SBC (физически не
проверялся); AAC для iPhone и опция LDAC 96 кГц не входят. Подробности и
ограничения — в
[plugins/bluetooth-audio/README.md](plugins/bluetooth-audio/README.md).

### Для разработки

Исходники всех плагинов лежат в одном репозитории:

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

### Android-приложение Volumio Browser

Исходники и инструкция по сборке — в [volumio-browser/README.md](volumio-browser/README.md).
APK публикуется в GitHub Releases с тегом `volumio-browser-v<версия>`.

## Обновление

Radio for Me, Звук, Яндекс Музыка, Boot Tuner, Bluetooth Audio, Raspberry DSP Studio и
Bookworm Catalog используют общий модуль
`plugins/plugin-update`.
Обновление работает без `.git`: список файлов берётся из GitHub API, файлы —
из raw, проверяются git-blob SHA-1, JS-синтаксис и JSON, при ошибке файлы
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
  node --check plugins/yandex_music/index.js
  node --check plugins/yandex_music/proxy.js
  node --check plugins/yandex_music/quality.js
  node --check plugins/yandex_music/track.js
  node --check plugins/yandex_music/stream-info.js
  node --check plugins/bookworm-catalog/index.js
  node --check plugins/boot-tuner/index.js
  node --check plugins/boot-tuner/lib/boot-tuner.js
node --check plugins/bluetooth-audio/index.js
node --check plugins/bluetooth-audio/lib/util.js
node --check scripts/install-release.js
node --test tests/*.test.js
```

GitHub Actions запускает эти проверки при каждом push в `main` и при pull
request: `.github/workflows/ci.yml`. Тесты покрывают `plugin-update`,
`update_guard`, ZIP-валидацию, проверку живости, атомарную запись, выбор
качества и прокси Яндекс Музыки и
согласованность версий/копий модуля, каталог плагинов Bookworm и
чистые функции Boot Tuner.

## Старые репозитории

Репозитории `RAV62/volumio-radio-for-me` и `RAV62/SberZvuk` оставлены как
архив с переходным релизом. Он устанавливает обновлятор, который уже
смотрит в этот монорепозиторий. После перехода новые версии выходят здесь.

## English

This is the RAV62 monorepo for Volumio plugins. Users can install one plugin
from the ZIP attached to GitHub Releases (`radio-for-me-latest`,
`sberzvuk-latest` or `yandex_music-latest`), then run `volumio plugin install` from the extracted
folder. The `bookworm-catalog` plugin lists official Bookworm plugins from
`volumio/volumio-plugins-sources-bookworm` or RAV62 plugins from this repository,
offers switches for installing/updating several selected plugins in sequence,
and skips switches for installed up-to-date versions. It restarts Volumio after
successful operations and works without the blocked plugin-store API. Cloning
the monorepo is only needed for development. Radio for Me, Zvuk, Yandex Music, Boot Tuner, Bluetooth Audio and
Bookworm Catalog use the shared
`plugins/plugin-update` module, which fetches the GitHub tree and raw files,
verifies SHA-1/syntax and rolls back on failure. Bluetooth Audio adds A2DP
receive and transmit for Volumio 4; see its README for limitations. The old
repositories remain as archives with a bridge release that points here.
Yandex Music is an improved fork of Chaa's plugin
(https://github.com/achechulin/volumio-plugins-sources/tree/master/yandex_music):
lossless FLAC with MP3 fallback, a local stream proxy, ffprobe-measured
format details, hidden token and self-updates.

Raspberry DSP Studio is available from the catalog's **RAV62 — our plugins**
source for Bookworm on Raspberry Pi (`armhf`), not from the official Volumio
store. Enable Bookworm Catalog 0.2.4+, select that source, refresh the list,
tick **Raspberry DSP Studio**, and press **Install selected**. After Volumio
restarts, enable the plugin in **Installed Plugins**. The catalog downloads the
current `main` sources and runs DSP Studio's installer, which preserves an
existing active tuning. See the [Russian DSP Studio guide](plugins/dspstudio/README.md)
for the complete instructions and fallback SDK installation.
