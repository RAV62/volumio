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

Volumio устанавливает плагин из его папки. Клонируйте монорепозиторий и
переходите в нужную папку:

```bash
cd /home/volumio
git clone https://github.com/RAV62/volumio.git
```

Один клон на все плагины. Если `/home/volumio/volumio` уже существует,
повторно клонировать его не нужно — обновите существующий клон:

```bash
cd /home/volumio/volumio
git fetch --tags
git pull --ff-only
```

### Radio for Me

```bash
cd /home/volumio/volumio/plugins/radio-for-me
sudo chown -R volumio:volumio /home/volumio/volumio/plugins/radio-for-me
volumio plugin install
```

### Звук (SberZvuk)

```bash
cd /home/volumio/volumio/plugins/sberzvuk
sudo chown -R volumio:volumio /home/volumio/volumio/plugins/sberzvuk
volumio plugin install
```

`volumio plugin install` запускайте из папки плагина, без аргумента и без
`sudo`. Подробности и обновление — в README соответствующего плагина.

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

This is the RAV62 monorepo for Volumio plugins. Each plugin lives in its own
subdirectory under `plugins/`; install it by cloning this repository and
running `volumio plugin install` from the plugin folder. Both plugins use the
shared `plugins/plugin-update` module, which fetches the GitHub tree and raw
files, verifies SHA-1/syntax and rolls back on failure. The old repositories
remain as archives with a bridge release that points to this repository.
