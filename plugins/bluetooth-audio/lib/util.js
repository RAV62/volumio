'use strict';

var MAC_RE = /^[0-9A-F]{2}(?::[0-9A-F]{2}){5}$/;

function normalizeMac(value) {
	var mac = String(value || '').trim().toUpperCase();
	if (!MAC_RE.test(mac)) return '';
	return mac;
}

function unwrap(value) {
	if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'value') &&
			Object.prototype.hasOwnProperty.call(value, 'type')) {
		return value.value;
	}
	return value;
}

function boolValue(value, fallback) {
	if (value === undefined || value === null) return !!fallback;
	if (typeof value === 'string') {
		var s = value.trim().toLowerCase();
		if (s === 'true' || s === '1' || s === 'on') return true;
		if (s === 'false' || s === '0' || s === 'off') return false;
	}
	return !!value;
}

function pick(data, key, fallback) {
	if (!data || typeof data !== 'object') return fallback;
	if (!Object.prototype.hasOwnProperty.call(data, key)) return fallback;
	var value = unwrap(data[key]);
	if (value === undefined || value === null) return fallback;
	return value;
}

function cleanDevice(device) {
	if (!device || !device.address) return null;
	return {
		name: device.name || device.alias || device.address,
		address: normalizeMac(device.address),
		kind: device.kind || 'other',
		connected: !!device.connected,
		paired: !!device.paired
	};
}

function appState(snap) {
	var s = snap || {};
	var input = s.input || {};
	var output = s.output || {};
	var state = input.state || 'off';
	return {
		available: true,
		mode: s.mode || 'volumio',
		lastTarget: s.lastTarget === 'output' ? 'output' : 'input',
		supportsToggle: true,
		supportsTargetSwitch: true,
		notice: s.notice || '',
		targetPaired: !!s.targetPaired,
		targetConnected: !!s.targetConnected,
		hasPairedInput: !!s.hasPairedInput,
		hasPairedOutput: !!s.hasPairedOutput,
		hasConnectedInput: !!s.hasConnectedInput,
		hasConnectedOutput: !!s.hasConnectedOutput,
		adapterName: s.adapter_name || 'Volumio',
		pairingOpen: !!s.pairingOpen,
		pairingUntil: s.pairingUntil || null,
		scanning: !!s.scanning,
		input: {
			state: state,
			armed: !!input.armed,
			active: !!input.active,
			starting: !!input.starting,
			streamActive: !!input.streamActive,
			error: input.error || '',
			codec: input.codec || '',
			rate: input.rate || null,
			bits: input.bits || null,
			kbps: input.kbps || null,
			device: cleanDevice(input.device),
			keepCurrentPlaying: input.keepCurrentPlaying !== false,
			resumeAfter: input.resumeAfter !== false
		},
		output: {
			active: !!output.active,
			streamReady: !!output.streamReady,
			codec: output.codec || '',
			error: output.error || '',
			device: cleanDevice(output.device)
		}
	};
}

// AAMPP contribution. Priority -1 keeps this segment at the end of the
// Volumio chain, so the chain terminates in the BlueALSA source PCM.
function outputContribution(mac) {
	var m = normalizeMac(mac);
	if (!m) throw new Error('Некорректный Bluetooth-адрес');
	return [
		'# Managed by Volumio Bluetooth Audio. Removed when output mode is off.',
		'pcm.volumioBt {',
		'    type plug',
		'    slave.pcm "bluealsa:DEV=' + m + ',PROFILE=a2dp"',
		'}',
		''
	].join('\n');
}

function isPhoneDevice(device) {
	return !!(device && (device.kind === 'phone' || device.kind === 'computer'));
}

function isTargetPaired(devices, target, preferredOutputMac) {
	var list = Array.isArray(devices) ? devices : [];
	if (target === 'output') {
		var preferred = normalizeMac(preferredOutputMac);
		return !!preferred && list.some(function (device) {
			return device.address === preferred && !!(device.paired && device.audioSink);
		});
	}
	return list.some(function (device) {
		return !!(device.paired && device.audioSource && device.kind !== 'other');
	});
}

module.exports = {
	MAC_RE: MAC_RE,
	normalizeMac: normalizeMac,
	unwrap: unwrap,
	boolValue: boolValue,
	pick: pick,
	appState: appState,
	outputContribution: outputContribution,
	isPhoneDevice: isPhoneDevice,
	isTargetPaired: isTargetPaired
};
