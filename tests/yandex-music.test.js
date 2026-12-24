'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const EventEmitter = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Quality = require('../plugins/yandex_music/quality');
const Proxy = require('../plugins/yandex_music/proxy');
const getTrackUrl = require('../plugins/yandex_music/track');
const StreamInfo = require('../plugins/yandex_music/stream-info');
const Bookmarks = require('../plugins/yandex_music/bookmarks');
const DiagnosticLog = require('../plugins/yandex_music/diagnostic-log');

const MP3_LIST = [
  { codec: 'mp3', bitrateInKbps: 192, preview: false, downloadInfoUrl: 'https://api.yandex.net/low' },
  { codec: 'mp3', bitrateInKbps: 320, preview: false, downloadInfoUrl: 'https://api.yandex.net/high' },
  { codec: 'mp3', bitrateInKbps: 128, preview: true, downloadInfoUrl: 'https://api.yandex.net/preview' },
  { codec: 'aac', bitrateInKbps: 256, preview: false, downloadInfoUrl: 'https://api.yandex.net/aac' }
];

function mp3Client(options) {
  const opts = options || {};
  const calls = { lossless: 0, download: 0 };
  const losslessRequests = [];
  const stream = Object.assign({
    codec: 'flac-mp4', bitrate: 0, transport: 'raw',
    url: 'https://strm-mar-158.strm.yandex.net/path/track.flac?token=x'
  }, opts.streamInfo || {});
  return {
    calls,
    losslessRequests,
    client: {
      request: {
        config: { HEADERS: {} },
        request: async function (requestOptions) {
          calls.lossless++;
          losslessRequests.push(requestOptions);
          if (opts.losslessError) throw opts.losslessError;
          return {
            result: {
              downloadInfo: Object.assign({}, stream)
            }
          };
        }
      },
      tracks: {
        getDownloadInfo: async function () {
          calls.download++;
          return { result: MP3_LIST };
        }
      }
    }
  };
}

function mp3Info(url) {
  assert.match(url, /[?&]format=json$/);
  return { host: 'stream.example', path: '/track/1', s: 'secret', ts: '123' };
}

test('Yandex quality: старые ключи мигрируют, явный выбор важнее', function () {
  assert.equal(Quality.normalizeQuality('economy', true), 'mp3_128');
  assert.equal(Quality.normalizeQuality({ value: 'mp3' }, true), 'mp3_320');
  assert.equal(Quality.normalizeQuality(undefined, true), 'auto');
  assert.equal(Quality.normalizeQuality(undefined, false), 'mp3_320');
  assert.equal(Quality.normalizeQuality('broken', false), 'mp3_320');
  ['auto', 'flac', 'mp3_320', 'mp3_128'].forEach(function (value) {
    assert.equal(Quality.normalizeQuality(value, false), value);
  });
});

test('Yandex quality: 320 — максимум доступного MP3, 128 — только точные 128 и без preview', function () {
  const full128 = { codec: 'mp3', bitrateInKbps: 128, preview: false, downloadInfoUrl: 'https://api.yandex.net/full128' };
  assert.equal(Quality.selectMp3Variant(MP3_LIST, 'mp3_320').bitrateInKbps, 320);
  assert.equal(Quality.selectMp3Variant([MP3_LIST[0]], 'mp3_320').bitrateInKbps, 192);
  assert.equal(Quality.selectMp3Variant(MP3_LIST.concat([full128]), 'mp3_128').bitrateInKbps, 128);
  assert.throws(function () { Quality.selectMp3Variant(MP3_LIST, 'mp3_128'); }, /mp3_128_unavailable/);
  assert.equal(Quality.selectMp3Variant(MP3_LIST, 'auto').bitrateInKbps, 320);
  assert.throws(function () {
    Quality.selectMp3Variant([MP3_LIST[2]], 'mp3_320');
  }, /no_mp3/);
  assert.equal(Quality.displayCodec('flac-mp4'), 'flac');
  assert.equal(Quality.displayCodec('aac-mp4'), 'aac');
  assert.equal(Quality.isLosslessCodec('FLAC'), true);
  assert.equal(Quality.isLosslessCodec('mp3'), false);
  assert.equal(Quality.isAacCodec('AAC-MP4'), true);
  assert.equal(Quality.isAacCodec('mp3'), false);
});

test('Yandex track: auto получает FLAC через loopback-прокси', async function () {
  const mock = mp3Client();
  const data = await getTrackUrl(mock.client, '103220504:abc@0', 'auto', null, {
    now: function () { return 1700000000; }
  });
  assert.equal(mock.calls.lossless, 1);
  assert.equal(mock.calls.download, 0);
  // Яндекс подписывает кодеки без запятых, хотя в query они идут через запятую.
  // Сверяем с точной строкой из оригинального track.js (Chaa), иначе API даёт 403.
  const query = mock.losslessRequests[0].query;
  const expectedSign = crypto.createHmac('sha256', 'kzqU4XhfCaY6B6JTHODeq5')
    .update('1700000000103220504losslessflac-mp4flacaac-mp4mp3raw')
    .digest('base64').replace(/=/g, '');
  assert.equal(query.codecs, 'flac-mp4,flac,aac-mp4,mp3');
  assert.equal(query.sign, expectedSign);
  assert.equal(query.quality, 'lossless');
  assert.equal(query.transports, 'raw');
  assert.equal(data.codec, 'flac-mp4');
  assert.equal(data.lossless, true);
  assert.equal(data.bitrate, 0);
  assert.match(data.uri, /^http:\/\/127\.0\.0\.1:6601\/\?/);
  const parsed = Proxy.parseStreamRequest(data.uri.replace('http://127.0.0.1:6601', ''), 'GET');
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.codec, 'flac-mp4');
  assert.equal(Proxy.contentTypeFor(parsed.codec), 'audio/mp4');
  assert.equal(parsed.upstreamUrl, 'https://strm-mar-158.strm.yandex.net/path/track.flac?token=x');
});

test('Yandex track: без FLAC auto выбирает AAC 256 из ответа API и не идёт в MP3 192', async function () {
  const mock = mp3Client({
    streamInfo: {
      codec: 'aac-mp4', bitrate: 256,
      url: 'https://strm-mar-158.strm.yandex.net/path/track.m4a?token=x'
    }
  });
  const info = [];
  const data = await getTrackUrl(mock.client, '159811491', 'auto', {
    info: function (message) { info.push(message); }
  }, {
    now: function () { return 1700000000; }
  });
  assert.equal(mock.calls.lossless, 1);
  assert.equal(mock.calls.download, 0);
  assert.equal(info.length, 1);
  assert.match(info[0], /FLAC недоступен.*aac-mp4 256/);
  assert.equal(data.codec, 'aac-mp4');
  assert.equal(data.lossless, false);
  assert.equal(data.bitrate, 256);
  assert.equal(new URL(data.uri).searchParams.get('ext'), '.m4a');
  const parsed = Proxy.parseStreamRequest(data.uri.replace('http://127.0.0.1:6601', ''), 'GET');
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.codec, 'aac-mp4');
  assert.equal(Proxy.contentTypeFor(parsed.codec), 'audio/mp4');
});

test('Yandex track: превью AAC не выдаётся за полный трек, auto уходит в MP3', async function () {
  const mock = mp3Client({
    streamInfo: {
      codec: 'aac-mp4', bitrate: 256, preview: true,
      url: 'https://strm-mar-158.strm.yandex.net/path/preview.m4a?token=x'
    }
  });
  const warnings = [];
  const data = await getTrackUrl(mock.client, '159811491', 'auto', {
    warn: function (message) { warnings.push(message); }
  }, {
    requestJson: async function (url) { return mp3Info(url); }
  });
  assert.equal(mock.calls.lossless, 1);
  assert.equal(mock.calls.download, 1);
  assert.match(warnings[0], /FLAC недоступен.*preview/);
  assert.equal(data.codec, 'mp3');
  assert.equal(data.bitrate, 320);
});

test('Yandex track: auto при отказе FLAC уходит в MP3 320 и строит ссылку', async function () {
  const mock = mp3Client({ losslessError: new Error('not-allowed') });
  const warnings = [];
  const data = await getTrackUrl(mock.client, '38633712:abc@0', 'auto', {
    warn: function (message) { warnings.push(message); }
  }, {
    requestJson: async function (url) { return mp3Info(url); }
  });
  assert.equal(mock.calls.lossless, 1);
  assert.equal(mock.calls.download, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /FLAC недоступен/);
  assert.equal(data.codec, 'mp3');
  assert.equal(data.lossless, false);
  assert.equal(data.bitrate, 320);
  assert.match(data.uri, /^https:\/\/stream\.example\/get-mp3\/[0-9a-f]{32}\/123\/track\/1$/);
});

test('Yandex track: mp3_320 не просит FLAC, 128 не подменяет качество', async function () {
  const high = mp3Client();
  const chosen = await getTrackUrl(high.client, '1', 'mp3_320', null, { requestJson: async function () { return mp3Info(arguments[0]); } });
  assert.equal(high.calls.lossless, 0);
  assert.equal(chosen.bitrate, 320);

  const low = mp3Client();
  await assert.rejects(getTrackUrl(low.client, '1', 'mp3_128', null, { requestJson: async function () { return mp3Info(arguments[0]); } }), /mp3_128_unavailable/);
  assert.equal(low.calls.lossless, 0);
});

test('Yandex track: flac не подменяется AAC или MP3 при отсутствии lossless', async function () {
  const mock = mp3Client({ streamInfo: { codec: 'aac-mp4', bitrate: 256 } });
  await assert.rejects(getTrackUrl(mock.client, '1', 'flac', null, { requestJson: async function () { return mp3Info(arguments[0]); } }), /flac_unavailable/);
  assert.equal(mock.calls.download, 0);
});

test('Yandex track: пакетная проверка FLAC подписывает порции до 100 и не считает превью', async function () {
  const calls = [];
  const available = new Set(['1', '101', '250']);
  const client = {
    request: {
      request: async function (options) {
        calls.push(options);
        const ids = options.query.trackIds.split(',');
        const infos = ids.map(function (id) {
          if (id === '2') return { trackId: id, codec: 'flac-mp4', preview: true };
          if (id === '3') return { trackId: id, codec: 'aac-mp4' };
          if (id === '4') return { trackId: id, codec: 'mp3' };
          return { trackId: id, codec: available.has(id) ? 'flac-mp4' : 'aac' };
        });
        // Чужой id в ответе не должен попасть в результат или разрешить трек.
        infos.push({ trackId: '999', codec: 'flac-mp4' });
        return { result: { downloadInfos: infos } };
      }
    }
  };
  const ids = [];
  for (let i = 1; i <= 250; i++) ids.push(i === 1 ? '1:10@20' : String(i));
  ids.push('1:other@30');
  ids.push('1:third@40');
  const result = await getTrackUrl.getLosslessTrackIds(client, ids, null, {
    now: function () { return 1700000000000; }
  });
  assert.deepEqual(result.sort(), ['1', '101', '250']);
  assert.equal(calls.length, 3);
  const sizes = calls.map(function (call) { return call.query.trackIds.split(',').length; });
  assert.deepEqual(sizes.sort(function (a, b) { return b - a; }), [100, 100, 50]);
  const allIds = calls.flatMap(function (call) { return call.query.trackIds.split(','); });
  assert.equal(allIds.length, 250);
  assert.equal(allIds.filter(function (id) { return id === '1'; }).length, 1);
  const codecs = 'flac,aac,he-aac,mp3,flac-mp4,aac-mp4,he-aac-mp4';
  calls.forEach(function (call) {
    assert.equal(call.method, 'GET');
    assert.equal(call.url, '/get-file-info/batch');
    assert.equal(call.query.quality, 'lossless');
    assert.equal(call.query.transports, 'raw');
    assert.equal(call.query.codecs, codecs);
    assert.equal(call.query.ts, 1700000000);
    const expected = crypto.createHmac('sha256', 'kzqU4XhfCaY6B6JTHODeq5')
      .update('1700000000' + call.query.trackIds + 'lossless' + codecs.replace(/,/g, '') + 'raw')
      .digest('base64').replace(/=/g, '');
    assert.equal(call.query.sign, expected);
  });
  assert.deepEqual(await getTrackUrl.getLosslessTrackIds(client, [], null, {}), []);
  assert.equal(calls.length, 3);
});

test('Yandex track: сбой одной порции проверки FLAC не теряет остальные и не выдаёт непроверенное', async function () {
  const warnings = [];
  const client = {
    request: {
      request: async function (options) {
        const ids = options.query.trackIds.split(',');
        if (ids.indexOf('101') !== -1) throw new Error('HTTP 500');
        const infos = ids.filter(function (id) { return id === '1' || id === '250'; })
          .map(function (id) { return { trackId: id, codec: 'flac-mp4' }; });
        return { result: { downloadInfos: infos } };
      }
    }
  };
  const ids = [];
  for (let i = 1; i <= 250; i++) ids.push(String(i));
  const result = await getTrackUrl.getLosslessTrackIds(client, ids, {
    warn: function (message) { warnings.push(message); }
  }, {
    chunkSize: 100, concurrency: 1, now: function () { return 1700000000000; }
  });
  assert.deepEqual(result.sort(), ['1', '250']);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /HTTP 500/);
  assert.match(warnings[0], /проверка FLAC/);
});

test('Yandex proxy: разрешает только HTTPS-хосты Яндекса и валидный ключ', function () {
  assert.equal(Proxy.isAllowedUpstreamUrl('https://strm-mar-158.strm.yandex.net/a'), true);
  assert.equal(Proxy.isAllowedUpstreamUrl('https://yandex.net/a'), true);
  assert.equal(Proxy.isAllowedUpstreamUrl('http://strm.yandex.net/a'), false);
  assert.equal(Proxy.isAllowedUpstreamUrl('https://yandex.net.evil.test/a'), false);
  assert.equal(Proxy.isAllowedUpstreamUrl('https://user:pass@yandex.net/a'), false);
  assert.equal(Proxy.isAllowedUpstreamUrl('https://yandex.net:8443/a'), false);

  const good = new URL(Proxy.buildProxyUrl(6601, {
    codec: 'flac-mp4', transport: 'raw', url: 'https://strm.yandex.net/a'
  }));
  assert.equal(Proxy.parseStreamRequest(good.pathname + good.search, 'GET').codec, 'flac-mp4');
  assert.equal(Proxy.parseStreamRequest(good.pathname + good.search, 'POST').status, 405);
  const enc = new URL(Proxy.buildProxyUrl(6601, {
    codec: 'flac', transport: 'encraw', key: 'bad', url: 'https://strm.yandex.net/a'
  }));
  assert.equal(Proxy.parseStreamRequest(enc.pathname + enc.search, 'GET').error, 'bad_key');
  const evil = new URL(Proxy.buildProxyUrl(6601, {
    codec: 'mp3', transport: 'raw', url: 'https://evil.test/a'
  }));
  assert.equal(Proxy.parseStreamRequest(evil.pathname + evil.search, 'GET').error, 'bad_upstream_url');
});

function requestLocal(url, options) {
  return new Promise(function (resolve, reject) {
    http.get(url, options || {}, function (res) {
      const chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      });
    }).on('error', reject);
  });
}

test('Yandex proxy: Range, Content-Type и расшифровка encraw', async function () {
  const keyHex = '00112233445566778899aabbccddeeff';
  const plain = Buffer.from('MP4-FLAC-HEADER-0123456789');
  const cipher = crypto.createCipheriv('aes-128-ctr', Buffer.from(keyHex, 'hex'), Buffer.alloc(16));
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const originalRequest = https.request;
  const seen = [];

  https.request = function (url, options, callback) {
    seen.push({ url: url, options: options });
    const upstream = new EventEmitter();
    upstream.destroyed = false;
    upstream.destroy = function () { this.destroyed = true; };
    upstream.setTimeout = function () {};
    upstream.end = function () {
      const res = new PassThrough();
      res.statusCode = 206;
      res.headers = {
        'content-length': String(encrypted.length),
        'content-range': 'bytes 0-' + (encrypted.length - 1) + '/' + encrypted.length,
        'content-type': 'application/octet-stream'
      };
      process.nextTick(function () {
        callback(res);
        res.end(encrypted);
      });
    };
    return upstream;
  };

  const proxy = new Proxy({ error: function () {} }, { port: 0 });
  try {
    const server = await proxy.start();
    assert.ok(server);
    const port = server.address().port;
    const url = Proxy.buildProxyUrl(port, {
      codec: 'flac', transport: 'encraw', key: keyHex,
      url: 'https://strm.yandex.net/encrypted'
    });
    const res = await requestLocal(url, { headers: { Range: 'bytes=0-23' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers['content-type'], 'audio/flac');
    assert.equal(res.headers['content-range'], 'bytes 0-' + (encrypted.length - 1) + '/' + encrypted.length);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(res.body, plain);
    assert.equal(seen[0].options.headers.Range, 'bytes=0-23');
    assert.equal(seen[0].options.method, 'GET');
  } finally {
    proxy.stop();
    https.request = originalRequest;
  }
});

test('Yandex stream-info: замер FLAC-in-MP4 и MP3 без выдуманных бит', function () {
  const flac = StreamInfo.parseFfprobeJson(JSON.stringify({ streams: [{
    codec_name: 'flac', sample_fmt: 's32', sample_rate: '44100',
    bits_per_raw_sample: '16', bit_rate: '900000'
  }] }));
  assert.deepEqual(StreamInfo.qualityFromInfo(flac), {
    trackType: 'flac', samplerate: '44.1 kHz', bitdepth: '16 bit', bitrate: '900 Kbps'
  });
  const mp3 = StreamInfo.parseFfprobeJson(JSON.stringify({ streams: [{
    codec_name: 'mp3', sample_rate: '44100', bit_rate: '320000'
  }] }));
  assert.deepEqual(StreamInfo.qualityFromInfo(mp3), {
    trackType: 'mp3', samplerate: '320 Kbps', bitdepth: '', bitrate: '320 Kbps'
  });
});

test('Yandex state: замер применяется и к потоку, который Volumio отдал MPD', function () {
  const source = fs.readFileSync(path.join(__dirname, '../plugins/yandex_music/index.js'), 'utf8');
  function stub(name) {
    if (name === 'v-conf' || name === 'node-cache') return function () {};
    if (name === 'kew') return {};
    if (name === 'yandex-music-client') return { YandexMusicClient: function () {} };
    if (name === './track.js') return getTrackUrl;
    if (name === './proxy.js') return Proxy;
    if (name === './quality.js') return Quality;
    if (name === './stream-info.js') return StreamInfo;
    if (name.startsWith('./') || name === 'fs-extra' || name === 'axios') return {};
    return require(name);
  }
  const sandbox = { require: stub, module: { exports: {} }, exports: {}, __dirname: path.dirname(source), Buffer: Buffer, console: console, process: process, setTimeout: setTimeout, clearTimeout: clearTimeout };
  vm.runInNewContext(source, sandbox, { filename: 'yandex_music/index.js' });
  const YandexMusic = sandbox.module.exports;
  const plugin = Object.create(YandexMusic.prototype);
  plugin._streamToTrack = { 'https://stream.example/get-mp3/signed': '103220504' };
  plugin._streamQuality = { '103220504': { codec: 'mp3', lossless: false } };
  plugin._streamInfo = { '103220504': { codec: 'mp3', sampleRate: 44100, bitRate: 320000, bitDepth: 0 } };
  const state = { service: 'mpd', uri: 'https://stream.example/get-mp3/signed', bitdepth: '32 bit', samplerate: 44.1 };
  assert.equal(plugin._trackIdFromState(state), '103220504');
  assert.equal(plugin._trackIdFromState({ service: 'mpd', uri: 'https://stream.example/other' }), null);
  plugin._applyStreamQuality(state, '103220504');
  assert.equal(state.trackType, 'mp3');
  assert.equal(state.bitdepth, '');
  assert.equal(state.samplerate, '320 Kbps');
  assert.equal(state.bitrate, '320 Kbps');
  assert.equal(plugin._trackIdFromState({ service: 'mpd', uri: 'https://stream.example/get-mp3/signed' }), '103220504');
  const pushed = { service: 'mpd', uri: 'https://stream.example/get-mp3/signed', bitdepth: '32 bit', samplerate: 44.1 };
  const repushed = [];
  plugin.commandRouter = { volumioPushState: function (next) { repushed.push(next); plugin.onPushState(next); } };
  plugin.positionAtPrefetch = -1;
  plugin.onPushState(pushed);
  assert.equal(repushed.length, 1);
  assert.equal(repushed[0].trackType, 'mp3');
  assert.equal(pushed.trackType, 'mp3');
  assert.equal(pushed.bitdepth, '');
  assert.equal(pushed.samplerate, '320 Kbps');
  const foreign = { service: 'mpd', uri: 'https://stream.example/other', bitdepth: '32 bit', samplerate: 44.1 };
  plugin.onPushState(foreign);
  assert.equal(repushed.length, 1);
  assert.equal(foreign.bitdepth, '32 bit');
  assert.equal(foreign.trackType, undefined);
});

const Favorites = require('../plugins/yandex_music/favorites');
const Pages = require('../plugins/yandex_music/pages');

function kewStub() {
  // Volumio местами вызывает .fail() на результате .then(). Повторяем это
  // свойство kew только у возвращаемых плагином промисов, не трогая
  // глобальный Promise: иначе тест перестал бы ловить исходный краш backend.
  function kewify(promise) {
    if (!promise || typeof promise.then !== 'function' || promise.fail) return promise;
    const nativeThen = promise.then;
    promise.then = function (onFulfilled, onRejected) {
      return kewify(nativeThen.call(this, onFulfilled, onRejected));
    };
    promise.fail = function (onRejected) {
      return kewify(nativeThen.call(this, undefined, onRejected));
    };
    return promise;
  }
  return {
    defer: function () {
      let resolve;
      let reject;
      const promise = kewify(new Promise(function (yes, no) { resolve = yes; reject = no; }));
      return { promise: promise, resolve: resolve, reject: reject };
    },
    resolve: function (value) { return kewify(Promise.resolve(value)); },
    reject: function (err) { return kewify(Promise.reject(err)); }
  };
}

function loadLocal(rel, aliases) {
  const filename = path.join(__dirname, rel);
  const module = { exports: {} };
  const localRequire = function (name) {
    if (aliases && Object.prototype.hasOwnProperty.call(aliases, name)) return aliases[name];
    return require(name);
  };
  new Function('require', 'module', 'exports', '__dirname', '__filename',
    fs.readFileSync(filename, 'utf8'))(localRequire, module, module.exports,
    path.dirname(filename), filename);
  return module.exports;
}

const Playlist = loadLocal('../plugins/yandex_music/playlist.js', { kew: kewStub() });

function loadYandexMusic() {
  const source = fs.readFileSync(path.join(__dirname, '../plugins/yandex_music/index.js'), 'utf8');
  const kew = kewStub();
  const playlist = loadLocal('../plugins/yandex_music/playlist.js', { kew: kew });
  const stub = function (name) {
    if (name === 'kew') return kew;
    if (name === './playlist.js') return playlist;
    if (name === './favorites.js') return Favorites;
    if (name === './pages.js') return Pages;
    if (name === './bookmarks.js') return Bookmarks;
    if (name === './diagnostic-log.js') return require('../plugins/yandex_music/diagnostic-log.js');
    if (name === 'v-conf' || name === 'node-cache') return function () {};
    if (name === 'yandex-music-client') return { YandexMusicClient: function () {} };
    if (name === './track.js') return getTrackUrl;
    if (name === './proxy.js') return Proxy;
    if (name === './quality.js') return Quality;
    if (name === './stream-info.js') return StreamInfo;
    if (name.startsWith('./') || name === 'fs-extra' || name === 'axios') return {};
    return require(name);
  };
  const sandbox = {
    require: stub, module: { exports: {} }, exports: {}, __dirname: path.dirname(source),
    Buffer: Buffer, console: console, process: process, setTimeout: setTimeout,
    clearTimeout: clearTimeout, Promise: Promise
  };
  vm.runInNewContext(source, sandbox, { filename: 'yandex_music/index.js' });
  return { YandexMusic: sandbox.module.exports, Playlist: playlist, kew: kew };
}

test('Yandex favorites: URI, API payload and liked-set parsing', function () {
  assert.deepEqual(Favorites.targetFromUri('yandex_music/track/63750572:10170467@982870753:3'),
    { type: 'track', id: '63750572' });
  assert.deepEqual(Favorites.targetFromUri('yandex_music/album/45444912'),
    { type: 'album', id: '45444912' });
  assert.deepEqual(Favorites.targetFromUri('yandex_music/artist/156428'),
    { type: 'artist', id: '156428' });
  assert.deepEqual(Favorites.targetFromUri('yandex_music/playlist/103372440%3A2440'),
    { type: 'playlist', id: '103372440:2440' });
  assert.equal(Favorites.targetFromUri('zvuk/track/1'), null);
  assert.equal(Favorites.isOwnLikesPlaylist({ type: 'playlist', id: '982870753:3' }, '982870753'), true);
  assert.equal(Favorites.isOwnLikesPlaylist({ type: 'playlist', id: '103372440:2440' }, '982870753'), false);

  assert.deepEqual(Favorites.requestOptions('u1', 'track', '63750572', true), {
    method: 'POST', url: '/users/{userId}/likes/tracks/add-multiple',
    path: { userId: 'u1' }, formData: { 'track-ids': '63750572' }
  });
  assert.deepEqual(Favorites.requestOptions('u1', 'album', '45444912', false), {
    method: 'POST', url: '/users/{userId}/likes/albums/remove',
    path: { userId: 'u1' }, formData: { 'album-ids': '45444912' }
  });
  assert.equal(Favorites.requestOptions('u1', 'artist', '156428', true).formData['artist-ids'], '156428');
  assert.equal(Favorites.requestOptions('u1', 'playlist', '103372440:2440', true).formData['playlist-ids'], '103372440:2440');
  assert.throws(function () { Favorites.requestOptions('u1', 'book', '1', true); }, /unknown_like_type/);

  assert.deepEqual(Favorites.parseLiked('tracks', {
    library: { tracks: [{ id: '63750572', albumId: '10170467', timestamp: 't' }] }
  }), { '63750572': true });
  assert.deepEqual(Favorites.parseLiked('albums', [{ id: 43829552, timestamp: 't' }]), { '43829552': true });
  assert.deepEqual(Favorites.parseLiked('artists', [{ id: '3758', name: 'Roger Waters' }]), { '3758': true });
  assert.deepEqual(Favorites.parseLiked('playlists', [
    { playlist: { uid: 139954184, kind: 1644, title: 'Mix' }, timestamp: 't' }
  ]), { '139954184:1644': true });
  for (const type of Object.keys(Favorites.PLURALS)) {
    assert.deepEqual(Favorites.parseLiked(Favorites.PLURALS[type], null), {});
  }
  assert.deepEqual(Favorites.likedTrackRefs([
    { id: '1', albumId: 'a1' }, { id: '1', albumId: 'a1' }, { id: '2' }
  ]), [{ id: '1', albumId: 'a1' }, { id: '2', albumId: '' }]);
  assert.deepEqual(Favorites.likedAlbumRefs([{ id: 3 }, { id: '3' }, { id: 4 }]), ['3', '4']);
  assert.equal(Favorites.trackSection({ type: 'music' }), 'tracks');
  assert.equal(Favorites.trackSection({ type: 'audiobook' }), 'books');
  assert.equal(Favorites.trackSection({ type: 'podcast-episode' }), 'podcasts');
  assert.equal(Favorites.albumSection({ type: 'audiobook' }), 'books');
  assert.equal(Favorites.albumSection({ type: 'podcast' }), 'podcasts');
  assert.equal(Favorites.albumSection({ type: 'compilation' }), 'albums');
  assert.equal(Favorites.albumSection({ type: 'single' }), 'albums');
  assert.equal(Favorites.albumSection({}), 'albums');
});

test('Yandex playlist: книги и подкасты без исполнителя, популярные треки исполнителя', async function () {
  const p = new Playlist({}, 'u', null, null);
  const song = p.trackToSong({ id: 't-1', title: 'Эпизод', durationMs: 0, coverUri: 'covers/%%' }, false, false, false);
  assert.equal(song.type, 'song');
  assert.equal(song.uri, 'yandex_music/track/t-1');
  assert.equal(song.artist, '');
  assert.equal(song.album, '');
  assert.equal(song.duration, 0);
  assert.equal(song.favourite, false);
  assert.equal(song.albumart, 'https://covers/200x200');
  assert.match(p.trackToFolder({ id: 't-2', title: 'Фрагмент' }).albumart, /icons\/track\.png$/);
  assert.match(p.landingToPlaylist({ uid: 1, kind: 2, title: 'Без обложки' }).albumart, /icons\/playlist\.png$/);
  assert.equal(p.albumToAlbum({ id: 'a', title: 'Альбом' }).artist, '');
  assert.equal(p.artistToArtist({ id: 'r', name: 'Исполнитель' }).albumart, '');
  const flagged = p.trackToSong({ id: 't-3', title: 'Лайк', favourite: true }, false, false, false);
  assert.equal(flagged.favourite, true);

  const calls = [];
  const client = {
    artists: {
      getPopularTracks: async function (id) {
        calls.push(['popular', id]);
        return { result: { tracks: ['2', '1', '3'] } };
      }
    },
    tracks: {
      getTracks: async function (params) {
        calls.push(['tracks', params]);
        return { result: [
          { id: '1', title: 'Первый', albums: [], artists: [], durationMs: 1000 },
          { id: '2', title: 'Второй', albums: [{ id: 'al', title: 'Альбом' }], artists: [], durationMs: 2000 },
          { id: '4', title: 'Лишний', albums: [], artists: [], durationMs: 3000 }
        ] };
      }
    }
  };
  const artist = new Playlist(client, 'u', '300', 'artist');
  const top = await artist.fetchArtistTopTracks();
  assert.deepEqual(top.map(function (x) { return x.uri; }),
    ['yandex_music/track/2:al', 'yandex_music/track/1']);
  assert.deepEqual(calls, [['popular', '300'],
    ['tracks', { track_ids: '2,1,3', with_positions: false }]]);
  assert.match(top[0].album, /^Альбом$/);
});

test('Yandex plugin: лайки синхронизируются только с Яндексом, локальное избранное Volumio не меняется', async function () {
  const loaded = loadYandexMusic();
  const YandexMusic = loaded.YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  const uid = '982870753';
  const requests = [];
  const local = [];
  const toasts = [];
  plugin.uid = uid;
  plugin._likedSets = null;
  plugin._likedSetsAt = 0;
  plugin._likedRowsStale = false;
  plugin._favoritesData = null;
  plugin._favoritesDataAt = 0;
  plugin._likedArtists = [];
  plugin.playlists = {};
  plugin.titles = {};
  plugin.browseCache = { get: function () { return undefined; } };
  plugin.logger = { warn: function () {}, error: function () {} };
  plugin.getI18n = function (key) { return key; };
  plugin.checkUid = async function () { return uid; };
  plugin.client = {
    request: {
      request: async function (options) {
        requests.push(options);
        if (options.method === 'GET') {
          const type = options.url.split('/').pop();
          if (type === 'tracks') return { result: { library: { tracks: [{ id: '63750572', albumId: '10170467' }] } } };
          if (type === 'albums') return { result: [{ id: 43829552, timestamp: 't' }] };
          if (type === 'artists') return { result: [{ id: 3758, name: 'Roger Waters' }] };
          return { result: [{ playlist: { uid: 1, kind: 2, title: 'Mix' } }] };
        }
        return { result: 'ok' };
      }
    }
  };
  plugin.commandRouter = {
    pushToastMessage: function () { toasts.push(Array.prototype.slice.call(arguments)); },
    playListManager: {
      favouritesPlaylistFolder: 'favorites',
      commonAddToPlaylist: function () {
        local.push(Array.prototype.slice.call(arguments));
        return Promise.resolve();
      }
    }
  };

  const sets = await plugin._getLikedSets();
  assert.equal(requests.length, 4);
  assert.deepEqual(sets.tracks, { '63750572': true });
  assert.deepEqual(sets.albums, { '43829552': true });
  assert.deepEqual(sets.artists, { '3758': true });
  assert.deepEqual(sets.playlists, { '1:2': true });
  assert.equal(plugin._likedArtists[0].name, 'Roger Waters');
  const item = { type: 'song', uri: 'yandex_music/track/63750572:10170467@982870753:3' };
  plugin._decorateItems([item]);
  assert.equal(item.favourite, true);
  assert.equal(item.favorite, true);
  await plugin._getLikedSets();
  assert.equal(requests.length, 4);

  const trackUri = 'yandex_music/track/63750572:10170467@982870753:3';
  plugin.playlists[uid + ':3'] = { tracks: [{ uri: trackUri }] };
  const adding = plugin.addToFavourites({ uri: trackUri });
  // Volumio делает returnedData.then(...).fail(...), поэтому наружу должен
  // уходить kew-совместимый Promise, а не нативный.
  assert.equal(typeof adding.fail, 'function');
  assert.equal(typeof adding.then(function () {}).fail, 'function');
  await adding;
  assert.equal(requests[4].method, 'POST');
  assert.equal(requests[4].url, '/users/{userId}/likes/tracks/add-multiple');
  assert.deepEqual(requests[4].formData, { 'track-ids': '63750572' });
  assert.equal(local.length, 0);
  assert.equal(plugin._likedSets.tracks['63750572'], true);
  assert.equal(plugin.playlists[uid + ':3'].tracks.length, 0);
  assert.equal(item.favourite, true);
  assert.equal(toasts.length, 0);

  await plugin.removeFromFavourites({ uri: trackUri });
  assert.equal(requests[5].url, '/users/{userId}/likes/tracks/remove');
  assert.deepEqual(requests[5].formData, { 'track-ids': '63750572' });
  assert.equal(plugin._likedSets.tracks['63750572'], undefined);
  plugin._decorateItems([item]);
  assert.equal(item.favourite, false);
  assert.equal(item.favorite, false);
  assert.equal(local.length, 0);

  const artistUri = 'yandex_music/artist/3758';
  await plugin.removeFromFavourites({ uri: artistUri });
  assert.equal(requests[6].url, '/users/{userId}/likes/artists/remove');
  assert.deepEqual(requests[6].formData, { 'artist-ids': '3758' });
  await plugin.addToFavourites({ uri: artistUri });
  assert.equal(requests[7].url, '/users/{userId}/likes/artists/add-multiple');
  assert.equal(local.length, 0);
  await plugin.addToFavourites({ uri: 'yandex_music/playlist/982870753:3' });
  await plugin.removeFromFavourites({ uri: 'not-yandex' });
  assert.equal(requests.length, 8);
  assert.equal(plugin._likedRowsStale, true);
  assert.equal(plugin._favoritesData, null);
});

test('Yandex plugin: сердечко добавляется на альбомы, плейлисты, исполнителей, книги и подкасты', function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  plugin._likedSets = null;
  const items = [
    { type: 'song', uri: 'yandex_music/track/t1' },
    { type: 'folder', uri: 'yandex_music/album/al1' },
    { type: 'folder', uri: 'yandex_music/artist/ar1' },
    { type: 'playlist', uri: 'yandex_music/playlist/1:2' },
    { type: 'folder', uri: 'yandex_music/album/book1' },
    { type: 'folder', uri: 'yandex_music/album/pod1' },
    { type: 'playlist', uri: 'yandex_music/radio/genre:rock' },
    { type: 'folder', uri: 'yandex_music/page/collection' }
  ];

  // Тип меняется и до загрузки списка лайков, иначе сердечко не появится
  // на карточке, пока фоновая проверка лайков ещё не завершилась.
  plugin._decorateItems(items);
  assert.deepEqual(Array.from(items, function (x) { return x.type; }), [
    'song', 'folder-with-favourites', 'folder-with-favourites', 'folder-with-favourites',
    'folder-with-favourites', 'folder-with-favourites', 'playlist', 'folder'
  ]);
  assert.equal(items[0].favourite, undefined);

  plugin._likedSets = {
    tracks: { t1: true }, albums: { al1: true, book1: true }, artists: { ar1: true }, playlists: { '1:2': true }
  };
  plugin._decorateItems(items);
  assert.deepEqual(Array.from(items, function (x) { return !!x.favourite; }), [
    true, true, true, true, true, false, false, false
  ]);
});

test('Yandex plugin: снятие сердечка не запускает локальное удаление и переброс Volumio', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  plugin._favouriteHook = null;
  const removed = [];
  const originalCalls = [];
  let coreCallbackCalls = 0;
  function originalRemove(name, service, uri) {
    originalCalls.push([name, service, uri]);
    return Promise.resolve({ local: true });
  }
  const manager = { removeFromFavourites: originalRemove };
  plugin.commandRouter = { playListManager: manager };
  plugin.removeFromFavourites = async function (data) {
    removed.push(data);
    return { service: 'yandex_music', uri: data.uri, favourite: false };
  };

  plugin._installFavouriteHook();
  const wrapped = manager.removeFromFavourites;
  plugin._installFavouriteHook();
  assert.equal(manager.removeFromFavourites, wrapped);
  const trackUri = 'yandex_music/track/63750572:10170467@982870753:3';
  const pending = manager.removeFromFavourites('Favourites', 'yandex_music', trackUri);
  // Websocket ядра делает returnedData.then(...).fail(...); промис должен быть
  // kew-совместимым и НИКОГДА не запускать его локальный обработчик.
  assert.equal(typeof pending.fail, 'function');
  pending.then(function () { coreCallbackCalls++; });

  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(removed.length, 1);
  assert.equal(removed[0].uri, trackUri);
  assert.equal(removed[0].service, 'yandex_music');
  assert.equal(originalCalls.length, 0);
  assert.equal(coreCallbackCalls, 0);

  const foreign = await manager.removeFromFavourites('Favourites', 'other_service', 'other/track/1');
  assert.equal(foreign.local, true);
  assert.deepEqual(Array.from(originalCalls), [['Favourites', 'other_service', 'other/track/1']]);
  plugin._uninstallFavouriteHook();
  assert.equal(manager.removeFromFavourites, originalRemove);
});

test('Yandex plugin: после лайка плеер получает состояние, а открытая страница — свежий список', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  const uid = '982870753';
  const messages = [];
  const favourites = [];
  plugin.uid = uid;
  plugin._likedSets = { tracks: {}, albums: {}, artists: {}, playlists: {} };
  plugin._likedSetsAt = Date.now();
  plugin._likedRowsStale = false;
  plugin._favoritesData = null;
  plugin._favoritesDataAt = 0;
  plugin._likedArtists = [];
  plugin.playlists = {};
  plugin.titles = {};
  plugin._currentBrowseUri = 'yandex_music/page/collection';
  plugin.logger = { warn: function () {}, error: function () {} };
  plugin.getI18n = function (key) { return key; };
  plugin.checkUid = async function () { return uid; };
  plugin.browseCache = { get: function () { return undefined; }, set: function () {} };
  plugin.client = { request: { request: async function (options) {
    if (options.method === 'GET') return { result: { library: { tracks: [] } } };
    return { result: 'ok' };
  } } };
  plugin.commandRouter = {
    pushToastMessage: function () {},
    broadcastMessage: function () { messages.push(Array.prototype.slice.call(arguments)); },
    emitFavourites: function (state) { favourites.push(state); }
  };
  let pageTitle = 'Коллекция после добавления';
  plugin.handleBrowseUri = async function (uri) {
    return { navigation: { lists: [{ title: pageTitle, items: [{ uri: uri, title: 'Текущая страница' }] }] } };
  };

  const trackUri = 'yandex_music/track/63750572:10170467@982870753:3';
  const added = await plugin.addToFavourites({ uri: trackUri });
  assert.equal(added.service, 'yandex_music');
  assert.equal(added.uri, trackUri);
  assert.equal(added.favourite, true);
  // urifavourites для добавления backend отправляет по возвращённому состоянию.
  assert.equal(favourites.length, 0);
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], 'pushBrowseLibrary');
  assert.equal(messages[0][1].navigation.lists[0].title, 'Коллекция после добавления');

  pageTitle = 'Коллекция после удаления';
  const removed = await plugin.removeFromFavourites({ uri: trackUri });
  assert.equal(removed.favourite, false);
  assert.equal(favourites.length, 1);
  assert.equal(favourites[0].uri, trackUri);
  assert.equal(favourites[0].favourite, false);
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(messages.length, 2);
  assert.equal(messages[1][0], 'pushBrowseLibrary');
  assert.equal(messages[1][1].navigation.lists[0].title, 'Коллекция после удаления');
});

test('Yandex plugin: полное избранное делится на треки, альбомы, артистов, плейлисты, книги и подкасты', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  plugin.uid = '1';
  plugin.titles = {};
  plugin.playlists = {};
  plugin.logger = { warn: function () {}, error: function () {} };
  plugin._likedSets = {
    tracks: { tm: true, tb: true, tp: true },
    albums: { am: true, ab: true, ap: true },
    artists: { ar: true },
    playlists: { '1:3': true, '5:7': true }
  };
  plugin._likedSetsAt = Date.now();
  plugin._likedRowsStale = false;
  plugin._likedRows = {
    tracks: [
      { id: 'tm', albumId: 'am' },
      { id: 'tb', albumId: 'ab' },
      { id: 'tp', albumId: 'ap' }
    ],
    albums: [{ id: 'am' }, { id: 'ab' }, { id: 'ap' }],
    artists: [{ id: 'ar', name: 'Artist', cover: { uri: 'avatars/ar-%%' } }],
    playlists: [
      { playlist: { uid: 1, kind: 3, title: 'Мне нравится' } },
      { playlist: { uid: 5, kind: 7, title: 'Mix' } }
    ]
  };
  plugin._favoritesData = null;
  plugin._favoritesDataAt = 0;
  plugin._getLikedSets = async function () { return plugin._likedSets; };
  const trackCalls = [];
  const albumCalls = [];
  plugin.client = {
    tracks: {
      getTracks: async function (params) {
        trackCalls.push(params);
        return { result: [
          { id: 'tm', title: 'Song', type: 'music', durationMs: 1000, coverUri: 'covers/tm-%%',
            albums: [{ id: 'am', title: 'Album' }], artists: [{ name: 'Singer' }] },
          { id: 'tb', title: 'Chapter', type: 'audiobook' },
          { id: 'tp', title: 'Episode', type: 'podcast-episode' }
        ] };
      }
    },
    albums: {
      getAlbumsByIds: async function (params) {
        albumCalls.push(params);
        return { result: [
          { id: 'am', title: 'Album', type: 'compilation', coverUri: 'covers/am-%%',
            artists: [{ name: 'Artist' }] },
          { id: 'ab', title: 'Book', type: 'audiobook' },
          { id: 'ap', title: 'Show', type: 'podcast' }
        ] };
      }
    }
  };

  const data = await plugin._getFavorites();
  assert.deepEqual(JSON.parse(JSON.stringify(trackCalls)),
    [{ track_ids: 'tm:am,tb:ab,tp:ap', with_positions: false }]);
  assert.deepEqual(JSON.parse(JSON.stringify(albumCalls)), [{ 'album-ids': 'am,ab,ap' }]);
  assert.deepEqual(Array.from(data.tracks, function (x) { return [x.title, x.type, x.favourite]; }),
    [['Song', 'song', true]]);
  assert.deepEqual(Array.from(data.books, function (x) { return x.title; }), ['Chapter', 'Book']);
  assert.deepEqual(Array.from(data.podcasts, function (x) { return x.title; }), ['Episode', 'Show']);
  assert.deepEqual(Array.from(data.albums, function (x) { return x.title; }), ['Album']);
  assert.deepEqual(Array.from(data.artists, function (x) { return x.title; }), ['Artist']);
  assert.deepEqual(Array.from(data.playlists, function (x) { return x.title; }), ['Mix']);
  assert.equal(data.albums[0].uri, 'yandex_music/album/am');
  assert.equal(data.books[1].uri, 'yandex_music/album/ab');
  assert.equal(data.playlists[0].uri, 'yandex_music/playlist/5:7');
  assert.equal(data.podcasts[0].favourite, true);

  await plugin._getFavorites();
  assert.equal(trackCalls.length, 1);
  assert.equal(albumCalls.length, 1);

  plugin._updateLikedState({ type: 'album', id: 'am' }, false);
  assert.equal(plugin._favoritesData, null);
  assert.equal(plugin._likedRowsStale, true);
});

test('Yandex plugin: «Мои плейлисты» не дублируют сердечки из «Мне нравится»', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  plugin.uid = 'u1';
  plugin.titles = {};
  plugin.playlists = {};
  plugin.logger = { warn: function () {}, error: function () {} };
  plugin.getI18n = function (key) { return key; };
  plugin._getLikedSets = async function () { return {}; };
  plugin._decorateItems = function (items) { return items; };
  plugin.client = {
    user: {
      getPlayLists: async function () {
        return { result: [
          { uid: 'u1', kind: 3, title: 'Мне нравится', cover: {} },
          { uid: 'u1', kind: 5, title: 'Мой плейлист', cover: {} }
        ] };
      }
    }
  };

  const response = await plugin.browseMyPlaylists();
  const items = response.navigation.lists[0].items;
  assert.deepEqual(Array.from(items, function (x) { return x.title; }), ['Мой плейлист']);
  assert.equal(items.some(function (x) { return x.id === 'u1:3'; }), false);
});

test('Yandex plugin: сердечко альбома сохраняется в кэше главной страницы', function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  let stored = {
    root: {
      navigation: { lists: [{ items: [
        { type: 'folder', uri: 'yandex_music/album/43829552', favourite: false }
      ] }] }
    }
  };
  const clone = function (value) { return JSON.parse(JSON.stringify(value)); };
  // Повторяем поведение node-cache: get() возвращает копию, поэтому
  // изменения нужно возвращать через set().
  plugin.browseCache = {
    get: function (key) { return stored[key] === undefined ? undefined : clone(stored[key]); },
    set: function (key, value) { stored[key] = clone(value); }
  };
  plugin.playlists = {};
  plugin._likedSets = { tracks: {}, albums: {}, artists: {}, playlists: {} };
  const album = { type: 'album', id: '43829552' };

  plugin._updateLikedState(album, true);
  assert.equal(plugin.browseCache.get('root').navigation.lists[0].items[0].favourite, true);

  plugin._updateLikedState(album, false);
  assert.equal(plugin.browseCache.get('root').navigation.lists[0].items[0].favourite, false);
});

test('Yandex plugin: корневой каталог — семь тематических папок без отдельного избранного', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  plugin.uid = 'u1';
  plugin.getI18n = function (key) { return key; };
  plugin.checkUid = async function () { return 'u1'; };
  plugin.client = { request: { request: async function () { throw new Error('корень не должен ходить в сеть'); } } };

  const root = await plugin.listRoot();
  const lists = root.navigation.lists;
  assert.equal(lists.length, 1);
  assert.equal(lists[0].title, 'YM');
  assert.deepEqual(Array.from(lists[0].items, function (x) { return x.title; }), [
    'MY_WAVE', 'PAGE_FOR_YOU', 'PAGE_TRENDS', 'PAGE_BOOKS', 'PAGE_PODCASTS', 'PAGE_COLLECTION', 'PAGE_KIDS'
  ]);
  assert.deepEqual(Array.from(lists[0].items, function (x) { return x.uri; }), [
    'yandex_music/page/wave', 'yandex_music/page/foryou',
    'yandex_music/page/trends', 'yandex_music/page/books', 'yandex_music/page/podcasts',
    'yandex_music/page/collection', 'yandex_music/page/kids'
  ]);
  assert.ok(lists[0].items.every(function (x) { return x.type === 'folder'; }));
  const icons = ['my_wave.png', 'for_you.png', 'trends.png', 'books.png',
    'podcasts.png', 'collection.png', 'for_kids.png'];
  assert.deepEqual(Array.from(lists[0].items, function (x) {
    return x.albumart.split('/').pop();
  }), icons);
  icons.forEach(function (icon) {
    assert.ok(fs.existsSync(path.join(__dirname, '../plugins/yandex_music/icons', icon)), icon);
  });
  assert.equal(lists[0].items.some(function (x) { return x.uri.indexOf('/favorites') >= 0; }), false);
});

test('Yandex plugin: страница исполнителя показывает популярные треки и альбомы', async function () {
  const loaded = loadYandexMusic();
  const YandexMusic = loaded.YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  const warnings = [];
  plugin.uid = 'u1';
  plugin.titles = {};
  plugin.playlists = {};
  plugin.browseCache = { get: function () { return undefined; } };
  plugin.logger = { warn: function (x) { warnings.push(x); }, error: function () {} };
  plugin.getI18n = function (key) { return key; };
  plugin._getLikedSets = async function () {
    plugin._likedSets = { tracks: { t1: true }, albums: { al1: true }, artists: {}, playlists: {} };
    return plugin._likedSets;
  };
  plugin.client = {
    artists: {
      getArtistsBriefInfo: async function () { return { result: { artist: { id: '300', name: 'Исполнитель' } } }; },
      getArtistsDirectAlbums: async function () {
        return { result: { albums: [{ id: 'al1', title: 'Альбом', artists: [{ id: '300', name: 'Исполнитель' }] }] } };
      },
      getPopularTracks: async function () { return { result: { tracks: ['t2', 't1'] } }; }
    },
    tracks: {
      getTracks: async function () {
        return { result: [
          { id: 't1', title: 'Первый', albums: [{ id: 'al1', title: 'Альбом' }], artists: [], durationMs: 1000 },
          { id: 't2', title: 'Второй', albums: [], artists: [], durationMs: 2000 }
        ] };
      }
    }
  };
  plugin.playlists.a300 = new loaded.Playlist(plugin.client, 'u1', '300', 'artist', plugin.logger);
  const response = await plugin.browseArtist('300');
  assert.deepEqual(Array.from(response.navigation.lists, function (x) { return x.title; }),
    ['ARTIST_POPULAR', 'ARTIST_ALBUMS']);
  assert.deepEqual(Array.from(response.navigation.lists[0].items, function (x) { return x.name; }),
    ['Второй', 'Первый']);
  assert.deepEqual(Array.from(response.navigation.lists[0].items, function (x) { return x.favourite; }), [false, true]);
  assert.equal(response.navigation.lists[1].items[0].id, 'al1');
  assert.equal(response.navigation.lists[1].items[0].favourite, true);
  assert.equal(warnings.length, 0);
});

test('Yandex plugin: поиск показывает плейлисты, подкасты и треки без ложного folder', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  plugin.uid = 'u1';
  plugin.titles = {};
  plugin.playlists = {};
  plugin.browseCache = { get: function () { return undefined; } };
  plugin.getI18n = function (key) { return key; };
  plugin._getLikedSets = async function () {
    plugin._likedSets = { tracks: { t1: true }, albums: { al1: true }, artists: {}, playlists: { '1:2': true } };
    return plugin._likedSets;
  };
  plugin.client = {
    search: {
      search: async function (text, page, type) {
        assert.equal(text, 'маяк');
        assert.equal(type, 'all');
        return { result: {
          best: { type: 'playlist', result: { uid: 1, kind: 2, title: 'Лучший плейлист', cover: {} } },
          artists: { results: [{ id: 'a1', name: 'Исполнитель' }] },
          albums: { results: [{ id: 'al1', title: 'Альбом', coverUri: 'covers/al-%%', artists: [] }] },
          playlists: { results: [{ uid: 3, kind: 4, title: 'Плейлист', cover: {} }] },
          podcasts: { results: [{ id: 'p1', title: 'Подкаст', coverUri: 'covers/p-%%', artists: [] }] },
          tracks: { results: [{ id: 't1', title: 'Трек', durationMs: 3000, coverUri: 'covers/t-%%' }] }
        } };
      }
    }
  };
  const response = await plugin._search('маяк', 'all');
  assert.deepEqual(Array.from(response.items.filter(function (x) { return x.type === 'title'; }),
    function (x) { return x.title; }), [
    'SEARCH_BEST_SECTION', 'SEARCH_ARTISTS_SECTION', 'SEARCH_ALBUMS_SECTION',
    'SEARCH_PLAYLISTS_SECTION', 'SEARCH_PODCASTS_SECTION', 'SEARCH_SONGS_SECTION'
  ]);
  const song = response.items.find(function (x) { return x.type === 'song'; });
  assert.equal(song.uri, 'yandex_music/track/t1');
  assert.equal(song.favourite, true);
  assert.equal(song.artist, '');
  const best = response.items.find(function (x) { return x.title === 'Лучший плейлист'; });
  // Карточка плейлиста остаётся открываемой, но получает сердечко Volumio.
  assert.equal(best.type, 'folder-with-favourites');
  assert.equal(best.uri, 'yandex_music/playlist/1:2');
  assert.equal(best.favourite, true);
  assert.equal(plugin.titles['1:2'], 'Лучший плейлист');
  assert.ok(response.items.some(function (x) { return x.title === 'Подкаст' && x.uri === 'yandex_music/album/p1'; }));
});

function flacBatchClient(available, failureMessage) {
  const calls = [];
  const set = new Set(available || []);
  return {
    calls: calls,
    client: {
      request: {
        config: { HEADERS: {} },
        request: async function (options) {
          calls.push(options);
          if (options.url !== '/get-file-info/batch') throw new Error('unexpected URL ' + options.url);
          if (failureMessage) throw new Error(failureMessage);
          const ids = String(options.query.trackIds || '').split(',').filter(Boolean);
          return { result: { downloadInfos: ids.map(function (id) {
            if (id === 'preview') return { trackId: id, codec: 'flac-mp4', preview: true };
            return { trackId: id, codec: set.has(id) ? 'flac-mp4' : 'aac-mp4' };
          }) } };
        }
      }
    }
  };
}

function flacPlugin(quality, batch) {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  const warnings = [];
  plugin.warnings = warnings;
  plugin.quality = quality;
  plugin.logger = {
    warn: function (message) { warnings.push(message); },
    info: function () {},
    error: function () {}
  };
  plugin.getI18n = function (key) { return key; };
  plugin.client = batch.client;
  plugin._currentBrowseUri = null;
  plugin.commandRouter = { broadcastMessage: function () {} };
  return plugin;
}

function flacList() {
  return [
    { type: 'folder', uri: 'yandex_music/album/9', title: 'Альбом' },
    { type: 'song', uri: 'yandex_music/track/1:10@20', title: 'Первый FLAC' },
    { type: 'song', uri: 'yandex_music/track/2:10@20', title: 'Только AAC' },
    { type: 'song', uri: 'yandex_music/track/3:30@20', title: 'Второй FLAC' },
    { type: 'song', uri: 'yandex_music/track/preview:10@20', title: 'Превью FLAC' },
    { type: 'song', uri: 'yandex_music/book/55/start?t=1', title: 'Продолжить книгу' },
    { type: 'folder-with-favourites', uri: 'yandex_music/artist/7', title: 'Артист' }
  ];
}

test('Yandex plugin: строгий FLAC оставляет в списке только треки с проверенным FLAC', async function () {
  const batch = flacBatchClient(['1', '3']);
  const plugin = flacPlugin('flac', batch);
  const items = flacList();
  plugin.browsePlaylist = async function (id) {
    assert.equal(id, '10');
    return { navigation: { lists: [{ title: 'Плейлист', items: items.slice() }] } };
  };
  const response = await plugin.handleBrowseUri('yandex_music/playlist/10');
  assert.deepEqual(Array.from(response.navigation.lists[0].items, function (x) { return x.title; }),
    ['Альбом', 'Первый FLAC', 'Второй FLAC', 'Продолжить книгу', 'Артист']);
  assert.equal(batch.calls.length, 1);
  assert.equal(batch.calls[0].url, '/get-file-info/batch');
  assert.equal(batch.calls[0].query.quality, 'lossless');
  assert.deepEqual(batch.calls[0].query.trackIds.split(','), ['1', '2', '3', 'preview']);
  assert.equal(plugin.warnings.length, 0);

  // Остальные режимы качества список не укорачивают и лишних запросов не делают.
  const otherBatch = flacBatchClient([]);
  const auto = flacPlugin('auto', otherBatch);
  auto.browsePlaylist = async function () {
    return { navigation: { lists: [{ title: 'Плейлист', items: items.slice() }] } };
  };
  const full = await auto.handleBrowseUri('yandex_music/playlist/10');
  assert.equal(full.navigation.lists[0].items.length, 7);
  assert.equal(otherBatch.calls.length, 0);
});

test('Yandex plugin: при сбое проверки FLAC строгий список не показывает непроверенные треки', async function () {
  const batch = flacBatchClient([], 'HTTP 500');
  const plugin = flacPlugin('flac', batch);
  plugin.browsePlaylist = async function () {
    return { navigation: { lists: [{ title: 'Плейлист', items: flacList() }] } };
  };
  const response = await plugin.handleBrowseUri('yandex_music/playlist/10');
  assert.deepEqual(Array.from(response.navigation.lists[0].items, function (x) { return x.title; }),
    ['Альбом', 'Продолжить книгу', 'Артист']);
  assert.equal(plugin.warnings.length, 1);
  assert.match(plugin.warnings[0], /HTTP 500/);
});

test('Yandex plugin: поиск в строгом FLAC оставляет только FLAC и убирает пустой раздел песен', async function () {
  const batch = flacBatchClient(['1']);
  const plugin = flacPlugin('flac', batch);
  plugin.uid = 'u1';
  plugin.titles = {};
  plugin.playlists = {};
  plugin._getLikedSets = async function () {
    plugin._likedSets = { tracks: {}, albums: {}, artists: {}, playlists: {} };
    return plugin._likedSets;
  };
  plugin.client.search = {
    search: async function () {
      return { result: {
        artists: { results: [] }, albums: { results: [] }, playlists: { results: [] }, podcasts: { results: [] },
        tracks: { results: [
          { id: '1', title: 'Первый FLAC', durationMs: 1000, coverUri: 'covers/1-%%' },
          { id: '2', title: 'Только AAC', durationMs: 1000, coverUri: 'covers/2-%%' }
        ] }
      } };
    }
  };
  const response = await plugin._search('запрос', 'all');
  assert.deepEqual(Array.from(response.items, function (x) { return x.title; }),
    ['SEARCH_SONGS_SECTION', 'Первый FLAC']);
  assert.equal(response.items[1].type, 'song');
  assert.equal(batch.calls.length, 1);
  assert.deepEqual(batch.calls[0].query.trackIds.split(','), ['1', '2']);

  // Если FLAC не нашёлся ни у одного трека, пустой раздел песен исчезает целиком.
  const emptyBatch = flacBatchClient([]);
  const empty = flacPlugin('flac', emptyBatch);
  empty.uid = 'u1';
  empty.titles = {};
  empty.playlists = {};
  empty._getLikedSets = plugin._getLikedSets;
  empty.client.search = plugin.client.search;
  const none = await empty._search('запрос', 'all');
  assert.deepEqual(Array.from(none.items), []);
  assert.equal(emptyBatch.calls.length, 1);
});

test('Yandex plugin: «играть всё» и пополнение очереди радио в строгом FLAC не добавляют треки без FLAC', async function () {
  const batch = flacBatchClient(['1']);
  const plugin = flacPlugin('flac', batch);
  plugin.uid = 'u1';
  plugin.checkUid = async function () { return 'u1'; };
  const tracks = [
    { type: 'song', uri: 'yandex_music/track/1:10@20', title: 'Первый FLAC' },
    { type: 'song', uri: 'yandex_music/track/2:10@20', title: 'Только AAC' }
  ];
  plugin.playlists = {
    '10': { type: 'album', fetch: async function () { return tracks; } }
  };
  const exploded = await plugin.explodeUri('yandex_music/album/10');
  assert.deepEqual(Array.from(exploded, function (x) { return x.title; }), ['Первый FLAC']);

  const queued = [];
  plugin.commandRouter.addQueueItems = function (items) {
    queued.push.apply(queued, items);
  };
  const radio = {
    type: 'radio',
    new_tracks: [],
    onEndTrack: async function () {},
    fetch: async function () {
      this.new_tracks = tracks.slice();
      return tracks;
    }
  };
  plugin.playlists.radio1 = radio;
  plugin.current_track = {
    playlist_id: 'radio1', track_id: '2@radio1', start: Date.now() - 1000, duration: 1
  };
  plugin.onTrackChanging({ uri: 'yandex_music/track/2@radio1', duration: 1 });
  for (let i = 0; i < 5 && queued.length === 0; i++) {
    await new Promise(function (resolve) { setTimeout(resolve, 5); });
  }
  await new Promise(function (resolve) { setTimeout(resolve, 5); });
  assert.deepEqual(JSON.parse(JSON.stringify(queued)),
    [{ uri: 'yandex_music/track/1:10@20', service: 'yandex_music' }]);
  assert.equal(batch.calls.length, 2);
});

function pagePlugin() {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  plugin.uid = 'u1';
  plugin.titles = {};
  plugin.logger = { warn: function () {}, error: function () {} };
  plugin.getI18n = function (key) { return key; };
  plugin.checkUid = async function () { return 'u1'; };
  plugin._decorateItems = async function () {};
  plugin._getLikedSets = async function () { return { tracks: {}, albums: {}, artists: {}, playlists: {} }; };
  return plugin;
}

test('Yandex plugin: «Моя Волна» открывается как папка с волнами по категориям', async function () {
  const plugin = pagePlugin();
  const requests = [];
  plugin.client = { request: { request: async function (options) {
    requests.push(options.url);
    assert.equal(options.method, 'GET');
    assert.equal(options.url, '/landing-blocks/waves');
    return { result: { waves: [
      { id: 'mix', items: [{ title: 'Русский рок', stationId: 'genre:rusrock', compactImageUrl: 'covers/rock-%%' }] },
      { id: 'mood', items: [{ title: 'Спокойное', stationId: 'mood:calm', compactImageUrl: 'covers/calm-%%' }] }
    ] } };
  } } };
  const response = await plugin.browsePage('wave');
  assert.deepEqual(requests, ['/landing-blocks/waves']);
  const lists = response.navigation.lists;
  assert.deepEqual(Array.from(lists, function (x) { return x.title; }),
    ['MY_WAVE', 'WAVE_POPULAR', 'WAVE_MOOD']);
  assert.equal(lists[0].items[0].uri, 'yandex_music/radio/user:onyourwave');
  assert.equal(lists[1].items[0].uri, 'yandex_music/radio/genre:rusrock');
  assert.equal(lists[1].items[0].albumart, 'https://covers/rock-200x200');
  assert.equal(lists[1].items[0].title, 'Русский рок');
});

test('Yandex plugin: «Моя Волна» показывает настоящие обложки волн, а не общую заглушку', async function () {
  const plugin = pagePlugin();
  plugin.client = { request: { request: async function () {
    return { result: { waves: [
      { id: 'mix', items: [
        {
          title: 'Русский рок', stationId: 'genre:rusrock',
          compactImageUrl: 'music-avatars.music.yandex.net/blank/%%',
          agent: { cover: { uri: 'https://avatars.mds.yandex.net/get-music/rock/%%' } }
        },
        {
          title: 'Авторская песня', stationId: 'genre:bard',
          compactImageUrl: 'music-avatars.music.yandex.net/blank/%%',
          agent: { cover: { uri: 'avatars.mds.yandex.net/get-music/bard/%%' } }
        },
        { title: 'Без обложки', stationId: 'mood:plain', compactImageUrl: 'covers/fallback-%%' }
      ] }
    ] } };
  } } };
  const response = await plugin.browsePage('wave');
  const items = response.navigation.lists[1].items;
  assert.equal(items[0].albumart, 'https://avatars.mds.yandex.net/get-music/rock/200x200');
  // Схема в ответе может отсутствовать. Она должна добавиться один раз.
  assert.equal(items[1].albumart, 'https://avatars.mds.yandex.net/get-music/bard/200x200');
  assert.equal(items[2].albumart, 'https://covers/fallback-200x200');
  assert.equal(new Set(Array.from(items, function (x) { return x.albumart; })).size, 3);
});

test('Yandex plugin: скрытые группы и отдельные потоки исчезают из «Моей Волны»', async function () {
  const plugin = pagePlugin();
  const values = {};
  values[Pages.waveGroupSetting('language')] = false;
  values[Pages.waveSetting('genre:bard')] = 'false';
  values[Pages.waveSetting('mood:calm')] = 0;
  plugin.config = { get: function (key) { return values[key]; } };
  plugin.client = { request: { request: async function () {
    return { result: { waves: [
      { id: 'mix', items: [
        { title: 'Русский рок', stationId: 'genre:rusrock' },
        { title: 'Авторская песня', stationId: 'genre:bard' }
      ] },
      { id: 'language', items: [{ title: 'Русский', stationId: 'local-language:russian' }] },
      { id: 'mood', items: [
        { title: 'Спокойное', stationId: 'mood:calm' },
        { title: 'Весёлое', stationId: 'mood:happy' }
      ] }
    ] } };
  } } };
  const response = await plugin.browsePage('wave');
  const lists = response.navigation.lists;
  assert.deepEqual(Array.from(lists, function (x) { return x.title; }), [
    'MY_WAVE', 'WAVE_POPULAR', 'WAVE_MOOD'
  ]);
  assert.deepEqual(Array.from(lists[1].items, function (x) { return x.title; }), ['Русский рок']);
  assert.deepEqual(Array.from(lists[2].items, function (x) { return x.title; }), ['Весёлое']);
  assert.equal(lists[0].items[0].uri, 'yandex_music/radio/user:onyourwave');
});

test('Yandex plugin: ключи видимости волн безопасны для конфига и не совпадают', function () {
  assert.equal(Pages.waveGroupSetting('mix'), 'show_wave_group_' + Pages.waveKey('mix'));
  assert.match(Pages.waveSetting('genre:rusrock'), /^show_wave_[A-Za-z0-9_-]+$/);
  assert.match(Pages.waveGroupSetting('mood:calm'), /^show_wave_group_[A-Za-z0-9_-]+$/);
  assert.notEqual(Pages.waveSetting('genre:a/b'), Pages.waveSetting('genre:a_b'));
  assert.notEqual(Pages.waveSetting('genre:rusrock'), Pages.waveGroupSetting('genre:rusrock'));
  assert.deepEqual(Pages.waveCatalog({ waves: [
    { id: 'mix', items: [{ title: 'Русский рок', stationId: 'genre:rusrock' }, { title: 'Без id' }] },
    { id: 'empty', items: [] }
  ] }), [{ id: 'mix', title: '', items: [{ id: 'genre:rusrock', title: 'Русский рок' }] }]);
});

test('Yandex plugin: сохранение видимости волн приводит значения к boolean и обновляет страницу', async function () {
  const plugin = pagePlugin();
  const mixGroup = Pages.waveGroupSetting('mix');
  const rusrock = Pages.waveSetting('genre:rusrock');
  const bard = Pages.waveSetting('genre:bard');
  const values = { [mixGroup]: true, [rusrock]: true, [bard]: true, show_section_kids: true };
  plugin.config = {
    get: function (key) { return values[key]; },
    set: function (key, value) { values[key] = value; }
  };
  let refreshes = 0;
  plugin._refreshCurrentPage = function () { refreshes++; };
  const toasts = [];
  plugin.commandRouter = { pushToastMessage: function () { toasts.push(Array.from(arguments)); } };
  await plugin.configWavesSave({
    [mixGroup]: 'false',
    [rusrock]: 'true',
    [bard]: 0,
    show_section_kids: false,
    'show_wave_bad.key': false,
    show_wave_: false
  });
  assert.equal(values[mixGroup], false);
  assert.equal(values[rusrock], true);
  assert.equal(values[bard], false);
  assert.equal(values.show_section_kids, true);
  assert.equal(Object.prototype.hasOwnProperty.call(values, 'show_wave_bad.key'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(values, 'show_wave_'), false);
  assert.equal(typeof values[rusrock], 'boolean');
  assert.equal(refreshes, 1);
  assert.deepEqual(toasts, [['success', 'YM', 'WAVE_FILTERS_SAVED']]);
});

test('Yandex plugin: разделы книг и подкастов собирают альбомы с обложками', async function () {
  const plugin = pagePlugin();
  plugin.client = { request: { request: async function (options) {
    if (options.url.indexOf('top100_podcasts') >= 0) {
      return { result: { items: [{ data: {
        album: { id: 'p1', title: 'Подкаст', cover: { uri: 'covers/podcast-%%' } },
        artists: [{ id: 'a1', name: 'Ведущий' }]
      } }] } };
    }
    if (options.url.indexOf('new_episodes_web') >= 0) {
      return { playlist: { uid: 7, kind: 8, title: 'Новые выпуски', cover: {} } };
    }
    return { items: [] };
  } } };
  const response = await plugin.browsePage('podcasts');
  const lists = response.navigation.lists;
  assert.deepEqual(Array.from(lists, function (x) { return x.title; }), ['PODCASTS_TOP', 'PODCASTS_NEW']);
  assert.equal(lists[0].items[0].uri, 'yandex_music/album/p1');
  assert.equal(lists[0].items[0].type, 'folder');
  assert.equal(lists[0].items[0].artist, 'Ведущий');
  assert.equal(lists[0].items[0].albumart, 'https://covers/podcast-200x200');
  assert.equal(lists[1].items[0].uri, 'yandex_music/playlist/7:8');
  assert.equal(plugin.titles['7:8'], 'Новые выпуски');
});

test('Yandex plugin: «Детям» объединяет две подборки и не падает без одной секции', async function () {
  const plugin = pagePlugin();
  const warnings = [];
  plugin.logger.warn = function (text) { warnings.push(text); };
  plugin.client = { request: { request: async function (options) {
    if (options.url.indexOf('Promotions_main_child') >= 0) {
      return { promotions: [{ title: 'Мультфильмы', action: { weblink: '/album/42' }, imageUrl: 'covers/cartoon-%%' }] };
    }
    if (options.url.indexOf('ITOGI_KIDS_PROMOTION') >= 0) {
      return { promotions: [{ title: 'Сказки', action: { weblink: '/playlist/7:8' }, imageUrl: 'covers/tales-%%' }] };
    }
    if (options.url.indexOf('kids_songs_new') >= 0) {
      return { items: [{ data: { album: { id: 's1', title: 'Песенка', cover: { uri: 'covers/song-%%' } }, artists: [] } }] };
    }
    if (options.url.indexOf('kids_playlist_winter') >= 0) {
      return { items: [{ data: { playlist: { uid: 2, kind: 3, title: 'Зимние сказки', cover: {} } } }] };
    }
    if (options.url.indexOf('2026_editors_choice_kids') >= 0) {
      throw new Error('сервис недоступен');
    }
    return {};
  } } };
  const response = await plugin.browsePage('kids');
  const lists = response.navigation.lists;
  assert.deepEqual(Array.from(lists, function (x) { return x.title; }),
    ['KIDS_BEST', 'KIDS_SONGS', 'KIDS_PLAYLISTS']);
  assert.deepEqual(Array.from(lists[0].items, function (x) { return x.uri; }),
    ['yandex_music/album/42', 'yandex_music/playlist/7:8']);
  assert.equal(lists[0].items[0].albumart, 'https://covers/cartoon-200x200');
  assert.equal(lists[1].items[0].album, 'Песенка');
  assert.equal(lists[2].items[0].uri, 'yandex_music/playlist/2:3');
  assert.equal(warnings.length, 1);
});

test('Yandex plugin: «Тренды» заменяют превью чарта полным плейлистом', async function () {
  const plugin = pagePlugin();
  plugin.client = {
    request: { request: async function (options) {
      if (options.url === '/landing/block/chart') {
        return { chart: { uid: 414787002, kind: 1076, tracks: [{ track: { id: 'p', title: 'Превью' } }] } };
      }
      return {};
    } },
    playlists: { getPlaylistById: async function (uid, kind) {
      assert.equal(uid, 414787002);
      assert.equal(kind, 1076);
      return { result: { tracks: [{ id: 'full', title: 'Полный чарт', durationMs: 120000 }] } };
    } }
  };
  const response = await plugin.browsePage('trends');
  assert.equal(response.navigation.lists.length, 1);
  const chart = response.navigation.lists[0];
  assert.equal(chart.title, 'CHART_TITLE');
  assert.equal(chart.items.length, 1);
  assert.equal(chart.items[0].title, 'Полный чарт');
  assert.equal(chart.items[0].duration, 120);
});

test('Yandex plugin: «Коллекция» собирает все разделы сердечек по отдельности и убирает дубль «Мне нравится»', async function () {
  const plugin = pagePlugin();
  plugin._getFavorites = async function () {
    return {
      tracks: [{ uri: 'yandex_music/track/t1', title: 'Трек' }],
      artists: [{ uri: 'yandex_music/artist/a1', title: 'Артист' }],
      playlists: [{ uri: 'yandex_music/playlist/5:7', title: 'Любимый плейлист' }],
      albums: [{ uri: 'yandex_music/album/al1', title: 'Альбом' }],
      books: [{ uri: 'yandex_music/album/b1', title: 'Книга' }],
      podcasts: [{ uri: 'yandex_music/album/p1', title: 'Подкаст' }]
    };
  };
  plugin.client = { user: { getPlayLists: async function (uid) {
    assert.equal(uid, 'u1');
    return { result: [
      { uid: 'u1', kind: 3, title: 'Мне нравится', cover: {} },
      { uid: 'u1', kind: 5, title: 'Мой плейлист', cover: {} }
    ] };
  } } };
  const response = await plugin.browsePage('collection');
  const lists = response.navigation.lists;
  assert.deepEqual(Array.from(lists, function (x) { return x.title; }), [
    'COLLECTION_TRACKS', 'FAVORITE_ARTISTS', 'MY_PLAYLISTS', 'FAVORITE_PLAYLISTS',
    'FAVORITE_ALBUMS', 'FAVORITE_BOOKS', 'FAVORITE_PODCASTS'
  ]);
  assert.deepEqual(Array.from(lists[2].items, function (x) { return x.title; }), ['Мой плейлист']);
  assert.deepEqual(Array.from(lists[3].items, function (x) { return x.title; }), ['Любимый плейлист']);
  assert.deepEqual(Array.from(lists[5].items, function (x) { return x.title; }), ['Книга']);
  assert.deepEqual(Array.from(lists[6].items, function (x) { return x.title; }), ['Подкаст']);
});

test('Yandex plugin: разделы требуют вход и отклоняют неизвестный адрес', async function () {
  const plugin = pagePlugin();
  plugin.checkUid = async function () { return false; };
  const login = await plugin.browsePage('books');
  assert.equal(login.navigation.lists[0].title, 'PAGE_LOGIN');
  assert.equal(login.navigation.lists[0].items.length, 0);
  await assert.rejects(plugin.browsePage('unknown'), /unknown_page/);
});

test('Yandex plugin: скрытые переключателями разделы исчезают из корня, остальные остаются', async function () {
  const plugin = pagePlugin();
  const values = { show_section_kids: false, show_section_collection: 'false', show_section_books: 0 };
  plugin.config = { get: function (key) { return values[key]; } };
  const root = await plugin.listRoot();
  assert.deepEqual(Array.from(root.navigation.lists[0].items, function (x) { return x.title; }), [
    'MY_WAVE', 'PAGE_FOR_YOU', 'PAGE_TRENDS', 'PAGE_PODCASTS'
  ]);
  // Отсутствие ключей в старых установках и нестандартные булевы значения.
  for (const value of [undefined, null, true, 'true', 1, '1']) {
    assert.equal(Pages.sectionVisible(value), true);
  }
  for (const value of [false, 'false', 0, '0']) {
    assert.equal(Pages.sectionVisible(value), false);
  }
  assert.equal(Pages.sectionSetting('kids'), 'show_section_kids');
});

test('Yandex plugin: скрытый раздел нельзя открыть по прямой ссылке без запроса к Яндексу', async function () {
  const plugin = pagePlugin();
  plugin.config = { get: function (key) {
    return key === 'show_section_kids' || key === 'show_section_books' ? false : undefined;
  } };
  let requests = 0;
  plugin.client = { request: { request: async function () { requests++; throw new Error('сеть не нужна'); } } };
  await assert.rejects(plugin.browsePage('kids'), /section_disabled/);
  await assert.rejects(plugin.handleBrowseUri('yandex_music/page/books'), /section_disabled/);
  assert.equal(requests, 0);
});

test('Yandex plugin: сохранение разделов приводит значения к boolean, сбрасывает кэш и обновляет главную', async function () {
  const plugin = pagePlugin();
  const values = { show_section_wave: true, show_section_kids: true };
  plugin.config = {
    get: function (key) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined; },
    set: function (key, value) { values[key] = value; }
  };
  const cleared = [];
  plugin.browseCache = { del: function (key) { cleared.push(key); } };
  const toasts = [];
  plugin.commandRouter = { pushToastMessage: function () { toasts.push(Array.from(arguments)); } };
  let refreshes = 0;
  plugin._refreshCurrentPage = function () { refreshes++; };

  await plugin.configSectionsSave({
    show_section_kids: false,
    show_section_books: 'false',
    show_section_wave: 'true',
    show_section_podcasts: 1,
    show_section_collection: true
  });
  assert.equal(values.show_section_kids, false);
  assert.equal(values.show_section_books, false);
  assert.equal(values.show_section_wave, true);
  assert.equal(values.show_section_podcasts, true);
  assert.equal(values.show_section_collection, true);
  assert.equal(Object.prototype.hasOwnProperty.call(values, 'show_section_foryou'), false);
  assert.equal(typeof values.show_section_podcasts, 'boolean');
  assert.deepEqual(cleared, ['root']);
  assert.deepEqual(refreshes, 1);
  assert.deepEqual(toasts, [['success', 'YM', 'SECTIONS_SAVED']]);

  const root = await plugin.listRoot();
  assert.deepEqual(Array.from(root.navigation.lists[0].items, function (x) { return x.title; }), [
    'MY_WAVE', 'PAGE_FOR_YOU', 'PAGE_TRENDS', 'PAGE_PODCASTS', 'PAGE_COLLECTION'
  ]);
});

test('Yandex UI: в настройках есть секция с семью переключателями разделов и их текущими значениями', async function () {
  const loaded = loadYandexMusic();
  const plugin = Object.create(loaded.YandexMusic.prototype);
  plugin.config = { get: function (key, fallback) {
    if (key === 'show_section_kids') return false;
    return fallback;
  } };
  const uiTemplate = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/yandex_music/UIConfig.json'), 'utf8'));
  plugin.commandRouter = {
    sharedVars: { get: function () { return 'ru'; } },
    i18nJson: function () { return loaded.kew.resolve(uiTemplate); }
  };
  plugin.logger = { warn: function () {}, error: function () {} };
  plugin.quality = 'auto';
  plugin.i18n = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/yandex_music/i18n/strings_ru.json'), 'utf8'));
  plugin.i18nDefaults = plugin.i18n;

  const conf = await plugin.getUIConfig();
  assert.deepEqual(Array.from(conf.sections, function (x) { return x.id; }), [
    'section_account', 'section_playback', 'yandex_music_sections', 'yandex_music_wave_groups',
    'yandex_music_updates', 'yandex_music_diagnostics'
  ]);
  const section = conf.sections.find(function (x) { return x.id === 'yandex_music_sections'; });
  assert.equal(section.label, 'Разделы на главной');
  assert.equal(section.onSave.method, 'configSectionsSave');
  assert.equal(section.onSave.endpoint, 'music_service/yandex_music');
  assert.equal(section.saveButton.label, 'Сохранить');
  assert.deepEqual(Array.from(section.saveButton.data), Array.from(Pages.ROOT_PAGES, function (x) {
    return 'show_section_' + x.id;
  }));
  assert.equal(section.content.length, 7);
  assert.ok(section.content.every(function (x) { return x.type === 'boolean' && x.element === 'switch'; }));
  assert.deepEqual(Array.from(section.content, function (x) { return x.label; }), [
    'Моя Волна', 'Для Вас', 'Тренды', 'Книги', 'Подкасты', 'Коллекция', 'Детям'
  ]);
  assert.deepEqual(Array.from(section.content, function (x) { return x.value; }),
    [true, true, true, true, true, true, false]);

  // Без сохранённого каталога остаются переключатели групп и понятное
  // объяснение, почему списка отдельных потоков пока нет.
  const waves = conf.sections.find(function (x) { return x.id === 'yandex_music_wave_groups'; });
  assert.equal(waves.content.length, 7);
  assert.ok(waves.content.slice(0, 6).every(function (x) {
    return x.type === 'boolean' && x.element === 'switch' && x.value === true;
  }));
  assert.equal(waves.content[6].element, 'text');
  assert.equal(waves.content[6].label, plugin.i18n.WAVE_FILTER_NO_LIST);
});

test('Yandex UI: настройки «Моей Волны» показывают актуальные группы и отдельные потоки', async function () {
  const loaded = loadYandexMusic();
  const plugin = Object.create(loaded.YandexMusic.prototype);
  plugin.config = { get: function (key, fallback) {
    if (key === Pages.waveGroupSetting('mood')) return false;
    if (key === Pages.waveSetting('mood:calm')) return 'false';
    if (key === Pages.waveSetting('mood:happy')) return true;
    return fallback;
  } };
  const uiTemplate = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/yandex_music/UIConfig.json'), 'utf8'));
  plugin.commandRouter = {
    sharedVars: { get: function () { return 'ru'; } },
    i18nJson: function () { return loaded.kew.resolve(uiTemplate); }
  };
  plugin.logger = { warn: function () {}, error: function () {} };
  plugin.quality = 'auto';
  plugin.i18n = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/yandex_music/i18n/strings_ru.json'), 'utf8'));
  plugin.i18nDefaults = plugin.i18n;
  const requests = [];
  plugin.client = { request: { request: async function (options) {
    requests.push(options.url);
    return { result: { waves: [
      { id: 'mix', items: [{ title: 'Русский рок', stationId: 'genre:rusrock' }] },
      { id: 'mood', items: [
        { title: 'Спокойное', stationId: 'mood:calm' },
        { title: 'Весёлое', stationId: 'mood:happy' }
      ] }
    ] } };
  } } };

  const conf = await plugin.getUIConfig();
  assert.deepEqual(requests, ['/landing-blocks/waves']);
  assert.deepEqual(Array.from(conf.sections, function (x) { return x.id; }), [
    'section_account', 'section_playback', 'yandex_music_sections', 'yandex_music_wave_groups',
    'yandex_music_wave_items_' + Pages.waveKey('mix'),
    'yandex_music_wave_items_' + Pages.waveKey('mood'),
    'yandex_music_updates', 'yandex_music_diagnostics'
  ]);
  const groups = conf.sections.find(function (x) { return x.id === 'yandex_music_wave_groups'; });
  assert.equal(groups.label, 'Группы «Моей Волны»');
  assert.equal(groups.onSave.method, 'configWavesSave');
  assert.equal(groups.onSave.endpoint, 'music_service/yandex_music');
  assert.deepEqual(Array.from(groups.saveButton.data), [
    Pages.waveGroupSetting('mix'), Pages.waveGroupSetting('mood')
  ]);
  assert.deepEqual(Array.from(groups.content, function (x) { return x.label; }), [
    'Показывать: Популярное', 'Показывать: Под настроение'
  ]);
  assert.deepEqual(Array.from(groups.content, function (x) { return x.value; }), [true, false]);

  const mood = conf.sections.find(function (x) {
    return x.id === 'yandex_music_wave_items_' + Pages.waveKey('mood');
  });
  assert.equal(mood.label, 'Моя Волна — Под настроение');
  assert.equal(mood.onSave.method, 'configWavesSave');
  assert.deepEqual(Array.from(mood.saveButton.data), [
    Pages.waveSetting('mood:calm'), Pages.waveSetting('mood:happy')
  ]);
  assert.deepEqual(Array.from(mood.content, function (x) { return x.label; }), ['Спокойное', 'Весёлое']);
  assert.deepEqual(Array.from(mood.content, function (x) { return x.value; }), [false, true]);
  assert.ok(mood.content.every(function (x) { return x.type === 'boolean' && x.element === 'switch'; }));
});

test('Yandex audiobooks: глава помечается книгой, закладка сохраняется и предлагает продолжение', async function () {
  const bookPlaylist = new Playlist({}, 'u', 'book1', 'album');
  const chapter1 = bookPlaylist.trackToSong({ id: '101', title: 'Глава 1', durationMs: 100000 },
    { id: 'book1', title: 'Книга', type: 'audiobook' }, null, 'book1');
  const chapter2 = bookPlaylist.trackToSong({ id: '102', title: 'Глава 2', durationMs: 100000 },
    { id: 'book1', title: 'Книга', type: 'audiobook' }, null, 'book1');
  const ordinary = bookPlaylist.trackToSong({ id: '103', title: 'Песня', durationMs: 100000 },
    { id: 'album1', title: 'Альбом', type: 'album' }, null, 'album1');
  assert.equal(chapter1.isAudiobook, true);
  assert.equal(chapter1.bookId, 'book1');
  assert.equal(ordinary.isAudiobook, false);
  assert.equal(ordinary.bookId, '');

  const loaded = loadYandexMusic();
  const YandexMusic = loaded.YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  const dir = fs.mkdtempSync(path.join(__dirname, '.yandex-book-test-'));
  const file = path.join(dir, 'book_state.json');
  plugin.logger = { warn: function () {}, info: function () {} };
  plugin._bookState = Bookmarks.emptyState();
  plugin._bookStatePath = file;
  plugin._streamToTrack = { 'http://127.0.0.1:6601/book-stream': '101' };
  plugin.i18n = { BOOK_START: 'Начать книгу', BOOK_RESUME: 'Продолжить с закладки' };
  plugin.toString = function () {};
  plugin.getI18n = function (key) { return plugin.i18n[key] || key; };
  plugin.commandRouter = { stateMachine: { getState: function () {
    return { status: 'play', uri: 'http://127.0.0.1:6601/book-stream', seek: 32500, duration: 100 };
  } } };
  try {
    plugin._rememberBookTracks([chapter1, chapter2, ordinary]);
    assert.deepEqual(Array.from(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).chapters)), ['101', '102']);
    plugin._saveBookMarkNow();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.books.book1.chapterId, '101');
    assert.equal(saved.books.book1.seek, 32);

    const p = { playlist_id: 'book1', title: 'Книга' };
    const row = plugin._makeBookStartRow(p, [chapter1, chapter2]);
    assert.equal(row.uri, 'yandex_music/book/book1/resume?t=' + row.uri.split('t=')[1]);
    assert.equal(row.name, 'Продолжить с закладки');
    assert.equal(row.artist, 'Глава 1');

    plugin.playlists = { book1: { playlist_id: 'book1', fetch: function () { return loaded.kew.resolve([chapter1, chapter2]); } } };
    const resumed = await plugin._explodeBook('book1', 'resume');
    assert.equal(resumed.length, 2);
    assert.match(resumed[0].uri, /^yandex_music\/track\/101:/);
    assert.equal(resumed[0].resumeBookId, 'book1');
    assert.ok(resumed[0].resumeSeek > 17 && resumed[0].resumeSeek <= 32);
    assert.equal(resumed[1], chapter2);
    const started = await plugin._explodeBook('book1', 'start');
    assert.equal(started[0], chapter1);
    assert.equal(started[0].resumeSeek, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Yandex audiobooks: закладка берёт реальную позицию MPD, а не таймер Volumio после перемотки', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  const dir = fs.mkdtempSync(path.join(__dirname, '.yandex-book-test-'));
  const file = path.join(dir, 'book_state.json');
  plugin.logger = { warn: function () {}, info: function () {} };
  plugin._bookState = Bookmarks.emptyState();
  plugin._bookStatePath = file;
  plugin._streamToTrack = { 'http://127.0.0.1:6601/book-stream': '101' };
  const commands = [];
  const liveState = { status: 'play', uri: 'http://127.0.0.1:6601/book-stream', seek: 38368, duration: 311 };
  plugin.commandRouter = { stateMachine: { getState: function () { return liveState; } } };
  let mpdStatus = { state: 'play', elapsed: '119.250', duration: '311.000' };
  plugin.mpdPlugin = {
    sendMpdCommand: async function (command) {
      commands.push(command);
      return mpdStatus;
    }
  };
  try {
    plugin._rememberBookTracks([{
      isAudiobook: true, uri: 'yandex_music/track/101@book1', bookId: 'book1',
      title: 'Глава 1', album: 'Книга', duration: 311
    }]);
    // После восстановления закладки MPD уже на 119 секунде, а getState()
    // продолжает показывать локальный таймер Volumio (38 секунд).
    const mark = await plugin._saveBookMarkNow();
    assert.deepEqual(commands, ['status']);
    assert.equal(mark.seek, 119);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).books.book1.seek, 119);

    // Пауза могла примениться до ответа status — позицию всё равно сохраняем.
    mpdStatus = { state: 'pause', elapsed: '122.800', duration: '311.000' };
    const paused = await plugin._saveBookMarkNow();
    assert.equal(paused.seek, 122);

    // Если за время запроса глава сменилась, старую позицию не приписываем новой.
    plugin.mpdPlugin.sendMpdCommand = async function () {
      liveState.uri = 'http://127.0.0.1:6601/other-book-stream';
      plugin._streamToTrack[liveState.uri] = '102';
      return { state: 'play', elapsed: '5.000', duration: '311.000' };
    };
    const skipped = await plugin._saveBookMarkNow();
    assert.equal(skipped, null);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).books.book1.seek, 122);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Yandex audiobooks: перемотка в миллисекундах после старта главы отменяется при смене трека', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  const seeks = [];
  var logged = [];
  plugin.logger = { warn: function () {}, info: function (line) { logged.push(line); } };
  plugin.mpdPlugin = { seek: async function (position) { seeks.push(position); } };
  let pushes = 0;
  plugin.commandRouter = { stateMachine: {
    currentSeek: 4000,
    pushState: function () { pushes++; return Promise.resolve(); }
  } };
  plugin._bookSeekSeq = 5;
  const track = { resumeBookId: 'book1', resumeSeek: 27 };
  const cancelled = plugin._applyBookSeek(track, 5);
  plugin._bookSeekSeq++;
  await cancelled;
  assert.deepEqual(seeks, []);
  await plugin._applyBookSeek(track, 6);
  assert.deepEqual(seeks, [27000]);
  assert.equal(plugin.commandRouter.stateMachine.currentSeek, 27000);
  assert.equal(pushes, 1);
  assert.ok(logged.some(function (line) { return line.indexOf('27 с') !== -1; }));
  await plugin._applyBookSeek({}, 7);
  assert.deepEqual(seeks, [27000]);

  await plugin.seek(123000);
  assert.deepEqual(seeks, [27000, 123000]);
  assert.equal(plugin.commandRouter.stateMachine.currentSeek, 123000);
  assert.equal(pushes, 2);
});

test('Yandex diagnostics: switch, redaction, durable writes and rotation', async function () {
  const dir = fs.mkdtempSync(path.join(__dirname, '.yandex-diagnostics-test-'));
  try {
    const file = path.join(dir, 'diagnostic.log');
    const proc = new EventEmitter();
    const calls = [];
    const logger = {
      info: function () { calls.push(['info'].concat(Array.from(arguments))); },
      warn: function () { calls.push(['warn'].concat(Array.from(arguments))); },
      error: function () { calls.push(['error'].concat(Array.from(arguments))); }
    };
    const d = new DiagnosticLog({ file: file, maxBytes: 5000, maxBackups: 2, process: proc });
    d.setSecret('secret-login-token');
    const wrapped = d.wrapLogger(logger);
    wrapped.error('before enable');
    assert.equal(fs.existsSync(file), false);
    assert.equal(calls.length, 1);

    const loaded = loadYandexMusic();
    const plugin = Object.create(loaded.YandexMusic.prototype);
    plugin.i18n = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/yandex_music/i18n/strings_ru.json'), 'utf8'));
    plugin.i18nDefaults = plugin.i18n;
    const toasts = [];
    const values = { diagnostic_log: false };
    plugin.config = {
      get: function (key, fallback) { return values[key] === undefined ? fallback : values[key]; },
      set: function (key, value) { values[key] = value; }
    };
    plugin.commandRouter = { pushToastMessage: function () { toasts.push(Array.from(arguments)); } };
    plugin._diagnostics = d;
    const section = plugin._diagnosticsUIConfig();
    assert.equal(section.id, 'yandex_music_diagnostics');
    assert.equal(section.label, 'Диагностика');
    assert.equal(section.onSave.method, 'configDiagnosticsSave');
    assert.deepEqual(Array.from(section.saveButton.data), ['diagnostic_log']);
    assert.equal(section.content[0].id, 'diagnostic_log');
    assert.equal(section.content[0].element, 'switch');
    assert.equal(section.content[0].value, false);
    assert.ok(section.description.indexOf(file) !== -1);

    await plugin.configDiagnosticsSave({ diagnostic_log: true });
    assert.equal(values.diagnostic_log, true);
    assert.equal(d.enabled, true);
    assert.equal(plugin._diagnosticsUIConfig().content[0].value, true);
    assert.equal(toasts[toasts.length - 1][2], 'Журнал ошибок включён');

    wrapped.error('OAuth failed', new Error('boom https://api.example/stream?token=topsecret Authorization: Bearer abc.def password=hunter2'));
    wrapped.warn('token=inspect42 secret-login-token still here');
    wrapped.info('ordinary message');
    let text = fs.readFileSync(file, 'utf8');
    assert.ok(text.indexOf('[ERROR]') !== -1);
    assert.ok(text.indexOf('Error: boom') !== -1);
    assert.ok(text.indexOf('[WARN]') !== -1);
    assert.ok(text.indexOf('[INFO]') !== -1);
    for (const leaked of ['topsecret', 'abc.def', 'hunter2', 'inspect42', 'secret-login-token']) {
      assert.equal(text.indexOf(leaked), -1, 'secret leaked: ' + leaked);
    }
    assert.ok(text.indexOf('[REDACTED]') !== -1);
    const errorCall = calls.find(function (entry) { return entry[0] === 'error' && entry[1] === 'OAuth failed'; });
    assert.ok(errorCall && errorCall[2] instanceof Error, 'original logger receives the Error object');
    assert.equal(proc.listenerCount('uncaughtExceptionMonitor'), 1);
    assert.equal(proc.listenerCount('exit'), 1);

    await plugin.configDiagnosticsSave({ diagnostic_log: false });
    assert.equal(values.diagnostic_log, false);
    const before = fs.readFileSync(file, 'utf8');
    wrapped.error('after disable');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(proc.listenerCount('uncaughtExceptionMonitor'), 0);
    assert.equal(proc.listenerCount('warning'), 0);
    assert.equal(proc.listenerCount('exit'), 0);

    const crashFile = path.join(dir, 'crash.log');
    const crashProc = new EventEmitter();
    crashProc.pid = 4321;
    crashProc.uptime = function () { return 12; };
    crashProc.memoryUsage = function () { return { rss: 64 * 1048576, heapUsed: 8 * 1048576 }; };
    let handledRejections = 0;
    crashProc.on('unhandledRejection', function () { handledRejections++; });
    const crash = new DiagnosticLog({ file: crashFile, process: crashProc });
    crash.setEnabled(true);
    crashProc.emit('uncaughtExceptionMonitor', new Error('fatal crash'), 'uncaughtException');
    crashProc.emit('unhandledRejection', new Error('rejected task'), Promise.resolve());
    crashProc.emit('warning', new Error('slow warning'));
    crashProc.emit('exit', 7);
    const crashText = fs.readFileSync(crashFile, 'utf8');
    assert.ok(crashText.indexOf('fatal crash') !== -1);
    assert.ok(crashText.indexOf('[uncaughtException') !== -1);
    assert.ok(crashText.indexOf('rejected task') !== -1);
    assert.ok(crashText.indexOf('[WARN]') !== -1);
    assert.ok(crashText.indexOf('slow warning') !== -1);
    assert.ok(crashText.indexOf('process exit, code=7') !== -1);
    assert.ok(crashText.indexOf('pid 4321') !== -1);
    assert.ok(crashText.indexOf('rss 64MB') !== -1);
    assert.equal(handledRejections, 1);
    crash.setEnabled(false);
    assert.equal(crashProc.listenerCount('uncaughtExceptionMonitor'), 0);
    assert.equal(crashProc.listenerCount('unhandledRejection'), 1);

    const rotatedFile = path.join(dir, 'rotated.log');
    const rotated = new DiagnosticLog({ file: rotatedFile, maxBytes: 320, maxBackups: 2, process: new EventEmitter() });
    rotated.setEnabled(true);
    for (let i = 0; i < 30; i++) {
      rotated._write('ERROR', 'rotation', ['record ' + i + ' ' + 'x'.repeat(90)]);
    }
    assert.ok(fs.statSync(rotatedFile).size <= 320);
    assert.ok(fs.statSync(rotatedFile + '.1').size <= 320);
    assert.ok(fs.statSync(rotatedFile + '.2').size <= 320);
    assert.equal(fs.existsSync(rotatedFile + '.3'), false);
    rotated.setEnabled(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
