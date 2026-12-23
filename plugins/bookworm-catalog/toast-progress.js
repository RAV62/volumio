'use strict';

// WebUI показывает тост 5 секунд и не складывает их в стопку. Пока идёт
// сетевая операция или внешний скрипт, мягко обновляем один и тот же тост,
// чтобы он не исчезал до финального результата.
var DEFAULT_HEARTBEAT_MS = 1500;
var DEFAULT_FLUSH_MS = 50;

function startToastPulse(options) {
	var opts = options || {};
	if (typeof opts.emit !== 'function') throw new TypeError('emit is required');
	var emit = opts.emit;
	var message = opts.message == null ? '' : String(opts.message);
	var heartbeatMs = typeof opts.heartbeatMs === 'number' && opts.heartbeatMs > 0
		? opts.heartbeatMs : DEFAULT_HEARTBEAT_MS;
	var flushMs = typeof opts.flushMs === 'number' && opts.flushMs >= 0
		? opts.flushMs : DEFAULT_FLUSH_MS;
	var scheduleTimeout = typeof opts.setTimeout === 'function' ? opts.setTimeout : setTimeout;
	var cancelTimeout = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : clearTimeout;
	var scheduleInterval = typeof opts.setInterval === 'function' ? opts.setInterval : setInterval;
	var cancelInterval = typeof opts.clearInterval === 'function' ? opts.clearInterval : clearInterval;
	var stopped = false;
	var flushTimer = null;
	var heartbeatTimer = null;

	function beat() {
		if (stopped) return;
		try { emit('info', message); } catch (e) {}
	}

	function start() {
		if (stopped || flushTimer !== null || heartbeatTimer !== null) return Promise.resolve();
		beat();
		return new Promise(function (resolve) {
			flushTimer = scheduleTimeout(function () {
				flushTimer = null;
				if (!stopped) heartbeatTimer = scheduleInterval(beat, heartbeatMs);
				resolve();
			}, flushMs);
		});
	}

	function stop() {
		stopped = true;
		if (flushTimer !== null) {
			cancelTimeout(flushTimer);
			flushTimer = null;
		}
		if (heartbeatTimer !== null) {
			cancelInterval(heartbeatTimer);
			heartbeatTimer = null;
		}
	}

	return {start: start, stop: stop};
}

module.exports = startToastPulse;
module.exports.startToastPulse = startToastPulse;
module.exports.DEFAULT_HEARTBEAT_MS = DEFAULT_HEARTBEAT_MS;
module.exports.DEFAULT_FLUSH_MS = DEFAULT_FLUSH_MS;
