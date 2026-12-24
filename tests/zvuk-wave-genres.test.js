'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const WG = require(path.resolve(__dirname, '../plugins/sberzvuk/wave_genres.js'));
const ui = require(path.resolve(__dirname, '../plugins/sberzvuk/UIConfig.json'));

test('ZVUK жанры: полный каталог из 133 точных жанров, без повторов и широких слагов', function () {
	assert.equal(WG.FAMILIES.length, 7);
	const all = WG.all();
	assert.equal(all.length, 133);
	assert.equal(new Set(all.map(function (g) { return g.name; })).size, 133);
	for (const g of all) {
		assert.match(g.type, /^LVL[123]$/);
		assert.ok(g.label && !g.label.startsWith('item_fragment_'), g.name + ' имеет человеческое название');
	}
	assert.deepEqual(WG.FAMILIES.map(function (f) { return f.id; }), ['rock', 'electronic', 'pop', 'urban', 'jazz', 'world', 'calm']);
	assert.deepEqual(WG.find('world', 'chanson'), {name: 'chanson', label: 'Русский шансон', type: 'LVL2'});
	assert.equal(WG.find('jazz', 'jazz').type, 'LVL1');
	assert.equal(WG.find('world', 'latin').type, 'LVL1');
	assert.equal(WG.find('world', 'classical'), null);
});

test('ZVUK жанры: selects в форме соответствуют каталогу и шлют канонические name/type', function () {
	const wave = ui.sections.find(function (s) { return s.id === 'section_wave'; });
	const fields = wave.content.filter(function (x) { return x.id.indexOf('wave_f_') === 0; });
	assert.equal(fields.length, 7);
	for (const f of WG.FAMILIES) {
		const field = fields.find(function (x) { return x.id === 'wave_f_' + f.id; });
		assert.ok(field, f.id);
		assert.equal(field.type, 'select');
		assert.equal(field.value.value, '');
		assert.deepEqual(field.options.map(function (o) { return o.value; }), [''].concat(f.genres.map(function (g) { return g.name; })));
		assert.deepEqual(field.options.map(function (o) { return o.label; }), ['Не выбирать'].concat(f.genres.map(function (g) { return g.label; })));
		assert.ok(wave.saveButton.data.includes('wave_f_' + f.id));
	}
	assert.ok(wave.content.some(function (x) { return x.id === 'wave_fine_catalog_hint'; }));
	assert.ok(ui.sections.find(function (s) { return s.id === 'section_account'; }).content.some(function (x) { return x.id === 'explicit_filter'; }));
});
