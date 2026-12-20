'use strict';

// v0.1.40: фактические параметры исходного потока.
// MPD/Volumio отдают в state формат декодера (например, s32 → «32 bit»),
// а не разрядность исходного FLAC. Для Звука это давало вечное «32 bit».
// Спрашиваем ffprobe о самом потоке и используем только измеренные поля.
const { execFile } = require('child_process');

const FFPROBE_TIMEOUT_MS = 6000;
const FFPROBE_RW_TIMEOUT_US = 5000000;
const FFPROBE_MAX_BUFFER = 64 * 1024;

function toPositiveInt(value) {
  var n = Number(value);
  return (isFinite(n) && n > 0) ? Math.round(n) : 0;
}

function isLosslessCodec(codec) {
  var c = String(codec || '').toLowerCase();
  return c === 'flac' || c === 'alac' || c === 'ape' || c === 'wavpack' ||
    c === 'tta' || c === 'tak' || c === 'mlp' || c === 'truehd' ||
    c.indexOf('pcm_') === 0 || c.indexOf('dsd_') === 0;
}

// Разбор ответа `ffprobe -of json`. Возвращает только фактические параметры
// звуковой дорожки; при неполном/неожиданном ответе — null.
function parseFfprobeJson(text) {
  var data;
  try { data = JSON.parse(String(text || '')); } catch (e) { return null; }
  var streams = data && Array.isArray(data.streams) ? data.streams : [];
  if (!streams.length) { return null; }
  var s = streams[0] || {};
  var codec = String(s.codec_name || '').toLowerCase();
  if (!codec) { return null; }

  var bpsRaw = toPositiveInt(s.bits_per_raw_sample);
  var bpsSample = toPositiveInt(s.bits_per_sample);
  return {
    codec: codec,
    sampleRate: toPositiveInt(s.sample_rate),
    channels: toPositiveInt(s.channels),
    // У FLAC в MP4 (fLaC/dfLa) это именно STREAMINFO, а не s32 из sample_fmt.
    bitDepth: isLosslessCodec(codec) ? (bpsRaw || bpsSample) : 0,
    bitRate: toPositiveInt(s.bit_rate)
  };
}

function formatSampleRate(hz) {
  if (!hz) { return ''; }
  var khz = (Number(hz) / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return khz + ' kHz';
}

function formatBitRate(bps) {
  if (!bps) { return ''; }
  return Math.round(Number(bps) / 1000) + ' Kbps';
}

// Что показать в state Volumio для измеренного потока.
// FLAC/lossless: реальные частота, разрядность и средний битрейт.
// MP3 и другой lossy: разрядность не показываем; битрейт кладём и в
// samplerate — старый UI Volumio показывает качество именно оттуда
// (см. _applyStreamQuality в index.js).
function qualityFromInfo(info) {
  if (!info || !info.codec) { return null; }
  var lossless = isLosslessCodec(info.codec);
  var bitrate = formatBitRate(info.bitRate);
  return {
    trackType: info.codec,
    samplerate: lossless ? formatSampleRate(info.sampleRate) : (bitrate || formatSampleRate(info.sampleRate)),
    bitdepth: lossless && info.bitDepth ? (info.bitDepth + ' bit') : '',
    bitrate: bitrate
  };
}

// Запуск ffprobe без shell: URL передаётся одним аргументом и не попадает
// в командную строку оболочки. На ошибке не пробрасываем stderr/URL наружу.
function probeStream(url, options) {
  var opts = options || {};
  return new Promise(function (resolve, reject) {
    if (!url || typeof url !== 'string') { resolve(null); return; }
    var args = [
      '-v', 'error',
      '-rw_timeout', String(opts.rwTimeoutUs || FFPROBE_RW_TIMEOUT_US),
      '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_name,sample_fmt,sample_rate,channels,bits_per_sample,bits_per_raw_sample,bit_rate',
      '-of', 'json',
      url
    ];
    function fail(err) {
      var why = (err && err.killed) ? 'timeout' : ('exit ' + (err && err.code !== undefined ? err.code : 'error'));
      reject(new Error('ffprobe: ' + why));
    }
    try {
      execFile(opts.ffprobePath || process.env.YANDEX_MUSIC_FFPROBE || '/usr/bin/ffprobe', args, {
        timeout: opts.timeoutMs || FFPROBE_TIMEOUT_MS,
        maxBuffer: FFPROBE_MAX_BUFFER,
        windowsHide: true
      }, function (err, stdout) {
        if (err) { fail(err); return; }
        var info = parseFfprobeJson(stdout);
        if (!info) { reject(new Error('ffprobe: no audio stream')); return; }
        resolve(info);
      });
    } catch (e) {
      // На Windows/в песочнице spawn может бросить синхронно (EPERM и т.п.).
      fail(e);
    }
  });
}

module.exports = {
  parseFfprobeJson: parseFfprobeJson,
  isLosslessCodec: isLosslessCodec,
  formatSampleRate: formatSampleRate,
  formatBitRate: formatBitRate,
  qualityFromInfo: qualityFromInfo,
  probeStream: probeStream
};
