#!/usr/bin/env python3
# Сборка пакета плагина radio-for-me для volumio plugin install.
# Использование: python3 make_zip.py [выходной.zip]
import os, sys, zipfile

here = os.path.dirname(os.path.abspath(__file__))
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(here), 'radio-for-me.zip')
EXCLUDE_DIRS = {'.git', 'node_modules'}
EXCLUDE_EXT = ('.bak', '.tmp', '.zip')

with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for dirpath, dirnames, filenames in os.walk(here):
        dirnames[:] = [d for d in dirnames if d not in EXCLUDE_DIRS]
        for fn in sorted(filenames):
            if fn.endswith(EXCLUDE_EXT) or fn == os.path.basename(out):
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, here).replace(os.sep, '/')
            mode = 0o755 if fn in ('install.sh', 'make_zip.py') else 0o644
            zi = zipfile.ZipInfo(rel)
            zi.external_attr = (0o100000 | mode) << 16
            zi.compress_type = zipfile.ZIP_DEFLATED
            with open(full, 'rb') as f:
                z.writestr(zi, f.read())
print('OK:', out)
