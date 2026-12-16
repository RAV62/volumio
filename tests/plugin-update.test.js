'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const UpdateGuard = require('../plugins/plugin-update/update_guard.js');
const Shared = require('../plugins/plugin-update/index.js');

test('compareVersions: обычные и многокомпонентные версии', function () {
	assert.equal(Shared.compareVersions('2.0.1', '2.0.0'), 1);
	assert.equal(Shared.compareVersions('2.0.0', '2.0.0'), 0);
	assert.equal(Shared.compareVersions('2.0.0', '2.0.1'), -1);
	assert.equal(Shared.compareVersions('v2.0.10.1', '2.0.10'), 1);
});

test('UpdateGuard: валидные JS/JSON проходят, битые отклоняются', function () {
	assert.doesNotThrow(function () {
		UpdateGuard.validateFiles([
			{ file: 'index.js', body: 'module.exports = 1;\n' },
			{ file: 'config.json', body: '{"a":1}' }
		]);
	});
	assert.throws(function () {
		UpdateGuard.validateFiles([{ file: 'index.js', body: 'function ( {' }]);
	});
	assert.throws(function () {
		UpdateGuard.validateFiles([{ file: 'config.json', body: '{bad json' }]);
	});
	assert.throws(function () {
		UpdateGuard.applyFiles('/tmp', [{ file: '../escape.js', body: '1' }]);
	});
});

test('UpdateGuard: запись, .bak и откат', function () {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rfm-guard-'));
	try {
		fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = "old";\n');
		const tx = UpdateGuard.applyFiles(dir, [
			{ file: 'index.js', body: 'module.exports = "new";\n' },
			{ file: 'new.json', body: '{"ok":true}\n' }
		]);
		assert.equal(tx.written, 2);
		assert.match(fs.readFileSync(path.join(dir, 'index.js'), 'utf8'), /new/);
		assert.equal(fs.readFileSync(path.join(dir, 'new.json'), 'utf8'), '{"ok":true}\n');
		assert.ok(fs.existsSync(path.join(dir, 'index.js.bak')));
		tx.rollback();
		assert.match(fs.readFileSync(path.join(dir, 'index.js'), 'utf8'), /old/);
		assert.equal(fs.existsSync(path.join(dir, 'new.json')), false);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
