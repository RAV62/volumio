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
              downloadInfo: {
                codec: 'flac-mp4', bitrate: 0, transport: 'raw',
                url: 'https://strm-mar-158.strm.yandex.net/path/track.flac?token=x'
              }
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

test('Yandex quality: старый hq мигрирует, явный выбор важнее', function () {
  assert.equal(Quality.normalizeQuality('economy', true), 'economy');
  assert.equal(Quality.normalizeQuality({ value: 'mp3' }, true), 'mp3');
  assert.equal(Quality.normalizeQuality(undefined, true), 'auto');
  assert.equal(Quality.normalizeQuality(undefined, false), 'mp3');
  assert.equal(Quality.normalizeQuality('broken', false), 'mp3');
});

test('Yandex quality: MP3 выбирает 320/economy 192 и отбрасывает preview/AAC', function () {
  assert.equal(Quality.selectMp3Variant(MP3_LIST, 'mp3').bitrateInKbps, 320);
  assert.equal(Quality.selectMp3Variant(MP3_LIST, 'economy').bitrateInKbps, 192);
  assert.equal(Quality.selectMp3Variant(MP3_LIST, 'auto').bitrateInKbps, 320);
  assert.throws(function () {
    Quality.selectMp3Variant([MP3_LIST[2]], 'mp3');
  }, /no_mp3/);
  assert.equal(Quality.displayCodec('flac-mp4'), 'flac');
  assert.equal(Quality.isLosslessCodec('FLAC'), true);
  assert.equal(Quality.isLosslessCodec('mp3'), false);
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
    .update('1700000000103220504losslessflacmp3flac-mp4raw')
    .digest('base64').replace(/=/g, '');
  assert.equal(query.codecs, 'flac,mp3,flac-mp4');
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

test('Yandex track: mp3 не просит FLAC, economy выбирает 192', async function () {
  const high = mp3Client();
  const chosen = await getTrackUrl(high.client, '1', 'mp3', null, { requestJson: async function () { return mp3Info(arguments[0]); } });
  assert.equal(high.calls.lossless, 0);
  assert.equal(chosen.bitrate, 320);

  const low = mp3Client();
  const small = await getTrackUrl(low.client, '1', 'economy', null, { requestJson: async function () { return mp3Info(arguments[0]); } });
  assert.equal(low.calls.lossless, 0);
  assert.equal(small.bitrate, 192);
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
