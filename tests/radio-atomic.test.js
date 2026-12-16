'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadRadio } = require('./helpers/load-radio');
const RadioForMe = loadRadio();
const atomicWriteFileSync = RadioForMe._test.atomicWriteFileSync;

test('Атомарная запись: замена файла и сохранение прав', function () {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rfm-atomic-'));
	const file = path.join(dir, 'config.json');
	try {
		fs.writeFileSync(file, '{"old":true}\n');
		fs.chmodSync(file, 0o640);
		atomicWriteFileSync(file, '{"new":true}\n');
		assert.equal(fs.readFileSync(file, 'utf8'), '{"new":true}\n');
		if (process.platform !== 'win32') {
			assert.equal(fs.statSync(file).mode & 0o777, 0o640);
		}
		const leftovers = fs.readdirSync(dir).filter(function (f) { return f.indexOf('.tmp-') !== -1; });
		assert.deepEqual(leftovers, []);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('Атомарная запись: создание нового файла', function () {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rfm-atomic-'));
	try {
		const file = path.join(dir, 'stations-data.json');
		atomicWriteFileSync(file, '{"stations":[]}\n');
		assert.equal(fs.readFileSync(file, 'utf8'), '{"stations":[]}\n');
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
