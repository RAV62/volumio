'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

function loadZvuk() {
	const fakeKew = {
		defer: function () {},
		resolve: function (v) { return Promise.resolve(v); },
		reject: function (e) { return Promise.reject(e); }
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
const CDN = 'https://cdn-image.zvuk.com/pic?hash=abc&id=42&type=release';

test('ZVUK: списки и очереди запрашивают обложку 200x200, а не 400x400', function () {
	const node = {image: {src: CDN + '&size={size}'}};
	assert.equal(Zvuk._cover(node), CDN + '&size=200x200');
	assert.equal(Zvuk._cover(node, '400x400'), CDN + '&size=400x400');
	assert.equal(Zvuk._cover(null), '');
	assert.equal(
		Zvuk._cover({image: {src: '/static/release/42?size={size}'}}),
		'https://zvuk.com/static/release/42?size=200x200'
	);
});

test('ZVUK: состояние плеера сохраняет полноразмерную обложку 400x400', function () {
	assert.equal(
		Zvuk._playbackCoverUrl(CDN + '&size=200x200'),
		CDN + '&size=400x400'
	);
	assert.equal(Zvuk._playbackCoverUrl(''), '');
});

test('ZVUK: и getState, и _fixState показывают в плеере обложку 400x400', function () {
	const tid = '42';
	const thumb = CDN + '&size=200x200';
	const meta = {title: 'Трек', artist: 'Артист', album: 'Альбом', albumart: thumb};

	const shown = {uri: 'zvuk/track/' + tid, albumart: thumb};
	const plugin = Object.create(Zvuk.prototype);
	plugin._trackIdFromUri = function (uri) { return uri === 'zvuk/track/' + tid ? tid : null; };
	plugin._metaCache = {};
	plugin._metaCache[tid] = meta;
	plugin._applyStreamQuality = function () {};
	plugin.commandRouter = {stateMachine: {getState: function () { return shown; }}};

	const state = plugin.getState();
	assert.equal(state, shown);
	assert.equal(state.albumart, CDN + '&size=400x400');
	assert.equal(state.name, 'Трек');

	const fixed = {uri: 'zvuk/track/' + tid, albumart: thumb};
	assert.equal(plugin._fixState(fixed), fixed);
	assert.equal(fixed.albumart, CDN + '&size=400x400');
	// Сам кэш и элемент списка остаются лёгкими — повышение происходит только
	// при отдаче состояния плееру.
	assert.equal(plugin._metaCache[tid].albumart, thumb);
	assert.equal(Zvuk._cover({image: {src: CDN + '&size={size}'}}), thumb);
});
