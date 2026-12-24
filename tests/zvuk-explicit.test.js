'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

function loadZvuk() {
	const fakeKew = {
		defer: function () {
			let resolve; let reject;
			const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
			return {promise: promise, resolve: resolve, reject: reject};
		},
		resolve: function (v) { return Promise.resolve(v); },
		reject: function (e) { return Promise.reject(e); },
		all: function (list) { return Promise.all(list); }
	};
	const original = Module._load;
	Module._load = function (request) {
		if (request === 'kew') return fakeKew;
		if (request === 'v-conf') return function () {};
		return original.apply(this, arguments);
	};
	try {
		const target = path.resolve(__dirname, '../plugins/sberzvuk/index.js');
		delete require.cache[require.resolve(target)];
		return require(target);
	} finally {
		Module._load = original;
	}
}

const Zvuk = loadZvuk();
// В test-заглушке kew используется нативный Promise; kew дополнительно умеет .fail().
Promise.prototype.fail = Promise.prototype.catch;

function makePlugin(values) {
	const plugin = Object.create(Zvuk.prototype);
	plugin.logger = {info: function () {}, warn: function () {}, error: function () {}};
	plugin.config = {
		get: function (key) { return values[key]; },
		set: function (key, value) { values[key] = value; }
	};
	plugin._bookMeta = {};
	plugin._waveSeen = {};
	return plugin;
}

function track(id, explicit, title) {
	return {
		id: id,
		title: title || (explicit ? 'Dirty ' + id : 'Clean ' + id),
		explicit: explicit === true,
		duration: 120,
		artists: [{title: 'Artist'}],
		release: {title: 'Album'}
	};
}

function gqlFor(rows) {
	return function (query, action, vars) {
		if (action === 'getTracks') {
			return Promise.resolve({getTracks: rows.filter(function (t) { return vars.ids.indexOf(String(t.id)) >= 0; })});
		}
		if (action === 'getPersonalWave') { return Promise.resolve({personalWaveContent: vars.__rows || []}); }
		throw new Error('unexpected GraphQL action ' + action);
	};
}

test('ZVUK explicit: значение по умолчанию all, старые/неизвестные значения безопасны', function () {
	const p = makePlugin({});
	assert.equal(p._explicitFilter(), 'all');
	assert.equal(p._explicitFilter.call(makePlugin({explicit_filter: 'exclude'})), 'exclude');
	assert.equal(p._explicitFilter.call(makePlugin({explicit_filter: 'only'})), 'only');
	assert.equal(p._explicitFilter.call(makePlugin({explicit_filter: 'bogus'})), 'all');
});

test('ZVUK explicit: [E] в метаданных и три режима фильтра музыкальных списков', async function () {
	const rows = [track(1, false), track(2, true), track(3, false)];
	const p = makePlugin({explicit_filter: 'all'});
	p._gql = gqlFor(rows);

	let items = await p._getTracksMeta(['1', '2', '3']);
	assert.equal(items.length, 3);
	assert.equal(items[1].title, 'Dirty 2 [E]');
	assert.equal(items[1].name, 'Dirty 2 [E]');
	assert.equal(items[1].explicit, true);
	assert.equal(items[0].explicit, false);
	assert.equal(items[0].title, 'Clean 1');

	p.config.set('explicit_filter', 'exclude');
	items = await p._getTracksMeta(['1', '2', '3']);
	assert.deepEqual(items.map(function (x) { return x.title; }), ['Clean 1', 'Clean 3']);

	p.config.set('explicit_filter', 'only');
	items = await p._getTracksMeta(['1', '2', '3']);
	assert.deepEqual(items.map(function (x) { return x.title; }), ['Dirty 2 [E]']);

	// Прямой запуск по uri/уже играющего трека не блокируется даже при exclude/only.
	p.config.set('explicit_filter', 'exclude');
	items = await p._getTracksMeta(['2'], {ignoreExplicitFilter: true});
	assert.deepEqual(items.map(function (x) { return x.title; }), ['Dirty 2 [E]']);
	p.config.set('explicit_filter', 'only');
	items = await p._getTracksMeta(['1'], {ignoreExplicitFilter: true});
	assert.deepEqual(items.map(function (x) { return x.title; }), ['Clean 1']);
});

test('ZVUK explicit: _gridItem помечает E и скрывает неподходящие треки, папки не трогает', function () {
	const p = makePlugin({explicit_filter: 'all'});
	const grid = {tracks: {'11': track(11, true, 'Grid dirty'), '12': track(12, false, 'Grid clean')}};
	const row = function (id) { return {type: 'track', id: id}; };
	let item = p._gridItem(grid, row(11), {}, false);
	assert.equal(item.title, 'Grid dirty [E]');
	assert.equal(item.explicit, true);
	p.config.set('explicit_filter', 'exclude');
	assert.equal(p._gridItem(grid, row(11), {}, false), null);
	assert.equal(p._gridItem(grid, row(12), {}, false).title, 'Grid clean');
	p.config.set('explicit_filter', 'only');
	assert.equal(p._gridItem(grid, row(12), {}, false), null);
	assert.equal(p._gridItem(grid, row(11), {}, false).explicit, true);
});

test('ZVUK explicit: поиск применяет тот же режим к результатам-трекам', async function () {
	const p = makePlugin({explicit_filter: 'exclude'});
	p._getLikedSets = function () { return Promise.resolve({}); };
	p._rememberMeta = function () {};
	p._gql = function (query, action) {
		assert.equal(action, 'search');
		return Promise.resolve({search: {
			tracks: {items: [track(1, false), track(2, true, 'Search dirty')]},
			artists: {items: []}, releases: {items: []}, playlists: {items: []}, podcasts: {items: []}, books: {items: []}
		}});
	};
	let sections = await p.search({value: 'test'});
	let list = sections.find(function (s) { return s.title === 'Треки'; });
	assert.deepEqual(list.items.map(function (x) { return x.title; }), ['Clean 1']);
	p.config.set('explicit_filter', 'only');
	sections = await p.search({value: 'test'});
	list = sections.find(function (s) { return s.title === 'Треки'; });
	assert.deepEqual(list.items.map(function (x) { return x.title; }), ['Search dirty [E]']);
	assert.equal(list.items[0].explicit, true);
});

test('ZVUK wave: точные жанры заменяют широкие и уходят как name/type каталога', function () {
	const p = makePlugin({});
	const broadNames = Object.keys(require(path.resolve(__dirname, '../plugins/sberzvuk/config.json')))
		.filter(function (key) { return key.indexOf('wave_g_') === 0; })
		.map(function (key) { return key.slice(7); });
	const broad = {};
	broadNames.forEach(function (name) { broad[name] = name === 'rock'; });
	let sd = {active: 0, streams: [{
		name: 'Вечер', langvocal: 'russian', popular: '1', mood: 'fun', energy: 'calm',
		genres: broad, fineGenres: {world: 'chanson', jazz: 'bogus'}
	}]};
	p._streamsLoad = function () { return sd; };
	let opts = p._getWaveOptions(0);
	assert.deepEqual(opts.genre, [{name: 'chanson', type: 'LVL2'}]);
	assert.equal(opts.language, 'russian');
	assert.equal(opts.popular, 1);
	assert.equal(opts.mood, 'energy:0,fun:1');
	assert.equal(opts.vocal, 1);

	sd.streams[0].fineGenres = {};
	opts = p._getWaveOptions(0);
	assert.deepEqual(opts.genre, [{name: 'rock', type: 'LVL1'}], 'без точного выбора работает прежний широкий фильтр');
});

test('ZVUK wave explicit: exclude просит запас 50, отбрасывает E до памяти и добирает порцию', async function () {
	const rows = [track(1, false), track(2, true), track(3, false), track(4, true), track(5, false), track(6, false)];
	const p = makePlugin({explicit_filter: 'exclude'});
	const calls = [];
	const pages = [[rows[0], rows[1], rows[2]], [rows[0], rows[1], rows[2], rows[3], rows[4]]];
	p._gql = gqlFor(rows);
	const base = p._gql;
	p._gql = function (query, action, vars) {
		if (action === 'getPersonalWave') {
			calls.push(vars);
			if (!pages.length) throw new Error('лишний запрос personalWave');
			return Promise.resolve({personalWaveContent: pages.shift()});
		}
		return base(query, action, vars);
	};
	const items = await p._getPersonalWave(3, 0);
	assert.deepEqual(items.map(function (x) { return x.title; }), ['Clean 1', 'Clean 3', 'Clean 5']);
	assert.equal(calls.length, 2);
	assert.ok(calls.every(function (v) { return v.first === 50 && v.waveSrc === 'AMAZME'; }));
	assert.equal(p._waveSeen['2'], undefined, 'rejected explicit не запомнен как прослушанный');
	assert.equal(p._waveSeen['4'], undefined);
	assert.deepEqual([p._waveSeen['1'], p._waveSeen['3'], p._waveSeen['5']], [true, true, true]);
});

test('ZVUK wave explicit: only оставляет только explicit-треки', async function () {
	const rows = [track(1, false), track(2, true), track(3, false), track(4, true)];
	const p = makePlugin({explicit_filter: 'only'});
	const calls = [];
	p._gql = gqlFor(rows);
	const base = p._gql;
	p._gql = function (query, action, vars) {
		if (action === 'getPersonalWave') {
			calls.push(vars);
			return Promise.resolve({personalWaveContent: calls.length === 1 ? rows : []});
		}
		return base(query, action, vars);
	};
	const items = await p._getPersonalWave(2, 0);
	assert.deepEqual(items.map(function (x) { return x.title; }), ['Dirty 2 [E]', 'Dirty 4 [E]']);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].first, 50);
});

test('ZVUK wave explicit: при всех уже виденных подходящих сбрасывает память и добирает снова', async function () {
	const rows = [track(1, false), track(2, false), track(3, true)];
	const p = makePlugin({explicit_filter: 'exclude'});
	p._waveSeen = {'1': true, '2': true};
	const calls = [];
	p._gql = gqlFor(rows);
	const base = p._gql;
	p._gql = function (query, action, vars) {
		if (action === 'getPersonalWave') {
			calls.push(vars);
			return Promise.resolve({personalWaveContent: calls.length <= 2 ? [rows[0], rows[1], rows[2]] : []});
		}
		return base(query, action, vars);
	};
	const items = await p._getPersonalWave(2, 0);
	assert.deepEqual(items.map(function (x) { return x.title; }), ['Clean 1', 'Clean 2']);
	assert.equal(calls.length, 2, 'первый ответ дал reset, второй — собрал заново');
	assert.equal(p._waveSeen['3'], undefined);
});

test('ZVUK wave explicit: если подходящих нет, понятная ошибка без ложной памяти и бесконечных запросов', async function () {
	const rows = [track(1, true), track(2, true)];
	const p = makePlugin({explicit_filter: 'exclude'});
	let calls = 0;
	p._gql = gqlFor(rows);
	const base = p._gql;
	p._gql = function (query, action, vars) {
		if (action === 'getPersonalWave') { calls++; return Promise.resolve({personalWaveContent: rows}); }
		return base(query, action, vars);
	};
	await assert.rejects(p._getPersonalWave(3, 0), /не вернул треков под фильтр explicit \(exclude\)/);
	assert.equal(calls, 6);
	assert.deepEqual(p._waveSeen, {});
});

test('ZVUK wave explicit: режим all сохраняет прежний один запрос с точным first', async function () {
	const rows = [track(1, false), track(2, true), track(3, false)];
	const p = makePlugin({explicit_filter: 'all'});
	const calls = [];
	p._gql = gqlFor(rows);
	const base = p._gql;
	p._gql = function (query, action, vars) {
		if (action === 'getPersonalWave') {
			calls.push(vars);
			return Promise.resolve({personalWaveContent: rows});
		}
		return base(query, action, vars);
	};
	const items = await p._getPersonalWave(3, 0);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].first, 3);
	assert.deepEqual(items.map(function (x) { return x.title; }), ['Clean 1', 'Dirty 2 [E]', 'Clean 3']);
});
