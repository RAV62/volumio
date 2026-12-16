#!/usr/bin/env bash
# radio-for-me: post-uninstall cleanup for the stock Volumio plugin installer.
# User settings and the /data/rfm-mirror copy are intentionally preserved.
set -u

python3 - <<'EOF'
import json
import os

plugins_json = "/data/configuration/plugins.json"
plugin_id = "radio-for-me"

if os.path.isfile(plugins_json):
    try:
        with open(plugins_json, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}

    section = data.get("music_service") if isinstance(data, dict) else None
    if isinstance(section, dict) and plugin_id in section:
        del section[plugin_id]
        try:
            with open(plugins_json, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=4, ensure_ascii=False)
            print("plugins.json cleaned")
        except OSError as e:
            print("plugins.json cleanup failed: %s" % e)
EOF

echo "radio-for-me plugin uninstalled"
echo "pluginuninstallend"
exit 0
