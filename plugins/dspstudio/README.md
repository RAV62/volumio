# Raspberry DSP Studio for Volumio

English (default) / Русский — a Volumio settings plugin that discovers a
matched playback-card profile, prepares a card-aware preview, and applies it to
CamillaDSP only after separate explicit confirmation.

CamillaDSP remains the audio engine. CamillaGUI remains the manual service UI.
This plugin is the setup master and dispatcher: it owns no DSP algorithm of its
own and calls the installed `dspstudio` renderer and guarded `apply`.

## What works in this first version

- Native Volumio settings page with four sections: language, output template,
  read-only status/preview, and confirmed apply.
- English is the default and primary language. The complete interface is also
  available in Russian. Switching language updates and republishes the page
  immediately; it does not touch audio.
- Only hardware profiles matched to the currently connected card are offered.
  The first validated profile is `u7-prime-super` (8 channels).
- Two output templates:
  - **2.0 Stereo** — logical outputs 1/2, transparent routing, outputs 3–8
    explicitly silent. This is a stereo baseline, not a surround decoder.
  - **4-way stereo pairs (starter)** — outputs 1/2 high-pass above 2000 Hz,
    3/4 500–2000 Hz, 5/6 120–500 Hz, 7/8 20–120 Hz. Per-output gain/polarity,
    delays and limiters are present in the DSP profile. These are commissioning
    starting points, **not a measured acoustic tuning**. Output 1 can contain
    inaudible high frequencies: keep the volume low and verify wiring.
- Saving a selection creates a new preview; it never stops CamillaDSP, probes
  ALSA or changes the live sound. Preview YAML and plan data stay in the plugin
  configuration directory.
- Apply is a second explicit step: enable the confirmation switch and save the
  confirmation section. The existing backend stops, re-probes, validates with
  CamillaDSP, activates, verifies live ownership and rolls back on failure.
- The active configuration, plan fingerprint and candidate SHA-256 are checked
  again immediately before apply. A changed selection, file, backend/template
  input or stale plan is refused.
- Success and failure are shown with localized messages and recorded in
  `last-result.json`; apply failures never claim success.

Live audio is **not** changed by installing or enabling the plugin. A live apply
does interrupt playback while the backend switches configuration. This is an
implementation MVP, not yet a general "2/2+1/4/4+1" layout editor.

## Languages / Языки

The interface language is stored as `ui_lang` in the Volumio plugin
configuration. Default: `en`.

- `i18n/strings_en.json` — primary English dictionary.
- `i18n/strings_ru.json` — Russian dictionary with the same key set.

The **Interface language** section is first on the page. Select `Русский` and
press **Save language** (`Сохранить язык`). The setting persists across Volumio
restarts. English remains the default for a new installation.

Интерфейс по умолчанию английский. В первом разделе настроек выберите
**Русский** и нажмите **Сохранить язык** — страница обновится сразу, без
перезапуска Volumio и без изменения звуковых настроек. Русский словарь
полностью покрывает интерфейс; сообщения об ошибках и об успешном применении
также локализованы. Шаблоны и профили карты поставляются только с
проверенными идентификаторами; предупреждения о стартовых частотах среза и
необходимости начинать с малой громкости показываются в обоих языках.

## Install on the Raspberry Pi

Volumio 4 / Bookworm is expected, with Python 3.11+, Node 20+, systemd and the
already installed backend at `/home/volumio/dsp-studio`.

From a computer with the plugin source:

```sh
scp -r volumio-plugin/dspstudio volumio@volumio.local:/home/volumio/dspstudio-source
ssh volumio@volumio.local
sudo sh /home/volumio/dspstudio-source/install.sh
```

The installer:

1. Copies the plugin into `/data/plugins/audio_interface/dspstudio` and creates
   `/data/configuration/audio_interface/dspstudio/config.json` if it does not
   already exist. Existing preferences are preserved.
2. Creates a root-owned, non-user-writable trusted snapshot under
   `/opt/dspstudio-volumio`: the `dspstudio` Python package, CamillaDSP binary,
   profiles, matrix/DSP JSON files, plugin templates and bridge.
3. Installs the fixed root-owned launch wrapper
   `/usr/local/sbin/dspstudio-volumio-apply` and a validated
   `/etc/sudoers.d/dspstudio-volumio` rule allowing user `volumio` to invoke
   only that wrapper without a password. The wrapper accepts only a profile ID
   and template ID, validates their character set, and runs the trusted
   `/opt/dspstudio-volumio/backend/bridge.py` with root-owned assets and the
   existing live state file `/home/volumio/dsp-studio/configs/active.yml`.
   Evidence is written to root-owned
   `/var/lib/dspstudio-volumio/evidence`.
4. Prints `plugininstallend`. It does not start, stop or restart CamillaDSP and
   does not rewrite `active.yml`.

Then open Volumio **Settings → Plugins → Installed Plugins**, enable
**Raspberry DSP Studio**, and open its settings. If your Volumio build accepts
plugin archives, upload a zip whose top-level directory is `dspstudio` and
contains these files. A typical remote update after editing the source is to
copy the new directory to `/home/volumio/dspstudio-source` and run the
installer again; the trusted snapshot is then refreshed. A Volumio backend
upgrade in `/home/volumio/dsp-studio` also requires re-running the installer to
refresh the snapshot.

### Removing

```sh
sudo sh /data/plugins/audio_interface/dspstudio/uninstall.sh
```

This removes only the launch wrapper, sudoers rule, trusted snapshot and
root-owned evidence. The active/previous CamillaDSP configuration, installed
backend and plugin plans/preferences are deliberately left untouched. Disable
or remove the plugin itself through Volumio afterwards.

## Using the settings page

1. **Interface language** — optional: switch English/Russian.
2. **1. Output card and template** — choose an available matched card profile
   and layout; press **Save selection and create preview**. This only saves
   preferences and writes a preview plan. Read the route summary and warning.
3. **Current state and preview** — inspect CamillaDSP state, current active
   matrix/DSP/rate/format, matched hardware, pending preview and last apply
   result. A pending preview is verified against the current active file and
   backend inputs. If it is stale, create another preview.
4. **2. Apply preview — interrupts playback** — enable the confirmation switch
   and press **Apply confirmed preview**. If no preview exists, confirmation is
   off, the card/template selection changed, or preview files changed, nothing
   is applied.

The backend may still refuse at apply time (for example, a busy card or a
changed hardware state); it restores the previous configuration/service
according to its guarded contract. A `ROLLBACK_FAILED` result requires checking
the evidence and CamillaDSP immediately.

## Files and integration

- `index.js` — Volumio native settings controller; English/Russian dictionary
  loading, preview plans, confirmed apply, REST diagnostic `restStatus`.
- `backend/bridge.py` — JSON bridge; read-only catalog/preview and delegation
  to `dspstudio apply`. `--state-root` keeps root-owned trusted inputs separate
  from the live active file.
- `backend/privileged-helper.sh` → installed root launcher.
- `templates/*.json` — template descriptors (2.0 stereo and 4-way starter).
- `config.json` — installation defaults, English first.
- `i18n/strings_{en,ru}.json` — interface strings.
- `install.sh`, `uninstall.sh` — installation and cleanup; must run as root.
- `projects/dsp-studio/tests/test_volumio_bridge.py` — bridge unit tests, no
  live device/service.
- `projects/dsp-studio/tests/test_volumio_plugin.js` — controller/UI/
  confirmation unit tests with an in-memory fake bridge. This includes a
  regression check that the page returns its sections at the top level, as
  required by Volumio's native Angular UI.

Run local checks from `projects/dsp-studio`:

```sh
python -m unittest tests.test_volumio_bridge
node tests/test_volumio_plugin.js
```

The plugin data directory contains `plans/<plan_id>/plan.json`,
`plans/<plan_id>/candidate.yml`, `pending.json`, `last-result.json`, `evidence/`
and plans/evidence from earlier attempts. Apply evidence from the privileged
helper is stored separately under `/var/lib/dspstudio-volumio/evidence`.

### Security note

The helper is deliberately narrower than a general passwordless Python rule.
Only the fixed root-owned script can be launched via `sudo -n`, and that script
executes root-owned code and a root-owned CamillaDSP binary. The root helper
still writes the live configuration at the existing user-owned backend path
because CamillaDSP reads it there. Treat local shell access as trusted.

## Русская справка

Плагин добавляет в Volumio страницу настроек Raspberry DSP Studio. Он не
содержит собственных алгоритмов обработки звука: CamillaDSP остаётся
вычислителем, CamillaGUI — ручным пультом, а плагин управляет выбором
профиля карты, шаблона, предпросмотром и отдельным подтверждённым применением.

Доступны два шаблона: прозрачный стерео-базлайн 2.0 (выходы 1/2, остальные
явно отключены) и стартовое разделение на четыре стереопары (верхние полосы
на 1/2, затем 3/4, 5/6, 7/8 с частотами среза 2000, 500, 120 и 20–120 Гц).
Это исходные точки для настройки, а не результат акустических измерений.
Перед применением проверьте подключение выходов и держите громкость малой:
на первом выходе возможны неслышимые высокие частоты.

Сохранение выбора лишь создаёт предпросмотр и не останавливает CamillaDSP.
Живое переключение выполняется только после включения переключателя
подтверждения и сохранения второго раздела. Перед этим проверяются
целостность YAML-кандидата, актуальность плана и выбора. Применение прерывает
воспроизведение; при ошибке существующий backend пытается восстановить
предыдущую конфигурацию и состояние службы. Результат последней попытки и
сообщения об ошибках локализованы.

Установка не меняет активный звук. Для установки скопируйте каталог
`dspstudio` на Pi и выполните `sudo sh .../install.sh`; для удаления —
`sudo sh .../uninstall.sh`. Скрипт установки создаёт защищённую корневую
копию backend, шаблонов, профилей и бинарника и узкое правило sudo только для
фиксированной обёртки. Удаление не стирает активную конфигурацию CamillaDSP и
пользовательские планы. Сам плагин после этого отключается или убирается
средствами Volumio.
