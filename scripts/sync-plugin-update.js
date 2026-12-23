#!/usr/bin/env node
'use strict';

// Копирует общий модуль обновления из plugins/plugin-update в каждый плагин.
// Volumio устанавливает только папку плагина, поэтому общий код должен лежать
// внутри неё. Запускать перед коммитом/релизом:
//   node scripts/sync-plugin-update.js
// Проверка без записи:
//   node scripts/sync-plugin-update.js --check

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'plugins', 'plugin-update');
const targets = [
	path.join(root, 'plugins', 'radio-for-me', 'plugin-update'),
	path.join(root, 'plugins', 'sberzvuk', 'plugin-update'),
	path.join(root, 'plugins', 'boot-tuner', 'plugin-update'),
	path.join(root, 'plugins', 'bluetooth-audio', 'plugin-update'),
	path.join(root, 'plugins', 'yandex_music', 'plugin-update'),
	path.join(root, 'plugins', 'bookworm-catalog', 'plugin-update')
];
const files = ['index.js', 'update_guard.js', 'README.md'];
const checkOnly = process.argv.indexOf('--check') !== -1;
let failed = false;

for (const target of targets) {
	if (!checkOnly) fs.mkdirSync(target, { recursive: true });
	for (const name of files) {
		const src = path.join(source, name);
		const dst = path.join(target, name);
		if (!fs.existsSync(src)) {
			if (name === 'README.md') continue;
			console.error('missing shared file: ' + src);
			failed = true;
			continue;
		}
		if (checkOnly) {
			let same = false;
			try { same = fs.readFileSync(src).equals(fs.readFileSync(dst)); } catch (e) {}
			if (!same) {
				console.error('out of sync: ' + dst);
				failed = true;
			}
		} else {
			fs.copyFileSync(src, dst);
			console.log('synced ' + path.relative(root, dst));
		}
	}
}
if (failed) process.exit(1);
if (checkOnly) console.log('plugin-update copies are up to date');
