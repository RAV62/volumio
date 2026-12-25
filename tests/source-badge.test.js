'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const badge = require('../volumio-browser/app/src/main/assets/source_badge.js');
const classify = badge.classify;

test('индикатор источника: Яндекс, включая локальный FLAC-прокси', function () {
	assert.equal(classify({
		title: 'Кефир',
		uri: 'http://127.0.0.1:6601/?codec=flac-mp4&transport=raw&url=https%3A%2F%2Fstrm-m9-148.strm.yandex.net%2Fmusic-v2%2Fraw%2Ftrack'
	}), 'yandex');
	assert.equal(classify({
		service: 'yandex_music',
		title: 'Книга',
		uri: 'yandex_music/track/159681186:45489671@45489671'
	}), 'yandex');
});

test('индикатор источника: Звук, включая локальные мосты радио и книг', function () {
	assert.equal(classify({
		title: 'ЭКСПОНАТ',
		artist: 'Mia Boyka',
		uri: 'https://cdn68.zvuk.com/track/180260193/streamhq?X-Amz-Algorithm=AWS4-HMAC-SHA256'
	}), 'zvuk');
	assert.equal(classify({
		title: 'Книга',
		uri: 'http://127.0.0.1:42711/zvuk-book'
	}), 'zvuk');
	assert.equal(classify({
		title: 'Европа Плюс',
		uri: 'http://127.0.0.1:39102/zvuk-radio'
	}), 'zvuk');
});

test('индикатор источника: эфирное радио', function () {
	assert.equal(classify({
		title: 'Радио',
		uri: 'http://icecast.example:8000/stream',
		stream: true
	}), 'radio');
	assert.equal(classify({
		service: 'webradio',
		title: 'Моя станция',
		uri: 'https://radio.example/live.mp3'
	}), 'radio');
	assert.equal(classify({
		title: 'Радио',
		uri: 'https://radio.example/live.mp3',
		trackType: 'webradio'
	}), 'radio');
});

test('индикатор источника: USB по пути или сервису', function () {
	assert.equal(classify({
		title: 'Track',
		service: 'mpd',
		uri: '/mnt/USB/Music/Artist/Album/Track.flac'
	}), 'usb');
	assert.equal(classify({
		title: 'Track',
		uri: 'USB/Music/Artist/Album/Track.flac'
	}), 'usb');
	assert.equal(classify({
		service: 'usb',
		title: 'Track',
		uri: 'music/Artist/Track.flac'
	}), 'usb');
	assert.equal(classify({ title: 'Track', uri: '/mnt/USB2/Track.flac' }), null);
});

test('индикатор источника не угадывает неизвестные сервисы и пустое состояние', function () {
	assert.equal(classify(null), null);
	assert.equal(classify({}), null);
	assert.equal(classify({ title: 'Track', uri: '/mnt/NAS/Music/Track.flac' }), null);
	assert.equal(classify({ service: 'spotify', title: 'Track', uri: 'spotify:track:1' }), null);
	assert.equal(classify({ title: 'Track', uri: 'https://notyandex.net/track.mp3' }), null);
	assert.equal(classify({ title: 'Track', uri: 'https://notzvuk.com/track.mp3' }), null);
});

test('индикатор источника содержит все четыре логотипа', function () {
  assert.deepEqual(Object.keys(badge.sourceConfig).sort(), ['radio', 'usb', 'yandex', 'zvuk']);
  assert.match(badge.sourceConfig.zvuk.content, /^data:image\/png;base64,/);
  assert.match(badge.sourceConfig.yandex.content, /^data:image\/png;base64,/);
  assert.match(badge.sourceConfig.radio.content, /^<svg /);
  assert.match(badge.sourceConfig.usb.content, /^<svg /);
});

test('логотип переживает пустое промежуточное состояние смены трека', function () {
  const memory = {source: null, sourceAt: 0};
  const zvuk = {title: 'Track 1', uri: 'https://cdn.zvuk.com/track/1'};
  const yandex = {title: 'Track 2', service: 'yandex_music'};
  assert.equal(badge._test.resolveSource(memory, zvuk, 1000), 'zvuk');
  assert.equal(badge._test.resolveSource(memory, {status: 'stop'}, 1500), 'zvuk');
  assert.equal(badge._test.resolveSource(memory, {title: '', uri: ''}, 3999), 'zvuk');
  assert.equal(badge._test.resolveSource(memory, yandex, 4000), 'yandex');
  assert.equal(badge._test.resolveSource(memory, {status: 'stop'}, 4050), 'yandex');
  assert.equal(badge._test.resolveSource(memory, {}, 7051), null);
});

test('новый неизвестный источник не маскируется старым логотипом', function () {
  const memory = {source: null, sourceAt: 0};
  assert.equal(badge._test.resolveSource(memory, {title: 'A', service: 'zvuk', uri: 'zvuk:track:1'}, 100), 'zvuk');
  assert.equal(badge._test.resolveSource(memory, {title: 'B', service: 'spotify', uri: 'spotify:track:2'}, 200), null);
  assert.equal(memory.source, null);
});

test('формат файла не пропадает на время промежуточного пустого кадра', function () {
  const memory = {info: '', infoEmptyAt: 0};
  assert.equal(badge._test.resolveInfo(memory, '44.1 kHz 16 bit', 1000), '');
  assert.equal(badge._test.resolveInfo(memory, '', 1100), '44.1 kHz 16 bit');
  assert.equal(badge._test.resolveInfo(memory, '', 2500), '44.1 kHz 16 bit');
  assert.equal(badge._test.resolveInfo(memory, '48 kHz 24 bit', 2600), '');
  assert.equal(memory.info, '48 kHz 24 bit');
  assert.equal(badge._test.resolveInfo(memory, '', 3000), '48 kHz 24 bit');
  assert.equal(badge._test.resolveInfo(memory, '', 6001), '');
  assert.equal(memory.info, '');
});
