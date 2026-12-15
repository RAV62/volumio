#!/usr/bin/env python3
"""Собирает zip-пакет плагина из клонированного репозитория.
Утилиты zip в Volumio нет — пакет собирает python3.

Запуск из любого места:
    python3 make_zip.py                  # пакет: /home/volumio/radio-for-me.zip
    python3 make_zip.py /путь/имя.zip    # свой путь
Работает и на PC (тогда пакет появится рядом с папкой репозитория).
"""
import os
import sys
import zipfile

src = os.path.dirname(os.path.abspath(__file__))
out = sys.argv[1] if len(sys.argv) > 1 else "/home/volumio/radio-for-me.zip"

with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules")]
        for f in files:
            p = os.path.join(root, f)
            z.write(p, os.path.relpath(p, src))

print("OK:", out)
