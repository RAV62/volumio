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

function makePlugin() {
	const plugin = Object.create(Zvuk.prototype);
	plugin.logger = {info: function () {}, warn: function () {}, error: function () {}};
	plugin.config = {get: function () {}, set: function () {}};
	plugin._bookMeta = {};
	plugin._waveSeen = {};
	return plugin;
}

function tick() {
	return new Promise(function (resolve) { setTimeout(resolve, 15); });
}

test('ZVUK favorites: треки помечены для меню удаления и сердечка, URI страницы запомнен', async function () {
	const p = makePlugin();
	const rows = [
		{service: 'zvuk', type: 'song', title: 'Дорога', uri: 'zvuk/track/23617821'},
		{service: 'zvuk', type: 'song', title: 'А що?', uri: 'zvuk/track/182617578'}
	];
	const remembered = [];
	p._getLikedTracks = function () { return Promise.resolve(rows); };
	p._rememberMeta = function (item) { remembered.push(item.uri); };

	const result = await p.handleBrowseUri('zvuk/favorites');
	const items = result.navigation.lists[0].items;
	assert.equal(p._currentBrowseUri, 'zvuk/favorites');
	assert.deepEqual(remembered, rows.map(function (item) { return item.uri; }));
	for (const item of items) {
		assert.equal(item.favourite, true, 'британское favourite для меню');
		assert.equal(item.favorite, true, 'американское favorite для CSS сердечка');
	}
});

test('ZVUK favorites: hook перехватывает удаление своего элемента и не мешает другим сервисам', async function () {
	const p = makePlugin();
	const calls = [];
	const original = function (name, service, uri) {
		calls.push(['core', name, service, uri]);
		return Promise.resolve('core');
	};
	const manager = {removeFromFavourites: original};
	p.commandRouter = {playListManager: manager};
	p.removeFromFavourites = function (data) {
		calls.push(['plugin', data.uri]);
		return Promise.resolve('ok');
	};

	p._installFavouriteHook();
	const intercepted = manager.removeFromFavourites('favourites', 'zvuk', 'zvuk/track/23617821');
	let settled = false;
	Promise.resolve(intercepted).then(function () { settled = true; }, function () { settled = true; });
	await tick();
	assert.deepEqual(calls, [['plugin', 'zvuk/track/23617821']]);
	assert.equal(settled, false, 'ядро не должно получать listFavourites() для избранного Звука');

	assert.equal(await manager.removeFromFavourites('favourites', 'zvuk', 'zvuk/radio/1'), 'core');
	assert.equal(await manager.removeFromFavourites('favourites', 'yandex_music', 'yandex_music/track/1'), 'core');
	assert.equal(calls.filter(function (c) { return c[0] === 'core'; }).length, 2);

	const wrapped = manager.removeFromFavourites;
	p._installFavouriteHook();
	assert.equal(manager.removeFromFavourites, wrapped, 'повторная установка не оборачивает дважды');
	p._uninstallFavouriteHook();
	assert.equal(manager.removeFromFavourites, original);
	assert.equal(p._favouriteHook, null);
});

test('ZVUK favorites: удаление трека идёт после ответа API, чистит локальную копию и обновляет сердечко', async function () {
	const p = makePlugin();
	const events = [];
	const localRemovals = [];
	p._setLikedOnZvuk = function (type, id, liked) {
		events.push(['remote', type, id, liked]);
		return Promise.resolve();
	};
	p.commandRouter = {
		playListManager: {
			favouritesPlaylistFolder: '/data/favourites/',
			commonRemoveFromPlaylist: function (folder, name, service, uri) {
				events.push(['local', folder, name, service, uri]);
				localRemovals.push([folder, name, service, uri]);
				return Promise.resolve([]);
			}
		},
		emitFavourites: function (state) { events.push(['emit', state]); },
		pushToastMessage: function () { throw new Error('не должно быть ошибки'); }
	};
	p._refreshCurrentPage = function () { events.push(['refresh']); };
	p._currentBrowseUri = 'zvuk/favorites';

	const state = await p.removeFromFavourites({service: 'zvuk', uri: 'zvuk/track/23617821'});
	assert.deepEqual(state, {service: 'zvuk', uri: 'zvuk/track/23617821', favourite: false});
	assert.deepEqual(localRemovals, [['/data/favourites/', 'favourites', 'zvuk', 'zvuk/track/23617821']]);
	assert.deepEqual(events, [
		['remote', 'track', '23617821', false],
		['local', '/data/favourites/', 'favourites', 'zvuk', 'zvuk/track/23617821'],
		['emit', state],
		['refresh']
	]);
});

test('ZVUK favorites: у папки/альбома не трогаем локальное избранное', async function () {
	const p = makePlugin();
	let localCalls = 0;
	p._setLikedOnZvuk = function () { return Promise.resolve(); };
	p.commandRouter = {
		playListManager: {
			favouritesPlaylistFolder: '/data/favourites/',
			commonRemoveFromPlaylist: function () { localCalls += 1; return Promise.resolve([]); }
		},
		emitFavourites: function () {}
	};
	p._refreshCurrentPage = function () {};
	const state = await p.removeFromFavourites({service: 'zvuk', uri: 'zvuk/release/123'});
	assert.equal(state.favourite, false);
	assert.equal(localCalls, 0);
});

test('ZVUK favorites: ошибка API не удаляет локальную копию и показывает тост', async function () {
	const p = makePlugin();
	const toasts = [];
	let localCalls = 0;
	let refreshed = 0;
	p._setLikedOnZvuk = function () { return Promise.reject(new Error('boom')); };
	p.commandRouter = {
		playListManager: {
			favouritesPlaylistFolder: '/data/favourites/',
			commonRemoveFromPlaylist: function () { localCalls += 1; return Promise.resolve([]); }
		},
		emitFavourites: function () { throw new Error('не должно отправляться'); },
		pushToastMessage: function () { toasts.push([].slice.call(arguments)); }
	};
	p._refreshCurrentPage = function () { refreshed += 1; };

	const state = await p.removeFromFavourites({service: 'zvuk', uri: 'zvuk/track/42'});
	assert.equal(state, undefined);
	assert.equal(localCalls, 0);
	assert.equal(refreshed, 0);
	assert.equal(toasts.length, 1);
	assert.equal(toasts[0][0], 'error');
});

test('ZVUK favorites: обновление страницы шлёт pushBrowseLibrary только для той же страницы', async function () {
	const broadcasts = [];
	const p = makePlugin();
	p._currentBrowseUri = 'zvuk/favorites';
	p.commandRouter = {
		broadcastMessage: function (name, data) { broadcasts.push([name, data]); }
	};
	p.handleBrowseUri = function (uri) { return Promise.resolve({uri: uri}); };

	p._refreshCurrentPage();
	await tick();
	assert.deepEqual(broadcasts, [['pushBrowseLibrary', {uri: 'zvuk/favorites'}]]);

	broadcasts.length = 0;
	p.handleBrowseUri = function () {
		p._currentBrowseUri = 'zvuk/playlists';
		return Promise.resolve({uri: 'zvuk/favorites'});
	};
	p._refreshCurrentPage();
	await tick();
	assert.deepEqual(broadcasts, [], 'если пользователь уже ушёл на другую страницу, её не подменяем');
});
