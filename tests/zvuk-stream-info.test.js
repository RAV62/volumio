'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const StreamInfo = require('../plugins/sberzvuk/stream-info');

function ffprobeJson(stream) {
  return JSON.stringify({ programs: [], streams: [stream], format: {} });
}

test('ZVUK stream-info: FLAC в MP4 — берём bits_per_raw_sample, а не s32', function () {
  const info = StreamInfo.parseFfprobeJson(ffprobeJson({
    codec_name: 'flac', sample_fmt: 's32', sample_rate: '44100', channels: 2,
    bits_per_sample: 0, bits_per_raw_sample: '24', bit_rate: '1625864'
  }));
  assert.deepEqual(info, {
    codec: 'flac', sampleRate: 44100, channels: 2, bitDepth: 24, bitRate: 1625864
  });
  assert.deepEqual(StreamInfo.qualityFromInfo(info), {
    trackType: 'flac', samplerate: '44.1 kHz', bitdepth: '24 bit', bitrate: '1626 Kbps'
  });
});

test('ZVUK stream-info: 16-битный FLAC и частота не из формата вывода', function () {
  // Даже если декодер отдаёт s32, STREAMINFO говорит 16 бит.
  const info = StreamInfo.parseFfprobeJson(ffprobeJson({
    codec_name: 'flac', sample_fmt: 's32', sample_rate: '48000', channels: 2,
    bits_per_sample: 0, bits_per_raw_sample: '16', bit_rate: '920000'
  }));
  assert.equal(info.bitDepth, 16);
  assert.equal(StreamInfo.qualityFromInfo(info).bitdepth, '16 bit');
  assert.equal(StreamInfo.qualityFromInfo(info).samplerate, '48 kHz');
});

test('ZVUK stream-info: 24/96 FLAC', function () {
  const info = StreamInfo.parseFfprobeJson(ffprobeJson({
    codec_name: 'flac', sample_fmt: 's32', sample_rate: '96000', channels: 2,
    bits_per_sample: 0, bits_per_raw_sample: '24', bit_rate: '2875000'
  }));
  assert.equal(info.bitDepth, 24);
  assert.equal(info.sampleRate, 96000);
  assert.equal(StreamInfo.qualityFromInfo(info).samplerate, '96 kHz');
  assert.equal(StreamInfo.qualityFromInfo(info).bitrate, '2875 Kbps');
});

test('ZVUK stream-info: MP3 — фактический битрейт, без выдуманной разрядности', function () {
  const info = StreamInfo.parseFfprobeJson(ffprobeJson({
    codec_name: 'mp3', sample_fmt: 's16p', sample_rate: '44100', channels: 2,
    bits_per_sample: 0, bits_per_raw_sample: '0', bit_rate: '320000'
  }));
  assert.equal(info.bitDepth, 0);
  assert.deepEqual(StreamInfo.qualityFromInfo(info), {
    trackType: 'mp3', samplerate: '320 Kbps', bitdepth: '', bitrate: '320 Kbps'
  });
});

test('ZVUK stream-info: VBR MP3 показывает измеренный средний битрейт', function () {
  const info = StreamInfo.parseFfprobeJson(ffprobeJson({
    codec_name: 'mp3', sample_fmt: 's16p', sample_rate: '44100', channels: 2,
    bit_rate: '245678'
  }));
  assert.equal(StreamInfo.qualityFromInfo(info).bitrate, '246 Kbps');
  assert.equal(StreamInfo.qualityFromInfo(info).samplerate, '246 Kbps');
});

test('ZVUK stream-info: неизвестный/битый ответ не превращается в «0 bit»', function () {
  assert.equal(StreamInfo.parseFfprobeJson(''), null);
  assert.equal(StreamInfo.parseFfprobeJson('not json'), null);
  assert.equal(StreamInfo.parseFfprobeJson('{}'), null);
  assert.equal(StreamInfo.parseFfprobeJson('{"streams":[]}'), null);
  assert.equal(StreamInfo.parseFfprobeJson('{"streams":[{}]}'), null);
  const unknown = StreamInfo.parseFfprobeJson(ffprobeJson({ codec_name: 'flac' }));
  assert.equal(unknown.bitDepth, 0);
  assert.equal(StreamInfo.qualityFromInfo(unknown).bitdepth, '');
  assert.equal(StreamInfo.qualityFromInfo(null), null);
});

test('ZVUK stream-info: форматирование частоты и битрейта', function () {
  assert.equal(StreamInfo.formatSampleRate(44100), '44.1 kHz');
  assert.equal(StreamInfo.formatSampleRate(88200), '88.2 kHz');
  assert.equal(StreamInfo.formatSampleRate(176400), '176.4 kHz');
  assert.equal(StreamInfo.formatSampleRate(192000), '192 kHz');
  assert.equal(StreamInfo.formatSampleRate(0), '');
  assert.equal(StreamInfo.formatBitRate(1625864), '1626 Kbps');
  assert.equal(StreamInfo.formatBitRate(0), '');
});

test('ZVUK stream-info: probeStream без URL не запускает процесс', async function () {
  assert.equal(await StreamInfo.probeStream(''), null);
  assert.equal(await StreamInfo.probeStream(null), null);
});

test('ZVUK stream-info: ошибка ffprobe отклоняет промис без URL в тексте', async function () {
  await assert.rejects(
    () => StreamInfo.probeStream('https://example.invalid/secret-token', {
      ffprobePath: '/nonexistent/ffprobe', timeoutMs: 1000
    }),
    function (err) {
      assert.match(err.message, /^ffprobe: /);
      assert.equal(err.message.indexOf('secret-token'), -1);
      return true;
    }
  );
});
