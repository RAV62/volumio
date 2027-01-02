#!/usr/bin/env node
'use strict';

// Единственная обязательная проверка Raspberry DSP Studio.
// Запускается из корня репозитория:
//   node scripts/test-dspstudio.js
// CI вызывает именно этот скрипт; новый обязательный тест добавляется в files.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const files = [
	'tests/test_volumio_plugin.js',
	'tests/test_workbench.js',
	'tests/test_workbench_runtime.js',
	'tests/test_workbench_audio.js'
];

const missing = files.filter((file) => !fs.existsSync(path.join(root, file)));
if (missing.length > 0) {
	console.error('DSP Studio: не найдены файлы обязательного набора: ' + missing.join(', '));
	process.exit(1);
}

console.log('DSP Studio: обязательный набор Node.js-проверок (' + files.length + ' файла)');
const result = spawnSync(process.execPath, ['--test', ...files], {
	cwd: root,
	stdio: 'inherit'
});

if (result.error) {
	console.error('DSP Studio: не удалось запустить проверки: ' + result.error.message);
	process.exit(1);
}
if (result.signal) {
	console.error('DSP Studio: проверки прерваны сигналом ' + result.signal);
	process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
