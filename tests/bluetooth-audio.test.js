'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const util = require('../plugins/bluetooth-audio/lib/util');

const root = path.resolve(__dirname, '..');
const pluginDir = path.join(root, 'plugins/bluetooth-audio');

test('bluetooth-audio: MAC normalization', function () {
	assert.equal(util.normalizeMac('00:14:41:1d:8f:20'), '00:14:41:1D:8F:20');
	assert.equal(util.normalizeMac('not-a-mac'), '');
	assert.equal(util.normalizeMac(''), '');
});

test('bluetooth-audio: the source tile icon exists at the path served by Volumio', function () {
	const source = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
	const match = source.match(/sourceicon=music_service\/bluetooth-audio\/([^']+)/);
	assert.ok(match, 'SOURCE_ICON must contain a plugin-relative sourceicon path');
	const icon = path.join(pluginDir, match[1]);
	assert.ok(fs.existsSync(icon), 'source icon file is missing: ' + match[1]);
	assert.ok(fs.statSync(icon).size > 0, 'source icon file is empty');
});

test('bluetooth-audio: browse item icons are full Font Awesome classes', function () {
	const source = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
	assert.match(source, /function faIcon\(icon\)/);
	assert.match(source, /icon: faIcon\(icon \|\| 'fa-bluetooth'\)/);
	assert.doesNotMatch(source, /icon:\s*'fa-/);
});

test('bluetooth-audio: AAMPP contribution routes to the selected BlueALSA device', function () {
	const text = util.outputContribution('00:14:41:1D:8F:20');
	assert.match(text, /pcm\.volumioBt \{/);
	assert.match(text, /bluealsa:DEV=00:14:41:1D:8F:20,PROFILE=a2dp/);
	assert.throws(function () { util.outputContribution('bad'); }, /Bluetooth/);
});

test('bluetooth-audio: app state exposes the receive mode and device', function () {
	const state = util.appState({
		mode: 'bt-input',
		adapter_name: 'Volumio',
		input: {
			state: 'active',
			armed: true,
			active: true,
			starting: false,
			streamActive: true,
			codec: 'SBC',
			rate: 44100,
			bits: 16,
			kbps: 328,
			error: '',
			device: {
				name: 'RAVp60',
				address: '24:81:c7:53:6f:e2',
				kind: 'phone',
				connected: true,
				paired: true
			}
		},
		output: { active: false, streamReady: false, codec: '', error: '', device: null }
	});
	assert.equal(state.available, true);
	assert.equal(state.mode, 'bt-input');
	assert.equal(state.lastTarget, 'input');
	assert.equal(state.supportsToggle, true);
	assert.equal(state.input.state, 'active');
	assert.equal(state.input.active, true);
	assert.equal(state.input.codec, 'SBC');
	assert.equal(state.input.device.name, 'RAVp60');
	assert.equal(state.input.device.address, '24:81:C7:53:6F:E2');
	assert.equal(state.output.active, false);
});

test('bluetooth-audio: app state remembers the last selected route direction', function () {
	const state = util.appState({
		mode: 'volumio',
		lastTarget: 'output',
		input: { state: 'off', active: false, armed: false },
		output: { active: false, streamReady: false }
	});
	assert.equal(state.lastTarget, 'output');
});

test('bluetooth-audio: target pairing gates the floating button', function () {
	const phone = { address: '24:81:C7:53:6F:E2', paired: true, audioSource: true, kind: 'phone' };
	const headphones = { address: '00:14:41:1D:8F:20', paired: true, audioSink: true, kind: 'headphones' };
	assert.equal(util.isTargetPaired([phone, headphones], 'input', ''), true);
	assert.equal(util.isTargetPaired([phone, headphones], 'output', headphones.address), true);
	assert.equal(util.isTargetPaired([phone, headphones], 'output', ''), false);
	assert.equal(util.isTargetPaired([phone, headphones], 'output', '11:22:33:44:55:66'), false);
	assert.equal(util.isTargetPaired([headphones], 'input', ''), false);
});

test('bluetooth-audio: app state exposes connected availability separately from pairing', function () {
	const state = util.appState({
		lastTarget: 'output',
		targetPaired: true,
		targetConnected: false,
		hasPairedOutput: true,
		hasConnectedOutput: false,
		input: {},
		output: {}
	});
	assert.equal(state.hasPairedOutput, true);
	assert.equal(state.hasConnectedOutput, false);
	assert.equal(state.targetConnected, false);
});

test('bluetooth-audio: app state reports an active output and its headphones', function () {
	const state = util.appState({
		mode: 'bt-output',
		input: { state: 'off', active: false, armed: false },
		output: {
			active: true,
			streamReady: false,
			codec: 'SBC',
			device: {
				name: 'JBL E25BT',
				address: '00:14:41:1D:8F:20',
				kind: 'headphones',
				connected: true,
				paired: true
			}
		}
	});
	assert.equal(state.mode, 'bt-output');
	assert.equal(state.output.active, true);
	assert.equal(state.output.device.name, 'JBL E25BT');
});

test('bluetooth-audio: settings value helpers unwrap Volumio controls', function () {
	assert.equal(util.pick({ inputKeepCurrentPlaying: { type: 'boolean', value: false } },
		'inputKeepCurrentPlaying', true), false);
	assert.equal(util.unwrap({ type: 'string', value: 'auto' }), 'auto');
	assert.equal(util.boolValue('false', true), false);
	assert.equal(util.boolValue('1', false), true);
});

test('bluetooth-audio: discovery stops for playback and the UI waits or cancels', function () {
	const source = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
	const hub = fs.readFileSync(path.join(pluginDir, 'bin', 'bt-audio-hub'), 'utf8');
	assert.match(source, /Поиск недоступен во время воспроизведения Bluetooth/);
	assert.match(source, /rest === '\/scan\/stop'/);
	assert.match(source, /if \(!scanState\.scanning\) break;/);
	assert.match(hub, /def scan_active\(self\):\s*\n\s*return bool\(self\.scanning or self\.adapter_discovering\(\)\)/);
	assert.match(hub, /if self\.audio_streaming\(\):/);
	assert.match(hub, /await self\.stop_scan\("audio playback", quiet=True\)/);
	assert.match(hub, /if path == "\/api\/scan\/stop":/);
	assert.match(hub, /cannot stop discovery/);
	assert.doesNotMatch(hub, /except Exception:\s*\n\s*pass\s*\n\s*self\.scanning = False/);
});

test('bluetooth-audio: package, README and CHANGELOG versions agree', function () {
	const pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'));
	const readme = fs.readFileSync(path.join(pluginDir, 'README.md'), 'utf8');
	const changelog = fs.readFileSync(path.join(pluginDir, 'CHANGELOG.md'), 'utf8');
	const index = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
	assert.equal(pkg.category, 'music_service');
	assert.equal(pkg.volumio_info.plugin_type, 'music_service');
	assert.equal(pkg.volumio_info.has_alsa_contribution, true);
	assert.ok(readme.includes('Версия: v' + pkg.version));
	assert.ok(changelog.includes('## ' + pkg.version));
	assert.ok(index.includes("var OUTPUT_CONTRIBUTION = 'volumioBt.volumioBtOut.-1.conf';"));
});
