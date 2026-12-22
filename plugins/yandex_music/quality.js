'use strict';

// Режим качества явно задаёт формат. Старые значения mp3/economy и hq
// мигрируют без сброса настроек; неизвестное значение не открывает lossless.
const QUALITY_AUTO = 'auto';
const QUALITY_FLAC = 'flac';
const QUALITY_MP3_320 = 'mp3_320';
const QUALITY_MP3_128 = 'mp3_128';
const VALID_QUALITIES = [QUALITY_AUTO, QUALITY_FLAC, QUALITY_MP3_320, QUALITY_MP3_128];
const ALIASES = { mp3: QUALITY_MP3_320, economy: QUALITY_MP3_128 };

function normalizeQuality(value, legacyHq) {
	var raw = (value && typeof value === 'object') ? value.value : value;
	if (ALIASES[raw]) raw = ALIASES[raw];
	if (VALID_QUALITIES.indexOf(raw) !== -1) {
		return raw;
	}
	// Миграция без сброса пользовательских настроек:
	// старый hq=true выбирал лучшее доступное, hq=false — обычный MP3.
	return legacyHq ? QUALITY_AUTO : QUALITY_MP3_320;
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
	var requested = normalizeQuality(quality);
	if (requested === QUALITY_MP3_128) {
		var exact = variants.filter(function (item) {
			return Number(item.bitrateInKbps) === 128;
		})[0];
		if (!exact) throw new Error('mp3_128_unavailable');
		return exact;
	}
	// «MP3 320» — максимально доступный MP3, «Авто» — лучший формат.
	return variants[0];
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
	QUALITY_FLAC: QUALITY_FLAC,
	QUALITY_MP3_320: QUALITY_MP3_320,
	QUALITY_MP3_128: QUALITY_MP3_128,
	QUALITY_MP3: QUALITY_MP3_320,
	QUALITY_ECONOMY: QUALITY_MP3_128,
	VALID_QUALITIES: VALID_QUALITIES,
	normalizeQuality: normalizeQuality,
	selectMp3Variant: selectMp3Variant,
	isLosslessCodec: isLosslessCodec,
	isAacCodec: isAacCodec,
	displayCodec: displayCodec
};
