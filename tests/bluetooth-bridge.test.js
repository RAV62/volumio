'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bridgePath = path.resolve(__dirname, '..', 'volumio-browser', 'app', 'src', 'main',
	'assets', 'bluetooth_bridge.js');

class FakeSocket {
	constructor() {
		this.connected = true;
		this.listeners = {};
		this.emitted = [];
	}

	on(event, fn) {
		(this.listeners[event] || (this.listeners[event] = [])).push(fn);
		return this;
	}

	off(event, fn) {
		const list = this.listeners[event] || [];
		this.listeners[event] = list.filter(function (item) { return item !== fn; });
		return this;
	}

	fire(event, data) {
		(this.listeners[event] || []).forEach(function (fn) { fn(data); });
	}

	emit(event, data) {
		this.emitted.push({ event: event, data: data });
		if (event === 'callMethod' && data && data.method === 'getAppState') {
			this.fire('pushBluetoothAudioState', {
				available: true,
				lastTarget: 'input',
				supportsToggle: true,
				supportsTargetSwitch: true,
				targetPaired: true,
				input: { state: 'off', active: false, armed: false },
				output: { active: false }
			});
		}
	}
}

test('Volumio Browser bridge reuses the WebUI socket for state and toggle', function () {
	const states = [];
	const errors = [];
	const socket = new FakeSocket();
	const sandbox = {
		window: {
			socket: socket,
			VolumioBrowserBluetoothNative: {
				onState: function (json) { states.push(JSON.parse(json)); },
				onBusy: function () {},
				onError: function (message) { errors.push(message); }
			}
		},
		setTimeout: function () { return 1; },
		clearTimeout: function () {},
		setInterval: function () { return 2; },
		clearInterval: function () {}
	};
	vm.runInNewContext(fs.readFileSync(bridgePath, 'utf8'), sandbox, { filename: bridgePath });

	assert.strictEqual(states.length, 1);
	assert.strictEqual(states[0].available, true);
	assert.ok(socket.emitted.some(function (item) {
		return item.event === 'callMethod' && item.data.method === 'getAppState';
	}));

	sandbox.window.VolumioBrowserBluetooth.toggle();
	assert.ok(socket.emitted.some(function (item) {
		return item.event === 'callMethod' && item.data.method === 'appToggleBluetooth';
	}));
	sandbox.window.VolumioBrowserBluetooth.switchTarget();
	assert.ok(socket.emitted.some(function (item) {
		return item.event === 'callMethod' && item.data.method === 'appSwitchBluetoothTarget';
	}));
	assert.strictEqual(errors.length, 0);
});
