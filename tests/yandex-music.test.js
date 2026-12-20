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

const Favorites = require('../plugins/yandex_music/favorites');

function kewStub() {
  return {
    defer: function () {
      let resolve;
      let reject;
      const promise = new Promise(function (yes, no) { resolve = yes; reject = no; });
      return { promise: promise, resolve: resolve, reject: reject };
    },
    resolve: function (value) { return Promise.resolve(value); },
    reject: function (err) { return Promise.reject(err); }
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
  return { YandexMusic: sandbox.module.exports, Playlist: playlist };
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

test('Yandex plugin: лайки синхронизируются, трек попадает и в локальное избранное', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  const uid = '982870753';
  const requests = [];
  const local = [];
  const toasts = [];
  plugin.uid = uid;
  plugin._likedSets = null;
  plugin._likedSetsAt = 0;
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
  await plugin._getLikedSets();
  assert.equal(requests.length, 4);

  const trackUri = 'yandex_music/track/63750572:10170467@982870753:3';
  plugin.playlists[uid + ':3'] = { tracks: [{ uri: trackUri }] };
  await plugin.addToFavourites({ uri: trackUri });
  assert.equal(requests[4].method, 'POST');
  assert.equal(requests[4].url, '/users/{userId}/likes/tracks/add-multiple');
  assert.deepEqual(requests[4].formData, { 'track-ids': '63750572' });
  assert.equal(local.length, 1);
  assert.deepEqual(local[0], ['favorites', 'favourites', 'yandex_music', trackUri]);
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
  assert.equal(local.length, 1);

  const artistUri = 'yandex_music/artist/3758';
  await plugin.removeFromFavourites({ uri: artistUri });
  assert.equal(requests[6].url, '/users/{userId}/likes/artists/remove');
  assert.deepEqual(requests[6].formData, { 'artist-ids': '3758' });
  await plugin.addToFavourites({ uri: artistUri });
  assert.equal(requests[7].url, '/users/{userId}/likes/artists/add-multiple');
  assert.equal(local.length, 1);
  await plugin.addToFavourites({ uri: 'yandex_music/playlist/982870753:3' });
  await plugin.removeFromFavourites({ uri: 'not-yandex' });
  assert.equal(requests.length, 8);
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

test('Yandex plugin: корневой каталог собирает релизы, плейлисты, подкасты и исполнителей', async function () {
  const YandexMusic = loadYandexMusic().YandexMusic;
  const plugin = Object.create(YandexMusic.prototype);
  plugin.uid = 'u1';
  plugin.titles = {};
  plugin.playlists = {};
  plugin._likedArtists = [{ id: 'a1', name: 'Любимый', cover: { uri: 'covers/liked-%%' } }];
  plugin.browseCache = { get: function () { return undefined; } };
  plugin._getLikedSets = async function () {
    plugin._likedSets = {
      tracks: { 't1': true }, albums: { '1': true }, artists: { 'a1': true }, playlists: { '5:7': true }
    };
    return plugin._likedSets;
  };
  plugin.logger = { warn: function () {}, error: function () {} };
  plugin.getI18n = function (key) { return key; };
  plugin.client = {
    landing: {
      getNewReleases: async function () { return { result: { newReleases: [1, 2] } }; },
      getNewPlaylists: async function () { return { result: { newPlaylists: [{ uid: 5, kind: 7 }, { uid: 8, kind: 9 }] } }; },
      getNewPodcasts: async function () { return { result: { podcasts: ['3'] } }; }
    },
    rotor: {
      getRotorStationsDashboard: async function () {
        return { result: { stations: [{ station: {
          id: { type: 'genre', tag: 'rock' }, name: 'Рок', fullImageUrl: 'covers/rock-%%'
        } }] } };
      }
    },
    albums: {
      getAlbumsByIds: async function (params) {
        if (params['album-ids'] === '3') {
          return { result: [{ id: 3, title: 'Подкаст', artists: [], coverUri: 'covers/podcast-%%' }] };
        }
        assert.equal(params['album-ids'], '1,2');
        return { result: [
          { id: 1, title: 'Релиз', coverUri: 'covers/release-%%',
            artists: [{ id: 'a2', name: 'Новый', cover: { uri: 'covers/new-%%' } }] },
          { id: 2, title: 'Без исполнителя', artists: [], coverUri: 'covers/release2-%%' }
        ] };
      }
    },
    playlists: {
      getPlaylistsByIds: async function (params) {
        assert.deepEqual(params.playlistIds, ['5:7', '8:9']);
        return { result: [
          { uid: 5, kind: 7, title: 'Микс 1', cover: { uri: 'covers/mix1-%%' } },
          { uid: 8, kind: 9, title: 'Микс 2', cover: {} }
        ] };
      }
    }
  };

  const root = await plugin.listRoot();
  const lists = root.navigation.lists;
  assert.deepEqual(Array.from(lists, function (x) { return x.title; }), [
    'MY_WAVE', 'MY_NEW_RELEASES', 'MY_POP_PLAYLISTS', 'MY_BOOKS_PODCASTS', 'MY_ARTISTS'
  ]);
  assert.deepEqual(Array.from(lists[0].items, function (x) { return x.uri; }),
    ['yandex_music/myplaylists', 'yandex_music/radio/genre:rock']);
  assert.deepEqual(Array.from(lists[1].items, function (x) { return x.id; }), [1, 2]);
  assert.deepEqual(Array.from(lists[1].items, function (x) { return x.favourite; }), [true, false]);
  assert.deepEqual(Array.from(lists[2].items, function (x) { return x.favourite; }), [true, false]);
  assert.equal(lists[2].items[0].uri, 'yandex_music/playlist/5:7');
  assert.equal(plugin.titles['5:7'], 'Микс 1');
  assert.equal(lists[3].items[0].uri, 'yandex_music/album/3');
  assert.equal(lists[3].items[0].title, 'Подкаст');
  assert.deepEqual(Array.from(lists[4].items, function (x) { return x.id; }), ['a1', 'a2']);
  assert.deepEqual(Array.from(lists[4].items, function (x) { return x.favourite; }), [true, false]);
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
  assert.equal(best.type, 'playlist');
  assert.equal(best.uri, 'yandex_music/playlist/1:2');
  assert.equal(best.favourite, true);
  assert.equal(plugin.titles['1:2'], 'Лучший плейлист');
  assert.ok(response.items.some(function (x) { return x.title === 'Подкаст' && x.uri === 'yandex_music/album/p1'; }));
});
