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

test('Автопроверка обновлений: фоновая, повторяется и уведомляет один раз о версии', async function () {
	const notifications = [];
	const warnings = [];
	const updater = Shared.createUpdater({
		repo: 'RAV62/volumio',
		autoCheckInitialDelayMs: 5,
		autoCheckIntervalMs: 20,
		autoCheck: function (cb) {
			cb(null, { updateAvailable: true, remoteVersion: '2.0.0', localVersion: '1.0.0' });
		},
		onUpdateAvailable: function (info) { notifications.push(info.remoteVersion); },
		logger: { info: function () {}, warn: function (text) { warnings.push(text); }, error: function () {} }
	});
	updater.startAutoCheck();
	updater.startAutoCheck();
	await new Promise(function (resolve) { setTimeout(resolve, 65); });
	updater.stopAutoCheck();
	updater.stopAutoCheck();
	assert.deepEqual(notifications, ['2.0.0']);
	assert.deepEqual(warnings, []);
});

test('Автопроверка обновлений: остановка отменяет таймер, а старый ответ не меняет новую проверку', async function () {
	const pending = [];
	let notifications = 0;
	const updater = Shared.createUpdater({
		repo: 'RAV62/volumio',
		autoCheckInitialDelayMs: 5,
		autoCheckIntervalMs: 60000,
		autoCheck: function (cb) { pending.push(cb); },
		onUpdateAvailable: function () { notifications++; }
	});
	updater.startAutoCheck();
	await waitFor(function () { return pending.length === 1; });
	updater.stopAutoCheck();
	updater.startAutoCheck();
	await waitFor(function () { return pending.length === 2; });
	pending[0](null, { updateAvailable: true, remoteVersion: '2.0.0' });
	assert.equal(notifications, 0);
	pending[1](null, { updateAvailable: true, remoteVersion: '2.0.0' });
	assert.equal(notifications, 1);
	pending[1](null, { updateAvailable: true, remoteVersion: '2.0.0' });
	assert.equal(notifications, 1);
	updater.stopAutoCheck();
});

function waitFor(check) {
	return new Promise(function (resolve, reject) {
		const started = Date.now();
		const timer = setInterval(function () {
			if (check()) {
				clearInterval(timer);
				resolve();
			} else if (Date.now() - started > 500) {
				clearInterval(timer);
				reject(new Error('timeout'));
			}
		}, 2);
	});
}
