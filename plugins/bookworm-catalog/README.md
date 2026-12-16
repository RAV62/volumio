# Каталог плагинов Bookworm

> **Версия: v0.1.0** — прототип.

Плагин показывает официальные плагины Volumio Bookworm из публичного
репозитория [volumio/volumio-plugins-sources-bookworm](https://github.com/volumio/volumio-plugins-sources-bookworm)
и позволяет установить выбранный плагин нажатием кнопки.

Он не зависит от `volumio.workers.dev`, MyVolumio и официального Plugin Manager.

## Как это работает

1. Плагин получает дерево официального GitHub-репозитория.
2. Читает `package.json` каждого плагина.
3. Оставляет только плагины с `os: bookworm` и подходящей архитектурой
   (`dpkg --print-architecture`: `armhf`, `amd64`, ...).
4. Показывает список в настройках плагина.
5. При установке скачивает файлы только выбранной папки плагина, раскладывает
   их во временный каталог и запускает штатный `volumio plugin install`.

После установки плагин нужно включить в **Installed Plugins**.

Список кэшируется в:

```text
/data/configuration/system_controller/bookworm-catalog/catalog-cache.json
```

Кэш живёт 12 часов, после чего обновляется при открытии настроек. Кнопка
**«Обновить список»** обновляет его принудительно.

## Установка самого каталога

Каталог устанавливается как обычный плагин из release ZIP:

```bash
cd /home/volumio
PLUGIN=bookworm-catalog node -e "fetch('https://raw.githubusercontent.com/RAV62/volumio/main/scripts/install-release.js').then(r=>r.ok?r.text():Promise.reject(new Error('HTTP '+r.status))).then(t=>eval(t))"
cd bookworm-catalog
volumio plugin install
```

Подтвердите установку (`y`), затем включите **«Каталог плагинов Bookworm»** в
**Installed Plugins**. После включения откройте его настройки и нажмите
**«Обновить список»**, если список ещё не загрузился.

## Ограничения прототипа

- Показываются только исходники из официального Bookworm-репозитория.
  Отделить stable от beta по `package.json` нельзя.
- Нет поиска, обновления и удаления через каталог.
- Устанавливаются только плагины, совместимые с текущей архитектурой и
  Bookworm.
- Установка идёт из исходников, поэтому для плагинов с зависимостями
  `volumio plugin install` может запускать `npm install`.
- Некоторые плагины могут требовать дополнительные пакеты apt или внешние
  сервисы; это поведение самого плагина, а не каталога.

## Отладка

Журнал установки последнего плагина:

```text
/tmp/bookworm-catalog-install.log
```

Сообщения каталога в системном журнале:

```bash
journalctl -u volumio --no-pager | grep 'BOOKWORM-CATALOG'
```
