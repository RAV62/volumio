'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const assetPath = path.resolve(__dirname, '..', 'volumio-browser', 'app', 'src', 'main',
	'assets', 'voice_search.js');

class FakeElement {
	constructor(document, tag) {
		this.ownerDocument = document;
		this.tagName = String(tag).toUpperCase();
		this._children = [];
		this._text = '';
		this.parentNode = null;
		this.id = '';
		this.className = '';
		this.hidden = false;
		this.disabled = false;
		this.attributes = {};
		this.listeners = {};
		this.style = {};
	}

	appendChild(child) {
		if (child.parentNode) child.parentNode.removeChild(child);
		child.parentNode = this;
		this._children.push(child);
		return child;
	}

	removeChild(child) {
		const index = this._children.indexOf(child);
		if (index >= 0) this._children.splice(index, 1);
		if (index >= 0) child.parentNode = null;
		return child;
	}

	remove() {
		if (this.parentNode) this.parentNode.removeChild(this);
	}

	get children() { return this._children; }
	get firstChild() { return this._children[0] || null; }
	get textContent() { return this._text + this._children.map(function (child) { return child.textContent; }).join(''); }
	set textContent(value) {
		this._children.forEach(function (child) { child.parentNode = null; });
		this._children = [];
		this._text = String(value);
	}
	set innerHTML(value) {
		if (value !== '') throw new Error('Fake DOM only supports clearing innerHTML');
		this.textContent = '';
	}

	setAttribute(name, value) { this.attributes[name] = String(value); }
	getAttribute(name) { return this.attributes[name]; }
	addEventListener(type, listener) {
		(this.listeners[type] || (this.listeners[type] = [])).push(listener);
	}
	click() {
		if (this.disabled) return;
		(this.listeners.click || []).forEach(function (listener) { listener({target: this}); }, this);
	}
}

function find(root, predicate) {
	if (predicate(root)) return root;
	for (const child of root.children) {
		const found = find(child, predicate);
		if (found) return found;
	}
	return null;
}

function findAll(root, predicate, result = []) {
	if (predicate(root)) result.push(root);
	for (const child of root.children) findAll(child, predicate, result);
	return result;
}

function hasClass(element, name) {
	return element.className.split(/\s+/).includes(name);
}

function createDocument() {
	const document = {
		createElement: function (tag) { return new FakeElement(document, tag); }
	};
	document.documentElement = new FakeElement(document, 'html');
	document.head = new FakeElement(document, 'head');
	document.body = new FakeElement(document, 'body');
	document.documentElement.style.overflow = '';
	document.documentElement.appendChild(document.head);
	document.documentElement.appendChild(document.body);
	document.getElementById = function (id) {
		return find(document.documentElement, function (element) { return element.id === id; });
	};
	const uiScale = new FakeElement(document, 'style');
	uiScale.id = 'vb-ui-scale';
	uiScale.disabled = false;
	document.head.appendChild(uiScale);
	document.uiScale = uiScale;
	return document;
}

function createSandbox(document, fetch) {
	const sandbox = {
		document: document,
		fetch: fetch,
		setTimeout: setTimeout,
		clearTimeout: clearTimeout
	};
	sandbox.window = sandbox;
	sandbox.VolumioBrowser = {
		opened: [],
		outcomes: [],
		setOverlayOpen: function (open) { sandbox.VolumioBrowser.opened.push(open); },
		onVoiceOverlayClosed: function (outcome) { sandbox.VolumioBrowser.outcomes.push(outcome); }
	};
	vm.createContext(sandbox);
	return sandbox;
}

async function launchVoice(query, fetch) {
	const document = createDocument();
	const sandbox = createSandbox(document, fetch);
	const source = fs.readFileSync(assetPath, 'utf8').replace('__QUERY__', JSON.stringify(query));
	vm.runInContext(source, sandbox, {filename: assetPath});
	const body = document.getElementById('vsk-body');
	return {
		document: document,
		sandbox: sandbox,
		bridge: sandbox.VolumioBrowser,
		body: body,
		rows: function () { return findAll(body, function (element) { return hasClass(element, 'vsk-item'); }); },
		titleNode: function () { return document.getElementById('vsk-title'); },
		status: function () { return document.getElementById('vsk-status'); }
	};
}

function response(body, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status: status,
		text: async function () { return typeof body === 'string' ? body : JSON.stringify(body); }
	};
}

async function waitFor(predicate, timeoutMs = 5000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = predicate();
		if (value) return value;
		await new Promise(function (resolve) { setTimeout(resolve, 20); });
	}
	throw new Error('Timed out waiting for the voice overlay');
}

function song(service, id, title) {
	return {
		service: service,
		type: 'song',
		title: title,
		name: title,
		artist: 'Алла Пугачева',
		album: 'Лучшее',
		uri: service + '/track/' + id,
		albumart: 'https://example.invalid/art-' + id + '.jpg',
		duration: 187
	};
}

function mixedSearch() {
	const zvukSongs = [];
	for (let index = 1; index <= 7; index++) zvukSongs.push(song('zvuk', 100 + index, 'Звук ' + index));
	zvukSongs.push(song('zvuk', 101, 'Звук 1'));
	return {
		navigation: {
			isSearchResult: true,
			lists: [
				{
					title: 'Локально',
					items: [
						{service: 'mpd', type: 'folder', title: 'Папка-ловушка', uri: 'artists://trap'},
						{service: 'mpd', type: 'song', title: 'Локальная песня', artist: 'Алла Пугачева',
							uri: 'music-library/USB/music/local.flac'}
					]
				},
				{
					title: 'Звук',
					items: [
						{service: 'zvuk', type: 'folder-with-favourites', title: 'Альбом-ловушка', uri: 'zvuk/release/1'},
						{service: 'zvuk', type: 'title', title: 'Заголовок без ссылки'},
						{service: 'zvuk', type: 'song', title: 'Без URI', artist: 'Алла Пугачева'}
						].concat(zvukSongs)
				},
				{
					title: 'Яндекс Музыка',
					items: [
						{service: 'yandex_music', type: 'folder-with-favourites', title: 'Папка Яндекса', uri: 'yandex_music/artist/1'},
						song('yandex_music', 201, 'Яндекс 1'),
						song('yandex_music', 202, 'Яндекс 2'),
						song('yandex_music', 203, 'Яндекс 3')
					]
				}
			]
		}
	};
}

test('voice search shows only directly playable songs, grouped by source and capped', async function () {
	const calls = [];
	const env = await launchVoice('Алла Пугачева', async function (url, options) {
		calls.push({url: url, options: options || {}});
		if (url.startsWith('/api/v1/search?')) return response(mixedSearch());
		throw new Error('Unexpected request: ' + url);
	});
	const rows = await waitFor(function () { return env.rows().length ? env.rows() : null; });
	const query = new URL(calls[0].url, 'http://volumio.local').searchParams.get('query');
	assert.equal(query, 'Алла Пугачева');
	assert.equal(calls.length, 1);
	assert.equal(rows.length, 9);

	const sections = findAll(env.body, function (element) { return hasClass(element, 'vsk-section'); });
	assert.deepEqual(sections.map(function (section) {
		const title = find(section, function (element) { return hasClass(element, 'vsk-section-title'); });
		return title.children.map(function (child) { return child.textContent; });
	}), [['Локальная музыка', '1'], ['Звук', '5'], ['Яндекс Музыка', '3']]);

	const names = rows.map(function (row) {
		return find(row, function (element) { return hasClass(element, 'vsk-name'); }).textContent;
	});
	assert.ok(names.includes('Локальная песня'));
	assert.ok(names.includes('Звук 5'));
	assert.ok(!names.includes('Звук 6'));
	assert.ok(names.includes('Яндекс 3'));
	const allText = env.body.textContent;
	assert.ok(!allText.includes('Папка-ловушка'));
	assert.ok(!allText.includes('Альбом-ловушка'));
	assert.ok(!allText.includes('Без URI'));
	assert.ok(!allText.includes('Заголовок без ссылки'));
	assert.equal(env.document.uiScale.disabled, true);
	assert.deepEqual(env.bridge.opened, [true]);

	env.document.getElementById('vsk-close').click();
	assert.deepEqual(env.bridge.outcomes, ['cancelled']);
	assert.deepEqual(env.bridge.opened, [true, false]);
	assert.equal(env.document.getElementById('vsk-overlay'), null);
	assert.equal(env.document.uiScale.disabled, false);
	assert.equal(env.document.documentElement.style.overflow, '');
});

test('a tapped song is sent as one flat item and the overlay closes only after playback starts', async function () {
	const calls = [];
	const target = song('zvuk', 44609166, 'Позови меня с собой');
	let stateCalls = 0;
	const env = await launchVoice('Позови меня с собой', async function (url, options = {}) {
		calls.push({url: url, options: options});
		if (url.startsWith('/api/v1/search?')) {
			return response({navigation: {lists: [{title: 'Звук', items: [target]}]}});
		}
		if (url === '/api/v1/replaceAndPlay') {
			return response({});
		}
		if (url === '/api/v1/getState') {
			stateCalls++;
			if (stateCalls === 1) return response({status: 'pause', uri: 'zvuk/track/0'});
			return response({status: 'play', uri: target.uri});
		}
		throw new Error('Unexpected request: ' + url);
	});
	const row = await waitFor(function () { return env.rows()[0]; });
	row.click();

	await waitFor(function () { return env.bridge.outcomes.length === 1; }, 3000);
	const posts = calls.filter(function (call) { return call.url === '/api/v1/replaceAndPlay'; });
	assert.equal(posts.length, 1);
	assert.equal(posts[0].options.method, 'POST');
	assert.equal(posts[0].options.headers['Content-Type'], 'application/json');
	const payload = JSON.parse(posts[0].options.body);
	assert.deepEqual(payload, target);
	assert.equal(Object.prototype.hasOwnProperty.call(payload, 'item'), false);
	assert.equal(Object.prototype.hasOwnProperty.call(payload, 'list'), false);
	assert.equal(Object.prototype.hasOwnProperty.call(payload, 'index'), false);
	assert.ok(stateCalls >= 2, 'playback state is polled until the requested track is playing');
	assert.equal(calls.some(function (call) { return call.url.includes('/commands/'); }), false);
	assert.deepEqual(env.bridge.outcomes, ['played']);
	assert.equal(env.bridge.opened.at(-1), false);
	assert.equal(env.document.getElementById('vsk-overlay'), null);
});

test('a rejected launch keeps the overlay open and closing it does not resume the old queue', async function () {
	const calls = [];
	const target = song('zvuk', 301, 'Недоступный трек');
	const env = await launchVoice('Недоступный трек', async function (url, options = {}) {
		calls.push({url: url, options: options});
		if (url.startsWith('/api/v1/search?')) {
			return response({navigation: {lists: [{title: 'Звук', items: [target]}]}});
		}
		if (url === '/api/v1/replaceAndPlay') return response({error: 'Track unavailable'});
		throw new Error('Unexpected request: ' + url);
	});
	const row = await waitFor(function () { return env.rows()[0]; });
	row.click();

	await waitFor(function () { return env.status().textContent.includes('Track unavailable'); });
	assert.equal(env.bridge.outcomes.length, 0);
	assert.ok(env.document.getElementById('vsk-overlay'));
	assert.equal(row.disabled, false);
	assert.equal(calls.some(function (call) { return call.url.includes('/getState'); }), false);
	assert.equal(calls.some(function (call) { return call.url.includes('/commands/'); }), false);
	assert.match(env.status().textContent, /Не удалось запустить/);

	env.document.getElementById('vsk-close').click();
	assert.deepEqual(env.bridge.outcomes, ['failed']);
	assert.equal(env.bridge.opened.at(-1), false);
	assert.equal(env.document.getElementById('vsk-overlay'), null);
	assert.equal(calls.some(function (call) { return call.url.includes('/commands/'); }), false);
});

test('search retries after a network error and after an empty response', async function () {
	let searchCalls = 0;
	const env = await launchVoice('Алла Пугачева', async function (url) {
		if (!url.startsWith('/api/v1/search?')) throw new Error('Unexpected request: ' + url);
		searchCalls++;
		if (searchCalls === 1) throw new TypeError('Failed to fetch');
		if (searchCalls === 2) return response({navigation: {lists: []}});
		return response({navigation: {lists: [{title: 'Звук', items: [song('zvuk', 401, 'Песня после сбоя')]}]}});
	});
	const rows = await waitFor(function () { return env.rows().length ? env.rows() : null; }, 6000);
	assert.equal(searchCalls, 3);
	assert.equal(rows.length, 1);
	assert.equal(find(rows[0], function (element) { return hasClass(element, 'vsk-name'); }).textContent, 'Песня после сбоя');
	assert.equal(env.status().hidden, true);
	env.document.getElementById('vsk-close').click();
});

test('an empty result offers a retry without a browse fallback, and the retry can succeed', async function () {
	const calls = [];
	let searchCalls = 0;
	const empty = {navigation: {isSearchResult: true, lists: [{title: 'Исполнитель', items: [
		{service: 'yandex_music', type: 'folder-with-favourites', title: 'Исполнитель', uri: 'yandex_music/artist/1'}
	]}]}};
	const env = await launchVoice('Алла Пугачева', async function (url) {
		calls.push(url);
		if (!url.startsWith('/api/v1/search?')) throw new Error('Unexpected request: ' + url);
		searchCalls++;
		if (searchCalls <= 3) return response(empty);
		return response({navigation: {lists: [{title: 'Звук', items: [song('zvuk', 501, 'Нашлась после повтора')]}]}});
	});
	const retry = await waitFor(function () { return find(env.body, function (element) { return hasClass(element, 'vsk-retry'); }); }, 6000);
	assert.equal(searchCalls, 3);
	assert.equal(env.rows().length, 0);
	assert.match(env.body.textContent, /не нашлось песен/);
	assert.equal(calls.some(function (url) { return url.includes('/browse'); }), false);

	retry.click();
	await waitFor(function () { return env.rows().length === 1; }, 3000);
	assert.equal(searchCalls, 4);
	assert.equal(env.rows()[0].disabled, false);
	env.document.getElementById('vsk-close').click();
});

test('a late search from a closed overlay cannot close or alter the next overlay', async function () {
	let releaseFirst;
	let currentFetch = function () {
		return new Promise(function (resolve) { releaseFirst = resolve; });
	};
	const env = await launchVoice('первый', function (url, options) {
		return currentFetch(url, options);
	});
	env.document.getElementById('vsk-close').click();
	assert.deepEqual(env.bridge.outcomes, ['cancelled']);

	currentFetch = async function (url) {
		if (!url.startsWith('/api/v1/search?')) throw new Error('Unexpected request: ' + url);
		return response({navigation: {lists: [{title: 'Звук', items: [song('zvuk', 602, 'Вторая песня')]}]}});
	};
	// A second launch shares the page's window and document, just as it does in the app.
	const source = fs.readFileSync(assetPath, 'utf8').replace('__QUERY__', JSON.stringify('второй'));
	vm.runInContext(source, env.sandbox, {filename: assetPath});
	const secondBody = env.document.getElementById('vsk-body');
	await waitFor(function () { return findAll(secondBody, function (element) { return hasClass(element, 'vsk-item'); }).length === 1; });

	releaseFirst(response({navigation: {lists: [{title: 'Звук', items: [song('zvuk', 603, 'Поздний ответ')]}]}}));
	await new Promise(function (resolve) { setTimeout(resolve, 30); });
	assert.equal(findAll(env.document.body, function (element) { return element.id === 'vsk-overlay'; }).length, 1);
	const currentRows = findAll(secondBody, function (element) { return hasClass(element, 'vsk-item'); });
	assert.equal(currentRows.length, 1);
	assert.equal(find(currentRows[0], function (element) { return hasClass(element, 'vsk-name'); }).textContent, 'Вторая песня');
	assert.equal(env.document.getElementById('vsk-title').textContent, 'Поиск: второй');
	env.document.getElementById('vsk-close').click();
	assert.deepEqual(env.bridge.outcomes, ['cancelled', 'cancelled']);
});
