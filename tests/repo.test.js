'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function readJson(rel) {
	return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
}

test('JSON-файлы плагинов корректны', function () {
	[
		'plugins/radio-for-me/package.json',
		'plugins/radio-for-me/manifest.json',
		'plugins/radio-for-me/config.json',
		'plugins/radio-for-me/UIConfig.json',
		'plugins/sberzvuk/package.json',
		'plugins/sberzvuk/config.json',
		'plugins/sberzvuk/UIConfig.json',
		'plugins/yandex_music/package.json',
		'plugins/yandex_music/config.json',
		'plugins/yandex_music/UIConfig.json',
		'plugins/yandex_music/i18n/strings_en.json',
		'plugins/yandex_music/i18n/strings_ru.json',
		'plugins/bookworm-catalog/package.json',
		'plugins/bookworm-catalog/config.json',
		'plugins/bluetooth-audio/package.json',
		'plugins/bluetooth-audio/config.json'
	].forEach(function (rel) {
		assert.doesNotThrow(function () { readJson(rel); }, rel);
	});
});

test('radio-for-me: версии package/manifest/index/README согласованы', function () {
	const pkg = readJson('plugins/radio-for-me/package.json');
	const manifest = readJson('plugins/radio-for-me/manifest.json');
	const index = fs.readFileSync(path.join(root, 'plugins/radio-for-me/index.js'), 'utf8');
	const readme = fs.readFileSync(path.join(root, 'plugins/radio-for-me/README.md'), 'utf8');
	assert.equal(manifest.version, pkg.version);
	assert.ok(index.indexOf("const PLUGIN_VERSION = 'v" + pkg.version + "';") !== -1);
	assert.ok(readme.indexOf('Версия: v' + pkg.version) !== -1);
});

test('sberzvuk: версии package/README/CHANGELOG согласованы', function () {
	const pkg = readJson('plugins/sberzvuk/package.json');
	const readme = fs.readFileSync(path.join(root, 'plugins/sberzvuk/README.md'), 'utf8');
	const changelog = fs.readFileSync(path.join(root, 'plugins/sberzvuk/CHANGELOG.md'), 'utf8');
	const index = fs.readFileSync(path.join(root, 'plugins/sberzvuk/index.js'), 'utf8');
	assert.ok(readme.indexOf('Стабильная версия: v' + pkg.version) !== -1);
	assert.ok(changelog.indexOf('## ' + pkg.version) !== -1);
	assert.equal(index.indexOf("id: 'cleanupFiles'"), -1);
	assert.equal(index.indexOf('Zvuk.prototype.cleanupUnusedFiles'), -1);
});

test('yandex_music: форк и версии package/README/CHANGELOG согласованы', function () {
	const pkg = readJson('plugins/yandex_music/package.json');
	const readme = fs.readFileSync(path.join(root, 'plugins/yandex_music/README.md'), 'utf8');
	const changelog = fs.readFileSync(path.join(root, 'plugins/yandex_music/CHANGELOG.md'), 'utf8');
	assert.ok(readme.indexOf('Стабильная версия: v' + pkg.version) !== -1);
	assert.ok(changelog.indexOf('## ' + pkg.version) !== -1);
	assert.match(pkg.author, /Chaa/);
	assert.match(readme, /achechulin\/volumio-plugins-sources\/tree\/master\/yandex_music/);
	assert.match(readme, /чужой проект/);
});

test('bookworm-catalog: версии package/README/CHANGELOG согласованы', function () {
	const pkg = readJson('plugins/bookworm-catalog/package.json');
	const readme = fs.readFileSync(path.join(root, 'plugins/bookworm-catalog/README.md'), 'utf8');
	const changelog = fs.readFileSync(path.join(root, 'plugins/bookworm-catalog/CHANGELOG.md'), 'utf8');
	assert.ok(readme.indexOf('Версия: v' + pkg.version) !== -1);
	assert.ok(changelog.indexOf('## ' + pkg.version) !== -1);
});

test('Копии plugin-update внутри плагинов синхронизированы', function () {
	const source = path.join(root, 'plugins/plugin-update');
	const copies = [
		path.join(root, 'plugins/radio-for-me/plugin-update'),
		path.join(root, 'plugins/sberzvuk/plugin-update'),
		path.join(root, 'plugins/yandex_music/plugin-update'),
		path.join(root, 'plugins/bluetooth-audio/plugin-update'),
		path.join(root, 'plugins/bookworm-catalog/plugin-update')
	];
	['index.js', 'update_guard.js', 'README.md'].forEach(function (name) {
		const src = fs.readFileSync(path.join(source, name));
		copies.forEach(function (dir) {
			assert.deepEqual(fs.readFileSync(path.join(dir, name)), src, path.join(dir, name));
		});
	});
	assert.ok(fs.existsSync(path.join(root, 'plugins/radio-for-me/plugin-update/index.js')));
	assert.ok(fs.existsSync(path.join(root, 'plugins/sberzvuk/plugin-update/index.js')));
	assert.ok(fs.existsSync(path.join(root, 'plugins/yandex_music/plugin-update/index.js')));
	assert.ok(fs.existsSync(path.join(root, 'plugins/bookworm-catalog/plugin-update/index.js')));
});
