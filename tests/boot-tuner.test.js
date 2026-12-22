'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const BT = require('../plugins/boot-tuner/lib/boot-tuner');

test('bootdelay toggles between factory and optimized', () => {
	const base = 'console=serial0,115200 root=/dev/mmcblk0p2 rootfstype=ext4 rootwait\n';
	const opt = BT.setBootdelay(base, true);
	assert.match(opt, /bootdelay=1/);
	assert.doesNotMatch(opt, /bootdelay=7/);
	const factory = BT.setBootdelay(opt, false);
	assert.match(factory, /bootdelay=7/);
	assert.doesNotMatch(factory, /bootdelay=1/);
});

test('splash and plymouth are independent', () => {
	const base = 'console=serial0,115200 root=/dev/mmcblk0p2 splash\n';
	let out = BT.applyCmdline(base, {bootdelay: true, splash: true, plymouth: true});
	assert.doesNotMatch(out, /\bsplash\b/);
	assert.match(out, /plymouth\.enable=0/);
	assert.match(out, /bootdelay=1/);
	out = BT.applyCmdline(out, {bootdelay: false, splash: false, plymouth: false});
	assert.match(out, /bootdelay=7/);
	assert.match(out, /\bsplash\b/);
	assert.doesNotMatch(out, /plymouth\.enable=/);
});

test('cmdline detection', () => {
	assert.deepEqual(BT.detectCmdline('root=/dev/mmcblk0p2 splash bootdelay=7\n'), {
		bootdelay: false, splash: false, plymouth: false
	});
	assert.deepEqual(BT.detectCmdline('root=/dev/mmcblk0p2 bootdelay=1 plymouth.enable=0\n'), {
		bootdelay: true, splash: true, plymouth: true
	});
});

test('os-release parser and ipv4 validation', () => {
	const r = BT.parseOsRelease('VOLUMIO_VERSION="4.262"\nVOLUMIO_BUILD_VERSION=abc\n');
	assert.equal(r.VOLUMIO_VERSION, '4.262');
	assert.equal(r.VOLUMIO_BUILD_VERSION, 'abc');
	assert.equal(BT.isValidIPv4('192.168.43.250'), true);
	assert.equal(BT.isValidIPv4('192.168.43.999'), false);
	assert.equal(BT.isValidIPv4('not-an-ip'), false);
});

test('automatic restart decision', () => {
	assert.equal(BT.decideAction([]), 'none');
	assert.equal(BT.decideAction(['samba', 'bluetooth']), 'none');
	assert.equal(BT.decideAction(['upnp']), 'restart');
	assert.equal(BT.decideAction(['airplay']), 'restart');
	assert.equal(BT.decideAction(['wireless']), 'reboot');
	assert.equal(BT.decideAction(['upnp', 'bootdelay']), 'reboot');
});

test('disk speed parsing and advice', () => {
	assert.equal(BT.parseDdSpeed('16777216 bytes copied, 4.47999 s, 3.7 MB/s'), 3.7);
	assert.equal(BT.parseDdSpeed('copied, 1 s, 512 kB/s'), 0.5);
	assert.equal(BT.parseDdSpeed('no speed here'), null);
	assert.match(BT.diskAdvice('sd', 3.7, 22.4), /запись/);
	assert.equal(BT.diskAdvice('sd', 15, 30), 'в норме');
	assert.equal(BT.diskAdvice('usb', 16.9, 33.8), 'в норме');
	assert.equal(BT.diskAdvice('usb', 16.9, 33.8, 480), 'в норме');
	assert.match(BT.diskAdvice('usb', 16.9, 33.8, 5000), /запись/);
	assert.equal(BT.diskAdvice('usb', 300, 400, 5000), 'в норме');
});

test('playable time is MPD readiness', () => {
	assert.equal(BT.playableTime({volumio: 26, mpd: 60.5, mpdReady: 66.5}), 66.5);
	assert.equal(BT.playableTime({volumio: 26, mpd: 60.5}), 60.5);
	assert.equal(BT.playableTime({playable: 70, mpdReady: 66.5}), 70);
	assert.equal(BT.playableTime({}), null);
});

test('start and final toasts are spaced out and flushed to the event loop', async () => {
	let now = 1000;
	const sleeps = [];
	const emitted = [];
	const toasts = BT.makeToastReporter({
		gapMs: 2200,
		flushMs: 100,
		now: () => now,
		sleep: async (ms) => {
			sleeps.push(ms);
			now += ms;
		},
		emit: (type, message) => emitted.push({type, message, at: now})
	});

	await toasts('Применяю изменения...');
	await toasts.final('success', 'done');

	assert.deepEqual(emitted.map((entry) => entry.at), [1000, 3200]);
	assert.deepEqual(emitted.map((entry) => entry.type), ['info', 'success']);
	assert.deepEqual(sleeps, [100, 2100, 100]);
});
