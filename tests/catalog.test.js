'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadCatalog } = require('./helpers/load-catalog');

const Catalog = loadCatalog();

function makeCatalog(Ctor) {
	const toasts = [];
	const errors = [];
	const plugin = new (Ctor || Catalog)({
		coreCommand: {
			pushToastMessage: function (type, title, message) {
				toasts.push({ type: type, title: title, message: message });
			},
			broadcastMessage: function () {}
		},
		logger: {
			info: function () {},
			error: function (message) { errors.push(String(message)); }
		}
	});
	return { plugin: plugin, toasts: toasts, errors: errors };
}

function fakeTreeAndPackages(packages, prefix) {
	return async function (url) {
		if (url.indexOf('/git/trees/') !== -1) {
			return {
				json: async function () {
					return {
						truncated: false,
						tree: Object.keys(packages).map(function (name) {
							return { path: (prefix || '') + name + '/package.json', type: 'blob' };
						}).concat([{ path: (prefix || '') + 'a/index.js', type: 'blob' }])
					};
				}
			};
		}
		const match = url.match(/\/([a-z_]+)\/package\.json$/);
		if (!match || !packages[match[1]]) throw new Error('HTTP 500');
		return { json: async function () { return packages[match[1]]; } };
	};
}

test('bookworm-catalog: фильтрует официальные плагины по Bookworm и архитектуре', async function () {
	const { plugin } = makeCatalog();
	plugin._currentArch = function () { return 'armhf'; };
	plugin._fetch = fakeTreeAndPackages({
		a: {
			name: 'a', version: '1.0.0', category: 'music_service',
			volumio_info: { prettyName: 'Alpha', plugin_type: 'music_service', os: ['bookworm'], architectures: ['armhf'] }
		},
		b: {
			name: 'b', version: '1.0.0', category: 'miscellanea',
			volumio_info: { prettyName: 'Beta', plugin_type: 'miscellanea', os: ['bookworm'], architectures: ['amd64'] }
		},
		c: {
			name: 'c', version: '1.0.0', category: 'miscellanea',
			volumio_info: { prettyName: 'Old', plugin_type: 'miscellanea', os: ['buster'], architectures: ['armhf'] }
		}
	});

	const catalog = await plugin._fetchCatalog();
	assert.equal(catalog.sourceId, 'official');
	assert.equal(catalog.plugins.length, 1);
	assert.equal(catalog.plugins[0].name, 'a');
	assert.equal(catalog.plugins[0].prettyName, 'Alpha');
	assert.equal(catalog.plugins[0].dir, 'a');
	assert.equal(catalog.plugins[0].repoDir, 'a');
	assert.equal(catalog.arch, 'armhf');
	const paths = catalog.tree.map(function (e) { return e.path; });
	assert.ok(paths.indexOf('a/index.js') !== -1);
	assert.ok(paths.indexOf('a/package.json') !== -1);
});

test('bookworm-catalog: источник RAV62 читает папку plugins и сохраняет repoDir', async function () {
	const { plugin } = makeCatalog();
	plugin._currentArch = function () { return 'arm64'; };
	plugin._fetch = fakeTreeAndPackages({
		one: {
			name: 'one', version: '2.0.0',
			volumio_info: { prettyName: 'One', plugin_type: 'music_service', os: ['bookworm'], architectures: ['arm64'] }
		},
		two: {
			name: 'two', version: '3.0.0',
			volumio_info: { prettyName: 'Two', plugin_type: 'system_controller', os: ['bookworm'], architectures: ['amd64'] }
		}
	}, 'plugins/');

	const catalog = await plugin._fetchCatalog('rav62');
	assert.equal(catalog.sourceId, 'rav62');
	assert.equal(catalog.repo, 'RAV62/volumio');
	assert.equal(catalog.repoPath, 'plugins');
	assert.equal(catalog.plugins.length, 1);
	assert.equal(catalog.plugins[0].dir, 'one');
	assert.equal(catalog.plugins[0].repoDir, 'plugins/one');
});

test('bookworm-catalog: отсутствие или пустой список architectures означает все архитектуры', async function () {
	const { plugin } = makeCatalog();
	plugin._currentArch = function () { return 'armhf'; };
	plugin._fetch = fakeTreeAndPackages({
		missing: {
			name: 'missing', version: '1.0.0',
			volumio_info: { prettyName: 'Без поля', plugin_type: 'music_service', os: ['bookworm'] }
		},
		empty: {
			name: 'empty', version: '1.0.0',
			volumio_info: { prettyName: 'Пустой список', plugin_type: 'music_service', os: ['bookworm'], architectures: [] }
		},
		foreign: {
			name: 'foreign', version: '1.0.0',
			volumio_info: { prettyName: 'Чужая архитектура', plugin_type: 'music_service', os: ['bookworm'], architectures: ['amd64'] }
		}
	});
	const catalog = await plugin._fetchCatalog();
	assert.deepEqual(catalog.plugins.map(function (p) { return p.name; }).sort(), ['empty', 'missing']);
});

test('bookworm-catalog: UI содержит источник, переключатели установки и обновления без switch для актуальных', function () {
	const { plugin } = makeCatalog();
	plugin._installedVersions = function () {
		return {
			'system_hardware/alpha': '1.0.0',
			'music_service/beta': '1.0.0'
		};
	};
	const catalog = {
		sourceId: 'official',
		arch: 'armhf',
		plugins: [
			{ dir: 'alpha', repoDir: 'alpha', name: 'alpha', prettyName: 'Alpha', version: '1.0.0', category: 'system_hardware', description: 'A' },
			{ dir: 'beta', repoDir: 'beta', name: 'beta', prettyName: 'Beta', version: '2.0.0', category: 'music_service', description: 'B' },
			{ dir: 'gamma', repoDir: 'gamma', name: 'gamma', prettyName: 'Gamma', version: '1.0.0', category: 'miscellanea', description: 'C' }
		]
	};
	const ui = plugin._buildUIConfig(catalog);
	assert.equal(ui.page.label, 'Каталог плагинов');
	assert.equal(ui.sections.length, 3);

	const source = ui.sections[0];
	assert.equal(source.onSave.method, 'saveSource');
	assert.deepEqual(source.content[0].options.map(function (x) { return x.value; }), ['official', 'rav62']);
	assert.equal(source.content[0].value.value, 'official');

	const list = ui.sections[1];
	assert.equal(list.onSave.endpoint, 'system_controller/bookworm-catalog');
	assert.equal(list.onSave.method, 'installSelected');
	assert.equal(list.saveButton.label, 'Установить выбранные');
	assert.equal(list.saveButton.data.length, 2);

	const alpha = list.content.filter(function (x) { return x.label.indexOf('Alpha') !== -1; })[0];
	const beta = list.content.filter(function (x) { return x.label.indexOf('Beta') !== -1; })[0];
	const gamma = list.content.filter(function (x) { return x.label.indexOf('Gamma') !== -1; })[0];
	assert.equal(alpha.type, 'label');
	assert.equal(alpha.label.indexOf('установлен, обновление не нужно') !== -1, true);
	assert.equal(beta.type, 'switch');
	assert.equal(beta.value, false);
	assert.equal(beta.label.indexOf('обновить: 1.0.0 → 2.0.0') !== -1, true);
	assert.equal(gamma.type, 'switch');
	assert.equal(gamma.value, false);
	assert.equal(gamma.label.indexOf('установить') !== -1, true);
	assert.ok(list.saveButton.data.indexOf(beta.id) !== -1);
	assert.ok(list.saveButton.data.indexOf(gamma.id) !== -1);
	assert.ok(list.saveButton.data.indexOf(alpha.id) === -1);

	const update = ui.sections[2];
	assert.equal(update.content.some(function (x) { return x.onClick.method === 'checkForUpdate'; }), true);
	assert.equal(update.content.some(function (x) { return x.onClick.method === 'updateAndRestart'; }), true);
});

test('bookworm-catalog: при всех актуальных версиях кнопки установки нет', function () {
	const { plugin } = makeCatalog();
	plugin._installedVersions = function () { return { 'music_service/beta': '2.0.0' }; };
	const catalog = {
		sourceId: 'official', arch: 'amd64',
		plugins: [{ dir: 'beta', repoDir: 'beta', name: 'beta', prettyName: 'Beta', version: '2.0.0', category: 'music_service' }]
	};
	const list = plugin._buildUIConfig(catalog).sections[1];
	assert.equal(list.onSave, undefined);
	assert.equal(list.saveButton, undefined);
	assert.equal(list.content[0].type, 'label');
});

test('bookworm-catalog: версия сравнивается без отката и без установки актуального', function () {
	const { plugin } = makeCatalog();
	const current = { category: 'music_service', name: 'beta', version: '1.2.3' };
	assert.deepEqual(plugin._pluginAction(current, {}), { type: 'install', localVersion: null });
	assert.equal(plugin._pluginAction(current, { 'music_service/beta': '1.2.3' }), null);
	assert.deepEqual(plugin._pluginAction(current, { 'music_service/beta': '1.2.2' }), { type: 'update', localVersion: '1.2.2' });
	assert.equal(plugin._pluginAction(current, { 'music_service/beta': '1.2.4' }), null);
});

test('bookworm-catalog: installSelected последовательно ставит и обновляет только отмеченные', async function () {
	const { plugin, toasts } = makeCatalog();
	const alpha = { dir: 'alpha', repoDir: 'alpha', name: 'alpha', prettyName: 'Alpha', version: '1.0.0', category: 'system_hardware' };
	const beta = { dir: 'beta', repoDir: 'beta', name: 'beta', prettyName: 'Beta', version: '2.0.0', category: 'music_service' };
	const gamma = { dir: 'gamma', repoDir: 'gamma', name: 'gamma', prettyName: 'Gamma', version: '1.0.0', category: 'miscellanea' };
	const catalog = { sourceId: 'official', arch: 'armhf', plugins: [alpha, beta, gamma] };
	plugin._currentSourceId = function () { return 'official'; };
	plugin._installedVersions = function () { return { 'system_hardware/alpha': '1.0.0', 'music_service/beta': '1.0.0' }; };
	plugin._ensureCatalog = async function () { return catalog; };
	plugin._pushUIConfig = function () {};
	plugin._progressHeartbeatMs = 15;
	const calls = [];
	plugin._installPlugin = async function (dir, sourceId) {
		calls.push({ dir: dir, sourceId: sourceId });
		await new Promise(function (resolve) { setTimeout(resolve, 70); });
		const p = catalog.plugins.filter(function (x) { return x.dir === dir; })[0];
		return { prettyName: p.prettyName, plugin: p, action: dir === 'beta' ? 'update' : 'install' };
	};
	let restartCalls = 0;
	plugin._scheduleRestart = function (delay) { restartCalls++; assert.equal(delay, 5000); };
	const switches = {};
	plugin._actionsForCatalog(catalog, plugin._installedVersions()).forEach(function (item) {
		switches[item.id] = item.plugin.dir === 'alpha' ? true : (item.plugin.dir === 'beta' || item.plugin.dir === 'gamma');
	});
	switches.notAValidField = true;

	await plugin.installSelected(switches);
	assert.equal(plugin._installing, true);
	await plugin._installQueue;
	assert.equal(plugin._installing, false);
	assert.deepEqual(calls, [{ dir: 'beta', sourceId: 'official' }, { dir: 'gamma', sourceId: 'official' }]);
	assert.equal(restartCalls, 1);
	const progress = toasts.filter(function (t) {
		return t.type === 'info' && t.message.indexOf('Устанавливаю или обновляю выбранные плагины') === 0;
	});
	assert.ok(progress.length >= 3, 'прогресс должен продлеваться, пока идут операции');
	assert.equal(progress.length, toasts.length - 1, 'кроме прогресса должен быть только один итоговый тост');
	const finalToast = toasts[toasts.length - 1];
	assert.equal(finalToast.type, 'success');
	assert.equal(finalToast.message.indexOf('Готово: 2') === 0, true);
	assert.equal(finalToast.message.indexOf('перезапустится через 5 с') !== -1, true);
	assert.equal(toasts.some(function (t) { return t.message.indexOf('Обновлён:') !== -1 || t.message.indexOf('Установлен:') !== -1; }), false);
	const countAtFinish = toasts.length;
	await new Promise(function (resolve) { setTimeout(resolve, 60); });
	assert.equal(toasts.length, countAtFinish, 'сердцебиение должно останавливаться после операции');
});

test('bookworm-catalog: ошибка одного плагина не создаёт отдельный тост, очередь продолжается', async function () {
	const { plugin, toasts } = makeCatalog();
	const alpha = { dir: 'alpha', repoDir: 'alpha', name: 'alpha', prettyName: 'Alpha', version: '1.0.0', category: 'music_service' };
	const beta = { dir: 'beta', repoDir: 'beta', name: 'beta', prettyName: 'Beta', version: '1.0.0', category: 'music_service' };
	const catalog = { sourceId: 'rav62', arch: 'armhf', plugins: [alpha, beta] };
	plugin._ensureCatalog = async function () { return catalog; };
	plugin._installedVersions = function () { return {}; };
	plugin._pushUIConfig = function () {};
	plugin._progressHeartbeatMs = 15;
	const calls = [];
	plugin._installPlugin = async function (dir) {
		calls.push(dir);
		await new Promise(function (resolve) { setTimeout(resolve, 65); });
		if (dir === 'alpha') throw new Error('сломанный архив');
		return { prettyName: 'Beta', plugin: beta, action: 'install' };
	};
	let restarts = 0;
	plugin._scheduleRestart = function () { restarts++; };
	const data = {};
	plugin._actionsForCatalog(catalog, {}).forEach(function (item) { data[item.id] = true; });
	await plugin.installSelected(data);
	await plugin._installQueue;
	assert.deepEqual(calls, ['alpha', 'beta']);
	assert.equal(restarts, 1);
	const finals = toasts.filter(function (t) { return t.message.indexOf('Готово:') === 0; });
	assert.equal(finals.length, 1);
	assert.equal(finals[0].type, 'warning');
	assert.ok(finals[0].message.indexOf('Не удалось: 1') !== -1);
	assert.equal(toasts.some(function (t) { return t.type === 'error' || t.type === 'warning' && t !== finals[0]; }), false);
	assert.equal(toasts.some(function (t) { return t.message.indexOf('сломанный архив') !== -1; }), false);
});

test('bookworm-catalog: фоновая проверка обновлений подключена к уведомлению и статусу', function () {
	const updaterPath = require.resolve('../plugins/bookworm-catalog/plugin-update');
	const updater = require(updaterPath);
	const original = updater.createUpdater;
	let options;
	try {
		updater.createUpdater = function (opts) {
			options = opts;
			return { startAutoCheck: function () {}, stopAutoCheck: function () {} };
		};
		const FreshCatalog = loadCatalog();
		const { plugin, toasts } = makeCatalog(FreshCatalog);
		assert.equal(typeof options.onUpdateAvailable, 'function');
		let pushed = 0;
		plugin._pushUIConfig = function () { pushed++; };
		options.onUpdateAvailable({ localVersion: '0.2.1', remoteVersion: '0.2.2', updateAvailable: true });
		assert.equal(plugin._updateInfo.remoteVersion, '0.2.2');
		assert.equal(pushed, 1);
		assert.equal(toasts.length, 1);
		assert.equal(toasts[0].type, 'success');
		assert.ok(toasts[0].message.indexOf('0.2.1 → 0.2.2') !== -1);
	} finally {
		updater.createUpdater = original;
		loadCatalog();
	}
});

test('bookworm-catalog: installSelected без выбранных плагинов ничего не запускает', async function () {
	const { plugin, toasts } = makeCatalog();
	plugin._installedVersions = function () { return {}; };
	plugin._ensureCatalog = async function () { return { sourceId: 'official', plugins: [] }; };
	plugin._pushUIConfig = function () {};
	let installed = 0;
	let restarted = 0;
	plugin._installPlugin = async function () { installed++; };
	plugin._scheduleRestart = function () { restarted++; };
	await plugin.installSelected({});
	await plugin._installQueue;
	assert.equal(installed, 0);
	assert.equal(restarted, 0);
	assert.equal(plugin._installing, false);
	assert.equal(toasts.some(function (t) { return t.type === 'error' && t.message.indexOf('Отметьте') !== -1; }), true);
});

test('bookworm-catalog: _runInstall вызывает plugin update для обновления и plugin install для нового', async function () {
	const originalSpawn = childProcess.spawn;
	const spawned = [];
	childProcess.spawn = function (command, args, options) {
		const cp = new EventEmitter();
		cp.stdout = new PassThrough();
		cp.stderr = new PassThrough();
		cp.stdin = new PassThrough();
		cp.kill = function () {};
		spawned.push({ command: command, args: args, options: options });
		process.nextTick(function () {
			cp.stdout.emit('data', Buffer.from('OK\n'));
			cp.emit('close', 0);
		});
		return cp;
	};
	try {
		const { plugin } = makeCatalog();
		const updated = await plugin._runInstall('C:\\tmp\\beta', 'update');
		assert.equal(updated.log.indexOf('OK') !== -1, true);
		await plugin._runInstall('C:\\tmp\\gamma', 'install');
		assert.deepEqual(spawned[0].args, ['plugin', 'update']);
		assert.deepEqual(spawned[1].args, ['plugin', 'install']);
		assert.equal(spawned[0].options.cwd, 'C:\\tmp\\beta');
	} finally {
		childProcess.spawn = originalSpawn;
	}
});

test('bookworm-catalog: _runInstall завершает зависший plugin update после Progress: 100', async function () {
	const originalSpawn = childProcess.spawn;
	let fakeChild;
	let kills = 0;
	childProcess.spawn = function () {
		fakeChild = new EventEmitter();
		fakeChild.stdout = new PassThrough();
		fakeChild.stderr = new PassThrough();
		fakeChild.stdin = new PassThrough();
		fakeChild.kill = function () { kills++; };
		process.nextTick(function () {
			// Русская локаль: помощник не узнаёт английскую строку успеха
			// и остаётся висеть, хотя обновление уже завершено.
			fakeChild.stdout.emit('data', Buffer.from('Progress: 99\nStatus :Проверка\nProgress: 100\nStatus :Плагин успешно обновлён\n'));
		});
		return fakeChild;
	};
	try {
		const { plugin } = makeCatalog();
		plugin._installCompleteGraceMs = 25;
		const result = await plugin._runInstall('C:\\tmp\\beta', 'update');
		assert.equal(result.log.indexOf('Плагин успешно обновлён') !== -1, true);
		assert.equal(kills, 1, 'зависший помощник должен быть закрыт после паузы');
	} finally {
		childProcess.spawn = originalSpawn;
	}
});

test('bookworm-catalog: saveSource сохраняет источник и удаляет старый selected', async function () {
	const { plugin, toasts } = makeCatalog();
	let config = { source: 'official', selected: 'beta' };
	plugin._readConfig = function () { return Object.assign({}, config); };
	plugin._writeConfig = function (next) { config = next; };
	plugin._pushUIConfig = function () {};
	await plugin.saveSource({ catalog_source: { value: 'rav62' } });
	assert.equal(config.source, 'rav62');
	assert.equal(config.selected, undefined);
	assert.equal(toasts.some(function (t) { return t.message.indexOf('RAV62') !== -1; }), true);
	assert.deepEqual(await plugin.saveSource({ catalog_source: 'unknown' }), {});
	assert.equal(config.source, 'rav62');
});

test('bookworm-catalog: кэш и запросы каталога раздельны для двух источников', async function () {
	const { plugin } = makeCatalog();
	let current = 'official';
	let calls = [];
	plugin._readConfig = function () { return { source: current }; };
	plugin._readCache = function () { return null; };
	plugin._writeCache = function () {};
	plugin._fetchCatalog = async function (id) {
		calls.push(id);
		return { sourceId: id, plugins: [], tree: [] };
	};
	const [a, b] = await Promise.all([plugin._ensureCatalog(false, 'official'), plugin._ensureCatalog(false, 'official')]);
	assert.equal(a.sourceId, 'official');
	assert.equal(b.sourceId, 'official');
	assert.deepEqual(calls, ['official']);
	await plugin._ensureCatalog(false, 'rav62');
	assert.deepEqual(calls, ['official', 'rav62']);
	await plugin._ensureCatalog(false, 'official');
	assert.deepEqual(calls, ['official', 'rav62']);
	await plugin._ensureCatalog(true, 'official');
	assert.deepEqual(calls, ['official', 'rav62', 'official']);
});

test('bookworm-catalog: свежий кэш не блокирует принудительное обновление', async function () {
	const { plugin } = makeCatalog();
	let calls = 0;
	const cached = { sourceId: 'rav62', fetchedAt: Date.now(), plugins: [{ name: 'old', version: '1.0.0' }], tree: [] };
	plugin._readConfig = function () { return { source: 'rav62' }; };
	plugin._readCache = function () { return cached; };
	plugin._writeCache = function () {};
	plugin._fetchCatalog = async function (id) {
		calls++;
		return { sourceId: id, fetchedAt: Date.now(), plugins: [{ name: 'new', version: '2.0.0' }], tree: [] };
	};
	const first = await plugin._ensureCatalog(false);
	assert.equal(first.plugins[0].version, '1.0.0');
	assert.deepEqual(Object.keys(plugin._catalogPromises), []);
	const second = await plugin._ensureCatalog(true);
	assert.equal(calls, 1);
	assert.equal(second.plugins[0].version, '2.0.0');
	assert.deepEqual(Object.keys(plugin._catalogPromises), []);
});

test('bookworm-catalog: встроенное обновление показывает статус и запускает обновление с перезапуском', async function () {
	const { plugin, toasts } = makeCatalog();
	let config = { source: 'rav62' };
	plugin._readConfig = function () { return Object.assign({}, config); };
	plugin._writeConfig = function (next) { config = next; };
	plugin._pushUIConfig = function () {};
	plugin._updater = {
		checkForUpdate: function (cb) { cb(null, { localVersion: '0.1.0', remoteVersion: '0.2.0', updateAvailable: true }); },
		update: function (cb) { cb(null, { updated: true, version: '0.2.0', restartScheduled: true }); }
	};
	await plugin.checkForUpdate();
	assert.equal(toasts.some(function (t) { return t.message.indexOf('0.1.0 → 0.2.0') !== -1; }), true);
	await plugin.updateAndRestart();
	assert.equal(toasts.some(function (t) { return t.message.indexOf('Каталог обновлён до 0.2.0') !== -1; }), true);
});

test('bookworm-catalog: ошибка сети без кэша показывается в UI, источник остаётся доступным', function () {
	const { plugin } = makeCatalog();
	plugin._readConfig = function () { return { source: 'rav62' }; };
	const ui = plugin._errorUIConfig('нет связи');
	assert.equal(ui.sections.length, 3);
	assert.equal(ui.sections[0].content[0].value.value, 'rav62');
	const err = ui.sections[1];
	assert.equal(err.description.indexOf('нет связи') !== -1, true);
	assert.equal(err.content[0].onClick.method, 'refreshCatalog');
});

test('bookworm-catalog: реальные метаданные Raspberry DSP Studio находятся в RAV62 для armhf', async function () {
	const { plugin } = makeCatalog();
	plugin._currentArch = function () { return 'armhf'; };
	plugin._installedVersions = function () { return {}; };
	const dspPkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../plugins/dspstudio/package.json'), 'utf8'));
	plugin._fetch = fakeTreeAndPackages({ dspstudio: dspPkg }, 'plugins/');
	const catalog = await plugin._fetchCatalog('rav62');
	assert.equal(catalog.plugins.length, 1);
	const dsp = catalog.plugins[0];
	assert.equal(dsp.name, 'dspstudio');
	assert.equal(dsp.repoDir, 'plugins/dspstudio');
	assert.equal(dsp.category, 'audio_interface');
	assert.equal(dsp.prettyName, 'Raspberry DSP Studio');
	const list = plugin._buildUIConfig(catalog).sections[1];
	const item = list.content.find(function (x) { return x.type === 'switch'; });
	assert.equal(item.label, '[Аудиоинтерфейсы] Raspberry DSP Studio ' + dspPkg.version + ' — установить');
	assert.ok(list.saveButton.data.indexOf(item.id) !== -1);

	plugin._currentArch = function () { return 'amd64'; };
	const otherArch = await plugin._fetchCatalog('rav62');
	assert.equal(otherArch.plugins.length, 0);
});

test('bookworm-catalog: старый кэш без версии формата не скрывает новые плагины', function () {
	const { plugin } = makeCatalog();
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-cache-'));
	try {
		const file = path.join(dir, 'cache.json');
		const entry = { sourceId: 'rav62', fetchedAt: Date.now(), plugins: [], tree: [] };
		plugin._cacheFile = function () { return file; };
		fs.writeFileSync(file, JSON.stringify(entry), 'utf8');
		assert.equal(plugin._readCache('rav62'), null);
		entry.schemaVersion = 2;
		fs.writeFileSync(file, JSON.stringify(entry), 'utf8');
		assert.equal(plugin._readCache('rav62').schemaVersion, 2);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
