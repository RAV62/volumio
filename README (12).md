# Radio for Me (Радио для меня)

Плагин для Volumio 3: категории и логотипы поверх нативных «Мои веб-радио» /
My Web Radio, импорт станций, автопроверка живости, экспорт и восстановление.

Версия: v2.0.49 (2026-12-15). Язык интерфейса: русский / English.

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
  данные плагина операция не трогает.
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

### Установка из GitHub

Нужен SSH-доступ к устройству (по умолчанию логин и пароль — volumio).
С версии 2.0.49 возможны два пути установки.

**Путь 1 — установка одной командой (рекомендуется с 2.0.49).** В корне
репозитория лежит `install.sh`: он сам делает бэкап данных (если плагин
уже стоит), качает код, собирает пакет средствами Volumio (утилиты
`zip` в системе нет — архив собирает python3, он в системе есть), ставит
плагин штатным установщиком, возвращает данные и перезапускает Volumio.
Нужен только git — он входит в Volumio; если его вдруг нет, скрипт
скачает архив репозитория напрямую с GitHub:

    ssh volumio@volumio.local

    cd /home/volumio
    git clone --depth 1 https://github.com/RAV62/volumio-radio-for-me.git rfm-src
    bash rfm-src/install.sh

Вариант без клонирования (curl и wget есть в системе):

    curl -fsSL https://raw.githubusercontent.com/RAV62/volumio-radio-for-me/main/install.sh | bash

После перезапуска верните библиотеку из архива: Настройки плагина →
«Восстановление из архива» → источник «Volumio (папка плагина)» →
«Поиск» → выбрать архив → «Восстановить». При переустановке библиотека
вернётся из бэкапа автоматически.

**Путь 1а — штатный установщик вручную (контроль над каждым шагом).**
Плагин ставится командой `volumio plugin install`; пакет собирает
`make_zip.py` из корня репозитория:

    ssh volumio@volumio.local

    cd /home/volumio
    git clone https://github.com/RAV62/volumio-radio-for-me.git rfm-src
    python3 rfm-src/make_zip.py
    volumio plugin install /home/volumio/radio-for-me.zip

Важно: установщик сносит существующий каталог плагина. Если библиотека
уже собрана — сначала сделайте бэкап данных, после установки верните
данные и перезапустите:

    sudo mkdir -p /home/volumio/rfm-data-backup
    sudo cp /data/plugins/music_service/radio-for-me/*.json /home/volumio/rfm-data-backup/ 2>/dev/null
    sudo chown -R volumio:volumio /home/volumio/rfm-data-backup

    sudo cp /home/volumio/rfm-data-backup/*.json /data/plugins/music_service/radio-for-me/
    sudo chown volumio:volumio /data/plugins/music_service/radio-for-me/*.json
    sudo chmod -R u+rwX,go+rX /data/plugins/music_service/radio-for-me
    sudo rm -rf /home/volumio/rfm-src /home/volumio/radio-for-me.zip
    systemctl restart volumio

Логотипы и картинки возвращаются из архива: Настройки плагина →
«Восстановление из архива».

**Путь 2 — ручное клонирование (старый путь, работает как раньше).**

**1. Свежая установка:**

    ssh volumio@volumio.local

    sudo systemctl stop volumio
    sudo mkdir -p /data/plugins/music_service   # на чистой системе каталога ещё нет
    cd /data/plugins/music_service
    sudo git clone https://github.com/RAV62/volumio-radio-for-me.git radio-for-me
    sudo chown -R volumio:volumio radio-for-me
    sudo systemctl start volumio

Через 40–60 секунд источник «Мои радио» появится в обзоре; настройки —
Настройки → Плагины → Radio for Me.

**2. Обновление до новой версии (данные не трогаются):**

основной путь — в интерфейсе: Настройки плагина → секция «Обновления» →
«Проверить обновления» (покажет версию и дату релиза на GitHub) → «Обновить»
→ перезапуск Volumio в секции «Обслуживание». Заменяются только файлы кода
(`index.js`, `lang-en.js`, `package.json`, `README.md`, `.gitignore`),
перед заменой прежние сохраняются в .bak-копии; станции, категории,
логотипы и настройки остаются на месте.

Запасной путь — через SSH (если GitHub недоступен из плагина):

    ssh volumio@volumio.local

    cd /data/plugins/music_service/radio-for-me
    sudo git stash -u          # спрятать живые данные, если гит просит
    sudo git pull
    sudo git checkout stash@{0} -- stations.json stations-data.json config.json images 2>/dev/null || true
    sudo git stash drop 2>/dev/null || true
    sudo chown -R volumio:volumio .   # вернуть папку пользователю volumio: sudo git делает её root'овской,
                                      # и без этого кнопка «Обновить» упадёт с «GitHub недоступен»
    sudo systemctl restart volumio

После пуша новой версии в репозиторий убедитесь, что в `package.json`
заполнены `version` и `releaseDate` — их читает кнопка «Проверить обновления».

**3. Установка с переносом своих данных** (если библиотека уже была собрана):
сначала выполните шаг 1, затем — до запуска Volumio — верните свои данные
из бэкапа:

    cd /data/plugins/music_service/radio-for-me
    sudo cp /путь/к/бэкапу/stations.json      .
    sudo cp /путь/к/бэкапу/stations-data.json .
    sudo cp /путь/к/бэкапу/native-my-web-radio.json .
    sudo cp /путь/к/бэкапу/spb.json           .
    sudo cp /путь/к/бэкапу/config.json        .
    sudo rm -rf images
    sudo cp -r /путь/к/бэкапу/images          .
    sudo chown -R volumio:volumio .
    sudo systemctl start volumio

**4. Проверка после установки:**

    cd /data/plugins/music_service/radio-for-me
    node --check index.js && echo OK
    grep -o "v2\.[0-9.]*" index.js | head -1   # версия кода

### Состав репозитория

В репозитории — код, скрипты установки (`install.sh`, `make_zip.py`,
папка `patches`) и один ZIP-архив с библиотекой:
`radio-images-backup.zip` (станции, категории, логотипы, настройки,
снимок нативного списка). Имя совпадает с живым архивом — свежая
копия кладётся поверх старой без переименования. Живые данные в гит не попадают — их несут
ZIP-архивы и tar-бэкапы; `.gitignore` исключает `stations.json`,
`stations-data.json`, `config.json`, `native-my-web-radio.json`,
`export-my-radio.*`, `radio-images-backup.zip`, `images/`, журналы и `*.bak`.

После свежей установки библиотеку целиком возвращает архив из репозитория:
Настройки плагина → «Восстановление из архива» → источник
«Volumio (папка плагина)» → «Поиск» → выбрать архив → «Восстановить».
Обновить архив в репозитории: сделать экспорт на устройстве и скопировать
свежий `radio-images-backup.zip` поверх старого в папку репозитория;
при первом добавлении — `git add -f` (файл стоит в `.gitignore` — так
защищён живой архив на устройстве; после `-f` файл считается
отслеживаемым, и игнор на него не действует), затем `git commit` + `git push`.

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
  plugin data is never touched by the operation.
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

### Installation from GitHub

SSH access to the device is required (default login and password: volumio).
Since 2.0.49 there are two installation paths.

**Path 1 — one-command install (recommended since 2.0.49).** The repo root
contains `install.sh`: it backs up your data (if the plugin is already
installed), fetches the code, builds the package with the means Volumio
has (there is no `zip` utility in the system — python3, which is present,
builds the archive), installs the plugin with the official installer,
restores the data and restarts Volumio. All it needs is git — it is
included in Volumio; if it is somehow missing, the script downloads the
repository archive directly from GitHub:

    ssh volumio@volumio.local

    cd /home/volumio
    git clone --depth 1 https://github.com/RAV62/volumio-radio-for-me.git rfm-src
    bash rfm-src/install.sh

Or without cloning (curl and wget are present in the system):

    curl -fsSL https://raw.githubusercontent.com/RAV62/volumio-radio-for-me/main/install.sh | bash

After the restart, restore the library: plugin settings → "Restore from
archive" → source "Volumio (plugin folder)" → "Search" → pick the archive
→ "Restore". On a re-install the library comes back from the backup
automatically.

**Path 1a — the official installer, manual steps (full control over each
step).** The plugin installs with `volumio plugin install`; the package is
built by `make_zip.py` from the repo root:

    ssh volumio@volumio.local

    cd /home/volumio
    git clone https://github.com/RAV62/volumio-radio-for-me.git rfm-src
    python3 rfm-src/make_zip.py
    volumio plugin install /home/volumio/radio-for-me.zip

The installer wipes the existing plugin folder. If the library is already
built — back up the data before the install, put it back after and restart:

    sudo mkdir -p /home/volumio/rfm-data-backup
    sudo cp /data/plugins/music_service/radio-for-me/*.json /home/volumio/rfm-data-backup/ 2>/dev/null
    sudo chown -R volumio:volumio /home/volumio/rfm-data-backup

    sudo cp /home/volumio/rfm-data-backup/*.json /data/plugins/music_service/radio-for-me/
    sudo chown volumio:volumio /data/plugins/music_service/radio-for-me/*.json
    sudo chmod -R u+rwX,go+rX /data/plugins/music_service/radio-for-me
    sudo rm -rf /home/volumio/rfm-src /home/volumio/radio-for-me.zip
    systemctl restart volumio

Logos and images come back from the archive: plugin settings →
"Restore from archive".

**Path 2 — manual clone (the old path, works as before).**

**1. Fresh installation:**

    ssh volumio@volumio.local

    sudo systemctl stop volumio
    sudo mkdir -p /data/plugins/music_service   # на чистой системе каталога ещё нет
    cd /data/plugins/music_service
    sudo git clone https://github.com/RAV62/volumio-radio-for-me.git radio-for-me
    sudo chown -R volumio:volumio radio-for-me
    sudo systemctl start volumio

After 40–60 seconds the My Radio source appears in Browse; the settings are
in Settings → Plugins → Radio for Me.

**2. Updating to a new version (your data is not touched):**

the primary way is in the UI: plugin settings → the "Updates" section →
"Check for updates" (shows the version and release date on GitHub) →
"Update" → restart Volumio in the Maintenance section. Only code files are
replaced (`index.js`, `lang-en.js`, `package.json`, `README.md`, `.gitignore`);
the previous files are saved as .bak copies first; stations, categories,
logos and settings stay in place.

The fallback way is via SSH (if GitHub is unreachable from the plugin):

    ssh volumio@volumio.local

    cd /data/plugins/music_service/radio-for-me
    sudo git stash -u          # hide live data if git insists
    sudo git pull
    sudo git checkout stash@{0} -- stations.json stations-data.json config.json images 2>/dev/null || true
    sudo git stash drop 2>/dev/null || true
    sudo chown -R volumio:volumio .   # give the folder back to the volumio user: sudo git makes it root-owned,
                                      # without this the "Update" button fails with "GitHub unreachable"
    sudo systemctl restart volumio

After pushing a new version to the repository, make sure `package.json`
has `version` and `releaseDate` filled in — the "Check for updates"
button reads both.

**3. Installation with your own data carried over** (if the library was
already built): do step 1 first, then — before starting Volumio — put your
data back from a backup:

    cd /data/plugins/music_service/radio-for-me
    sudo cp /path/to/backup/stations.json      .
    sudo cp /path/to/backup/stations-data.json .
    sudo cp /path/to/backup/native-my-web-radio.json .
    sudo cp /path/to/backup/spb.json           .
    sudo cp /path/to/backup/config.json        .
    sudo rm -rf images
    sudo cp -r /path/to/backup/images          .
    sudo chown -R volumio:volumio .
    sudo systemctl start volumio

**4. Check after installation:**

    cd /data/plugins/music_service/radio-for-me
    node --check index.js && echo OK
    grep -o "v2\.[0-9.]*" index.js | head -1   # code version

### Repository contents

The repository contains the code, the install scripts (`install.sh`,
`make_zip.py`, the `patches` folder) and one ZIP archive with the
library: `radio-images-backup.zip` (stations, categories, logos,
settings, native list snapshot). The name matches the live archive,
so a fresh copy goes over the old one without renaming. Live data never reaches git — it lives
in ZIP archives and tar backups; `.gitignore` excludes `stations.json`,
`stations-data.json`, `config.json`, `native-my-web-radio.json`,
`export-my-radio.*`, `radio-images-backup.zip`, `images/`, logs and `*.bak`.

After a fresh install, the archive from the repository restores the
whole library: plugin settings → "Restore from archive" → source
"Volumio (plugin folder)" → "Search" → pick the archive → "Restore".
To refresh the archive in the repository: make an export on the device
and copy the fresh `radio-images-backup.zip` over the old one in the
repository folder; add it with `git add -f` the first time (the file
is listed in `.gitignore` to protect the live archive on the device;
after `-f` the file is tracked and the ignore rule no longer applies),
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

- **v2.0.49** — установка из GitHub одной командой: в репозиторий добавлены
  `install.sh` (бэкап данных → клон → сборка пакета питоном → установка →
  возврат данных → рестарт) и `make_zip.py`; корневой манифест Volumio —
  плагин ставится штатным установщиком (`volumio plugin install`); при
  импорте архива манифест плагина больше не затирается — архивный манифест
  хранится рядом (`archive-manifest.json`), флаг ручной установки убран
  из package.json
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
