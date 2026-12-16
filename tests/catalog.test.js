'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCatalog } = require('./helpers/load-catalog');

const Catalog = loadCatalog();

function makeCatalog() {
	return new Catalog({
		coreCommand: { pushToastMessage: function () {} },
		logger: { info: function () {}, error: function () {} }
	});
}

test('bookworm-catalog: фильтрует плагины по Bookworm и архитектуре', async function () {
	const plugin = makeCatalog();
	plugin._currentArch = function () { return 'armhf'; };
	plugin._fetch = async function (url) {
		if (url.indexOf('/git/trees/') !== -1) {
			return { json: async function () {
				return {
					truncated: false,
					tree: [
						{ path: 'a/package.json', type: 'blob' },
						{ path: 'a/index.js', type: 'blob' },
						{ path: 'b/package.json', type: 'blob' },
						{ path: 'c/package.json', type: 'blob' },
						{ path: 'd/package.json', type: 'blob' }
					]
				};
			} };
		}
		const packages = {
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
		};
		const match = url.match(/\/([a-z]+)\/package\.json$/);
		if (!match || !packages[match[1]]) throw new Error('HTTP 500');
		return { json: async function () { return packages[match[1]]; } };
	};

	const catalog = await plugin._fetchCatalog();
	assert.equal(catalog.plugins.length, 1);
	assert.equal(catalog.plugins[0].name, 'a');
	assert.equal(catalog.plugins[0].prettyName, 'Alpha');
	assert.equal(catalog.arch, 'armhf');
	const paths = catalog.tree.map(function (e) { return e.path; });
	assert.ok(paths.indexOf('a/index.js') !== -1);
	assert.ok(paths.indexOf('a/package.json') !== -1);
});

test('bookworm-catalog: UI-конфиг содержит список, кнопку и выбранный плагин', function () {
	const plugin = makeCatalog();
	plugin._installed = function () { return { 'system_hardware/alpha': true }; };
	plugin._readConfig = function () { return { selected: 'beta' }; };
	const catalog = {
		arch: 'armhf',
		plugins: [
			{ dir: 'alpha', name: 'alpha', prettyName: 'Alpha', version: '1.0.0', category: 'system_hardware' },
			{ dir: 'beta', name: 'beta', prettyName: 'Beta', version: '2.0.0', category: 'music_service' }
		]
	};
	const ui = plugin._buildUIConfig(catalog);
	assert.equal(ui.page.label, 'Каталог плагинов');
	const section = ui.sections[0];
	assert.equal(section.onSave.endpoint, 'system_controller/bookworm-catalog');
	assert.equal(section.saveButton.label, 'Установить');
	const select = section.content.filter(function (x) { return x.id === 'plugin'; })[0];
	assert.equal(select.options.length, 2);
	assert.equal(select.options[0].label.indexOf('установлен') !== -1, true);
	assert.equal(select.value.value, 'beta');
	assert.equal(section.content.some(function (x) { return x.id === 'refreshCatalog'; }), true);
});
