'use strict';

// Pure helpers for Boot Tuner. Kept free of Volumio/system dependencies so
// they can be covered by the repository test suite on CI.

function tokens(text) {
	return String(text || '').trim().split(/\s+/).filter(Boolean);
}

function joinTokens(list) {
	return list.join(' ') + '\n';
}

function setBootdelay(text, enabled) {
	var list = tokens(text).filter(function (x) { return !/^bootdelay=/.test(x); });
	list.push('bootdelay=' + (enabled ? '1' : '7'));
	return joinTokens(list);
}

function setSplash(text, enabled) {
	var list = tokens(text).filter(function (x) { return x !== 'splash'; });
	if (!enabled) list.push('splash');
	return joinTokens(list);
}

function setPlymouth(text, enabled) {
	var list = tokens(text).filter(function (x) { return !/^plymouth\.enable=/.test(x); });
	if (enabled) list.push('plymouth.enable=0');
	return joinTokens(list);
}

function applyCmdline(text, desired) {
	var out = text;
	out = setBootdelay(out, !!(desired && desired.bootdelay));
	out = setSplash(out, !!(desired && desired.splash));
	out = setPlymouth(out, !!(desired && desired.plymouth));
	return out;
}

function detectCmdline(text) {
	var list = tokens(text);
	return {
		bootdelay: list.indexOf('bootdelay=1') !== -1,
		splash: list.indexOf('splash') === -1,
		plymouth: list.indexOf('plymouth.enable=0') !== -1
	};
}

function parseOsRelease(text) {
	var out = {};
	String(text || '').split(/\r?\n/).forEach(function (line) {
		var m = line.match(/^([A-Z0-9_]+)=(.*)$/);
		if (!m) return;
		var v = m[2].trim();
		if ((v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') ||
			(v.charAt(0) === "'" && v.charAt(v.length - 1) === "'")) {
			v = v.slice(1, -1);
		}
		out[m[1]] = v;
	});
	return out;
}

function isValidIPv4(value) {
	var s = String(value || '').trim();
	if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) return false;
	return s.split('.').every(function (part) {
		return String(Number(part)) === part && Number(part) >= 0 && Number(part) <= 255;
	});
}

function compareVersions(a, b) {
	var pa = String(a || '0').split('.');
	var pb = String(b || '0').split('.');
	var n = Math.max(pa.length, pb.length);
	for (var i = 0; i < n; i++) {
		var na = parseInt(pa[i] || '0', 10) || 0;
		var nb = parseInt(pb[i] || '0', 10) || 0;
		if (na > nb) return 1;
		if (na < nb) return -1;
	}
	return 0;
}

function decideAction(changed) {
	var list = Array.isArray(changed) ? changed : [];
	var rebootKeys = ['bootdelay', 'splash', 'plymouth', 'myvolumio', 'wireless'];
	var restartKeys = ['upnp', 'upnp_browser', 'airplay'];
	if (list.some(function (k) { return rebootKeys.indexOf(k) !== -1; })) return 'reboot';
	if (list.some(function (k) { return restartKeys.indexOf(k) !== -1; })) return 'restart';
	return 'none';
}

function parseDdSpeed(text) {
	var m = String(text || '').match(/([\d.,]+)\s*(kB|MB|GB)\/s/i);
	if (!m) return null;
	var value = parseFloat(m[1].replace(',', '.'));
	if (!isFinite(value)) return null;
	var unit = m[2].toLowerCase();
	if (unit === 'kb') value = value / 1024;
	else if (unit === 'gb') value = value * 1024;
	return Math.round(value * 10) / 10;
}

function diskAdvice(kind, write, read, usbLinkMbps) {
	var limits;
	if (kind === 'usb') {
		limits = usbLinkMbps >= 5000 ? {write: 150, read: 250} : {write: 15, read: 25};
	} else {
		limits = {write: 10, read: 20};
	}
	var issues = [];
	if (write !== null && write !== undefined && write < limits.write) issues.push('запись ниже желаемых ' + limits.write + ' МБ/с');
	if (read !== null && read !== undefined && read < limits.read) issues.push('чтение ниже желаемых ' + limits.read + ' МБ/с');
	return issues.length ? issues.join('; ') : 'в норме';
}

function playableTime(metrics) {
	if (!metrics) return null;
	if (typeof metrics.playable === 'number' && isFinite(metrics.playable)) return metrics.playable;
	var times = [metrics.volumio, metrics.mpd, metrics.mpdReady].filter(function (v) {
		return typeof v === 'number' && isFinite(v);
	});
	return times.length ? Math.max.apply(null, times) : null;
}

module.exports = {
	tokens: tokens,
	setBootdelay: setBootdelay,
	setSplash: setSplash,
	setPlymouth: setPlymouth,
	applyCmdline: applyCmdline,
	detectCmdline: detectCmdline,
	parseOsRelease: parseOsRelease,
	isValidIPv4: isValidIPv4,
	compareVersions: compareVersions,
	decideAction: decideAction,
	parseDdSpeed: parseDdSpeed,
	diskAdvice: diskAdvice,
	playableTime: playableTime
};
