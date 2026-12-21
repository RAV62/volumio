'use strict';

// Три режима вместо старого переключателя «High quality».
// auto — запрашиваем лучший доступный формат: FLAC, AAC 256 или MP3.
// mp3 — только MP3, максимальный доступный битрейт.
// economy — самый низкий доступный MP3 (обычно 192, у некоторых треков 128).
const QUALITY_AUTO = 'auto';
const QUALITY_MP3 = 'mp3';
const QUALITY_ECONOMY = 'economy';
const VALID_QUALITIES = [QUALITY_AUTO, QUALITY_MP3, QUALITY_ECONOMY];

function normalizeQuality(value, legacyHq) {
	var raw = (value && typeof value === 'object') ? value.value : value;
	if (VALID_QUALITIES.indexOf(raw) !== -1) {
		return raw;
	}
	// Миграция без сброса пользовательских настроек:
	// старый hq=true означал FLAC, hq=false — MP3.
	return legacyHq ? QUALITY_AUTO : QUALITY_MP3;
}

function selectMp3Variant(entries, quality) {
	var variants = (Array.isArray(entries) ? entries : []).filter(function (item) {
		return item && item.codec === 'mp3' && !item.preview &&
			Number(item.bitrateInKbps) > 0 && item.downloadInfoUrl;
	}).sort(function (a, b) {
		return Number(b.bitrateInKbps) - Number(a.bitrateInKbps);
	});
	if (!variants.length) {
		throw new Error('no_mp3');
	}
	return quality === QUALITY_ECONOMY ? variants[variants.length - 1] : variants[0];
}

function isLosslessCodec(codec) {
	var c = String(codec || '').toLowerCase();
	return c === 'flac' || c === 'flac-mp4';
}

function isAacCodec(codec) {
	var c = String(codec || '').toLowerCase();
	return c === 'aac' || c === 'aac-mp4';
}

function displayCodec(codec) {
	var c = String(codec || '').toLowerCase();
	if (isLosslessCodec(c)) {
		return 'flac';
	}
	if (isAacCodec(c)) {
		return 'aac';
	}
	return c || 'mp3';
}

module.exports = {
	QUALITY_AUTO: QUALITY_AUTO,
	QUALITY_MP3: QUALITY_MP3,
	QUALITY_ECONOMY: QUALITY_ECONOMY,
	VALID_QUALITIES: VALID_QUALITIES,
	normalizeQuality: normalizeQuality,
	selectMp3Variant: selectMp3Variant,
	isLosslessCodec: isLosslessCodec,
	isAacCodec: isAacCodec,
	displayCodec: displayCodec
};
