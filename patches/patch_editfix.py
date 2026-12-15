#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""patch_editfix.py (rev 2.4) — правки системных файлов Volumio

1) /volumio/app/playlistManager.js
   - v-editfix: «Редактировать веб-радио» ищет совпадение не только по имени,
     но и по uri — смена имени станции обновляет запись, а не создаёт дубль.
   - v-editfix2: тост «Изменено» при обновлении записи, «Добавлено» — при добавлении.
   - v-editfix3 (rev 2.3): ключ тоста запрашивается полным путём
     PLAYLIST.EDITFIX_UPDATED_TITLE (раньше — без секции, getI18nString
     его не находил и возвращал имя ключа).
2) Словари бэкенда и фронтенда (www4 обязателен, www3 опционален):
   - ключ PLAYLIST.EDITFIX_UPDATED_TITLE («Изменено» / "Updated");
   - ru: нейтральный заголовок формы «Наименование веб-радио».

Режимы:
   sudo python3 patch_editfix.py            — установить патч
   sudo python3 patch_editfix.py --remove   — снять патч (вернуть оригиналы)

Якорь не найден ровно один раз — файл не перезаписывается.
Повторный запуск — «делать нечего» по каждому этапу.
Бэкапы (*.pre-editfix) не удаляются — снять и установить патч можно сколько
угодно раз. Бэкап обновляется только когда файл ПОЛНОСТЬЮ оригинален:
после обновления Volumio откат вернёт свежий оригинал, а не копию старой
версии; частично правленный файл бэкап не затирает.
После обновления Volumio патч накатить заново (или включить выключатель
«Установить патч» в настройках плагина — он восстановит патч сам).
"""
import re, shutil, sys, os, json

PM = '/volumio/app/playlistManager.js'
I18N_DIRS = ['/volumio/app/i18n',
             '/volumio/http/www4/app/i18n',
             '/volumio/http/www3/app/i18n']

MANAGED = [PM]
for d in I18N_DIRS:
    MANAGED += [d + '/strings_ru.json', d + '/strings_en.json']

BACKEND_RU = I18N_DIRS[0] + '/strings_ru.json'  # обязательный файл
MARKER_KEY = 'PLAYLIST.EDITFIX_UPDATED_TITLE'   # маркер этапа B и словарей
MARKER_A = 'v-editfix'                          # маркер этапа A


def fresh_backup(path, overwrite=False):
    """Создаёт бэкап. Перезаписывает существующий только когда файл
    гарантированно оригинален (overwrite=True). Возвращает (путь, ошибка)."""
    b = path + '.pre-editfix'
    try:
        shutil.copyfile(path, b)
        return b, None
    except Exception as e:
        return b, e


def edit_file(path, label, marker, jobs, optional=False, other_markers=None):
    """jobs: список (regex, замена-строка ИЛИ замена-функция).
    Якорь каждого должен совпасть ровно 1 раз. optional: нет файла — не сбой.
    other_markers: маркеры других этапов того же файла — если хоть один есть,
    файл частично правлен и существующий бэкап не перезаписывается."""
    other_markers = other_markers or []
    if not os.path.exists(path):
        if optional:
            print('  [%s] файла нет (%s) — пропускаю.' % (label, path))
            return True
        print('ОТКАЗ [%s]: файла нет: %s' % (label, path))
        return False
    try:
        src = open(path, encoding='utf-8').read()
    except Exception as e:
        print('ОТКАЗ [%s]: не удалось прочитать %s: %s' % (label, path, e))
        return False
    if marker in src:
        print('  [%s] уже применён — делаю нечего.' % label)
        return True
    src2 = src
    for idx, (pat, repl) in enumerate(jobs, 1):
        hits = pat.findall(src2)
        if len(hits) != 1:
            print('ОТКАЗ [%s]: якорь %d найден %d раз(а) — файл не тронут' % (label, idx, len(hits)))
            return False
        src2 = pat.sub(repl, src2, count=1)
    if path.endswith('.json'):
        try:
            json.loads(src2)
        except Exception as e:
            print('ОТКАЗ [%s]: результат не является корректным JSON: %s — файл не тронут' % (label, e))
            return False
    b = path + '.pre-editfix'
    if any(m in src for m in other_markers):
        # файл частично правлен другим этапом: существующий бэкап (там оригинал) не трогаем
        if os.path.exists(b):
            print('  [%s] файл частично правлен — существующий бэкап не трогаю' % label)
        else:
            try:
                shutil.copyfile(path, b)
                print('ВНИМАНИЕ [%s]: бэкап создан из частично правленного файла: %s' % (label, b))
            except Exception as e:
                print('ВНИМАНИЕ [%s]: бэкап создать не удалось (%s)' % (label, e))
    else:
        # файл полностью оригинален — бэкап обновляем свежей копией
        try:
            shutil.copyfile(path, b)
            print('  [%s] свежий бэкап: %s' % (label, b))
        except Exception as e:
            print('ВНИМАНИЕ [%s]: бэкап обновить не удалось (%s) — правлю без него' % (label, e))
    open(path, 'w', encoding='utf-8').write(src2)
    print('OK  [%s] применён.' % label)
    return True


# ---------- Установка ----------

def install():
    ok = True

    # --- Этап A: playlistManager.js, дедуп по uri (rev 1) ---
    pat_loop = re.compile(
        r"for \(var i in data\) \{\s*"
        r"if \(data\[i\]\.name == radio_name\) \{\s*"
        r"alreadyExists = true;\s*"
        r"data\[i\]\.uri = uri;\s*"
        r"\}\s*"
        r"\}")

    NEW_LOOP = (
        "for (var i in data) {\n"
        "            // v-editfix: ищем не только по имени, но и по uri — так смена\n"
        "            // имени станции обновляет запись, а не создаёт дубль\n"
        "            if (data[i].name == radio_name) {\n"
        "              alreadyExists = true;\n"
        "              data[i].uri = uri;\n"
        "            } else if (data[i].uri == uri) {\n"
        "              alreadyExists = true;\n"
        "              data[i].name = radio_name;\n"
        "              if (data[i].title !== undefined) data[i].title = radio_name;\n"
        "            }\n"
        "          }")

    ok = edit_file(PM, 'v-editfix', MARKER_A, [(pat_loop, NEW_LOOP)],
                   other_markers=[MARKER_KEY]) and ok

    # --- Этап B: playlistManager.js, тост «Изменено/Добавлено» ---
    try:
        src_pm = open(PM, encoding='utf-8').read()
    except Exception as e:
        print('ОТКАЗ: не удалось перечитать %s: %s' % (PM, e))
        sys.exit(1)

    if MARKER_KEY in src_pm:
        print('  [v-editfix2 pm] уже применён (rev 2.3) — делаю нечего.')
    else:
        # ревизии 2.0–2.2 могли оставить ключ без префикса секции — чиним
        pat_rev2 = re.compile(r"getI18nString\(alreadyExists \? 'EDITFIX_UPDATED_TITLE' : 'PLAYLIST\.ADDED_TITLE'\)")
        pat_orig = re.compile(
            r"self\.commandRouter\.pushToastMessage\('success', self\.commandRouter\.getI18nString\('WEBRADIO\.WEBRADIO'\) \+ ' ' \+ self\.commandRouter\.getI18nString\('PLAYLIST\.ADDED_TITLE'\), radio_name\);")
        if pat_rev2.findall(src_pm):
            src_pm2 = pat_rev2.sub(
                "getI18nString(alreadyExists ? 'PLAYLIST.EDITFIX_UPDATED_TITLE' : 'PLAYLIST.ADDED_TITLE')",
                src_pm, count=1)
            open(PM, 'w', encoding='utf-8').write(src_pm2)
            print('OK  [v-editfix3 pm] ключ тоста исправлен на PLAYLIST.EDITFIX_UPDATED_TITLE.')
        elif pat_orig.findall(src_pm):
            NEW_TOAST = (
                "// v-editfix2: обновление существующей записи — тост «Изменено»,\n"
                "            // добавление новой — «Добавлено»\n"
                "            self.commandRouter.pushToastMessage('success', self.commandRouter.getI18nString('WEBRADIO.WEBRADIO') + ' ' + self.commandRouter.getI18nString(alreadyExists ? 'PLAYLIST.EDITFIX_UPDATED_TITLE' : 'PLAYLIST.ADDED_TITLE'), radio_name);")
            src_pm2 = pat_orig.sub(NEW_TOAST, src_pm, count=1)
            b = PM + '.pre-editfix'
            if MARKER_A in src_pm:
                # этап A только что правил этот файл: бэкап уже содержит оригинал — не трогаем
                if os.path.exists(b):
                    print('  [v-editfix2 pm] файл уже правлен этапом A — бэкап не трогаю')
                else:
                    try:
                        shutil.copyfile(PM, b)
                        print('ВНИМАНИЕ [v-editfix2 pm]: бэкап создан из частично правленного файла: %s' % b)
                    except Exception as e:
                        print('ВНИМАНИЕ [v-editfix2 pm]: бэкап создать не удалось (%s)' % e)
            else:
                try:
                    shutil.copyfile(PM, b)
                    print('  [v-editfix2 pm] свежий бэкап: %s' % b)
                except Exception as e:
                    print('ВНИМАНИЕ [v-editfix2 pm]: бэкап обновить не удалось (%s)' % e)
            open(PM, 'w', encoding='utf-8').write(src_pm2)
            print('OK  [v-editfix2 pm] применён (rev 2.3).')
        else:
            print('ОТКАЗ [v-editfix2 pm]: якорь тоста не найден — файл не тронут')
            ok = False

    # --- Словари: бэкенд + фронтенд (www4 обязателен, www3 опционален) ---
    pat_ru_title = re.compile(r'"ADD_WEBRADIO_TITLE": "Добавить наименование веб-радио",')
    NEW_RU_TITLE = '"ADD_WEBRADIO_TITLE": "Наименование веб-радио",'

    pat_ru_added = re.compile(r'(^(\s+)"ADDED_TITLE": "Добавлено",)', re.M)
    NEW_RU_ADDED = lambda m: m.group(1) + '\n' + m.group(2) + '"EDITFIX_UPDATED_TITLE": "Изменено",'

    pat_en_added = re.compile(r'(^(\s+)"ADDED_TITLE": "Added",)', re.M)
    NEW_EN_ADDED = lambda m: m.group(1) + '\n' + m.group(2) + '"EDITFIX_UPDATED_TITLE": "Updated",'

    for d in I18N_DIRS:
        ru = d + '/strings_ru.json'
        en = d + '/strings_en.json'
        first = (d == I18N_DIRS[0])  # бэкенд-словарь обязателен, фронтендовые — нет
        ok = edit_file(ru, 'v-editfix2 ru ' + os.path.basename(d), 'EDITFIX_UPDATED_TITLE',
                       [(pat_ru_title, NEW_RU_TITLE), (pat_ru_added, NEW_RU_ADDED)],
                       optional=not first) and ok
        ok = edit_file(en, 'v-editfix2 en ' + os.path.basename(d), 'EDITFIX_UPDATED_TITLE',
                       [(pat_en_added, NEW_EN_ADDED)],
                       optional=not first) and ok

    print('---')
    if ok:
        print('РЕЗЮМЕ: все применимые этапы выполнены. Перезапустите Volumio:')
        print('  sudo systemctl restart volumio')
    else:
        print('РЕЗЮМЕ: часть этапов НЕ применилась — см. ОТКАЗ выше. Файлы не испорчены.')
    return ok


# ---------- Снятие: обратные замены без бэкапа (резервный путь) ----------

ORIG_LOOP = (
    "for (var i in data) {\n"
    "            if (data[i].name == radio_name) {\n"
    "              alreadyExists = true;\n"
    "              data[i].uri = uri;\n"
    "            }\n"
    "          }")

ORIG_LOOP_RE = re.compile(
    r"(\s*)for \(var i in data\) \{\s*"
    r"// v-editfix[^\n]*\n"
    r"\s*// имени станции обновляет запись, а не создаёт дубль\n"
    r"\s*if \(data\[i\]\.name == radio_name\) \{\s*"
    r"alreadyExists = true;\s*"
    r"data\[i\]\.uri = uri;\s*"
    r"\}\s*"
    r"else if \(data\[i\]\.uri == uri\) \{\s*"
    r"alreadyExists = true;\s*"
    r"data\[i\]\.name = radio_name;\s*"
    r"if \(data\[i\]\.title !== undefined\) data\[i\]\.title = radio_name;\s*"
    r"\}\s*"
    r"\}")
loop_repl = lambda m: m.group(1) + ORIG_LOOP

ORIG_TOAST = ("self.commandRouter.pushToastMessage('success', self.commandRouter.getI18nString('WEBRADIO.WEBRADIO') + ' ' + self.commandRouter.getI18nString('PLAYLIST.ADDED_TITLE'), radio_name);")

ORIG_TOAST_RE = re.compile(
    r"(\s*)// v-editfix2[^\n]*\n"
    r"\s*// добавление новой — «Добавлено»\n"
    r"\s*self\.commandRouter\.pushToastMessage\('success', self\.commandRouter\.getI18nString\('WEBRADIO\.WEBRADIO'\) \+ ' ' \+ self\.commandRouter\.getI18nString\(alreadyExists \? 'PLAYLIST\.EDITFIX_UPDATED_TITLE' : 'PLAYLIST\.ADDED_TITLE'\), radio_name\);")
toast_repl = lambda m: m.group(1) + ORIG_TOAST

# ревизии 2.0–2.2: ключ без секции (если встретился отдельно)
PAT_REV2_BACK = re.compile(r"getI18nString\(alreadyExists \? '(?:PLAYLIST\.)?EDITFIX_UPDATED_TITLE' : 'PLAYLIST\.ADDED_TITLE'\)")
REV2_BACK = "getI18nString('PLAYLIST.ADDED_TITLE')"

PAT_RU_ADDED_BACK = re.compile(r'^\s*"EDITFIX_UPDATED_TITLE": "Изменено",\n', re.M)
PAT_RU_TITLE_BACK = re.compile(r'"ADD_WEBRADIO_TITLE": "Наименование веб-радио",')
ORIG_RU_TITLE = '"ADD_WEBRADIO_TITLE": "Добавить наименование веб-радио",'
PAT_EN_ADDED_BACK = re.compile(r'^\s*"EDITFIX_UPDATED_TITLE": "Updated",\n', re.M)


def reverse_file(path, label, jobs, clean_marker, optional=False):
    """Откат без бэкапа: 0 совпадений — уже чисто; 1 — заменяем; >1 — ОТКАЗ."""
    if not os.path.exists(path):
        if optional:
            print('  [%s] файла нет — пропускаю.' % label)
            return True
        print('ОТКАЗ [%s]: файла нет: %s' % (label, path))
        return False
    try:
        src = open(path, encoding='utf-8').read()
    except Exception as e:
        print('ОТКАЗ [%s]: не удалось прочитать: %s' % (label, e))
        return False
    if clean_marker not in src:
        print('  [%s] патч не установлен — делаю нечего.' % label)
        return True
    src2 = src
    for idx, (pat, repl) in enumerate(jobs, 1):
        hits = pat.findall(src2)
        if len(hits) > 1:
            print('ОТКАЗ [%s]: якорь %d найден %d раз(а) — файл не тронут' % (label, idx, len(hits)))
            return False
        if len(hits) == 1:
            src2 = pat.sub(repl, src2, count=1)
    if src2 == src:
        print('  [%s] правок патча не обнаружено — делаю нечего.' % label)
        return True
    if path.endswith('.json'):
        try:
            json.loads(src2)
        except Exception as e:
            print('ОТКАЗ [%s]: результат не является корректным JSON: %s — файл не тронут' % (label, e))
            return False
    open(path, 'w', encoding='utf-8').write(src2)
    print('OK  [%s] откат применён вручную (бэкапа не было).' % label)
    return True


# ---------- Снятие ----------

def remove():
    ok = True
    restored = 0
    manual = 0
    for f in MANAGED:
        optional = (f != PM and f != BACKEND_RU)
        b = f + '.pre-editfix'
        if os.path.exists(f) and os.path.exists(b):
            try:
                shutil.copyfile(b, f)
                restored += 1
                print('OK  [%s] восстановлен из бэкапа (бэкап сохранён).' % f)
            except Exception as e:
                print('ОТКАЗ [%s]: восстановление не удалось: %s' % (f, e))
                ok = False
            continue
        if not os.path.exists(f):
            if optional:
                print('  [%s] файла нет — пропускаю.' % f)
            else:
                print('ОТКАЗ [%s]: файла нет' % f)
                ok = False
            continue
        if f == PM:
            good = reverse_file(f, 'v-editfix pm',
                                [(ORIG_LOOP_RE, loop_repl), (ORIG_TOAST_RE, toast_repl), (PAT_REV2_BACK, REV2_BACK)],
                                'v-editfix', optional=False)
        elif f.endswith('strings_ru.json'):
            good = reverse_file(f, 'ru ' + os.path.basename(os.path.dirname(f)),
                                [(PAT_RU_ADDED_BACK, ''), (PAT_RU_TITLE_BACK, ORIG_RU_TITLE)],
                                'EDITFIX_UPDATED_TITLE', optional=optional)
        else:
            good = reverse_file(f, 'en ' + os.path.basename(os.path.dirname(f)),
                                [(PAT_EN_ADDED_BACK, '')],
                                'EDITFIX_UPDATED_TITLE', optional=optional)
        if good:
            manual += 1
        else:
            ok = False
    print('---')
    if ok:
        print('РЕЗЮМЕ: патч снят (из бэкапа: %d, вручную: %d). Перезапустите Volumio:' % (restored, manual))
        print('  sudo systemctl restart volumio')
    else:
        print('РЕЗЮМЕ: часть файлов восстановить не удалось — см. ОТКАЗ выше.')
    return ok


if '--remove' in sys.argv[1:]:
    sys.exit(0 if remove() else 1)
sys.exit(0 if install() else 1)
