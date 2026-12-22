'use strict';

var crypto = require('crypto');
var https = require('https');
var Proxy = require('./proxy.js');
var Quality = require('./quality.js');

// V2 (lossless) возвращает лучший доступный исходник: FLAC/FLAC-in-MP4,
// AAC-in-MP4 или MP3. MPD понимает его только с правильным Content-Type
// и, для encraw, после AES-расшифровки — поэтому такие ссылки всегда идут
// через локальный loopback-прокси.
// В запросе кодеки перечисляются через запятую, а в подписываемой строке
// Яндекс склеивает их без разделителей: flacmp3flac-mp4. Запятые в подписи
// меняют HMAC, и API отвечает 403 Forbidden даже при доступном FLAC.
// Важно перечислять и AAC: иначе при отсутствии FLAC сервер отдаёт MP3 192,
// хотя для этого же трека доступен AAC 256. С полным списком API сам выбирает
// FLAC, затем AAC, затем MP3 (проверено на реальных ответах get-file-info).
var BEST_QUERY_CODECS = 'flac-mp4,flac,aac-mp4,mp3';
var BEST_SIGN_CODECS = 'flac-mp4flacaac-mp4mp3';
var DOWNLOAD_INFO_TIMEOUT_MS = 10000;

function requestJson(url, headers) {
	return new Promise(function (resolve, reject) {
		var req;
		try {
			req = https.get(url, { headers: headers || {} }, function (res) {
				if (res.statusCode < 200 || res.statusCode >= 300) {
					res.resume();
					reject(new Error('download info HTTP ' + res.statusCode));
					return;
				}
				var chunks = [];
				var total = 0;
				res.on('data', function (chunk) {
					total += chunk.length;
					if (total > 1024 * 1024) {
						req.destroy(new Error('download info too large'));
						return;
					}
					chunks.push(chunk);
				});
				res.on('end', function () {
					try {
						resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
					} catch (e) {
						reject(new Error('download info is not JSON'));
					}
				});
				res.on('error', reject);
			});
		} catch (e) {
			reject(e);
			return;
		}
		req.setTimeout(DOWNLOAD_INFO_TIMEOUT_MS, function () {
			req.destroy(new Error('download info timeout'));
		});
		req.on('error', reject);
	});
}

function trackKey(trackId) {
	return String(trackId || '').split('@')[0].split(':')[0];
}

async function getMp3(client, trackId, quality, logger, deps) {
	var id = trackKey(trackId);
	var resp = await client.tracks.getDownloadInfo(id);
	var variant = Quality.selectMp3Variant(resp && resp.result, quality);
	var getJson = deps.requestJson || requestJson;
	var info = await getJson(String(variant.downloadInfoUrl) + '&format=json', client.request.config.HEADERS);
	if (!info || !info.host || !info.path || !info.s) {
		throw new Error('download info is incomplete');
	}
	var source = 'XGRlBW9FXlekgbPrRHuSiA' + String(info.path).substr(1) + String(info.s);
	var hash = crypto.createHash('md5').update(source).digest('hex');
	return {
		uri: 'https://' + info.host + '/get-mp3/' + hash + '/' + info.ts + info.path,
		codec: 'mp3',
		bitrate: Number(variant.bitrateInKbps),
		transport: 'raw',
		lossless: false
	};
}

async function getBestAvailable(client, trackId, logger, deps) {
	var id = trackKey(trackId);
	var now = deps.now ? deps.now() : Date.now();
	// Подпись и алгоритм — из оригинального плагина Chaa; запрос только
	// разрешает получить ссылку на уже доступный пользователю поток.
	var signed = String(now) + id + 'lossless' + BEST_SIGN_CODECS + 'raw';
	var sign = crypto.createHmac('sha256', 'kzqU4XhfCaY6B6JTHODeq5').update(signed).digest('base64').replace(/=/g, '');
	var resp = await client.request.request({
		method: 'GET',
		url: '/get-file-info',
		query: {
			ts: now,
			trackId: id,
			quality: 'lossless',
			codecs: BEST_QUERY_CODECS,
			transports: 'raw',
			sign: sign
		}
	});
	var info = resp && resp.result && resp.result.downloadInfo;
	if (!info || !info.codec || !info.url) {
		throw new Error('lossless is unavailable');
	}
	if (!Proxy.isAllowedUpstreamUrl(info.url)) {
		throw new Error('unexpected stream host');
	}
	var codec = String(info.codec).toLowerCase();
	var lossless = Quality.isLosslessCodec(codec);
	var aac = Quality.isAacCodec(codec);
	if (!lossless && !aac && codec !== 'mp3') {
		throw new Error('unsupported codec: ' + info.codec);
	}
	if (info.preview) {
		throw new Error('preview is not allowed for playback');
	}
	info.ext = lossless ? '.flac' : (aac ? (codec === 'aac-mp4' ? '.m4a' : '.aac') : '.mp3');
	return {
		uri: Proxy.buildProxyUrl(Proxy.PORT, info),
		codec: codec,
		bitrate: Number(info.bitrate) > 0 ? Number(info.bitrate) : 0,
		transport: info.transport || 'raw',
		lossless: lossless
	};
}

async function getTrackUrl(client, trackId, qualityOrLegacyHq, logger, deps) {
	var options = deps || {};
	var requested = Quality.normalizeQuality(qualityOrLegacyHq);
	if (requested === Quality.QUALITY_AUTO) {
		try {
			var best = await getBestAvailable(client, trackId, logger, options);
			if (!best.lossless && logger && typeof logger.info === 'function') {
				logger.info('YANDEX_MUSIC: FLAC недоступен, выбран ' + best.codec +
					(best.bitrate ? ' ' + best.bitrate + ' кбит/с' : ''));
			}
			return best;
		} catch (e) {
			// 403 not-allowed означает, что у аккаунта/трека нет FLAC. Это
			// штатная ситуация, а не ошибка воспроизведения: сразу идём в MP3.
			if (logger && typeof logger.warn === 'function') {
				logger.warn('YANDEX_MUSIC: FLAC недоступен, выбираю MP3: ' +
					(e && e.message ? e.message : 'unknown error'));
			}
			return getMp3(client, trackId, Quality.QUALITY_MP3_320, logger, options);
		}
	}
	if (requested === Quality.QUALITY_FLAC) {
		// Строгий режим: если исходник не FLAC, никакой AAC/MP3 вместо него.
		var source = await getBestAvailable(client, trackId, logger, options);
		if (!source.lossless) {
			throw new Error('flac_unavailable');
		}
		return source;
	}
	if (requested === Quality.QUALITY_MP3_128) {
		return getMp3(client, trackId, Quality.QUALITY_MP3_128, logger, options);
	}
	return getMp3(client, trackId, Quality.QUALITY_MP3_320, logger, options);
}

getTrackUrl.trackKey = trackKey;
getTrackUrl.selectMp3Variant = Quality.selectMp3Variant;

module.exports = getTrackUrl;
