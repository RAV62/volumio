# Radio for Me (Радио для меня)

Плагин для Volumio 3: категории и логотипы поверх нативных «Мои веб-радио» /
My Web Radio, импорт станций, автопроверка живости, экспорт и восстановление.

Версия: v2.0.69 (2026-12-16). Язык интерфейса: русский / English.

---

## Русский

### Возможности

- **Категории станций** — свои категории поверх «Мои веб-радио»: создание,
  переименование, удаление с двухшаговым подтверждением, картинки плиток.
- **Логотипы станций** — свои PNG-логотипы, привязка к станциям, импорт с флешки.
- **Импорт станций** — из M3U, JSON-экспортов и плейлистов Volumio; резервы
  адресов: если основной поток молчит, станция переключается на запасной.
- **Автопроверка живости** — без загрузки плеера: неудачные включения со
  штрафами, ИЗОЛЯТОР (QUARANTINE) для молчащих станций, прогон по списку
  после загрузки или останова музыки, автоматическая чистка привязок.
- **Экспорт и восстановление** — M3U-плейлист, JSON-выгрузка и ZIP-архив
  (станции, категории, логотипы, резервы, настройки). Архив сам записывается
  на все подключённые флешки; восстановление — из любого найденного источника.
- **Обновление в один клик** — секция «Обновления» в настройках: проверка
  версии с датой релиза на GitHub и обновление файлов кода кнопкой;
  после обновления Volumio перезапускается автоматически (при неудаче —
  тост с подсказкой); данные плагина операция не трогает.
- **Патч интерфейса плейлистов** — выключатель в настройках: скрипт
  скачивается, если его нет, патч ставится или снимается автоматически,
  Volumio перезапускается; после обновления Volumio патч восстанавливается
  сам, при неудаче выводится предупреждение.
- **Зеркало данных** — копия библиотеки, настроек и логотипов в
  /data/rfm-mirror: обновляется сама после каждого изменения; отсутствующие
  файлы и логотипы возвращаются при старте, полное восстановление — кнопкой
  «Восстановить данные из зеркала».
- **Два языка интерфейса** — выбор в настройках плагина (по умолчанию English).

### Что где хранится

| Файл | Что это |
|---|---|
| stations.json | радио-библиотека: категории, привязки логотипов |
| stations-data.json | расширенные данные: резервы, ИЗОЛЯТОР, сводки |
| native-my-web-radio.json | снимок нативного списка «Мои веб-радио» (обновляется плагином сам) |
| spb.json | набор станций по умолчанию |
| config.json | настройки плагина (язык, автопроверка) |
| images/ | логотипы станций и картинки категорий |
| export-my-radio.* | экспорт: JSON и M3U |
| radio-images-backup.zip | полный архив для восстановления |

Перед восстановлением из архива плагин сам сохраняет текущее состояние
в .bak-копии.

Все данные плагина зеркалятся в `/data/rfm-mirror` (вне папки плагина —
установщик не достаёт): после каждого изменения — через 2 секунды,
потерянные файлы возвращаются при следующем старте автоматически.

### Установка из GitHub

Плагин не проверен Volumio, поэтому установщик предупредит об этом — это нормально.

**1. Включить SSH.** Откройте `http://volumio.local/dev` и нажмите **Enable SSH**.

**2. Подключиться к устройству.**

    ssh volumio@volumio.local
    # пароль по умолчанию: volumio

**3. Проверить git.**

    git --version

Если команда не найдена:

    sudo apt-get update && sudo apt-get install -y git

**4. Склонировать репозиторий (без sudo).**

Клонируем от пользователя `volumio`: установщик Volumio упаковывает плагин и
запускает `install.sh` от root. Если каталог клона принадлежит root, установка
может остановиться на правах.

    cd /home/volumio
    git clone https://github.com/RAV62/volumio.git
    cd /home/volumio/volumio/plugins/radio-for-me
    sudo chown -R volumio:volumio /home/volumio/volumio/plugins/radio-for-me
    sudo chmod -R u+rwX /home/volumio/volumio/plugins/radio-for-me

Если монорепозиторий уже склонирован (например, вы ранее ставили SberZvuk),
повторно `git clone` не нужен — он ответит `destination path 'volumio' already
exists`. Обновите существующий клон:

    cd /home/volumio/volumio
    sudo chown -R volumio:volumio /home/volumio/volumio
    git fetch --tags
    git pull --ff-only
    cd /home/volumio/volumio/plugins/radio-for-me

В клоне уже лежит рабочий стартовый набор с Raspberry Pi: `stations.json`
(категории «Новости», «Lossless», «Эфирное», «ИЗОЛЯТОР» и 69 привязок
логотипов), `stations-data.json` (63 записи), `native-my-web-radio.json`
(58 активных станций), `spb.json` и все 75 файлов `images/`. Все
привязанные логотипы присутствуют. Отдельно запускать `install.sh` не нужно.

**5. Установить плагин штатной командой.**

**Важно:** запускайте команду изнутри папки плагина, без аргументов и **без
sudo**. С путём в аргументе (`volumio plugin install /path/to/folder`) установщик
ответит «No package found». Сам установщик использует sudo там, где это нужно.

    cd /home/volumio/volumio/plugins/radio-for-me
    volumio plugin install

На вопрос `Do you want to install this plugin anyway?` ответьте `Yes`.
Установщик скопирует плагин и запустит `install.sh` от root; скрипт проверит
наличие `kew` в Volumio и вернёт владельца файлов пользователю `volumio`
(`/data/plugins/music_service/radio-for-me`, активный `config.json` и
`/data/rfm-mirror`, если они уже есть). Зависимости через npm этому плагину
не нужны.

> Если плагин уже установлен, команда окончится ошибкой «Plugin radio-for-me
> already exists». Для установленного плагина используйте раздел «Обновление
> плагина» ниже.

**6. Перезапустить Volumio и включить плагин.**

    volumio vrestart

Затем в веб-интерфейсе: **Настройки → Плагины → Установленные плагины** —
включите **Radio for Me**. Через 40–60 секунд источник «Мои радио» появится
в обзоре, а настройки — в карточке плагина. При первом старте плагин поднимет
список «Мои веб-радио» из `native-my-web-radio.json`; имена, категории и
логотипы из стартового набора уже на месте.

**7. Проверить установку.**

    cd /home/volumio/volumio/plugins/radio-for-me
    node --check index.js && echo OK
    grep -o "v2\.[0-9.]*" index.js | head -1
    ls -ld /data/plugins/music_service/radio-for-me
    ls /data/plugins/music_service/radio-for-me/images | wc -l

Последняя команда должна показать число файлов в `images/` (в текущем
стартовом наборе — 75, включая служебные картинки).

### Обновление плагина

Перед обновлением сохраните рабочие данные: стандартный установщик может
заменить файлы плагина стартовым набором из репозитория.

    DATA=/data/plugins/music_service/radio-for-me
    sudo tar -czf /home/volumio/radio-for-me-data-$(date +%F).tar.gz \
      -C "$DATA" stations.json stations-data.json native-my-web-radio.json images
    sudo cp /data/configuration/music_service/radio-for-me/config.json \
      /home/volumio/radio-for-me-config-$(date +%F).json

Обновление клона и установленного плагина:

    cd /home/volumio/volumio/plugins/radio-for-me
    sudo chown -R volumio:volumio /home/volumio/volumio/plugins/radio-for-me
    git fetch --tags
    git pull --ff-only
    volumio plugin update
    volumio vrestart

`git` и `volumio plugin update` запускайте **без sudo**; `sudo` нужен только
для исправления владельца каталогов. Кнопка «Обновить» в настройках плагина
теперь работает и без `.git`: список файлов и SHA-1 берутся из GitHub, данные
и логотипы она не перезаписывает. Обновление из клона командой
`volumio plugin update` по-прежнему доступно.

### Если установка не проходит

**Папка уже существует.** Клонировать повторно не нужно, обновите существующий
клон по шагам выше.

**Ошибка прав или установка застряла.** Если раньше команды запускались через
`sudo`, клон и сборочные файлы могли стать root-овскими. Исправьте владельца
и удалите только сборочные артефакты:

    sudo chown -R volumio:volumio /home/volumio/volumio/plugins/radio-for-me
    sudo chmod -R u+rwX /home/volumio/volumio/plugins/radio-for-me
    sudo rm -rf /tmp/plugins /data/temp/downloaded_plugin
    sudo rm -f /tmp/installog
    sudo chown -R volumio:volumio /data/plugins/music_service/radio-for-me

Затем повторите установку штатно, без sudo:

    cd /home/volumio/volumio/plugins/radio-for-me
    volumio plugin install

**Ошибка `/bin/mv: target '/tmp/plugins/radio-for-me.zip': No such file or
directory`.** В корне клона больше одного `*.zip` — обычно остался
`radio-images-backup.zip` или `radio-for-me.zip` от прерванной установки.
Штатный установщик переносит все ZIP из корня одной командой и падает при
втором архиве. Начиная с v2.0.57 архив не хранится в git; удалите временные
файлы и повторите установку:

    cd /home/volumio/volumio/plugins/radio-for-me
    git fetch --tags
    git pull --ff-only
    rm -f *.zip
    rm -rf node_modules package-lock.json
    ls *.zip 2>/dev/null || echo "zip-файлов в корне нет"
    volumio plugin install

Если `git pull` не проходит из-за локальных изменений в клоне (это исходники
для установки, не каталог с живыми данными), сбросьте клон:

    git fetch origin
    git reset --hard origin/main
    rm -f *.zip
    rm -rf node_modules package-lock.json

Если в `/data/plugins/music_service/radio-for-me` остался каталог от
**неудачной** установки, а плагин не зарегистрирован, его можно удалить после
резервной копии:

    sudo rm -rf /data/plugins/music_service/radio-for-me

Не удаляйте `/data/configuration/music_service/radio-for-me` и
`/data/rfm-mirror` — там настройки и данные. Если плагин уже установлен,
используйте штатное удаление в веб-интерфейсе.

### Состав репозитория

В репозитории — код и рабочий стартовый набор: `stations.json`
(категории «Новости», «Lossless», «Эфирное», «ИЗОЛЯТОР» и привязки
логотипов), `stations-data.json` (63 записи), `native-my-web-radio.json`
(58 активных станций), `spb.json` и все 75 файлов `images/`. Начиная с 2.0.50
данные — официальный стартовый набор: отслеживаются гитом и подхватываются
при первой установке сами.

`radio-images-backup.zip` в git не хранится: штатный установщик Volumio
упаковывает все файлы плагина, а затем переносит `*.zip` из корня в
`/tmp/plugins/radio-for-me.zip`; второй ZIP в корне ломает установку.
Резервный архив создаётся экспортом уже на устройстве. `.gitignore` защищает
временные архивы и живые данные от случайного коммита.

При свежей установке библиотека поднимается сама: стартовый набор из
репозитория (stations.json + снимок + логотипы) подхватывается при старте,
а отсутствующие файлы возвращает зеркало. Обновить стартовый набор в
репозитории: скопировать живые `stations.json` / `stations-data.json`
с устройства в папку репозитория и закоммитить — обычный `git add -A`,
затем `git commit` + `git push`.

### Резервная копия

Полный снимок папки плагина (код + данные + логотипы):

    cd /data/plugins/music_service
    sudo tar -czf /home/volumio/radio-for-me-$(date +%F).tar.gz radio-for-me
    md5sum /home/volumio/radio-for-me-*.tar.gz   # контрольную сумму записать

Скопируйте архив с устройства на компьютер — и страховка будет в двух местах.

---

## English

### Features

- **Station categories** — your own categories on top of My Web Radio:
  create, rename, delete with two-step confirmation, tile images.
- **Station logos** — your own PNG logos, binding to stations, import from
  a USB drive.
- **Station import** — from M3U, JSON exports and Volumio playlists; backup
  addresses: if the main stream is silent, the station switches to a backup.
- **Automatic liveness checks** — without loading the player: failed plays
  with penalties, a QUARANTINE category for silent stations, a sweep over
  the list after boot or after music stops, automatic cleanup of bindings.
- **Export and restore** — M3U playlist, JSON dump and a ZIP archive
  (stations, categories, logos, backups, settings). The archive is written
  to all connected USB drives automatically; restore from any found source.
- **One-click updates** — the "Updates" section in settings: version check
  with the GitHub release date, and code-file updates by a button;
  Volumio restarts automatically after the update (on failure a toast
  suggests a manual restart); plugin data is never touched by the operation.
- **Playlist UI patch** — a switch in the settings: the script is downloaded
  if missing, the patch is installed or removed automatically and Volumio
  restarts; after a Volumio update the patch restores itself, with a warning
  if it cannot.
- **Data mirror** — a copy of the library, settings and logos in
  /data/rfm-mirror: updated automatically after every change; missing files
  and logos are restored at startup, and the "Restore from mirror" button
  restores the complete set.
- **Two interface languages** — chosen in the plugin settings (English
  by default).

### Where the data lives

| File | What it is |
|---|---|
| stations.json | radio library: categories, logo bindings |
| stations-data.json | extended data: backup streams, quarantine, summaries |
| native-my-web-radio.json | snapshot of the native My Web Radio list (updated by the plugin) |
| spb.json | default station set |
| config.json | plugin settings (language, auto checks) |
| images/ | station logos and category images |
| export-my-radio.* | export: JSON and M3U |
| radio-images-backup.zip | full archive for restore |

Before restoring from an archive, the plugin saves the current state to
.bak copies automatically.

All plugin data is mirrored to `/data/rfm-mirror` (outside the plugin
folder — out of reach of the installer wipe): 2 seconds after every change,
missing files are restored automatically at the next start.

### Installation from GitHub

The plugin is not verified by Volumio, so the installer will warn you — this is normal.

**1. Enable SSH.** Open `http://volumio.local/dev` and click **Enable SSH**.

**2. Connect to the device.**

    ssh volumio@volumio.local
    # default password: volumio

**3. Check git.**

    git --version

If the command is missing:

    sudo apt-get update && sudo apt-get install -y git

**4. Clone the repository (without sudo).**

Clone as `volumio`: the Volumio installer packages the plugin and runs
`install.sh` as root. If the clone is root-owned, installation may fail on
permissions.

    cd /home/volumio
    git clone https://github.com/RAV62/volumio.git
    cd /home/volumio/volumio/plugins/radio-for-me
    sudo chown -R volumio:volumio /home/volumio/volumio/plugins/radio-for-me
    sudo chmod -R u+rwX /home/volumio/volumio/plugins/radio-for-me

If the monorepo is already cloned (for example, SberZvuk was installed earlier),
do not clone it again — Git will answer `destination path 'volumio' already
exists`. Update the existing clone instead:

    cd /home/volumio/volumio
    sudo chown -R volumio:volumio /home/volumio/volumio
    git fetch --tags
    git pull --ff-only
    cd /home/volumio/volumio/plugins/radio-for-me

The clone already contains the working starter set from the Raspberry Pi:
`stations.json` (categories "Новости", "Lossless", "Эфирное", "ИЗОЛЯТОР" and
69 logo bindings), `stations-data.json` (63 records), `native-my-web-radio.json`
(58 active stations), `spb.json` and all 75 files in `images/`. All bound logos
are present. Do not run `install.sh` separately.

**5. Install with the stock command.**

**Important:** run the command from inside the plugin folder, without arguments
and **without sudo**. With a path argument (`volumio plugin install
/path/to/folder`) the installer answers "No package found". The installer itself
uses sudo where needed.

    cd /home/volumio/volumio/plugins/radio-for-me
    volumio plugin install

Answer `Yes` to `Do you want to install this plugin anyway?`.
The installer copies the plugin and runs `install.sh` as root; the script checks
for `kew` in Volumio and gives ownership back to `volumio`
(`/data/plugins/music_service/radio-for-me`, the active `config.json` and
`/data/rfm-mirror` if they already exist). This plugin needs no npm dependencies.

> If the plugin is already installed, the command ends with "Plugin radio-for-me
> already exists". For an installed plugin use the "Updating the plugin" section
> below.

**6. Restart Volumio and enable the plugin.**

    volumio vrestart

Then in the web UI: **Settings → Plugins → Installed Plugins** — enable
**Radio for Me**. After 40–60 seconds the "My Radio" source appears in Browse
and the settings appear in the plugin card. On first start the plugin seeds the
"My Web Radio" list from `native-my-web-radio.json`; the names, categories and
logos from the starter set are already in place.

**7. Verify the installation.**

    cd /home/volumio/volumio/plugins/radio-for-me
    node --check index.js && echo OK
    grep -o "v2\.[0-9.]*" index.js | head -1
    ls -ld /data/plugins/music_service/radio-for-me
    ls /data/plugins/music_service/radio-for-me/images | wc -l

The last command shows the number of files in `images/` (75 in the current
starter set, including service images).

### Updating the plugin

Before updating, back up live data: the stock installer may replace plugin files
with the repository starter set.

    DATA=/data/plugins/music_service/radio-for-me
    sudo tar -czf /home/volumio/radio-for-me-data-$(date +%F).tar.gz \
      -C "$DATA" stations.json stations-data.json native-my-web-radio.json images
    sudo cp /data/configuration/music_service/radio-for-me/config.json \
      /home/volumio/radio-for-me-config-$(date +%F).json

Update the clone and the installed plugin:

    cd /home/volumio/volumio/plugins/radio-for-me
    sudo chown -R volumio:volumio /home/volumio/volumio/plugins/radio-for-me
    git fetch --tags
    git pull --ff-only
    volumio plugin update
    volumio vrestart

Run `git` and `volumio plugin update` **without sudo**; `sudo` is only needed to
fix directory ownership. The "Update" button now works without `.git`: the file
list and SHA-1 come from GitHub, and user data/logos are not overwritten.
Updating a clone with `volumio plugin update` remains available.

### If installation fails

**The folder already exists.** Do not clone again; update the existing clone as
described above.

**Permission error or installation hangs.** If previous commands were run with
`sudo`, the clone and build artifacts may be root-owned. Fix ownership and remove
only build artifacts:

    sudo chown -R volumio:volumio /home/volumio/volumio/plugins/radio-for-me
    sudo chmod -R u+rwX /home/volumio/volumio/plugins/radio-for-me
    sudo rm -rf /tmp/plugins /data/temp/downloaded_plugin
    sudo rm -f /tmp/installog
    sudo chown -R volumio:volumio /data/plugins/music_service/radio-for-me

Then repeat the installation without sudo:

    cd /home/volumio/volumio/plugins/radio-for-me
    volumio plugin install

**Error `/bin/mv: target '/tmp/plugins/radio-for-me.zip': No such file or
directory`.** There is more than one `*.zip` in the clone root — usually a
leftover `radio-images-backup.zip` or `radio-for-me.zip` from an interrupted
install. The stock installer moves all top-level ZIPs with one command and
fails when a second archive is present. Since v2.0.57 the backup archive is not
stored in git; remove temporary files and retry:

    cd /home/volumio/volumio/plugins/radio-for-me
    git fetch --tags
    git pull --ff-only
    rm -f *.zip
    rm -rf node_modules package-lock.json
    ls *.zip 2>/dev/null || echo "no zip files in the root"
    volumio plugin install

If `git pull` fails because of local changes in the clone (it is installation
source, not the live-data folder), reset the clone:

    git fetch origin
    git reset --hard origin/main
    rm -f *.zip
    rm -rf node_modules package-lock.json

If `/data/plugins/music_service/radio-for-me` is left over from a **failed**
installation and the plugin is not registered, it can be removed after a backup:

    sudo rm -rf /data/plugins/music_service/radio-for-me

Do not delete `/data/configuration/music_service/radio-for-me` or
`/data/rfm-mirror` — they contain settings and data. If the plugin is already
installed, use the stock uninstall in the web UI.

### Repository contents

The repository holds the code and the working seed set: `stations.json`
(categories "Новости", "Lossless", "Эфирное", "ИЗОЛЯТОР" and logo bindings),
`stations-data.json` (63 records), `native-my-web-radio.json` (58 active
stations), `spb.json` and every file in `images/` (75 images). Since 2.0.50
the data is an official seed set: it is tracked by git and picked up
automatically at the first install.

`radio-images-backup.zip` is not stored in git: the stock Volumio installer
packages every plugin file and then moves `*.zip` from the plugin root to
`/tmp/plugins/radio-for-me.zip`; a second ZIP in the root breaks installation.
The backup archive is created by export on the device. `.gitignore` protects
temporary archives and live data from accidental commits.

At a fresh install the library comes up on its own: the seed set from
the repository (stations.json + snapshot + logos) is picked up at start,
and missing files are restored from the mirror. To refresh the seed set
in the repository: copy the live `stations.json` / `stations-data.json`
from the device into the repository folder and commit — plain `git add -A`,
then `git commit` + `git push`.

### Backup

A full snapshot of the plugin folder (code + data + logos):

    cd /data/plugins/music_service
    sudo tar -czf /home/volumio/radio-for-me-$(date +%F).tar.gz radio-for-me
    md5sum /home/volumio/radio-for-me-*.tar.gz   # note the checksum down

Copy the archive from the device to a computer — then the safety net lives
in two places.

---

## Version history (кратко)

- **v2.0.69** — чистые функции ZIP/живости/атомарной записи экспортированы для автотестов; в монорепо добавлены тесты и GitHub Actions CI
- **v2.0.68** — проверка живости станций: HTML-заглушки и captive portal отклоняются по `Content-Type` и первым байтам потока, `302` без `Location` больше не считается живым; ZIP-восстановление проверяет CRC-32, лимиты размера архива, записи и суммы, а также ограничивает распаковку deflate
- **v2.0.67** — исправлен перевод тоста обновления (English/Русский)
- **v2.0.66** — `savePlaylist` завершает промис после `checkAll` (успех, ошибка или отмена), импорт больше не зависает; `config.json`, `stations.json`, `stations-data.json` и другие данные пишутся атомарно — временный файл, `fsync`, `rename`
- **v2.0.65** — обновление через общий модуль `plugin-update` (монорепо `RAV62/volumio`): дерево GitHub и raw без `.git`, SHA-1, проверка JS/JSON, `.bak` и откат; данные и логотипы не перезаписываются; ссылки и install-команды переведены на `plugins/radio-for-me`
- **v2.0.64** — патч интерфейса плейлистов: выключатель сам скачивает
  скрипт, если его нет, ставит/снимает патч (без `sudo python3` — через
  временное открытие прав и `sudo chmod`), автоматически перезапускает
  Volumio; статус проверяет `playlistManager` и все существующие словари.
  После обновления Volumio патч восстанавливается автоматически; при
  неудаче выводится предупреждение
- **v2.0.63** — зеркало данных: `config.json` теперь берётся из активного
  пути Volumio, а не из шаблона в папке плагина; в настройках добавлена
  секция «Зеркало данных» с кнопкой «Восстановить данные из зеркала»;
  восстановление обновляет `config.json`, активный список «Мои веб-радио»
  и возвращает отсутствующие картинки
- **v2.0.62** — `migrateSeed` больше не перезаписывает «Мои веб-радио»
  при временном сбое нативного API: добавлен строгий
  `getNativeStationsStrict`, а пустой список для пересева принимается
  только при реальном успешном ответе API
- **v2.0.61** — ручной перевод станции в ИЗОЛЯТОР теперь запоминает
  прежнюю категорию (`prevcat_*`); проверка и запуск станции возвращают её
  обратно. Импорт и экспорт больше не перезаписывают весь `config.json`
  копией `self.config`, загруженной на старте, а обновляют только свои поля —
  назначения категорий, язык и остальные настройки сохраняются
- **v2.0.60** — исправлена категория «Радио Петербург»: станция переведена
  из ИЗОЛЯТОРА в «Новости». Итог по рабочему списку: активных 58,
  Lossless 23, Эфирное 28, Новости 7, ИЗОЛЯТОР 0
- **v2.0.59** — стартовый набор синхронизирован с рабочей Raspberry Pi:
  58 активных станций, 63 записи `stations-data.json`, категории «Новости»,
  «Lossless», «Эфирное», «ИЗОЛЯТОР», все 75 файлов `images/` и все
  привязанные логотипы. Миграция категорий из 2.0.58 для стартового набора
  отменена — возвращена рабочая схема устройства
- **v2.0.58** — миграция категорий стартового набора: `config.json` теперь
  использует актуальные ID категорий, старые `Lossless`/`Эфирное`/`Новости`
  больше не оставляют станции вне видимых папок; `FLAC Radio` заменил
  `Lossless`, восстановлены `Эфирное` и `Новости`, добавлен `Radio Club 80`;
  назначения 67 из 69 станций применены
- **v2.0.57** — убран из git архив `radio-images-backup.zip`: штатный
  установщик Volumio переносит `*.zip` из корня плагина одной командой и
  падает, если рядом с `radio-for-me.zip` лежит второй архив. Логотипы
  (`images/`) и список станций (`stations*.json`) остаются в репозитории;
  резервный архив создаётся экспортом на устройстве
- **v2.0.56** — в метаданных пакета добавлен `arm64` для 64-битной
  Raspberry Pi / Volumio (ранее были только `armhf` и `aarch64`)
- **v2.0.55** — штатная установка из git через `volumio plugin install`:
  понятный порядок для пользователя, права на клон и установленный плагин,
  `install.sh` только проверяет зависимости и возвращает владельца
  `volumio`, добавлен `uninstall.sh`; версии `index.js`, `package.json` и
  `manifest.json` синхронизированы, стартовый набор станций и все логотипы
  остаются в репозитории
- **v2.0.54** — выключатель «Установить патч» в секции «Обновления»:
  установка и снятие патча интерфейса кнопкой (с тостами),
  автовосстановление после обновления Volumio; патч-скрипт rev 2.4 —
  режим `--remove`, бэкап обновляется до правки (откат возвращает
  свежий оригинал)
- **v2.0.53** — тихий лог перехвата: строки play-вход и наблюдения
  переведены в debug — журналы не распухают при обычном прослушивании
- **v2.0.52** — кнопка «Обновить» завершается автоперезапуском Volumio
  (при неудаче — тост-подсказка); обёртки ядра: require только при
  существовании файла, graceful-деградация без падения плагина
- **v2.0.51** — зеркало данных в /data/rfm-mirror: автосинхронизация,
  автоотдача после сноса каталога, кнопка «Восстановить данные из зеркала»
- **v2.0.50** — промисы в onSave, версии синхронизированы, манифест архива
  изолирован, стартовый набор в пакете
- **v2.0.49** — корневой манифест Volumio: плагин ставится штатным
  установщиком (`volumio plugin install`); при импорте архива манифест
  плагина больше не затирается — архивный манифест хранится рядом
  (`archive-manifest.json`), флаг ручной установки убран из package.json
- **v2.0.48** — выход станции из ИЗОЛЯТОРА после успешного воспроизведения,
  единый активный конфиг (activeConfigPath), карантин при импорте,
  категория и логотип после переключения на резервный поток,
  .bak-копии до изменений
- **v2.0.31** — «жив по пробе, но не стартует»: сокет-подача «play» стартует
  звук только когда плеер уже играет, а в состоянии stop после смерти потока
  не пробивается — звук давал только тап (полный путь ядра). Вторая попытка
  подачи идёт через clearAddPlayItems машины состояний (эквивалент тапа);
  после честной остановки каскада — минута тишины без новых циклов проб
- **v2.0.30** — каскад похорон живых потоков: дубль синхронного хвоста в
  playUriWithRetry (наследие v2.0.29) перезапускал подачу мгновенно и всегда
  завершал подтверждение «не подтвердился» раньше асинхронной перепроверки —
  ни один переход не подтверждался, живые потоки хоронились каскадом (журнал:
  «вся цепочка (4 шт.)» при играющем по тапу 128-м). Хвост удалён; похороны —
  только по факту сети: врата gateBurial — проба интернета, затем проба
  адреса мимо MPD; живой по пробе поток не хоронится — пауза 2,5 с и
  повторная подача (до двух раз), не стартовал — тост «Поток не стартовал —
  тапните по станции ещё раз» без похорон и штрафа
- **v2.0.29** — ложноположительное подтверждение перехода: playUriWithRetry
  объявлял «подтверждён» по совпадению uri в состоянии, а MPD не подключался
  (миг play при буферизации, затем stop) — тост «перехожу на резерв», а
  звука нет, нужен был ручной тап. Подтверждение — устойчивый звук: uri
  совпал И статус play, перепроверка через 2,5 секунды; не подтвердилось —
  повторная подача тем же путём, затем похороны
- **v2.0.28** — семь тостов уходили в интерфейс мимо словаря: два тап-тоста
  («Возврат на основной поток» / «Переключено на резерв» — условие с
  литералами не оборачивалось в tStr, хотя записи в словаре есть) и пять
  одиночных (метки не найдены, возврат из ИЗОЛЯТОРА, три тоста настроек
  автопроверки). Все обёрнуты в tStr, словарь пополнен пятью записями
- **v2.0.27** — автоматический уход на другую станцию убран: выбор станции
  — за пользователем. Мёртвая цепочка даёт тост «Нет рабочих потоков»
  и штатный учёт (штраф, при повторах — ИЗОЛЯТОР; из него станцию выведет
  автопроверка, если потоки оживут). Метод escapeToAnotherStation, счётчик
  серий и словарные записи ухода удалены
- **v2.0.26** — «переход не подтвердился» не хоронил адрес: исход решала
  гонка с тапами (окно попытки могло быть отменено сменой потока), тапы
  продолжали играть мёртвый 8030 после провала. Провал подтверждения
  идёт по общему пути погибшего потока — continueAfterBurial: похороны,
  следующий живой поток, при пустом выборе вердикт «вся цепочка» со свежей
  перепроверкой и уход на другую станцию
- **v2.0.25** — ложный уход на другую станцию при играющей станции: статус
  плеера мигает при переключениях (буферизация MPD), а окна остаются от
  заброшенных попыток. Вердикт «вся цепочка не отвечает» принимается только
  по свежему состоянию (freshPlaying) с перепроверкой через 1,2 секунды;
  если станция звучит — окна и метки сняты, штрафа и ухода нет
- **v2.0.24** — каскад ложных смертей: тап увёл с потока, а окно попытки
  оставалось заведённым — сторож объявлял покинутый тапом поток мёртвым и
  переключал дальше (журнал: 128 → 320 → 256 → 8030 мёртвыми подряд при
  живой станции). Намеренная смена потока снимает окно попытки
  (cancelPlayAttempt в шести точках тап-логики); попытка той же станции
  в состоянии stop остаётся под наблюдением

- **v2.0.23** — первая подача playUriWithRetry падала с ошибкой: на этом
  ядре нет ни playerPlay, ни play; сокет — первый путь подачи. Окна попыток
  сторожа — по адресам (переключение на другой поток не отменяло окно
  предыдущего — мёртвый поток не объявлялся погибшим). Окно снимает только
  звук собственной попытки. Мертва вся цепочка — уход на живую станцию той
  же категории; пять уходов подряд без звука — стоп с тостом про интернет.
  Добавлены тосты «Резервов нет» в обеих ветках тапа (раньше — только журнал)
- **v2.0.22** — повторные тапы по мёртвому потоку сбрасывали окно сторожа
  (каждый тап заново ставил 10-секундное ожидание — автопереход откладывался,
  пока пользователь тапает). Повторная попытка того же адреса окно не
  сбрасывает. Тап обходит погибшие адреса: и в ветке «последний выбор», и
  в цикле перебора резервов; живых нет — играем запрошенное как есть
- **v2.0.21** — мёртвый поток клинил процесс: красный тост ядра и тишина.
  Сторож markPlayAttempt: если за 10 секунд после добавления в очередь
  станция не заиграла (чужая игра попытку не снимает), поток мёртв —
  авто-переход на следующий поток цепочки, погибшие адреса в сессии не
  пробуются; мертва вся цепочка — учёт неудачи штатным механизмом. Во время
  прогона автопроверки сторож отключён
- **v2.0.20** — цикл тапа шагал через один: каждое переключение ставило
  замок _tapBusy на 5 секунд, а тап внутри замка глотался молча (наследие
  времён, когда логика жила на нескольких обёртках). Замок сокращён до
  400 мс — глотает только дубли одного тапа; пропуск замка логируется
- **v2.0.19** — цикл тапа замирал на резерве: sameStation сравнивал записи
  по ссылке, а findRecordByUri каждый раз парсит файл и возвращает новый
  объект — сравнение ссылок всегда ложно (на основном потоке спасало прямое
  сравнение адресов, на резерве его нет). Записи сравниваются по первичному
  адресу; в ветке «не та станция» — диагностика статуса и uri играющего
- **v2.0.18** — настоящий адресат добавлений в очередь найден: CoreStateMachine
  (живой журнал тапа: CoreStateMachine::addQueueItems печатает «Adding Item
  to queue»). Обёртка на commandRouter.addQueueItems тапов не видит — ядро
  зовёт stateMachine напрямую. Обёртка установлена прямо на экземпляр
  stateMachine (addQueueItems — тап-логика, clearAddPlayItems — наблюдение)
- **v2.0.17** — перехват очереди работал, но первым по цепочке тапа шёл
  clearAddPlayItems с пустым объектом («Preload queue cleared»): он съедал
  250-мс дебаунс, и настоящий addQueueItems с адресом молча пропускался.
  Тап-логика перенесена на addQueueItems (там готовый uri из решётки),
  остальные методы очереди — только диагностический лог; в лог добавлены
  имя метода и предпросмотр аргумента при пустом uri
- **v2.0.16** — вход перехвата логируется безусловно (строка play-вход
  раньше стояла после фильтра http — тихий пропуск выглядел как отсутствие
  вызова). Добавлена сеть на методы очереди (addQueueItems / pushQueueItems /
  clearAddPlayItems): ядро зовёт их внутри replaceAndPlay по живой ссылке
  this.*, и они всегда проходят через обёртку, даже если сам replaceAndPlay
  вызван по заранее захваченной (bound) ссылке мимо прототипа
- **v2.0.15** — перехват не находил метод на экземпляре commandRouter даже
  когда ядро его вызывало. Обёртка ставится на экземпляр и на прототип класса
  (класс ищется в require.cache), имена — по подстрокам play/replace без учёта
  регистра; diag печатает, что реально доступно на каждом уровне.
- **v2.0.14** — перехват volumioReplaceandPlayItems не вставал: в момент
  загрузки плагина метода на commandRouter ещё нет (ядро определяет его позже).
  Установка отложенная — попытка каждые 500 мс до появления метода.
- **v2.0.13** — путь тапа найден: воспроизведение из решётки идёт через
  volumioReplaceandPlayItems, а не play/playerPlay (обёртки не видели вызовов).
  Логика тапа в обёртке этого метода: адрес подменяется в самом запросе,
  переключение выполняет ядро; play/playerPlay остаются как страховка.
- **v2.0.12** — починено молчание тапа: вызов воспроизведения из решётки идёт
  через commandRouter.playerPlay, а не commandRouter.play (обёртка не видела
  ни одного вызова). Перехват на обоих методах, фильтр по service снят, вход
  перехвата и тихие ветки логируются; первая подача при переключении — тоже
  playerPlay (повторы по socket, как раньше).
- **v2.0.11** — тап-переключение через перехват commandRouter.play: повторный
  тап по играющей станции — следующий поток цепочки по кругу; тап по неиграющей
  — последний выбранный поток (сессионная память). Сравнение версий в модуле
  обновлений понимает любое число сегментов (было — только первые три).
- **v2.0.10.1** — тап-переключение переделано: распознавание по перехвату
  commandRouter.play (не нужен останов). Повторный тап по играющей станции —
  следующий поток цепочки по кругу; тап по неиграющей — последний выбранный
  поток (сессионная память). Указатели сбрасываются рестартом Volumio.
- **v2.0.10** — повторный тап по играющей станции (останов → снова та же
  станция в течение 10 секунд) переключает на резервный поток по кругу,
  с тостом и записью в журнал; переключение сессионное, адрес в «Мои
  веб-радио» не переписывается.
- **v2.0.9** — экспорт JSON и M3U берёт категорию станции той же цепочкой,
  что и интерфейс (categoryOf: ручные назначения, библиотека), с запасным
  источником stations-data.json; категории и картинки собираются из обоих
  хранилищ.
- **v2.0.8** — починена сломанная запись словаря lang-en.js (описание секции
  «Обновления» не читалось: синтаксическая ошибка); содержание v2.0.7 без изменений.
- **v2.0.7** — тост проверки обновлений показывает обе версии (локальную и
  на GitHub); перед обновлением файлы кода сохраняются в .bak-копии
  (откат — командой cp из *.bak).
- **v2.0.6** — секция «Обновления» в настройках: проверка версии и даты
  релиза на GitHub, обновление в один клик (заменяются только файлы кода,
  данные плагина не участвуют); словарь дополнен переводами секции.
- **v2.0.5** — снимок нативного списка «Мои веб-радио» живёт в папке плагина
  (native-my-web-radio.json) и обновляется после каждого изменения списка
  (импорт, проверка, чистка дублей, восстановление); самозасев на чистой
  системе — сначала из снимка, затем посев из библиотеки; в репозитории —
  только код и ZIP-архив (.gitignore исключает живые данные).
- **v2.0.4** — untranslated.txt no longer logs station/category names
  (known names come from stations.json and the native My Web Radio list,
  refreshed automatically after import); the deletion toast is now translated.
- **v2.0.3** — ИЗОЛЯТОР → QUARANTINE in the English UI; summaries and restore
  toasts translated; untranslated.txt logs Cyrillic lines only;
  lang-debug.txt no longer written.
- **v2.0** — full interface translation (RU/EN), language section in settings.
- **v1.7.x** — auto checks, quarantine, sweep after boot/stop, export to all
  USB drives, restore from archive, restart Volumio from settings.
