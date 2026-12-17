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
