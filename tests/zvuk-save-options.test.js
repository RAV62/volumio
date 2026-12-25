'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

function loadZvuk() {
	function defer() {
		let resolve;
		let reject;
		const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
		return {promise: promise, resolve: resolve, reject: reject};
	}
	const fakeKew = {
		defer: defer,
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

function sleepTick() {
	return new Promise(function (resolve) { setImmediate(resolve); });
}

function makePlugin(overrides) {
	const values = {};
	const toasts = [];
	const pending = {};
	const plugin = Object.create(Zvuk.prototype);
	plugin.token = null;
	plugin.quality = '';
	plugin.logger = {info: function () {}, warn: function () {}, error: function () {}};
	plugin.config = {
		get: function (key) { return values[key]; },
		set: function (key, value) { values[key] = value; }
	};
	plugin.commandRouter = {
		pushToastMessage: function (type, title, message) { toasts.push({type: type, title: title, message: message}); }
	};
	plugin._pushUIConfig = function () { plugin.uiPushes = (plugin.uiPushes || 0) + 1; };
	plugin._resetUserCaches = function () {};
	plugin._waveIconsTask = null;
	plugin._startToastProgress = function () {
		throw new Error('saveOptions не должен запускать периодический пульс тостов');
	};
	plugin.uiPushes = 0;
	plugin._toasts = toasts;
	plugin._values = values;
	plugin._pendingIcons = pending;
	Object.assign(plugin, overrides || {});
	return plugin;
}

function iconDeferred(plugin) {
	let resolve;
	let reject;
	const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
	promise.catch(function () {});
	return {promise: promise, resolve: resolve, reject: reject};
}

test('ZVUK saveOptions: стартовый тост показывается один раз, итог — после сборки иконок', async function () {
	const icon = iconDeferred();
	let streams = [{name: 'Первый', langvocal: 'all', popular: '0', mood: 'neutral', energy: 'neutral', genres: {}}];
	const plugin = makePlugin();
	plugin._streamsLoad = function () { return {active: 0, streams: streams}; };
	plugin._streamsAdd = function (name) {
		streams = streams.concat([{name: name, langvocal: 'all', popular: '0', mood: 'neutral', energy: 'neutral', genres: {}}]);
		plugin._waveIconsTask = icon.promise;
		return name;
	};

	const done = plugin.saveOptions({streams_new_name: {value: 'Вечерний джаз'}});
	assert.deepEqual(plugin._toasts, [{type: 'info', title: 'Звук', message: 'Сохраняю настройки потоков…'}]);
	await sleepTick();
	assert.equal(streams.length, 2);
	assert.equal(plugin._toasts.length, 1, 'итоговый тост ещё рано показывать');
	assert.equal(plugin.uiPushes, 0);

	icon.resolve();
	await done;
	assert.equal(plugin._toasts.length, 2);
	assert.equal(plugin._toasts[1].type, 'success');
	assert.equal(plugin._toasts[1].message, 'Поток «Вечерний джаз» добавлен');
	assert.equal(plugin.uiPushes, 1);
});

test('ZVUK saveOptions: предупреждение показывается один раз после сохранения', async function () {
	const plugin = makePlugin();
	plugin._streamsLoad = function () {
		return {active: 0, streams: [{name: 'Первый'}, {name: 'Второй'}]};
	};
	const done = plugin.saveOptions({streams_del: {value: '0'}, streams_del_confirm: false});
	await done;
	assert.equal(plugin._toasts.length, 2);
	assert.equal(plugin._toasts[0].type, 'info');
	assert.equal(plugin._toasts[1].type, 'warning');
	assert.match(plugin._toasts[1].message, /Удаление не подтверждено/);
	assert.equal(plugin.uiPushes, 1);
});

test('ZVUK saveOptions: сбой ffmpeg не отменяет сохранение и не оставляет тост без итога', async function () {
	const icon = iconDeferred();
	const plugin = makePlugin();
	plugin._values.wave_stream_sel = 0;
	plugin._streamsLoad = function () {
		return {active: 0, streams: [{name: 'Первый', langvocal: 'all', popular: '0', mood: 'neutral', energy: 'neutral', genres: {}}]};
	};
	plugin._streamsMirrorFromConfig = function () {
		plugin._waveIconsTask = icon.promise;
		// Так же, как _streamsSave, логируем сбой, но не пробрасываем его в saveOptions.
		icon.promise.catch(function (e) { plugin.logger.warn('ZVUK: иконки потоков не пересобраны: ' + e.message); });
	};
	plugin.logger.warn = function () { plugin.warns = (plugin.warns || 0) + 1; };

	const done = plugin.saveOptions({wave_mood: {value: 'fun'}});
	await sleepTick();
	assert.equal(plugin._toasts.length, 1);
	icon.reject(new Error('ffmpeg failed'));
	await done;
	assert.equal(plugin._toasts.length, 2);
	assert.equal(plugin._toasts[1].type, 'success');
	assert.match(plugin._toasts[1].message, /Фильтры применены/);
	assert.ok(plugin.warns >= 1);
	assert.equal(plugin.uiPushes, 1);
});

test('ZVUK saveOptions: число строк подписи сохраняется глобально и пересобирает все иконки', async function () {
	const icon = iconDeferred();
	const plugin = makePlugin();
	plugin._values.wave_label_lines = 3;
	const streams = {active: 0, streams: [{name: 'Первый', genres: {}}, {name: 'Второй', genres: {}}]};
	plugin._streamsLoad = function () { return streams; };
	let rebuilds = 0;
	plugin._streamsSave = function (data) {
		rebuilds++;
		assert.equal(data, streams);
		plugin._waveIconsTask = icon.promise;
		return icon.promise;
	};
	const done = plugin.saveOptions({wave_label_lines: {value: '4'}});
	await sleepTick();
	assert.equal(plugin._values.wave_label_lines, 4);
	assert.equal(rebuilds, 1);
	assert.equal(plugin._toasts.length, 1, 'итоговый тост ждёт окончания сборки');
	icon.resolve();
	await done;
	assert.equal(plugin._toasts.length, 2);
	assert.match(plugin._toasts[1].message, /4/);
	assert.equal(plugin.uiPushes, 1);
});

test('ZVUK wave_label_lines: сырое число из старого конфига читается, а сохранение создаёт typed-запись', function () {
	const plugin = makePlugin();
	// Повторяем поведение v-conf: голое число без {type,value} метод get() не видит.
	const store = {wave_label_lines: 3};
	plugin.config = {
		data: store,
		get: function (key) {
			const prop = store[key];
			if (prop === undefined) return undefined;
			if (prop === null || typeof prop !== 'object' || !('type' in prop) || !('value' in prop)) return undefined;
			return prop.value;
		},
		has: function (key) { return Object.prototype.hasOwnProperty.call(store, key); },
		set: function (key, value) {
			const prop = store[key];
			if (prop !== undefined) {
				if (prop !== null && typeof prop === 'object' && 'type' in prop && 'value' in prop) prop.value = value;
				// Иначе v-conf пишет в .value примитива и get() продолжает возвращать undefined.
			} else {
				store[key] = {type: typeof value, value: value};
			}
		},
		delete: function (key) { delete store[key]; }
	};

	assert.equal(plugin._waveLabelLines(), 3, 'старое число не должно молча превращаться в дефолт');
	assert.equal(plugin._setWaveLabelLines(4), 4);
	assert.deepEqual(store.wave_label_lines, {type: 'number', value: 4});
	assert.equal(plugin._waveLabelLines(), 4);
});

test('ZVUK saveOptions: explicit_filter глобальный, сохраняется отдельно и не переписывает выбранный поток', async function () {
	const plugin = makePlugin();
	plugin._streamsLoad = function () {
		return {active: 0, streams: [{name: 'Первый', langvocal: 'all', popular: 'null', mood: 'neutral', energy: 'neutral', genres: {}, fineGenres: {world: 'chanson'}}]};
	};
	let mirrored = 0;
	let saved = 0;
	plugin._streamsMirrorFromConfig = function () { mirrored++; };
	plugin._streamsSave = function () { saved++; };
	await plugin.saveOptions({explicit_filter: {value: 'only', label: 'Только explicit-треки [E]'}});
	await sleepTick();
	assert.equal(plugin._values.explicit_filter, 'only');
	assert.equal(mirrored, 0, 'глобальный explicit-фильтр не зеркалится в поток');
	assert.equal(saved, 0, 'глобальный explicit-фильтр не пересобирает иконки');
	assert.equal(plugin._toasts.length, 2);
	assert.match(plugin._toasts[1].message, /только explicit-треки \[E\]/i);

	await plugin.saveOptions({explicit_filter: {value: 'exclude'}});
	await sleepTick();
	assert.equal(plugin._values.explicit_filter, 'exclude');
	assert.equal(mirrored, 0);
});

test('ZVUK saveOptions: точный жанр сохраняется в выбранный поток, но не в широкие переключатели', async function () {
	const plugin = makePlugin();
	plugin._values.wave_stream_sel = 0;
	const stream = {name: 'Первый', langvocal: 'all', popular: 'null', mood: 'neutral', energy: 'neutral', genres: {}, fineGenres: {}};
	plugin._streamsLoad = function () { return {active: 0, streams: [stream]}; };
	let savedData = null;
	plugin._streamsSave = function (data) {
		savedData = data;
		plugin._waveIconsTask = Promise.resolve();
		return plugin._waveIconsTask;
	};
	await plugin.saveOptions({wave_f_world: {value: 'chanson', label: 'Русский шансон'}});
	await sleepTick();
	assert.equal(plugin._values.wave_f_world, 'chanson');
	assert.equal(plugin._values.wave_g_folk_world_country, undefined, 'широкий жанр не изменился');
	assert.ok(savedData);
	assert.deepEqual(savedData.streams[0].fineGenres, {world: 'chanson'});
	assert.equal(plugin._values.wave_g_rock, undefined, 'mirror не записал широкие жанры в конфиг');
	assert.equal(savedData.streams[0].genres.rock, true, 'прежние широкие жанры сохранены');
	assert.equal(plugin._toasts.length, 2);
	assert.match(plugin._toasts[1].message, /Фильтры применены/);

	plugin._waveIconsTask = null;
	await plugin.saveOptions({wave_f_world: {value: 'not-a-zvuk-genre'}});
	await sleepTick();
	assert.equal(plugin._values.wave_f_world, '', 'неизвестный жанр сбрасывается, а не уходит в API');
});
