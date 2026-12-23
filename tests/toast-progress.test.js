'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const startToastPulse = require('../plugins/radio-for-me/toast-progress');

function fakeTimers() {
	let nextId = 0;
	const timeouts = new Map();
	const intervals = new Map();
	return {
		timeouts: timeouts,
		intervals: intervals,
		setTimeout: (fn, ms) => { const id = ++nextId; timeouts.set(id, {fn, ms}); return id; },
		clearTimeout: (id) => timeouts.delete(id),
		setInterval: (fn, ms) => { const id = ++nextId; intervals.set(id, {fn, ms}); return id; },
		clearInterval: (id) => intervals.delete(id),
		flushTimeouts: () => {
			for (const [id, timer] of Array.from(timeouts)) {
				timeouts.delete(id);
				timer.fn();
			}
		},
		beatIntervals: () => { for (const timer of intervals.values()) timer.fn(); }
	};
}

test('progress toasts stay visible without stacking and stop cleanly', async () => {
	const timers = fakeTimers();
	const emitted = [];
	const pulse = startToastPulse({
		emit: (type, message) => emitted.push({type, message}),
		message: 'Проверяю обновления…',
		setTimeout: timers.setTimeout,
		clearTimeout: timers.clearTimeout,
		setInterval: timers.setInterval,
		clearInterval: timers.clearInterval
	});

	pulse.start();
	assert.deepEqual(emitted, [{type: 'info', message: 'Проверяю обновления…'}]);
	assert.equal(timers.timeouts.size, 1);
	assert.equal(timers.intervals.size, 0);
	timers.flushTimeouts();
	assert.equal(Array.from(timers.intervals.values())[0].ms, 1500);
	timers.beatIntervals();
	timers.beatIntervals();
	assert.equal(emitted.length, 3);
	assert.ok(emitted.every((item) => item.type === 'info' && item.message === 'Проверяю обновления…'));

	pulse.stop();
	assert.equal(timers.intervals.size, 0);
	timers.beatIntervals();
	assert.equal(emitted.length, 3);
});

test('stop before the flush cancels the pending heartbeat', async () => {
	const timers = fakeTimers();
	const emitted = [];
	const pulse = startToastPulse({
		emit: (type, message) => emitted.push({type, message}),
		message: 'Обновляю…',
		setTimeout: timers.setTimeout,
		clearTimeout: timers.clearTimeout,
		setInterval: timers.setInterval,
		clearInterval: timers.clearInterval
	});
	pulse.start();
	pulse.stop();
	timers.flushTimeouts();
	assert.equal(timers.timeouts.size, 0);
	assert.equal(timers.intervals.size, 0);
	assert.equal(emitted.length, 1);
});

test('all plugins with progress toasts ship the same pulse implementation', () => {
	const a = fs.readFileSync(path.join(__dirname, '../plugins/radio-for-me/toast-progress.js'), 'utf8');
	const b = fs.readFileSync(path.join(__dirname, '../plugins/sberzvuk/toast-progress.js'), 'utf8');
	const c = fs.readFileSync(path.join(__dirname, '../plugins/bookworm-catalog/toast-progress.js'), 'utf8');
	assert.equal(a, b);
	assert.equal(a, c);
});
